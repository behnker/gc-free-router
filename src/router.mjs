// src/router.mjs — 10-Provider $0 Waterfall Execution Engine (Streaming + Non-Streaming)
import { Readable } from "node:stream";
import { extractClientContext } from "./audit.mjs";
import {
  PolicyError,
  PROVIDERS,
  VIRTUAL_MODELS,
  estimateCloudflareNeurons,
  estimatePaidCostUsd,
  isProviderConfigured,
  listAllAllowlistedModels,
  resolveCandidates,
} from "./catalog.mjs";
import {
  formatCountdown,
  nextPacificMidnightMs,
  nextUtcMidnightMs,
  parseRetryAfterSeconds,
} from "./ledger.mjs";

function estimateInputTokens(messages) {
  if (!Array.isArray(messages)) return 64;
  const chars = JSON.stringify(messages).length;
  return Math.max(16, Math.ceil(chars / 4));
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
  const providerKey = (env[provider.envKey] || "").trim();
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

function computeProviderReset(p, pState, activeCooldownMin, cfCapReached, nowMs) {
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

  // 2. Live upstream x-ratelimit-reset-* header observed and still in future
  const headerResetMs = Math.max(
    pState.resetRequestsAtMs || 0,
    pState.resetTokensAtMs || 0
  );
  if (headerResetMs > nowMs) {
    const sec = Math.max(1, Math.ceil((headerResetMs - nowMs) / 1000));
    return {
      resetScheduleLabel: policy.label,
      nextResetAtMs: headerResetMs,
      nextResetAtIso: new Date(headerResetMs).toISOString(),
      nextResetInSec: sec,
      nextResetHuman: formatCountdown(sec),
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

  const providers = Object.values(PROVIDERS).map((p) => {
    const cfg = isProviderConfigured(p, env);
    const pState = ledger.state.providers[p.id] || {};
    const modelStatuses = p.models.map((m) => {
      const cd = ledger.getCooldownRemainingSec(p.id, m.id, nowMs);
      return {
        id: m.id,
        compositeId: `${p.id}/${m.id}`,
        rings: m.rings,
        cooldownSec: p.id === "cloudflare" && cfCapReached ? Math.max(cd, utcResetSec) : cd,
      };
    });
    const activeCooldownMin =
      modelStatuses.length > 0
        ? Math.min(...modelStatuses.map((m) => m.cooldownSec))
        : 0;
    const resetInfo = computeProviderReset(
      p,
      pState,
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
      remainingRequestsHeader: pState.remainingRequestsHeader || null,
      remainingTokensHeader: pState.remainingTokensHeader || null,
      ...resetInfo,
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
  timeoutMs = 30000,
}) {
  const startedAtMs = Date.now();
  const clientCtx = extractClientContext(reqHeaders, urlContext);
  const projectPolicy = policyStore
    ? policyStore.getPolicy(clientCtx.project)
    : { project: clientCtx.project, mode: "optimum-mix", requireNoDataTraining: false };

  let requestedModel = body.model || "gc-free-coding";
  const headerPrivacy = String(reqHeaders["x-gc-privacy"] || "").toLowerCase();
  const headerRing = String(reqHeaders["x-gc-ring"] || "").toLowerCase();

  const recordAudit = (fields) => {
    if (!auditStore) return;
    auditStore.append({
      atMs: Date.now(),
      project: clientCtx.project,
      job: clientCtx.job,
      agent: clientCtx.agent,
      taskType: clientCtx.taskType,
      requestedModel: body.model || "gc-free-coding",
      latencyMs: Date.now() - startedAtMs,
      ...fields,
    });
  };

  // Enforce per-project tier & data-training policy!
  if (projectPolicy.mode === "subscription-only") {
    recordAudit({
      status: "blocked",
      errorCode: "PROJECT_POLICY_SUBSCRIPTION_ONLY",
      tier: "subscription",
      trainsOnData: false,
    });
    throw new PolicyError(
      `Project '${clientCtx.project}' is locked to 'subscription-only' (preferred CLI: '${projectPolicy.preferredSubscription || "agy"}'). Bind its rig agents to '${projectPolicy.preferredSubscription || "agy"}' in city.toml rather than token APIs.`,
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
      recordAudit({
        status: "blocked",
        errorCode: "PROJECT_POLICY_FREE_ONLY",
        tier: "paid-api",
        trainsOnData: false,
      });
      throw new PolicyError(
        `Project '${clientCtx.project}' is locked to 'free-only' ($0.00). Paid API models are prohibited for this project.`,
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
      recordAudit({
        status: "blocked",
        errorCode: "PROJECT_POLICY_PAID_ONLY",
        tier: "free",
        trainsOnData: false,
      });
      throw new PolicyError(
        `Project '${clientCtx.project}' is locked to 'paid-api-only'. Free-allowance sandbox models are blocked for this project.`,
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
    });
  } catch (err) {
    if (err instanceof PolicyError) {
      recordAudit({
        status: "blocked",
        errorCode: err.code,
        tier: requestedModel === "gc-paid-budget" ? "paid-api" : "free",
        trainsOnData: false,
      });
    }
    throw err;
  }

  const estInTokens = estimateInputTokens(body.messages);
  const estOutTokens = Math.min(Number(body.max_tokens) || 512, 2048);
  const isStream = Boolean(body.stream);
  const failoverTrail = [];
  let networkAttempts = 0;

  const reqId = inflightTracker
    ? inflightTracker.start({
        project: clientCtx.project,
        job: clientCtx.job,
        agent: clientCtx.agent,
        taskType: clientCtx.taskType,
        requestedModel,
        stream: isStream,
      })
    : null;

  try {
  for (const { provider, model, isPaid } of resolved.candidates) {
    const nowMs = Date.now();
    const cfg = isProviderConfigured(provider, env);
    if (!cfg.configured) {
      failoverTrail.push(`${provider.id}/${model.id}:skipped(no-key)`);
      continue;
    }

    if (
      !isPaid &&
      discoveryStore &&
      discoveryStore.isRetiredUpstream(provider.id, model.id)
    ) {
      failoverTrail.push(`${provider.id}/${model.id}:skipped(retired-upstream)`);
      continue;
    }

    const cdSec = ledger.getCooldownRemainingSec(provider.id, model.id, nowMs);
    if (cdSec > 0) {
      failoverTrail.push(`${provider.id}/${model.id}:skipped(cooldown-${cdSec}s)`);
      continue;
    }

    if (isPaid) {
      const estPaidUsd = estimatePaidCostUsd(model, estInTokens, estOutTokens);
      const paidCheck = ledger.canSpendPaidUsd(estPaidUsd, env, nowMs);
      if (!paidCheck.allowed) {
        recordAudit({
          status: "blocked",
          errorCode: "PAID_BUDGET_CAP_REACHED",
          providerId: provider.id,
          modelId: model.id,
          tier: "paid-api",
          trainsOnData: false,
          failoverTrail,
        });
        throw new PolicyError(
          `Daily paid USD cap reached ($${paidCheck.used.toFixed(4)} spent / $${paidCheck.cap.toFixed(2)} cap; projected $${paidCheck.projected.toFixed(4)}). Free $0 rings remain available.`,
          "PAID_BUDGET_CAP_REACHED",
          402
        );
      }
    }

    let estNeurons = 0;
    if (provider.id === "cloudflare") {
      estNeurons = estimateCloudflareNeurons(model, estInTokens, estOutTokens);
      const budget = ledger.canSpendCloudflareNeurons(estNeurons, env, nowMs);
      if (!budget.allowed) {
        failoverTrail.push(
          `${provider.id}/${model.id}:skipped(neuron-watermark-${budget.used}/${budget.watermark})`
        );
        continue;
      }
    }

    if (!ledger.acquireInflight(provider.id, provider.maxConcurrency)) {
      failoverTrail.push(
        `${provider.id}/${model.id}:skipped(concurrency-cap-${provider.maxConcurrency})`
      );
      continue;
    }

    try {
      const tryGatewayFirst = shouldAttemptCfGateway(provider, env, ledger, nowMs);
      const modesToTry = tryGatewayFirst ? [true, false] : [false];

      for (const useGateway of modesToTry) {
        networkAttempts += 1;
        const modelTrainsOnData = isPaid ? false : Boolean(provider.trainsOnData);
        if (inflightTracker && reqId) {
          inflightTracker.updateAttempt(reqId, {
            attempt: networkAttempts,
            providerId: provider.id,
            modelId: model.id,
            tier: isPaid ? "paid-api" : "free",
            trainsOnData: modelTrainsOnData,
            viaCfGateway: useGateway,
          });
        }
        const baseUrl = (
          useGateway
            ? provider.buildGatewayBaseUrl(env)
            : provider.buildDirectBaseUrl(env)
        ).replace(/\/+$/, "");
        const targetUrl = `${baseUrl}/chat/completions`;
        const upstreamHeaders = buildUpstreamHeaders(provider, env, useGateway);
        const upstreamBody = JSON.stringify({
          ...body,
          model: model.id,
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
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
          if (useGateway) {
            // Gateway unreachable; retry direct immediately
            ledger.gatewayUnavailableUntilMs = Date.now() + 5 * 60 * 1000;
            failoverTrail.push(`${provider.id}/cf-gateway:network-fallback-direct`);
            continue;
          }
          ledger.markCooldown(
            provider.id,
            model.id,
            30,
            `network:${netErr.name || "error"}`
          );
          failoverTrail.push(`${provider.id}/${model.id}:network-error`);
          break;
        }
        clearTimeout(timer);

        ledger.updateRateLimitHeaders(provider.id, upstreamResp.headers);

        // If Cloudflare AI Gateway returned 404/401 because the gateway isn't created yet, fall back to direct
        if (
          useGateway &&
          (upstreamResp.status === 404 ||
            (upstreamResp.status === 401 && provider.id !== "cloudflare"))
        ) {
          ledger.gatewayUnavailableUntilMs = Date.now() + 5 * 60 * 1000;
          failoverTrail.push(
            `${provider.id}/cf-gateway:http-${upstreamResp.status}-fallback-direct`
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
          const retrySec = parseRetryAfterSeconds(upstreamResp.headers, 60);
          ledger.markCooldown(
            provider.id,
            model.id,
            retrySec,
            `http-429(retry-${retrySec}s)`
          );
          failoverTrail.push(`${provider.id}/${model.id}:http-429(cooldown-${retrySec}s)`);
          break;
        }

        if (
          upstreamResp.status >= 500 ||
          upstreamResp.status === 401 ||
          upstreamResp.status === 403 ||
          upstreamResp.status === 404
        ) {
          const coolSec = upstreamResp.status >= 500 ? 30 : 300;
          ledger.markCooldown(
            provider.id,
            model.id,
            coolSec,
            `http-${upstreamResp.status}`
          );
          failoverTrail.push(`${provider.id}/${model.id}:http-${upstreamResp.status}`);
          break;
        }

        if (!upstreamResp.ok) {
          const errText = await upstreamResp.text();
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
        const cacheHit = cacheStatus === "HIT";

        const commonOutHeaders = {
          "x-gc-provider": provider.id,
          "x-gc-model": model.id,
          "x-gc-tier": isPaid ? "paid-api" : "free",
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
          commonOutHeaders["x-gc-failover-trail"] = failoverTrail.join(" -> ").slice(0, 512);
        }

        if (isStream && upstreamResp.body) {
          res.writeHead(200, {
            "content-type":
              upstreamResp.headers.get("content-type") || "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
            ...commonOutHeaders,
          });
          let streamedBytes = 0;
          const nodeStream = Readable.fromWeb(upstreamResp.body);
          for await (const chunk of nodeStream) {
            streamedBytes += chunk.length;
            res.write(chunk);
          }
          res.end();

          const approxOutTokens = Math.max(8, Math.ceil(streamedBytes / 16));
          const actualNeurons =
            provider.id === "cloudflare"
              ? estimateCloudflareNeurons(model, estInTokens, approxOutTokens)
              : 0;
          const streamCostUsd = isPaid
            ? estimatePaidCostUsd(model, estInTokens, approxOutTokens)
            : 0;
          ledger.recordSuccess({
            providerId: provider.id,
            modelId: model.id,
            requestedModel,
            attempts: networkAttempts,
            failoverTrail,
            tokensIn: estInTokens,
            tokensOut: approxOutTokens,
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
            tokensIn: estInTokens,
            tokensOut: approxOutTokens,
            neuronsDelta: actualNeurons,
            costUsd: streamCostUsd,
            failoverTrail,
          });
          return;
        }

        // Non-streaming JSON response
        const rawText = await upstreamResp.text();
        let tokensIn = estInTokens;
        let tokensOut = estOutTokens;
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
        commonOutHeaders["x-gc-cost-usd"] = actualCostUsd.toFixed(6);

        const actualNeurons =
          provider.id === "cloudflare"
            ? estimateCloudflareNeurons(model, tokensIn, tokensOut)
            : 0;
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
        });

        res.writeHead(200, {
          "content-type": "application/json",
          ...commonOutHeaders,
        });
        res.end(rawText);
        return;
      }
    } finally {
      ledger.releaseInflight(provider.id);
    }
  }

  recordAudit({
    status: "exhausted",
    errorCode: "FREE_POOL_EXHAUSTED",
    attempts: networkAttempts,
    failoverTrail,
  });

  // All candidates exhausted or skipped
  res.writeHead(503, {
    "content-type": "application/json",
    "x-gc-cost-usd": "0.000000",
  });
  res.end(
    JSON.stringify({
      error: {
        message:
          "All $0 free-tier candidates for this capability ring are currently unconfigured, cooling down from rate limits, or at the daily Neuron safety watermark. Paid fallback is strictly disabled ($0 guarantee).",
        type: "free_pool_exhausted",
        code: "FREE_POOL_EXHAUSTED",
        requestedModel,
        failoverTrail,
      },
    })
  );
  } finally {
    if (inflightTracker && reqId) {
      inflightTracker.finish(reqId);
    }
  }
}

export { PolicyError };
