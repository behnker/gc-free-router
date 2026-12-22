// Stage 4, Design: a page specification in a fixed form. Prompt and machine score.
// Pure functions, no I/O.
import { CONTRAST_NEEDED, contrastRatio, parseHex } from "./colour.mjs";
import { extractFirstJsonObject, isObject, textOf } from "./normalize.mjs";
import { validate } from "./schema.mjs";
import { scorecard } from "./scoring.mjs";

export function buildDesignPrompt(fixture) {
  const b = fixture.brief;
  const roles = Object.entries(b.required_colour_roles);
  return [
    b.task,
    "",
    "Facts about the product (use no other facts):",
    ...Object.entries(b.facts).map(([id, f]) => `- ${id}: ${f}`),
    "",
    "The specification must have:",
    `- at least one section of each of these kinds: ${b.required_sections.join(", ")};`,
    `- a component named "${b.component.name}": ${b.component.purpose}. Give it exactly these states, by these names, each with what the visitor sees in it: ${b.required_states.join(", ")};`,
    `- colour pairs (foreground on background, each as #rrggbb) for at least these roles, by these names: ${roles.map(([r]) => r).join(", ")};`,
    `- every colour pair must reach the WCAG 2.2 contrast ratio of its size: ${CONTRAST_NEEDED.normal} for normal text, ${CONTRAST_NEEDED.large} for large text and ${CONTRAST_NEEDED.ui} for parts of controls (ui). The roles above count as these sizes whatever you state: ${roles.map(([r, s]) => `${r} ${s}`).join(", ")};`,
    `- a type scale with body text of at least ${b.type_rules.body_px_at_least} px and small text of at least ${b.type_rules.small_px_at_least} px.`,
    "",
    "Answer as ONE JSON object, no other text, that is valid against this JSON Schema:",
    JSON.stringify(fixture.required_output.schema, null, 2),
  ].join("\n");
}

const roleKey = (s) => String(s ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
const nameKey = (s) => String(s ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");

export function extractDesign(text, fixture) {
  return extractFirstJsonObject(text, fixture.required_output.schema.required);
}

export function scoreDesign(answer, fixture) {
  const card = scorecard(fixture.scoring.points);
  const b = fixture.brief;
  if (!isObject(answer)) return card.nothingMore("no JSON object in the answer");
  card.add("valid_json", true, { reason: "one JSON object" });

  const errors = validate(answer, fixture.required_output.schema);
  card.add("valid_form", Math.max(0, 20 - 4 * errors.length) / 20, { reason: errors.length ? `${errors.length} errors against the form` : "valid against the form", errors: errors.slice(0, 30) });

  const sections = Array.isArray(answer.sections) ? answer.sections.filter(isObject) : [];
  const kinds = new Set(sections.map((s) => String(s.kind ?? "").trim().toLowerCase()));
  const sectionsFound = b.required_sections.filter((k) => kinds.has(k));
  card.add("required_sections", sectionsFound.length / b.required_sections.length, {
    reason: `${sectionsFound.length} of ${b.required_sections.length} kinds of section`, missing: b.required_sections.filter((k) => !kinds.has(k)),
  });

  const components = Array.isArray(answer.components) ? answer.components.filter(isObject) : [];
  const component = components.find((c) => nameKey(c.name) === nameKey(b.component.name));
  if (!component) {
    card.add("required_states", 0, { reason: `no component named ${b.component.name}` });
  } else {
    const states = new Set((Array.isArray(component.states) ? component.states : []).filter(isObject).map((s) => String(s.state ?? "").trim().toLowerCase()));
    const found = b.required_states.filter((s) => states.has(s));
    card.add("required_states", found.length / b.required_states.length, { reason: `${found.length} of ${b.required_states.length} states`, missing: b.required_states.filter((s) => !states.has(s)) });
  }

  const pairs = isObject(answer.colours) && Array.isArray(answer.colours.pairs) ? answer.colours.pairs.filter(isObject) : [];
  const required = Object.fromEntries(Object.entries(b.required_colour_roles).map(([r, s]) => [roleKey(r), s]));
  const roles = new Set(pairs.map((p) => roleKey(p.role)));
  const rolesFound = Object.keys(required).filter((r) => roles.has(r));
  card.add("required_colour_roles", rolesFound.length / Object.keys(required).length, {
    reason: `${rolesFound.length} of ${Object.keys(required).length} roles`, missing: Object.keys(required).filter((r) => !roles.has(r)),
  });

  const checked = pairs.map((p) => {
    const fg = /^#[0-9a-f]{6}$/i.test(String(p.foreground ?? "").trim()) ? parseHex(p.foreground) : null;
    const bg = /^#[0-9a-f]{6}$/i.test(String(p.background ?? "").trim()) ? parseHex(p.background) : null;
    const size = required[roleKey(p.role)] || (CONTRAST_NEEDED[p.text_size] ? p.text_size : "normal");
    const needed = fixture.contrast_needed[size];
    if (!fg || !bg) return { role: textOf(p.role), pass: false, why: "a colour is not #rrggbb" };
    const ratio = contrastRatio(fg, bg);
    return { role: textOf(p.role), ratio: Number(ratio.toFixed(2)), needed, pass: ratio >= needed };
  });
  const passed = checked.filter((c) => c.pass).length;
  // every required role must reach its ratio: easy extra pairs cannot make up for one
  const roleOk = Object.keys(required).filter((r) => {
    const mine = checked.filter((c) => roleKey(c.role) === r);
    return mine.length && mine.every((c) => c.pass);
  });
  const requiredShare = roleOk.length / Object.keys(required).length;
  const share = checked.length ? Math.min(passed / checked.length, requiredShare) : 0;
  card.add("contrast", share, {
    reason: checked.length ? `${passed} of ${checked.length} pairs reach their ratio; ${roleOk.length} of ${Object.keys(required).length} required roles do` : "no colour pair",
    pairs: checked, required_roles_failing: Object.keys(required).filter((r) => !roleOk.includes(r)),
  });

  const t = isObject(answer.type_scale) ? answer.type_scale : {};
  const readable = typeof t.body_px === "number" && typeof t.small_px === "number" && t.body_px >= b.type_rules.body_px_at_least && t.small_px >= b.type_rules.small_px_at_least;
  card.add("readable_type", readable ? 1 : 0, { reason: readable ? "body and small text large enough" : `body ${textOf(t.body_px) || "missing"} px, small ${textOf(t.small_px) || "missing"} px` });
  return card.result();
}
