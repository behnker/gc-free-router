import { VERSION } from "./version.mjs";

// src/dashboard.mjs — Gas City Steampunk-Glassmorphic Calm + Operator Cockpit for gc-free-router
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router v${VERSION} • Calm Cockpit, Activity Packs, Model Encyclopedia &amp; Dream Teams</title>
  <script src="/cockpit/theme-init.js"></script>
  <link rel="stylesheet" href="/cockpit/gcds/fonts.css" />
  <link rel="stylesheet" href="/cockpit/gcds/tokens.css" />
  <link rel="stylesheet" href="/cockpit/gcds/components.css" />
  <link rel="stylesheet" href="/cockpit/cockpit.css" />
  <script src="/cockpit/cockpit.js" defer></script>
</head>
<body class="calm-view">
  <div class="wrap">
    <header class="gc-glass cockpit-header">
      <div>
        <div class="brand-eyebrow">Gas City &amp; Universal Standalone AI Dispatch Cockpit</div>
        <h1>
          gc-free-router v${VERSION} <span class="version-pill">CALM + OPERATOR UX</span>
          <span class="gc-badge gc-badge--success" id="policy-badge">ONLINE • STRICT $0.00 ONLY</span>
        </h1>
        <div class="card-sub">
          Calm Simple View by default • Switch to Operator Telemetry anytime •
          <button type="button" class="jargon-term" data-jargon="Waterfall">11-Provider Waterfall</button> •
          <button type="button" class="jargon-term" data-jargon="Critical τ=0">Quality Gate (Critical τ=0)</button> •
          <button type="button" class="jargon-term" data-jargon="Zero-Train">Zero-Train Privacy</button>
        </div>
      </div>
      <div class="inline-row">
        <div id="utc-pill" class="gc-badge gc-badge--info">Loading...</div>
        <div class="seg-switch" role="group" aria-label="Experience Density">
          <button id="view-calm-btn" class="active" type="button" data-view="calm">Calm Simple View</button>
          <button id="view-operator-btn" type="button" data-view="operator">Operator Telemetry</button>
        </div>
        <button class="gc-btn" id="theme-toggle-btn" type="button">Daylight Paper</button>
        <button class="gc-btn operator-only" id="sync-models-btn" type="button">Sync Models</button>
        <button class="gc-btn gc-btn--primary" id="refresh-btn" type="button" title="Refresh Quotas updates Gemini/agy and OpenRouter only; Claude/ChatGPT figures are manual">Refresh Quotas</button>
      </div>
    </header>

    <nav class="tabs-nav" role="tablist" aria-label="FreeRouter Sections">
      <button class="tab-btn active" id="tab-btn-overview" type="button" data-tab="overview">1. Calm Overview</button>
      <button class="tab-btn" id="tab-btn-packs" type="button" data-tab="packs">2. Activity Packs (7)</button>
      <button class="tab-btn" id="tab-btn-encyclopedia" type="button" data-tab="encyclopedia">3. Model Encyclopedia &amp; Benchmark</button>
      <button class="tab-btn" id="tab-btn-dreamteam" type="button" data-tab="dreamteam">4. Viral Dream Team &amp; Share</button>
      <button class="tab-btn" id="tab-btn-standalone" type="button" data-tab="standalone">5. Use Outside Gas City</button>
      <button class="tab-btn" id="tab-btn-live" type="button" data-tab="live">6. Live In-Flight &amp; Audit</button>
    </nav>

    <div class="gc-glass jargon-bar" role="region" aria-label="Plain-English Jargon Guide">
      <span class="jargon-bar-label">Plain-English Guide (click any term):</span>
      <div class="jargon-chip-list">
        <button type="button" class="jargon-chip" data-jargon="Zero-Train">Zero-Train ?</button>
        <button type="button" class="jargon-chip" data-jargon="Neurons">Neurons ?</button>
        <button type="button" class="jargon-chip" data-jargon="Critical τ=0">Critical τ=0 ?</button>
        <button type="button" class="jargon-chip" data-jargon="5h Window">5h Window ?</button>
        <button type="button" class="jargon-chip" data-jargon="Waterfall">Waterfall ?</button>
        <button type="button" class="jargon-chip" data-jargon="Project Policy">Project Policy ?</button>
      </div>
    </div>

    <div class="gc-glass jargon-popover" id="jargon-popover" role="status" aria-live="polite">
      <div class="row-between">
        <div class="jargon-popover-title-row">
          <span class="gc-badge gc-badge--accent" id="jargon-popover-badge">PLAIN ENGLISH</span>
          <strong id="jargon-popover-title" class="jargon-popover-title"></strong>
        </div>
        <button type="button" class="gc-btn jargon-close-btn" id="jargon-close-btn">Close ×</button>
      </div>
      <div id="jargon-popover-body" class="jargon-popover-body"></div>
      <div id="jargon-popover-tip" class="reset-sub tight-note"></div>
    </div>

    <!-- TAB 1: CALM OVERVIEW -->
    <section class="tab-panel active" id="tab-overview">
      <div class="gc-glass hero-spend">
        <div>
          <div class="card-label">Today's Paid API Spend Guarantee</div>
          <div class="hero-val" id="paid-spend-val">$0.0000</div>
          <progress class="gc-progress gc-progress--success quota-bar hero-bar-wrap" id="paid-bar" max="100" value="0" aria-label="Paid API spend used of today's cap">0%</progress>
          <div class="card-sub" id="paid-spend-sub">All paid API models blocked pre-flight (HTTP 403)</div>
        </div>
        <div class="hero-side">
          <div class="card-label">Provider Health At-A-Glance</div>
          <div class="ready-chips" id="ready-chips"></div>
          <div class="card-sub margin-top-8" id="req-summary-inline"></div>
        </div>
        <div class="hero-actions">
          <button class="gc-btn gc-btn--primary" type="button" data-tab="packs">Pick an Activity Pack →</button>
          <button class="gc-btn" type="button" data-tab="dreamteam">Build &amp; Share Dream Team →</button>
        </div>
      </div>

      <div class="gc-glass card margin-top-14" id="provider-groups">
        <div class="card-label">Providers</div>
        <div id="provider-groups-list" class="card-sub">Loading...</div>
      </div>

      <div class="grid">
        <div class="gc-glass card">
          <div class="card-label">Cloudflare Free <button type="button" class="jargon-term" data-jargon="Neurons">Neurons</button></div>
          <div class="card-val" id="cf-neurons">0 / 9,500</div>
          <progress class="gc-progress gc-progress--success quota-bar" id="cf-bar" max="100" value="0" aria-label="Cloudflare neurons used today">0%</progress>
          <div class="card-sub" id="cf-reset-sub">Resets at 00:00 UTC</div>
        </div>
        <div class="gc-glass card">
          <div class="card-label">Cloudflare AI Gateway Cache</div>
          <div class="card-val" id="cf-gw">Checking...</div>
          <div class="card-sub" id="cf-gw-sub">1h edge prompt cache + unified analytics</div>
        </div>
        <div class="gc-glass card">
          <div class="card-label">Subscription List-Value Covered</div>
          <div class="card-val accent-val" id="gc-ledger-val">$0.00</div>
          <div class="card-sub" id="gc-ledger-sub">From .gc/usage.jsonl list-price equivalent</div>
        </div>
      </div>

      <div class="grid">
        <div class="gc-glass card">
          <h2><span>Google Antigravity (<button type="button" class="jargon-term" data-jargon="5h Window">agy</button>)</span><span class="gc-badge gc-badge--info" id="agy-badge">agy</span></h2>
          <div id="agy-body" class="card-sub">Polling <code>agy usage --json</code>...</div>
        </div>
        <div class="gc-glass card">
          <h2><span>Anthropic Claude (Ultra &amp; Fable)</span><span class="gc-badge" id="claude-badge">Claude</span></h2>
          <div id="claude-body" class="card-sub">Polling <code>claude</code> telemetry...</div>
          <div class="margin-top-8"><button type="button" class="gc-btn" data-calibrate="claude">Paste Claude usage…</button></div>
        </div>
        <div class="gc-glass card">
          <h2><span>OpenAI ChatGPT &amp; Codex</span><span class="gc-badge" id="codex-badge">ChatGPT/Codex</span></h2>
          <div id="codex-body" class="card-sub">Polling <code>codex</code> telemetry...</div>
          <div class="margin-top-8"><button type="button" class="gc-btn" data-calibrate="codex">Paste ChatGPT usage…</button></div>
        </div>
        <div class="gc-glass card">
          <h2><span>OpenRouter &amp; Paid Token Credits</span><span class="gc-badge gc-badge--warning" id="or-badge">Checking</span></h2>
          <div id="or-body" class="card-sub">Checking OpenRouter key &amp; credit balance...</div>
        </div>
      </div>

      <div class="gc-glass card operator-only margin-top-14">
        <h2><span>Full 11-Provider Free-Token Waterfall Telemetry</span><span class="gc-badge">Operator View</span></h2>
        <div class="scroll-x">
          <table class="gc-table">
            <thead><tr><th>Provider</th><th>Active / Ring Model(s)</th><th>Trains on Data?</th><th>State</th><th>Next Quota Reset</th><th>Reqs</th><th>Tokens (In/Out)</th></tr></thead>
            <tbody id="providers-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- TAB 2: ACTIVITY PACKS -->
    <section class="tab-panel" id="tab-packs">
      <div class="gc-glass card margin-bottom-14">
        <h2><span>7 Templated Activity Packs — Curated Specialist Model Stacks</span><span class="gc-badge gc-badge--info">$0 Free • Paid API • Subscription</span></h2>
        <div class="card-sub">Stop guessing which single model fits every job. Select a curated Activity Pack for Research, Coding, UI &amp; UX, Frontend, Backend, Video, or Illustration — with side-by-side $0 Free, Paid API, and Subscription stacks.</div>
      </div>
      <div class="pack-grid" id="packs-wrap"><div class="gc-glass card">Loading 7 Activity Packs...</div></div>
    </section>

    <!-- TAB 3: MODEL ENCYCLOPEDIA & BENCHMARK -->
    <section class="tab-panel" id="tab-encyclopedia">
      <div class="gc-glass card margin-bottom-14">
        <h2><span>Head-to-Head Model Selector Benchmark (6 Workloads • 120 Simulated Requests)</span><span class="gc-badge gc-badge--accent">Verified v2.3.2</span></h2>
        <div class="card-sub margin-bottom-10">Benchmarked deterministically across Mayor Critical ADRs, Proprietary Zero-Train Refactors, 3-Polecat 429 Burst Storms, 1M-Token Repo Synthesis, Witness Patrols, and 9,500-Neuron Cap Protection.</div>
        <div id="benchmark-wrap" class="scroll-x">Running head-to-head selector benchmark...</div>
      </div>

      <div class="gc-glass card margin-bottom-14">
        <h2><span>Model Capability &amp; Unsuitability Encyclopedia</span><span class="gc-badge gc-badge--info" id="enc-count-badge">All Models</span></h2>
        <div class="controls">
          <input class="gc-input search-input" id="encyclopedia-search" placeholder="Search model, capability, role, or unsuitability..." />
          <div class="filter-pill-list" id="encyclopedia-pills">
            <button class="filter-pill active" type="button" data-filter="all">All Tiers</button>
            <button class="filter-pill" type="button" data-filter="free">$0 Free Pool</button>
            <button class="filter-pill" type="button" data-filter="zero-train">Zero-Train Only</button>
            <button class="filter-pill" type="button" data-filter="critical">Critical τ=0 Frontier</button>
            <button class="filter-pill" type="button" data-filter="subscription">Subscriptions</button>
            <button class="filter-pill" type="button" data-filter="paid-api">Paid API</button>
          </div>
        </div>
      </div>
      <div class="model-grid" id="encyclopedia-wrap"></div>
    </section>

    <!-- TAB 4: VIRAL DREAM TEAM & SHARE -->
    <section class="tab-panel" id="tab-dreamteam">
      <div class="grid-2">
        <div class="gc-glass card">
          <h2><span>Build &amp; Share Your LLM Dream Team</span><span class="gc-badge gc-badge--accent">Zero-Secret Sanitized</span></h2>
          <div class="card-sub margin-bottom-10">Assemble your 5-role AI roster, preview a 1200×630 Steampunk-Glassmorphic trading card, and share a URL or social card — API keys are never included.</div>
          <div class="controls">
            <button class="gc-btn" type="button" data-preset="zero-dollar-steampunk">Preset: $0 Steampunk Town</button>
            <button class="gc-btn" type="button" data-preset="hybrid-zero-train-architect">Preset: 100% Zero-Train</button>
            <button class="gc-btn" type="button" data-preset="creative-video-studio">Preset: Video &amp; Design Studio</button>
          </div>
          <div class="dream-slot"><label>Team Name &amp; Handle</label>
            <div class="dream-name-row">
              <input class="gc-input" id="dream-name" value="Zero-Dollar Steampunk Town" />
              <input class="gc-input dream-handle" id="dream-handle" value="@SteampunkZero" />
            </div>
          </div>
          <div class="dream-slot"><label>1. Architect (Strategy &amp; ADRs)</label><input class="gc-input" id="dream-architect" value="Gemini 4 Carbon (agy)" /></div>
          <div class="dream-slot"><label>2. Sprinter (Fast Multi-File Coding)</label><input class="gc-input" id="dream-sprinter" value="thinkingmachines/inkling-2-mini ($0 NIM)" /></div>
          <div class="dream-slot"><label>3. Heavy Lifter (Refinery &amp; Critical τ=0)</label><input class="gc-input" id="dream-heavy" value="nvidia/nemotron-3-ultra-550b-a55b ($0 NIM)" /></div>
          <div class="dream-slot"><label>4. High-RPM Scout (Patrol &amp; Triage)</label><input class="gc-input" id="dream-scout" value="openai/gpt-oss-20b ($0 Groq + CF Cache)" /></div>
          <div class="dream-slot"><label>5. Creative &amp; 1M Researcher (Video &amp; Docs)</label><input class="gc-input" id="dream-creative" value="gemini-3.5-flash (1M Context $0)" /></div>
          <div class="controls margin-top-12">
            <button class="gc-btn gc-btn--primary" type="button" id="dream-download-btn">Download 1200×630 SVG Card</button>
            <button class="gc-btn" type="button" id="dream-copy-url-btn">Copy Share URL</button>
            <button class="gc-btn" type="button" id="dream-copy-social-btn">Copy X / LinkedIn / Discord Post</button>
          </div>
        </div>
        <div class="gc-glass card">
          <h2><span>Steampunk-Glassmorphic Trading Card Preview</span><span class="gc-badge gc-badge--info">1200 × 630 SVG</span></h2>
          <div class="svg-card-preview" id="dream-svg-box"><img id="dream-svg-img" src="/v1/dream-team/card.svg" alt="LLM Dream Team SVG Trading Card" /></div>
          <div class="sub-box margin-top-12">
            <div class="card-label">Shareable Post Preview</div>
            <pre id="dream-post-preview" class="dream-post"></pre>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 5: STANDALONE UNIVERSAL PROXY -->
    <section class="tab-panel" id="tab-standalone">
      <div class="gc-glass card margin-bottom-14">
        <h2><span>Works Outside Gas City — Zero-Dependency Universal OpenAI Proxy</span><span class="gc-badge gc-badge--success">Node &ge; 20 • 0 npm deps</span></h2>
        <div class="card-sub">FreeRouter works standalone with <strong>any OpenAI-compatible IDE, CLI, or SDK</strong> — no Gas City installation required. Every client gets the 11-provider $0 waterfall, Critical τ=0 gate, Zero-Train privacy shield, and live :4010 audit ledger.</div>
      </div>
      <div class="grid-2">
        <div class="gc-glass standalone-card">
          <h3>Cursor &amp; Continue.dev</h3>
          <pre id="snip-cursor">OPENAI_BASE_URL=http://127.0.0.1:4010/v1
OPENAI_API_KEY=gcctx|project=my-app|tolerance=moderate
Model: gc-free-private  (or gc-free-coding / gc-critical)</pre>
          <button class="gc-btn" type="button" data-copy-el="snip-cursor">Copy Cursor / Continue Config</button>
        </div>
        <div class="gc-glass standalone-card">
          <h3>Aider, OpenCode &amp; CLI Agents</h3>
          <pre id="snip-aider">export OPENAI_API_BASE="http://127.0.0.1:4010/v1"
export OPENAI_API_KEY="gcctx|project=my-app|tolerance=critical"
          aider --model openai/gc-critical</pre>
          <button class="gc-btn" type="button" data-copy-el="snip-aider">Copy Aider / CLI Snippet</button>
        </div>
        <div class="gc-glass standalone-card">
          <h3>Python (openai / LangChain / CrewAI)</h3>
          <pre id="snip-py">from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:4010/v1",
                api_key="gcctx|project=my-app|tolerance=strict")
res = client.chat.completions.create(
    model="gc-free-private",
    messages=[{"role": "user", "content": "Review auth.py"}])</pre>
          <button class="gc-btn" type="button" data-copy-el="snip-py">Copy Python Snippet</button>
        </div>
        <div class="gc-glass standalone-card">
          <h3>TypeScript / Vercel AI SDK</h3>
          <pre id="snip-ts">import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
const freerouter = createOpenAICompatible({
  name: "freerouter",
  baseURL: "http://127.0.0.1:4010/v1",
  apiKey: "gcctx|project=my-app|tolerance=moderate"
});</pre>
          <button class="gc-btn" type="button" data-copy-el="snip-ts">Copy TypeScript Snippet</button>
        </div>
      </div>
    </section>

    <!-- TAB 6: LIVE IN-FLIGHT, RECOMMENDER, POLICIES & AUDIT -->
    <section class="tab-panel" id="tab-live">
      <div class="gc-glass inflight-bar" id="inflight-panel">
        <div class="row-between">
          <div class="inline-row">
            <span class="dot" id="inflight-dot"></span>
            <strong id="inflight-title">Live In-Flight Model Calls: 0 active</strong>
          </div>
          <span class="reset-sub" id="discovery-sub">Auto-tagged by Project (Rig), Job (Bead ID), Quality Gate &amp; Plain-English Rationale</span>
        </div>
        <div id="inflight-list"></div>
      </div>

      <div class="grid-2">
        <div class="gc-glass card">
          <h2>
            <span>Role, Task &amp; <button type="button" class="jargon-term" data-jargon="Critical τ=0">Quality Gate</button> Recommender</span>
            <span class="gc-badge gc-badge--info">provider-forge</span>
          </h2>
          <div class="controls">
            <select class="gc-select" id="rec-role">
              <option value="polecat">Role: Polecat (Feature/Bug Worker)</option>
              <option value="mayor">Role: Mayor (Global Coordinator)</option>
              <option value="refinery">Role: Refinery (PR Review &amp; Merge)</option>
              <option value="witness">Role: Witness (Rig Health Patrol)</option>
              <option value="deacon">Role: Deacon (Town Watchdog)</option>
              <option value="dog">Role: Dog (Utility/Cleanup Runner)</option>
            </select>
            <select class="gc-select" id="rec-task">
              <option value="">Task: Role Default</option>
              <option value="feature-coding">Task: Feature Coding</option>
              <option value="deep-architecture">Task: Deep Architecture</option>
              <option value="code-review">Task: Code Review &amp; Security</option>
              <option value="long-context-research">Task: Long-Context Repo Scan</option>
              <option value="fast-patrol">Task: Fast Patrol / Triage</option>
            </select>
            <select class="gc-select" id="rec-tolerance">
              <option value="moderate">Gate: Moderate (τ &lt; 0.05 • Default)</option>
              <option value="critical">Gate: Critical (τ = 0 • Never Downgrade)</option>
              <option value="strict">Gate: Strict (τ &lt; 0.02 • ≥30B/70B+)</option>
              <option value="lenient">Gate: Lenient (τ &lt; 0.10 • Fast Patrols)</option>
            </select>
            <label class="label-check">
              <input type="checkbox" id="rec-notrain" />
              Zero-Train Only
            </label>
          </div>
          <div id="rec-output" class="card-sub">Computing live suitability scores &amp; formula bead metadata...</div>
        </div>

        <div class="gc-glass card">
          <h2>
            <span>Per-Project Exclusive Tier &amp; <button type="button" class="jargon-term" data-jargon="Project Policy">Project Policy</button></span>
            <span class="gc-badge">Rig Guardrails</span>
          </h2>
          <div class="controls">
            <input class="gc-input wide-min" id="pol-project" placeholder="Project / Rig (e.g. Gas_City_Tutor)" />
            <select class="gc-select" id="pol-mode">
              <option value="optimum-mix">Mode: Optimum Mix (Free + Budgeted)</option>
              <option value="free-only">Mode: Free Allowance Only ($0)</option>
              <option value="subscription-only">Mode: Subscription Only (agy/claude/codex)</option>
              <option value="paid-api-only">Mode: Paid Commercial API Only</option>
            </select>
            <select class="gc-select" id="pol-sub">
              <option value="agy">Sub: agy (Gemini)</option>
              <option value="claude">Sub: claude (Max)</option>
              <option value="codex">Sub: codex (ChatGPT)</option>
            </select>
            <label class="label-check">
              <input type="checkbox" id="pol-notrain" />
              Block Data-Training
            </label>
            <button class="gc-btn gc-btn--primary" type="button" id="pol-save-btn">Save Policy</button>
          </div>
          <div id="policies-output" class="card-sub">No custom project overrides yet.</div>
        </div>
      </div>

      <div class="gc-glass card margin-bottom-14">
        <h2>
          <span>Live In-Flight &amp; Audit History by Project, Job (Bead ID), Quality Gate &amp; Plain-English Rationale</span>
          <span class="gc-badge gc-badge--info" id="audit-count-badge">0 logged calls</span>
        </h2>
        <div id="audit-projects-wrap" class="margin-bottom-14"></div>
        <div class="controls">
          <input class="gc-input" id="aud-filter-project" placeholder="Filter by Project (e.g. Gas_City_Tutor)" />
          <input class="gc-input" id="aud-filter-job" placeholder="Filter by Job / Bead (e.g. gct-429)" />
          <input class="gc-input" id="aud-filter-model" placeholder="Filter by Provider/Model" />
          <select class="gc-select" id="aud-filter-tolerance">
            <option value="">All Quality Gates</option>
            <option value="critical">Gate: Critical (τ = 0)</option>
            <option value="strict">Gate: Strict (τ &lt; 0.02)</option>
            <option value="moderate">Gate: Moderate (τ &lt; 0.05)</option>
            <option value="lenient">Gate: Lenient (τ &lt; 0.10)</option>
          </select>
          <button class="gc-btn" type="button" id="aud-clear-btn">Clear Filters</button>
        </div>
        <div class="scroll-x">
          <table class="gc-table">
            <thead><tr><th>Time (Local)</th><th>Project / Rig</th><th>Job / Bead</th><th>Agent Role</th><th>Provider / Model Used</th><th>Quality Gate</th><th>Plain-English Rationale</th><th>Tier &amp; Privacy</th><th>Latency</th><th>Tokens</th><th>Cost</th></tr></thead>
            <tbody id="audit-tbody"><tr><td colspan="11" class="card-sub">No audited model calls yet.</td></tr></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>
</body>
</html>`;
}
