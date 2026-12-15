// src/recommender.mjs — Gas City Role & Task Suitability Scorer + Free vs Paid vs Subscription Recommender
import { PAID_OPENROUTER_MODELS, PROVIDERS } from "./catalog.mjs";

export const GC_ROLE_PROFILES = {
  mayor: {
    id: "mayor",
    label: "Mayor (Global Coordinator & Multi-Rig Architect)",
    recommendedTierPhilosophy: "subscription-or-frontier",
    weights: {
      architecture: 0.42,
      coding: 0.18,
      review: 0.15,
      longContext: 0.20,
      speed: 0.05,
      patrol: 0.0,
    },
  },
  polecat: {
    id: "polecat",
    label: "Polecat (Isolated Feature & Bug Implementation Worker)",
    recommendedTierPhilosophy: "optimum-mix",
    weights: {
      coding: 0.52,
      architecture: 0.16,
      review: 0.10,
      speed: 0.12,
      longContext: 0.10,
      patrol: 0.0,
    },
  },
  refinery: {
    id: "refinery",
    label: "Refinery (Merge Queue, Code Review & Test Gate)",
    recommendedTierPhilosophy: "optimum-mix",
    weights: {
      review: 0.48,
      coding: 0.24,
      architecture: 0.14,
      longContext: 0.10,
      speed: 0.04,
      patrol: 0.0,
    },
  },
  witness: {
    id: "witness",
    label: "Witness (Rig Health Monitor & Stuck-Worker Triage)",
    recommendedTierPhilosophy: "free-allowance-first",
    weights: {
      patrol: 0.55,
      speed: 0.35,
      review: 0.10,
      architecture: 0.0,
      coding: 0.0,
      longContext: 0.0,
    },
  },
  deacon: {
    id: "deacon",
    label: "Deacon (Town-Wide Patrol & Lifecycle Watchdog)",
    recommendedTierPhilosophy: "free-allowance-first",
    weights: {
      patrol: 0.60,
      speed: 0.40,
      architecture: 0.0,
      coding: 0.0,
      review: 0.0,
      longContext: 0.0,
    },
  },
  dog: {
    id: "dog",
    label: "Dog (Utility Formula & Cleanup Runner)",
    recommendedTierPhilosophy: "free-allowance-first",
    weights: {
      patrol: 0.55,
      speed: 0.35,
      coding: 0.10,
      architecture: 0.0,
      review: 0.0,
      longContext: 0.0,
    },
  },
};

export const TASK_WEIGHT_OVERRIDES = {
  "deep-architecture": {
    architecture: 0.55,
    review: 0.20,
    longContext: 0.15,
    coding: 0.10,
  },
  "feature-coding": {
    coding: 0.60,
    architecture: 0.15,
    speed: 0.15,
    longContext: 0.10,
  },
  "code-review": {
    review: 0.55,
    coding: 0.20,
    architecture: 0.15,
    longContext: 0.10,
  },
  "long-context-research": {
    longContext: 0.55,
    architecture: 0.25,
    review: 0.20,
  },
  "fast-patrol": {
    patrol: 0.60,
    speed: 0.40,
  },
};

// Suitability benchmarks (0..100) for curated free models
const FREE_MODEL_SCORES = {
  "google/gemini-2.5-flash": {
    architecture: 85,
    coding: 87,
    review: 86,
    patrol: 88,
    longContext: 99,
    speed: 90,
  },
  "google/gemini-2.5-flash-lite": {
    architecture: 70,
    coding: 74,
    review: 73,
    patrol: 95,
    longContext: 96,
    speed: 97,
  },
  "groq/openai/gpt-oss-120b": {
    architecture: 86,
    coding: 88,
    review: 87,
    patrol: 86,
    longContext: 82,
    speed: 96,
  },
  "groq/qwen/qwen3.8-27b": {
    architecture: 81,
    coding: 86,
    review: 83,
    patrol: 88,
    longContext: 82,
    speed: 95,
  },
  "groq/openai/gpt-oss-20b": {
    architecture: 71,
    coding: 76,
    review: 75,
    patrol: 96,
    longContext: 80,
    speed: 99,
  },
  "nvidia/qwen/qwen2.5-coder-32b-instruct": {
    architecture: 79,
    coding: 88,
    review: 84,
    patrol: 78,
    longContext: 72,
    speed: 82,
  },
  "nvidia/meta/llama-3.3-70b-instruct": {
    architecture: 80,
    coding: 81,
    review: 82,
    patrol: 82,
    longContext: 80,
    speed: 83,
  },
  "cloudflare/@cf/qwen/qwen2.5-coder-32b-instruct": {
    architecture: 78,
    coding: 86,
    review: 82,
    patrol: 78,
    longContext: 70,
    speed: 84,
  },
  "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast": {
    architecture: 79,
    coding: 80,
    review: 81,
    patrol: 82,
    longContext: 68,
    speed: 86,
  },
  "cloudflare/@cf/meta/llama-3.1-8b-instruct-fast": {
    architecture: 62,
    coding: 66,
    review: 65,
    patrol: 95,
    longContext: 75,
    speed: 96,
  },
  "zai/glm-4.7-flash": {
    architecture: 77,
    coding: 82,
    review: 79,
    patrol: 84,
    longContext: 80,
    speed: 85,
  },
  "kilo/kilo/auto:free": {
    architecture: 78,
    coding: 84,
    review: 80,
    patrol: 83,
    longContext: 80,
    speed: 84,
  },
  "openrouter/qwen/qwen3-coder:free": {
    architecture: 80,
    coding: 87,
    review: 82,
    patrol: 79,
    longContext: 80,
    speed: 83,
  },
  "openrouter/deepseek/deepseek-chat-v3-0324:free": {
    architecture: 83,
    coding: 86,
    review: 84,
    patrol: 82,
    longContext: 80,
    speed: 82,
  },
  "tokenrouter/deepseek/deepseek-chat-free": {
    architecture: 81,
    coding: 84,
    review: 82,
    patrol: 82,
    longContext: 75,
    speed: 82,
  },
  "blockrun/meta-llama/llama-3.3-70b-instruct:free": {
    architecture: 78,
    coding: 79,
    review: 80,
    patrol: 83,
    longContext: 75,
    speed: 83,
  },
  "opencode/big-pickle": {
    architecture: 75,
    coding: 80,
    review: 77,
    patrol: 82,
    longContext: 78,
    speed: 84,
  },
  "ovhcloud/DeepSeek-V4.1-Flash-1017": {
    architecture: 80,
    coding: 83,
    review: 81,
    patrol: 86,
    longContext: 80,
    speed: 86,
  },
  "ovhcloud/Mistral-Small-3.2-24B-Instruct-2506": {
    architecture: 74,
    coding: 77,
    review: 76,
    patrol: 89,
    longContext: 80,
    speed: 88,
  },
  "ovhcloud/Meta-Llama-3_3-70B-Instruct": {
    architecture: 79,
    coding: 80,
    review: 81,
    patrol: 80,
    longContext: 80,
    speed: 80,
  },
};

const PAID_API_CANDIDATES = [
  {
    id: "openrouter/anthropic/claude-sonnet-4",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "Claude Sonnet 4 (Paid API)",
    tier: "paid-api",
    cityProvider: "freerouter-paid",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Commercial API)",
    costSummary: "$3.00 in / $15.00 out per 1M tokens",
    scores: {
      architecture: 95,
      coding: 96,
      review: 95,
      patrol: 80,
      longContext: 90,
      speed: 84,
    },
  },
  {
    id: "openrouter/openai/gpt-4.1-mini",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "GPT-4.1 Mini (Paid API)",
    tier: "paid-api",
    cityProvider: "freerouter-paid",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Commercial API)",
    costSummary: "$0.40 in / $1.60 out per 1M tokens",
    scores: {
      architecture: 84,
      coding: 87,
      review: 86,
      patrol: 93,
      longContext: 98,
      speed: 94,
    },
  },
  {
    id: "openrouter/deepseek/deepseek-chat",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "DeepSeek V3 Commercial (Paid API)",
    tier: "paid-api",
    cityProvider: "freerouter-paid",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Opt-Out Commercial Route)",
    costSummary: "$0.27 in / $1.10 out per 1M tokens",
    scores: {
      architecture: 87,
      coding: 89,
      review: 88,
      patrol: 86,
      longContext: 84,
      speed: 86,
    },
  },
];

const SUBSCRIPTION_CANDIDATES = [
  {
    id: "agy/gemini-4-carbon-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Carbon High (Subscription)",
    tier: "subscription",
    cityProvider: "agy",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Paid Subscription)",
    costSummary: "$0 marginal (included in Google AI subscription)",
    scores: {
      architecture: 97,
      coding: 95,
      review: 96,
      patrol: 82,
      longContext: 99,
      speed: 86,
    },
  },
  {
    id: "agy/gemini-4-neon-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Neon High (Subscription)",
    tier: "subscription",
    cityProvider: "agy-neon",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Paid Subscription)",
    costSummary: "$0 marginal (lower quota burn on Google AI subscription)",
    scores: {
      architecture: 90,
      coding: 92,
      review: 91,
      patrol: 93,
      longContext: 97,
      speed: 94,
    },
  },
  {
    id: "agy/gemini-4-hydrogen-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Hydrogen High (Subscription)",
    tier: "subscription",
    cityProvider: "agy-hydrogen",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Paid Subscription)",
    costSummary: "$0 marginal (minimal quota burn for Dogs/Patrols)",
    scores: {
      architecture: 78,
      coding: 82,
      review: 80,
      patrol: 97,
      longContext: 92,
      speed: 98,
    },
  },
  {
    id: "claude/claude-max-20x",
    subKey: "claude",
    providerName: "Claude Code CLI (Claude Max Subscription)",
    label: "Claude Opus/Sonnet (Claude Max Subscription)",
    tier: "subscription",
    cityProvider: "claude",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Paid Subscription)",
    costSummary: "$0 marginal (included in Claude Max plan)",
    scores: {
      architecture: 97,
      coding: 97,
      review: 96,
      patrol: 78,
      longContext: 90,
      speed: 84,
    },
  },
  {
    id: "codex/chatgpt-subscription",
    subKey: "codex",
    providerName: "Codex CLI (ChatGPT Subscription)",
    label: "Codex GPT-5 / o-series (ChatGPT Subscription)",
    tier: "subscription",
    cityProvider: "codex",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Opt-Out Subscription)",
    costSummary: "$0 marginal (included in ChatGPT subscription)",
    scores: {
      architecture: 94,
      coding: 95,
      review: 95,
      patrol: 80,
      longContext: 88,
      speed: 85,
    },
  },
];

function computeWeightedScore(scores, weights) {
  let total = 0;
  let weightSum = 0;
  for (const [axis, w] of Object.entries(weights)) {
    if (!w) continue;
    total += (scores[axis] || 70) * w;
    weightSum += w;
  }
  return weightSum > 0 ? Math.round((total / weightSum) * 10) / 10 : 75;
}

export function recommendModels({
  role = "polecat",
  taskType = null,
  requireNoDataTraining = false,
  projectPolicy = null,
  statusPayload = null,
}) {
  const roleProfile =
    GC_ROLE_PROFILES[String(role).toLowerCase()] || GC_ROLE_PROFILES.polecat;
  const effectiveWeights =
    (taskType && TASK_WEIGHT_OVERRIDES[taskType]) || roleProfile.weights;
  const enforceNoTrain =
    Boolean(requireNoDataTraining) ||
    Boolean(projectPolicy?.requireNoDataTraining);
  const projectMode = projectPolicy?.mode || "optimum-mix";

  // Map live status of free providers
  const providerLiveMap = new Map();
  for (const p of statusPayload?.providers || []) {
    providerLiveMap.set(p.id, p);
  }

  // 1. Score all Free-Allowance models
  const freeCandidates = [];
  for (const provider of Object.values(PROVIDERS)) {
    const live = providerLiveMap.get(provider.id);
    for (const m of provider.models) {
      if (m.inputCostUsd !== 0 || m.outputCostUsd !== 0) continue;
      if (enforceNoTrain && provider.trainsOnData) continue;
      const compositeId = `${provider.id}/${m.id}`;
      const scores = FREE_MODEL_SCORES[compositeId] || {
        architecture: 75,
        coding: 78,
        review: 76,
        patrol: 80,
        longContext: 75,
        speed: 82,
      };
      const liveModel = live?.models?.find((lm) => lm.id === m.id);
      const isConfigured = live ? live.configured : provider.keylessAllowed;
      const isCoolingDown = live
        ? (liveModel ? liveModel.cooldownSec > 0 : live.cooldownRemainingSec > 0) ||
          Boolean(live.quotaExhaustedUntilReset)
        : false;
      const isReadyNow = isConfigured && !isCoolingDown;

      freeCandidates.push({
        id: compositeId,
        providerId: provider.id,
        providerName: provider.name,
        label: m.label,
        tier: "free",
        cityProvider: enforceNoTrain
          ? "freerouter-private"
          : roleProfile.id === "witness" ||
              roleProfile.id === "deacon" ||
              roleProfile.id === "dog"
            ? "freerouter-patrol"
            : "freerouter-coding",
        trainsOnData: Boolean(provider.trainsOnData),
        trainsOnDataBadge: provider.trainsOnDataBadge,
        costSummary: "$0.00 (Free Daily Allowance)",
        configured: isConfigured,
        readyNow: isReadyNow,
        suitabilityScore: computeWeightedScore(scores, effectiveWeights),
        scores,
      });
    }
  }
  freeCandidates.sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  // 2. Score all Subscription models (factoring in live agy/claude/codex status)
  const subs = statusPayload?.accounts?.subscriptions || [];
  const agySub = subs.find((s) => s.provider === "antigravity");
  const claudeSub = subs.find((s) => s.provider === "claude");
  const codexSub = subs.find((s) => s.provider === "codex");

  let agyGeminiPct = null;
  if (agySub?.loggedIn) {
    const gemGroup = (agySub.groups || []).find((g) =>
      g.name.toLowerCase().includes("gemini")
    );
    const b5h = gemGroup?.buckets?.find((b) => b.window === "5h");
    const bWk = gemGroup?.buckets?.find((b) => b.window === "weekly");
    agyGeminiPct = Math.min(
      b5h?.remainingPct ?? 100,
      bWk?.remainingPct ?? 100
    );
  }

  const subscriptionCandidates = SUBSCRIPTION_CANDIDATES.map((c) => {
    let readyNow = false;
    let quotaStatus = "Not signed in";
    if (c.subKey === "antigravity-gemini") {
      readyNow = Boolean(agySub?.loggedIn) && (agyGeminiPct === null || agyGeminiPct > 0);
      quotaStatus = agySub?.loggedIn
        ? `${agyGeminiPct ?? "?"}% Gemini quota remaining`
        : "Run 'agy login'";
    } else if (c.subKey === "claude") {
      readyNow = Boolean(claudeSub?.loggedIn);
      quotaStatus = claudeSub?.loggedIn
        ? `Active (${claudeSub.planTier || claudeSub.subscriptionType})`
        : "Run 'claude auth login'";
    } else if (c.subKey === "codex") {
      readyNow = Boolean(codexSub?.loggedIn);
      quotaStatus = codexSub?.loggedIn
        ? `Active (${codexSub.authMode || "ChatGPT"})`
        : "Run 'codex login'";
    }
    return {
      ...c,
      readyNow,
      quotaStatus,
      suitabilityScore: computeWeightedScore(c.scores, effectiveWeights),
    };
  }).sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  // 3. Score Paid API models
  const orConfigured = Boolean(statusPayload?.accounts?.openrouter?.configured);
  const paidCapEnabled = Boolean(statusPayload?.paidBudget?.enabled);
  const paidApiCandidates = PAID_API_CANDIDATES.filter(
    (c) => !enforceNoTrain || !c.trainsOnData
  )
    .map((c) => ({
      ...c,
      configured: orConfigured,
      readyNow: orConfigured && paidCapEnabled,
      suitabilityScore: computeWeightedScore(c.scores, effectiveWeights),
    }))
    .sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  const bestFreeReadyNow = freeCandidates.find((c) => c.readyNow) || null;
  const bestFreeOverall = freeCandidates[0] || null;
  const bestSubscriptionReadyNow =
    subscriptionCandidates.find((c) => c.readyNow) ||
    subscriptionCandidates[0] ||
    null;
  const bestPaidApi = paidApiCandidates[0] || null;

  // Build Optimum Mix Verdict respecting Project Policy + Role Philosophy
  let recommendedChoice = null;
  let rationale = "";

  if (projectMode === "free-only") {
    recommendedChoice = bestFreeReadyNow || bestFreeOverall;
    rationale = `Project policy is locked to 'free-only' ($0.00). ${
      bestFreeReadyNow
        ? `Route to ${bestFreeReadyNow.id} (score ${bestFreeReadyNow.suitabilityScore}/100, trainsOnData=${bestFreeReadyNow.trainsOnData ? "YES" : "NO"}).`
        : "Add a free provider key or wait for quota cooldown reset."
    }`;
  } else if (projectMode === "subscription-only") {
    recommendedChoice = bestSubscriptionReadyNow;
    rationale = `Project policy is locked to 'subscription-only'. Bind rig agents to '${bestSubscriptionReadyNow?.cityProvider}' (${bestSubscriptionReadyNow?.label}, score ${bestSubscriptionReadyNow?.suitabilityScore}/100, zero data training).`;
  } else if (projectMode === "paid-api-only") {
    recommendedChoice = bestPaidApi;
    rationale = `Project policy is locked to 'paid-api-only'. Route through OpenRouter commercial endpoint '${bestPaidApi?.id}' (score ${bestPaidApi?.suitabilityScore}/100, trainsOnData=NO).`;
  } else {
    // Optimum Mix philosophy by Gas City Role!
    if (roleProfile.id === "mayor") {
      recommendedChoice = bestSubscriptionReadyNow || bestPaidApi || bestFreeReadyNow;
      rationale =
        "Mayor coordinates multi-repo architecture — keep Mayor on your flat-rate frontier subscription (zero marginal cost, highest reasoning & 1M context, no data training) while offloading background patrols and parallel Polecat legs to free daily allowances.";
    } else if (
      roleProfile.id === "witness" ||
      roleProfile.id === "deacon" ||
      roleProfile.id === "dog"
    ) {
      recommendedChoice = bestFreeReadyNow || bestSubscriptionReadyNow;
      rationale = `${roleProfile.label.split(" ")[0]} runs frequent health/patrol checks — run on $0.00 free allowance (${
        bestFreeReadyNow ? bestFreeReadyNow.id : "freerouter-patrol"
      }) to preserve 100% of your paid subscription quota for complex engineering.`;
    } else {
      // Polecat / Refinery: compare top ready free score vs subscription
      if (bestFreeReadyNow && bestFreeReadyNow.suitabilityScore >= 83) {
        recommendedChoice = bestFreeReadyNow;
        rationale = `Optimum Mix: '${bestFreeReadyNow.id}' scores ${bestFreeReadyNow.suitabilityScore}/100 for ${roleProfile.id} at $0.00 (trainsOnData=${
          bestFreeReadyNow.trainsOnData ? "YES" : "NO"
        }). Use it for standard ${roleProfile.id} tasks and reserve '${
          bestSubscriptionReadyNow?.cityProvider || "agy"
        }' (score ${bestSubscriptionReadyNow?.suitabilityScore}/100) for hardest multi-file refactors.`;
      } else {
        recommendedChoice = bestSubscriptionReadyNow || bestFreeReadyNow || bestPaidApi;
        rationale = `For complex ${roleProfile.id} work, '${recommendedChoice?.label}' gives ${recommendedChoice?.suitabilityScore}/100 suitability with zero data training.`;
      }
    }
  }

  return {
    role: roleProfile,
    taskType: taskType || "role-default",
    enforceNoDataTraining: enforceNoTrain,
    projectMode,
    recommendedChoice,
    rationale,
    comparison: {
      bestFreeReadyNow,
      bestFreeOverall,
      bestSubscriptionReadyNow,
      bestPaidApi,
    },
    rankings: {
      freeTop5: freeCandidates.slice(0, 5),
      subscriptions: subscriptionCandidates,
      paidApi: paidApiCandidates,
    },
  };
}
