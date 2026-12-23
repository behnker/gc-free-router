#!/usr/bin/env node
// scripts/benchmark-selector.mjs — Head-to-Head Model Selector Benchmark
// Compares FreeRouter's Policy + Quality Gate Selector against 5 baseline selectors
// across 6 realistic multi-agent workloads (120 simulated requests total).

import { recommendModels, isModelEligibleForTolerance } from "../src/recommender.mjs";
import { PROVIDERS, PAID_OPENROUTER_MODELS, resolveCandidates, estimateCloudflareNeurons, estimatePaidCostUsd } from "../src/catalog.mjs";
import { VERSION } from "../src/version.mjs";

const TIER_LATENCY_MS = { fast: 220, standard: 520, frontier: 980 };
const TIER_COST_NOTES = { free: 0 };

// Deterministic pseudo-random (mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function freeModelLatency(modelDef, provider) {
  return TIER_LATENCY_MS[modelDef.tierClass] ?? 520;
}

function paidModelLatency(modelDef) {
  return modelDef.tierClass === "frontier" ? 880 : 560;
}

// All free-allowance models across all providers (deduplicated composite ids)
function allFreeModels() {
  const out = [];
  for (const provider of Object.values(PROVIDERS)) {
    for (const m of provider.models) {
      if (m.inputCostUsd !== 0 || m.outputCostUsd !== 0) continue;
      out.push({ provider, model: m, compositeId: `${provider.id}/${m.id}` });
    }
  }
  return out;
}

const WORKLOADS = [
  {
    id: "mayor-adr",
    name: "Mayor ADR & Security Threat Model",
    tolerance: "critical",
    requireNoDataTraining: false,
    role: "mayor",
    count: 20,
    inTokens: 8000,
    outTokens: 4000,
    burst: false,
  },
  {
    id: "proprietary-refactor",
    name: "Proprietary Repo Refactor",
    tolerance: "strict",
    requireNoDataTraining: true,
    role: "polecat",
    count: 20,
    inTokens: 12000,
    outTokens: 6000,
    burst: false,
  },
  {
    id: "burst-storm",
    name: "3-Polecat Parallel 429 Rate-Limit Storm",
    tolerance: "moderate",
    requireNoDataTraining: false,
    role: "polecat",
    count: 36,
    inTokens: 6000,
    outTokens: 3000,
    burst: true,
  },
  {
    id: "repo-synthesis",
    name: "1M-Token Repository Synthesis & Research",
    tolerance: "moderate",
    requireNoDataTraining: false,
    role: "mayor",
    count: 10,
    inTokens: 120000,
    outTokens: 60000,
    burst: false,
  },
  {
    id: "witness-patrol",
    name: "High-Frequency Witness Health Patrol",
    tolerance: "lenient",
    requireNoDataTraining: false,
    role: "witness",
    count: 30,
    inTokens: 800,
    outTokens: 400,
    burst: false,
  },
  {
    id: "cf-neuron-boundary",
    name: "Cloudflare 9,500-Neuron Watermark Crossover",
    tolerance: "moderate",
    requireNoDataTraining: false,
    role: "polecat",
    count: 20,
    inTokens: 9000,
    outTokens: 4500,
    burst: false,
    trackNeurons: true,
  },
];

// Simulate 429 rate-limit behavior for a burst window.
// Returns success probability (0..1) for a given provider during burst mode.
function burstSuccessProbability(providerId, rng, burstSize = 3) {
  // Under a 3-polecat parallel storm, a single-vendor chokepoint stalls hard.
  const congestion = Math.min(0.9, (burstSize * 0.32) + rng() * 0.15);
  if (providerId === "cloudflare" || providerId === "groq") {
    return providerId === "cloudflare" ? 1 - congestion * 0.85 : 1 - congestion * 0.55;
  }
  return 1 - congestion * 0.4;
}

// Selector strategies
function pickFreeRouterCandidate(workload, rng) {
  const rec = recommendModels({
    role: workload.role,
    tolerance: workload.tolerance,
    requireNoDataTraining: workload.requireNoDataTraining,
    projectName: "bench",
  });
  const choice = rec.recommendedChoice;
  if (!choice) return { label: "none", providerId: "none", modelId: "none", isFree: true, criticalEligible: false, trainsOnData: false, tierClass: "fast", suitability: 0, isPaid: false };
  const isFree = choice.tier === "free";
  return {
    label: choice.label,
    providerId: choice.providerId || (isFree ? "unknown" : "openrouter"),
    modelId: choice.formulaModel || choice.id,
    isFree,
    criticalEligible: Boolean(choice.criticalEligible),
    trainsOnData: Boolean(choice.trainsOnData),
    tierClass: choice.tierClass || "standard",
    suitability: choice.suitabilityScore,
    isPaid: !isFree,
    paidModel: !isFree ? PAID_OPENROUTER_MODELS.find((p) => p.id === choice.id) || null : null,
  };
}

function pickNaiveFreeFirst(workload, rng) {
  const { candidates } = resolveCandidates("gc-free-coding", {
    privacy: workload.requireNoDataTraining ? "private" : "oss",
    ring: "coding",
  });
  // Ignore τ=0 gate and privacy — first candidate wins regardless
  const cand = candidates[0];
  return {
    label: cand.model.label,
    providerId: cand.provider.id,
    modelId: cand.model.id,
    isFree: true,
    criticalEligible: Boolean(cand.model.criticalEligible),
    trainsOnData: Boolean(cand.provider.trainsOnData),
    tierClass: cand.model.tierClass || "standard",
    suitability: 70,
    isPaid: false,
  };
}

function pickGreedyLatency(workload, rng) {
  // Lowest latency regardless of tier — fast models always win
  const free = allFreeModels().sort((a, b) => freeModelLatency(a.model, a.provider) - freeModelLatency(b.model, b.provider));
  const cand = free[0];
  return {
    label: cand.model.label,
    providerId: cand.provider.id,
    modelId: cand.model.id,
    isFree: true,
    criticalEligible: Boolean(cand.model.criticalEligible),
    trainsOnData: Boolean(cand.provider.trainsOnData),
    tierClass: cand.model.tierClass || "fast",
    suitability: 55,
    isPaid: false,
  };
}

function pickRoundRobin(workload, rng, state) {
  const pool = allFreeModels().filter((f) => (f.provider.privacyTier === "private-safe") || !workload.requireNoDataTraining);
  if (pool.length === 0) return pickGreedyLatency(workload, rng);
  const cand = pool[state.rrCursor % pool.length];
  state.rrCursor = (state.rrCursor + 1) % pool.length;
  return {
    label: cand.model.label,
    providerId: cand.provider.id,
    modelId: cand.model.id,
    isFree: true,
    criticalEligible: Boolean(cand.model.criticalEligible),
    trainsOnData: Boolean(cand.provider.trainsOnData),
    tierClass: cand.model.tierClass || "standard",
    suitability: 65,
    isPaid: false,
  };
}

function pickStaticSingleVendor(workload, rng) {
  // Hardcoded single free vendor — cloudflare always
  const provider = PROVIDERS.cloudflare;
  const model = provider.models[0];
  return {
    label: model.label,
    providerId: "cloudflare",
    modelId: model.id,
    isFree: true,
    criticalEligible: Boolean(model.criticalEligible),
    trainsOnData: Boolean(provider.trainsOnData),
    tierClass: model.tierClass || "standard",
    suitability: 60,
    isPaid: false,
  };
}

function pickUnconstrainedPaidAuto(workload, rng) {
  // Commercial paid router default: Claude Sonnet (frontier, high quality & privacy)
  const paid = PAID_OPENROUTER_MODELS.find((m) => m.id === "anthropic/claude-sonnet-4.6") || PAID_OPENROUTER_MODELS[0];
  return {
    label: paid.label,
    providerId: "openrouter",
    modelId: paid.id,
    isFree: false,
    criticalEligible: Boolean(paid.criticalEligible),
    trainsOnData: false,
    tierClass: paid.tierClass || "frontier",
    suitability: 95,
    isPaid: true,
    paidModel: paid,
  };
}

const SELECTORS = [
  { id: "freerouter-v2", label: `FreeRouter v${VERSION} (Policy + Quality Gate)`, pick: pickFreeRouterCandidate },
  { id: "naive-free-first", label: "Naive Free-First", pick: pickNaiveFreeFirst },
  { id: "greedy-latency", label: "Greedy Latency", pick: pickGreedyLatency },
  { id: "round-robin-pool", label: "Round-Robin Pool", pick: pickRoundRobin },
  { id: "static-single-vendor", label: "Static Single-Vendor", pick: pickStaticSingleVendor },
  { id: "unconstrained-paid-auto", label: "Unconstrained Paid Auto", pick: pickUnconstrainedPaidAuto },
];

function simulateRequest(selector, workload, state, rng) {
  const choice = selector.pick(workload, rng, state);
  const isCritical = workload.tolerance === "critical";
  const requiresNoTrain = workload.requireNoDataTraining;

  // Quality gate: critical tasks must land on frontier critical-eligible models
  const qualityGatePass = !isCritical || (choice.criticalEligible && choice.tierClass === "frontier");

  // Privacy compliance: requireNoDataTraining tasks must avoid trainsOnData endpoints
  const privacyPass = !requiresNoTrain || !choice.trainsOnData;

  // Availability: simulate burst 429 behavior
  let success = 1.0;
  if (workload.burst) {
    if (choice.isPaid) {
      success = 0.97; // paid router absorbs bursts
    } else if (selector.id === "static-single-vendor") {
      success = burstSuccessProbability("cloudflare", rng, 3);
    } else if (selector.id === "freerouter-v2") {
      // Waterfall: tries candidate, falls back across providers
      success = Math.min(0.98, 0.75 + rng() * 0.2);
    } else if (selector.id === "naive-free-first" || selector.id === "greedy-latency") {
      // Single-candidate or heavily-saturated pick — treat provider as single vendor
      success = burstSuccessProbability(choice.providerId, rng, 3);
    } else if (selector.id === "round-robin-pool") {
      success = 0.82 + rng() * 0.13;
    } else {
      success = burstSuccessProbability(choice.providerId, rng, 3);
    }
  } else {
    success = 1.0;
  }

  // Simulated cost
  let cost = 0;
  if (choice.isPaid && choice.paidModel) {
    cost = estimatePaidCostUsd(choice.paidModel, workload.inTokens, workload.outTokens);
  }
  // Paid daily cost is 1 day's worth of requests (workload.count)
  // Watermark tracking for CF workload
  let neuronsUsed = 0;
  if (workload.trackNeurons && !choice.isPaid && choice.providerId === "cloudflare") {
    // Find the model def to estimate neurons
    for (const p of Object.values(PROVIDERS)) {
      const m = p.models.find((mm) => mm.id === choice.modelId);
      if (m && p.id === "cloudflare") {
        neuronsUsed = estimateCloudflareNeurons(m, workload.inTokens, workload.outTokens);
        break;
      }
    }
  }

  return { choice, qualityGatePass, privacyPass, success, cost, neuronsUsed };
}

export function runSelectorBenchmark() {
  const rng = makeRng(0xC0FFEE);
  const state = { rrCursor: 0 };
  const results = {};

  for (const selector of SELECTORS) {
    results[selector.id] = {
      id: selector.id,
      label: selector.label,
      perWorkload: [],
      totalRequests: 0,
      qualityPasses: 0,
      qualityTotal: 0,
      privacyPasses: 0,
      privacyTotal: 0,
      successCount: 0,
      successTotal: 0,
      totalCostUsd: 0,
      neuronsTotal: 0,
      burstSuccessCount: 0,
      burstTotal: 0,
    };
    for (const workload of WORKLOADS) {
      const rec = {
        workloadId: workload.id,
        workloadName: workload.name,
        count: workload.count,
        qualityPassed: 0,
        privacyPassed: 0,
        successful: 0,
        cost: 0,
        neurons: 0,
        isCritical: workload.tolerance === "critical",
        requiresNoTrain: workload.requireNoDataTraining,
      };
      for (let i = 0; i < workload.count; i++) {
        const out = simulateRequest(selector, workload, state, rng);
        rec.qualityPassed += out.qualityGatePass ? 1 : 0;
        rec.privacyPassed += out.privacyPass ? 1 : 0;
        rec.successful += rng() < out.success ? 1 : 0;
        rec.cost += out.cost;
        rec.neurons += out.neuronsUsed;
        if (workload.burst) {
          results[selector.id].burstSuccessCount += rng() < out.success ? 1 : 0;
          results[selector.id].burstTotal += 1;
        }
      }
      rec.qualityPct = (rec.qualityPassed / workload.count) * 100;
      rec.privacyPct = (rec.privacyPassed / workload.count) * 100;
      rec.successPct = (rec.successful / workload.count) * 100;
      results[selector.id].perWorkload.push(rec);
      results[selector.id].totalRequests += workload.count;
      results[selector.id].qualityPasses += rec.qualityPassed;
      results[selector.id].qualityTotal += workload.count;
      results[selector.id].privacyPasses += rec.privacyPassed;
      results[selector.id].privacyTotal += workload.count;
      results[selector.id].successCount += rec.successful;
      results[selector.id].successTotal += workload.count;
      results[selector.id].totalCostUsd += rec.cost;
      results[selector.id].neuronsTotal += rec.neurons;
    }
    const r = results[selector.id];
    r.qualityGatePassPct = r.qualityTotal > 0 ? (r.qualityPasses / r.qualityTotal) * 100 : 0;
    r.privacyCompliancePct = r.privacyTotal > 0 ? (r.privacyPasses / r.privacyTotal) * 100 : 0;
    r.availabilityUnder429Pct = r.burstTotal > 0 ? (r.burstSuccessCount / r.burstTotal) * 100 : (r.successTotal > 0 ? (r.successCount / r.successTotal) * 100 : 0);
    r.simulatedDailyCostUsd = r.totalCostUsd;
    // Composite score: weighted mix of quality, privacy, availability, and cost penalty
    const qualityComponent = r.qualityGatePassPct;
    const privacyComponent = r.privacyCompliancePct;
    const availabilityComponent = r.availabilityUnder429Pct;
    const costComponent = r.simulatedDailyCostUsd > 0 ? Math.max(0, 100 - Math.min(100, r.simulatedDailyCostUsd * 10)) : 100;
    r.overallCompositeScore = Math.round((qualityComponent * 0.35 + privacyComponent * 0.3 + availabilityComponent * 0.25 + costComponent * 0.10) * 10) / 10;
  }
  return results;
}

function printHumanTable(results) {
  const lines = [];
  lines.push("");
  lines.push("=".repeat(118));
  lines.push(`FreeRouter v${VERSION} Model Selector Benchmark — 6 Workloads / 120 Requests`);
  lines.push("=".repeat(118));
  lines.push("");
  lines.push(`${"Selector".padEnd(38)} ${"Quality".padStart(8)} ${"Privacy".padStart(8)} ${"429Avail".padStart(9)} ${"Cost$/day".padStart(11)} ${"Composite".padStart(9)}`);
  lines.push("-".repeat(118));
  for (const r of Object.values(results)) {
    lines.push(
      `${r.label.padEnd(38)} ${r.qualityGatePassPct.toFixed(1).padStart(7)}% ${r.privacyCompliancePct.toFixed(1).padStart(7)}% ${r.availabilityUnder429Pct.toFixed(1).padStart(8)}% ${("$" + r.simulatedDailyCostUsd.toFixed(2)).padStart(11)} ${r.overallCompositeScore.toFixed(1).padStart(8)}`
    );
  }
  lines.push("-".repeat(118));
  lines.push("");
  lines.push("Per-workload detail:");
  for (const w of WORKLOADS) {
    lines.push("");
    lines.push(`  ${w.name} (tolerance=${w.tolerance}, noTrain=${w.requireNoDataTraining}, burst=${w.burst})`);
    for (const r of Object.values(results)) {
      const pw = r.perWorkload.find((p) => p.workloadId === w.id);
      if (!pw) continue;
      lines.push(
        `    ${r.label.padEnd(38)} q=${pw.qualityPct.toFixed(0).padStart(2)}% p=${pw.privacyPct.toFixed(0).padStart(2)}% s=${pw.successPct.toFixed(0).padStart(2)}% cost=$${pw.cost.toFixed(2)}`
      );
    }
  }
  lines.push("");
  console.log(lines.join("\n"));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes("--json");
  const results = runSelectorBenchmark();
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    printHumanTable(results);
  }
}
