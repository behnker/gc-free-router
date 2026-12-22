// src/role-choices.mjs — The operator's choice of a free model for a crew role.
// A choice only moves one model to the front of the free ring. Every check the router makes still applies:
// privacy, quality gate, cooldowns, context size and $0. When the model cannot answer, the usual order follows.
import fs from "node:fs";
import path from "node:path";
import { PROVIDERS, isInGeneralRing, listAllAllowlistedModels } from "./catalog.mjs";
import { CREW, crewRole, roleOfAgent } from "./crew.mjs";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";
import { isModelEligibleForTolerance } from "./recommender.mjs";

export const DEFAULT_ROLE_CHOICES_FILE =
  process.env.GC_FREEROUTER_ROLE_CHOICES_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-role-models.json");

function badRequest(message, code) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = code;
  return err;
}

export function findFreeModel(compositeId) {
  const hit = listAllAllowlistedModels().find((m) => m.compositeId === compositeId);
  return hit && hit.inputCostUsd === 0 && hit.outputCostUsd === 0 && isInGeneralRing(hit.providerId, hit.id) ? hit : null;
}

export class RoleChoiceStore {
  constructor(filePath = DEFAULT_ROLE_CHOICES_FILE) {
    this.filePath = filePath;
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      const roles = parsed && typeof parsed.roles === "object" && parsed.roles ? parsed.roles : {};
      return { schema: 1, roles };
    } catch {
      return { schema: 1, roles: {} };
    }
  }

  _save(data) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  // Only known roles and models still in the $0 rings count.
  list() {
    const { roles } = this._load();
    const out = {};
    for (const { id } of CREW) {
      const entry = Object.hasOwn(roles, id) ? roles[id] : null;
      if (entry && findFreeModel(entry.model)) out[id] = { model: entry.model, setAt: entry.setAt || null };
    }
    return out;
  }

  get(roleId) {
    return this.list()[roleId] || null;
  }

  set(roleId, compositeId, nowMs = Date.now()) {
    if (!crewRole(roleId)) {
      throw badRequest(`Unknown role '${roleId}'. Expected one of: ${CREW.map((r) => r.id).join(", ")}.`, "unknown_role");
    }
    if (typeof compositeId !== "string" || !findFreeModel(compositeId)) {
      throw badRequest(`${JSON.stringify(compositeId)} is not a free model that the router's rings use.`, "unknown_model");
    }
    const data = this._load();
    const before = this.get(roleId);
    data.roles[roleId] = { model: compositeId, setAt: new Date(nowMs).toISOString() };
    this._save(data);
    return { role: roleId, before: before ? before.model : null, after: compositeId };
  }

  clear(roleId) {
    if (!crewRole(roleId)) {
      throw badRequest(`Unknown role '${roleId}'.`, "unknown_role");
    }
    const data = this._load();
    const before = this.get(roleId);
    delete data.roles[roleId];
    this._save(data);
    return { role: roleId, before: before ? before.model : null, after: null };
  }
}

// Puts the role's chosen model first when it may be used for this request.
// Returns null when no choice applies, { candidate, skip } when the model is chosen but cannot be used now,
// or { candidate, ordered } with the new order. `ruleAgainst` names the project's rule against a model, or null.
export function applyRoleChoice({ store, agent, job, candidateList, effectivePrivacy, tolerance, precheck, fitsContext, ruleAgainst = () => null }) {
  const roleId = roleOfAgent(agent, job);
  const role = crewRole(roleId);
  const choice = role && store ? store.get(roleId) : null;
  if (!choice) return null;
  const slash = choice.model.indexOf("/");
  const provider = PROVIDERS[choice.model.slice(0, slash)];
  const model = provider && provider.models.find((m) => m.id === choice.model.slice(slash + 1));
  if (!model) return null;
  // The ring's own entry when it is there, so that a skip is written down only once.
  const candidate =
    candidateList.find((c) => c.provider === provider && c.model === model) || { provider, model, isPaid: false };
  const rule = ruleAgainst(candidate);
  let skip = null;
  if (rule) skip = `skipped(${rule})`;
  else if (effectivePrivacy === "private" && provider.privacyTier !== "private-safe") skip = "skipped(training-provider)";
  else if (!isModelEligibleForTolerance(model, tolerance)) skip = `skipped(downtier-${model.tierClass || "standard"}-below-${tolerance})`;
  else if (!fitsContext(candidate)) skip = "skipped(over-context-limit)";
  else skip = precheck(candidate);
  if (skip) return { role, candidate, skip };
  return {
    role,
    candidate,
    skip: null,
    ordered: [candidate, ...candidateList.filter((c) => !(c.provider === provider && c.model === model))],
  };
}
