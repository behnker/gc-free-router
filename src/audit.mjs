// src/audit.mjs — Live In-Flight Request Tracker & Durable Per-Project / Per-Job Audit History
// Stores operational metadata only (zero prompt/code content) in ~/.config/kilo/freerouter-audit.jsonl (chmod 600).
import fs from "node:fs";
import path from "node:path";
import { setImmediate as othersTurn } from "node:timers/promises";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";
import { GrowingFile } from "./growing-file.mjs";

export const DEFAULT_AUDIT_FILE =
  process.env.GC_FREEROUTER_AUDIT_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-audit.jsonl");

const MAX_AUDIT_BYTES = 8 * 1024 * 1024; // Auto-rotate at 8 MB
const DEFAULT_SCAN_LINES = 5000; // lines read when no time window is asked for
const MAX_WINDOW_HOURS = 24 * 31;
const DAY_MS = 24 * 3600 * 1000;
const EARLIEST_SINCE_MS = Date.UTC(2020, 0, 1); // older than the router: seconds read as milliseconds are in 1970
const STEP_BYTES = 1024 * 1024;
const OLDER_IN_A_ROW = 50; // a window ends after this many older records: a single one may just have a wrong time
const OLDER_AT_THE_START = 2; // the log goes back beyond a window when it starts with this many older records

// A record's time in ms: `atMs`, or `at` for records that lack it.
function recordTimeMs(rec) {
  if (rec && Number.isFinite(rec.atMs)) return rec.atMs;
  const t = Date.parse(rec && rec.at);
  return Number.isFinite(t) ? t : NaN;
}

// Cuts long work into steps, between which the router serves others: if (steps.isOver()) await steps.next();
export class ShortSteps {
  constructor(ms = 8) {
    this.ms = ms;
    this.endsAt = performance.now() + ms;
  }

  isOver() {
    return performance.now() >= this.endsAt;
  }

  async next() {
    await othersTurn();
    this.endsAt = performance.now() + this.ms;
  }
}

// One line of the log: the record and its time, or null for a line that holds no record.
function parseLine(line) {
  try {
    const rec = JSON.parse(line);
    if (rec && typeof rec === "object" && !Array.isArray(rec)) return { rec, atMs: recordTimeMs(rec) };
  } catch {
    // damaged
  }
  return { rec: null, atMs: NaN };
}

function coverageNote(reason, { maxLines, oldest, skippedLines }) {
  const lost =
    skippedLines > 0
      ? `Not counted: ${skippedLines} line${skippedLines === 1 ? "" : "s"} of the audit log without a readable record or a usable time.`
      : null;
  return [partialNote(reason, { maxLines, oldest }), lost].filter(Boolean).join(" ") || null;
}

function partialNote(reason, { maxLines, oldest }) {
  const from = Number.isFinite(oldest) ? new Date(oldest).toISOString() : null;
  if (reason === "scan_limit") {
    return `Partial: only the latest ${maxLines} audit records were read${from ? ` (back to ${from})` : ""}. Pass since= or hours= to count a whole time window.`;
  }
  if (reason === "rotated") {
    return `Partial: older records of this window may have been rotated out of the audit log; the oldest kept is from ${from || "an unknown time"}.`;
  }
  return null;
}

// Parse the time window of an audit query: `hours` (a number > 0, at most
// 31 days) or `since` (an ISO time or epoch ms). Returns the window start in
// ms, null when neither is given, or throws a 400 error when one is invalid.
export function parseAuditWindow({ since, hours } = {}, nowMs = Date.now()) {
  const bad = (message) => {
    const err = new Error(message);
    err.statusCode = 400;
    err.code = "invalid_audit_window";
    return err;
  };
  const hasHours = hours !== undefined && hours !== null && String(hours).trim() !== "";
  const hasSince = since !== undefined && since !== null && String(since).trim() !== "";
  if (hasHours && hasSince) throw bad("Pass either since= or hours=, not both.");
  if (hasHours) {
    const h = Number(String(hours).trim());
    if (!Number.isFinite(h) || h <= 0 || h > MAX_WINDOW_HOURS) {
      throw bad(`hours= must be a number above 0 and at most ${MAX_WINDOW_HOURS}.`);
    }
    return nowMs - h * 3600 * 1000;
  }
  if (hasSince) {
    const raw = String(since).trim();
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    if (!Number.isFinite(ms)) {
      throw bad("since= must be an ISO time (2026-12-21T09:00:00Z) or epoch milliseconds.");
    }
    if (ms < EARLIEST_SINCE_MS || ms > nowMs + DAY_MS) {
      throw bad("since= must be a time from 2020 to tomorrow. A number is read as epoch milliseconds, not seconds.");
    }
    return ms;
  }
  return null;
}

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
    this.logs = this._files().map((file) => new GrowingFile(file));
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
      // Asked for, served by and why, when the project or the request has model preferences.
      preference: record.preference || null,
      // One try of a request that has its own last line. It may have cost money, but it is not a request to count.
      ...(record.attemptOnly ? { attemptOnly: true } : {}),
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

  // The files to read, newest first: the current file, then the one
  // rotation left behind. Rotation keeps a single older file, so records
  // older than `<file>.1` are gone for good.
  _files() {
    return [this.auditFilePath, `${this.auditFilePath}.1`];
  }

  _followRotation() {
    this.logs[1].takeOver(this.logs[0]);
  }

  // Reads and parses what scan({ sinceMs }) will need, in short steps between which the router serves others. It only
  // saves scan() the time: what is written meanwhile, or read by others, scan() sorts out.
  async readAhead({ sinceMs, steps = new ShortSteps() }) {
    this._followRotation();
    let older = 0;
    for (const log of this.logs) {
      let lines = log.lines(STEP_BYTES);
      while (lines && log.behind) {
        await steps.next();
        lines = log.lines(STEP_BYTES);
      }
      for (let i = (lines || []).length - 1; i >= 0; i -= 1) {
        if (typeof lines[i] === "string") {
          if (steps.isOver()) await steps.next();
          if (typeof lines[i] === "string") lines[i] = parseLine(lines[i]);
        }
        older = lines[i].atMs < sinceMs ? older + 1 : 0;
        if (older >= OLDER_IN_A_ROW) return;
      }
    }
  }

  // Read records newest first, across rotation.
  //
  // With `sinceMs`, read back until the records are older than `sinceMs`
  // (they are appended in time order), however many lines that takes, and
  // keep only the records at or after it. Without it, keep the last `maxLines`
  // lines. Returns the records (oldest first) and what the scan covered. The
  // records are kept for the next scan: do not change them.
  scan({ sinceMs = null, maxLines = DEFAULT_SCAN_LINES } = {}) {
    this._followRotation();
    const windowed = Number.isFinite(sinceMs);
    const kept = [];
    let filesRead = 0;
    let linesRead = 0;
    let skippedLines = 0;
    let reachedBefore = false; // saw a record older than the window
    let truncated = false; // stopped at maxLines with older lines left
    let rotatedFileExists = false;
    let older = 0; // records older than the window since the last one inside it
    let damagedThere = 0; // damaged lines among those

    outer: for (let f = 0; f < this.logs.length; f += 1) {
      const lines = this.logs[f].lines();
      if (!lines) continue; // no such file
      if (f > 0) rotatedFileExists = true;
      filesRead += 1;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!windowed && linesRead >= maxLines) {
          truncated = true;
          break outer;
        }
        linesRead += 1;
        if (typeof lines[i] === "string") lines[i] = parseLine(lines[i]);
        const { rec, atMs } = lines[i];
        if (!rec || (windowed && !Number.isFinite(atMs))) {
          if (older > 0) damagedThere += 1;
          else skippedLines += 1;
          continue;
        }
        if (windowed && atMs < sinceMs) {
          older += 1;
          if (older >= OLDER_IN_A_ROW) break outer;
          continue;
        }
        // The window goes on, so what looked older has a wrong time.
        skippedLines += older + damagedThere;
        older = 0;
        damagedThere = 0;
        kept.push(rec);
      }
    }
    if (older > 0) reachedBefore = true;

    kept.reverse();
    const oldest = kept.length ? recordTimeMs(kept[0]) : null;

    // Is every record of the request counted?
    //  - window: yes once the scan reached the records older than the window,
    //    or read the whole history without any rotated file (the log
    //    started inside the window). If a rotated file exists and even its
    //    oldest record is inside the window, older ones may have been
    //    rotated away. One older record there proves nothing: its time may
    //    be wrong (gfr-4y7).
    //  - no window: yes unless the line cap stopped the scan.
    let complete;
    let reason = null;
    if (windowed) {
      complete = older >= OLDER_AT_THE_START || !rotatedFileExists;
      if (!complete) reason = "rotated";
    } else {
      complete = !truncated;
      if (!complete) reason = "scan_limit";
    }

    return {
      records: kept,
      coverage: {
        since: windowed ? new Date(sinceMs).toISOString() : null,
        sinceMs: windowed ? sinceMs : null,
        complete,
        wholeLog: !reachedBefore && !truncated && !rotatedFileExists, // the oldest record is where the log starts
        reason,
        note: coverageNote(reason, { maxLines, oldest, skippedLines }),
        filesRead,
        linesRead,
        skippedLines,
        oldestScannedAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
      },
    };
  }

  // Back-compatible: the last `maxLines` records, oldest first, across rotation.
  readAll(maxLines = DEFAULT_SCAN_LINES) {
    return this.scan({ maxLines }).records;
  }

  query(filters = {}) {
    const sinceMs = Number.isFinite(filters.sinceMs) ? filters.sinceMs : null;
    const { records: all, coverage } = this.scan({
      sinceMs,
      maxLines: filters.scanLimit || DEFAULT_SCAN_LINES,
    });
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

    let attemptLines = 0;
    for (const e of matched) {
      const isRequest = !e.attemptOnly;
      if (!isRequest) attemptLines += 1;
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
      if (isRequest) {
        pAgg.requests += 1;
        if (e.status === "ok") pAgg.okRequests += 1;
        else pAgg.blockedRequests += 1;
        if (e.trainsOnData) pAgg.trainedOnDataRequests += 1;
        else pAgg.zeroTrainRequests += 1;
      }
      pAgg.tokensIn += e.tokensIn || 0;
      pAgg.tokensOut += e.tokensOut || 0;
      pAgg.costUsd = Number((pAgg.costUsd + (e.costUsd || 0)).toFixed(6));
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
      if (isRequest) jAgg.requests += 1;
      jAgg.tokensIn += e.tokensIn || 0;
      jAgg.tokensOut += e.tokensOut || 0;
      jAgg.costUsd = Number((jAgg.costUsd + (e.costUsd || 0)).toFixed(6));
      if (isRequest && e.trainsOnData) jAgg.trainedOnDataRequests += 1;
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
        if (isRequest) mAgg.requests += 1;
        mAgg.tokensIn += e.tokensIn || 0;
        mAgg.tokensOut += e.tokensOut || 0;
        mAgg.costUsd = Number((mAgg.costUsd + (e.costUsd || 0)).toFixed(6));
        if (isRequest) mAgg._latSum += e.latencyMs || 0;
        mAgg.avgLatencyMs = mAgg.requests > 0 ? Math.round(mAgg._latSum / mAgg.requests) : 0;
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
      totalMatched: matched.length - attemptLines, // requests
      attemptLines, // lines about one try of a request: their cost and tokens are in the sums, and they are in entries
      coverage,
      byProject,
      byJob,
      byModel,
      entries: matched.slice(-limit).reverse(),
    };
  }
}
