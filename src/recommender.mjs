// src/recommender.mjs — Gas City Role & Task Suitability Scorer + Tolerance Classes + provider-forge Formula Metadata
import { PAID_OPENROUTER_MODELS, PROVIDERS, inferCriticalEligibility, promptLimit } from "./catalog.mjs";
import { ruleAgainst, storedPreferences } from "./preferences.mjs";

export const QUALITY_TOLERANCE_CLASSES = {
  critical: {
    id: "critical",
    label: "Critical (τ = 0)",
    shortLabel: "Critical τ=0",
    tau: 0,
    tauExpression: "τ = 0",
    allowDowngrade: false,
    allowedTierClasses: ["frontier"],
    requireCriticalEligible: true,
    description:
      "Never downgrade: ADRs, security reviews, threat models, production incident response — requires frontier or ≥70B high-reasoning model",
  },
  strict: {
    id: "strict",
    label: "Strict (τ < 0.02)",
    shortLabel: "Strict τ<0.02",
    tau: 0.02,
    tauExpression: "τ < 0.02",
    allowDowngrade: false,
    allowedTierClasses: ["frontier", "standard"],
    requireCriticalEligible: false,
    description:
      "Code review, multi-file architecture — requires strong ≥30B/70B+ coding model",
  },
  moderate: {
    id: "moderate",
    label: "Moderate (τ < 0.05)",
    shortLabel: "Moderate τ<0.05",
    tau: 0.05,
    tauExpression: "τ < 0.05",
    allowDowngrade: true,
    allowedTierClasses: ["frontier", "standard", "fast"],
    requireCriticalEligible: false,
    description: "Standard implementation, tests, refactoring",
  },
  lenient: {
    id: "lenient",
    label: "Lenient (τ < 0.10)",
    shortLabel: "Lenient τ<0.10",
    tau: 0.10,
    tauExpression: "τ < 0.10",
    allowDowngrade: true,
    allowedTierClasses: ["frontier", "standard", "fast"],
    requireCriticalEligible: false,
    description:
      "Lookups, patrol checks, summaries, formatting — fast lightweight models welcome",
  },
};

export function normalizeTolerance(rawTolerance, requestedModel = "") {
  const cleaned = String(rawTolerance || "").trim().toLowerCase();
  if (cleaned && Object.prototype.hasOwnProperty.call(QUALITY_TOLERANCE_CLASSES, cleaned)) {
    return cleaned;
  }
  if (String(requestedModel || "").trim().toLowerCase() === "gc-critical") {
    return "critical";
  }
  return "moderate";
}

export function getToleranceProfile(rawTolerance, requestedModel = "") {
  const key = normalizeTolerance(rawTolerance, requestedModel);
  return QUALITY_TOLERANCE_CLASSES[key];
}

export function isModelEligibleForTolerance(modelDef, rawTolerance) {
  const tol = normalizeTolerance(rawTolerance);
  if (tol === "critical") {
    return inferCriticalEligibility(modelDef?.id, modelDef?.criticalEligible);
  }
  if (tol === "strict") {
    return (modelDef?.tierClass || "standard") !== "fast";
  }
  return true;
}

export function resolveFormulaRunTarget(roleId = "polecat", project = "") {
  const cleanRole = String(roleId || "polecat").trim().toLowerCase() || "polecat";
  const cleanProj = String(project || "").trim();
  if (
    cleanProj &&
    cleanProj !== "unassigned" &&
    (cleanRole === "polecat" || cleanRole === "refinery" || cleanRole === "witness")
  ) {
    return `${cleanProj}/${cleanRole}`;
  }
  return cleanRole;
}

export function buildFormulaMetadata(
  candidate,
  { role = "polecat", project = "", tolerance = "moderate" } = {}
) {
  const normTol = normalizeTolerance(tolerance);
  const runTarget = resolveFormulaRunTarget(role, project);
  const provider =
    candidate?.cityProvider ||
    (normTol === "critical" ? "freerouter-critical" : "freerouter-coding");
  const model =
    candidate?.formulaModel ||
    candidate?.id ||
    (normTol === "critical" ? "gc-critical" : "gc-free-coding");
  return {
    "gc.run_target": runTarget,
    "gc.provider": provider,
    "gc.model": model,
    "gc.tolerance": normTol,
  };
}

export function buildBeadStampCommand(formulaMetadata, beadPlaceholder = "<bead-id>") {
  const meta = formulaMetadata || {};
  return [
    `gc bd update ${beadPlaceholder}`,
    `--set-metadata gc.run_target=${meta["gc.run_target"] || "polecat"}`,
    `--set-metadata gc.provider=${meta["gc.provider"] || "freerouter-coding"}`,
    `--set-metadata gc.model=${meta["gc.model"] || "gc-free-coding"}`,
    `--set-metadata gc.tolerance=${meta["gc.tolerance"] || "moderate"}`,
  ].join(" ");
}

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

// How big a role's prompts usually are, in tokens. Builder: average of the requests of one large project (gfr-sp9).
// Reviewer, watcher and deacon: medians of this router's log, read 2026-12-22. Mayor and dog were not in it: they get
// the builder's and the deacon's.
export const TYPICAL_PROMPT_TOKENS = {
  mayor: 33000,
  polecat: 33000,
  refinery: 42000,
  witness: 41000,
  deacon: 17000,
  dog: 17000,
};
// Room for the answer: the most the router counts on when it checks a request against a context limit.
const ANSWER_TOKENS = 2048;

// Whether a model takes a prompt of this size. Groq's limit counts the prompt only; a limit nobody recorded is no limit.
export function takesPrompt(model, promptTokens) {
  const limit = promptLimit(model);
  return limit === null || promptTokens + (model.providerId === "groq" ? 0 : ANSWER_TOKENS) <= limit;
}

// The prompt size a caller states, or null when there is none. Throws when it is not a whole number above 0.
export function parsePromptTokens(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (Number.isSafeInteger(n) && n > 0) return n;
  throw Object.assign(new Error("The prompt size must be a whole number of tokens above 0, such as 33000."), { statusCode: 400, code: "invalid_prompt_tokens" });
}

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

// Suitability benchmarks (0..100) for curated free models. null: not measured, ranked behind every scored model.
export const FREE_MODEL_SCORES = {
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
  "cloudflare/@cf/openai/gpt-oss-120b": null, // the scores of Groq's copy were measured on Groq (gfr-7zq)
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
    formulaModel: "openrouter/anthropic/claude-sonnet-4",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "Claude Sonnet 4 (Paid API)",
    tier: "paid-api",
    tierClass: "frontier",
    criticalEligible: true,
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
    formulaModel: "openrouter/openai/gpt-4.1-mini",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "GPT-4.1 Mini (Paid API)",
    tier: "paid-api",
    tierClass: "standard",
    criticalEligible: false,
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
    formulaModel: "openrouter/deepseek/deepseek-chat",
    providerName: "OpenRouter (Paid Commercial API)",
    label: "DeepSeek V3 Commercial (Paid API)",
    tier: "paid-api",
    tierClass: "frontier",
    criticalEligible: true,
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
    formulaModel: "gemini-4-carbon-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Carbon High (Subscription)",
    tier: "subscription",
    tierClass: "frontier",
    criticalEligible: true,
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
    formulaModel: "gemini-4-neon-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Neon High (Subscription)",
    tier: "subscription",
    tierClass: "standard",
    criticalEligible: false,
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
    formulaModel: "gemini-4-hydrogen-high",
    subKey: "antigravity-gemini",
    providerName: "Antigravity CLI (Google AI Ultra Subscription)",
    label: "Gemini 4 Hydrogen High (Subscription)",
    tier: "subscription",
    tierClass: "fast",
    criticalEligible: false,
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
    formulaModel: "claude-opus-4-6",
    subKey: "claude",
    providerName: "Claude Code CLI (Claude Max Subscription)",
    label: "Claude Opus/Sonnet (Claude Max Subscription)",
    tier: "subscription",
    tierClass: "frontier",
    criticalEligible: true,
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
    formulaModel: "gpt-5-codex",
    subKey: "codex",
    providerName: "Codex CLI (ChatGPT Subscription)",
    label: "Codex GPT-5 / o-series (ChatGPT Subscription)",
    tier: "subscription",
    tierClass: "frontier",
    criticalEligible: true,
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

const scoreText = (cand) =>
  cand?.suitabilityScore === null ? "not measured" : `${cand?.suitabilityScore ?? 0}/100`;

function computeWeightedScore(scores, weights) {
  if (!scores) return null;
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
  tolerance = "moderate",
  requireNoDataTraining = false,
  projectName = "",
  projectPolicy = null,
  statusPayload = null,
  promptTokens = null,
}) {
  const roleProfile =
    GC_ROLE_PROFILES[String(role).toLowerCase()] || GC_ROLE_PROFILES.polecat;
  const effectiveTolerance = normalizeTolerance(tolerance);
  const toleranceProfile = getToleranceProfile(effectiveTolerance);
  const baseWeights =
    (taskType && TASK_WEIGHT_OVERRIDES[taskType]) || roleProfile.weights;
  const effectiveWeights =
    effectiveTolerance === "lenient"
      ? { ...baseWeights, speed: (baseWeights.speed || 0) + 0.25, patrol: (baseWeights.patrol || 0) + 0.15 }
      : effectiveTolerance === "critical"
        ? { ...baseWeights, architecture: (baseWeights.architecture || 0) + 0.20, review: (baseWeights.review || 0) + 0.15 }
        : baseWeights;
  const enforceNoTrain =
    Boolean(requireNoDataTraining) ||
    Boolean(projectPolicy?.requireNoDataTraining);
  const projectMode = projectPolicy?.mode || "optimum-mix";
  const effectiveProject = projectName || projectPolicy?.project || "";
  const sizeNeeded = promptTokens || TYPICAL_PROMPT_TOKENS[roleProfile.id];
  const prefs = storedPreferences(projectPolicy?.preferences);
  const tooSmall = []; // models left out because they do not take a prompt of this size
  const fits = (id, model) => {
    if (takesPrompt(model, sizeNeeded)) return true;
    tooSmall.push({ id, promptLimit: promptLimit(model) });
    return false;
  };

  const decorateCandidate = (cand) => {
    const formulaMetadata = buildFormulaMetadata(cand, {
      role: roleProfile.id,
      project: effectiveProject,
      tolerance: effectiveTolerance,
    });
    const beadStampCommand = buildBeadStampCommand(formulaMetadata);
    const privacyLabel = cand.trainsOnData ? "Trains on Free Tier" : "Zero-Train";
    const candRationale = `${toleranceProfile.shortLabel}: ${cand.label} ${
      cand.suitabilityScore === null ? "suitability not measured" : `scores ${cand.suitabilityScore}/100`
    } for ${roleProfile.id} (${privacyLabel}, ${cand.costSummary}).`;
    return {
      ...cand,
      tolerance: effectiveTolerance,
      rationale: candRationale,
      formulaMetadata,
      beadStampCommand,
    };
  };

  // Map live status of free providers
  const providerLiveMap = new Map();
  for (const p of statusPayload?.providers || []) {
    providerLiveMap.set(p.id, p);
  }

  // 1. Score all Free-Allowance models respecting tolerance quality gate
  const freeCandidates = [];
  for (const provider of Object.values(PROVIDERS)) {
    const live = providerLiveMap.get(provider.id);
    for (const m of provider.models) {
      if (m.inputCostUsd !== 0 || m.outputCostUsd !== 0) continue;
      if (enforceNoTrain && provider.trainsOnData) continue;
      if (!isModelEligibleForTolerance(m, effectiveTolerance)) continue;
      const compositeId = `${provider.id}/${m.id}`;
      if (ruleAgainst(prefs, { provider, model: m })) continue;
      if (!fits(compositeId, { ...m, providerId: provider.id })) continue;
      const scores = compositeId in FREE_MODEL_SCORES ? FREE_MODEL_SCORES[compositeId] : {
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
      // A refusal that needs action (wrong permission, paid plan needed...) does not end with a cooldown.
      const isRefused = Boolean(liveModel?.refusal?.needsAction || liveModel?.stoppedForCharge);
      const isReadyNow = isConfigured && !isCoolingDown && !isRefused;

      const cityProv =
        effectiveTolerance === "critical"
          ? enforceNoTrain
            ? "freerouter-private"
            : "freerouter-coding"
          : enforceNoTrain
            ? "freerouter-private"
            : roleProfile.id === "witness" ||
                roleProfile.id === "deacon" ||
                roleProfile.id === "dog"
              ? "freerouter-patrol"
              : "freerouter-coding";

      freeCandidates.push(
        decorateCandidate({
          id: compositeId,
          formulaModel: compositeId,
          providerId: provider.id,
          providerName: provider.name,
          label: m.label,
          tier: "free",
          tierClass: m.tierClass || "standard",
          criticalEligible: Boolean(m.criticalEligible),
          promptLimit: promptLimit({ ...m, providerId: provider.id }),
          cityProvider: cityProv,
          trainsOnData: Boolean(provider.trainsOnData),
          trainsOnDataBadge: provider.trainsOnDataBadge,
          costSummary: "$0.00 (Free Daily Allowance)",
          configured: isConfigured,
          readyNow: isReadyNow,
          suitabilityScore: computeWeightedScore(scores, effectiveWeights),
          scores,
        })
      );
    }
  }
  freeCandidates.sort((a, b) => (b.suitabilityScore ?? -1) - (a.suitabilityScore ?? -1));

  // 2. Score all Subscription models (factoring in live agy/claude/codex status & tolerance)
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

  const subscriptionCandidates = SUBSCRIPTION_CANDIDATES.filter((c) =>
    isModelEligibleForTolerance(c, effectiveTolerance)
  )
    .map((c) => {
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
      return decorateCandidate({
        ...c,
        readyNow,
        quotaStatus,
        suitabilityScore: computeWeightedScore(c.scores, effectiveWeights),
      });
    })
    .sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  // 3. Score Paid API models respecting tolerance
  const orConfigured = Boolean(statusPayload?.accounts?.openrouter?.configured);
  const paidCapEnabled = Boolean(statusPayload?.paidBudget?.enabled);
  const paidApiCandidates = PAID_API_CANDIDATES.filter((c) => {
    if ((enforceNoTrain && c.trainsOnData) || !isModelEligibleForTolerance(c, effectiveTolerance)) return false;
    const id = c.id.slice("openrouter/".length);
    if (ruleAgainst(prefs, { provider: PROVIDERS.openrouter, model: { id, tierClass: c.tierClass } })) return false;
    return fits(c.id, { ...PAID_OPENROUTER_MODELS.find((m) => m.id === id), providerId: "openrouter" });
  })
    .map((c) =>
      decorateCandidate({
        ...c,
        configured: orConfigured,
        readyNow: orConfigured && paidCapEnabled,
        suitabilityScore: computeWeightedScore(c.scores, effectiveWeights),
      })
    )
    .sort((a, b) => b.suitabilityScore - a.suitabilityScore);

  const bestFreeReadyNow = freeCandidates.find((c) => c.readyNow) || null;
  const bestFreeOverall = freeCandidates[0] || null;
  const bestSubscriptionReadyNow =
    subscriptionCandidates.find((c) => c.readyNow) ||
    subscriptionCandidates[0] ||
    null;
  const bestPaidApi = paidApiCandidates[0] || null;

  // Build Optimum Mix Verdict respecting Project Policy + Role Philosophy + Tolerance Class
  let recommendedChoice = null;
  let rationale = "";

  if (projectMode === "free-only") {
    recommendedChoice = bestFreeReadyNow || bestFreeOverall;
    rationale = `Project policy is locked to 'free-only' ($0.00) under ${toleranceProfile.label}. ${
      bestFreeReadyNow
        ? `Route to ${bestFreeReadyNow.id} (score ${scoreText(bestFreeReadyNow)}, trainsOnData=${bestFreeReadyNow.trainsOnData ? "YES" : "NO"}).`
        : "Add a qualifying free provider key or wait for quota cooldown reset."
    }`;
  } else if (projectMode === "subscription-only") {
    recommendedChoice = bestSubscriptionReadyNow;
    rationale = `Project policy is locked to 'subscription-only' under ${toleranceProfile.label}. Bind rig agents to '${bestSubscriptionReadyNow?.cityProvider}' (${bestSubscriptionReadyNow?.label}, score ${bestSubscriptionReadyNow?.suitabilityScore}/100, zero data training).`;
  } else if (projectMode === "paid-api-only") {
    recommendedChoice = bestPaidApi;
    rationale = `Project policy is locked to 'paid-api-only' under ${toleranceProfile.label}. Route through OpenRouter commercial endpoint '${bestPaidApi?.id}' (score ${bestPaidApi?.suitabilityScore}/100, trainsOnData=NO).`;
  } else if (effectiveTolerance === "critical") {
    recommendedChoice =
      bestSubscriptionReadyNow || bestPaidApi || bestFreeReadyNow || bestFreeOverall;
    rationale = `Critical (τ=0) no-downgrade quality gate for ${roleProfile.id}: selected frontier '${recommendedChoice?.label || "frontier tier"}' (${recommendedChoice?.id || "gc-critical"}, score ${scoreText(recommendedChoice)}, Zero-Train). Lightweight <70B/flash tiers are strictly excluded.`;
  } else if (effectiveTolerance === "lenient") {
    recommendedChoice = bestFreeReadyNow || bestFreeOverall || bestSubscriptionReadyNow;
    rationale = `Lenient (τ<0.10) quality class for ${roleProfile.id}: '${recommendedChoice?.id}' (score ${scoreText(recommendedChoice)}, $0.00 free allowance) handles fast lookups, patrols, and summaries while preserving 100% of frontier subscription quota.`;
  } else if (effectiveTolerance === "strict") {
    if (roleProfile.id === "mayor") {
      recommendedChoice = bestSubscriptionReadyNow || bestPaidApi || bestFreeReadyNow;
      rationale = `Strict (τ<0.02) architecture & review gate for Mayor: keep Mayor on frontier subscription '${recommendedChoice?.label}' (score ${scoreText(recommendedChoice)}, Zero-Train); fast <30B models excluded.`;
    } else if (bestFreeReadyNow && bestFreeReadyNow.suitabilityScore >= 86) {
      recommendedChoice = bestFreeReadyNow;
      rationale = `Strict (τ<0.02) Optimum Mix: '${bestFreeReadyNow.id}' scores ${bestFreeReadyNow.suitabilityScore}/100 (≥30B/70B+ tier, $0.00, trainsOnData=${bestFreeReadyNow.trainsOnData ? "YES" : "NO"}); lightweight <30B fast models excluded.`;
    } else {
      recommendedChoice = bestSubscriptionReadyNow || bestPaidApi || bestFreeReadyNow;
      rationale = `Strict (τ<0.02) gate for ${roleProfile.id}: '${recommendedChoice?.label}' provides ${scoreText(recommendedChoice)} suitability with zero data training and strong multi-file reasoning.`;
    }
  } else {
    // Moderate (τ < 0.05, default) — Optimum Mix philosophy by Gas City Role!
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
        rationale = `For complex ${roleProfile.id} work, '${recommendedChoice?.label}' gives ${scoreText(recommendedChoice)} suitability with zero data training.`;
      }
    }
  }

  const size = `about ${sizeNeeded.toLocaleString("en-US")} tokens`;
  if (!recommendedChoice) {
    rationale = `Nothing to recommend for ${roleProfile.id}: no model that this project may use is available and takes requests of ${size}.`;
  } else {
    // The subscriptions' limits are not recorded, so nothing is said about them.
    rationale += ` Free and paid models were checked for requests of ${size}${promptTokens ? "" : `, usual for ${roleProfile.id}`}${
      tooSmall.length > 0 ? `; ${tooSmall.length} model${tooSmall.length === 1 ? " is" : "s are"} too small for that and left out` : ""
    }.`;
  }

  const formulaMetadata = recommendedChoice && buildFormulaMetadata(recommendedChoice, {
    role: roleProfile.id,
    project: effectiveProject,
    tolerance: effectiveTolerance,
  });
  const beadStampCommand = formulaMetadata && buildBeadStampCommand(formulaMetadata);

  return {
    role: roleProfile,
    taskType: taskType || "role-default",
    tolerance: effectiveTolerance,
    toleranceProfile,
    enforceNoDataTraining: enforceNoTrain,
    projectMode,
    promptTokens: sizeNeeded,
    promptTokensFrom: promptTokens ? "stated" : "typical-for-role",
    tooSmall,
    recommendedChoice,
    rationale,
    formulaMetadata,
    beadStampCommand,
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
