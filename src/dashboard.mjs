import { VERSION } from "./version.mjs";

// src/dashboard.mjs — The cockpit's page shell. public/cockpit.js draws the four pages into #page;
// the tools behind More are the static sections below, run by public/more.js.

const icon = (name, small = false) =>
  `<svg class="gc-icon${small ? " gc-icon--sm" : ""}" aria-hidden="true"><use href="/cockpit/gcds/icons.svg#gc-${name}"/></svg>`;

const navItem = (page, glyph, label) =>
  `<li><a class="gc-rail__row" href="#${page}" data-page="${page}" aria-label="${label}">${icon(glyph)}<span class="gc-rail__name">${label}</span></a></li>`;

function pane(span, glyph, title, body, extra = "") {
  return `<section class="gc-pane gc-glass gc-plate gc-plate--pane fr-span-${span}"><div class="gc-pane-head"><h2 class="gc-pane-title">${icon(glyph)}${title}</h2>${extra}</div>${body}</section>`;
}

function tool(id, title, text, panes) {
  return `<section data-tool="${id}" hidden>
        <p class="fr-back"><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#more">${icon("chevron-left", true)}All tools</a></p>
        <header class="fr-page-head"><span class="gc-eyebrow">More</span><h1 tabindex="-1">${title}</h1><p>${text}</p></header>
        <div class="fr-grid">${panes}</div>
      </section>`;
}

const field = (label, control) => `<label class="gc-field"><span class="gc-label">${label}</span>${control}</label>`;
const input = (id, value = "", placeholder = "") =>
  `<input class="gc-input" id="${id}" value="${value}"${placeholder ? ` placeholder="${placeholder}"` : ""} autocomplete="off" />`;
const select = (id, options) =>
  `<select class="gc-select" id="${id}">${options.map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select>`;
const modelLines = (id, help) => `<textarea class="gc-textarea" id="${id}" rows="3" spellcheck="false" aria-describedby="${id}-help"></textarea><span class="gc-help" id="${id}-help">${help}</span>`;
const loading = (id) => `<div class="fr-out" id="${id}"><p class="fr-muted">Loading.</p></div>`;

// What the request's x-gc-tolerance value means, in plain words.
const QUALITY = [
  ["moderate", "Normal (moderate)"],
  ["critical", "Top models only (critical)"],
  ["strict", "Bigger models first (strict)"],
  ["lenient", "Any model (lenient)"],
];

const SNIPPETS = [
  ["snip-cursor", "Cursor and Continue.dev", `OPENAI_BASE_URL=http://127.0.0.1:4010/v1
OPENAI_API_KEY=gcctx|project=my-app|tolerance=moderate
Model: gc-free-private  (or gc-free-coding / gc-critical)`],
  ["snip-aider", "Aider, OpenCode and command-line agents", `export OPENAI_API_BASE="http://127.0.0.1:4010/v1"
export OPENAI_API_KEY="gcctx|project=my-app|tolerance=critical"
aider --model openai/gc-critical`],
  ["snip-py", "Python (openai, LangChain, CrewAI)", `from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:4010/v1",
                api_key="gcctx|project=my-app|tolerance=strict")
res = client.chat.completions.create(
    model="gc-free-private",
    messages=[{"role": "user", "content": "Review auth.py"}])`],
  ["snip-ts", "TypeScript (Vercel AI SDK)", `import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
const freerouter = createOpenAICompatible({
  name: "freerouter",
  baseURL: "http://127.0.0.1:4010/v1",
  apiKey: "gcctx|project=my-app|tolerance=moderate"
});`],
];

const pasteForm = (provider, label, where) =>
  `<details class="fr-details"><summary>Paste ${label} usage</summary><p class="fr-small fr-muted">Copy the usage block from ${where}.</p>${field("Usage text", `<textarea class="gc-textarea" id="paste-${provider}" rows="4"></textarea>`)}<button class="gc-btn gc-btn--sm" type="button" data-calibrate="${provider}">Save ${label} usage</button><p class="fr-small" id="paste-${provider}-result" role="status"></p></details>`;

function toolSections() {
  return [
    tool("packs", "Activity packs", "Seven ready-made model sets, each with a free, a paid and a subscription version.",
      pane(12, "formula", "Packs", loading("packs-wrap"))),
    tool("dream-team", "Dream Team and share", "Pick five models, then save or share the card. API keys are never part of it.",
      pane(6, "user", "Your team", `
        <div class="gc-btn-row">
          <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" data-preset="zero-dollar-steampunk">$0 steampunk town</button>
          <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" data-preset="hybrid-zero-train-architect">No training on data</button>
          <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" data-preset="creative-video-studio">Video and design studio</button>
        </div>
        ${field("Team name", input("dream-name", "Zero-Dollar Steampunk Town"))}
        ${field("Handle", input("dream-handle", "@SteampunkZero"))}
        ${field("Architect: strategy and decisions", input("dream-architect", "Gemini 4 Carbon (agy)"))}
        ${field("Sprinter: fast coding", input("dream-sprinter", "thinkingmachines/inkling-2-mini ($0 NIM)"))}
        ${field("Heavy lifter: reviews and hard problems", input("dream-heavy", "nvidia/nemotron-3-ultra-550b-a55b ($0 NIM)"))}
        ${field("Scout: patrols and triage", input("dream-scout", "openai/gpt-oss-20b ($0 Groq + CF Cache)"))}
        ${field("Creative: research, video and documents", input("dream-creative", "gemini-3.5-flash (1M Context $0)"))}`) +
      pane(6, "artifact", "Trading card", `
        <img class="fr-card-image" id="dream-svg-img" src="/v1/dream-team/card.svg" alt="Trading card of the team above" />
        <div class="gc-btn-row">
          <button class="gc-btn gc-btn--primary" type="button" id="dream-download-btn">Download the card (SVG)</button>
          <button class="gc-btn gc-btn--ghost" type="button" id="dream-copy-url-btn">Copy share link</button>
          <button class="gc-btn gc-btn--ghost" type="button" id="dream-copy-social-btn">Copy post text</button>
        </div>
        <pre class="fr-code" id="dream-post-preview"></pre>`)),
    tool("outside", "Use outside Gas City", "Any OpenAI-compatible editor, command-line tool or SDK can use Free Router. Gas City is not needed.",
      SNIPPETS.map(([id, title, code]) => pane(6, "external-link", title, `<pre class="fr-code" id="${id}">${code.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre><div class="gc-btn-row"><button class="gc-btn gc-btn--sm" type="button" data-copy-el="${id}">${icon("copy", true)}Copy</button></div>`)).join("")),
    tool("policy", "Project policy", "Tie a project to free models, a subscription or paid APIs, say whether providers may train on its data, and choose the models it tries first or never uses.",
      pane(5, "plus", "Add or change a rule", `
        ${field("Project", input("pol-project", "", "Gas_City_Tutor"))}
        ${field("May use", select("pol-mode", [["optimum-mix", "Free first, then paid within the budget"], ["free-only", "Free models only"], ["subscription-only", "A subscription only"], ["paid-api-only", "Paid APIs only"]]))}
        ${field("Preferred subscription", select("pol-sub", [["agy", "agy (Gemini)"], ["claude", "Claude"], ["codex", "Codex (ChatGPT)"]]))}
        <label class="fr-check"><input class="gc-checkbox" type="checkbox" id="pol-notrain" />Never use a provider that may train on the data</label>
        ${field("Try these models first", modelLines("pol-prefer", "One per line, in the order to try. A model that is out of allowance, resting or too small for a request is passed over."))}
        ${field("Never use these models", modelLines("pol-avoid", "One per line."))}
        ${field("Add a model to a list", select("pol-model", [["", "Choose a model"]]))}
        <div class="gc-btn-row">
          <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" data-add-model="pol-prefer">Try it first</button>
          <button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" data-add-model="pol-avoid">Never use it</button>
        </div>
        ${field("Smallest model allowed", select("pol-mintier", [["", "Any model"], ["standard", "No small models (standard and up)"], ["frontier", "Top models only (frontier)"]]))}
        <label class="fr-check"><input class="gc-checkbox" type="checkbox" id="pol-strict" />Stop when none of the first models can answer, instead of using another</label>
        <div class="gc-btn-row"><button class="gc-btn gc-btn--primary" type="button" id="pol-save-btn">Save rule</button></div>
        <p class="fr-small" id="pol-result" role="status"></p>`) +
      pane(7, "shield", "Rules now", loading("policies-output"))),
    tool("advisor", "Job advisor", "The best free, subscription and paid model for one role and task.",
      pane(12, "wrench", "Ask", `<div class="fr-form">
          ${field("Role", select("rec-role", [["polecat", "Builder (polecat)"], ["mayor", "Mayor"], ["refinery", "Reviewer (refinery)"], ["witness", "Watcher (witness)"], ["deacon", "Deacon"], ["dog", "Dog"]]))}
          ${field("Task", select("rec-task", [["", "Usual work of the role"], ["feature-coding", "Feature coding"], ["deep-architecture", "Architecture"], ["code-review", "Code review and security"], ["long-context-research", "Reading a whole repository"], ["fast-patrol", "Quick patrol or triage"]]))}
          ${field("Quality", select("rec-tolerance", QUALITY))}
          <label class="fr-check"><input class="gc-checkbox" type="checkbox" id="rec-notrain" />No training on my data</label>
        </div>${loading("rec-output")}`)),
    tool("guide", "Model guide", "What every model is good and bad at, from the router's catalogue.",
      pane(12, "search", "Models", `<div class="fr-form">
          ${field("Search", input("encyclopedia-search", "", "Model, skill or role"))}
          ${field("Show", select("encyclopedia-filter", [["all", "All models"], ["free", "Free"], ["zero-train", "No training on data"], ["critical", "Top models"], ["subscription", "Subscriptions"], ["paid-api", "Paid API"]]))}
          <span class="fr-check fr-muted" id="enc-count" role="status"></span>
        </div>${loading("encyclopedia-wrap")}`) +
      pane(12, "formula", "Selector simulation", `<p class="fr-small fr-muted">A simulation of 120 requests over 6 kinds of work. It compares ways to choose a model; it is not measured traffic.</p>${loading("benchmark-wrap")}`)),
    tool("accounts", "Subscriptions and credits", "What is left on the plans you pay for. Claude and pasted figures say where they come from and how old they are.",
      pane(6, "coin", "Gemini (agy)", loading("agy-body")) +
      pane(6, "coin", "Claude", loading("claude-body") + `<p class="fr-small fr-muted">Live figures come from Claude Code while a Claude Code session is running. It reports the 5-hour and weekly limits only; the Fable limit comes from a paste.</p>` + pasteForm("claude", "Claude", "claude.ai, Settings, Usage (or /usage)")) +
      pane(6, "coin", "ChatGPT and Codex", loading("codex-body") + pasteForm("codex", "ChatGPT", "chatgpt.com, Settings, Usage (or Codex /status)")) +
      pane(6, "coin", "OpenRouter credit", loading("or-body")) +
      pane(6, "cloud", "Cloudflare gateway", loading("cf-body")) +
      pane(6, "city", "Value of subscription use", loading("ledger-body"))),
    tool("requests", "Request log", "Search the requests the router logged.",
      pane(12, "filter", "Filter", `<div class="fr-form">
          ${field("Project", input("aud-filter-project"))}
          ${field("Job", input("aud-filter-job"))}
          ${field("Provider or model", input("aud-filter-model"))}
          ${field("Quality", select("aud-filter-tolerance", [["", "All"], ...QUALITY]))}
          <button class="gc-btn gc-btn--ghost" type="button" id="aud-clear-btn">Clear filters</button>
        </div>`) +
      pane(12, "project", "By project", loading("audit-projects-wrap")) +
      pane(12, "inbox", "Requests", `<p class="fr-small fr-muted" id="audit-count" role="status"></p>${loading("audit-rows")}`)),
  ].join("\n      ");
}

export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Free Router</title>
  <script src="/cockpit/theme-init.js"></script>
  <link rel="stylesheet" href="/cockpit/gcds/fonts.css" />
  <link rel="stylesheet" href="/cockpit/gcds/tokens.css" />
  <link rel="stylesheet" href="/cockpit/gcds/components.css" />
  <link rel="stylesheet" href="/cockpit/cockpit.css" />
  <script src="/cockpit/more.js" defer></script>
  <script src="/cockpit/cockpit.js" defer></script>
</head>
<body>
  <div class="fr-app">
    <header class="gc-topbar">
      <span class="gc-brand">${icon("freerouter")}Free Router</span>
      <div class="fr-topbar-right">
        <p class="gc-status-line" id="live-line" data-state="offline" role="status">${icon("clock")}<span class="gc-status-line__text">Connecting</span></p>
        <button class="gc-btn gc-btn--ghost gc-btn--icon" type="button" id="theme-toggle-btn" data-act="theme" aria-label="Switch theme">${icon("sun")}</button>
      </div>
    </header>
    <div class="gc-decision-bar" id="decision-bar" data-state="healthy"></div>
    <nav class="gc-rail" aria-label="Pages">
      <ul class="gc-rail__list">
        ${navItem("overview", "city", "Overview")}
        ${navItem("traffic", "convoy", "Traffic")}
        ${navItem("models", "chip", "Models")}
        ${navItem("providers", "cloud", "Providers")}
      </ul>
      <p class="gc-rail__label">Other</p>
      <ul class="gc-rail__list">
        ${navItem("more", "more", "More")}
      </ul>
      <div class="gc-rail__footer">
        <p class="gc-status-line" id="spent-line" data-state="online">${icon("coin")}<span class="gc-status-line__text">Spent today: not known</span></p>
        <p class="gc-status-line" data-state="online"><span class="gc-status-line__text">gc-free-router v${VERSION}</span></p>
      </div>
    </nav>
    <main class="fr-main" id="main">
      <div id="page"></div>
      ${toolSections()}
      <noscript><p>This page needs JavaScript.</p></noscript>
    </main>
  </div>
</body>
</html>`;
}
