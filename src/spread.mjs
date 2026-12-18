// src/spread.mjs — Tier-floored, weighted least-used spread with sticky sessions
// Pure, in-memory, no persistence (resets on restart).

export const TIER_RANK = { fast: 0, standard: 1, frontier: 2 };

export function isSpreadEnabled(env = {}) {
  const v = env.GC_ROUTER_SPREAD;
  if (v === "0" || v === "false") return false;
  return true;
}

export class SpreadState {
  constructor() {
    this.recent = new Map(); // providerId -> number[] timestamps (last 60 min)
    this.pins = new Map(); // key -> { providerId, modelId, firstMs, lastMs }
  }

  noteServed(providerId, key, modelId, nowMs = Date.now()) {
    const arr = this.recent.get(providerId) || [];
    arr.push(nowMs);
    // prune entries older than 60 min
    const cutoff = nowMs - 60 * 60 * 1000;
    const pruned = arr.filter((t) => t >= cutoff);
    this.recent.set(providerId, pruned);
    if (key) {
      const existing = this.pins.get(key);
      if (existing && existing.providerId === providerId && existing.modelId === modelId) {
        existing.lastMs = nowMs;
      } else {
        this.pins.set(key, { providerId, modelId, firstMs: nowMs, lastMs: nowMs });
      }
    }
  }

  score(providerId, weight = 1, nowMs = Date.now()) {
    const cutoff = nowMs - 60 * 60 * 1000;
    const arr = (this.recent.get(providerId) || []).filter((t) => t >= cutoff);
    const w = Math.max(0.0001, Number(weight) || 1);
    return arr.length / w;
  }

  getPin(key, nowMs = Date.now()) {
    const pin = this.pins.get(key);
    if (!pin) return null;
    if (nowMs - pin.lastMs > 15 * 60 * 1000) return null;
    if (nowMs - pin.firstMs > 60 * 60 * 1000) return null;
    return pin;
  }
}

export function orderForSpread({
  eligible,
  allowTraining,
  sameTierOnly,
  state,
  key,
  nowMs = Date.now(),
  headroomOk,
}) {
  if (!eligible || eligible.length === 0) {
    return { ordered: eligible || [], selection: { mode: "waterfall", baseline: null, chosen: null, floorTier: null, peers: [], reason: "no eligible candidates", excluded: [] } };
  }
  const baseline = eligible[0];
  const baselineTier = baseline ? (TIER_RANK[baseline.model.tierClass || "standard"] ?? 1) : 1;

  // one model per provider in ring order
  const seenProviders = new Set();
  const peers = [];
  const excluded = [];
  for (const c of eligible) {
    if (seenProviders.has(c.provider.id)) continue;
    const tier = TIER_RANK[c.model.tierClass || "standard"] ?? 1;
    const passesTier = sameTierOnly ? tier === baselineTier : tier >= baselineTier;
    if (!passesTier) {
      excluded.push({ composite: `${c.provider.id}/${c.model.id}`, reason: `skipped(downtier-${c.model.tierClass || "standard"}-below-${baseline.model.tierClass || "standard"})` });
      continue;
    }
    if (!allowTraining && c.provider.trainsOnData) {
      excluded.push({ composite: `${c.provider.id}/${c.model.id}`, reason: "skipped(training-provider)" });
      continue;
    }
    if (headroomOk && !headroomOk(c)) {
      excluded.push({ composite: `${c.provider.id}/${c.model.id}`, reason: "skipped(headroom)" });
      continue;
    }
    seenProviders.add(c.provider.id);
    peers.push(c);
  }

  if (peers.length === 0) {
    return {
      ordered: eligible,
      selection: { mode: "waterfall", baseline: `${baseline.provider.id}/${baseline.model.id}`, chosen: `${baseline.provider.id}/${baseline.model.id}`, floorTier: baseline.model.tierClass || "standard", peers: [], reason: "no peers qualify", excluded },
    };
  }

  let chosen = null;
  let mode = null;
  const pin = key ? state.getPin(key, nowMs) : null;
  if (pin) {
    const pinnedPeer = peers.find((p) => p.provider.id === pin.providerId && p.model.id === pin.modelId);
    if (pinnedPeer) {
      chosen = pinnedPeer;
      mode = "sticky";
    }
  }
  if (!chosen) {
    let bestScore = Infinity;
    let bestIdx = -1;
    for (let i = 0; i < peers.length; i += 1) {
      const p = peers[i];
      const weight = p.provider.spreadWeight ?? 1;
      const s = state.score(p.provider.id, weight, nowMs);
      if (s < bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    chosen = peers[bestIdx];
    mode = chosen === baseline ? "waterfall" : "spread";
  }

  const chosenComposite = `${chosen.provider.id}/${chosen.model.id}`;
  const baselineComposite = `${baseline.provider.id}/${baseline.model.id}`;
  const ordered = [chosen, ...peers.filter((c) => !(c.provider.id === chosen.provider.id && c.model.id === chosen.model.id))];
  const peerScores = peers.map((p) => ({
    p: p.provider.id,
    score: Number(state.score(p.provider.id, p.provider.spreadWeight ?? 1, nowMs).toFixed(2)),
  }));
  const reason = mode === "sticky"
    ? `sticky pin from ${baselineComposite}`
    : mode === "spread"
      ? `least used of ${peers.length} no-train peers >= ${baseline.model.tierClass || "standard"}`
      : `waterfall pick retained`;

  return {
    ordered,
    selection: {
      mode,
      baseline: baselineComposite,
      chosen: chosenComposite,
      floorTier: baseline.model.tierClass || "standard",
      peers: peerScores,
      reason,
      excluded,
    },
  };
}
