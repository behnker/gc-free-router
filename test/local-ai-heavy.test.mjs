import { liveRouterCalls } from "./no-live-router.mjs"; // first: it guards port 4010
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  HeavySlotCoordinator,
  LocalAiSupervisor,
  buildSupervisedLlamaArgs,
  estimateChatTokens,
  readMemAvailableMib,
  verifyStableMemAvailable,
} from "../src/local-ai-heavy.mjs";
import { createRouterServer, describeOfflinePin, isOfflinePinned } from "../src/server.mjs";

test("1. buildSupervisedLlamaArgs enforces 127.0.0.1, -c <= 8192, --parallel 1, --no-webui, and --api-key-file (never raw key in argv)", () => {
  const args = buildSupervisedLlamaArgs(
    { modelPath: "/models/qwen2.5-7b.gguf", port: 4015, contextSize: 99999 },
    "/tmp/secret.key"
  );
  assert.ok(args.includes("127.0.0.1"));
  assert.ok(args.includes("8192"), "contextSize above 8192 must clamp to 8192");
  assert.ok(args.includes("--parallel"));
  assert.ok(args.includes("--no-webui"));
  assert.ok(args.includes("--api-key-file"));
  assert.ok(!args.includes("--api-key"));
});

test("2. BUILD-AUDIT-1 MF-4: readMemAvailableMib fails closed to 0 on unreadable file and verifyStableMemAvailable requires 3 passing probes", async () => {
  assert.equal(readMemAvailableMib("/nonexistent/proc/meminfo"), 0);

  let seq = [6500, 6200, 3900];
  let idx = 0;
  const failCheck = await verifyStableMemAvailable(5632, {
    probes: 3,
    intervalMs: 1,
    readMemFn: () => seq[idx++],
  });
  assert.equal(failCheck.ok, false);
  assert.equal(failCheck.minMib, 3900);

  seq = [6500, 6400, 6300];
  idx = 0;
  const passCheck = await verifyStableMemAvailable(5632, {
    probes: 3,
    intervalMs: 1,
    readMemFn: () => seq[idx++],
  });
  assert.equal(passCheck.ok, true);
});

test("3. BUILD-AUDIT-1 MF-1 & MF-5 & MF-6: configure rejects remote URLs / >8192 ctx, external listening port ALWAYS returns 423 evict_required, and stale PID reuse is never killed", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-local-"));
  try {
    // Start a dummy TCP listener simulating an active external Ollama/llama server
    const extSrv = http.createServer((_req, res) => res.end("ok"));
    await new Promise((r) => extSrv.listen(0, "127.0.0.1", r));
    const extPort = extSrv.address().port;

    const sup = new LocalAiSupervisor({
      configDir: tmpDir,
      lockDir: path.join(tmpDir, "locks"),
      readMemFn: () => 12000, // Plenty of RAM, yet external model is still loaded on port!
      probeIntervalMs: 1,
    });

    // Reject remote SSRF URL & oversized context
    assert.throws(() => sup.configure({ externalUrl: "http://evil.example.com:11434/v1" }));
    assert.throws(() => sup.configure({ contextSize: 32768 }));

    sup.configure({
      mode: "external",
      externalUrl: `http://127.0.0.1:${extPort}/v1`,
    });

    await assert.rejects(
      () => sup.evictForHeavySlot(4096, { intervalMs: 1 }),
      (err) => err.statusCode === 423 && err.code === "evict_required"
    );

    await new Promise((r) => extSrv.close(r));

    // Once external server stops listening and DRAM >= 4096 + 1536 Dolt reserve, eviction check passes!
    const okRes = await sup.evictForHeavySlot(4096, { intervalMs: 1 });
    assert.equal(okRes.ok, true);

    // MF-6: Stale pidfile pointing to current node test PID (not llama-server --api-key-file) MUST NOT kill test process!
    sup.configure({ mode: "supervised", modelPath: "/models/test.gguf" });
    fs.writeFileSync(sup.pidFile, `${process.pid}\n`, { mode: 0o600 });
    assert.equal(sup._runningPid(), null, "Non-matching /proc/<pid>/cmdline must not be treated as llama-server");
    assert.equal(fs.existsSync(sup.pidFile), false, "Stale pidfile must be unlinked safely");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("4. BUILD-AUDIT-1 MF-2 & MF-3: HeavySlotCoordinator uses real kernel flock, enforces ci-verify memory check, and keeps still-preview non-evicting", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-heavy-"));
  try {
    let evictCalls = 0;
    let memSeq = [8000, 8000, 8000];
    let memIdx = 0;
    const sup = new LocalAiSupervisor({
      configDir: tmpDir,
      lockDir: path.join(tmpDir, "locks"),
      readMemFn: () => memSeq[Math.min(memIdx++, memSeq.length - 1)],
      probeIntervalMs: 1,
    });
    const origEvict = sup.evictForHeavySlot.bind(sup);
    sup.evictForHeavySlot = async (need, opts) => {
      evictCalls += 1;
      return origEvict(need, opts);
    };
    const coord = new HeavySlotCoordinator({
      configDir: tmpDir,
      lockDir: path.join(tmpDir, "locks"),
      supervisor: sup,
      probeIntervalMs: 1,
    });

    // still-preview (1536 + 1536 Dolt reserve = 3072 <= 8000): does NOT evict local AI
    const stillRes = await coord.runHeavyCommand({
      kind: "still-preview",
      needMib: 1536,
      useSystemdScope: false,
      probeIntervalMs: 1,
      stdio: "ignore",
      command: process.execPath,
      args: ["-e", "process.exit(0)"],
    });
    assert.equal(stillRes.exitCode, 0);
    assert.equal(evictCalls, 0);

    // MF-3: ci-verify with samples [5000, 100, 100] against need 2560 + 1536 reserve MUST fail 503!
    memSeq = [5000, 100, 100, 100, 100, 100];
    memIdx = 0;
    await assert.rejects(
      () =>
        coord.runHeavyCommand({
          kind: "ci-verify",
          needMib: 2560,
          useSystemdScope: false,
          probeIntervalMs: 1,
          stdio: "ignore",
          command: process.execPath,
          args: ["-e", "process.exit(0)"],
        }),
      (err) => err.statusCode === 503 && err.code === "insufficient_unified_dram"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("5. BUILD-AUDIT-1 MF-1, MF-7, SF-2: HTTP control plane blocks configure/start/CORS, rejects NaN max_tokens with 413, and returns 503 Retry-After when render holds slot", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-srv-"));
  const { server, heavySlotCoordinator } = createRouterServer({
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    readMemFn: () => 9000,
    envOverrides: { GC_FREEROUTER_OFFLINE_PIN_FILE: path.join(tmpDir, "offline-pin.json") },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // MF-1: HTTP configure & start are blocked 403 and emit zero Access-Control-Allow-Origin: *
    const rCfg = await fetch(`http://127.0.0.1:${port}/v1/local-ai/configure`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "external", externalUrl: "http://127.0.0.1:9999/v1" }),
    });
    assert.equal(rCfg.status, 403);
    assert.equal(rCfg.headers.get("access-control-allow-origin"), null);

    // Evict with browser Origin header -> 403
    const rEvictCors = await fetch(`http://127.0.0.1:${port}/v1/local-ai/evict`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ needMib: 4096 }),
    });
    assert.equal(rEvictCors.status, 403);

    // SF-2: NaN max_tokens -> 413 (cannot bypass 8192 token guard)
    const rNan = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-local",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: "not-a-number",
      }),
    });
    assert.equal(rNan.status, 413);

    // MF-7: Active heavy render returns 503 with Retry-After: 30 on gc-local
    const renderPromise = heavySlotCoordinator.runHeavyCommand({
      kind: "render",
      needMib: 4096,
      useSystemdScope: false,
      probeIntervalMs: 1,
      stdio: "ignore",
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 350)"],
    });
    await new Promise((r) => setTimeout(r, 80));

    const rBusy = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-local",
        messages: [{ role: "user", content: "Summarize notes" }],
        max_tokens: 64,
      }),
    });
    assert.equal(rBusy.status, 503);
    assert.equal(rBusy.headers.get("retry-after"), "30");
    const jBusy = await rBusy.json();
    assert.equal(jBusy.error.code, "local_ai_paused_for_heavy_slot");

    await renderPromise;

    // BUILD-AUDIT-3 MF-6: the file named in GC_FREEROUTER_OFFLINE_PIN_FILE blocks outbound cloud completion egress (503 offline_pinned)
    const pinFile = path.join(tmpDir, "offline-pin.json");
    fs.writeFileSync(pinFile, JSON.stringify({ offline_pinned: true }), { mode: 0o644 });
    const rPinned = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "coding",
        messages: [{ role: "user", content: "Cloud call while offline pinned" }],
      }),
    });
    assert.equal(rPinned.status, 503);
    const jPinned = await rPinned.json();
    assert.equal(jPinned.error.code, "offline_pinned");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("the offline pin is off until its setting names a file; an unreadable file counts as pinned", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pin-"));
  const file = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  const pinned = (...files) => isOfflinePinned({ GC_FREEROUTER_OFFLINE_PIN_FILE: files.join(":") });
  try {
    const on = file("on.json", '{"offline_pinned": true}');
    const off = file("off.json", '{"offline_pinned": false}');
    const missing = path.join(dir, "missing.json");
    assert.equal(isOfflinePinned({}), false, "not set");
    assert.deepEqual([pinned(""), pinned(missing), pinned(off), pinned(file("null.json", "null"))], [false, false, false, false]);
    assert.deepEqual([pinned(on), pinned(missing, on), pinned(off, ` ${on}`), pinned(file("cut.json", '{"offline'))], [true, true, true, true]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor and the start line say whether the offline pin can work", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pin-"));
  const told = (...files) => describeOfflinePin({ GC_FREEROUTER_OFFLINE_PIN_FILE: files.join(":") });
  try {
    const [on, off, cut, missing] = ["on", "off", "cut", "missing"].map((n) => path.join(dir, `${n}.json`));
    fs.writeFileSync(on, '{"offline_pinned": true}');
    fs.writeFileSync(off, '{"offline_pinned": false}');
    fs.writeFileSync(cut, '{"offline');
    assert.deepEqual([describeOfflinePin({}).ok, /^not set: no file can stop cloud calls/.test(describeOfflinePin({}).detail)], [true, true]);
    assert.deepEqual(told(missing), { ok: false, detail: `no file is there, so nothing can stop cloud calls: ${missing} (MISSING, has no effect)` });
    assert.deepEqual(told(off, missing), { ok: true, detail: `cloud calls are allowed now: ${off} (off), ${missing} (MISSING, has no effect)` });
    assert.deepEqual(told(missing, on), { ok: true, detail: `cloud calls are STOPPED now: ${missing} (MISSING, has no effect), ${on} (on)` });
    assert.match(told(cut).detail, /STOPPED now: .*cannot be read, counts as on/);

    // The two places where a person reads it.
    fs.mkdirSync(path.join(dir, ".config", "kilo"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".config", "kilo", ".env"), `GC_FREEROUTER_OFFLINE_PIN_FILE="${missing}"\n`, { mode: 0o600 });
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir };
    const doctor = spawnSync(process.execPath, ["src/cli.mjs", "doctor", "--json", "--port", "1"], { env, encoding: "utf8", timeout: 30000 });
    assert.equal(doctor.status, 1);
    assert.deepEqual(JSON.parse(doctor.stdout).checks.find((c) => c.name === "offline-pin"), { name: "offline-pin", ...told(missing) });
    const start = spawnSync(process.execPath, ["src/server.mjs", "--port", "0"], { env, encoding: "utf8", timeout: 4000 });
    assert.ok(start.stdout.includes(`offline pin: ${told(missing).detail}`), start.stdout + start.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no test tried to reach the router in use on port 4010", () => {
  assert.deepEqual(liveRouterCalls(), []);
});
