// src/model-guide.mjs — Complete Model Capability & Unsuitability Encyclopedia
import { PROVIDERS, PAID_OPENROUTER_MODELS } from "./catalog.mjs";

const TIER_DEFAULTS = {
  fast: {
    overview: "High-throughput fast-tier model tuned for patrol, lightweight triage, and low-latency interactive work.",
    bestFor: [
      "High-RPM patrol, health checks and lightweight triage",
      "High-speed multi-file edits and simple refactors",
      "Sub-second interactive chat on warm endpoints",
    ],
    notSuitableFor: [
      "Complex nested regex or architectural reasoning without unit-test verification",
      "Long-context repository-wide synthesis beyond 32k tokens",
      "Critical tau=0 security/ADR decisions (choose criticalEligible frontier models)",
    ],
    recommendedRoles: ["witness", "deacon"],
  },
  standard: {
    overview: "General-purpose standard model balancing quality and throughput for everyday coding and research.",
    bestFor: [
      "Autonomous multi-file implementation and tests",
      "Code review, refactors and documentation drafts",
      "1M-token context repo/doc synthesis (where 1M is offered)",
    ],
    notSuitableFor: [
      "Sub-second interactive chat on cold-queued NIM preview GPUs",
      "Tiny max_tokens (<256) budgets on thinking variants unless reasoning_effort=low",
      "Critical tau=0 security architecture on non-critical ring",
    ],
    recommendedRoles: ["polecat"],
  },
  frontier: {
    overview: "Frontier-tier model with strong reasoning and code capability suitable for high-stakes implementation work.",
    bestFor: [
      "High-speed multi-file TypeScript/JS implementation",
      "1M-token repository-wide research and synthesis",
      "Critical tau=0 ADR & security architecture (when criticalEligible)",
    ],
    notSuitableFor: [
      "Proprietary/closed-source code when trainsOnData is YES (use gc-free-private instead)",
      "Sub-second interactive chat on cold-queued NIM preview GPUs",
      "Tiny max_tokens (<256) budgets on thinking models unless reasoning_effort=low",
    ],
    recommendedRoles: ["mayor", "refinery"],
  },
};

const PER_MODEL_OVERRIDES = {
  "@cf/meta/llama-3.1-8b-instruct-fast": {
    measuredPerf: { benchmarkScore: "7/8 (87.5%)", speedTokPerSec: 260, ttftMs: 320 },
  },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1214": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 244, ttftMs: 420 },
  },
  "thinkingmachines/inkling-2-mini": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 244.3, ttftMs: 511 },
    overview: "Verified 8/8 NVIDIA NIM Zero-Train fast reasoning workhorse when bounded with reasoning_effort=low.",
    bestFor: ["Autonomous Polecat coding & multi-turn tool loops", "TypeScript/React/Remotion codegen", "Zero-Train private builds"],
    notSuitableFor: ["Unbounded high-reasoning calls with tiny max_tokens (<256)", "1M-token full-monorepo dumps (>128k context)"],
  },
  "nvidia/nemotron-3-ultra-550b-a55b": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 118, ttftMs: 640 },
    overview: "550B MoE frontier Zero-Train NVIDIA NIM model eligible for Critical tau=0 architecture & review.",
  },
  "qwen/qwen4-35b-a3b": {
    measuredPerf: { benchmarkScore: "7/8 (87.5%)", speedTokPerSec: 120, ttftMs: 490 },
  },
  "moonshotai/kimi-k3.1-pro": {
    measuredPerf: { benchmarkScore: "8/8 Vision+Code", speedTokPerSec: 64, ttftMs: 2400 },
    overview: "Multimodal vision + 128k deep-reasoning frontier model on NVIDIA NIM.",
    bestFor: ["Visual screenshot QA & multimodal inspection", "Deep single-shot architectural analysis"],
    notSuitableFor: ["Sub-5s high-frequency interactive tool loops (can queue 30-75s on NIM)", "Witness/Deacon 30s health patrols"],
  },
  "openai/gpt-oss-120b": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 333, ttftMs: 280, cachedTtftMs: 52 },
    overview: "Ultra-fast 333 tok/s Groq LPU frontier model (52ms on Cloudflare AI Gateway cache hit).",
    bestFor: ["Low-latency Critical tau=0 code review & planning", "Frontend & SVG/CSS iteration"],
    notSuitableFor: [
      "45k+ token multi-turn tool histories that exceed Groq Free Tier 12k-30k TPM window",
      "1M-token full-repository ingestion beyond 128k context window",
    ],
  },
  "gemini-3.5-flash": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 195, ttftMs: 540 },
    overview: "1,000,000-token context Google AI Studio Free Tier flagship (8/8 live benchmark).",
    bestFor: ["1M-token repository synthesis & research", "Open-source Refineries, Tutorials & Remotion storyboards"],
    notSuitableFor: [
      "Strict Zero-Train proprietary repos on unpaid AI Studio tier outside EEA (use Paid tier or gc-free-private)",
      "Critical tau=0 Mayor security ADRs when a criticalEligible frontier tier is required",
    ],
  },
  "gemini-3.1-flash-lite": {
    measuredPerf: { benchmarkScore: "7/8 (87.5%)", speedTokPerSec: 275, ttftMs: 340 },
    overview: "High-RPD 1M-context fast triage & patrol model on Google AI Studio Free Tier.",
  },
  "deepseek/deepseek-chat": {
    measuredPerf: { benchmarkScore: "8/8 (100%)", speedTokPerSec: 180, ttftMs: 620 },
  },
};

function privacyBadge(trainsOnData) {
  return trainsOnData ? "YES (trains)" : "NO (Zero-Train)";
}

function buildModel(provider, model, tierType) {
  const tier = TIER_DEFAULTS[model.tierClass] || TIER_DEFAULTS.standard;
  const override = PER_MODEL_OVERRIDES[model.id] || {};
  return {
    id: model.id,
    providerId: provider.id,
    providerName: provider.name,
    label: model.label,
    tierType,
    trainsOnData: provider.trainsOnData === true,
    privacyBadge: privacyBadge(provider.trainsOnData === true),
    contextWindow: model.contextWindow,
    criticalEligible: model.criticalEligible === true,
    measuredPerf: override.measuredPerf || {
      tierCharacteristics: `${model.tierClass} tier — functional for ${tier.recommendedRoles.join(", ")} work`,
      speedTokPerSec: model.tierClass === "fast" ? 220 : model.tierClass === "frontier" ? 120 : 160,
      ttftMs: model.tierClass === "fast" ? 480 : model.tierClass === "frontier" ? 700 : 600,
    },
    overview: override.overview || tier.overview,
    bestFor: override.bestFor || tier.bestFor,
    notSuitableFor: override.notSuitableFor || tier.notSuitableFor,
    recommendedRoles: override.recommendedRoles || tier.recommendedRoles,
  };
}

export const SUBSCRIPTION_FAMILIES = [
  {
    id: "agy",
    label: "agy — Google AI Ultra (Gemini 4 Neon/Carbon/Hydrogen)",
    providerId: "agy",
    providerName: "Google AI Ultra (agy CLI)",
    tierType: "subscription",
    trainsOnData: false,
    privacyBadge: "NO (Zero-Train)",
    contextWindow: 1000000,
    criticalEligible: true,
    measuredPerf: { tierCharacteristics: "Frontier subscription — long-context research and serious implementation" },
    overview: "Gemini 4 Neon/Carbon/Hydrogen via the agy CLI on a Google AI Ultra subscription; zero incremental cost.",
    bestFor: [
      "1M-token repository-wide research",
      "High-speed multi-file TypeScript/JS implementation",
      "Critical tau=0 ADR & security architecture",
    ],
    notSuitableFor: [
      "Sub-second interactive chat on cold-queued preview GPUs",
      "Tiny max_tokens (<256) budgets unless reasoning_effort=low",
    ],
    recommendedRoles: ["mayor", "refinery"],
  },
  {
    id: "claude",
    label: "claude — Claude Max 20x (Opus/Sonnet)",
    providerId: "claude",
    providerName: "Claude Max 20x (Claude CLI)",
    tierType: "subscription",
    trainsOnData: false,
    privacyBadge: "NO (Zero-Train)",
    contextWindow: 200000,
    criticalEligible: true,
    measuredPerf: { tierCharacteristics: "Frontier subscription — high-quality implementation and review" },
    overview: "Claude Opus/Sonnet via the Claude CLI on a Claude Max 20x subscription; zero incremental cost.",
    bestFor: [
      "High-speed multi-file TypeScript/JS implementation",
      "Code review and critical tau=0 ADR & security architecture",
      "Long-document synthesis and refactoring",
    ],
    notSuitableFor: [
      "Tiny max_tokens (<256) budgets on extended-thinking models unless reasoning_effort=low",
      "High-RPM patrol workloads on cold-queued GPUs",
    ],
    recommendedRoles: ["mayor", "refinery", "polecat"],
  },
  {
    id: "codex",
    label: "codex — ChatGPT Codex",
    providerId: "codex",
    providerName: "ChatGPT Codex (Codex CLI)",
    tierType: "subscription",
    trainsOnData: false,
    privacyBadge: "NO (Zero-Train)",
    contextWindow: 200000,
    criticalEligible: true,
    measuredPerf: { tierCharacteristics: "Frontier subscription — autonomous coding and review" },
    overview: "ChatGPT Codex via the Codex CLI on a ChatGPT subscription; zero incremental cost.",
    bestFor: [
      "Autonomous multi-file implementation and tests",
      "Code review and refactoring",
      "Critical tau=0 ADR & security architecture",
    ],
    notSuitableFor: [
      "High-RPM patrol workloads on cold-queued GPUs",
      "Tiny max_tokens (<256) budgets on thinking models unless reasoning_effort=low",
    ],
    recommendedRoles: ["polecat", "refinery"],
  },
];

export const MODEL_ENCYCLOPEDIA = [
  ...Object.values(PROVIDERS).flatMap((provider) =>
    provider.models.map((m) => buildModel(provider, m, "free"))
  ),
  ...PAID_OPENROUTER_MODELS.map((m) =>
    buildModel(
      { id: "openrouter", name: "OpenRouter (Commercial Zero-Train Paid API)", trainsOnData: false },
      m,
      "paid-api"
    )
  ),
  ...SUBSCRIPTION_FAMILIES,
];

export function getModelGuidePayload() {
  return {
    generatedBy: "src/model-guide.mjs",
    totalModels: MODEL_ENCYCLOPEDIA.length,
    totalFree: MODEL_ENCYCLOPEDIA.filter((m) => m.tierType === "free").length,
    totalPaid: MODEL_ENCYCLOPEDIA.filter((m) => m.tierType === "paid-api").length,
    totalSubscription: MODEL_ENCYCLOPEDIA.filter((m) => m.tierType === "subscription").length,
    models: MODEL_ENCYCLOPEDIA,
    subscriptionFamilies: SUBSCRIPTION_FAMILIES,
  };
}
