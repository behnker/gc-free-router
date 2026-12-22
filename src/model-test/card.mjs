// One page per model: what the test set measured beside what the model says
// about itself, kept apart. Rendered with the Gas City Design System (gcds/,
// vendored into public/gcds by its own sync tool), with nothing remote, no inline
// style or script, and a strict policy in the page itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCORED_STAGES, STAGE_TITLES } from "./chain.mjs";
import { ensureDir, writeFileAtomic } from "./runner.mjs";
import { catalogueLabelWithoutBrackets } from "./stages.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GCDS_DIR = path.join(HERE, "..", "..", "public", "gcds");
const CARD_CSS = path.join(HERE, "card.css");
const GCDS_FILES = ["fonts.css", "tokens.css", "base.css", "components.css"];
export const CARD_CSP = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'";

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// ---------- a small markdown renderer: everything is escaped first, nothing is a link ----------

function inline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
    // a link is shown as its text and address, so that nothing on the card leads away by a click
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code class="gc-code">${esc(codes[Number(i)])}</code>`);
}

const isTableLine = (l) => /^\s*\|.*\|\s*$/.test(l);
const cellsOf = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function markdownToHtml(md) {
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const body = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence[1]); i += 1) body.push(lines[i]);
      out.push(`<pre class="gc-pre"><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = Math.min(6, h[1].length + 2);
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    if (isTableLine(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flush();
      const head = cellsOf(line);
      const rows = [];
      for (i += 2; i < lines.length && isTableLine(lines[i]); i += 1) rows.push(cellsOf(lines[i]));
      i -= 1;
      out.push(`<div class="gc-table-wrap"><table class="gc-table"><thead><tr>${head.map((c) => `<th scope="col">${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]);
      const items = [];
      for (; i < lines.length; i += 1) {
        const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[1]) === ordered) items.push(m[2]);
        else if (items.length && /^\s{2,}\S/.test(lines[i])) items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
      }
      i -= 1;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line) || !line.trim()) {
      flush();
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return out.join("\n");
}

// ---------- the card ----------

// A page opened from disk may not use another file's SVG symbols, so the few icons
// of the card are copied from the design system's sprite into the page.
const ICONS = ["freerouter", "check", "error", "warning"];
export function iconSprite(sprite = fs.readFileSync(path.join(GCDS_DIR, "icons.svg"), "utf8")) {
  const symbols = ICONS.map((name) => new RegExp(`<symbol id="gc-${name}"[\\s\\S]*?</symbol>`).exec(sprite)?.[0]).filter(Boolean);
  return `<svg class="gc-sr-only" aria-hidden="true" focusable="false"><defs>${symbols.join("")}</defs></svg>`;
}
const icon = (name, size = "") => `<svg class="gc-icon${size}" aria-hidden="true" focusable="false"><use href="#gc-${name}"></use></svg>`;
const tag = (kind, text, name) => `<span class="gc-tag gc-tag--${kind}">${name ? icon(name, " gc-icon--sm") : ""}${esc(text)}</span>`;

function stageRow(stage, r) {
  const name = esc(STAGE_TITLES[stage]);
  if (!r) return `<tr><th scope="row">${name}</th><td>${tag("info", "not run")}</td><td></td></tr>`;
  if (r.status !== "ok") return `<tr><th scope="row">${name}</th><td>${tag("danger", `failed: ${r.status}`, "error")}</td><td>${esc(r.reason || "")}</td></tr>`;
  const left = (r.items || []).filter((i) => i.left_to_judge).length;
  return `<tr><th scope="row">${name}</th><td>${tag("success", `${r.score} of 100`, "check")}</td><td>${left ? `${left} item${left > 1 ? "s" : ""} left to the blind judge` : "scored by machine"}${r.format_not_followed ? "; the answer format was not followed" : ""}</td></tr>`;
}

function capabilityRows(cap) {
  const names = { speed: "Short answer", json: "JSON answer", long_output: "Long output", tool_call: "Tool call", image_input: "Image input" };
  return Object.entries(names).map(([k, n]) => {
    const c = cap?.[k];
    const state = typeof c?.supported !== "boolean" ? tag("info", "not checked") : c.supported ? tag("success", "works", "check") : tag("warning", "does not work", "warning");
    return `<tr><th scope="row">${n}</th><td>${state}</td><td>${esc(c?.evidence || "")}</td></tr>`;
  }).join("");
}

function figures(m) {
  const cap = m.capability || {};
  const items = [
    ["Requests", String(Math.max(0, (m.requests || 0) - (m.retries || 0)))],
    ["Retries after a 503, a 429 or a cached answer", String(m.retries || 0)],
    ["Sent, counted against the cap", `${m.requests || 0}${m.max_requests ? ` of ${m.max_requests}` : ""}`],
  ];
  if (Number.isFinite(cap.speed?.seconds)) items.push(["Short answer took", `${cap.speed.seconds} s`]);
  if (Number.isFinite(cap.long_output?.tokensPerSecond)) items.push(["Long output speed", `${cap.long_output.tokensPerSecond} tokens/s`]);
  return `<dl class="card-figures">${items.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
}

function madeFromOwn(m, assets) {
  const parts = [];
  const sc = m.stageResults.showcase;
  const pr = m.stageResults.promo;
  const state = (r) => (!r ? "not run" : r.status === "ok" ? `machine checks ${r.score} of 100` : `failed: ${r.status}`);
  parts.push(`<figure>${assets.showcase ? `<img src="showcase.png" alt="Screenshot of the showcase page that ${esc(m.label)} built about itself" width="1280" height="800">` : ""}<figcaption>Showcase page (the Build stage on its own material): ${esc(state(sc))}.${sc?.status === "ok" ? " The built page is in the run folder under runs/" + esc(m.modelFile) + "/showcase/project/." : ""}</figcaption></figure>`);
  parts.push(`<figure>${assets.promo ? `<video src="promo.mp4" controls preload="metadata" width="1280" height="720" aria-label="Promo video that ${esc(m.label)} made about itself, without sound"></video>` : ""}<figcaption>Promo video (the Video stage on its own material, no sound): ${esc(state(pr))}.</figcaption></figure>`);
  return parts.join("\n");
}

// The Research stage answers with JSON: its short answer and its claims with their quotations.
export function researchHtml(r) {
  if (r?.status !== "ok") return "<p>No finished Research brief in this run.</p>";
  const a = r.answer && typeof r.answer === "object" ? r.answer : null;
  if (!a || typeof a.answer !== "string") return `<pre class="gc-pre"><code>${esc(String(r.answer_text ?? "").slice(0, 20000))}</code></pre>`;
  const claims = Array.isArray(a.claims) ? a.claims.filter((c) => c && typeof c === "object") : [];
  const rows = claims.map((c) => `<tr><td>${esc(c.claim)}</td><td><code class="gc-code">${esc(c.source_id)}</code></td><td>${esc(c.confidence)}</td><td>${esc(c.evidence_quote)}</td></tr>`).join("");
  return [
    `<p>${esc(a.answer)}</p>`,
    claims.length ? `<div class="gc-table-wrap"><table class="gc-table"><caption class="gc-sr-only">Claims of the brief with their sources</caption><thead><tr><th scope="col">Claim</th><th scope="col">Source</th><th scope="col">Confidence</th><th scope="col">Quotation</th></tr></thead><tbody>${rows}</tbody></table></div>` : "",
  ].join("\n");
}

export function renderCard(m, { runId, generatedAt, assets = {} } = {}) {
  const name = catalogueLabelWithoutBrackets(m.label) || m.model;
  const guide = m.stageResults.selfguide;
  const research = m.stageResults.research;
  const guideText = guide?.status === "ok" ? guide.q2?.text : null;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CARD_CSP}">
<meta name="referrer" content="no-referrer">
<title>Model card: ${esc(name)}</title>
${GCDS_FILES.map((f) => `<link rel="stylesheet" href="../gcds/${f}">`).join("\n")}
<link rel="stylesheet" href="../card.css">
</head>
<body>
${iconSprite()}
<header class="gc-topbar"><span class="gc-brand">${icon("freerouter")}GC Free Router · model test set</span></header>
<main class="card-page">
<div class="card-head">
<span class="gc-eyebrow">Model card</span>
<h1>${esc(name)}</h1>
<p class="gc-meta"><code class="gc-id">${esc(m.model)}</code><span>run ${esc(runId || "")}</span><span>made ${esc(generatedAt || "")}</span></p>
<p class="card-key">This card has two kinds of content. <strong>Measured</strong> parts come from the test set: machine-checked scores, capability checks, speed and requests. <strong>In its own words</strong> parts are text the model wrote; nobody checked them, and they may be wrong about the model.</p>
</div>

<section class="card-part card-part--measured" aria-labelledby="measured">
<span class="gc-eyebrow">Measured</span>
<h2 id="measured">What the test set measured</h2>
${figures(m)}
<h3>Scores by stage</h3>
<div class="gc-table-wrap"><table class="gc-table"><thead><tr><th scope="col">Stage</th><th scope="col">Result</th><th scope="col">Note</th></tr></thead><tbody>
${SCORED_STAGES.map((s) => stageRow(s, m.stageResults[s])).join("\n")}
</tbody></table></div>
<p class="card-note">Each stage is scored on its own out of 100. There is no total. A failed stage has no score.</p>
<h3>Capabilities</h3>
<div class="gc-table-wrap"><table class="gc-table"><thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col">What was seen</th></tr></thead><tbody>
${capabilityRows(m.capability)}
</tbody></table></div>
</section>

<section class="card-part card-part--self" aria-labelledby="self">
<span class="gc-eyebrow">In its own words · not checked</span>
<h2 id="self">How to prompt ${esc(name)}, as the model wrote it</h2>
<p class="card-note">This is the model's answer to the Self-guide stage. Any statement in it about the model's own size, context or knowledge is the model's claim, not a measurement.</p>
<div class="card-prose">${guideText ? markdownToHtml(guideText) : "<p>No finished Self-guide in this run.</p>"}</div>
</section>

<section class="card-part card-part--self" aria-labelledby="research">
<span class="gc-eyebrow">In its own words · scored on a fixed task</span>
<h2 id="research">Its research brief</h2>
<p class="card-note">Written by the model in the Research stage, from a fixed pack of sources about another model (DeepSeek V4.1 Flash). It shows how the model researches; it says nothing about the model itself. Score: ${research?.status === "ok" ? `${esc(research.score)} of 100` : "none"}.</p>
<div class="card-prose">${researchHtml(research)}</div>
</section>

<section class="card-part" aria-labelledby="made">
<span class="gc-eyebrow">Made by the model from its own answers · not scored</span>
<h2 id="made">Showcase page and promo video</h2>
<p class="card-note">Both were made in a chained run on the model's own Self-guide, press release and measured figures. The machine checks of the Build and Video stages ran on them; their points do not count as a score of the model.</p>
<div class="card-made">
${madeFromOwn(m, assets)}
</div>
</section>

<p class="card-foot">Made by gc freerouter model-test report. Rendered with the Gas City Design System ${esc(gcdsVersion())}.</p>
</main>
</body>
</html>
`;
}

export function gcdsVersion() {
  try {
    return fs.readFileSync(path.join(GCDS_DIR, "VERSION"), "utf8").trim();
  } catch {
    return "(missing)";
  }
}

// Writes cards/<model>/index.html for each model, with one shared copy of gcds and card.css.
export function writeModelCards(runDir, results) {
  const cards = ensureDir(path.join(runDir, "cards"));
  if (!fs.existsSync(path.join(GCDS_DIR, "VERSION"))) throw new Error(`the design system is missing: ${GCDS_DIR}`);
  fs.rmSync(path.join(cards, "gcds"), { recursive: true, force: true });
  fs.cpSync(GCDS_DIR, path.join(cards, "gcds"), { recursive: true });
  fs.copyFileSync(CARD_CSS, path.join(cards, "card.css"));
  const written = [];
  for (const m of results.models) {
    const dir = ensureDir(path.join(cards, m.modelFile));
    const from = path.join(runDir, "runs", m.modelFile);
    const assets = {};
    // only what a finished stage made is shown
    const copy = (stage, src, dest) => {
      fs.rmSync(path.join(dir, dest), { force: true });
      if (m.stageResults[stage]?.status !== "ok" || !fs.existsSync(src)) return;
      fs.copyFileSync(src, path.join(dir, dest));
      assets[stage] = true;
    };
    copy("showcase", path.join(from, "showcase", "screenshot.png"), "showcase.png");
    copy("promo", path.join(from, "promo", "video.mp4"), "promo.mp4");
    writeFileAtomic(path.join(dir, "index.html"), renderCard(m, { runId: results.run_id, generatedAt: results.generated_at, assets }));
    written.push(path.join(dir, "index.html"));
  }
  return written;
}
