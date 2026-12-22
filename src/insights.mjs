// src/insights.mjs — Turns the audit log, the quota ledger and the catalogue into what the cockpit's four pages say.
// Pure functions over real records: nothing here sends a request, and a number that is not recorded is null
// ("not known"), never a guess.
import fs from "node:fs";
import { estimateCloudflareNeurons, listAllAllowlistedModels } from "./catalog.mjs";
import { CREW, OTHER_SENDERS, crewRole, roleOfAgent } from "./crew.mjs";
import { averageScore } from "./model-scores.mjs";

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
// The router sends no prompt above this size to Groq (see precheckCandidate in router.mjs).
export const GROQ_MAX_PROMPT_TOKENS = 11000;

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
  other: { label: "Another reason", icon: "info", why: "A reason this page doesn't know yet." },
};

export const TRIED_GROUPS = {
  limited: { label: "Tried: over its limit", icon: "clock" },
  refused: { label: "Tried: refused by the provider", icon: "close" },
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
    return { kind: "skipped", group: "other" };
  }
  if (/fallback-direct/.test(r)) return { kind: "note", group: "gateway" }; // same provider, asked directly next
  if (/^cf-10k-neurons-exhausted|^http-429/.test(r)) return { kind: "tried", group: "limited" };
  if (/^http-(401|402|403|404)/.test(r)) return { kind: "tried", group: "refused", status: Number(r.slice(5, 8)) };
  if (/^client-/.test(r)) return { kind: "tried", group: "client-left" };
  if (/^http-5|^network|^stream|^idle|^upstream|^timeout|^empty|^incomplete|^broken/.test(r)) return { kind: "tried", group: "provider-error" };
  return { kind: "tried", group: "other" };
}

export function median(values) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

export function percentile(values, p) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
}

// Counts why models were passed over: per reason, and per provider and reason.
export function groupSkips(records) {
  const counts = {};
  const tried = {};
  const byProvider = {};
  const refusals = {};
  const perRequest = [];
  let total = 0;
  // The same few steps come back in thousands of requests, and the router waits while this runs.
  const seen = new Map();
  const read = (step) => {
    if (!seen.has(step)) {
      const { providerId, reason } = parseTrailStep(step);
      seen.set(step, { providerId, c: classifyStep(reason) });
    }
    return seen.get(step);
  };
  for (const rec of records) {
    let here = 0;
    for (const step of Array.isArray(rec.failoverTrail) ? rec.failoverTrail : []) {
      const { providerId, c } = read(step);
      if (c.kind === "note") continue;
      if (c.kind === "tried") {
        tried[c.group] = (tried[c.group] || 0) + 1;
        if (c.group === "refused") {
          const r = (refusals[providerId] ||= { count: 0, statuses: {}, lastAt: null });
          r.count += 1;
          r.statuses[c.status] = (r.statuses[c.status] || 0) + 1;
          r.lastAt = rec.at || r.lastAt;
        }
        continue;
      }
      here += 1;
      counts[c.group] = (counts[c.group] || 0) + 1;
      const p = (byProvider[providerId] ||= {});
      p[c.group] = (p[c.group] || 0) + 1;
    }
    total += here;
    if (rec.status === "ok") perRequest.push(here);
  }
  const rows = (map, labels) =>
    Object.entries(map)
      .map(([id, count]) => ({ id, count, ...labels[id] }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return {
    total,
    medianPerAnswer: median(perRequest),
    groups: rows(counts, SKIP_GROUPS),
    tried: rows(tried, TRIED_GROUPS),
    byProvider,
    refusals,
  };
}

// ---------------------------------------------------------------- reading the audit log

export function recordMs(rec) {
  if (Number.isFinite(rec && rec.atMs)) return rec.atMs;
  const t = Date.parse(rec && rec.at);
  return Number.isFinite(t) ? t : NaN;
}

// The last 7 days of audit records and how far back they reach. AuditStore.scan() (gfr-g3i) also reads the
// rotated file; without it only the current file is read, and the coverage says so.
export function readAuditWindow(auditStore, nowMs = Date.now()) {
  const sinceMs = nowMs - WINDOWS.at(-1).ms;
  let records;
  let wholeLog = null;
  if (typeof auditStore.scan === "function") {
    const r = auditStore.scan({ sinceMs });
    records = r.records;
    if (r.coverage) wholeLog = Boolean(r.coverage.complete);
  } else {
    records = auditStore.readAll(Number.MAX_SAFE_INTEGER);
  }
  if (wholeLog === null) {
    const rotated = Boolean(auditStore.auditFilePath) && fs.existsSync(`${auditStore.auditFilePath}.1`);
    wholeLog = !rotated;
  }
  const timed = records.filter((r) => Number.isFinite(recordMs(r))).sort((a, b) => recordMs(a) - recordMs(b));
  const oldestMs = timed.length ? recordMs(timed[0]) : null;
  return { records: timed.filter((r) => recordMs(r) >= sinceMs), oldestMs, wholeLog };
}

// complete: every request of the window is counted. Otherwise countedFrom is where the count really starts.
export function windowCoverage({ sinceMs, oldestMs, wholeLog }) {
  if (oldestMs !== null && oldestMs <= sinceMs) return { complete: true, reason: null, countedFrom: null };
  const countedFrom = oldestMs === null ? null : new Date(oldestMs).toISOString();
  if (wholeLog) return { complete: true, reason: oldestMs === null ? "no-history" : "history-starts", countedFrom };
  return { complete: false, reason: "older-records-moved", countedFrom };
}

export function summarizeWindow(records, { id, label, sinceMs, coverage, providerNames = {} }) {
  const inWindow = records.filter((r) => recordMs(r) >= sinceMs);
  const answered = inWindow.filter((r) => r.status === "ok");
  const statusCount = (s) => inWindow.filter((r) => r.status === s).length;

  const providers = new Map();
  const models = new Map();
  for (const r of answered) {
    if (!r.providerId) continue;
    providers.set(r.providerId, (providers.get(r.providerId) || 0) + 1);
    const key = `${r.providerId}/${r.modelId}`;
    if (!models.has(key)) models.set(key, { providerId: r.providerId, modelId: r.modelId, latencies: [], trainsOnData: Boolean(r.trainsOnData) });
    models.get(key).latencies.push(r.latencyMs);
  }

  const byRole = {};
  for (const r of inWindow) (byRole[roleOfAgent(r.agent, r.job)] ||= []).push(r);
  const roles = [...CREW, ...OTHER_SENDERS].map((role) => {
    const mine = byRole[role.id] || [];
    const ok = mine.filter((r) => r.status === "ok");
    const used = new Map();
    for (const r of ok) {
      const key = `${r.providerId}/${r.modelId}`;
      if (!used.has(key)) used.set(key, []);
      used.get(key).push(r.latencyMs);
    }
    const modelsUsed = [...used]
      .map(([model, lat]) => ({ model, requests: lat.length, medianWaitMs: median(lat) }))
      .sort((a, b) => b.requests - a.requests || a.model.localeCompare(b.model));
    const tokens = ok.map((r) => r.tokensIn).filter((n) => n > 0);
    return {
      id: role.id,
      requests: mine.length,
      answered: ok.length,
      models: modelsUsed,
      tokensInMedian: median(tokens),
      tokensInP90: percentile(tokens, 0.9),
      tokensOutMedian: median(ok.map((r) => r.tokensOut).filter((n) => n > 0)),
      tokensIn: tokens,
    };
  });

  const unanswered = inWindow.filter((r) => r.status !== "ok");
  const spent = inWindow.reduce((sum, r) => sum + (Number(r.costUsd) || 0), 0);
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
    byModel: [...models.values()]
      .map(({ latencies, ...m }) => ({ ...m, requests: latencies.length, medianWaitMs: median(latencies) }))
      .sort((a, b) => b.requests - a.requests),
    roles,
    skips: groupSkips(inWindow),
    latest: inWindow.slice(-12).reverse().map(requestRow),
    unanswered: unanswered.slice(-50).reverse().map(requestRow),
    unansweredTotal: unanswered.length,
  };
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
  const known = Number.isFinite(n) && n >= 0 && !(resetAt && resetAt <= nowMs);
  // The count belongs to the model that answered last: these limits are per model.
  return {
    unit: "requests",
    left: known ? n : null,
    total: null,
    used: null,
    model: known ? ledgerState.lastUsedModel || null : null,
    resetsAtMs: known ? resetAt : null,
    asOf: known ? ledgerState.lastUsedAt || null : null,
  };
}

// Biggest request (tokens in) a provider's model takes from the router.
export function promptLimit(model) {
  const context = Number(model.contextWindow) || null;
  return model.providerId === "groq" ? Math.min(GROQ_MAX_PROMPT_TOKENS, context || Infinity) : context;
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
  const http = r.match(/^http-(\d{3})/);
  if (http) {
    if (http[1] === "429") return "over its limit (HTTP 429)";
    return Number(http[1]) >= 500 ? `provider error (HTTP ${http[1]})` : `request refused (HTTP ${http[1]})`;
  }
  if (/^network/.test(r)) return "no connection, or no answer in time";
  return r ? "an answer that broke off" : null;
}

function refusalOf(provider, status, window) {
  // gfr-0yl: the router keeps the provider's own reason.
  const all = (status.problemsToSolve || []).filter((r) => r.providerId === provider.id);
  const seen = window.skips.refusals[provider.id] || null;
  const answered = window.byProvider.some((p) => p.id === provider.id);
  // A provider that answers with its other models is in use; the refused model is marked in its list.
  const known = answered ? [] : all;
  if (known.length > 0) {
    const r = known[0];
    return { count: seen ? seen.count : null, status: r.status ?? null, message: r.message || null, hint: r.hint || null, models: known.length, recorded: true };
  }
  if (!seen || answered || !provider.configured) return null;
  const status1 = Object.entries(seen.statuses).sort((a, b) => b[1] - a[1])[0][0];
  return { count: seen.count, status: Number(status1), message: null, hint: null, models: null, recorded: false };
}

export function providerCards({ status, window, catalogue, isRetired = () => false, ledgerProviders = {}, nowMs = Date.now() }) {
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
          coolingSec: live.cooldownSec || 0,
        };
      });
    const usable = models.filter((m) => !m.retired && !m.notFree);
    const refusal = refusalOf(p, status, window);
    const answered = (window.byProvider.find((x) => x.id === p.id) || {}).requests || 0;
    // Resting: every model that could answer is resting.
    const restSec = usable.length ? Math.min(...usable.map((m) => m.coolingSec)) : 0;
    // A count of 0 for one model does not rule out the provider's others.
    const outOfQuota = Boolean(p.quotaExhaustedUntilReset) || (headroom.left === 0 && (headroom.unit === "allowance" || usable.length === 1));

    let group;
    if (!p.configured) group = "needs-key";
    else if (refusal) group = "attention";
    else if (usable.length === 0) group = "off";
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
      restReason: restSec > 0 || outOfQuota ? plainCooldownReason(p.lastCooldownReason) : null,
      refusal,
      topSkip: skips.length ? { ...SKIP_GROUPS[skips[0][0]], id: skips[0][0], count: skips[0][1] } : null,
      models,
      usableModels: usable.length,
      restingModels: usable.filter((m) => m.coolingSec > 0).length,
      signupUrl: p.signupUrl || null,
      quotaRule: p.resetScheduleLabel || null,
      keyNote: p.keyNote || null,
      refusedModels: models.filter((m) => m.refused).length,
    };
  });
}

// ---------------------------------------------------------------- models per role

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
    scores: tested ? Object.entries(tested.stages).map(([stage, s]) => ({ stage, label: s.label, score: s.score })) : [],
    testSpeedSec: tested && tested.speed ? tested.speed.seconds : null,
  };
}

export function roleRows({ window, longWindow, catalogue, scores, cards, choices = {} }) {
  const ready = (m) => {
    const card = cards.find((c) => c.id === m.providerId);
    if (!card || !["in-use", "unused"].includes(card.group)) return false;
    const mine = card.models.find((x) => x.id === m.id);
    return Boolean(mine) && !mine.retired && !mine.refused && !mine.notFree;
  };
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
          jobScore: averageScore(scores[currentId], role.tests),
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
          jobScore: averageScore(scores[m.compositeId], role.tests),
          fitsMostJobs: need === null || limit === null ? null : need <= limit,
        };
      })
      .sort((a, b) => (b.jobScore ?? -1) - (a.jobScore ?? -1) || a.model.localeCompare(b.model));
    // Better: measured, no training on data, big enough, and above the current model's measured score (if it has one).
    const better = current
      ? options.find((o) => o.jobScore !== null && !o.trainsOnData && o.fitsMostJobs !== false && (current.jobScore === null || o.jobScore > current.jobScore)) || null
      : null;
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

  // 1. Free quota that is known, unused, and that real jobs would have fitted.
  for (const card of cards) {
    if (!["in-use", "unused"].includes(card.group) || card.trainsOnData || !(card.headroom.left > 0)) continue;
    const share = window.answered ? card.answered / window.answered : 0;
    if (share >= 0.05) continue;
    let best = null;
    for (const model of catalogue.filter((m) => m.providerId === card.id)) {
      const mine = card.models.find((x) => x.id === model.id);
      if (!mine || mine.retired || mine.refused || mine.notFree || mine.coolingSec > 0) continue;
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

  // 2. A role whose model scores lower than, or was never tested against, a free model that did well.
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
      title: `${crew.label} could use a better-tested model`,
      text: `${lastPart(o.modelId)} scored ${o.jobScore} of 100 in the tests that matter for this job. ${lastPart(r.current.modelId)}, used now, ${r.current.jobScore === null ? "was never tested" : `scored ${r.current.jobScore}`}.`,
      action: { label: `Compare ${lastPart(o.modelId)} for ${crew.jobs}`, page: "models", role: r.id, model: r.better },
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
      text: `${held.length === 1 ? "It has" : "They have"} a key but may train on your data, so the router tries ${held.length === 1 ? "it" : "them"} last. How much free quota is left is not known.`,
      action: { label: "Review project policy", page: "more/policy" },
    });
  }
  return out.map(({ covered, ...o }) => o);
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

export function buildCockpitPayload({ status, ledgerProviders, audit, choices, scores, isRetired, inflight = [], nowMs = Date.now() }) {
  const catalogue = listAllAllowlistedModels();
  const providerNames = Object.fromEntries(status.providers.map((p) => [p.id, shortName(p)]));
  const windows = {};
  for (const w of WINDOWS) {
    const sinceMs = nowMs - w.ms;
    windows[w.id] = summarizeWindow(audit.records, {
      ...w,
      sinceMs,
      coverage: windowCoverage({ sinceMs, oldestMs: audit.oldestMs, wholeLog: audit.wholeLog }),
      providerNames,
    });
  }
  const day = windows["24h"];
  const cards = providerCards({ status, window: day, catalogue, isRetired, ledgerProviders, nowMs });
  const roles = roleRows({ window: day, longWindow: windows["7d"], catalogue, scores, cards, choices });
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
    crew: [...CREW, ...OTHER_SENDERS].map(({ id, label, jobs, icon, standIn }) => ({ id, label, jobs: jobs || null, icon, standIn: Boolean(standIn) })),
    windows,
    providers: cards.map((c) => ({ ...c, refusalText: refusalText(c) })),
    roles,
    opportunities,
    inflight: inflight.map((r) => ({ ...r, role: roleOfAgent(r.agent, r.job) })),
    testedModels: Object.values(scores).map((m) => ({
      model: m.model,
      stages: Object.entries(m.stages).map(([stage, s]) => ({ stage, label: s.label, score: s.score, at: s.at })),
      speed: m.speed,
      unfinished: m.unfinished,
    })),
    modelListsSyncedAt: status.discoveryLastSyncedAt || null,
  };
}
