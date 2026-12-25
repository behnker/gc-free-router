// src/catalog.mjs — Verified 11-Provider $0-Only Model Catalog & Capability Ring Policy
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CF_NEURON_DAILY_FREE_LIMIT = 10000;
export const DEFAULT_CF_NEURON_WATERMARK = 9500; // 95% cutoff prevents Workers Paid overage billing

// contextWindow: the published limit in tokens, read 2026-12-22 (gfr-v5s). Rounded figures ("1M", "256k") are taken as
// 1,000,000 and 256,000. A note says so where the page speaks of the model and not of the endpoint we call.
//   nvidia      https://build.nvidia.com/<model>/modelcard and https://docs.api.nvidia.com/nim/reference/llm-apis
//   groq        https://console.groq.com/docs/models
//   cloudflare  https://developers.cloudflare.com/workers-ai/models/
//   ovhcloud    https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/
//   google      https://ai.google.dev/gemini-api/docs/models (input limit)
//   zai         https://docs.z.ai/guides/llm/glm-4.7
//   openrouter  https://openrouter.ai/<model>
// No figure was found for kilo, opencode, tokenrouter, blockrun and OpenRouter's legacy models: theirs are assumed.
//
// No endpoint has been tested above this size: the largest request in the audit log is 125,637 tokens. So a larger
// request that is rejected may have met the endpoint's real limit, and the router does not rest the model for it.
export const PROVEN_CONTEXT_TOKENS = 128000;

// streamUsageOption: the provider's pages document stream_options.include_usage, so the router asks for the usage
// figures of a stream (read 2026-12-22: Cloudflare's schema of glm-4.7-flash, Groq's API reference, Google's OpenAI
// page). OpenRouter sends them without being asked. For the others no page was found.
export const PROVIDERS = {
  cloudflare: {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    spreadWeight: 1,
    signupUrl: "https://dash.cloudflare.com/profile/api-tokens",
    envKey: "CLOUDFLARE_API_TOKEN",
    keylessAllowed: false,
    privacyTier: "private-safe",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Zero-Train)",
    dataPolicyNote: "Cloudflare Workers AI does not train on customer prompts or outputs",
    maxConcurrency: 8,
    freeQuotaSummary: "10,000 Neurons/day (hard-capped at 9,500 Neurons locally)",
    resetPolicy: { type: "daily-utc", label: "Daily 00:00 UTC" },
    supportsCfGateway: true,
    cfGatewaySlug: "workers-ai",
    streamUsageOption: true,
    buildDirectBaseUrl(env) {
      if (env.GC_MOCK_CLOUDFLARE_BASE_URL) return env.GC_MOCK_CLOUDFLARE_BASE_URL;
      const acct = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
      return `https://api.cloudflare.com/client/v4/accounts/${acct}/ai/v1`;
    },
    buildGatewayBaseUrl(env) {
      if (env.GC_MOCK_CF_GATEWAY_BASE_URL) {
        return `${env.GC_MOCK_CF_GATEWAY_BASE_URL}/workers-ai/v1`;
      }
      const acct = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
      const gw = (env.CLOUDFLARE_AI_GATEWAY_ID || "gas-city-gw").trim();
      return `https://gateway.ai.cloudflare.com/v1/${acct}/${gw}/workers-ai/v1`;
    },
    // Neuron rates: https://developers.cloudflare.com/workers-ai/platform/pricing/ (read 2026-12-22), which lists
    // them per 1M tokens. A rate that is too low makes the daily stop come too late (gfr-8mq).
    models: [
      {
        // Retired upstream as of the 2026-12-16 Cloudflare sync (not present in the live list), so in no ring.
        id: "@cf/meta/llama-3.1-8b-instruct-fast",
        label: "Llama 3.1 8B Instruct Fast (Ultra-Low Neurons)",
        rings: [],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
        neuronsPer1kIn: 4.119, // listed as llama-3.1-8b-instruct-fp8-fast
        neuronsPer1kOut: 34.868,
      },
      {
        id: "@cf/qwen/qwen2.5-coder-32b-instruct",
        label: "Qwen 2.5 Coder 32B Instruct",
        rings: ["coding"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 32768,
        inputCostUsd: 0,
        outputCostUsd: 0,
        neuronsPer1kIn: 60.0,
        neuronsPer1kOut: 90.909,
      },
      {
        id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        label: "Llama 3.3 70B Instruct FP8 Fast",
        rings: ["coding", "patrol", "dgk"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 24000,
        inputCostUsd: 0,
        outputCostUsd: 0,
        neuronsPer1kIn: 26.668,
        neuronsPer1kOut: 204.805,
      },
      {
        // In no ring: used only when a request names it, for the model test (gfr-7zq). Not on Cloudflare's list of
        // models that need a paid billing method. Context: https://developers.cloudflare.com/workers-ai/models/gpt-oss-120b/
        id: "@cf/openai/gpt-oss-120b",
        label: "GPT-OSS 120B (Cloudflare Workers AI)",
        rings: [],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
        neuronsPer1kIn: 31.818,
        neuronsPer1kOut: 68.182,
      },
    ],
  },

  groq: {
    id: "groq",
    name: "Groq LPU Cloud",
    spreadWeight: 2,
    signupUrl: "https://console.groq.com/keys",
    envKey: "GROQ_API_KEY",
    keylessAllowed: false,
    privacyTier: "private-safe",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Zero-Train)",
    dataPolicyNote: "Groq Developer API does not train models on API inputs/outputs",
    maxConcurrency: 6,
    freeQuotaSummary: "Free Developer RPM/RPD & TPD per model",
    resetPolicy: { type: "headers-or-rolling", label: "60s TPM / 24h RPD (live headers)" },
    supportsCfGateway: true,
    cfGatewaySlug: "groq",
    streamUsageOption: true,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_GROQ_BASE_URL || "https://api.groq.com/openai/v1";
    },
    buildGatewayBaseUrl(env) {
      if (env.GC_MOCK_CF_GATEWAY_BASE_URL) {
        return `${env.GC_MOCK_CF_GATEWAY_BASE_URL}/groq/openai/v1`;
      }
      const acct = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
      const gw = (env.CLOUDFLARE_AI_GATEWAY_ID || "gas-city-gw").trim();
      return `https://gateway.ai.cloudflare.com/v1/${acct}/${gw}/groq/openai/v1`;
    },
    models: [
      {
        id: "openai/gpt-oss-120b",
        label: "GPT-OSS 120B (Groq LPU Free Tier)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 131072,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "qwen/qwen3.8-27b",
        label: "Qwen 3.8 27B (Groq LPU Free Tier)",
        rings: ["coding"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 131072,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "openai/gpt-oss-20b",
        label: "GPT-OSS 20B (Groq High-RPM Patrol)",
        rings: ["patrol", "coding"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 131072,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  google: {
    id: "google",
    name: "Google AI Studio (Gemini)",
    spreadWeight: 1,
    signupUrl: "https://aistudio.google.com/apikey",
    envKey: "GEMINI_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only", // Free tier trains/logs in non-EEA regions
    trainsOnData: true,
    trainsOnDataBadge: "YES (Free Tier)",
    dataPolicyNote: "Unpaid AI Studio tier logs/trains outside EEA (auto-blocked on gc-free-private)",
    maxConcurrency: 6,
    freeQuotaSummary: "Free RPD/RPM tier on Gemini 2.5 Flash & Flash-Lite (1M ctx)",
    resetPolicy: { type: "daily-pt", label: "Daily 00:00 PT (Midnight Pacific)" },
    supportsCfGateway: true,
    cfGatewaySlug: "google-ai-studio",
    streamUsageOption: true,
    buildDirectBaseUrl(env) {
      return (
        env.GC_MOCK_GOOGLE_BASE_URL ||
        "https://generativelanguage.googleapis.com/v1beta/openai"
      );
    },
    buildGatewayBaseUrl(env) {
      if (env.GC_MOCK_CF_GATEWAY_BASE_URL) {
        return `${env.GC_MOCK_CF_GATEWAY_BASE_URL}/google-ai-studio/v1beta/openai`;
      }
      const acct = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
      const gw = (env.CLOUDFLARE_AI_GATEWAY_ID || "gas-city-gw").trim();
      return `https://gateway.ai.cloudflare.com/v1/${acct}/${gw}/google-ai-studio/v1beta/openai`;
    },
    models: [
      {
        id: "gemini-3.5-flash",
        label: "Gemini 3.5 Flash (1M Context Google AI Studio Free Tier)",
        rings: ["coding"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1048576,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "gemini-3.1-flash-lite",
        label: "Gemini 3.1 Flash-Lite (High-RPD Patrol Free Tier)",
        rings: ["patrol", "coding"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 1048576,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "gemini-2.5-flash",
        label: "Gemini 2.5 Flash (Google AI Studio Legacy)",
        rings: ["coding"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1048576,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "gemini-2.5-flash-lite",
        label: "Gemini 2.5 Flash-Lite (Google AI Studio Legacy)",
        rings: ["patrol"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 1048576,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  nvidia: {
    id: "nvidia",
    name: "NVIDIA NIM Build",
    spreadWeight: 4,
    signupUrl: "https://build.nvidia.com/settings/api-keys",
    envKey: "NVIDIA_API_KEY",
    keylessAllowed: false,
    privacyTier: "private-safe",
    trainsOnData: false,
    trainsOnDataBadge: "NO (Zero-Train)",
    dataPolicyNote: "NVIDIA NIM API endpoints do not train on developer prompts",
    maxConcurrency: 8,
    freeQuotaSummary: "Free developer prototyping tier (~40 RPM cap)",
    resetPolicy: { type: "rpm-60s", label: "Rolling 60s RPM window" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1";
    },
    models: [
      {
        id: "nvidia/nemotron-3-ultra-550b-a55b",
        label: "Nemotron 3 Ultra 550B (NVIDIA NIM Sub-500ms Frontier)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 1000000, // model card: "up to 1M"; its own recipe defaults to 256k
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        label: "Nemotron 3.5 Super 120B MoE (NVIDIA NIM Sub-500ms Frontier)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 262144, // the page's specifications; its text says "up to 1M", but that is the model (gfr-aa2)
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "qwen/qwen4-35b-a3b",
        label: "Qwen 4 35B MoE (NVIDIA NIM Sub-500ms Coding)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1048576, // stated for the NVIDIA-hosted endpoint, input and output together
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "nvidia/nemotron-3.5-lightning-30b-a3b",
        label: "Nemotron 3.5 Lightning 30B (NVIDIA NIM 350ms Fast Patrol)",
        rings: ["patrol", "coding"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 1000000, // model card: "up to 1M"
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "thinkingmachines/inkling-2-small",
        label: "Thinking Machines Inkling 2 Small (NVIDIA NIM Reasoning)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 1000000, // model card: "up to 1M", input and output together
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "thinkingmachines/inkling-2-mini",
        label: "Thinking Machines Inkling 2 Mini (NVIDIA NIM Fast Reasoning)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1000000, // model card: "up to one million"
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        label: "Nemotron 3 Nano Omni 30B Reasoning (NVIDIA NIM)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 256000, // model card: "up to 256k"
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "z-ai/glm-5.3-flash",
        aliases: ["z-ai/glm-5-3-flash"],
        label: "GLM 5.3 Flash (NVIDIA NIM Zero-Train)",
        rings: ["coding", "patrol", "dgk"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1048576, // API reference: "up to 1,048,576"
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "moonshotai/kimi-k3.1-pro",
        label: "Kimi K3.1 Pro (NVIDIA NIM Frontier Zero-Train)",
        rings: ["coding", "dgk"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 1048576, // API reference: "model context window"
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "minimaxai/minimax-m3.1-flash",
        label: "MiniMax M3.1 Flash (NVIDIA NIM Preview Queue)",
        rings: ["patrol", "coding"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 262144, // the page's specifications; its text says "up to 1,000,000" (gfr-aa2)
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "qwen/qwen2.5-coder-32b-instruct",
        label: "Qwen 2.5 Coder 32B (NVIDIA NIM Legacy)",
        rings: ["coding"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 32768,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "meta/llama-3.3-70b-instruct",
        label: "Llama 3.3 70B Instruct (NVIDIA NIM Legacy)",
        rings: ["coding", "patrol"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  zai: {
    id: "zai",
    name: "Z.AI (Zhipu GLM)",
    spreadWeight: 1,
    signupUrl: "https://z.ai/manage-apikey/apikey-list",
    envKey: "ZAI_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES (Free Tier)",
    dataPolicyNote: "Free flash tier may retain prompts (auto-blocked on gc-free-private)",
    maxConcurrency: 1, // Strict free-tier concurrency guardrail
    freeQuotaSummary: "Free GLM-4.7-Flash (concurrency=1 guardrail enforced)",
    resetPolicy: { type: "concurrency", label: "Instant (1 inflight) / Daily 00:00 UTC" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_ZAI_BASE_URL || "https://api.z.ai/api/paas/v4";
    },
    models: [
      {
        id: "glm-4.7-flash",
        label: "GLM-4.7-Flash ($0 Tier)",
        rings: ["coding", "patrol"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 200000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  kilo: {
    id: "kilo",
    name: "Kilo AI Gateway",
    spreadWeight: 1,
    signupUrl: "https://app.kilo.ai/",
    envKey: "KILO_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES (:free Tier)",
    dataPolicyNote: "Upstream :free providers may log/train (auto-blocked on gc-free-private)",
    maxConcurrency: 4,
    freeQuotaSummary: "Curated $0 :free coding models on app.kilo.ai",
    resetPolicy: { type: "daily-utc", label: "Rolling 60s RPM / Daily 00:00 UTC" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_KILO_BASE_URL || "https://api.kilo.ai/api/openrouter/v1";
    },
    models: [
      {
        id: "kilo/auto:free",
        label: "Kilo Auto-Free ($0 Coding Router)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  opencode: {
    id: "opencode",
    name: "OpenCode Console (Zen)",
    spreadWeight: 1,
    signupUrl: "https://opencode.ai/",
    envKey: "OPENCODE_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES (Free Tier)",
    dataPolicyNote: "Free rotating evaluation models may log prompts (auto-blocked on gc-free-private)",
    maxConcurrency: 4,
    freeQuotaSummary: "Rotating $0 free models in OpenCode Console",
    resetPolicy: { type: "daily-utc", label: "Rolling 60s RPM / Daily 00:00 UTC" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_OPENCODE_BASE_URL || "https://opencode.ai/zen/v1";
    },
    models: [
      {
        id: "big-pickle",
        label: "OpenCode Free Tier Model ($0 Catalog)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  tokenrouter: {
    id: "tokenrouter",
    name: "TokenRouter",
    spreadWeight: 1,
    signupUrl: "https://tokenrouter.com/",
    envKey: "TOKENROUTER_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES (-free Tier)",
    dataPolicyNote: "Upstream -free providers may retain prompts (auto-blocked on gc-free-private)",
    maxConcurrency: 4,
    freeQuotaSummary: "Dedicated -free models ($0/M input & output)",
    resetPolicy: { type: "daily-utc", label: "Daily 00:00 UTC + live headers" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_TOKENROUTER_BASE_URL || "https://api.tokenrouter.com/v1";
    },
    models: [
      {
        id: "deepseek/deepseek-chat-free",
        label: "DeepSeek Chat Free ($0 TokenRouter Tier)",
        rings: ["coding", "patrol"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 64000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  blockrun: {
    id: "blockrun",
    name: "BlockRun",
    spreadWeight: 1,
    signupUrl: "https://blockrun.ai/",
    envKey: "BLOCKRUN_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES (:free Tier)",
    dataPolicyNote: "Zero-cost community endpoints may retain prompts (auto-blocked on gc-free-private)",
    maxConcurrency: 4,
    freeQuotaSummary: "$0 open-weight flash models (paid x402 disabled)",
    resetPolicy: { type: "daily-utc", label: "Daily 00:00 UTC + 60s RPM" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_BLOCKRUN_BASE_URL || "https://api.blockrun.ai/v1";
    },
    models: [
      {
        id: "meta-llama/llama-3.3-70b-instruct:free",
        label: "Llama 3.3 70B Free ($0 BlockRun Tier)",
        rings: ["coding", "patrol"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 64000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  ovhcloud: {
    id: "ovhcloud",
    name: "OVHcloud AI Endpoints",
    spreadWeight: 1,
    signupUrl: "https://endpoints.ai.cloud.ovh.net/",
    envKey: "OVHCLOUD_API_KEY",
    keylessAllowed: true, // Free only without a key (2 requests per minute, per IP and per model)
    // A key needs a payment method and its requests are billed per token, so it is never sent (gfr-j2y).
    keyUnusedNote: "key present, not used: OVHcloud bills requests made with a key",
    privacyTier: "private-safe",
    trainsOnData: false,
    trainsOnDataBadge: "NO (EU Zero-Retain)",
    dataPolicyNote: "OVHcloud EU serverless endpoints enforce zero prompt retention/training",
    maxConcurrency: 2,
    freeQuotaSummary: "Keyless anonymous EU sandbox tier (strict low-RPM circuit breaker)",
    resetPolicy: { type: "headers-or-rolling", label: "60s RPM / 24h Retry-After" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return (
        env.GC_MOCK_OVHCLOUD_BASE_URL ||
        "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1"
      );
    },
    models: [
      {
        id: "DeepSeek-V4.1-Flash-1017",
        label: "DeepSeek V4.1 Flash (OVHcloud Keyless Sandbox)",
        rings: ["coding", "patrol", "dgk"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 1024000, // listed as 1024k
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "Mistral-Small-3.2-24B-Instruct-2506",
        label: "Mistral Small 3.2 24B Instruct (OVHcloud Keyless Patrol)",
        rings: ["patrol", "coding"],
        tierClass: "fast",
        criticalEligible: false,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "Meta-Llama-3_3-70B-Instruct",
        label: "Llama 3.3 70B Instruct (OVHcloud Keyless Sandbox)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 131000, // listed as 131k
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },

  openrouter: {
    id: "openrouter",
    name: "OpenRouter (:free + Budgeted API)",
    spreadWeight: 1,
    signupUrl: "https://openrouter.ai/settings/keys",
    envKey: "OPENROUTER_API_KEY",
    keylessAllowed: false,
    privacyTier: "oss-only",
    trainsOnData: true,
    trainsOnDataBadge: "YES on :free (Opt-Out in Settings)",
    dataPolicyNote: "Free :free models log unless data-training opt-out is enabled in OpenRouter Privacy settings",
    maxConcurrency: 6,
    freeQuotaSummary: "$0 :free models + live credit balance & daily USD cap",
    resetPolicy: { type: "daily-utc", label: "Daily 00:00 UTC + /api/v1/key" },
    supportsCfGateway: false,
    buildDirectBaseUrl(env) {
      return env.GC_MOCK_OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
    },
    models: [
      {
        id: "z-ai/glm-5.3:free",
        label: "GLM 5.3 (:free $0 OpenRouter Tier)",
        rings: ["coding", "patrol"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 1048576,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "google/gemma-4-31b-it:free",
        label: "Gemma 4 31B IT (:free $0 OpenRouter Tier)",
        rings: ["coding", "patrol"],
        tierClass: "standard",
        criticalEligible: false,
        contextWindow: 262144,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "qwen/qwen3-coder:free",
        label: "Qwen3 Coder (:free $0 OpenRouter Legacy)",
        rings: ["coding"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
      {
        id: "deepseek/deepseek-chat-v3-0324:free",
        label: "DeepSeek V3 (:free $0 OpenRouter Legacy)",
        rings: ["coding", "patrol"],
        tierClass: "frontier",
        criticalEligible: true,
        contextWindow: 128000,
        inputCostUsd: 0,
        outputCostUsd: 0,
      },
    ],
  },
};

// Models a provider of the free rings bills for, with the published price, or gives only to accounts with a paid
// billing method. They are never called: they are not in PROVIDERS, and add-model and the custom models file, which
// count every model as $0, do not take them (gfr-8mq).
// For providers that bill most of their models the rule is stricter, see FREE_ONLY_MODELS.
// Another provider's free offer of the same model is not affected.
export const BILLED_MODELS = [
  {
    providerId: "zai",
    id: "glm-5.3-flash",
    inputCostPer1MUsd: 0.15,
    outputCostPer1MUsd: 0.5,
    source: "https://docs.z.ai/guides/overview/pricing",
    checkedOn: "2026-12-22",
  },
  // "Some models require a paid billing method": the whole list on Cloudflare's page.
  ...[
    "@cf/moonshotai/kimi-k2.6",
    "@cf/moonshotai/kimi-k2.7-code",
    "@cf/zai-org/glm-5.2",
    "@cf/zai-org/glm-5.3",
    "@cf/zai-org/glm-5.3-flash",
    "@cf/deepseek-ai/deepseek-v4-flash-0731",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
    "@cf/deepseek-ai/deepseek-v4-pro-0813",
    "@cf/thinkingmachines/inkling-2-small",
  ].map((id) => ({
    providerId: "cloudflare",
    id,
    needs: "a paid Cloudflare billing method (Workers Paid or prepaid AI Gateway credits)",
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    checkedOn: "2026-12-22",
  })),
];

// Providers that also sell models: only a model with a confirmed free offer may be added, because every added model
// is counted as $0 and enters a free ring (gfr-30a). Confirmed is an id in `ids`, or one with an ending in `endings`,
// by which the provider marks its free models.
// Not here: Groq (the Free plan refuses instead of billing), NVIDIA (no price per call), OVHcloud (called without a
// key, so it cannot bill) and Cloudflare (free up to the Neuron stop; its paid-only models are in BILLED_MODELS).
export const FREE_ONLY_MODELS = {
  openrouter: { endings: [":free"], source: "https://openrouter.ai/z-ai/glm-5.3:free", checkedOn: "2026-12-22" },
  kilo: {
    endings: [":free", "/free"], // kilo/auto:free, kilo-auto/free
    source: "https://kilo.ai/docs/gateway/models-and-providers",
    checkedOn: "2026-12-22",
  },
  tokenrouter: { endings: ["-free"], source: "https://www.tokenrouter.com/models/", checkedOn: "2026-12-22" },
  blockrun: { ids: [], source: "https://blockrun.ai/models", checkedOn: "2026-12-22" }, // no id we could confirm
  opencode: { ids: ["big-pickle"], source: "https://opencode.ai/docs/zen/", checkedOn: "2026-12-22" },
  google: {
    // "Free of charge" on the price page, or routed to a model that is.
    ids: [
      "gemini-3.6-flash",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
    ],
    source: "https://ai.google.dev/gemini-api/docs/pricing",
    checkedOn: "2026-12-22",
  },
  zai: {
    ids: ["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"],
    source: "https://docs.z.ai/guides/overview/pricing",
    checkedOn: "2026-12-22",
  },
};

// Case, spaces around the id, a path before it (z-ai/..., models/...) and the separators . _ - do not matter.
const bareModelId = (id) => String(id || "").trim().replace(/\/+$/, "").split("/").pop().trim().toLowerCase().replace(/[._-]+/g, "-");

// The BILLED_MODELS entry for this model, or null.
export function findBilledModel(providerId, modelId) {
  return BILLED_MODELS.find((m) => m.providerId === providerId && bareModelId(m.id) === bareModelId(modelId)) || null;
}

// Why a BILLED_MODELS entry is refused, in one sentence.
export function billedModelReason(m) {
  const why = m.needs
    ? `'${m.id}' needs ${m.needs}`
    : `${PROVIDERS[m.providerId].name} bills '${m.id}': $${m.inputCostPer1MUsd} in / $${m.outputCostPer1MUsd} out per 1M tokens`;
  return `${why} (${m.source}, ${m.checkedOn}).`;
}

// True for an id that can stand for more than one model: '@preset' names a preset, which may hold a paid model, and a
// comma or a line break could start a second id. Cloudflare's own ids begin with '@cf/'.
export const isCompoundModelId = (modelId) => /@preset|[,\s\u0000-\u001f]/i.test(String(modelId || "").trim());

// The id under which a model may be added as $0, or null when it may not. For a model in the `ids` of
// FREE_ONLY_MODELS that is the id as the price page writes it, whatever spelling was given.
export function addableModelId(providerId, modelId) {
  const id = String(modelId || "").trim();
  if (!id || isCompoundModelId(id) || findBilledModel(providerId, id)) return null;
  const freeOnly = FREE_ONLY_MODELS[providerId];
  if (!freeOnly) return id;
  // One suffix only: 'x:online:free' could switch on a web search, which is charged.
  const oneSuffix = id.indexOf(":") === id.lastIndexOf(":");
  if (oneSuffix && freeOnly.endings?.some((end) => id.endsWith(end) && id.length > end.length)) return id;
  return freeOnly.ids?.find((free) => bareModelId(free) === bareModelId(id)) || null;
}

// What FREE_ONLY_MODELS takes from this provider, in words.
export function freeOnlyRule(providerId) {
  const { ids = [], endings = [], source, checkedOn } = FREE_ONLY_MODELS[providerId];
  const free = [...ids, ...endings.map((end) => `ids that end in '${end}'`)].join(", ") || "none that we could confirm";
  return `${free} (${source}, ${checkedOn})`;
}

const PRICE_FIELDS = ["inputCostUsd", "outputCostUsd", "inputCostPer1MUsd", "outputCostPer1MUsd"];

// Opt-in paid OpenRouter models (ONLY unlocked when GC_PAID_DAILY_CAP_USD > 0)
export const PAID_OPENROUTER_MODELS = [
  {
    id: "deepseek/deepseek-chat",
    label: "DeepSeek V3 (Paid OpenRouter Budget Tier)",
    tierClass: "frontier",
    criticalEligible: true,
    contextWindow: 128000,
    inputCostPer1MUsd: 0.27,
    outputCostPer1MUsd: 1.10,
  },
  {
    id: "openai/gpt-4.1-mini",
    label: "GPT-4.1 Mini (Paid OpenRouter Budget Tier)",
    tierClass: "standard",
    criticalEligible: false,
    contextWindow: 1000000,
    inputCostPer1MUsd: 0.40,
    outputCostPer1MUsd: 1.60,
  },
  {
    id: "anthropic/claude-sonnet-4.6",
    label: "Claude Sonnet 4.6 (Paid OpenRouter Budget Tier)",
    tierClass: "frontier",
    criticalEligible: true,
    contextWindow: 200000,
    inputCostPer1MUsd: 3.00,
    outputCostPer1MUsd: 15.00,
  },
  {
    id: "anthropic/claude-sonnet-4",
    label: "Claude Sonnet 4 (Paid OpenRouter Legacy)",
    tierClass: "frontier",
    criticalEligible: true,
    contextWindow: 200000,
    inputCostPer1MUsd: 3.00,
    outputCostPer1MUsd: 15.00,
  },
];

// Floor tier per ring: the level each ring "had" before spreading was introduced.
// Spreading never picks a provider below this floor, regardless of ring order.
// Strict tolerance raises a "fast" floor to "standard" (see orderForSpread).
export const RING_FLOOR_TIER = {
  coding: "standard",
  patrol: "fast",
  dgk: "frontier",
};

// Ordered waterfall sequences per capability ring
export const RING_PRIORITIES = {
  coding: [
    ["google", "gemini-3.5-flash"],
    ["groq", "openai/gpt-oss-120b"],
    ["nvidia", "thinkingmachines/inkling-2-mini"],
    ["nvidia", "z-ai/glm-5.3-flash"],
    ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b"],
    ["groq", "qwen/qwen3.8-27b"],
    ["google", "gemini-3.1-flash-lite"],
    ["nvidia", "qwen/qwen4-35b-a3b"],
    ["nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"],
    ["nvidia", "thinkingmachines/inkling-2-small"],
    ["nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b"],
    ["nvidia", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"],
    ["nvidia", "moonshotai/kimi-k3.1-pro"],
    ["nvidia", "qwen/qwen2.5-coder-32b-instruct"],
    ["cloudflare", "@cf/qwen/qwen2.5-coder-32b-instruct"],
    ["cloudflare", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
    ["nvidia", "meta/llama-3.3-70b-instruct"],
    ["zai", "glm-4.7-flash"],
    ["kilo", "kilo/auto:free"],
    ["openrouter", "z-ai/glm-5.3:free"],
    ["openrouter", "google/gemma-4-31b-it:free"],
    ["openrouter", "qwen/qwen3-coder:free"],
    ["openrouter", "deepseek/deepseek-chat-v3-0324:free"],
    ["tokenrouter", "deepseek/deepseek-chat-free"],
    ["blockrun", "meta-llama/llama-3.3-70b-instruct:free"],
    ["opencode", "big-pickle"],
    ["groq", "openai/gpt-oss-20b"],
    ["ovhcloud", "DeepSeek-V4.1-Flash-1017"],
    ["ovhcloud", "Mistral-Small-3.2-24B-Instruct-2506"],
    ["ovhcloud", "Meta-Llama-3_3-70B-Instruct"],
  ],
  patrol: [
    ["cloudflare", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
    ["groq", "openai/gpt-oss-20b"],
    ["nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b"],
    ["nvidia", "thinkingmachines/inkling-2-mini"],
    ["nvidia", "qwen/qwen4-35b-a3b"],
    ["nvidia", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"],
    ["nvidia", "z-ai/glm-5.3-flash"],
    ["nvidia", "minimaxai/minimax-m3.1-flash"],
    ["google", "gemini-3.1-flash-lite"],
    ["google", "gemini-3.5-flash"],
    ["openrouter", "z-ai/glm-5.3:free"],
    ["openrouter", "google/gemma-4-31b-it:free"],
    ["openrouter", "deepseek/deepseek-chat-v3-0324:free"],
    ["tokenrouter", "deepseek/deepseek-chat-free"],
    ["blockrun", "meta-llama/llama-3.3-70b-instruct:free"],
    ["kilo", "kilo/auto:free"],
    ["opencode", "big-pickle"],
    ["zai", "glm-4.7-flash"],
    ["nvidia", "qwen/qwen4-35b-a3b"],
    ["nvidia", "meta/llama-3.3-70b-instruct"],
    ["ovhcloud", "Mistral-Small-3.2-24B-Instruct-2506"],
    ["ovhcloud", "DeepSeek-V4.1-Flash-1017"],
  ],
  dgk: [
    ["nvidia", "z-ai/glm-5.3-flash"],
    ["nvidia", "thinkingmachines/inkling-2-mini"],
    ["groq", "openai/gpt-oss-120b"],
    ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b"],
    ["nvidia", "qwen/qwen4-35b-a3b"],
    ["nvidia", "nvidia/nemotron-3.5-lightning-30b-a3b"],
    ["groq", "qwen/qwen3.8-27b"],
    ["groq", "openai/gpt-oss-20b"],
    ["nvidia", "moonshotai/kimi-k3.1-pro"],
    ["cloudflare", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
    ["ovhcloud", "DeepSeek-V4.1-Flash-1017"],
    ["openrouter", "z-ai/glm-5.3:free"],
  ],
};

export const VIRTUAL_MODELS = {
  auto: { ring: "coding", privacy: "oss", defaultTolerance: "moderate" },
  "gc-free-coding": { ring: "coding", privacy: "oss", defaultTolerance: "moderate" },
  "gc-free-patrol": { ring: "patrol", privacy: "oss", defaultTolerance: "moderate" },
  "gc-free-private": { ring: "coding", privacy: "private", defaultTolerance: "moderate" },
  "gc-free-private-patrol": { ring: "patrol", privacy: "private", defaultTolerance: "moderate" },
  "gc-free-dgk": { ring: "dgk", privacy: "private", defaultTolerance: "moderate" },
  "gc-critical": { ring: "coding", privacy: "oss", defaultTolerance: "critical" },
};

const CRITICAL_CAPABLE_ID_RE =
  /(120b|550b|70b|405b|\br1\b|kimi-k3|opus|sonnet|gpt-5|gemini-2\.5-pro|deepseek-v4(?!.*flash)|deepseek-chat|qwen3-coder)/i;

export function inferCriticalEligibility(modelId, explicitFlag) {
  if (typeof explicitFlag === "boolean") return explicitFlag;
  return CRITICAL_CAPABLE_ID_RE.test(String(modelId || ""));
}

export class PolicyError extends Error {
  constructor(message, code = "PAID_MODEL_BLOCKED", statusCode = 403) {
    super(message);
    this.name = "PolicyError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function syncCustomModelsIntoCatalog() {
  try {
    const cfgDir =
      process.env.GC_FREEROUTER_CONFIG_DIR ||
      path.join(os.homedir(), ".config", "kilo");
    const customFile =
      process.env.GC_FREEROUTER_CUSTOM_MODELS_FILE ||
      path.join(cfgDir, "freerouter-custom-models.json");
    if (!fs.existsSync(customFile)) return;
    const parsed = JSON.parse(fs.readFileSync(customFile, "utf8"));
    if (!Array.isArray(parsed.models)) return;
    for (const entry of parsed.models) {
      const prov = PROVIDERS[entry?.providerId];
      const id = prov && addableModelId(prov.id, entry.id);
      if (!id || PRICE_FIELDS.some((f) => Number(entry[f]) > 0)) continue;
      const item = { ...entry, id };
      if (!prov.models.some((m) => m.id === item.id)) {
        prov.models.unshift({
          id: item.id,
          aliases: Array.isArray(item.aliases) ? item.aliases : [],
          label: item.label || `${item.id} (${prov.name} Custom)`,
          rings: Array.isArray(item.rings) && item.rings.length > 0 ? item.rings : ["coding"],
          tierClass: item.tierClass || (inferCriticalEligibility(item.id, item.criticalEligible) ? "frontier" : "standard"),
          criticalEligible: inferCriticalEligibility(item.id, item.criticalEligible),
          contextWindow: Number(item.contextWindow || 128000),
          inputCostUsd: 0,
          outputCostUsd: 0,
        });
      }
      for (const ring of item.rings || ["coding"]) {
        if (Array.isArray(RING_PRIORITIES[ring])) {
          if (!RING_PRIORITIES[ring].some(([p, m]) => p === prov.id && m === item.id)) {
            RING_PRIORITIES[ring].splice(Math.min(3, RING_PRIORITIES[ring].length), 0, [prov.id, item.id]);
          }
        }
      }
    }
  } catch {
    // Ignore malformed custom catalog
  }
}

export function listAllAllowlistedModels() {
  syncCustomModelsIntoCatalog();
  const entries = [];
  for (const provider of Object.values(PROVIDERS)) {
    for (const model of provider.models) {
      entries.push({
        compositeId: `${provider.id}/${model.id}`,
        providerId: provider.id,
        providerName: provider.name,
        privacyTier: provider.privacyTier,
        keylessAllowed: provider.keylessAllowed,
        envKey: provider.envKey,
        ...model,
      });
    }
  }
  return entries;
}

// Whether the coding or patrol ring, the two that a role's model choice applies to, uses this model.
export function isInGeneralRing(providerId, modelId) {
  return ["coding", "patrol"].some((ring) => RING_PRIORITIES[ring].some(([p, m]) => p === providerId && m === modelId));
}

// Groq's free plan allows 12,000 tokens a minute per model, so the router sends it no prompt above this size.
export const GROQ_MAX_PROMPT_TOKENS = 11000;

// Biggest request (tokens in) a provider's model takes from the router; null when it is not known.
export function promptLimit({ providerId, contextWindow }) {
  const context = Number(contextWindow) || null;
  return providerId === "groq" ? Math.min(GROQ_MAX_PROMPT_TOKENS, context || Infinity) : context;
}

// The key to send to this provider, or "" for none. Every request to a provider takes its key from here,
// so a provider that bills requests made with a key (keyUnusedNote) is always called without one.
export function providerApiKey(provider, env) {
  if (provider.keyUnusedNote) return "";
  return (env[provider.envKey] || "").trim();
}

// Says that a key is set but deliberately not used, or null.
export function unusedKeyNote(provider, env) {
  if (!provider.keyUnusedNote) return null;
  return (env[provider.envKey] || "").trim() ? provider.keyUnusedNote : null;
}

export function isProviderConfigured(provider, env) {
  if (provider.id === "cloudflare") {
    const key = (env.CLOUDFLARE_API_TOKEN || "").trim();
    const acct = (env.CLOUDFLARE_ACCOUNT_ID || "").trim();
    if (key.length > 0 && (acct.length > 0 || env.GC_MOCK_CLOUDFLARE_BASE_URL)) {
      return { configured: true, mode: "api-key" };
    }
    return { configured: false, mode: key.length > 0 ? "missing-acct-id" : "missing" };
  }
  if (providerApiKey(provider, env)) return { configured: true, mode: "api-key" };
  if (provider.keylessAllowed) return { configured: true, mode: "keyless" };
  return { configured: false, mode: "missing" };
}

// A Cloudflare model without a known rate (added with add-model) is counted at the highest text rates on the
// pricing page (read 2026-12-22): glm-5.3 for input, llama-2-7b-chat-fp16 for output. Too high stops early, too
// low is billed.
export const CF_HIGHEST_NEURONS_PER_1K = { in: 127.273, out: 606.061 };

export function estimateCloudflareNeurons(modelDef, inputTokens, outputTokens) {
  const inRate = modelDef.neuronsPer1kIn || CF_HIGHEST_NEURONS_PER_1K.in;
  const outRate = modelDef.neuronsPer1kOut || CF_HIGHEST_NEURONS_PER_1K.out;
  const inN = (Math.max(1, inputTokens) / 1000) * inRate;
  const outN = (Math.max(1, outputTokens) / 1000) * outRate;
  return Number((inN + outN).toFixed(4));
}

export function estimatePaidCostUsd(paidModelDef, inputTokens, outputTokens) {
  const inRate = paidModelDef.inputCostPer1MUsd ?? 1.0;
  const outRate = paidModelDef.outputCostPer1MUsd ?? 3.0;
  const cost =
    (Math.max(1, inputTokens) / 1_000_000) * inRate +
    (Math.max(1, outputTokens) / 1_000_000) * outRate;
  return Number(cost.toFixed(6));
}

export function resolveCandidates(requestedModel, options = {}) {
  syncCustomModelsIntoCatalog();
  const modelKey = (requestedModel || "gc-free-coding").trim();
  const requestedPrivacy = options.privacy || "oss";
  const requestedRing = options.ring || null;
  const dailyPaidCapUsd = Number(options.dailyPaidCapUsd || 0);

  if (VIRTUAL_MODELS[modelKey]) {
    const vm = VIRTUAL_MODELS[modelKey];
    const ring = requestedRing || vm.ring;
    const effectivePrivacy =
      requestedPrivacy === "private" || vm.privacy === "private"
        ? "private"
        : "oss";
    const pairs = RING_PRIORITIES[ring] || RING_PRIORITIES.coding;
    const candidates = [];
    for (const [provId, modId] of pairs) {
      const provider = PROVIDERS[provId];
      if (!provider) continue;
      if (effectivePrivacy === "private" && provider.privacyTier !== "private-safe") {
        continue;
      }
      const model = provider.models.find((m) => m.id === modId);
      if (!model) continue;
      if (model.inputCostUsd !== 0 || model.outputCostUsd !== 0) continue;
      candidates.push({ provider, model, isPaid: false });
    }
    return {
      isVirtual: true,
      virtualName: modelKey,
      effectivePrivacy,
      ring,
      allowPaid: false,
      candidates,
    };
  }

  // Opt-in Budgeted Paid Virtual Ring: gc-paid-budget
  if (modelKey === "gc-paid-budget") {
    if (!(dailyPaidCapUsd > 0)) {
      throw new PolicyError(
        "gc-paid-budget is locked ($0.00 strict mode). Run 'gc freerouter set-budget <usd>' (e.g. 2.00) to unlock budgeted paid OpenRouter calls.",
        "PAID_MODEL_BLOCKED",
        403
      );
    }
    const provider = PROVIDERS.openrouter;
    return {
      isVirtual: true,
      virtualName: "gc-paid-budget",
      effectivePrivacy: requestedPrivacy,
      ring: "paid-budget",
      allowPaid: true,
      candidates: PAID_OPENROUTER_MODELS.map((m) => ({
        provider,
        model: m,
        isPaid: true,
      })),
    };
  }

  // Explicit provider/model check
  const slashIdx = modelKey.indexOf("/");
  if (slashIdx > 0) {
    const provId = modelKey.slice(0, slashIdx);
    const modId = modelKey.slice(slashIdx + 1);
    const provider = PROVIDERS[provId];
    if (provider) {
      const model = provider.models.find(
        (m) => m.id === modId || (Array.isArray(m.aliases) && m.aliases.includes(modId))
      );
      if (model && model.inputCostUsd === 0 && model.outputCostUsd === 0) {
        if (requestedPrivacy === "private" && provider.privacyTier !== "private-safe") {
          throw new PolicyError(
            `Model '${modelKey}' belongs to '${provider.name}' (${provider.privacyTier}), which is blocked under privacy=private.`,
            "PRIVACY_POLICY_BLOCKED",
            403
          );
        }
        return {
          isVirtual: false,
          virtualName: null,
          effectivePrivacy: requestedPrivacy,
          ring: model.rings[0] || "coding",
          allowPaid: false,
          candidates: [{ provider, model, isPaid: false }],
        };
      }

      // Check opt-in paid OpenRouter model when dailyPaidCapUsd > 0
      if (provId === "openrouter" && !modId.endsWith(":free")) {
        if (!(dailyPaidCapUsd > 0)) {
          throw new PolicyError(
            `Paid OpenRouter model '${modelKey}' is blocked ($0.00 strict mode). Run 'gc freerouter set-budget <usd>' to allow budgeted paid spend.`,
            "PAID_MODEL_BLOCKED",
            403
          );
        }
        const knownPaid = PAID_OPENROUTER_MODELS.find((m) => m.id === modId) || {
          id: modId,
          label: `${modId} (OpenRouter Paid Budgeted)`,
          tierClass: inferCriticalEligibility(modId) ? "frontier" : "standard",
          levelUnknown: true, // the line above is a guess from the name: no minimum level may rely on it
          criticalEligible: inferCriticalEligibility(modId),
          contextWindow: 128000,
          inputCostPer1MUsd: 2.0,
          outputCostPer1MUsd: 8.0,
        };
        return {
          isVirtual: false,
          virtualName: null,
          effectivePrivacy: requestedPrivacy,
          ring: "paid-budget",
          allowPaid: true,
          candidates: [{ provider, model: knownPaid, isPaid: true }],
        };
      }
    }
  }

  // A billed model gets the reason. Cloudflare's own ids (@cf/...) are also recognised without the provider in front.
  const billed = modelKey.startsWith("@cf/")
    ? findBilledModel("cloudflare", modelKey)
    : slashIdx > 0 && findBilledModel(modelKey.slice(0, slashIdx), modelKey.slice(slashIdx + 1));
  if (billed) {
    throw new PolicyError(`${billedModelReason(billed)} It is blocked to guarantee $0 spend.`);
  }

  throw new PolicyError(
    `Model '${modelKey}' is not in the gc-free-router $0-only allowlist. Paid or unverified models are strictly blocked to guarantee $0 spend.`,
    "PAID_MODEL_BLOCKED",
    403
  );
}
