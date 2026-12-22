// src/spread.mjs — Tier-floored, weighted least-used spread with sticky sessions
// Pure, in-memory, no persistence (resets on restart).

export const TIER_RANK = { fast: 0, standard: 1, frontier: 2 };

export function isSpreadEnabled(env = {}) {
  const v = env.GC_ROUTER_SPREAD;
  if (v === "0" || v === "false") return false;
  return true;
}

// How long a provider that let requests run into the time limit goes last. One answer ends it.
export const SILENT_FOR_MS = 5 * 60 * 1000;

export class SpreadState {
  constructor() {
    this.silentUntil = new Map(); // providerId -> ms
    this.recent = new Map(); // providerId -> number[] timestamps (last 60 min)
    this.pins = new Map(); // key -> { providerId, modelId, firstMs, lastMs }
  }

  noteSilent(providerId, nowMs = Date.now()) {
    this.silentUntil.set(providerId, nowMs + SILENT_FOR_MS);
  }

  isSilent(providerId, nowMs = Date.now()) {
    return (this.silentUntil.get(providerId) || 0) > nowMs;
  }

  noteServed(providerId, key, modelId, nowMs = Date.now()) {
    this.silentUntil.delete(providerId);
    const arr = this.recent.get(providerId) || [];
    arr.push(nowMs);
    // prune entries older than 60 min
    const cutoff = nowMs - 60 * 60 * 1000;
    const pruned = arr.filter((t) => t >= cutoff);
    this.recent.set(providerId, pruned);
    // drop expired pins so they don't accumulate forever
    for (const [k, pin] of this.pins) {
      if (nowMs - pin.lastMs > 15 * 60 * 1000 || nowMs - pin.firstMs > 60 * 60 * 1000) {
        this.pins.delete(k);
      }
    }
    if (key) {
      const existing = this.pins.get(key);
      if (existing && existing.providerId === providerId && existing.modelId === modelId) {
        // Renew the pin: idle >15 min or age >60 min resets the window
        if (nowMs - existing.lastMs > 15 * 60 * 1000 || nowMs - existing.firstMs > 60 * 60 * 1000) {
          existing.firstMs = nowMs;
        }
        existing.lastMs = nowMs;
      } else {
        this.pins.set(key, { providerId, modelId, firstMs: nowMs, lastMs: nowMs });
      }
    }
  }

  score(providerId, weight = 1, nowMs = Date.now(), inflight = 0) {
    const cutoff = nowMs - 60 * 60 * 1000;
    const arr = (this.recent.get(providerId) || []).filter((t) => t >= cutoff);
    const w = Math.max(0.0001, Number(weight) || 1);
    return (arr.length + Math.max(0, inflight || 0)) / w;
  }

  getPin(key, nowMs = Date.now()) {
    const pin = this.pins.get(key);
    if (!pin) return null;
    if (nowMs - pin.lastMs > 15 * 60 * 1000 || nowMs - pin.firstMs > 60 * 60 * 1000) {
      this.pins.delete(key);
      return null;
    }
    return pin;
  }
}

// Picks who goes FIRST and orders everybody else behind it:
//   chosen -> ready no-train -> no-train short of headroom -> no-train over its catalogue context limit
//   -> no-train that failed a pre-check
//   -> training providers (present only where the ring and the privacy filter already allowed them).
// No candidate is ever removed. `skipped` holds the ones that failed a pre-check; the router checks
// each candidate again when its turn comes, so one whose cooldown has ended by then still gets tried.
export function orderForSpread({
  eligible,
  skipped = [],
  allowTraining,
  sameTierOnly,
  state,
  key,
  nowMs = Date.now(),
  headroomOk,
  fitsContext,
  floorTier = null,
  strict = false,
  inflight = {},
}) {
  const isTraining = (c) => !allowTraining && Boolean(c.provider.trainsOnData);
  const skippedNoTrain = skipped.filter((c) => !isTraining(c));
  const skippedTraining = skipped.filter(isTraining);
  if (!eligible || eligible.length === 0) {
    return { ordered: [...skippedNoTrain, ...skippedTraining], selection: { mode: "waterfall", baseline: null, chosen: null, floorTier: null, peers: [], reason: "no eligible candidates", excluded: [] } };
  }
  const baseline = eligible[0];
  const compositeOf = (c) => `${c.provider.id}/${c.model.id}`;
  const rankOf = (c) => TIER_RANK[c.model.tierClass || "standard"] ?? 1;

  const noTrain = eligible.filter((c) => !isTraining(c));
  const fitting = noTrain.filter((c) => !fitsContext || fitsContext(c));
  const ready = fitting.filter((c) => !headroomOk || headroomOk(c));
  const short = fitting.filter((c) => !ready.includes(c));
  // The catalogue limits are not measured, so a request above them is still tried, after everything that fits.
  const tooLong = noTrain.filter((c) => !fitting.includes(c));
  const training = eligible.filter(isTraining);

  let floorClass = floorTier || baseline.model.tierClass || "standard";
  // Strict work never goes to a "fast" model while a ready no-train model above that level exists.
  if (strict && floorClass === "fast" && ready.some((c) => rankOf(c) >= TIER_RANK.standard)) {
    floorClass = "standard";
  }
  const floorRank = TIER_RANK[floorClass] ?? 1;

  // one model per provider in ring order
  const seenProviders = new Set();
  const peers = [];
  const excluded = [];
  for (const c of eligible) {
    if (seenProviders.has(c.provider.id)) continue;
    const tier = rankOf(c);
    const passesTier = sameTierOnly ? tier === floorRank : tier >= floorRank;
    if (!passesTier) {
      excluded.push({ composite: compositeOf(c), reason: `skipped(downtier-${c.model.tierClass || "standard"}-below-${floorClass})` });
      continue;
    }
    if (training.includes(c)) {
      excluded.push({ composite: compositeOf(c), reason: "skipped(training-provider)" });
      continue;
    }
    if (tooLong.includes(c)) {
      excluded.push({ composite: compositeOf(c), reason: "skipped(over-context-limit)" });
      continue;
    }
    if (short.includes(c)) {
      excluded.push({ composite: compositeOf(c), reason: "skipped(headroom)" });
      continue;
    }
    seenProviders.add(c.provider.id);
    peers.push(c);
  }

  const scoreOf = (p) =>
    state.score(p.provider.id, p.provider.spreadWeight ?? 1, nowMs, inflight[p.provider.id] || 0);

  let chosen = null;
  let mode = null;
  const pin = key ? state.getPin(key, nowMs) : null;
  if (pin) {
    chosen = peers.find((p) => p.provider.id === pin.providerId && p.model.id === pin.modelId) || null;
    if (chosen) mode = "sticky";
  }
  if (!chosen) {
    for (const p of peers) {
      if (!chosen || scoreOf(p) < scoreOf(chosen)) chosen = p;
    }
    // No peer at the floor: the first candidate in fallback order goes first.
    if (!chosen) chosen = ready[0] || short[0] || tooLong[0] || training[0];
    mode = chosen === baseline ? "waterfall" : "spread";
  }

  const chosenComposite = compositeOf(chosen);
  const rest = [
    ...ready,
    ...short,
    ...tooLong,
    ...skippedNoTrain,
    ...training,
    ...skippedTraining,
  ].filter((c) => c !== chosen);
  const reason = mode === "sticky"
    ? `sticky pin to ${chosenComposite}`
    : peers.length === 0
      ? `no peers qualify`
      : mode === "spread"
        ? `least used of ${peers.length} no-train peers >= ${floorClass}`
        : `waterfall pick retained`;

  return {
    ordered: [chosen, ...rest],
    selection: {
      mode,
      baseline: compositeOf(baseline),
      chosen: chosenComposite,
      floorTier: floorClass,
      peers: peers.map((p) => ({ p: p.provider.id, score: Number(scoreOf(p).toFixed(2)) })),
      reason,
      excluded,
    },
  };
}
