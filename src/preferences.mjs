// src/preferences.mjs — Which models a project or one request wants first, never, or not below a level (gfr-sp9)
//
// Preferences only order and narrow what the router may use anyway. Privacy, the $0 rule, cooldowns, allowance and
// request size are checked as before, and win. No preferences: nothing changes.
import { PAID_OPENROUTER_MODELS, PROVIDERS, PolicyError, isCompoundModelId, isInGeneralRing, syncCustomModelsIntoCatalog } from "./catalog.mjs";
import { classifyStep, parseTrailStep } from "./insights.mjs";
import { TIER_RANK } from "./spread.mjs";

export const MIN_TIERS = Object.keys(TIER_RANK); // fast, standard, frontier
const LEVEL_TEXT = { fast: "any level", standard: "no small models", frontier: "top models only" };
const FIELDS = ["prefer", "avoid", "minTier", "strict"];
const MAX_MODELS = 50;

const invalid = (message) => new PolicyError(message, "PREFERENCE_INVALID", 400);
const idOf = ({ provider, model }) => `${provider.id}/${model.id}`;
const shortName = (id) => String(id).split("/").pop();
const listOf = (parts) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
const levelOf = (model) => TIER_RANK[model.tierClass || "standard"] ?? TIER_RANK.standard;

// The catalogue's model for "provider/model" (or an alias), free or paid; null when there is none.
function findModel(compositeId) {
  const slash = compositeId.indexOf("/");
  const providerId = compositeId.slice(0, Math.max(0, slash));
  const modelId = compositeId.slice(slash + 1);
  if (!Object.hasOwn(PROVIDERS, providerId)) return null;
  const provider = PROVIDERS[providerId];
  const model = provider.models.find((m) => m.id === modelId || m.aliases?.includes(modelId));
  if (model) return model.inputCostUsd === 0 && model.outputCostUsd === 0 ? { provider, model, isPaid: false } : null;
  const paid = providerId === "openrouter" ? PAID_OPENROUTER_MODELS.find((m) => m.id === modelId) : null;
  return paid ? { provider, model: paid, isPaid: true } : null;
}

// With a paid cap set, every OpenRouter model can be asked for by name, so every one can be avoided.
const isOtherPaidModel = (id) => /^openrouter\/[^/\s]+\/[^/\s]+$/.test(id) && !id.endsWith(":free") && !isCompoundModelId(id);

// OpenRouter serves a paid model also as "model:nitro" and the like, and takes any case.
function avoidKey(id) {
  const key = id.toLowerCase();
  return key.startsWith("openrouter/") && !key.endsWith(":free") ? key.replace(/:[^/:]*$/, "") : key;
}

function parseModels(raw, name, { avoid = false } = {}) {
  const list = typeof raw === "string" ? raw.split(",") : raw;
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) {
    throw invalid(`${name} must be a list of models, each written as provider/model.`);
  }
  const ids = list.map((x) => x.trim()).filter(Boolean);
  if (ids.length === 1 && ids[0].toLowerCase() === "none") return [];
  if (ids.length > MAX_MODELS) throw invalid(`${name} takes at most ${MAX_MODELS} models.`);
  syncCustomModelsIntoCatalog();
  const known = ids.map((id) => {
    const hit = findModel(id);
    const usable = hit && (avoid || hit.isPaid || isInGeneralRing(hit.provider.id, hit.model.id));
    if (usable) return idOf(hit);
    if (avoid && isOtherPaidModel(id)) return id;
    throw invalid(`${name}: ${JSON.stringify(id.slice(0, 120))} is not a model the router can use here. Write provider/model, as 'gc freerouter models' lists them.`);
  });
  return [...new Set(known)];
}

function parseMinTier(raw, name) {
  if (raw === null || raw === "" || raw === "none") return null;
  const tier = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!MIN_TIERS.includes(tier)) throw invalid(`${name} must be one of: ${MIN_TIERS.join(", ")}, none.`);
  return tier;
}

// What a policies file holds, also when somebody edited it by hand.
export function storedPreferences(raw) {
  const ids = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : []);
  return {
    prefer: ids(raw?.prefer),
    avoid: ids(raw?.avoid),
    minTier: MIN_TIERS.includes(raw?.minTier) ? raw.minTier : null,
    strict: raw?.strict === true,
  };
}

export const hasPreferences = (p) => p.prefer.length > 0 || p.avoid.length > 0 || Boolean(p.minTier) || p.strict;

// Why this model may not be used at all under these preferences, or null.
export function ruleAgainst(prefs, { provider, model }) {
  if (!prefs) return null;
  const key = avoidKey(`${provider.id}/${model.id}`);
  if (prefs.avoid.some((id) => avoidKey(id) === key)) return "preference-avoid";
  // Nobody checked the level of a paid model from outside the catalogue; only "fast", which is any level, takes it.
  const level = model.levelUnknown ? TIER_RANK.fast : levelOf(model);
  if (prefs.minTier && level < TIER_RANK[prefs.minTier]) return `preference-min-level-${prefs.minTier}`;
  return null;
}

// What contradicts itself or a rule that always wins. `who` is "project" or "request".
export function preferenceProblems(prefs, { isPrivate, allowPaid, who }) {
  const problems = [];
  for (const id of prefs.prefer) {
    const hit = findModel(id);
    if (!hit) continue; // it left the catalogue: skipped, and said so, when a request comes
    const rule = ruleAgainst(prefs, hit);
    if (rule === "preference-avoid") problems.push(invalid(`'${id}' cannot be both preferred and avoided.`));
    else if (rule) problems.push(invalid(`'${id}' is below the minimum level '${prefs.minTier}', so it cannot be preferred.`));
    if (hit.isPaid && !allowPaid) {
      problems.push(new PolicyError(`'${id}' is a paid model. A preference never unlocks paid models: only a project with the mode paid-api-only can prefer one.`, "PREFERENCE_NEEDS_PAID", 403));
    } else if (!hit.isPaid && allowPaid) {
      problems.push(invalid(`'${id}' is a free model, but this ${who} uses paid models only.`));
    } else if (!hit.isPaid && isPrivate && hit.provider.privacyTier !== "private-safe") {
      problems.push(new PolicyError(`'${id}' may train on your data, and this ${who} is private. The privacy rule wins over preferences: prefer a model that does not train on data.`, "PREFERENCE_AGAINST_PRIVACY", 403));
    }
  }
  if (prefs.strict && prefs.prefer.length === 0) problems.push(invalid("Strict needs at least one preferred model: without one there is nothing to stop at."));
  return problems;
}

// The stored preferences after a change. Only what `patch` names changes. Throws, and so saves nothing, on a problem.
export function changePreferences(stored, patch, context) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw invalid("preferences must be an object.");
  const unknown = Object.keys(patch).filter((k) => !FIELDS.includes(k));
  if (unknown.length > 0) throw invalid(`Unknown preference '${unknown[0].slice(0, 60)}'. Expected: ${FIELDS.join(", ")}.`);
  const next = storedPreferences(stored);
  if (patch.prefer !== undefined) next.prefer = parseModels(patch.prefer, "prefer");
  if (patch.avoid !== undefined) next.avoid = parseModels(patch.avoid, "avoid", { avoid: true });
  if (patch.minTier !== undefined) next.minTier = parseMinTier(patch.minTier, "minTier");
  if (patch.strict !== undefined) {
    if (typeof patch.strict !== "boolean") throw invalid("strict must be true or false.");
    next.strict = patch.strict;
  }
  const [problem] = preferenceProblems(next, { ...context, who: "project" });
  if (problem) throw problem;
  return next;
}

// The preferences of one request: the project's, changed by the request's headers. Headers may replace what is
// preferred and whether to stop; they can add to Avoid and raise the minimum level, never loosen them.
// A request that names one model gets that model or none, so Prefer and strict say nothing about it.
// Null when there are none.
export function preferencesForRequest(stored, headers, { isPrivate, allowPaid, isVirtual }) {
  const header = (name) => (typeof headers[name] === "string" && headers[name].trim() ? headers[name].trim() : null);
  const prefs = storedPreferences(stored);
  const prefer = header("x-gc-prefer");
  const avoid = header("x-gc-avoid");
  const minTier = header("x-gc-min-tier");
  const strict = header("x-gc-strict");
  if (prefer) prefs.prefer = parseModels(prefer, "x-gc-prefer");
  if (avoid) prefs.avoid = [...new Set([...prefs.avoid, ...parseModels(avoid, "x-gc-avoid", { avoid: true })])];
  if (minTier) {
    const asked = parseMinTier(minTier, "x-gc-min-tier");
    if (asked && !(TIER_RANK[prefs.minTier] >= TIER_RANK[asked])) prefs.minTier = asked;
  }
  if (strict && !/^(true|false|1|0)$/i.test(strict)) throw invalid("x-gc-strict must be true or false.");
  prefs.strict = strict ? /^(true|1)$/i.test(strict) : prefs.strict && prefs.prefer.length > 0;
  if (!isVirtual) {
    prefs.prefer = [];
    prefs.strict = false;
  } else if (prefer || strict) {
    // The project's own list may name a model this one request cannot use: that one is skipped, not refused.
    const asked = prefer ? prefs : { ...prefs, prefer: [], strict: prefs.strict && prefs.prefer.length === 0 };
    const [problem] = preferenceProblems(asked, { isPrivate, allowPaid, who: "request" });
    if (problem) throw problem;
  }
  return hasPreferences(prefs) ? prefs : null;
}

// A model asked for by name has no fallback, so a rule against it refuses the request.
export function refuseNamedModel(prefs, candidate, project) {
  const rule = ruleAgainst(prefs, candidate);
  if (!rule) return;
  const why =
    rule === "preference-avoid"
      ? "is on the list of models that must never be used"
      : candidate.model.levelUnknown
        ? `is not in the router's catalogue, so it is not known whether it reaches the minimum level '${prefs.minTier}'`
        : `is below the minimum level '${prefs.minTier}'`;
  throw new PolicyError(`'${idOf(candidate)}' ${why} for project '${project}'. Ask for another model or a gc-free-* ring.`, "MODEL_AGAINST_PREFERENCES", 403);
}

// A paid request goes to OpenRouter as it is, and there these let OpenRouter answer with a model nobody checked.
export function refuseOpenModelChoice(prefs, modelId, body) {
  if (prefs.avoid.length === 0 && !prefs.minTier && !prefs.strict) return;
  const field = ["models", "preset"].find((f) => body[f] !== undefined);
  if (!field && !modelId.startsWith("openrouter/") && !isCompoundModelId(modelId)) return;
  throw new PolicyError(
    `${field ? `The field '${field}'` : `'openrouter/${modelId}'`} lets OpenRouter choose the model, so the model preferences (never use, minimum level, strict) could not be kept. ${field ? "Leave it out" : "Name one model"}.`,
    "MODEL_AGAINST_PREFERENCES",
    403
  );
}

// Puts the preferred models that can answer now in front, in the order given. `skips` says why the others wait.
// With strict, only those are left in the list. `wholeCatalogue`: also preferred models from outside the ring count.
// `isSilent`: the provider let requests run out of time a moment ago, and others can answer. Its models keep their
// place behind the others, so that not every request waits for them again (gfr-4y7).
export function orderByPreference({ prefs, candidateList, wholeCatalogue, isPrivate, isStrongEnough, fitsContext, hasAllowance, isSilent, precheck }) {
  const first = [];
  const skips = [];
  for (const id of prefs.prefer) {
    const hit = findModel(id);
    const inRing = hit && candidateList.find((c) => c.provider === hit.provider && c.model === hit.model);
    const mayJoin = hit && !hit.isPaid && wholeCatalogue && isInGeneralRing(hit.provider.id, hit.model.id);
    const candidate = inRing || (mayJoin ? hit : null);
    const rule = hit && ruleAgainst(prefs, hit);
    if (!hit || rule || !candidate) {
      skips.push({ id, candidate: null, skip: `skipped(${!hit ? "preference-not-in-catalogue" : rule || "preference-not-in-ring"})` });
      continue;
    }
    if (isPrivate && !candidate.isPaid && candidate.provider.privacyTier !== "private-safe") {
      skips.push({ id, candidate: null, skip: "skipped(training-provider)" });
      continue;
    }
    const skip =
      precheck(candidate) ||
      (!isStrongEnough(candidate) ? `skipped(downtier-${candidate.model.tierClass || "standard"})` : null) ||
      (!fitsContext(candidate) ? "skipped(over-context-limit)" : null) ||
      (!hasAllowance(candidate) ? "skipped(headroom)" : null) ||
      (isSilent(candidate) ? "postponed(silent-a-moment-ago)" : null);
    if (skip) {
      skips.push({ id, candidate, skip });
    } else {
      first.push(candidate);
    }
  }
  const others = prefs.strict ? [] : candidateList.filter((c) => !first.some((f) => f.provider === c.provider && f.model === c.model));
  return { first, skips, ordered: [...first, ...others] };
}

const SKIPPED_BECAUSE = {
  "no-key": "has no key on this machine",
  training: "may train on your data and this request is private",
  retired: "is no longer offered by its provider",
  tools: "cannot continue a conversation with tool calls",
  "too-big": "cannot take a request this big",
  quota: "was out of allowance",
  weaker: "is below the quality this request asks for",
  busy: "was busy with other requests",
  "not-free": "needs a paid plan",
  charged: "is stopped because an answer cost money",
  "file-cost": "may charge for reading the attached file",
};
const FAILED_BECAUSE = {
  limited: "was out of allowance",
  refused: "refused the request",
  "out-of-service": "was taken out of service by its provider",
  "provider-error": "failed or gave no answer in time",
  "client-left": "had not answered when the client left",
};

// A step of the failover trail in plain words. `cooldownReason` is the ledger's, for a model that rests.
export function whyNot(reason, cooldownReason = "") {
  const { kind, group } = classifyStep(reason);
  if (kind === "tried") return FAILED_BECAUSE[group] || "turned the request down";
  if (group === "cooling") {
    const cause = classifyStep(cooldownReason).group;
    return ["limited", "out-of-service"].includes(cause) ? FAILED_BECAUSE[cause] : "was resting after an error";
  }
  if (/^postponed\(silent/.test(reason)) return "gave no answer in time a moment ago";
  if (/avoid/.test(reason)) return "must not be used";
  if (/min-level/.test(reason)) return "is below the minimum level";
  if (/not-in-ring/.test(reason)) return "does not belong to the pool that was asked for";
  if (/not-in-catalogue/.test(reason)) return "is no longer in the catalogue";
  return SKIPPED_BECAUSE[group] || "could not be used";
}

const rulesText = (prefs) =>
  [prefs.avoid.length > 0 ? `never ${listOf(prefs.avoid.map(shortName))}` : "", prefs.minTier ? LEVEL_TEXT[prefs.minTier] : ""].filter(Boolean).join(", ");

// What was asked for, what served it and why: for the audit entry, the response headers and the page.
// `skipWhy` holds the reasons that were known before the first try.
export function describePreference({ prefs, requestedModel, servedBy, failoverTrail, skipWhy }) {
  const steps = new Map(); // the last step of each model
  for (const step of failoverTrail) {
    const { providerId, modelId, reason } = parseTrailStep(step);
    if (classifyStep(reason).kind !== "note") steps.set(`${providerId}/${modelId}`, reason);
  }
  const at = prefs.prefer.indexOf(servedBy);
  const missed = (at < 0 ? prefs.prefer : prefs.prefer.slice(0, at))
    .map((id) => {
      const step = steps.get(id);
      const known = skipWhy.get(id);
      const why = step && !(known && classifyStep(step).kind === "skipped") ? whyNot(step) : known;
      return why ? { model: id, why } : null;
    })
    .filter(Boolean);
  const askedFor = prefs.prefer[0] || requestedModel;
  const because = listOf(missed.map((m) => `${shortName(m.model)} ${m.why}`));
  const rules = rulesText(prefs);
  let why;
  if (servedBy && servedBy === askedFor) why = `Asked for ${shortName(askedFor)}, and it answered.`;
  else if (servedBy && because) why = `Asked for ${shortName(askedFor)}, served by ${shortName(servedBy)}, because ${because}.`;
  else if (servedBy) why = `Asked for ${shortName(askedFor)}${rules ? ` (${rules})` : ""}, served by ${shortName(servedBy)}.`;
  else why = `Asked for ${shortName(askedFor)}${rules && !because ? ` (${rules})` : ""}, no answer${because ? `, because ${because}` : ""}.`;
  return { askedFor, servedBy: servedBy || null, why, missed, prefer: prefs.prefer, avoid: prefs.avoid, minTier: prefs.minTier, strict: prefs.strict };
}
