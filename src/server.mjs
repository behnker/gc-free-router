#!/usr/bin/env node
// src/server.mjs — Local Zero-Dependency Gas City Model, Spend & Policy Router (default 127.0.0.1:4010)
import http from "node:http";
import { AccountsTelemetryCache } from "./accounts.mjs";
import {
  AuditStore,
  DEFAULT_AUDIT_FILE,
  InflightTracker,
  extractRequestRoutingPath,
} from "./audit.mjs";
import { ACTIVITY_PACKS, getActivityPack } from "./collections.mjs";
import { renderDashboardHtml } from "./dashboard.mjs";
import { DEFAULT_DISCOVERY_FILE, ModelDiscoveryStore } from "./discovery.mjs";
import {
  DEFAULT_DREAM_TEAM_PRESETS,
  buildDreamTeamShareText,
  decodeDreamTeamShareCode,
  encodeDreamTeamShareCode,
  normalizeDreamTeam,
  renderDreamTeamSvgCard,
} from "./dream-team.mjs";
import { DEFAULT_ENV_FILE, DEFAULT_LEDGER_FILE, loadEnv } from "./env.mjs";
import { QuotaLedger } from "./ledger.mjs";
import { getModelGuidePayload } from "./model-guide.mjs";
import { DEFAULT_POLICIES_FILE, ProjectPolicyStore } from "./policies.mjs";
import { recommendModels } from "./recommender.mjs";
import { runSelectorBenchmark } from "../scripts/benchmark-selector.mjs";
import {
  PolicyError,
  buildModelsPayload,
  buildStatusPayload,
  handleChatCompletions,
} from "./router.mjs";

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      const err = new Error("Payload exceeds 4MB limit");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const rawBody = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(rawBody || "{}");
}

export function createRouterServer(options = {}) {
  const envFilePath = options.envFilePath || DEFAULT_ENV_FILE;
  const ledgerFilePath = options.ledgerFilePath || DEFAULT_LEDGER_FILE;
  const customDir = options.ledgerFilePath
    ? ledgerFilePath.replace(/\/[^/]+$/, "")
    : null;
  const auditFilePath =
    options.auditFilePath ||
    (customDir ? `${customDir}/audit.jsonl` : DEFAULT_AUDIT_FILE);
  const policiesFilePath =
    options.policiesFilePath ||
    (customDir ? `${customDir}/policies.json` : DEFAULT_POLICIES_FILE);
  const discoveryFilePath =
    options.discoveryFilePath ||
    (customDir ? `${customDir}/discovery.json` : DEFAULT_DISCOVERY_FILE);
  const envOverrides = options.envOverrides || {};
  const timeoutMs = options.timeoutMs || 45000;

  const ledger = options.ledger || new QuotaLedger(ledgerFilePath);
  const inflightTracker = options.inflightTracker || new InflightTracker();
  const auditStore = options.auditStore || new AuditStore(auditFilePath);
  const policyStore =
    options.policyStore || new ProjectPolicyStore(policiesFilePath);
  const discoveryStore =
    options.discoveryStore || new ModelDiscoveryStore(discoveryFilePath);
  const accountsCache =
    options.accountsCache !== undefined
      ? options.accountsCache
      : new AccountsTelemetryCache(options.accountsTtlMs || 45000);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const urlContext = extractRequestRoutingPath(url.pathname);
    const pathname = urlContext.pathname;
    const env = loadEnv(envFilePath, envOverrides);

    res.setHeader("access-control-allow-origin", "*");
    res.setHeader(
      "access-control-allow-headers",
      "authorization, content-type, x-gc-privacy, x-gc-ring, x-gc-tolerance, x-gc-project, x-gc-rig, x-gc-job, x-gc-bead, x-gc-agent, x-gc-role, x-gc-task"
    );
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        (pathname === "/" ||
          (pathname === "/v1" &&
            String(req.headers.accept || "").includes("text/html")))
      ) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(req.method === "HEAD" ? "" : renderDashboardHtml());
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        const payload = buildStatusPayload(env, ledger);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (req.method === "GET" && pathname === "/v1/inflight") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            { activeCount: inflightTracker.active.size, inflight: inflightTracker.list() },
            null,
            2
          )
        );
        return;
      }

      if (req.method === "GET" && pathname === "/v1/audit") {
        const report = auditStore.query({
          project: url.searchParams.get("project") || "",
          job: url.searchParams.get("job") || "",
          provider: url.searchParams.get("provider") || "",
          model: url.searchParams.get("model") || "",
          tier: url.searchParams.get("tier") || "",
          tolerance: url.searchParams.get("tolerance") || "",
          trainsOnData: url.searchParams.get("trainsOnData"),
          limit: Number(url.searchParams.get("limit") || 100),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(report, null, 2));
        return;
      }

      if (pathname === "/v1/policies") {
        if (req.method === "GET") {
          const proj = url.searchParams.get("project");
          const out = proj
            ? {
                policy: policyStore.getPolicy(proj),
                cityTomlSnippet: policyStore.buildCityTomlSnippet(proj),
              }
            : { policies: policyStore.listAll() };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(out, null, 2));
          return;
        }
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const saved = policyStore.setPolicy(body.project, {
            mode: body.mode,
            requireNoDataTraining: body.requireNoDataTraining,
            preferredSubscription: body.preferredSubscription,
            notes: body.notes,
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify(
              {
                ok: true,
                policy: saved,
                cityTomlSnippet: policyStore.buildCityTomlSnippet(saved.project),
              },
              null,
              2
            )
          );
          return;
        }
        if (req.method === "DELETE") {
          const proj = url.searchParams.get("project") || "";
          const removed = policyStore.removePolicy(proj);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, removed }, null, 2));
          return;
        }
      }

      if (req.method === "GET" && pathname === "/v1/recommend") {
        const accountsSnap = accountsCache
          ? await accountsCache.getSnapshot(env, false)
          : null;
        const statusSnap = buildStatusPayload(env, ledger, Date.now(), accountsSnap);
        const proj = url.searchParams.get("project") || "";
        const projPolicy = proj ? policyStore.getPolicy(proj) : null;
        const rec = recommendModels({
          role: url.searchParams.get("role") || "polecat",
          taskType: url.searchParams.get("task") || null,
          tolerance: url.searchParams.get("tolerance") || "moderate",
          requireNoDataTraining:
            url.searchParams.get("noTrain") === "1" ||
            url.searchParams.get("noTrain") === "true",
          projectName: proj,
          projectPolicy: projPolicy,
          statusPayload: statusSnap,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(rec, null, 2));
        return;
      }

      if (req.method === "GET" && pathname === "/v1/model-guide") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(getModelGuidePayload(), null, 2));
        return;
      }

      if (req.method === "GET" && pathname === "/v1/collections") {
        const id = url.searchParams.get("id");
        const out = id
          ? { pack: getActivityPack(id) || null }
          : { totalPacks: ACTIVITY_PACKS.length, packs: ACTIVITY_PACKS };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out, null, 2));
        return;
      }

      if (pathname === "/v1/dream-team" || pathname === "/v1/dream-team/card.svg") {
        let teamInput = {};
        if (req.method === "POST") {
          teamInput = await readJsonBody(req);
        } else {
          const code = url.searchParams.get("code") || url.searchParams.get("dreamteam") || "";
          const presetId = url.searchParams.get("presetId") || "";
          if (code) {
            teamInput = decodeDreamTeamShareCode(code) || {};
          } else if (presetId) {
            teamInput = { presetId };
          }
          if (url.searchParams.get("teamName")) teamInput.teamName = url.searchParams.get("teamName");
          if (url.searchParams.get("handle")) teamInput.handle = url.searchParams.get("handle");
        }
        const team = normalizeDreamTeam(teamInput);
        if (pathname === "/v1/dream-team/card.svg") {
          res.writeHead(200, {
            "content-type": "image/svg+xml; charset=utf-8",
            "cache-control": "no-store",
          });
          res.end(renderDreamTeamSvgCard(team));
          return;
        }
        const shareCode = encodeDreamTeamShareCode(team);
        const shareUrl = `http://127.0.0.1:4010/?dreamteam=${shareCode}`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            {
              presets: DEFAULT_DREAM_TEAM_PRESETS,
              team,
              shareCode,
              shareUrl,
              shareText: buildDreamTeamShareText(team, "https://github.com/behnker/gc-free-router"),
              svgCardEndpoint: `/v1/dream-team/card.svg?code=${shareCode}`,
            },
            null,
            2
          )
        );
        return;
      }

      if (req.method === "GET" && pathname === "/v1/benchmark-selector") {
        const results = runSelectorBenchmark();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ schema: 1, workloadsCount: 6, totalRequests: 120, results }, null, 2));
        return;
      }

      if (req.method === "POST" && pathname === "/v1/models/sync") {
        const syncReport = await discoveryStore.syncAll(env);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(syncReport, null, 2));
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
        const auditQuick = auditStore.query({ limit: 25 });
        const payload = buildStatusPayload(env, ledger, Date.now(), accountsSnap, {
          inflightRequests: inflightTracker.list(),
          projectPolicies: policyStore.listAll(),
          auditSummary: auditQuick,
          discoveryLastSyncedAt: discoveryStore.state.lastSyncedAt,
        });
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
        let parsedBody;
        try {
          parsedBody = await readJsonBody(req);
        } catch (err) {
          const code = err.statusCode || 400;
          res.writeHead(code, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: { message: err.message || "Invalid JSON request body" },
            })
          );
          return;
        }

        await handleChatCompletions({
          body: parsedBody,
          reqHeaders: req.headers,
          urlContext,
          res,
          env,
          ledger,
          inflightTracker,
          auditStore,
          policyStore,
          discoveryStore,
          timeoutMs,
        });
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: `Unknown endpoint '${req.method} ${pathname}'. Supported: GET /, GET /health, GET /v1/status, GET /v1/inflight, GET /v1/audit, GET|POST|DELETE /v1/policies, GET /v1/recommend, POST /v1/models/sync, GET /v1/models, POST /v1/chat/completions`,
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

  return {
    server,
    ledger,
    inflightTracker,
    auditStore,
    policyStore,
    discoveryStore,
  };
}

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
        `[gc-free-router v2.2.0] Gas City & Standalone Universal Model, Spend & Policy Router listening on http://${host}:${boundPort}/v1`
      );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
