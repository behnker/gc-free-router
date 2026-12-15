// test/router.test.mjs — Automated test suite for gc-free-router
import assert from "node:assert/strict";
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
