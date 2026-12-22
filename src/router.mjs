// src/router.mjs — 10-Provider $0 Waterfall Execution Engine (Streaming + Non-Streaming)
import { Readable } from "node:stream";
import { extractClientContext } from "./audit.mjs";
import {
  PolicyError,
  PROVIDERS,
  VIRTUAL_MODELS,
  RING_FLOOR_TIER,
  estimateCloudflareNeurons,
  estimatePaidCostUsd,
  inferCriticalEligibility,
  isProviderConfigured,
  listAllAllowlistedModels,
  providerApiKey,
  resolveCandidates,
  syncCustomModelsIntoCatalog,
  unusedKeyNote,
} from "./catalog.mjs";
import {
  formatCountdown,
  nextPacificMidnightMs,
  nextUtcMidnightMs,
  MAX_RESET_AHEAD_MS,
  readRetryAfter,
  OUT_OF_SERVICE_COOLDOWN_SEC,
  OUT_OF_SERVICE_REASON,
} from "./ledger.mjs";
import { getToleranceProfile, normalizeTolerance } from "./recommender.mjs";
import { isSpreadEnabled, orderForSpread } from "./spread.mjs";
import { StreamMeter } from "./stream-usage.mjs";
import {
  MAX_BODY_WAIT_MS,
  REFUSAL_READ_BUDGET_MS,
  REFUSAL_STATUSES,
  describeRefusal,
  formatRefusalStep,
  readErrorBody,
  requestQuoteTest,
  saysOutOfService,
  trailForHeader,
} from "./refusal.mjs";

function sanitizeHeaderAscii(value) {
  return String(value || "")
    .replace(/τ/g, "tau")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/[—–]/g, "-")
    .replace(/[^\x20-\x7E]/g, "")
    .slice(0, 512);
}

function buildRoutingRationale({
  effectiveTolerance,
  toleranceProfile,
  provider,
  model,
  authMode,
  isPaid,
  modelTrainsOnData,
  useGateway,
  cacheHit,
  actualCostUsd,
  failoverTrail,
}) {
  const privacyDesc = modelTrainsOnData ? "Trains-on-Free-Tier" : "Zero-Train";
  const meaningfulSkips = (failoverTrail || []).filter(
    (step) => !step.includes(":skipped(no-key)")
  );
  const skipClause =
    meaningfulSkips.length > 0
      ? `; skipped ${meaningfulSkips.length} cooling-down/ineligible tier${
          meaningfulSkips.length === 1 ? "" : "s"
        }`
      : "";

  if (effectiveTolerance === "critical") {
    const costDesc = isPaid
      ? `$${Number(actualCostUsd || 0).toFixed(4)} budgeted paid tier`
      : authMode === "keyless"
        ? "$0.00 keyless Zero-Train fallback"
        : "$0.00 free pool";
    return `Critical τ=0 gate: selected ${privacyDesc} 120B/70B+ frontier tier on ${provider.name} (${model.id}, ${costDesc})${skipClause}`;
  }

  if (!isPaid && authMode === "keyless") {
    return `${toleranceProfile.shortLabel}: Routed to ${provider.name} (${model.id}, $0.00 keyless Zero-Train fallback)${skipClause}`;
  }

  if (isPaid) {
    return `${toleranceProfile.shortLabel}: Routed to budgeted commercial tier on ${provider.name} (${model.id}, Zero-Train, $${Number(
      actualCostUsd || 0
    ).toFixed(4)})${skipClause}`;
  }

  const gwNote = cacheHit
    ? ", CF AI Gateway CACHE HIT"
    : useGateway
      ? ", via CF AI Gateway"
      : "";
  return `${toleranceProfile.shortLabel}: Routed to ${provider.name} (${model.id}, ${privacyDesc}, $0.00 free pool${gwNote})${skipClause}`;
}

function estimateInputTokens(messages) {
  if (!Array.isArray(messages)) return 64;
  const chars = JSON.stringify(messages).length;
  return Math.max(16, Math.ceil(chars / 4));
}

// Sent to Cloudflare when the client sets no output limit: without one, no reservation could cover the answer.
export const CF_DEFAULT_MAX_TOKENS = 4096;
const OUTPUT_LIMIT_FIELDS = ["max_tokens", "max_completion_tokens"];
const isOutputLimit = (value) => Number.isFinite(Number(value)) && Number(value) > 0;

// The most a request can use at Cloudflare. The 9,500 stop holds only if this much is reserved before the call,
// so it counts the whole body (every field is sent, also one unknown here) and the whole output limit, once per
// choice (gfr-8mq, gfr-30a).
function cloudflareTokenBudget(body) {
  const limits = OUTPUT_LIMIT_FIELDS.map((f) => body[f]).filter(isOutputLimit).map(Number);
  const choices = isOutputLimit(body.n) ? Math.max(1, Number(body.n)) : 1;
  return {
    tokensIn: Math.max(16, Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 4)),
    tokensOut: (limits.length > 0 ? Math.max(...limits) : CF_DEFAULT_MAX_TOKENS) * choices,
  };
}

// Makes sure that the output limit that was reserved is also the one Cloudflare gets.
function withCloudflareOutputLimit(payload) {
  const out = { ...payload };
  for (const f of OUTPUT_LIMIT_FIELDS) {
    if (isOutputLimit(out[f])) out[f] = Number(out[f]);
    else delete out[f];
  }
  if (!OUTPUT_LIMIT_FIELDS.some((f) => f in out)) out.max_tokens = CF_DEFAULT_MAX_TOKENS;
  return out;
}

// These answers say that the time ran out, not that the request was turned down: the model may have worked on it.
const TIMED_OUT_STATUSES = new Set([408, 504, 524]);

// True when no connection was made, so that the provider cannot have seen the request. Every other failure of
// fetch(), our own time limit included, leaves open what the provider did.
function neverConnected(fetchError) {
  const cause = fetchError?.cause;
  return [cause, ...(cause?.errors || [])].some(
    (e) => e?.syscall === "connect" || e?.syscall === "getaddrinfo" || e?.code === "UND_ERR_CONNECT_TIMEOUT"
  );
}

// After this many requests that one provider let run into the time limit, the others go first (gfr-rv0).
const TIMEOUTS_BEFORE_OTHERS = 2;

// How much of a streamed answer may wait here for a client that reads slowly. Ordinary answers are smaller, so their
// provider is done, and its slot free, however slow the client is.
const MAX_UNREAD_BYTES = 4 * 1024 * 1024;

// Resolves when the client has taken everything, or has left.
function drained(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      resolve();
    };
    res.on("drain", done);
    res.on("close", done);
  });
}

function shouldAttemptCfGateway(provider, env, ledger, nowMs = Date.now()) {
  if (!provider.supportsCfGateway || typeof provider.buildGatewayBaseUrl !== "function") {
    return false;
  }
  if (env.CF_GATEWAY_ENABLED === "0" || env.CF_GATEWAY_ENABLED === "false") {
    return false;
  }
  if (ledger.gatewayUnavailableUntilMs > nowMs) {
    return false;
  }
  if (env.GC_MOCK_CF_GATEWAY_BASE_URL) {
    return Boolean((env.CLOUDFLARE_API_TOKEN || "").trim());
  }
  const hasToken = Boolean((env.CLOUDFLARE_API_TOKEN || "").trim());
  const hasAcct = Boolean((env.CLOUDFLARE_ACCOUNT_ID || "").trim());
  const hasGwId = Boolean((env.CLOUDFLARE_AI_GATEWAY_ID || "").trim());
  return hasToken && hasAcct && hasGwId;
}

function buildUpstreamHeaders(provider, env, useGateway) {
  const headers = {
    "content-type": "application/json",
  };
  const providerKey = providerApiKey(provider, env);
  if (providerKey.length > 0) {
    headers.authorization = `Bearer ${providerKey}`;
  }
  if (useGateway) {
    const cfToken = (env.CLOUDFLARE_API_TOKEN || "").trim();
    if (cfToken.length > 0) {
      headers["cf-aig-authorization"] = `Bearer ${cfToken}`;
    }
  }
  return headers;
}

export function buildModelsPayload() {
  const created = 1735689600;
  const virtuals = Object.entries(VIRTUAL_MODELS).map(([id, cfg]) => ({
    id,
    object: "model",
    created,
    owned_by: "gc-free-router",
    meta: {
      virtual: true,
      ring: cfg.ring,
      privacy: cfg.privacy,
      defaultTolerance: cfg.defaultTolerance || "moderate",
      costUsd: 0,
    },
  }));
  const concrete = listAllAllowlistedModels().map((m) => ({
    id: m.compositeId,
    object: "model",
    created,
    owned_by: m.providerId,
    meta: {
      virtual: false,
      providerName: m.providerName,
      rings: m.rings,
      tierClass: m.tierClass || "standard",
      criticalEligible: Boolean(m.criticalEligible),
      privacyTier: m.privacyTier,
      contextWindow: m.contextWindow,
      costUsd: 0,
    },
  }));
  return {
    object: "list",
    data: [...virtuals, ...concrete],
  };
}

// The latest reset time that a provider's rate-limit headers named, with the header and the model whose answer
// carried it. Null when there is none, it has passed, or it is too far ahead (a ledger of an older version).
function readHeaderReset(pState, nowMs) {
  const [latest] = [
    { atMs: pState.resetRequestsAtMs, from: pState.resetRequestsFrom },
    { atMs: pState.resetTokensAtMs, from: pState.resetTokensFrom },
  ]
    .filter(({ atMs }) => atMs > nowMs && atMs - nowMs <= MAX_RESET_AHEAD_MS)
    .sort((a, b) => b.atMs - a.atMs);
  if (!latest) return null;
  const sec = Math.max(1, Math.ceil((latest.atMs - nowMs) / 1000));
  return {
    atMs: latest.atMs,
    atIso: new Date(latest.atMs).toISOString(),
    inSec: sec,
    human: formatCountdown(sec),
    header: latest.from?.header || null,
    modelId: latest.from?.modelId || null,
  };
}

// When the provider as a whole gets its next allowance. A time that belongs to one of its models is left out
// while others may be ready: it is shown for that model only.
function computeProviderReset(p, headerReset, activeCooldownMin, cfCapReached, nowMs) {
  const policy = p.resetPolicy || { type: "daily-utc", label: "Daily 00:00 UTC" };
  const utcResetMs = nextUtcMidnightMs(nowMs);
  const ptResetMs = nextPacificMidnightMs(nowMs);

  // 1. Active cooldown or daily cap reached -> exact unlock timestamp
  if (p.id === "cloudflare" && cfCapReached) {
    const sec = Math.max(1, Math.ceil((utcResetMs - nowMs) / 1000));
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: utcResetMs,
      nextResetAtIso: new Date(utcResetMs).toISOString(),
      nextResetInSec: sec,
      nextResetHuman: formatCountdown(sec),
      resetSource: "daily-utc-quota",
    };
  }
  if (activeCooldownMin > 0) {
    const targetMs = nowMs + activeCooldownMin * 1000;
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: targetMs,
      nextResetAtIso: new Date(targetMs).toISOString(),
      nextResetInSec: activeCooldownMin,
      nextResetHuman: formatCountdown(activeCooldownMin),
      resetSource: "cooldown-timer",
    };
  }

  // 2. Live upstream x-ratelimit-reset-* header: it speaks for one model, so only for a provider with one model
  if (headerReset && p.models.length === 1) {
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: headerReset.atMs,
      nextResetAtIso: headerReset.atIso,
      nextResetInSec: headerReset.inSec,
      nextResetHuman: headerReset.human,
      resetSource: "upstream-header",
    };
  }

  // 3. Scheduled deterministic daily window (00:00 UTC or 00:00 America/Los_Angeles)
  if (policy.type === "daily-pt") {
    const sec = Math.max(1, Math.ceil((ptResetMs - nowMs) / 1000));
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: ptResetMs,
      nextResetAtIso: new Date(ptResetMs).toISOString(),
      nextResetInSec: sec,
      nextResetHuman: formatCountdown(sec),
      resetSource: "schedule-pt",
    };
  }

  if (policy.type === "daily-utc") {
    const sec = Math.max(1, Math.ceil((utcResetMs - nowMs) / 1000));
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: utcResetMs,
      nextResetAtIso: new Date(utcResetMs).toISOString(),
      nextResetInSec: sec,
      nextResetHuman: formatCountdown(sec),
      resetSource: "schedule-utc",
    };
  }

  return {
    resetScheduleLabel: policy.label,
    nextResetAtMs: null,
    nextResetAtIso: null,
    nextResetInSec: null,
    nextResetHuman: policy.label,
    resetSource: "rolling-window",
  };
}

export function buildStatusPayload(
  env,
  ledger,
  nowMs = Date.now(),
  accountsSnapshot = null,
  extras = {}
) {
  ledger.ensureCurrentUtcDay(nowMs);
  const watermark = ledger.getNeuronWatermark(env);
  const dailyPaidCap = ledger.getDailyPaidCapUsd(env);
  const paidSpentToday = Number((ledger.state.paidCostUsdToday || 0).toFixed(6));
  const utcResetMs = nextUtcMidnightMs(nowMs);
  const utcResetSec = Math.max(1, Math.ceil((utcResetMs - nowMs) / 1000));
  const cfCapReached = ledger.state.cloudflareNeuronsUsed >= watermark;
  // A refusal is a problem only while the router can still use the model: the provider has a key, and the
  // model is in the catalogue and not retired. (Any OpenRouter model may be asked for when a paid cap is set.)
  const isStillUsed = ({ providerId, modelId }) => {
    const p = PROVIDERS[providerId];
    if (!p || !isProviderConfigured(p, env).configured) return false;
    if (extras.discoveryStore?.isRetiredUpstream(providerId, modelId)) return false;
    return p.models.some((m) => m.id === modelId) || (providerId === "openrouter" && dailyPaidCap > 0);
  };
  const refusals = ledger.listRefusals({ needsActionOnly: true });
  if (refusals.length > 0) syncCustomModelsIntoCatalog(); // the operator's own models are current models too
  const problems = refusals.filter(isStillUsed);

  const providers = Object.values(PROVIDERS).map((p) => {
    const cfg = isProviderConfigured(p, env);
    const pState = ledger.state.providers[p.id] || {};
    const modelStatuses = p.models.map((m) => {
      const cooldown = ledger.describeCooldown(p.id, m.id, nowMs);
      const cd = cooldown ? cooldown.remainingSec : 0;
      return {
        id: m.id,
        compositeId: `${p.id}/${m.id}`,
        rings: m.rings,
        tierClass: m.tierClass || "standard",
        criticalEligible: Boolean(m.criticalEligible),
        cooldownSec: p.id === "cloudflare" && cfCapReached ? Math.max(cd, utcResetSec) : cd,
        cooldown,
        refusal: ledger.getRefusal(p.id, m.id),
        excludedFromFreeRings: ledger.isExcludedFromFreeRings(p.id, m.id, nowMs),
        outOfServiceUntilMs: ledger.getOutOfServiceUntilMs(p.id, m.id, nowMs) || null,
      };
    });
    const refusedModels = problems.filter((r) => r.providerId === p.id).length;
    const activeCooldownMin =
      modelStatuses.length > 0
        ? Math.min(...modelStatuses.map((m) => m.cooldownSec))
        : 0;
    const headerReset = readHeaderReset(pState, nowMs);
    const resetInfo = computeProviderReset(
      p,
      headerReset,
      activeCooldownMin,
      cfCapReached,
      nowMs
    );
    const codingModel =
      p.models.find((m) => m.rings.includes("coding"))?.id ||
      p.models[0]?.id ||
      null;
    const patrolModel =
      p.models.find((m) => m.rings.includes("patrol"))?.id ||
      codingModel;
    return {
      id: p.id,
      name: p.name,
      envKey: p.envKey,
      configured: cfg.configured,
      authMode: cfg.mode,
      keyNote: unusedKeyNote(p, env),
      privacyTier: p.privacyTier,
      trainsOnData: Boolean(p.trainsOnData),
      trainsOnDataBadge:
        p.trainsOnDataBadge ||
        (p.trainsOnData ? "YES (Free Tier)" : "NO (Zero-Train)"),
      dataPolicyNote: p.dataPolicyNote || "",
      activeCodingModel: codingModel,
      activePatrolModel: patrolModel,
      lastUsedModel: pState.lastUsedModel || null,
      maxConcurrency: p.maxConcurrency,
      inflight: ledger.inflight.get(p.id) || 0,
      supportsCfGateway: p.supportsCfGateway,
      freeQuotaSummary: p.freeQuotaSummary,
      signupUrl: p.signupUrl,
      requestsToday: pState.requestsToday || 0,
      tokensInToday: pState.tokensInToday || 0,
      tokensOutToday: pState.tokensOutToday || 0,
      rateLimitsToday: pState.rateLimitsToday || 0,
      cacheHitsToday: pState.cacheHitsToday || 0,
      cooldownRemainingSec: activeCooldownMin,
      quotaExhaustedUntilReset: p.id === "cloudflare" && cfCapReached,
      lastCooldownReason: pState.lastCooldownReason || null,
      // Refusals that do not end by themselves: a problem to solve, not a rest.
      needsAction: refusedModels > 0,
      refusedModels,
      remainingRequestsHeader: pState.remainingRequestsHeader || null,
      remainingTokensHeader: pState.remainingTokensHeader || null,
      ...resetInfo,
      headerReset,
      usageState: !cfg.configured
        ? "pending"
        : pState.requestsToday > 0
          ? "active"
          : "idle",
      models: modelStatuses,
    };
  });

  const cfTokenPresent = Boolean((env.CLOUDFLARE_API_TOKEN || "").trim());
  const cfAcctId = (env.CLOUDFLARE_ACCOUNT_ID || "").trim() || null;
  const gwId = (env.CLOUDFLARE_AI_GATEWAY_ID || "").trim() || null;

  return {
    status: "ok",
    policy: {
      zeroCostGuaranteed: dailyPaidCap === 0,
      freeRingsZeroCostLocked: true,
      paidModelsBlocked: dailyPaidCap === 0,
      utcDate: ledger.state.utcDate,
      nextUtcResetAtMs: utcResetMs,
      nextUtcResetAtIso: new Date(utcResetMs).toISOString(),
      nextUtcResetInSec: utcResetSec,
      nextUtcResetHuman: formatCountdown(utcResetSec),
    },
    paidBudget: {
      enabled: dailyPaidCap > 0,
      dailyCapUsd: dailyPaidCap,
      spentTodayUsd: paidSpentToday,
      remainingTodayUsd: Number(Math.max(0, dailyPaidCap - paidSpentToday).toFixed(6)),
    },
    cloudflare: {
      accountId: cfAcctId ? `${cfAcctId.slice(0, 6)}...${cfAcctId.slice(-4)}` : null,
      accountConfigured: Boolean(cfAcctId),
      gatewayId: gwId,
      gatewayRoutingReady:
        cfTokenPresent && Boolean(cfAcctId) && Boolean(gwId) && env.CF_GATEWAY_ENABLED !== "0",
      neuronsUsedToday: Number(ledger.state.cloudflareNeuronsUsed.toFixed(2)),
      neuronWatermarkCap: watermark,
      neuronDailyFreeLimit: 10000,
      resetsAtMs: utcResetMs,
      resetsAtIso: new Date(utcResetMs).toISOString(),
      resetsInSec: utcResetSec,
      resetsInHuman: formatCountdown(utcResetSec),
    },
    totalsToday: {
      requests: ledger.state.totalRequestsToday,
      failovers: ledger.state.totalFailoversToday,
      cacheHits: ledger.state.totalCacheHitsToday,
      costUsd: paidSpentToday,
    },
    accounts: accountsSnapshot,
    inflightRequests: extras.inflightRequests || [],
    projectPolicies: extras.projectPolicies || [],
    auditSummary: extras.auditSummary || null,
    discoveryLastSyncedAt: extras.discoveryLastSyncedAt || null,
    providers,
    problemsToSolve: problems.map((r) => ({
      compositeId: r.compositeId,
      providerId: r.providerId,
      status: r.status,
      code: r.code,
      message: r.message,
      kind: r.kind,
      viaGateway: r.viaGateway,
      excludedFromFreeRings: ledger.isExcludedFromFreeRings(r.providerId, r.modelId, nowMs),
      hint: r.hint,
      count: r.count,
      firstAt: r.firstAt,
      lastAt: r.lastAt,
    })),
    recentEvents: ledger.state.recentEvents.slice(-15),
  };
}

export async function handleChatCompletions({
  body,
  reqHeaders,
  urlContext = {},
  res,
  env,
  ledger,
  inflightTracker = null,
  auditStore = null,
  policyStore = null,
  discoveryStore = null,
  timeoutMs = 45000,
  streamIdleMs = 300000, // same as the limit fetch() already applies between two chunks
  refusalReadBudgetMs = REFUSAL_READ_BUDGET_MS,
  spreadState = null,
}) {
  const startedAtMs = Date.now();
  const clientCtx = extractClientContext(reqHeaders, urlContext);
  const projectPolicy = policyStore
    ? policyStore.getPolicy(clientCtx.project)
    : { project: clientCtx.project, mode: "optimum-mix", requireNoDataTraining: false };

  let requestedModel = body.model || "gc-free-coding";
  const effectiveTolerance = normalizeTolerance(clientCtx.tolerance, requestedModel);
  const toleranceProfile = getToleranceProfile(effectiveTolerance, requestedModel);
  const headerPrivacy = String(reqHeaders["x-gc-privacy"] || "").toLowerCase();
  const headerRing = String(reqHeaders["x-gc-ring"] || "").toLowerCase();

  let audited = false;
  const recordAudit = (fields) => {
    audited = true;
    if (!auditStore) return;
    auditStore.append({
      atMs: Date.now(),
      project: clientCtx.project,
      job: clientCtx.job,
      agent: clientCtx.agent,
      taskType: clientCtx.taskType,
      requestedModel: body.model || "gc-free-coding",
      tolerance: effectiveTolerance,
      latencyMs: Date.now() - startedAtMs,
      ...fields,
    });
  };

  // Enforce per-project tier & data-training policy!
  if (projectPolicy.mode === "subscription-only") {
    const blockMsg = `Project '${clientCtx.project}' is locked to 'subscription-only' (preferred CLI: '${projectPolicy.preferredSubscription || "agy"}'). Bind its rig agents to '${projectPolicy.preferredSubscription || "agy"}' in city.toml rather than token APIs.`;
    recordAudit({
      status: "blocked",
      errorCode: "PROJECT_POLICY_SUBSCRIPTION_ONLY",
      tier: "subscription",
      trainsOnData: false,
      rationale: `Blocked by project policy (subscription-only): ${blockMsg}`,
    });
    throw new PolicyError(
      blockMsg,
      "PROJECT_POLICY_SUBSCRIPTION_ONLY",
      403
    );
  }

  let effectivePaidCapUsd = ledger.getDailyPaidCapUsd(env);
  if (projectPolicy.mode === "free-only") {
    if (
      requestedModel === "gc-paid-budget" ||
      (requestedModel.startsWith("openrouter/") && !requestedModel.endsWith(":free"))
    ) {
      const blockMsg = `Project '${clientCtx.project}' is locked to 'free-only' ($0.00). Paid API models are prohibited for this project.`;
      recordAudit({
        status: "blocked",
        errorCode: "PROJECT_POLICY_FREE_ONLY",
        tier: "paid-api",
        trainsOnData: false,
        rationale: `Blocked by project policy (free-only): ${blockMsg}`,
      });
      throw new PolicyError(
        blockMsg,
        "PROJECT_POLICY_FREE_ONLY",
        403
      );
    }
    effectivePaidCapUsd = 0;
  } else if (projectPolicy.mode === "paid-api-only") {
    if (VIRTUAL_MODELS[requestedModel]) {
      requestedModel = "gc-paid-budget";
    } else if (
      requestedModel !== "gc-paid-budget" &&
      (!requestedModel.startsWith("openrouter/") || requestedModel.endsWith(":free"))
    ) {
      const blockMsg = `Project '${clientCtx.project}' is locked to 'paid-api-only'. Free-allowance sandbox models are blocked for this project.`;
      recordAudit({
        status: "blocked",
        errorCode: "PROJECT_POLICY_PAID_ONLY",
        tier: "free",
        trainsOnData: false,
        rationale: `Blocked by project policy (paid-api-only): ${blockMsg}`,
      });
      throw new PolicyError(
        blockMsg,
        "PROJECT_POLICY_PAID_ONLY",
        403
      );
    }
  }

  const effectivePrivacy =
    headerPrivacy === "private" || projectPolicy.requireNoDataTraining
      ? "private"
      : "oss";

  let resolved;
  try {
    resolved = resolveCandidates(requestedModel, {
      privacy: effectivePrivacy,
      ring: headerRing === "patrol" || headerRing === "coding" ? headerRing : null,
      dailyPaidCapUsd: effectivePaidCapUsd,
      tolerance: effectiveTolerance,
    });
  } catch (err) {
    if (err instanceof PolicyError) {
      recordAudit({
        status: "blocked",
        errorCode: err.code,
        tier: requestedModel === "gc-paid-budget" ? "paid-api" : "free",
        trainsOnData: false,
        rationale: `Blocked by policy (${err.code}): ${err.message}`,
      });
    }
    throw err;
  }

  const estInTokens = estimateInputTokens(body.messages);
  const estOutTokens = Math.min(Number(body.max_tokens) || 512, 2048);
  const cfBudget = cloudflareTokenBudget(body);
  const cfNeuronsToReserve = (model) => estimateCloudflareNeurons(model, cfBudget.tokensIn, cfBudget.tokensOut);
  const isStream = Boolean(body.stream);
  const failoverTrail = [];
  let networkAttempts = 0;

  // A client that leaves is no provider failure: stop the upstream request and try nobody else.
  let clientGone = false;
  let upstreamAbort = null;
  res.once("close", () => {
    if (res.writableFinished) return;
    clientGone = true;
    upstreamAbort?.abort();
  });
  let ineligibleCriticalSkips = 0;

  // The provider's own reason for a 401/402/403/404: never a key, an account id or the user's text.
  const quotesRequest = requestQuoteTest(body.messages);
  let refusalReadMsLeft = refusalReadBudgetMs;
  const readRefusal = async (upstreamResp, controller, provider, model, viaGateway) => {
    const startedMs = performance.now();
    const waitMs = Math.min(MAX_BODY_WAIT_MS, refusalReadMsLeft);
    const errorBody = await readErrorBody(upstreamResp, controller, { waitMs });
    refusalReadMsLeft -= performance.now() - startedMs;
    return describeRefusal({
      status: upstreamResp.status,
      bodyText: errorBody.text,
      bodyComplete: errorBody.complete,
      env,
      providerId: provider.id,
      modelId: model.id,
      viaGateway,
      quotesRequest,
    });
  };

  let candidateList = resolved.candidates;
  if (resolved.isVirtual && effectiveTolerance === "strict") {
    const strong = candidateList.filter((c) => (c.model.tierClass || "standard") !== "fast");
    const fast = candidateList.filter((c) => c.model.tierClass === "fast");
    candidateList = [...strong, ...fast];
  }

  // Spreading applies to the free virtual rings only: never to an exact model, never to the paid ring.
  // When it does not apply (or GC_ROUTER_SPREAD=0) the loop below walks the ring top-down.
  const spreadAllowed =
    Boolean(spreadState) &&
    isSpreadEnabled(env) &&
    resolved.isVirtual &&
    !resolved.allowPaid;

  const hasMultiTurnToolHistory =
    Array.isArray(body.messages) &&
    body.messages.some(
      (m) =>
        m &&
        typeof m === "object" &&
        (m.role === "tool" || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0))
    );

  // Returns null when the candidate may be tried now, otherwise the reason it is skipped.
  const precheckCandidate = ({ provider, model, isPaid }) => {
    // Enforce Critical (τ=0) no-downgrade quality gate before any lightweight network call
    if (
      effectiveTolerance === "critical" &&
      !inferCriticalEligibility(model.id, model.criticalEligible)
    ) {
      return "skipped(ineligible-critical-tau0)";
    }
    const cfg = isProviderConfigured(provider, env);
    if (!cfg.configured) {
      return "skipped(no-key)";
    }
    if (
      !isPaid &&
      discoveryStore &&
      discoveryStore.isRetiredUpstream(provider.id, model.id)
    ) {
      return "skipped(retired-upstream)";
    }
    // A model that needs a paid plan has left the free rings; asking for it by name still tries it.
    if (
      !isPaid &&
      resolved.isVirtual &&
      ledger.isExcludedFromFreeRings(provider.id, model.id, Date.now())
    ) {
      return "skipped(paid-plan-required)";
    }
    const cdSec = ledger.getCooldownRemainingSec(provider.id, model.id, Date.now());
    if (cdSec > 0) {
      return `skipped(cooldown-${cdSec}s)`;
    }
    // Google AI Studio thinking models require proprietary thought_signature echoed back on Turn 2+ tool_calls,
    // which generic OpenAI-compatible clients (Kilo/Aider/Continue) do not store; skip Google on multi-turn tool histories.
    if (resolved.isVirtual && provider.id === "google" && hasMultiTurnToolHistory) {
      return "skipped(openai-tool-thought-signature-incompat)";
    }
    // Groq Free Developer Tier enforces a 12k TPM window per model; route 11k+ token prompts straight to 128k+ providers.
    if (resolved.isVirtual && provider.id === "groq" && estInTokens > 11000) {
      return `skipped(prompt-${estInTokens}tok-exceeds-groq-12k-tpm)`;
    }
    if (provider.id === "cloudflare") {
      const estNeurons = cfNeuronsToReserve(model);
      const budget = ledger.canSpendCloudflareNeurons(estNeurons, env, Date.now());
      if (!budget.allowed) {
        return `skipped(neuron-watermark-${budget.used}/${budget.watermark})`;
      }
    }
    return null;
  };

  const fitsContext = ({ model }) =>
    estInTokens + estOutTokens <= (model.contextWindow || 128000);

  // Each candidate's skip is written down once, even though the loop checks it a second time.
  const notedSkips = new Set();
  const noteSkip = (c, skip) => {
    if (notedSkips.has(c)) return;
    notedSkips.add(c);
    if (skip === "skipped(ineligible-critical-tau0)") ineligibleCriticalSkips += 1;
    failoverTrail.push(`${c.provider.id}/${c.model.id}:${skip}`);
  };

  let selection = {
    mode: "waterfall",
    baseline: null, // filled in with the first candidate that passes the checks
    chosen: null,
    floorTier: null,
    peers: [],
    reason: spreadAllowed
      ? "no eligible candidates"
      : !resolved.isVirtual
        ? "exact model requested"
        : resolved.allowPaid
          ? "paid ring is never spread"
          : "spreading is switched off",
  };

  const spreadKey = [
    clientCtx.project,
    clientCtx.agent,
    clientCtx.job,
    requestedModel,
    effectivePrivacy,
  ].join("|");

  const eligible = [];
  const skipped = [];
  if (spreadAllowed) {
    for (const c of candidateList) {
      const skip = precheckCandidate(c);
      if (skip) {
        noteSkip(c, skip);
        skipped.push(c);
      } else {
        eligible.push(c);
      }
    }
    const nowMs = Date.now();
    const headroomOk = ({ provider, model }) => {
      if (provider.id === "cloudflare") {
        const estNeurons = cfNeuronsToReserve(model);
        const budget = ledger.canSpendCloudflareNeurons(estNeurons * 2, env, nowMs);
        if (!budget.allowed) return false;
      }
      const pState = ledger.state.providers[provider.id] || {};
      if (pState.remainingRequestsHeader === "0") {
        const resetAt = pState.resetRequestsAtMs;
        if (!resetAt || resetAt > nowMs) return false;
      }
      return true;
    };
    const spreadResult = orderForSpread({
      eligible,
      skipped,
      allowTraining: false,
      sameTierOnly: false,
      state: spreadState,
      key: spreadKey,
      nowMs,
      headroomOk,
      fitsContext,
      floorTier: RING_FLOOR_TIER[resolved.ring] || null,
      strict: effectiveTolerance === "strict",
      inflight: Object.fromEntries(ledger.inflight),
    });
    candidateList = spreadResult.ordered;
    selection = spreadResult.selection;
    if (selection.peers.length > 0) {
      for (const e of selection.excluded) failoverTrail.push(`${e.composite}:${e.reason}`);
    }
  }

  const reqId = inflightTracker
    ? inflightTracker.start({
        project: clientCtx.project,
        job: clientCtx.job,
        agent: clientCtx.agent,
        taskType: clientCtx.taskType,
        requestedModel,
        tolerance: effectiveTolerance,
        rationale: `${toleranceProfile.shortLabel}: evaluating ${requestedModel} waterfall...`,
        stream: isStream,
      })
    : null;

  // A provider that takes requests and never answers would cost the time limit once for each of its models. The rest
  // of its models go behind everybody else, training providers included: those are in the list only for open work.
  const timeouts = new Map(); // provider id -> requests that ran into the time limit
  const noteTimeout = (candidate) => {
    const { id } = candidate.provider;
    timeouts.set(id, (timeouts.get(id) || 0) + 1);
    if (!spreadAllowed || timeouts.get(id) !== TIMEOUTS_BEFORE_OTHERS) return;
    const rest = candidateList.splice(candidateList.indexOf(candidate) + 1);
    const others = rest.filter((c) => c.provider.id !== id);
    const same = rest.filter((c) => c.provider.id === id);
    candidateList.push(...others, ...same);
    if (others.length > 0 && same.length > 0) {
      failoverTrail.push(`${id}/other-models:postponed(${TIMEOUTS_BEFORE_OTHERS}-timeouts)`);
    }
  };

  let attempted = {}; // the latest attempt, for the audit line of an unexpected error
  const rejectedAsTooLong = new Set();
  try {
  for (const candidate of candidateList) {
    const { provider, model, isPaid } = candidate;
    if (clientGone) {
      recordAudit({
        status: "cancelled",
        errorCode: "CLIENT_DISCONNECTED",
        attempts: networkAttempts,
        failoverTrail,
        rationale: "The client disconnected before an answer arrived.",
      });
      return;
    }
    if (rejectedAsTooLong.has(model)) continue; // the patrol ring lists one model twice
    const nowMs = Date.now();
    const skip = precheckCandidate(candidate);
    if (skip) {
      noteSkip(candidate, skip);
      continue;
    }
    const actualComposite = `${provider.id}/${model.id}`;
    if (!selection.chosen) {
      selection.baseline = actualComposite;
      selection.chosen = actualComposite;
      selection.floorTier = model.tierClass || "standard";
    }
    const cfg = isProviderConfigured(provider, env);

    if (isPaid) {
      const estPaidUsd = estimatePaidCostUsd(model, estInTokens, estOutTokens);
      const paidCheck = ledger.canSpendPaidUsd(estPaidUsd, env, nowMs);
      if (!paidCheck.allowed) {
        const capMsg = `Daily paid USD cap reached ($${paidCheck.used.toFixed(4)} spent / $${paidCheck.cap.toFixed(2)} cap; projected $${paidCheck.projected.toFixed(4)}). Free $0 rings remain available.`;
        recordAudit({
          status: "blocked",
          errorCode: "PAID_BUDGET_CAP_REACHED",
          providerId: provider.id,
          modelId: model.id,
          tier: "paid-api",
          trainsOnData: false,
          failoverTrail,
          rationale: `Blocked by daily paid USD cap: ${capMsg}`,
        });
        throw new PolicyError(
          capMsg,
          "PAID_BUDGET_CAP_REACHED",
          402
        );
      }
    }

    if (!ledger.acquireInflight(provider.id, provider.maxConcurrency)) {
      failoverTrail.push(
        `${provider.id}/${model.id}:skipped(concurrency-cap-${provider.maxConcurrency})`
      );
      continue;
    }

    let cfReservation = 0;
    // True while Cloudflare may have the request and nothing says what it used. However the attempt ends, the
    // reservation is then booked in full (gfr-30a).
    let cfUseUnknown = false;
    if (provider.id === "cloudflare" && !isPaid) {
      const estCfNeurons = cfNeuronsToReserve(model);
      const res = ledger.reserveCloudflareNeurons(estCfNeurons, env, nowMs);
      if (!res.allowed) {
        ledger.releaseInflight(provider.id);
        failoverTrail.push(
          `${provider.id}/${model.id}:skipped(neuron-watermark-reserved-${res.used}/${res.watermark})`
        );
        continue;
      }
      cfReservation = res.reserved;
    }

    attempted = {
      providerId: provider.id,
      modelId: model.id,
      tier: isPaid ? "paid-api" : "free",
      trainsOnData: isPaid ? false : Boolean(provider.trainsOnData),
    };
    let mayHaveWorked = false; // the provider may have the request, and did not turn it down
    let answered = false; // upstream said 200
    let bodyArrived = false; // ... and the whole body came through
    let cacheHit = false;

    // What a streamed answer took, whole or broken off: the provider's own figures, or else what was received.
    const streamUse = (meter) => {
      const isCf = provider.id === "cloudflare";
      const reported = meter?.usage ?? null;
      // OpenRouter finishes a request that is not streamed, and bills all of it, also when nobody waits for the answer
      // (https://openrouter.ai/docs/api/reference/streaming). What it wrote is not known: count the output limit.
      const billedInFull = isPaid && !isStream && mayHaveWorked;
      const tokensIn = reported?.tokensIn || (isCf || billedInFull ? cfBudget.tokensIn : estInTokens);
      let tokensOut = billedInFull ? cfBudget.tokensOut : meter?.tokensOut ?? 0;
      // Cloudflare stops at the output limit, so a count of the text above it is an overcount.
      if (isCf && !reported) tokensOut = Math.min(tokensOut, cfBudget.tokensOut);
      return {
        tokensIn,
        tokensOut,
        neurons: isCf ? estimateCloudflareNeurons(model, tokensIn, tokensOut) : 0,
        costUsd: isPaid && mayHaveWorked ? reported?.costUsd ?? estimatePaidCostUsd(model, tokensIn, tokensOut) : 0,
      };
    };

    // Books what an answer that broke off has used, and writes it down.
    const recordBroken = ({ errorCode, reason, meter = null, useGateway }) => {
      const byClient = errorCode === "CLIENT_DISCONNECTED";
      failoverTrail.push(`${provider.id}/${model.id}:${reason}`);
      const { tokensIn, tokensOut, neurons, costUsd } = streamUse(meter);
      let neuronsDelta = cfUseUnknown ? cfReservation : 0;
      if (cfUseUnknown && (meter?.usage || tokensOut > 0)) {
        // Part of the answer came: that part is booked instead of the reservation.
        cfUseUnknown = false;
        neuronsDelta = neurons;
      }
      ledger.recordPartialUse({ neurons: cfUseUnknown ? 0 : neuronsDelta, costUsd });
      recordAudit({
        status: byClient ? "cancelled" : "error",
        errorCode,
        providerId: provider.id,
        modelId: model.id,
        tier: isPaid ? "paid-api" : "free",
        trainsOnData: isPaid ? false : Boolean(provider.trainsOnData),
        viaCfGateway: useGateway,
        cacheHit,
        attempts: networkAttempts,
        tokensIn,
        tokensOut,
        neuronsDelta,
        costUsd,
        failoverTrail,
        rationale: byClient
          ? `The client disconnected while ${actualComposite} was answering; the upstream request was aborted.${
              costUsd > 0 && !isStream ? " Booked at the most it may cost: the provider bills it in full." : ""
            }`
          : errorCode === "UPSTREAM_BODY_CUT"
            ? `${actualComposite} broke off its answer (${reason}); the client got an error.`
            : `${actualComposite} broke off its streamed answer (${reason}); the client connection was closed.`,
        selection: { ...selection, chosen: actualComposite },
      });
    };
    // Ends a request whose answer broke off. Only a provider fault counts as a failure of the provider.
    const endBroken = (broken) => {
      if (broken.errorCode !== "CLIENT_DISCONNECTED") {
        ledger.markCooldown(provider.id, model.id, 30, broken.reason);
      }
      recordBroken(broken);
      res.destroy();
    };
    // The whole body of an answer that is not streamed; null when the client has left, and then all is done.
    const readWholeBody = async (upstreamResp, useGateway) => {
      try {
        return await upstreamResp.text();
      } catch (bodyErr) {
        if (clientGone) {
          endBroken({ errorCode: "CLIENT_DISCONNECTED", reason: "client-disconnected", useGateway });
          return null;
        }
        const reason = `body-cut(${bodyErr?.cause?.code || bodyErr?.name || "error"})`;
        recordBroken({ errorCode: "UPSTREAM_BODY_CUT", reason, useGateway });
        throw bodyErr;
      }
    };
    try {
      const tryGatewayFirst = shouldAttemptCfGateway(provider, env, ledger, nowMs);
      const modesToTry = tryGatewayFirst ? [true, false] : [false];
      let usageOptionRefused = false;

      for (const useGateway of modesToTry) {
        networkAttempts += 1;
        const modelTrainsOnData = isPaid ? false : Boolean(provider.trainsOnData);
        const inflightRationale = buildRoutingRationale({
          effectiveTolerance,
          toleranceProfile,
          provider,
          model,
          authMode: cfg.mode,
          isPaid,
          modelTrainsOnData,
          useGateway,
          cacheHit: false,
          actualCostUsd: 0,
          failoverTrail,
        });
        if (inflightTracker && reqId) {
          inflightTracker.updateAttempt(reqId, {
            attempt: networkAttempts,
            providerId: provider.id,
            modelId: model.id,
            tier: isPaid ? "paid-api" : "free",
            trainsOnData: modelTrainsOnData,
            viaCfGateway: useGateway,
            tolerance: effectiveTolerance,
            rationale: inflightRationale,
          });
        }
        const baseUrl = (
          useGateway
            ? provider.buildGatewayBaseUrl(env)
            : provider.buildDirectBaseUrl(env)
        ).replace(/\/+$/, "");
        const targetUrl = `${baseUrl}/chat/completions`;
        const upstreamHeaders = buildUpstreamHeaders(provider, env, useGateway);
        const sanitizedMessages = Array.isArray(body.messages)
          ? body.messages.map((m) => {
              if (!m || typeof m !== "object") return m;
              if (
                provider.id === "google" ||
                (provider.id === "nvidia" &&
                  (model.id.startsWith("moonshotai/") ||
                    model.id.startsWith("z-ai/") ||
                    model.id.startsWith("thinkingmachines/")))
              ) {
                return m;
              }
              if (
                m.reasoning_content !== undefined ||
                m.reasoning !== undefined ||
                m.extra_content !== undefined
              ) {
                const { reasoning_content, reasoning, extra_content, ...cleanMsg } = m;
                if (
                  cleanMsg.role === "assistant" &&
                  cleanMsg.content === undefined &&
                  !cleanMsg.tool_calls
                ) {
                  cleanMsg.content = "";
                }
                return cleanMsg;
              }
              return m;
            })
          : body.messages;

        const payloadObj = {
          ...body,
          messages: sanitizedMessages,
          model: model.id,
        };
        if (
          provider.id === "google" &&
          !payloadObj.reasoning_effort
        ) {
          payloadObj.reasoning_effort = "low";
        } else if (
          provider.id === "nvidia" &&
          (model.id === "thinkingmachines/inkling-2-mini" ||
            model.id === "moonshotai/kimi-k3.1-pro") &&
          !payloadObj.reasoning_effort
        ) {
          payloadObj.reasoning_effort = "low";
        } else if (
          provider.id === "nvidia" &&
          !model.id.startsWith("thinkingmachines/") &&
          !model.id.startsWith("moonshotai/") &&
          payloadObj.chat_template_kwargs === undefined &&
          !payloadObj.reasoning_effort
        ) {
          payloadObj.chat_template_kwargs = { enable_thinking: false };
        }
        const addsUsage =
          isStream &&
          Boolean(provider.streamUsageOption) &&
          !usageOptionRefused &&
          !ledger.noStreamUsageOption.has(actualComposite) &&
          body.stream_options?.include_usage !== true;
        if (addsUsage) payloadObj.stream_options = { ...body.stream_options, include_usage: true };
        const upstreamBody = JSON.stringify(
          provider.id === "cloudflare" ? withCloudflareOutputLimit(payloadObj) : payloadObj
        );

        const controller = new AbortController();
        upstreamAbort = controller;
        if (clientGone) controller.abort();
        mayHaveWorked = !clientGone;
        cfUseUnknown = cfReservation > 0 && !clientGone;
        const headerTimeoutMs = isStream ? Math.min(timeoutMs, 35000) : timeoutMs;
        const timer = setTimeout(() => controller.abort(), headerTimeoutMs);
        let upstreamResp;
        try {
          upstreamResp = await fetch(targetUrl, {
            method: "POST",
            headers: upstreamHeaders,
            body: upstreamBody,
            signal: controller.signal,
          });
        } catch (netErr) {
          clearTimeout(timer);
          if (neverConnected(netErr)) {
            mayHaveWorked = false;
            cfUseUnknown = false;
          }
          if (clientGone) {
            endBroken({ errorCode: "CLIENT_DISCONNECTED", reason: "client-disconnected", useGateway });
            return;
          }
          if (useGateway) {
            // Gateway unreachable; retry direct immediately
            ledger.gatewayUnavailableUntilMs = Date.now() + 5 * 60 * 1000;
            failoverTrail.push(`${provider.id}/cf-gateway:network-fallback-direct`);
            if (cfUseUnknown) {
              // The gateway may have passed the request on, so the direct try is a second one with its own reservation.
              cfUseUnknown = false;
              ledger.bookCloudflareReservation(cfReservation);
              const second = ledger.reserveCloudflareNeurons(cfReservation, env);
              cfReservation = second.reserved;
              if (!second.allowed) {
                failoverTrail.push(
                  `${provider.id}/${model.id}:skipped(neuron-watermark-${second.used}/${second.watermark})`
                );
                break;
              }
            }
            continue;
          }
          ledger.markCooldown(
            provider.id,
            model.id,
            30,
            `network:${netErr.name || "error"}`
          );
          failoverTrail.push(
            `${provider.id}/${model.id}:network-error${cfUseUnknown ? `(unfinished-${cfReservation}-neurons-booked)` : ""}`
          );
          if (controller.signal.aborted) noteTimeout(candidate);
          break;
        }
        clearTimeout(timer);
        if (!upstreamResp.ok && !TIMED_OUT_STATUSES.has(upstreamResp.status)) {
          mayHaveWorked = false;
          cfUseUnknown = false;
        }

        ledger.updateRateLimitHeaders(provider.id, upstreamResp.headers, Date.now(), model.id);

        // If Cloudflare AI Gateway returned 404/401 because the gateway isn't created yet, fall back to direct
        if (
          useGateway &&
          (upstreamResp.status === 404 ||
            (upstreamResp.status === 401 && provider.id !== "cloudflare"))
        ) {
          ledger.gatewayUnavailableUntilMs = Date.now() + 5 * 60 * 1000;
          const gwRefusal = await readRefusal(upstreamResp, controller, provider, model, true);
          failoverTrail.push(
            `${provider.id}/cf-gateway:${formatRefusalStep(gwRefusal)}-fallback-direct`
          );
          continue;
        }

        if (upstreamResp.status === 429) {
          let errBody = "";
          try {
            errBody = await upstreamResp.text();
          } catch {
            // ignore
          }
          if (
            provider.id === "cloudflare" &&
            (errBody.includes("10,000 neurons") || errBody.includes("4006"))
          ) {
            const nowTs = Date.now();
            const secToUtcMidnight = Math.max(
              60,
              Math.ceil((nextUtcMidnightMs(nowTs) - nowTs) / 1000)
            );
            ledger.state.cloudflareNeuronsUsed = 10000;
            for (const cfModel of provider.models) {
              ledger.markCooldown(
                provider.id,
                cfModel.id,
                secToUtcMidnight,
                "cf-daily-10k-neurons-exhausted",
                nowTs
              );
            }
            failoverTrail.push(`${provider.id}/${model.id}:cf-10k-neurons-exhausted`);
            break;
          }
          const retry = readRetryAfter(upstreamResp.headers, 60);
          const retrySec = retry.seconds;
          ledger.markCooldown(
            provider.id,
            model.id,
            retrySec,
            `http-429(retry-${retrySec}s)`,
            Date.now(),
            retry
          );
          failoverTrail.push(`${provider.id}/${model.id}:http-429(cooldown-${retrySec}s)`);
          break;
        }

        if (upstreamResp.status >= 500) {
          ledger.markCooldown(provider.id, model.id, 30, `http-${upstreamResp.status}`);
          failoverTrail.push(`${provider.id}/${model.id}:http-${upstreamResp.status}`);
          break;
        }

        if (REFUSAL_STATUSES.has(upstreamResp.status)) {
          const refusal = await readRefusal(upstreamResp, controller, provider, model, useGateway);
          if (clientGone) {
            // The body was cut on this side: what it says is not the provider's reason.
            endBroken({ errorCode: "CLIENT_DISCONNECTED", reason: "client-disconnected", useGateway });
            return;
          }
          ledger.recordRefusal(provider.id, model.id, refusal);
          ledger.markCooldown(
            provider.id,
            model.id,
            300,
            `http-${upstreamResp.status}${refusal.code ? `-code-${refusal.code}` : ""}:${refusal.kind}`
          );
          failoverTrail.push(`${provider.id}/${model.id}:${formatRefusalStep(refusal)}`);
          break;
        }

        if (!upstreamResp.ok) {
          const errText = await readWholeBody(upstreamResp, useGateway);
          if (errText === null) return;
          if (
            upstreamResp.status === 400 &&
            /valid API key|API_KEY_INVALID/i.test(errText)
          ) {
            ledger.markCooldown(provider.id, model.id, 300, "http-400-invalid-key");
            failoverTrail.push(`${provider.id}/${model.id}:http-400-invalid-key`);
            break;
          }
          // Not a fault in the request: the same model answers 400 to everything until its provider brings it back.
          if (saysOutOfService(upstreamResp.status, errText, upstreamBody)) {
            ledger.markCooldown(provider.id, model.id, OUT_OF_SERVICE_COOLDOWN_SEC, OUT_OF_SERVICE_REASON);
            failoverTrail.push(`${provider.id}/${model.id}:${OUT_OF_SERVICE_REASON}`);
            break;
          }
          // The model may not know the option the router added: ask once more without it.
          if (addsUsage && (upstreamResp.status === 400 || upstreamResp.status === 422) && !clientGone) {
            usageOptionRefused = true;
            modesToTry.push(useGateway);
            failoverTrail.push(`${provider.id}/${model.id}:http-${upstreamResp.status}-retry-without-usage-option`);
            continue;
          }
          if (
            resolved.isVirtual &&
            (upstreamResp.status === 400 ||
              upstreamResp.status === 413 ||
              upstreamResp.status === 422)
          ) {
            // A request above the catalogue limit was a try: no cooldown, no failure for the provider.
            if (spreadAllowed && !fitsContext(candidate)) {
              rejectedAsTooLong.add(model);
              failoverTrail.push(
                `${provider.id}/${model.id}:http-${upstreamResp.status}-over-context-limit`
              );
              break;
            }
            ledger.markCooldown(
              provider.id,
              model.id,
              45,
              `http-${upstreamResp.status}-compat-failover`
            );
            failoverTrail.push(
              `${provider.id}/${model.id}:http-${upstreamResp.status}-compat-failover`
            );
            break;
          }
          res.writeHead(upstreamResp.status, {
            "content-type": "application/json",
            "x-gc-provider": provider.id,
            "x-gc-model": model.id,
            "x-gc-cost-usd": "0.000000",
          });
          res.end(errText);
          return;
        }

        const cacheStatus =
          (upstreamResp.headers.get("cf-aig-cache-status") || "").toUpperCase();
        cacheHit = cacheStatus === "HIT";
        if (cacheHit) cfUseUnknown = false;

        const preliminaryRationale = buildRoutingRationale({
          effectiveTolerance,
          toleranceProfile,
          provider,
          model,
          authMode: cfg.mode,
          isPaid,
          modelTrainsOnData,
          useGateway,
          cacheHit,
          actualCostUsd: 0,
          failoverTrail,
        });

        answered = true;
        if (usageOptionRefused) ledger.noStreamUsageOption.add(actualComposite);
        const auditSelection = {
          ...selection,
          chosen: actualComposite,
          failoverFrom: selection.chosen !== actualComposite ? selection.chosen : null,
        };
        const spreadSuffix = spreadAllowed
          ? `; spread: ${actualComposite} chosen (${selection.reason}; waterfall would pick ${selection.baseline}${
              auditSelection.failoverFrom ? `; failover from ${auditSelection.failoverFrom}` : ""
            })`
          : "";
        const commonOutHeaders = {
          "x-gc-provider": provider.id,
          "x-gc-model": model.id,
          "x-gc-selection": selection.mode,
          "x-gc-tier": isPaid ? "paid-api" : "free",
          "x-gc-tolerance": effectiveTolerance,
          "x-gc-rationale": sanitizeHeaderAscii(preliminaryRationale),
          "x-gc-trains-on-data": modelTrainsOnData ? "true" : "false",
          "x-gc-project": clientCtx.project,
          "x-gc-job": clientCtx.job,
          "x-gc-Attempts": String(networkAttempts),
          "x-gc-attempts": String(networkAttempts),
          "x-gc-via-cf-gateway": useGateway ? "true" : "false",
          "x-gc-cache-hit": cacheHit ? "true" : "false",
          "x-gc-cost-usd": "0.000000",
        };
        if (failoverTrail.length > 0) {
          commonOutHeaders["x-gc-failover-trail"] = trailForHeader(failoverTrail);
        }

        if (isStream && upstreamResp.body) {
          res.writeHead(200, {
            "content-type":
              upstreamResp.headers.get("content-type") || "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
            ...commonOutHeaders,
          });
          const meter = new StreamMeter({ dropUsagePart: addsUsage });
          let stalled = false;
          const startIdleTimer = () =>
            setTimeout(() => {
              stalled = true;
              controller.abort();
            }, streamIdleMs);
          let idleTimer = startIdleTimer();
          const pass = async (bytes) => {
            if (bytes.length > 0) res.write(bytes);
            if (res.writableLength <= MAX_UNREAD_BYTES || clientGone) return;
            // Too much is waiting for the client: read no more from the provider until it is taken. That is no stall of
            // the provider. A client that takes nothing at all for as long is disconnected (Node does that).
            clearTimeout(idleTimer);
            res.setTimeout(streamIdleMs);
            await drained(res);
            res.setTimeout(0);
            idleTimer = startIdleTimer();
          };
          try {
            const nodeStream = Readable.fromWeb(upstreamResp.body);
            for await (const chunk of nodeStream) {
              const bytes = meter.push(chunk);
              if (clientGone) break;
              idleTimer.refresh();
              await pass(bytes);
            }
            const last = meter.end();
            if (!clientGone && last.length > 0) res.write(last);
          } catch (streamErr) {
            meter.end();
            if (!clientGone) {
              const reason = stalled
                ? `stream-stalled(${Math.round(streamIdleMs / 1000)}s)`
                : `stream-cut(${streamErr?.cause?.code || streamErr?.name || "error"})`;
              const errorCode = stalled ? "UPSTREAM_STREAM_STALLED" : "UPSTREAM_STREAM_CUT";
              endBroken({ errorCode, reason, meter, useGateway });
              return;
            }
          } finally {
            clearTimeout(idleTimer);
          }
          if (clientGone) {
            endBroken({ errorCode: "CLIENT_DISCONNECTED", reason: "client-disconnected", meter, useGateway });
            return;
          }
          bodyArrived = true;
          res.end();

          const { tokensIn, tokensOut, neurons: actualNeurons, costUsd: streamCostUsd } = streamUse(meter);
          const streamRationale = buildRoutingRationale({
            effectiveTolerance,
            toleranceProfile,
            provider,
            model,
            authMode: cfg.mode,
            isPaid,
            modelTrainsOnData,
            useGateway,
            cacheHit,
            actualCostUsd: streamCostUsd,
            failoverTrail,
          }) + spreadSuffix;
          cfUseUnknown = false;
          Object.assign(attempted, { tokensIn, tokensOut, neuronsDelta: actualNeurons, costUsd: streamCostUsd });
          ledger.recordSuccess({
            providerId: provider.id,
            modelId: model.id,
            requestedModel,
            attempts: networkAttempts,
            failoverTrail,
            tokensIn,
            tokensOut,
            neuronsDelta: actualNeurons,
            costUsd: streamCostUsd,
            viaCfGateway: useGateway,
            cacheHit,
          });
          recordAudit({
            status: "ok",
            providerId: provider.id,
            modelId: model.id,
            tier: isPaid ? "paid-api" : "free",
            trainsOnData: modelTrainsOnData,
            viaCfGateway: useGateway,
            cacheHit,
            attempts: networkAttempts,
            tokensIn,
            tokensOut,
            neuronsDelta: actualNeurons,
            costUsd: streamCostUsd,
            failoverTrail,
            rationale: streamRationale,
            selection: auditSelection,
          });
          return;
        }

        // Non-streaming JSON response
        const rawText = await readWholeBody(upstreamResp, useGateway);
        if (rawText === null) return;
        bodyArrived = true;
        // Without usage figures Cloudflare is booked at what was reserved.
        let tokensIn = provider.id === "cloudflare" ? cfBudget.tokensIn : estInTokens;
        let tokensOut = provider.id === "cloudflare" ? cfBudget.tokensOut : estOutTokens;
        let reportedCostUsd = null;
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && parsed.usage) {
            tokensIn = Number(parsed.usage.prompt_tokens) || tokensIn;
            tokensOut = Number(parsed.usage.completion_tokens) || tokensOut;
            if (typeof parsed.usage.cost === "number" && parsed.usage.cost >= 0) {
              reportedCostUsd = parsed.usage.cost;
            }
          }
        } catch {
          // Keep estimates if non-JSON body
        }

        const actualCostUsd = isPaid
          ? reportedCostUsd !== null
            ? reportedCostUsd
            : estimatePaidCostUsd(model, tokensIn, tokensOut)
          : 0;
        const finalRationale = buildRoutingRationale({
          effectiveTolerance,
          toleranceProfile,
          provider,
          model,
          authMode: cfg.mode,
          isPaid,
          modelTrainsOnData,
          useGateway,
          cacheHit,
          actualCostUsd,
          failoverTrail,
        }) + spreadSuffix;
        commonOutHeaders["x-gc-cost-usd"] = actualCostUsd.toFixed(6);
        commonOutHeaders["x-gc-rationale"] = sanitizeHeaderAscii(finalRationale);

        const actualNeurons =
          provider.id === "cloudflare"
            ? estimateCloudflareNeurons(model, tokensIn, tokensOut)
            : 0;
        cfUseUnknown = false;
        Object.assign(attempted, { tokensIn, tokensOut, neuronsDelta: actualNeurons, costUsd: actualCostUsd });
        ledger.recordSuccess({
          providerId: provider.id,
          modelId: model.id,
          requestedModel,
          attempts: networkAttempts,
          failoverTrail,
          tokensIn,
          tokensOut,
          neuronsDelta: actualNeurons,
          costUsd: actualCostUsd,
          viaCfGateway: useGateway,
          cacheHit,
        });
        recordAudit({
          status: "ok",
          providerId: provider.id,
          modelId: model.id,
          tier: isPaid ? "paid-api" : "free",
          trainsOnData: modelTrainsOnData,
          viaCfGateway: useGateway,
          cacheHit,
          attempts: networkAttempts,
          tokensIn,
          tokensOut,
          neuronsDelta: actualNeurons,
          costUsd: actualCostUsd,
          failoverTrail,
          rationale: finalRationale,
          selection: auditSelection,
        });

        res.writeHead(200, {
          "content-type": "application/json",
          ...commonOutHeaders,
        });
        res.end(rawText);
        return;
      }
    } finally {
      // Runs once per attempt, in the same tick as recordSuccess(), which books the real neurons.
      if (cfUseUnknown) ledger.bookCloudflareReservation(cfReservation);
      else ledger.releaseCloudflareNeurons(cfReservation);
      ledger.releaseInflight(provider.id);
      // Every 200 counts as use of the provider; only a complete answer pins the agent to it.
      if (spreadAllowed && answered) {
        spreadState.noteServed(provider.id, bodyArrived ? spreadKey : null, model.id);
      }
    }
  }

  // A model asked for by name that is out of service, found now or by an earlier request: say that, and not that
  // the free pool is empty.
  const named = !resolved.isVirtual && ineligibleCriticalSkips === 0 ? resolved.candidates[0] : null;
  const nowMs = Date.now();
  const outOfServiceUntilMs = named ? ledger.getOutOfServiceUntilMs(named.provider.id, named.model.id, nowMs) : 0;

  const isCriticalRefusal = effectiveTolerance === "critical";
  const exhaustedCode = outOfServiceUntilMs
    ? "MODEL_OUT_OF_SERVICE"
    : isCriticalRefusal
      ? "CRITICAL_QUALITY_GATE_EXHAUSTED"
      : "FREE_POOL_EXHAUSTED";
  const exhaustedMessage = outOfServiceUntilMs
    ? `${named.provider.name} has taken '${named.provider.id}/${named.model.id}' out of service for now (HTTP 400, "DEGRADED"). The request itself is not at fault. The router asks this model again in ${formatCountdown(Math.ceil((outOfServiceUntilMs - nowMs) / 1000))}; until then use another model or a gc-free-* ring.`
    : isCriticalRefusal
      ? `Critical (τ=0) quality gate refused to silently downgrade to a lightweight model: no criticalEligible (frontier / ≥70B high-reasoning) model is currently available for '${requestedModel}' (rejected ${ineligibleCriticalSkips} lightweight candidate(s)).`
      : "All $0 free-tier candidates for this capability ring are currently unconfigured, cooling down from rate limits, or at the daily Neuron safety watermark. Paid fallback is strictly disabled ($0 guarantee).";

  recordAudit({
    status: "exhausted",
    errorCode: exhaustedCode,
    attempts: networkAttempts,
    failoverTrail,
    rationale: exhaustedMessage,
  });

  // All candidates exhausted or skipped
  res.writeHead(503, {
    "content-type": "application/json",
    "x-gc-cost-usd": "0.000000",
    "x-gc-tolerance": effectiveTolerance,
    "x-gc-rationale": sanitizeHeaderAscii(exhaustedMessage),
  });
  res.end(
    JSON.stringify({
      error: {
        message: exhaustedMessage,
        type: exhaustedCode.toLowerCase(),
        code: exhaustedCode,
        tolerance: effectiveTolerance,
        rationale: exhaustedMessage,
        requestedModel,
        failoverTrail,
      },
    })
  );
  } catch (err) {
    // Whatever goes wrong, such as an answer that could not be booked, the request leaves one line.
    if (!audited) {
      recordAudit({
        ...attempted,
        status: "error",
        errorCode: "ROUTER_ERROR",
        attempts: networkAttempts,
        failoverTrail,
        rationale: `The router failed while it handled this request (${err?.code || err?.name || "error"}).`,
        selection,
      });
    }
    throw err;
  } finally {
    if (inflightTracker && reqId) {
      inflightTracker.finish(reqId);
    }
  }
}

export { PolicyError };
