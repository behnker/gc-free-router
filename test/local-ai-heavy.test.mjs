import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  HeavySlotCoordinator,
  LocalAiSupervisor,
  buildSupervisedLlamaArgs,
  estimateChatTokens,
  verifyStableMemAvailable,
} from "../src/local-ai-heavy.mjs";
import { createRouterServer } from "../src/server.mjs";

test("buildSupervisedLlamaArgs enforces 127.0.0.1, -c 8192, --parallel 1, --no-webui, and --api-key-file (never raw key in argv)", () => {
  const args = buildSupervisedLlamaArgs(
    { modelPath: "/models/qwen2.5-7b.gguf", port: 4015, contextSize: 8192 },
    "/tmp/secret.key"
  );
  assert.ok(args.includes("127.0.0.1"));
  assert.ok(args.includes("8192"));
  assert.ok(args.includes("--parallel"));
  assert.ok(args.includes("--no-webui"));
  assert.ok(args.includes("--api-key-file"));
  assert.ok(!args.includes("--api-key"));
});

test("verifyStableMemAvailable requires 3 consecutive passing readings", async () => {
  let seq = [5000, 4800, 3900];
  let idx = 0;
  const failCheck = await verifyStableMemAvailable(4096, {
    probes: 3,
    intervalMs: 1,
    readMemFn: () => seq[idx++],
  });
  assert.equal(failCheck.ok, false);
  assert.equal(failCheck.minMib, 3900);

  seq = [4500, 4400, 4300];
  idx = 0;
  const passCheck = await verifyStableMemAvailable(4096, {
    probes: 3,
    intervalMs: 1,
    readMemFn: () => seq[idx++],
  });
  assert.equal(passCheck.ok, true);
  assert.equal(passCheck.readings.length, 3);
});

test("LocalAiSupervisor returns 423 evict_required when external model occupies DRAM below needMib", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-local-"));
  const sup = new LocalAiSupervisor({
    configDir: tmpDir,
    readMemFn: () => 2200,
  });
  sup.configure({ mode: "external", externalUrl: "http://127.0.0.1:11434/v1" });

  await assert.rejects(
    () => sup.evictForHeavySlot(4096, { intervalMs: 1 }),
    (err) => err.statusCode === 423 && err.code === "evict_required"
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("HeavySlotCoordinator runs still-preview without evicting supervised local AI and enforces render exclusivity", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-heavy-"));
  let evictCalls = 0;
  const sup = new LocalAiSupervisor({
    configDir: tmpDir,
    readMemFn: () => 6000,
  });
  sup.evictForHeavySlot = async () => {
    evictCalls += 1;
    return { ok: true };
  };
  const coord = new HeavySlotCoordinator({
    configDir: tmpDir,
    lockDir: path.join(tmpDir, "locks"),
    supervisor: sup,
  });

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
  assert.equal(evictCalls, 0, "still-preview must not evict local AI when 1.5 GiB is available");

  const renderRes = await coord.runHeavyCommand({
    kind: "render",
    needMib: 4096,
    useSystemdScope: false,
    probeIntervalMs: 1,
    stdio: "ignore",
    command: process.execPath,
    args: ["-e", "process.exit(0)"],
  });
  assert.equal(renderRes.exitCode, 0);
  assert.equal(evictCalls, 1, "render must invoke heavy-slot eviction check");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Terminal freerouter-local ring returns 413 on >8192 tokens and 503 (never cloud fallthrough) when local runtime is off", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-srv-"));
  const { server } = createRouterServer({
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    readMemFn: () => 6000,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 1. Oversized prompt -> 413 local_context_exceeded
    const hugeContent = "a".repeat(35000);
    const r413 = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-local",
        messages: [{ role: "user", content: hugeContent }],
        max_tokens: 1024,
      }),
    });
    assert.equal(r413.status, 413);
    const j413 = await r413.json();
    assert.equal(j413.error.code, "local_context_exceeded");

    // 2. Small prompt when mode === "off" -> 503 terminal ring (zero cloud fallthrough)
    const r503 = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "freerouter-local",
        messages: [{ role: "user", content: "Summarize offline notes" }],
        max_tokens: 128,
      }),
    });
    assert.equal(r503.status, 503);
    const j503 = await r503.json();
    assert.equal(j503.error.code, "local_ai_unavailable");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
