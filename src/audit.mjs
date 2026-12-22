// src/audit.mjs — Live In-Flight Request Tracker & Durable Per-Project / Per-Job Audit History
// Stores operational metadata only (zero prompt/code content) in ~/.config/kilo/freerouter-audit.jsonl (chmod 600).
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";

export const DEFAULT_AUDIT_FILE =
  process.env.GC_FREEROUTER_AUDIT_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-audit.jsonl");

const MAX_AUDIT_BYTES = 8 * 1024 * 1024; // Auto-rotate at 8 MB

function sanitizeTag(val, fallback) {
  if (!val) return fallback;
  const cleaned = String(val)
    .trim()
    .replace(/[\r\n\t|]/g, "_")
    .slice(0, 96);
  return cleaned || fallback;
}

export function decodePathTag(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error(`Malformed address: '${raw.slice(0, 96)}' is not valid percent-encoding`), {
      statusCode: 400,
      code: "malformed_address",
    });
  }
}

export function extractRequestRoutingPath(rawPathname) {
  // Supports optional scoped URL prefix: /p/<project>/j/<job>/v1/chat/completions or /p/<project>/v1/chat/completions
  let pathname = (rawPathname || "/").replace(/\/+$/, "") || "/";
  let urlProject = null;
  let urlJob = null;

  const fullMatch = pathname.match(/^\/p\/([^/]+)\/j\/([^/]+)(\/.*)$/);
  if (fullMatch) {
    urlProject = decodePathTag(fullMatch[1]);
    urlJob = decodePathTag(fullMatch[2]);
    pathname = fullMatch[3] || "/";
  } else {
    const projMatch = pathname.match(/^\/p\/([^/]+)(\/.*)$/);
    if (projMatch) {
      urlProject = decodePathTag(projMatch[1]);
      pathname = projMatch[2] || "/";
    }
  }

  return { pathname, urlProject, urlJob };
}

export function parseGcContextToken(authHeader) {
  if (!authHeader) return {};
  const raw = String(authHeader).replace(/^Bearer\s+/i, "").trim();
  if (!raw.startsWith("gcctx|") && !raw.startsWith("gcctx:")) {
    return {};
  }
  const sep = raw[5];
  const parts = raw.slice(6).split(sep);
  const out = {};
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      const k = part.slice(0, eq).trim().toLowerCase();
      const v = part.slice(eq + 1).trim();
      if (v) out[k] = v;
    }
  }
  return out;
}

export function extractClientContext(reqHeaders = {}, urlContext = {}) {
  const tokenCtx = parseGcContextToken(reqHeaders.authorization);
  const project = sanitizeTag(
    reqHeaders["x-gc-project"] ||
      reqHeaders["x-gc-rig"] ||
      urlContext.urlProject ||
      tokenCtx.project ||
      tokenCtx.rig,
    "unassigned"
  );
  const job = sanitizeTag(
    reqHeaders["x-gc-job"] ||
      reqHeaders["x-gc-bead"] ||
      urlContext.urlJob ||
      tokenCtx.job ||
      tokenCtx.bead,
    "ad-hoc"
  );
  const agent = sanitizeTag(
    reqHeaders["x-gc-agent"] ||
      reqHeaders["x-gc-role"] ||
      tokenCtx.agent ||
      tokenCtx.role,
    "direct-client"
  );
  const taskType = sanitizeTag(
    reqHeaders["x-gc-task"] ||
      reqHeaders["x-gc-task-type"] ||
      tokenCtx.task,
    ""
  );
  const tolerance = sanitizeTag(
    reqHeaders["x-gc-tolerance"] || tokenCtx.tolerance,
    ""
  );

  return {
    project,
    job,
    agent,
    taskType: taskType || null,
    tolerance: tolerance ? tolerance.toLowerCase() : null,
  };
}

export class InflightTracker {
  constructor() {
    this.seq = 0;
    this.active = new Map();
  }

  start(
    { project, job, agent, taskType, requestedModel, tolerance, rationale, stream },
    nowMs = Date.now()
  ) {
    this.seq += 1;
    const reqId = `req_${nowMs}_${this.seq}`;
    this.active.set(reqId, {
      reqId,
      startedAtMs: nowMs,
      startedAtIso: new Date(nowMs).toISOString(),
      project: project || "unassigned",
      job: job || "ad-hoc",
      agent: agent || "direct-client",
      taskType: taskType || null,
      requestedModel: requestedModel || "gc-free-coding",
      tolerance: tolerance || "moderate",
      rationale: rationale || "Evaluating waterfall candidates...",
      stream: Boolean(stream),
      attempt: 0,
      providerId: null,
      modelId: null,
      tier: "pending",
      trainsOnData: null,
      viaCfGateway: false,
    });
    return reqId;
  }

  updateAttempt(reqId, patch = {}) {
    const entry = this.active.get(reqId);
    if (!entry) return;
    Object.assign(entry, patch);
  }

  finish(reqId) {
    this.active.delete(reqId);
  }

  list(nowMs = Date.now()) {
    const items = [];
    for (const entry of this.active.values()) {
      items.push({
        ...entry,
        elapsedMs: Math.max(0, nowMs - entry.startedAtMs),
      });
    }
    items.sort((a, b) => a.startedAtMs - b.startedAtMs);
    return items;
  }
}

export class AuditStore {
  constructor(auditFilePath = DEFAULT_AUDIT_FILE) {
    this.auditFilePath = auditFilePath;
  }

  _rotateIfNeeded() {
    try {
      const st = fs.statSync(this.auditFilePath);
      if (st.size >= MAX_AUDIT_BYTES) {
        fs.renameSync(this.auditFilePath, `${this.auditFilePath}.1`);
      }
    } catch {
      // file does not exist yet
    }
  }

  append(record) {
    const nowMs = record.atMs || Date.now();
    const entry = {
      id: record.id || `aud_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      at: new Date(nowMs).toISOString(),
      atMs: nowMs,
      project: record.project || "unassigned",
      job: record.job || "ad-hoc",
      agent: record.agent || "direct-client",
      taskType: record.taskType || null,
      requestedModel: record.requestedModel || "gc-free-coding",
      tolerance: record.tolerance || "moderate",
      rationale: record.rationale || "",
      providerId: record.providerId || null,
      modelId: record.modelId || null,
      compositeModel:
        record.providerId && record.modelId
          ? `${record.providerId}/${record.modelId}`
          : null,
      tier: record.tier || "free",
      trainsOnData:
        typeof record.trainsOnData === "boolean" ? record.trainsOnData : false,
      viaCfGateway: Boolean(record.viaCfGateway),
      cacheHit: Boolean(record.cacheHit),
      attempts: Number(record.attempts || 0),
      latencyMs: Math.max(0, Math.round(Number(record.latencyMs || 0))),
      tokensIn: Math.max(0, Number(record.tokensIn || 0)),
      tokensOut: Math.max(0, Number(record.tokensOut || 0)),
      neuronsDelta: Number(record.neuronsDelta || 0),
      costUsd: Number((Number(record.costUsd || 0)).toFixed(6)),
      status: record.status || "ok",
      errorCode: record.errorCode || null,
      failoverTrail: Array.isArray(record.failoverTrail)
        ? record.failoverTrail
        : [],
      // Fields of the request that did not go to the provider: names only, never a value.
      droppedFields: Array.isArray(record.droppedFields) ? record.droppedFields.slice(0, 50) : [],
      selection: record.selection || null,
    };

    try {
      const dir = path.dirname(this.auditFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      this._rotateIfNeeded();
      fs.appendFileSync(this.auditFilePath, `${JSON.stringify(entry)}\n`, {
        mode: 0o600,
      });
    } catch {
      // non-fatal in read-only test sandboxes
    }
    return entry;
  }

  readAll(maxLines = 5000) {
    let text;
    try {
      text = fs.readFileSync(this.auditFilePath, "utf8");
    } catch {
      return [];
    }
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    const slice = lines.slice(-maxLines);
    const parsed = [];
    for (const line of slice) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        // skip corrupted line
      }
    }
    return parsed;
  }

  query(filters = {}) {
    const all = this.readAll(filters.scanLimit || 5000);
    const fProject = (filters.project || "").trim().toLowerCase();
    const fJob = (filters.job || "").trim().toLowerCase();
    const fProvider = (filters.provider || "").trim().toLowerCase();
    const fModel = (filters.model || "").trim().toLowerCase();
    const fTier = (filters.tier || "").trim().toLowerCase();
    const fTolerance = (filters.tolerance || "").trim().toLowerCase();
    const limit = Math.min(Math.max(1, Number(filters.limit || 100)), 1000);

    const matched = all.filter((e) => {
      if (fProject && String(e.project || "").toLowerCase() !== fProject) {
        return false;
      }
      if (fJob && !String(e.job || "").toLowerCase().includes(fJob)) {
        return false;
      }
      if (fProvider && String(e.providerId || "").toLowerCase() !== fProvider) {
        return false;
      }
      if (
        fModel &&
        !String(e.compositeModel || e.requestedModel || "")
          .toLowerCase()
          .includes(fModel)
      ) {
        return false;
      }
      if (fTier && String(e.tier || "").toLowerCase() !== fTier) {
        return false;
      }
      if (fTolerance && String(e.tolerance || "moderate").toLowerCase() !== fTolerance) {
        return false;
      }
      if (
        filters.trainsOnData !== undefined &&
        filters.trainsOnData !== null &&
        filters.trainsOnData !== ""
      ) {
        const wantTrain =
          filters.trainsOnData === true ||
          String(filters.trainsOnData).toLowerCase() === "true";
        if (Boolean(e.trainsOnData) !== wantTrain) return false;
      }
      return true;
    });

    // Build rollups by Project, by (Project + Job), and by Model
    const projMap = new Map();
    const jobMap = new Map();
    const modelMap = new Map();

    for (const e of matched) {
      const pKey = e.project || "unassigned";
      if (!projMap.has(pKey)) {
        projMap.set(pKey, {
          project: pKey,
          requests: 0,
          okRequests: 0,
          blockedRequests: 0,
          tokensIn: 0,
          tokensOut: 0,
          costUsd: 0,
          zeroTrainRequests: 0,
          trainedOnDataRequests: 0,
          modelsUsed: new Set(),
          jobsSeen: new Set(),
          lastActiveAt: e.at,
        });
      }
      const pAgg = projMap.get(pKey);
      pAgg.requests += 1;
      if (e.status === "ok") pAgg.okRequests += 1;
      else pAgg.blockedRequests += 1;
      pAgg.tokensIn += e.tokensIn || 0;
      pAgg.tokensOut += e.tokensOut || 0;
      pAgg.costUsd = Number((pAgg.costUsd + (e.costUsd || 0)).toFixed(6));
      if (e.trainsOnData) pAgg.trainedOnDataRequests += 1;
      else pAgg.zeroTrainRequests += 1;
      if (e.compositeModel) pAgg.modelsUsed.add(e.compositeModel);
      if (e.job) pAgg.jobsSeen.add(e.job);
      if (e.at > pAgg.lastActiveAt) pAgg.lastActiveAt = e.at;

      const jKey = `${pKey}::${e.job || "ad-hoc"}`;
      if (!jobMap.has(jKey)) {
        jobMap.set(jKey, {
          project: pKey,
          job: e.job || "ad-hoc",
          agent: e.agent || "direct-client",
          requests: 0,
          tokensIn: 0,
          tokensOut: 0,
          costUsd: 0,
          trainedOnDataRequests: 0,
          modelsUsed: new Set(),
          lastActiveAt: e.at,
        });
      }
      const jAgg = jobMap.get(jKey);
      jAgg.requests += 1;
      jAgg.tokensIn += e.tokensIn || 0;
      jAgg.tokensOut += e.tokensOut || 0;
      jAgg.costUsd = Number((jAgg.costUsd + (e.costUsd || 0)).toFixed(6));
      if (e.trainsOnData) jAgg.trainedOnDataRequests += 1;
      if (e.compositeModel) jAgg.modelsUsed.add(e.compositeModel);
      if (e.at > jAgg.lastActiveAt) {
        jAgg.lastActiveAt = e.at;
        jAgg.agent = e.agent || jAgg.agent;
      }

      if (e.compositeModel) {
        if (!modelMap.has(e.compositeModel)) {
          modelMap.set(e.compositeModel, {
            model: e.compositeModel,
            tier: e.tier || "free",
            trainsOnData: Boolean(e.trainsOnData),
            requests: 0,
            tokensIn: 0,
            tokensOut: 0,
            costUsd: 0,
            avgLatencyMs: 0,
            _latSum: 0,
          });
        }
        const mAgg = modelMap.get(e.compositeModel);
        mAgg.requests += 1;
        mAgg.tokensIn += e.tokensIn || 0;
        mAgg.tokensOut += e.tokensOut || 0;
        mAgg.costUsd = Number((mAgg.costUsd + (e.costUsd || 0)).toFixed(6));
        mAgg._latSum += e.latencyMs || 0;
        mAgg.avgLatencyMs = Math.round(mAgg._latSum / mAgg.requests);
      }
    }

    const byProject = Array.from(projMap.values())
      .map((p) => ({
        ...p,
        modelsUsed: Array.from(p.modelsUsed),
        jobsCount: p.jobsSeen.size,
        jobsSeen: undefined,
      }))
      .sort((a, b) => (b.lastActiveAt || "").localeCompare(a.lastActiveAt || ""));

    const byJob = Array.from(jobMap.values())
      .map((j) => ({
        ...j,
        modelsUsed: Array.from(j.modelsUsed),
      }))
      .sort((a, b) => (b.lastActiveAt || "").localeCompare(a.lastActiveAt || ""))
      .slice(0, 50);

    const byModel = Array.from(modelMap.values())
      .map(({ _latSum, ...rest }) => rest)
      .sort((a, b) => b.requests - a.requests);

    return {
      totalMatched: matched.length,
      byProject,
      byJob,
      byModel,
      entries: matched.slice(-limit).reverse(),
    };
  }
}
