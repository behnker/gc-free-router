// src/ledger.mjs — Persistent Quota, Cooldown, Concurrency & Cloudflare 9,500-Neuron Watermark Ledger
import fs from "node:fs";
import path from "node:path";
import {
  CF_NEURON_DAILY_FREE_LIMIT,
  DEFAULT_CF_NEURON_WATERMARK,
  PROVIDERS,
} from "./catalog.mjs";
import { DEFAULT_LEDGER_FILE } from "./env.mjs";

export function utcDateString(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function parseRetryAfterSeconds(headers, fallbackSeconds = 60) {
  if (!headers) return fallbackSeconds;
  const raw =
    (typeof headers.get === "function"
      ? headers.get("retry-after")
      : headers["retry-after"]) || "";
  if (!raw) return fallbackSeconds;
  const numeric = Number(raw.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(Math.ceil(numeric), 86400);
  }
  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
    if (diffSec > 0) return Math.min(diffSec, 86400);
  }
  return fallbackSeconds;
}

export class QuotaLedger {
  constructor(ledgerFilePath = DEFAULT_LEDGER_FILE) {
    this.ledgerFilePath = ledgerFilePath;
    this.inflight = new Map();
    this.gatewayUnavailableUntilMs = 0;
    this.state = this._loadOrInit();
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
        remainingTokensHeader: null,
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
      cloudflareNeuronsUsed: 0,
      providers,
      modelCooldowns: {},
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
          providers: { ...base.providers, ...(parsed.providers || {}) },
          modelCooldowns: parsed.modelCooldowns || {},
          recentEvents: Array.isArray(parsed.recentEvents)
            ? parsed.recentEvents.slice(-40)
            : [],
        };
      }
      return base;
    } catch {
      return this._emptyState(nowMs);
    }
  }

  ensureCurrentUtcDay(nowMs = Date.now()) {
    const today = utcDateString(nowMs);
    if (this.state.utcDate !== today) {
      this.state = this._emptyState(nowMs);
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

  canSpendCloudflareNeurons(estimatedNeurons, env = {}, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const watermark = this.getNeuronWatermark(env);
    const projected = this.state.cloudflareNeuronsUsed + estimatedNeurons;
    return {
      allowed: projected <= watermark,
      used: Number(this.state.cloudflareNeuronsUsed.toFixed(2)),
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

  markCooldown(providerId, modelId, seconds, reason, nowMs = Date.now()) {
    this.ensureCurrentUtcDay(nowMs);
    const untilMs = nowMs + Math.max(1, seconds) * 1000;
    const mKey = `${providerId}/${modelId}`;
    this.state.modelCooldowns[mKey] = {
      untilMs,
      reason,
      at: new Date(nowMs).toISOString(),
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

  updateRateLimitHeaders(providerId, headers) {
    if (!headers || typeof headers.get !== "function") return;
    const pState = this.state.providers[providerId];
    if (!pState) return;
    const remReq =
      headers.get("x-ratelimit-remaining-requests") ||
      headers.get("x-ratelimit-remaining");
    const remTok = headers.get("x-ratelimit-remaining-tokens");
    if (remReq !== null && remReq !== undefined) {
      pState.remainingRequestsHeader = remReq;
    }
    if (remTok !== null && remTok !== undefined) {
      pState.remainingTokensHeader = remTok;
    }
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
      pState.lastUsedAt = new Date(nowMs).toISOString();
    }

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
      costUsd: 0,
    });
    if (this.state.recentEvents.length > 40) {
      this.state.recentEvents = this.state.recentEvents.slice(-40);
    }
    this.save();
  }
}
