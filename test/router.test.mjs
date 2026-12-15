// test/router.test.mjs — Automated test suite for gc-free-router
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRouterServer } from "../src/server.mjs";
import {
  nextPacificMidnightMs,
  nextUtcMidnightMs,
  parseResetHeaderToMs,
} from "../src/ledger.mjs";

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve(port);
    });
  });
}

function stopServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("1. Strict $0-only policy blocks paid/unlisted models with 403", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(resp.status, 403);
    assert.equal(resp.headers.get("x-gc-cost-usd"), "0.000000");
    const json = await resp.json();
    assert.equal(json.error.code, "PAID_MODEL_BLOCKED");
  } finally {
    await stopServer(server);
  }
});

test("2. Zero-key setup falls through cleanly to OVHcloud keyless anonymous sandbox", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  let seenAuthHeader = null;
  const mockOvh = http.createServer((req, res) => {
    seenAuthHeader = req.headers.authorization || null;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-ovh",
        choices: [{ message: { role: "assistant", content: "bonjour from ovh" } }],
        usage: { prompt_tokens: 12, completion_tokens: 6 },
      })
    );
  });
  const ovhPort = await startServer(mockOvh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CLOUDFLARE_API_TOKEN: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      NVIDIA_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      OPENROUTER_API_KEY: "",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-free-patrol",
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "ovhcloud");
    assert.equal(seenAuthHeader, null, "Keyless OVHcloud must omit Authorization header");
    const json = await resp.json();
    assert.equal(json.choices[0].message.content, "bonjour from ovh");
  } finally {
    await stopServer(server);
    await stopServer(mockOvh);
  }
});

test("3. Automatic 429 + Retry-After cooldown failover works for both JSON and SSE streaming", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  let googleHits = 0;
  let groqHits = 0;

  const mockGoogle = http.createServer((_req, res) => {
    googleHits += 1;
    res.writeHead(429, {
      "content-type": "application/json",
      "retry-after": "120",
    });
    res.end(JSON.stringify({ error: { message: "quota exceeded" } }));
  });
  const mockGroq = http.createServer(async (req, res) => {
    groqHits += 1;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"stream-ok"}}]}\n\n');
      res.end("data: [DONE]\n\n");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-groq",
          choices: [{ message: { role: "assistant", content: "groq-failover-ok" } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        })
      );
    }
  });

  const googlePort = await startServer(mockGoogle);
  const groqPort = await startServer(mockGroq);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      GEMINI_API_KEY: "test-gemini-key",
      GROQ_API_KEY: "test-groq-key",
      CLOUDFLARE_API_TOKEN: "",
      NVIDIA_API_KEY: "",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${groqPort}/openai/v1`,
    },
  });
  const port = await startServer(server);

  try {
    // Request 1 (stream: true): hits Google (429) -> fails over seamlessly to Groq SSE stream!
    const streamResp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-free-coding",
        stream: true,
        messages: [{ role: "user", content: "write code" }],
      }),
    });
    assert.equal(streamResp.status, 200);
    assert.equal(streamResp.headers.get("x-gc-provider"), "groq");
    const sseText = await streamResp.text();
    assert.match(sseText, /stream-ok/);
    assert.equal(googleHits, 1);
    assert.equal(groqHits, 1);

    // Request 2 (JSON): Google is now on 120s cooldown, so googleHits must remain 1!
    const jsonResp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-free-coding",
        messages: [{ role: "user", content: "second call" }],
      }),
    });
    assert.equal(jsonResp.status, 200);
    assert.equal(googleHits, 1, "Google must be skipped while on Retry-After cooldown");
    assert.equal(groqHits, 2);
  } finally {
    await stopServer(server);
    await stopServer(mockGoogle);
    await stopServer(mockGroq);
  }
});

test("4. Cloudflare 9,500-Neuron watermark prevents Workers Paid overage billing", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  let cfHits = 0;
  let groqHits = 0;

  const mockCf = http.createServer((_req, res) => {
    cfHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "cf-ok" } }],
        usage: { prompt_tokens: 100, completion_tokens: 100 },
      })
    );
  });
  const mockGroq = http.createServer((_req, res) => {
    groqHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "groq-after-neuron-cap" } }],
        usage: { prompt_tokens: 50, completion_tokens: 50 },
      })
    );
  });

  const cfPort = await startServer(mockCf);
  const groqPort = await startServer(mockGroq);

  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      CF_NEURON_WATERMARK: "9500",
      CLOUDFLARE_API_TOKEN: "test-cf-key",
      GROQ_API_KEY: "test-groq-key",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/ai/v1`,
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${groqPort}/openai/v1`,
    },
  });
  // Simulate 9,499 Neurons already spent today
  ledger.state.cloudflareNeuronsUsed = 9499;
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-free-patrol",
        max_tokens: 500,
        messages: [{ role: "user", content: "patrol health check" }],
      }),
    });
    assert.equal(resp.status, 200);
    assert.equal(cfHits, 0, "Cloudflare must be skipped past 9,500-Neuron watermark");
    assert.equal(groqHits, 1);
    assert.equal(resp.headers.get("x-gc-provider"), "groq");
  } finally {
    await stopServer(server);
    await stopServer(mockCf);
    await stopServer(mockGroq);
  }
});

test("5. Privacy filter (gc-free-private) blocks oss-only providers & CF Gateway separates cf-aig-authorization", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  let googleHits = 0;
  let capturedHeaders = null;

  const mockGoogle = http.createServer((_req, res) => {
    googleHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "google" } }] }));
  });

  const mockCfGateway = http.createServer((req, res) => {
    capturedHeaders = req.headers;
    res.writeHead(200, {
      "content-type": "application/json",
      "cf-aig-cache-status": "HIT",
    });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "cached-groq-private" } }],
        usage: { prompt_tokens: 30, completion_tokens: 15 },
      })
    );
  });

  const googlePort = await startServer(mockGoogle);
  const gwPort = await startServer(mockCfGateway);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      GEMINI_API_KEY: "gemini-secret",
      GROQ_API_KEY: "groq-upstream-secret",
      CLOUDFLARE_API_TOKEN: "cf-gateway-token",
      CLOUDFLARE_AI_GATEWAY_ID: "gas-city-gw",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
      GC_MOCK_CF_GATEWAY_BASE_URL: `http://127.0.0.1:${gwPort}`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gc-free-private",
        messages: [{ role: "user", content: "review proprietary code" }],
      }),
    });
    assert.equal(resp.status, 200);
    assert.equal(googleHits, 0, "oss-only Google free tier must never receive private-repo traffic");
    assert.equal(resp.headers.get("x-gc-provider"), "groq");
    assert.equal(resp.headers.get("x-gc-via-cf-gateway"), "true");
    assert.equal(resp.headers.get("x-gc-cache-hit"), "true");
    assert.equal(capturedHeaders["cf-aig-authorization"], "Bearer cf-gateway-token");
    assert.equal(capturedHeaders.authorization, "Bearer groq-upstream-secret");
  } finally {
    await stopServer(server);
    await stopServer(mockGoogle);
    await stopServer(mockCfGateway);
  }
});

test("6. Z.AI maxConcurrency=1 guardrail overflows simultaneous request to backup free provider", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  let zaiActive = 0;
  let zaiMaxObserved = 0;

  const mockZai = http.createServer((_req, res) => {
    zaiActive += 1;
    zaiMaxObserved = Math.max(zaiMaxObserved, zaiActive);
    setTimeout(() => {
      zaiActive -= 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "zai-ok" } }] }));
    }, 120);
  });

  const mockOvh = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "ovh-overflow-ok" } }] }));
  });

  const zaiPort = await startServer(mockZai);
  const ovhPort = await startServer(mockOvh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CLOUDFLARE_API_TOKEN: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      NVIDIA_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      ZAI_API_KEY: "zai-key",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_ZAI_BASE_URL: `http://127.0.0.1:${zaiPort}/api/paas/v4`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const [r1, r2] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gc-free-coding",
          messages: [{ role: "user", content: "req 1" }],
        }),
      }),
      fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gc-free-coding",
          messages: [{ role: "user", content: "req 2" }],
        }),
      }),
    ]);

    const providersUsed = [
      r1.headers.get("x-gc-provider"),
      r2.headers.get("x-gc-provider"),
    ].sort();
    assert.deepEqual(providersUsed, ["ovhcloud", "zai"]);
    assert.equal(zaiMaxObserved, 1, "Z.AI concurrency must never exceed 1");
  } finally {
    await stopServer(server);
    await stopServer(mockZai);
    await stopServer(mockOvh);
  }
});

test("7. Quota reset parser handles Go durations, epoch timestamps, 00:00 UTC, and 00:00 PT resets", () => {
  const baseMs = Date.parse("2026-12-15T12:30:00Z");
  // Groq Go-style duration string: 2m30s -> +150,000ms
  assert.equal(parseResetHeaderToMs("2m30s", baseMs), baseMs + 150000);
  assert.equal(parseResetHeaderToMs("1h30m", baseMs), baseMs + 5400000);
  // Relative seconds
  assert.equal(parseResetHeaderToMs("45", baseMs), baseMs + 45000);
  // Next 00:00 UTC
  assert.equal(nextUtcMidnightMs(baseMs), Date.parse("2026-12-16T00:00:00Z"));
  // Next 00:00 America/Los_Angeles (in Dec PST = UTC-8, so 08:00 UTC next day)
  assert.equal(nextPacificMidnightMs(baseMs), Date.parse("2026-12-16T08:00:00Z"));
});

test("8. OpenRouter credit balance polling & daily paid USD cap enforces 403 when locked and 402 at budget cap", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-or-"));
  const mockOr = http.createServer((req, res) => {
    if (req.url === "/api/v1/credits") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { total_credits: 10.0, total_usage: 2.35 } }));
      return;
    }
    if (req.url === "/api/v1/key") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: {
            label: "gas-city-key",
            usage: 2.35,
            usage_daily: 0.12,
            usage_weekly: 0.85,
            usage_monthly: 2.35,
            limit: 5.0,
            limit_remaining: 2.65,
          },
        })
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "paid-or-ok" } }],
        usage: { prompt_tokens: 500, completion_tokens: 200, cost: 0.045 },
      })
    );
  });
  const orPort = await startServer(mockOr);

  // 8a. Locked when GC_PAID_DAILY_CAP_USD=0
  const { server: lockedServer } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger1.json"),
    accountsCache: null,
    envOverrides: {
      OPENROUTER_API_KEY: "or-key",
      GC_PAID_DAILY_CAP_USD: "0",
      GC_MOCK_OPENROUTER_BASE_URL: `http://127.0.0.1:${orPort}/api/v1`,
    },
  });
  const lockedPort = await startServer(lockedServer);

  // 8b. Unlocked with $0.05 daily cap
  const { server: cappedServer } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger2.json"),
    envOverrides: {
      OPENROUTER_API_KEY: "or-key",
      GC_PAID_DAILY_CAP_USD: "0.05",
      GC_MOCK_OPENROUTER_BASE_URL: `http://127.0.0.1:${orPort}/api/v1`,
      GC_MOCK_OPENROUTER_API_BASE: `http://127.0.0.1:${orPort}/api/v1`,
    },
  });
  const cappedPort = await startServer(cappedServer);

  try {
    const blockedResp = await fetch(
      `http://127.0.0.1:${lockedPort}/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gc-paid-budget",
          messages: [{ role: "user", content: "test" }],
        }),
      }
    );
    assert.equal(blockedResp.status, 403);

    // First budgeted call costs $0.045 (under $0.05 cap) -> 200 OK
    const okResp = await fetch(
      `http://127.0.0.1:${cappedPort}/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gc-paid-budget",
          messages: [{ role: "user", content: "test" }],
        }),
      }
    );
    assert.equal(okResp.status, 200);
    assert.equal(okResp.headers.get("x-gc-cost-usd"), "0.045000");

    // Check /v1/accounts balance telemetry
    const acctResp = await fetch(`http://127.0.0.1:${cappedPort}/v1/accounts`);
    const acctJson = await acctResp.json();
    assert.equal(acctJson.openrouter.accountCredits.remainingUsd, 7.65);
    assert.equal(acctJson.openrouter.keyScoped.usageDailyUsd, 0.12);

    // Second budgeted call with large max_tokens would exceed remaining $0.005 -> 402 PAID_BUDGET_CAP_REACHED!
    const capHitResp = await fetch(
      `http://127.0.0.1:${cappedPort}/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openrouter/anthropic/claude-sonnet-4",
          max_tokens: 2000,
          messages: [{ role: "user", content: "large request" }],
        }),
      }
    );
    assert.equal(capHitResp.status, 402);
    const capErr = await capHitResp.json();
    assert.equal(capErr.error.code, "PAID_BUDGET_CAP_REACHED");
  } finally {
    await stopServer(lockedServer);
    await stopServer(cappedServer);
    await stopServer(mockOr);
  }
});

test("9. Active model & trainsOnData telemetry populated AND repo contains zero leaked keys or personal account IDs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v12-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/status`);
    const json = await resp.json();
    const groq = json.providers.find((p) => p.id === "groq");
    const google = json.providers.find((p) => p.id === "google");
    assert.equal(groq.trainsOnData, false);
    assert.equal(groq.activeCodingModel, "openai/gpt-oss-120b");
    assert.equal(google.trainsOnData, true);
    assert.equal(google.activeCodingModel, "gemini-2.5-flash");
  } finally {
    await stopServer(server);
  }

  // Scan all git-tracked files in repo for accidental secret patterns or personal 32-hex Cloudflare Account IDs
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const tracked = execFileSync("git", ["ls-files"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(Boolean);

  const secretRe =
    /(gsk_[A-Za-z0-9]{20,}|cfut_[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{25,}|96a3412f01850608c2fdde5be3f51e61)/;
  for (const rel of tracked) {
    if (rel === "test/router.test.mjs") continue;
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.equal(
      secretRe.test(content),
      false,
      `Tracked file '${rel}' failed zero-secret/zero-account-ID portability audit`
    );
  }
});

test("10. Live In-Flight tracker & durable per-project/job Audit History capture gcctx tags mid-flight and post-flight", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v20-aud-"));
  let releaseUpstream;
  const upstreamEntered = new Promise((resolve) => {
    releaseUpstream = resolve;
  });

  let finishResponse;
  const gate = new Promise((resolve) => {
    finishResponse = resolve;
  });

  const mockGroq = http.createServer(async (_req, res) => {
    releaseUpstream();
    await gate;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "tracked-ok" } }],
        usage: { prompt_tokens: 40, completion_tokens: 20 },
      })
    );
  });
  const groqPort = await startServer(mockGroq);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    policiesFilePath: path.join(tmpDir, "policies.json"),
    discoveryFilePath: path.join(tmpDir, "discovery.json"),
    accountsCache: null,
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      GROQ_API_KEY: "test-groq",
      GEMINI_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${groqPort}/openai/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const inflightCall = fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gcctx|project=Gas_City_Tutor|job=gct-429|agent=polecat",
      },
      body: JSON.stringify({
        model: "gc-free-coding",
        messages: [{ role: "user", content: "hello" }],
      }),
    });

    await upstreamEntered;
    const infResp = await fetch(`http://127.0.0.1:${port}/v1/inflight`);
    const infJson = await infResp.json();
    assert.equal(infJson.activeCount, 1);
    assert.equal(infJson.inflight[0].project, "Gas_City_Tutor");
    assert.equal(infJson.inflight[0].job, "gct-429");
    assert.equal(infJson.inflight[0].agent, "polecat");
    assert.equal(infJson.inflight[0].providerId, "groq");
    assert.equal(infJson.inflight[0].trainsOnData, false);

    finishResponse();
    const doneResp = await inflightCall;
    assert.equal(doneResp.status, 200);
    assert.equal(doneResp.headers.get("x-gc-project"), "Gas_City_Tutor");
    assert.equal(doneResp.headers.get("x-gc-job"), "gct-429");

    const afterInf = await (await fetch(`http://127.0.0.1:${port}/v1/inflight`)).json();
    assert.equal(afterInf.activeCount, 0);

    const aud = await (
      await fetch(`http://127.0.0.1:${port}/v1/audit?project=Gas_City_Tutor`)
    ).json();
    assert.equal(aud.totalMatched, 1);
    assert.equal(aud.byProject[0].project, "Gas_City_Tutor");
    assert.equal(aud.byProject[0].zeroTrainRequests, 1);
    assert.equal(aud.entries[0].job, "gct-429");
  } finally {
    finishResponse();
    await stopServer(server);
    await stopServer(mockGroq);
  }
});

test("11. Per-project exclusive policies enforce free-only, subscription-only, paid-api-only, and requireNoDataTraining", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v20-pol-"));
  let googleHits = 0;
  let groqHits = 0;
  let orPaidHits = 0;

  const mockGoogle = http.createServer((_req, res) => {
    googleHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "google" } }] }));
  });
  const mockGroq = http.createServer((_req, res) => {
    groqHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "groq" } }] }));
  });
  const mockOr = http.createServer((_req, res) => {
    orPaidHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "or-paid" } }],
        usage: { prompt_tokens: 50, completion_tokens: 25, cost: 0.001 },
      })
    );
  });

  const gPort = await startServer(mockGoogle);
  const grPort = await startServer(mockGroq);
  const orPort = await startServer(mockOr);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    policiesFilePath: path.join(tmpDir, "policies.json"),
    discoveryFilePath: path.join(tmpDir, "discovery.json"),
    accountsCache: null,
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      GC_PAID_DAILY_CAP_USD: "5.00",
      GEMINI_API_KEY: "gem-key",
      GROQ_API_KEY: "groq-key",
      OPENROUTER_API_KEY: "or-key",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${gPort}/v1beta/openai`,
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${grPort}/openai/v1`,
      GC_MOCK_OPENROUTER_BASE_URL: `http://127.0.0.1:${orPort}/api/v1`,
    },
  });
  const port = await startServer(server);

  try {
    // 1. Set project policies via HTTP API
    await fetch(`http://127.0.0.1:${port}/v1/policies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project: "oss-tutor",
        mode: "free-only",
        requireNoDataTraining: true,
      }),
    });
    await fetch(`http://127.0.0.1:${port}/v1/policies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project: "enterprise-api",
        mode: "paid-api-only",
      }),
    });
    await fetch(`http://127.0.0.1:${port}/v1/policies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project: "vip-sub",
        mode: "subscription-only",
        preferredSubscription: "claude",
      }),
    });

    // oss-tutor (free-only + requireNoDataTraining): blocks paid AND skips Google (trainsOnData=true) -> hits Groq!
    const freeBlockedPaid = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-project": "oss-tutor" },
      body: JSON.stringify({ model: "gc-paid-budget", messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(freeBlockedPaid.status, 403);

    const freeNoTrainOk = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-project": "oss-tutor" },
      body: JSON.stringify({ model: "gc-free-coding", messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(freeNoTrainOk.status, 200);
    assert.equal(googleHits, 0, "requireNoDataTraining must skip Google free tier");
    assert.equal(groqHits, 1);

    // enterprise-api (paid-api-only): auto-upgrades gc-free-coding to paid commercial OpenRouter!
    const paidOnlyOk = await fetch(`http://127.0.0.1:${port}/p/enterprise-api/j/ent-1/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gc-free-coding", messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(paidOnlyOk.status, 200);
    assert.equal(paidOnlyOk.headers.get("x-gc-tier"), "paid-api");
    assert.equal(orPaidHits, 1);

    // vip-sub (subscription-only): blocks token proxy with 403 PROJECT_POLICY_SUBSCRIPTION_ONLY
    const subOnly = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-project": "vip-sub" },
      body: JSON.stringify({ model: "gc-free-coding", messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(subOnly.status, 403);
    const subJson = await subOnly.json();
    assert.equal(subJson.error.code, "PROJECT_POLICY_SUBSCRIPTION_ONLY");
  } finally {
    await stopServer(server);
    await stopServer(mockGoogle);
    await stopServer(mockGroq);
    await stopServer(mockOr);
  }
});

test("12. Role suitability recommender & upstream model discovery retired-ID skipping work end-to-end", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v20-rec-"));
  const { server, discoveryStore } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    policiesFilePath: path.join(tmpDir, "policies.json"),
    discoveryFilePath: path.join(tmpDir, "discovery.json"),
    accountsCache: null,
    envOverrides: {
      GROQ_API_KEY: "groq-key",
    },
  });
  // Simulate live discovery reporting only qwen/qwen3.8-27b active on groq (gpt-oss-120b retired)
  discoveryStore.state.providers.groq = {
    syncedAt: new Date().toISOString(),
    liveModelIds: ["qwen/qwen3.8-27b", "openai/gpt-oss-20b"],
  };
  assert.equal(discoveryStore.isRetiredUpstream("groq", "openai/gpt-oss-120b"), true);
  assert.equal(discoveryStore.isRetiredUpstream("groq", "qwen/qwen3.8-27b"), false);

  const port = await startServer(server);
  try {
    const mayorRec = await (
      await fetch(`http://127.0.0.1:${port}/v1/recommend?role=mayor&noTrain=1`)
    ).json();
    assert.equal(mayorRec.role.id, "mayor");
    assert.equal(mayorRec.enforceNoDataTraining, true);
    assert.ok(mayorRec.comparison.bestFreeReadyNow);
    assert.equal(mayorRec.comparison.bestFreeReadyNow.trainsOnData, false);
    assert.ok(mayorRec.comparison.bestPaidApi.suitabilityScore >= 90);
  } finally {
    await stopServer(server);
  }
});
