// src/policies.mjs — Per-Project Tier & Data-Training Policy Registry
// Allows marking individual Gas City projects/rigs as:
//   - "optimum-mix"       (default: $0 free allowance + budgeted paid API when requested)
//   - "free-only"         (exclusively $0.00 free daily allowance models; paid API hard-blocked)
//   - "paid-api-only"     (exclusively paid commercial API models; free sandboxes skipped/blocked)
//   - "subscription-only" (exclusively flat-rate CLI subscriptions like agy/claude/codex; token proxy blocked)
// Plus orthogonal `requireNoDataTraining: true|false` per project!
// Plus `preferences`: models to try first, models never to use, a minimum level and strict (see preferences.mjs).
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";
import { changePreferences, hasPreferences, storedPreferences } from "./preferences.mjs";

export const DEFAULT_POLICIES_FILE =
  process.env.GC_FREEROUTER_POLICIES_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-policies.json");

export const VALID_PROJECT_MODES = [
  "optimum-mix",
  "free-only",
  "paid-api-only",
  "subscription-only",
];

// The name under which a project is stored: the same one, or else the same in any case. Undefined when there is none.
function storedName(projects, name) {
  if (Object.hasOwn(projects, name)) return name;
  const lower = name.toLowerCase();
  return Object.keys(projects).find((k) => k.toLowerCase() === lower);
}

export class ProjectPolicyStore {
  constructor(filePath = DEFAULT_POLICIES_FILE) {
    this.filePath = filePath;
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.projects === "object"
        ? parsed
        : { schema: 1, projects: {} };
    } catch {
      return { schema: 1, projects: {} };
    }
  }

  _save(data) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  listAll() {
    const data = this._load();
    return Object.values(data.projects).sort((a, b) =>
      a.project.localeCompare(b.project)
    );
  }

  getPolicy(projectName) {
    const key = String(projectName || "unassigned").trim();
    const data = this._load();
    const stored = storedName(data.projects, key);
    if (stored !== undefined && data.projects[stored]) return data.projects[stored];
    return {
      project: key,
      mode: "optimum-mix",
      requireNoDataTraining: false,
      preferredSubscription: "agy",
      notes: "Default city policy",
      isDefault: true,
    };
  }

  // Changes only what `patch` names; the rest of an existing policy stays as it is.
  setPolicy(projectName, patch = {}) {
    const asked = String(projectName || "").trim();
    if (!asked) {
      throw new Error("Project name is required");
    }
    const data = this._load();
    // getPolicy() finds a project in any case, so a second entry in other case would hide the first one's rules.
    const key = storedName(data.projects, asked) ?? asked;
    const existing = data.projects[key] || {};
    const mode = patch.mode || existing.mode || "optimum-mix";
    if (!VALID_PROJECT_MODES.includes(mode)) {
      throw new Error(
        `Invalid mode '${mode}'. Expected one of: ${VALID_PROJECT_MODES.join(", ")}`
      );
    }
    const requireNoDataTraining =
      patch.requireNoDataTraining !== undefined
        ? Boolean(patch.requireNoDataTraining)
        : Boolean(existing.requireNoDataTraining);
    // Turning privacy on is never held up by an older preference: the router skips such a model, and says so.
    const preferences =
      patch.preferences === undefined
        ? storedPreferences(existing.preferences)
        : changePreferences(existing.preferences, patch.preferences, {
            isPrivate: requireNoDataTraining,
            allowPaid: mode === "paid-api-only",
          });
    const entry = {
      project: key,
      mode,
      requireNoDataTraining,
      preferredSubscription:
        patch.preferredSubscription || existing.preferredSubscription || "agy",
      notes: patch.notes !== undefined ? String(patch.notes) : existing.notes || "",
      ...(hasPreferences(preferences) ? { preferences } : {}),
      updatedAt: new Date().toISOString(),
      isDefault: false,
    };
    data.projects[key] = entry;
    this._save(data);
    return entry;
  }

  removePolicy(projectName) {
    const data = this._load();
    const key = storedName(data.projects, String(projectName || "").trim());
    if (key === undefined) return false;
    delete data.projects[key];
    this._save(data);
    return true;
  }

  buildCityTomlSnippet(projectName) {
    const pol = this.getPolicy(projectName);
    const p = pol.project;
    if (pol.mode === "subscription-only") {
      const sub = pol.preferredSubscription || "agy";
      return [
        `# Exclusive Flat-Rate Subscription Policy for rig '${p}' (trainsOnData = NO)`,
        `[[patches.agent]]`,
        `name = "${p}/gastown.polecat"`,
        `provider = "${sub}"`,
        ``,
        `[[patches.agent]]`,
        `name = "${p}/gastown.refinery"`,
        `provider = "${sub}"`,
        ``,
        `[[patches.agent]]`,
        `name = "${p}/gastown.witness"`,
        `provider = "${sub}"`,
      ].join("\n");
    }
    if (pol.mode === "paid-api-only") {
      return [
        `# Exclusive Paid Commercial API Policy for rig '${p}'`,
        `[[patches.agent]]`,
        `name = "${p}/gastown.polecat"`,
        `provider = "freerouter-paid"`,
      ].join("\n");
    }
    const codingProv = pol.requireNoDataTraining
      ? "freerouter-private"
      : "freerouter-coding";
    const patrolProv = pol.requireNoDataTraining
      ? "freerouter-private"
      : "freerouter-patrol";
    return [
      `# ${pol.mode.toUpperCase()} Policy for rig '${p}' (requireNoDataTraining = ${pol.requireNoDataTraining})`,
      `[[patches.agent]]`,
      `name = "${p}/gastown.polecat"`,
      `provider = "${codingProv}"`,
      ``,
      `[[patches.agent]]`,
      `name = "${p}/gastown.witness"`,
      `provider = "${patrolProv}"`,
    ].join("\n");
  }
}
