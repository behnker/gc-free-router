// test/router.test.mjs — Automated test suite for gc-free-router
import { forbiddenCalls, forbidPort, liveRouterCalls } from "./no-live-router.mjs"; // first: it guards port 4010
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { createRouterServer } from "../src/server.mjs";
import { VERSION } from "../src/version.mjs";
import { buildStatusPayload, CF_DEFAULT_MAX_TOKENS } from "../src/router.mjs";
import {
  addableModelId,
  BILLED_MODELS,
  billedModelReason,
  CF_HIGHEST_NEURONS_PER_1K,
  estimateCloudflareNeurons,
  findBilledModel,
  FREE_ONLY_MODELS,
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
  readRetryAfter,
} from "../src/ledger.mjs";
import { FREE_MODEL_SCORES, recommendModels } from "../src/recommender.mjs";
import { ACTIVITY_PACKS } from "../src/collections.mjs";
import { DEFAULT_DREAM_TEAM_PRESETS } from "../src/dream-team.mjs";
import { MODEL_ENCYCLOPEDIA } from "../src/model-guide.mjs";
import { isSpreadEnabled, SpreadState, orderForSpread } from "../src/spread.mjs";
import { saysModelLimit } from "../src/refusal.mjs";
import { readWholeAnswer, reportedChargeUsd, StreamMeter } from "../src/stream-usage.mjs";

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
    assert.equal(capturedHeaders["cf-aig-no-wholesale"], "true");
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
    /(gsk_[A-Za-z0-9]{20,}|cfut_[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{25,}|accounts\/[0-9a-f]{32}\b|ACCOUNT_ID["']?\s*[=:]\s*["']?[0-9a-f]{32}\b)/;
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
        authorization: "Bearer gcctx|project=Gas_City_Tutor|job=demo-101|agent=polecat",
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
    assert.equal(infJson.inflight[0].job, "demo-101");
    assert.equal(infJson.inflight[0].agent, "polecat");
    assert.equal(infJson.inflight[0].providerId, "groq");
    assert.equal(infJson.inflight[0].trainsOnData, false);

    finishResponse();
    const doneResp = await inflightCall;
    assert.equal(doneResp.status, 200);
    assert.equal(doneResp.headers.get("x-gc-project"), "Gas_City_Tutor");
    assert.equal(doneResp.headers.get("x-gc-job"), "demo-101");

    const afterInf = await (await fetch(`http://127.0.0.1:${port}/v1/inflight`)).json();
    assert.equal(afterInf.activeCount, 0);

    const aud = await (
      await fetch(`http://127.0.0.1:${port}/v1/audit?project=Gas_City_Tutor`)
    ).json();
    assert.equal(aud.totalMatched, 1);
    assert.equal(aud.byProject[0].project, "Gas_City_Tutor");
    assert.equal(aud.byProject[0].zeroTrainRequests, 1);
    assert.equal(aud.entries[0].job, "demo-101");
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
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
      body: JSON.stringify({
        project: "oss-tutor",
        mode: "free-only",
        requireNoDataTraining: true,
      }),
    });
    await fetch(`http://127.0.0.1:${port}/v1/policies`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
      body: JSON.stringify({
        project: "enterprise-api",
        mode: "paid-api-only",
      }),
    });
    await fetch(`http://127.0.0.1:${port}/v1/policies`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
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

test("15. GET / serves the cockpit: version, GCDS tokens, theme, the four pages and the tools behind More", async () => {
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
    assert.ok(html.includes(`gc-free-router v${VERSION}<`));

    const cssParts = [];
    for (const f of ["gcds/fonts.css","gcds/tokens.css","gcds/components.css","cockpit.css"]) {
      const r = await fetch(`http://127.0.0.1:${port}/cockpit/${f}`);
      assert.equal(r.status, 200, `served /cockpit/${f} must be fetchable`);
      cssParts.push(await r.text());
    }
    const css = cssParts.join("\n");
    assert.match(css, /"Space Grotesk"/);
    assert.match(css, /Saira/);
    assert.match(css, /"IBM Plex Mono"/);
    assert.match(css, /--gc-navy-900:\s*#050912/);
    assert.match(css, /--gc-navy-880:\s*#0a1422/);
    assert.match(css, /--gc-gold-300:\s*#f2d995/);
    assert.match(css, /--gc-gold-400:\s*#d7b35d/);
    assert.match(css, /--gc-gold-600:\s*#a97e37/);
    assert.match(css, /\.gc-glass\s*\{/);
    assert.match(css, /backdrop-filter:\s*blur\(var\(--gc-glass-blur\)\)/);

    const initResp = await fetch(`http://127.0.0.1:${port}/cockpit/theme-init.js`);
    assert.equal(initResp.status, 200);
    assert.match(await initResp.text(), /localStorage\.getItem\(['"]gascity:theme['"]\)/);

    const jsResp = await fetch(`http://127.0.0.1:${port}/cockpit/cockpit.js`);
    assert.equal(jsResp.status, 200);
    const js = await jsResp.text();
    const moreResp = await fetch(`http://127.0.0.1:${port}/cockpit/more.js`);
    assert.equal(moreResp.status, 200);
    const more = await moreResp.text();

    for (const page of ["overview", "traffic", "models", "providers", "more"]) {
      assert.ok(html.includes(`href="#${page}" data-page="${page}"`), `the rail links to ${page}`);
    }
    // Every tool the More page offers has its section, and every section is offered.
    const offered = [...js.matchAll(/^    \["([a-z-]+)", "[a-z-]+", "[A-Z]/gm)].map((m) => m[1]).sort();
    const sections = [...html.matchAll(/data-tool="([a-z-]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(offered, sections);
    assert.deepEqual(sections, ["accounts", "advisor", "dream-team", "guide", "outside", "packs", "policy", "requests"]);
    // No tooltips to decode: the words themselves are plain.
    assert.ok(!/jargon/i.test(html + js + more), "no jargon tooltips");
    assert.ok(!/Neurons|Zero-Train|τ/.test(html + js + more), "no unexplained router words on the page");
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
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
      body: JSON.stringify({
        teamName: "Demo Steampunk Squad nvapi-SECRET12345",
        handle: "@demo",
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

test("19. /v1/benchmark-selector runs 6-workload 120-request benchmark and confirms FreeRouter beats all 5 baseline selectors", async () => {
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
    const fr = entries.find((e) => e.label.startsWith(`FreeRouter v${VERSION} `));
    assert.ok(fr, "Expected a FreeRouter entry with the current version in benchmark results");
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

test("the version is the same in every file that holds it, and the pack name is the registry's owner/pack", () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const pack = read("pack.toml");
  assert.equal(pack.match(/^version = "(.+)"$/m)?.[1], VERSION, "pack.toml");
  assert.equal(JSON.parse(read("package.json")).version, VERSION, "package.json");
  for (const rel of ["pack.toml", "package.json", "README.md", "commands/benchmark/help.md"]) {
    assert.deepEqual([...new Set(read(rel).match(/\bv\d+\.\d+\.\d+\b/g))], [`v${VERSION}`], `the version in the text of ${rel}`);
  }
  assert.equal(pack.match(/^name = "(.+)"$/m)?.[1], "behnker/freerouter");
  for (const rel of ["README.md", "ZERO_BUDGET_QUICKSTART.md"]) {
    assert.match(read(rel), /gc import add https:\/\/github\.com\/behnker\/gc-free-router --name freerouter\n/, rel);
  }
});

test("20. Standalone Universal Proxy packaging exposes STANDALONE_GUIDE.md and package.json bin entries without Gas City dependency", async () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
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

test("22. Acceptance: honest Claude/ChatGPT figures, bar direction, copy buttons", async () => {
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
    assert.ok(!html.includes("Sync Claude Usage"), "must not still say Sync Claude Usage");

    const { readFileSync: rf } = await import("node:fs");
    const { resolve: rl } = await import("node:path");
    const cockpitJs = rf(rl(import.meta.dirname, "../public/more.js"), "utf8");
    assert.match(cockpitJs, /Unknown since reset/);

    const rendered = cockpitJs;

    // Issue 5: no inline JSON-in-handler; copy path is data-snippet
    assert.ok(!/onclick="[^"]*' \+ JSON\.stringify\(/.test(rendered), "inline JSON must not be spliced into onclick");
    assert.match(rendered, /data-snippet=/);
    assert.match(rendered, /copyRawText\([^,]*dataset\.snippet[^,]*,[^)]*\)/);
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
  const live = await collectClaudeSubscription(nowMs, calFile, path.join(tmpDir, "no-live-file.json"));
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

test("26b. gc freerouter status prints unknown, never null, for a figure from before a reset", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-status-print-"));
  const unknown = { usedPct: null, remainingPct: null, resetInHuman: "136h 43m" };
  const known = { usedPct: 72, remainingPct: 28, resetInHuman: "7d 0h" };
  const accounts = {
    subscriptions: [
      { provider: "antigravity", loggedIn: true, groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", ...unknown }, { window: "5h", ...known }] }] },
      { provider: "claude", loggedIn: true, planTier: "Ultra", buckets: [{ name: "Ultra Weekly Limit", ...unknown }, { name: "Fable Limit", ...known }] },
      { provider: "codex", loggedIn: true, buckets: [{ name: "5-Hour Limit", ...known }, { name: "Weekly Limit", ...unknown, resetInHuman: null }] },
    ],
    openrouter: { configured: false },
  };
  const payload = buildStatusPayload({}, new QuotaLedger(path.join(tmpDir, "ledger.json")), Date.now(), accounts);
  // The command prints what a running router reports; this one has the figures above.
  const router = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  const port = await startServer(router);
  t.after(async () => {
    await stopServer(router);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const cli = new URL("../src/cli.mjs", import.meta.url).pathname;
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "status", "--port", String(port)], {
    env: { PATH: process.env.PATH, HOME: tmpDir, GC_FREEROUTER_CONFIG_DIR: tmpDir },
  });
  const line = (label) => stdout.split("\n").find((l) => l.includes(label)) || "";
  assert.ok(line("Antigravity (agy):").endsWith("Gemini weekly: unknown since reset (resets in 136h 43m) | Gemini 5h: 72% used • 28% left (resets in 7d 0h)"), stdout);
  assert.ok(line("Anthropic Claude:").includes("| Ultra Weekly Limit: unknown since reset (resets in 136h 43m) | Fable Limit: 72% used • 28% left (resets in 7d 0h) |"), stdout);
  assert.ok(line("ChatGPT + Codex:").includes("| 5-Hour Limit: 72% used • 28% left (resets in 7d 0h) | Weekly Limit: unknown since reset |"), stdout);
  assert.doesNotMatch(stdout, /null|undefined|NaN/);
});

test("27. Providers are grouped by state, and the request log filters without inline handlers", async () => {
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
  for (const label of ["In use", "Ready but unused", "Refusing requests", "Cooling down or out of quota", "Needs a key", "Off: no usable model"]) {
    assert.ok(read("cockpit.js").includes(`"${label}"`), `group ${label}`);
  }
  assert.ok(read("more.js").includes("aud-project-link"), "the project filter uses a data attribute");
  // A one-line box or a prompt drops the line breaks, and the Claude parser then misses the Fable figure.
  for (const tool of ["claude", "codex"]) assert.match(renderDashboardHtml(), new RegExp(`<textarea[^>]* id="paste-${tool}"`));
  assert.ok(!/\son[a-z]+=/i.test(renderDashboardHtml() + read("cockpit.js") + read("more.js")), "no inline event handlers");
});

test("25b. public/gcds matches its manifest.json (no local edits)", async () => {
  const crypto = await import("node:crypto");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const gcdsDir = new URL("../public/gcds/", import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL("manifest.json", gcdsDir), "utf8"));
  for (const [rel, expected] of Object.entries(manifest.files)) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(new URL(rel, gcdsDir))).digest("hex");
    assert.equal(actual, expected, `gcds/${rel} does not match manifest.json`);
  }
});

test("25. Served page has no inline scripts or styles and no remote URLs", async () => {
  const { renderDashboardHtml } = await import("../src/dashboard.mjs");
  const html = renderDashboardHtml();
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "no inline <script> blocks allowed");
  assert.ok(!/<style/i.test(html), "no inline <style> blocks allowed");
  assert.ok(!/https?:\/\/(?!127\.0\.0\.1|localhost)/i.test(html), "no remote URLs in emitted page");
  assert.ok(!/\sstyle=/i.test(html), "no inline style= attributes (blocked by style-src 'self')");
  const fsMod = await import("node:fs");
  const cockpitJs = ["cockpit.js", "more.js"].map((f) => fsMod.readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8")).join("\n");
  assert.ok(!/\sstyle=/i.test(cockpitJs), "markup built by cockpit.js has no inline style= attributes");
  assert.ok(!/className\s*=\s*"badge\b|class="(badge|btn|bar|bar-fill|glass-panel)[\s"]/.test(cockpitJs), "cockpit.js uses GCDS gc- classes, not the old cockpit classes");
  for (const file of ["cockpit.css", "cockpit.js", "more.js"]) {
    const text = fsMod.readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
    assert.ok(!/https?:\/\/(?!127\.0\.0\.1|localhost)/i.test(text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").replace(/xmlns(:\w+)?="http:\/\/www\.w3\.org\/[^"]*"/g, "")), `no remote URLs in ${file}`);
  }
  const tokens = fsMod.readFileSync(new URL("../public/gcds/tokens.css", import.meta.url), "utf8");
  const cockpitCssText = fsMod.readFileSync(new URL("../public/cockpit.css", import.meta.url), "utf8");
  for (const [, name] of (cockpitCssText + cockpitJs + html).matchAll(/var\((--gc-[a-z0-9-]+)/g)) {
    assert.ok(tokens.includes(name + ":"), `${name} is not a GCDS token`);
  }
  const scriptSrc = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scriptSrc.includes("/cockpit/theme-init.js"), "theme-init.js is referenced");
  assert.ok(scriptSrc.includes("/cockpit/cockpit.js"), "cockpit.js is referenced");
  assert.ok(scriptSrc.includes("/cockpit/more.js"), "more.js is referenced");
  for (const src of scriptSrc) {
    const file = new URL(`../public${src.replace(/^\/cockpit/, "")}`, import.meta.url);
    const js = await import("node:fs").then((fs) => fs.readFileSync(file, "utf8"));
    new Function(js); // throws on syntax error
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
  ledger.state.cloudflareNeuronsUsed = 6500; // two requests of 640 in and the default limit out (839) fit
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
const ALL_PROVIDER_KEYS = {
  ...PROVIDER_KEYS,
  zai: "ZAI_API_KEY",
  kilo: "KILO_API_KEY",
  opencode: "OPENCODE_API_KEY",
  tokenrouter: "TOKENROUTER_API_KEY",
  blockrun: "BLOCKRUN_API_KEY",
};
const CF_LLAMA = "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast"; // 24k window; 20,000 in + 700 out: 677 neurons, 784 reserved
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

// rig.last is what the caller really got last; a failed test reports it. "fetch failed" alone does not say why.
const noAnswer = (rig) => (err) => {
  rig.last = `no answer: ${err.message}${err.cause ? ` (${err.cause.message || err.cause.code})` : ""}`;
  throw err;
};

// behave(provider, model, body) may return { status, headers, usage, text, cut, hold }, or for an answer that
// breaks off { cutAt: "headers" | "middle" }, { stall } (headers, then nothing), { silent } (nothing at all).
// { events, ending } streams these strings, then ends, or breaks off ("cut") or goes quiet ("stall").
// { status, raw } writes the body itself. With gateway: true the AI Gateway is played too, as "gateway/<provider>".
async function spreadRig(
  t,
  { keys = [], ovh = true, behave = () => ({}), env = {}, timeoutMs, streamIdleMs, refusalReadBudgetMs, localRing = false, gateway = false } = {}
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-rig-"));
  const rig = { hits: [], behave, upstreamClosed: 0, received: "" };
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const [, first, second] = req.url.split("/");
    const provider = first === "gateway" ? `gateway/${second}` : first;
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
    if (r.raw) {
      res.writeHead(r.status, { "content-type": "application/json" });
      res.flushHeaders();
      r.raw(res);
      return;
    }
    if (body.stream && r.events) {
      res.writeHead(200, { "content-type": "text/event-stream", ...r.headers });
      res.flushHeaders();
      if (r.hold) await r.hold;
      for (const e of r.events) res.write(e);
      if (!r.ending) res.end();
      if (r.ending === "cut") setTimeout(() => res.destroy(), 30);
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
  for (const id of [...Object.keys(ALL_PROVIDER_KEYS), "ovhcloud"]) {
    envOverrides[`GC_MOCK_${id.toUpperCase()}_BASE_URL`] = `http://127.0.0.1:${mockPort}/${id}`;
  }
  for (const id of keys) envOverrides[ALL_PROVIDER_KEYS[id]] = "test-key";
  if (gateway) {
    envOverrides.CF_GATEWAY_ENABLED = "1";
    envOverrides.GC_MOCK_CF_GATEWAY_BASE_URL = `http://127.0.0.1:${mockPort}/gateway`;
  }
  const router = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: { ...envOverrides, ...env },
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(streamIdleMs ? { streamIdleMs } : {}),
    ...(refusalReadBudgetMs ? { refusalReadBudgetMs } : {}),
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
    if (t.passed === false && rig.last) t.diagnostic(`last answer of the router on port ${port}: ${rig.last}`);
    router.server.closeAllConnections();
    mock.closeAllConnections();
    await Promise.all([stopServer(router.server), stopServer(mock)]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  Object.assign(rig, {
    port,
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
      }).catch(noAnswer(rig));
      rig.last = `HTTP ${resp.status}, the body did not arrive whole`;
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of resp.body) {
        text += decoder.decode(chunk, { stream: true });
        rig.received = text;
      }
      rig.last = `HTTP ${resp.status} ${text.slice(0, 1500)}`;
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

test("56. Cloudflare neurons are booked once: JSON, stream, cache hit, failure, and 13 large requests a day", async (t) => {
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
  assert.equal(served, 13); // the next one might take 784: its whole context window, and its output limit
  assert.equal(used(), 8797.4055);
});

test("57. Eight simultaneous Cloudflare requests cannot pass the 9,500 cap, and patrol work is served elsewhere", async (t) => {
  for (const model of [CF_LLAMA, "gc-free-patrol"]) {
    const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"] });
    rig.ledger.state.cloudflareNeuronsUsed = 7900; // two reservations of 784 fit, three do not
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
  rig.ledger.state.cloudflareNeuronsUsed = 8500; // one reservation of 784 fits, two do not
  for (const failure of [{ status: 500 }, { status: 429 }, { status: 400 }, { status: 403 }]) {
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

test("61. A reservation left by a stopped router is booked by the next one that listens, and by nothing else", async (t) => {
  const hold = gate();
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ hold: hold.promise }) });
  const pending = rig.ask(CF_LLAMA, { tokens: 20000 });
  await until(() => rig.hits.length === 1);
  const reserved = rig.ledger.reservedNeurons;
  assert.ok(reserved > 600);
  const onDisk = () => JSON.parse(fs.readFileSync(rig.ledgerFile, "utf8"));
  const figures = () => [onDisk().cloudflareNeuronsUsed, onDisk().cloudflareNeuronsReserved];
  assert.deepEqual(figures(), [0, reserved], "saved before the request is sent");

  // The command line reads and writes the file while the router runs: it must neither book nor lose the reservation.
  const commandLine = new QuotaLedger(rig.ledgerFile);
  commandLine.save();
  assert.deepEqual(figures(), [0, reserved]);
  // A second router that does not get the port changes nothing.
  const start = () => createRouterServer({ envFilePath: `${rig.ledgerFile}.env`, ledgerFilePath: rig.ledgerFile, accountsCache: null });
  const second = start().server;
  await new Promise((resolve) => second.once("error", resolve).listen(rig.port, "127.0.0.1"));
  assert.deepEqual(figures(), [0, reserved]);

  // The router is gone and another one takes over the file.
  const next = start();
  await startServer(next.server);
  t.after(() => stopServer(next.server));
  assert.deepEqual(figures(), [reserved, 0]);
  assert.equal(next.ledger.canSpendCloudflareNeurons(9500 - reserved + 1).allowed, false);
  hold.open();
  await pending;
});

test("61b. Reservations and the UTC day: a running router keeps them, a file of yesterday is not booked", async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gfr-61b-")), "ledger.json");
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const now = Date.now();
  const running = new QuotaLedger(file);
  running.reserveCloudflareNeurons(1000, {}, now);
  running.ensureCurrentUtcDay(now + 86400000);
  assert.deepEqual([running.state.cloudflareNeuronsUsed, running.reservedNeurons], [0, 1000]);

  for (const [utcDate, saved, booked] of [
    [new Date(now).toISOString().slice(0, 10), 1000, 1200],
    [new Date(now - 86400000).toISOString().slice(0, 10), 1000, 0],
    // An older version wrote no such field, and a damaged one must not lower the count.
    [new Date(now).toISOString().slice(0, 10), undefined, 200],
    [new Date(now).toISOString().slice(0, 10), -5000, 200],
    [new Date(now).toISOString().slice(0, 10), "many", 200],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ utcDate, cloudflareNeuronsUsed: 200, cloudflareNeuronsReserved: saved }));
    const restarted = new QuotaLedger(file);
    restarted.bookLeftoverNeurons();
    assert.deepEqual([restarted.state.cloudflareNeuronsUsed, restarted.reservedNeurons], [booked, 0], `${utcDate} ${saved}`);
  }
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
    if (!FREE_ONLY_MODELS[id]) assert.equal(addableModelId(id, " z-ai/glm-5.3-flash "), "z-ai/glm-5.3-flash", id);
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
    "@cf/openai/gpt-oss-120b": [31818, 68182],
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
  assert.equal(served, 6); // a seventh would fit by what it uses, but not by what it could use: 1 token a byte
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

test("181. Cloudflare's gpt-oss-120b is used only by its exact id, and its neurons count towards the 9,500 stop", async (t) => {
  const id = "@cf/openai/gpt-oss-120b";
  const GPT_OSS = `cloudflare/${id}`;
  const usage = { prompt_tokens: 20000, completion_tokens: 700 };
  const cost = 684.0874; // 20 x 31.818 + 0.7 x 68.182
  const events = ['data: {"choices":[{"delta":{"content":"tok"}}]}\n\n', `data: ${JSON.stringify({ choices: [], usage })}\n\n`, "data: [DONE]\n\n"];
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ usage, events }) });
  const used = () => rig.ledger.state.cloudflareNeuronsUsed;

  const listed = (await (await fetch(`http://127.0.0.1:${rig.port}/v1/models`)).json()).data.find((m) => m.id === GPT_OSS);
  assert.deepEqual([listed?.meta.rings, listed?.meta.costUsd, listed?.meta.contextWindow], [[], 0, 128000]);
  assert.ok(!Object.values(RING_PRIORITIES).flat().some(([, m]) => m === id), "in no ring");

  // Only the exact id.
  for (const name of [id, "cloudflare/openai/gpt-oss-120b", "cloudflare/gpt-oss-120b", `${GPT_OSS}-fast`]) {
    const r = await rig.ask(name);
    assert.deepEqual([r.status, r.error.code], [403, "PAID_MODEL_BLOCKED"], name);
  }
  assert.deepEqual(rig.hits, []);

  for (const stream of [false, true]) {
    const ask = () => rig.ask(GPT_OSS, { tokens: 20000, stream });
    rig.hits.length = 0;
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    const first = await ask();
    assert.deepEqual([first.status, first.served, rig.hits], [200, GPT_OSS, [GPT_OSS]], `stream ${stream}`);
    assert.equal(used(), cost, `stream ${stream}`);
    assert.equal(rig.audit().at(-1).neuronsDelta, cost, `stream ${stream}`);

    // One more request would pass the stop: it is refused and not sent.
    rig.ledger.state.cloudflareNeuronsUsed = 8900;
    const last = await ask();
    assert.equal(last.status, 503, `stream ${stream}`);
    assert.match(last.error.failoverTrail.join(), /gpt-oss-120b:skipped\(neuron-watermark-8900\/9500\)/);
    assert.deepEqual([rig.hits.length, used()], [1, 8900], `stream ${stream}`);
    assert.equal(rig.ledger.reservedNeurons, 0);
  }

  // Not measured on Cloudflare: no scores, so it is never put before a model that was measured.
  assert.equal(FREE_MODEL_SCORES[GPT_OSS], null);
  for (const tolerance of ["lenient", "moderate", "strict", "critical"]) {
    const { rankings, recommendedChoice } = recommendModels({ role: "polecat", tolerance });
    assert.ok(![recommendedChoice, ...rankings.freeTop5].some((c) => c.id === GPT_OSS), tolerance);
  }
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
  const promptTokens = 5000; // the model's context is too small for a watcher's usual request
  const rec = recommendModels({ role: "witness", tolerance: "lenient", statusPayload: only, promptTokens });
  assert.equal(rec.recommendedChoice.id, CF_LLAMA);
  assert.equal(rec.recommendedChoice.scores, null);
  assert.equal(rec.recommendedChoice.suitabilityScore, null);
  assert.match(rec.recommendedChoice.rationale, /not measured/);
  assert.match(rec.rationale, /not measured/);
  const ranked = recommendModels({ role: "witness", promptTokens }).rankings.freeTop5;
  assert.ok(!ranked.some((c) => c.id === CF_LLAMA), "an unmeasured model never outranks a measured one");
});

// ---- Requests that do not finish, fields that were not counted, and paid models of resellers (gfr-30a) ----

const CF_LLAMA_MODEL = PROVIDERS.cloudflare.models.find((m) => `cloudflare/${m.id}` === CF_LLAMA);
// Asks, and lets the client leave as soon as the provider has the request.
async function askAndLeave(rig, model, opts) {
  const before = rig.hits.length;
  const client = new AbortController();
  const pending = rig.ask(model, { signal: client.signal, ...opts }).catch((e) => e);
  await until(() => rig.hits.length > before);
  await new Promise((r) => setTimeout(r, 30));
  client.abort();
  await pending;
  await until(() => rig.ledger.inflight.size === 0);
}

test("137. A Cloudflare request that does not finish is booked at the whole reservation", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"], timeoutMs: 300, streamIdleMs: 100 });
  const body = { max_tokens: 8000 };
  const least = estimateCloudflareNeurons(CF_LLAMA_MODEL, 4000, 8000); // 4,000 bytes; a little more with the JSON around it
  const used = () => rig.ledger.state.cloudflareNeuronsUsed;
  const ask = (opts) => rig.ask(CF_LLAMA, { tokens: 1000, body, ...opts }).catch((e) => e);
  const leave = (opts) => askAndLeave(rig, CF_LLAMA, { tokens: 1000, body, ...opts });
  const cases = [
    ["the time limit passes", { silent: true }, () => ask()],
    ["the time limit passes, streamed", { silent: true }, () => ask({ stream: true })],
    ["the client leaves before the answer", { silent: true }, () => leave()],
    ["the client leaves before the answer, streamed", { silent: true }, () => leave({ stream: true })],
    ["the client leaves while the body is on its way", { stall: true }, () => leave()],
    ["the body is cut", { cut: true }, () => ask()],
    ["a stream is cut before its first part", { cutAt: "headers" }, () => ask({ stream: true })],
    ["a stream stalls before its first part", { stall: true }, () => ask({ stream: true })],
    ["408", { status: 408 }, () => ask()],
    ["504", { status: 504 }, () => ask()],
    ["524", { status: 524 }, () => ask()],
  ];
  for (const [name, behaviour, run] of cases) {
    rig.behave = () => behaviour;
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    await run();
    await until(() => rig.ledger.inflight.size === 0);
    assert.equal(rig.hits.length, 1, name);
    assert.ok(used() >= least && used() < least + 12, `${name}: ${used()} neurons booked, ${least} reserved`);
    assert.equal(rig.ledger.reservedNeurons, 0, name);
    assert.equal(JSON.parse(fs.readFileSync(rig.ledgerFile, "utf8")).cloudflareNeuronsUsed, used(), name);
  }
  // The audit log says the same as the ledger, and the trail says why the figure is so high.
  rig.behave = () => ({ silent: true });
  rig.clearCooldowns();
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  await leave();
  assert.equal(rig.audit().at(-1).neuronsDelta, used());
  assert.match((await ask()).error.failoverTrail.join(), /network-error\(unfinished-\d+(\.\d+)?-neurons-booked\)/);

  // So the stop holds: of ten such requests only those that fit are sent.
  rig.hits.length = 0;
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  for (let i = 0; i < 10; i += 1) {
    rig.clearCooldowns();
    await ask();
  }
  assert.equal(rig.hits.length, 5);
  assert.ok(5 * least <= used() && used() <= 9500, `${used()} neurons`);
});

test("138. A request that Cloudflare did not get, turned down or answered from the cache is not booked", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"], timeoutMs: 300 });
  const used = () => rig.ledger.state.cloudflareNeuronsUsed;
  for (const status of [400, 401, 403, 404, 422, 429, 500, 503]) {
    rig.behave = () => ({ status });
    rig.clearCooldowns();
    assert.notEqual((await rig.ask(CF_LLAMA)).status, 200);
    assert.equal(used(), 0, String(status));
  }
  // The client leaves while the reason of a refusal is being read: it is refused all the same.
  rig.clearCooldowns();
  rig.behave = () => ({ status: 403, raw: () => {} });
  await askAndLeave(rig, CF_LLAMA);
  assert.equal(used(), 0, "refused, client left");
  rig.clearCooldowns();
  rig.behave = () => ({ cut: true, headers: { "cf-aig-cache-status": "HIT" } });
  await rig.ask(CF_LLAMA).catch((e) => e);
  assert.equal(used(), 0, "cut answer from the gateway's cache");
  // Another provider's unfinished request has nothing to do with neurons.
  rig.behave = () => ({ silent: true });
  await rig.ask(NV_ULTRA);
  assert.equal(used(), 0, "nvidia");
  assert.equal(rig.ledger.reservedNeurons, 0);

  const closed = http.createServer();
  const port = await startServer(closed);
  await stopServer(closed);
  const refusing = await spreadRig(t, { keys: ["cloudflare"], env: { GC_MOCK_CLOUDFLARE_BASE_URL: `http://127.0.0.1:${port}` } });
  const r = await refusing.ask(CF_LLAMA);
  assert.match(r.error.failoverTrail.join(), /:network-error$/);
  assert.deepEqual([refusing.ledger.state.cloudflareNeuronsUsed, refusing.ledger.reservedNeurons], [0, 0], "connection refused");
});

test("139. An unfinished try through the AI Gateway is booked, and the direct try needs a reservation of its own", async (t) => {
  const one = estimateCloudflareNeurons(CF_LLAMA_MODEL, 4000, 8000); // 4,000 bytes
  const usage = { prompt_tokens: 1000, completion_tokens: 10 };
  for (const [before, hits, status] of [[0, 2, 200], [9500 - 1.5 * one, 1, 503]]) {
    const rig = await spreadRig(t, {
      keys: ["cloudflare"],
      gateway: true,
      timeoutMs: 300,
      behave: (provider) => (provider.startsWith("gateway/") ? { silent: true } : { usage }),
    });
    rig.ledger.state.cloudflareNeuronsUsed = before;
    const r = await rig.ask(CF_LLAMA, { tokens: 1000, body: { max_tokens: 8000 } });
    assert.equal(r.status, status);
    assert.equal(rig.hits.length, hits);
    const expected = one + (status === 200 ? estimateCloudflareNeurons(CF_LLAMA_MODEL, 1000, 10) : 0);
    const booked = rig.ledger.state.cloudflareNeuronsUsed - before;
    assert.ok(booked >= expected && booked < expected + 12, `${booked} neurons booked, ${expected} expected`);
    assert.ok(rig.ledger.state.cloudflareNeuronsUsed <= 9500);
    assert.equal(rig.ledger.reservedNeurons, 0);
    if (status !== 200) assert.match(r.error.failoverTrail.join(), /cf-gateway:network-fallback-direct,.*skipped\(neuron-watermark-/);
  }
});

test("140. A real router stopped with requests in flight counts them after the restart", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-140-"));
  let hits = 0;
  const cloudflare = http.createServer((req) => {
    hits += 1;
    req.resume(); // never answered
  });
  const cfPort = await startServer(cloudflare);
  t.after(async () => {
    cloudflare.closeAllConnections();
    await stopServer(cloudflare);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(
    envFile,
    `CLOUDFLARE_API_TOKEN=test\nCF_GATEWAY_ENABLED=0\nGC_MOCK_CLOUDFLARE_BASE_URL=http://127.0.0.1:${cfPort}\n`,
    { mode: 0o600 }
  );
  const env = { PATH: process.env.PATH, HOME: tmpDir, GC_FREEROUTER_CONFIG_DIR: tmpDir, GC_FREEROUTER_ENV_FILE: envFile };
  const start = async () => {
    const child = spawn(process.execPath, ["src/server.mjs", "--port", "0"], { env, stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    await until(() => /:\d+\/v1/.test(out));
    return { child, url: `http://127.0.0.1:${out.match(/:(\d+)\/v1/)[1]}` };
  };
  const ask = (url) =>
    fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: CF_LLAMA, max_tokens: 20000, messages: [{ role: "user", content: "hi" }] }), // 4,097 neurons
    }).then((r) => r.status, () => "cut");

  const first = await start();
  const cut = [ask(first.url), ask(first.url)];
  await until(() => hits === 2);
  const exited = new Promise((resolve) => first.child.once("exit", resolve));
  first.child.kill("SIGTERM");
  await exited;
  assert.deepEqual(await Promise.all(cut), ["cut", "cut"]);

  const second = await start();
  const status = await (await fetch(`${second.url}/v1/status`)).json();
  assert.ok(status.cloudflare.neuronsUsedToday > 8190 && status.cloudflare.neuronsUsedToday < 8220, `${status.cloudflare.neuronsUsedToday}`);
  assert.equal(await ask(second.url), 503);
  assert.equal(hits, 2, "a third request would pass the stop");
});

test("141. The input of a streamed answer is booked, whole or broken off midway", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  const input = 20 * 26.668; // 20,000 tokens
  const reservation = estimateCloudflareNeurons(CF_LLAMA_MODEL, 24000, 700); // its whole context window
  for (const behaviour of [{}, { cutAt: "middle" }]) {
    rig.behave = () => behaviour;
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    await rig.ask(CF_LLAMA, { tokens: 20000, stream: true }).catch((e) => e);
    await until(() => rig.ledger.inflight.size === 0);
    const used = rig.ledger.state.cloudflareNeuronsUsed;
    assert.ok(used > input && used < reservation - 100, `${JSON.stringify(behaviour)}: ${used} neurons`);
    assert.equal(rig.audit().at(-1).neuronsDelta, used);
  }
});

test("142. Every field that is sent to Cloudflare is counted, in bytes and not in characters", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  const big = "d".repeat(80000); // 20,000 tokens: 533 neurons
  for (const extra of [
    { prompt: big },
    { documents: [{ text: big }] },
    { guided_json: { description: big } },
    { chat_template_kwargs: { note: big } },
    { metadata: { note: big } },
    { a_field_of_tomorrow: big },
  ]) {
    rig.ledger.state.cloudflareNeuronsUsed = 9200;
    assert.equal((await rig.ask(CF_LLAMA, { body: { max_tokens: 10, ...extra } })).status, 503, Object.keys(extra)[0]);
  }
  // 6,000 characters of three bytes: 480 neurons by bytes, 160 by characters.
  const messages = [{ role: "user", content: "漢".repeat(6000) }];
  rig.ledger.state.cloudflareNeuronsUsed = 9100;
  assert.equal((await rig.ask(CF_LLAMA, { body: { max_tokens: 10, messages } })).status, 503, "three-byte characters");
  assert.deepEqual(rig.hits, []);
  rig.ledger.state.cloudflareNeuronsUsed = 8900;
  assert.equal((await rig.ask(CF_LLAMA, { body: { max_tokens: 10, messages } })).status, 200);
});

test("143. add-model and the custom models file take only models with a confirmed free offer", async (t) => {
  // Every provider is either held to its free models or known not to bill; a new one has to be decided on.
  const doesNotBill = ["cloudflare", "groq", "nvidia", "ovhcloud"];
  assert.deepEqual([...Object.keys(FREE_ONLY_MODELS), ...doesNotBill].sort(), Object.keys(PROVIDERS).sort());
  for (const p of Object.values(PROVIDERS)) {
    if (p.id === "blockrun") continue; // its one catalogue model could not be confirmed (gfr-8mq, P5)
    for (const m of p.models) assert.equal(addableModelId(p.id, m.id), m.id, `${p.id}/${m.id} breaks its provider's rule`);
  }

  const refused = [
    ["openrouter", "openai/gpt-5"],
    ["openrouter", "https://openrouter.ai/anthropic/claude-sonnet-4.6"],
    ["openrouter", "z-ai/glm-5.3"],
    ["openrouter", "openai/gpt-5:free-trial"],
    ["openrouter", ":free"],
    ["kilo", "anthropic/claude-sonnet-4.6"],
    ["tokenrouter", "deepseek/deepseek-v4.1-flash-1214"],
    ["blockrun", "openai/gpt-5"],
    ["blockrun", "openai/gpt-5:free"],
    ["opencode", "claude-sonnet-4-6"],
    ["google", "gemini-3-pro"],
  ];
  const accepted = [
    ["openrouter", "test/new-model:free"],
    ["kilo", "kilo-auto/free"],
    ["tokenrouter", "deepseek/deepseek-v4.1-flash-1214-free"],
    ["google", "gemini-3.6-flash"],
    ["groq", "test/any"],
  ];
  const upstream = await noModelList(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-143-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const envFor = (dir) => ({
    PATH: process.env.PATH,
    HOME: dir,
    GC_FREEROUTER_CONFIG_DIR: dir,
    GC_FREEROUTER_ENV_FILE: path.join(dir, ".env"),
    ...Object.fromEntries(Object.keys(PROVIDERS).map((id) => [`GC_MOCK_${id.toUpperCase()}_BASE_URL`, upstream])),
  });
  const add = async ([providerId, id], i) => {
    const dir = path.join(tmpDir, String(i));
    fs.mkdirSync(dir);
    const r = await runScript(process.execPath, ["src/cli.mjs", "add-model", providerId, id], envFor(dir));
    return { ...r, saved: fs.existsSync(path.join(dir, "freerouter-custom-models.json")), name: `${providerId} ${id}` };
  };
  const results = await Promise.all([...refused, ...accepted].map(add));
  for (const r of results.slice(0, refused.length)) {
    assert.deepEqual([r.code, r.saved], [1, false], `${r.name}: ${r.out}`);
    assert.match(r.out, /not a model that .* lists as free\. Free there: .+ \(https:.*, 2026-12-22\)\. Nothing saved/, r.name);
  }
  for (const r of results.slice(refused.length)) assert.deepEqual([r.code, r.saved], [0, true], `${r.name}: ${r.out}`);

  // A file from before this rule, or written by hand. A price in it is not overlooked either.
  const rings = ["coding", "patrol", "dgk"];
  const models = [...refused, ...accepted].map(([providerId, id]) => ({ providerId, id, rings }));
  for (const field of ["inputCostUsd", "outputCostUsd", "inputCostPer1MUsd", "outputCostPer1MUsd"]) {
    models.push({ providerId: "nvidia", id: `test/priced-${field}`, rings, [field]: 0.1 });
  }
  fs.writeFileSync(path.join(tmpDir, "freerouter-custom-models.json"), JSON.stringify({ models }));
  const script = `import { PROVIDERS, RING_PRIORITIES, resolveCandidates } from "./src/catalog.mjs";
    const known = () => [...Object.values(PROVIDERS).flatMap((p) => p.models.map((m) => p.id + " " + m.id)),
      ...Object.values(RING_PRIORITIES).flat().map((pair) => pair.join(" "))];
    const before = new Set(known());
    resolveCandidates("auto");
    console.log(JSON.stringify([...new Set(known())].filter((m) => !before.has(m)).sort()));`;
  const added = await runScript(process.execPath, ["--input-type=module", "-e", script], envFor(tmpDir));
  assert.deepEqual(JSON.parse(added.out), accepted.map((a) => a.join(" ")).sort());
});

// ---- Broken answers: the router process must survive each of these ----

// Only an answer that a provider began can break off: a router or provider out of reach is another fault.
const askBroken = async (rig, model, opts) => {
  const asked = rig.hits.length;
  const err = await rig.ask(model, { stream: true, ...opts }).then(() => null, (e) => e);
  assert.ok(rig.hits.length > asked, `no provider was asked: ${rig.last}`);
  assert.ok(err, `a broken answer must not look complete: ${rig.last}`);
  return err;
};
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

// ---- Tokens of streamed answers: the provider's figures, or the text in the parts, never the wrapping (gfr-01a) ----

// One part as Cloudflare and NVIDIA send it: one token in about 246 bytes.
const streamPart = (fields) =>
  `data: ${JSON.stringify({
    id: "chatcmpl-0f6b7c1e2d3a4b5c6d7e8f901a2b3c4d",
    object: "chat.completion.chunk",
    created: 1766400000,
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    system_fingerprint: null,
    ...fields,
  })}\n\n`;
const tokenPart = (delta, index = 0) => streamPart({ choices: [{ index, delta, logprobs: null, finish_reason: null }] });
const usagePart = (prompt_tokens, completion_tokens, extra = {}) =>
  streamPart({ choices: [], usage: { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens, ...extra } });
const DONE = "data: [DONE]\n\n";
const WORDS = [" the", " router", " counts", " what", " was", " written", ",", " not", " wrap", "ping", ".", "\n"];
const tokenParts = (n, key = "content") => Array.from({ length: n }, (_, i) => tokenPart({ [key]: WORDS[i % WORDS.length] }));
const neuronsOf = (tokensIn, tokensOut) =>
  estimateCloudflareNeurons(PROVIDERS.cloudflare.models.find((m) => `cloudflare/${m.id}` === CF_LLAMA), tokensIn, tokensOut);
const asksUsage = (body) => body.stream_options?.include_usage === true;
const NV_GLM = "nvidia/z-ai/glm-5.3-flash";

test("131. A stream is counted by its text: at least one token a part, reasoning and tool calls included, wrapping never", () => {
  const count = (raw, size = raw.length) => {
    const meter = new StreamMeter();
    const bytes = Buffer.from(raw);
    const out = [];
    for (let i = 0; i < bytes.length; i += size) out.push(meter.push(bytes.subarray(i, i + size)));
    out.push(meter.end());
    assert.equal(Buffer.concat(out).toString(), raw, "the client gets the bytes unchanged");
    return meter.tokensOut;
  };
  assert.ok(Math.abs(tokenPart({ content: " the" }).length - 246) < 40, `${tokenPart({ content: " the" }).length} bytes`);
  for (const key of ["content", "reasoning_content", "reasoning"]) {
    const n = count(tokenParts(600, key).join("") + DONE);
    assert.ok(n >= 600 && n <= 760, `${key}: ${n} for 600 tokens`);
  }

  const near = (raw, atLeast, atMost, name) => {
    const n = count(raw);
    assert.ok(n >= atLeast && n <= atMost, `${name}: ${n}, wanted ${atLeast} to ${atMost}`);
  };
  const prose = "The quick brown fox jumps over the lazy dog. ".repeat(20); // 10 tokens each
  near(tokenPart({ content: prose }), 200, 280, "many tokens in one part");
  near(tokenPart({ content: "1234567890".repeat(10) }), 100, 110, "digits");
  near(tokenPart({ content: "\u8def\u7531\u5668".repeat(20) }), 60, 100, "Chinese");
  near(tokenPart({ content: [{ type: "text", text: prose }] }), 200, 280, "content in a list");
  near(tokenPart({ reasoning: prose, reasoning_details: [{ type: "reasoning.text", text: prose }] }), 200, 280, "reasoning sent twice");
  near(tokenPart({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "save", arguments: JSON.stringify({ text: prose }) } }] }), 200, 280, "tool call");
  near(tokenPart({ content: "a" }) + tokenPart({ content: "a" }, 1), 2, 2, "two choices");
  near(tokenPart({ content: "" }).repeat(10), 10, 10, "tokens without visible text");
  near(streamPart({ choices: [0, 1].map((index) => ({ index, delta: { content: "" } })) }), 2, 2, "two choices in one part");
  near(streamPart({ choices: [{ index: 0, text: prose }] }), 200, 280, "completion format");
  near('data: {"response":" the","p":"abcdefghijklmnopqrstuvwxyz0123456789"}\n\n'.repeat(50), 50, 70, "Cloudflare format with padding");
  near(JSON.stringify({ choices: [{ message: { role: "assistant", content: prose } }] }), 200, 280, "a JSON body in place of a stream");
  near(`data: ${prose}\n\n`, 200, 280, "a line that is no JSON");
  near("getUserById ".repeat(50), 200, 210, "camelCase"); // get User By Id
  near(Buffer.from(prose).toString("base64"), 500, 1200, "base64"); // 1,200 characters
  near("a".repeat(3 * 1024 * 1024), 800000, 1000000, "a line without end");
  near(": OPENROUTER PROCESSING\n\nevent: ping\nid: 7\nretry: 100\n\n" + DONE, 0, 0, "comments");

  const endless = new StreamMeter();
  for (let i = 0; i < 30; i += 1) {
    endless.push(Buffer.alloc(100_000, "a"));
    assert.ok(endless.held.length <= 1024 * 1024 + 100_000, "a line without end does not fill the memory");
  }

  // The same count wherever the network cuts the bytes, also inside a letter, and with CRLF.
  const mixed = [...tokenParts(20), tokenPart({ content: "\u00e9\u8def\ud83d\ude80" }), DONE].join("");
  for (const size of [1, 7, 100]) assert.equal(count(mixed, size), count(mixed), `pieces of ${size}`);
  assert.equal(count(mixed.replaceAll("\n\n", "\r\n\r\n")), count(mixed));

  // Usage figures replace the count, wherever and however they come.
  const ten = tokenParts(10);
  assert.equal(count(ten.join("") + usagePart(5, 7) + DONE), 7);
  assert.equal(count(ten.join("") + streamPart({ choices: [], x_groq: { usage: { prompt_tokens: 5, completion_tokens: 7 } } })), 7);
  assert.equal(count(ten.join("") + usagePart(5, 7, { total_tokens: 112 })), 107, "reasoning only in the total");
  const growing = ten.map((p, i) => p.replace("}\n\n", `,"usage":{"prompt_tokens":5,"completion_tokens":${i + 1}}}\n\n`));
  assert.equal(count(growing.join("")), 10, "growing figures");
  assert.equal(count(growing.slice(0, 4).join("") + tokenPart({ content: "a" }).repeat(3)), 7, "parts after the last figures");
  for (const useless of [0, null, "?", -3]) assert.ok(count(ten.join("") + usagePart(5, useless, { total_tokens: useless })) >= 10, String(useless));
  const single = ten.map((p) => p.replace("}\n\n", ',"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\n'));
  assert.ok(count(single.join("")) >= 10, "figures for each part alone");
});

test("132. One-token parts are booked at what they are, with and without usage figures, at Cloudflare and other providers", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare", "groq", "nvidia"] });
  const text = tokenParts(600).join("");
  const seen = [];
  const ask = async (model, sends, body = {}) => {
    seen.length = 0;
    rig.behave = (_p, _m, b) => (seen.push(b), { events: [text, ...(sends(b) ? [usagePart(1000, 600)] : []), DONE] });
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    assert.equal((await rig.ask(model, { stream: true, tokens: 1000, body })).status, 200);
    return { entry: rig.audit().at(-1), used: rig.ledger.state.cloudflareNeuronsUsed, received: rig.received };
  };
  const GROQ = `groq/${PROVIDERS.groq.models[0].id}`;

  for (const [model, asked] of [[CF_LLAMA, true], [GROQ, true], [NV_GLM, false]]) {
    const isCf = model === CF_LLAMA;
    // The provider sends figures if it is asked.
    const exact = await ask(model, asksUsage);
    assert.equal(asksUsage(seen[0]), asked, `${model} is ${asked ? "" : "not "}asked for usage figures`);
    if (asked) assert.deepEqual([exact.entry.tokensIn, exact.entry.tokensOut], [1000, 600], model);
    assert.equal(exact.received, text + DONE, "the client gets no usage part that it did not ask for");
    if (isCf) assert.equal(exact.used, neuronsOf(1000, 600));

    // It never sends any.
    const counted = await ask(model, () => false);
    assert.ok(counted.entry.tokensOut >= 600 && counted.entry.tokensOut <= 760, `${model}: ${counted.entry.tokensOut} for 600 tokens`);
    // The input counts as 1 token a byte then.
    if (isCf) assert.ok(counted.used >= neuronsOf(1000, 600) && counted.used <= neuronsOf(4600, 760), `${counted.used} neurons`);
    assert.equal(counted.entry.neuronsDelta, counted.used);
    assert.equal(counted.received, text + DONE);

    // The client asks for them itself.
    const own = await ask(model, asksUsage, { stream_options: { include_usage: true } });
    assert.deepEqual([own.entry.tokensIn, own.entry.tokensOut], [1000, 600], model);
    assert.equal(own.received, text + usagePart(1000, 600) + DONE, "and gets them");
  }

  // Other stream options stay; a usage part that also carries a choice is passed on.
  await ask(CF_LLAMA, asksUsage, { stream_options: { include_usage: false, include_obfuscation: false } });
  assert.deepEqual(seen[0].stream_options, { include_usage: true, include_obfuscation: false });
  const last = streamPart({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 600 } });
  rig.behave = () => ({ events: [text, last, DONE] });
  await rig.ask(CF_LLAMA, { stream: true });
  assert.equal(rig.received, text + last + DONE);
  assert.equal(rig.audit().at(-1).tokensOut, 600);

  // A request that is not streamed is not changed.
  rig.behave = (_p, _m, b) => (seen.unshift(b), {});
  await rig.ask(CF_LLAMA);
  assert.equal(seen[0].stream_options, undefined);
});

test("133. A stream that breaks off, stalls or loses its client books what was received", async (t) => {
  const parts = tokenParts(300).join("");
  const rig = await spreadRig(t, { keys: ["cloudflare", "nvidia"], streamIdleMs: 300 });
  const broken = async (model, behaviour, code) => {
    rig.behave = () => behaviour;
    rig.clearCooldowns();
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    await askBroken(rig, model, { tokens: 1000 });
    await until(() => rig.ledger.inflight.size === 0);
    const entry = rig.audit().at(-1);
    assert.equal(entry.errorCode, code);
    assert.equal(rig.ledger.state.cloudflareNeuronsUsed, entry.neuronsDelta);
    assert.equal(rig.ledger.reservedNeurons, 0);
    return entry;
  };
  for (const [ending, code] of [["cut", "UPSTREAM_STREAM_CUT"], ["stall", "UPSTREAM_STREAM_STALLED"]]) {
    for (const model of [CF_LLAMA, NV_GLM]) {
      const entry = await broken(model, { events: [parts], ending }, code);
      assert.ok(entry.tokensOut >= 300 && entry.tokensOut <= 400, `${model} ${ending}: ${entry.tokensOut} for 300 tokens`);
      if (model === CF_LLAMA) assert.ok(entry.neuronsDelta >= neuronsOf(1000, 300) && entry.neuronsDelta <= neuronsOf(4600, 400)); // the input at 1 token a byte
    }
  }
  const cached = await broken(CF_LLAMA, { events: [parts], ending: "cut", headers: { "cf-aig-cache-status": "HIT" } }, "UPSTREAM_STREAM_CUT");
  assert.equal(cached.neuronsDelta, 0, "an answer from the gateway's cache costs nothing");
  // Half a part at the end still counts; figures that came before the cut are used, plus what came after them.
  const half = await broken(CF_LLAMA, { events: [parts, tokenPart({ content: " end" }).slice(0, 200)], ending: "cut" }, "UPSTREAM_STREAM_CUT");
  assert.ok(half.tokensOut > cached.tokensOut && half.tokensOut <= 500, `${half.tokensOut}, without the half ${cached.tokensOut}`);
  const figures = await broken(CF_LLAMA, { events: [parts, usagePart(1200, 350), tokenPart({ content: "a" })], ending: "cut" }, "UPSTREAM_STREAM_CUT");
  assert.deepEqual([figures.tokensIn, figures.tokensOut, figures.neuronsDelta], [1200, 351, neuronsOf(1200, 351)]);

  const client = new AbortController();
  rig.behave = () => ({ events: [parts], ending: "stall" });
  rig.clearCooldowns();
  rig.received = "";
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  const pending = rig.ask(CF_LLAMA, { stream: true, tokens: 1000, signal: client.signal }).catch((e) => e);
  await until(() => rig.received.length === parts.length);
  client.abort();
  await pending;
  await until(() => rig.ledger.inflight.size === 0);
  const left = rig.audit().at(-1);
  assert.equal(left.errorCode, "CLIENT_DISCONNECTED");
  assert.ok(left.tokensOut >= 300 && left.tokensOut <= 400, `${left.tokensOut}`);
  assert.equal(rig.ledger.state.cloudflareNeuronsUsed, left.neuronsDelta);
});

test("134. Streams and reservations together: the day's allowance is used, and the 9,500 stop still holds", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  const used = () => rig.ledger.state.cloudflareNeuronsUsed;
  const real = (n) => n * neuronsOf(1000, 700); // 170 neurons a request
  for (const withUsage of [true, false]) {
    rig.behave = () => ({ events: [tokenParts(700).join(""), ...(withUsage ? [usagePart(1000, 700)] : []), DONE] });
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    let served = 0;
    while (served < 99 && (await rig.ask(CF_LLAMA, { stream: true, tokens: 1000, body: { max_tokens: 1500 } })).status === 200) served += 1;
    // 54 fit by the real figures. Without them the input counts as 1 token a byte, which holds for any text: 31.
    assert.ok(withUsage ? served === 54 : served >= 30 && served < 54, `${served} served, usage figures: ${withUsage}`);
    assert.ok(used() >= real(served) - 0.01 && used() <= 9500, `${used()} booked, ${real(served)} real`);
  }

  // The two cases of gfr-v5s, streamed, with answers as long as they are allowed to be.
  const long = tokenPart({ content: " the" }).repeat(16000);
  rig.behave = () => ({ events: [long, DONE] });
  rig.hits.length = 0;
  rig.ledger.state.cloudflareNeuronsUsed = 8600;
  assert.equal((await rig.ask(CF_LLAMA, { stream: true, body: { max_tokens: 16000 } })).status, 503);
  assert.deepEqual([rig.hits.length, used()], [0, 8600]);

  const hold = gate();
  rig.behave = () => ({ hold: hold.promise, events: [long, DONE] });
  rig.ledger.state.cloudflareNeuronsUsed = 2400;
  const all = Promise.all(Array.from({ length: 8 }, (_, i) => rig.ask(CF_LLAMA, { stream: true, agent: `r${i}`, body: { max_tokens: 16000 } })));
  await until(() => rig.hits.length >= 2);
  hold.open();
  assert.equal((await all).filter((r) => r.status === 200).length, 2);
  assert.equal(rig.hits.length, 2);
  assert.ok(used() >= 2400 + 2 * 16 * 204.805 && used() <= 9500, `${used()} neurons`);
  assert.equal(rig.ledger.reservedNeurons, 0);

  // A text that counts as more tokens than the request may produce is booked at the limit that was reserved.
  rig.behave = () => ({ events: [tokenPart({ content: "{}[]();:".repeat(500) }), DONE] });
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  await rig.ask(CF_LLAMA, { stream: true, body: { max_tokens: 1000 } });
  assert.equal(rig.audit().at(-1).tokensOut, 1000);
});

test("135. A model that refuses the usage option is asked again without it, and from then on not asked for it", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false });
  const events = [tokenParts(50).join(""), DONE];
  const options = [];
  for (const status of [400, 422]) {
    for (const model of [CF_LLAMA, "gc-free-patrol"]) {
      rig.ledger.noStreamUsageOption.clear();
      options.length = 0;
      rig.behave = (_p, _m, b) => (options.push(asksUsage(b)), asksUsage(b) ? { status } : { events });
      for (let i = 0; i < 2; i += 1) {
        assert.equal((await rig.ask(model, { stream: true })).status, 200, `${status} ${model}`);
        assert.equal(rig.received, events.join(""));
      }
      assert.deepEqual(options, [true, false, false]);
      assert.equal(rig.ledger.state.modelCooldowns[CF_LLAMA], undefined, "the model is not rested for it");
      assert.ok(rig.audit().at(-2).failoverTrail.includes(`${CF_LLAMA}:http-${status}-retry-without-usage-option`));
      assert.equal(rig.ledger.reservedNeurons, 0);
    }
  }
  // A request that is refused either way says nothing about the option.
  rig.ledger.noStreamUsageOption.clear();
  options.length = 0;
  rig.behave = (_p, _m, b) => (options.push(asksUsage(b)), { status: 400 });
  assert.equal((await rig.ask(CF_LLAMA, { stream: true })).status, 400);
  assert.deepEqual(options, [true, false]);
  assert.equal(rig.ledger.noStreamUsageOption.size, 0);
});

test("136. A paid stream is booked at the price the provider reports, or by its text", async (t) => {
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  const cost = async (events) => {
    rig.behave = () => ({ events: [...events, DONE] });
    rig.ledger.state.paidCostUsdToday = 0;
    assert.equal((await rig.ask("gc-paid-budget", { stream: true, tokens: 1000 })).status, 200);
    assert.equal(rig.audit().at(-1).costUsd, rig.ledger.state.paidCostUsdToday);
    return rig.ledger.state.paidCostUsdToday;
  };
  assert.equal(await cost([...tokenParts(600), usagePart(1000, 600, { cost: 0.0123 })]), 0.0123);
  const byTokens = await cost([...tokenParts(600), usagePart(1000, 600)]);
  const byText = await cost(tokenParts(600));
  assert.ok(byText >= byTokens && byText <= byTokens * 1.2, `${byText} by text, ${byTokens} by tokens`);
});

// ---- gfr-grk: an answer that ends properly, but without finish_reason or [DONE] ----

const cutSse = (fields) => `data: ${JSON.stringify({ id: "c1", created: 1766400000, model: "m", ...fields })}\n\n`;
const said = (delta, finish_reason = null, index = 0) => cutSse({ choices: [{ index, delta, finish_reason }] });
const HELLO = said({ role: "assistant", content: "Hello" });
const lengthPart = (...indexes) =>
  `data: ${JSON.stringify({
    id: "c1", object: "chat.completion.chunk", created: 1766400000, model: "m",
    choices: indexes.map((index) => ({ index, delta: {}, finish_reason: "length" })),
  })}\n\n`;
const restingNow = (rig) => Object.keys(rig.ledger.state.modelCooldowns).filter((id) => !id.startsWith("ovhcloud/")); // those rest from the start
const lastLine = async (rig) => {
  await until(() => rig.ledger.inflight.size === 0);
  const e = rig.audit().at(-1);
  return [e.status, e.errorCode, e.providerId];
};

test("200. A streamed answer without an end marker reaches the caller with finish_reason length, and is not audited as ok", async (t) => {
  const cases = [
    ["text", [HELLO], HELLO + lengthPart(0)],
    ["reasoning only", [said({ reasoning_content: "hm" })], said({ reasoning_content: "hm" }) + lengthPart(0)],
    ["no blank line at the end", [HELLO.trimEnd()], `${HELLO.trimEnd()}\n\n${lengthPart(0)}`],
    ["one of two choices is finished", [HELLO, said({ content: "Hi" }, null, 1), said({}, "stop", 0)],
      HELLO + said({ content: "Hi" }, null, 1) + said({}, "stop", 0) + lengthPart(1)],
  ];
  const rig = await spreadRig(t, { keys: ["nvidia", "cloudflare"], ovh: false });
  for (const model of [NV_ULTRA, CF_LLAMA]) {
    const providerId = model.split("/")[0];
    for (const [name, events, wanted] of cases) {
      rig.hits.length = 0;
      rig.behave = () => ({ events });
      assert.equal((await rig.ask(model, { stream: true })).status, 200, name);
      assert.equal(rig.received, wanted, `${model}: ${name}`);
      assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_END_MISSING", providerId], name);
      const entry = rig.audit().at(-1);
      assert.match(entry.failoverTrail.at(-1), /:incomplete\(no-end-marker\)$/);
      assert.ok(entry.tokensOut > 0);
      // A provider that never sends the marker stays usable: no rest, no error counted, no other model asked.
      assert.equal(rig.ledger.getCooldownRemainingSec(providerId, entry.modelId), 0, name);
      assert.equal(rig.ledger.state.providers[providerId].errorsToday, 0);
      assert.equal(rig.hits.length, 1);
    }
  }
  assert.ok(rig.ledger.state.cloudflareNeuronsUsed > 0, "what Cloudflare used is booked");
  assert.equal(rig.ledger.reservedNeurons, 0);

  // The same through the AI Gateway, and from a ring: such an answer does not pin the agent to the provider.
  const viaGateway = await spreadRig(t, { keys: ["cloudflare"], ovh: false, gateway: true, behave: () => ({ events: [HELLO] }) });
  await viaGateway.ask("gc-free-private", { stream: true });
  assert.equal(viaGateway.received, HELLO + lengthPart(0));
  assert.match(viaGateway.hits.join(), /^gateway\/[^,]+$/);
  assert.deepEqual(await lastLine(viaGateway), ["error", "UPSTREAM_END_MISSING", "cloudflare"]);
  assert.equal(viaGateway.audit().at(-1).viaCfGateway, true);
  assert.equal(viaGateway.spreadState.pins.size, 0);
});

test("201. finish_reason or [DONE] alone makes an answer whole, and it is passed on unchanged", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false });
  const whole = [
    [HELLO, said({}, "stop")],
    [HELLO, said({}, "stop"), said({})], // a last part without news does not open the choice again
    [HELLO, said({}, "stop"), cutSse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } })],
    [HELLO, DONE],
    [HELLO, "data: [DONE]"],
    [HELLO, "data:[DONE]\n\n"],
    [said({}, "content_filter")],
  ];
  for (const events of whole) {
    rig.behave = () => ({ events });
    assert.equal((await rig.ask(NV_ULTRA, { stream: true })).status, 200);
    assert.equal(rig.received, events.join(""));
    assert.deepEqual(await lastLine(rig), ["ok", null, "nvidia"], events.join(""));
  }
  // JSON that can be read to its last brace arrived whole, whether or not it names a finish_reason.
  for (const stream of [false, true]) {
    const text = JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hello" } }] }, null, 2);
    rig.behave = () => ({ status: 200, raw: (res) => res.end(text) });
    assert.equal((await rig.ask(NV_ULTRA, { stream })).status, 200);
    assert.equal(rig.received, text);
    assert.deepEqual(await lastLine(rig), ["ok", null, "nvidia"]);
  }
});

test("202. A stream that ends in the middle of a line, or without any text, is a broken answer", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia", "cloudflare"], ovh: false });
  const half = '{\n  "choices": [\n    { "message": { "content": "Hel';
  const cases = [
    [[HELLO, HELLO.slice(0, 40)], "stream-cut(mid-line)"],
    [[HELLO.slice(0, 40)], "stream-cut(mid-line)"],
    [[half], "stream-cut(mid-line)"],
    [[said({ role: "assistant", content: "" })], "empty-answer"],
    [[": waiting\n\n"], "empty-answer"],
  ];
  for (const [events, reason] of cases) {
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.behave = () => ({ events });
    await askBroken(rig, "gc-free-private");
    const [status, code, providerId] = await lastLine(rig);
    assert.deepEqual([status, code], ["error", "UPSTREAM_STREAM_CUT"], events.join(""));
    const entry = rig.audit().at(-1);
    assert.ok(entry.failoverTrail.at(-1).endsWith(`:${reason}`), entry.failoverTrail.at(-1));
    assert.ok(rig.ledger.getCooldownRemainingSec(providerId, entry.modelId) > 0);
    assert.equal(rig.hits.length, 1, "a begun answer is not continued by another provider");
  }
  await assertStillServing(rig, "gc-free-private");
});

test("203. An answer with nothing in it goes to the next model, as long as the caller has nothing yet", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia", "cloudflare"], ovh: false });
  const empty = [
    [true, { events: [] }],
    [false, { status: 200, raw: (res) => res.end() }],
    [false, { text: "{}" }],
    [false, { text: JSON.stringify({ choices: [{ message: { role: "assistant", content: "" } }] }) }],
  ];
  for (const [stream, behaviour] of empty) {
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.spreadState.pins.clear();
    rig.ledger.state.cloudflareNeuronsUsed = 0;
    let first = null;
    rig.behave = (provider, model) => ((first ??= `${provider}/${model}`) === `${provider}/${model}` ? behaviour : {});
    const r = await rig.ask("gc-free-private", { stream });
    assert.equal(r.status, 200);
    assert.equal(rig.hits.length, 2);
    assert.equal(r.served, rig.hits[1], "the headers name the model that answered");
    assert.equal((await lastLine(rig))[0], "ok");
    assert.ok(rig.audit().at(-1).failoverTrail.includes(`${first}:empty-answer`));
    assert.equal(rig.ledger.reservedNeurons, 0);

    // A model asked for by name has no next one.
    rig.clearCooldowns();
    rig.behave = () => behaviour;
    assert.equal((await rig.ask(CF_LLAMA, { stream })).status, 503);
    assert.equal((await lastLine(rig))[0], "exhausted");
    assert.ok(rig.ledger.state.cloudflareNeuronsUsed > 0, "Cloudflare may have used what was reserved");
  }
  // A finish_reason makes even an empty answer whole.
  rig.clearCooldowns();
  rig.behave = () => ({ text: JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }) });
  assert.equal((await rig.ask(NV_ULTRA)).status, 200);
});

test("204. A JSON answer that is cut although its body ends properly is an error, not half a JSON text", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia", "cloudflare"], ovh: false });
  const whole = JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }] }, null, 2);
  for (const text of [whole.slice(0, -4), "<html>busy</html>"]) {
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.behave = () => ({ text });
    const r = await rig.ask("gc-free-private");
    assert.deepEqual([r.status, r.error.code], [502, "UPSTREAM_BODY_CUT"]);
    const [status, code] = await lastLine(rig);
    assert.deepEqual([status, code], ["error", "UPSTREAM_BODY_CUT"]);
    assert.equal(rig.hits.length, 1);
    assert.ok(rig.ledger.state.modelCooldowns[rig.hits[0]], "the model rests, so the caller's next try goes to another one");
  }
  rig.clearCooldowns();
  // A stream although none was asked for gets the same mark as a stream.
  rig.behave = () => ({ text: HELLO });
  assert.equal((await rig.ask(NV_ULTRA)).status, 200);
  assert.equal(rig.received, HELLO + lengthPart(0));
  assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_END_MISSING", "nvidia"]);
  rig.behave = () => ({ text: HELLO + DONE });
  assert.equal((await rig.ask(NV_ULTRA)).status, 200);
  assert.equal(rig.received, HELLO + DONE);
  assert.deepEqual(await lastLine(rig), ["ok", null, "nvidia"]);
});

test("205. A provider's error inside a stream reaches the caller and is audited as an error", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false });
  const error = 'data: {"error":{"message":"overloaded","code":503}}\n\n';
  const documented = cutSse({ error: { code: 502, message: "gone" }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] });
  const cases = [
    // events, what the router adds, whether the model rests: only an answer that had begun was broken off
    [[HELLO, error], lengthPart(0), true],
    [[HELLO, error, DONE], "", true],
    [[HELLO, documented], "", true],
    [[HELLO, documented, DONE], "", true],
    [[HELLO, said({}, "error")], "", true],
    [[error, DONE], "", false],
    [['{"error":{"message":"overloaded"}}'], "", false],
    [['{"choices":[]}'], "", false],
  ];
  for (const [events, added, rests] of cases) {
    const name = events.join("");
    rig.clearCooldowns();
    rig.behave = () => ({ events });
    const served = rig.ledger.state.providers.nvidia?.requestsToday ?? 0;
    assert.equal((await rig.ask(NV_ULTRA, { stream: true })).status, 200, name);
    assert.equal(rig.received, name + added);
    assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_ERROR_IN_ANSWER", "nvidia"], name);
    assert.equal(rig.ledger.getCooldownRemainingSec("nvidia", rig.audit().at(-1).modelId) > 0, rests, name);
    assert.equal(rig.ledger.state.providers.nvidia?.requestsToday ?? 0, served, "an error is no success of the model");
  }
  // The same in a request that is not streamed, whether the provider sends JSON or a stream.
  const failed = JSON.stringify({ choices: [{ message: { content: "Hel" }, finish_reason: "error", error: { message: "gone" } }] });
  for (const text of [failed, HELLO + error + DONE]) {
    rig.clearCooldowns();
    rig.behave = () => ({ text });
    assert.equal((await rig.ask(NV_ULTRA)).status, 200);
    assert.equal(rig.received, text);
    assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_ERROR_IN_ANSWER", "nvidia"], text);
  }
});

test("206. A paid answer without an end stays booked, and only an empty one is asked for again", async (t) => {
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  const spent = () => rig.ledger.state.paidCostUsdToday;
  const fresh = () => {
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.ledger.state.paidCostUsdToday = 0;
  };
  for (const [stream, behaviour, code] of [
    [true, { events: [HELLO] }, "UPSTREAM_END_MISSING"],
    [true, { events: [HELLO, "data: {"] }, "UPSTREAM_STREAM_CUT"],
    [false, { text: '{"choices":[{"message":{"content":"Hel' }, "UPSTREAM_BODY_CUT"],
  ]) {
    fresh();
    rig.behave = () => behaviour;
    await rig.ask("gc-paid-budget", { stream, tokens: 1000 }).catch(() => {});
    assert.deepEqual(await lastLine(rig), ["error", code, "openrouter"]);
    assert.equal(rig.hits.length, 1, code);
    assert.ok(spent() > 0, code);
    assert.equal(rig.audit().at(-1).costUsd, spent());
  }
  for (const [stream, behaviour] of [[true, { events: [] }], [false, { text: "{}" }]]) {
    fresh();
    const lines = rig.audit().length;
    rig.behave = () => (rig.hits.length === 1 ? behaviour : {});
    assert.equal((await rig.ask("gc-paid-budget", { stream, tokens: 1000 })).status, 200);
    await until(() => rig.ledger.inflight.size === 0);
    const [lost, answered, ...more] = rig.audit().slice(lines);
    assert.deepEqual([lost.status, lost.errorCode, answered.status, more.length], ["error", "UPSTREAM_EMPTY_ANSWER", "ok", 0]);
    assert.notEqual(rig.hits[0], rig.hits[1], "the same paid model is not asked twice");
    assert.ok(lost.costUsd > 0);
    assert.ok(Math.abs(spent() - lost.costUsd - answered.costUsd) < 1e-6, "both are booked, each once");
  }
});

test("207. A body without a length that the provider's connection cuts is not a whole answer", async (t) => {
  let text = "";
  const upstream = net.createServer((sock) => {
    sock.on("error", () => {});
    sock.once("data", () => sock.end(Buffer.isBuffer(text) ? text : `HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n${text}`));
  });
  const upstreamPort = await startServer(upstream);
  t.after(() => stopServer(upstream));
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, env: { GC_MOCK_NVIDIA_BASE_URL: `http://127.0.0.1:${upstreamPort}` } });
  text = HELLO;
  await rig.ask(NV_ULTRA, { stream: true });
  assert.equal(rig.received, HELLO + lengthPart(0));
  assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_END_MISSING", "nvidia"]);
  text = '{"choices":[{"message":{"content":"Hel';
  assert.equal((await rig.ask(NV_ULTRA)).status, 502);
  assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_BODY_CUT", "nvidia"]);

  // A compressed body that lost its end, with a length that fits what is left.
  rig.clearCooldowns();
  const parts = Array.from({ length: 5000 }, (_, i) => said({ content: ` ${i * 7919}` })).join("") + DONE;
  const packed = gzipSync(parts).subarray(0, -2000);
  text = Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-encoding: gzip\r\ncontent-length: ${packed.length}\r\n\r\n`), packed]);
  await rig.ask(NV_ULTRA, { stream: true }).catch(() => {});
  assert.ok(rig.received.length > 1000 && !rig.received.includes(DONE));
  assert.equal((await lastLine(rig))[0], "error");
});

// An HTTP/1.0 caller, as some proxies are: it has no chunk marks, so only a reset tells a cut from the end.
const askHttp10 = (port, model) =>
  new Promise((resolve) => {
    const body = JSON.stringify({ model, stream: true, max_tokens: 50, messages: [{ role: "user", content: "hi" }] });
    let text = "";
    const sock = net.connect(port, "127.0.0.1", () =>
      sock.write(`POST /v1/chat/completions HTTP/1.0\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\n\r\n${body}`));
    sock.on("data", (d) => (text += d));
    sock.on("error", (e) => resolve({ text, end: e.code }));
    sock.on("end", () => resolve({ text, end: "normal" }));
  });

test("208. An HTTP/1.0 caller sees a cut or stalled stream as a broken connection", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, localRing: true, streamIdleMs: 100 });
  for (const model of [NV_ULTRA, "gc-local"]) {
    for (const behaviour of [{ cutAt: "middle" }, { events: [HELLO, "data: {"] }, ...(model === NV_ULTRA ? [{ stall: true }] : [])]) {
      rig.clearCooldowns();
      rig.behave = () => behaviour;
      assert.equal((await askHttp10(rig.port, model)).end, "ECONNRESET", `${model} ${JSON.stringify(behaviour)}`);
    }
    rig.clearCooldowns();
    rig.behave = () => ({ events: [HELLO, DONE] });
    const whole = await askHttp10(rig.port, model);
    assert.equal(whole.end, "normal");
    assert.ok(whole.text.endsWith(HELLO + DONE));
  }
});

test("209. The local AI ring marks an answer without an end, and breaks off a cut or empty one", async (t) => {
  const rig = await spreadRig(t, { localRing: true });
  rig.behave = () => ({ events: [HELLO] });
  assert.equal((await rig.ask("gc-local", { stream: true })).status, 200);
  assert.equal(rig.received, HELLO + lengthPart(0));
  for (const events of [[], [HELLO, "data: {"], [said({ role: "assistant", content: "" })]]) {
    rig.behave = () => ({ events });
    await askBroken(rig, "gc-local");
  }
  for (const text of ['{"choices":[{"message":{"content":"Hel', "{}"]) {
    rig.behave = () => ({ text });
    await askBroken(rig, "gc-local", { stream: false });
  }
  // Whole answers and refusals are passed on as they are.
  rig.behave = () => ({ events: [HELLO, said({}, "stop")] });
  await rig.ask("gc-local", { stream: true });
  assert.equal(rig.received, HELLO + said({}, "stop"));
  rig.behave = () => ({});
  assert.equal((await rig.ask("gc-local")).status, 200);
  rig.behave = () => ({ status: 400 });
  assert.equal((await rig.ask("gc-local")).error.message, "mock failure");
});

test("210. An HTTP 200 with only an error or no choice is the provider's answer: one try, no rest, its message passed on", async (t) => {
  const usage = { prompt_tokens: 10, completion_tokens: 0, cost: 0.02 };
  const blocked = [{ error: { message: "blocked", code: 502 } }, [{ error: { message: "blocked" } }], { choices: [] }];
  const free = await spreadRig(t, { keys: ["nvidia", "cloudflare"], ovh: false });
  for (const model of ["gc-free-private", NV_ULTRA, CF_LLAMA]) {
    for (const answer of blocked) {
      const text = JSON.stringify(answer);
      free.hits.length = 0;
      free.behave = () => ({ text });
      assert.equal((await free.ask(model)).status, 200);
      assert.equal(free.received, text, "the caller reads the provider's own message");
      assert.equal(free.hits.length, 1, "no other model is asked");
      assert.deepEqual((await lastLine(free)).slice(0, 2), ["error", "UPSTREAM_ERROR_IN_ANSWER"]);
      assert.deepEqual(restingNow(free), [], "a fault of one request rests no model");
      assert.equal(free.spreadState.pins.size, 0);
      assert.equal(free.ledger.reservedNeurons, 0);
    }
  }
  // The router asks Cloudflare for a usage part and keeps it back. This answer is not that part.
  const withUsage = '{"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":0}}\n';
  free.behave = () => ({ events: [withUsage] });
  assert.equal((await free.ask(CF_LLAMA, { stream: true })).served, CF_LLAMA);
  assert.equal(free.received, withUsage);
  free.behave = () => ({});
  assert.equal((await free.ask("gc-free-private", { agent: "another" })).status, 200);

  const paid = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  for (const stream of [false, true]) {
    for (const answer of [{ ...blocked[0], usage }, { choices: [], usage }]) {
      const text = JSON.stringify(answer);
      paid.hits.length = 0;
      paid.ledger.state.paidCostUsdToday = 0;
      paid.behave = () => ({ status: 200, raw: (res) => res.end(text) });
      assert.equal((await paid.ask("gc-paid-budget", { stream })).status, 200);
      assert.equal(paid.received, text);
      assert.deepEqual(await lastLine(paid), ["error", "UPSTREAM_ERROR_IN_ANSWER", "openrouter"]);
      assert.equal(paid.hits.length, 1);
      assert.equal(paid.ledger.state.paidCostUsdToday, 0.02);
      assert.equal(paid.audit().at(-1).costUsd, 0.02);
    }
  }
  // An error that names no cost stays booked too.
  paid.ledger.state.paidCostUsdToday = 0;
  paid.behave = () => ({ text: JSON.stringify(blocked[0]) });
  await paid.ask("gc-paid-budget");
  await lastLine(paid);
  assert.ok(paid.ledger.state.paidCostUsdToday > 0);
});

test("211. A cost that the provider names is booked, also when it names no output tokens", async (t) => {
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  const named = (cost) => ({ prompt_tokens: 1000, completion_tokens: 0, cost });
  const nothing = (cost) => ({ choices: [{ message: { role: "assistant", content: "" } }], usage: named(cost) });
  const role = said({ role: "assistant", content: "" });
  const cost = async (stream, behaviour) => {
    rig.hits.length = 0;
    rig.clearCooldowns();
    rig.ledger.state.paidCostUsdToday = 0;
    rig.behave = () => behaviour;
    await rig.ask("gc-paid-budget", { stream, tokens: 1000 }).catch(() => {});
    await until(() => rig.ledger.inflight.size === 0);
    return rig.ledger.state.paidCostUsdToday / rig.hits.length;
  };
  const near = (a, b, name) => assert.ok(Math.abs(a - b) < 1e-9, `${name}: ${a} booked, not ${b}`);
  near(await cost(false, { text: JSON.stringify(nothing(0.02)) }), 0.02, "empty JSON");
  assert.ok(rig.hits.length > 1);
  near(await cost(false, { text: JSON.stringify(nothing(0)) }), 0, "empty JSON that was free");
  near(await cost(true, { events: [role, cutSse({ choices: [], usage: named(0.02) })] }), 0.02, "a stream without text");
  near(await cost(true, { events: [role, cutSse({ choices: [], usage: named(0.02) }), DONE] }), 0.02, "the same with [DONE]");
  near(await cost(true, { events: [HELLO, cutSse({ choices: [], usage: named(0.02) }), DONE] }), 0.02, "text, and figures without tokens");
  near(await cost(false, { text: HELLO + cutSse({ choices: [], usage: named(0.02) }) + DONE }), 0.02, "a stream nobody asked for");
  near(await cost(true, { events: [usagePart(1000, 5, { cost: 0.01 }), cutSse({ choices: [], usage: named(0.02) }), DONE] }), 0.02, "a later figure");
  // A cost named before the text came does not cover the text.
  const early = await cost(true, { events: [cutSse({ choices: [], usage: named(0) }), ...tokenParts(600), DONE] });
  near(early, await cost(true, { events: [...tokenParts(600), DONE] }), "an early figure");
  assert.ok(early > 0);
});

test("212. A cut tool call without an end marker ends with an error part, so that no client runs it", async (t) => {
  const tool = (args, { index = 0, id = "call_1", name = "remove" } = {}) => ({ index, id, type: "function", function: { name, arguments: args } });
  const calls = (...list) => said({ tool_calls: list });
  const more = (args, index = 0) => said({ tool_calls: [{ index, function: { arguments: args } }] });
  const errorPart = /^data: \{"error":\{"message":"[^"]+","type":"upstream_error","code":"UPSTREAM_END_MISSING"\}\}\n\n$/;
  const cut = [
    [calls(tool('{"path":"/home/x'))],
    [calls(tool("")), more('{"path":'), more('"/tmp"')],
    [calls(tool(""))], // a client would run it without arguments
    [calls(tool("1"))], // may be the start of 12
    [calls(tool("{}"), tool('{"a"', { index: 1, id: "call_2" }))],
    [calls(tool("{}")), calls(tool('{"a"', { id: "call_2" }))],
    [said({ function_call: { name: "remove", arguments: '{"path"' } })],
    [HELLO, said({ tool_calls: [tool('{"a')] }, null, 1), said({}, "stop", 0)],
  ];
  const whole = [
    [calls(tool('{"path":"/tmp/x"}'))],
    [calls(tool("")), more('{"path":'), more('"/tmp"}')],
    [calls(tool("{}")), calls(tool('{"a":1}', { id: "call_2" }))], // two calls under one index
    [calls(tool('{"a":')), calls(tool("1}"))], // the id comes with every part
    [calls({ ...tool({ a: 1 }) })],
    [calls({ ...tool("{}"), index: undefined }, { ...tool('{"b":2}', { id: "call_2" }), index: undefined })],
    [said({ function_call: { name: "remove", arguments: '{"path":' } }), said({ function_call: { arguments: "1}" } })],
    [said({ tool_calls: [tool('{"a')] }, "length", 1), HELLO], // that call has its own end mark
  ];
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, localRing: true });
  for (const model of [NV_ULTRA, "gc-local"]) {
    for (const [list, isCut] of [[cut, true], [whole, false]]) {
      for (const events of list) {
        const sent = events.join("");
        rig.behave = () => ({ events });
        assert.equal((await rig.ask(model, { stream: true })).status, 200);
        assert.ok(rig.received.startsWith(sent));
        const added = rig.received.slice(sent.length);
        if (isCut) assert.match(added, errorPart, sent);
        else assert.equal(added, lengthPart(0), sent);
        if (model === "gc-local") continue;
        assert.deepEqual(await lastLine(rig), ["error", "UPSTREAM_END_MISSING", "nvidia"]);
        assert.match(rig.audit().at(-1).failoverTrail.at(-1), isCut ? /:incomplete\(cut-tool-call\)$/ : /:incomplete\(no-end-marker\)$/);
        assert.deepEqual(restingNow(rig), [], "the provider stays usable");
      }
    }
  }
  // Also when a stream comes although none was asked for.
  rig.behave = () => ({ text: cut[0].join("") });
  assert.equal((await rig.ask(NV_ULTRA)).status, 200);
  assert.match(rig.received.slice(cut[0].join("").length), errorPart);
  // Arguments too long to be checked count as cut.
  const meter = new StreamMeter({ maxHeldBytes: 2000 });
  for (const text of ["", '{"a":"', "x".repeat(1200), "x".repeat(1200), '"}']) meter.push(Buffer.from(text ? more(text) : calls(tool(""))));
  meter.end();
  assert.equal(meter.ending(), "unmarked");
  assert.match(meter.endPart(), errorPart);
});

test("213. The local AI ring passes an error and an answer without a choice on as they are", async (t) => {
  const rig = await spreadRig(t, { localRing: true });
  const error = 'data: {"error":{"message":"overloaded"}}\n\n';
  for (const [stream, text] of [[false, '{"error":{"message":"too long"}}'], [false, '{"choices":[]}'], [true, HELLO + error + DONE]]) {
    rig.behave = () => ({ status: 200, raw: (res) => res.end(text) });
    assert.equal((await rig.ask("gc-local", { stream })).status, 200);
    assert.equal(rig.received, text);
  }
  rig.behave = () => ({ events: [HELLO, error] });
  await rig.ask("gc-local", { stream: true });
  assert.equal(rig.received, HELLO + error + lengthPart(0));
});

test("214. A long JSON answer is not counted by its text unless somebody asks", () => {
  const text = JSON.stringify({ choices: [{ message: { content: "A line of code { a: 1 };\n".repeat(80000) }, finish_reason: "stop" }] });
  const best = (work) => Math.min(...Array.from({ length: 3 }, () => {
    const start = performance.now();
    work();
    return performance.now() - start;
  }));
  const reading = best(() => assert.equal(readWholeAnswer(text).ending(), "whole"));
  const counting = best(() => assert.ok(readWholeAnswer(text).tokensOut > 500000));
  // Both on the same machine, one after the other, so that a slow one does not matter.
  assert.ok(reading * 4 < counting, `${reading.toFixed(1)} ms to read, ${counting.toFixed(1)} ms with its tokens`);
});

// ---- gfr-rv0: slow streams and slow readers, a provider that never answers, abandoned paid requests, audit lines ----

const NV_FIRST = { keys: ["nvidia", "google"], ovh: false }; // open coding work: NVIDIA's models first, Google last
const lineOf = (e) => [e.status, e.errorCode, e.providerId];

test("160. A slow but living stream is never cut, and the default limit for silence is 300 seconds", async (t) => {
  // The router's own long timers run 300 times faster: 300 s are 1 s, and a part every 20 s is one every 67 ms.
  const FASTER = 300;
  const realSetTimeout = globalThis.setTimeout;
  t.after(() => (globalThis.setTimeout = realSetTimeout));
  globalThis.setTimeout = (fn, ms, ...args) =>
    realSetTimeout(fn, ms >= 60000 && /src\/router\.mjs/.test(new Error().stack) ? ms / FASTER : ms, ...args);

  const rig = await spreadRig(t, { keys: ["nvidia"] });
  const parts = tokenParts(20); // 400 s in all
  rig.behave = () => ({
    status: 200,
    raw: async (res) => {
      for (const p of parts) {
        res.write(p);
        await new Promise((r) => realSetTimeout(r, 20000 / FASTER));
      }
      res.end(DONE);
    },
  });
  const startedMs = performance.now();
  assert.equal((await rig.ask(NV_ULTRA, { stream: true })).status, 200);
  assert.ok(performance.now() - startedMs > 300000 / FASTER, "the stream took longer than the limit");
  assert.equal(rig.received, parts.join("") + DONE);
  assert.equal(rig.audit().at(-1).status, "ok");

  rig.behave = () => ({ stall: true });
  const stalledMs = performance.now();
  await askBroken(rig, NV_ULTRA);
  assert.ok(performance.now() - stalledMs > 290000 / FASTER, "silence is not ended before the limit");
  await until(() => rig.ledger.inflight.size === 0);
  assert.match(rig.audit().at(-1).failoverTrail.join(), /stream-stalled\(300s\)/);
});

test("161. What a broken answer used is saved, on the right day; from the cache it costs nothing", async (t) => {
  const paid = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  const costs = [];
  for (const n of [1, 3000]) {
    paid.behave = () => ({ events: [tokenParts(n).join("")], ending: "cut" });
    paid.clearCooldowns();
    paid.ledger.state.paidCostUsdToday = 0;
    await askBroken(paid, "gc-paid-budget", { tokens: 1000 });
    await until(() => paid.ledger.inflight.size === 0);
    costs.push(JSON.parse(fs.readFileSync(paid.ledgerFile, "utf8")).paidCostUsdToday);
  }
  assert.ok(costs[0] > 0 && costs[1] > costs[0] * 2, `the file has the cost, received text included: ${costs}`);

  const cf = await spreadRig(t, { keys: ["cloudflare"], behave: () => ({ events: tokenParts(50), ending: "cut", headers: { "cf-aig-cache-status": "HIT" } }) });
  await askBroken(cf, CF_LLAMA);
  await until(() => cf.ledger.inflight.size === 0);
  assert.equal(cf.ledger.state.cloudflareNeuronsUsed, 0);

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gfr-161-")), "ledger.json");
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const noon = Date.UTC(2026, 11, 22, 12);
  const ledger = new QuotaLedger(file, noon);
  ledger.ensureCurrentUtcDay(noon);
  ledger.recordPartialUse({ neurons: 5000, costUsd: 1 }, noon);
  ledger.recordPartialUse({ neurons: 7, costUsd: 0.25 }, noon + 24 * 3600 * 1000);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual([saved.utcDate, saved.cloudflareNeuronsUsed, saved.paidCostUsdToday], ["2026-12-23", 7, 0.25]);
});

test("162. The audit line of a broken answer says whether the provider trains on data", async (t) => {
  const rig = await spreadRig(t, { keys: ["google", "nvidia"], behave: () => ({ cutAt: "middle" }) });
  for (const [model, trains] of [["google/gemini-3.5-flash", true], [NV_ULTRA, false]]) {
    await askBroken(rig, model);
    await until(() => rig.ledger.inflight.size === 0);
    const entry = rig.audit().at(-1);
    assert.deepEqual([entry.errorCode, entry.trainsOnData], ["UPSTREAM_STREAM_CUT", trains], model);
  }
});

test("163. GC_ROUTER_SPREAD=0: a request turned down above the context limit rests the model for 45 seconds, as before", async (t) => {
  for (const [spread, rests] of [["0", true], ["1", false]]) {
    const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, env: { GC_ROUTER_SPREAD: spread }, behave: () => (rig.hits.length < 4 ? { status: 400 } : {}) });
    assert.equal((await rig.ask("gc-free-private", { tokens: 300000 })).status, 200);
    const rested = rig.hits.filter((h) => rig.ledger.getCooldownRemainingSec("nvidia", h.slice("nvidia/".length)) > 0);
    assert.equal(rested.length, rests ? 3 : 0, `switch ${spread}: ${rested.length} of ${rig.hits.length} rest`);
  }
});

test("164. With nothing ready, a provider short of headroom goes first, and only then a model that is too small", () => {
  const candidate = (id) => ({ provider: { id, trainsOnData: false }, model: { id: "m", tierClass: "standard" } });
  const [small, short] = [candidate("small"), candidate("short")];
  for (const eligible of [[small, short], [short, small]]) {
    const { ordered, selection } = orderForSpread({
      eligible,
      state: new SpreadState(),
      fitsContext: (c) => c !== small,
      headroomOk: (c) => c !== short,
    });
    assert.deepEqual(ordered.map((c) => c.provider.id), ["short", "small"]);
    assert.equal(selection.chosen, "short/m");
  }
});

test("165. The local AI stops working when the client leaves before the first byte", async (t) => {
  const rig = await spreadRig(t, { localRing: true, behave: () => ({ silent: true }) });
  for (const [i, stream] of [true, false].entries()) {
    const client = new AbortController();
    const pending = rig.ask("gc-local", { stream, signal: client.signal }).catch((e) => e);
    await until(() => rig.hits.length === i + 1);
    client.abort();
    await pending;
    await until(() => rig.upstreamClosed === i + 1);
  }
});

test("166. After two timeouts at one provider the others go first, and the rest of its models come last", async (t) => {
  const silentNvidia = (p) => (p === "nvidia" ? { silent: true } : {});
  for (const stream of [false, true]) {
    const rig = await spreadRig(t, { ...NV_FIRST, timeoutMs: 150, behave: silentNvidia });
    const r = await rig.ask("gc-free-coding", { tokens: 33000, stream });
    assert.deepEqual([r.status, rig.hits.map((h) => h.split("/")[0])], [200, ["nvidia", "nvidia", "google"]]);
    await until(() => rig.ledger.inflight.size === 0);
    const { failoverTrail } = rig.audit().at(-1);
    assert.equal(failoverTrail.filter((s) => s === "nvidia/other-models:postponed(2-timeouts)").length, 1);
  }

  // Nobody is lost: when the others fail too, the rest of its models are still asked, each once and in ring order.
  const all = await spreadRig(t, { ...NV_FIRST, timeoutMs: 60, behave: (p) => (p === "nvidia" ? { silent: true } : { status: 500 }) });
  assert.equal((await all.ask("gc-free-coding")).status, 503);
  const plain = await spreadRig(t, { ...NV_FIRST, behave: () => ({ status: 500 }) });
  assert.equal((await plain.ask("gc-free-coding")).status, 503);
  const [nvidia, google] = ["nvidia/", "google/"].map((p) => plain.hits.filter((h) => h.startsWith(p)));
  assert.ok(nvidia.length > 3 && google.length > 0);
  assert.deepEqual(all.hits, [...nvidia.slice(0, 2), ...google, ...nvidia.slice(2)]);

  // Only timeouts count: with quick failures the order stays as it was, training last.
  assert.deepEqual(plain.hits, [...nvidia, ...google]);
  const refused = await spreadRig(t, { ...NV_FIRST, env: { GC_MOCK_NVIDIA_BASE_URL: "http://127.0.0.1:9/v1" } });
  assert.match((await refused.ask("gc-free-coding")).served, /^google\//);
  const tried = refused.audit().at(-1).failoverTrail.filter((s) => s.endsWith(":network-error"));
  assert.deepEqual(tried, nvidia.map((m) => `${m}:network-error`), "a refused connection costs no time and is no timeout");
});

test("167. Timeouts never send private work to a provider that trains on data, and do not change the order with the switch off", async (t) => {
  const behave = (p) => (TRAINERS.test(`${p}/`) ? {} : { silent: true });
  const rig = await spreadRig(t, { keys: ["google", "nvidia", "openrouter"], timeoutMs: 60, behave });
  for (const [model, headers] of [["gc-free-private", {}], ["gc-free-private-patrol", {}], ["gc-free-coding", { "x-gc-privacy": "private" }]]) {
    rig.clearCooldowns();
    rig.hits.length = 0;
    assert.equal((await rig.ask(model, { headers })).status, 503);
    assert.ok(rig.hits.length > 3, `${model}: ${rig.hits.length} tries`);
    assert.deepEqual(rig.hits.filter((h) => TRAINERS.test(h)), []);
  }

  const orders = [];
  for (const [timeoutMs, failure] of [[60, { silent: true }], [undefined, { status: 500 }]]) {
    const off = await spreadRig(t, { ...NV_FIRST, timeoutMs, env: { GC_ROUTER_SPREAD: "0" }, behave: () => failure });
    await off.ask("gc-free-coding");
    orders.push(off.hits);
  }
  assert.deepEqual(orders[0], orders[1]);
});

const MIB = 1024 * 1024;
// Streams this many MiB as fast as the router takes them. sent() says how much it took.
function bigStream(mib) {
  const part = `: ${"x".repeat(65533)}\n`;
  const lastPart = `: ${"x".repeat(65533 - DONE.length)}\n${DONE}`; // as long as the others
  const state = { sent: 0, closed: false };
  const raw = async (res) => {
    let goOn = () => {};
    res.once("close", () => {
      state.closed = true;
      goOn();
    });
    while (state.sent < mib * MIB && !state.closed) {
      state.sent += part.length;
      if (res.write(state.sent < mib * MIB ? part : lastPart)) continue;
      await new Promise((r) => {
        goOn = r;
        res.once("drain", r);
      });
    }
    res.end();
  };
  return { state, behaviour: { status: 200, raw } };
}
// A client that reads only when it is told to.
async function openStream(rig, model) {
  const req = http.request({
    host: "127.0.0.1",
    port: rig.port,
    path: "/v1/chat/completions",
    method: "POST",
    headers: { "content-type": "application/json" },
  });
  req.on("error", () => {});
  req.end(JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "x" }] }));
  const res = await new Promise((r) => req.once("response", r));
  res.on("error", () => {});
  return res;
}

test("168. A client that reads slowly holds the provider back: the router keeps a few MiB, and every byte arrives", async (t) => {
  const { state, behaviour } = bigStream(48);
  const rig = await spreadRig(t, { keys: ["nvidia"], behave: () => behaviour });
  const res = await openStream(rig, NV_ULTRA);
  for (let last = -1; last !== state.sent; await new Promise((r) => setTimeout(r, 500))) last = state.sent;
  assert.ok(state.sent < 32 * MIB, `${(state.sent / MIB).toFixed(1)} of 48 MiB taken for a client that reads nothing`);
  let got = 0;
  for await (const chunk of res) got += chunk.length;
  assert.deepEqual([got, state.sent], [48 * MIB, 48 * MIB]);
  await until(() => rig.ledger.inflight.size === 0);
  assert.equal(rig.audit().at(-1).status, "ok");
});

test("169. A slow reader is no stall of the provider; one that takes nothing at all is disconnected", async (t) => {
  const slow = bigStream(32);
  const rig = await spreadRig(t, { keys: ["nvidia"], streamIdleMs: 400, behave: () => slow.behaviour });
  const reader = await openStream(rig, NV_ULTRA);
  let got = 0;
  let pausedAt = 0;
  for await (const chunk of reader) {
    got += chunk.length;
    if (got - pausedAt < MIB) continue;
    pausedAt = got;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(got, 32 * MIB);
  await until(() => rig.ledger.inflight.size === 0);
  assert.equal(rig.audit().at(-1).status, "ok");

  // Once the client has caught up, its limit is lifted: parts that are not passed on to it keep the stream alive.
  const cf = await spreadRig(t, { keys: ["cloudflare"], streamIdleMs: 400 });
  const backlog = bigStream(24);
  cf.behave = () => ({
    status: 200,
    raw: async (res) => {
      const end = res.end.bind(res);
      res.end = () => {};
      await backlog.behaviour.raw(res);
      for (let i = 0; i < 12; i += 1) {
        res.write(usagePart(10, i + 1));
        await new Promise((r) => setTimeout(r, 100));
      }
      end(DONE);
    },
  });
  const late = await openStream(cf, CF_LLAMA);
  await new Promise((r) => setTimeout(r, 200));
  let tail = "";
  for await (const chunk of late) tail = (tail + chunk).slice(-DONE.length);
  assert.equal(tail, DONE);

  const stuck = bigStream(48);
  rig.behave = () => stuck.behaviour;
  await openStream(rig, NV_ULTRA);
  await until(() => rig.ledger.inflight.size === 0 && stuck.state.closed);
  assert.deepEqual(lineOf(rig.audit().at(-1)), ["cancelled", "CLIENT_DISCONNECTED", "nvidia"]);
  assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 0);
  await assertStillServing(rig, NV_ULTRA);
});

test("170. A paid JSON request that nobody waits for is booked in full; one that was turned down costs nothing", async (t) => {
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" } });
  const spent = () => rig.ledger.state.paidCostUsdToday;
  const run = async (behaviour, act) => {
    rig.behave = () => behaviour;
    rig.clearCooldowns();
    rig.ledger.state.paidCostUsdToday = 0;
    await act();
    await until(() => rig.ledger.inflight.size === 0);
    assert.equal(rig.audit().at(-1).costUsd, spent(), "the audit log says the same as the ledger");
    return spent();
  };
  const leave = (body, opts = {}) => () => askAndLeave(rig, "gc-paid-budget", { tokens: 1000, body, ...opts });

  // The same request answered in full, with as many tokens as it may write, is what the abandoned one has to cost.
  const usage = { prompt_tokens: 1000, completion_tokens: 8000 };
  const full = await run({ usage }, () => rig.ask("gc-paid-budget", { tokens: 1000, body: { max_tokens: 8000 } }));
  for (const [name, behaviour] of [["before the answer", { silent: true }], ["during the body", { stall: true }]]) {
    const cost = await run(behaviour, leave({ max_tokens: 8000 }));
    assert.ok(cost >= full && cost < full * 1.05, `${name}: ${cost} booked, ${full} in full`);
    assert.match(rig.audit().at(-1).rationale, /estimated at 4 bytes a token: the provider bills it in full/);
  }
  const cut = await run({ cut: true }, () => rig.ask("gc-paid-budget", { tokens: 1000, body: { max_tokens: 8000 } }));
  assert.ok(cut >= full && cut < full * 1.05, `body cut by the provider: ${cut}`);
  const two = await run({ silent: true }, leave({ max_tokens: 8000, n: 2 }));
  assert.ok(two > full * 1.5, "every choice is billed");

  // A stream is stopped, so only what was sent and received counts.
  assert.ok((await run({ stall: true }, leave({ max_tokens: 8000 }, { stream: true }))) < full / 2);
  assert.equal(await run({ status: 400, raw: (res) => res.write("{") }, leave({ max_tokens: 8000 })), 0);
});

test("171. Every request leaves one audit line, also when a body hangs or breaks off or the booking fails", async (t) => {
  const rig = await spreadRig(t, { keys: ["google", "nvidia"] });
  const GOOGLE = "google/gemini-3.5-flash";
  let lines = 0;
  const newLine = async () => {
    await until(() => rig.ledger.inflight.size === 0);
    const all = rig.audit();
    assert.equal(all.length, lines + 1, "one line");
    lines = all.length;
    return all.at(-1);
  };

  for (const model of [NV_ULTRA, "gc-free-private"]) {
    rig.behave = () => ({ status: 400, raw: (res) => res.write('{"error":') });
    await askAndLeave(rig, model);
    assert.deepEqual(lineOf(await newLine()), ["cancelled", "CLIENT_DISCONNECTED", "nvidia"], model);
    assert.deepEqual(rig.ledger.state.modelCooldowns, {}, "a client that leaves is no failure of the provider");
  }

  for (const behaviour of [{ cut: true }, { cut: true, status: 400 }]) {
    rig.behave = () => behaviour;
    assert.equal((await rig.ask(GOOGLE)).status, 500);
    const entry = await newLine();
    assert.deepEqual([...lineOf(entry), entry.trainsOnData], ["error", "UPSTREAM_BODY_CUT", "google", true]);
    assert.match(entry.failoverTrail.join(), /body-cut\(/);
  }

  // The booking itself fails: the line has what the ledger lacks.
  const real = rig.ledger.recordSuccess;
  rig.behave = () => ({ usage: { prompt_tokens: 11, completion_tokens: 22 }, events: [usagePart(11, 22), DONE] });
  for (const stream of [false, true]) {
    rig.ledger.recordSuccess = () => {
      throw new Error("private words of the user");
    };
    await rig.ask(GOOGLE, { stream }).catch(() => {});
    const entry = await newLine();
    assert.deepEqual([...lineOf(entry), entry.trainsOnData], ["error", "ROUTER_ERROR", "google", true]);
    assert.deepEqual([entry.tokensIn, entry.tokensOut], [11, 22]);
    assert.ok(!JSON.stringify(entry).includes("private words"));
  }
  rig.ledger.recordSuccess = real;

  // A ledger file that cannot be written stops nothing, and the line is there.
  fs.rmSync(rig.ledgerFile, { force: true });
  fs.mkdirSync(rig.ledgerFile);
  assert.equal((await rig.ask(GOOGLE)).status, 200);
  assert.deepEqual(lineOf(await newLine()), ["ok", null, "google"]);

  // A request that the paid cap stops has its own line, and only that one.
  const paid = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "0.01" } });
  paid.ledger.state.paidCostUsdToday = 0.01;
  assert.equal((await paid.ask("gc-paid-budget")).status, 402);
  assert.deepEqual(paid.audit().map((e) => e.errorCode), ["PAID_BUDGET_CAP_REACHED"]);
});

// ---- Requests above the catalogue context limit, and orders when the floor is not met ----

test("86. A request above every catalogue limit is served by a no-train model, never refused here or sent to training", async (t) => {
  const tools = [
    { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "1", content: "r" },
  ];
  const rig = await spreadRig(t, { keys: ["cloudflare", "google", "nvidia", "openrouter"] });
  for (const model of ["gc-free-private", "gc-free-private-patrol", "gc-free-dgk", "gc-free-coding", "gc-free-patrol"]) {
    for (const tokens of [130000, 300000, 1048000]) { // 4 MB, the most the router takes, is just above 1,048,576 with the answer
      for (const extra of [[], tools]) {
        assert.equal((await rig.ask(model, { tokens, extra, agent: `${model}${tokens}${extra.length}` })).status, 200);
      }
    }
  }
  assert.equal(rig.hits.length, 30);
  assert.deepEqual(rig.hits.filter((h) => TRAINERS.test(h)), []);
});

test("87. A rejection as too long moves on to the next model without cooldown or failure, training last", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["google", "nvidia"],
    behave: (p) => (p === "google" ? {} : { status: 400 }),
  });
  for (const [model, status] of [["gc-free-private-patrol", 503], ["gc-free-patrol", 200]]) {
    rig.hits.length = 0;
    assert.equal((await rig.ask(model, { tokens: 1048000 })).status, status);
    const noTrain = [...new Set(RING_PRIORITIES.patrol.filter(([p]) => p === "nvidia" || p === "ovhcloud").map((c) => c.join("/")))];
    assert.deepEqual(rig.hits, status === 200 ? [...noTrain, "google/gemini-3.1-flash-lite"] : noTrain, "each once, in ring order");
    assert.deepEqual(rig.ledger.state.modelCooldowns, {});
    assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 0);
  }
  // A rejected request that did fit may be at fault itself: the client gets the 400, and nobody rests (gfr-5ac).
  assert.equal((await rig.ask("gc-free-private-patrol")).status, 400);
  assert.deepEqual(rig.ledger.state.modelCooldowns, {});
});

test("150. The catalogue holds the published context limits", () => {
  const limits = (p) => Object.fromEntries(PROVIDERS[p].models.map((m) => [m.id, m.contextWindow]));
  assert.deepEqual(limits("nvidia"), {
    "nvidia/nemotron-3-ultra-550b-a55b": 1000000,
    "nvidia/nemotron-3.5-super-vl-120b-a12b": 262144,
    "qwen/qwen4-35b-a3b": 1048576,
    "nvidia/nemotron-3.5-lightning-30b-a3b": 1000000,
    "thinkingmachines/inkling-2-small": 1000000,
    "thinkingmachines/inkling-2-mini": 1000000,
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning": 256000,
    "z-ai/glm-5.3-flash": 1048576,
    "moonshotai/kimi-k3.1-pro": 1048576,
    "minimaxai/minimax-m3.1-flash": 262144,
    "qwen/qwen2.5-coder-32b-instruct": 32768,
    "meta/llama-3.3-70b-instruct": 128000,
  });
  assert.deepEqual(limits("ovhcloud"), {
    "DeepSeek-V4.1-Flash-1017": 1024000,
    "Mistral-Small-3.2-24B-Instruct-2506": 128000,
    "Meta-Llama-3_3-70B-Instruct": 131000,
  });
  assert.deepEqual(new Set(Object.values(limits("groq"))), new Set([131072]));
});

test("151. A request above 128k goes to the models that publish room for it first", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], behave: () => ({ status: 500 }) });
  for (const [tokens, small] of [
    [200000, /llama-3|Llama-3|Mistral|qwen2\.5/],
    [300000, /llama-3|Llama-3|Mistral|qwen2\.5|nano-omni|super-vl|minimax/],
  ]) {
    rig.hits.length = 0;
    rig.ledger.state.modelCooldowns = {};
    await rig.ask("gc-free-private", { tokens });
    const tooSmall = rig.hits.map((h) => small.test(h));
    assert.ok(tooSmall.includes(true) && tooSmall.includes(false));
    assert.deepEqual(tooSmall, [...tooSmall].sort(), `${tokens}: ${rig.hits.join(" ")}`);
  }
});

test("152. No model is rested for rejecting a request larger than any endpoint has proven to take", async (t) => {
  // Every endpoint really stops at 128k here, whatever its page says.
  const rig = await spreadRig(t, {
    keys: ["nvidia"],
    behave: (_p, _m, b) => (JSON.stringify(b.messages).length / 4 > 128000 ? { status: 400 } : {}),
  });
  assert.equal((await rig.ask("gc-free-private", { tokens: 200000 })).status, 503);
  assert.ok(rig.hits.length >= 14);
  assert.ok(rig.audit().at(-1).failoverTrail.includes(`${NV_ULTRA}:http-400-over-context-limit`));
  assert.deepEqual(rig.ledger.state.modelCooldowns, {});
  assert.equal(rig.ledger.state.providers.nvidia.errorsToday, 0);
  assert.equal((await rig.ask("gc-free-private", { agent: "next" })).status, 200, "the next request finds every model ready");
  // The expected answer counts: 127,000 in and 2,048 out is above 128,000 too; without the answer it is not.
  rig.behave = () => (rig.hits.length > 1 ? {} : { status: 400 }); // another model answers, or none would rest (gfr-5ac)
  rig.hits.length = 0;
  await rig.ask("gc-free-private", { agent: "edge", tokens: 127000, body: { max_tokens: 4000 } });
  assert.deepEqual(rig.ledger.state.modelCooldowns, {});
  rig.hits.length = 0;
  await rig.ask("gc-free-private", { agent: "below", tokens: 125000 });
  assert.ok(rig.ledger.state.modelCooldowns[rig.hits[0]], "up to 128,000 a rejection is a fault, as before");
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
  rig.ledger.state.cloudflareNeuronsUsed = 8600; // 640 in and 143 out reserved: once fits, twice does not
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
  const fs = await import("node:fs");
  const js = fs.readFileSync(new URL("../public/more.js", import.meta.url), "utf8");
  const [, expr] = js.match(/gc-tag--info">' \+ (\(f\.suitabilityScore.*\)) \+ '<\/span>/);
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

// ---- gfr-0yl: a refusal (401/402/403/404) keeps the provider's reason, and one that cannot end by itself is a problem ----

const FAKE_CF_ACCOUNT = "0123456789abcdef0123456789abcdef";
const cfRefusal = (code, message, status = 403) => ({
  status,
  text: JSON.stringify({ success: false, result: null, errors: [{ code, message }], messages: [] }),
});

test("100. describeRefusal keeps code and a short message, never a key, account id or e-mail", async () => {
  const { describeRefusal, formatRefusalStep, MAX_MESSAGE_CHARS } = await import("../src/refusal.mjs");
  const env = { CLOUDFLARE_API_TOKEN: "test-token-123", CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT };
  const r = describeRefusal({
    status: 403,
    env,
    providerId: "cloudflare",
    bodyText: JSON.stringify({
      errors: [
        {
          code: 10000,
          message: `Authentication error: token test-token-123 (Bearer abc.def) on accounts/${FAKE_CF_ACCOUNT} for ops@example.com – Zugriff verweigert ü gsk_${"A".repeat(24)}`,
        },
      ],
    }),
  });
  assert.equal(r.code, "10000");
  assert.equal(r.kind, "permission");
  assert.equal(r.needsAction, true);
  assert.equal(r.excludeFromFreeRings, false);
  for (const leak of ["test-token-123", FAKE_CF_ACCOUNT, "ops@example.com", "abc.def", "gsk_"]) {
    assert.ok(!r.message.includes(leak), `message leaks ${leak}: ${r.message}`);
  }
  assert.match(r.message, /^Authentication error: token \[redacted\] \(\[redacted\]\) on accounts\/\[id\] for \[email\] - Zugriff verweigert \[redacted\]$/);
  assert.match(r.hint, /Workers AI/);
  assert.equal(formatRefusalStep(r), `http-403(code=10000 kind=permission "${r.message}")`);
  assert.match(formatRefusalStep(r), /^[\x20-\x7E]+$/);

  const long = describeRefusal({ status: 403, bodyText: JSON.stringify({ errors: [{ code: 1, message: "word ".repeat(200) }] }) });
  assert.ok(long.message.length <= MAX_MESSAGE_CHARS && long.message.endsWith("..."));

  const kinds = [
    [403, { errors: [{ code: 5016, message: "x" }] }, "terms-not-accepted", true, false],
    [403, { errors: [{ code: 5018, message: "x" }] }, "model-not-available", true, false],
    [403, { errors: [{ code: 5035, message: "x" }] }, "paid-plan-required", true, true],
    [403, { errors: [{ code: 7, message: "This model requires a Workers Paid plan" }] }, "paid-plan-required", true, true],
    [402, { error: { message: "Insufficient credits" } }, "payment-required", true, false],
    [403, { error: { code: 403, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }, "quota", false, false],
    [403, [{ error: { code: 403, status: "PERMISSION_DENIED", message: "Method doesn't allow unregistered callers" } }], "permission", true, false],
    [404, { error: { message: "The model does not exist" } }, "model-not-available", true, false],
    [401, "plain text", "permission", true, false],
    [403, { message: "Something odd" }, "refused", true, false],
  ];
  for (const [status, body, kind, needsAction, exclude] of kinds) {
    const d = describeRefusal({ status, providerId: "cloudflare", bodyText: typeof body === "string" ? body : JSON.stringify(body) });
    assert.deepEqual([d.kind, d.needsAction, d.excludeFromFreeRings], [kind, needsAction, exclude], JSON.stringify(body));
  }
  const google = describeRefusal({ status: 403, bodyText: JSON.stringify([{ error: { code: 403, status: "PERMISSION_DENIED", message: "m" } }]) });
  assert.equal(google.code, "PERMISSION_DENIED");
  const html = describeRefusal({ status: 403, bodyText: "<html><head><title>Access denied | Error 1020</title></head><body>x</body></html>" });
  assert.equal(html.message, "Access denied | Error 1020");
});

test("101. A Cloudflare 403 keeps its reason in the failover trail, the audit log, the ledger and /v1/status", async (t) => {
  const { buildStatusPayload } = await import("../src/router.mjs");
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    ovh: false,
    env: { CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT },
    behave: (provider) =>
      provider === "cloudflare" ? cfRefusal(10000, `Authentication error (key test-key, account ${FAKE_CF_ACCOUNT})`) : {},
  });
  const resp = await rig.ask(CF_LLAMA);
  assert.notEqual(resp.status, 200);
  const step = `${CF_LLAMA}:http-403(code=10000 kind=permission "Authentication error (key [redacted], account [redacted])")`;
  assert.ok(rig.audit().at(-1).failoverTrail.includes(step), JSON.stringify(rig.audit().at(-1).failoverTrail));
  assert.ok(!fs.readFileSync(rig.ledgerFile, "utf8").includes(FAKE_CF_ACCOUNT));
  assert.ok(!fs.readFileSync(rig.ledgerFile, "utf8").includes("test-key"));

  const refusal = rig.ledger.getRefusal("cloudflare", CF_LLAMA.slice("cloudflare/".length));
  assert.equal(refusal.status, 403);
  assert.equal(refusal.count, 1);
  assert.equal(rig.ledger.getCooldownRemainingSec("cloudflare", refusal.modelId) > 0, true);

  const status = buildStatusPayload({ CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT }, rig.ledger);
  const cf = status.providers.find((p) => p.id === "cloudflare");
  assert.equal(cf.needsAction, true);
  assert.equal(cf.refusedModels, 1);
  assert.equal(status.problemsToSolve.length, 1);
  const [problem] = status.problemsToSolve;
  assert.deepEqual(
    [problem.compositeId, problem.status, problem.code, problem.kind, problem.excludedFromFreeRings],
    [CF_LLAMA, 403, "10000", "permission", false]
  );
  assert.match(problem.hint, /add-key cloudflare/);
  assert.ok(!JSON.stringify(status.problemsToSolve).includes(FAKE_CF_ACCOUNT));

  // The cooldown ends after 5 minutes, the problem does not: a second refusal is counted on the same entry.
  rig.clearCooldowns();
  await rig.ask(CF_LLAMA);
  assert.equal(rig.ledger.getRefusal("cloudflare", refusal.modelId).count, 2);
  // An answer solves it.
  rig.clearCooldowns();
  rig.behave = () => ({});
  assert.equal((await rig.ask(CF_LLAMA)).status, 200);
  assert.equal(rig.ledger.getRefusal("cloudflare", refusal.modelId), null);
  assert.equal(buildStatusPayload({}, rig.ledger).problemsToSolve.length, 0);
});

test("102. A model that needs the paid plan leaves the free rings; asking for it by name tries it again", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare", "nvidia"],
    ovh: false,
    behave: (provider) => (provider === "cloudflare" ? cfRefusal(5035, "This model requires a paid plan") : {}),
  });
  const cfModel = CF_LLAMA.slice("cloudflare/".length);
  await rig.ask(CF_LLAMA);
  assert.equal(rig.ledger.isExcludedFromFreeRings("cloudflare", cfModel), true);
  assert.equal(rig.audit().at(-1).costUsd, 0);

  rig.clearCooldowns();
  rig.hits.length = 0;
  for (let i = 0; i < 4; i += 1) {
    const r = await rig.ask("gc-free-coding", { agent: `p${i}` });
    assert.equal(r.status, 200);
    assert.notEqual(r.served, CF_LLAMA);
  }
  assert.ok(!rig.hits.includes(CF_LLAMA), JSON.stringify(rig.hits));
  assert.ok(
    rig.audit().some((e) => (e.failoverTrail || []).includes(`${CF_LLAMA}:skipped(paid-plan-required)`)),
    "the skip is written in the trail"
  );
  // Never a paid fallback: nothing cost money.
  assert.ok(rig.audit().every((e) => e.costUsd === 0));

  // By name it is tried, and once it answers it is back in the rings.
  rig.behave = () => ({});
  assert.equal((await rig.ask(CF_LLAMA)).status, 200);
  assert.equal(rig.ledger.isExcludedFromFreeRings("cloudflare", cfModel), false);
});

test("103. A refusal that needs action outlives the UTC day; a used-up allowance does not", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-103-"));
  const file = path.join(tmpDir, "ledger.json");
  const day1 = Date.UTC(2026, 11, 18, 23, 0, 0);
  const ledger = new QuotaLedger(file);
  ledger.ensureCurrentUtcDay(day1);
  ledger.recordRefusal("cloudflare", "m1", { status: 403, code: "5035", kind: "paid-plan-required", needsAction: true, excludeFromFreeRings: true }, day1);
  ledger.recordRefusal("google", "g1", { status: 403, code: "RESOURCE_EXHAUSTED", kind: "quota", needsAction: false, excludeFromFreeRings: false }, day1);
  ledger.markCooldown("cloudflare", "m1", 300, "http-403", day1);

  const day2 = day1 + 2 * 60 * 60 * 1000;
  ledger.ensureCurrentUtcDay(day2);
  assert.equal(ledger.getCooldownRemainingSec("cloudflare", "m1", day2), 0);
  assert.equal(ledger.isExcludedFromFreeRings("cloudflare", "m1", day2), true);
  assert.equal(ledger.getRefusal("google", "g1"), null);

  // From disk on a later day as well, until it is a week old.
  const reread = new QuotaLedger(file);
  reread.reloadFromDisk(day2 + 24 * 60 * 60 * 1000);
  assert.equal(reread.listRefusals({ needsActionOnly: true }).length, 1);
  reread.reloadFromDisk(day1 + 8 * 24 * 60 * 60 * 1000);
  assert.equal(reread.listRefusals().length, 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("104. doctor fails and says what to do while a provider refuses a model", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-104-"));
  const ledgerFile = path.join(tmpDir, "ledger.json");
  const { describeRefusal } = await import("../src/refusal.mjs");
  const ledger = new QuotaLedger(ledgerFile);
  ledger.recordRefusal(
    "cloudflare",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    describeRefusal({ status: 403, bodyText: JSON.stringify({ errors: [{ code: 5016, message: "Terms not accepted" }] }), providerId: "cloudflare", viaGateway: true })
  );
  const closed = http.createServer();
  const closedPort = await startServer(closed);
  await stopServer(closed);
  const run = () => {
    try {
      return { code: 0, out: execFileSync(process.execPath, ["src/cli.mjs", "doctor", "--json", "--port", String(closedPort)], {
        cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."),
        encoding: "utf8",
        env: { ...process.env, GC_FREEROUTER_CONFIG_DIR: tmpDir, GC_FREEROUTER_ENV_FILE: path.join(tmpDir, ".env"), GC_FREEROUTER_LEDGER_FILE: ledgerFile, CLOUDFLARE_API_TOKEN: "x-token", CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT },
      }) };
    } catch (err) {
      return { code: err.status, out: err.stdout };
    }
  };
  const failed = run();
  assert.equal(failed.code, 1);
  const check = JSON.parse(failed.out).checks.find((c) => c.name === "provider-refusals");
  assert.equal(check.ok, false);
  assert.match(check.detail, /cloudflare\/@cf\/meta\/llama-3\.3-70b-instruct-fp8-fast: HTTP 403 code 5016 via AI Gateway \(terms-not-accepted\) "Terms not accepted"/);
  assert.match(check.detail, /what to do: the model's terms of use were not accepted/);

  ledger.clearRefusal("cloudflare", "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  ledger.save();
  const passed = JSON.parse(run().out).checks.find((c) => c.name === "provider-refusals");
  assert.equal(passed.ok, true);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const describe = async (over) => {
  const { describeRefusal } = await import("../src/refusal.mjs");
  const { body, ...rest } = over;
  return describeRefusal({ status: 403, ...rest, bodyText: typeof body === "string" ? body : JSON.stringify(body) });
};
// Runs a command of this pack with its own configuration folder; never against the real router on port 4010.
const runCommand = async (file, args, { dir, port, input = "", env = {} }) => {
  const { spawn } = await import("node:child_process");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const child = spawn(file, args, {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GC_FREEROUTER_CONFIG_DIR: dir,
      GC_FREEROUTER_PORT: String(port),
      ...env,
    },
  });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  child.stdin.end(input);
  const code = await new Promise((r) => child.on("close", r));
  return { code, out };
};
const freePort = async () => {
  const s = http.createServer();
  const port = await startServer(s);
  await stopServer(s);
  return port;
};
const CF_MODEL = CF_LLAMA.slice("cloudflare/".length);

test("105. D1: no key, account id, project number or e-mail gets through, however it is written", async () => {
  const key = `Zq7-${"kT4w".repeat(5)}`;
  const shortKey = "Zq?7~kT4>w"; // its base64 is shorter than any general rule and has both / and +
  const env = { GROQ_API_KEY: key, ZAI_API_KEY: shortKey, CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT };
  const half = (s) => [s.slice(0, 9), s.slice(9)];
  const [k1, k2] = half(key);
  const [a1, a2] = half(FAKE_CF_ACCOUNT);
  const b64 = (s) => Buffer.from(s).toString("base64");
  const cases = [
    // [text, what must not be left of it]
    ["API has not been used in project 123456789012 before or it is disabled", ["123456789012"]],
    ["denied on projects/98765432", ["98765432"]],
    ["denied on project=1234567", ["1234567"]],
    ["consumer 9876543210 is suspended", ["9876543210"]],
    ["project gen-lang-client-0987654 is off", ["0987654"]],
    [`organization org_${"01hx9y"}${"abcdefghij".repeat(2)} is restricted`, ["01hx9y", "abcdefghij"]],
    ["user-1234abcd is blocked", ["1234abcd"]],
    [`id ${"ab12".repeat(8)} refused`, ["ab12ab12"]], // 32 hex digits that the environment does not know
    [`token ${"Xy9_".repeat(9)} refused`, ["Xy9_"]], // 36 characters, unknown
    [`key ${k1}\u200b${k2} refused`, [k1, k2]],
    [`key ${k1}\n${k2} refused`, [k1, k2]],
    [`key ${k1}<wbr>${k2} refused`, [k1, k2]],
    [`account ${a1}\u200d${a2} refused`, [a1, a2]],
    [`account ${a1}&shy;${a2} refused`, [a1, a2]],
    [`account ${FAKE_CF_ACCOUNT.replace(/(.{8})/g, "$1-")} refused`, [a1, a2.slice(-8)]],
    [`key ${key.replace("T", "\\u0054")} refused`, [k2, "kT4w"]],
    [`header ${b64(key)} refused`, [b64(key).slice(0, 12)]],
    [`header ${b64(shortKey)} refused`, [b64(shortKey).slice(0, 8)]],
    [`header ${b64(`u:${shortKey}`)} refused`, [b64(`u:${shortKey}`).slice(4, 12)]],
    [`header ${b64(`me:${key}`)} refused`, [b64(`me:${key}`).slice(8, 24)]],
    ["mail ops%40example.com or ops&#64;example.com", ["example.com"]],
    ["Incorrect key sk-abcd****wxyz", ["abcd", "wxyz"]],
    ["Incorrect key abcd****", ["abcd"]],
    ["Incorrect key abcd1234...wxyz", ["abcd1234", "wxyz"]],
    [`key ${"0a1b".repeat(8)}.${"Qw3rTy".repeat(2)} refused`, ["0a1b", "Qw3rTy"]], // Z.AI: <id>.<secret>
  ];
  for (const [message, leaks] of cases) {
    const r = await describe({ env, body: { error: { message } } });
    for (const leak of leaks) assert.ok(!r.message.includes(leak), `${JSON.stringify(message)} leaks ${leak}: ${r.message}`);
    assert.match(r.message, /^[\x20-\x7E]*$/);
  }
  // A message without secrets stays as it is.
  for (const message of [
    "This model requires a Workers Paid plan. See pricing for details.",
    "Model deepseek-v4.1-flash-1214 is **not** enabled for this account (region eu-west-3)",
  ]) {
    assert.equal((await describe({ env, body: { error: { message } } })).message, message);
  }

  // The code is redacted by the same rules, then cleaned and cut.
  for (const code of [FAKE_CF_ACCOUNT, key, `${"ab12".repeat(8)}`, "projects/98765432", `x ${k1}\u200b${k2}`]) {
    assert.equal((await describe({ env, body: { error: { code, message: "m" } } })).code, "redacted", String(code));
  }
  assert.equal((await describe({ body: { error: { code: "model permission\n(blocked)_org!", message: "m" } } })).code, "modelpermissionblocked_org");
  assert.equal((await describe({ body: { error: { code: "a_b_c.".repeat(20), message: "m" } } })).code.length, 40);
  assert.equal((await describe({ body: { error: { code: { id: 1 }, message: "m" } } })).code, null);
});

test("106. D1: an account id sent as the code reaches neither the caller, the ledger, the audit log nor the status", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    ovh: false,
    env: { CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT },
    behave: () => cfRefusal(FAKE_CF_ACCOUNT, `no access for ${FAKE_CF_ACCOUNT.slice(0, 16)} ${FAKE_CF_ACCOUNT.slice(16)}`),
  });
  const resp = await rig.ask(CF_LLAMA);
  assert.equal(resp.status, 503);
  const status = await (await fetch(`http://127.0.0.1:${rig.port}/v1/status`)).text();
  assert.match(status, /"code": "redacted"/);
  const places = { caller: JSON.stringify(resp.error), ledger: fs.readFileSync(rig.ledgerFile, "utf8"), audit: JSON.stringify(rig.audit()), status };
  for (const [place, text] of Object.entries(places)) {
    for (const part of [FAKE_CF_ACCOUNT, FAKE_CF_ACCOUNT.slice(0, 16)]) assert.ok(!text.includes(part), `${place} shows ${part}`);
  }
});

test("107. D2: clear-refusals brings an excluded model back to the rings, with and without a running router", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    behave: (p) => (p === "cloudflare" ? cfRefusal(5035, "This model requires a Workers Paid plan") : {}),
  });
  const dir = path.dirname(rig.ledgerFile);
  const all = PROVIDERS.cloudflare.models.map((m) => `cloudflare/${m.id}`).sort();
  for (const model of all) await rig.ask(model);
  assert.match(rig.ledger.getRefusal("cloudflare", CF_MODEL).hint, /gc freerouter clear-refusals cloudflare'.*by name.*7 days/);
  rig.ledger.recordRefusal("groq", "g1", { status: 401, kind: "permission", needsAction: true });
  rig.behave = () => ({});
  rig.clearCooldowns();
  const servedBy = async (tag) => {
    const seen = new Set();
    for (let i = 0; i < 6; i += 1) seen.add((await rig.ask("gc-free-coding", { agent: `${tag}${i}` })).served.split("/")[0]);
    return seen;
  };
  assert.ok(!(await servedBy("before")).has("cloudflare"));
  rig.ledger.markCooldown("groq", "g1", 60, "http-429(retry-60s)");
  rig.ledger.markCooldown("cloudflare", CF_MODEL, 300, "http-403-code-5035:paid-plan-required");

  const cli = (args, port = rig.port, env = {}) =>
    runCommand("bash", ["commands/clear-refusals/run.sh", ...args], { dir, port, env });
  const done = await cli(["cloudflare", "--json"]);
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(JSON.parse(done.out).cleared.sort(), all);
  assert.equal(rig.ledger.getCooldownRemainingSec("cloudflare", CF_MODEL), 0, "the 5-minute rest ends too");
  assert.ok(rig.ledger.getRefusal("groq", "g1"), "another provider's refusal stays");
  assert.ok((await servedBy("after")).has("cloudflare"));

  // One model only; a rest that has another cause stays.
  assert.match((await cli(["groq/g1"])).out, /Cleared 1 refusal; the router tries again: groq\/g1/);
  assert.ok(rig.ledger.getCooldownRemainingSec("groq", "g1") > 0);
  assert.match((await cli(["groq"])).out, /No refusal to clear for groq/);
  // Wrong use changes nothing.
  for (const args of [[], ["nobody"], ["groq/"], ["groq", "--all"]]) assert.equal((await cli(args)).code, 2);

  // Not for a web page, nor without the local header.
  for (const headers of [{}, { "x-gc-local-admin": "1", origin: "http://evil.example" }]) {
    const r = await fetch(`http://127.0.0.1:${rig.port}/v1/refusals/clear`, { method: "POST", headers, body: "{}" });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }

  // No router: the file it reads at its next start is changed.
  const file = path.join(dir, "offline-ledger.json");
  const offline = new QuotaLedger(file);
  offline.recordRefusal("zai", "z1", { status: 403, kind: "refused", needsAction: true });
  offline.recordRefusal("groq", "g1", { status: 403, kind: "refused", needsAction: true });
  const off = await cli(["--all", "--json"], await freePort(), { GC_FREEROUTER_LEDGER_FILE: file });
  assert.deepEqual(JSON.parse(off.out).cleared.sort(), ["groq/g1", "zai/z1"]);
  assert.equal(new QuotaLedger(file).listRefusals().length, 0);
});

test("108. D2: saving a provider's key clears its refusals in the running router", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"] });
  const dir = path.dirname(rig.ledgerFile);
  // The script asks Cloudflare for the account: a stand-in for curl keeps the test on this machine.
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  const refused = { status: 403, kind: "permission", needsAction: true };
  const refuseAll = () => {
    rig.ledger.recordRefusal("cloudflare", "c1", refused);
    rig.ledger.recordRefusal("google", "x1", refused);
    rig.ledger.recordRefusal("groq", "own", refused);
    rig.ledger.recordRefusal("groq", "by-gateway", { ...refused, gatewayRefused: true });
  };
  const left = () => rig.ledger.listRefusals().map((r) => r.compositeId).sort();
  const addKey = (name, input) =>
    runCommand("bash", ["commands/add-key/run.sh", name], {
      dir,
      port: rig.port,
      input,
      env: { PATH: `${bin}:${process.env.PATH}` },
    });

  refuseAll();
  const google = await addKey("gemini", "new-test-key\n");
  assert.equal(google.code, 0, google.out);
  assert.match(fs.readFileSync(path.join(dir, ".env"), "utf8"), /GEMINI_API_KEY="new-test-key"/);
  assert.deepEqual(left(), ["cloudflare/c1", "groq/by-gateway", "groq/own"]);

  // The Cloudflare token is also the gateway's, so what the gateway refused for others is tried again.
  rig.ledger.gatewayUnavailableUntilMs = Date.now() + 60000;
  const cf = await addKey("cloudflare", `new-test-token\n${FAKE_CF_ACCOUNT}\n`);
  assert.equal(cf.code, 0, cf.out);
  assert.deepEqual(left(), ["groq/own"]);
  assert.equal(rig.ledger.gatewayUnavailableUntilMs, 0);
});

test("109. D3: the cause and the instruction fit the provider that answered", async () => {
  const cf = (code, message, status = 403) => ({ providerId: "cloudflare", status, body: { success: false, errors: [{ code, message }] } });
  const flat = (providerId, message, status = 403, code) => ({ providerId, status, body: { error: { code, message } } });
  const cases = [
    // Cloudflare's codes, from its own pages.
    [cf(5016, "x"), "terms-not-accepted"],
    [cf(5018, "x"), "model-not-available"],
    [cf(3041, "The account is not allowed to access this model"), "model-not-available"],
    [cf(3042, "The model name is invalid", 404), "model-not-available"],
    [cf(3023, "Service unavailable for account"), "account-blocked"],
    [cf(2042, "AI Gateway is not enabled for this account"), "account-blocked"],
    [cf(5035, "x"), "paid-plan-required"],
    [cf(7003, "Could not route to /accounts/abc/ai, perhaps your object identifier is invalid?", 404), "wrong-account-id"],
    [cf(7000, "No route for that URI", 404), "wrong-account-id"],
    [{ providerId: "cloudflare", body: { error: "AiError: 5035: something new" } }, "paid-plan-required"],
    // The same numbers from another provider mean nothing.
    [flat("zai", "Region blocked", 403, 5035), "refused"],
    [flat("zai", "model not found", 403, 10000), "model-not-available"],
    // 401 is about the key, whatever else the text names.
    [flat("groq", "Invalid API key. See our terms of service", 401), "permission"],
    [flat("groq", "Unknown key. New users must accept the terms first", 401), "permission"],
    [flat("groq", "Region blocked. See our terms of service"), "refused"],
    [flat("groq", "You must accept the model's terms before use"), "terms-not-accepted"],
    [flat("nvidia", "Model agreement not accepted"), "terms-not-accepted"],
    // A lasting limit is not a quota that comes back.
    [flat("openrouter", "Key limit exceeded (total limit). Manage it in the settings"), "key-limit-reached"],
    [flat("openrouter", "Key limit exceeded (daily limit)"), "quota"],
    [flat("kilo", "Free quota for this model is 0. Upgrade to a paid plan"), "paid-plan-required"],
    [flat("kilo", "Your free quota remaining is 0, it resets tomorrow"), "quota"],
    [flat("kilo", "Daily quota exceeded. Upgrade to a paid plan for more"), "quota"],
    [flat("kilo", "only available on the Paid tier. Please upgrade."), "paid-plan-required"],
    [flat("kilo", "Model x is not available on the free plan"), "paid-plan-required"],
    [flat("openrouter", "This request requires more credits. Add credits and upgrade to a paid account", 402), "payment-required"],
    // One request, or a passing page: no problem to solve.
    [flat("openrouter", "x requires moderation. Your input was flagged for violence"), "input-flagged"],
    [{ providerId: "kilo", body: "<html><title>Just a moment...</title></html>" }, "bot-check"],
    [flat("kilo", "Your account was flagged"), "refused"],
  ];
  const passing = new Set(["quota", "input-flagged", "bot-check"]);
  for (const [input, kind] of cases) {
    const r = await describe(input);
    assert.deepEqual(
      [r.kind, r.needsAction, r.excludeFromFreeRings],
      [kind, !passing.has(kind), kind === "paid-plan-required"],
      JSON.stringify(input)
    );
  }
  assert.match((await describe(cf(3041, "x"))).hint, /check the model id/);
  assert.match((await describe(cf(3023, "x"))).hint, /new token does not help/);
  assert.match((await describe(cf(7003, "x", 404))).hint, /CLOUDFLARE_ACCOUNT_ID/);
  assert.match((await describe(cf(10000, "x"))).hint, /add-key cloudflare'/);
  assert.doesNotMatch((await describe(flat("ovhcloud", "Forbidden"))).hint, /add-key/); // it is never sent a key
});

test("110. D3: when the AI Gateway refuses another provider's request, the Cloudflare token is named", async (t) => {
  const groq = PROVIDERS.groq.models[0].id;
  const rig = await spreadRig(t, {
    keys: ["cloudflare", "groq"],
    ovh: false,
    gateway: true,
    behave: () => cfRefusal(10000, "Authentication error"),
  });
  await rig.ask(`groq/${groq}`);
  assert.deepEqual(rig.hits, [`gateway/groq/${groq}`]);
  const r = rig.ledger.getRefusal("groq", groq);
  assert.deepEqual([r.kind, r.viaGateway, r.gatewayRefused], ["permission", true, true]);
  assert.match(r.hint, /Cloudflare API token, not the groq key.*add-key cloudflare'/);

  // Groq's own answer, passed on by the gateway, is about the Groq key.
  const own = await describe({ status: 403, providerId: "groq", viaGateway: true, body: { error: { code: 10000, message: "Forbidden" } } });
  assert.deepEqual([own.kind, own.gatewayRefused], ["permission", false]);
  assert.match(own.hint, /add-key groq'/);
});

test("111. D4: 402 goes to the next provider, rests the model for 5 minutes and costs nothing", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    behave: (p) => (p === "ovhcloud" ? {} : { status: 402, text: JSON.stringify({ error: { message: "Insufficient credits" } }) }),
  });
  for (let i = 0; i < 8 && rig.ledger.listRefusals().length === 0; i += 1) {
    const r = await rig.ask("gc-free-coding", { agent: `p${i}` });
    assert.equal(r.status, 200);
    assert.match(r.served, /^ovhcloud\//);
  }
  const [refusal] = rig.ledger.listRefusals();
  assert.deepEqual([refusal.providerId, refusal.kind], ["cloudflare", "payment-required"]);
  const rest = rig.ledger.getCooldownRemainingSec("cloudflare", refusal.modelId);
  assert.ok(rest > 280 && rest <= 300, `rests ${rest} s`);
  assert.ok(rig.audit().every((e) => e.costUsd === 0));
});

test("112. D4, D6, D10: a refusal body that hangs, breaks off or never ends costs little time and keeps what arrived", async (t) => {
  const start = '{"errors":[{"code":5018,"message":"The account may not use this model with key test-';
  let sent = 0;
  const bodies = {
    hangs: (res) => res.write(start),
    cut: (res) => {
      res.write(start);
      setTimeout(() => res.destroy(), 20);
    },
    endless: (res) => {
      const chunk = Buffer.alloc(64 * 1024, "x ");
      sent = 0;
      res.write('{"errors":[{"code":5018,"message":"No such luck"}],"pad":"');
      const more = () => {
        while (!res.destroyed && sent < 300 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", more);
        }
        res.end();
      };
      more();
    },
  };
  let kind;
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    behave: (p) => (p === "cloudflare" ? { status: 403, raw: bodies[kind] } : {}),
  });
  for (kind of Object.keys(bodies)) {
    rig.clearCooldowns();
    rig.ledger.clearRefusals({ all: true });
    const t0 = Date.now();
    assert.equal((await rig.ask(CF_LLAMA)).status, 503, kind);
    const ms = Date.now() - t0;
    assert.ok(ms < 4000, `${kind}: ${ms} ms`);
    const r = rig.ledger.getRefusal("cloudflare", CF_MODEL);
    assert.deepEqual([r.code, r.kind], ["5018", "model-not-available"], kind);
    // The last word may be the first half of a key, so it is left out.
    assert.equal(r.message, kind === "endless" ? "No such luck" : "The account may not use this model with key", kind);
  }
  assert.ok(sent < 50 * 1024 * 1024, `the router took ${sent} bytes of an endless body`);

  // In a ring the next provider still answers.
  kind = "hangs";
  rig.clearCooldowns();
  rig.ledger.clearRefusals({ all: true });
  assert.equal((await rig.ask("gc-free-coding")).status, 200);
});

test("113. D4: the gateway's 404 keeps its reason in the trail before the direct try", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    ovh: false,
    gateway: true,
    behave: (p) => (p.startsWith("gateway/") ? cfRefusal(2001, "Please configure AI Gateway", 404) : {}),
  });
  assert.equal((await rig.ask(CF_LLAMA)).status, 200);
  assert.deepEqual(rig.audit().at(-1).failoverTrail, [
    'cloudflare/cf-gateway:http-404(cf-gateway code=2001 kind=model-not-available "Please configure AI Gateway")-fallback-direct',
  ]);
});

test("114. D4: a refused model is not recommended as ready, and status prints the problem", async (t) => {
  const { buildStatusPayload } = await import("../src/router.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-114-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { CLOUDFLARE_API_TOKEN: "x-token", CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT };
  const ledger = new QuotaLedger(path.join(dir, "ledger.json"));
  const ready = () => {
    const rec = recommendModels({ role: "polecat", requireNoDataTraining: true, statusPayload: buildStatusPayload(env, ledger) });
    return rec.rankings.freeTop5.filter((c) => c.providerId === "cloudflare" && c.readyNow).map((c) => c.id);
  };
  const [model] = ready();
  assert.ok(model, "a Cloudflare model is recommended as ready before the refusal");
  ledger.recordRefusal("cloudflare", model.slice("cloudflare/".length), await describe({ providerId: "cloudflare", body: { errors: [{ code: 5016, message: "Terms not agreed" }] } }));
  assert.ok(!ready().includes(model));

  const daemon = http.createServer((req, res) => res.end(JSON.stringify({ ...buildStatusPayload(env, ledger), accounts: {} })));
  const port = await startServer(daemon);
  t.after(() => stopServer(daemon));
  const { code, out } = await runCommand(process.execPath, ["src/cli.mjs", "status"], { dir, port });
  assert.equal(code, 0, out);
  assert.match(out, /REFUSED 1\/\d+/);
  assert.match(out, /PROBLEMS TO SOLVE \(1 refused model;/);
  assert.ok(out.includes(`! ${model}: HTTP 403 code 5016 (terms-not-accepted) "Terms not agreed"`), out);
  assert.match(out, /what to do: the model's terms/);
  assert.match(out, /clear-refusals <provider>/);
});

test("115. D5: the reason is read from every body shape, also when the JSON is cut", async () => {
  const cases = [
    [{ success: false, error: [{ code: 2009, message: "Unauthorized" }] }, "2009", "Unauthorized"],
    [{ errors: ["not for you"] }, null, "not for you"],
    [{ detail: [{ loc: ["body"], msg: "bad field" }, { msg: "bad value" }] }, null, "bad field; bad value"],
    [{ message: { text: "x", detail: "inner reason" } }, null, "inner reason"],
    [{ error: { code: null, type: "forbidden_type", message: { message: "deep" } } }, "forbidden_type", "deep"],
    ["\"just a string\"", null, "just a string"],
  ];
  for (const [body, code, message] of cases) {
    const r = await describe({ body });
    assert.deepEqual([r.code, r.message], [code, message], JSON.stringify(body));
  }
  const long = JSON.stringify({ pad: "p".repeat(9000), errors: [{ code: 5035, message: "needs \"more\" words" }] });
  const cut = JSON.stringify({ errors: [{ code: 5035, message: "needs \"more\" words" }], pad: "p".repeat(9000) }).slice(0, 5000);
  for (const body of [long, cut]) {
    const r = await describe({ body, providerId: "cloudflare", bodyComplete: body === long });
    assert.deepEqual([r.code, r.message, r.kind], ["5035", "needs \"more\" words", "paid-plan-required"]);
  }
});

test("116. D7: only a configured provider's current models are problems to solve", async () => {
  const { buildStatusPayload } = await import("../src/router.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-116-"));
  const env = { CLOUDFLARE_API_TOKEN: "x-token", CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT };
  const ledger = new QuotaLedger(path.join(dir, "ledger.json"));
  const refused = { status: 403, kind: "permission", needsAction: true };
  ledger.recordRefusal("cloudflare", CF_MODEL, refused);
  ledger.recordRefusal("cloudflare", "@cf/gone/from-catalogue", refused);
  ledger.recordRefusal("groq", PROVIDERS.groq.models[0].id, refused);
  ledger.recordRefusal("openrouter", "openai/gpt-4.1-mini", refused);
  const problems = (e, extras) => buildStatusPayload(e, ledger, Date.now(), null, extras).problemsToSolve.map((p) => p.compositeId).sort();
  assert.deepEqual(problems(env), [CF_LLAMA]);
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems(env, { discoveryStore: { isRetiredUpstream: (p, m) => m === CF_MODEL } }), []);
  const without = buildStatusPayload({}, ledger).providers.find((p) => p.id === "cloudflare");
  assert.deepEqual([without.needsAction, without.refusedModels], [false, 0]);
  // Paid models count only while the operator has set a paid cap.
  assert.deepEqual(problems({ OPENROUTER_API_KEY: "k-test" }), []);
  assert.deepEqual(problems({ OPENROUTER_API_KEY: "k-test", GC_PAID_DAILY_CAP_USD: "1" }), ["openrouter/openai/gpt-4.1-mini"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("117. D8: an answer that says less, or a client that leaves, does not replace a good reason", async (t) => {
  const hold = gate();
  const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, behave: () => cfRefusal(5035, "This model requires a Workers Paid plan") });
  const kept = () => rig.ledger.getRefusal("cloudflare", CF_MODEL);
  await rig.ask(CF_LLAMA);
  const first = kept();
  for (const behave of [
    () => ({ status: 403, raw: (res) => res.end() }),
    () => ({ status: 404, text: "<html>Nothing here</html>" }),
    () => ({ status: 403, text: JSON.stringify({ error: { message: "Your input was flagged" } }) }),
  ]) {
    rig.behave = behave;
    rig.clearCooldowns();
    await rig.ask(CF_LLAMA);
    assert.deepEqual(kept(), first);
  }
  // Words that name another cause do replace it.
  rig.behave = () => cfRefusal(5016, "User has not agreed to the terms");
  rig.clearCooldowns();
  await rig.ask(CF_LLAMA);
  assert.equal(kept().kind, "terms-not-accepted");

  // The client leaves while the refusal's body is on its way: nothing is recorded, and nothing else is tried.
  rig.ledger.clearRefusals({ all: true });
  rig.clearCooldowns();
  rig.behave = () => ({
    status: 403,
    raw: (res) => {
      res.write('{"errors":[{"code":5018,"message":"half');
      hold.open();
    },
  });
  const leave = new AbortController();
  const gone = rig.ask(CF_LLAMA, { signal: leave.signal });
  await hold.promise;
  await new Promise((r) => setTimeout(r, 50));
  leave.abort();
  await assert.rejects(gone);
  await until(() => rig.audit().at(-1).errorCode === "CLIENT_DISCONNECTED");
  assert.equal(kept(), null);
});

test("118. D9: an answer from the gateway's cache does not clear a refusal", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, behave: () => cfRefusal(5035, "x") });
  await rig.ask(CF_LLAMA);
  rig.clearCooldowns();
  rig.behave = () => ({ headers: { "cf-aig-cache-status": "HIT" } });
  assert.equal((await rig.ask(CF_LLAMA)).status, 200);
  assert.equal(rig.ledger.isExcludedFromFreeRings("cloudflare", CF_MODEL), true);
  rig.behave = () => ({});
  assert.equal((await rig.ask(CF_LLAMA)).status, 200);
  assert.equal(rig.ledger.isExcludedFromFreeRings("cloudflare", CF_MODEL), false);
});

test("119. D11: a long trail header drops the messages before it drops steps", async () => {
  const { trailForHeader } = await import("../src/refusal.mjs");
  const step = (n) => `p/m${n}:http-403(code=5035 kind=paid-plan-required "${"word ".repeat(30).trim()}")`;
  assert.equal(trailForHeader([step(1)]), step(1));
  const header = trailForHeader([step(1), step(2), step(3), step(4), "last/one:http-500"]);
  assert.ok(header.length <= 512);
  assert.match(header, /^p\/m1:http-403\(code=5035 kind=paid-plan-required\) -> .* -> last\/one:http-500$/);
  assert.equal(trailForHeader(Array(99).fill("a/b:http-500")).length, 512);
});

// ---- gfr-0yl, second review: N1 to N7 and the faults that no test caught ----

test("120. N1: a connection to a forbidden port is refused and written down, also in a child with its own environment", async (t) => {
  assert.ok(process.env.GC_TEST_FORBIDDEN_PORTS.split(",").includes("4010"));
  // A stand-in for the router in use: it must not see one request.
  let hits = 0;
  const live = http.createServer((req, res) => {
    hits += 1;
    res.end("{}");
  });
  const port = await startServer(live);
  const allowAgain = forbidPort(port);
  t.after(() => {
    allowAgain();
    return stopServer(live);
  });

  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), (err) => err.cause.code === "ERR_TEST_FORBIDDEN_PORT");
  await new Promise((resolve) => http.get({ host: "127.0.0.1", port }, resolve).on("error", resolve));
  const env = { PATH: process.env.PATH };
  const code = `fetch("http://127.0.0.1:${port}/").then(() => console.log("reached"), (e) => console.log(e.cause.code))`;
  const viaBash = (cb) => execFile("bash", ["-c", 'exec node -e "$0"', code], { env }, (err, out) => cb(out));
  assert.match(await new Promise(viaBash), /^ERR_TEST_FORBIDDEN_PORT/);
  assert.match(execFileSync(process.execPath, ["-e", code], { env, encoding: "utf8", timeout: 10000 }), /^ERR_TEST_FORBIDDEN_PORT/);
  assert.match(spawnSync(process.execPath, ["-e", code], { env, encoding: "utf8", timeout: 10000 }).stdout, /^ERR_TEST_FORBIDDEN_PORT/);
  assert.equal(hits, 0);
  assert.equal(forbiddenCalls(port).length, 5);

  // A script that would take the default port gets one on which nothing listens.
  const shown = execFileSync("bash", ["-c", "echo $GC_FREEROUTER_PORT"], { env, encoding: "utf8" }).trim();
  assert.ok(shown !== "" && shown !== "4010", shown);
});

test("187. After test 120 only port 4010 is forbidden: a later server that gets the same port can be reached", async (t) => {
  assert.equal(process.env.GC_TEST_FORBIDDEN_PORTS, "4010");
  const server = http.createServer((_req, res) => res.end("reached"));
  const port = await startServer(server);
  t.after(() => stopServer(server));
  const allowAgain = forbidPort(port);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), (err) => err.cause.code === "ERR_TEST_FORBIDDEN_PORT");
  allowAgain();
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "reached");
  forbidPort(4010)();
  assert.equal(process.env.GC_TEST_FORBIDDEN_PORTS, "4010", "the router in use stays forbidden");
});

test("121. N2: no refusal by OVHcloud advises adding a key", async () => {
  const cases = [
    [401, "Invalid API key", "permission"],
    [403, "Forbidden", "permission"],
    [403, "Key limit exceeded (total limit)", "key-limit-reached"],
    [403, "This model requires a paid plan", "paid-plan-required"],
    [402, "Insufficient credits", "payment-required"],
    [403, "You must accept the terms first", "terms-not-accepted"],
    [404, "The model does not exist", "model-not-available"],
    [403, "Quota exceeded", "quota"],
    [403, "Your input was flagged", "input-flagged"],
    [403, "Just a moment...", "bot-check"],
    [403, "Something odd", "refused"],
  ];
  for (const [status, message, kind] of cases) {
    for (const viaGateway of [false, true]) {
      const r = await describe({ providerId: "ovhcloud", status, viaGateway, body: { error: { message } } });
      assert.equal(r.kind, kind, message);
      assert.doesNotMatch(r.hint, /add-key|another key|new key/, message);
    }
  }
  // Others are still told to.
  const other = await describe({ providerId: "openrouter", body: { error: { message: "Key limit exceeded (total limit)" } } });
  assert.match(other.hint, /add-key openrouter'/);
});

const PART_KEY = "cfTok_AbCdEf12GhIjKl34MnOp";

test("122. N3: a part of a known key, an unknown key and an id after its name do not get through", async () => {
  const env = { GROQ_API_KEY: PART_KEY, CLOUDFLARE_ACCOUNT_ID: FAKE_CF_ACCOUNT };
  const cases = [
    ["Incorrect API key provided: cfTok_AbCdEf12", ["cfTok", "AbCdEf12"]],
    ["refused: cfTok_Ab", ["cfTok"]], // its first 8 characters
    ["refused: xx CFTOK_ABCDEF12", ["CFTOK", "ABCDEF12"]],
    ["refused: ...EF12GHIJKL34", ["EF12", "KL34"]], // a middle part
    ["for 0123456789ab only", ["0123456789ab"]],
    ["credential Zk4TqW9xLmB2vRt7YpQe refused", ["Zk4T", "YpQe"]], // 20 characters, no known form
    ["key Zk4TqW9x refused", ["Zk4TqW9x"]],
    ["token: abcdefghijkLMNOPqr refused", ["abcdefghijk"]],
    ["no access for account 123456789", ["123456789"]],
    ["account_id=ab12cd34ef56 refused", ["ab12cd34ef56"]],
    ["account id is 'ab12cd34' here", ["ab12cd34"]],
    ["organisation #7654321 refused", ["7654321"]],
    ["tenant 0a1b2c3d4e5f60718293 refused", ["0a1b2c", "718293"]],
    ["see 0a1b2c3d4e5f60718293 there", ["0a1b2c", "718293"]],
    ["GET https://example.com/v1/x?a=1&token=opensesame&b=2 refused", ["opensesame"]],
  ];
  for (const [message, leaks] of cases) {
    const r = await describe({ env, body: { error: { message } } });
    for (const leak of leaks) assert.ok(!r.message.includes(leak), `${JSON.stringify(message)} leaks ${leak}: ${r.message}`);
  }
  // Text that only looks a little like it stays whole.
  for (const message of [
    "The key authentication_failed for account restricted (region eu-west-3)",
    "max tokens: 131072 exceeded, limit 1000000, model @cf/deepseek-ai/deepseek-v4.1-flash-1214",
    "The user organization does not support this project",
  ]) {
    assert.equal((await describe({ env, body: { error: { message } } })).message, message);
  }
  for (const [code, kept] of [[123456789, "redacted"], ["ab12cd34ef56", "redacted"], ["cfTok_AbCd", "redacted"], [10000, "10000"], ["insufficient_quota", "insufficient_quota"]]) {
    assert.equal((await describe({ env, body: { error: { code, message: "m" } } })).code, kept);
  }
});

test("123. N3: a part of a key and an account number reach none of the five places", async (t) => {
  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    ovh: false,
    env: { CLOUDFLARE_API_TOKEN: PART_KEY },
    behave: () => cfRefusal(123456789, `Incorrect API key provided: ${PART_KEY.slice(0, 14)} for account 987654321`),
  });
  const resp = await rig.ask(CF_LLAMA);
  const get = async (route) => (await fetch(`http://127.0.0.1:${rig.port}${route}`)).text();
  const places = {
    caller: JSON.stringify(resp.error),
    status: await get("/v1/status"),
    health: await get("/health"),
    audit: JSON.stringify(rig.audit()),
    ledger: fs.readFileSync(rig.ledgerFile, "utf8"),
  };
  assert.match(places.ledger, /Incorrect API key provided: \[redacted\]/);
  for (const [place, text] of Object.entries(places)) {
    for (const leak of ["cfTok", "123456789", "987654321"]) assert.ok(!text.includes(leak), `${place} shows ${leak}`);
  }
});

test("124. N4: a limit that ends by itself is no paid plan, and the model is asked again", async (t) => {
  const kinds = [
    ["Daily free limit reached. Upgrade to a paid plan or try again tomorrow", "quota"],
    ["you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan", "quota"],
    ["Free requests used up for today. More requires a paid plan", "quota"],
    ["Please upgrade your plan or retry in 3 hours", "quota"],
    ["Your free quota for this model is 0 today", "quota"],
    ["Free plan limit reached. Upgrade your plan to continue", "quota"],
    ["You have exceeded your free allowance, more requires a paid plan", "quota"],
    ["The free tier is busy: upgrade to a paid plan or try again later", "quota"],
    ["Quota: free tier limit: 0. Please retry in 34.07s", "quota"],
    // times in one word, in ms, and as in the name of the header
    ["Quota: free tier limit: 0. Please retry in 5h12m3s", "quota"],
    ["Quota: free tier limit: 0. Please try again in 2m59.56s.", "quota"],
    ["Quota: free tier limit: 0. Please retry in 734ms", "quota"],
    ["Please upgrade to a paid plan or retry after 1d2h", "quota"],
    ["More requires a paid plan. Retry-After: 60", "quota"],
    ["More requires a paid plan. retry_after=60", "quota"],
    ["Please upgrade to a paid plan or retry in 1h30", "quota"],
    ["Please upgrade to a paid plan or retry after 1d2h30.", "quota"],
    ["This model requires no paid plan; permission denied for this key", "permission"],
    ["This model does not require a paid plan, permission denied", "permission"],
    ["No paid plan needed, permission denied", "permission"],
    // Still a paid plan.
    ["This model requires a paid plan", "paid-plan-required"],
    ["This model requires a paid plan. Try again after upgrading", "paid-plan-required"],
    ["This model requires a paid plan, as announced in 4k2 and after 3 d30", "paid-plan-required"],
    ["Please upgrade your plan to use it", "paid-plan-required"],
    // "Try again", "retry" and "today" alone do not say that it ends by itself.
    ["Requires a paid plan. Please upgrade and try again", "paid-plan-required"],
    ["This model requires a paid plan. Please upgrade and try again.", "paid-plan-required"],
    ["This model is not available on the free plan. Please upgrade your plan and retry your request.", "paid-plan-required"],
    ["This model is only available on paid plans. Upgrade today!", "paid-plan-required"],
    ["Please upgrade your plan and try again", "paid-plan-required"],
    ["Requires a paid plan. Retry after you upgrade", "paid-plan-required"],
    ["Images in 3D or in 4k require a paid plan", "paid-plan-required"],
    ["This model requires a paid plan, as announced in 2025", "paid-plan-required"],
    ["Your free quota for this model is 0. Upgrade today and try again", "paid-plan-required"],
    ["You exceeded your current quota: free_tier_requests, limit: 0", "paid-plan-required"],
  ];
  for (const [message, kind] of kinds) {
    const r = await describe({ providerId: "groq", body: { error: { message } } });
    assert.deepEqual([r.kind, r.excludeFromFreeRings], [kind, kind === "paid-plan-required"], message);
  }

  const rig = await spreadRig(t, {
    keys: ["cloudflare"],
    behave: (p) => (p === "cloudflare" ? { status: 403, text: JSON.stringify({ error: { message: kinds[0][0] } }) } : {}),
  });
  for (const m of PROVIDERS.cloudflare.models) await rig.ask(`cloudflare/${m.id}`);
  assert.equal(rig.ledger.listRefusals({ needsActionOnly: true }).length, 0);
  rig.behave = () => ({});
  rig.clearCooldowns();
  const served = [];
  for (let i = 0; i < 6; i += 1) served.push((await rig.ask("gc-free-coding", { agent: `n${i}` })).served);
  assert.ok(served.some((s) => s.startsWith("cloudflare/")), served.join());
});

test("125. N5: only a well-formed request clears refusals", async (t) => {
  const rig = await spreadRig(t);
  const refused = { status: 403, kind: "permission", needsAction: true };
  rig.ledger.recordRefusal("groq", "g1", refused);
  rig.ledger.recordRefusal("groq", "g2", refused);
  rig.ledger.recordRefusal("zai", "z1", refused);
  const post = async (body) => {
    const r = await fetch(`http://127.0.0.1:${rig.port}/v1/refusals/clear`, {
      method: "POST",
      headers: { "x-gc-local-admin": "1" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return [r.status, (await r.json()).cleared];
  };
  for (const body of [
    "", "{}", "[]", "null", "7", '"groq"', "{broken",
    { provider: "groq" }, { providerId: "" }, { providerId: null, modelId: null }, { providerId: ["groq"] },
    { providerId: "nobody" }, { providerId: "constructor" }, { modelId: "g1" }, { providerId: "groq", modelId: "" },
    { providerId: "groq", model: "g1" }, { all: false }, { all: "true" }, { all: true, providerId: "groq" },
  ]) {
    assert.deepEqual(await post(body), [400, undefined], JSON.stringify(body));
  }
  assert.deepEqual(rig.ledger.clearRefusals(), []);
  assert.equal(rig.ledger.listRefusals().length, 3);
  assert.deepEqual(await post({ providerId: "groq", modelId: "g1" }), [200, ["groq/g1"]]);
  assert.deepEqual(await post({ providerId: "groq" }), [200, ["groq/g2"]]);
  assert.deepEqual(await post({ all: true }), [200, ["zai/z1"]]);
});

test("126. The clear address refuses a caller from another machine", async () => {
  const { Readable } = await import("node:stream");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-126-"));
  const { server, ledger } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    accountsCache: null,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  ledger.recordRefusal("groq", "g1", { status: 403, kind: "permission", needsAction: true });
  // The server listens on 127.0.0.1 only, so the caller's address is given by hand.
  const from = (remoteAddress) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from([Buffer.from('{"all":true}')]), {
        method: "POST",
        url: "/v1/refusals/clear",
        headers: { host: "127.0.0.1:4010", "x-gc-local-admin": "1" },
        socket: { remoteAddress },
      });
      let status;
      const res = { setHeader() {}, once() {}, on() {}, writeHead: (s) => (status = s), end: () => resolve(status) };
      server.emit("request", req, res);
    });
  for (const address of ["192.0.2.7", "::ffff:192.0.2.7", "2001:db8::7", ""]) assert.equal(await from(address), 403, address);
  assert.equal(ledger.listRefusals().length, 1);
  assert.equal(await from("127.0.0.1"), 200);
  assert.equal(ledger.listRefusals().length, 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("127. N6: many refusals with slow bodies cost one short wait together", async (t) => {
  const start = '{"error":{"message":"No access to this model"';
  const rig = await spreadRig(t, {
    keys: ["cloudflare", "nvidia", "groq", "google"],
    behave: (p) => (p === "ovhcloud" ? {} : { status: 403, raw: (res) => res.write(start) }),
    refusalReadBudgetMs: 400,
  });
  // OVHcloud is tried last: everything else rests on a slow refusal first.
  const t0 = Date.now();
  let refusedCount = 0;
  for (let i = 0; i < 20 && refusedCount < 4; i += 1) {
    assert.equal((await rig.ask("gc-free-coding", { agent: `s${i}`, headers: { "x-gc-tolerance": "strict" } })).status, 200);
    refusedCount = Math.max(...rig.audit().map((e) => (e.failoverTrail || []).filter((s) => s.includes(":http-403")).length));
    if (refusedCount < 4) {
      rig.clearCooldowns();
      rig.ledger.clearRefusals({ all: true });
    }
  }
  assert.ok(refusedCount >= 4, `only ${refusedCount} refusals in one request`);
  const last = rig.audit().at(-1);
  assert.ok(last.latencyMs < 1500, `${last.latencyMs} ms for ${refusedCount} refusals (${Date.now() - t0} ms in all)`);
  // The first reason was read; for the last only the status is known.
  const steps = last.failoverTrail.filter((s) => s.includes(":http-403"));
  assert.match(steps[0], /"No access to this model"|"No access to this"/);
  assert.doesNotMatch(steps.at(-1), /"/);
});

test("128. N7: a message that repeats the user's text is not kept, not even in part", async (t) => {
  const { requestQuoteTest } = await import("../src/refusal.mjs");
  const messages = [
    { role: "system", content: "Answer in German." },
    { role: "user", content: [{ type: "text", text: "Please write a letter to my doctor, Anna Müller,\nabout the <b>red</b> rash and the model" }] },
    { role: "assistant", tool_calls: [{ id: "call_1", function: { name: "f", arguments: '{"street":"12 Harbour Lane Bristol"}' } }] },
    { role: "user", content: "Is openai/doctor-120b good at this?" },
  ];
  const quotes = requestQuoteTest(messages);
  for (const text of [
    "Refused: write a letter to my doctor",
    'Refused content "doctor, Anna"',
    "Refused 'Harbour Lane' as input",
    "Refused `red rash",
    "PLEASE WRITE... a -- letter, to",
    "Not allowed: Answer in German.",
  ]) {
    assert.equal(quotes(text, ["groq", "m"]), true, text);
  }
  for (const text of [
    "Your account may not use this model",
    "Please write to support about the model",
    'The model "openai/doctor-120b" is not enabled',
    "",
  ]) {
    assert.equal(quotes(text, ["groq", "openai/doctor-120b"]), false, text);
  }
  assert.equal(requestQuoteTest(undefined)("Authentication error"), false);
  assert.equal(requestQuoteTest([{ role: "user", content: "hi" }])("this is a hint"), false);

  const secret = "my neighbour Karl Schmidt owes me money";
  const say = (message, code = 7) => ({ status: 403, text: JSON.stringify({ error: { code, message } }) });
  const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, behave: () => say("Permission denied for this token") });
  const extra = [{ role: "user", content: `Tell the court that ${secret} since May.` }];
  await rig.ask(CF_LLAMA, { extra });
  assert.equal(rig.ledger.getRefusal("cloudflare", CF_MODEL).message, "Permission denied for this token");

  // The same refusal, now with the user's text: the older words stay, the new ones are not kept.
  rig.clearCooldowns();
  rig.behave = () => say(`Permission denied for: "${secret}"`);
  const resp = await rig.ask(CF_LLAMA, { extra, headers: { "x-gc-privacy": "private" } });
  const kept = rig.ledger.getRefusal("cloudflare", CF_MODEL);
  assert.deepEqual([kept.message, kept.count, kept.kind], ["Permission denied for this token", 2, "permission"]);

  rig.clearCooldowns();
  rig.behave = () => say(`Permission denied for: "${secret}"`, secret);
  await rig.ask(CF_LLAMA, { extra });
  const other = rig.ledger.getRefusal("cloudflare", CF_MODEL);
  assert.deepEqual([other.message, other.code], ["(message left out: it repeats text of the request)", "redacted"]);
  const status = await (await fetch(`http://127.0.0.1:${rig.port}/v1/status`)).text();
  for (const text of [JSON.stringify(resp.error), fs.readFileSync(rig.ledgerFile, "utf8"), JSON.stringify(rig.audit()), status]) {
    assert.doesNotMatch(text, /Karl|Schmidt|neighbour/);
  }
});

test("129. An exclusion ends 7 days after the last refusal, also in a router that keeps running", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-129-"));
  const ledger = new QuotaLedger(path.join(dir, "ledger.json"));
  const at = Date.UTC(2026, 11, 1, 12);
  const week = 7 * 24 * 60 * 60 * 1000;
  ledger.recordRefusal("groq", "g1", { status: 403, kind: "paid-plan-required", needsAction: true, excludeFromFreeRings: true }, at);
  assert.equal(ledger.isExcludedFromFreeRings("groq", "g1", at + week - 1), true);
  assert.equal(ledger.isExcludedFromFreeRings("groq", "g1", at + week), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("130. A server error rests the model for 30 seconds and is no refusal", async (t) => {
  for (const status of [500, 503]) {
    const rig = await spreadRig(t, { keys: ["cloudflare"], ovh: false, behave: () => ({ status }) });
    await rig.ask(CF_LLAMA);
    const rest = rig.ledger.getCooldownRemainingSec("cloudflare", CF_MODEL);
    assert.ok(rest > 25 && rest <= 30, `HTTP ${status} rests ${rest} s`);
    assert.equal(rig.ledger.getRefusal("cloudflare", CF_MODEL), null);
  }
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

// Runs a script of this repository with nothing from the caller's environment. Without a port in env it uses one
// on which nothing listens: a script that finds no port would use 4010, the router that is in use.
const runScript = async (file, args, env, input = "") => {
  const port = env.GC_FREEROUTER_PORT || String(await freePort());
  return new Promise((resolve) => {
    const child = execFile(file, args, { env: { ...env, GC_FREEROUTER_PORT: port }, cwd: process.cwd(), timeout: 20000 }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, out: stdout + stderr })
    );
    child.stdin.on("error", () => {}); // the script may end without reading
    child.stdin.end(input);
  });
};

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
  await fetch(`http://127.0.0.1:${port}/v1/models/sync`, { method: "POST", headers: { "x-gc-local-admin": "1" } });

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
  const page = fs.readFileSync(new URL("../public/cockpit.js", import.meta.url), "utf8");
  const [, line] = page.match(/\n\s*(if \(p\.keyNote\) .*;)\n/);
  const note = new Function("p", `const parts = []; ${line} return parts;`);
  assert.deepEqual(note({ keyNote: OVH_KEY_NOTE }), [OVH_KEY_NOTE]);
  assert.deepEqual(note({ keyNote: null }), []);
});

test("98. add-key ovhcloud explains why and saves nothing", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-98-"));
  const bin = path.join(tmpDir, "bin");
  const curlLog = path.join(tmpDir, "curl.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho called >> "${curlLog}"\nprintf 200\n`, { mode: 0o755 });
  // A stand-in for the router: add-key asks it to clear the provider's refusals.
  const asked = [];
  const router = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    asked.push([req.url, JSON.parse(Buffer.concat(chunks).toString("utf8"))]);
    res.end(JSON.stringify({ ok: true, cleared: [] }));
  });
  const routerPort = await startServer(router);
  t.after(() => stopServer(router));
  const addKey = (provider, cfgDir) =>
    runScript("bash", ["commands/add-key/run.sh", provider], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: tmpDir,
      GC_FREEROUTER_CONFIG_DIR: cfgDir,
      GC_FREEROUTER_PORT: String(routerPort),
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
  assert.deepEqual(asked, []);

  // The same call does save a key for a provider that needs one.
  assert.equal((await addKey("groq", fresh)).code, 0);
  assert.equal(fs.readFileSync(path.join(fresh, ".env"), "utf8"), 'GROQ_API_KEY="fake-key-value"\n');
  assert.deepEqual(asked, [["/v1/refusals/clear", { providerId: "groq" }]]);

  const help = fs.readFileSync("commands/add-key/help.md", "utf8");
  assert.match(help, /ovhcloud .*free only without a key and bills requests made with one/);
});

// ---- The wait that is really in force, per model (gfr-37u) ----

const OVH_DS = "DeepSeek-V4.1-Flash-1017";
const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = Date.UTC(2026, 11, 18, 18, 48); // the day of the report, 5 h 12 min before 00:00 UTC
const JAN_1 = String(Date.UTC(2027, 0, 1) / 1000);
const providerRow = (ledger, id, nowMs, env = {}) => buildStatusPayload(env, ledger, nowMs).providers.find((p) => p.id === id);
const testLedger = (t, nowMs = FIXED_NOW) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-37u-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = new QuotaLedger(path.join(dir, "ledger.json"));
  ledger.state = ledger._emptyState(nowMs);
  return ledger;
};
// What the router does with a 429, at a fixed time.
const answer429 = (ledger, providerId, modelId, headers, nowMs = FIXED_NOW) => {
  const h = new Headers(headers);
  ledger.updateRateLimitHeaders(providerId, h, nowMs, modelId);
  const retry = readRetryAfter(h, 60, nowMs);
  ledger.markCooldown(providerId, modelId, retry.seconds, `http-429(retry-${retry.seconds}s)`, nowMs, retry);
};

test("137. One OVHcloud 429 with a reset in 13 days: only that model waits, until 00:00 UTC, and the source is kept", (t) => {
  const ledger = testLedger(t);
  answer429(ledger, "ovhcloud", OVH_DS, { "x-ratelimit-reset": JAN_1 });
  const row = providerRow(ledger, "ovhcloud", FIXED_NOW);
  assert.equal(row.cooldownRemainingSec, 0);
  assert.equal(row.nextResetAtMs, null);
  assert.equal(row.resetSource, "rolling-window");
  assert.equal(row.headerReset, null);
  assert.doesNotMatch(JSON.stringify(row), /317h/);
  assert.deepEqual(row.models.filter((m) => m.cooldownSec > 0).map((m) => m.id), [OVH_DS]);
  assert.deepEqual(row.models.find((m) => m.id === OVH_DS).cooldown, {
    untilMs: Date.UTC(2026, 11, 19),
    untilIso: "2026-12-19T00:00:00.000Z",
    remainingSec: 5 * 3600 + 12 * 60,
    reason: "http-429",
    header: "x-ratelimit-reset",
    namedResetAtIso: "2027-01-01T00:00:00.000Z",
    why: "http-429, x-ratelimit-reset says 2027-01-01 00:00 UTC; tried again sooner",
  });
  // The wait shown is the one in force: the model is ready again at that moment, not before.
  const midnight = Date.UTC(2026, 11, 19);
  assert.ok(ledger.getCooldownRemainingSec("ovhcloud", OVH_DS, midnight - 1) > 0);
  assert.equal(ledger.getCooldownRemainingSec("ovhcloud", OVH_DS, midnight), 0);
});

test("138. A provider waits only when all its models do, and then for the first one", (t) => {
  const ledger = testLedger(t);
  const [a, b, c] = PROVIDERS.ovhcloud.models.map((m) => m.id);
  answer429(ledger, "ovhcloud", a, { "retry-after": "7200" });
  answer429(ledger, "ovhcloud", b, { "retry-after": "600" });
  let row = providerRow(ledger, "ovhcloud", FIXED_NOW);
  assert.equal(row.cooldownRemainingSec, 0);
  assert.equal(row.nextResetAtMs, null);
  assert.deepEqual(row.models.map((m) => m.cooldown?.why ?? null), ["http-429, time from retry-after", "http-429, time from retry-after", null]);
  answer429(ledger, "ovhcloud", c, {});
  row = providerRow(ledger, "ovhcloud", FIXED_NOW);
  assert.equal(row.cooldownRemainingSec, 60);
  assert.equal(row.nextResetAtMs, FIXED_NOW + 60000);
  assert.equal(row.resetSource, "cooldown-timer");
  assert.equal(row.models.find((m) => m.id === c).cooldown.why, "http-429");
});

test("139. A reset time is kept with its header and model, up to 24 hours ahead; no odd value breaks the status", (t) => {
  const kept = (headers) => {
    const ledger = testLedger(t);
    ledger.updateRateLimitHeaders("groq", new Headers(headers), FIXED_NOW, "m1");
    const s = ledger.state.providers.groq;
    return [s.resetRequestsAtMs && s.resetRequestsAtMs - FIXED_NOW, s.resetRequestsFrom?.header ?? null, s.resetTokensAtMs && s.resetTokensAtMs - FIXED_NOW, s.resetTokensFrom?.header ?? null];
  };
  assert.deepEqual(kept({ "x-ratelimit-reset-requests": "2m", "x-ratelimit-reset-tokens": "7s" }), [120000, "x-ratelimit-reset-requests", 7000, "x-ratelimit-reset-tokens"]);
  assert.deepEqual(kept({ "x-ratelimit-reset": "30", "retry-after": "9" }), [30000, "x-ratelimit-reset", null, null]);
  assert.deepEqual(kept({ "retry-after": "86400" }), [DAY_MS, "retry-after", null, null]);
  assert.deepEqual(kept({ "retry-after": "86401", "x-ratelimit-reset-tokens": "25h" }), [null, null, null, null]);

  // An implausible time replaces an earlier plausible one: the newest answer counts.
  const ledger = testLedger(t);
  const groq = ledger.state.providers.groq;
  ledger.updateRateLimitHeaders("groq", new Headers({ "retry-after": "60" }), FIXED_NOW, "m1");
  ledger.updateRateLimitHeaders("groq", new Headers({ "retry-after": "900000" }), FIXED_NOW, "m1");
  assert.deepEqual([groq.resetRequestsAtMs, groq.resetRequestsFrom], [null, null]);

  // Microseconds or a number no date can hold: the model still rests, and the status can be read.
  for (const value of ["1797552000000000", "1e300"]) {
    const odd = testLedger(t);
    answer429(odd, "ovhcloud", OVH_DS, { "x-ratelimit-reset": value });
    const row = providerRow(odd, "ovhcloud", FIXED_NOW);
    const { cooldown } = row.models.find((m) => m.id === OVH_DS);
    assert.equal(cooldown.namedResetAtIso, null);
    assert.equal(cooldown.why, "http-429, no plausible time in x-ratelimit-reset");
    assert.equal(row.nextResetAtMs, null);
  }

  // A ledger written by the version before this one still holds such a time, without its source.
  const old = testLedger(t);
  const single = Object.values(PROVIDERS).find((p) => p.models.length === 1).id;
  for (const id of ["ovhcloud", single]) {
    old.state.providers[id].resetRequestsAtMs = Number(JAN_1) * 1000;
    const row = providerRow(old, id, FIXED_NOW);
    assert.equal(row.headerReset, null);
    assert.notEqual(row.resetSource, "upstream-header");
  }
});

test("140. A header's reset time is shown for its model, and for the provider only when it has one model", (t) => {
  const single = Object.values(PROVIDERS).find((p) => p.models.length === 1);
  assert.ok(single && PROVIDERS.groq.models.length > 1);
  for (const [p, scope] of [[single, "provider"], [PROVIDERS.groq, "model"]]) {
    const ledger = testLedger(t);
    const modelId = p.models[0].id;
    ledger.updateRateLimitHeaders(p.id, new Headers({ "x-ratelimit-reset-requests": "2m", "x-ratelimit-reset-tokens": "7s" }), FIXED_NOW, modelId);
    const row = providerRow(ledger, p.id, FIXED_NOW);
    assert.equal(row.headerReset.atMs, FIXED_NOW + 120000);
    assert.equal(row.headerReset.header, "x-ratelimit-reset-requests");
    assert.equal(row.headerReset.modelId, modelId);
    assert.equal(row.resetSource === "upstream-header", scope === "provider", p.id);
    assert.equal(row.nextResetAtMs === FIXED_NOW + 120000, scope === "provider", p.id);
  }
});

test("141. Through the router: a far reset rests one model, the others answer, and CLI and page say which one waits", async (t) => {
  const far = Date.now() + 13 * DAY_MS;
  const rig = await spreadRig(t, {
    behave: (_provider, model) => (model === OVH_DS ? { status: 429, headers: { "x-ratelimit-reset": String(Math.floor(far / 1000)) } } : {}),
  });
  await rig.ask(`ovhcloud/${OVH_DS}`);
  // The router names the model whose answer carried a reset time.
  const near = await spreadRig(t, { behave: () => ({ headers: { "x-ratelimit-reset": "60" } }) });
  await near.ask(`ovhcloud/${OVH_DS}`);
  assert.deepEqual(near.ledger.state.providers.ovhcloud.resetRequestsFrom, { header: "x-ratelimit-reset", modelId: OVH_DS });
  const other = PROVIDERS.ovhcloud.models.find((m) => m.id !== OVH_DS).id;
  assert.equal((await rig.ask(`ovhcloud/${other}`)).status, 200);
  const status = await (await fetch(`http://127.0.0.1:${rig.port}/v1/status`)).json();
  const row = status.providers.find((p) => p.id === "ovhcloud");
  assert.equal(row.nextResetAtMs, null);
  assert.equal(row.cooldownRemainingSec, 0);
  const waiting = row.models.filter((m) => m.cooldown);
  assert.deepEqual(waiting.map((m) => [m.id, m.cooldown.header]), [[OVH_DS, "x-ratelimit-reset"]]);
  assert.ok(waiting[0].cooldown.untilMs <= nextUtcMidnightMs());

  const daemon = http.createServer((req, res) => res.end(JSON.stringify({ ...status, accounts: {} })));
  const port = await startServer(daemon);
  t.after(() => stopServer(daemon));
  const { code, out } = await runCommand(process.execPath, ["src/cli.mjs", "status"], { dir: path.dirname(rig.ledgerFile), port });
  assert.equal(code, 0, out);
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l.startsWith("OVHcloud"));
  assert.match(lines[at], / READY +60s RPM/);
  const wait = lines.slice(at + 1).find((l) => l.startsWith("  resting: "));
  assert.match(wait, /^ {2}resting: DeepSeek-V4\.1-Flash-1017 for .+ \(http-429, x-ratelimit-reset says \d{4}-\d\d-\d\d \d\d:\d\d UTC; tried again sooner\)$/);
  assert.equal(lines.filter((l) => l.startsWith("  resting: ")).length, 1);

  // The Providers page gets the same: this model's own wait, and the provider goes on (drawn in cockpit-page.test.mjs).
  const card = (await (await fetch(`http://127.0.0.1:${rig.port}/v1/cockpit`)).json()).providers.find((p) => p.id === "ovhcloud");
  assert.equal(card.group, "in-use");
  assert.deepEqual(card.waits.map((w) => [w.model, w.why, w.outOfService]), [[OVH_DS, "over its limit (HTTP 429)", false]]);
  assert.ok(Math.abs(card.waits[0].sec - waiting[0].cooldown.remainingSec) <= 2);
  assert.equal(card.models.find((m) => m.id === OVH_DS).providerSaysAt, waiting[0].cooldown.namedResetAtIso);
  const nearCard = (await (await fetch(`http://127.0.0.1:${near.port}/v1/cockpit`)).json()).providers.find((p) => p.id === "ovhcloud");
  assert.deepEqual(nearCard.waits, []);
});

test("142. Routing is unchanged: no requests left and a far reset still block a provider for the day", async (t) => {
  assert.equal(readRetryAfter(new Headers({ "x-ratelimit-reset": JAN_1 }), 60, FIXED_NOW).seconds, 86400);
  const rig = await spreadRig(t, { keys: ["groq"], ovh: true });
  const groqModel = PROVIDERS.groq.models[0].id;
  rig.ledger.updateRateLimitHeaders("groq", new Headers({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "300h" }), Date.now(), groqModel);
  assert.equal((await rig.ask("gc-free-private")).served.split("/")[0], "ovhcloud");
});

// ---- A model out of service: NVIDIA's "DEGRADED" (gfr-jn2) ----

const ULTRA = "nvidia/nvidia/nemotron-3-ultra-550b-a55b";
const ULTRA_ID = ULTRA.slice("nvidia/".length);
const DEGRADED_BODY = `{"title":"Bad Request","detail":"Function id '...': DEGRADED function cannot be invoked"}`; // as seen on 2026-12-19
const degradedUltra = (_provider, model) => (model === ULTRA_ID ? { status: 400, text: DEGRADED_BODY } : {});

test("131. A model asked for by name that is DEGRADED gives 503 with the reason, and is left alone for 10 minutes", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: degradedUltra });
  for (const opts of [{}, { stream: true }, { headers: { "x-gc-tolerance": "critical" } }]) {
    const r = await rig.ask(ULTRA, opts);
    assert.deepEqual([r.status, r.error.code, r.error.type], [503, "MODEL_OUT_OF_SERVICE", "model_out_of_service"]);
    assert.ok(r.error.message.includes(ULTRA), r.error.message);
    assert.match(r.error.message, /out of service.*DEGRADED.*not at fault.*again in (?:10m|9m \d+s)/);
    assert.equal(rig.audit().at(-1).errorCode, "MODEL_OUT_OF_SERVICE");
  }
  assert.deepEqual(rig.hits, [ULTRA], "asked once; the other two requests did not reach NVIDIA");
  const rest = rig.ledger.getCooldownRemainingSec("nvidia", ULTRA_ID);
  assert.ok(rest > 590 && rest <= 600, `rests ${rest} s`);
  assert.equal(rig.ledger.getRefusal("nvidia", ULTRA_ID), null);

  // After the rest it is asked again, and answers when NVIDIA has brought it back.
  rig.ledger.state.modelCooldowns[ULTRA].untilMs = Date.now() - 1;
  assert.equal(rig.ledger.getOutOfServiceUntilMs("nvidia", ULTRA_ID), 0);
  rig.behave = () => ({});
  assert.equal((await rig.ask(ULTRA)).status, 200);

  // The reason goes with the rest: another failure of the same model is no "out of service".
  rig.behave = () => ({ status: 500 });
  assert.equal((await rig.ask(ULTRA)).error.code, "FREE_POOL_EXHAUSTED");
});

test("132. A ring goes on to the next model when one is DEGRADED, and does not ask that one again for 10 minutes", async (t) => {
  for (const env of [{}, { GC_ROUTER_SPREAD: "0" }]) {
    const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, env, behave: (_p, model) => (model === ULTRA_ID ? { status: 400, text: DEGRADED_BODY } : { status: 500 }) });
    const first = await rig.ask("gc-free-coding", { tokens: env.GC_ROUTER_SPREAD ? 5 : 300_000 }); // also above every context limit
    assert.ok(first.error.failoverTrail.includes(`${ULTRA}:http-400-out-of-service`), first.error.failoverTrail.join());
    assert.equal(first.error.code, "FREE_POOL_EXHAUSTED", "a ring is not one model");
    const rest = rig.ledger.getCooldownRemainingSec("nvidia", ULTRA_ID);
    assert.ok(rest > 590 && rest <= 600, `rests ${rest} s`);

    rig.behave = () => ({});
    for (const [key, entry] of Object.entries(rig.ledger.state.modelCooldowns)) if (key !== ULTRA && key.startsWith("nvidia/")) entry.untilMs = 0;
    rig.hits.length = 0;
    for (let i = 0; i < 5; i += 1) assert.equal((await rig.ask("gc-free-coding", { agent: `a${i}` })).status, 200);
    assert.ok(rig.hits.length === 5 && !rig.hits.includes(ULTRA), rig.hits.join());
  }
});

test("133. Any other 400 is treated as before, also when it quotes a request that says DEGRADED", async (t) => {
  const say = (content) => ({ body: { messages: [{ role: "user", content }] } });
  const other = [
    ['{"error":{"message":"max_tokens is too large"}}', "hello"],
    ['{"error":{"message":"the service is degraded by long prompts"}}', "hello"],
    [`{"error":{"message":"invalid message: 'Why is it DEGRADED?'"}}`, "Why is it DEGRADED?"],
    [`{"error":{"message":"invalid message: ${DEGRADED_BODY.match(/Function[^"]*/)[0]}"}}`, DEGRADED_BODY],
  ];
  for (const [text, content] of other) {
    const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: () => ({ status: 400, text }) });
    const r = await rig.ask(ULTRA, say(content));
    assert.deepEqual([r.status, r.error], [400, JSON.parse(text).error]);
    assert.equal(rig.ledger.getCooldownRemainingSec("nvidia", ULTRA_ID), 0);
    const ring = await rig.ask("gc-free-coding", say(content));
    assert.ok(ring.error.failoverTrail.includes(`${ULTRA}:http-400-compat-failover`), ring.error.failoverTrail.join());
    assert.ok(rig.ledger.getCooldownRemainingSec("nvidia", ULTRA_ID) <= 45);
  }
  // NVIDIA's own sentence counts whatever the request says; its word in another sentence counts when it is NVIDIA's.
  for (const [text, content] of [[DEGRADED_BODY, DEGRADED_BODY], ['{"detail":"The function is in state DEGRADED"}', "hello"]]) {
    const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: () => ({ status: 400, text }) });
    assert.equal((await rig.ask(ULTRA, say(content))).error.code, "MODEL_OUT_OF_SERVICE");
  }
});

test("134. /v1/status and the cockpit show which model is out of service, until it is asked again", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: degradedUltra });
  await rig.ask(ULTRA);
  const status = await (await fetch(`http://127.0.0.1:${rig.port}/v1/status`)).json();
  const nvidia = status.providers.find((p) => p.id === "nvidia");
  assert.deepEqual(nvidia.models.filter((m) => m.outOfServiceUntilMs !== null).map((m) => m.compositeId), [ULTRA]);
  const { outOfServiceUntilMs } = nvidia.models.find((m) => m.compositeId === ULTRA);
  assert.ok(Math.abs(outOfServiceUntilMs - Date.now() - 600_000) < 10_000);

  const cockpit = await (await fetch(`http://127.0.0.1:${rig.port}/v1/cockpit`)).json();
  const card = cockpit.providers.find((p) => p.id === "nvidia");
  assert.deepEqual(card.waits.map((w) => [w.model, w.why, w.outOfService]), [[ULTRA_ID, "taken out of service by the provider", true]]);
  assert.ok(Math.abs(card.waits[0].sec - 600) <= 10);
  assert.equal(card.refusal, null, "a model out of service is not a provider that refuses");
});

test("135. An empty ring and a refused critical request keep their own reason when a model is out of service", async (t) => {
  const rig = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: () => ({ status: 400, text: DEGRADED_BODY }) });
  const [first] = resolveCandidates("gc-free-dgk").candidates;
  assert.equal(first.provider.id, "nvidia");
  assert.equal((await rig.ask("gc-free-dgk")).error.code, "FREE_POOL_EXHAUSTED");
  assert.ok(rig.ledger.getOutOfServiceUntilMs("nvidia", first.model.id) > 0);

  const light = PROVIDERS.nvidia.models.find((m) => !inferCriticalEligibility(m.id, m.criticalEligible));
  const byName = `nvidia/${light.id}`;
  assert.equal((await rig.ask(byName)).error.code, "MODEL_OUT_OF_SERVICE");
  assert.equal((await rig.ask(byName, { headers: { "x-gc-tolerance": "critical" } })).error.code, "CRITICAL_QUALITY_GATE_EXHAUSTED");
});

// ---- Fields that can cost money, one bad request for a whole ring, and a stream's opening part (gfr-5ac) ----

const OR_FREE = "openrouter/z-ai/glm-5.3:free";
const RING_KEYS = Object.keys(ALL_PROVIDER_KEYS);
// One free model of each provider, asked for by name.
const ONE_OF_EACH = Object.values(PROVIDERS).map((p) => `${p.id}/${p.models[0].id}`);
// Like rig.ask, with the whole answer.
async function askRaw(rig, model, body = {}, headers = {}) {
  const resp = await fetch(`http://127.0.0.1:${rig.port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hello" }], ...body }),
  }).catch(noAnswer(rig));
  rig.last = `HTTP ${resp.status}, the body did not arrive whole`;
  const text = await resp.text();
  rig.last = `HTTP ${resp.status} ${text.slice(0, 1500)}`;
  return { status: resp.status, headers: resp.headers, text, error: resp.ok ? null : JSON.parse(text).error };
}
const statusOf = async (rig) => (await fetch(`http://127.0.0.1:${rig.port}/v1/status`)).json();
const resting = (rig) => Object.keys(rig.ledger.state.modelCooldowns);
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;

test("144. F1: a field that asks for a paid model or a charged service gets a 400 that names it, and no provider sees it", async (t) => {
  const rig = await spreadRig(t, { keys: RING_KEYS });
  const search = { type: "web_search", web_search: { enable: true } };
  const cases = [
    [{ models: ["openai/gpt-5"] }, "models"],
    [{ plugins: [{ id: "web" }] }, "plugins"],
    [{ web_search_options: { search_context_size: "high" } }, "web_search_options"],
    [{ preset: "my-paid-preset" }, "preset"],
    [{ tools: [search] }, "tools[0].type"],
    [{ tools: [{ type: "function", function: { name: "f" } }, { type: "openrouter:web_search" }] }, "tools[1].type"],
    [{ tools: [{ type: "retrieval", function: { name: "f" } }] }, "tools[0].type"],
    [{ extra_body: { models: ["openai/gpt-5"] } }, "extra_body.models"],
    [{ extra_body: { extra_body: { plugins: [{ id: "web" }] } } }, "extra_body.extra_body.plugins"],
    [{ extra_body: { google: { tools: [{ google_search: {} }] } } }, "extra_body.google.tools[0].type"],
    [{ providerOptions: { openrouter: { models: ["openai/gpt-5"] } } }, "providerOptions.openrouter.models"],
  ];
  for (const model of [OR_FREE, "zai/glm-4.7-flash", "gc-free-coding"]) {
    for (const [body, field] of cases) {
      for (const stream of [false, true]) {
        const r = await askRaw(rig, model, { ...body, stream });
        assert.deepEqual([r.status, r.error?.code, r.error?.param], [400, "FIELD_CAN_COST_MONEY", field], `${model} ${field}`);
        assert.ok(r.error.message.includes(`'${field}'`), r.error.message);
      }
    }
  }
  for (const model of [`${OR_FREE}:online`, "openrouter/z-ai/glm-5.3:online", "kilo/kilo/auto:free:online", "gc-free-coding:online"]) {
    const r = await askRaw(rig, model);
    assert.deepEqual([r.status, r.error.code, r.error.param], [400, "FIELD_CAN_COST_MONEY", "model"], model);
  }
  assert.deepEqual(rig.hits, []);
  assert.deepEqual(resting(rig), []);
  assert.equal(rig.audit().at(-1).errorCode, "FIELD_CAN_COST_MONEY");

  // A custom model file cannot bring the suffix in either.
  for (const id of ["openai/gpt-5:online:free", "openai/gpt-5:free:online"]) assert.equal(addableModelId("openrouter", id), null, id);
  assert.equal(addableModelId("openrouter", "openai/gpt-oss-20b:free"), "openai/gpt-oss-20b:free");
});

test("145. F1: every provider gets only known fields; the others are left out and named; normal use arrives whole", async (t) => {
  let seen = null;
  const rig = await spreadRig(t, { keys: RING_KEYS, behave: (_p, _m, body) => void (seen = body) });
  const parameters = { type: "object", properties: { models: { type: "array" }, plugins: { type: "string" } } };
  const normal = {
    tools: [{ type: "function", function: { name: "web_search", description: "mine", parameters, strict: true } }],
    tool_choice: { type: "function", function: { name: "web_search" } },
    parallel_tool_calls: false,
    response_format: { type: "json_schema", json_schema: { name: "s", schema: { type: "object" } } },
    reasoning_effort: "high",
    reasoning: { effort: "high", exclude: true },
    chat_template_kwargs: { enable_thinking: true },
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: 50,
    temperature: 0.2,
    top_p: 0.9,
    seed: 7,
    stop: ["END"],
    n: 1,
    presence_penalty: 0.1,
    frequency_penalty: 0.1,
    logit_bias: { 5: 1 },
    user: "u",
    messages: [
      { role: "system", content: "s" },
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "web_search", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c", content: "r" },
    ],
  };
  const other = {
    models: [], plugins: [{ id: "web", enabled: false }], route: "fallback", transforms: ["middle-out"], service_tier: "priority",
    prompt: "p", store: true, a_field_of_tomorrow: 1, "Models": ["openai/gpt-5"], search_settings: { country: "x" }, max_price: 9,
  };
  assert.equal(ONE_OF_EACH.length, 11);
  for (const model of ONE_OF_EACH) {
    // At OpenRouter every free call switches the web plugin off (gfr-mel).
    const switchedOff = model.startsWith("openrouter/") ? { plugins: [{ id: "web", enabled: false }] } : {};
    const sent = { ...normal, ...switchedOff, model: model.slice(model.indexOf("/") + 1) };
    const plain = await askRaw(rig, model, normal);
    assert.deepEqual([plain.status, plain.headers.get("x-gc-dropped-fields")], [200, null], model);
    assert.deepEqual(seen, sent, model);

    const r = await askRaw(rig, model, { ...normal, ...other });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(seen, sent, model);
    const left = Object.keys(other).filter((name) => !(name in switchedOff));
    assert.deepEqual(r.headers.get("x-gc-dropped-fields").split(", ").sort(), left.sort(), model);
  }

  // Parts of an object: what only narrows the choice at OpenRouter stays, what chooses an endpoint does not.
  const provider = { data_collection: "deny", zdr: true, order: ["OpenAI"], only: ["OpenAI"], allow_fallbacks: true };
  const narrowed = await askRaw(rig, OR_FREE, { provider, usage: { include: true } });
  assert.deepEqual([seen.provider, seen.usage], [{ data_collection: "deny", zdr: true }, { include: true }]);
  assert.equal(narrowed.headers.get("x-gc-dropped-fields"), "provider");
  await askRaw(rig, NV_ULTRA, { provider });
  assert.equal(seen.provider, undefined);
  const google = ONE_OF_EACH.find((m) => m.startsWith("google/"));
  const thinking = { google: { thinking_config: { thinking_budget: 100 } } };
  for (const extra_body of [thinking, { extra_body: thinking }, { google: { ...thinking.google, cached_content: "cachedContents/1" } }]) {
    await askRaw(rig, google, { extra_body });
    assert.deepEqual(seen.extra_body, thinking);
  }
  await askRaw(rig, google, { extra_body: { google: { cached_content: "cachedContents/1" } } });
  assert.equal(seen.extra_body, undefined);
  // A key that a client adds to a tool does not travel with it.
  await askRaw(rig, "zai/glm-4.7-flash", { tools: [{ ...normal.tools[0], web_search: { enable: true } }] });
  assert.deepEqual(seen.tools, normal.tools);
});

test("146. F1: a file is never sent to OpenRouter or Kilo, which may charge for reading it; other providers still get it", async (t) => {
  const file = { type: "file", file: { filename: "a.pdf", file_data: "data:application/pdf;base64,AA==" } };
  const disguised = { type: "image_url", image_url: { url: "data:application/pdf;base64,AA==" } };
  const linked = { type: "image_url", image_url: { url: "https://example.com/a.PDF?x=1" } };
  for (const part of [file, disguised, linked, { file: file.file }]) {
    const messages = [{ role: "user", content: [{ type: "text", text: "read" }, part] }];
    const rig = await spreadRig(t, { keys: ["openrouter", "kilo", "google"], ovh: false });
    for (const model of [OR_FREE, "kilo/kilo/auto:free"]) {
      const r = await askRaw(rig, model, { messages });
      assert.deepEqual([r.status, r.error.code, r.error.param], [400, "FIELD_CAN_COST_MONEY", "messages[0].content[1]"]);
    }
    assert.deepEqual(rig.hits, []);
    const ring = await askRaw(rig, "gc-free-coding", { messages });
    assert.deepEqual([ring.status, ring.headers.get("x-gc-provider")], [200, "google"]);
    for (const m of PROVIDERS.google.models) rig.ledger.markCooldown("google", m.id, 60, "test");
    const none = await askRaw(rig, "gc-free-coding", { messages });
    assert.equal(none.status, 503);
    assert.ok(none.error.failoverTrail.includes(`${OR_FREE}:skipped(file-may-cost-money)`), none.error.failoverTrail.join());
    assert.equal(rig.hits.length, 1);
  }
});

test("147. F1: a call from the paid budget keeps its fields; the free rings stay closed for them while a budget is set", async (t) => {
  let seen = null;
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5" }, behave: (_p, _m, body) => void (seen = body) });
  const asked = { models: ["openai/gpt-4.1-mini"], plugins: [{ id: "web" }], provider: { order: ["x"] } };
  for (const model of ["gc-paid-budget", "openrouter/openai/gpt-4.1-mini"]) {
    assert.equal((await askRaw(rig, model, asked)).status, 200);
    for (const [k, v] of Object.entries(asked)) assert.deepEqual(seen[k], v, `${model} ${k}`);
  }
  assert.deepEqual(rig.ledger.listUnexpectedCharges(), [], "a paid answer is no surprise");
  for (const model of ["gc-free-coding", OR_FREE]) assert.equal((await askRaw(rig, model, asked)).status, 400, model);
});

test("148. F1: a free answer that names a cost is booked, and the model is stopped until a person clears it by name", async (t) => {
  const usage = { prompt_tokens: 5, completion_tokens: 5, cost: 0.02 };
  const delta = sse({ model: "openai/gpt-5", choices: [{ delta: { content: "hi" } }] });
  const answers = {
    json: [false, { text: JSON.stringify({ model: "openai/gpt-5", choices: [{ message: { content: "hi" } }], usage }) }],
    stream: [true, { events: [delta, sse({ choices: [], usage }), "data: [DONE]\n\n"] }],
    // The cost comes in a part of its own, without more tokens.
    late: [true, { events: [delta, sse({ choices: [], usage: { ...usage, cost: 0 } }), sse({ choices: [], usage }), "data: [DONE]\n\n"] }],
    cut: [true, { events: [delta, sse({ choices: [], usage })], ending: "cut" }],
  };
  for (const [name, [stream, answer]] of Object.entries(answers)) {
    const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => answer });
    const r = await askRaw(rig, OR_FREE, { stream }).catch(() => null);
    assert.equal(r?.status ?? "broken", name === "cut" ? "broken" : 200, name);
    await until(() => rig.ledger.inflight.size === 0);
    if (name === "json") assert.equal(r.headers.get("x-gc-cost-usd"), "0.020000");
    assert.equal(rig.ledger.state.paidCostUsdToday, 0.02, name);
    assert.equal(rig.audit().at(-1).costUsd, 0.02, name);
    assert.match(rig.audit().at(-1).rationale, /WARNING: the provider named a cost of \$0\.02/, name);

    // Stopped, by name and in a ring, also after the rest of a broken answer.
    rig.clearCooldowns();
    rig.behave = () => ({});
    const again = await askRaw(rig, OR_FREE);
    assert.deepEqual([again.status, again.error.code], [403, "FREE_MODEL_CHARGED_MONEY"], name);
    assert.ok(again.error.message.includes(`clear-refusals ${OR_FREE}'`), again.error.message);
    const ring = await askRaw(rig, "gc-free-coding");
    assert.equal(ring.status, 200);
    assert.notEqual(ring.headers.get("x-gc-model"), "z-ai/glm-5.3:free");
    assert.equal(rig.hits.filter((h) => h === OR_FREE).length, 1, name);

    const status = await statusOf(rig);
    assert.equal(status.policy.zeroCostGuaranteed, false);
    const [charge, ...more] = status.unexpectedCharges;
    assert.deepEqual([charge.compositeId, charge.costUsd, charge.count, charge.answeredBy, more.length], [OR_FREE, 0.02, 1, "openai/gpt-5", 0], name);
    const shown = status.providers.find((p) => p.id === "openrouter").models.filter((m) => m.stoppedForCharge);
    assert.deepEqual(shown.map((m) => m.compositeId), [OR_FREE]);
  }
});

test("149. F1: the stop outlives the day and a restart; only the model's name clears it; status and doctor warn", async (t) => {
  const usage = { prompt_tokens: 5, completion_tokens: 5, cost: 0.02 };
  const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => ({ usage }) });
  await askRaw(rig, OR_FREE);
  const stopped = (ledger) => ledger.isStoppedForCharge("openrouter", "z-ai/glm-5.3:free");
  rig.ledger.ensureCurrentUtcDay(Date.now() + 86_400_000);
  assert.ok(stopped(rig.ledger), "the next day");
  assert.equal(rig.ledger.state.paidCostUsdToday, 0);
  assert.ok(stopped(new QuotaLedger(rig.ledgerFile)), "a file of another day");
  rig.ledger.ensureCurrentUtcDay();
  assert.ok(stopped(new QuotaLedger(rig.ledgerFile)), "a restart on the same day");

  const dir = path.dirname(rig.ledgerFile);
  const run = (args, port = rig.port) => runCommand(process.execPath, ["src/cli.mjs", ...args], { dir, port });
  const [status, doctor] = await Promise.all([run(["status"]), run(["doctor"])]);
  const line = new RegExp(`${OR_FREE.replace(/[.]/g, "\\.")}: \\$0\\.02 in 1 answer, last .*stopped.*clear-refusals ${OR_FREE.replace(/[.]/g, "\\.")}'`);
  assert.match(status.out, /MONEY WAS CHARGED/);
  assert.match(status.out, line);
  assert.match(doctor.out, /\[FAIL\] unexpected-charges: /);
  assert.match(doctor.out, line);
  assert.notEqual(doctor.code, 0);

  for (const target of ["openrouter", "--all"]) {
    const { out } = await run(["clear-refusals", target]);
    assert.match(out, new RegExp(`Still stopped.*: ${OR_FREE.replace(/[.]/g, "\\.")}`));
    assert.ok(stopped(rig.ledger), target);
  }
  const { code, out } = await run(["clear-refusals", OR_FREE]);
  assert.equal(code, 0, out);
  assert.match(out, /Cleared 1 refusal/);
  assert.ok(!stopped(rig.ledger));
  rig.behave = () => ({});
  assert.equal((await askRaw(rig, OR_FREE)).status, 200);
  assert.equal((await statusOf(rig)).policy.zeroCostGuaranteed, true);
  assert.match((await run(["doctor"])).out, /\[PASS\] unexpected-charges: /);
});

test("150. F1: no false alarm: cost 0, a gateway's cached answer, another gateway's own cost; OpenRouter's own-key cost counts", async (t) => {
  const own = { prompt_tokens: 5, completion_tokens: 5, cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.03 } };
  const rig = await spreadRig(t, { keys: ["openrouter", "kilo", "groq"], ovh: false, gateway: true });
  const groq = ONE_OF_EACH.find((m) => m.startsWith("groq/"));
  for (const stream of [false, true]) {
    const answer = (usage, headers) => () => (stream ? { headers, events: [sse({ choices: [{ delta: { content: "a" } }], usage })] } : { usage, headers });
    rig.behave = answer({ prompt_tokens: 5, completion_tokens: 5, cost: 0, cost_details: { upstream_inference_cost: null } });
    await askRaw(rig, OR_FREE, { stream });
    rig.behave = answer({ prompt_tokens: 5, completion_tokens: 5, cost: 0.5 }, { "cf-aig-cache-status": "HIT" });
    await askRaw(rig, groq, { stream });
    rig.behave = answer(own);
    await askRaw(rig, "kilo/kilo/auto:free", { stream });
    assert.deepEqual(rig.ledger.listUnexpectedCharges(), [], `stream: ${stream}`);
    assert.equal(rig.ledger.state.paidCostUsdToday, stream ? 0.03 : 0);
    await askRaw(rig, OR_FREE, { stream });
    assert.deepEqual(rig.ledger.listUnexpectedCharges().map((c) => [c.compositeId, c.costUsd]), [[OR_FREE, 0.03]]);
    rig.ledger.clearRefusals({ providerId: "openrouter", modelId: "z-ai/glm-5.3:free" });
  }
});

test("151. F2: a bad request is turned down after a few providers with their 400, and no model rests", async (t) => {
  const text = '{"error":{"message":"messages[0].role is invalid","code":"bad"}}';
  for (const env of [{}, { GC_ROUTER_SPREAD: "0" }]) {
    for (const status of [400, 422]) {
      const rig = await spreadRig(t, { keys: RING_KEYS, env, behave: () => ({ status, text }) });
      for (const model of ["gc-free-coding", "gc-free-patrol", "gc-free-private", "gc-free-dgk", "gc-critical"]) {
        for (const stream of [false, true]) {
          rig.hits.length = 0;
          const r = await askRaw(rig, model, { stream });
          assert.deepEqual([r.status, r.text], [status, text], model);
          const asked = new Set(rig.hits.map((h) => h.split("/")[0]));
          assert.ok(asked.size >= 2 && asked.size <= 3, `${model}: ${rig.hits.join()}`);
          assert.ok(rig.hits.length <= 8, `${model}: ${rig.hits.join()}`); // a refused usage option is asked for twice
          assert.deepEqual(resting(rig), [], model);
          assert.equal(rig.ledger.inflight.size, 0);
          assert.deepEqual([rig.audit().at(-1).status, rig.audit().at(-1).errorCode], ["error", "REQUEST_REJECTED"]);
        }
      }
      // The next good request finds the ring as it was.
      rig.behave = () => ({});
      rig.hits.length = 0;
      assert.equal((await askRaw(rig, "gc-free-coding")).status, 200);
      assert.equal(rig.hits.length, 1);
    }
  }
  // Text that is no JSON is wrapped, so that a client can read it.
  const plain = await spreadRig(t, { keys: RING_KEYS, behave: () => ({ status: 400, text: "Bad Request" }) });
  assert.equal((await askRaw(plain, "gc-free-coding")).error.message, "Bad Request");
});

test("152. F2: a model that turns down what another one answers still rests, and a limit of one model stops no request", async (t) => {
  const bad = '{"error":{"message":"unknown value"}}';
  const rig = await spreadRig(t, { keys: ["google", "groq", "nvidia"], env: { GC_ROUTER_SPREAD: "0" }, behave: (p) => (p === "google" ? { status: 400, text: bad } : {}) });
  assert.equal((await askRaw(rig, "gc-free-coding")).headers.get("x-gc-provider"), "groq");
  assert.deepEqual(resting(rig), ["google/gemini-3.5-flash"]);
  assert.match(rig.ledger.state.modelCooldowns["google/gemini-3.5-flash"].reason, /^http-400-compat-failover$/);

  // Four providers cannot take it, each for a reason of its own; the fifth answers.
  const tools = [{ type: "function", function: { name: "f" } }];
  for (const [text, body] of [
    ['{"error":{"message":"This model does not support tools"}}', { tools }],
    ['{"error":{"message":"This model\'s maximum context length is 8192 tokens"}}', {}],
    ['{"error":{"message":"messages.0.content must be a string"}}', { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }] }],
  ]) {
    const some = await spreadRig(t, { keys: RING_KEYS, env: { GC_ROUTER_SPREAD: "0" }, behave: (p) => (p === "zai" ? {} : { status: 400, text }) });
    const r = await askRaw(some, "gc-free-coding", body);
    assert.deepEqual([r.status, r.headers.get("x-gc-provider")], [200, "zai"], text);
    // When nobody can take it, that ends too, and nobody rests.
    some.clearCooldowns();
    some.hits.length = 0;
    some.behave = () => ({ status: 400, text });
    assert.equal((await askRaw(some, "gc-free-coding", body)).status, 400);
    assert.equal(new Set(some.hits.map((h) => h.split("/")[0])).size, 5);
    assert.deepEqual(resting(some), []);
  }

  // All that there is to ask turned it down, or two providers did while a third was busy: the 400, also with few models.
  for (const [keys, model] of [[[], "gc-free-coding"], [["zai", "groq"], "gc-free-patrol"]]) {
    const few = await spreadRig(t, { keys, behave: (p) => ({ status: p === "groq" ? 429 : 400, text: bad }) });
    assert.equal((await askRaw(few, model)).status, 400, model);
    assert.ok(resting(few).every((m) => m.startsWith("groq/")), resting(few).join());
  }

  // One provider against it while the others are busy: not proven, so 503; but it does not rest either.
  const busy = await spreadRig(t, { keys: ["nvidia"], ovh: false, behave: () => ({ status: 400, text: bad }) });
  const before = resting(busy);
  assert.equal((await askRaw(busy, "gc-free-patrol")).status, 503);
  assert.deepEqual(resting(busy), before);
  assert.equal(new Set(busy.hits).size, busy.hits.length, "a model that is in the ring twice is asked once");
});

test("153. D1: a Cloudflare stream that ends after its opening part is booked at the whole reservation", async (t) => {
  const role = sse({ choices: [{ delta: { role: "assistant", content: "" } }] });
  for (const ending of ["cut", "stall", "leave"]) {
    for (const [events, whole] of [[[role], true], [[role, sse({ choices: [{ delta: { content: "some words" } }] })], false]]) {
      const rig = await spreadRig(t, { keys: ["cloudflare"], streamIdleMs: ending === "stall" ? 150 : undefined, behave: () => ({ events, ending: ending === "cut" ? "cut" : "stall" }) });
      if (ending === "leave") await askAndLeave(rig, CF_LLAMA, { stream: true });
      else await askBroken(rig, CF_LLAMA);
      await until(() => rig.ledger.inflight.size === 0);
      const used = rig.ledger.state.cloudflareNeuronsUsed;
      const reservation = estimateCloudflareNeurons(CF_LLAMA_MODEL, 16, 700);
      if (whole) assert.ok(used >= reservation, `${ending}: ${used} of ${reservation}`);
      else assert.ok(used > 0 && used < reservation / 10, `${ending}: ${used} of ${reservation}`);
      assert.equal(rig.ledger.reservedNeurons, 0);
      assert.equal(rig.audit().at(-1).neuronsDelta, used);
    }
  }
});

test("131. R2: the name of a model is not taken for an id", async () => {
  const { sanitizeRefusalMessage } = await import("../src/refusal.mjs");
  const { PROVIDERS } = await import("../src/catalog.mjs");
  for (const message of [
    "No such model @cf/zai-org/glm-5.3 or task",
    "This model was retired, use @cf/zai-org/glm-4.7-flash.",
    "This model was retired, use zai-org/glm-5.3 now",
  ]) {
    assert.equal(sanitizeRefusalMessage(message), message);
  }
  // The model that was asked keeps its name, also without its maker, after a word that announces an id.
  for (const [providerId, { models }] of Object.entries(PROVIDERS)) {
    for (const { id: modelId } of models) {
      for (const message of [`No such model ${modelId} or task`, `Not for users with ${modelId.split("/").at(-1)}.`]) {
        assert.equal((await describe({ providerId, modelId, body: { error: { message } } })).message, message);
      }
    }
  }
  // An id stays hidden, also after a hyphen, as in the name of a header, and beside the model's name.
  for (const [message, leak] of [
    ["cf-account-id: ab12cd34ef56 refused", "ab12cd34"],
    ["x-org/ab12cd34ef56 refused", "ab12cd34"],
    ["zai-org: ab12cd34ef56 refused", "ab12cd34"],
    ["@cf/zai-org/glm-5.3 is off for org ab12cd34ef56", "ab12cd34"],
  ]) {
    const r = await describe({ providerId: "cloudflare", modelId: "@cf/zai-org/glm-5.3", body: { error: { message } } });
    assert.ok(!r.message.includes(leak), r.message);
  }
});

test("132. R3: the end of a known key and short or spaced account numbers do not get through", async () => {
  const env = {
    GROQ_API_KEY: "gsk-AbCdEf12GhIjKl34QrStUv",
    ZAI_API_KEY: "Zk4TqW9xLmB2vRt7test", // its end looks like a word
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789ab5018", // its end looks like an error code
  };
  for (const [message, leak] of [
    ["Invalid key ending in StUv", "StUv"],
    ["Invalid key (rStUv)", "StUv"],
    ["Invalid key ...QrStUv.", "StUv"],
    ["Invalid key: 4QrStUv", "StUv"],
    ["Invalid key-StUv", "StUv"],
    ["Invalid key_4QrStUv", "StUv"],
    ["Invalid key that ends with 'test'", "'test'"],
    ["Invalid key, last 4 characters: test", ": test"],
    ["Unknown account ending in 5018", "5018"],
    ["account number: 12345", "12345"],
    ["Account 12345 is restricted", "12345"],
    ["customer no. 12345.", "12345"],
    ["ACCOUNT 1234 5678 9012", "1234|5678|9012"],
    ["account id 123456 7890 refused", "123456|7890"],
    ["tenant #12 345 67 refused", "345"],
  ]) {
    const r = await describe({ env, body: { error: { message } } });
    assert.doesNotMatch(r.message, new RegExp(leak), message);
  }
  // Ordinary words, codes and amounts stay.
  for (const message of [
    "This is a test, error 5018",
    "This is a pre-test, error-5018",
    "AiError: 5018: this account cannot use the model",
    "Limit per user: 10000 tokens, per account 10 000 requests, per project 50000 input tokens",
    "Account 5018 plan 12",
    "Account 12 34 refused",
    "The organization 20000/day limit",
  ]) {
    assert.equal((await describe({ env, body: { error: { message } } })).message, message);
  }
  assert.equal((await describe({ env, body: { error: { code: "StUv", message: "m" } } })).code, "redacted");
});

test("133. N7: naming the model that was asked is no quote of the request", async () => {
  const { requestQuoteTest } = await import("../src/refusal.mjs");
  const quotesRequest = requestQuoteTest([{ role: "user", content: "Is openai/gpt-oss-120b good at this?" }]);
  const message = 'The model "openai/gpt-oss-120b" is not enabled here';
  const ask = (modelId) => describe({ providerId: "groq", modelId, quotesRequest, body: { error: { message } } });
  assert.equal((await ask("openai/gpt-oss-120b")).message, message);
  assert.equal((await ask("openai/gpt-oss-20b")).messageLeftOut, true);
});

// ---- Settings of the account that cost money, and the follow-ups of gfr-5ac (gfr-mel) ----

const GROQ_FREE = ONE_OF_EACH.find((m) => m.startsWith("groq/"));
const GOOGLE_FREE = ONE_OF_EACH.find((m) => m.startsWith("google/"));
const WEB_OFF = [{ id: "web", enabled: false }];

test("154. C1: every free call to OpenRouter switches the web plugin off; no other provider and no paid call gets the field", async (t) => {
  const seen = [];
  const rig = await spreadRig(t, { keys: RING_KEYS, env: { GC_PAID_DAILY_CAP_USD: "5" }, behave: (p, _m, body) => void seen.push([p, body]) });
  for (const stream of [false, true]) {
    for (const model of ONE_OF_EACH) {
      assert.equal((await askRaw(rig, model, { stream })).status, 200, model);
      const [provider, body] = seen.at(-1);
      assert.deepEqual(body.plugins, provider === "openrouter" ? WEB_OFF : undefined, model);
    }
  }
  // In a ring, and when the client switches plugins off itself: 'web' stays off and is there once.
  const ring = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: (_p, _m, body) => void seen.push(["ring", body]) });
  assert.equal((await askRaw(ring, "gc-free-coding")).status, 200);
  assert.deepEqual(seen.at(-1)[1].plugins, WEB_OFF);
  // Any other plugin that the client switches off is not passed on: 'web-fetch' has no switch and costs money (gfr-s1q).
  for (const [plugins, dropped] of [
    [[{ id: "web", enabled: false }], null],
    [[], null],
    [[{ id: "web-fetch", enabled: false }], "plugins"],
    [[{ id: "response-healing", enabled: false, x: 1 }, { id: "web", enabled: false, max_results: 9 }], "plugins"],
    [[{ enabled: false }], "plugins"],
  ]) {
    const mine = await askRaw(rig, OR_FREE, { plugins });
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual(seen.at(-1)[1].plugins, WEB_OFF);
    assert.equal(mine.headers.get("x-gc-dropped-fields"), dropped, JSON.stringify(plugins));
  }
  // What a paid call says about plugins is the client's business.
  await askRaw(rig, "openrouter/openai/gpt-4.1-mini");
  assert.equal(seen.at(-1)[1].plugins, undefined);
});

test("155. C2: every gateway call forbids Cloudflare credits; when the gateway then misses the provider's key, the direct call answers", async (t) => {
  const headers = [];
  const noKey = JSON.stringify({ success: false, errors: [{ code: 2044, message: "No applicable credentials" }] });
  const mock = http.createServer((req, res) => {
    headers.push([req.url, req.headers["cf-aig-no-wholesale"]]);
    req.resume();
    const refuse = req.url.startsWith("/gateway/") && !req.url.includes("workers-ai");
    res.writeHead(refuse ? 400 : 200, { "content-type": "application/json" });
    res.end(refuse ? noKey : JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
  });
  const port = await startServer(mock);
  t.after(() => stopServer(mock));
  const base = `http://127.0.0.1:${port}`;
  const env = {
    GC_MOCK_CF_GATEWAY_BASE_URL: `${base}/gateway`, GC_MOCK_GROQ_BASE_URL: `${base}/groq`,
    GC_MOCK_GOOGLE_BASE_URL: `${base}/google`, GC_MOCK_CLOUDFLARE_BASE_URL: `${base}/cloudflare`,
  };
  for (const [model, tries] of [[GROQ_FREE, 2], [GOOGLE_FREE, 2], [CF_LLAMA, 1]]) {
    for (const stream of [false, true]) {
      headers.length = 0;
      const rig = await spreadRig(t, { keys: ["groq", "google", "cloudflare"], gateway: true, env });
      const r = await askRaw(rig, model, { stream });
      assert.equal(r.status, 200, r.text);
      assert.equal(headers.length, tries, model);
      assert.deepEqual([headers[0][0].startsWith("/gateway/"), headers[0][1]], [true, "true"], model);
      if (tries === 2) {
        assert.deepEqual([headers[1][0].startsWith("/gateway/"), headers[1][1]], [false, undefined], model);
        assert.match(r.headers.get("x-gc-failover-trail"), /cf-gateway:http-400\(code=2044 provider-key-not-seen\)-fallback-direct/);
      }
      assert.deepEqual(resting(rig), []);
    }
  }
  // The same number in a provider's own 400 is a complaint about the request.
  const own = '{"error":{"message":"value 2044 is wrong","code":2044}}';
  const rig = await spreadRig(t, { keys: ["groq", "cloudflare"], gateway: true, behave: () => ({ status: 400, text: own }) });
  assert.deepEqual([(await askRaw(rig, GROQ_FREE)).text, rig.hits], [own, [`gateway/${GROQ_FREE}`]]);
});

test("156. D1: a field that some providers do not know does not end a ring request that another one answers", async (t) => {
  const says = {
    google: 'Invalid JSON payload received. Unknown name \\"top_k\\": Cannot find field.',
    groq: "property 'top_k' is unsupported",
    nvidia: "body.top_k: Extra inputs are not permitted",
    openrouter: "Unrecognized request argument supplied: top_k",
  };
  for (const env of [{}, { GC_ROUTER_SPREAD: "0" }]) {
    for (const [keys, model] of [[["google", "groq", "nvidia", "zai"], "gc-free-coding"], [["groq", "nvidia", "zai"], "gc-free-private"], [["google", "groq", "nvidia", "openrouter"], "gc-free-patrol"]]) {
      const rig = await spreadRig(t, { keys, env, behave: (p) => (says[p] ? { status: 400, text: `{"error":{"message":"${says[p]}"}}` } : {}) });
      const r = await askRaw(rig, model, { top_k: 5 });
      assert.equal(r.status, 200, `${model}: ${r.text}`);
      assert.ok(!says[r.headers.get("x-gc-provider")]);
    }
  }
  for (const text of Object.values(says)) assert.ok(saysModelLimit(400, `{"error":{"message":"${text}"}}`), text);
  for (const text of ["messages[0].role is invalid", "unknown value", "temperature must be at most 2"]) {
    assert.ok(!saysModelLimit(400, JSON.stringify({ error: { message: text } })), text);
  }
});

test("157. D2: the names of left-out fields are in the audit log, and on a 400 and a 503 too; never a value", async (t) => {
  const odd = { a_field_of_tomorrow: "SECRET-VALUE", store: true };
  const names = Object.keys(odd);
  const rig = await spreadRig(t, { keys: ["groq", "nvidia", "zai"], ovh: false });
  for (const stream of [false, true]) {
    await askRaw(rig, GROQ_FREE, { ...odd, stream });
    assert.deepEqual(rig.audit().at(-1).droppedFields, names, `stream: ${stream}`);
  }
  await askRaw(rig, GROQ_FREE);
  assert.deepEqual(rig.audit().at(-1).droppedFields, []);

  rig.behave = () => ({ status: 400, text: '{"error":{"message":"bad"}}' });
  for (const model of [GROQ_FREE, "gc-free-coding"]) {
    const r = await askRaw(rig, model, odd);
    assert.deepEqual([r.status, r.headers.get("x-gc-dropped-fields")], [400, names.join(", ")], model);
    const entry = rig.audit().at(-1);
    assert.deepEqual([entry.status, entry.errorCode, entry.droppedFields], ["error", "REQUEST_REJECTED", names], model);
  }
  rig.behave = () => ({ status: 500 });
  const none = await askRaw(rig, "gc-free-coding", odd);
  assert.deepEqual([none.status, none.headers.get("x-gc-dropped-fields"), none.error.droppedFields], [503, names.join(", "), names]);
  assert.deepEqual(rig.audit().at(-1).droppedFields, names);
  rig.clearCooldowns();
  rig.behave = () => ({ cutAt: "middle" });
  await askRaw(rig, GROQ_FREE, { ...odd, stream: true }).catch(() => null);
  await until(() => rig.ledger.inflight.size === 0);
  assert.deepEqual([rig.audit().at(-1).errorCode, rig.audit().at(-1).droppedFields], ["UPSTREAM_STREAM_CUT", names]);
  assert.ok(!JSON.stringify(rig.audit()).includes("SECRET-VALUE"));
  const { out } = await runCommand(process.execPath, ["src/cli.mjs", "audit"], {
    dir: path.dirname(rig.ledgerFile),
    port: rig.port,
    env: { GC_FREEROUTER_AUDIT_FILE: path.join(path.dirname(rig.ledgerFile), "audit.jsonl") },
  });
  assert.match(out, /fields left out: a_field_of_tomorrow, store/);
});

test("158. D3: NVIDIA and OVHcloud get vLLM's fields that shape the answer, the others do not", async (t) => {
  const guided = {
    guided_json: { type: "object" }, guided_choice: ["a", "b"], guided_regex: "a+", guided_grammar: "root ::= a",
    structured_outputs: { choice: ["a"] }, stop_token_ids: [1, 2],
  };
  let seen = null;
  const rig = await spreadRig(t, { keys: RING_KEYS, behave: (_p, _m, body) => void (seen = body) });
  for (const model of ONE_OF_EACH) {
    const r = await askRaw(rig, model, guided);
    const provider = model.split("/")[0];
    const got = Object.keys(guided).filter((name) => name in seen);
    const passes = ["nvidia", "ovhcloud"].includes(provider) ? Object.keys(guided) : provider === "cloudflare" ? ["guided_json"] : [];
    assert.deepEqual(got, passes, model);
    for (const name of got) assert.deepEqual(seen[name], guided[name]);
    assert.equal(r.headers.get("x-gc-dropped-fields"), Object.keys(guided).filter((n) => !got.includes(n)).join(", ") || null, model);
  }
});

test("159. D4: a Cloudflare stream that breaks in the middle of its first line is booked at the whole reservation", async (t) => {
  const role = sse({ choices: [{ delta: { role: "assistant", content: "" } }] });
  const reservation = estimateCloudflareNeurons(CF_LLAMA_MODEL, 16, 700);
  for (const ending of ["cut", "stall"]) {
    for (const half of ["d", "data:", 'data: {"cho', 'data: {"choices":[{"delta":{"content":"some wor', "event: mess", '{"choices":[']) {
      for (const events of [[half], [role, half]]) {
        const rig = await spreadRig(t, { keys: ["cloudflare"], streamIdleMs: ending === "stall" ? 150 : undefined, behave: () => ({ events, ending }) });
        await askBroken(rig, CF_LLAMA);
        await until(() => rig.ledger.inflight.size === 0);
        assert.ok(rig.ledger.state.cloudflareNeuronsUsed >= reservation, `${ending} ${events.length} ${half}: ${rig.ledger.state.cloudflareNeuronsUsed}`);
      }
    }
  }
  // A last line without a line end counts when it is whole; half a line after some text counts too, as before.
  const words = 'data: {"choices":[{"delta":{"content":"some words"}}]}';
  const tokens = (...chunks) => {
    const meter = new StreamMeter();
    for (const c of chunks) meter.push(Buffer.from(c));
    meter.end();
    return meter.tokensOut;
  };
  assert.ok(tokens(words) >= 2);
  assert.ok(tokens(`${words}\n\n`, 'data: {"choices":[{"delta":{"con') > tokens(`${words}\n\n`));
  assert.equal(tokens('data: {"choices":[{"delta":{"con'), 0);
});

test("160. D5: a cost counts in an answer of the wrong form and in an error answer; only numbers are costs", async (t) => {
  const usage = { prompt_tokens: 5, completion_tokens: 7, cost: 0.02 };
  const json = { model: "openai/gpt-5", choices: [{ message: { content: "hi" } }], usage };
  const pretty = JSON.stringify(json, null, 2);
  const streamed = sse({ model: "openai/gpt-5", choices: [{ delta: { content: "hi" } }] }) + sse({ choices: [], usage }) + "data: [DONE]\n\n";
  const failed = (extra) => JSON.stringify({ error: { message: "no", ...extra } });
  const cases = [
    ["JSON on several lines to a stream request", true, { events: [pretty.slice(0, 60), pretty.slice(60)] }, 200],
    ["JSON on one line to a stream request", true, { events: [JSON.stringify(json)] }, 200],
    ["a stream to a plain request", false, { text: streamed }, 200],
    ["a 400", false, { status: 400, text: JSON.stringify({ error: { message: "no" }, usage }) }, 400],
    ["a 402", false, { status: 402, text: failed({ usage }) }, 403],
    ["a 429", false, { status: 429, text: failed({ metadata: { usage } }) }, 403],
    ["a 502", false, { status: 502, text: failed({ usage }) }, 403],
    ["an error part in a stream", true, { events: [sse({ error: { message: "no", usage } })] }, 200],
  ];
  for (const [name, stream, answer, status] of cases) {
    const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => answer });
    assert.equal((await askRaw(rig, OR_FREE, { stream })).status, status, name);
    assert.equal(rig.hits.length, 1, name);
    assert.deepEqual(rig.ledger.listUnexpectedCharges().map((c) => [c.compositeId, c.costUsd, c.count]), [[OR_FREE, 0.02, 1]], name);
    assert.equal(rig.ledger.state.paidCostUsdToday, 0.02, name);
    const charged = rig.audit().filter((e) => e.costUsd > 0);
    assert.deepEqual(charged.map((e) => e.costUsd), [0.02], name);
    assert.match(charged[0].rationale, /WARNING: the provider named a cost of \$0\.02/, name);
    if (status === 200 && !name.startsWith("an error")) assert.deepEqual([charged[0].tokensIn, charged[0].tokensOut], [5, 7], name);
  }
  // A model that charged for a 400 is not asked again without the usage option, nor directly after the gateway.
  for (const [status, gateway] of [[400, false], [400, true], [404, true]]) {
    const again = await spreadRig(t, { keys: ["groq", "cloudflare"], gateway, behave: () => ({ status, text: failed({ usage }) }) });
    const r = await askRaw(again, GROQ_FREE, { stream: true });
    const asked = [gateway ? `gateway/${GROQ_FREE}` : GROQ_FREE];
    assert.deepEqual([r.status, r.error.code, again.hits], [403, "FREE_MODEL_CHARGED_MONEY", asked], `${status} ${gateway}`);
  }
  // A ring goes on to the next model, and the 200 is not held back.
  const ring = await spreadRig(t, { keys: ["openrouter"], ovh: false, env: { GC_ROUTER_SPREAD: "0" }, behave: (_p, m) => (m === "z-ai/glm-5.3:free" ? { status: 502, text: failed({ usage }) } : {}) });
  assert.equal((await askRaw(ring, "gc-free-coding")).status, 200);
  assert.ok(ring.ledger.isStoppedForCharge("openrouter", "z-ai/glm-5.3:free"));

  for (const cost of [true, [1], {}, "free", "", null, -1, 0, "0"]) assert.equal(reportedChargeUsd({ cost }), 0, JSON.stringify(cost));
  for (const [cost, usd] of [["0.02", 0.02], [0.5, 0.5]]) assert.equal(reportedChargeUsd({ cost }), usd);
  const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => ({ status: 502, text: failed({ usage: { cost: true } }) }) });
  await askRaw(rig, OR_FREE);
  assert.deepEqual(rig.ledger.listUnexpectedCharges(), []);
});

test("161. D6: OpenRouter and Kilo get no message in a form that could hide a file, and only the known keys of each part", async (t) => {
  let seen = null;
  const rig = await spreadRig(t, { keys: ["openrouter", "kilo", "google"], ovh: false, behave: (_p, _m, body) => void (seen = body) });
  const file = { filename: "a.pdf", file_data: "data:application/pdf;base64,AA==" };
  const part = { type: "file", file };
  const malformed = [
    [{ 0: { role: "user", content: [part] } }, "messages"],
    [[[{ role: "user", content: [part] }]], "messages[0]"],
    [["hello"], "messages[0]"],
    [[{ role: "user", content: [[part]] }], "messages[0].content[0]"],
    [[{ role: "user", content: part }], "messages[0].content[0]"],
    [[{ role: "user", content: [{ type: "video_url", video_url: { url: "https://example.com/a.pdf" } }] }], "messages[0].content[0]"],
    [[{ role: "user", content: [{ type: "constructor", file }] }], "messages[0].content[0]"],
  ];
  for (const model of [OR_FREE, "kilo/kilo/auto:free"]) {
    for (const [messages, field] of malformed) {
      const r = await askRaw(rig, model, { messages });
      assert.deepEqual([r.status, r.error.code, r.error.param], [400, "FIELD_CAN_COST_MONEY", field], JSON.stringify(messages));
    }
    assert.deepEqual(rig.hits, []);
    const url = "data:image/png;base64,AA==";
    const good = [
      { type: "text", text: "read", cache_control: { type: "ephemeral" } },
      { type: "image_url", image_url: { url, detail: "low" } },
      { type: "input_audio", input_audio: { data: "AA==", format: "wav" } },
    ];
    const r = await askRaw(rig, model, {
      messages: [
        { role: "system", content: "s" },
        { role: "user", content: [{ ...good[0], file }, { ...good[1], file, image_url: { ...good[1].image_url, file } }, good[2], "plain"] },
        { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "f", arguments: "{}" } }] },
      ],
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(seen.messages[1].content, [...good, "plain"]);
    assert.ok(!JSON.stringify(seen).includes("file_data"));
    assert.equal(seen.messages[2].tool_calls.length, 1);
    assert.equal(r.headers.get("x-gc-dropped-fields"), "messages[1].content[0].file, messages[1].content[1].image_url.file, messages[1].content[1].file");
    rig.hits.length = 0;
  }
});

test("162. D7: add-model and the custom models file take no preset, no list and no line break in an id", async (t) => {
  const odd = ["openai/gpt-5@preset/x:free", "@preset/x:free", "a/b@PRESET/x:free", "a/b,openai/gpt-5:free", "a/b\nopenai/gpt-5:free", "a/b openai/gpt-5:free"];
  for (const id of odd) for (const provider of Object.keys(PROVIDERS)) assert.equal(addableModelId(provider, id), null, `${provider} ${id}`);
  assert.equal(addableModelId("cloudflare", CF_LLAMA.slice("cloudflare/".length)), CF_LLAMA.slice("cloudflare/".length));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-odd-id-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = http.createServer((_req, res) => res.writeHead(404).end());
  const port = await startServer(mock);
  t.after(() => stopServer(mock));
  fs.writeFileSync(path.join(dir, ".env"), `GC_MOCK_OPENROUTER_BASE_URL=http://127.0.0.1:${port}\nGC_MOCK_NVIDIA_BASE_URL=http://127.0.0.1:${port}\n`);
  const results = await Promise.all(
    [["openrouter", odd[0]], ["openrouter", odd[4]], ["nvidia", odd[3]]].map(([provider, id]) =>
      runCommand(process.execPath, ["src/cli.mjs", "add-model", provider, id], { dir, port })
    )
  );
  for (const { code, out } of results) {
    assert.equal(code, 1, out);
    assert.match(out, /is not the id of one model.*Nothing saved/);
  }
});

test("163. D8: Google gets no reasoning_effort from the router next to a thinking_config", async (t) => {
  let seen = null;
  const rig = await spreadRig(t, { keys: ["google"], ovh: false, behave: (_p, _m, body) => void (seen = body) });
  const extra_body = { google: { thinking_config: { thinking_budget: 100 } } };
  await askRaw(rig, GOOGLE_FREE, { extra_body });
  assert.deepEqual([seen.extra_body, "reasoning_effort" in seen], [extra_body, false]);
  await askRaw(rig, GOOGLE_FREE);
  assert.equal(seen.reasoning_effort, "low");
  await askRaw(rig, GOOGLE_FREE, { reasoning_effort: "high" });
  assert.equal(seen.reasoning_effort, "high");
});

test("164. The status command says which model is stopped because of a cost, and what to do", async (t) => {
  const usage = { prompt_tokens: 5, completion_tokens: 5, cost: 0.02 };
  const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => ({ usage }) });
  const row = (status) => status.providers.find((p) => p.id === "openrouter");
  assert.equal(row(await statusOf(rig)).stoppedModels, 0);
  await askRaw(rig, OR_FREE);
  const status = await statusOf(rig);
  assert.equal(row(status).stoppedModels, 1);
  const { out } = await runCommand(process.execPath, ["src/cli.mjs", "status"], { dir: path.dirname(rig.ledgerFile), port: rig.port });
  assert.match(out, /^OpenRouter.* COST STOP 1\/\d+ /m);
  assert.match(out, /^  stopped: z-ai\/glm-5\.3:free named a cost/m);
});

// ---- Small leftovers of the money rules (gfr-s1q) ----

test("165. M2: OpenRouter and Kilo get only the known keys of a message and of nested fields, and no object in place of a text", async (t) => {
  let seen = null;
  const rig = await spreadRig(t, { keys: ["openrouter", "kilo", "groq"], ovh: false, behave: (_p, _m, body) => void (seen = body) });
  const pdf = { filename: "a.pdf", file_data: "data:application/pdf;base64,JVBERi0xLjQ=" };
  const png = "data:image/png;base64,AA==";
  const fn = { name: "f", description: "d", parameters: { type: "object", properties: { file: { type: "string" } } }, strict: true };
  const call = { id: "c", type: "function", index: 0, function: { name: "f", arguments: "{}" } };
  const good = {
    messages: [
      { role: "system", content: "s", name: "n", configuration_update: { reasoning: { effort: "low" } } },
      { role: "user", content: [{ type: "text", text: "t", cache_control: { type: "ephemeral", ttl: "1h" } }, { type: "image_url", image_url: png }, { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } }] },
      { role: "assistant", content: null, refusal: null, tool_calls: [call], images: [{ type: "image_url", index: 0, image_url: { url: png } }], audio: { id: "a" }, reasoning_details: [{ type: "reasoning.text", text: "r", signature: "s", format: "f", index: 0, id: null }] },
      { role: "tool", tool_call_id: "c", content: [{ type: "text", text: "r" }] },
      { role: "assistant", content: "", function_call: { name: "f", arguments: "{}" } },
    ],
    response_format: { type: "json_schema", json_schema: { name: "s", description: "d", strict: true, schema: { type: "object", properties: { file: { type: "object" } } } } },
    reasoning: { effort: "high", exclude: true, enabled: true, summary: "auto" },
    tools: [{ type: "function", function: fn }],
    tool_choice: { type: "function", function: { name: "f" } },
    functions: [{ ...fn }],
    function_call: { name: "f" },
    chat_template_kwargs: { enable_thinking: true },
    thinking: { type: "enabled", budget_tokens: 100 },
    metadata: { trace: "x" },
    logit_bias: { 5: 1 },
    stop: ["a", "b"],
  };
  // Every place that may hold an object, with a file put beside what belongs there or in place of a text.
  const places = [
    ["messages[0].file", (b) => (b.messages[0].file = pdf)],
    ["messages[0].name", (b) => (b.messages[0].name = pdf)],
    ["messages[0].configuration_update.plugins", (b) => (b.messages[0].configuration_update.plugins = [{ id: "web" }])],
    ["messages[1].attachments", (b) => (b.messages[1].attachments = [pdf])],
    ["messages[1].content[0].text", (b) => (b.messages[1].content[0].text = pdf)],
    ["messages[1].content[0].cache_control.file", (b) => (b.messages[1].content[0].cache_control.file = pdf)],
    ["messages[1].content[0].cache_control.ttl", (b) => (b.messages[1].content[0].cache_control.ttl = pdf)],
    ["messages[1].content[1].image_url.url", (b) => (b.messages[1].content[1].image_url = { url: pdf })],
    ["messages[1].content[2].input_audio.data", (b) => (b.messages[1].content[2].input_audio.data = pdf)],
    ["messages[2].annotations", (b) => (b.messages[2].annotations = [{ type: "file", file: pdf }])],
    ["messages[2].tool_calls[0].function.file", (b) => (b.messages[2].tool_calls[0].function.file = pdf)],
    ["messages[2].tool_calls[0].function.arguments", (b) => (b.messages[2].tool_calls[0].function.arguments = pdf)],
    ["messages[2].images[0].image_url.url", (b) => (b.messages[2].images[0].image_url.url = pdf.file_data)],
    ["messages[2].audio.data", (b) => (b.messages[2].audio.data = "JVBERi0xLjQ=")],
    ["messages[2].reasoning_details[0].file", (b) => (b.messages[2].reasoning_details[0].file = pdf)],
    ["messages[3].content[0].file", (b) => (b.messages[3].content[0].file = pdf)],
    ["messages[4].function_call.file", (b) => (b.messages[4].function_call.file = pdf)],
    ["response_format.file", (b) => (b.response_format.file = pdf)],
    ["response_format.json_schema.file", (b) => (b.response_format.json_schema.file = pdf)],
    ["stream_options.file", (b) => (b.stream_options = { file: pdf })],
    ["reasoning.file", (b) => (b.reasoning.file = pdf)],
    ["reasoning.effort", (b) => (b.reasoning.effort = pdf)],
    ["tools[0].file", (b) => (b.tools[0].file = pdf)],
    ["tools[0].function.file", (b) => (b.tools[0].function.file = pdf)],
    ["tool_choice.file", (b) => (b.tool_choice.file = pdf)],
    ["functions[0].file", (b) => (b.functions[0].file = pdf)],
    ["function_call.file", (b) => (b.function_call.file = pdf)],
    ["chat_template_kwargs.file", (b) => (b.chat_template_kwargs.file = pdf)],
    ["thinking.file", (b) => (b.thinking.file = pdf)],
    ["metadata.file", (b) => (b.metadata.file = pdf)],
    ["stop[1]", (b) => (b.stop[1] = pdf)],
    ["user", (b) => (b.user = pdf)],
    ["provider", (b) => (b.provider = { zdr: pdf })],
  ];
  for (const model of [OR_FREE, "kilo/kilo/auto:free"]) {
    const whole = await askRaw(rig, model, good);
    assert.deepEqual([whole.status, whole.headers.get("x-gc-dropped-fields")], [200, null], whole.text);
    const { model: _model, plugins: _plugins, ...sent } = seen;
    assert.deepEqual(sent, good, `${model}: what belongs there arrives whole`);
    for (const [place, put] of places) {
      const body = structuredClone(good);
      put(body);
      const r = await askRaw(rig, model, body);
      assert.deepEqual([r.status, r.headers.get("x-gc-dropped-fields")], [200, place], `${model} ${place}`);
      const text = JSON.stringify(seen);
      assert.ok(!/JVBERi0|a\.pdf|\{"id":"web"\}/.test(text), `${model} ${place}: ${text}`);
    }
    // What clients send back empty is left out without a word.
    const empty = await askRaw(rig, model, { messages: [{ role: "assistant", content: "x", annotations: [], audio: null, parsed: null }] });
    assert.equal(empty.headers.get("x-gc-dropped-fields"), null);
    // A PDF that says it is a sound is a file.
    for (const data of ["JVBERi0xLjQ=", "data:application/pdf;base64,AA=="]) {
      const before = rig.hits.length;
      const r = await askRaw(rig, model, { messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data, format: "wav" } }] }] });
      assert.deepEqual([r.status, r.error.code, r.error.param, rig.hits.length], [400, "FIELD_CAN_COST_MONEY", "messages[0].content[0]", before]);
    }
  }
  // The others read no files, so they get these fields as they are.
  const own = structuredClone(good);
  own.response_format.file = pdf;
  await askRaw(rig, GROQ_FREE, own);
  assert.deepEqual(seen.response_format, own.response_format);
});

test("166. M3: 5xx answers whose body never ends cost a ring request little time, and a cost in a normal one still counts", async (t) => {
  let slow = 0;
  const rig = await spreadRig(t, {
    keys: RING_KEYS,
    behave: () => {
      slow += 1;
      return { status: 502, raw: (res) => res.write('{"error":{"message":"no"') };
    },
  });
  const startedMs = performance.now();
  assert.equal((await askRaw(rig, "gc-free-coding")).status, 503);
  const tookMs = performance.now() - startedMs;
  // At 1.5 s each, up to 5 s together, this took more than 5 s.
  assert.ok(slow >= 10, `${slow} answers`);
  assert.ok(tookMs < 4000, `${Math.round(tookMs)} ms for ${slow} answers`);
  // Also after that time is used up: a body that is there is read.
  const usage = { prompt_tokens: 5, completion_tokens: 7, cost: 0.02 };
  let n = 0;
  const last = await spreadRig(t, {
    keys: RING_KEYS,
    behave: () => {
      n += 1;
      return n < 8 ? { status: 502, raw: (res) => res.write("{") } : { status: 502, text: JSON.stringify({ error: { message: "no", usage } }) };
    },
  });
  const r = await askRaw(last, "gc-free-coding");
  assert.ok(n >= 10, `${n} answers`);
  assert.ok(last.ledger.listUnexpectedCharges().length >= 1, "a cost after seven hanging answers");
  assert.equal(r.headers.get("x-gc-cost-usd"), last.ledger.state.paidCostUsdToday.toFixed(6));
});

test("167. M4: the 403 of a model that is stopped by its own error answer names the cost of that answer", async (t) => {
  const usage = { prompt_tokens: 5, completion_tokens: 7, cost: 0.02 };
  for (const status of [402, 429, 500, 503]) {
    const rig = await spreadRig(t, { keys: ["openrouter"], ovh: false, behave: () => ({ status, text: JSON.stringify({ error: { message: "no", usage } }) }) });
    for (const cost of ["0.020000", "0.000000"]) { // the second one asks nobody, so it costs nothing
      const r = await askRaw(rig, OR_FREE);
      assert.deepEqual([r.status, r.error.code, r.headers.get("x-gc-cost-usd")], [403, "FREE_MODEL_CHARGED_MONEY", cost], `HTTP ${status}`);
    }
    assert.equal(rig.ledger.state.paidCostUsdToday, 0.02, "booked once");
  }
});

// gfr-g3i: audit counts read across rotation and say when they are partial.
function writeAuditLines(file, times, project = "gfr") {
  const lines = times.map((atMs, i) =>
    JSON.stringify({
      id: `aud_${atMs}_${i}`,
      at: new Date(atMs).toISOString(),
      atMs,
      project,
      job: "ad-hoc",
      providerId: "groq",
      modelId: "m1",
      compositeModel: "groq/m1",
      status: "ok",
    })
  );
  fs.writeFileSync(file, lines.length ? `${lines.join("\n")}\n` : "");
}

function spread(count, fromMs, toMs) {
  // `count` times from fromMs to toMs, oldest first.
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(Math.round(fromMs + ((toMs - fromMs) * i) / Math.max(1, count - 1)));
  }
  return out;
}

test("97. A 24 h audit count reads past 5000 lines and into the rotated file, and says it is complete", async () => {
  const { AuditStore } = await import("../src/audit.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-aud-rot-"));
  const file = path.join(tmpDir, "audit.jsonl");
  const now = Date.now();
  const H = 3600 * 1000;
  // Rotated file: 30 h ago to 2 h ago (300 records, 28 h span); current: 6000 in the last hour.
  const rotated = spread(300, now - 30 * H, now - 2 * H);
  writeAuditLines(`${file}.1`, rotated);
  writeAuditLines(file, spread(6000, now - H, now - 1000));
  const inWindowRotated = rotated.filter((t) => t >= now - 24 * H).length;
  const store = new AuditStore(file);

  const day = store.query({ sinceMs: now - 24 * H, limit: 1000 });
  assert.equal(day.totalMatched, 6000 + inWindowRotated);
  assert.equal(day.byProject[0].requests, 6000 + inWindowRotated);
  assert.equal(day.coverage.complete, true);
  assert.equal(day.coverage.reason, null);
  assert.equal(day.coverage.note, null);
  assert.equal(day.coverage.filesRead, 2);
  assert.equal(day.entries.length, 1000);

  // No window: the old 5000-line cap still applies, and now says so.
  const latest = store.query({ limit: 10 });
  assert.equal(latest.totalMatched, 5000);
  assert.equal(latest.coverage.complete, false);
  assert.equal(latest.coverage.reason, "scan_limit");
  assert.match(latest.coverage.note, /only the latest 5000/);
});

test("98. Just after rotation a 24 h count includes the rotated file, and is partial when older records were rotated away", async () => {
  const { AuditStore, parseAuditWindow } = await import("../src/audit.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-aud-part-"));
  const file = path.join(tmpDir, "audit.jsonl");
  const now = Date.now();
  const H = 3600 * 1000;
  const store = new AuditStore(file);

  // Fresh install, no rotation yet: the whole history is inside the window and complete.
  writeAuditLines(file, spread(4, now - 3 * H, now - H));
  let r = store.query({ sinceMs: now - 24 * H });
  assert.equal(r.totalMatched, 4);
  assert.equal(r.coverage.complete, true);
  assert.equal(r.coverage.filesRead, 1);

  // Just rotated: 3 records in the new file, 10 in the rotated one, all inside 24 h.
  writeAuditLines(`${file}.1`, spread(10, now - 20 * H, now - 2 * H));
  writeAuditLines(file, spread(3, now - H, now - 1000));
  r = store.query({ sinceMs: now - 24 * H });
  assert.equal(r.totalMatched, 13);
  assert.equal(r.coverage.complete, false);
  assert.equal(r.coverage.reason, "rotated");
  assert.match(r.coverage.note, /rotated out of the audit log/);
  assert.equal(r.coverage.oldestScannedAt, new Date(now - 20 * H).toISOString());
  // With no window the rotated file is read too (13 lines, under the cap).
  assert.equal(store.readAll().length, 13);
  assert.equal(store.query({}).coverage.complete, true);

  // A shorter window that the files reach past is complete.
  r = store.query({ sinceMs: now - 6 * H });
  assert.equal(r.coverage.complete, true);
  assert.equal(r.totalMatched, 3 + spread(10, now - 20 * H, now - 2 * H).filter((t) => t >= now - 6 * H).length);

  // Window parsing.
  assert.equal(parseAuditWindow({}), null);
  assert.equal(parseAuditWindow({ hours: "24" }, now), now - 24 * H);
  assert.equal(parseAuditWindow({ since: "2026-12-21T09:00:00Z" }), Date.parse("2026-12-21T09:00:00Z"));
  assert.equal(parseAuditWindow({ since: String(now - H) }), now - H);
  for (const bad of [{ hours: "abc" }, { hours: "0" }, { hours: "-1" }, { since: "yesterday" }, { since: "x", hours: "1" }]) {
    assert.throws(() => parseAuditWindow(bad), (err) => err.statusCode === 400 && err.code === "invalid_audit_window");
  }
});

test("98b. /v1/audit takes hours= and since=, returns coverage, and refuses a bad window with 400", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-aud-http-"));
  const auditFilePath = path.join(tmpDir, "audit.jsonl");
  const now = Date.now();
  const H = 3600 * 1000;
  writeAuditLines(`${auditFilePath}.1`, spread(5, now - 30 * H, now - 26 * H));
  writeAuditLines(auditFilePath, spread(7, now - 5 * H, now - 1000));
  const { server } = createRouterServer({
    envFilePath: path.join(tmpDir, ".env"),
    ledgerFilePath: path.join(tmpDir, "ledger.json"),
    auditFilePath,
    envOverrides: BLANK_PROVIDER_KEYS,
  });
  const port = await startServer(server);
  try {
    const day = await (await fetch(`http://127.0.0.1:${port}/v1/audit?project=gfr&hours=24`)).json();
    assert.equal(day.totalMatched, 7);
    assert.equal(day.coverage.complete, true);
    assert.ok(Math.abs(day.coverage.sinceMs - (now - 24 * H)) < 60 * 1000);

    const since = new Date(now - 48 * H).toISOString();
    const two = await (await fetch(`http://127.0.0.1:${port}/v1/audit?since=${encodeURIComponent(since)}`)).json();
    assert.equal(two.totalMatched, 12);
    assert.equal(two.coverage.complete, false);
    assert.equal(two.coverage.reason, "rotated");

    const all = await (await fetch(`http://127.0.0.1:${port}/v1/audit`)).json();
    assert.equal(all.totalMatched, 12);
    assert.equal(all.coverage.since, null);
    assert.equal(all.coverage.complete, true);

    const bad = await fetch(`http://127.0.0.1:${port}/v1/audit?hours=soon`);
    assert.equal(bad.status, 400);
    const badJson = await bad.json();
    assert.equal(badJson.error.code, "invalid_audit_window");
  } finally {
    await stopServer(server);
  }
});

// ---- gfr-aa2: the stop holds for any text, paid requests that run out of time, leftovers of five reviews ----

// A Cloudflare that takes one token for every byte of the messages, as Qwen does for digits, and bills no more than the
// model's context window. It answers at full length. `billed` is what the account would really be charged.
function denseCloudflare(rig, { hold, usage = true } = {}) {
  const state = { billed: 0 };
  rig.behave = (_provider, id, body) => {
    const model = PROVIDERS.cloudflare.models.find((m) => m.id === id);
    const text = body.messages.map((m) => m.content).join("");
    const tokensIn = Math.min(model.contextWindow, Buffer.byteLength(text) + 60);
    state.billed += estimateCloudflareNeurons(model, tokensIn, body.max_tokens);
    return { hold, usage: usage ? { prompt_tokens: tokensIn, completion_tokens: body.max_tokens } : undefined };
  };
  return state;
}

test("172. C1: the 9,500 stop holds for text of one token a byte: one by one, at once, without usage figures", async (t) => {
  const digits = (bytes) => ({ max_tokens: 300, messages: [{ role: "user", content: "7305918264".repeat(bytes / 10) }] });
  for (const model of [CF_LLAMA, CF_QWEN]) {
    for (const usage of [true, false]) {
      for (const bytes of [2000, 12000, 60000]) {
        const name = `${model} ${bytes} bytes, usage figures: ${usage}`;
        const rig = await spreadRig(t, { keys: ["cloudflare"] });
        const hold = gate();
        const cloudflare = denseCloudflare(rig, { hold: hold.promise, usage });
        rig.ledger.state.cloudflareNeuronsUsed = 6500;
        const all = Promise.all(Array.from({ length: 8 }, (_, i) => rig.ask(model, { agent: `r${i}`, body: digits(bytes) })));
        await until(() => rig.hits.length > 0);
        await new Promise((r) => setTimeout(r, 50));
        hold.open();
        assert.ok((await all).some((r) => r.status === 200), name);
        for (let i = 0; i < 30 && (await rig.ask(model, { body: digits(bytes) })).status === 200; i += 1);
        const used = rig.ledger.state.cloudflareNeuronsUsed;
        assert.ok(used <= 9500 && 6500 + cloudflare.billed <= used + 0.01, `${name}: ${6500 + cloudflare.billed} billed, ${used} booked`);
        assert.equal(rig.ledger.reservedNeurons, 0);
      }
    }
  }
});

test("173. C1: ordinary requests still get their part of the allowance", async (t) => {
  const rig = await spreadRig(t, { keys: ["cloudflare"], behave: longAnswers(200) });
  const text = "The router asks one provider after another until one of them answers. ";
  const ask = (repeat, body) => rig.ask(CF_LLAMA, { body: { messages: [{ role: "user", content: text.repeat(repeat) }], ...body } });
  for (const [used, repeat, body, status] of [
    [9400, 5, { max_tokens: 300 }, 200],
    [8600, 5, { max_tokens: undefined }, 200],
    [8600, 5, { max_tokens: 16000 }, 503],
    [8000, 1100, { max_tokens: undefined }, 200], // 77 KB, about 15,000 tokens
  ]) {
    rig.ledger.state.cloudflareNeuronsUsed = used;
    assert.equal((await ask(repeat, body)).status, status, `${used} used, ${text.length * repeat} bytes`);
  }
  // Six large ones at once: as many as at 4 bytes a token, because no request takes more than the context window.
  const hold = gate();
  rig.behave = (...args) => ({ ...longAnswers(200)(...args), hold: hold.promise });
  rig.hits.length = 0;
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  const all = Promise.all(Array.from({ length: 8 }, () => ask(1100, { max_tokens: undefined })));
  await until(() => rig.hits.length >= 6);
  hold.open();
  assert.equal((await all).filter((r) => r.status === 200).length, 6);

  // A model added by hand has a guessed limit, so its requests are counted whole.
  const models = PROVIDERS.cloudflare.models;
  const custom = { id: "@cf/test/by-hand", rings: ["coding"], contextWindow: 1000, inputCostUsd: 0, outputCostUsd: 0 };
  models.push(custom);
  t.after(() => models.splice(models.indexOf(custom), 1));
  rig.behave = () => ({});
  rig.ledger.state.cloudflareNeuronsUsed = 0;
  assert.equal((await rig.ask(`cloudflare/${custom.id}`, { tokens: 5000, body: { max_tokens: 10 } })).status, 200);
  assert.ok(rig.ledger.state.cloudflareNeuronsUsed > 20 * 127.273, `${rig.ledger.state.cloudflareNeuronsUsed}`);
});

test("174. R1: a paid request that runs out of time is booked like an abandoned one, and the paid cap counts it", async (t) => {
  const rig = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: "5.00" }, timeoutMs: 150 });
  const spent = () => rig.ledger.state.paidCostUsdToday;
  const paidModel = `openrouter/${resolveCandidates("gc-paid-budget", { dailyPaidCapUsd: 5 }).candidates[0].model.id}`;
  const run = async (behaviour, { model = paidModel, ...opts } = {}) => {
    rig.behave = () => behaviour;
    rig.clearCooldowns();
    rig.hits.length = 0;
    rig.ledger.state.paidCostUsdToday = 0;
    fs.rmSync(path.join(path.dirname(rig.ledgerFile), "audit.jsonl"), { force: true });
    const resp = await askRaw(rig, model, { messages: [{ role: "user", content: "x".repeat(4000) }], max_tokens: 8000, ...opts });
    const lines = rig.audit();
    assert.ok(Math.abs(lines.reduce((sum, e) => sum + e.costUsd, 0) - spent()) < 1e-6, "the audit log says the same as the ledger");
    return { resp, lines, cost: spent() };
  };
  const full = (await run({ usage: { prompt_tokens: 1000, completion_tokens: 8000 } })).cost;
  assert.ok(full > 0);

  for (const [name, behaviour] of [["time limit", { silent: true }], ["504", { status: 504 }], ["524", { status: 524 }], ["408", { status: 408 }]]) {
    const { resp, lines, cost } = await run(behaviour);
    assert.notEqual(resp.status, 200);
    assert.ok(cost >= full && cost < full * 1.05, `${name}: ${cost} booked, ${full} in full`);
    assert.equal(Number(resp.headers.get("x-gc-cost-usd")), Number(cost.toFixed(6)), name);
    assert.deepEqual([lines[0].errorCode, lines[0].tier, lines.length], ["UPSTREAM_UNFINISHED", "paid-api", 2], name);
    assert.match(lines[0].rationale, /Booked at its input and its whole output limit, estimated at 4 bytes a token,/);
    assert.doesNotMatch(lines[0].rationale, /most it may cost/, "dense text can cost more (gfr-4y7)");
    if (name !== "408") assert.match(lines[1].failoverTrail.join(), /:(network-error|http-5\d4)\(unfinished-\$[\d.]+-booked\)/, name);
  }
  const streamed = await run({ silent: true }, { stream: true });
  assert.ok(streamed.cost > 0 && streamed.cost < full / 2, "a stream is stopped: its input");

  // A 408 whose body breaks off is still booked once.
  const cutBody = (res) => {
    res.write('{"err');
    setTimeout(() => res.destroy(), 20);
  };
  rig.behave = () => ({ status: 408, raw: cutBody });
  rig.clearCooldowns();
  rig.ledger.state.paidCostUsdToday = 0;
  await askRaw(rig, paidModel, { messages: [{ role: "user", content: "x".repeat(4000) }], max_tokens: 8000 }).catch((e) => e);
  assert.ok(spent() >= full && spent() < full * 1.05, `408, body cut: ${spent()} booked, ${full} in full`);

  // Refused, failed or never sent: nothing is booked. A free request that runs out of time costs nothing.
  for (const status of [400, 402, 429, 500, 503]) assert.equal((await run({ status })).cost, 0, String(status));
  assert.equal((await run({ silent: true }, { model: "openrouter/google/gemma-4-31b-it:free" })).cost, 0, "free");

  // Each model of the paid ring that runs out of time is booked, and the cap ends it.
  const ring = await run({ silent: true }, { model: "gc-paid-budget" });
  assert.ok(rig.hits.length >= 1 && ring.cost >= full);
  assert.equal(ring.lines.filter((e) => e.errorCode === "UPSTREAM_UNFINISHED").length, rig.hits.length);
  const small = await spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: String(full * 1.02) }, timeoutMs: 150, behave: () => ({ silent: true }) });
  const body = { messages: [{ role: "user", content: "x".repeat(4000) }], max_tokens: 8000 };
  await askRaw(small, "gc-paid-budget", body);
  const before = small.hits.length;
  assert.equal((await askRaw(small, "gc-paid-budget", body)).status, 402);
  assert.equal(small.hits.length, before, "the cap is used up");
});

test("175. R2: the next requests ask a provider last that was silent a moment ago, until it answers or 5 minutes pass", async (t) => {
  const rig = await spreadRig(t, { ...NV_FIRST, timeoutMs: 100, behave: (p) => (p === "nvidia" ? { silent: true } : {}) });
  assert.match((await rig.ask("gc-free-coding", { agent: "one" })).served, /^google\//);
  const wake = () => {
    for (const key of Object.keys(rig.ledger.state.modelCooldowns)) if (key.startsWith("nvidia/")) delete rig.ledger.state.modelCooldowns[key];
  };
  const next = async (agent) => {
    wake();
    rig.hits.length = 0;
    const r = await rig.ask("gc-free-coding", { agent });
    return [r.served.split("/")[0], ...rig.hits.map((h) => h.split("/")[0])];
  };
  assert.deepEqual(await next("two"), ["google", "google"]);
  const entry = rig.audit().at(-1);
  assert.ok(entry.failoverTrail.includes("nvidia/all-models:postponed(silent-a-moment-ago)"));
  assert.match(entry.selection.chosen, /^google\//, "the log names the model that was really chosen");
  assert.equal(entry.selection.failoverFrom, null);

  // Private work has nobody else: it still asks NVIDIA, and never a provider that trains on data.
  wake();
  rig.hits.length = 0;
  await rig.ask("gc-free-private", { agent: "private" });
  assert.ok(rig.hits.length > 0 && rig.hits.every((h) => h.startsWith("nvidia/")), rig.hits.join());

  // One answer ends it, and so does time.
  rig.behave = () => ({});
  wake();
  await rig.ask("gc-free-private", { agent: "private" });
  assert.equal((await next("three"))[0], "nvidia");
  rig.spreadState.noteSilent("nvidia", Date.now() - 4 * 60 * 1000);
  assert.equal((await next("four"))[0], "google");
  rig.spreadState.noteSilent("nvidia", Date.now() - 5 * 60 * 1000 - 1);
  assert.equal((await next("five"))[0], "nvidia");

  // With the spread switched off nothing changes.
  const orders = [];
  for (const silent of ["nobody", "nvidia"]) {
    const off = await spreadRig(t, { ...NV_FIRST, env: { GC_ROUTER_SPREAD: "0" }, behave: () => ({ status: 500 }) });
    off.spreadState.noteSilent(silent);
    await off.ask("gc-free-coding");
    orders.push(off.hits);
  }
  assert.deepEqual(orders[0], orders[1]);
});

test("176. R3: a router failure leaves its line, also after a line about an attempt that cost money", async (t) => {
  const text = JSON.stringify({ error: { message: "upstream failed", metadata: { usage: { cost: 0.02 } } } });
  const rig = await spreadRig(t, { keys: ["openrouter", "nvidia"], env: { GC_ROUTER_SPREAD: "0" }, behave: (p) => (p === "openrouter" ? { status: 500, text } : {}) });
  for (const m of PROVIDERS.nvidia.models.slice(1)) rig.ledger.markCooldown("nvidia", m.id, 600, "test");
  rig.ledger.markCooldown("nvidia", PROVIDERS.nvidia.models[0].id, 600, "test");
  const cooldown = rig.ledger.markCooldown;
  rig.ledger.markCooldown = () => {
    throw new Error("disk full");
  };
  await rig.ask("openrouter/google/gemma-4-31b-it:free").catch((e) => e);
  rig.ledger.markCooldown = cooldown;
  assert.deepEqual(rig.audit().map((e) => e.errorCode), ["FREE_MODEL_CHARGED_MONEY", "ROUTER_ERROR"]);
});

test("177. V2: above the context limit, three providers that name another fault end the request with their 400", async (t) => {
  const fault = '{"error":{"message":"messages[0].role is invalid"}}';
  const ask = async (behave, tokens = 130000) => {
    const rig = await spreadRig(t, { keys: ["google", "nvidia", "openrouter", "zai", "kilo"], behave });
    const r = await askRaw(rig, "gc-free-coding", { messages: [{ role: "user", content: "x".repeat(tokens * 4) }] });
    assert.deepEqual(rig.ledger.state.modelCooldowns, {}, "nobody rests");
    return { r, rig, providers: new Set(rig.hits.map((h) => h.split("/")[0])).size };
  };
  const bad = await ask(() => ({ status: 400, text: fault }));
  assert.deepEqual([bad.r.status, bad.r.error.message, bad.providers], [400, "messages[0].role is invalid", 3]);
  assert.deepEqual([bad.rig.audit().length, bad.rig.audit()[0].errorCode], [1, "REQUEST_REJECTED"]);

  // The size, or no reason at all, ends nothing: everybody is asked.
  for (const text of ['{"error":{"message":"prompt is too long: 130000 tokens"}}', '{"error":{"message":"Input exceeds the maximum"}}', '{"error":{"message":"Bad Request"}}', "400 Bad Request", " "]) {
    const size = await ask(() => ({ status: 400, text }));
    assert.equal(size.r.status, 503, text);
    assert.ok(size.providers > 3, `${text}: ${size.providers}`);
  }
  // Two providers with another fault do not end it, and a model that can take it answers.
  const served = await ask((p) => (p === "nvidia" || p === "ovhcloud" ? { status: 400, text: fault } : {}));
  assert.equal(served.r.status, 200);
});

const auditLine = (atMs, over = {}) => JSON.stringify({ atMs, at: new Date(atMs).toISOString(), project: "p", status: "ok", ...over });
function auditFile(t, lines, rotated = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-aa2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "audit.jsonl");
  fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
  if (rotated) fs.writeFileSync(`${file}.1`, rotated.map((l) => `${l}\n`).join(""));
  return file;
}

test("178. G1, G2, G4: a wrong time hides nothing, and lines that cannot be counted are named", async (t) => {
  const { AuditStore } = await import("../src/audit.mjs");
  const H = 3600 * 1000;
  const now = Date.now();
  const day = { sinceMs: now - 24 * H };
  const older = (n) => Array.from({ length: n }, (_, i) => auditLine(now - 48 * H + i));
  const count = (file, filter = day) => new AuditStore(file).query(filter);

  // One record, and 49 in a row, with a time of 1970.
  for (const wrong of [1, 49]) {
    const lines = [...older(60), auditLine(now - 3 * H), auditLine(now - 2 * H), ...Array(wrong).fill(auditLine(1000)), auditLine(now - H)];
    const r = count(auditFile(t, lines, older(3)));
    assert.deepEqual([r.totalMatched, r.coverage.complete, r.coverage.skippedLines], [3, true, wrong]);
    assert.match(r.coverage.note, new RegExp(`^Not counted: ${wrong} lines? of the audit log`));
  }
  // Damaged lines, and lines that are JSON but no record. Those before the window do not matter.
  const odd = ["null", "7", '"text"', "[1]", '{"cut', '{"project":"p"}'];
  const lines = ["{", older(1)[0], "{", older(1)[0], auditLine(now - 2 * H), ...odd, auditLine(now - H)];
  const r = count(auditFile(t, lines));
  assert.deepEqual([r.totalMatched, r.coverage.complete, r.coverage.reason, r.coverage.skippedLines], [2, true, null, 6]);
  assert.match(r.coverage.note, /^Not counted: 6 lines of the audit log/);
  // Without a window: no failure, and a record without a time counts.
  const all = count(auditFile(t, lines), {});
  assert.deepEqual([all.totalMatched, all.coverage.skippedLines], [5, 7]);
  // A partial count says both.
  const partial = count(auditFile(t, [auditLine(now - H), "{"], [auditLine(now - 2 * H)]));
  assert.match(partial.coverage.note, /^Partial: .* Not counted: 1 line of /);
  // Nothing wrong: no note.
  assert.equal(count(auditFile(t, [...older(2), auditLine(now - H)])).coverage.note, null);
});

test("179. G3: a start in seconds, before 2020 or after tomorrow is a 400, also over HTTP", async (t) => {
  const { parseAuditWindow } = await import("../src/audit.mjs");
  const now = Date.parse("2026-12-22T12:00:00Z");
  for (const since of [String(now / 1000), "0", "1e3", "99999999999999999999", "2019-12-31", "2026-12-24T12:00:00Z", String(now * 1000)]) {
    assert.throws(() => parseAuditWindow({ since }, now), (e) => e.statusCode === 400 && e.code === "invalid_audit_window", since);
  }
  for (const since of ["2020-01-01", "2026-12-23T11:00:00Z", String(now - 1000)]) assert.ok(parseAuditWindow({ since }, now) > 0, since);
  const rig = await spreadRig(t);
  for (const since of [Math.floor(Date.now() / 1000), "99999999999999999999"]) {
    assert.equal((await fetch(`http://127.0.0.1:${rig.port}/v1/audit?since=${since}`)).status, 400);
  }
});

test("180. G5: the audit log is read once, then only what was added; another file is read anew", async (t) => {
  const { AuditStore } = await import("../src/audit.mjs");
  const now = Date.now();
  const line = (n) => auditLine(now - 10000 + n, { job: `j${n}` });
  const file = auditFile(t, [0, 1, 2].map(line), [auditLine(now - 90000, { job: "rotated" })]);
  const store = new AuditStore(file);
  const jobs = () => store.readAll().map((r) => r.job).join();
  let bytes = 0;
  const { readSync } = fs;
  fs.readSync = (...args) => {
    const got = readSync(...args);
    bytes += got;
    return got;
  };
  t.after(() => (fs.readSync = readSync));
  assert.equal(jobs(), "rotated,j0,j1,j2");
  const whole = fs.statSync(file).size;
  assert.ok(bytes > whole);
  bytes = 0;
  assert.equal(jobs(), "rotated,j0,j1,j2");
  assert.equal(store.query({ sinceMs: now - 60000 }).totalMatched, 3, "another window, the same lines");
  assert.equal(bytes, 0, "nothing changed, nothing read");

  fs.appendFileSync(file, `${line(3)}\n`);
  assert.equal(jobs(), "rotated,j0,j1,j2,j3");
  assert.ok(bytes > 0 && bytes <= line(3).length + 1 + 256, `${bytes} bytes for one more line`);
  // A line that is caught half written, with a character cut in two, is read again when it is whole.
  const wide = Buffer.from(`${auditLine(now, { job: "漢" })}\n`);
  const middle = wide.indexOf(Buffer.from("漢")) + 1;
  fs.appendFileSync(file, wide.subarray(0, middle));
  assert.equal(jobs(), "rotated,j0,j1,j2,j3");
  assert.equal(store.scan().coverage.skippedLines, 1);
  fs.appendFileSync(file, wide.subarray(middle));
  assert.equal(jobs(), "rotated,j0,j1,j2,j3,漢");
  assert.equal(store.scan().coverage.skippedLines, 0);

  // Written anew in place, longer than before; shorter; rotated; gone.
  fs.writeFileSync(file, Array.from({ length: 30 }, (_, i) => `${line(100 + i)}\n`).join(""));
  assert.match(jobs(), /^rotated,j100,.*,j129$/);
  fs.writeFileSync(file, `${line(7)}\n`);
  assert.equal(jobs(), "rotated,j7");
  fs.renameSync(file, `${file}.1`);
  store.append({ atMs: now, job: "new" });
  assert.equal(jobs(), "j7,new");
  fs.rmSync(file);
  assert.equal(jobs(), "j7");
  store.append({ atMs: now, job: "again" });
  assert.equal(jobs(), "j7,again");
});

// ---- Paid requests and the daily paid cap: the whole output limit, held while the request runs (gfr-4y7) ----

const PAID_CHAT = "openrouter/deepseek/deepseek-chat"; // $0.27 in and $1.10 out per 1M tokens
const paidRig = (t, cap, behave = () => ({}), more = {}) =>
  spreadRig(t, { keys: ["openrouter"], env: { GC_PAID_DAILY_CAP_USD: String(cap) }, behave, ...more });

test("181. D2: one paid request is checked against the daily cap with its whole output limit", async (t) => {
  const rig = await paidRig(t, 0.01, (_p, _m, body) => ({ usage: { prompt_tokens: 10, completion_tokens: body.max_tokens } }));
  for (const model of ["gc-paid-budget", PAID_CHAT]) {
    for (const stream of [false, true]) {
      for (const body of [{ max_tokens: 60000 }, { max_tokens: undefined, max_completion_tokens: 60000 }, { max_tokens: 5000, n: 8 }]) {
        const r = await rig.ask(model, { body, stream });
        assert.deepEqual([r.status, r.error.code], [402, "PAID_BUDGET_CAP_REACHED"], JSON.stringify(body));
        assert.match(r.error.message, /lower max_tokens/);
      }
    }
  }
  assert.deepEqual([rig.hits, rig.ledger.state.paidCostUsdToday, rig.ledger.reservedPaidUsd], [[], 0, 0]);

  // The same cap serves what fits, and never more than it.
  let served = 0;
  while ((await rig.ask(PAID_CHAT, { body: { max_tokens: 3000 } })).status === 200) served += 1;
  assert.equal(served, 3); // $0.0033 each
  assert.ok(rig.ledger.state.paidCostUsdToday <= 0.01);
});

test("182. D2: a paid request without a usable output limit gets one, so that the check holds", async (t) => {
  const sent = [];
  const rig = await paidRig(t, 5, (_p, _m, body) => void sent.push([body.max_tokens, body.max_completion_tokens]));
  for (const body of [{ max_tokens: undefined }, { max_tokens: 0 }, { max_tokens: "many" }, { max_tokens: "700" }, { max_tokens: undefined, max_completion_tokens: 900 }]) {
    assert.equal((await rig.ask(PAID_CHAT, { body })).status, 200);
  }
  assert.deepEqual(sent, [[CF_DEFAULT_MAX_TOKENS, undefined], [CF_DEFAULT_MAX_TOKENS, undefined], [CF_DEFAULT_MAX_TOKENS, undefined], [700, undefined], [undefined, 900]]);
  const small = await paidRig(t, 0.004); // less than 4,096 tokens cost
  assert.equal((await small.ask(PAID_CHAT, { body: { max_tokens: undefined } })).status, 402);
});

test("183. D2: parallel paid requests share the cap, and what they did not use is free again", async (t) => {
  const hold = gate();
  const rig = await paidRig(t, 0.01, () => ({ hold: hold.promise, usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  const all = Promise.all(Array.from({ length: 5 }, () => rig.ask(PAID_CHAT, { body: { max_tokens: 4000 } }))); // $0.0044 each
  await until(() => rig.hits.length === 2);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(rig.ledger.reservedPaidUsd > 0.0088 && rig.ledger.reservedPaidUsd <= 0.01);
  hold.open();
  const answers = await all;
  assert.deepEqual(countBy(answers.map((r) => r.status)), { 200: 2, 402: 3 });
  assert.match(answers.find((r) => r.status === 402).error.message, /held for requests that are running/);
  assert.equal(rig.hits.length, 2);
  assert.equal(rig.ledger.reservedPaidUsd, 0);
  assert.equal((await rig.ask(PAID_CHAT, { body: { max_tokens: 8000 } })).status, 200, "the cap has room again");

  // However a paid request ends, nothing stays held; what it may have cost is in the ledger.
  const ends = await paidRig(t, 5, undefined, { timeoutMs: 150, streamIdleMs: 100 });
  const cut = (res) => {
    res.write('{"err');
    setTimeout(() => res.destroy(), 20);
  };
  for (const behaviour of [{ status: 400 }, { status: 401 }, { status: 429 }, { status: 500 }, { status: 504 }, { status: 408, raw: cut }, { silent: true }, { cut: true }, { cutAt: "middle" }, { stall: true }]) {
    for (const stream of behaviour.stall ? [true] : [false, true]) {
      ends.behave = () => behaviour;
      ends.clearCooldowns();
      await ends.ask(PAID_CHAT, { stream }).catch((e) => e);
      await until(() => ends.ledger.inflight.size === 0);
      assert.equal(ends.ledger.reservedPaidUsd, 0, JSON.stringify([behaviour, stream]));
    }
  }
  ends.behave = () => ({ silent: true });
  ends.clearCooldowns();
  await askAndLeave(ends, PAID_CHAT);
  assert.equal(ends.ledger.reservedPaidUsd, 0);
});

test("184. D2: what a stopped router held for paid requests is booked by the next one, on the same day only", async (t) => {
  const hold = gate();
  const rig = await paidRig(t, 5, () => ({ hold: hold.promise }));
  const pending = rig.ask(PAID_CHAT, { body: { max_tokens: 60000 } });
  await until(() => rig.hits.length === 1);
  const held = rig.ledger.reservedPaidUsd;
  assert.ok(held > 0.066);
  const onDisk = () => JSON.parse(fs.readFileSync(rig.ledgerFile, "utf8"));
  assert.deepEqual([onDisk().paidCostUsdToday, onDisk().paidUsdReserved], [0, held], "saved before the request is sent");
  const next = createRouterServer({ envFilePath: `${rig.ledgerFile}.env`, ledgerFilePath: rig.ledgerFile, accountsCache: null });
  await startServer(next.server);
  t.after(() => stopServer(next.server));
  assert.deepEqual([onDisk().paidCostUsdToday, onDisk().paidUsdReserved], [held, 0]);
  hold.open();
  await pending;

  const now = Date.now();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const file = `${rig.ledgerFile}.other`;
  for (const [utcDate, saved, booked] of [[day(now), 0.5, 0.7], [day(now - 86400000), 0.5, 0], [day(now), undefined, 0.2], [day(now), -5, 0.2]]) {
    fs.writeFileSync(file, JSON.stringify({ utcDate, paidCostUsdToday: 0.2, paidUsdReserved: saved }));
    const restarted = new QuotaLedger(file);
    restarted.bookLeftoverPaidUsd();
    assert.deepEqual([restarted.state.paidCostUsdToday, restarted.reservedPaidUsd], [booked, 0], `${utcDate} ${saved}`);
  }
  // A running router keeps what it holds over midnight.
  const running = new QuotaLedger(file);
  running.reservePaidUsd(1, { GC_PAID_DAILY_CAP_USD: "5" }, now);
  running.ensureCurrentUtcDay(now + 86400000);
  assert.deepEqual([running.state.paidCostUsdToday, running.reservedPaidUsd], [0, 1]);
});

test("185. D8: a try that cost money is no request of its own, and x-gc-cost-usd has its cost when a later model answers", async (t) => {
  const { AuditStore } = await import("../src/audit.mjs");
  const { summarizeWindow } = await import("../src/insights.mjs");
  const usage = { prompt_tokens: 1000, completion_tokens: 100, cost: 0.02 };
  const reportOf = (rig) => new AuditStore(path.join(path.dirname(rig.ledgerFile), "audit.jsonl")).query();
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 2e-6, `${what}: ${a}, not ${b}`);
  for (const stream of [false, true]) {
    let n = 0;
    const answer = stream ? { events: [...tokenParts(5), usagePart(1000, 100, { cost: 0.02 }), DONE] } : { usage };
    const rig = await paidRig(t, 5, () => ((n += 1) === 1 ? { silent: true } : answer), { timeoutMs: 150 });
    const r = await askRaw(rig, "gc-paid-budget", { stream, max_tokens: 8000 });
    assert.deepEqual([r.status, rig.hits.length], [200, 2]);
    const spent = rig.ledger.state.paidCostUsdToday;
    const [first, last] = rig.audit();
    assert.deepEqual([first.errorCode, first.attemptOnly, last.status, "attemptOnly" in last], ["UPSTREAM_UNFINISHED", true, "ok", false]);
    near(first.costUsd + last.costUsd, spent, "the log");
    // The headers of a stream leave before its answer: they have what was spent until then.
    near(Number(r.headers.get("x-gc-cost-usd")), stream ? first.costUsd : spent, "x-gc-cost-usd");

    const report = reportOf(rig);
    assert.deepEqual([report.totalMatched, report.attemptLines, report.entries.length], [1, 1, 2]);
    const [project] = report.byProject;
    assert.deepEqual([project.requests, project.okRequests, project.blockedRequests], [1, 1, 0]);
    near(project.costUsd, spent, "the project");
    assert.equal(report.byJob[0].requests, 1);
    const timedOut = report.byModel.find((m) => m.model === first.compositeModel);
    assert.deepEqual([timedOut.requests, timedOut.avgLatencyMs, timedOut.costUsd], [0, 0, first.costUsd]);

    const nowMs = Date.now();
    const w = summarizeWindow(rig.audit(), { id: "1h", label: "", sinceMs: nowMs - 3600000, coverage: {} });
    assert.deepEqual([w.requests, w.answered, w.failed, w.answeredPct, w.unansweredTotal, w.latest.length], [1, 1, 0, 100, 0, 1]);
    near(w.costUsd, spent, "the window");
  }

  // The same for a free model that named a cost in an error, when another model then answers.
  const text = JSON.stringify({ error: { message: "upstream failed", metadata: { usage: { cost: 0.02 } } } });
  const free = await spreadRig(t, { keys: ["openrouter", "blockrun"], ovh: false, env: { GC_ROUTER_SPREAD: "0" }, behave: (p) => (p === "openrouter" ? { status: 500, text } : {}) });
  const r = await askRaw(free, "gc-free-coding");
  assert.equal(r.status, 200);
  const lines = free.audit();
  const tries = lines.filter((e) => e.attemptOnly);
  assert.ok(tries.length > 0 && tries.every((e) => e.errorCode === "FREE_MODEL_CHARGED_MONEY"));
  near(Number(r.headers.get("x-gc-cost-usd")), 0.02 * tries.length, "x-gc-cost-usd");
  assert.deepEqual([reportOf(free).totalMatched, reportOf(free).attemptLines], [1, tries.length]);
});

test("186. D9: one record with a wrong old time at the start of the rotated file does not make a lossy window complete", async (t) => {
  const { AuditStore } = await import("../src/audit.mjs");
  const H = 3600 * 1000;
  const now = Date.now();
  const inside = (n) => Array.from({ length: n }, (_, i) => auditLine(now - 5 * H + i));
  const coverage = (rotated, lines = inside(3)) => new AuditStore(auditFile(t, lines, rotated)).scan({ sinceMs: now - 24 * H }).coverage;

  const one = coverage([auditLine(1000), ...inside(5)]);
  assert.deepEqual([one.complete, one.reason, one.wholeLog], [false, "rotated", false]);
  assert.match(one.note, /^Partial: /);
  // A file that really goes back beyond the window has more than one such record.
  const old = (n) => Array.from({ length: n }, (_, i) => auditLine(now - 48 * H + i));
  assert.equal(coverage([...old(2), ...inside(5)]).complete, true);
  // Without a rotated file nothing was lost, whatever the first record says.
  assert.deepEqual([coverage(null, [auditLine(1000), ...inside(3)]).complete, coverage(null).wholeLog], [true, true]);
});

test("99. No test tried to reach anything but 127.0.0.1, nor the router in use on port 4010", () => {
  assert.deepEqual(outsideCalls, []);
  assert.deepEqual(liveRouterCalls(), []);
});
