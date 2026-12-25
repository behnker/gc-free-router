// src/ledger.mjs — Persistent Quota, Cooldown, Concurrency & Cloudflare 9,500-Neuron Watermark Ledger
import fs from "node:fs";
import path from "node:path";
import {
  CF_NEURON_DAILY_FREE_LIMIT,
  DEFAULT_CF_NEURON_WATERMARK,
  PROVIDERS,
} from "./catalog.mjs";
import { DEFAULT_LEDGER_FILE } from "./env.mjs";
import { REFUSAL_MEMORY_MS, saysLess } from "./refusal.mjs";

// Refusals that need action outlive the UTC day: a wrong permission or a paid-only model is still so tomorrow.
function keepRecentRefusals(refusals, nowMs) {
  const kept = {};
  for (const [key, r] of Object.entries(refusals || {})) {
    if (!r || !r.needsAction) continue;
    const lastMs = Date.parse(r.lastAt || "");
    if (Number.isFinite(lastMs) && nowMs - lastMs < REFUSAL_MEMORY_MS) kept[key] = r;
  }
  return kept;
}

export function utcDateString(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function nextUtcMidnightMs(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function nextPacificMidnightMs(nowMs = Date.now()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value])
  );
  const hr = Number(parts.hour) % 24;
  const min = Number(parts.minute);
  const sec = Number(parts.second);
  const elapsedSecToday = hr * 3600 + min * 60 + sec;
  const remainingSec = Math.max(1, 86400 - elapsedSecToday);
  return Math.ceil((nowMs + remainingSec * 1000) / 1000) * 1000;
}

export function parseResetHeaderToMs(rawValue, nowMs = Date.now()) {
  if (rawValue === null || rawValue === undefined) return null;
  const raw = String(rawValue).trim();
  if (!raw) return null;

  // 1. Go-style duration string (e.g. "14h22m10s", "2m59.56s", "450ms") from Groq / OpenAI proxies
  if (/^(?:\d+(?:\.\d+)?(?:h|m|ms|s))+$/i.test(raw)) {
    let totalMs = 0;
    const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
    let match;
    while ((match = re.exec(raw)) !== null) {
      const val = Number(match[1]);
      const unit = match[2].toLowerCase();
      if (unit === "h") totalMs += val * 3600 * 1000;
      else if (unit === "m") totalMs += val * 60 * 1000;
      else if (unit === "s") totalMs += val * 1000;
      else if (unit === "ms") totalMs += val;
    }
    return totalMs > 0 ? Math.round(nowMs + totalMs) : null;
  }

  // 2. Pure numeric: Unix epoch ms (> 1e12), Unix epoch sec (> 1.6e9), or relative seconds
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    if (num > 1e12) return Math.round(num);
    if (num > 1.6e9) return Math.round(num * 1000);
    return Math.round(nowMs + num * 1000);
  }

  // 3. HTTP-date or ISO-8601 timestamp
  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate) && parsedDate > nowMs) {
    return parsedDate;
  }
  return null;
}

export function formatCountdown(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0));
  if (s <= 0) return "now";
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

// No cooldown lasts longer than this, and a reset time further ahead is not kept as one. The ledger starts
// anew at 00:00 UTC, so such a time could never be reached anyway.
export const MAX_RESET_AHEAD_MS = 24 * 60 * 60 * 1000;
// A provider may name a monthly or yearly reset; anything later than this is not a time but a mistake.
const MAX_NAMED_RESET_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

// The first of these headers that has a value, with its name.
function firstHeader(headers, names) {
  for (const header of names) {
    const value = typeof headers.get === "function" ? headers.get(header) : headers[header];
    if (value) return { header, value };
  }
  return { header: null, value: null };
}

// How long to rest after a 429, which header says so (null: none, the fallback is used), and the time that
// header named (null: none, or not a plausible one).
export function readRetryAfter(headers, fallbackSeconds = 60, nowMs = Date.now()) {
  const { header, value } = firstHeader(headers || {}, [
    "retry-after",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset",
  ]);
  const targetMs = parseResetHeaderToMs(value, nowMs);
  if (!targetMs || targetMs <= nowMs) return { seconds: fallbackSeconds, header: null, namedResetAtMs: null };
  const aheadMs = targetMs - nowMs;
  return {
    seconds: Math.min(Math.max(1, Math.ceil(aheadMs / 1000)), MAX_RESET_AHEAD_MS / 1000),
    header,
    namedResetAtMs: aheadMs <= MAX_NAMED_RESET_AHEAD_MS ? targetMs : null,
  };
}

// A model that its provider has taken out of service for now (see saysOutOfService in refusal.mjs).
export const OUT_OF_SERVICE_REASON = "http-400-out-of-service";
export const OUT_OF_SERVICE_COOLDOWN_SEC = 10 * 60;

export class QuotaLedger {
  constructor(ledgerFilePath = DEFAULT_LEDGER_FILE) {
    this.ledgerFilePath = ledgerFilePath;
    this.inflight = new Map();
    this.gatewayUnavailableUntilMs = 0;
    // Models that refused a stream because the router asked for usage figures. Memory only.
    this.noStreamUsageOption = new Set();
    this.state = this._loadOrInit();
  }

  // Neurons promised to Cloudflare requests still in flight. They are in the saved file, so that a router that is
  // stopped or killed with requests in flight does not forget them (gfr-30a): see bookLeftoverNeurons().
  get reservedNeurons() {
    return this.state.cloudflareNeuronsReserved;
  }

  // US dollars held for paid requests still in flight, kept in the file for the same reason: see bookLeftoverPaidUsd().
  get reservedPaidUsd() {
    return this.state.paidUsdReserved;
  }

  _emptyState(nowMs = Date.now()) {
    const providers = {};
    for (const id of Object.keys(PROVIDERS)) {
      providers[id] = {
        requestsToday: 0,
        tokensInToday: 0,
        tokensOutToday: 0,
        errorsToday: 0,
        rateLimitsToday: 0,
        cacheHitsToday: 0,
        cooldownUntilMs: 0,
        lastCooldownReason: null,
        remainingRequestsHeader: null,
        remainingRequestsModel: null, // the model whose answer carried that count: the limits are per model
        remainingRequestsAt: null,
        remainingTokensHeader: null,
        resetRequestsAtMs: null,
        resetTokensAtMs: null,
        resetRequestsFrom: null, // { header, modelId }: where the time above comes from
        resetTokensFrom: null,
        lastUsedModel: null,
        lastUsedAt: null,
      };
    }
    return {
      schema: 1,
      utcDate: utcDateString(nowMs),
      totalRequestsToday: 0,
      totalFailoversToday: 0,
      totalCacheHitsToday: 0,
      guaranteedCostUsdToday: 0,
      paidCostUsdToday: 0,
      paidUsdReserved: 0,
      cloudflareNeuronsUsed: 0,
      cloudflareNeuronsReserved: 0,
      providers,
      modelCooldowns: {},
      refusals: {},
      chargedModels: {},
      recentEvents: [],
    };
  }

  _loadOrInit(nowMs = Date.now()) {
    try {
      const raw = fs.readFileSync(this.ledgerFilePath, "utf8");
      const parsed = JSON.parse(raw);
      const base = this._emptyState(nowMs);
      if (parsed && parsed.utcDate === base.utcDate) {
        return {
          ...base,
          ...parsed,
          cloudflareNeuronsReserved: Math.max(0, Number(parsed.cloudflareNeuronsReserved) || 0),
          paidUsdReserved: Math.max(0, Number(parsed.paidUsdReserved) || 0),
          providers: { ...base.providers, ...(parsed.providers || {}) },
          modelCooldowns: parsed.modelCooldowns || {},
          refusals: keepRecentRefusals(parsed.refusals, nowMs),
          recentEvents: Array.isArray(parsed.recentEvents)
            ? parsed.recentEvents.slice(-40)
            : [],
        };
      }
      base.refusals = keepRecentRefusals(parsed && parsed.refusals, nowMs);
      base.chargedModels = parsed?.chargedModels || {};
      return base;
    } catch {
      return this._emptyState(nowMs);
    }
  }

  ensureCurrentUtcDay(nowMs = Date.now()) {
    const today = utcDateString(nowMs);
    if (this.state.utcDate !== today) {
      const refusals = keepRecentRefusals(this.state.refusals, nowMs);
      const { chargedModels } = this.state;
      const stillInFlight = this.reservedNeurons;
      const paidInFlight = this.reservedPaidUsd;
      this.state = this._emptyState(nowMs);
      this.state.refusals = refusals;
      this.state.chargedModels = chargedModels || {};
      this.state.cloudflareNeuronsReserved = stillInFlight;
      this.state.paidUsdReserved = paidInFlight;
      this.save();
    }
  }

  reloadFromDisk(nowMs = Date.now()) {
    this.state = this._loadOrInit(nowMs);
    this.ensureCurrentUtcDay(nowMs);
  }

  save() {
    try {
      const dir = path.dirname(this.ledgerFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.ledgerFilePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), {
        mode: 0o600,
      });
      fs.renameSync(tmp, this.ledgerFilePath);
    } catch {
      // Non-fatal in read-only sandboxes
    }
  }

  getNeuronWatermark(env = {}) {
    const raw = Number(env.CF_NEURON_WATERMARK);
    if (Number.isFinite(raw) && raw > 0 && raw <= CF_NEURON_DAILY_FREE_LIMIT) {
      return raw;
    }
    return DEFAULT_CF_NEURON_WATERMARK;
  }

  getDailyPaidCapUsd(env = {}) {
    const raw = Number(env.GC_PAID_DAILY_CAP_USD);
    if (Number.isFinite(raw) && raw > 0) {
      return Number(raw.toFixed(4));
    }
    return 0;
  }

  canSpendPaidUsd(estimatedCostUsd, env = {}, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const cap = this.getDailyPaidCapUsd(env);
    const used = Number((this.state.paidCostUsdToday || 0).toFixed(6));
    const held = this.reservedPaidUsd;
    const projected = Number((used + held + Math.max(0, estimatedCostUsd || 0)).toFixed(6));
    return {
      allowed: cap > 0 && projected <= cap,
      used,
      held,
      projected,
      cap,
    };
  }

  canSpendCloudflareNeurons(estimatedNeurons, env = {}, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const watermark = this.getNeuronWatermark(env);
    const used = this.state.cloudflareNeuronsUsed + this.reservedNeurons;
    const projected = used + estimatedNeurons;
    return {
      allowed: projected <= watermark,
      used: Number(used.toFixed(2)),
      projected: Number(projected.toFixed(2)),
      watermark,
      dailyFreeLimit: CF_NEURON_DAILY_FREE_LIMIT,
    };
  }

  getCooldownRemainingSec(providerId, modelId, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const pState = this.state.providers[providerId];
    const pUntil = pState ? pState.cooldownUntilMs || 0 : 0;
    const mKey = `${providerId}/${modelId}`;
    const mEntry = this.state.modelCooldowns[mKey];
    const mUntil = mEntry ? mEntry.untilMs || 0 : 0;
    const until = Math.max(pUntil, mUntil);
    if (until <= nowMs) return 0;
    return Math.ceil((until - nowMs) / 1000);
  }

  // The cooldown really in force for one model, for display; null when it is ready. It ends at 00:00 UTC at the
  // latest, because the new day's ledger starts without cooldowns.
  describeCooldown(providerId, modelId, nowMs = Date.now()) {
    if (this.getCooldownRemainingSec(providerId, modelId, nowMs) <= 0) return null;
    const entry = this.state.modelCooldowns[`${providerId}/${modelId}`] || {};
    const providerUntilMs = this.state.providers[providerId]?.cooldownUntilMs || 0;
    const untilMs = Math.min(Math.max(providerUntilMs, entry.untilMs || 0), nextUtcMidnightMs(nowMs));
    const header = entry.header || null;
    const namedResetAtIso = entry.namedResetAtMs ? new Date(entry.namedResetAtMs).toISOString() : null;
    // The seconds in "http-429(retry-86400s)" are those at the start, before the end at 00:00 UTC.
    const reason = String(entry.reason || "").replace(/\(retry-\d+s\)$/, "") || "unknown reason";
    let why = reason;
    if (header && !namedResetAtIso) {
      why += `, no plausible time in ${header}`;
    } else if (header && entry.namedResetAtMs > untilMs + 1000) {
      why += `, ${header} says ${namedResetAtIso.slice(0, 16).replace("T", " ")} UTC; tried again sooner`;
    } else if (header) {
      why += `, time from ${header}`;
    }
    return {
      untilMs,
      untilIso: new Date(untilMs).toISOString(),
      remainingSec: Math.ceil((untilMs - nowMs) / 1000),
      reason,
      header,
      namedResetAtIso,
      why,
    };
  }

  // source: what readRetryAfter found, when the time comes from the provider's answer.
  markCooldown(providerId, modelId, seconds, reason, nowMs = Date.now(), source = null) {
    this.ensureCurrentUtcDay(nowMs);
    const untilMs = nowMs + Math.max(1, seconds) * 1000;
    const mKey = `${providerId}/${modelId}`;
    this.state.modelCooldowns[mKey] = {
      untilMs,
      reason,
      at: new Date(nowMs).toISOString(),
      header: source?.header || null,
      namedResetAtMs: source?.namedResetAtMs || null,
    };
    const pState = this.state.providers[providerId];
    if (pState) {
      pState.errorsToday += 1;
      if (String(reason).includes("429")) {
        pState.rateLimitsToday += 1;
      }
      pState.lastCooldownReason = reason;
    }
    this.save();
  }

  // Until when a model that its provider took out of service is left alone; 0 when it may be tried.
  getOutOfServiceUntilMs(providerId, modelId, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const entry = this.state.modelCooldowns[`${providerId}/${modelId}`];
    return entry && entry.reason === OUT_OF_SERVICE_REASON && entry.untilMs > nowMs ? entry.untilMs : 0;
  }

  // Keeps the reason a provider gave for refusing this model (see describeRefusal in refusal.mjs).
  // A later refusal that says less, such as an empty answer, does not replace a reason that needs action.
  recordRefusal(providerId, modelId, refusal, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    if (!this.state.refusals) this.state.refusals = {};
    const key = `${providerId}/${modelId}`;
    const prev = this.state.refusals[key];
    if (saysLess(refusal, prev)) return;
    const at = new Date(nowMs).toISOString();
    // The same refusal, but its message was left out because it repeats the user's text: the older words stay.
    const sameReason = prev && prev.status === refusal.status && prev.code === refusal.code && prev.kind === refusal.kind;
    const keepWords = refusal.messageLeftOut && sameReason && prev.message;
    this.state.refusals[key] = {
      ...refusal,
      ...(keepWords ? { message: prev.message, messageLeftOut: prev.messageLeftOut } : {}),
      providerId,
      modelId,
      firstAt: prev && prev.status === refusal.status && prev.code === refusal.code ? prev.firstAt : at,
      lastAt: at,
      count: (prev && prev.status === refusal.status && prev.code === refusal.code ? prev.count : 0) + 1,
    };
    this.save();
  }

  clearRefusal(providerId, modelId) {
    const key = `${providerId}/${modelId}`;
    if (this.state.refusals && this.state.refusals[key]) {
      delete this.state.refusals[key];
      return true;
    }
    return false;
  }

  // Forgets refusals so that the rings try these models again at once: one provider's, one model's, or, only when
  // asked for with all: true, every one.
  // Cloudflare's include those of other providers that its AI Gateway refused: they depend on the same token.
  // A model that was stopped because it cost money comes back only when it is named: add-key clears a whole provider.
  clearRefusals({ all = false, providerId = null, modelId = null } = {}) {
    const cleared = [];
    if (!providerId && all !== true) return cleared;
    for (const [key, r] of Object.entries(this.state.refusals || {})) {
      const ofProvider = r.providerId === providerId || (providerId === "cloudflare" && !modelId && r.gatewayRefused);
      if (providerId && !ofProvider) continue;
      if (modelId && r.modelId !== modelId) continue;
      delete this.state.refusals[key];
      // The rest that came with the refusal ends too; one for a rate limit or a server error stays.
      if (/^http-40[1-4]\b/.test(this.state.modelCooldowns[key]?.reason || "")) delete this.state.modelCooldowns[key];
      cleared.push(key);
    }
    const named = `${providerId}/${modelId}`;
    if (modelId && this.isStoppedForCharge(providerId, modelId)) {
      delete this.state.chargedModels[named];
      if (!cleared.includes(named)) cleared.push(named);
    }
    if (!providerId || providerId === "cloudflare") this.gatewayUnavailableUntilMs = 0;
    if (cleared.length > 0) this.save();
    return cleared;
  }

  getRefusal(providerId, modelId) {
    return (this.state.refusals || {})[`${providerId}/${modelId}`] || null;
  }

  listRefusals({ needsActionOnly = false } = {}) {
    return Object.entries(this.state.refusals || {})
      .map(([compositeId, r]) => ({ compositeId, ...r }))
      .filter((r) => !needsActionOnly || r.needsAction)
      .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  }

  // A model that needs a paid plan is left out of the free rings until it answers again (an exact-model
  // request may still try it), the refusal is cleared (clearRefusals) or it is REFUSAL_MEMORY_MS old.
  isExcludedFromFreeRings(providerId, modelId, nowMs = Date.now()) {
    const r = this.getRefusal(providerId, modelId);
    if (!r || !r.excludeFromFreeRings) return false;
    const lastMs = Date.parse(r.lastAt || "");
    return Number.isFinite(lastMs) && nowMs - lastMs < REFUSAL_MEMORY_MS;
  }

  // A model that was asked for as free, and whose answer named a cost. It is not used again, by a ring or by name,
  // until a person clears it (clearRefusals with its name): neither a new day nor a restart ends this.
  // The money itself is booked with the answer.
  recordUnexpectedCharge(providerId, modelId, { costUsd, answeredBy = null }, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const key = `${providerId}/${modelId}`;
    const prev = this.state.chargedModels[key];
    const at = new Date(nowMs).toISOString();
    this.state.chargedModels[key] = {
      providerId,
      modelId,
      costUsd: Number(((prev?.costUsd || 0) + costUsd).toFixed(9)),
      count: (prev?.count || 0) + 1,
      answeredBy: String(answeredBy || "").replace(/[^\w./:@-]/g, "").slice(0, 100) || null,
      firstAt: prev?.firstAt || at,
      lastAt: at,
    };
    this.save();
  }

  isStoppedForCharge(providerId, modelId) {
    return Boolean(this.state.chargedModels?.[`${providerId}/${modelId}`]);
  }

  listUnexpectedCharges() {
    return Object.entries(this.state.chargedModels || {}).map(([compositeId, c]) => ({ compositeId, ...c }));
  }

  getInflight() {
    return new Map(this.inflight);
  }

  // Holds the estimate while a request is in flight. When the request ends, call exactly one of
  // releaseCloudflareNeurons() (what it used is known, and booked elsewhere) or bookCloudflareReservation().
  reserveCloudflareNeurons(estimatedNeurons, env = {}, nowMs = Date.now()) {
    const budget = this.canSpendCloudflareNeurons(estimatedNeurons, env, nowMs);
    if (!budget.allowed) return { ...budget, reserved: 0 };
    this.state.cloudflareNeuronsReserved = Number((this.reservedNeurons + estimatedNeurons).toFixed(4));
    this.save();
    return { ...budget, reserved: estimatedNeurons };
  }

  releaseCloudflareNeurons(reserved) {
    if (!(reserved > 0)) return;
    this.state.cloudflareNeuronsReserved = Number(Math.max(0, this.reservedNeurons - reserved).toFixed(4));
    this.save();
  }

  // Counts a reservation as used: Cloudflare had the request, and nothing says what it took.
  bookCloudflareReservation(reserved, nowMs = Date.now()) {
    if (!(reserved > 0)) return;
    this.ensureCurrentUtcDay(nowMs);
    this.state.cloudflareNeuronsUsed = Number((this.state.cloudflareNeuronsUsed + reserved).toFixed(4));
    this.releaseCloudflareNeurons(reserved);
  }

  // Reservations in the file of a router that has just started belong to requests that a stopped router left behind.
  // Only the router may call this, once it listens: the command line reads the same file while a router is running.
  bookLeftoverNeurons(nowMs = Date.now()) {
    this.bookCloudflareReservation(this.reservedNeurons, nowMs);
  }

  // Holds what a paid request may cost while it runs, so that parallel ones cannot pass the daily cap together
  // (gfr-4y7). When it ends, call releasePaidUsd(); what it did cost is booked elsewhere.
  reservePaidUsd(estimatedCostUsd, env = {}, nowMs = Date.now()) {
    const budget = this.canSpendPaidUsd(estimatedCostUsd, env, nowMs);
    if (!budget.allowed) return { ...budget, reserved: 0 };
    this.state.paidUsdReserved = Number((this.reservedPaidUsd + estimatedCostUsd).toFixed(6));
    this.save();
    return { ...budget, reserved: estimatedCostUsd };
  }

  releasePaidUsd(reserved) {
    if (!(reserved > 0)) return;
    this.state.paidUsdReserved = Number(Math.max(0, this.reservedPaidUsd - reserved).toFixed(6));
    this.save();
  }

  // As bookLeftoverNeurons(): the provider may have finished, and billed, what a stopped router was waiting for.
  bookLeftoverPaidUsd(nowMs = Date.now()) {
    const left = this.reservedPaidUsd;
    if (!(left > 0)) return;
    this.recordPartialUse({ costUsd: left }, nowMs);
    this.releasePaidUsd(left);
  }

  // Books what an answer that broke off has already used, so that neither daily cap is undercounted.
  recordPartialUse({ neurons = 0, costUsd = 0 }, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    this.state.cloudflareNeuronsUsed = Number((this.state.cloudflareNeuronsUsed + neurons).toFixed(4));
    this.state.paidCostUsdToday = Number(((this.state.paidCostUsdToday || 0) + costUsd).toFixed(6));
    this.save();
  }

  acquireInflight(providerId, maxConcurrency = 4) {
    const current = this.inflight.get(providerId) || 0;
    if (current >= maxConcurrency) {
      return false;
    }
    this.inflight.set(providerId, current + 1);
    return true;
  }

  releaseInflight(providerId) {
    const current = this.inflight.get(providerId) || 0;
    if (current <= 1) {
      this.inflight.delete(providerId);
    } else {
      this.inflight.set(providerId, current - 1);
    }
  }

  updateRateLimitHeaders(providerId, headers, nowMs = Date.now(), modelId = null) {
    if (!headers || typeof headers.get !== "function") return;
    const pState = this.state.providers[providerId];
    if (!pState) return;
    const remReq =
      headers.get("x-ratelimit-remaining-requests") ||
      headers.get("x-ratelimit-remaining");
    const remTok = headers.get("x-ratelimit-remaining-tokens");
    if (remReq !== null && remReq !== undefined) {
      pState.remainingRequestsHeader = remReq;
      pState.remainingRequestsModel = modelId;
      pState.remainingRequestsAt = new Date(nowMs).toISOString();
    }
    if (remTok !== null && remTok !== undefined) {
      pState.remainingTokensHeader = remTok;
    }
    const keepReset = (field, names) => {
      const { header, value } = firstHeader(headers, names);
      const atMs = parseResetHeaderToMs(value, nowMs);
      if (!atMs) return;
      // Too far ahead: no time is kept. For routing that is the same: with no requests left, the provider
      // waits for 00:00 UTC either way.
      const plausible = atMs - nowMs <= MAX_RESET_AHEAD_MS;
      pState[`${field}AtMs`] = plausible ? atMs : null;
      pState[`${field}From`] = plausible ? { header, modelId } : null;
    };
    keepReset("resetRequests", ["x-ratelimit-reset-requests", "x-ratelimit-reset", "retry-after"]);
    keepReset("resetTokens", ["x-ratelimit-reset-tokens"]);
  }

  recordSuccess({
    providerId,
    modelId,
    requestedModel,
    attempts,
    failoverTrail,
    tokensIn,
    tokensOut,
    neuronsDelta = 0,
    costUsd = 0,
    viaCfGateway = false,
    cacheHit = false,
    nowMs = Date.now(),
  }) {
    this.ensureCurrentUtcDay(nowMs);
    this.state.totalRequestsToday += 1;
    if (attempts > 1) {
      this.state.totalFailoversToday += 1;
    }
    if (cacheHit) {
      this.state.totalCacheHitsToday += 1;
    }
    if (costUsd > 0) {
      this.state.paidCostUsdToday = Number(
        ((this.state.paidCostUsdToday || 0) + costUsd).toFixed(6)
      );
    }
    if (providerId === "cloudflare" && !cacheHit && neuronsDelta > 0) {
      this.state.cloudflareNeuronsUsed = Number(
        (this.state.cloudflareNeuronsUsed + neuronsDelta).toFixed(4)
      );
    }

    const pState = this.state.providers[providerId];
    if (pState) {
      pState.requestsToday += 1;
      pState.tokensInToday += Math.max(0, tokensIn || 0);
      pState.tokensOutToday += Math.max(0, tokensOut || 0);
      if (cacheHit) pState.cacheHitsToday += 1;
      pState.lastUsedModel = modelId;
      pState.lastUsedAt = new Date(nowMs).toISOString();
    }
    // The model answered: whatever refused it before is solved. An answer from the gateway's cache proves nothing.
    if (!cacheHit) this.clearRefusal(providerId, modelId);

    this.state.recentEvents.push({
      at: new Date(nowMs).toISOString(),
      requestedModel,
      selected: `${providerId}/${modelId}`,
      attempts,
      failoverTrail,
      tokensIn: tokensIn || 0,
      tokensOut: tokensOut || 0,
      neuronsDelta: providerId === "cloudflare" ? neuronsDelta : 0,
      viaCfGateway,
      cacheHit,
      costUsd: Number((costUsd || 0).toFixed(6)),
    });
    if (this.state.recentEvents.length > 40) {
      this.state.recentEvents = this.state.recentEvents.slice(-40);
    }
    this.save();
  }
}
