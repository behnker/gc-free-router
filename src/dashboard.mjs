// src/dashboard.mjs — Live browser dashboard for http://127.0.0.1:4010/
// Displays Subscriptions (Gemini/AGY, Claude Max, ChatGPT/Codex), OpenRouter Credits & Paid Budget Cap,
// Gas City .gc/usage.jsonl value covered, and 11-Provider Free-Token Waterfall + live 1s reset countdowns.
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router • Subscriptions, Spend &amp; Free-Token Cockpit</title>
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
      padding: 24px;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1220px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 20px;
    }
    h1 { font-size: 1.32rem; margin: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    h2 { font-size: 1.02rem; margin: 0 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .badge {
      font-size: 0.74rem;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(34, 197, 94, 0.15);
      color: var(--green);
      border: 1px solid rgba(34, 197, 94, 0.35);
      white-space: nowrap;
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
    button.btn {
      background: #1a2538;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 0.8rem;
      font-weight: 600;
      cursor: pointer;
    }
    button.btn:hover { border-color: var(--blue); color: var(--blue); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(330px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .sub-box {
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 10px 12px;
      margin-top: 9px;
    }
    .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .card-label { font-size: 0.77rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .card-val { font-size: 1.42rem; font-weight: 700; margin-top: 6px; font-variant-numeric: tabular-nums; }
    .card-sub { font-size: 0.81rem; color: var(--muted); margin-top: 6px; }
    .bar {
      height: 8px;
      background: #1d273a;
      border-radius: 999px;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill { height: 100%; background: linear-gradient(90deg, var(--blue), var(--green)); width: 0%; transition: width 0.3s; }
    .bar-fill.low { background: linear-gradient(90deg, var(--amber), var(--red)); }
    .bar-fill.exhausted { background: linear-gradient(90deg, var(--amber), var(--red)); }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.86rem;
    }
    th, td {
      text-align: left;
      padding: 10px 11px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th { color: var(--muted); font-weight: 600; font-size: 0.75rem; text-transform: uppercase; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: #0d1320;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--blue);
    }
    .reset-main { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }
    .reset-sub { font-size: 0.75rem; color: var(--muted); }
    pre {
      background: #0d1320;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      overflow-x: auto;
      font-size: 0.81rem;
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
          gc-free-router v1.2
          <span class="badge" id="policy-badge">ONLINE • FREE RINGS $0.00 LOCKED</span>
        </h1>
        <div class="card-sub">OpenAI Proxy: <code>http://127.0.0.1:4010/v1</code> • Subscriptions + OpenRouter Spend + 11-Vendor Free Waterfall</div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;">
        <div id="utc-pill" class="badge info">Loading...</div>
        <button class="btn" id="refresh-btn" onclick="refresh(true)">Refresh Quotas</button>
      </div>
    </header>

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
        <h2>
          <span>Gemini / Antigravity Subscription</span>
          <span class="badge info" id="agy-badge">agy</span>
        </h2>
        <div id="agy-body" class="card-sub">Polling <code>agy usage --json</code>...</div>
      </div>

      <div class="card">
        <h2>
          <span>Claude &amp; ChatGPT Subscriptions</span>
          <span class="badge purple">CLI Plans</span>
        </h2>
        <div id="cli-subs-body" class="card-sub">Polling <code>claude</code> &amp; <code>codex</code>...</div>
      </div>

      <div class="card">
        <h2>
          <span>OpenRouter &amp; Paid Token Credits</span>
          <span class="badge warn" id="or-badge">Checking</span>
        </h2>
        <div id="or-body" class="card-sub">Checking OpenRouter key &amp; credit balance...</div>
      </div>
    </div>

    <!-- Free-Token Waterfall Table -->
    <div class="card" style="margin-bottom: 20px;">
      <h2>
        <span>Free-Token Waterfall Providers &amp; Live Quota Reset Timers</span>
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

    <div class="grid">
      <div class="card">
        <h2>Virtual Capability Rings</h2>
        <div class="card-sub">Use these model IDs in <code>city.toml</code>, <code>kilo-gc</code>, or any OpenAI client:</div>
        <pre>gc-free-coding   # $0 Ring A: Polecats &amp; Refinery review
gc-free-patrol   # $0 Ring B: Witness, Deacon &amp; Dogs
gc-free-private  # $0 Privacy Ring: private-safe only
gc-paid-budget   # Opt-in OpenRouter ring (requires set-budget)</pre>
      </div>
      <div class="card">
        <h2>Manage Keys &amp; Paid Budget Cap (Terminal)</h2>
        <div class="card-sub">Keys live in <code>~/.config/kilo/.env</code> (<code>chmod 600</code>) and hot-reload automatically:</div>
        <pre>gc freerouter add-key openrouter   # Track credits + :free + paid
gc freerouter set-budget 2.00      # Cap paid spend at $2.00/day
gc freerouter set-budget 0         # Lock strict $0.00-only mode
gc freerouter add-key groq         # Add free Groq LPU tier</pre>
      </div>
    </div>

    <div class="card">
      <h2>Recent Router Events</h2>
      <pre id="events-pre">No requests routed yet today.</pre>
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

    function renderSubscriptions(accounts, paidBudget, nowMs) {
      if (!accounts) return;
      const subs = accounts.subscriptions || [];
      const agy = subs.find((s) => s.provider === "antigravity");
      const claude = subs.find((s) => s.provider === "claude");
      const codex = subs.find((s) => s.provider === "codex");

      // 1. Antigravity / Gemini Card
      const agyBadge = document.getElementById("agy-badge");
      const agyBody = document.getElementById("agy-body");
      if (agy && agy.loggedIn) {
        agyBadge.textContent = "LIVE QUOTA";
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
                '<div class="reset-sub" style="margin-top:6px;">' +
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

      // 2. Claude & Codex Card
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
                esc(claude.loggedIn ? "ACTIVE • " + plan : "LOGGED OUT") +
              '</span>' +
            '</div>' +
            '<div class="reset-sub" style="margin-top:6px;">' +
              '<strong>5h window:</strong> ' + fmtNum(b.turns5h) + ' turns (' + fmtNum((b.tokensIn5h || 0) + (b.tokensOut5h || 0)) + ' in/out + ' + fmtNum(b.cacheRead5h) + ' cache)<br/>' +
              '<strong>7d window:</strong> ' + fmtNum(b.turns7d) + ' turns (' + fmtNum((b.tokensIn7d || 0) + (b.tokensOut7d || 0)) + ' in/out + ' + fmtNum(b.cacheRead7d) + ' cache)<br/>' +
              '<em>Tip: run <code>/usage</code> inside interactive <code>claude</code> for exact % bar.</em>' +
            '</div>' +
          '</div>';
      }
      if (codex) {
        const cb = codex.localBurn || {};
        let winLine = "";
        if (codex.primaryWindow && codex.primaryWindow.used_percent != null) {
          const left = Math.max(0, 100 - Number(codex.primaryWindow.used_percent)).toFixed(0);
          winLine = 'Live window: <strong>' + esc(left) + '% remaining</strong><br/>';
        }
        cliHtml +=
          '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Codex CLI (ChatGPT)</strong>' +
              '<span class="badge ' + (codex.loggedIn ? "info" : "warn") + '">' +
                esc(codex.loggedIn ? (codex.authMode || "LOGGED IN") : "LOGGED OUT") +
              '</span>' +
            '</div>' +
            '<div class="reset-sub" style="margin-top:6px;">' +
              winLine +
              '<strong>5h activity:</strong> ' + fmtNum(cb.sessions5h) + ' sessions (' + fmtNum(cb.tokens5h) + ' tok) • ' +
              '<strong>7d:</strong> ' + fmtNum(cb.sessions7d) + ' sessions (' + fmtNum(cb.tokens7d) + ' tok)<br/>' +
              '<em>Tip: run <code>/status</code> inside interactive <code>codex</code> for exact % bar.</em>' +
            '</div>' +
          '</div>';
      }
      cliBody.innerHTML = cliHtml || "No local subscription CLIs detected.";

      // 3. OpenRouter & Paid Credits Card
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
            '<div class="sub-box">' +
              '<div class="row-between">' +
                '<strong>Account Credit Balance</strong>' +
                '<span class="badge">$' + esc(acct.remainingUsd.toFixed(4)) + ' left</span>' +
              '</div>' +
              '<div class="reset-sub" style="margin-top:5px;">' +
                'Purchased: $' + esc(acct.totalCreditsUsd.toFixed(2)) + ' • Used: $' + esc(acct.totalUsageUsd.toFixed(4)) +
              '</div>' +
            '</div>';
        }
        if (ks) {
          orHtml +=
            '<div class="sub-box">' +
              '<div class="row-between">' +
                '<strong>Key Spend (' + esc(ks.label || "active key") + ')</strong>' +
                '<span class="badge info">' +
                  (ks.limitRemainingUsd != null ? ('$' + Number(ks.limitRemainingUsd).toFixed(4) + ' key cap left') : 'No key cap') +
                '</span>' +
              '</div>' +
              '<div class="reset-sub" style="margin-top:5px;">' +
                'Today: <strong>$' + esc(ks.usageDailyUsd.toFixed(4)) + '</strong> • ' +
                '7d: $' + esc(ks.usageWeeklyUsd.toFixed(4)) + ' • ' +
                'Month: $' + esc(ks.usageMonthlyUsd.toFixed(4)) +
              '</div>' +
            '</div>';
        }
        orHtml +=
          '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Router Paid Daily Cap</strong>' +
              '<span class="badge ' + (paidBudget.enabled ? "info" : "") + '">' +
                (paidBudget.enabled ? ('$' + paidBudget.dailyCapUsd.toFixed(2) + '/day cap') : 'LOCKED ($0 ONLY)') +
              '</span>' +
            '</div>' +
            '<div class="reset-sub" style="margin-top:5px;">' +
              'Change anytime via <code>gc freerouter set-budget &lt;usd&gt;</code>' +
            '</div>' +
          '</div>';
        orBody.innerHTML = orHtml;
      } else {
        orBadge.textContent = "NO KEY YET";
        orBadge.className = "badge warn";
        orBody.innerHTML =
          '<div class="sub-box">' +
            '<strong>Track OpenRouter Balance &amp; Spend</strong>' +
            '<div class="reset-sub" style="margin-top:6px;">' +
              '1. Run <code>gc freerouter add-key openrouter</code> to unlock live credit balance, daily/monthly USD tracking, and <code>:free</code> OpenRouter models.<br/>' +
              '2. Paid models stay <strong>blocked ($0.00)</strong> unless you explicitly set a daily cap: <code>gc freerouter set-budget 2.00</code>.' +
            '</div>' +
          '</div>';
      }

      // 4. Gas City usage.jsonl KPI card
      const gcl = accounts.gasCityLedger;
      if (gcl && gcl.available) {
        document.getElementById("gc-ledger-val").textContent =
          "$" + Number(gcl.totalEstListValueUsd || 0).toFixed(2);
        document.getElementById("gc-ledger-sub").textContent =
          "$" + Number(gcl.estListValueUsd24h || 0).toFixed(2) + " last 24h • " +
          fmtNum(gcl.totalInvocations) + " agent model runs";
      }
    }

    function renderFromLatest() {
      if (!latestData) return;
      const d = latestData;
      const nowMs = Date.now();

      const utcCd = fmtCountdownMs(d.policy.nextUtcResetAtMs, nowMs);
      document.getElementById("utc-pill").textContent =
        "UTC Day: " + d.policy.utcDate + (utcCd ? " • 00:00 UTC in " + utcCd : "");

      const pb = d.paidBudget || { enabled: false, dailyCapUsd: 0, spentTodayUsd: 0 };
      const policyBadge = document.getElementById("policy-badge");
      const paidVal = document.getElementById("paid-spend-val");
      const paidSub = document.getElementById("paid-spend-sub");
      const paidBar = document.getElementById("paid-bar");

      if (pb.enabled) {
        policyBadge.textContent = "FREE RINGS $0 + PAID CAP $" + pb.dailyCapUsd.toFixed(2) + "/DAY";
        policyBadge.className = "badge info";
        paidVal.textContent = "$" + pb.spentTodayUsd.toFixed(4) + " / $" + pb.dailyCapUsd.toFixed(2);
        paidBar.style.width = Math.min(100, (pb.spentTodayUsd / pb.dailyCapUsd) * 100).toFixed(1) + "%";
        paidSub.textContent = "$" + pb.remainingTodayUsd.toFixed(4) + " remaining today before auto-cutoff";
      } else {
        policyBadge.textContent = "ONLINE • STRICT $0.00 ONLY";
        policyBadge.className = "badge";
        paidVal.textContent = "$0.0000";
        paidBar.style.width = "0%";
        paidSub.textContent = "All paid models blocked pre-flight (HTTP 403)";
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
        gwSub.textContent = "Run save-cloudflare-key to activate gas-city-gw";
      }

      const readyProviders = d.providers.filter((p) => p.configured && p.cooldownRemainingSec === 0).length;
      const cfgProviders = d.providers.filter((p) => p.configured).length;
      document.getElementById("req-summary-inline").innerHTML =
        esc(d.totalsToday.requests) + " reqs • " +
        esc(d.totalsToday.failovers) + " failovers • " +
        esc(d.totalsToday.cacheHits) + " cache hits • <strong>" +
        readyProviders + " ready</strong> (" + cfgProviders + "/" + d.providers.length + " configured)";

      renderSubscriptions(d.accounts, pb, nowMs);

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
          modelCell +=
            '<div class="reset-sub" style="margin-top:4px;">Default: <code>' +
            esc(p.activeCodingModel) +
            '</code></div>';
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

      if (d.recentEvents && d.recentEvents.length > 0) {
        document.getElementById("events-pre").textContent = d.recentEvents
          .slice()
          .reverse()
          .map((e) => e.at + " | " + e.requestedModel + " -> " + e.selected + " (attempts=" + e.attempts + ", in=" + e.tokensIn + ", out=" + e.tokensOut + ", cost=$" + Number(e.costUsd || 0).toFixed(6) + ")")
          .join("\\n");
      }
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

    refresh(false);
    setInterval(() => refresh(false), 5000);
    setInterval(renderFromLatest, 1000);
  </script>
</body>
</html>`;
}
