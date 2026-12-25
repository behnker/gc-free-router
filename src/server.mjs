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
  decodePathTag,
  extractRequestRoutingPath,
  parseAuditWindow,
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
import { parsePromptTokens, recommendModels } from "./recommender.mjs";
import { isLoopbackCaller, refuseRequest } from "./request-guard.mjs";
import { runSelectorBenchmark } from "../scripts/benchmark-selector.mjs";
import { StreamMeter } from "./stream-usage.mjs";
import {
  PolicyError,
  breakOff,
  buildModelsPayload,
  buildStatusPayload,
  handleChatCompletions,
} from "./router.mjs";
import {
  HeavySlotCoordinator,
  LocalAiSupervisor,
  estimateChatTokens,
} from "./local-ai-heavy.mjs";

function parseRequestUrl(target) {
  try {
    return new URL(target || "/", "http://127.0.0.1");
  } catch {
    throw Object.assign(new Error("Malformed address"), { statusCode: 400, code: "malformed_address" });
  }
}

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

// A file of the cockpit. A malformed name throws, and handleRequest answers 400.
function sendPublicFile(req, res, rawName) {
  const filePath = path.join(PUBLIC_DIR, decodePathTag(rawName));
  const mime = STATIC_MIME[path.extname(filePath).toLowerCase()];
  if (!mime || !filePath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": mime, "cache-control": "no-cache", "content-security-policy": CSP });
  res.end(req.method === "HEAD" ? "" : fs.readFileSync(filePath));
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

// Passes the local AI's answer on. One that is not whole ends as in the router: marked, or with a broken connection.
async function* markEnd(body, res, isAnswer) {
  const meter = new StreamMeter();
  try {
    for await (const chunk of body) yield meter.push(chunk);
    meter.end();
    const ending = isAnswer ? meter.ending() : "whole";
    if (ending === "unmarked" || ending === "error") yield Buffer.from(meter.endPart());
    if (ending === "cut" || ending === "empty") throw new Error(`the local answer is ${ending}`);
  } catch (err) {
    breakOff(res);
    throw err;
  }
}

// For a fault of the router itself: a plain 500 or a cut connection. The error's message and the query stay out of the log:
// they can hold a key or a piece of the prompt (JSON.parse and fetch quote what they were given).
function logFault(req, err) {
  const stack = String(err?.stack || "").replace(typeof err?.message === "string" ? err.message : "", "");
  const frames = stack.split("\n").filter((line) => /^\s+at /.test(line));
  const kind = [err?.name || typeof err, err?.code].filter(Boolean).join(" ");
  console.error([`[gc-free-router] ${req.method} ${req.url.split("?")[0]} failed: ${kind}`, ...frames].join("\n"));
}

// GC_FREEROUTER_OFFLINE_PIN_FILE names JSON files of another program, separated by ":". While one says
// {"offline_pinned": true}, chat requests to cloud providers are refused. A file that is there but cannot be read counts as pinned.
function offlinePinFiles(env) {
  const files = String(env.GC_FREEROUTER_OFFLINE_PIN_FILE || "").split(path.delimiter).map((p) => p.trim()).filter(Boolean);
  return files.map((p) => {
    const file = p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
    try {
      if (!fs.existsSync(file)) return { file, state: "missing" };
      return { file, state: JSON.parse(fs.readFileSync(file, "utf8"))?.offline_pinned === true ? "on" : "off" };
    } catch {
      return { file, state: "unreadable" };
    }
  });
}

export function isOfflinePinned(env) {
  return offlinePinFiles(env).some((f) => f.state === "on" || f.state === "unreadable");
}

// One line for 'doctor' and the start of the router. Not ok when files are named and none is there: then nothing can stop cloud calls.
export function describeOfflinePin(env) {
  const files = offlinePinFiles(env);
  if (files.length === 0) return { ok: true, detail: "not set: no file can stop cloud calls (GC_FREEROUTER_OFFLINE_PIN_FILE)" };
  const words = { on: "on", off: "off", missing: "MISSING, has no effect", unreadable: "cannot be read, counts as on" };
  const list = files.map((f) => `${f.file} (${words[f.state]})`).join(", ");
  if (files.every((f) => f.state === "missing")) return { ok: false, detail: `no file is there, so nothing can stop cloud calls: ${list}` };
  return { ok: true, detail: `cloud calls are ${isOfflinePinned(env) ? "STOPPED" : "allowed"} now: ${list}` };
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

  // Everything stays inside the try: an error that leaves this function would end the process.
  async function handleRequest(req, res) {
    try {
      const url = parseRequestUrl(req.url);
      const urlContext = extractRequestRoutingPath(url.pathname);
      const pathname = urlContext.pathname;
      const env = loadEnv(envFilePath, envOverrides);

      const isLocalAdminRoute = pathname.startsWith("/v1/local-ai/") || pathname.startsWith("/v1/heavy-slot/") || pathname === "/v1/refusals/clear";
      const refused = refuseRequest(req, pathname, { ownCheck: isLocalAdminRoute });
      if (refused) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: refused }));
        return;
      }

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/cockpit/")) {
        sendPublicFile(req, res, url.pathname.slice("/cockpit/".length));
        return;
      }

      if (
        (req.method === "GET" || req.method === "HEAD") &&
        (pathname === "/" ||
          (pathname === "/v1" &&
            String(req.headers.accept || "").includes("text/html")))
      ) {
        // Inside another site's frame, a click meant for that site could change a policy or a role's model here.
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
        const sinceMs = parseAuditWindow({
          since: url.searchParams.get("since"),
          hours: url.searchParams.get("hours"),
        });
        const report = auditStore.query({
          sinceMs,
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
            preferences: body.preferences,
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
        await auditWindow.prepare();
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

      // Changes how requests are routed. The guard above lets only the router's own page and local programs change it.
      if (pathname === "/v1/role-models") {
        if (req.method === "GET") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ roles: roleChoices.list() }, null, 2));
          return;
        }
        if (req.method === "POST" || req.method === "DELETE") {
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
        const promptTokens = parsePromptTokens(url.searchParams.get("promptTokens"));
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
          promptTokens,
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
        if (!isLoopbackCaller(req) || req.headers.origin || req.headers["x-gc-local-admin"] !== "1") {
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
        if (!isLoopbackCaller(req) || req.headers.origin || req.headers["x-gc-local-admin"] !== "1") {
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
        const stillStopped = ledger.listUnexpectedCharges().map((c) => c.compositeId);
        res.end(JSON.stringify({ ok: true, cleared, stillStopped }, null, 2));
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
              pipeline(markEnd(Readable.fromWeb(upResp.body), res, upResp.ok), res, () => {});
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

        if (isOfflinePinned(env)) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "offline_pinned",
                type: "offline_egress_guard",
                message:
                  "Work Offline is pinned; outbound cloud provider egress is blocked (use gc-local ring).",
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
        logFault(req, err);
        breakOff(res);
        return;
      }
      if (err instanceof PolicyError) {
        res.writeHead(err.statusCode, {
          "content-type": "application/json",
          "x-gc-cost-usd": (err.costUsd || 0).toFixed(6),
        });
        res.end(
          JSON.stringify({
            error: {
              message: err.message,
              type: "policy_violation",
              code: err.code,
              ...(err.field ? { param: err.field } : {}),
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
      logFault(req, err);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: err && err.message ? err.message : "Internal router error",
          },
        })
      );
    }
  }

  const server = http.createServer((req, res) => {
    // Only an error while the error itself was being answered comes here.
    handleRequest(req, res).catch((err) => {
      logFault(req, err);
      res.destroy();
    });
  });

  // Not before the port is ours: a second start beside a running router must not touch its ledger.
  server.once("listening", () => {
    ledger.bookLeftoverNeurons();
    ledger.bookLeftoverPaidUsd();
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
      console.log(`[gc-free-router] offline pin: ${describeOfflinePin(loadEnv(DEFAULT_ENV_FILE)).detail}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
