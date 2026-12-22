#!/usr/bin/env node
// src/server.mjs — Local Zero-Dependency Gas City Model, Spend & Policy Router (default 127.0.0.1:4010)
import fs from "node:fs";
import { VERSION } from "./version.mjs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline, Readable } from "node:stream";
import { AccountsTelemetryCache, saveSubscriptionCalibration } from "./accounts.mjs";
import { PROVIDERS } from "./catalog.mjs";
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
import { SpreadState } from "./spread.mjs";
import { roleOfAgent } from "./crew.mjs";
import { AuditWindowReader, buildCockpitPayload } from "./insights.mjs";
import { getModelGuidePayload } from "./model-guide.mjs";
import { ModelScoreStore } from "./model-scores.mjs";
import { DEFAULT_ROLE_CHOICES_FILE, RoleChoiceStore } from "./role-choices.mjs";
import { DEFAULT_POLICIES_FILE, ProjectPolicyStore } from "./policies.mjs";
import { recommendModels } from "./recommender.mjs";
import { runSelectorBenchmark } from "../scripts/benchmark-selector.mjs";
import {
  PolicyError,
  buildModelsPayload,
  buildStatusPayload,
  handleChatCompletions,
} from "./router.mjs";
import {
  HeavySlotCoordinator,
  LocalAiSupervisor,
  estimateChatTokens,
} from "./local-ai-heavy.mjs";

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

const PUBLIC_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "public");
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; frame-ancestors 'none'";
const STATIC_MIME = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

// Whether a request may change how the router routes: from this machine, sent to a loopback name (a foreign name that
// points here is DNS rebinding), and from the router's own page or a program that is no web page.
export function mayChangeRouting(req) {
  const remote = req.socket?.remoteAddress || "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return false;
  const host = String(req.headers.host || "");
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) return false;
  return !req.headers.origin || req.headers.origin === `http://${host}`;
}

// What a clear request asks for, or null when it is not exactly one of the three forms: a wrong field name must not
// clear everything.
function clearRefusalsTarget(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const fields = Object.keys(body).sort().join();
  if (fields === "all") return body.all === true ? { all: true } : null;
  if (fields !== "providerId" && fields !== "modelId,providerId") return null;
  const { providerId, modelId } = body;
  if (typeof providerId !== "string" || !Object.hasOwn(PROVIDERS, providerId)) return null;
  if (fields !== "providerId" && (typeof modelId !== "string" || !modelId)) return null;
  return { providerId, modelId };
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
  const roleChoicesFilePath =
    options.roleChoicesFilePath ||
    (customDir ? `${customDir}/role-models.json` : DEFAULT_ROLE_CHOICES_FILE);
  const envOverrides = options.envOverrides || {};
  const timeoutMs = options.timeoutMs || 45000;

  const ledger = options.ledger || new QuotaLedger(ledgerFilePath);
  const spreadState = options.spreadState || new SpreadState();
  const inflightTracker = options.inflightTracker || new InflightTracker();
  const auditStore = options.auditStore || new AuditStore(auditFilePath);
  const policyStore =
    options.policyStore || new ProjectPolicyStore(policiesFilePath);
  const discoveryStore =
    options.discoveryStore || new ModelDiscoveryStore(discoveryFilePath);
  const roleChoices = options.roleChoices || new RoleChoiceStore(roleChoicesFilePath);
  const auditWindow = new AuditWindowReader(auditStore);
  // Beside a custom ledger (tests) the model tests are looked for there too, not in the operator's home.
  const modelScores =
    options.modelScores ||
    new ModelScoreStore(options.modelTestsDir || (customDir ? path.join(customDir, "model-tests") : undefined));
  const accountsCache =
    options.accountsCache !== undefined
      ? options.accountsCache
      : new AccountsTelemetryCache(options.accountsTtlMs || 45000);
  const localAiSupervisor =
    options.localAiSupervisor ||
    new LocalAiSupervisor({
      configDir: customDir || undefined,
      readMemFn: options.readMemFn,
    });
  const heavySlotCoordinator =
    options.heavySlotCoordinator ||
    new HeavySlotCoordinator({
      configDir: customDir || undefined,
      lockDir: customDir ? `${customDir}/heavy-locks` : undefined,
      supervisor: localAiSupervisor,
    });
  const offlinePinFiles = options.offlinePinFile
    ? [options.offlinePinFile]
    : customDir
      ? [path.join(customDir, "offline-pin.json")]
      : [
          "/var/lib/gc-broker/cityhall/offline-pin.json",
          path.join(os.userInfo().homedir, ".local", "share", "gc-cityhall", "offline-pin.json"),
        ];

  function isCityHallOfflinePinned() {
    for (const p of offlinePinFiles) {
      try {
        if (!fs.existsSync(p)) continue;
        const j = JSON.parse(fs.readFileSync(p, "utf8"));
        if (j && j.offline_pinned === true) return true;
      } catch {
        // Malformed pin file in production fails closed (pinned)
        if (!customDir && !options.offlinePinFile) return true;
      }
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const urlContext = extractRequestRoutingPath(url.pathname);
    const pathname = urlContext.pathname;
    const env = loadEnv(envFilePath, envOverrides);

    const isLocalAdminRoute =
      pathname.startsWith("/v1/local-ai/") ||
      pathname.startsWith("/v1/heavy-slot/") ||
      pathname === "/v1/role-models" ||
      pathname === "/v1/refusals/clear";
    if (!isLocalAdminRoute) {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader(
        "access-control-allow-headers",
        "authorization, content-type, x-gc-privacy, x-gc-ring, x-gc-tolerance, x-gc-project, x-gc-rig, x-gc-job, x-gc-bead, x-gc-agent, x-gc-role, x-gc-task"
      );
      res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    }

    if (req.method === "OPTIONS") {
      res.writeHead(isLocalAdminRoute ? 403 : 204);
      res.end();
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      const rawPath = url.pathname || "/";
      if (rawPath.startsWith("/cockpit/")) {
        const rel = decodeURIComponent(rawPath.slice("/cockpit/".length));
        const safeRel = path.normalize(rel).replace(/^(\.\.(\/|$))+/, "");
        const filePath = path.join(PUBLIC_DIR, safeRel);
        if (!filePath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403); res.end(); return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const mime = STATIC_MIME[ext];
        if (mime && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const body = req.method === "HEAD" ? "" : fs.readFileSync(filePath);
          res.writeHead(200, {
            "content-type": mime,
            "cache-control": "no-cache",
            "content-security-policy": CSP,
          });
          res.end(body);
          return;
        }
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
    }

    try {
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        (pathname === "/" ||
          (pathname === "/v1" &&
            String(req.headers.accept || "").includes("text/html")))
      ) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "x-frame-options": "DENY" });
        res.end(req.method === "HEAD" ? "" : renderDashboardHtml());
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        const payload = {
          ...buildStatusPayload(env, ledger, Date.now(), null, { discoveryStore }),
          version: VERSION,
          localAi: localAiSupervisor.getStatus(),
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (req.method === "GET" && pathname === "/v1/inflight") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            {
              activeCount: inflightTracker.active.size,
              inflight: inflightTracker.list().map((r) => ({ ...r, role: roleOfAgent(r.agent, r.job) })),
            },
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

      if (req.method === "GET" && pathname === "/v1/cockpit") {
        const nowMs = Date.now();
        const payload = buildCockpitPayload({
          status: buildStatusPayload(env, ledger, nowMs, null, {
            discoveryStore,
            discoveryLastSyncedAt: discoveryStore.state.lastSyncedAt,
          }),
          ledgerProviders: ledger.state.providers,
          audit: auditWindow.read(nowMs),
          choices: roleChoices.list(),
          scores: modelScores.read(),
          isRetired: (providerId, modelId) => discoveryStore.isRetiredUpstream(providerId, modelId),
          inflight: inflightTracker.list(nowMs),
          nowMs,
        });
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(payload));
        return;
      }

      // Changes how requests are routed, so only this machine may write it and no other web page can.
      if (pathname === "/v1/role-models") {
        if (req.method === "GET") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ roles: roleChoices.list() }, null, 2));
          return;
        }
        if (req.method === "POST" || req.method === "DELETE") {
          if (!mayChangeRouting(req)) {
            res.writeHead(403, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "same_origin_only", message: "Role models can only be changed from this machine's own cockpit or CLI." } }));
            return;
          }
          let change;
          if (req.method === "POST") {
            const body = await readJsonBody(req).catch((err) => {
              if (err.statusCode) throw err; // too large
              return null; // not JSON
            });
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              res.writeHead(400, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: { code: "invalid_role_model", message: 'Nothing was changed. Send {"role": "...", "model": "provider/model"}.' } }));
              return;
            }
            change = roleChoices.set(body.role, body.model);
          } else {
            change = roleChoices.clear(url.searchParams.get("role") || "");
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, ...change }, null, 2));
          return;
        }
      }

      if (req.method === "GET" && pathname === "/v1/recommend") {
        const accountsSnap = accountsCache
          ? await accountsCache.getSnapshot(env, false)
          : null;
        const statusSnap = buildStatusPayload(env, ledger, Date.now(), accountsSnap, { discoveryStore });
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

      if (req.method === "POST" && pathname === "/v1/accounts/calibrate") {
        const remote = req.socket?.remoteAddress || "";
        const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
        if (!isLoopback) {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "loopback_only", message: "Calibration is loopback-only." } }));
          return;
        }
        try {
          const body = await readJsonBody(req);
          const cal = saveSubscriptionCalibration(body.provider, body.text, accountsCache?.calibrationFile);
          accountsCache?.invalidate();
          const accounts = accountsCache ? await accountsCache.getSnapshot(env, true) : null;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, provider: cal.provider, calibration: cal, accounts }, null, 2));
        } catch (err) {
          res.writeHead(422, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: { code: "calibration_invalid", message: err.message } }, null, 2));
        }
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
          discoveryStore,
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

      if (req.method === "GET" && pathname === "/v1/local-ai/status") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(localAiSupervisor.getStatus(), null, 2));
        return;
      }

      // BUILD-AUDIT-1 MF-1: `/v1/local-ai/configure` and `/v1/local-ai/start` are strictly CLI-only (HTTP 403).
      if (pathname === "/v1/local-ai/configure" || pathname === "/v1/local-ai/start") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              code: "cli_only_control_plane",
              message: "Local AI binary/endpoint configuration and startup are CLI-only (`gc freerouter local-ai configure|start`).",
            },
          })
        );
        return;
      }

      if (req.method === "POST" && pathname === "/v1/local-ai/evict") {
        const remote = req.socket?.remoteAddress || "";
        const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
        if (!isLoopback || req.headers.origin || req.headers["x-gc-local-admin"] !== "1") {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "forbidden_admin_origin",
                message: "Eviction requires loopback caller without browser Origin and with X-GC-Local-Admin: 1.",
              },
            })
          );
          return;
        }
        const body = await readJsonBody(req);
        const evicted = await localAiSupervisor.evictForHeavySlot(Number(body.needMib || 4096));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...evicted, status: localAiSupervisor.getStatus() }, null, 2));
        return;
      }

      // For `gc freerouter clear-refusals` and `add-key`: this process holds the ledger, so an edit of the file is lost.
      if (req.method === "POST" && pathname === "/v1/refusals/clear") {
        const remote = req.socket?.remoteAddress || "";
        const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
        if (!isLoopback || req.headers.origin || req.headers["x-gc-local-admin"] !== "1") {
          res.writeHead(403, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "forbidden_admin_origin",
                message: "Clearing refusals requires a loopback caller without browser Origin and with X-GC-Local-Admin: 1.",
              },
            })
          );
          return;
        }
        const target = await readJsonBody(req).then(clearRefusalsTarget, (err) => {
          if (err.statusCode) throw err; // too large
          return null; // not JSON
        });
        if (!target) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "invalid_clear_request",
                message: 'Nothing was cleared. Send {"providerId": "..."}, {"providerId": "...", "modelId": "..."} or {"all": true}, with a known provider.',
              },
            })
          );
          return;
        }
        const cleared = ledger.clearRefusals(target);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cleared }, null, 2));
        return;
      }

      if (req.method === "GET" && pathname === "/v1/heavy-slot/status") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(heavySlotCoordinator.getStatus(), null, 2));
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

        // Terminal freerouter-local / gc-local ring (A9-M5, M7, BUILD-AUDIT-1 MF-7 & SF-2/3):
        // 1. Pre-count 8,192-token context ceiling (NaN-proof) -> 413 (never silent truncation!).
        // 2. Close gate with 503 + Retry-After: 30 while heavy render slot holds DRAM.
        // 3. Stream responses directly with 180s CPU inference timeout; NEVER fall through to cloud!
        const requestedModel = String(parsedBody?.model || "");
        const requestedRing = String(req.headers["x-gc-ring"] || urlContext.ring || "");
        if (
          requestedModel === "gc-local" ||
          requestedModel === "freerouter-local" ||
          requestedModel.startsWith("local/") ||
          requestedRing === "local"
        ) {
          const localStat = localAiSupervisor.getStatus();
          const est = estimateChatTokens(parsedBody);
          if (est.invalidMaxTokens || est.totalEstimated > localStat.contextLimit) {
            res.writeHead(413, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  code: "local_context_exceeded",
                  type: "context_limit_error",
                  message: est.invalidMaxTokens
                    ? "Invalid non-numeric or negative max_tokens rejected by local context guard."
                    : `Estimated ${est.totalEstimated} tokens exceeds local AI context limit (${localStat.contextLimit}). Refusing silent truncation.`,
                  estimatedTokens: est,
                },
              })
            );
            return;
          }
          if (heavySlotCoordinator.isRenderActive() || localStat.renderHeavySlotActive) {
            res.writeHead(503, {
              "content-type": "application/json",
              "retry-after": "30",
            });
            res.end(
              JSON.stringify({
                error: {
                  code: "local_ai_paused_for_heavy_slot",
                  type: "terminal_local_ring",
                  message: "Local AI is temporarily evicted/paused while a heavy render holds Unified DRAM.",
                },
              })
            );
            return;
          }
          if (
            localStat.mode === "off" ||
            (localStat.mode === "supervised" && localStat.state !== "running")
          ) {
            res.writeHead(503, {
              "content-type": "application/json",
              "retry-after": "15",
            });
            res.end(
              JSON.stringify({
                error: {
                  code: "local_ai_unavailable",
                  type: "terminal_local_ring",
                  message: `Local AI ring is terminal (zero cloud fall-through) and local runtime state is '${localStat.state}'.`,
                },
              })
            );
            return;
          }
          // Stops the local request after the time limit or as soon as the client has left.
          const localAbort = new AbortController();
          const localTimer = setTimeout(() => localAbort.abort(), Math.max(timeoutMs, 180_000));
          res.once("close", () => {
            clearTimeout(localTimer);
            localAbort.abort();
          });
          try {
            const keyHeaders = { "content-type": "application/json" };
            if (localStat.mode === "supervised" && localAiSupervisor.keyFile) {
              try {
                const tok = (await import("node:fs")).default
                  .readFileSync(localAiSupervisor.keyFile, "utf8")
                  .trim();
                if (tok) keyHeaders.authorization = `Bearer ${tok}`;
              } catch {}
            }
            const upResp = await fetch(`${localStat.endpoint}/chat/completions`, {
              method: "POST",
              headers: keyHeaders,
              body: JSON.stringify(parsedBody),
              signal: localAbort.signal,
            });
            const ct = upResp.headers.get("content-type") || "application/json";
            res.writeHead(upResp.status, {
              "content-type": ct,
              "x-gc-provider": "local-llama-server",
              "x-gc-cost-usd": "0.000000",
            });
            if (upResp.body) {
              // On a cut answer pipeline() destroys the client connection instead of ending it normally.
              pipeline(Readable.fromWeb(upResp.body), res, () => {});
            } else {
              res.end(await upResp.text());
            }
          } catch (e) {
            if (res.headersSent) throw e;
            res.writeHead(503, {
              "content-type": "application/json",
              "retry-after": "15",
            });
            res.end(
              JSON.stringify({
                error: {
                  code: "local_ai_unreachable",
                  type: "terminal_local_ring",
                  message: `Local AI endpoint unreachable (${e.message || "connection error"}). Terminal ring refuses cloud fall-through.`,
                },
              })
            );
          }
          return;
        }

        if (isCityHallOfflinePinned()) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "offline_pinned",
                type: "offline_egress_guard",
                message:
                  "Work Offline is pinned in Gas City Hall; outbound cloud provider egress is blocked (use gc-local ring).",
              },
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
          streamIdleMs: options.streamIdleMs,
          refusalReadBudgetMs: options.refusalReadBudgetMs,
          spreadState,
          roleChoices,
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
      // The answer has already begun: no second header, no normal end. The client must see a broken answer.
      if (res.headersSent) {
        res.destroy();
        return;
      }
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
      if (err && typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600) {
        res.writeHead(err.statusCode, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: err.message,
              code: err.code || "router_error",
              details: err.details || undefined,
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
    spreadState,
    inflightTracker,
    auditStore,
    policyStore,
    roleChoices,
    discoveryStore,
    localAiSupervisor,
    heavySlotCoordinator,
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
        `[gc-free-router v${VERSION}] Gas City & Standalone Universal Model, Spend & Policy Router listening on http://${host}:${boundPort}/v1`
      );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
