// src/dashboard.mjs — Live Browser Cockpit for gc-free-router v2.0 (http://127.0.0.1:4010/)
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router v2.0 • Gas City Model, Spend &amp; Policy Cockpit</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #131a27;
      --panel2: #0e1420;
      --border: #233047;
      --text: #e6edf7;
      --muted: #93a4bd;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #f87171;
      --blue: #38bdf8;
      --purple: #a78bfa;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 22px;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1260px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 16px;
    }
    h1 { font-size: 1.3rem; margin: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    h2 { font-size: 1.0rem; margin: 0 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .badge {
      font-size: 0.73rem;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(34, 197, 94, 0.15);
      color: var(--green);
      border: 1px solid rgba(34, 197, 94, 0.35);
      white-space: nowrap;
      display: inline-block;
    }
    .badge.warn {
      background: rgba(245, 158, 11, 0.15);
      color: var(--amber);
      border-color: rgba(245, 158, 11, 0.35);
    }
    .badge.danger {
      background: rgba(248, 113, 113, 0.15);
      color: var(--red);
      border-color: rgba(248, 113, 113, 0.35);
    }
    .badge.info {
      background: rgba(56, 189, 248, 0.14);
      color: var(--blue);
      border-color: rgba(56, 189, 248, 0.35);
    }
    .badge.purple {
      background: rgba(167, 139, 250, 0.15);
      color: var(--purple);
      border-color: rgba(167, 139, 250, 0.35);
    }
    button.btn, select.inp, input.inp {
      background: #172234;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 0.8rem;
    }
    button.btn { font-weight: 600; cursor: pointer; }
    button.btn:hover { border-color: var(--blue); color: var(--blue); }
    button.btn.primary { background: rgba(56, 189, 248, 0.16); border-color: rgba(56, 189, 248, 0.45); color: var(--blue); }
    .inflight-bar {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 16px;
      margin-bottom: 18px;
    }
    .inflight-bar.active {
      border-color: rgba(34, 197, 94, 0.55);
      box-shadow: 0 0 0 1px rgba(34, 197, 94, 0.2);
    }
    .dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--muted);
      margin-right: 7px;
    }
    .dot.live {
      background: var(--green);
      box-shadow: 0 0 8px var(--green);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(235px, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(460px, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 15px;
    }
    .sub-box {
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 10px 12px;
      margin-top: 8px;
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
    .card-label { font-size: 0.76rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .card-val { font-size: 1.4rem; font-weight: 700; margin-top: 5px; font-variant-numeric: tabular-nums; }
    .card-sub { font-size: 0.8rem; color: var(--muted); margin-top: 5px; }
    .bar {
      height: 8px;
      background: #1d273a;
      border-radius: 999px;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill { height: 100%; background: linear-gradient(90deg, var(--blue), var(--green)); width: 0%; transition: width 0.3s; }
    .bar-fill.low, .bar-fill.exhausted { background: linear-gradient(90deg, var(--amber), var(--red)); }
    table { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
    th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { color: var(--muted); font-weight: 600; font-size: 0.74rem; text-transform: uppercase; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: #0d1320;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      font-size: 0.79rem;
      color: var(--blue);
    }
    .reset-main { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }
    .reset-sub { font-size: 0.74rem; color: var(--muted); }
    pre {
      background: #0d1320;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px;
      overflow-x: auto;
      font-size: 0.79rem;
      margin: 8px 0 0;
    }
    a { color: var(--blue); text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>
          gc-free-router v2.0
          <span class="badge" id="policy-badge">ONLINE • FREE RINGS $0.00 LOCKED</span>
        </h1>
        <div class="card-sub">Gas City Optimum Model Mix: Free Daily Allowances + Paid APIs + Flat-Rate Subscriptions • Full Data-Training Transparency</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div id="utc-pill" class="badge info">Loading...</div>
        <button class="btn" id="sync-models-btn" onclick="syncUpstreamModels()">Sync Provider Models</button>
        <button class="btn primary" id="refresh-btn" onclick="refresh(true)">Refresh Quotas</button>
      </div>
    </header>

    <!-- Live In-Flight Active Calls Bar -->
    <div class="inflight-bar" id="inflight-panel">
      <div class="row-between">
        <div>
          <span class="dot" id="inflight-dot"></span>
          <strong id="inflight-title">Live In-Flight Model Calls: 0 active</strong>
        </div>
        <span class="reset-sub" id="discovery-sub">Auto-tagged by Project (Rig), Job (Bead ID) &amp; Agent Role</span>
      </div>
      <div id="inflight-list"></div>
    </div>

    <!-- Top KPI Row -->
    <div class="grid">
      <div class="card">
        <div class="card-label">Router Paid API Spend Today</div>
        <div class="card-val" id="paid-spend-val" style="color: var(--green)">$0.0000</div>
        <div class="bar"><div class="bar-fill" id="paid-bar"></div></div>
        <div class="card-sub" id="paid-spend-sub">$0.00 strict mode (paid models locked)</div>
      </div>
      <div class="card">
        <div class="card-label">Cloudflare Free Neurons (UTC Day)</div>
        <div class="card-val" id="cf-neurons">0 / 9,500</div>
        <div class="bar"><div class="bar-fill" id="cf-bar"></div></div>
        <div class="card-sub" id="cf-reset-sub">Resets at 00:00 UTC</div>
      </div>
      <div class="card">
        <div class="card-label">Cloudflare AI Gateway</div>
        <div class="card-val" id="cf-gw">Checking...</div>
        <div class="card-sub" id="cf-gw-sub">1h edge prompt cache + unified analytics</div>
      </div>
      <div class="card">
        <div class="card-label">Gas City Subscription Value Covered</div>
        <div class="card-val" id="gc-ledger-val" style="color: var(--purple)">$0.00</div>
        <div class="card-sub" id="gc-ledger-sub">From .gc/usage.jsonl list-price equivalent</div>
      </div>
    </div>

    <!-- Subscriptions & OpenRouter Cockpit -->
    <div class="grid-3">
      <div class="card">
        <h2><span>Gemini / Antigravity Subscription</span><span class="badge info" id="agy-badge">agy</span></h2>
        <div id="agy-body" class="card-sub">Polling <code>agy usage --json</code>...</div>
      </div>
      <div class="card">
        <h2><span>Claude &amp; ChatGPT Subscriptions</span><span class="badge purple">CLI Plans</span></h2>
        <div id="cli-subs-body" class="card-sub">Polling <code>claude</code> &amp; <code>codex</code>...</div>
      </div>
      <div class="card">
        <h2><span>OpenRouter &amp; Paid Token Credits</span><span class="badge warn" id="or-badge">Checking</span></h2>
        <div id="or-body" class="card-sub">Checking OpenRouter key &amp; credit balance...</div>
      </div>
    </div>

    <!-- Role & Task Recommender + Per-Project Policy Manager -->
    <div class="grid-2">
      <div class="card">
        <h2>
          <span>Role &amp; Task Model Recommender (Free vs Subscription vs Paid API)</span>
          <span class="badge info">Suitability Engine</span>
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
          <label style="font-size:0.79rem;color:var(--muted);display:flex;align-items:center;gap:5px;">
            <input type="checkbox" id="rec-notrain" onchange="loadRecommendation()" />
            Zero-Train Only
          </label>
        </div>
        <div id="rec-output" class="card-sub">Computing live suitability scores...</div>
      </div>

      <div class="card">
        <h2>
          <span>Per-Project Exclusive Tier &amp; Data-Training Policies</span>
          <span class="badge purple">Project Guardrails</span>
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
          <label style="font-size:0.79rem;color:var(--muted);display:flex;align-items:center;gap:5px;">
            <input type="checkbox" id="pol-notrain" />
            Block Data-Training
          </label>
          <button class="btn primary" onclick="saveProjectPolicy()">Save Policy</button>
        </div>
        <div id="policies-output" class="card-sub">No custom project overrides yet (all projects using Optimum Mix).</div>
      </div>
    </div>

    <!-- 11-Provider Free-Token Waterfall Table -->
    <div class="card" style="margin-bottom: 18px;">
      <h2>
        <span>11-Provider Free-Token Waterfall, Active Models &amp; Data-Training Transparency</span>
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

    <!-- Per-Project & Per-Job Audit Rollups + Filterable History -->
    <div class="card" style="margin-bottom: 18px;">
      <h2>
        <span>Audit History by Project, Job (Bead ID) &amp; Model</span>
        <span class="badge info" id="audit-count-badge">0 logged calls</span>
      </h2>
      <div id="audit-projects-wrap" style="margin-bottom: 14px;"></div>

      <div class="controls">
        <input class="inp" id="aud-filter-project" placeholder="Filter by Project (e.g. Gas_City_Tutor)" oninput="loadAuditLog()" />
        <input class="inp" id="aud-filter-job" placeholder="Filter by Job / Bead (e.g. gct-429)" oninput="loadAuditLog()" />
        <input class="inp" id="aud-filter-model" placeholder="Filter by Provider/Model" oninput="loadAuditLog()" />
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
              <th>Tier</th>
              <th>Trains?</th>
              <th>Latency</th>
              <th>Tokens</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody id="audit-tbody">
            <tr><td colspan="10" style="color:var(--muted);">No audited model calls yet.</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    let latestData = null;

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString();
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
          ? '<span class="badge warn">Trains: YES</span>'
          : '<span class="badge info">Trains: NO</span>';
        return '<div class="sub-box row-between">' +
          '<div>' +
            '<span class="badge purple">' + esc(it.project) + '</span> ' +
            '<code>' + esc(it.job) + '</code> • ' +
            '<span class="reset-sub">' + esc(it.agent) + '</span> → ' +
            '<strong><code>' + esc(mod) + '</code></strong>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            trainBadge +
            '<span class="badge">' + esc(elapsedSec) + 's</span>' +
          '</div>' +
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
                esc(claude.loggedIn ? "ACTIVE • " + plan + " • NO-TRAIN" : "LOGGED OUT") +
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
              '<span class="badge ' + (codex.loggedIn ? "info" : "warn") + '">' +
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
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Key Spend</strong><span class="badge info">Today $' +
            esc(ks.usageDailyUsd.toFixed(4)) + '</span></div>' +
            '<div class="reset-sub">7d: $' + esc(ks.usageWeeklyUsd.toFixed(4)) + ' • Month: $' + esc(ks.usageMonthlyUsd.toFixed(4)) + '</div></div>';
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
            ? '<span class="badge purple">SUBSCRIPTION ONLY (' + esc(p.preferredSubscription || "agy") + ')</span>'
            : p.mode === "paid-api-only"
              ? '<span class="badge info">PAID API ONLY</span>'
              : '<span class="badge info">OPTIMUM MIX</span>';
        const trainBadge = p.requireNoDataTraining
          ? '<span class="badge info">ZERO-TRAIN LOCKED</span>'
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

    async function loadRecommendation() {
      const role = document.getElementById("rec-role").value;
      const task = document.getElementById("rec-task").value;
      const noTrain = document.getElementById("rec-notrain").checked ? "1" : "0";
      const out = document.getElementById("rec-output");
      try {
        const r = await fetch("/v1/recommend?role=" + encodeURIComponent(role) + "&task=" + encodeURIComponent(task) + "&noTrain=" + noTrain);
        const d = await r.json();
        const c = d.comparison || {};
        const f = c.bestFreeReadyNow || c.bestFreeOverall;
        const s = c.bestSubscriptionReadyNow;
        const p = c.bestPaidApi;

        let html = '<div class="sub-box" style="border-color:rgba(34,197,94,0.4);">' +
          '<div class="row-between"><strong>Optimum Mix Verdict</strong><span class="badge">' + esc(d.recommendedChoice ? d.recommendedChoice.tier.toUpperCase() : "RECOMMENDED") + '</span></div>' +
          '<div style="color:var(--text);margin-top:4px;">' + esc(d.rationale) + '</div>' +
        '</div>';

        if (f) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Free:</strong> <code>' + esc(f.id) + '</code></span>' +
            '<span><span class="badge">' + esc(f.suitabilityScore) + '/100</span> ' +
            '<span class="badge ' + (f.trainsOnData ? "warn" : "info") + '">' + (f.trainsOnData ? "Trains: YES" : "Trains: NO") + '</span></span>' +
          '</div><div class="reset-sub">' + esc(f.readyNow ? "READY NOW • $0.00" : "Add key / waiting reset • $0.00") + '</div></div>';
        }
        if (s) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Subscription:</strong> <code>' + esc(s.id) + '</code></span>' +
            '<span><span class="badge purple">' + esc(s.suitabilityScore) + '/100</span> <span class="badge info">Trains: NO</span></span>' +
          '</div><div class="reset-sub">' + esc(s.quotaStatus) + ' • city.toml provider: <code>' + esc(s.cityProvider) + '</code></div></div>';
        }
        if (p) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Paid API:</strong> <code>' + esc(p.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(p.suitabilityScore) + '/100</span> <span class="badge info">Trains: NO</span></span>' +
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
      loadAuditLog();
    }

    async function loadAuditLog() {
      const proj = document.getElementById("aud-filter-project").value.trim();
      const job = document.getElementById("aud-filter-job").value.trim();
      const mod = document.getElementById("aud-filter-model").value.trim();
      const qs = new URLSearchParams({ limit: "60" });
      if (proj) qs.set("project", proj);
      if (job) qs.set("job", job);
      if (mod) qs.set("model", mod);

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
                ? '<span class="badge warn">' + p.trainedOnDataRequests + ' trained / ' + p.zeroTrainRequests + ' zero-train</span>'
                : '<span class="badge info">100% Zero-Train (' + p.zeroTrainRequests + ')</span>';
              return '<tr>' +
                '<td><a href="#" onclick="document.getElementById(\\'aud-filter-project\\').value=\\'' + esc(p.project) + '\\';loadAuditLog();return false;"><strong>' + esc(p.project) + '</strong></a></td>' +
                '<td>' + esc(p.jobsCount) + '</td>' +
                '<td>' + esc(p.requests) + '</td>' +
                '<td>' + fmtNum(p.tokensIn) + ' / ' + fmtNum(p.tokensOut) + '</td>' +
                '<td>' + (p.modelsUsed || []).map((m) => '<code>' + esc(m) + '</code>').join(" ") + '</td>' +
                '<td>' + expBadge + '</td>' +
                '<td>$' + Number(p.costUsd || 0).toFixed(4) + '</td>' +
              '</tr>';
            }).join("") +
            '</tbody></table></div>';
        } else {
          pWrap.innerHTML = "";
        }

        const tbody = document.getElementById("audit-tbody");
        if (!d.entries || d.entries.length === 0) {
          tbody.innerHTML = '<tr><td colspan="10" style="color:var(--muted);">No matching audit records yet. Send a request via kilo-gc or /v1/chat/completions to see live project/job tracking.</td></tr>';
          return;
        }
        tbody.innerHTML = d.entries.map((e) => {
          const tLocal = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          const modStr = e.compositeModel || e.requestedModel || "-";
          const statusWarn = e.status !== "ok" ? ' <span class="badge danger">' + esc(e.errorCode || e.status) + '</span>' : '';
          const tierBadge = e.tier === "paid-api"
            ? '<span class="badge purple">paid-api</span>'
            : '<span class="badge">free ($0)</span>';
          const trBadge = e.trainsOnData
            ? '<span class="badge warn">YES</span>'
            : '<span class="badge info">NO</span>';
          return '<tr>' +
            '<td style="white-space:nowrap;">' + esc(tLocal) + '</td>' +
            '<td><strong>' + esc(e.project) + '</strong></td>' +
            '<td><code>' + esc(e.job) + '</code></td>' +
            '<td class="reset-sub">' + esc(e.agent) + '</td>' +
            '<td><code>' + esc(modStr) + '</code>' + statusWarn + '</td>' +
            '<td>' + tierBadge + '</td>' +
            '<td>' + trBadge + '</td>' +
            '<td>' + esc(e.latencyMs) + 'ms</td>' +
            '<td>' + fmtNum(e.tokensIn) + '/' + fmtNum(e.tokensOut) + '</td>' +
            '<td>$' + Number(e.costUsd || 0).toFixed(4) + '</td>' +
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
        gwEl.style.color = "var(--green)";
        gwSub.textContent = "Edge caching & cf-aig-authorization active";
      } else {
        gwEl.textContent = "Direct Mode";
        gwEl.style.color = "var(--amber)";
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
            badge = '<span class="badge warn">COOLDOWN ' + esc(liveCd) + '</span>';
          } else {
            badge = '<span class="badge">READY</span>';
          }
        }
        const trainBadge = p.trainsOnData
          ? '<span class="badge warn">' + esc(p.trainsOnDataBadge || "YES (Free Tier)") + '</span>'
          : '<span class="badge info">' + esc(p.trainsOnDataBadge || "NO (Zero-Train)") + '</span>';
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
          modelCell += '<div class="reset-sub" style="margin-top:4px;">Default: <code>' + esc(p.activeCodingModel) + '</code></div>';
        } else {
          modelCell +=
            '<div class="reset-sub" style="margin-top:4px;">' +
            (p.activeCodingModel ? 'Code: <code>' + esc(p.activeCodingModel) + '</code><br/>' : '') +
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
          "<td>" + esc(p.requestsToday) + "</td>" +
          "<td>" + esc(p.tokensInToday) + " / " + esc(p.tokensOutToday) + "</td>" +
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
