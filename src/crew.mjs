// src/crew.mjs — Which crew role sent a request, read from the audit log's agent field.
// Used by the router (role choices) and by the cockpit, so both always mean the same thing.

// `tests` are the model-test stages that say most about it.
// `standIn` marks a glyph used until GCDS 1.2.0 (gds-qrt) brings the real character.
export const CREW = [
  { id: "mayor", label: "Mayor", jobs: "Mayor jobs", icon: "mayor", tests: ["decide", "research", "analyse"] },
  { id: "builders", label: "Builders", jobs: "Builder jobs", icon: "polecat", tests: ["build", "test", "analyse"] },
  { id: "reviewers", label: "Reviewers", jobs: "Reviewer jobs", icon: "refinery", tests: ["analyse", "test", "decide"] },
  { id: "watchers", label: "Watchers", jobs: "Watcher jobs", icon: "witness", tests: ["analyse", "decide"] },
  { id: "deacon", label: "Deacon", jobs: "Deacon jobs", icon: "user", standIn: true, tests: ["analyse", "decide"] },
  { id: "boot", label: "Boot", jobs: "Boot jobs", icon: "wake", standIn: true, tests: ["analyse", "decide"] },
  { id: "dogs", label: "Dogs", jobs: "Dog jobs", icon: "wrench", standIn: true, tests: ["analyse", "decide"] },
];

// Senders that are no crew role. No model can be chosen for them.
export const OTHER_SENDERS = [
  { id: "model-tests", label: "Model tests", icon: "formula" },
  { id: "unnamed", label: "Unnamed sessions", icon: "wisp" },
  { id: "other", label: "Other clients", icon: "external-link" },
];

const BY_SEGMENT = {
  mayor: "mayor",
  polecat: "builders",
  crew: "builders",
  refinery: "reviewers",
  witness: "watchers",
  deacon: "deacon",
  boot: "boot",
};

export function crewRole(id) {
  return CREW.find((r) => r.id === id) || null;
}

// "gc-herald/gastown.witness" -> watchers, "gastown.boot" -> boot, "gc-free-router/gastown.nux" -> builders:
// inside a rig, every gastown agent that is not the refinery or the witness is a named polecat.
export function roleOfAgent(agent, job = "") {
  if (String(job || "") === "model-test") return "model-tests";
  const raw = String(agent || "").trim().toLowerCase();
  const segment = raw.split("/").pop();
  const name = segment.replace(/^gastown\./, "");
  if (Object.hasOwn(BY_SEGMENT, name)) return BY_SEGMENT[name];
  if (/^dogs?(?:[-_.]?\d+)?$/.test(name)) return "dogs";
  if (raw.includes("/") && segment.startsWith("gastown.")) return "builders";
  if (raw === "" || raw === "direct-client") return "other";
  if (/^gc-wisp-/.test(raw)) return "unnamed";
  return "other";
}
