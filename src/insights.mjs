// src/insights.mjs — Turns the audit log, the quota ledger and the catalogue into what the cockpit's four pages say.
// Pure functions over real records: nothing here sends a request, and a number that is not recorded is null
// ("not known"), never a guess.
import fs from "node:fs";
import { ShortSteps } from "./audit.mjs";
import { estimateCloudflareNeurons, isInGeneralRing, listAllAllowlistedModels, promptLimit } from "./catalog.mjs";
import { CREW, OTHER_SENDERS, crewRole, roleOfAgent } from "./crew.mjs";
import { OUT_OF_SERVICE_REASON } from "./ledger.mjs";
import { compareScores, jobScore } from "./model-scores.mjs";

const HOUR = 3600 * 1000;
// Short names for the pages; the catalogue's full names carry product and plan details.
const SHORT_NAMES = {
  cloudflare: "Cloudflare", groq: "Groq", google: "Google", nvidia: "NVIDIA", zai: "Z.AI", kilo: "Kilo", opencode: "OpenCode",
  tokenrouter: "TokenRouter", blockrun: "BlockRun", ovhcloud: "OVHcloud", openrouter: "OpenRouter",
};
const shortName = (p) => SHORT_NAMES[p.id] || p.name;
export const WINDOWS = [
  { id: "1h", label: "Last hour", ms: HOUR },
  { id: "24h", label: "Last 24 hours", ms: 24 * HOUR },
  { id: "7d", label: "Last 7 days", ms: 7 * 24 * HOUR },
];

// ---------------------------------------------------------------- skip reasons

export const SKIP_GROUPS = {
  "no-key": { label: "No key set", icon: "key", why: "The provider has no API key on this machine." },
  cooling: { label: "Cooling down after a limit or an error", icon: "clock", why: "The model answered with a limit or an error and gets a rest." },
  training: { label: "May train on your data", icon: "lock", why: "Tried only when no other free model can answer. Never used for projects locked to no training." },
  retired: { label: "Retired by the provider", icon: "park", why: "The provider's own model list no longer has it." },
  tools: { label: "Can't follow this tool conversation", icon: "wrench", why: "Google needs extra data with each tool call that the client doesn't send." },
  "too-big": { label: "Request too big for the model", icon: "warning", why: "The request is larger than the model or its per-minute limit takes." },
  quota: { label: "Out of free quota", icon: "coin", why: "The free allowance is used up, or nearly." },
  weaker: { label: "Not strong enough for this job", icon: "shield", why: "The job asks for a stronger class of model." },
  busy: { label: "Busy with other requests", icon: "queue", why: "The provider already had as many requests running as it takes." },
  "not-free": { label: "Not on the free plan", icon: "coin", why: "The provider wants a paid plan for this model." },
  charged: { label: "Stopped after an answer cost money", icon: "error", why: "The model is free, but an answer named a cost. It stays stopped until you clear it; Providers says how." },
  "file-cost": { label: "Reading the attached file may cost money", icon: "coin", why: "The provider may charge for reading a file, so a request with a file is not sent there." },
  preference: { label: "Left out by model preferences", icon: "shield", why: "The project or the request says never to use this model, or none below a level." },
  other: { label: "Another reason", icon: "info", why: "A reason this page doesn't know yet." },
};

export const TRIED_GROUPS = {
  limited: { label: "Tried: over its limit", icon: "clock" },
  refused: { label: "Tried: refused by the provider", icon: "close" },
  "out-of-service": { label: "Tried: taken out of service by the provider", icon: "error" },
  "provider-error": { label: "Tried: provider error or no connection", icon: "error" },
  "client-left": { label: "The client left before the answer", icon: "minus" },
  other: { label: "Tried: another failure", icon: "info" },
};

const STEP_REASON =
  /:(skipped\(.*|https?-\d.*|network.*|client-.*|cf-10k-.*|stream.*|idle.*|upstream.*|empty.*|incomplete.*|broken.*|timeout.*)$/s;

// "openrouter/z-ai/glm-5.3:free:skipped(training-provider)" -> provider, model and reason. Model ids may hold a colon.
export function parseTrailStep(step) {
  const s = String(step || "");
  const m = s.match(STEP_REASON);
  const target = m ? s.slice(0, m.index) : s.slice(0, s.lastIndexOf(":") > 0 ? s.lastIndexOf(":") : s.length);
  const reason = m ? m[1] : s.slice(target.length + 1);
  const slash = target.indexOf("/");
  return {
    providerId: slash > 0 ? target.slice(0, slash) : target,
    modelId: slash > 0 ? target.slice(slash + 1) : null,
    reason,
  };
}

export function classifyStep(reason) {
  const r = String(reason || "");
  const skipped = r.match(/^skipped\((.*)\)$/s);
  if (skipped) {
    const why = skipped[1];
    if (why === "no-key") return { kind: "skipped", group: "no-key" };
    if (/^cooldown-/.test(why)) return { kind: "skipped", group: "cooling" };
    if (why === "training-provider") return { kind: "skipped", group: "training" };
    if (why === "retired-upstream") return { kind: "skipped", group: "retired" };
    if (/thought-signature/.test(why)) return { kind: "skipped", group: "tools" };
    if (/^prompt-.*exceeds|^over-context-limit$/.test(why)) return { kind: "skipped", group: "too-big" };
    if (/^neuron-watermark|^headroom$/.test(why)) return { kind: "skipped", group: "quota" };
    if (/^downtier-|^ineligible-critical/.test(why)) return { kind: "skipped", group: "weaker" };
    if (/^concurrency-cap/.test(why)) return { kind: "skipped", group: "busy" };
    if (why === "paid-plan-required") return { kind: "skipped", group: "not-free" };
    if (why === "charged-money") return { kind: "skipped", group: "charged" };
    if (why === "file-may-cost-money") return { kind: "skipped", group: "file-cost" };
    if (/^preference-/.test(why)) return { kind: "skipped", group: "preference" };
    return { kind: "skipped", group: "other" };
  }
  if (/fallback-direct/.test(r)) return { kind: "note", group: "gateway" }; // same provider, asked directly next
  if (/-retry-without-usage-option$/.test(r)) return { kind: "note", group: "asked-again" }; // same model, asked once more
  if (/^postponed\(/.test(r)) return { kind: "note", group: "postponed" }; // the provider's other models come later
  if (r === OUT_OF_SERVICE_REASON) return { kind: "tried", group: "out-of-service" };
  if (/^cf-10k-neurons-exhausted|^http-429/.test(r)) return { kind: "tried", group: "limited" };
  if (/^http-(401|402|403|404)/.test(r)) return { kind: "tried", group: "refused", status: Number(r.slice(5, 8)), why: (r.match(/ kind=([a-z-]+)/) || [])[1] || null };
  if (/^client-/.test(r)) return { kind: "tried", group: "client-left" };
  if (/^http-5|^network|^stream|^idle|^upstream|^timeout|^empty|^incomplete|^broken|^body-cut/.test(r)) return { kind: "tried", group: "provider-error" };
  return { kind: "tried", group: "other" };
}

const sorted = (values) => new Float64Array(values.filter(Number.isFinite)).sort();

export function median(values) {
  const v = sorted(values);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

export function percentile(values, p) {
  const v = sorted(values);
  if (v.length === 0) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
}

// A refusal that ends by itself or concerns one request only; nothing to act on.
const PASSING_REFUSALS = new Set(["quota", "input-flagged", "bot-check"]);

// ---------------------------------------------------------------- sums that are kept

// What the pages count, over some records in the order of the log. Two of these can be added up, so the sums of
// records that were counted before need not be made again: the router waits while this runs.
class Sums {
  models = new Map(); // who answered
  roles = new Map();
  skips = {};
  skipsByProvider = {};
  skipsTotal = 0;
  skipsPerAnswer = [];
  tried = {};
  refusals = {}; // per provider, what it refused since its last answer: an answer settles what came before it
  answeredBy = new Set();
  leftOut = new Map(); // fields of the requests that a provider did not get
  leftOutRequests = 0;

  #role(id) {
    if (!this.roles.has(id)) this.roles.set(id, { requests: 0, models: new Map(), tokensIn: [], tokensOut: [] });
    return this.roles.get(id);
  }

  addRecords(records) {
    // The same few steps come back in many requests.
    const seen = new Map();
    const read = (step) => {
      if (!seen.has(step)) {
        const { providerId, modelId, reason } = parseTrailStep(step);
        seen.set(step, { providerId, modelId, c: classifyStep(reason) });
      }
      return seen.get(step);
    };
    for (const rec of records) {
      const ok = rec.status === "ok";
      const role = this.#role(roleOfAgent(rec.agent, rec.job));
      role.requests += 1;
      if (ok) {
        const key = `${rec.providerId}/${rec.modelId}`;
        if (rec.providerId) {
          if (!this.models.has(key)) this.models.set(key, { providerId: rec.providerId, modelId: rec.modelId, latencies: [], trainsOnData: Boolean(rec.trainsOnData) });
          this.models.get(key).latencies.push(rec.latencyMs);
        }
        if (!role.models.has(key)) role.models.set(key, []);
        role.models.get(key).push(rec.latencyMs);
        if (rec.tokensIn > 0) role.tokensIn.push(rec.tokensIn);
        if (rec.tokensOut > 0) role.tokensOut.push(rec.tokensOut);
      }

      let here = 0;
      for (const step of Array.isArray(rec.failoverTrail) ? rec.failoverTrail : []) {
        const { providerId, modelId, c } = read(step);
        if (c.kind === "note") continue;
        if (c.kind === "tried") {
          this.tried[c.group] = (this.tried[c.group] || 0) + 1;
          if (c.group === "refused" && !PASSING_REFUSALS.has(c.why)) {
            (this.refusals[providerId] ||= []).push({ modelId, status: c.status, why: c.why, atMs: recordMs(rec) });
          }
          continue;
        }
        here += 1;
        this.skips[c.group] = (this.skips[c.group] || 0) + 1;
        const p = (this.skipsByProvider[providerId] ||= {});
        p[c.group] = (p[c.group] || 0) + 1;
      }
      this.skipsTotal += here;
      if (ok) {
        this.skipsPerAnswer.push(here);
        this.answeredBy.add(rec.providerId);
        delete this.refusals[rec.providerId];
      }

      if (Array.isArray(rec.droppedFields) && rec.droppedFields.length > 0) {
        this.leftOutRequests += 1;
        // The same key in every message of a long conversation is one field: messages[3].x and messages[5].x.
        for (const name of new Set(rec.droppedFields.map((f) => String(f).replace(/\[\d+\]/g, "[]")))) this.leftOut.set(name, (this.leftOut.get(name) || 0) + 1);
      }
    }
    return this;
  }

  // `later`: the sums of the records that follow. They stay as they are.
  add(later) {
    for (const [key, m] of later.models) {
      if (!this.models.has(key)) this.models.set(key, { ...m, latencies: [] });
      append(this.models.get(key).latencies, m.latencies);
    }
    for (const [id, r] of later.roles) {
      const role = this.#role(id);
      role.requests += r.requests;
      for (const [key, latencies] of r.models) {
        if (!role.models.has(key)) role.models.set(key, []);
        append(role.models.get(key), latencies);
      }
      append(role.tokensIn, r.tokensIn);
      append(role.tokensOut, r.tokensOut);
    }
    addCounts(this.skips, later.skips);
    for (const [id, counts] of Object.entries(later.skipsByProvider)) addCounts((this.skipsByProvider[id] ||= {}), counts);
    this.skipsTotal += later.skipsTotal;
    append(this.skipsPerAnswer, later.skipsPerAnswer);
    addCounts(this.tried, later.tried);
    for (const id of later.answeredBy) {
      this.answeredBy.add(id);
      delete this.refusals[id];
    }
    for (const [id, list] of Object.entries(later.refusals)) append((this.refusals[id] ||= []), list);
    for (const [name, n] of later.leftOut) this.leftOut.set(name, (this.leftOut.get(name) || 0) + n);
    this.leftOutRequests += later.leftOutRequests;
  }
}

function append(list, more) {
  for (const x of more) list.push(x);
}

function addCounts(counts, more) {
  for (const [id, n] of Object.entries(more)) counts[id] = (counts[id] || 0) + n;
}

const BLOCK = 128;
// By its first record, each full block of records and its sums. It goes when the audit log lets go of that record.
const blocks = new WeakMap();
// The latest shorter pieces, by their first record: the start of each window and the end of the log.
const pieces = new Map();
const MAX_PIECES = 16;

// Cuts the records into blocks, and counts only those not counted before. The windows of the pages all end at the
// newest record, so they share their blocks: a window that starts inside one has a shorter piece up to the next.
function* blocksOf(records) {
  const isAt = (block, i) => Boolean(block) && block.records.every((r, k) => r === records[i + k]);
  for (let i = 0; i < records.length; ) {
    const first = records[i];
    let block = blocks.get(first);
    if (!isAt(block, i)) {
      blocks.delete(first); // a record with an earlier time came in between
      let end = i + 1;
      while (end < records.length && end < i + BLOCK && !blocks.has(records[end])) end += 1;
      block = pieces.get(first);
      if (!isAt(block, i) || block.records.length !== end - i) {
        const mine = records.slice(i, end);
        block = { records: mine, sums: new Sums().addRecords(mine) };
      }
      pieces.delete(first);
      if (block.records.length === BLOCK) blocks.set(first, block);
      else pieces.set(first, block);
      if (pieces.size > MAX_PIECES) pieces.delete(pieces.keys().next().value);
    }
    yield block;
    i += block.records.length;
  }
}

// Sums are kept only while everyone sums up the same records: those of requests, without the lines about one try of a
// request that gfr-4y7 adds.
const requestsOf = (records) => records.filter((r) => !r.attemptOnly);

function sumUp(records) {
  const sums = new Sums();
  for (const block of blocksOf(records)) sums.add(block.sums);
  return sums;
}

// Why models were passed over: per reason, and per provider and reason.
export function groupSkips(records, sums = sumUp(records)) {
  const rows = (map, labels) =>
    Object.entries(map)
      .map(([id, count]) => ({ id, count, ...labels[id] }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return {
    total: sums.skipsTotal,
    medianPerAnswer: median(sums.skipsPerAnswer),
    groups: rows(sums.skips, SKIP_GROUPS),
    tried: rows(sums.tried, TRIED_GROUPS),
    byProvider: sums.skipsByProvider,
    refusals: sums.refusals,
  };
}

// ---------------------------------------------------------------- reading the audit log

export function recordMs(rec) {
  if (Number.isFinite(rec && rec.atMs)) return rec.atMs;
  const t = Date.parse(rec && rec.at);
  return Number.isFinite(t) ? t : NaN;
}

// The last 7 days of audit records and how far back they reach. AuditStore.scan() (gfr-g3i) also reads the rotated
// file but returns nothing older than it was asked for, and says when it has read the whole log (startKnown).
// Without it only the current file is read, and the coverage says so.
export function readAuditWindow(auditStore, nowMs = Date.now()) {
  const sinceMs = nowMs - WINDOWS.at(-1).ms;
  let records;
  let wholeLog;
  let startKnown = true;
  if (typeof auditStore.scan === "function") {
    const r = auditStore.scan({ sinceMs });
    records = r.records;
    wholeLog = Boolean(r.coverage && r.coverage.complete);
    startKnown = Boolean(r.coverage && r.coverage.wholeLog);
  } else {
    records = auditStore.readAll(Number.MAX_SAFE_INTEGER);
    wholeLog = !(auditStore.auditFilePath && fs.existsSync(`${auditStore.auditFilePath}.1`));
  }
  const timed = [];
  let inOrder = true;
  let before = -Infinity;
  for (const r of records) {
    const ms = recordMs(r);
    if (!Number.isFinite(ms)) continue;
    if (ms < before) inOrder = false;
    before = ms;
    timed.push(r);
  }
  if (!inOrder) timed.sort((a, b) => recordMs(a) - recordMs(b));
  const oldestMs = timed.length ? recordMs(timed[0]) : null;
  return { records: recordsSince(timed, sinceMs), oldestMs, wholeLog, startKnown };
}

// The records at or after a time, of records in the order of time.
function recordsSince(records, sinceMs) {
  let from = 0;
  let to = records.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    if (recordMs(records[mid]) < sinceMs) from = mid + 1;
    else to = mid;
  }
  return records.slice(from);
}

// Each reading goes over the whole window, but over lines and sums that were kept: only new lines cost real time.
export class AuditWindowReader {
  constructor(auditStore) {
    this.auditStore = auditStore;
    this.preparing = null;
  }

  // Await this before read(). It does the long part, such as the first reading, in short steps, and the router serves
  // others in between. It only saves time: read() finds the same without it.
  prepare(nowMs = Date.now()) {
    this.preparing ||= this.#prepare(nowMs).finally(() => (this.preparing = null));
    return this.preparing;
  }

  async #prepare(nowMs) {
    if (typeof this.auditStore.readAhead !== "function") return;
    const steps = new ShortSteps();
    await this.auditStore.readAhead({ sinceMs: nowMs - WINDOWS.at(-1).ms, steps });
    for (const _ of blocksOf(requestsOf(this.read(nowMs).records))) if (steps.isOver()) await steps.next();
  }

  read(nowMs = Date.now()) {
    return readAuditWindow(this.auditStore, nowMs);
  }
}

// complete: every request of the window is counted. Otherwise countedFrom is where the count really starts.
export function windowCoverage({ sinceMs, oldestMs, wholeLog, startKnown = true }) {
  if (oldestMs !== null && oldestMs <= sinceMs) return { complete: true, reason: null, countedFrom: null };
  if (wholeLog && !startKnown) return { complete: true, reason: null, countedFrom: null };
  const countedFrom = oldestMs === null ? null : new Date(oldestMs).toISOString();
  if (wholeLog) return { complete: true, reason: oldestMs === null ? "no-history" : "history-starts", countedFrom };
  return { complete: false, reason: "older-records-moved", countedFrom };
}

export function summarizeWindow(records, { id, label, sinceMs, coverage, providerNames = {} }) {
  const lines = records.filter((r) => recordMs(r) >= sinceMs);
  const inWindow = lines.filter((r) => !r.attemptOnly); // one line for each request
  const answered = inWindow.filter((r) => r.status === "ok");
  const statusCount = (s) => inWindow.filter((r) => r.status === s).length;

  const sums = sumUp(inWindow);
  const models = [...sums.models.values()];
  const providers = new Map();
  for (const m of models) providers.set(m.providerId, (providers.get(m.providerId) || 0) + m.latencies.length);

  const roles = [...CREW, ...OTHER_SENDERS].map((role) => {
    const { requests, models: used, tokensIn, tokensOut } = sums.roles.get(role.id) || { requests: 0, models: new Map(), tokensIn: [], tokensOut: [] };
    const modelsUsed = [...used]
      .map(([model, lat]) => ({ model, requests: lat.length, medianWaitMs: median(lat) }))
      .sort((a, b) => b.requests - a.requests || a.model.localeCompare(b.model));
    return {
      id: role.id,
      requests,
      answered: modelsUsed.reduce((n, m) => n + m.requests, 0),
      models: modelsUsed,
      tokensInMedian: median(tokensIn),
      tokensInP90: percentile(tokensIn, 0.9),
      tokensOutMedian: median(tokensOut),
      tokensIn,
    };
  });

  const unanswered = inWindow.filter((r) => r.status !== "ok");
  const spent = lines.reduce((sum, r) => sum + (Number(r.costUsd) || 0), 0);
  return {
    id,
    label,
    since: new Date(sinceMs).toISOString(),
    coverage,
    requests: inWindow.length,
    answered: answered.length,
    noModelFree: statusCount("exhausted"),
    blockedByRule: statusCount("blocked"),
    cancelled: statusCount("cancelled"),
    failed: unanswered.length - statusCount("exhausted") - statusCount("blocked") - statusCount("cancelled"),
    answeredPct: inWindow.length ? Math.floor((answered.length / inWindow.length) * 100) : null,
    medianWaitMs: median(answered.map((r) => r.latencyMs)),
    costUsd: Number(spent.toFixed(6)),
    byProvider: [...providers]
      .map(([pid, n]) => ({ id: pid, name: providerNames[pid] || pid, requests: n, sharePct: (n / answered.length) * 100 }))
      .sort((a, b) => b.requests - a.requests || a.id.localeCompare(b.id)),
    byModel: models
      .map(({ latencies, ...m }) => ({ ...m, requests: latencies.length, medianWaitMs: median(latencies) }))
      .sort((a, b) => b.requests - a.requests),
    roles,
    skips: groupSkips(inWindow, sums),
    leftOut: leftOutFields(sums),
    latest: inWindow.slice(-12).reverse().map(requestRow),
    unanswered: unanswered.slice(-50).reverse().map(requestRow),
    unansweredTotal: unanswered.length,
  };
}

// Which fields of the requests a provider did not get, and in how many requests each; most often first.
function leftOutFields({ leftOut, leftOutRequests }) {
  const fields = [...leftOut].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { requests: leftOutRequests, total: fields.length, fields: fields.slice(0, 5) };
}

function requestRow(r) {
  const last = classifyStep(parseTrailStep((r.failoverTrail || []).at(-1)).reason);
  return {
    at: r.at || new Date(recordMs(r)).toISOString(),
    project: r.project || null,
    role: roleOfAgent(r.agent, r.job),
    agent: r.agent || null,
    providerId: r.providerId || null,
    modelId: r.modelId || null,
    requestedModel: r.requestedModel || null,
    // "Asked for X, served by Y, because ...", unless the model that was asked for answered.
    preference: r.preference && r.preference.servedBy !== r.preference.askedFor ? r.preference.why : null,
    status: r.status || "unknown",
    waitMs: r.status === "ok" ? r.latencyMs : null,
    lastReason: r.status === "ok" || !(r.failoverTrail || []).length ? null : (SKIP_GROUPS[last.group] && last.kind === "skipped" ? SKIP_GROUPS[last.group].label : (TRIED_GROUPS[last.group] || {}).label) || null,
  };
}

// ---------------------------------------------------------------- free headroom per provider

// What is left of the free quota today. `left` is null when the provider doesn't say.
export function headroomOf(provider, { ledgerState = {}, cloudflare = {}, nowMs = Date.now() } = {}) {
  if (!provider.configured) return { unit: null, left: null, total: null, used: null, model: null, resetsAtMs: null, asOf: null };
  if (provider.id === "cloudflare") {
    const total = cloudflare.neuronWatermarkCap ?? null;
    const used = cloudflare.neuronsUsedToday ?? null;
    return {
      unit: "allowance",
      left: total === null || used === null ? null : Math.max(0, Math.floor(total - used)),
      total,
      used,
      model: null,
      resetsAtMs: cloudflare.resetsAtMs ?? null,
      asOf: null,
    };
  }
  const header = provider.remainingRequestsHeader;
  const n = header === null || header === undefined || String(header).trim() === "" ? NaN : Number(header);
  const resetAt = ledgerState.resetRequestsAtMs || null;
  // A count whose reset has passed says nothing about now.
  const model = ledgerState.remainingRequestsModel || null;
  const known = model !== null && Number.isFinite(n) && n >= 0 && !(resetAt && resetAt <= nowMs);
  // These limits are per model: the count belongs to the model whose answer carried it. Without that model
  // (a ledger written before it was kept) the count says nothing.
  return {
    unit: "requests",
    left: known ? n : null,
    total: null,
    used: null,
    model: known ? model : null,
    resetsAtMs: known ? resetAt : null,
    asOf: known ? ledgerState.remainingRequestsAt || null : null,
  };
}

// How many of a role's real requests would have fitted this model, and how many of those the quota left covers.
export function fittingRequests({ model, role, headroom }) {
  const limit = promptLimit(model);
  const out = role.tokensOutMedian || 0;
  const fits = role.tokensIn.filter((t) => limit === null || t + (model.providerId === "groq" ? 0 : out) <= limit);
  let covered = null;
  if (headroom.left !== null) {
    if (headroom.unit === "allowance") {
      const typical = median(fits);
      covered = typical === null ? 0 : Math.min(fits.length, Math.floor(headroom.left / estimateCloudflareNeurons(model, typical, out)));
    } else {
      covered = Math.min(fits.length, headroom.left);
    }
  }
  return { fits: fits.length, of: role.tokensIn.length, covered, limit };
}

// ---------------------------------------------------------------- providers

export function plainCooldownReason(reason) {
  const r = String(reason || "");
  const retry = r.match(/^http-429\(retry-(\d+)s\)/);
  if (retry) {
    const s = Number(retry[1]);
    const wait = s >= 7200 ? `${Math.round(s / 3600)} hours` : s >= 120 ? `${Math.round(s / 60)} minutes` : `${s} seconds`;
    return `over its limit (HTTP 429), told to wait ${wait}`;
  }
  if (r === OUT_OF_SERVICE_REASON) return "taken out of service by the provider";
  const http = r.match(/^http-(\d{3})/);
  if (http) {
    if (http[1] === "429") return "over its limit (HTTP 429)";
    return Number(http[1]) >= 500 ? `provider error (HTTP ${http[1]})` : `request refused (HTTP ${http[1]})`;
  }
  if (/^network/.test(r)) return "no connection, or no answer in time";
  return r ? "an answer that broke off" : null;
}

// What makes a provider refuse everything, whichever model is asked: the key, the account or the bill.
const PROVIDER_WIDE = new Set(["permission", "account-blocked", "payment-required"]);
const isProviderWide = (r) => PROVIDER_WIDE.has(r.kind) || r.status === 401 || r.status === 402 || (r.status === 403 && !r.kind);

// Why a provider as a whole refuses, or null. One refused model says nothing about the others (its own line in the
// model list says it), and neither does one old refusal: only a repeated or recent one, or one for every model.
function refusalOf(provider, status, window, offered, nowMs) {
  if (!provider.configured) return null;
  const logged = (window.skips.refusals[provider.id] || []).map((r) => ({ ...r, kind: r.why }));
  // What the router itself remembers, with the provider's own reason. An answer clears it there.
  const recorded = (status.problemsToSolve || []).filter((r) => r.providerId === provider.id);
  const wide = logged.filter(isProviderWide);
  const lastWideMs = Math.max(-Infinity, ...wide.map((r) => r.atMs), ...recorded.filter(isProviderWide).map((r) => Date.parse(r.lastAt) || -Infinity));
  const wideCount = Math.max(wide.length, recorded.filter(isProviderWide).reduce((n, r) => n + (r.count || 1), 0));
  const refused = new Set([...logged.map((r) => r.modelId), ...recorded.map((r) => r.compositeId.slice(provider.id.length + 1))]);
  const allModels = offered.length > 0 && offered.every((m) => refused.has(m.id));
  if (!allModels && !(wideCount >= 2 || nowMs - lastWideMs < HOUR)) return null;
  const count = logged.length || null;
  const told = recorded.find(isProviderWide) || recorded[0];
  if (told) return { count, status: told.status ?? null, message: told.message || null, hint: told.hint || null, recorded: true };
  const statuses = {};
  for (const r of logged) statuses[r.status] = (statuses[r.status] || 0) + 1;
  return { count, status: Number(Object.entries(statuses).sort((a, b) => b[1] - a[1])[0][0]), message: null, hint: null, recorded: false };
}

export function providerCards({ status, window, catalogue, isRetired = () => false, ledgerProviders = {}, nowMs = Date.now() }) {
  // Free models whose answer named a cost. The router uses none of them until a person clears it.
  const charges = status.unexpectedCharges || [];
  return status.providers.map((p) => {
    const headroom = headroomOf(p, { ledgerState: ledgerProviders[p.id], cloudflare: status.cloudflare, nowMs });
    const models = catalogue
      .filter((m) => m.providerId === p.id)
      .map((m) => {
        const live = p.models.find((x) => x.id === m.id) || {};
        return {
          id: m.id,
          compositeId: m.compositeId,
          contextWindow: m.contextWindow || null,
          retired: Boolean(isRetired(p.id, m.id)),
          refused: Boolean(live.refusal && live.refusal.needsAction),
          notFree: Boolean(live.excludedFromFreeRings),
          stopped: charges.some((c) => c.compositeId === m.compositeId),
          coolingSec: live.cooldownSec || 0,
          coolingWhy: live.cooldown ? plainCooldownReason(live.cooldown.reason) : null,
          // The provider named a later time than the router waits.
          providerSaysAt: live.cooldown && Date.parse(live.cooldown.namedResetAtIso) > live.cooldown.untilMs + 1000 ? live.cooldown.namedResetAtIso : null,
          outOfService: live.outOfServiceUntilMs > nowMs,
        };
      });
    const usable = models.filter((m) => !m.retired && !m.notFree && !m.stopped);
    // From the ledger, not from the models above: a model that left the catalogue has still cost money.
    const stopped = charges
      .filter((c) => c.providerId === p.id)
      .map(({ compositeId, modelId, costUsd, count, lastAt, answeredBy }) => ({ compositeId, model: modelId, costUsd, count, lastAt, answeredBy: answeredBy || null }));
    const refusal = refusalOf(p, status, window, models.filter((m) => !m.retired && !m.stopped), nowMs);
    const answered = (window.byProvider.find((x) => x.id === p.id) || {}).requests || 0;
    // Resting: every model that could answer is resting.
    const restSec = usable.length ? Math.min(...usable.map((m) => m.coolingSec)) : 0;
    const firstBack = usable.find((m) => m.coolingSec === restSec);
    const limit = p.headerReset;
    // A count of 0 for one model does not rule out the provider's others.
    const outOfQuota = Boolean(p.quotaExhaustedUntilReset) || (headroom.left === 0 && (headroom.unit === "allowance" || usable.length === 1));

    let group;
    if (!p.configured) group = "needs-key";
    else if (refusal) group = "attention";
    else if (usable.length === 0) group = models.some((m) => m.stopped && !m.retired) ? "stopped" : "off";
    else if (outOfQuota || restSec > 0) group = "waiting";
    else if (p.requestsToday > 0 || answered > 0) group = "in-use";
    else group = "unused";

    const skips = Object.entries(window.skips.byProvider[p.id] || {}).sort((a, b) => b[1] - a[1]);
    return {
      id: p.id,
      name: shortName(p),
      fullName: p.name,
      group,
      configured: p.configured,
      keyless: p.authMode === "keyless",
      trainsOnData: p.trainsOnData,
      requestsToday: p.requestsToday,
      answered,
      headroom,
      outOfQuota,
      restSec,
      // The reason of the model that is back first: another model's reason is not the provider's.
      restReason: p.quotaExhaustedUntilReset ? "the free quota is used up" : restSec > 0 ? firstBack.coolingWhy || plainCooldownReason(p.lastCooldownReason) : null,
      refusal,
      topSkip: skips.length ? { ...SKIP_GROUPS[skips[0][0]], id: skips[0][0], count: skips[0][1] } : null,
      models,
      usableModels: usable.length,
      stopped,
      // Each resting model with its own wait. A used-up daily allowance is one wait for all, and a refusal doesn't end by waiting.
      // A rest under a minute is over before it is read, and would push the long ones out of sight: only the model list has it.
      waits: !p.configured || p.quotaExhaustedUntilReset
        ? []
        : usable
            .filter((m) => m.coolingSec > 0 && !m.refused && (m.coolingSec >= 60 || m.outOfService))
            .map((m) => ({ model: m.id, sec: m.coolingSec, why: m.coolingWhy, outOfService: m.outOfService }))
            .sort((a, b) => b.outOfService - a.outOfService || a.sec - b.sec),
      // A limit the provider reported for one model, while that model can still be used. Under a minute it is over before it is read.
      limitReset: p.configured && limit && limit.modelId && limit.atMs - nowMs >= 60000 && usable.some((m) => m.id === limit.modelId && !m.coolingSec)
        ? { model: limit.modelId, atMs: limit.atMs }
        : null,
      signupUrl: p.signupUrl || null,
      quotaRule: p.resetScheduleLabel || null,
      keyNote: p.keyNote || null,
      refusedModels: models.filter((m) => m.refused).length,
    };
  });
}

// ---------------------------------------------------------------- models per role

const stageRows = (tested) =>
  Object.entries(tested.stages).map(([stage, { label, score, low, high, runs, provisional }]) => ({ stage, label, score, low, high, runs, provisional }));

// Which model really answered the role's requests since the operator chose one.
function choiceUse(records, roleId, choice) {
  const sinceMs = Date.parse(choice.setAt || "");
  const role = sumUp(requestsOf(Number.isFinite(sinceMs) ? recordsSince(records, sinceMs) : records)).roles.get(roleId);
  const counts = new Map([...(role ? role.models : [])].map(([model, latencies]) => [model, latencies.length]));
  const top = [...counts].sort((a, b) => b[1] - a[1])[0] || null;
  return { answered: [...counts.values()].reduce((n, c) => n + c, 0), byChoice: counts.get(choice.model) || 0, mostUsed: top ? top[0] : null };
}

function modelFacts(compositeId, { catalogue, scores, cards }) {
  const m = catalogue.find((x) => x.compositeId === compositeId);
  const tested = scores[compositeId] || null;
  const card = cards.find((c) => compositeId.startsWith(`${c.id}/`)) || null;
  return {
    model: compositeId,
    modelId: m ? m.id : compositeId.slice(compositeId.indexOf("/") + 1),
    providerId: card ? card.id : null,
    providerName: card ? card.name : null,
    contextWindow: m ? m.contextWindow || null : null,
    promptLimit: m ? promptLimit(m) : null,
    trainsOnData: card ? card.trainsOnData : null,
    scores: tested ? stageRows(tested) : [],
    testSpeedSec: tested && tested.speed ? tested.speed.seconds : null,
  };
}

export function roleRows({ window, longWindow, catalogue, scores, cards, choices = {}, records = [] }) {
  const ready = (m) => {
    const card = cards.find((c) => c.id === m.providerId);
    if (!card || !["in-use", "unused"].includes(card.group)) return false;
    const mine = card.models.find((x) => x.id === m.id);
    return Boolean(mine) && !mine.retired && !mine.refused && !mine.notFree && !mine.stopped && isInGeneralRing(m.providerId, m.id);
  };
  const restOf = (m) => cards.find((c) => c.id === m.providerId).models.find((x) => x.id === m.id).coolingSec;
  return CREW.map((role) => {
    const now = window.roles.find((r) => r.id === role.id);
    const longer = longWindow.roles.find((r) => r.id === role.id);
    const basis = now.answered > 0 ? { ...now, window: window.id } : longer.answered > 0 ? { ...longer, window: longWindow.id } : null;
    const used = basis ? basis.models[0] : null;
    const choice = choices[role.id] || null;
    const currentId = choice ? choice.model : used ? used.model : null;
    const usage = basis && currentId ? basis.models.find((m) => m.model === currentId) || null : null;
    const facts = { catalogue, scores, cards };
    const current = currentId
      ? {
          ...modelFacts(currentId, facts),
          chosen: Boolean(choice),
          setAt: choice ? choice.setAt : null,
          medianWaitMs: usage ? usage.medianWaitMs : null,
          jobScore: jobScore(scores[currentId], role.tests),
          use: choice ? choiceUse(records, role.id, choice) : null,
        }
      : null;

    const need = basis ? basis.tokensInP90 : null;
    const options = catalogue
      .filter((m) => ready(m) && m.compositeId !== currentId)
      .map((m) => {
        const limit = promptLimit(m);
        const inUse = longWindow.byModel.find((x) => `${x.providerId}/${x.modelId}` === m.compositeId);
        return {
          ...modelFacts(m.compositeId, facts),
          medianWaitMs: inUse ? inUse.medianWaitMs : null,
          jobScore: jobScore(scores[m.compositeId], role.tests),
          compared: compareScores(scores[m.compositeId], scores[currentId], role.tests),
          restSec: restOf(m),
          fitsMostJobs: need === null || limit === null ? null : need <= limit,
        };
      })
      .map((o) => ({ ...o, recommended: Boolean(o.compared && o.compared.better && !o.trainsOnData && o.fitsMostJobs !== false && !o.restSec) }))
      .sort((a, b) => (b.jobScore ? 1 : 0) - (a.jobScore ? 1 : 0) || a.modelId.localeCompare(b.modelId));
    // Better: scored higher than the current model on tests both took, no training on data, big enough and not resting.
    // Most shared tests first, then the bigger gain. A current model without a score is never called worse.
    const better =
      options
        .filter((o) => o.recommended)
        .sort((a, b) => b.compared.stages.length - a.compared.stages.length || b.compared.score - a.compared.score)[0] || null;
    return {
      id: role.id,
      tests: role.tests,
      requests: basis ? basis.requests : 0,
      window: basis ? basis.window : null,
      tokensInP90: need,
      current,
      better: better ? better.model : null,
      options,
    };
  });
}

// ---------------------------------------------------------------- opportunities

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const lastPart = (id) => String(id).split("/").pop();
const listOf = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

// Where more free use is possible, best first. Every sentence is made from counted requests.
export function findOpportunities({ window, cards, catalogue, roles }) {
  const out = [];
  const isStopped = (compositeId) => cards.some((c) => c.stopped.some((s) => s.compositeId === compositeId));

  // 1. Free quota that is known, unused, and that real jobs would have fitted.
  for (const card of cards) {
    if (!["in-use", "unused"].includes(card.group) || card.trainsOnData || !(card.headroom.left > 0)) continue;
    const share = window.answered ? card.answered / window.answered : 0;
    if (share >= 0.05) continue;
    let best = null;
    for (const model of catalogue.filter((m) => m.providerId === card.id && isInGeneralRing(m.providerId, m.id))) {
      const mine = card.models.find((x) => x.id === model.id);
      if (!mine || mine.retired || mine.refused || mine.notFree || mine.stopped || mine.coolingSec > 0) continue;
      if (card.headroom.unit === "requests" && card.headroom.model !== model.id) continue; // nothing known about this one
      for (const role of window.roles) {
        const crew = crewRole(role.id);
        if (!crew) continue;
        const current = roles.find((r) => r.id === role.id)?.current;
        if (current && current.model === model.compositeId) continue;
        const fit = fittingRequests({ model, role, headroom: card.headroom });
        if (fit.covered > 0 && (!best || fit.covered > best.fit.covered)) best = { model, crew, fit };
      }
    }
    if (!best) continue;
    const { model, crew, fit } = best;
    const left = card.headroom.unit === "allowance"
      ? `${plural(card.headroom.left, "unit")} of its daily allowance`
      : `${plural(card.headroom.left, "request")} on ${lastPart(model.id)}`;
    out.push({
      id: `room-${card.id}`,
      kind: "room",
      icon: "coin",
      covered: fit.covered,
      title: `${card.name} has ${left} left today`,
      text: `${plural(fit.fits, "request")} of ${fit.of.toLocaleString("en-US")} from ${crew.label} in this period were small enough for it. What is left covers ${fit.covered.toLocaleString("en-US")} of them. Bigger ones keep going where they go now.`,
      action: { label: `Compare ${lastPart(model.id)} for ${crew.jobs}`, page: "models", role: crew.id, model: model.compositeId },
    });
  }
  out.sort((a, b) => b.covered - a.covered);

  // 2. A role whose model scored lower than another free model on the same tests.
  const upgrades = roles
    .filter((r) => r.better && r.window === window.id && !r.current.chosen)
    .sort((a, b) => b.requests - a.requests);
  if (upgrades.length > 0) {
    const r = upgrades[0];
    const crew = crewRole(r.id);
    const o = r.options.find((x) => x.model === r.better);
    out.push({
      id: `better-${r.id}`,
      kind: "better",
      icon: "chip",
      title: `${crew.label} could use a model that scored better`,
      text: `On the ${o.compared.stages.length === 1 ? "one test" : `${o.compared.stages.length} tests`} for this job that both took (${listOf(o.compared.stages)}), ${lastPart(o.modelId)} scored ${o.compared.score} of 100 and ${lastPart(r.current.modelId)}, ${isStopped(r.current.model) ? "used until it was stopped" : "used now"}, ${o.compared.currentScore}.`,
      // offered: the page proposes this model, the operator did not pick it. The Models page takes it back when the recommendation goes.
      action: { label: `Compare ${lastPart(o.modelId)} for ${crew.jobs}`, page: "models", role: r.id, model: r.better, offered: true },
    });
  }

  // 3. A provider that has a key and refuses.
  for (const card of cards.filter((c) => c.refusal)) {
    out.push({
      id: `refused-${card.id}`,
      kind: "refused",
      icon: "warning",
      title: `${card.name} refuses requests`,
      text: refusalText(card),
      action: { label: `See ${card.name}`, page: "providers", provider: card.id },
    });
  }

  // 4. Requests nobody answered.
  if (window.noModelFree > 0) {
    out.push({
      id: "unanswered",
      kind: "unanswered",
      icon: "error",
      title: `${plural(window.noModelFree, "request")} found no free model`,
      text: "Every model they could use was resting, refused or unsuitable at that moment. Traffic lists them with the reason.",
      action: { label: "List the unanswered requests", page: "traffic", unanswered: true },
    });
  }

  // 5. Keys that are set but held back because the provider may train on the data.
  const held = cards.filter((c) => c.group === "unused" && c.trainsOnData);
  if (held.length > 0) {
    out.push({
      id: "held-back",
      kind: "held-back",
      icon: "lock",
      title: `${listOf(held.map((c) => c.name))} ${held.length === 1 ? "is" : "are"} held back`,
      text: `${held.length === 1 ? "It has" : "They have"} a key but may train on your data, so the router tries ${held.length === 1 ? "it" : "them"} last. ${quotaLeftText(held)}`,
      action: { label: "Review project policy", page: "more/policy" },
    });
  }
  return out.map(({ covered, ...o }) => o);
}

function quotaLeftText(cards) {
  // What is left on a stopped model is no use to anyone.
  const isKnown = (c) => c.headroom.left !== null && !c.stopped.some((s) => s.model === c.headroom.model);
  const told = cards.filter(isKnown);
  const silent = cards.filter((c) => !isKnown(c));
  const parts = told.map((c) => `${c.name} has ${plural(c.headroom.left, "request")} left on ${lastPart(c.headroom.model)}.`);
  if (silent.length > 0) parts.push(`How much free quota is left${told.length ? ` at ${listOf(silent.map((c) => c.name))}` : ""} is not known.`);
  return parts.join(" ");
}

export function refusalText(card) {
  const r = card.refusal;
  if (!r) return null;
  const http = r.status ? ` with HTTP ${r.status}` : "";
  const count = r.count ? `It refused ${plural(r.count, "request")} in this period${http}.` : `It refuses${http}.`;
  if (!r.recorded) return `${count} The router did not record the provider's reason.`;
  const parts = [count];
  if (r.message) parts.push(`The provider says: "${r.message}"`);
  if (r.hint) parts.push(`${r.hint.charAt(0).toUpperCase()}${r.hint.slice(1)}${/[.!?]$/.test(r.hint) ? "" : "."}`);
  return parts.join(" ");
}

// ---------------------------------------------------------------- the whole payload

// audit: what readAuditWindow() returns, its records in the order of time.
export function buildCockpitPayload({ status, ledgerProviders, audit, choices, scores, isRetired, inflight = [], nowMs = Date.now() }) {
  const catalogue = listAllAllowlistedModels();
  const providerNames = Object.fromEntries(status.providers.map((p) => [p.id, shortName(p)]));
  const windows = {};
  for (const w of WINDOWS) {
    const sinceMs = nowMs - w.ms;
    windows[w.id] = summarizeWindow(recordsSince(audit.records, sinceMs), {
      ...w,
      sinceMs,
      coverage: windowCoverage({ ...audit, sinceMs }),
      providerNames,
    });
  }
  const day = windows["24h"];
  const cards = providerCards({ status, window: day, catalogue, isRetired, ledgerProviders, nowMs });
  const roles = roleRows({ window: day, longWindow: windows["7d"], catalogue, scores, cards, choices, records: audit.records });
  const opportunities = findOpportunities({ window: day, cards, catalogue, roles });
  // Per-request token lists are only needed for the sums above.
  for (const w of Object.values(windows)) for (const r of w.roles) delete r.tokensIn;
  return {
    schema: 1,
    generatedAt: new Date(nowMs).toISOString(),
    today: {
      utcDate: status.policy.utcDate,
      requests: status.totalsToday.requests,
      costUsd: status.totalsToday.costUsd,
      paidCapUsd: status.paidBudget.enabled ? status.paidBudget.dailyCapUsd : 0,
    },
    crew: [...CREW, ...OTHER_SENDERS].map(({ id, label, jobs, icon }) => ({ id, label, jobs: jobs || null, icon })),
    windows,
    // The day lies inside the week, so equal counts mean the same requests.
    weekAddsNothing: windows["7d"].requests === day.requests,
    providers: cards.map((c) => ({ ...c, refusalText: refusalText(c) })),
    roles,
    opportunities,
    inflight: inflight.map((r) => ({ ...r, role: roleOfAgent(r.agent, r.job) })),
    testedModels: Object.values(scores).map((m) => ({
      model: m.model,
      stages: stageRows(m),
      speed: m.speed,
      unfinished: m.unfinished,
    })),
    modelListsSyncedAt: status.discoveryLastSyncedAt || null,
  };
}
