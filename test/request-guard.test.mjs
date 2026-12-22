// test/request-guard.test.mjs — A bad address never stops the router, and other web sites cannot read or change it (gfr-1cc)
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

test("2. An error while an error is being answered closes that connection only", async (t) => {
  // JSON.stringify cannot write a BigInt, so answering this error fails too.
  const accountsCache = { getSnapshot: () => Promise.reject(Object.assign(new Error("x"), { message: 1n })) };
  const { port } = await startRouter(t, { accountsCache });
  await assert.rejects(send(port, "/v1/status"), { code: "ECONNRESET" });
  assert.equal((await send(port, "/v1/models")).status, 200);
});

test("3. Only the addresses an OpenAI client uses may be read by other web sites", async (t) => {
  const { port } = await startRouter(t);
  const origin = "https://evil.example";
  for (const target of PRIVATE_READS) {
    assert.equal((await send(port, target, { headers: { origin } })).headers["access-control-allow-origin"], undefined, target);
    const preflight = await send(port, target, { method: "OPTIONS", headers: { origin, "access-control-request-method": "DELETE" } });
    assert.equal(preflight.status, 403, target);
    assert.equal(preflight.headers["access-control-allow-origin"], undefined, target);
  }
  for (const target of ["/v1/models", "/models", "/v1/chat/completions", "/chat/completions", "/p/shop/j/a1/v1/chat/completions"]) {
    const preflight = await send(port, target, { method: "OPTIONS", headers: { origin } });
    assert.equal(preflight.status, 204, target);
    assert.equal(preflight.headers["access-control-allow-origin"], "*", target);
    assert.match(preflight.headers["access-control-allow-headers"], /authorization.*x-gc-project/);
  }
  assert.equal((await send(port, "/v1/models", { headers: { origin } })).headers["access-control-allow-origin"], "*");
  const chat = await send(port, "/v1/chat/completions", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(chat.headers["access-control-allow-origin"], "*");
  assert.equal(JSON.parse(chat.text).error.code, "PAID_MODEL_BLOCKED", "the request reached the router");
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
  // An IP address cannot be rebound: the router stays readable where it was started with --host.
  for (const host of [`127.0.0.1:${port}`, "127.0.0.1", `LOCALHOST:${port}`, `[::1]:${port}`, "192.168.1.20:4010"]) {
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

test("10. No test tried to reach the router in use on port 4010", () => {
  assert.deepEqual(liveRouterCalls(), []);
});
