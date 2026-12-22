#!/usr/bin/env node
// Writes the gfr-8a4 Stage 1 mockups (static HTML) next to this file.
// Run: node docs/mockups/gfr-8a4/build-mockups.mjs
// Every number is from one snapshot of this machine's quota ledger, audit log,
// provider status and model tests, taken 2026-12-21 23:33 UTC. Where a number
// is not recorded anywhere, the page says "not known".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const G = "../../../public/gcds/";
const SNAP = "21 Dec 2026, 23:33 UTC";

const i = (name, cls = "") =>
  `<svg class="gc-icon${cls ? " " + cls : ""}" aria-hidden="true"><use href="${G}icons.svg#gc-${name}"/></svg>`;

// Crew characters. GCDS 1.1.0 has mayor, polecat, refinery, witness; Deacon,
// Boot and Dogs wait for the 1.2.0 characters (gds-qrt): dashed placeholder.
const char = (name, pending = false) =>
  `<span class="fr-character${pending ? " fr-character--pending" : ""}">${i(name)}</span>`;

const PAGES = [
  { id: "overview", file: "overview.html", icon: "city", label: "Overview" },
  { id: "traffic", file: "traffic.html", icon: "convoy", label: "Traffic" },
  { id: "models", file: "models.html", icon: "chip", label: "Models" },
  { id: "providers", file: "providers.html", icon: "cloud", label: "Providers" },
];

function shell({ id, title, body, decision = true }) {
  const rows = PAGES.map(
    (p) =>
      `<li><a class="gc-rail__row" href="${p.file}" aria-label="${p.label}"${p.id === id ? ' aria-current="page"' : ""}>${i(p.icon)}<span class="gc-rail__name">${p.label}</span></a></li>`
  ).join("\n        ");
  const bar = decision
    ? `<div class="gc-decision-bar" data-state="decisions">
    ${i("warning", "gc-icon--sm")}
    <span class="gc-decision-bar__text">Cloudflare refused all 29 requests today: none of the offered models can be used</span>
    <a class="gc-decision-bar__open" href="providers.html">Open Providers${i("arrow-right", "gc-icon--sm")}</a>
  </div>`
    : `<div class="gc-decision-bar" data-state="healthy"></div>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Free Router (mockup)</title>
<link rel="stylesheet" href="${G}fonts.css">
<link rel="stylesheet" href="${G}tokens.css">
<link rel="stylesheet" href="${G}components.css">
<link rel="stylesheet" href="mockup.css">
</head>
<body>
<div class="fr-app">
  <header class="gc-topbar">
    <span class="gc-brand">${i("freerouter")}Free Router</span>
    <div class="fr-topbar-right">
      <span class="gc-seal">Mockup · GCDS 1.0.0</span>
      <p class="gc-status-line" data-state="offline">${i("clock")}<span class="gc-status-line__text">Snapshot, not live · ${SNAP}</span></p>
    </div>
  </header>
  ${bar}
  <nav class="gc-rail" aria-label="Pages">
    <ul class="gc-rail__list">
        ${rows}
    </ul>
    <p class="gc-rail__label">Other</p>
    <ul class="gc-rail__list">
        <li><a class="gc-rail__row" href="more.html" aria-label="More"${id === "more" ? ' aria-current="page"' : ""}>${i("more")}<span class="gc-rail__name">More</span></a></li>
        <li><a class="gc-rail__row" href="index.html" aria-label="Page map"${id === "map" ? ' aria-current="page"' : ""}>${i("formula")}<span class="gc-rail__name">Page map</span></a></li>
    </ul>
    <div class="gc-rail__footer">
      <p class="gc-status-line" data-state="online">${i("coin")}<span class="gc-status-line__text">$0.00 spent today</span></p>
    </div>
  </nav>
  <main class="fr-main" id="main">
${body}
  </main>
</div>
</body>
</html>
`;
}

const head = (eyebrow, q, a) => `    <header class="fr-page-head">
      <span class="gc-eyebrow">${eyebrow}</span>
      <h1>${q}</h1>
      <p>${a}</p>
    </header>`;

const pane = (cls, iconName, title, inner, headExtra = "") => `      <section class="gc-pane fr-plate ${cls}" aria-labelledby="h-${title.replace(/[^a-z]+/gi, "-").toLowerCase()}">
        <div class="gc-pane-head"><h2 class="gc-pane-title" id="h-${title.replace(/[^a-z]+/gi, "-").toLowerCase()}">${i(iconName)}${title}</h2>${headExtra}</div>
${inner}
      </section>`;

// ---------------------------------------------------------------- Overview
const shareLegend = [
  ["info", "NVIDIA", "1,390", "99.9%"],
  ["success", "Groq", "1", "0.1%"],
  ["neutral", "Cloudflare", "0", "0%"],
  ["neutral", "Google", "0", "0%"],
  ["neutral", "OpenRouter", "0", "0%"],
  ["neutral", "OVHcloud", "0", "0%"],
]
  .map(
    ([c, n, v, pct]) =>
      `            <li><span class="gc-dot gc-dot--${c === "neutral" ? "idle" : c}"></span>${n}<span class="fr-num">${v}</span><span class="fr-muted fr-small">${pct}</span></li>`
  )
  .join("\n");

const crew = [
  ["mayor", false, "Mayor", "0", "No requests through Free Router", true],
  ["polecat", false, "Builders", "0", "No requests through Free Router", true],
  ["refinery", false, "Reviewers", "0", "No requests through Free Router", true],
  ["witness", false, "Watchers", "204", "nemotron-3.5-lightning-30b-a3b · NVIDIA", false],
  ["user", true, "Deacon", "0", "No requests through Free Router", true],
  ["wake", true, "Boot", "0", "No requests through Free Router", true],
  ["wrench", true, "Dogs", "0", "No requests through Free Router", true],
  ["wisp", false, "Unnamed session", "11", "nemotron-3.5-lightning-30b-a3b · NVIDIA", false],
]
  .map(
    ([ic, pend, name, n, model, idle]) =>
      `          <li${idle ? ' class="fr-idle"' : ""}>${char(ic, pend)}<span class="fr-crew-name">${name}<span class="fr-num">${n}</span></span><span class="fr-crew-model">${model}</span></li>`
  )
  .join("\n");

const overview = shell({
  id: "overview",
  title: "Overview",
  body: `${head(
    "Overview",
    "Where is my traffic going, and is it healthy?",
    "Almost all of it goes to one model on NVIDIA. 3 out of 4 requests got an answer, and it cost nothing. Five other providers have a key and sit idle."
  )}
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "convoy",
  "Traffic today",
  `        <p class="fr-small fr-muted">Requests sent to each provider since 00:00 UTC, from the quota ledger.</p>
        <div class="fr-share" role="img" aria-label="NVIDIA 1,390 requests, 99.9%. Groq 1 request. Cloudflare, Google, OpenRouter, OVHcloud: none.">
          <span class="fr-seg fr-seg--info fr-w-1390"></span><span class="fr-seg fr-seg--success fr-w-1"></span>
        </div>
        <ul class="fr-legend">
${shareLegend}
        </ul>
        <p class="fr-note">${i("info", "gc-icon--sm")}<span>Last 7 days: not known yet. The audit log starts on 21 Dec 2026.</span></p>
        <div class="fr-stats">
          <div class="fr-stat"><span class="gc-eyebrow">${i("queue", "gc-icon--sm")}Requests</span><span class="fr-num">277</span></div>
          <div class="fr-stat"><span class="gc-eyebrow">${i("check", "gc-icon--sm")}Answered</span><span class="fr-num">77%</span></div>
          <div class="fr-stat"><span class="gc-eyebrow">${i("clock", "gc-icon--sm")}Median wait</span><span class="fr-num">1.8 s</span></div>
          <div class="fr-stat"><span class="gc-eyebrow">${i("coin", "gc-icon--sm")}Spent</span><span class="fr-num">$0.00</span></div>
        </div>`,
  `<a class="gc-btn gc-btn--ghost gc-btn--sm" href="traffic.html">See every request${i("arrow-right", "gc-icon--sm")}</a>`
)}
${pane(
  "fr-span-7",
  "user",
  "Who the crew talks to",
  `        <p class="fr-small fr-muted">Requests in the audit log today, by the agent that sent them. 62 more came from model tests.</p>
        <ul class="fr-crew">
${crew}
        </ul>
        <p class="fr-note">${i("info", "gc-icon--sm")}<span>Deacon, Boot and Dogs show a stand-in glyph until GCDS 1.2.0 adds their characters.</span></p>`
)}
${pane(
  "fr-span-5",
  "coin",
  "Room for more free use",
  `        <ol class="fr-opps">
          <li class="fr-opp">${i("key")}<h3>Cloudflare could take Watcher work</h3><p>It doesn't train on your data and offers 5 models, but it refused all 29 requests today with HTTP 403. The key and the account are fine: the catalogue offers only models that cannot be used (gfr-0yl).</p><a class="gc-btn gc-btn--primary gc-btn--sm" href="providers.html">Open Providers</a></li>
          <li class="fr-opp">${i("lock")}<h3>Google and OpenRouter are held back on purpose</h3><p>Both have a key and served 0 requests. They may train on your data, so private projects skip them (448 skips today). Public projects could use them.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="more.html">Review project policy</a></li>
          <li class="fr-opp">${i("warning")}<h3>62 model-test requests found no free model</h3><p>Every candidate was cooling down, retired or blocked. Their requested models are listed on Traffic.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="traffic.html">See why on Traffic</a></li>
        </ol>
        <p class="fr-note">${i("info", "gc-icon--sm")}<span>Groq isn't listed: it has only 12,000 tokens a minute, and a Watcher request averages 39,900 tokens.</span></p>`
)}
    </div>`,
});

// ---------------------------------------------------------------- Traffic
const reasons = [
  ["key", "No key set", 1075, "Five providers have no API key here."],
  ["clock", "Cooling down after a rate limit", 511, "The model said “slow down” and gets a rest."],
  ["lock", "May train on your data", 448, "Blocked for private projects by policy."],
  ["park", "Retired by the provider", 430, "The model is no longer offered upstream."],
  ["wrench", "Can't use tools in this format", 412, "The model rejects the tool-call format the client sends."],
  ["warning", "Request too big for the model's limit", 211, "For example 13,588 tokens against Groq's 12,000 a minute."],
]
  .map(
    ([ic, label, n, why]) =>
      `          <li>${i(ic)}<span>${label}</span><span class="fr-num">${n.toLocaleString("en-US")}</span><progress class="gc-progress gc-progress--info" value="${n}" max="3087" aria-label="${label}: ${n} of 3,087 skips">${n}</progress><p class="fr-why">${why}</p></li>`
  )
  .join("\n");

const recent = [
  ["23:33", "Model test", "nemotron-3-ultra-550b-a55b", "warning", "No free model", "—"],
  ["23:33", "Model test", "gemini-3.5-flash", "idle", "Cancelled by client", "—"],
  ["23:15", "Unnamed session", "nemotron-3.5-lightning-30b-a3b", "success", "Answered", "1.2 s"],
  ["23:15", "Unnamed session", "nemotron-3.5-lightning-30b-a3b", "success", "Answered", "1.6 s"],
  ["23:15", "Unnamed session", "nemotron-3.5-lightning-30b-a3b", "success", "Answered", "2.2 s"],
]
  .map(
    ([t, who, m, s, res, wait]) =>
      `            <tr><td class="fr-num">${t}</td><td>${who}</td><td class="fr-model">${m}</td><td><span class="fr-cell-icon"><span class="gc-dot gc-dot--${s}"></span>${res}</span></td><td class="fr-num fr-right">${wait}</td></tr>`
  )
  .join("\n");

const traffic = shell({
  id: "traffic",
  title: "Traffic",
  body: `${head(
    "Traffic",
    "Where did requests go, and why?",
    "Every answer today came from one NVIDIA model. Before it got there, each request passed over 14 other models, mostly for a missing key."
  )}
    <div class="fr-range" role="group" aria-label="Time range">
      <span class="fr-small fr-muted">Show</span>
      <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button">Last hour</button>
      <button class="gc-btn gc-btn--sm" type="button" aria-pressed="true">${i("check", "gc-icon--sm")}Today</button>
      <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" disabled>7 days (history starts 21 Dec)</button>
    </div>
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "play",
  "In flight now",
  `        <div class="gc-empty"><p class="gc-empty__title">Nothing in flight</p><p class="gc-empty__text">0 requests are waiting on a provider. A running request shows its agent, model and wait time here.</p></div>`
)}
${pane(
  "fr-span-7",
  "check",
  "Who answered",
  `        <div class="gc-table-wrap"><table class="gc-table">
          <thead><tr><th>Provider and model</th><th class="fr-right">Requests</th><th class="fr-right">Answered</th><th class="fr-right">Median wait</th></tr></thead>
          <tbody>
            <tr><td><span class="fr-cell-icon">${i("cloud", "gc-icon--sm")}NVIDIA</span><span class="fr-model">nemotron-3.5-lightning-30b-a3b</span></td><td class="fr-num fr-right">214</td><td class="fr-num fr-right">214</td><td class="fr-num fr-right">1.8 s</td></tr>
            <tr><td><span class="fr-cell-icon">${i("warning", "gc-icon--sm")}No free model left</span><span class="fr-muted fr-small">Model tests asking for gemini-3.5-flash and nemotron-3-ultra</span></td><td class="fr-num fr-right">62</td><td class="fr-num fr-right">0</td><td class="fr-num fr-right">—</td></tr>
            <tr><td><span class="fr-cell-icon">${i("close", "gc-icon--sm")}Cancelled by the client</span></td><td class="fr-num fr-right">1</td><td class="fr-num fr-right">0</td><td class="fr-num fr-right">—</td></tr>
          </tbody>
        </table></div>
        <p class="fr-note">${i("info", "gc-icon--sm")}<span>The quota ledger counts 1,390 NVIDIA calls today, but the audit log holds only 277 requests. Why they differ is not known yet.</span></p>`,
  `<button class="gc-btn gc-btn--primary gc-btn--sm" type="button">List the 62 unanswered requests</button>`
)}
${pane(
  "fr-span-5",
  "filter",
  "Why other models were skipped",
  `        <p class="fr-small fr-muted">3,087 skips across 277 requests, a median of 14 for each answer.</p>
        <ul class="fr-reasons">
${reasons}
        </ul>`
)}
${pane(
  "fr-span-12",
  "clock",
  "Latest requests",
  `        <div class="gc-table-wrap"><table class="gc-table">
          <thead><tr><th>Time (UTC)</th><th>Sent by</th><th>Model</th><th>Result</th><th class="fr-right">Wait</th></tr></thead>
          <tbody>
${recent}
          </tbody>
        </table></div>`
)}
    </div>`,
});

// ---------------------------------------------------------------- Models
const roles = [
  ["witness", false, "Watchers", "nemotron-3.5-lightning-30b-a3b", "NVIDIA", "Not tested", "1.8 s median", "Not known", "inkling-2-mini (NVIDIA): 100 research, 100 analyse, 90 decide"],
  ["mayor", false, "Mayor", "Not routed here", "—", "—", "—", "—", "—"],
  ["polecat", false, "Builders", "Not routed here", "—", "—", "—", "—", "—"],
  ["refinery", false, "Reviewers", "Not routed here", "—", "—", "—", "—", "—"],
  ["user", true, "Deacon, Boot, Dogs", "Not routed here", "—", "—", "—", "—", "—"],
]
  .map(
    ([ic, pend, role, model, prov, score, speed, ctx, better]) =>
      `            <tr${model === "Not routed here" ? ' class="fr-muted"' : ""}><td><span class="fr-cell-icon">${char(ic, pend)}${role}</span></td><td><span class="fr-model">${model}</span><br><span class="fr-small fr-muted">${prov}</span></td><td>${score}</td><td>${speed}</td><td>${ctx}</td><td>${better}</td></tr>`
  )
  .join("\n");

const models = shell({
  id: "models",
  title: "Models",
  body: `${head(
    "Models",
    "Which model should do which job?",
    "Only the Watchers use Free Router today. Their model was never put through the model tests; inkling-2-mini was, and scored well."
  )}
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "chip",
  "Jobs and their models",
  `        <div class="gc-table-wrap"><table class="gc-table">
          <thead><tr><th>Job</th><th>Uses now</th><th>Test score</th><th>Speed</th><th>Context</th><th>Better free option</th></tr></thead>
          <tbody>
${roles}
          </tbody>
        </table></div>
        <p class="fr-note">${i("info", "gc-icon--sm")}<span>Scores are out of 100, from the model test pilot-2026-12-19. Context size is not in the catalogue for these models, so it shows “Not known”.</span></p>`
)}
${pane(
  "fr-span-7",
  "refresh",
  "Change: Watchers",
  `        <div class="fr-change">
          <div class="fr-side"><span class="gc-eyebrow">Before</span><span class="fr-model">nemotron-3.5-lightning-30b-a3b</span>
            <dl><dt>Provider</dt><dd>NVIDIA</dd><dt>Test score</dt><dd>Not tested</dd><dt>Short answer</dt><dd>1.8 s median wait (audit)</dd><dt>Trains on data</dt><dd>No</dd></dl></div>
          ${i("arrow-right", "gc-icon--lg")}
          <div class="fr-side fr-side--after"><span class="gc-eyebrow">After</span><span class="fr-model">inkling-2-mini</span>
            <dl><dt>Provider</dt><dd>NVIDIA</dd><dt>Test score</dt><dd>100 research · 100 analyse · 90 decide · 0 self-guide</dd><dt>Short answer</dt><dd>0.71 s (test)</dd><dt>Trains on data</dt><dd>No</dd></dl></div>
        </div>
        <p class="fr-note">${i("warning", "gc-icon--sm")}<span>Still NVIDIA, so this improves quality, not spread. It also failed image input in the test (HTTP 503).</span></p>
        <div class="gc-btn-row"><button class="gc-btn gc-btn--primary" type="button">Send Watcher jobs to inkling-2-mini</button><button class="gc-btn gc-btn--ghost" type="button">Keep the current model</button></div>`
)}
${pane(
  "fr-span-5",
  "formula",
  "Model tests",
  `        <div class="gc-table-wrap"><table class="gc-table">
          <thead><tr><th>Model</th><th>Result</th></tr></thead>
          <tbody>
            <tr><td class="fr-model">inkling-2-mini<br><span class="fr-small fr-muted">NVIDIA</span></td><td><span class="fr-cell-icon"><span class="gc-dot gc-dot--success"></span>4 of 5 stages scored</span><span class="fr-small fr-muted">0.71 s short answer · 206 tokens/s</span></td></tr>
            <tr><td class="fr-model">nemotron-3-ultra-550b-a55b<br><span class="fr-small fr-muted">NVIDIA</span></td><td><span class="fr-cell-icon"><span class="gc-dot gc-dot--danger"></span>Not finished</span><span class="fr-small fr-muted">The provider marked it degraded</span></td></tr>
            <tr><td class="fr-model">gemini-3.5-flash<br><span class="fr-small fr-muted">Google</span></td><td><span class="fr-cell-icon"><span class="gc-dot gc-dot--warning"></span>Not finished</span><span class="fr-small fr-muted">Unavailable, then hit the 60-request cap</span></td></tr>
          </tbody>
        </table></div>`,
  `<button class="gc-btn gc-btn--ghost gc-btn--sm" type="button">${i("play", "gc-icon--sm")}Test another model</button>`
)}
    </div>`,
});

// ---------------------------------------------------------------- Providers
const tile = ({ name, badge, badgeIcon, badgeText, meta, why, id }) => `            <li class="fr-tile">
              <div class="fr-tile-head">${i("cloud")}<h3>${name}</h3><span class="gc-badge gc-badge--${badge}">${i(badgeIcon, "gc-icon--sm")}${badgeText}</span></div>
              <ul class="gc-meta">${meta.map((m) => `<li>${m}</li>`).join("")}</ul>
              <p>${why}</p>
              <span class="gc-id">${id}</span>
            </li>`;

const group = (iconName, title, count, badge, tiles) => `        <section class="fr-group" aria-label="${title}">
          <h2>${i(iconName)}${title}<span class="gc-badge gc-badge--${badge}">${count}</span></h2>
          ${tiles.length ? `<ul class="fr-tiles">\n${tiles.map(tile).join("\n")}\n          </ul>` : `<p class="fr-empty-group">None.</p>`}
        </section>`;

const providers = shell({
  id: "providers",
  title: "Providers",
  body: `${head(
    "Providers",
    "Which providers can I use, and how much is left?",
    "2 are in use, 2 have a key but are held back by privacy policy, 1 is out of quota, and 6 need a key."
  )}
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "cloud",
  "11 providers",
  `      <div class="fr-groups">
        <div>
${group("online", "In use", 2, "success", [
  { name: "NVIDIA", badge: "success", badgeIcon: "check", badgeText: "In use", meta: ["1,390 today", "Left: not reported", "12 models"], why: "Limit is per minute (rolling 60 s); no daily figure is sent.", id: "nvidia · no training" },
  { name: "Groq", badge: "success", badgeIcon: "check", badgeText: "In use", meta: ["1 today", "17 left on gpt-oss-120b", "3 models"], why: "Count resets at 17:34 UTC. 12,000 tokens a minute is too small for Watcher requests.", id: "groq · no training" },
])}
${group("pause", "Ready but unused", 2, "info", [
  { name: "Google", badge: "info", badgeIcon: "lock", badgeText: "Policy", meta: ["0 today", "Left: not known", "4 models"], why: "May train on your data, so private projects skip it. Last error: HTTP 503.", id: "google · may train" },
  { name: "OpenRouter", badge: "info", badgeIcon: "lock", badgeText: "Policy", meta: ["0 today", "Left: not known", "4 models"], why: "May train on your data, so private projects skip it.", id: "openrouter · may train" },
])}
${group("clock", "Cooling down or out of quota", 1, "warning", [
  { name: "OVHcloud", badge: "warning", badgeIcon: "clock", badgeText: "Out of quota", meta: ["0 today", "0 left", "3 models"], why: "HTTP 429: told to wait 24 h. Next reset 1 Jan 2027.", id: "ovhcloud · no training" },
])}
        </div>
        <div>
${group("key", "Needs a key", 6, "warning", [
  { name: "Cloudflare", badge: "danger", badgeIcon: "error", badgeText: "Refuses", meta: ["0 today", "29 refused", "5 models"], why: "HTTP 403 on every call: the key is fine, but none of the offered models can be used.", id: "cloudflare · no training" },
  { name: "5 more without a key", badge: "warning", badgeIcon: "key", badgeText: "No key", meta: ["6 models", "All may train on data"], why: "Z.AI, Kilo, OpenCode, TokenRouter and BlockRun. Private projects would skip them even with a key.", id: "zai · kilo · opencode · tokenrouter · blockrun" },
])}
${group("minus", "Turned off", 0, "info", [])}
        </div>
      </div>`,
  `<div class="gc-btn-row"><button class="gc-btn gc-btn--ghost gc-btn--sm" type="button">${i("refresh", "gc-icon--sm")}Refresh quotas</button><button class="gc-btn gc-btn--primary gc-btn--sm" type="button">${i("refresh", "gc-icon--sm")}Sync model lists from 11 providers</button></div>`
)}
    </div>`,
});

// ---------------------------------------------------------------- More
const more = shell({
  id: "more",
  title: "More",
  body: `${head(
    "More",
    "Everything else, unchanged",
    "These tools work exactly as before. They moved here so the four main pages stay short."
  )}
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "more",
  "Tools",
  `        <ul class="fr-more">
          <li><article class="gc-card"><h3 class="gc-card__title">${i("formula")}Activity packs</h3><p>Ready-made model choices for common activities, such as coding or patrol.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#">Open activity packs</a></article></li>
          <li><article class="gc-card"><h3 class="gc-card__title">${i("artifact")}Dream Team and share</h3><p>Trading cards of your best free models, to save or share as SVG.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#">Open Dream Team</a></article></li>
          <li><article class="gc-card"><h3 class="gc-card__title">${i("external-link")}Use outside Gas City</h3><p>Copy-ready settings for IDEs, SDKs and other clients that speak the OpenAI API.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#">Open the snippets</a></article></li>
          <li><article class="gc-card"><h3 class="gc-card__title">${i("shield")}Project policy</h3><p>Which projects are private, and so never use providers that may train on data.</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#">Open project policy</a></article></li>
        </ul>`
)}
    </div>`,
  decision: false,
});

// ---------------------------------------------------------------- Page map
const mapCard = (p, q, action, data, from) => `        <li><a href="${p.file}"><article class="gc-card gc-card--interactive">
          <h3 class="gc-card__title">${i(p.icon)}${p.label}</h3>
          <dl><dt>Answers</dt><dd>${q}</dd><dt>Main action</dt><dd>${action}</dd><dt>Data</dt><dd>${data}</dd><dt>Takes over from</dt><dd>${from}</dd></dl>
        </article></a></li>`;

const map = shell({
  id: "map",
  title: "Page map",
  body: `${head(
    "Page map · gfr-8a4 Stage 1",
    "Four pages, each answering one question",
    "Static mockups for the operator to approve before anything is built. Numbers are real, from one snapshot of this machine (" + SNAP + ")."
  )}
    <div class="fr-grid">
${pane(
  "fr-span-12",
  "formula",
  "Pages",
  `        <ul class="fr-map">
${mapCard(PAGES[0], "Where is my traffic going, and is it healthy?", "The top opportunity's button", "Quota ledger, audit log", "Calm Overview")}
${mapCard(PAGES[1], "Where did requests go, and why?", "List the unanswered requests", "/v1/inflight, /v1/audit, audit log", "Live In-Flight &amp; Audit")}
${mapCard(PAGES[2], "Which model should do which job?", "Send a job to another model, with before and after", "Audit log, model tests, catalogue", "Model Encyclopedia &amp; Benchmark")}
${mapCard(PAGES[3], "Which providers can I use, and how much is left?", "Sync model lists (and Refresh quotas)", "/v1/status, quota ledger", "Provider tiles from Calm Overview (gfr-pr8)")}
        <li><a href="more.html"><article class="gc-card gc-card--interactive">
          <h3 class="gc-card__title">${i("more")}More</h3>
          <dl><dt>Holds</dt><dd>Activity packs, Dream Team and share, Use outside Gas City, Project policy</dd><dt>Changes</dt><dd>None in function: moved, not deleted</dd></dl>
        </article></a></li>
        </ul>`
)}
${pane(
  "fr-span-6",
  "check",
  "Rules every page keeps",
  `        <ul class="fr-prose">
          <li>One question in the heading, a one-line answer under it.</li>
          <li>At most one gold button in each pane, worded as what it does.</li>
          <li>An icon on every nav item, tile and status. Status is never colour alone.</li>
          <li>Plain words, no ? tooltips. Internal ids only in a small details line.</li>
          <li>A number that isn't recorded says “not known”.</li>
          <li>The top bar says whether the data is live.</li>
        </ul>`
)}
${pane(
  "fr-span-6",
  "release",
  "Waiting on GCDS 1.2.0 (gds-qrt)",
  `        <ul class="fr-prose">
          <li><code class="gc-code">.fr-plate</code> stands in for <code class="gc-code">.gc-plate</code>, the brass card with a screw in each corner.</li>
          <li><code class="gc-code">.fr-character</code> stands in for <code class="gc-code">.gc-character</code>.</li>
          <li>Deacon, Boot and Dogs use stand-in glyphs (dashed ring) until their characters exist.</li>
          <li>Plain-word replacements: “Critical τ=0” becomes “Top models only”, “Neurons” becomes “Cloudflare daily allowance”, and “5h Window” becomes “Resets every 5 hours”.</li>
        </ul>`
)}
    </div>`,
  decision: false,
});

const out = { "index.html": map, "overview.html": overview, "traffic.html": traffic, "models.html": models, "providers.html": providers, "more.html": more };
for (const [f, html] of Object.entries(out)) fs.writeFileSync(path.join(here, f), html);
console.log("wrote", Object.keys(out).join(", "));
