// test/request-guard.test.mjs — A bad address never stops the router, and other web sites cannot use, read or change it (gfr-1cc, gfr-9c6, gfr-6eg)
import { liveRouterCalls } from "./no-live-router.mjs"; // first: it guards port 4010
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { refuseRequest } from "../src/request-guard.mjs";
import { createRouterServer } from "../src/server.mjs";

const LOCAL = { "x-gc-local-admin": "1" };
const BAD_ADDRESSES = ["/p/%E0%A4%A/v1/status", "/p/ok/j/%E0%A4%A/v1/status", "/p/%/j/ok/v1/chat/completions", "//", "http://[", "/cockpit/%E0%A4%A", "/cockpit/%.js"];
const CHAT = ["/v1/chat/completions", "/chat/completions", "/p/shop/j/a1/v1/chat/completions"];
const PRIVATE_READS = ["/v1/status", "/status", "/v1", "/v1/audit", "/v1/inflight", "/v1/accounts", "/v1/policies", "/v1/recommend", "/health", "/p/shop/v1/audit", "/v1/cockpit", "/v1/role-models", "/cockpit/cockpit.js"];

async function startRouter(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-guard-test-"));
  const router = createRouterServer({
    envFilePath: path.join(dir, ".env"),
    ledgerFilePath: path.join(dir, "ledger.json"),
    accountsCache: null,
    ...options,
  });
  await new Promise((resolve) => router.server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    router.server.closeAllConnections();
    router.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { ...router, port: router.server.address().port };
}

// fetch() cannot send its own Host or Sec-Fetch-Site, nor a malformed address; http.request can.
function send(port, target, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: target, method, headers, agent: false }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

// No test may leave this machine: any other call is refused here and reported by the last test.
const outsideCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "127.0.0.1") return realFetch(input, init);
  outsideCalls.push(hostname);
  return Promise.reject(new TypeError(`test blocked a call to ${hostname}`));
};
const KEYS = "CLOUDFLARE_API_TOKEN GROQ_API_KEY GEMINI_API_KEY NVIDIA_API_KEY ZAI_API_KEY KILO_API_KEY OPENCODE_API_KEY TOKENROUTER_API_KEY BLOCKRUN_API_KEY OPENROUTER_API_KEY OVHCLOUD_API_KEY".split(" ");
const NO_KEYS = Object.fromEntries(KEYS.map((name) => [name, ""]));

// A provider on this machine: OVHcloud needs no key. Every other provider has none here.
async function startProvider(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c)).on("end", () => {
      seen.push(req.url);
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }], usage }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const envOverrides = { ...NO_KEYS, GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
  return { seen, envOverrides };
}

const ask = (port, target, headers) =>
  send(port, target, { method: "POST", headers, body: JSON.stringify({ model: "ovhcloud/Meta-Llama-3_3-70B-Instruct", messages: [{ role: "user", content: "hi" }] }) });

// What the router writes to the error log while the test runs.
function captureErrors(t) {
  const lines = [];
  t.mock.method(console, "error", (...args) => lines.push(args.join(" ")));
  return lines;
}

test("1. A malformed address gets 400 and the router process goes on", async (t) => {
  // A real process: in this one the test runner would catch the error that ends the router.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-guard-proc-"));
  const child = spawn(process.execPath, ["src/server.mjs", "--port", "0"], {
    env: { PATH: process.env.PATH, HOME: dir, GC_FREEROUTER_CONFIG_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let out = "";
  child.stderr.on("data", (c) => (out += c));
  const port = await new Promise((resolve, reject) => {
    child.on("exit", (code) => reject(new Error(`the router ended with ${code}: ${out}`)));
    child.stdout.on("data", (c) => {
      out += c;
      const m = out.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) resolve(Number(m[1]));
    });
  });

  for (const target of BAD_ADDRESSES) {
    const r = await send(port, target).catch((err) => assert.fail(`${target}: ${err.message}\n${out}`));
    assert.equal(r.status, 400, target);
    assert.equal(JSON.parse(r.text).error.code, "malformed_address", target);
  }
  assert.equal(child.exitCode, null);
  assert.equal((await send(port, "/v1/models")).status, 200);
});

test("2. An error while an error is being answered closes that connection only, and both are logged", async (t) => {
  // JSON.stringify cannot write a BigInt, so answering this error fails too.
  const accountsCache = { getSnapshot: () => Promise.reject(Object.assign(new Error("x"), { message: 1n })) };
  const { port } = await startRouter(t, { accountsCache });
  const errors = captureErrors(t);
  await assert.rejects(send(port, "/v1/status?project=secret"), { code: "ECONNRESET" });
  assert.equal((await send(port, "/v1/models")).status, 200);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^\[gc-free-router\] GET \/v1\/status failed: Error\n\s+at .*request-guard\.test\.mjs/);
  assert.match(errors[1], /^\[gc-free-router\] GET \/v1\/status failed: TypeError\n\s+at .*\n/);
});

test("3. No address answers another web site, and no answer lets one read it", async (t) => {
  const { port } = await startRouter(t);
  const origin = "https://evil.example";
  for (const target of [...PRIVATE_READS, "/v1/models", "/models", ...CHAT]) {
    const preflight = { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" };
    for (const [method, headers] of [["GET", { origin }], ["OPTIONS", preflight]]) {
      const r = await send(port, target, { method, headers });
      assert.equal(r.status, 403, `${method} ${target}`);
      assert.deepEqual(Object.keys(r.headers).filter((name) => name.startsWith("access-control-")), [], `${method} ${target}`);
      assert.equal(JSON.parse(r.text).error.code, "forbidden_origin");
    }
  }
  const own = await send(port, "/v1/models");
  assert.equal(own.status, 200);
  assert.equal(own.headers["access-control-allow-origin"], undefined);
  // A program's OPTIONS is no preflight: it gets an empty answer that allows nothing.
  for (const target of [...PRIVATE_READS, ...CHAT]) {
    const r = await send(port, target, { method: "OPTIONS" });
    assert.equal(r.status, 204, target);
    assert.deepEqual(Object.keys(r.headers).filter((name) => name.startsWith("access-control-")), [], target);
  }
});

test("4. Another web site cannot change a project policy; the router's own page and a local program can", async (t) => {
  const { port, policyStore } = await startRouter(t);
  const own = `127.0.0.1:${port}`;
  policyStore.setPolicy("shop", { mode: "free-only", requireNoDataTraining: true });
  const before = policyStore.listAll();
  const change = (headers) => [
    send(port, "/v1/policies", { method: "POST", headers, body: JSON.stringify({ project: "shop", requireNoDataTraining: false }) }),
    send(port, "/p/x/v1/policies", { method: "POST", headers, body: JSON.stringify({ project: "shop", requireNoDataTraining: false }) }),
    send(port, "/v1/policies?project=shop", { method: "DELETE", headers }),
  ];

  const refused = {
    "no local header": {},
    "a form on another site": { origin: "https://evil.example", "content-type": "text/plain" },
    "another site": { ...LOCAL, origin: "https://evil.example" },
    "a sandboxed frame": { ...LOCAL, origin: "null" },
    "another local port": { ...LOCAL, origin: "http://127.0.0.1:3000" },
    "localhost is not 127.0.0.1 to a browser": { ...LOCAL, origin: `http://localhost:${port}` },
    "https page": { ...LOCAL, origin: `https://${own}` },
    "cross-site": { ...LOCAL, "sec-fetch-site": "cross-site" },
    "same-site": { ...LOCAL, "sec-fetch-site": "same-site" },
    "rebound name": { ...LOCAL, host: `evil.example:${port}`, origin: `http://evil.example:${port}`, "sec-fetch-site": "same-origin" },
  };
  for (const [name, headers] of Object.entries(refused)) {
    for (const r of await Promise.all(change(headers))) {
      assert.equal(r.status, 403, name);
      assert.match(JSON.parse(r.text).error.code, /^forbidden_(admin_origin|host)$/, name);
    }
    assert.deepEqual(policyStore.listAll(), before, name);
  }

  const allowed = {
    "local program": LOCAL,
    "own page": { ...LOCAL, origin: `http://${own}`, "sec-fetch-site": "same-origin" },
    "own page as localhost": { ...LOCAL, host: `localhost:${port}`, origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" },
  };
  for (const [name, headers] of Object.entries(allowed)) {
    const body = JSON.stringify({ project: name, mode: "free-only" });
    assert.equal((await send(port, "/v1/policies", { method: "POST", headers, body })).status, 200, name);
    const del = await send(port, `/v1/policies?project=${encodeURIComponent(name)}`, { method: "DELETE", headers });
    assert.deepEqual(JSON.parse(del.text), { ok: true, removed: true }, name);
  }
});

test("5. The other changes have the same lock", async (t) => {
  const synced = [];
  const discoveryStore = { state: {}, syncAll: async () => (synced.push(1), { ok: true }) };
  const { port } = await startRouter(t, { discoveryStore });
  for (const target of ["/v1/models/sync", "/v1/accounts/calibrate", "/v1/dream-team", "/v1/role-models", "/v1/not-made-yet"]) {
    for (const headers of [{}, { ...LOCAL, origin: "https://evil.example" }]) {
      assert.equal((await send(port, target, { method: "POST", headers, body: "{}" })).status, 403, target);
    }
  }
  assert.equal(synced.length, 0);
  assert.equal((await send(port, "/v1/models/sync", { method: "POST", headers: LOCAL })).status, 200);
  assert.equal(synced.length, 1);
});

test("6. A site that points its own name at this machine reads nothing", async (t) => {
  const { port } = await startRouter(t);
  for (const target of ["/", ...PRIVATE_READS, "/v1/local-ai/status", "/v1/heavy-slot/status"]) {
    for (const host of [`evil.example:${port}`, "127.0.0.1.evil.example", "localhost.evil.example", "1.2.3", "[evil]"]) {
      const r = await send(port, target, { headers: { host } });
      assert.equal(r.status, 403, `${host}${target}`);
      assert.equal(JSON.parse(r.text).error.code, "forbidden_host");
    }
  }
  // Browsers send no Sec-Fetch-Site to these addresses of this machine, so the guard could not see who asks.
  for (const host of [`0.0.0.0:${port}`, "0.0.0.0", `[::]:${port}`, `[::ffff:7f00:1]:${port}`, "[::ffff:127.0.0.1]", "[::FFFF:7f00:1]", `[0:0:0:0:0:ffff:7f00:1]:${port}`, "[0:0::ffff:127.0.0.1]", "[0000:0000:0000:0000:0000:FFFF:7F00:0001]", "[0:0:0:0:0:0:0:0]", "[0::0]", "[::0.0.0.0]"]) {
    for (const target of ["/", "/v1", "/v1/accounts?refresh=1", "/v1/status?refresh=1"]) {
      const r = await send(port, target, { headers: { host } });
      assert.equal(r.status, 403, `${host}${target}`);
      assert.equal(JSON.parse(r.text).error.code, "forbidden_host");
    }
    assert.equal((await send(port, "/v1/models", { headers: { host } })).status, 200, `a program may use ${host}`);
  }
  // An IP address cannot be rebound: the router stays readable where it was started with --host.
  for (const host of [`127.0.0.1:${port}`, "127.0.0.1", `LOCALHOST:${port}`, `[::1]:${port}`, "[0:0:0:0:0:0:0:1]", "[fd00::1:ffff:7f00:1]", "192.168.1.20:4010"]) {
    assert.equal((await send(port, "/v1/inflight", { headers: { host } })).status, 200, host);
  }
  assert.equal((await send(port, "/")).headers["x-frame-options"], "DENY", "nor does it show the page in a frame");
  // HTTP/1.0 needs no Host.
  const raw = await new Promise((resolve, reject) => {
    let text = "";
    const sock = net.connect(port, "127.0.0.1", () => sock.write("GET /v1/audit HTTP/1.0\r\n\r\n"));
    sock.on("data", (c) => (text += c)).on("end", () => resolve(text)).on("error", reject);
  });
  assert.match(raw, /^HTTP\/1\.1 403 /);
});

test("7. A change from another machine is refused, also with the right headers", () => {
  const req = (remoteAddress, method = "POST") => ({ method, headers: { ...LOCAL, host: "192.168.1.20:4010" }, socket: { remoteAddress } });
  assert.equal(refuseRequest(req("192.168.1.7"), "/v1/policies").code, "forbidden_admin_origin");
  assert.equal(refuseRequest(req("192.168.1.7", "GET"), "/v1/policies"), null);
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(refuseRequest(req(address), "/v1/policies"), null);
});

// public/more.js in a small stand-in for the browser. cockpit-page.test.mjs does the same for public/cockpit.js.
test("8. Every change the tools behind More make carries the local header, and a refused policy change is shown", async () => {
  const script = fs.readFileSync(new URL("../public/more.js", import.meta.url), "utf8");
  const fields = new Map();
  const listeners = {};
  const getElementById = (id) => {
    if (!fields.has(id)) fields.set(id, { value: "shop", checked: true, dataset: {}, focus() {}, addEventListener: (type, fn) => (listeners[`${id} ${type}`] = fn) });
    return fields.get(id);
  };
  const changes = [];
  let answer = { ok: true, status: 200, json: async () => ({}) };
  const fetch = async (url, init) => (init ? (changes.push([init.method, url, init.headers]), answer) : { ok: true, status: 200, json: async () => ({}) });
  const document = { getElementById, addEventListener: (type, fn) => (listeners[type] = fn), querySelector: () => null };
  vm.runInNewContext(script, { document, fetch, URLSearchParams, location: { search: "" }, setInterval() {}, setTimeout, console });
  const press = async (selector, dataset = {}) => {
    listeners.click({ target: { closest: (s) => (s === selector ? { dataset } : null) } });
    await new Promise((r) => setTimeout(r, 5));
  };
  await press("#pol-save-btn");
  await press("[data-remove-policy]", { removePolicy: "shop" });
  await press("[data-calibrate]", { calibrate: "claude" });
  await listeners["dream-name input"]();
  assert.deepEqual(changes.map(([method, url]) => `${method} ${url}`), ["POST /v1/policies", "DELETE /v1/policies?project=shop", "POST /v1/accounts/calibrate", "POST /v1/dream-team"]);
  assert.equal(changes.length, script.match(/method: "(POST|DELETE)"/g).length, "a new change in more.js belongs in this test");
  for (const [method, url, headers] of changes) assert.equal(headers["x-gc-local-admin"], "1", `${method} ${url}`);

  answer = { ok: false, status: 403, json: async () => ({ error: { message: "not from here" } }) };
  for (const [selector, dataset] of [["#pol-save-btn"], ["[data-remove-policy]", { removePolicy: "shop" }]]) {
    fields.get("pol-result").textContent = "";
    await press(selector, dataset);
    assert.equal(fields.get("pol-result").textContent, "That did not work: not from here");
  }
  assert.equal(fields.get("pol-project").value, "shop", "what the operator typed stays");
});

test("9. gc freerouter calibrate still reaches the running router", async (t) => {
  const seen = [];
  const router = http.createServer((req, res) => {
    seen.push([req.url, req.headers["x-gc-local-admin"]]);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ calibration: { buckets: [] } }));
  });
  await new Promise((resolve) => router.listen(0, "127.0.0.1", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-guard-cli-"));
  t.after(() => {
    router.closeAllConnections();
    router.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const args = ["src/cli.mjs", "calibrate", "claude", "--text", "5h 10% used", "--port", String(router.address().port)];
  const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH, HOME: dir, GC_FREEROUTER_CONFIG_DIR: dir } });
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (out += c));
  child.stdin.end();
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0, out);
  assert.deepEqual(seen, [["/v1/accounts/calibrate", "1"]]);
});

test("10. A chat request from another web site is refused before a provider is called", async (t) => {
  const { seen, envOverrides } = await startProvider(t);
  const { port, policyStore, auditStore } = await startRouter(t, { envOverrides });
  policyStore.setPolicy("secretproj", { mode: "subscription-only" });
  const evil = `evil.example:${port}`;
  const foreign = {
    "without a preflight": { origin: "https://evil.example", "content-type": "text/plain" },
    "JSON": { origin: "https://evil.example", "content-type": "application/json" },
    "a sandboxed frame": { origin: "null" },
    "another local port": { origin: "http://127.0.0.1:3000" },
    "a site that points its own name here": { host: evil, origin: `http://${evil}` },
    "no Origin, cross-site": { "sec-fetch-site": "cross-site" },
    "no Origin, same-site": { "sec-fetch-site": "same-site" },
    "a form that opens the answer": { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
    "with the local header": { ...LOCAL, origin: "https://evil.example" },
    "a guessed project": { origin: "https://evil.example", "x-gc-project": "secretproj" },
  };
  for (const [name, headers] of Object.entries(foreign)) {
    for (const target of CHAT) {
      const r = await ask(port, target, headers);
      assert.equal(r.status, 403, name);
      // The same text each time: no provider without a key, no policy of a project.
      assert.deepEqual(JSON.parse(r.text), {
        error: { code: "forbidden_origin", message: "Web pages of other sites cannot use the router. Call it from a program, or open its own page." },
      }, name);
      assert.equal(r.headers["access-control-allow-origin"], undefined, name);
    }
  }
  // The refusal does not wait for the body: here none ever comes.
  for (const target of CHAT) {
    const status = await new Promise((resolve, reject) => {
      const headers = { origin: "https://evil.example", "content-type": "text/plain", "content-length": "100" };
      const req = http.request({ host: "127.0.0.1", port, path: target, method: "POST", headers, agent: false, signal: AbortSignal.timeout(5000) }, (res) => {
        resolve(res.statusCode);
        req.destroy();
      });
      req.on("error", reject);
      req.flushHeaders();
    });
    assert.equal(status, 403, target);
  }
  assert.deepEqual(seen, []);
  assert.equal(auditStore.query({ limit: 5 }).entries.length, 0);
});

test("11. Programs and the router's own page can still chat, by IP address or host name", async (t) => {
  const { seen, envOverrides } = await startProvider(t);
  const { port } = await startRouter(t, { envOverrides });
  const callers = {
    "a program": {},
    "Node's fetch": { "sec-fetch-mode": "cors" },
    "from a container": { host: `host.docker.internal:${port}` },
    "by LAN name": { host: "box.lan" },
    "by LAN address": { host: "192.168.1.20:4010" },
    "own page": { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" },
    "own page as localhost": { host: `localhost:${port}`, origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" },
  };
  for (const [name, headers] of Object.entries(callers)) {
    const r = await ask(port, "/v1/chat/completions", { authorization: "Bearer gcctx|project=shop", "content-type": "application/json", ...headers });
    assert.equal(r.status, 200, `${name}: ${r.text}`);
  }
  assert.equal(seen.length, Object.keys(callers).length);
});

test("12. Another web site cannot start a costly read, but it can link to the router's page", async (t) => {
  const looks = [];
  const accountsCache = { getSnapshot: async (env, refresh) => (looks.push(refresh), {}) };
  const { port } = await startRouter(t, { accountsCache });
  const opens = { "sec-fetch-mode": "navigate", accept: "text/html" };
  for (const site of ["cross-site", "same-site"]) {
    for (const target of ["/v1/accounts?refresh=1", "/v1/status?refresh=1", "/v1/benchmark-selector", "/v1/models", "/p/shop/v1/accounts?refresh=1"]) {
      for (const headers of [{}, opens, { "sec-fetch-mode": "no-cors" }]) {
        const r = await send(port, target, { headers: { ...headers, "sec-fetch-site": site } });
        assert.equal(r.status, 403, `${site} ${target}`);
        assert.equal(JSON.parse(r.text).error.code, "forbidden_origin");
      }
    }
    for (const target of ["/", "/v1"]) {
      const page = await send(port, target, { headers: { ...opens, "sec-fetch-site": site } });
      assert.equal(page.status, 200, target);
      assert.match(page.headers["content-type"], /^text\/html/);
      assert.equal((await send(port, target, { headers: { "sec-fetch-site": site, "sec-fetch-mode": "no-cors" } })).status, 403);
    }
    // Without text/html in Accept, /v1 answers with the status instead of the page.
    for (const accept of [undefined, "*/*", "application/json"]) {
      const headers = { "sec-fetch-site": site, "sec-fetch-mode": "navigate", ...(accept && { accept }) };
      assert.equal((await send(port, "/v1?refresh=1", { headers })).status, 403, `${site} ${accept}`);
    }
  }
  assert.deepEqual(looks, []);

  // Scripts and other local programs send neither header; the page itself is same-origin; "none" is an address typed in.
  for (const headers of [{}, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none", ...opens }]) {
    assert.equal((await send(port, "/v1/accounts?refresh=1", { headers })).status, 200);
  }
  assert.deepEqual(looks, [true, true, true]);
});

test("13. A fault after the answer has begun is logged, without the message, the query or the prompt", async (t) => {
  const secret = "sk-or-secret";
  const policyStore = {
    setPolicy: () => ({ project: "shop" }),
    buildCityTomlSnippet: () => {
      throw Object.assign(new TypeError(`"Bearer ${secret}" is not valid\n    at ${secret} (x.mjs:1:1)`), { code: "ERR_X" });
    },
  };
  const { port } = await startRouter(t, { policyStore });
  const errors = captureErrors(t);
  const body = JSON.stringify({ project: "shop", notes: "the prompt" });
  await assert.rejects(send(port, `/v1/policies?key=${secret}`, { method: "POST", headers: LOCAL, body }), { code: "ECONNRESET" });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^\[gc-free-router\] POST \/v1\/policies failed: TypeError ERR_X\n\s+at .*request-guard\.test\.mjs/);
  assert.doesNotMatch(errors[0], /secret|the prompt|key=/);
});

test("14. A project or job name in any script gets the provider's answer", async (t) => {
  const { seen, envOverrides } = await startProvider(t);
  const { port, auditStore } = await startRouter(t, { envOverrides });
  const r = await ask(port, `/p/${encodeURIComponent("shop-€")}/j/${encodeURIComponent("仕事-7")}/v1/chat/completions`, {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers["x-gc-project"], "shop-");
  assert.equal(r.headers["x-gc-job"], "-7");
  assert.equal(seen.length, 1);
  const [record] = auditStore.query({ limit: 5 }).entries;
  assert.deepEqual([record.project, record.job], ["shop-€", "仕事-7"], "the audit log keeps the whole name");
});

test("15. A plain 500 is logged, without the message, the query or the prompt", async (t) => {
  const { port } = await startRouter(t);
  const errors = captureErrors(t);
  // JSON.parse quotes this body in its message.
  const r = await send(port, "/v1/policies?key=sk-or-secret", { method: "POST", headers: LOCAL, body: "sk-or-secret the prompt" });
  assert.equal(r.status, 500);
  assert.match(r.text, /sk-or-secr/, "the message does quote the body");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^\[gc-free-router\] POST \/v1\/policies failed: SyntaxError\n\s+at .*\n/);
  assert.doesNotMatch(errors[0], /sk-or|the prompt|key=/);
  // A refusal or a wrong address is no fault of the router.
  assert.equal((await send(port, "/v1/policies", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await send(port, "/v1/not-there")).status, 404);
  assert.equal(errors.length, 1);
});

test("16. gc freerouter serve finds a router that was started with --host 0.0.0.0", async (t) => {
  const { port } = await startRouter(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-guard-serve-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, GC_FREEROUTER_CONFIG_DIR: dir };
  const child = spawn("bash", ["commands/serve/run.sh", "--status", "--host", "0.0.0.0", "--port", String(port)], { env });
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (out += c));
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0, out);
  assert.equal(out, `ONLINE: http://127.0.0.1:${port}/v1\n`, "the address shown is one that opens");
});

test("17. No test tried to reach anything but 127.0.0.1, nor the router in use on port 4010", () => {
  assert.deepEqual(outsideCalls, []);
  assert.deepEqual(liveRouterCalls(), []);
});
