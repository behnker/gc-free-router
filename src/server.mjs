#!/usr/bin/env node
// src/server.mjs — Local Zero-Dependency OpenAI-Compatible HTTP Server (default 127.0.0.1:4010)
import http from "node:http";
import { AccountsTelemetryCache } from "./accounts.mjs";
import { renderDashboardHtml } from "./dashboard.mjs";
import { DEFAULT_ENV_FILE, DEFAULT_LEDGER_FILE, loadEnv } from "./env.mjs";
import { QuotaLedger } from "./ledger.mjs";
import {
  PolicyError,
  buildModelsPayload,
  buildStatusPayload,
  handleChatCompletions,
} from "./router.mjs";

export function createRouterServer(options = {}) {
  const envFilePath = options.envFilePath || DEFAULT_ENV_FILE;
  const ledgerFilePath = options.ledgerFilePath || DEFAULT_LEDGER_FILE;
  const envOverrides = options.envOverrides || {};
  const timeoutMs = options.timeoutMs || 30000;
  const ledger = options.ledger || new QuotaLedger(ledgerFilePath);
  const accountsCache =
    options.accountsCache !== undefined
      ? options.accountsCache
      : new AccountsTelemetryCache(options.accountsTtlMs || 45000);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const env = loadEnv(envFilePath, envOverrides);

    // Basic CORS for local Gas City Tutor / workbench inspection
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader(
      "access-control-allow-headers",
      "authorization, content-type, x-gc-privacy, x-gc-ring"
    );
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (
        req.method === "GET" &&
        (pathname === "/" ||
          (pathname === "/v1" &&
            String(req.headers.accept || "").includes("text/html")))
      ) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(renderDashboardHtml());
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        const payload = buildStatusPayload(env, ledger);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (
        req.method === "GET" &&
        (pathname === "/v1" ||
          pathname === "/v1/status" ||
          pathname === "/status" ||
          pathname === "/v1/accounts")
      ) {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        const accountsSnap = accountsCache
          ? await accountsCache.getSnapshot(env, forceRefresh)
          : null;
        if (pathname === "/v1/accounts") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(accountsSnap, null, 2));
          return;
        }
        const payload = buildStatusPayload(env, ledger, Date.now(), accountsSnap);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (req.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
        const payload = buildModelsPayload();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/v1/chat/completions" || pathname === "/chat/completions")
      ) {
        const chunks = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          totalBytes += chunk.length;
          if (totalBytes > 4 * 1024 * 1024) {
            res.writeHead(413, { "content-type": "application/json" });
            res.end(
              JSON.stringify({ error: { message: "Payload exceeds 4MB limit" } })
            );
            return;
          }
          chunks.push(chunk);
        }
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody;
        try {
          parsedBody = JSON.parse(rawBody || "{}");
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(
            JSON.stringify({ error: { message: "Invalid JSON request body" } })
          );
          return;
        }

        await handleChatCompletions({
          body: parsedBody,
          reqHeaders: req.headers,
          res,
          env,
          ledger,
          timeoutMs,
        });
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: `Unknown endpoint '${req.method} ${pathname}'. Supported: GET /health, GET /v1/status, GET /v1/models, POST /v1/chat/completions`,
          },
        })
      );
    } catch (err) {
      if (err instanceof PolicyError) {
        res.writeHead(err.statusCode, {
          "content-type": "application/json",
          "x-gc-cost-usd": "0.000000",
        });
        res.end(
          JSON.stringify({
            error: {
              message: err.message,
              type: "policy_violation",
              code: err.code,
            },
          })
        );
        return;
      }
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: err && err.message ? err.message : "Internal router error",
          },
        })
      );
    }
  });

  return { server, ledger };
}

// CLI entrypoint when executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let port = Number(process.env.GC_FREEROUTER_PORT || 4010);
  let host = process.env.GC_FREEROUTER_HOST || "127.0.0.1";

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--port" && args[i + 1]) {
      port = Number(args[i + 1]);
      i += 1;
    } else if (args[i].startsWith("--port=")) {
      port = Number(args[i].split("=")[1]);
    } else if (args[i] === "--host" && args[i + 1]) {
      host = args[i + 1];
      i += 1;
    } else if (args[i].startsWith("--host=")) {
      host = args[i].split("=")[1];
    }
  }

  const { server } = createRouterServer();
  server.listen(port, host, () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : port;
    console.log(
      `[gc-free-router] $0-enforced 10-provider OpenAI waterfall listening on http://${host}:${boundPort}/v1`
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
