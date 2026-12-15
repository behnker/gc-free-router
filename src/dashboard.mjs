// src/dashboard.mjs — Zero-dependency live browser dashboard for http://127.0.0.1:4010/
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router • Gas City $0 Token Waterfall</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #131a27;
      --border: #233047;
      --text: #e6edf7;
      --muted: #93a4bd;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #f87171;
      --blue: #38bdf8;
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
    .wrap { max-width: 1180px; margin: 0 auto; }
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
    h1 { font-size: 1.35rem; margin: 0; display: flex; align-items: center; gap: 10px; }
    .badge {
      font-size: 0.75rem;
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
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .card-label { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .card-val { font-size: 1.45rem; font-weight: 700; margin-top: 6px; }
    .card-sub { font-size: 0.82rem; color: var(--muted); margin-top: 6px; }
    .bar {
      height: 8px;
      background: #1d273a;
      border-radius: 999px;
      overflow: hidden;
      margin-top: 10px;
    }
    .bar-fill { height: 100%; background: linear-gradient(90deg, var(--blue), var(--green)); width: 0%; transition: width 0.3s; }
    .bar-fill.exhausted { background: linear-gradient(90deg, var(--amber), var(--red)); }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.87rem;
    }
    th, td {
      text-align: left;
      padding: 10px 11px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th { color: var(--muted); font-weight: 600; font-size: 0.76rem; text-transform: uppercase; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: #0d1320;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      font-size: 0.81rem;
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
      font-size: 0.82rem;
      margin: 8px 0 0;
    }
    a { color: var(--blue); text-decoration: none; }
    a:hover { text-decoration: underline; }
    h2 { font-size: 1.02rem; margin: 0 0 12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>
          gc-free-router v1.0
          <span class="badge">ONLINE • STRICT $0.00 ONLY</span>
        </h1>
        <div class="card-sub">OpenAI-Compatible Endpoint: <code>http://127.0.0.1:4010/v1</code> • Live 1s countdowns + 5s telemetry sync</div>
      </div>
      <div id="utc-pill" class="badge info">Loading...</div>
    </header>

    <div class="grid">
      <div class="card">
        <div class="card-label">Guaranteed Spend Today</div>
        <div class="card-val" style="color: var(--green)">$0.000000</div>
        <div class="card-sub">Paid/unlisted models blocked pre-flight (HTTP 403)</div>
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
        <div class="card-label">Requests / Auto-Failovers Today</div>
        <div class="card-val" id="req-stats">0 / 0</div>
        <div class="card-sub" id="cache-stats">0 edge cache hits • 0/10 providers ready</div>
      </div>
    </div>

    <div class="card" style="margin-bottom: 20px;">
      <h2>10-Provider Free-Token Waterfall &amp; Live Quota Reset Timers</h2>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th>Auth</th>
              <th>Privacy</th>
              <th>State</th>
              <th>Next Quota Reset</th>
              <th>Reqs</th>
              <th>Tokens (In/Out)</th>
              <th>Free Quota / Guardrail</th>
            </tr>
          </thead>
          <tbody id="providers-tbody"></tbody>
        </table>
      </div>
    </div>

    <div class="grid">
      <div class="card">
        <h2>Virtual Capability Rings</h2>
        <div class="card-sub">Use these model IDs in <code>city.toml</code>, <code>kilo-gc</code>, or any OpenAI SDK client:</div>
        <pre>gc-free-coding   # Ring A: Polecats &amp; Refinery review
gc-free-patrol   # Ring B: Witness, Deacon &amp; Dogs
gc-free-private  # Private-safe providers only</pre>
      </div>
      <div class="card">
        <h2>Add Free Provider Keys (Terminal)</h2>
        <div class="card-sub">Keys are stored locally in <code>~/.config/kilo/.env</code> (<code>chmod 600</code>) and hot-reloaded automatically:</div>
        <pre>save-cloudflare-key              # 3-perm token + gas-city-gw
gc freerouter add-key groq
gc freerouter add-key google
gc freerouter add-key nvidia</pre>
      </div>
    </div>

    <div class="card">
      <h2>Recent Waterfall Routing Events</h2>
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

    function fmtCountdownMs(targetMs, nowMs) {
      if (!targetMs) return null;
      const sec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
      if (sec <= 0) return "resetting now...";
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m " + String(s).padStart(2, "0") + "s";
      if (m > 0) return m + "m " + String(s).padStart(2, "0") + "s";
      return s + "s";
    }

    function fmtLocalClock(targetMs) {
      if (!targetMs) return "";
      try {
        return new Date(targetMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " local";
      } catch {
        return "";
      }
    }

    function renderFromLatest() {
      if (!latestData) return;
      const d = latestData;
      const nowMs = Date.now();

      const utcCd = fmtCountdownMs(d.policy.nextUtcResetAtMs, nowMs);
      document.getElementById("utc-pill").textContent =
        "UTC Day: " + d.policy.utcDate + (utcCd ? " • 00:00 UTC in " + utcCd : "");

      const used = d.cloudflare.neuronsUsedToday;
      const cap = d.cloudflare.neuronWatermarkCap;
      document.getElementById("cf-neurons").textContent = used + " / " + cap;
      const barEl = document.getElementById("cf-bar");
      barEl.style.width = Math.min(100, (used / cap) * 100).toFixed(1) + "%";
      if (used >= cap) {
        barEl.classList.add("exhausted");
      } else {
        barEl.classList.remove("exhausted");
      }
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

      document.getElementById("req-stats").textContent =
        d.totalsToday.requests + " reqs / " + d.totalsToday.failovers + " failovers";
      const readyProviders = d.providers.filter((p) => p.configured && p.cooldownRemainingSec === 0).length;
      const cfgProviders = d.providers.filter((p) => p.configured).length;
      document.getElementById("cache-stats").innerHTML =
        esc(d.totalsToday.cacheHits) + " cache hits • <strong>" + readyProviders + " ready</strong> (" + cfgProviders + "/10 configured)";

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
        const privBadge = p.privacyTier === "private-safe"
          ? '<span class="badge info">private-safe</span>'
          : '<span class="badge warn">oss-only</span>';

        let resetCell = '<div class="reset-main">' + esc(p.resetScheduleLabel || "") + '</div>';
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
          "<td><a href=\\"" + esc(p.signupUrl) + "\\" target=\\"_blank\\" rel=\\"noopener\\"><strong>" + esc(p.name) + "</strong></a></td>" +
          "<td><code>" + esc(p.authMode) + "</code></td>" +
          "<td>" + privBadge + "</td>" +
          "<td>" + badge + "</td>" +
          "<td>" + resetCell + "</td>" +
          "<td>" + esc(p.requestsToday) + "</td>" +
          "<td>" + esc(p.tokensInToday) + " / " + esc(p.tokensOutToday) + "</td>" +
          "<td style=\\"color:var(--muted);font-size:0.79rem\\">" + esc(p.freeQuotaSummary) + "</td>" +
          "</tr>";
      }).join("");
      document.getElementById("providers-tbody").innerHTML = rows;

      if (d.recentEvents && d.recentEvents.length > 0) {
        document.getElementById("events-pre").textContent = d.recentEvents
          .slice()
          .reverse()
          .map((e) => e.at + " | " + e.requestedModel + " -> " + e.selected + " (attempts=" + e.attempts + ", in=" + e.tokensIn + ", out=" + e.tokensOut + ", cost=$0.00)")
          .join("\\n");
      }
    }

    async function refresh() {
      try {
        const r = await fetch("/v1/status");
        latestData = await r.json();
        renderFromLatest();
      } catch (e) {
        document.getElementById("utc-pill").textContent = "Reconnecting...";
      }
    }

    refresh();
    setInterval(refresh, 5000);
    setInterval(renderFromLatest, 1000);
  </script>
</body>
</html>`;
}
