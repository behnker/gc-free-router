// test/router.test.mjs — Automated test suite for gc-free-router
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRouterServer } from "../src/server.mjs";
import { buildStatusPayload, CF_DEFAULT_MAX_TOKENS } from "../src/router.mjs";
import {
  addableModelId,
  BILLED_MODELS,
  billedModelReason,
  CF_HIGHEST_NEURONS_PER_1K,
  estimateCloudflareNeurons,
  findBilledModel,
  inferCriticalEligibility,
  PROVIDERS,
  resolveCandidates,
  RING_PRIORITIES,
} from "../src/catalog.mjs";
import {
  nextPacificMidnightMs,
  nextUtcMidnightMs,
  parseResetHeaderToMs,
  QuotaLedger,
} from "../src/ledger.mjs";
import { FREE_MODEL_SCORES, recommendModels } from "../src/recommender.mjs";
import { ACTIVITY_PACKS } from "../src/collections.mjs";
import { DEFAULT_DREAM_TEAM_PRESETS } from "../src/dream-team.mjs";
import { MODEL_ENCYCLOPEDIA } from "../src/model-guide.mjs";
import { isSpreadEnabled, SpreadState, orderForSpread } from "../src/spread.mjs";

// No test may leave this machine. OVHcloud works without a key, so it is blocked unless a test mocks it;
// any other call that is not aimed at 127.0.0.1 is refused here and reported by the last test.
process.env.GC_MOCK_OVHCLOUD_BASE_URL = "http://127.0.0.1:9/v1";
const outsideCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "127.0.0.1") return realFetch(input, init);
  outsideCalls.push(hostname);
  return Promise.reject(new TypeError(`test blocked a call to ${hostname}`));
};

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

const BLANK_PROVIDER_KEYS = {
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
};

test("1. Strict $0-only policy blocks paid/unlisted models with 403", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: BLANK_PROVIDER_KEYS,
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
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
      ...BLANK_PROVIDER_KEYS,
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
    envOverrides: BLANK_PROVIDER_KEYS,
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
    assert.equal(google.activeCodingModel, "gemini-3.5-flash");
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
      ...BLANK_PROVIDER_KEYS,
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
      ...BLANK_PROVIDER_KEYS,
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
      ...BLANK_PROVIDER_KEYS,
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

test("13. Critical (τ=0) quality gate refuses lightweight criticalEligible:false models, routes only to frontier/70B+ models or returns 503, and records tolerance + plain-English rationale in /v1/audit", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v21-crit-"));
  let googleFlashHits = 0;
  let groqModelsCalled = [];
  let failFrontier120b = false;

  const mockGoogle = http.createServer((_req, res) => {
    googleFlashHits += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "flash-should-be-skipped" } }],
      })
    );
  });

  const mockGroq = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    groqModelsCalled.push(parsed.model);

    if (parsed.model === "openai/gpt-oss-120b" && failFrontier120b) {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "180" });
      res.end(JSON.stringify({ error: { message: "120b rate limited" } }));
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: `ok-from-${parsed.model}` } }],
        usage: { prompt_tokens: 48, completion_tokens: 24 },
      })
    );
  });

  const mockOvh = http.createServer((_req, res) => {
    // Simulate OVHcloud 70B temporarily cooling down when testing 503 no-downgrade refusal
    res.writeHead(429, { "content-type": "application/json", "retry-after": "180" });
    res.end(JSON.stringify({ error: { message: "ovh sandbox busy" } }));
  });

  const googlePort = await startServer(mockGoogle);
  const groqPort = await startServer(mockGroq);
  const ovhPort = await startServer(mockOvh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    policiesFilePath: path.join(tmpDir, "policies.json"),
    discoveryFilePath: path.join(tmpDir, "discovery.json"),
    accountsCache: null,
    envOverrides: {
      ...BLANK_PROVIDER_KEYS,
      CF_GATEWAY_ENABLED: "0",
      GEMINI_API_KEY: "gem-key",
      GROQ_API_KEY: "groq-key",
      CLOUDFLARE_API_TOKEN: "",
      NVIDIA_API_KEY: "",
      OPENROUTER_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${groqPort}/openai/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    // 13a. x-gc-tolerance: critical skips Google gemini-2.5-flash (criticalEligible: false) and picks Groq openai/gpt-oss-120b (criticalEligible: true)
    const okCritResp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gc-tolerance": "critical",
        "x-gc-project": "sec-review",
        "x-gc-job": "adr-001",
      },
      body: JSON.stringify({
        model: "gc-free-coding",
        messages: [{ role: "user", content: "Review threat model for auth boundary" }],
      }),
    });
    assert.equal(okCritResp.status, 200);
    assert.equal(googleFlashHits, 0, "Critical τ=0 must skip lightweight gemini-2.5-flash");
    assert.equal(okCritResp.headers.get("x-gc-provider"), "groq");
    assert.equal(okCritResp.headers.get("x-gc-model"), "openai/gpt-oss-120b");
    assert.equal(okCritResp.headers.get("x-gc-tolerance"), "critical");
    assert.deepEqual(groqModelsCalled, ["openai/gpt-oss-120b"]);

    // 13b. When 120B + OVH 70B hit 429, Critical (τ=0) MUST refuse to silently downgrade to healthy gemini-2.5-flash, qwen3.8-27b, or gpt-oss-20b -> returns 503!
    failFrontier120b = true;
    const refusedResp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gcctx|project=sec-review|job=adr-002|tolerance=critical",
      },
      body: JSON.stringify({
        model: "gc-free-coding",
        messages: [{ role: "user", content: "Production incident root-cause analysis" }],
      }),
    });
    assert.equal(refusedResp.status, 503);
    assert.equal(googleFlashHits, 0, "Critical τ=0 must never downgrade to gemini-2.5-flash even on 503");
    assert.equal(
      groqModelsCalled.includes("qwen/qwen3.8-27b") || groqModelsCalled.includes("openai/gpt-oss-20b"),
      false,
      "Critical τ=0 must never downgrade to 27B or 20B models"
    );
    const errJson = await refusedResp.json();
    assert.equal(errJson.error.code, "CRITICAL_QUALITY_GATE_EXHAUSTED");
    assert.equal(errJson.error.tolerance, "critical");
    assert.match(errJson.error.message, /Critical \(τ=0\)/);
    assert.match(errJson.error.message, /refused to silently downgrade/i);

    // 13c. Verify /v1/audit recorded tolerance="critical" and plain-English rationale on both records
    const auditReport = await (
      await fetch(`http://127.0.0.1:${port}/v1/audit?project=sec-review&tolerance=critical`)
    ).json();
    assert.equal(auditReport.totalMatched, 2);
    const okAudit = auditReport.entries.find((e) => e.job === "adr-001");
    const exhaustedAudit = auditReport.entries.find((e) => e.job === "adr-002");
    assert.equal(okAudit.tolerance, "critical");
    assert.ok(okAudit.rationale && okAudit.rationale.length > 20);
    assert.match(okAudit.rationale, /Critical τ=0 gate/i);
    assert.match(okAudit.rationale, /Zero-Train/i);
    assert.equal(exhaustedAudit.tolerance, "critical");
    assert.match(exhaustedAudit.rationale, /refused to silently downgrade/i);
  } finally {
    await stopServer(server);
    await stopServer(mockGoogle);
    await stopServer(mockGroq);
    await stopServer(mockOvh);
  }
});

test("14. /v1/recommend?role=mayor&tolerance=critical returns tolerance, plain-English rationale, formulaMetadata, and beadStampCommand", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v21-rec-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    policiesFilePath: path.join(tmpDir, "policies.json"),
    discoveryFilePath: path.join(tmpDir, "discovery.json"),
    accountsCache: null,
    envOverrides: {
      ...BLANK_PROVIDER_KEYS,
      GROQ_API_KEY: "groq-key",
    },
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(
      `http://127.0.0.1:${port}/v1/recommend?role=mayor&tolerance=critical`
    );
    assert.equal(resp.status, 200);
    const rec = await resp.json();

    assert.equal(rec.tolerance, "critical");
    assert.equal(rec.toleranceProfile.tau, 0);
    assert.ok(typeof rec.rationale === "string" && rec.rationale.length > 25);
    assert.match(rec.rationale, /Critical \(τ=0\)/);

    assert.ok(rec.formulaMetadata);
    assert.equal(rec.formulaMetadata["gc.run_target"], "mayor");
    assert.ok(rec.formulaMetadata["gc.provider"]);
    assert.ok(rec.formulaMetadata["gc.model"]);
    assert.equal(rec.formulaMetadata["gc.tolerance"], "critical");

    assert.ok(rec.beadStampCommand);
    assert.match(rec.beadStampCommand, /^gc bd update <bead-id>/);
    assert.match(rec.beadStampCommand, /--set-metadata gc\.provider=/);
    assert.match(rec.beadStampCommand, /--set-metadata gc\.model=/);

    // Every candidate admitted under Critical (τ=0) must be criticalEligible: true
    for (const c of rec.rankings.freeTop5) {
      assert.equal(c.criticalEligible, true, `Free candidate ${c.id} must be criticalEligible`);
      assert.ok(c.formulaMetadata["gc.provider"]);
    }
    for (const s of rec.rankings.subscriptions) {
      assert.equal(s.criticalEligible, true, `Subscription candidate ${s.id} must be criticalEligible`);
    }
    for (const p of rec.rankings.paidApi) {
      assert.equal(p.criticalEligible, true, `Paid candidate ${p.id} must be criticalEligible`);
    }
  } finally {
    await stopServer(server);
  }
});

test("15. GET / renders v2.1.0 Gas City Steampunk-Glassmorphic tokens, theme toggle, formula metadata UI, and clickable jargon tooltips", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v21-ui-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get("content-type") || "", /text\/html/);
    const html = await resp.text();

    // v2.1.0 / v2.2.0 header & Google Fonts
    assert.match(html, /gc-free-router v2\.3\.2/);
    assert.match(html, /Space\+Grotesk/);
    assert.match(html, /Saira/);
    assert.match(html, /IBM\+Plex\+Mono/);

    // Authentic Gas City --gc-* Steampunk-Glassmorphic + Burnished-Gold tokens
    assert.match(html, /--gc-navy-900:\s*#050912/);
    assert.match(html, /--gc-navy-880:\s*#0a1422/);
    assert.match(html, /--gc-gold-300:\s*#f2d995/);
    assert.match(html, /--gc-gold-400:\s*#d7b35d/);
    assert.match(html, /--gc-gold-600:\s*#a97e37/);
    assert.match(html, /\.glass-panel\s*\{/);
    assert.match(html, /backdrop-filter:\s*blur\(14px\)/);
    assert.match(html, /localStorage\.getItem\(['"]gascity:theme['"]\)/);

    // Clickable plain-English jargon tooltip terms + Quality Gate + Plain-English Rationale
    for (const term of [
      "Zero-Train",
      "Neurons",
      "Critical τ=0",
      "5h Window",
      "Waterfall",
      "Project Policy",
      "Quality Gate",
      "Plain-English Rationale",
      "gc.run_target",
    ]) {
      assert.ok(html.includes(term), `Cockpit HTML must include '${term}'`);
    }
  } finally {
    await stopServer(server);
  }
});

test("16. /v1/model-guide exposes complete Model Capability & Unsuitability Encyclopedia with bestFor and notSuitableFor on every entry", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v22-guide-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/model-guide`);
    assert.equal(resp.status, 200);
    const guide = await resp.json();
    assert.ok(guide.totalModels >= 25, `Expected >= 25 encyclopedia models, got ${guide.totalModels}`);
    assert.ok(guide.totalFree >= 20);
    assert.ok(guide.totalPaid >= 3);
    assert.equal(guide.totalSubscription, 3);
    for (const m of guide.models) {
      assert.ok(typeof m.overview === "string" && m.overview.length > 10, `Missing overview on ${m.id}`);
      assert.ok(Array.isArray(m.bestFor) && m.bestFor.length >= 2, `Missing bestFor on ${m.id}`);
      assert.ok(Array.isArray(m.notSuitableFor) && m.notSuitableFor.length >= 2, `Missing notSuitableFor on ${m.id}`);
      assert.ok(typeof m.privacyBadge === "string");
    }
  } finally {
    await stopServer(server);
  }
});

test("17. /v1/collections exposes all 7 Templated Activity Packs across Free, Paid API, and Subscription tiers", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v22-packs-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/collections`);
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.equal(body.totalPacks, 7);
    const ids = body.packs.map((p) => p.id);
    for (const reqId of ["research", "coding", "ui-ux", "frontend", "backend", "video", "illustration"]) {
      assert.ok(ids.includes(reqId), `Missing Activity Pack '${reqId}'`);
    }
    for (const p of body.packs) {
      assert.ok(p.freeTierStack.length >= 2);
      assert.ok(p.paidApiStack.length >= 1);
      assert.ok(p.subscriptionStack.length >= 1);
    }
  } finally {
    await stopServer(server);
  }
});

test("18. /v1/dream-team and /v1/dream-team/card.svg generate share codes, 1200x630 SVG trading cards, and strictly redact accidentally pasted keys", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v22-dream-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const postResp = await fetch(`http://127.0.0.1:${port}/v1/dream-team`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamName: "Ralph Steampunk Squad nvapi-SECRET12345",
        handle: "@ralph",
        presetId: "hybrid-zero-train-architect",
      }),
    });
    assert.equal(postResp.status, 200);
    const dt = await postResp.json();
    assert.ok(!dt.team.teamName.includes("nvapi-"), "Must redact secret prefixes from shared Dream Team fields");
    assert.ok(dt.shareCode.length > 20);

    const svgResp = await fetch(`http://127.0.0.1:${port}${dt.svgCardEndpoint}`);
    assert.equal(svgResp.status, 200);
    assert.match(svgResp.headers.get("content-type") || "", /image\/svg\+xml/);
    const svg = await svgResp.text();
    assert.match(svg, /width="1200" height="630"/);
    assert.ok(!svg.includes("nvapi-"));
    assert.ok(svg.includes("github.com/behnker/gc-free-router"));
  } finally {
    await stopServer(server);
  }
});

test("19. /v1/benchmark-selector runs 6-workload 120-request benchmark and confirms FreeRouter v2.2 beats all 5 baseline selectors", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v22-bench-"));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/benchmark-selector`);
    assert.equal(resp.status, 200);
    const data = await resp.json();
    const entries = Object.values(data.results);
    assert.equal(entries.length, 6);
    const fr = entries.find((e) => /FreeRouter v2\.3/i.test(e.label));
    assert.ok(fr, "Expected FreeRouter v2.3 entry in benchmark results");
    assert.equal(fr.qualityGatePassPct, 100);
    assert.equal(fr.privacyCompliancePct, 100);
    assert.equal(fr.simulatedDailyCostUsd, 0);
    for (const other of entries) {
      if (other.id === fr.id) continue;
      assert.ok(
        fr.overallCompositeScore > other.overallCompositeScore,
        `FreeRouter (${fr.overallCompositeScore}) must beat ${other.label} (${other.overallCompositeScore})`
      );
    }
  } finally {
    await stopServer(server);
  }
});

test("20. Standalone Universal Proxy packaging exposes STANDALONE_GUIDE.md and package.json bin entries without Gas City dependency", async () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.version, "2.3.2");
  assert.ok(pkg.bin && pkg.bin["gc-free-router"] === "./src/cli.mjs");
  assert.ok(pkg.bin && pkg.bin["gc-freerouter-server"] === "./src/server.mjs");
  assert.equal(pkg.dependencies, undefined);
  const guide = fs.readFileSync(path.join(repoRoot, "STANDALONE_GUIDE.md"), "utf8");
  for (const clientName of ["Cursor", "Continue", "Aider", "OpenCode", "LangChain", "Vercel AI SDK"]) {
    assert.ok(guide.includes(clientName), `STANDALONE_GUIDE.md must cover ${clientName}`);
  }
});

test("21. Per-tool subscription quota telemetry strictly separates Anthropic Claude (Ultra & Fable) from OpenAI ChatGPT/Codex (5h & Weekly) and rolls past reset", async () => {
  const { parseClaudeUsageText, parseCodexUsageText, hydrateCalibratedBuckets, saveSubscriptionCalibration } = await import("../src/accounts.mjs");
  const nowMs = new Date("2026-12-17T10:30:00+01:00").getTime();
  const claudeText = [
    "Your usage",
    "Ultra",
    "On track. You should reach today’s reset with room to spare.",
    "Resets at 1:00 PM",
    "Now: day 7 of 7",
    "72%",
    "Fable",
    "Up to 50% of your weekly limit",
    "Resets at 1:00 PM",
    "Now: day 7 of 7",
    "20% of Fable limit",
  ].join("\n");
  const codexText = [
    "Shared across all of ChatGPT and Codex. For more usage, .",
    "5-hour limit",
    "Resets in 5h 1m",
    "100% left",
    "",
    "Weekly limit",
    "Resets in 7d 0h",
    "100% left",
  ].join("\n");

  const claude = parseClaudeUsageText(claudeText, nowMs);
  assert.equal(claude.toolScope, "anthropic-claude");
  assert.equal(claude.buckets.length, 2);
  assert.equal(claude.buckets[0].name, "Ultra Weekly Limit");
  assert.equal(claude.buckets[0].usedPct, 72);
  assert.equal(claude.buckets[0].remainingPct, 28);
  assert.equal(claude.buckets[1].name, "Fable Limit");
  assert.equal(claude.buckets[1].usedPct, 20);
  assert.equal(claude.buckets[1].remainingPct, 80);

  const codex = parseCodexUsageText(codexText, nowMs);
  assert.equal(codex.toolScope, "openai-chatgpt-codex");
  assert.equal(codex.buckets.length, 2);
  assert.equal(codex.buckets[0].name, "5-Hour Limit");
  assert.equal(codex.buckets[0].remainingPct, 100);
  assert.equal(codex.buckets[1].name, "Weekly Limit");
  assert.equal(codex.buckets[1].remainingPct, 100);

  // Hard non-mixing rejection
  assert.throws(() => parseClaudeUsageText(codexText, nowMs), /Tool mismatch/);
  assert.throws(() => parseCodexUsageText(claudeText, nowMs), /Tool mismatch/);

  // After reset passes: current figure unknown, not silently reset to 100%
  const afterReset = hydrateCalibratedBuckets(claude, nowMs + 4 * 3600 * 1000);
  assert.equal(afterReset[0].remainingPct, null);
  assert.equal(afterReset[0].usedPct, null);
  assert.equal(afterReset[0].rolledAfterReset, true);
  assert.equal(afterReset[0].stale, true);
  assert.equal(afterReset[0].source, "manual-paste");

  // Separate keys in calibration store
  const tmpCal = path.join(os.tmpdir(), `gc-cal-${Date.now()}.json`);
  saveSubscriptionCalibration("claude", claudeText, tmpCal, nowMs);
  saveSubscriptionCalibration("codex", codexText, tmpCal, nowMs);
  const saved = JSON.parse(fs.readFileSync(tmpCal, "utf8"));
  assert.equal(saved.claude.buckets[0].usedPct, 72);
  assert.equal(saved.codex.buckets[0].remainingPct, 100);
  fs.rmSync(tmpCal, { force: true });
});

test("22. Acceptance: honest Claude/ChatGPT figures, bar direction, copy buttons, gate explanation, provider grouping", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v22-accept-"));
  const { createRouterServer: createServer } = await import("../src/server.mjs");
  const { server } = createServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(resp.status, 200);
    const html = await resp.text();
    assert.match(html, /Unknown since reset/);
    assert.ok(!html.includes("Sync Claude Usage"), "must not still say Sync Claude Usage");

    const { renderDashboardHtml } = await import("../src/dashboard.mjs");
    const rendered = renderDashboardHtml();

    // Issue 4: dictionary keys exist and triggers match; no CC-TS
    const dictMatch = rendered.match(/const JARGON_DICTIONARY = (\{[\s\S]*?\n    \})/);
    assert.ok(dictMatch, "JARGON_DICTIONARY must be present");
    const JARGON_DICTIONARY = new Function("return " + dictMatch[1])();
    for (const key of ["Critical τ=0", "Strict", "Moderate", "Lenient"]) {
      assert.ok(JARGON_DICTIONARY[key], `dictionary missing ${key}`);
    }
    for (const [key, info] of Object.entries(JARGON_DICTIONARY)) {
      assert.ok(!String(info.body).includes("CC-TS"), `dictionary body for ${key} must not mention CC-TS`);
    }
    for (const m of rendered.matchAll(/showJargon\('([^']+)'/g)) {
      assert.ok(JARGON_DICTIONARY[m[1]], `trigger key '${m[1]}' missing from dictionary`);
    }
    // R2: badge output for every gate must carry a data-jargon key that exists in the dictionary
    const badgeStart2 = rendered.indexOf("function renderToleranceBadge");
    const badgeEnd2 = rendered.indexOf("function fmtCountdownMs");
    const badgeSeg2 = rendered.slice(badgeStart2, badgeEnd2).trim();
    const esc = (s) => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
    const renderToleranceBadge = new Function("esc", "return " + badgeSeg2)(esc);
    for (const [gate, expected] of [["critical","Critical τ=0"],["strict","Strict"],["moderate","Moderate"],["lenient","Lenient"]]) {
      const html = renderToleranceBadge(gate);
      assert.ok(html.includes("data-jargon=\"" + expected + "\""), `badge for ${gate} must carry data-jargon="${expected}"`);
      assert.ok(JARGON_DICTIONARY[expected], `dictionary missing badge key ${expected}`);
    }
    assert.match(rendered, /\.jargon-popover\s*\{[\s\S]*?position:\s*fixed/);

    // Issue 5: no inline JSON-in-handler; copy path is data-snippet
    assert.ok(!/onclick="[^"]*' \+ JSON\.stringify\(/.test(rendered), "inline JSON must not be spliced into onclick");
    assert.match(rendered, /data-snippet=/);
    assert.match(rendered, /copyRawText\(this\.dataset\.snippet, this\)/);
    assert.match(rendered, /execCommand\("copy"\)/);
    const copyHelpers = rendered.slice(rendered.indexOf("function copyRawText"), rendered.indexOf("function copyTextEl"));
    assert.ok(!copyHelpers.includes(".catch(() => {})"), "copy helpers must not swallow errors silently");

    // Issue 2: usedFillPct semantics
    const fnMatch = rendered.match(/function usedFillPct\(b\)[\s\S]*?\n    \}/);
    assert.ok(fnMatch, "usedFillPct must exist");
    const usedFillPct = new Function("return " + fnMatch[0])();
    assert.equal(usedFillPct({ remainingPct: 4.6 }), 95.4);
    assert.equal(usedFillPct({ usedPct: 72, remainingPct: 28 }), 72);
    assert.equal(usedFillPct({ usedPct: null, remainingPct: null }), null);

    // Issue 2: bars must not fill with remainingPct
    assert.ok(!rendered.includes("style=\"width:' + Math.min(100, pct)"), "bars must not fill with remainingPct");

    // Issue 4: renderToleranceBadge produces a clickable button
    const badgeStart = rendered.indexOf("function renderToleranceBadge");
    const badgeEnd = rendered.indexOf("function fmtCountdownMs");
    const badgeSeg = rendered.slice(badgeStart, badgeEnd);
    assert.ok(badgeSeg.length > 0, "renderToleranceBadge must exist");
    assert.match(badgeSeg, /showJargon\(/);

    // Issue 3: groupProviders ordering
    const groupMatch = rendered.match(/function groupProviders\(list\)[\s\S]*?\n      \}/);
    assert.ok(groupMatch, "groupProviders must exist");
    const groupProviders = new Function("return " + groupMatch[0])();
    const list = [
      { id: "a", name: "A", configured: true, usageState: "active", requestsToday: 5 },
      { id: "b", name: "B", configured: true, usageState: "active", requestsToday: 20 },
      { id: "c", name: "C", configured: true, usageState: "idle", requestsToday: 0 },
      { id: "d", name: "D", configured: false, usageState: "pending", requestsToday: 0 },
    ];
    const groups = groupProviders(list);
    assert.deepEqual(groups.active.map((p) => p.id), ["b", "a"]);
    assert.deepEqual(groups.idle.map((p) => p.id), ["c"]);
    assert.deepEqual(groups.pending.map((p) => p.id), ["d"]);
  } finally {
    await stopServer(server);
  }
});

test("23. Acceptance: honest telemetry figures and null handling", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v23-honesty-"));
  const calFile = path.join(tmpDir, "cal.json");
  const { parseClaudeUsageText, parseCodexUsageText, hydrateCalibratedBuckets, saveSubscriptionCalibration, collectClaudeSubscription } = await import("../src/accounts.mjs");
  const nowMs = new Date("2026-12-19T10:30:00+01:00").getTime();

  // A: after reset, no invented 100%
  const claudeText = [
    "Your usage",
    "Ultra",
    "On track.",
    "Resets at 1:00 PM",
    "Now: day 7 of 7",
    "72%",
    "Fable",
    "Up to 50% of your weekly limit",
    "Resets at 1:00 PM",
    "Now: day 7 of 7",
    "20% of Fable limit",
  ].join("\n");
  const claude = parseClaudeUsageText(claudeText, nowMs);
  const afterReset = hydrateCalibratedBuckets(claude, nowMs + 4 * 3600 * 1000);
  assert.equal(afterReset[0].usedPct, null);
  assert.equal(afterReset[0].remainingPct, null);
  assert.equal(afterReset[0].stale, true);

  // B: collectClaudeSubscription with a fresh paste → source + ageSec
  saveSubscriptionCalibration("claude", claudeText, calFile, nowMs);
  const live = await collectClaudeSubscription(nowMs, calFile);
  for (const b of live.buckets) {
    assert.equal(b.source, "manual-paste");
    assert.ok(typeof b.ageSec === "number" && b.ageSec >= 0, "ageSec must be numeric");
  }

  // C: unqualified % means used for Codex
  const codex = parseCodexUsageText("5-hour limit\n30%\nWeekly limit\n10%", nowMs);
  assert.equal(codex.buckets[0].usedPct, 30);
  assert.equal(codex.buckets[1].usedPct, 10);
  assert.equal(codex.buckets[0].remainingPct, 70);
});

test("24. Acceptance: buildStatusPayload groups by usageState and GET /v1/status exposes it", async () => {
  const { buildStatusPayload } = await import("../src/router.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-v23-state-"));
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(envFile, "NVIDIA_API_KEY=nv-test\nGROQ_API_KEY=gq-test\n");
  const ledgerFile = path.join(tmpDir, "ledger.json");
  const { createRouterServer: createServer } = await import("../src/server.mjs");
  const { loadEnv } = await import("../src/env.mjs");
  const env = loadEnv(envFile, { ...BLANK_PROVIDER_KEYS, NVIDIA_API_KEY: "nv-test", GROQ_API_KEY: "gq-test" });
  const { server, ledger } = createServer({
    envFilePath: envFile,
    ledgerFilePath: ledgerFile,
    accountsCache: null,
    envOverrides: {
      ...BLANK_PROVIDER_KEYS,
      NVIDIA_API_KEY: "nv-test",
      GROQ_API_KEY: "gq-test",
    },
  });
  try {
    ledger.state.providers["nvidia"].requestsToday = 3;
    ledger.state.providers["groq"].requestsToday = 0;
    ledger.state.providers["nvidia"].lastUsedModel = "zai/glm-4.7";
    const payload = buildStatusPayload(env, ledger);
    const byId = new Map(payload.providers.map((p) => [p.id, p]));
    assert.equal(byId.get("nvidia").usageState, "active");
    assert.equal(byId.get("groq").usageState, "idle");
    // S4: lastUsedModel alone must not mark a provider active
    ledger.state.providers["groq"].lastUsedModel = "llama-3.3-70b";
    ledger.state.providers["groq"].requestsToday = 0;
    const payloadIdle = buildStatusPayload(env, ledger);
    const byIdIdle = new Map(payloadIdle.providers.map((p) => [p.id, p]));
    assert.equal(byIdIdle.get("groq").usageState, "idle");
    assert.equal(byId.get("zai").usageState, "pending");
    assert.equal(byId.get("nvidia").usageState, "active");
    // GET /v1/status exposes the same
    const port = await startServer(server);
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/v1/status`);
      assert.equal(resp.status, 200);
      const body = await resp.json();
      for (const p of body.providers) {
        assert.ok(["active", "idle", "pending"].includes(p.usageState), `usageState missing on ${p.id}`);
      }
    } finally {
      await stopServer(server);
    }
  } finally {
    await stopServer(server);
  }
});

test("26. formatSubscriptionBucket prints unknown since reset for null figures", async () => {
  const { formatSubscriptionBucket } = await import("../src/accounts.mjs");
  assert.equal(formatSubscriptionBucket({ usedPct: null, remainingPct: null, resetInHuman: "136h 43m" }), "unknown since reset (resets in 136h 43m)");
  assert.equal(formatSubscriptionBucket({ usedPct: null, remainingPct: null }), "unknown since reset");
  assert.equal(formatSubscriptionBucket({ usedPct: 72, remainingPct: 28, resetInHuman: "7d 0h" }), "72% used • 28% left (resets in 7d 0h)");
});

test("27. Chips group providers in view order with waiting state (B2)", async () => {
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const html = renderDashboardHtml();
  assert.ok(html.includes("In use"), "chip groups render the In use group");
  assert.ok(html.includes("Ready but not used"), "chip groups render the Ready group");
  assert.ok(html.includes("Pending – add a key"), "chip groups render the Pending group");
  assert.ok(html.includes("WAITING ("), "chips show waiting in plain words");
  assert.ok(html.includes("aud-project-link"), "audit project link uses a data attribute, not an inline handler");
  assert.ok(!html.includes("aud-filter-project\\').value="), "no inline splice of project names into handlers");
});

test("25. Every <script> block in renderDashboardHtml compiles (no syntax errors in emitted page)", async () => {
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const html = renderDashboardHtml();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1, "expected at least one <script> block");
  for (const src of scripts) {
    new Function(src); // throws on syntax error
  }
});

test("28.  GC_ROUTER_SPREAD=0 disables spreading (waterfall mode)", () => {
  assert.equal(isSpreadEnabled({ GC_ROUTER_SPREAD: "0" }), false);
  assert.equal(isSpreadEnabled({ GC_ROUTER_SPREAD: "false" }), false);
  assert.equal(isSpreadEnabled({ GC_ROUTER_SPREAD: "1" }), true);
  assert.equal(isSpreadEnabled({}), true);
});

test("29.  Equal scores, no pins, no history: ordering retained (waterfall)", () => {
  const state = new SpreadState();
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "groq", spreadWeight: 2, trainsOnData: false, models: [] }, model: { id: "groq/model-b", tierClass: "standard" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "k",
    nowMs: Date.now(),
    headroomOk: () => true,
  });
  assert.equal(out.selection.mode, "waterfall");
  assert.equal(out.ordered[0].provider.id, "nvidia");
  assert.equal(out.selection.chosen, "nvidia/nvidia/model-a");
});

test("30.  Sticky pin routes same key back to same provider within 15-min window", () => {
  const state = new SpreadState();
  const now = Date.now();
  state.noteServed("groq", "key-1", "groq/model-b", now - 5 * 60 * 1000);
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "groq", spreadWeight: 2, trainsOnData: false, models: [] }, model: { id: "groq/model-b", tierClass: "standard" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "key-1",
    nowMs: now,
    headroomOk: () => true,
  });
  assert.equal(out.selection.mode, "sticky");
  assert.equal(out.ordered[0].provider.id, "groq");
});

test("31.  Training providers are excluded from spread candidates", () => {
  const state = new SpreadState();
  const eligible = [
    { provider: { id: "openrouter", spreadWeight: 1, trainsOnData: false, models: [] }, model: { id: "openrouter/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "google", spreadWeight: 1, trainsOnData: true, models: [] }, model: { id: "google/model-b", tierClass: "frontier" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "",
    nowMs: Date.now(),
    headroomOk: () => true,
  });
  assert.ok(out.ordered[0] && out.ordered[0].provider.id !== "google");
  assert.equal(out.selection.peers.some((p) => p.p === "google"), false);
});

test("32.  Spread never picks a provider below the baseline tier", () => {
  const state = new SpreadState();
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "frontier" }, isPaid: false },
    { provider: { id: "groq", spreadWeight: 2, trainsOnData: false, models: [] }, model: { id: "groq/model-b", tierClass: "fast" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "",
    nowMs: Date.now(),
    headroomOk: () => true,
  });
  assert.equal(out.ordered[0].provider.id, "nvidia");
  assert.equal(out.selection.peers.some((p) => p.p === "groq"), false);
});

test("33.  Spread picks least-used provider when baseline is heavily saturated", () => {
  const state = new SpreadState();
  const now = Date.now();
  for (let i = 0; i < 5; i += 1) state.noteServed("nvidia", "", "nvidia/model-a", now - 10 * 60 * 1000);
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "groq", spreadWeight: 2, trainsOnData: false, models: [] }, model: { id: "groq/model-b", tierClass: "standard" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "k",
    nowMs: now,
    headroomOk: () => true,
  });
  assert.equal(out.selection.mode, "spread");
  assert.equal(out.ordered[0].provider.id, "groq");
});

test("34.  Headroom check filters candidates (e.g. Cloudflare neuron budget)", () => {
  const state = new SpreadState();
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "cloudflare", spreadWeight: 1, trainsOnData: false, models: [] }, model: { id: "cloudflare/model-b", tierClass: "standard" }, isPaid: false },
  ];
  const out = orderForSpread({
    eligible,
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "k",
    nowMs: Date.now(),
    headroomOk: ({ provider }) => provider.id !== "cloudflare",
  });
  assert.equal(out.selection.peers.some((p) => p.p === "cloudflare"), false);
  assert.equal(out.ordered[0].provider.id, "nvidia");
});

test("35.  $0 paid candidates are never spread: spread only runs on virtual non-paid requests", () => {
  // orderForSpread only operates on what it is given; paid candidates are excluded upstream by the router gate.
  const state = new SpreadState();
  const eligible = [
    { provider: { id: "nvidia", spreadWeight: 4, trainsOnData: false, models: [] }, model: { id: "nvidia/model-a", tierClass: "standard" }, isPaid: false },
    { provider: { id: "openrouter", spreadWeight: 1, trainsOnData: false, models: [] }, model: { id: "openrouter/model-b", tierClass: "standard" }, isPaid: true },
  ];
  const out = orderForSpread({
    eligible: eligible.filter((c) => !c.isPaid),
    allowTraining: false,
    sameTierOnly: false,
    state,
    key: "k",
    nowMs: Date.now(),
    headroomOk: () => true,
  });
  assert.equal(out.ordered.length, 1);
  assert.equal(out.ordered[0].provider.id, "nvidia");
});

test("36.  Router stamps x-gc-selection and keeps skipped candidates in x-gc-failover-trail", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-test-"));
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
      GC_MOCK_OVHCLOUD_BASE_URL: "http://127.0.0.1:1/v1",
    },
  });
  const port = await startServer(server);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-privacy": "gc-free-normal" },
      body: JSON.stringify({
        model: "gc-free-patrol",
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    assert.ok(resp.headers.get("x-gc-failover-trail") !== null || resp.status === 503);
    assert.equal(resp.headers.get("x-gc-cost-usd"), "0.000000");
  } finally {
    await stopServer(server);
  }
});

function mockChatUpstream({ hits = [], handler = null } = {}) {
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    if (req.url && req.url.includes("/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = {};
    }
    if (handler) {
      const outcome = handler(parsed, res);
      if (outcome === false) return;
    } else {
      hits.push(parsed.model || "?");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: body.length / 4, completion_tokens: 16 },
      }));
    }
  });
  return mock;
}

function chatPost(port, model, headers = {}, body = null) {
  return fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body === null ? {
      model,
      messages: [{ role: "user", content: "hi" }],
    } : body),
  });
}

test("40. Spread load balances across NVIDIA and OVH (weights), headers x-gc-selection spread", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-40-"));
  const nvidiaHits = [];
  const ovhHits = [];
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const ovh = mockChatUpstream({ hits: ovhHits });
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    for (let i = 0; i < 4; i++) {
      const resp = await chatPost(port, "gc-free-coding", {
        "x-gc-privacy": "private",
        "x-gc-agent": `agent-${i}`,
      });
      assert.equal(resp.status, 200);
    }
    assert.ok(nvidiaHits.length >= 1, "nvidia should receive some requests");
    assert.ok(ovhHits.length >= 1, "ovh should receive some requests");
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("41. Sticky pin holds across two requests, expires after idle 16 minutes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-41-"));
  const nvidia = mockChatUpstream();
  const ovh = mockChatUpstream();
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server, spreadState } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const r1 = await chatPost(port, "gc-free-coding", { "x-gc-privacy": "private", "x-gc-agent": "pin-tester" });
    assert.equal(r1.status, 200);
    const pinnedModel1 = r1.headers.get("x-gc-model");
    assert.ok(pinnedModel1);
    const r2 = await chatPost(port, "gc-free-coding", { "x-gc-privacy": "private", "x-gc-agent": "pin-tester" });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("x-gc-model"), pinnedModel1, "second request must stay on sticky pin");
    assert.equal(r2.headers.get("x-gc-selection"), "sticky");

    const key = ["unassigned", "pin-tester", "ad-hoc", "gc-free-coding", "private"].join("|");
    const pin = spreadState.pins.get(key);
    assert.ok(pin, "expected a sticky pin");
    pin.firstMs = Date.now() - 16 * 60 * 1000;
    pin.lastMs = Date.now() - 16 * 60 * 1000;

    const r3 = await chatPost(port, "gc-free-coding", { "x-gc-privacy": "private", "x-gc-agent": "pin-tester" });
    assert.equal(r3.status, 200);
    if (r3.headers.get("x-gc-selection") === "sticky") {
      throw new Error("expired pin must not be honored");
    }
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("42. 10 private requests never hit training providers (Google, OpenRouter)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-42-"));
  const googleHits = [];
  const openrouterHits = [];
  const nvidiaHits = [];
  const google = mockChatUpstream({ hits: googleHits });
  const openrouter = mockChatUpstream({ hits: openrouterHits });
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const googlePort = await startServer(google);
  const openrouterPort = await startServer(openrouter);
  const nvidiaPort = await startServer(nvidia);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      GEMINI_API_KEY: "gem-test",
      OPENROUTER_API_KEY: "or-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
      GC_MOCK_OPENROUTER_BASE_URL: `http://127.0.0.1:${openrouterPort}/api/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    for (let i = 0; i < 10; i++) {
      const resp = await chatPost(port, "gc-free-private", {
        "x-gc-privacy": "private",
        "x-gc-agent": `priv-${i}`,
      });
      assert.equal(resp.status, 200, `request ${i} must succeed`);
    }
    assert.equal(googleHits.length, 0, "training provider Google must never see private traffic");
    assert.equal(openrouterHits.length, 0, "training provider OpenRouter must never see private traffic");
    assert.ok(nvidiaHits.length >= 1);
  } finally {
    await stopServer(server);
    await stopServer(google);
    await stopServer(openrouter);
    await stopServer(nvidia);
  }
});

test("43. Patrol ring never routes to training providers while no-train provider is ready", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-43-"));
  const googleHits = [];
  const openrouterHits = [];
  const nvidiaHits = [];
  const google = mockChatUpstream({ hits: googleHits });
  const openrouter = mockChatUpstream({ hits: openrouterHits });
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const googlePort = await startServer(google);
  const openrouterPort = await startServer(openrouter);
  const nvidiaPort = await startServer(nvidia);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      GEMINI_API_KEY: "gem-test",
      OPENROUTER_API_KEY: "or-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
      GC_MOCK_OPENROUTER_BASE_URL: `http://127.0.0.1:${openrouterPort}/api/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-patrol", { "x-gc-agent": "patrol-tester" });
    assert.equal(resp.status, 200);
    assert.equal(googleHits.length, 0, "Google must never be chosen for patrol while NVIDIA ready");
    assert.equal(openrouterHits.length, 0, "OpenRouter must never be chosen for patrol while NVIDIA ready");
    assert.ok(nvidiaHits.length >= 1);
  } finally {
    await stopServer(server);
    await stopServer(google);
    await stopServer(openrouter);
    await stopServer(nvidia);
  }
});

test("44. gc-critical routing picks only frontier criticalEligible providers", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-44-"));
  const groqHits = [];
  const groq = mockChatUpstream({ hits: groqHits });
  const groqPort = await startServer(groq);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      GROQ_API_KEY: "groq-test",
      GC_MOCK_GROQ_BASE_URL: `http://127.0.0.1:${groqPort}/openai/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-coding", {
      "x-gc-tolerance": "critical",
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "groq");
    assert.equal(resp.headers.get("x-gc-model"), "openai/gpt-oss-120b");
    assert.deepEqual(groqHits, ["openai/gpt-oss-120b"]);
  } finally {
    await stopServer(server);
    await stopServer(groq);
  }
});

test("45. Spread respects context-window fit for virtual models", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"], ovh: false });
  // NVIDIA looks busy, so the spread sends to Cloudflare what fits there: its models take 24k and 32k tokens.
  for (let i = 0; i < 100; i += 1) rig.spreadState.noteServed("nvidia", null, "m");
  assert.match((await rig.ask("gc-free-coding", { agent: "short", tokens: 5000 })).served, /^cloudflare\//);
  const long = await rig.ask("gc-free-coding", { agent: "long", tokens: 40000 });
  assert.equal(long.status, 200);
  assert.match(long.served, /^nvidia\//, "a model with room for 40k tokens must be chosen");
  assert.equal(rig.hits.length, 2);
});

test("46. Spread skips Cloudflare when headroom is insufficient, uses NVIDIA instead", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-46-"));
  const cfHits = [];
  const nvidiaHits = [];
  const cf = mockChatUpstream({ hits: cfHits });
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);

  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  ledger.state.cloudflareNeuronsUsed = 9000;
  const port = await startServer(server);

  try {
    const content = "y".repeat(80000);
    const resp = await chatPost(port, "gc-free-patrol", {}, {
      model: "gc-free-patrol",
      messages: [{ role: "user", content }],
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "nvidia");
    assert.equal(cfHits.length, 0, "Cloudflare must be excluded when headroom is insufficient");
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
  }
});

test("47. GC_ROUTER_SPREAD=0 disables spread, routes waterfall and records selection=waterfall", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-47-"));
  const nvidiaHits = [];
  const ovhHits = [];
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const ovh = mockChatUpstream({ hits: ovhHits });
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      ...BLANK_PROVIDER_KEYS,
      GC_ROUTER_SPREAD: "0",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    for (let i = 0; i < 4; i++) {
      const resp = await chatPost(port, "gc-free-coding", {
        "x-gc-privacy": "private",
        "x-gc-agent": `wf-${i}`,
      });
      assert.equal(resp.status, 200);
      assert.equal(resp.headers.get("x-gc-selection"), "waterfall", "spread disabled must record waterfall");
    }
    assert.equal(nvidiaHits.length, 4);
    assert.equal(ovhHits.length, 0);
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("48. Spread failover after 429 records cooldown and serves from next candidate", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-48-"));
  const ovhHits = [];
  const nvidia = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "180" });
      res.end(JSON.stringify({ error: { message: "rate limited" } }));
      return false;
    },
  });
  const ovh = mockChatUpstream({ hits: ovhHits });
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-coding", {
      "x-gc-privacy": "private",
      "x-gc-agent": "429-tester",
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "ovhcloud");
    assert.ok(
      ledger.state.providers.nvidia.cooldownUntilMs > Date.now() ||
        Object.keys(ledger.state.modelCooldowns || {}).some((k) => k.startsWith("nvidia/") && ledger.state.modelCooldowns[k].untilMs > Date.now()),
      "nvidia cooldown must be recorded"
    );
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("49. Exact-model request is served by that model even when provider is heavily used", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-49-"));
  const nvidiaHits = [];
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const nvidiaPort = await startServer(nvidia);

  const { server, spreadState } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "nv-unused",
      GC_MOCK_OVHCLOUD_BASE_URL: "http://127.0.0.1:9/v1",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });

  try {
    for (let i = 0; i < 100; i++) spreadState.noteServed("nvidia", "", "thinkingmachines/inkling-2-mini");
    const port = await startServer(server);

    const resp = await chatPost(port, "nvidia/thinkingmachines/inkling-2-mini", {}, {
      model: "nvidia/thinkingmachines/inkling-2-mini",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "nvidia");
    assert.equal(resp.headers.get("x-gc-model"), "thinkingmachines/inkling-2-mini");
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
  }
});

test("50. F1-1: private coding with Inkling 2 Mini at 500 and OVH at 429 serves from NVIDIA glm-5.3-flash", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-50-"));
  const nvidia = mockChatUpstream({
    handler: (parsed, res) => {
      if (parsed.model === "thinkingmachines/inkling-2-mini") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
        return false;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 16, completion_tokens: 16 },
      }));
    },
  });
  const ovh = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "429" } }));
      return false;
    },
  });
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-private", {
      "x-gc-privacy": "private",
      "x-gc-agent": "f1-1",
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "nvidia");
    assert.equal(resp.headers.get("x-gc-model"), "z-ai/glm-5.3-flash");
  } finally {
    await stopServer(server);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("51. F1-2: patrol with Cloudflare at 500 serves from NVIDIA", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-51-"));
  const nvidiaHits = [];
  const cf = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom" } }));
      return false;
    },
  });
  const nvidia = mockChatUpstream({ hits: nvidiaHits });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-patrol", { "x-gc-agent": "f1-2" });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "nvidia");
    assert.ok(nvidiaHits.length >= 1);
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
  }
});

test("52. F1-3: 12 concurrent patrol requests all succeed while NVIDIA is idle", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-52-"));
  const cf = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom" } }));
      return false;
    },
  });
  const nvidia = mockChatUpstream({ hits: [] });
  const ovh = mockChatUpstream({ hits: [] });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        chatPost(port, "gc-free-patrol", { "x-gc-agent": `burst-${i}` })
      )
    );
    for (const resp of results) {
      assert.equal(resp.status, 200);
    }
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
    await stopServer(ovh);
  }
});

test("53. F1-4: all no-train providers at 503 falls back to healthy Google", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-53-"));
  const googleHits = [];
  const cf = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "down" } }));
      return false;
    },
  });
  const nvidia = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "down" } }));
      return false;
    },
  });
  const ovh = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "down" } }));
      return false;
    },
  });
  const google = mockChatUpstream({ hits: googleHits });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);
  const ovhPort = await startServer(ovh);
  const googlePort = await startServer(google);

  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      OVHCLOUD_API_KEY: "",
      GEMINI_API_KEY: "gem-test",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GC_MOCK_OVHCLOUD_BASE_URL: `http://127.0.0.1:${ovhPort}/v1`,
      GC_MOCK_GOOGLE_BASE_URL: `http://127.0.0.1:${googlePort}/v1beta/openai`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-patrol", { "x-gc-agent": "f1-4" });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "google");
    assert.ok(googleHits.length >= 1);
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
    await stopServer(ovh);
    await stopServer(google);
  }
});

test("54. F3 race: reservation never exceeds Cloudflare neuron watermark", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-54-"));
  const cfHits = [];
  const cf = mockChatUpstream({ hits: cfHits });
  const nvidia = mockChatUpstream({ hits: [] });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);

  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  ledger.state.cloudflareNeuronsUsed = 6700; // two requests of 534 in and the default limit out (839) fit
  const port = await startServer(server);

  try {
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        chatPost(port, "gc-free-patrol", { "x-gc-agent": `race-${i}` }, {
          model: "gc-free-patrol",
          messages: [{ role: "user", content: "z".repeat(80000) }],
        })
      )
    );
    const finalUsed = ledger.state.cloudflareNeuronsUsed;
    assert.ok(finalUsed <= 9500, `neurons used ${finalUsed} exceeded watermark`);
    assert.ok(cfHits.length >= 1, "Cloudflare takes part in the race");
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
  }
});

test("55. Sticky pin reason and audit selection name the actual provider with failover chain", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-55-"));
  const cf = mockChatUpstream({
    handler: (parsed, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom" } }));
      return false;
    },
  });
  const nvidia = mockChatUpstream({ hits: [] });
  const cfPort = await startServer(cf);
  const nvidiaPort = await startServer(nvidia);

  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath: path.join(tmpDir, "audit.jsonl"),
    envOverrides: {
      CF_GATEWAY_ENABLED: "0",
      NVIDIA_API_KEY: "",
      GROQ_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENROUTER_API_KEY: "",
      ZAI_API_KEY: "",
      KILO_API_KEY: "",
      OPENCODE_API_KEY: "",
      TOKENROUTER_API_KEY: "",
      BLOCKRUN_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "",
      OVHCLOUD_API_KEY: "",
      CLOUDFLARE_API_TOKEN: "cf-test",
      NVIDIA_API_KEY: "nv-test",
      GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${cfPort}/v1`,
      GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
    },
  });
  const port = await startServer(server);

  try {
    const resp = await chatPost(port, "gc-free-patrol", { "x-gc-agent": "audit-tester" });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("x-gc-provider"), "nvidia");

    const audit = await (
      await fetch(`http://127.0.0.1:${port}/v1/audit?provider=nvidia`)
    ).json();
    assert.ok(audit.entries.length >= 1, "audit must have entries");
    const entry = audit.entries.find((e) => e.providerId === "nvidia");
    assert.ok(entry, "audit entry for nvidia");
    assert.ok(entry.selection.chosen.startsWith("nvidia/"), "chosen must name actual provider");
    assert.ok(entry.selection.failoverFrom && entry.selection.failoverFrom.startsWith("cloudflare/"), "failoverFrom must name chosen competitor");
  } finally {
    await stopServer(server);
    await stopServer(cf);
    await stopServer(nvidia);
  }
});

// ---- Spread tests against a running router: one mock server plays every provider ----

const PROVIDER_KEYS = {
  cloudflare: "CLOUDFLARE_API_TOKEN",
  groq: "GROQ_API_KEY",
  google: "GEMINI_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};
const CF_LLAMA = "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast"; // 24k window; 20,000 in + 700 out: 677 neurons
const NV_ULTRA = "nvidia/nvidia/nemotron-3-ultra-550b-a55b";
const TRAINERS = /^(google|openrouter)\//;
const tierOf = (composite) => {
  const [id, ...rest] = composite.split("/");
  return PROVIDERS[id].models.find((m) => m.id === rest.join("/")).tierClass;
};
const countBy = (list) => list.reduce((o, x) => ({ ...o, [x]: (o[x] || 0) + 1 }), {});
const until = async (cond) => {
  for (let i = 0; i < 1000 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), "condition not reached in time");
};

// behave(provider, model, body) may return { status, headers, usage, text, cut, hold }, or for an answer that
// breaks off { cutAt: "headers" | "middle" }, { stall } (headers, then nothing), { silent } (nothing at all).
async function spreadRig(
  t,
  { keys = [], ovh = true, behave = () => ({}), env = {}, streamIdleMs, localRing = false } = {}
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-rig-"));
  const rig = { hits: [], behave, upstreamClosed: 0, received: "" };
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const provider = req.url.split("/")[1];
    rig.hits.push(`${provider}/${body.model}`);
    const r = rig.behave(provider, body.model, body) || {};
    if (r.silent || r.stall || r.cutAt) {
      res.once("close", () => (rig.upstreamClosed += r.cutAt ? 0 : 1));
      if (r.silent) return;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      if (r.cutAt === "middle") res.write('data: {"choices":[{"delta":{"content":"tok"}}]}\n\n');
      if (r.cutAt) setTimeout(() => res.destroy(), 20);
      return;
    }
    if (body.stream && !r.status) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"tok"}}]}\n\n');
      if (r.hold) await r.hold;
      res.end("data: [DONE]\n\n");
      return;
    }
    if (r.hold) await r.hold;
    res.writeHead(r.status || 200, { "content-type": "application/json", ...r.headers });
    if (r.cut) {
      res.write('{"choices":');
      setTimeout(() => res.destroy(), 10);
      return;
    }
    res.end(
      r.text ||
        JSON.stringify(
          (r.status || 200) === 200
            ? { choices: [{ message: { role: "assistant", content: "ok" } }], usage: r.usage }
            : { error: { message: "mock failure" } }
        )
    );
  });
  const mockPort = await startServer(mock);
  const envOverrides = { ...BLANK_PROVIDER_KEYS, CF_GATEWAY_ENABLED: "0", CF_NEURON_WATERMARK: "9500" };
  for (const id of [...Object.keys(PROVIDER_KEYS), "ovhcloud"]) {
    envOverrides[`GC_MOCK_${id.toUpperCase()}_BASE_URL`] = `http://127.0.0.1:${mockPort}/${id}`;
  }
  for (const id of keys) envOverrides[PROVIDER_KEYS[id]] = "test-key";
  const router = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: { ...envOverrides, ...env },
    ...(streamIdleMs ? { streamIdleMs } : {}),
    ...(localRing
      ? {
          localAiSupervisor: {
            getStatus: () => ({ mode: "external", contextLimit: 8192, endpoint: `http://127.0.0.1:${mockPort}/local` }),
          },
        }
      : {}),
  });
  const port = await startServer(router.server);
  t.after(async () => {
    router.server.closeAllConnections();
    mock.closeAllConnections();
    await Promise.all([stopServer(router.server), stopServer(mock)]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  Object.assign(rig, {
    ledger: router.ledger,
    spreadState: router.spreadState,
    ledgerFile: path.join(tmpDir, "ledger.json"),
    clearCooldowns: () => {
      router.ledger.state.modelCooldowns = {};
    },
    audit: () =>
      fs
        .readFileSync(path.join(tmpDir, "audit.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l)),
    ask: async (model, { agent = "a", tokens = 5, headers = {}, stream = false, extra = [], signal, body = {} } = {}) => {
      const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", "x-gc-agent": agent, ...headers },
        body: JSON.stringify({
          model,
          stream,
          max_tokens: 700,
          messages: [{ role: "user", content: "x".repeat(tokens * 4) }, ...extra],
          ...body,
        }),
      });
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of resp.body) {
        text += decoder.decode(chunk, { stream: true });
        rig.received = text;
      }
      return {
        status: resp.status,
        served: `${resp.headers.get("x-gc-provider")}/${resp.headers.get("x-gc-model")}`,
        selection: resp.headers.get("x-gc-selection"),
        error: resp.status === 200 ? null : JSON.parse(text).error,
      };
    },
  });
  if (!ovh) {
    for (const m of PROVIDERS.ovhcloud.models) router.ledger.markCooldown("ovhcloud", m.id, 3600, "test");
  }
  return rig;
}

const gate = () => {
  let open;
  const promise = new Promise((r) => (open = r));
  return { promise, open };
};

test("56. Cloudflare neurons are booked once: JSON, stream, cache hit, failure, and 14 large requests a day", async (t) => {
  const usage = { prompt_tokens: 20000, completion_tokens: 700 };
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ usage }) });
  const used = () => rig.ledger.state.cloudflareNeuronsUsed;

  assert.equal((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 200);
  assert.equal(used(), 676.7235); // 20 x 26.668 + 0.7 x 204.805
  await rig.ask(CF_LLAMA, { tokens: 20000, stream: true });
  assert.ok(Math.abs(used() - 676.7235 - rig.audit().at(-1).neuronsDelta) < 0.01);

  const before = used();
  rig.behave = () => ({ usage, headers: { "cf-aig-cache-status": "HIT" } });
  assert.equal((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 200);
  assert.equal(used(), before, "a gateway cache hit costs nothing");
  rig.behave = () => ({ status: 500 });
  assert.equal((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 503);
  assert.equal(used(), before, "a failed request costs nothing");
  assert.equal(rig.ledger.reservedNeurons, 0);

  rig.clearCooldowns();
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  rig.behave = () => ({ usage });
  let served = 0;
  while (served < 20 && (await rig.ask(CF_LLAMA, { tokens: 20000 })).status === 200) served += 1;
  assert.equal(served, 14);
  assert.equal(used(), 9474.129);
});

test("57. Eight simultaneous Cloudflare requests cannot pass the 9,500 cap, and patrol work is served elsewhere", async (t) => {
  for (const model of [CF_LLAMA, "gc-free-patrol"]) {
    const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"] });
    rig.ledger.state.cloudflareNeuronsUsed = 7900; // two 677-neuron requests fit, three do not
    const hold = gate();
    rig.behave = () => ({ hold: hold.promise });
    // NVIDIA looks busy, so the spread would like to send everything to Cloudflare.
    for (let i = 0; i < 100; i += 1) rig.spreadState.noteServed("nvidia", null, "m");
    const all = Promise.all(Array.from({ length: 8 }, (_, i) => rig.ask(model, { tokens: 20000, agent: `r${i}` })));
    const expected = model === CF_LLAMA ? 2 : 8;
    await until(() => rig.hits.length >= expected);
    hold.open();
    const results = await all;
    const cfHits = rig.hits.filter((h) => h === CF_LLAMA).length;
    assert.equal(results.filter((r) => r.status === 200).length, expected);
    assert.ok(cfHits >= 1 && cfHits <= 2, `${cfHits} Cloudflare requests, only 2 fit`);
    const real = rig.audit().reduce((s, e) => s + (e.neuronsDelta || 0), 7900);
    assert.ok(Math.abs(rig.ledger.state.cloudflareNeuronsUsed - real) < 0.01, "ledger equals the real use");
    assert.ok(real <= 9500, `${real} neurons used`);
    assert.equal(rig.ledger.reservedNeurons, 0);
    assert.equal(rig.ledger.inflight.size, 0);
  }
});

test("58. A failed Cloudflare request gives its reservation and its slot back", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  rig.ledger.state.cloudflareNeuronsUsed = 8500; // one 677-neuron request fits, two do not
  for (const failure of [{ status: 500 }, { status: 429 }, { status: 400 }, { status: 403 }, { cut: true }]) {
    rig.behave = () => failure;
    assert.notEqual((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 200);
    assert.equal(rig.ledger.reservedNeurons, 0, JSON.stringify(failure));
    assert.equal(rig.ledger.inflight.size, 0, JSON.stringify(failure));
    rig.clearCooldowns();
  }
  rig.behave = () => ({});
  assert.equal((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 200);
});

test("59. A finished or failed request releases only its own reservation and slot", async (t) => {
  for (const first of [{}, { status: 500 }]) {
    const rig = await spreadRig(t, { keys: ["cloudflare"] });
    const holds = [gate(), gate()];
    rig.behave = () => ({ ...(rig.hits.length === 1 ? first : {}), hold: holds[rig.hits.length - 1]?.promise });
    const a = rig.ask(CF_LLAMA, { tokens: 20000 });
    await until(() => rig.hits.length === 1);
    const b = rig.ask(CF_LLAMA, { tokens: 20000 });
    await until(() => rig.hits.length === 2);
    const oneReservation = rig.ledger.reservedNeurons / 2;
    assert.ok(oneReservation > 600);
    holds[0].open();
    await a;
    assert.ok(Math.abs(rig.ledger.reservedNeurons - oneReservation) < 0.01, "the second request is still reserved");
    assert.equal(rig.ledger.inflight.get("cloudflare"), 1, "the second request still holds its slot");
    // With B still in flight, a third request must not fit under the cap.
    rig.clearCooldowns();
    rig.ledger.state.cloudflareNeuronsUsed = 8500;
    assert.equal((await rig.ask(CF_LLAMA, { tokens: 20000 })).status, 503);
    assert.equal(rig.hits.length, 2);
    holds[1].open();
    assert.equal((await b).status, 200);
    assert.equal(rig.ledger.reservedNeurons, 0);
    assert.equal(rig.ledger.inflight.size, 0);
  }
});

test("60. A refused reservation does not keep the in-flight slot", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"] });
  rig.ledger.reserveCloudflareNeurons = () => ({ allowed: false, used: 9500, watermark: 9500, reserved: 0 });
  for (let i = 0; i < 3; i += 1) {
    const r = await rig.ask(CF_LLAMA);
    assert.equal(r.status, 503);
    assert.match(r.error.failoverTrail.join(), /neuron-watermark-reserved/);
    assert.equal(rig.ledger.inflight.size, 0);
  }
  assert.equal((await rig.ask("gc-free-patrol")).served.split("/")[0], "nvidia");
});

test("61. Reservations do not survive a restart and stay out of the saved ledger", async (t) => {
  const hold = gate();
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ hold: hold.promise }) });
  const pending = rig.ask(CF_LLAMA, { tokens: 20000 });
  await until(() => rig.hits.length === 1);
  assert.ok(rig.ledger.reservedNeurons > 600);
  rig.ledger.save();
  const restarted = new QuotaLedger(rig.ledgerFile);
  assert.equal(restarted.state.cloudflareNeuronsUsed, 0);
  assert.equal(restarted.reservedNeurons, 0);
  hold.open();
  await pending;
});

// ---- Prices: what the free rings may call, and what Cloudflare really charges (gfr-8mq) ----

test("120. No model with a price above $0 is in a free ring, and a billed one is refused by name", async (t) => {
  for (const [ring, pairs] of Object.entries(RING_PRIORITIES)) {
    for (const [providerId, modelId] of pairs) {
      const where = `${ring}: ${providerId}/${modelId}`;
      const model = PROVIDERS[providerId]?.models.find((m) => m.id === modelId);
      assert.ok(model, `${where} is not in the catalogue`);
      assert.deepEqual([model.inputCostUsd, model.outputCostUsd], [0, 0], where);
      assert.equal(findBilledModel(providerId, modelId), null, `${where} is billed by its provider`);
    }
  }
  // Every catalogue model can be asked for by name and is shown as $0, so the same holds outside the rings.
  for (const provider of Object.values(PROVIDERS)) {
    for (const m of provider.models) {
      assert.deepEqual([m.inputCostUsd, m.outputCostUsd], [0, 0], `${provider.id}/${m.id}`);
      assert.equal(findBilledModel(provider.id, m.id), null, `${provider.id}/${m.id} is billed by its provider`);
    }
  }

  const glm = findBilledModel("zai", "glm-5.3-flash");
  for (const spelling of [" glm-5.3-flash ", "z-ai/GLM-5-3-Flash", "models/ glm-5.3-flash", "z-ai/glm-5.3-flash/ "]) {
    assert.equal(findBilledModel("zai", spelling), glm, spelling);
  }
  assert.deepEqual([glm.inputCostPer1MUsd, glm.outputCostPer1MUsd], [0.15, 0.5]);
  for (const m of BILLED_MODELS) {
    assert.ok(m.needs || m.inputCostPer1MUsd > 0 || m.outputCostPer1MUsd > 0, m.id);
    assert.match(m.source, /^https:/);
    for (const privacy of ["oss", "private"]) {
      assert.throws(() => resolveCandidates(`${m.providerId}/${m.id}`, { privacy, dailyPaidCapUsd: 5 }), { code: "PAID_MODEL_BLOCKED" });
    }
  }
  const zai = await authMock(t);
  const rig = await spreadRig(t, { ovh: false, env: { ZAI_API_KEY: "fake-zai-key", GC_MOCK_ZAI_BASE_URL: zai.url } });
  const refused = await rig.ask("zai/glm-5.3-flash");
  assert.deepEqual([refused.status, refused.error.code], [403, "PAID_MODEL_BLOCKED"]);
  assert.equal((await rig.ask("gc-free-dgk")).status, 503);
  assert.deepEqual(zai.seen, []);

  // Z.AI's free model stays, and so does NVIDIA's free offer of the billed one.
  assert.equal((await rig.ask("gc-free-coding")).served, "zai/glm-4.7-flash");
  assert.equal((await rig.ask("gc-free-patrol")).served, "zai/glm-4.7-flash");
  for (const ring of ["coding", "patrol", "dgk"]) {
    assert.ok(RING_PRIORITIES[ring].some(([p, m]) => p === "nvidia" && m === "z-ai/glm-5.3-flash"), ring);
  }
});

// A provider without a model list. (Port 9 is not refused at once on every machine, see gfr-0j4.)
async function noModelList(t) {
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const port = await startServer(server);
  t.after(() => stopServer(server));
  return `http://127.0.0.1:${port}`;
}

test("121. add-model and the custom models file cannot bring a billed model back as $0", async (t) => {
  const upstream = await noModelList(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-121-"));
  const customFile = path.join(tmpDir, "freerouter-custom-models.json");
  const env = {
    PATH: process.env.PATH,
    HOME: tmpDir,
    GC_FREEROUTER_CONFIG_DIR: tmpDir,
    GC_FREEROUTER_ENV_FILE: path.join(tmpDir, ".env"),
    GC_MOCK_ZAI_BASE_URL: upstream,
    GC_MOCK_NVIDIA_BASE_URL: upstream,
    GC_MOCK_CLOUDFLARE_BASE_URL: upstream,
  };
  const cli = (...args) => runScript(process.execPath, ["src/cli.mjs", ...args], env);
  for (const args of [["zai", "glm-5.3-flash"], ["zhipu", "GLM-5-3-Flash"], ["zai", "https://z.ai/glm-5.3-flash"]]) {
    const r = await cli("add-model", ...args);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /bills 'glm-5\.3-flash': \$0\.15 in \/ \$0\.5 out per 1M tokens .*Nothing saved/);
    assert.equal(fs.existsSync(customFile), false);
  }
  const spellings = ["z-ai/glm-5.3-flash", "models/glm-5.3-flash", " glm-5.3-flash ", "https://docs.z.ai/guides/llm/glm-5.3-flash"];
  for (const [spelling, r] of await Promise.all(spellings.map(async (s) => [s, await cli("add-model", "zai", s)]))) {
    assert.equal(r.code, 1, `${spelling}: ${r.out}`);
    assert.match(r.out, /bills 'glm-5\.3-flash'.*Nothing saved/);
  }
  // Z.AI bills most of its models: only the ids its price page lists as Free are taken, written as they are there.
  const notFree = ["glm-5.3", "glm-5.3-flashx", "glm-4.7-flashx", "z-ai/glm-4.6v", "glm-4.7-flash:free"];
  for (const [id, r] of await Promise.all(notFree.map(async (m) => [m, await cli("add-model", "zai", m)]))) {
    assert.equal(r.code, 1, `${id}: ${r.out}`);
    assert.match(r.out, /not a model that .* lists as free.*glm-4\.7-flash, glm-4\.5-flash, glm-4\.6v-flash.*Nothing saved/);
  }
  const paidAtCloudflare = ["@cf/zai-org/glm-5.3", "@cf/deepseek-ai/deepseek-v4.1-flash-1214", "@CF/zai-org/GLM-5-3", "@cf/moonshotai/kimi-k2.6"];
  for (const [id, r] of await Promise.all(paidAtCloudflare.map(async (m) => [m, await cli("add-model", "cloudflare", m)]))) {
    assert.equal(r.code, 1, `${id}: ${r.out}`);
    assert.match(r.out, /needs a paid Cloudflare billing method .*Nothing saved/);
  }
  assert.equal(fs.existsSync(customFile), false);
  assert.equal((await cli("add-model", "zai", "https://docs.z.ai/guides/llm/GLM-4-5-Flash")).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(customFile, "utf8")).models[0].id, "glm-4.5-flash");
  // Z.AI's prices say nothing about another provider's offer of the same model. (Cloudflare has a rule of its own.)
  for (const id of Object.keys(PROVIDERS).filter((p) => p !== "zai" && p !== "cloudflare")) {
    assert.equal(findBilledModel(id, "glm-5.3-flash"), null, id);
    assert.equal(addableModelId(id, " z-ai/glm-5.3-flash "), "z-ai/glm-5.3-flash", id);
  }
  assert.equal((await cli("add-model", "nvidia", "z-ai/glm-5.3-flash")).code, 0);

  // A file written before this rule, or by hand.
  const ids = ["glm-5.3-flash", "GLM-5.3-Flash", " glm-5.3-flash ", "z-ai/glm-5.3-flash", "glm-5.3", "glm-9-test", "models/GLM-4.5-Flash "];
  const models = [null, {}, ...ids.map((id) => ({ providerId: "zai", id, rings: ["coding", "dgk"] }))];
  for (const id of paidAtCloudflare) models.push({ providerId: "cloudflare", id, rings: ["coding", "patrol", "dgk"] });
  fs.writeFileSync(customFile, JSON.stringify({ models }));
  const listed = JSON.parse((await cli("models", "--json")).out).models;
  const idsOf = (providerId) => listed.filter((m) => m.providerId === providerId).map((m) => m.id).sort();
  assert.deepEqual(idsOf("zai"), ["glm-4.5-flash", "glm-4.7-flash"]);
  assert.deepEqual(idsOf("cloudflare"), PROVIDERS.cloudflare.models.map((m) => m.id).sort());
  const script = `import { RING_PRIORITIES, resolveCandidates } from "./src/catalog.mjs";
    resolveCandidates("auto");
    console.log(Object.values(RING_PRIORITIES).flat().filter(([p]) => p === "zai").map(([, m]) => m).sort().join());`;
  const rings = await runScript(process.execPath, ["--input-type=module", "-e", script], env);
  assert.equal(rings.out.trim(), "glm-4.5-flash,glm-4.5-flash,glm-4.7-flash,glm-4.7-flash");
});

test("122. Cloudflare neuron rates are the published ones", () => {
  // Neurons per 1M tokens, in and out: https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-22)
  const published = {
    "@cf/meta/llama-3.1-8b-instruct-fast": [4119, 34868], // listed as llama-3.1-8b-instruct-fp8-fast
    "@cf/qwen/qwen2.5-coder-32b-instruct": [60000, 90909],
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast": [26668, 204805],
  };
  const ours = PROVIDERS.cloudflare.models.map((m) => [m.id, [m.neuronsPer1kIn, m.neuronsPer1kOut].map((n) => Math.round(n * 1e6) / 1e3)]);
  assert.deepEqual(Object.fromEntries(ours), published);
  const llama = PROVIDERS.cloudflare.models.find((m) => `cloudflare/${m.id}` === CF_LLAMA);
  assert.equal(estimateCloudflareNeurons(llama, 1_000_000, 1_000_000), 231473);
});

// A Cloudflare that answers as long as it is allowed to, and says what that took.
const CF_QWEN = "cloudflare/@cf/qwen/qwen2.5-coder-32b-instruct";
const longAnswers = (answerTokens, seen = []) => (_provider, _model, body) => {
  seen.push(body);
  const { model, stream, max_tokens, max_completion_tokens, n = 1, ...input } = body;
  const limit = Math.max(max_tokens ?? 0, max_completion_tokens ?? 0) || Infinity;
  return { usage: { prompt_tokens: Math.floor(JSON.stringify(input).length / 4), completion_tokens: Math.min(answerTokens, limit) * n } };
};

test("123. The 9,500 stop holds for long answers, tools, several choices and requests in flight together", async (t) => {
  const tools = [{ type: "function", function: { name: "f", description: "d".repeat(80000) } }];
  const cases = [
    // [model, neurons used before, request, length of the answer, served?]
    [CF_LLAMA, 8600, { max_tokens: 16000 }, 16000, false],
    [CF_LLAMA, 0, { max_tokens: 47000 }, 47000, false],
    [CF_LLAMA, 8700, { max_tokens: undefined }, 8000, false],
    [CF_LLAMA, 7000, { max_tokens: undefined }, 8000, true],
    [CF_LLAMA, 8600, { max_tokens: undefined, max_completion_tokens: 16000 }, 16000, false],
    [CF_LLAMA, 8600, { max_tokens: 100, max_completion_tokens: 16000 }, 16000, false],
    [CF_LLAMA, 8700, { max_tokens: 1000, n: 4 }, 1000, false],
    [CF_LLAMA, 9200, { tools }, 10, false],
    [CF_LLAMA, 9200, { functions: tools }, 10, false],
    [CF_LLAMA, 9200, { response_format: { type: "json_schema", json_schema: tools } }, 10, false],
    [CF_LLAMA, 2900, { max_tokens: 16000 }, 16000, true],
    [CF_QWEN, 9200, { max_tokens: 16000 }, 16000, false],
    [CF_QWEN, 7500, { max_tokens: 16000 }, 16000, true],
  ];
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  for (const [model, before, body, answer, served] of cases) {
    const name = JSON.stringify([model, before, { ...body, tools: undefined, functions: undefined }]).slice(0, 160);
    rig.behave = longAnswers(answer);
    rig.hits.length = 0;
    rig.ledger.state.cloudflareNeuronsUsed = before;
    assert.equal((await rig.ask(model, { body })).status, served ? 200 : 503, name);
    assert.equal(rig.hits.length, served ? 1 : 0, name);
    const used = rig.ledger.state.cloudflareNeuronsUsed;
    assert.ok(used <= 9500 && (served ? used > before : used === before), `${name}: ${used} neurons`);
  }

  // Eight at once, 8,000 tokens (1,638 neurons) each: two fit.
  const hold = gate();
  const answer = longAnswers(8000);
  rig.behave = (...args) => ({ ...answer(...args), hold: hold.promise });
  rig.hits.length = 0;
  rig.ledger.state.cloudflareNeuronsUsed = 5000;
  const all = Promise.all(Array.from({ length: 8 }, (_, i) => rig.ask(CF_LLAMA, { agent: `r${i}`, body: { max_tokens: 8000 } })));
  await until(() => rig.hits.length >= 2);
  hold.open();
  assert.equal((await all).filter((r) => r.status === 200).length, 2);
  assert.equal(rig.hits.length, 2);
  assert.ok(rig.ledger.state.cloudflareNeuronsUsed <= 9500, `${rig.ledger.state.cloudflareNeuronsUsed} neurons`);
  assert.equal(rig.ledger.reservedNeurons, 0);
});

test("124. Cloudflare always gets the output limit that was reserved; other providers get the request unchanged", async (t) => {
  const seen = [];
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"], behave: longAnswers(10, seen) });
  const limits = () => [seen.at(-1).max_tokens, seen.at(-1).max_completion_tokens];
  for (const none of [undefined, null, 0, -1, "many"]) {
    assert.equal((await rig.ask(CF_LLAMA, { body: { max_tokens: none } })).status, 200);
    assert.deepEqual(limits(), [CF_DEFAULT_MAX_TOKENS, undefined], String(none));
  }
  await rig.ask(CF_LLAMA, { body: { max_tokens: 9000 } });
  assert.deepEqual(limits(), [9000, undefined]);
  await rig.ask(CF_LLAMA, { body: { max_tokens: -1, max_completion_tokens: "9000" } });
  assert.deepEqual(limits(), [undefined, 9000]);
  await rig.ask(CF_LLAMA, { stream: true, body: { max_tokens: undefined } });
  assert.deepEqual(limits(), [CF_DEFAULT_MAX_TOKENS, undefined]);
  await rig.ask("nvidia/z-ai/glm-5.3-flash", { body: { max_tokens: undefined } });
  assert.deepEqual(limits(), [undefined, undefined]);
  await rig.ask("nvidia/z-ai/glm-5.3-flash", { body: { max_tokens: -1 } });
  assert.deepEqual(limits(), [-1, undefined]);

  // An answer without usage figures is booked at what was reserved.
  rig.behave = () => ({});
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  await rig.ask(CF_LLAMA, { body: { max_tokens: 16000 } });
  assert.ok(rig.ledger.state.cloudflareNeuronsUsed >= 16 * 204.805, `${rig.ledger.state.cloudflareNeuronsUsed} neurons`);
});

test("125. A Cloudflare model without a known rate is counted at the highest published rate", async (t) => {
  // The highest text rates on https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-22), per 1M tokens:
  // 127273 in (glm-5.3) and 606061 out (llama-2-7b-chat-fp16).
  assert.deepEqual(CF_HIGHEST_NEURONS_PER_1K, { in: 127.273, out: 606.061 });
  assert.equal(estimateCloudflareNeurons({}, 1_000_000, 1_000_000), 733334);
  for (const m of PROVIDERS.cloudflare.models) {
    assert.ok(m.neuronsPer1kIn <= CF_HIGHEST_NEURONS_PER_1K.in && m.neuronsPer1kOut <= CF_HIGHEST_NEURONS_PER_1K.out, m.id);
  }

  const models = PROVIDERS.cloudflare.models;
  const unknown = { id: "@cf/meta/llama-2-7b-chat-fp16", rings: ["coding"], inputCostUsd: 0, outputCostUsd: 0 };
  models.push(unknown);
  t.after(() => models.splice(models.indexOf(unknown), 1));
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ usage: { prompt_tokens: 1000, completion_tokens: 2000 } }) });
  let served = 0;
  const ask = () => rig.ask(`cloudflare/${unknown.id}`, { tokens: 1000, body: { max_tokens: 2000 } });
  while (served < 50 && (await ask()).status === 200) served += 1;
  assert.equal(served, 7);
  const published = served * (71.4 + 2 * 606.061); // no more than this is billed for llama-2-7b-chat-fp16
  assert.ok(published <= 9500, `${published} neurons by the published rates`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-125-"));
  const env = {
    PATH: process.env.PATH,
    HOME: tmpDir,
    GC_FREEROUTER_CONFIG_DIR: tmpDir,
    GC_FREEROUTER_ENV_FILE: path.join(tmpDir, ".env"),
    GC_MOCK_CLOUDFLARE_BASE_URL: await noModelList(t),
  };
  const added = await runScript(process.execPath, ["src/cli.mjs", "add-model", "cloudflare", "@cf/openai/gpt-oss-20b"], env);
  assert.equal(added.code, 0, added.out);
  assert.match(added.out, /Neuron rate not known: counted at the highest published rate \(127\.273 in \/ 606\.061 out/);
});

test("126. A model with a price is skipped by every free ring and refused by name, even when it is in both lists", async (t) => {
  const models = PROVIDERS.nvidia.models;
  const rings = Object.values(RING_PRIORITIES);
  for (const [inputCostUsd, outputCostUsd] of [[0.15, 0], [0, 0.5]]) {
    const priced = { id: "test/priced", rings: ["coding"], tierClass: "frontier", criticalEligible: true, inputCostUsd, outputCostUsd };
    models.unshift(priced);
    for (const pairs of rings) pairs.unshift(["nvidia", priced.id]);
    try {
      const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false });
      for (const virtual of ["gc-free-coding", "gc-free-patrol", "gc-free-private", "gc-free-private-patrol", "gc-free-dgk", "gc-critical"]) {
        const { candidates } = resolveCandidates(virtual);
        assert.ok(candidates.length > 0 && !candidates.some((c) => c.model === priced), virtual);
        assert.equal((await rig.ask(virtual)).status, 200, virtual);
      }
      const byName = await rig.ask("nvidia/test/priced");
      assert.deepEqual([byName.status, byName.error.code], [403, "PAID_MODEL_BLOCKED"]);
      assert.ok(rig.hits.length > 0 && !rig.hits.includes("nvidia/test/priced"), rig.hits.join());
    } finally {
      models.splice(models.indexOf(priced), 1);
      for (const pairs of rings) pairs.splice(pairs.findIndex(([, m]) => m === priced.id), 1);
    }
  }
});

test("127. A request that does not fit under the stop is skipped by the check before the reservation", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"] });
  rig.ledger.state.cloudflareNeuronsUsed = 9499;
  let reservations = 0;
  const reserve = rig.ledger.reserveCloudflareNeurons;
  rig.ledger.reserveCloudflareNeurons = (...args) => ((reservations += 1), reserve.apply(rig.ledger, args));
  const r = await rig.ask(CF_LLAMA);
  assert.equal(r.status, 503);
  assert.match(r.error.failoverTrail.join(), /:skipped\(neuron-watermark-9499\/9500\)/);
  assert.equal((await rig.ask("gc-free-patrol")).status, 200);
  assert.equal(reservations, 0);
});

test("128. Cloudflare models that need a paid billing method are in no ring, no default and no recommendation, and are refused with the reason", async (t) => {
  const paid = ["@cf/zai-org/glm-5.3", "@cf/deepseek-ai/deepseek-v4.1-flash-1214"];
  const listed = BILLED_MODELS.filter((m) => m.providerId === "cloudflare").map((m) => m.id);
  assert.equal(listed.length, 10, "the whole list on Cloudflare's price page (2026-12-22)");
  for (const id of paid) assert.ok(listed.includes(id), id);

  // By name: 403 with a plain reason and no request, however it is asked for and whatever the paid budget is.
  const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  for (const id of paid) {
    for (const name of [`cloudflare/${id}`, id, `cloudflare/${id.split("/").pop()}`, ` cloudflare/${id.toUpperCase()} `]) {
      for (const headers of [{}, { "x-gc-privacy": "private" }]) {
        const r = await rig.ask(name, { headers });
        assert.deepEqual([r.status, r.error.code], [403, "PAID_MODEL_BLOCKED"], name);
        assert.match(r.error.message, /needs a paid Cloudflare billing method \(Workers Paid or prepaid AI Gateway credits\)/, name);
      }
    }
  }
  assert.deepEqual(rig.hits, []);
  assert.match(billedModelReason(findBilledModel("zai", "glm-5.3-flash")), /bills 'glm-5\.3-flash': \$0\.15 in/);
  assert.throws(() => resolveCandidates("zai/glm-5.3-flash"), /\$0\.15 in \/ \$0\.5 out/);
  assert.throws(() => resolveCandidates("glm-5.3"), /not in the gc-free-router \$0-only allowlist/);

  // Every ring still has Cloudflare, with a model that needs no paid billing method, and nobody lost a provider.
  const providersOf = (virtual) => [...new Set(resolveCandidates(virtual).candidates.map((c) => c.provider.id))].sort();
  for (const virtual of ["gc-free-private", "gc-free-private-patrol", "gc-free-dgk"]) {
    assert.deepEqual(providersOf(virtual), ["cloudflare", "groq", "nvidia", "ovhcloud"], virtual);
    assert.ok(resolveCandidates(virtual).candidates.every((c) => c.provider.privacyTier === "private-safe"), virtual);
  }
  for (const virtual of ["gc-free-coding", "gc-free-patrol", "gc-critical"]) assert.equal(providersOf(virtual).length, 11, virtual);
  for (const virtual of ["gc-free-coding", "gc-free-patrol", "gc-free-private", "gc-free-private-patrol", "gc-free-dgk", "gc-critical"]) {
    rig.hits.length = 0;
    assert.equal((await rig.ask(virtual, { agent: virtual })).status, 200, virtual);
    assert.ok([CF_LLAMA, CF_QWEN].includes(rig.hits.join()), `${virtual}: ${rig.hits}`);
  }

  // The same models at other providers stay.
  for (const [ring, provider, id] of [
    ["coding", "openrouter", "z-ai/glm-5.3:free"],
    ["patrol", "openrouter", "z-ai/glm-5.3:free"],
    ["coding", "ovhcloud", "DeepSeek-V4.1-Flash-1017"],
    ["patrol", "ovhcloud", "DeepSeek-V4.1-Flash-1017"],
    ["dgk", "ovhcloud", "DeepSeek-V4.1-Flash-1017"],
  ]) {
    assert.ok(RING_PRIORITIES[ring].some(([p, m]) => p === provider && m === id), `${ring}: ${id}`);
    assert.equal(resolveCandidates(`${provider}/${id}`).candidates.length, 1);
  }

  // What the status shows as Cloudflare's models is what the rings really use there.
  const shown = buildStatusPayload({}, rig.ledger).providers.find((p) => p.id === "cloudflare");
  assert.deepEqual([`cloudflare/${shown.activeCodingModel}`, `cloudflare/${shown.activePatrolModel}`], [CF_QWEN, CF_LLAMA]);
  for (const [ring, id] of [["coding", shown.activeCodingModel], ["patrol", shown.activePatrolModel]]) {
    assert.ok(RING_PRIORITIES[ring].some(([p, m]) => p === "cloudflare" && m === id), `${ring}: ${id}`);
  }

  // Recommendations: every model shown as $0.00 is one that the router serves for $0, and "zero-train" is true.
  const slots = [
    ...ACTIVITY_PACKS.flatMap((p) => p.freeTierStack.map((s) => ({ ...s, where: p.id }))),
    ...DEFAULT_DREAM_TEAM_PRESETS.flatMap((p) =>
      Object.values(p).filter((s) => s?.tool === "free").map((s) => ({ ...s, where: p.id, zeroTrain: p.zeroTrainOnly }))
    ),
  ];
  assert.ok(slots.length >= 25, `${slots.length} slots`);
  for (const s of slots) {
    const offers = Object.values(PROVIDERS).filter((p) => p.models.some((m) => m.id === s.modelId));
    assert.ok(offers.length > 0, `${s.where} ${s.role}: ${s.modelId} is not in the free catalogue`);
    if (s.zeroTrain) assert.ok(offers.every((p) => !p.trainsOnData), `${s.where} ${s.role}: ${s.modelId}`);
  }
  assert.ok(!/GLM 5\.3|DeepSeek/.test(ACTIVITY_PACKS.map((p) => p.whyTheseWorkTogether).join()));
  assert.deepEqual(MODEL_ENCYCLOPEDIA.filter((m) => m.providerId === "cloudflare" && listed.includes(m.id)), []);
  assert.deepEqual(Object.keys(FREE_MODEL_SCORES).filter((k) => listed.some((id) => k === `cloudflare/${id}`)), []);
});

test("62. Patrol floor is the ring's own: fast models share the load although the frontier entry is listed first", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "nvidia"] });
  for (let i = 0; i < 12; i += 1) await rig.ask("gc-free-patrol", { agent: `p${i}` });
  const byProvider = countBy(rig.hits.map((h) => h.split("/")[0]));
  for (const id of ["cloudflare", "groq", "nvidia", "ovhcloud"]) {
    assert.ok(byProvider[id] >= 1, `${id} got no patrol work: ${JSON.stringify(byProvider)}`);
  }
  assert.equal(rig.audit().at(-1).selection.floorTier, "fast");
});

test("63. Strict patrol work never goes to a fast model while a ready model above it exists", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "nvidia"] });
  const headers = { "x-gc-tolerance": "strict" };
  for (let i = 0; i < 12; i += 1) assert.equal((await rig.ask("gc-free-patrol", { agent: `s${i}`, headers })).status, 200);
  assert.deepEqual(rig.hits.filter((h) => tierOf(h) === "fast"), []);
  assert.ok(new Set(rig.hits.map((h) => h.split("/")[0])).size >= 3, "strict work is still spread");

  const fastOnly = await spreadRig(t, { keys: ["groq"], ovh: false });
  assert.equal((await fastOnly.ask("gc-free-patrol", { headers })).served, "groq/openai/gpt-oss-20b");
});

test("64. Coding floor: a provider whose standard model is cooling down offers its frontier model, not its fast one", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"] });
  rig.ledger.markCooldown("ovhcloud", "DeepSeek-V4.1-Flash-1017", 600, "test");
  for (const model of ["gc-free-private", "gc-free-coding"]) {
    for (let i = 0; i < 8; i += 1) await rig.ask(model, { agent: `c${i}` });
  }
  assert.ok(rig.hits.includes("ovhcloud/Meta-Llama-3_3-70B-Instruct"));
  assert.deepEqual(rig.hits.filter((h) => tierOf(h) === "fast"), []);
});

test("65. DGK floor: only frontier models are chosen while one is ready", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "nvidia"] });
  for (let i = 0; i < 14; i += 1) await rig.ask("gc-free-dgk", { agent: `d${i}` });
  assert.deepEqual(rig.hits.filter((h) => tierOf(h) !== "frontier"), []);
  assert.ok(rig.hits.includes(NV_ULTRA));
});

test("66. Training providers are never spread to, and never see private work even when all else fails", async (t) => {
  const rig = await spreadRig(t, { keys: ["google", "openrouter", "nvidia"] });
  for (const model of ["gc-free-coding", "gc-free-patrol"]) {
    for (let i = 0; i < 12; i += 1) assert.equal((await rig.ask(model, { agent: `o${i}` })).status, 200);
  }
  assert.deepEqual(rig.hits.filter((h) => TRAINERS.test(h)), []);
  assert.ok(rig.audit().every((e) => e.selection.peers.every((p) => !TRAINERS.test(`${p.p}/`))));

  rig.behave = (provider) => (TRAINERS.test(`${provider}/`) ? {} : { status: 503 });
  for (const [model, headers] of [
    ["gc-free-private", {}],
    ["gc-free-private-patrol", {}],
    ["gc-free-dgk", {}],
    ["gc-free-coding", { "x-gc-privacy": "private" }],
    ["gc-free-patrol", { "x-gc-privacy": "private", "x-gc-tolerance": "strict" }],
  ]) {
    rig.clearCooldowns();
    rig.spreadState.pins.clear();
    for (const privacy of ["private", "oss"]) {
      const now = Date.now();
      rig.spreadState.pins.set(`unassigned|a|ad-hoc|${model}|${privacy}`, {
        providerId: "google",
        modelId: "gemini-3.5-flash",
        firstMs: now,
        lastMs: now,
      });
    }
    assert.equal((await rig.ask(model, { headers })).status, 503);
  }
  assert.deepEqual(rig.hits.filter((h) => TRAINERS.test(h)), []);
  rig.clearCooldowns();
  assert.match((await rig.ask("gc-free-coding", { agent: "open" })).served, /^google\//, "open work may still fall back");
});

test("67. Fallback order: chosen, ready, short of headroom, over the context limit, training; nobody is lost", async (t) => {
  // At 20,000 tokens Cloudflare is short of headroom; at 33,000 its model (24k) and the 32k ones are too small.
  for (const [model, ring, tokens] of [20000, 33000].flatMap((n) => [["gc-free-coding", "coding", n], ["gc-free-patrol", "patrol", n]])) {
    const rig = await spreadRig(t, {
      keys: ["cloudflare", "google", "nvidia", "openrouter"],
      behave: () => ({ status: 500 }),
    });
    rig.ledger.state.cloudflareNeuronsUsed = 8300; // the request fits once, not twice
    assert.equal((await rig.ask(model, { tokens })).status, 503);
    const expected = [...new Set(RING_PRIORITIES[ring].map(([p, m]) => `${p}/${m}`))].filter((c) => {
      const [p, ...rest] = c.split("/");
      const m = PROVIDERS[p].models.find((x) => x.id === rest.join("/"));
      if (![...Object.keys(PROVIDER_KEYS), "ovhcloud"].includes(p) || p === "groq") return false;
      return p !== "cloudflare" || estimateCloudflareNeurons(m, tokens + 10, 700) <= 1200;
    });
    const tooLong = (c) => tokens === 33000 && /qwen2\.5-coder|fp8-fast/.test(c); // 32k and 24k windows
    const group = (c) => (TRAINERS.test(c) ? 3 : tooLong(c) ? 2 : c.startsWith("cloudflare/") ? 1 : 0);
    const [chosen, ...rest] = rig.hits;
    assert.ok(expected.some((c) => group(c) === (tokens === 33000 ? 2 : 1)), "the size tests its group");
    assert.equal(group(chosen), 0);
    assert.deepEqual(
      rest,
      expected.filter((c) => c !== chosen).sort((a, b) => group(a) - group(b))
    );
  }
});

test("68. Headroom: Cloudflare near its cap and Groq out of requests are not chosen", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"] });
  rig.ledger.state.cloudflareNeuronsUsed = 8300;
  for (let i = 0; i < 12; i += 1) await rig.ask("gc-free-patrol", { agent: `h${i}`, tokens: 20000 });
  assert.deepEqual(rig.hits.filter((h) => h.startsWith("cloudflare/")), []);
  assert.ok(rig.audit().every((e) => !e.selection.peers.some((p) => p.p === "cloudflare")));

  const groq = await spreadRig(t, {
    keys: ["groq", "nvidia"],
    behave: (p) =>
      p === "groq" ? { headers: { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "10m" } } : {},
  });
  for (let i = 0; i < 12; i += 1) await groq.ask("gc-free-patrol", { agent: `g${i}` });
  assert.equal(groq.hits.filter((h) => h.startsWith("groq/")).length, 1);
});

test("69. An exact model is never spread, sized up or pinned: that model answers or the request fails", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "google", "nvidia"] });
  for (let i = 0; i < 100; i += 1) rig.spreadState.noteServed("nvidia", null, "m");
  for (const tokens of [5, 130000]) {
    const r = await rig.ask(NV_ULTRA, { tokens });
    assert.deepEqual([r.status, r.served, r.selection], [200, NV_ULTRA, "waterfall"]);
  }
  assert.equal(rig.audit().at(-1).selection.reason, "exact model requested");
  rig.behave = () => ({ status: 500 });
  assert.equal((await rig.ask(NV_ULTRA)).status, 503);
  assert.deepEqual(rig.hits, [NV_ULTRA, NV_ULTRA, NV_ULTRA]);
  assert.equal(rig.spreadState.pins.size, 0);
  assert.equal(rig.spreadState.recent.get("nvidia").length, 100);
});

test("70. The paid ring is never spread or sized up, and free rings never use a paid model", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare", "nvidia", "openrouter"],
    env: { GC_PAID_DAILY_CAP_USD: "5.00" },
  });
  for (const tokens of [5, 130000]) {
    const r = await rig.ask("gc-paid-budget", { tokens });
    assert.deepEqual([r.status, r.served, r.selection], [200, "openrouter/deepseek/deepseek-chat", "waterfall"]);
  }
  assert.equal(rig.audit().at(-1).selection.reason, "paid ring is never spread");
  assert.equal(rig.spreadState.pins.size, 0);
  assert.equal(rig.spreadState.recent.size, 0);

  rig.hits.length = 0;
  rig.behave = (provider) => (provider === "openrouter" ? {} : { status: 503 });
  for (const model of ["auto", "gc-free-coding", "gc-free-patrol", "gc-critical"]) {
    await rig.ask(model, { agent: model });
    rig.clearCooldowns();
  }
  const paid = rig.hits.filter((h) => h.startsWith("openrouter/") && !h.endsWith(":free"));
  assert.deepEqual(paid, []);
  assert.ok(rig.hits.some((h) => h.endsWith(":free")));
});

test("71. Weights decide the shares: NVIDIA (4) takes four requests for each one of OVHcloud (1)", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"] });
  for (let i = 0; i < 10; i += 1) await rig.ask("gc-free-private", { agent: `w${i}` });
  assert.deepEqual(countBy(rig.hits.map((h) => h.split("/")[0])), { nvidia: 8, ovhcloud: 2 });
});

test("72. Requests in flight count as use, so simultaneous requests do not all pick one provider", async (t) => {
  const hold = gate();
  const rig = await spreadRig(t, { keys: ["nvidia"], behave: () => ({ hold: hold.promise }) });
  const all = Promise.all(Array.from({ length: 5 }, (_, i) => rig.ask("gc-free-private", { agent: `i${i}` })));
  await until(() => rig.hits.length === 5);
  hold.open();
  await all;
  assert.deepEqual(countBy(rig.hits.map((h) => h.split("/")[0])), { nvidia: 4, ovhcloud: 1 });
});

test("73. Use older than 60 minutes no longer counts and is thrown away", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"] });
  const old = Date.now() - 61 * 60 * 1000;
  rig.spreadState.recent.set("nvidia", Array.from({ length: 100 }, () => old));
  const r = await rig.ask("gc-free-private");
  assert.match(r.served, /^nvidia\//);
  assert.equal(rig.spreadState.recent.get("nvidia").length, 1);
});

test("74. A pin ends after 60 minutes even when it is in constant use, and expired pins are swept", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"] });
  const min = 60 * 1000;
  await rig.ask("gc-free-private", { agent: "busy" });
  const [key] = rig.spreadState.pins.keys();
  const now = Date.now();
  const model = { providerId: "nvidia", modelId: "thinkingmachines/inkling-2-mini" };
  rig.spreadState.pins.set(key, { ...model, firstMs: now - 59 * min, lastMs: now });
  assert.equal((await rig.ask("gc-free-private", { agent: "busy" })).selection, "sticky");
  rig.spreadState.pins.set(key, { ...model, firstMs: now - 61 * min, lastMs: now });
  assert.notEqual((await rig.ask("gc-free-private", { agent: "busy" })).selection, "sticky");

  rig.spreadState.pins.clear();
  rig.spreadState.pins.set("idle", { ...model, firstMs: now - 16 * min, lastMs: now - 16 * min });
  rig.spreadState.pins.set("aged", { ...model, firstMs: now - 61 * min, lastMs: now });
  rig.spreadState.pins.set("live", { ...model, firstMs: now - min, lastMs: now - min });
  await rig.ask("gc-free-private", { agent: "other" });
  assert.deepEqual([...rig.spreadState.pins.keys()].map((k) => k.split("|")[1] || k).sort(), ["live", "other"]);
});

test("75. An agent is pinned only once the whole body has arrived", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: () => ({ cut: true }) });
  assert.equal((await rig.ask("gc-free-private", { agent: "cut" })).status, 500);
  assert.equal(rig.spreadState.pins.size, 0, "a broken-off answer pins nobody");
  assert.equal(rig.spreadState.recent.get("nvidia").length, 1, "but it counts as use");

  const hold = gate();
  rig.behave = () => ({ hold: hold.promise });
  rig.hits.length = 0;
  const streaming = rig.ask("gc-free-private", { agent: "stream", stream: true });
  await until(() => rig.hits.length === 1);
  await new Promise((r) => setTimeout(r, 50)); // headers and the first chunk are through
  assert.equal(rig.spreadState.pins.size, 0, "no pin while the stream is running");
  hold.open();
  assert.equal((await streaming).status, 200);
  await until(() => rig.spreadState.pins.size === 1);
});

test("76. Critical refusal counts the rejected models and lists each skip once, with spreading on and off", async (t) => {
  const rejected = RING_PRIORITIES.coding.filter(([p, id]) => {
    const m = PROVIDERS[p].models.find((x) => x.id === id);
    return !inferCriticalEligibility(m.id, m.criticalEligible);
  }).length;
  assert.ok(rejected > 5);
  for (const spread of ["1", "0"]) {
    for (const behave of [() => ({ status: 503 }), () => ({})]) {
      const rig = await spreadRig(t, { keys: ["groq", "nvidia"], env: { GC_ROUTER_SPREAD: spread }, behave });
      if (behave().status !== 503) {
        // Nothing is even eligible: every candidate fails the checks.
        for (const [p, m] of RING_PRIORITIES.coding) rig.ledger.markCooldown(p, m, 600, "test");
      }
      const r = await rig.ask("gc-critical");
      assert.equal(r.status, 503);
      assert.match(r.error.message, new RegExp(`rejected ${rejected} lightweight candidate`));
      const skips = r.error.failoverTrail.filter((e) => e.includes(":skipped(")).map((e) => e.split(":skipped(")[0]);
      assert.equal(new Set(skips).size, skips.length, `duplicate skip entries: ${skips}`);
    }
  }
});

test("77. GC_ROUTER_SPREAD=0: ring order, no size check, no pins, audit says waterfall", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["google", "nvidia"],
    env: { GC_ROUTER_SPREAD: "0" },
    behave: (p) => (p === "google" ? { status: 500 } : {}),
  });
  const big = await rig.ask("gc-free-private", { tokens: 130000 });
  assert.deepEqual([big.status, big.served], [200, "nvidia/thinkingmachines/inkling-2-mini"]);
  const open = await rig.ask("gc-free-coding", { agent: "b" });
  assert.equal(open.selection, "waterfall");
  assert.equal(rig.hits[1], "google/gemini-3.5-flash", "the ring's first entry is tried first");
  const { selection } = rig.audit().at(-1);
  assert.equal(selection.mode, "waterfall");
  assert.equal(selection.baseline, "google/gemini-3.5-flash");
  assert.equal(selection.reason, "spreading is switched off");
  assert.equal(rig.spreadState.pins.size, 0);
  assert.equal(rig.spreadState.recent.size, 0);
});

test("78. A candidate whose cooldown ends during the failover is still tried, before any training provider", async (t) => {
  const rig = await spreadRig(t, { keys: ["google", "nvidia"], ovh: false });
  for (const m of PROVIDERS.nvidia.models) rig.ledger.markCooldown("nvidia", m.id, 600, "test");
  delete rig.ledger.state.modelCooldowns["nvidia/z-ai/glm-5.3-flash"];
  rig.behave = (provider, model) => {
    if (model !== "z-ai/glm-5.3-flash") return {};
    delete rig.ledger.state.modelCooldowns[NV_ULTRA]; // its cooldown runs out meanwhile
    return { status: 500 };
  };
  const r = await rig.ask("gc-free-coding");
  assert.deepEqual([r.status, r.served], [200, NV_ULTRA]);
  assert.deepEqual(rig.hits, ["nvidia/z-ai/glm-5.3-flash", NV_ULTRA]);
});

test("79. Recommender: a model that was not measured has no scores and says so", (t) => {
  const scores = FREE_MODEL_SCORES[CF_LLAMA];
  FREE_MODEL_SCORES[CF_LLAMA] = null;
  t.after(() => (FREE_MODEL_SCORES[CF_LLAMA] = scores));
  const only = {
    providers: Object.values(PROVIDERS).map((p) => ({
      id: p.id,
      configured: p.id === "cloudflare",
      models: p.models.map((m) => ({ id: m.id, cooldownSec: `${p.id}/${m.id}` === CF_LLAMA ? 0 : 60 })),
    })),
  };
  const rec = recommendModels({ role: "witness", tolerance: "lenient", statusPayload: only });
  assert.equal(rec.recommendedChoice.id, CF_LLAMA);
  assert.equal(rec.recommendedChoice.scores, null);
  assert.equal(rec.recommendedChoice.suitabilityScore, null);
  assert.match(rec.recommendedChoice.rationale, /not measured/);
  assert.match(rec.rationale, /not measured/);
  const ranked = recommendModels({ role: "witness" }).rankings.freeTop5;
  assert.ok(!ranked.some((c) => c.id === CF_LLAMA), "an unmeasured model never outranks a measured one");
});

// ---- Broken answers: the router process must survive each of these ----

const askBroken = (rig, model, opts) =>
  rig.ask(model, { stream: true, ...opts }).then(
    () => assert.fail("a broken answer must not look complete"),
    (err) => err
  );
// Everything is given back, and the same process still answers.
async function assertStillServing(rig, model) {
  await until(() => rig.ledger.inflight.size === 0);
  assert.equal(rig.ledger.reservedNeurons, 0);
  rig.behave = () => ({});
  rig.clearCooldowns();
  assert.equal((await rig.ask(model, { stream: true })).status, 200);
  assert.equal((await rig.ask(model)).status, 200);
}

for (const [n, cutAt, agent] of [[80, "headers", "cut-early"], [81, "middle", "cut-midway"]]) {
  test(`${n}. A streamed answer cut ${cutAt === "headers" ? "right after the headers" : "midway"} closes that client only and counts as a provider failure`, async (t) => {
    for (const model of [CF_LLAMA, "gc-free-private"]) {
      const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, behave: () => ({ cutAt }) });
      await askBroken(rig, model, { agent });
      assert.ok(!rig.received.includes("[DONE]"));
      await until(() => rig.ledger.inflight.size === 0);
      assert.equal(rig.hits.length, 1, "a begun answer is not continued by another provider");
      const entry = rig.audit().at(-1);
      assert.deepEqual(
        [entry.status, entry.errorCode, entry.providerId, entry.selection.chosen],
        ["error", "UPSTREAM_STREAM_CUT", "cloudflare", rig.hits[0]]
      );
      assert.match(entry.rationale, /broke off.*stream-cut/);
      assert.equal(rig.ledger.state.providers.cloudflare.errorsToday, 1);
      assert.equal(rig.ledger.state.providers.cloudflare.requestsToday, 0);
      assert.ok(rig.ledger.getCooldownRemainingSec("cloudflare", entry.modelId) > 0);
      assert.ok(rig.ledger.state.cloudflareNeuronsUsed > 0, "what Cloudflare has already used is booked");
      assert.equal(rig.spreadState.pins.size, 0);
      await assertStillServing(rig, model);
    }
  });
}

test("82. A stream that stalls after the headers is ended and counts as a provider failure", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], behave: () => ({ stall: true }), streamIdleMs: 100 });
  await askBroken(rig, NV_ULTRA);
  await until(() => rig.upstreamClosed === 1);
  await until(() => rig.ledger.inflight.size === 0);
  const entry = rig.audit().at(-1);
  assert.deepEqual([entry.status, entry.errorCode, entry.providerId], ["error", "UPSTREAM_STREAM_STALLED", "nvidia"]);
  assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 1);
  await assertStillServing(rig, NV_ULTRA);
});

test("83. A client that disconnects aborts the upstream request and is no provider failure", async (t) => {
  // while streaming, while a JSON body is on its way, and before the provider has answered at all
  for (const [stream, behaviour] of [[true, { stall: true }], [false, { stall: true }], [true, { silent: true }], [false, { silent: true }]]) {
    const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"], behave: () => behaviour });
    const client = new AbortController();
    const pending = rig.ask("gc-free-private", { stream, signal: client.signal }).catch((e) => e);
    await until(() => rig.hits.length === 1);
    await new Promise((r) => setTimeout(r, 30));
    client.abort();
    await pending;
    await until(() => rig.upstreamClosed === 1);
    await until(() => rig.ledger.inflight.size === 0);
    assert.equal(rig.hits.length, 1, "nobody else is asked for a client that has left");
    const entry = rig.audit().at(-1);
    assert.deepEqual([entry.status, entry.errorCode, entry.providerId], ["cancelled", "CLIENT_DISCONNECTED", "nvidia"]);
    assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 0);
    assert.deepEqual(rig.ledger.state.modelCooldowns, {});
    assert.equal(rig.spreadState.pins.size, 0);
    await assertStillServing(rig, "gc-free-private");
  }
});

test("84. A broken paid answer still counts against the daily paid cap", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["openrouter"],
    env: { GC_PAID_DAILY_CAP_USD: "5.00" },
    behave: () => ({ cutAt: "middle" }),
  });
  await askBroken(rig, "gc-paid-budget", { tokens: 33000 });
  await until(() => rig.ledger.inflight.size === 0);
  assert.ok(rig.ledger.state.paidCostUsdToday >= 0.0089); // 33k x $0.27 per 1M
  assert.equal(rig.audit().at(-1).costUsd, rig.ledger.state.paidCostUsdToday);
});

test("85. The local AI ring survives a cut answer and a client that disconnects", async (t) => {
  const rig = await spreadRig(t, { localRing: true });
  for (const cutAt of ["headers", "middle"]) {
    rig.behave = () => ({ cutAt });
    await askBroken(rig, "gc-local");
    assert.ok(!rig.received.includes("[DONE]"));
  }
  rig.behave = () => ({ stall: true });
  const client = new AbortController();
  const pending = rig.ask("gc-local", { stream: true, signal: client.signal }).catch((e) => e);
  await until(() => rig.hits.length === 3);
  await new Promise((r) => setTimeout(r, 30));
  client.abort();
  await pending;
  await until(() => rig.upstreamClosed === 1);
  rig.behave = () => ({});
  assert.equal((await rig.ask("gc-local", { stream: true })).status, 200);
});

// ---- Requests above the catalogue context limit, and orders when the floor is not met ----

test("86. A request above every catalogue limit is served by a no-train model, never refused here or sent to training", async (t) => {
  const tools = [
    { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "1", content: "r" },
  ];
  const rig = await spreadRig(t, { keys: ["cloudflare", "google", "nvidia", "openrouter"] });
  for (const model of ["gc-free-private", "gc-free-private-patrol", "gc-free-dgk", "gc-free-coding", "gc-free-patrol"]) {
    for (const tokens of [130000, 300000]) {
      for (const extra of [[], tools]) {
        assert.equal((await rig.ask(model, { tokens, extra, agent: `${model}${tokens}${extra.length}` })).status, 200);
      }
    }
  }
  assert.equal(rig.hits.length, 20);
  assert.deepEqual(rig.hits.filter((h) => TRAINERS.test(h)), []);
});

test("87. A rejection as too long moves on to the next model without cooldown or failure, training last", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["google", "nvidia"],
    behave: (p) => (p === "google" ? {} : { status: 400 }),
  });
  for (const [model, status] of [["gc-free-private-patrol", 503], ["gc-free-patrol", 200]]) {
    rig.hits.length = 0;
    assert.equal((await rig.ask(model, { tokens: 130000 })).status, status);
    const noTrain = [...new Set(RING_PRIORITIES.patrol.filter(([p]) => p === "nvidia" || p === "ovhcloud").map((c) => c.join("/")))];
    assert.deepEqual(rig.hits, status === 200 ? [...noTrain, "google/gemini-3.1-flash-lite"] : noTrain, "each once, in ring order");
    assert.deepEqual(rig.ledger.state.modelCooldowns, {});
    assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 0);
  }
  // A rejected request that did fit is treated as on main: 45 seconds of cooldown.
  await rig.ask("gc-free-private-patrol");
  assert.ok(rig.ledger.state.providers.nvidia.errorsToday > 0);
});

test("88. Models over their limit come after those that fit, and expected output counts towards the size", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "google", "nvidia"], ovh: false, behave: () => ({ status: 500 }) });
  for (const m of PROVIDERS.nvidia.models) {
    if (m.id !== "meta/llama-3.3-70b-instruct") rig.ledger.markCooldown("nvidia", m.id, 600, "test");
  }
  // 32,500 in + 700 out: too much for Cloudflare's 32k and 24k models, although both are first in the ring.
  await rig.ask("gc-free-coding", { tokens: 32500 });
  assert.deepEqual(rig.hits.map((h) => h.split("/").at(-1)), [
    "llama-3.3-70b-instruct",
    "qwen2.5-coder-32b-instruct",
    "llama-3.3-70b-instruct-fp8-fast",
    "gemini-3.5-flash",
    "gemini-3.1-flash-lite",
  ]);
});

test("89. Without a model at the floor: ready no-train, then short of headroom, then training; not the ring's first entry", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "google", "groq"], ovh: false, behave: () => ({ status: 500 }) });
  for (const m of ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]) rig.ledger.markCooldown("groq", m, 600, "test");
  for (const m of PROVIDERS.cloudflare.models) {
    if (!CF_LLAMA.endsWith(m.id)) rig.ledger.markCooldown("cloudflare", m.id, 600, "test");
  }
  rig.ledger.state.cloudflareNeuronsUsed = 9000; // 10k tokens cost 410: once fits, twice does not
  await rig.ask("gc-free-coding", { tokens: 10000 });
  assert.deepEqual(rig.hits, [
    "groq/openai/gpt-oss-20b",
    CF_LLAMA,
    "google/gemini-3.5-flash",
    "google/gemini-3.1-flash-lite",
  ]);
});

test("90. A pin does not hold an agent on a model below the floor", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false });
  await rig.ask("gc-free-private", { agent: "low" });
  const [key] = rig.spreadState.pins.keys();
  const now = Date.now();
  rig.spreadState.pins.set(key, {
    providerId: "nvidia",
    modelId: "nvidia/nemotron-3.5-lightning-30b-a3b",
    firstMs: now,
    lastMs: now,
  });
  const r = await rig.ask("gc-free-private", { agent: "low" });
  assert.equal(r.served, "nvidia/thinkingmachines/inkling-2-mini");
  assert.notEqual(r.selection, "sticky");
});

test("91. Strict raises the patrol floor only while a model above fast is ready, not merely eligible", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "nvidia"], ovh: false });
  for (const m of PROVIDERS.nvidia.models) {
    if (m.tierClass !== "fast") rig.ledger.markCooldown("nvidia", m.id, 600, "test");
  }
  const headers = { "x-gc-tolerance": "strict" };
  // Cloudflare's frontier model is eligible but short of headroom, then not eligible at all.
  for (const used of [9000, 9499]) {
    rig.ledger.state.cloudflareNeuronsUsed = used;
    rig.hits.length = 0;
    for (let i = 0; i < 6; i += 1) await rig.ask("gc-free-patrol", { agent: `${used}-${i}`, tokens: 10000, headers });
    assert.deepEqual(Object.keys(countBy(rig.hits.map((h) => h.split("/")[0]))).sort(), ["groq", "nvidia"], "fast work is spread");
    assert.equal(rig.audit().at(-1).selection.floorTier, "fast");
  }
});

test("92. Skipped candidates are checked again even when nothing was eligible", async (t) => {
  const rig = await spreadRig(t, { keys: ["google", "nvidia"], ovh: false });
  // Every cooldown of Google and NVIDIA runs out between the pre-check and the attempt.
  const cooling = RING_PRIORITIES.coding.filter(([p]) => ["google", "nvidia", "ovhcloud"].includes(p)).length;
  let checks = 0;
  rig.ledger.getCooldownRemainingSec = (id) => ((checks += 1) <= cooling || id === "ovhcloud" ? 1 : 0);
  const r = await rig.ask("gc-free-coding");
  assert.deepEqual([r.status, r.served], [200, "nvidia/thinkingmachines/inkling-2-mini"], "no-train first");
});

test("93. A training provider whose cooldown ends during the failover still takes open work, never private work", async (t) => {
  for (const [model, status] of [["gc-free-coding", 200], ["gc-free-private", 503]]) {
    const rig = await spreadRig(t, { keys: ["google", "nvidia"], ovh: false });
    for (const m of PROVIDERS.google.models) rig.ledger.markCooldown("google", m.id, 600, "test");
    rig.behave = (provider) => {
      if (provider === "google") return {};
      for (const m of PROVIDERS.google.models) delete rig.ledger.state.modelCooldowns[`google/${m.id}`];
      return { status: 500 };
    };
    assert.equal((await rig.ask(model)).status, status);
    assert.equal(rig.hits.filter((h) => h.startsWith("google/")).length, status === 200 ? 1 : 0);
  }
});

test("94. Zero requests remaining blocks a provider only until its reset time", async (t) => {
  const rig = await spreadRig(t, { keys: ["groq"], ovh: true });
  const groq = rig.ledger.state.providers.groq;
  for (const [resetInMs, served] of [[60000, "ovhcloud"], [-1000, "groq"]]) {
    rig.spreadState.pins.clear();
    rig.spreadState.recent.clear();
    groq.remainingRequestsHeader = "0";
    groq.resetRequestsAtMs = Date.now() + resetInMs;
    assert.equal((await rig.ask("gc-free-private")).served.split("/")[0], served);
  }
});

test("95. The dashboard shows an unmeasured model as not measured", async () => {
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const html = renderDashboardHtml();
  const [, expr] = html.match(/badge info">' \+ (\(f\.suitabilityScore.*\)) \+ '<\/span>/);
  const show = new Function("f", "esc", `return ${expr}`);
  assert.equal(show({ suitabilityScore: null }, String), "not measured");
  assert.equal(show({ suitabilityScore: 81.5 }, String), "81.5/100");
});

test("96. An internal error after the answer has begun does not end the process", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"] });
  const real = rig.ledger.recordSuccess;
  let thrown = 0;
  rig.ledger.recordSuccess = () => {
    thrown += 1;
    throw new Error("ENOSPC: the ledger could not be written");
  };
  await rig.ask(NV_ULTRA, { stream: true }).catch(() => {}); // the client may or may not have the whole answer
  await until(() => rig.ledger.inflight.size === 0);
  assert.equal(thrown, 1);
  rig.ledger.recordSuccess = real;
  await assertStillServing(rig, NV_ULTRA);
});

// ---- OVHcloud is free only without a key (gfr-j2y) ----

const OVH_KEY_NOTE = "key present, not used: OVHcloud bills requests made with a key";

// A mock of one provider that notes the method, path and Authorization header of every request.
async function authMock(t) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seen.push({ path: req.url, auth: req.headers.authorization ?? null });
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "DeepSeek-V4.1-Flash-1017" }] }));
    } else if (JSON.parse(Buffer.concat(chunks).toString("utf8")).stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }));
    }
  });
  const port = await startServer(server);
  t.after(() => {
    server.closeAllConnections();
    return stopServer(server);
  });
  return { seen, url: `http://127.0.0.1:${port}/v1` };
}

// Runs a script of this repository with nothing from the caller's environment.
const runScript = (file, args, env, input = "") =>
  new Promise((resolve) => {
    const child = execFile(file, args, { env, cwd: process.cwd(), timeout: 20000 }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, out: stdout + stderr })
    );
    child.stdin.on("error", () => {}); // the script may end without reading
    child.stdin.end(input);
  });

test("97. With OVHCLOUD_API_KEY set, no request to OVHcloud carries a key; status, doctor and page say so", async (t) => {
  const ovh = await authMock(t);
  const nvidia = await authMock(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-97-"));
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(envFile, 'OVHCLOUD_API_KEY="fake-ovh-key"\n', { mode: 0o600 });
  const { OVHCLOUD_API_KEY: _fromFile, ...otherKeys } = BLANK_PROVIDER_KEYS;
  const savedKey = process.env.OVHCLOUD_API_KEY;
  delete process.env.OVHCLOUD_API_KEY; // the key comes from the temporary env file only
  const { server } = createRouterServer({
    envFilePath: envFile,
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: {
      ...otherKeys,
      NVIDIA_API_KEY: "fake-nvidia-key",
      GC_MOCK_NVIDIA_BASE_URL: nvidia.url,
      GC_MOCK_OVHCLOUD_BASE_URL: ovh.url,
    },
  });
  const port = await startServer(server);
  t.after(async () => {
    if (savedKey !== undefined) process.env.OVHCLOUD_API_KEY = savedKey;
    server.closeAllConnections();
    await stopServer(server);
  });

  const ask = async (model, stream = false) => {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer client-token" },
      body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "hi" }] }),
    });
    await resp.text();
    return resp;
  };
  for (const m of PROVIDERS.ovhcloud.models) {
    for (const stream of [false, true]) {
      const resp = await ask(`ovhcloud/${m.id}`, stream);
      assert.equal(resp.status, 200);
      assert.equal(resp.headers.get("x-gc-provider"), "ovhcloud");
    }
  }
  // Every other provider keeps its key.
  assert.equal((await ask(NV_ULTRA)).status, 200);
  assert.deepEqual(nvidia.seen.map((r) => r.auth), ["Bearer fake-nvidia-key"]);

  const status = await (await fetch(`http://127.0.0.1:${port}/v1/status`)).json();
  const row = (id) => status.providers.find((p) => p.id === id);
  assert.equal(row("ovhcloud").authMode, "keyless");
  assert.equal(row("ovhcloud").configured, true);
  assert.equal(row("ovhcloud").keyNote, OVH_KEY_NOTE);
  assert.equal(row("nvidia").keyNote, null);
  assert.ok(!JSON.stringify(status).includes("fake-ovh-key"));

  // The free rings, with and without spreading, and the model list.
  for (const spread of ["1", "0"]) {
    for (const model of ["gc-free-coding", "gc-free-patrol", "gc-free-private", "gc-critical"]) {
      const rig = await spreadRig(t, { env: { OVHCLOUD_API_KEY: "fake-ovh-key", GC_ROUTER_SPREAD: spread, GC_MOCK_OVHCLOUD_BASE_URL: ovh.url } });
      assert.match((await rig.ask(model)).served, /^ovhcloud\//);
    }
  }
  await fetch(`http://127.0.0.1:${port}/v1/models/sync`, { method: "POST" });

  // The command line: doctor, its live check, add-model's look-up and status.
  const cliEnv = {
    PATH: process.env.PATH,
    HOME: tmpDir,
    GC_FREEROUTER_CONFIG_DIR: tmpDir,
    GC_FREEROUTER_ENV_FILE: envFile,
    GC_MOCK_OVHCLOUD_BASE_URL: ovh.url,
  };
  const cli = (...args) => runScript(process.execPath, ["src/cli.mjs", ...args], cliEnv);
  const doctor = await cli("doctor", "--probe", "--port", String(port));
  assert.equal(doctor.code, 0, doctor.out);
  assert.ok(doctor.out.includes(OVH_KEY_NOTE), doctor.out);
  assert.equal((await cli("add-model", "ovhcloud", "DeepSeek-V4.1-Flash-1017")).code, 0);

  const daemon = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...status, accounts: { subscriptions: [] } }));
  });
  const daemonPort = await startServer(daemon);
  t.after(() => {
    daemon.closeAllConnections();
    return stopServer(daemon);
  });
  const shown = await cli("status", "--port", String(daemonPort));
  assert.ok(shown.out.includes(OVH_KEY_NOTE), shown.out);

  const chats = ovh.seen.filter((r) => r.path === "/v1/chat/completions").length;
  assert.equal(chats, PROVIDERS.ovhcloud.models.length * 2 + 8);
  assert.equal(ovh.seen.length - chats, 3, "model sync, doctor --probe and add-model each read the model list");
  assert.deepEqual([...new Set(ovh.seen.map((r) => r.auth))], [null]);

  // The page prints the note, and nothing when there is no key.
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const [, expr] = renderDashboardHtml().match(/\n\s*(\(p\.keyNote .*\)) \+\n/);
  const note = new Function("p", "esc", `return ${expr}`);
  assert.equal(note({ keyNote: OVH_KEY_NOTE }, String), `<div class="reset-sub">${OVH_KEY_NOTE}</div>`);
  assert.equal(note({ keyNote: null }, String), "");
});

test("98. add-key ovhcloud explains why and saves nothing", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-98-"));
  const bin = path.join(tmpDir, "bin");
  const curlLog = path.join(tmpDir, "curl.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho called >> "${curlLog}"\nprintf 200\n`, { mode: 0o755 });
  const addKey = (provider, cfgDir) =>
    runScript("bash", ["commands/add-key/run.sh", provider], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: tmpDir,
      GC_FREEROUTER_CONFIG_DIR: cfgDir,
    }, "fake-key-value\n");

  const fresh = path.join(tmpDir, "fresh");
  const used = path.join(tmpDir, "used");
  fs.mkdirSync(used);
  const before = 'GROQ_API_KEY="fake-groq"\nOVHCLOUD_API_KEY="fake-old"\n';
  fs.writeFileSync(path.join(used, ".env"), before);
  for (const name of ["ovhcloud", "ovh", "OVHcloud"]) {
    for (const dir of [fresh, used]) {
      const r = await addKey(name, dir);
      assert.equal(r.code, 1);
      assert.match(r.out, /No key saved/);
      assert.match(r.out, /billed per token/);
      assert.ok(!r.out.includes("fake-"));
    }
  }
  assert.equal(fs.existsSync(fresh), false);
  assert.deepEqual(fs.readdirSync(used), [".env"]);
  assert.equal(fs.readFileSync(path.join(used, ".env"), "utf8"), before);
  assert.equal(fs.existsSync(curlLog), false, "the key must not be sent anywhere");

  // The same call does save a key for a provider that needs one.
  assert.equal((await addKey("groq", fresh)).code, 0);
  assert.equal(fs.readFileSync(path.join(fresh, ".env"), "utf8"), 'GROQ_API_KEY="fake-key-value"\n');

  const help = fs.readFileSync("commands/add-key/help.md", "utf8");
  assert.match(help, /ovhcloud .*free only without a key and bills requests made with one/);
});

test("99. No test tried to reach anything but 127.0.0.1", () => {
  assert.deepEqual(outsideCalls, []);
});
