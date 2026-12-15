// src/dashboard.mjs — Gas City Steampunk-Glassmorphic + Burnished-Gold Live Cockpit for gc-free-router v2.1.0
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en" data-theme="night">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router v2.1.0 • Gas City Model, Spend &amp; Policy Cockpit</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Saira:wght@500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <script>
    (function() {
      try {
        var saved = localStorage.getItem('gascity:theme');
        if (saved === 'daylight' || saved === 'paper' || saved === 'light') {
          document.documentElement.setAttribute('data-theme', 'daylight');
        } else {
          document.documentElement.setAttribute('data-theme', 'night');
        }
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --gc-navy-900: #050912;
      --gc-navy-880: #0a1422;
      --gc-navy-820: #101d30;
      --gc-navy-760: #16263d;
      --gc-grid-line: rgba(124, 170, 222, 0.05);
      --gc-panel-border: rgba(206, 215, 226, 0.18);
      --gc-panel-border-subtle: rgba(206, 215, 226, 0.11);
      --gc-subbox-bg: rgba(7, 13, 24, 0.62);
      --gc-code-bg: rgba(5, 9, 18, 0.78);
      --gc-input-bg: rgba(11, 20, 34, 0.88);
      --gc-bar-track: rgba(206, 215, 226, 0.12);

      --gc-text-primary: #ecf2fa;
      --gc-text-secondary: #c2cfdf;
      --gc-text-muted: #8ea1ba;

      /* Restrained, focused burnished brass-gold (focal controls, active failover trim, Critical τ=0 locks) */
      --gc-gold-300: #f2d995;
      --gc-gold-400: #d7b35d;
      --gc-gold-600: #a97e37;
      --gc-gradient-gold: linear-gradient(135deg, #f2d995, #d7b35d 55%, #a97e37);

      /* Semantic Gas City operational accents */
      --gc-emerald: #6db58a;
      --gc-amber: #d8b45a;
      --gc-copper: #ff8f5a;
      --gc-crimson: #e56b6f;
      --gc-sky: #7caade;

      --gc-font-sans: 'Space Grotesk', ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      --gc-font-display: 'Saira', 'Space Grotesk', ui-sans-serif, system-ui, sans-serif;
      --gc-font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    html[data-theme="daylight"] {
      --gc-navy-900: #f3eee3;
      --gc-navy-880: #ebe3d3;
      --gc-navy-820: #e2d9c5;
      --gc-navy-760: #d8cdb6;
      --gc-grid-line: rgba(34, 58, 94, 0.06);
      --gc-panel-border: rgba(28, 44, 68, 0.18);
      --gc-panel-border-subtle: rgba(28, 44, 68, 0.11);
      --gc-subbox-bg: rgba(255, 252, 245, 0.76);
      --gc-code-bg: rgba(235, 228, 213, 0.85);
      --gc-input-bg: rgba(255, 252, 246, 0.94);
      --gc-bar-track: rgba(28, 44, 68, 0.13);

      --gc-text-primary: #111b2b;
      --gc-text-secondary: #26364d;
      --gc-text-muted: #51627a;

      --gc-gold-300: #b8892d;
      --gc-gold-400: #966c1e;
      --gc-gold-600: #735012;
      --gc-gradient-gold: linear-gradient(135deg, #f2d995, #d7b35d 55%, #a97e37);

      --gc-emerald: #1f7a4c;
      --gc-amber: #a36a14;
      --gc-copper: #c44f1a;
      --gc-crimson: #b93138;
      --gc-sky: #255c99;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 24px 20px 44px;
      font-family: var(--gc-font-sans);
      color: var(--gc-text-primary);
      background-color: var(--gc-navy-900);
      background-image:
        linear-gradient(to right, var(--gc-grid-line) 1px, transparent 1px),
        linear-gradient(to bottom, var(--gc-grid-line) 1px, transparent 1px),
        radial-gradient(circle at 15% 0%, var(--gc-navy-880) 0%, var(--gc-navy-900) 72%);
      background-size: 32px 32px, 32px 32px, 100% 100%;
      line-height: 1.48;
      min-height: 100vh;
    }

    .wrap { max-width: 1320px; margin: 0 auto; }

    /* Authentic Gas City Steampunk-Glassmorphic Surface */
    .glass-panel {
      background:
        linear-gradient(180deg, rgba(255,255,255,0.07), rgba(255,255,255,0) 18%),
        linear-gradient(135deg, rgba(24,36,53,0.88), rgba(10,16,25,0.95));
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(206,215,226,0.18);
      box-shadow: 0 28px 56px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.07);
      border-radius: 14px;
    }

    html[data-theme="daylight"] .glass-panel {
      background:
        linear-gradient(180deg, rgba(255,255,255,0.92), rgba(255,255,255,0.45) 24%),
        linear-gradient(135deg, rgba(252,248,239,0.92), rgba(240,233,218,0.95));
      border: 1px solid var(--gc-panel-border);
      box-shadow: 0 18px 38px rgba(17, 27, 43, 0.09), inset 0 1px 0 rgba(255,255,255,0.85);
    }

    header.cockpit-header {
      padding: 18px 22px;
      margin-bottom: 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }

    .brand-eyebrow {
      font-family: var(--gc-font-mono);
      font-size: 0.72rem;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--gc-text-muted);
      margin-bottom: 3px;
    }

    h1 {
      font-family: var(--gc-font-display);
      font-size: 1.42rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      margin: 0;
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    h2 {
      font-family: var(--gc-font-display);
      font-size: 1.02rem;
      font-weight: 600;
      letter-spacing: 0.015em;
      margin: 0 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Badges: Emerald for Zero-Train/$0, Copper-Amber for Trains/Cooldown, Gold ONLY for Critical τ=0 & focal locks */
    .badge {
      font-family: var(--gc-font-mono);
      font-size: 0.71rem;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(109, 181, 138, 0.14);
      color: var(--gc-emerald);
      border: 1px solid rgba(109, 181, 138, 0.36);
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .badge.warn {
      background: rgba(216, 180, 90, 0.14);
      color: var(--gc-amber);
      border-color: rgba(255, 143, 90, 0.38);
    }
    .badge.copper {
      background: rgba(255, 143, 90, 0.14);
      color: var(--gc-copper);
      border-color: rgba(255, 143, 90, 0.40);
    }
    .badge.danger {
      background: rgba(229, 107, 111, 0.15);
      color: var(--gc-crimson);
      border-color: rgba(229, 107, 111, 0.40);
    }
    .badge.info {
      background: rgba(124, 170, 222, 0.13);
      color: var(--gc-sky);
      border-color: rgba(124, 170, 222, 0.34);
    }
    .badge.slate {
      background: rgba(206, 215, 226, 0.08);
      color: var(--gc-text-secondary);
      border-color: var(--gc-panel-border);
    }
    .badge.critical {
      background: linear-gradient(135deg, rgba(242, 217, 149, 0.20), rgba(169, 126, 55, 0.24));
      color: var(--gc-gold-300);
      border: 1px solid var(--gc-gold-400);
      box-shadow: inset 0 1px 0 rgba(242, 217, 149, 0.25);
    }
    html[data-theme="daylight"] .badge.critical {
      color: #5c3e08;
      background: linear-gradient(135deg, rgba(242, 217, 149, 0.55), rgba(215, 179, 93, 0.35));
      border-color: #a97e37;
    }

    /* Controls & Focal Gold Primary Button */
    button.btn, select.inp, input.inp {
      font-family: var(--gc-font-sans);
      background: var(--gc-input-bg);
      color: var(--gc-text-primary);
      border: 1px solid var(--gc-panel-border);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 0.8rem;
      transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.1s ease;
    }
    select.inp:focus, input.inp:focus, button.btn:focus-visible {
      outline: none;
      border-color: var(--gc-gold-400);
      box-shadow: 0 0 0 2px rgba(215, 179, 93, 0.22);
    }
    button.btn {
      font-weight: 600;
      cursor: pointer;
    }
    button.btn:hover {
      border-color: rgba(215, 179, 93, 0.55);
    }
    button.btn.primary {
      background: var(--gc-gradient-gold);
      color: #141007;
      border: 1px solid #f2d995;
      font-weight: 700;
      box-shadow: 0 6px 18px rgba(169, 126, 55, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.45);
    }
    button.btn.primary:hover {
      filter: brightness(1.05);
    }

    /* Clickable Plain-English Jargon Tooltip Triggers & Frosted Popover */
    .glossary-bar {
      padding: 10px 16px;
      margin-bottom: 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .jargon-term {
      background: none;
      border: none;
      border-bottom: 1.5px dotted var(--gc-gold-400);
      color: inherit;
      font: inherit;
      font-weight: 600;
      padding: 0 2px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      transition: color 0.15s ease, background-color 0.15s ease;
    }
    .jargon-term:hover, .jargon-term.active {
      color: var(--gc-gold-300);
      background: rgba(215, 179, 93, 0.10);
      border-radius: 4px 4px 0 0;
    }
    .jargon-chip {
      font-family: var(--gc-font-mono);
      font-size: 0.73rem;
      background: rgba(215, 179, 93, 0.08);
      color: var(--gc-text-primary);
      border: 1px dotted var(--gc-gold-400);
      border-radius: 999px;
      padding: 3px 10px;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .jargon-chip:hover, .jargon-chip.active {
      background: rgba(215, 179, 93, 0.20);
      border-style: solid;
    }
    .jargon-popover {
      display: none;
      padding: 14px 18px;
      margin-bottom: 16px;
      border-left: 3px solid var(--gc-gold-400);
      animation: fadeSlide 0.16s ease-out;
    }
    .jargon-popover.open {
      display: block;
    }
    @keyframes fadeSlide {
      from { opacity: 0; transform: translateY(-4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* Live In-Flight Active Calls Bar (burnished brass-gold trim when active/failing over) */
    .inflight-bar {
      padding: 13px 18px;
      margin-bottom: 16px;
    }
    .inflight-bar.active {
      border-color: var(--gc-gold-400);
      box-shadow: 0 22px 48px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(215, 179, 93, 0.28);
    }
    .dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--gc-text-muted);
      margin-right: 8px;
    }
    .dot.live {
      background: var(--gc-emerald);
      box-shadow: 0 0 9px var(--gc-emerald);
    }

    /* Layout Grids */
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(470px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    @media (max-width: 600px) {
      .grid-2, .grid-3 { grid-template-columns: 1fr; }
    }

    .card {
      padding: 16px 18px;
    }
    .sub-box {
      background: var(--gc-subbox-bg);
      border: 1px solid var(--gc-panel-border-subtle);
      border-radius: 10px;
      padding: 10px 13px;
      margin-top: 8px;
    }
    .sub-box.gold-trim {
      border-color: rgba(215, 179, 93, 0.48);
    }
    .sub-box.emerald-trim {
      border-color: rgba(109, 181, 138, 0.45);
    }
    .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }

    .card-label {
      font-family: var(--gc-font-display);
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--gc-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .card-val {
      font-family: var(--gc-font-display);
      font-size: 1.48rem;
      font-weight: 700;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .card-sub {
      font-size: 0.8rem;
      color: var(--gc-text-muted);
      margin-top: 5px;
    }

    .bar {
      height: 7px;
      background: var(--gc-bar-track);
      border-radius: 999px;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--gc-sky), var(--gc-emerald));
      width: 0%;
      transition: width 0.3s ease;
    }
    .bar-fill.low, .bar-fill.exhausted {
      background: linear-gradient(90deg, var(--gc-amber), var(--gc-copper), var(--gc-crimson));
    }

    table { width: 100%; border-collapse: collapse; font-size: 0.83rem; }
    th, td {
      text-align: left;
      padding: 10px 10px;
      border-bottom: 1px solid var(--gc-panel-border-subtle);
      vertical-align: middle;
    }
    th {
      font-family: var(--gc-font-display);
      color: var(--gc-text-muted);
      font-weight: 600;
      font-size: 0.73rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    code {
      font-family: var(--gc-font-mono);
      background: var(--gc-code-bg);
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--gc-panel-border-subtle);
      font-size: 0.77rem;
      color: var(--gc-sky);
    }
    .stamp-cmd {
      font-family: var(--gc-font-mono);
      font-size: 0.75rem;
      background: var(--gc-code-bg);
      border: 1px solid var(--gc-panel-border);
      border-radius: 8px;
      padding: 8px 10px;
      margin-top: 7px;
      color: var(--gc-text-primary);
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .rationale-cell {
      font-size: 0.78rem;
      color: var(--gc-text-secondary);
      max-width: 320px;
      line-height: 1.38;
    }
    .reset-main { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--gc-text-primary); }
    .reset-sub { font-size: 0.74rem; color: var(--gc-text-muted); }
    a { color: var(--gc-sky); text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="glass-panel cockpit-header">
      <div>
        <div class="brand-eyebrow">Gas City Token Foundry &amp; Quality-Gate Router</div>
        <h1>
          gc-free-router v2.1.0
          <span class="badge" id="policy-badge">ONLINE • FREE RINGS $0.00 LOCKED</span>
        </h1>
        <div class="card-sub">
          Steampunk-Glassmorphic Cockpit •
          <button type="button" class="jargon-term" onclick="showJargon('Waterfall', this)">11-Provider Waterfall</button> •
          <button type="button" class="jargon-term" onclick="showJargon('Critical τ=0', this)">CC-TS Quality Gates (Critical τ=0)</button> •
          <button type="button" class="jargon-term" onclick="showJargon('Zero-Train', this)">Zero-Train Privacy Seals</button>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div id="utc-pill" class="badge info">Loading...</div>
        <button class="btn" id="theme-toggle-btn" onclick="toggleGcTheme()" title="Switch between Steampunk Night and Daylight Paper">Daylight Paper</button>
        <button class="btn" id="sync-models-btn" onclick="syncUpstreamModels()">Sync Provider Models</button>
        <button class="btn primary" id="refresh-btn" onclick="refresh(true)">Refresh Quotas</button>
      </div>
    </header>

    <!-- Plain-English Clickable Jargon Field Guide -->
    <div class="glass-panel glossary-bar" role="region" aria-label="Plain-English Jargon Guide">
      <span class="reset-sub" style="font-weight:600;color:var(--gc-text-secondary);">Plain-English Guide (click any term):</span>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        <button type="button" class="jargon-chip" data-jargon="Zero-Train" onclick="showJargon('Zero-Train', this)">Zero-Train ?</button>
        <button type="button" class="jargon-chip" data-jargon="Neurons" onclick="showJargon('Neurons', this)">Neurons ?</button>
        <button type="button" class="jargon-chip" data-jargon="Critical τ=0" onclick="showJargon('Critical τ=0', this)">Critical τ=0 ?</button>
        <button type="button" class="jargon-chip" data-jargon="5h Window" onclick="showJargon('5h Window', this)">5h Window ?</button>
        <button type="button" class="jargon-chip" data-jargon="Waterfall" onclick="showJargon('Waterfall', this)">Waterfall ?</button>
        <button type="button" class="jargon-chip" data-jargon="Project Policy" onclick="showJargon('Project Policy', this)">Project Policy ?</button>
      </div>
    </div>

    <!-- Frosted Jargon Popover Banner -->
    <div class="glass-panel jargon-popover" id="jargon-popover" role="status" aria-live="polite">
      <div class="row-between">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge critical" id="jargon-popover-badge">PLAIN ENGLISH</span>
          <strong id="jargon-popover-title" style="font-family:var(--gc-font-display);font-size:1rem;"></strong>
        </div>
        <button type="button" class="btn" onclick="closeJargon()" style="padding:3px 9px;">Close ×</button>
      </div>
      <div id="jargon-popover-body" style="margin-top:6px;font-size:0.86rem;color:var(--gc-text-primary);"></div>
      <div id="jargon-popover-tip" class="reset-sub" style="margin-top:5px;"></div>
    </div>

    <!-- Live In-Flight Active Calls Bar -->
    <div class="glass-panel inflight-bar" id="inflight-panel">
      <div class="row-between">
        <div>
          <span class="dot" id="inflight-dot"></span>
          <strong id="inflight-title">Live In-Flight Model Calls: 0 active</strong>
        </div>
        <span class="reset-sub" id="discovery-sub">Auto-tagged by Project (Rig), Job (Bead ID), Quality Gate &amp; Plain-English Rationale</span>
      </div>
      <div id="inflight-list"></div>
    </div>

    <!-- Top KPI Row -->
    <div class="grid">
      <div class="glass-panel card">
        <div class="card-label">Router Paid API Spend Today</div>
        <div class="card-val" id="paid-spend-val" style="color: var(--gc-emerald)">$0.0000</div>
        <div class="bar"><div class="bar-fill" id="paid-bar"></div></div>
        <div class="card-sub" id="paid-spend-sub">$0.00 strict mode (paid models locked)</div>
      </div>
      <div class="glass-panel card">
        <div class="card-label">Cloudflare Free <button type="button" class="jargon-term" onclick="showJargon('Neurons', this)">Neurons</button> (UTC Day)</div>
        <div class="card-val" id="cf-neurons">0 / 9,500</div>
        <div class="bar"><div class="bar-fill" id="cf-bar"></div></div>
        <div class="card-sub" id="cf-reset-sub">Resets at 00:00 UTC</div>
      </div>
      <div class="glass-panel card">
        <div class="card-label">Cloudflare AI Gateway</div>
        <div class="card-val" id="cf-gw">Checking...</div>
        <div class="card-sub" id="cf-gw-sub">1h edge prompt cache + unified analytics</div>
      </div>
      <div class="glass-panel card">
        <div class="card-label">Gas City Subscription Value Covered</div>
        <div class="card-val" id="gc-ledger-val" style="color: var(--gc-sky)">$0.00</div>
        <div class="card-sub" id="gc-ledger-sub">From .gc/usage.jsonl list-price equivalent</div>
      </div>
    </div>

    <!-- Subscriptions & OpenRouter Cockpit -->
    <div class="grid-3">
      <div class="glass-panel card">
        <h2>
          <span>Gemini / Antigravity (<button type="button" class="jargon-term" onclick="showJargon('5h Window', this)">5h Window</button>)</span>
          <span class="badge info" id="agy-badge">agy</span>
        </h2>
        <div id="agy-body" class="card-sub">Polling <code>agy usage --json</code>...</div>
      </div>
      <div class="glass-panel card">
        <h2><span>Claude &amp; ChatGPT Subscriptions</span><span class="badge slate">CLI Plans</span></h2>
        <div id="cli-subs-body" class="card-sub">Polling <code>claude</code> &amp; <code>codex</code>...</div>
      </div>
      <div class="glass-panel card">
        <h2><span>OpenRouter &amp; Paid Token Credits</span><span class="badge warn" id="or-badge">Checking</span></h2>
        <div id="or-body" class="card-sub">Checking OpenRouter key &amp; credit balance...</div>
      </div>
    </div>

    <!-- Role & Task Recommender (with CC-TS Tolerance + Formula Metadata) + Per-Project Policy Manager -->
    <div class="grid-2">
      <div class="glass-panel card">
        <h2>
          <span>Role, Task &amp; <button type="button" class="jargon-term" onclick="showJargon('Critical τ=0', this)">Quality Gate</button> Recommender</span>
          <span class="badge info">CC-TS + provider-forge</span>
        </h2>
        <div class="controls">
          <select class="inp" id="rec-role" onchange="loadRecommendation()">
            <option value="polecat">Role: Polecat (Feature/Bug Worker)</option>
            <option value="mayor">Role: Mayor (Global Coordinator)</option>
            <option value="refinery">Role: Refinery (PR Review &amp; Merge)</option>
            <option value="witness">Role: Witness (Rig Health Patrol)</option>
            <option value="deacon">Role: Deacon (Town Watchdog)</option>
            <option value="dog">Role: Dog (Utility/Cleanup Runner)</option>
          </select>
          <select class="inp" id="rec-task" onchange="loadRecommendation()">
            <option value="">Task: Role Default</option>
            <option value="feature-coding">Task: Feature Coding</option>
            <option value="deep-architecture">Task: Deep Architecture</option>
            <option value="code-review">Task: Code Review &amp; Security</option>
            <option value="long-context-research">Task: Long-Context Repo Scan</option>
            <option value="fast-patrol">Task: Fast Patrol / Triage</option>
          </select>
          <select class="inp" id="rec-tolerance" onchange="loadRecommendation()">
            <option value="moderate">Gate: Moderate (τ &lt; 0.05 • Default)</option>
            <option value="critical">Gate: Critical (τ = 0 • Never Downgrade)</option>
            <option value="strict">Gate: Strict (τ &lt; 0.02 • ≥30B/70B+)</option>
            <option value="lenient">Gate: Lenient (τ &lt; 0.10 • Fast Patrols)</option>
          </select>
          <label style="font-size:0.79rem;color:var(--gc-text-muted);display:flex;align-items:center;gap:5px;">
            <input type="checkbox" id="rec-notrain" onchange="loadRecommendation()" />
            Zero-Train Only
          </label>
        </div>
        <div id="rec-output" class="card-sub">Computing live suitability scores &amp; formula bead metadata...</div>
      </div>

      <div class="glass-panel card">
        <h2>
          <span>Per-Project Exclusive Tier &amp; <button type="button" class="jargon-term" onclick="showJargon('Project Policy', this)">Project Policy</button></span>
          <span class="badge slate">Rig Guardrails</span>
        </h2>
        <div class="controls">
          <input class="inp" id="pol-project" placeholder="Project / Rig (e.g. Gas_City_Tutor)" style="min-width:175px;" />
          <select class="inp" id="pol-mode">
            <option value="optimum-mix">Mode: Optimum Mix (Free + Budgeted)</option>
            <option value="free-only">Mode: Free Allowance Only ($0)</option>
            <option value="subscription-only">Mode: Subscription Only (agy/claude/codex)</option>
            <option value="paid-api-only">Mode: Paid Commercial API Only</option>
          </select>
          <select class="inp" id="pol-sub">
            <option value="agy">Sub: agy (Gemini)</option>
            <option value="claude">Sub: claude (Max)</option>
            <option value="codex">Sub: codex (ChatGPT)</option>
          </select>
          <label style="font-size:0.79rem;color:var(--gc-text-muted);display:flex;align-items:center;gap:5px;">
            <input type="checkbox" id="pol-notrain" />
            Block Data-Training
          </label>
          <button class="btn primary" onclick="saveProjectPolicy()">Save Policy</button>
        </div>
        <div id="policies-output" class="card-sub">No custom project overrides yet (all projects using Optimum Mix).</div>
      </div>
    </div>

    <!-- 11-Provider Free-Token Waterfall Table -->
    <div class="glass-panel card" style="margin-bottom: 16px;">
      <h2>
        <span>11-Provider Free-Token <button type="button" class="jargon-term" onclick="showJargon('Waterfall', this)">Waterfall</button>, Active Models &amp; <button type="button" class="jargon-term" onclick="showJargon('Zero-Train', this)">Zero-Train</button> Seals</span>
        <span class="card-sub" id="req-summary-inline" style="margin:0;"></span>
      </h2>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th>Active / Ring Model(s)</th>
              <th>Trains on Data?</th>
              <th>State</th>
              <th>Next Quota Reset</th>
              <th>Reqs</th>
              <th>Tokens (In/Out)</th>
            </tr>
          </thead>
          <tbody id="providers-tbody"></tbody>
        </table>
      </div>
    </div>

    <!-- Per-Project & Per-Job Audit Rollups + Filterable History with Quality Gate & Plain-English Rationale -->
    <div class="glass-panel card" style="margin-bottom: 16px;">
      <h2>
        <span>Live In-Flight &amp; Audit History by Project, Job (Bead ID), Quality Gate &amp; Rationale</span>
        <span class="badge info" id="audit-count-badge">0 logged calls</span>
      </h2>
      <div id="audit-projects-wrap" style="margin-bottom: 14px;"></div>

      <div class="controls">
        <input class="inp" id="aud-filter-project" placeholder="Filter by Project (e.g. Gas_City_Tutor)" oninput="loadAuditLog()" />
        <input class="inp" id="aud-filter-job" placeholder="Filter by Job / Bead (e.g. gct-429)" oninput="loadAuditLog()" />
        <input class="inp" id="aud-filter-model" placeholder="Filter by Provider/Model" oninput="loadAuditLog()" />
        <select class="inp" id="aud-filter-tolerance" onchange="loadAuditLog()">
          <option value="">All Quality Gates</option>
          <option value="critical">Gate: Critical (τ = 0)</option>
          <option value="strict">Gate: Strict (τ &lt; 0.02)</option>
          <option value="moderate">Gate: Moderate (τ &lt; 0.05)</option>
          <option value="lenient">Gate: Lenient (τ &lt; 0.10)</option>
        </select>
        <button class="btn" onclick="clearAuditFilters()">Clear Filters</button>
      </div>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Time (Local)</th>
              <th>Project / Rig</th>
              <th>Job / Bead</th>
              <th>Agent Role</th>
              <th>Provider / Model Used</th>
              <th>Quality Gate</th>
              <th>Plain-English Rationale</th>
              <th>Tier &amp; Privacy</th>
              <th>Latency</th>
              <th>Tokens</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody id="audit-tbody">
            <tr><td colspan="11" style="color:var(--gc-text-muted);">No audited model calls yet.</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    let latestData = null;

    const JARGON_DICTIONARY = {
      "Zero-Train": {
        title: "Zero-Train (Private-Safe AI Endpoint)",
        body: "The AI provider contractually guarantees your prompts, source code, and model replies are never stored to train or fine-tune future AI models.",
        tip: "Gas City Tip: Enable 'Zero-Train Only' or use model 'gc-free-private' when working on proprietary or non-public repositories."
      },
      "Neurons": {
        title: "Cloudflare Workers AI Neurons (Daily Compute Budget)",
        body: "Neurons measure GPU inference work on Cloudflare Workers AI. Every account gets 10,000 free Neurons per UTC day, but paid Workers accounts auto-bill past 10,000.",
        tip: "Gas City Tip: gc-free-router enforces a local 9,500-Neuron safety watermark (95%) and seamlessly fails over to Groq or OVHcloud before any charge can occur."
      },
      "Critical τ=0": {
        title: "Critical (τ = 0) Quality-Loss Tolerance Gate",
        body: "Inspired by CC-TS model-advisor: tau (τ) measures how much reasoning quality loss you tolerate to save money. At Critical (τ = 0), downgrading to small/flash models (8B–32B) is strictly forbidden.",
        tip: "Gas City Tip: Pass header 'x-gc-tolerance: critical' or virtual model 'gc-critical' for ADRs, threat models, and security reviews. If no frontier/≥70B model is ready, the router returns HTTP 503 instead of silently downgrading."
      },
      "5h Window": {
        title: "5-Hour Rolling Subscription Quota Window",
        body: "Flat-rate CLI coding subscriptions (Antigravity Gemini, Claude Max, ChatGPT Codex) meter usage in rolling 5-hour buckets plus a 7-day weekly cap rather than charging per token.",
        tip: "Gas City Tip: Offload background patrols (Witness, Deacon, Dogs) to $0 free API allowances so your 5h subscription window stays 100% available for Mayor and complex refactors."
      },
      "Waterfall": {
        title: "Self-Healing 11-Provider Free-Token Waterfall",
        body: "Instead of failing when one free provider hits a 429 rate limit, gc-free-router walks an ordered priority list of 11 providers — placing rate-limited endpoints on Retry-After cooldown and streaming from the next healthy provider.",
        tip: "Gas City Tip: Even with zero API keys configured, the waterfall falls through cleanly to OVHcloud's keyless EU Zero-Train sandbox."
      },
      "Project Policy": {
        title: "Per-Project (Rig) Exclusive Tier & Privacy Policy",
        body: "A durable rule tying a specific repository or Gas City rig to Free-Only ($0), Subscription-Only, Paid-API-Only, or Optimum Mix — plus optional mandatory Zero-Train enforcement.",
        tip: "Gas City Tip: Lock public tutorials to 'free-only' ($0) while locking private client rigs to 'Zero-Train' or 'subscription-only'."
      }
    };

    function syncThemeButtonLabel() {
      const btn = document.getElementById("theme-toggle-btn");
      if (!btn) return;
      const cur = document.documentElement.getAttribute("data-theme") || "night";
      btn.textContent = cur === "daylight" ? "Steampunk Night" : "Daylight Paper";
    }

    function toggleGcTheme() {
      const cur = document.documentElement.getAttribute("data-theme") || "night";
      const next = cur === "daylight" ? "night" : "daylight";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("gascity:theme", next);
      } catch (e) {}
      syncThemeButtonLabel();
    }

    function showJargon(termKey, triggerEl) {
      const info = JARGON_DICTIONARY[termKey];
      if (!info) return;
      const pop = document.getElementById("jargon-popover");
      const titleEl = document.getElementById("jargon-popover-title");
      const bodyEl = document.getElementById("jargon-popover-body");
      const tipEl = document.getElementById("jargon-popover-tip");
      const badgeEl = document.getElementById("jargon-popover-badge");

      document.querySelectorAll(".jargon-chip, .jargon-term").forEach((el) => el.classList.remove("active"));
      if (triggerEl) triggerEl.classList.add("active");

      badgeEl.textContent = termKey.toUpperCase();
      titleEl.textContent = info.title;
      bodyEl.textContent = info.body;
      tipEl.textContent = info.tip;
      pop.classList.add("open");
    }

    function closeJargon() {
      document.getElementById("jargon-popover").classList.remove("open");
      document.querySelectorAll(".jargon-chip, .jargon-term").forEach((el) => el.classList.remove("active"));
    }

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeJargon();
    });

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString();
    }

    function renderToleranceBadge(tol) {
      const t = String(tol || "moderate").toLowerCase();
      if (t === "critical") {
        return '<span class="badge critical" title="Zero quality-loss tolerance (no downgrade)">🔒 Critical τ=0</span>';
      }
      if (t === "strict") {
        return '<span class="badge info" title="Strict quality gate (τ < 0.02)">Strict τ&lt;0.02</span>';
      }
      if (t === "lenient") {
        return '<span class="badge slate" title="Lenient fast-patrol class (τ < 0.10)">Lenient τ&lt;0.10</span>';
      }
      return '<span class="badge slate" title="Default balanced gate (τ < 0.05)">Moderate τ&lt;0.05</span>';
    }

    function fmtCountdownMs(targetMs, nowMs) {
      if (!targetMs) return null;
      const sec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
      if (sec <= 0) return "resetting now...";
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      if (d > 0) return d + "d " + h + "h " + String(m).padStart(2, "0") + "m";
      if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m " + String(s).padStart(2, "0") + "s";
      if (m > 0) return m + "m " + String(s).padStart(2, "0") + "s";
      return s + "s";
    }

    function fmtLocalClock(targetMs) {
      if (!targetMs) return "";
      try {
        const dt = new Date(targetMs);
        const sameDay = dt.toDateString() === new Date().toDateString();
        return sameDay
          ? dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " local"
          : dt.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
            dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      } catch {
        return "";
      }
    }

    function renderInflight(inflight, nowMs) {
      const panel = document.getElementById("inflight-panel");
      const dot = document.getElementById("inflight-dot");
      const title = document.getElementById("inflight-title");
      const listEl = document.getElementById("inflight-list");
      const items = Array.isArray(inflight) ? inflight : [];

      if (items.length === 0) {
        panel.classList.remove("active");
        dot.classList.remove("live");
        title.textContent = "Live In-Flight Model Calls: 0 active right now";
        listEl.innerHTML = "";
        return;
      }

      panel.classList.add("active");
      dot.classList.add("live");
      title.textContent = "Live In-Flight Model Calls: " + items.length + " streaming/running right now";
      listEl.innerHTML = items.map((it) => {
        const elapsedSec = ((nowMs - it.startedAtMs) / 1000).toFixed(1);
        const mod = it.providerId && it.modelId ? (it.providerId + "/" + it.modelId) : it.requestedModel;
        const trainBadge = it.trainsOnData
          ? '<span class="badge copper">Trains: YES</span>'
          : '<span class="badge">Zero-Train</span>';
        const tolBadge = renderToleranceBadge(it.tolerance);
        return '<div class="sub-box gold-trim">' +
          '<div class="row-between">' +
            '<div>' +
              '<span class="badge info">' + esc(it.project) + '</span> ' +
              '<code>' + esc(it.job) + '</code> • ' +
              '<span class="reset-sub">' + esc(it.agent) + '</span> → ' +
              '<strong><code>' + esc(mod) + '</code></strong>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              tolBadge +
              trainBadge +
              '<span class="badge slate">' + esc(elapsedSec) + 's</span>' +
            '</div>' +
          '</div>' +
          (it.rationale ? '<div class="reset-sub" style="margin-top:5px;">' + esc(it.rationale) + '</div>' : '') +
        '</div>';
      }).join("");
    }

    function renderSubscriptions(accounts, paidBudget, nowMs) {
      if (!accounts) return;
      const subs = accounts.subscriptions || [];
      const agy = subs.find((s) => s.provider === "antigravity");
      const claude = subs.find((s) => s.provider === "claude");
      const codex = subs.find((s) => s.provider === "codex");

      const agyBadge = document.getElementById("agy-badge");
      const agyBody = document.getElementById("agy-body");
      if (agy && agy.loggedIn) {
        agyBadge.textContent = "LIVE • ZERO-TRAIN";
        agyBadge.className = "badge";
        const boxes = [];
        for (const g of agy.groups || []) {
          for (const b of g.buckets || []) {
            if (b.disabled) continue;
            const pct = b.remainingPct != null ? b.remainingPct : 0;
            const cd = fmtCountdownMs(b.resetAtMs, nowMs);
            const loc = fmtLocalClock(b.resetAtMs);
            const lowClass = pct <= 15 ? "low" : "";
            boxes.push(
              '<div class="sub-box">' +
                '<div class="row-between">' +
                  '<strong>' + esc(g.name) + ' • ' + esc(b.name.replace(" Limit Remaining", "")) + '</strong>' +
                  '<span class="badge ' + (pct <= 15 ? "danger" : "info") + '">' + esc(pct) + '% left</span>' +
                '</div>' +
                '<div class="bar"><div class="bar-fill ' + lowClass + '" style="width:' + Math.min(100, pct) + '%"></div></div>' +
                '<div class="reset-sub" style="margin-top:5px;">' +
                  (cd ? 'Resets in <strong>' + esc(cd) + '</strong> (' + esc(loc) + ')' : esc(b.description)) +
                '</div>' +
              '</div>'
            );
          }
        }
        agyBody.innerHTML = boxes.join("") || "No active quota buckets.";
      } else {
        agyBadge.textContent = "OFFLINE";
        agyBadge.className = "badge warn";
        agyBody.innerHTML = "Run <code>agy login</code> to view live Gemini &amp; AGY quota bars.";
      }

      const cliBody = document.getElementById("cli-subs-body");
      let cliHtml = "";
      if (claude) {
        const plan = claude.planTier
          ? claude.planTier.toUpperCase().replace("_", " ")
          : (claude.subscriptionType || "Not signed in");
        const b = claude.localBurn || {};
        cliHtml +=
          '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Claude Code</strong>' +
              '<span class="badge ' + (claude.loggedIn ? "" : "warn") + '">' +
                esc(claude.loggedIn ? "ACTIVE • " + plan + " • ZERO-TRAIN" : "LOGGED OUT") +
              '</span>' +
            '</div>' +
            '<div class="reset-sub" style="margin-top:5px;">' +
              '<strong>5h:</strong> ' + fmtNum(b.turns5h) + ' turns (' + fmtNum((b.tokensIn5h || 0) + (b.tokensOut5h || 0)) + ' tok) • ' +
              '<strong>7d:</strong> ' + fmtNum(b.turns7d) + ' turns (' + fmtNum((b.tokensIn7d || 0) + (b.tokensOut7d || 0)) + ' tok)' +
            '</div>' +
          '</div>';
      }
      if (codex) {
        const cb = codex.localBurn || {};
        cliHtml +=
          '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Codex CLI (ChatGPT)</strong>' +
              '<span class="badge ' + (codex.loggedIn ? "" : "warn") + '">' +
                esc(codex.loggedIn ? (codex.authMode || "LOGGED IN") : "LOGGED OUT") +
              '</span>' +
            '</div>' +
            '<div class="reset-sub" style="margin-top:5px;">' +
              '<strong>5h:</strong> ' + fmtNum(cb.sessions5h) + ' sess • <strong>7d:</strong> ' + fmtNum(cb.sessions7d) + ' sess' +
            '</div>' +
          '</div>';
      }
      cliBody.innerHTML = cliHtml || "No local subscription CLIs detected.";

      const or = accounts.openrouter || {};
      const orBadge = document.getElementById("or-badge");
      const orBody = document.getElementById("or-body");
      if (or.configured) {
        orBadge.textContent = "CONNECTED";
        orBadge.className = "badge";
        const acct = or.accountCredits;
        const ks = or.keyScoped;
        let orHtml = "";
        if (acct) {
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Account Balance</strong><span class="badge">$' +
            esc(acct.remainingUsd.toFixed(4)) + ' left</span></div>' +
            '<div class="reset-sub">Purchased: $' + esc(acct.totalCreditsUsd.toFixed(2)) + ' • Used: $' + esc(acct.totalUsageUsd.toFixed(4)) + '</div></div>';
        }
        if (ks) {
          const limitInfo = ks.limitUsd != null
            ? 'Key Limit: $' + esc(Number(ks.limitRemainingUsd || 0).toFixed(2)) + ' / $' + esc(Number(ks.limitUsd).toFixed(2)) + ' left • '
            : '';
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Key Allowance &amp; Spend</strong><span class="badge info">Today $' +
            esc(ks.usageDailyUsd.toFixed(4)) + '</span></div>' +
            '<div class="reset-sub">' + limitInfo + '7d: $' + esc(ks.usageWeeklyUsd.toFixed(4)) + ' • Month: $' + esc(ks.usageMonthlyUsd.toFixed(4)) + '</div></div>';
        }
        orBody.innerHTML = orHtml || "OpenRouter key active.";
      } else {
        orBadge.textContent = "NO KEY YET";
        orBadge.className = "badge warn";
        orBody.innerHTML =
          '<div class="sub-box">' +
            '<strong>OpenRouter Credits &amp; Paid Cap</strong>' +
            '<div class="reset-sub" style="margin-top:5px;">Run <code>freerouter add-key openrouter</code> and optional <code>freerouter set-budget 2.00</code>.</div>' +
          '</div>';
      }

      const gcl = accounts.gasCityLedger;
      if (gcl && gcl.available) {
        document.getElementById("gc-ledger-val").textContent = "$" + Number(gcl.totalEstListValueUsd || 0).toFixed(2);
        document.getElementById("gc-ledger-sub").textContent =
          "$" + Number(gcl.estListValueUsd24h || 0).toFixed(2) + " last 24h • " + fmtNum(gcl.totalInvocations) + " agent runs";
      }
    }

    function renderPolicies(policies) {
      const el = document.getElementById("policies-output");
      if (!Array.isArray(policies) || policies.length === 0) {
        el.innerHTML = '<div class="sub-box">All projects currently use <strong>Optimum Mix</strong> ($0 free allowance + budgeted paid overflow). Add a project rule above to lock a repo exclusively to <code>free-only</code>, <code>subscription-only</code>, or <code>paid-api-only</code>.</div>';
        return;
      }
      el.innerHTML = policies.map((p) => {
        const modeBadge = p.mode === "free-only"
          ? '<span class="badge">FREE ONLY ($0)</span>'
          : p.mode === "subscription-only"
            ? '<span class="badge info">SUBSCRIPTION ONLY (' + esc(p.preferredSubscription || "agy") + ')</span>'
            : p.mode === "paid-api-only"
              ? '<span class="badge warn">PAID API ONLY</span>'
              : '<span class="badge slate">OPTIMUM MIX</span>';
        const trainBadge = p.requireNoDataTraining
          ? '<span class="badge">ZERO-TRAIN LOCKED</span>'
          : '<span class="badge warn">OSS / FREE OK</span>';
        return '<div class="sub-box row-between">' +
          '<div><strong>' + esc(p.project) + '</strong> ' + modeBadge + ' ' + trainBadge + '</div>' +
          '<button class="btn" onclick="deleteProjectPolicy(\\'' + esc(p.project) + '\\')">Remove</button>' +
        '</div>';
      }).join("");
    }

    async function saveProjectPolicy() {
      const project = document.getElementById("pol-project").value.trim();
      if (!project) return alert("Enter a Project / Rig name (e.g. Gas_City_Tutor)");
      const mode = document.getElementById("pol-mode").value;
      const preferredSubscription = document.getElementById("pol-sub").value;
      const requireNoDataTraining = document.getElementById("pol-notrain").checked;
      await fetch("/v1/policies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, mode, preferredSubscription, requireNoDataTraining }),
      });
      document.getElementById("pol-project").value = "";
      await refresh(false);
      await loadRecommendation();
    }

    async function deleteProjectPolicy(project) {
      await fetch("/v1/policies?project=" + encodeURIComponent(project), { method: "DELETE" });
      await refresh(false);
      await loadRecommendation();
    }

    function copyStampCmd(btn) {
      const codeEl = document.getElementById("formula-stamp-cmd");
      if (!codeEl || !navigator.clipboard) return;
      navigator.clipboard.writeText(codeEl.textContent || "").then(() => {
        const orig = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      }).catch(() => {});
    }

    async function loadRecommendation() {
      const role = document.getElementById("rec-role").value;
      const task = document.getElementById("rec-task").value;
      const tolerance = document.getElementById("rec-tolerance").value;
      const noTrain = document.getElementById("rec-notrain").checked ? "1" : "0";
      const out = document.getElementById("rec-output");
      try {
        const qs = new URLSearchParams({
          role,
          task,
          tolerance,
          noTrain
        });
        const r = await fetch("/v1/recommend?" + qs.toString());
        const d = await r.json();
        const c = d.comparison || {};
        const f = c.bestFreeReadyNow || c.bestFreeOverall;
        const s = c.bestSubscriptionReadyNow;
        const p = c.bestPaidApi;
        const fm = d.formulaMetadata || {};
        const isCrit = d.tolerance === "critical";

        let html = '<div class="sub-box ' + (isCrit ? "gold-trim" : "emerald-trim") + '">' +
          '<div class="row-between">' +
            '<strong>Optimum Mix Verdict</strong>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
              renderToleranceBadge(d.tolerance) +
              '<span class="badge">' + esc(d.recommendedChoice ? d.recommendedChoice.tier.toUpperCase() : "RECOMMENDED") + '</span>' +
            '</div>' +
          '</div>' +
          '<div style="color:var(--gc-text-primary);margin-top:6px;">' + esc(d.rationale) + '</div>' +
        '</div>';

        if (d.formulaMetadata) {
          html += '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Formula Bead Metadata (<code>provider-forge</code>)</strong>' +
              '<button type="button" class="btn" style="padding:3px 9px;font-size:0.74rem;" onclick="copyStampCmd(this)">Copy Stamp Cmd</button>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">' +
              '<code>gc.run_target=' + esc(fm["gc.run_target"]) + '</code>' +
              '<code>gc.provider=' + esc(fm["gc.provider"]) + '</code>' +
              '<code>gc.model=' + esc(fm["gc.model"]) + '</code>' +
              '<code>gc.tolerance=' + esc(fm["gc.tolerance"]) + '</code>' +
            '</div>' +
            (d.beadStampCommand ? '<div class="stamp-cmd" id="formula-stamp-cmd">' + esc(d.beadStampCommand) + '</div>' : '') +
          '</div>';
        }

        if (f) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Qualifying Free:</strong> <code>' + esc(f.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(f.suitabilityScore) + '/100</span> ' +
            '<span class="badge ' + (f.trainsOnData ? "copper" : "") + '">' + (f.trainsOnData ? "Trains: YES" : "Zero-Train") + '</span></span>' +
          '</div><div class="reset-sub">' + esc(f.readyNow ? "READY NOW • $0.00" : "Add key / waiting reset • $0.00") + '</div></div>';
        }
        if (s) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Subscription:</strong> <code>' + esc(s.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(s.suitabilityScore) + '/100</span> <span class="badge">Zero-Train</span></span>' +
          '</div><div class="reset-sub">' + esc(s.quotaStatus) + ' • city.toml provider: <code>' + esc(s.cityProvider) + '</code></div></div>';
        }
        if (p) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Paid API:</strong> <code>' + esc(p.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(p.suitabilityScore) + '/100</span> <span class="badge">Zero-Train</span></span>' +
          '</div><div class="reset-sub">' + esc(p.costSummary) + '</div></div>';
        }
        out.innerHTML = html;
      } catch (e) {
        out.textContent = "Failed to compute recommendation.";
      }
    }

    async function syncUpstreamModels() {
      const btn = document.getElementById("sync-models-btn");
      btn.textContent = "Syncing /models...";
      try {
        await fetch("/v1/models/sync", { method: "POST" });
        await refresh(false);
      } finally {
        btn.textContent = "Sync Provider Models";
      }
    }

    function clearAuditFilters() {
      document.getElementById("aud-filter-project").value = "";
      document.getElementById("aud-filter-job").value = "";
      document.getElementById("aud-filter-model").value = "";
      document.getElementById("aud-filter-tolerance").value = "";
      loadAuditLog();
    }

    async function loadAuditLog() {
      const proj = document.getElementById("aud-filter-project").value.trim();
      const job = document.getElementById("aud-filter-job").value.trim();
      const mod = document.getElementById("aud-filter-model").value.trim();
      const tol = document.getElementById("aud-filter-tolerance").value.trim();
      const qs = new URLSearchParams({ limit: "60" });
      if (proj) qs.set("project", proj);
      if (job) qs.set("job", job);
      if (mod) qs.set("model", mod);
      if (tol) qs.set("tolerance", tol);

      try {
        const r = await fetch("/v1/audit?" + qs.toString());
        const d = await r.json();
        document.getElementById("audit-count-badge").textContent = fmtNum(d.totalMatched) + " audited calls";

        const pWrap = document.getElementById("audit-projects-wrap");
        if (d.byProject && d.byProject.length > 0) {
          pWrap.innerHTML =
            '<div class="card-sub" style="margin-bottom:6px;"><strong>Per-Project Summary (click project to filter):</strong></div>' +
            '<div style="overflow-x:auto;"><table><thead><tr><th>Project / Rig</th><th>Jobs</th><th>Calls</th><th>Tokens (In/Out)</th><th>Models Used</th><th>Data-Training Exposure</th><th>Paid Spend</th></tr></thead><tbody>' +
            d.byProject.map((p) => {
              const expBadge = p.trainedOnDataRequests > 0
                ? '<span class="badge copper">' + p.trainedOnDataRequests + ' trained / ' + p.zeroTrainRequests + ' zero-train</span>'
                : '<span class="badge">100% Zero-Train (' + p.zeroTrainRequests + ')</span>';
              return '<tr>' +
                '<td><a href="#" onclick="document.getElementById(\\'aud-filter-project\\').value=\\'' + esc(p.project) + '\\';loadAuditLog();return false;"><strong>' + esc(p.project) + '</strong></a></td>' +
                '<td>' + esc(p.jobsCount) + '</td>' +
                '<td>' + esc(p.requests) + '</td>' +
                '<td>' + fmtNum(p.tokensIn) + ' / ' + fmtNum(p.tokensOut) + '</td>' +
                '<td>' + (p.modelsUsed || []).map((m) => '<code>' + esc(m) + '</code>').join(" ") + '</td>' +
                '<td>' + expBadge + '</td>' +
                '<td style="color:var(--gc-emerald);font-family:var(--gc-font-mono);">$' + Number(p.costUsd || 0).toFixed(4) + '</td>' +
              '</tr>';
            }).join("") +
            '</tbody></table></div>';
        } else {
          pWrap.innerHTML = "";
        }

        const tbody = document.getElementById("audit-tbody");
        if (!d.entries || d.entries.length === 0) {
          tbody.innerHTML = '<tr><td colspan="11" style="color:var(--gc-text-muted);">No matching audit records yet. Send a request via kilo-gc or /v1/chat/completions to see live project, quality gate &amp; plain-English rationale tracking.</td></tr>';
          return;
        }
        tbody.innerHTML = d.entries.map((e) => {
          const tLocal = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          const modStr = e.compositeModel || e.requestedModel || "-";
          const statusWarn = e.status !== "ok" ? ' <span class="badge danger">' + esc(e.errorCode || e.status) + '</span>' : '';
          const tierBadge = e.tier === "paid-api"
            ? '<span class="badge info">paid-api</span>'
            : '<span class="badge">free ($0)</span>';
          const trBadge = e.trainsOnData
            ? '<span class="badge copper">Trains: YES</span>'
            : '<span class="badge">Zero-Train</span>';
          const tolBadge = renderToleranceBadge(e.tolerance);
          const rationaleText = e.rationale || (e.status === "ok" ? "Routed via free-token waterfall" : (e.errorCode || e.status));
          const costNum = Number(e.costUsd || 0);
          return '<tr>' +
            '<td style="white-space:nowrap;font-family:var(--gc-font-mono);font-size:0.76rem;">' + esc(tLocal) + '</td>' +
            '<td><strong>' + esc(e.project) + '</strong></td>' +
            '<td><code>' + esc(e.job) + '</code></td>' +
            '<td class="reset-sub">' + esc(e.agent) + '</td>' +
            '<td><code>' + esc(modStr) + '</code>' + statusWarn + '</td>' +
            '<td>' + tolBadge + '</td>' +
            '<td class="rationale-cell">' + esc(rationaleText) + '</td>' +
            '<td style="white-space:nowrap;">' + tierBadge + ' ' + trBadge + '</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;">' + esc(e.latencyMs) + 'ms</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;">' + fmtNum(e.tokensIn) + '/' + fmtNum(e.tokensOut) + '</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;color:' + (costNum === 0 ? 'var(--gc-emerald)' : 'var(--gc-amber)') + ';">$' + costNum.toFixed(4) + '</td>' +
          '</tr>';
        }).join("");
      } catch (e) {
        // ignore transient fetch failure
      }
    }

    function renderFromLatest() {
      if (!latestData) return;
      const d = latestData;
      const nowMs = Date.now();

      renderInflight(d.inflightRequests, nowMs);
      if (d.discoveryLastSyncedAt) {
        document.getElementById("discovery-sub").textContent =
          "Catalog verified upstream: " + new Date(d.discoveryLastSyncedAt).toLocaleTimeString();
      }

      const utcCd = fmtCountdownMs(d.policy.nextUtcResetAtMs, nowMs);
      document.getElementById("utc-pill").textContent =
        "UTC Day: " + d.policy.utcDate + (utcCd ? " • 00:00 UTC in " + utcCd : "");

      const pb = d.paidBudget || { enabled: false, dailyCapUsd: 0, spentTodayUsd: 0 };
      const policyBadge = document.getElementById("policy-badge");
      const paidVal = document.getElementById("paid-spend-val");
      const paidSub = document.getElementById("paid-spend-sub");
      const paidBar = document.getElementById("paid-bar");

      if (pb.enabled) {
        policyBadge.textContent = "OPTIMUM MIX • PAID CAP $" + pb.dailyCapUsd.toFixed(2) + "/DAY";
        policyBadge.className = "badge info";
        paidVal.textContent = "$" + pb.spentTodayUsd.toFixed(4) + " / $" + pb.dailyCapUsd.toFixed(2);
        paidBar.style.width = Math.min(100, (pb.spentTodayUsd / pb.dailyCapUsd) * 100).toFixed(1) + "%";
        paidSub.textContent = "$" + pb.remainingTodayUsd.toFixed(4) + " remaining today before auto-cutoff";
      } else {
        policyBadge.textContent = "ONLINE • STRICT $0.00 ONLY";
        policyBadge.className = "badge";
        paidVal.textContent = "$0.0000";
        paidBar.style.width = "0%";
        paidSub.textContent = "All paid API models blocked pre-flight (HTTP 403)";
      }

      const used = d.cloudflare.neuronsUsedToday;
      const cap = d.cloudflare.neuronWatermarkCap;
      document.getElementById("cf-neurons").textContent = used + " / " + cap;
      const barEl = document.getElementById("cf-bar");
      barEl.style.width = Math.min(100, (used / cap) * 100).toFixed(1) + "%";
      if (used >= cap) barEl.classList.add("exhausted");
      else barEl.classList.remove("exhausted");

      const cfCd = fmtCountdownMs(d.cloudflare.resetsAtMs, nowMs);
      const cfLocal = fmtLocalClock(d.cloudflare.resetsAtMs);
      document.getElementById("cf-reset-sub").textContent =
        (used >= cap ? "10k exhausted — resets in " : "Resets in ") +
        (cfCd || d.cloudflare.resetsInHuman) +
        (cfLocal ? " (" + cfLocal + " / 00:00 UTC)" : " (00:00 UTC)");

      const gwEl = document.getElementById("cf-gw");
      const gwSub = document.getElementById("cf-gw-sub");
      if (d.cloudflare.gatewayRoutingReady) {
        gwEl.textContent = d.cloudflare.gatewayId;
        gwEl.style.color = "var(--gc-emerald)";
        gwSub.textContent = "Edge caching & cf-aig-authorization active";
      } else {
        gwEl.textContent = "Direct Mode";
        gwEl.style.color = "var(--gc-amber)";
        gwSub.textContent = "Run freerouter add-key cloudflare for gas-city-gw";
      }

      const readyProviders = d.providers.filter((p) => p.configured && p.cooldownRemainingSec === 0).length;
      const cfgProviders = d.providers.filter((p) => p.configured).length;
      document.getElementById("req-summary-inline").innerHTML =
        esc(d.totalsToday.requests) + " reqs • " +
        esc(d.totalsToday.failovers) + " failovers • " +
        esc(d.totalsToday.cacheHits) + " cache hits • <strong>" +
        readyProviders + " ready</strong> (" + cfgProviders + "/" + d.providers.length + " configured)";

      renderSubscriptions(d.accounts, pb, nowMs);
      renderPolicies(d.projectPolicies);

      const rows = d.providers.map((p) => {
        let badge = '<span class="badge warn">MISSING KEY</span>';
        if (p.configured) {
          if (p.quotaExhaustedUntilReset) {
            badge = '<span class="badge danger">DAILY CAP REACHED</span>';
          } else if (p.cooldownRemainingSec > 0) {
            const liveCd = fmtCountdownMs(p.nextResetAtMs, nowMs) || (p.cooldownRemainingSec + "s");
            badge = '<span class="badge copper">COOLDOWN ' + esc(liveCd) + '</span>';
          } else {
            badge = '<span class="badge">READY</span>';
          }
        }
        const trainBadge = p.trainsOnData
          ? '<span class="badge copper">' + esc(p.trainsOnDataBadge || "YES (Free Tier)") + '</span>'
          : '<span class="badge">' + esc(p.trainsOnDataBadge || "NO (Zero-Train)") + '</span>';
        const hasCritModel = Array.isArray(p.models) && p.models.some((m) => m.criticalEligible);
        const critSeal = hasCritModel
          ? ' <span class="badge critical" title="Has frontier / ≥70B model eligible for Critical τ=0 gate">τ=0 Ready</span>'
          : '';
        const trainCell =
          trainBadge +
          '<div class="reset-sub" style="margin-top:4px;max-width:210px;">' +
          esc(p.dataPolicyNote || "") +
          '</div>';

        let modelCell = "";
        if (p.lastUsedModel) {
          modelCell +=
            '<div><span class="badge" style="margin-right:5px;">LIVE</span><code>' +
            esc(p.lastUsedModel) +
            '</code></div>';
        }
        const sameRingModel = p.activeCodingModel === p.activePatrolModel;
        if (sameRingModel && p.activeCodingModel) {
          modelCell += '<div class="reset-sub" style="margin-top:4px;">Default: <code>' + esc(p.activeCodingModel) + '</code>' + critSeal + '</div>';
        } else {
          modelCell +=
            '<div class="reset-sub" style="margin-top:4px;">' +
            (p.activeCodingModel ? 'Code: <code>' + esc(p.activeCodingModel) + '</code>' + critSeal + '<br/>' : '') +
            (p.activePatrolModel ? 'Patrol: <code>' + esc(p.activePatrolModel) + '</code>' : '') +
            '</div>';
        }

        let resetCell = "";
        if (p.nextResetAtMs) {
          const cdStr = fmtCountdownMs(p.nextResetAtMs, nowMs);
          const locStr = fmtLocalClock(p.nextResetAtMs);
          resetCell =
            '<div class="reset-main">in ' + esc(cdStr) + '</div>' +
            '<div class="reset-sub">' + esc(locStr ? locStr + " • " : "") + esc(p.resetScheduleLabel || "") + '</div>';
        } else {
          resetCell =
            '<div class="reset-main">Rolling window</div>' +
            '<div class="reset-sub">' + esc(p.resetScheduleLabel || "") + '</div>';
        }

        return "<tr>" +
          "<td>" +
            "<a href=\\"" + esc(p.signupUrl) + "\\" target=\\"_blank\\" rel=\\"noopener\\"><strong>" + esc(p.name) + "</strong></a>" +
            "<div class=\\"reset-sub\\" style=\\"margin-top:3px;\\"><code>" + esc(p.authMode) + "</code> • " + esc(p.freeQuotaSummary) + "</div>" +
          "</td>" +
          "<td>" + modelCell + "</td>" +
          "<td>" + trainCell + "</td>" +
          "<td>" + badge + "</td>" +
          "<td>" + resetCell + "</td>" +
          "<td style=\\"font-family:var(--gc-font-mono);\\">" + esc(p.requestsToday) + "</td>" +
          "<td style=\\"font-family:var(--gc-font-mono);\\">" + esc(p.tokensInToday) + " / " + esc(p.tokensOutToday) + "</td>" +
          "</tr>";
      }).join("");
      document.getElementById("providers-tbody").innerHTML = rows;
    }

    async function refresh(force) {
      const btn = document.getElementById("refresh-btn");
      try {
        if (force && btn) btn.textContent = "Refreshing...";
        const r = await fetch(force ? "/v1/status?refresh=1" : "/v1/status");
        latestData = await r.json();
        renderFromLatest();
      } catch (e) {
        document.getElementById("utc-pill").textContent = "Reconnecting...";
      } finally {
        if (btn) btn.textContent = "Refresh Quotas";
      }
    }

    async function pollInflightFast() {
      try {
        const r = await fetch("/v1/inflight");
        const d = await r.json();
        if (latestData) {
          latestData.inflightRequests = d.inflight || [];
          renderInflight(latestData.inflightRequests, Date.now());
        }
      } catch (e) {}
    }

    syncThemeButtonLabel();
    refresh(false).then(() => {
      loadRecommendation();
      loadAuditLog();
    });
    setInterval(() => { refresh(false); loadAuditLog(); }, 5000);
    setInterval(pollInflightFast, 2000);
    setInterval(renderFromLatest, 1000);
  </script>
</body>
</html>`;
}
