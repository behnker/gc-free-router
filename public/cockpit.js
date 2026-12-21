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
        title: "Critical (τ=0) — Top-tier only",
        body: "Only top-tier models may answer. In practice, the model name must contain 70b/120b/405b/550b, R1, Kimi-K3, Opus, Sonnet, GPT-5, Gemini-2.5-Pro, DeepSeek-V4 (non-flash), DeepSeek-chat or Qwen3-coder, or be flagged top-tier in the catalog. If none is available, the request fails (HTTP 503) instead of silently using a smaller model. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Pass header 'x-gc-tolerance: critical' or virtual model 'gc-critical' for ADRs, threat models, and security reviews."
      },
      "Strict": {
        title: "Strict (τ<0.02) — Prefer bigger models",
        body: "The router tries the bigger standard/frontier models first and moves small fast models to the end of the queue, but it will still use them if nothing else is free. The recommendation panel hides the fast models completely, so the router and the panel behave differently. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Use for careful work where a slightly slower but stronger model is worth it."
      },
      "Moderate": {
        title: "Moderate (τ<0.05, default) — No quality filter",
        body: "No quality filter. The router tries providers in its fixed priority order and uses the first one that has a key, is free and is not rate-limited. All current traffic uses this. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: This is the default for most work."
      },
      "Lenient": {
        title: "Lenient (τ<0.10) — Fast models OK",
        body: "Routing is identical to Moderate. Only the recommendation panel scores fast, cheap models a little higher. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Use for patrol/background work where cost matters more than quality."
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
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      btn.textContent = cur === "light" ? "Steampunk Night" : "Daylight Paper";
    }

    function toggleGcTheme() {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      const next = cur === "light" ? "dark" : "light";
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

    document.addEventListener("click", (ev) => {
      const link = ev.target && ev.target.closest ? ev.target.closest(".aud-project-link") : null;
      if (!link) return;
      ev.preventDefault();
      const el = document.getElementById("aud-filter-project");
      if (el) el.value = link.dataset.project || "";
      loadAuditLog();
    });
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
      const map = {
        critical: { key: "Critical τ=0", cls: "gc-badge gc-badge--accent", html: "🔒 Critical τ=0" },
        strict: { key: "Strict", cls: "gc-tag gc-tag--info", html: "Strict τ&lt;0.02" },
        lenient: { key: "Lenient", cls: "gc-tag", html: "Lenient τ&lt;0.10" },
        moderate: { key: "Moderate", cls: "gc-tag", html: "Moderate τ&lt;0.05" },
      };
      const m = map[t] || map.moderate;
      return '<button type="button" class="' + m.cls + ' jargon-term" data-jargon="' + esc(m.key) + '">' + m.html + '</button>';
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

    function fmtAge(ageSec) {
      const s = Number(ageSec || 0);
      if (s < 3600) return Math.max(1, Math.round(s / 60)) + "m";
      if (s < 86400) return Math.round(s / 3600) + "h";
      return Math.round(s / 86400) + "d";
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
          ? '<span class="gc-tag gc-tag--warning">Trains: YES</span>'
          : '<span class="gc-tag gc-tag--success">Zero-Train</span>';
        const tolBadge = renderToleranceBadge(it.tolerance);
        return '<div class="sub-box gold-trim">' +
          '<div class="row-between">' +
            '<div>' +
              '<span class="gc-tag gc-tag--info">' + esc(it.project) + '</span> ' +
              '<code>' + esc(it.job) + '</code> • ' +
              '<span class="reset-sub">' + esc(it.agent) + '</span> → ' +
              '<strong><code>' + esc(mod) + '</code></strong>' +
            '</div>' +
            '<div class="inline-row-6">' +
              tolBadge +
              trainBadge +
              '<span class="gc-tag">' + esc(elapsedSec) + 's</span>' +
            '</div>' +
          '</div>' +
          (it.rationale ? '<div class="reset-sub margin-top-5">' + esc(it.rationale) + '</div>' : '') +
        '</div>';
      }).join("");
    }

    function usedFillPct(b) {
      const u = b.usedPct != null ? b.usedPct : (b.remainingPct != null ? 100 - b.remainingPct : null);
      return u == null ? null : Math.max(0, Math.min(100, u));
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
        agyBadge.className = "gc-badge gc-badge--success";
        const boxes = [];
        for (const g of agy.groups || []) {
          const gLabel = g.displayName || g.name;
          for (const b of g.buckets || []) {
            if (b.disabled) continue;
            const used = usedFillPct(b);
            const cd = fmtCountdownMs(b.resetAtMs, nowMs);
            const loc = fmtLocalClock(b.resetAtMs);
            const barTone = used != null && used >= 85 ? "warning" : "success";
            const barPct = used == null ? 0 : used;
            const badge = used == null ? "Unknown" : Math.round(used) + "% used • " + Math.round(100 - used) + "% left";
            boxes.push(
              '<div class="sub-box">' +
                '<div class="row-between">' +
                  '<strong>' + esc(gLabel) + ' • ' + esc(b.name.replace(" Limit Remaining", "")) + '</strong>' +
                  '<span class="gc-tag gc-tag--' + (used != null && used >= 85 ? "danger" : "info") + '">' + esc(badge) + '</span>' +
                '</div>' +
                '<progress class="gc-progress gc-progress--' + barTone + ' quota-bar" max="100" value="' + barPct + '" aria-label="' + esc(badge) + '">' + esc(badge) + '</progress>' +
                '<div class="reset-sub margin-top-5">' +
                  (cd ? 'Resets in <strong>' + esc(cd) + '</strong> (' + esc(loc) + ')' : esc(b.description)) +
                '</div>' +
              '</div>'
            );
          }
        }
        agyBody.innerHTML = boxes.join("") || "No active quota buckets.";
      } else {
        agyBadge.textContent = "OFFLINE";
        agyBadge.className = "gc-badge gc-badge--warning";
        agyBody.innerHTML = "Run <code>agy login</code> to view live Gemini &amp; AGY quota bars.";
      }

      function renderBucketList(buckets) {
        return (buckets || []).map((bk) => {
          const used = usedFillPct(bk);
          const cd = fmtCountdownMs(bk.resetAtMs, nowMs);
          const loc = fmtLocalClock(bk.resetAtMs);
          const barTone = used != null && used >= 85 ? "warning" : "success";
          const barPct = used == null ? 0 : used;
          const isUnknown = used == null;
          const badge = isUnknown ? "Unknown since reset — click Paste usage" : Math.round(used) + "% used • " + Math.round(100 - used) + "% left";
          const ageNote = bk.calibratedAtIso ? "Manual snapshot from " + esc(fmtLocalClock(bk.calibratedAtMs || Date.parse(bk.calibratedAtIso)) || bk.calibratedAtIso) + (bk.ageSec != null ? " (" + esc(fmtAge(bk.ageSec)) + " ago)" : "") : "";
          return (
            '<div class="sub-box">' +
              '<div class="row-between">' +
                '<strong>' + esc(bk.name) + '</strong>' +
                '<span class="gc-tag gc-tag--' + (used != null && used >= 85 ? "danger" : "info") + '">' + esc(badge) + '</span>' +
              '</div>' +
              '<progress class="gc-progress gc-progress--' + barTone + ' quota-bar" max="100" value="' + barPct + '" aria-label="' + esc(badge) + '">' + esc(badge) + '</progress>' +
              '<div class="reset-sub margin-top-5">' +
                (cd ? 'Resets in <strong>' + esc(cd) + '</strong> (' + esc(loc) + ')' : '') +
                (bk.dayOfCycle ? (cd ? ' • ' : '') + esc(bk.dayOfCycle) : '') +
                (bk.note ? ' • ' + esc(bk.note) : '') +
                (ageNote ? ' • <em>' + ageNote + '</em>' : '') +
              '</div>' +
            '</div>'
          );
        }).join("");
      }

      const claudeBadge = document.getElementById("claude-badge");
      const claudeBody = document.getElementById("claude-body");
      if (claude && claudeBody) {
        const plan = claude.planTier
          ? claude.planTier.toUpperCase().replace("_", " ")
          : (claude.subscriptionType || "Not signed in");
        if (claudeBadge) {
          claudeBadge.textContent = claude.loggedIn ? "ACTIVE • " + plan + " • ZERO-TRAIN" : "LOGGED OUT";
          claudeBadge.className = "gc-badge gc-badge--" + (claude.loggedIn ? "success" : "warning");
        }
        const b = claude.localBurn || {};
        const claudeBars = renderBucketList(claude.buckets);
        claudeBody.innerHTML =
          (claudeBars || '<div class="sub-box"><div class="reset-sub">Click <strong>Paste Claude usage…</strong> to paste your claude.ai Ultra &amp; Fable % bars.</div></div>') +
          '<div class="reset-sub margin-top-6">Anthropic Claude CLI only • <strong>5h:</strong> ' +
          fmtNum(b.turns5h) + ' turns (' + fmtNum((b.tokensIn5h || 0) + (b.tokensOut5h || 0)) + ' tok) • <strong>7d:</strong> ' +
          fmtNum(b.turns7d) + ' turns' +
          (b.turnsSinceSync ? ' • <strong>Since sync:</strong> +' + fmtNum(b.turnsSinceSync) + ' turns' : '') +
          '</div>';
      }

      const codexBadge = document.getElementById("codex-badge");
      const codexBody = document.getElementById("codex-body");
      if (codex && codexBody) {
        if (codexBadge) {
          codexBadge.textContent = codex.loggedIn ? (codex.authMode || "ChatGPT Active") : "LOGGED OUT";
          codexBadge.className = "gc-badge gc-badge--" + (codex.loggedIn ? "success" : "warning");
        }
        const cb = codex.localBurn || {};
        const codexBars = renderBucketList(codex.buckets);
        codexBody.innerHTML =
          (codexBars || '<div class="sub-box"><div class="reset-sub">Click <strong>Paste ChatGPT usage…</strong> to paste your 5-hour &amp; Weekly % bars.</div></div>') +
          '<div class="reset-sub margin-top-6">Shared across ChatGPT &amp; Codex (OpenAI only) • <strong>5h:</strong> ' +
          fmtNum(cb.sessions5h) + ' sess • <strong>7d:</strong> ' + fmtNum(cb.sessions7d) + ' sess' +
          (cb.sessionsSinceSync ? ' • <strong>Since sync:</strong> +' + fmtNum(cb.sessionsSinceSync) + ' sess' : '') +
          '</div>';
      }

      const or = accounts.openrouter || {};
      const orBadge = document.getElementById("or-badge");
      const orBody = document.getElementById("or-body");
      if (or.configured) {
        orBadge.textContent = "CONNECTED";
        orBadge.className = "gc-badge gc-badge--success";
        const acct = or.accountCredits;
        const ks = or.keyScoped;
        let orHtml = "";
        if (acct) {
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Account Balance</strong><span class="gc-tag gc-tag--success">$' +
            esc(acct.remainingUsd.toFixed(4)) + ' left</span></div>' +
            '<div class="reset-sub">Purchased: $' + esc(acct.totalCreditsUsd.toFixed(2)) + ' • Used: $' + esc(acct.totalUsageUsd.toFixed(4)) + '</div></div>';
        }
        if (ks) {
          const limitInfo = ks.limitUsd != null
            ? 'Key Limit: $' + esc(Number(ks.limitRemainingUsd || 0).toFixed(2)) + ' / $' + esc(Number(ks.limitUsd).toFixed(2)) + ' left • '
            : '';
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Key Allowance &amp; Spend</strong><span class="gc-tag gc-tag--info">Today $' +
            esc(ks.usageDailyUsd.toFixed(4)) + '</span></div>' +
            '<div class="reset-sub">' + limitInfo + '7d: $' + esc(ks.usageWeeklyUsd.toFixed(4)) + ' • Month: $' + esc(ks.usageMonthlyUsd.toFixed(4)) + '</div></div>';
        }
        orBody.innerHTML = orHtml || "OpenRouter key active.";
      } else {
        orBadge.textContent = "NO KEY YET";
        orBadge.className = "gc-badge gc-badge--warning";
        orBody.innerHTML =
          '<div class="sub-box">' +
            '<strong>OpenRouter Credits &amp; Paid Cap</strong>' +
            '<div class="reset-sub margin-top-5">Run <code>freerouter add-key openrouter</code> and optional <code>freerouter set-budget 2.00</code>.</div>' +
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
          ? '<span class="gc-tag gc-tag--success">FREE ONLY ($0)</span>'
          : p.mode === "subscription-only"
            ? '<span class="gc-tag gc-tag--info">SUBSCRIPTION ONLY (' + esc(p.preferredSubscription || "agy") + ')</span>'
            : p.mode === "paid-api-only"
              ? '<span class="gc-tag gc-tag--warning">PAID API ONLY</span>'
              : '<span class="gc-tag">OPTIMUM MIX</span>';
        const trainBadge = p.requireNoDataTraining
          ? '<span class="gc-tag gc-tag--success">ZERO-TRAIN LOCKED</span>'
          : '<span class="gc-tag gc-tag--warning">OSS / FREE OK</span>';
        return '<div class="sub-box row-between">' +
          '<div><strong>' + esc(p.project) + '</strong> ' + modeBadge + ' ' + trainBadge + '</div>' +
          '<button class="gc-btn" type="button" data-remove-policy="' + esc(p.project) + '">Remove</button>' +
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
      if (!codeEl) return;
      copyRawText(codeEl.textContent || "", btn);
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
            '<div class="inline-row-6">' +
              renderToleranceBadge(d.tolerance) +
              '<span class="gc-tag gc-tag--success">' + esc(d.recommendedChoice ? d.recommendedChoice.tier.toUpperCase() : "RECOMMENDED") + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="verdict-body">' + esc(d.rationale) + '</div>' +
        '</div>';

        if (d.formulaMetadata) {
          html += '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Formula Bead Metadata (<code>provider-forge</code>)</strong>' +
              '<button type="button" class="gc-btn gc-btn--sm" data-copy-stamp="1">Copy Stamp Cmd</button>' +
            '</div>' +
            '<div class="inline-stack margin-top-6">' +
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
            '<span><span class="gc-tag gc-tag--info">' + (f.suitabilityScore == null ? "not measured" : esc(f.suitabilityScore) + "/100") + '</span> ' +
            '<span class="gc-tag gc-tag--' + (f.trainsOnData ? "warning" : "success") + '">' + (f.trainsOnData ? "Trains: YES" : "Zero-Train") + '</span></span>' +
          '</div><div class="reset-sub">' + esc(f.readyNow ? "READY NOW • $0.00" : "Add key / waiting reset • $0.00") + '</div></div>';
        }
        if (s) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Subscription:</strong> <code>' + esc(s.id) + '</code></span>' +
            '<span><span class="gc-tag gc-tag--info">' + esc(s.suitabilityScore) + '/100</span> <span class="gc-tag gc-tag--success">Zero-Train</span></span>' +
          '</div><div class="reset-sub">' + esc(s.quotaStatus) + ' • city.toml provider: <code>' + esc(s.cityProvider) + '</code></div></div>';
        }
        if (p) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Paid API:</strong> <code>' + esc(p.id) + '</code></span>' +
            '<span><span class="gc-tag gc-tag--info">' + esc(p.suitabilityScore) + '/100</span> <span class="gc-tag gc-tag--success">Zero-Train</span></span>' +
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
            '<div class="card-sub margin-bottom-6"><strong>Per-Project Summary (click project to filter):</strong></div>' +
            '<div class="gc-table-wrap"><table class="gc-table"><thead><tr><th>Project / Rig</th><th>Jobs</th><th>Calls</th><th>Tokens (In/Out)</th><th>Models Used</th><th>Data-Training Exposure</th><th>Paid Spend</th></tr></thead><tbody>' +
            d.byProject.map((p) => {
              const expBadge = p.trainedOnDataRequests > 0
                ? '<span class="gc-tag gc-tag--warning">' + p.trainedOnDataRequests + ' trained / ' + p.zeroTrainRequests + ' zero-train</span>'
                : '<span class="gc-tag gc-tag--success">100% Zero-Train (' + p.zeroTrainRequests + ')</span>';
              return '<tr>' +
                '<td><a href="#" class="aud-project-link" data-project="' + esc(p.project) + '"><strong>' + esc(p.project) + '</strong></a></td>' +
                '<td>' + esc(p.jobsCount) + '</td>' +
                '<td>' + esc(p.requests) + '</td>' +
                '<td>' + fmtNum(p.tokensIn) + ' / ' + fmtNum(p.tokensOut) + '</td>' +
                '<td>' + (p.modelsUsed || []).map((m) => '<code>' + esc(m) + '</code>').join(" ") + '</td>' +
                '<td>' + expBadge + '</td>' +
                '<td class="table-cell-num success-val">$' + Number(p.costUsd || 0).toFixed(4) + '</td>' +
              '</tr>';
            }).join("") +
            '</tbody></table></div>';
        } else {
          pWrap.innerHTML = "";
        }

        const tbody = document.getElementById("audit-tbody");
        if (!d.entries || d.entries.length === 0) {
          tbody.innerHTML = '<tr><td colspan="11" class="muted">No matching audit records yet. Send a request via kilo-gc or /v1/chat/completions to see live project, quality gate &amp; plain-English rationale tracking.</td></tr>';
          return;
        }
        tbody.innerHTML = d.entries.map((e) => {
          const tLocal = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          const modStr = e.compositeModel || e.requestedModel || "-";
          const statusWarn = e.status !== "ok" ? ' <span class="gc-tag gc-tag--danger">' + esc(e.errorCode || e.status) + '</span>' : '';
          const tierBadge = e.tier === "paid-api"
            ? '<span class="gc-tag gc-tag--info">paid-api</span>'
            : '<span class="gc-tag gc-tag--success">free ($0)</span>';
          const trBadge = e.trainsOnData
            ? '<span class="gc-tag gc-tag--warning">Trains: YES</span>'
            : '<span class="gc-tag gc-tag--success">Zero-Train</span>';
          const tolBadge = renderToleranceBadge(e.tolerance);
          const rationaleText = e.rationale || (e.status === "ok" ? "Routed via free-token waterfall" : (e.errorCode || e.status));
          const costNum = Number(e.costUsd || 0);
          return '<tr>' +
            '<td class="nowrap mono">' + esc(tLocal) + '</td>' +
            '<td><strong>' + esc(e.project) + '</strong></td>' +
            '<td><code>' + esc(e.job) + '</code></td>' +
            '<td class="reset-sub">' + esc(e.agent) + '</td>' +
            '<td><code>' + esc(modStr) + '</code>' + statusWarn + '</td>' +
            '<td>' + tolBadge + '</td>' +
            '<td class="rationale-cell">' + esc(rationaleText) + '</td>' +
            '<td class="nowrap">' + tierBadge + ' ' + trBadge + '</td>' +
            '<td class="mono">' + esc(e.latencyMs) + 'ms</td>' +
            '<td class="mono">' + fmtNum(e.tokensIn) + '/' + fmtNum(e.tokensOut) + '</td>' +
            '<td class="' + (costNum === 0 ? 'mono-cost-zero' : 'mono-cost') + '">$' + costNum.toFixed(4) + '</td>' +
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
        policyBadge.className = "gc-badge gc-badge--info";
        paidVal.textContent = "$" + pb.spentTodayUsd.toFixed(4) + " / $" + pb.dailyCapUsd.toFixed(2);
        if (paidBar) paidBar.value = Math.min(100, (pb.spentTodayUsd / pb.dailyCapUsd) * 100).toFixed(1);
        paidSub.textContent = "$" + pb.remainingTodayUsd.toFixed(4) + " remaining today before auto-cutoff";
      } else {
        policyBadge.textContent = "ONLINE • STRICT $0.00 ONLY";
        policyBadge.className = "gc-badge gc-badge--success";
        paidVal.textContent = "$0.0000";
        if (paidBar) paidBar.value = 0;
        paidSub.textContent = "All paid API models blocked pre-flight (HTTP 403)";
      }

      const used = d.cloudflare.neuronsUsedToday;
      const cap = d.cloudflare.neuronWatermarkCap;
      document.getElementById("cf-neurons").textContent = used + " / " + cap;
      const barEl = document.getElementById("cf-bar");
      barEl.value = Math.min(100, (used / cap) * 100).toFixed(1);
      barEl.classList.toggle("gc-progress--danger", used >= cap);
      barEl.classList.toggle("gc-progress--success", used < cap);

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
        gwEl.classList.remove("warning-val"); gwEl.classList.add("success-val");
        gwSub.textContent = "Edge caching & cf-aig-authorization active";
      } else {
        gwEl.textContent = "Direct Mode";
        gwEl.classList.remove("success-val"); gwEl.classList.add("warning-val");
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

      function groupProviders(list) {
        const byId = new Map();
        for (const p of list) {
          const st = p.usageState || (p.configured ? "idle" : "pending");
          if (!byId.has(st)) byId.set(st, []);
          byId.get(st).push(p);
        }
        const groups = {
          active: (byId.get("active") || []).sort((a, b) => (b.requestsToday || 0) - (a.requestsToday || 0)),
          idle: (byId.get("idle") || []).sort((a, b) => String(a.name).localeCompare(String(b.name))),
          pending: (byId.get("pending") || []).sort((a, b) => String(a.name).localeCompare(String(b.name))),
        };
        return groups;
      }

      const providerGroups = groupProviders(d.providers);
      const groupRows = [
        { key: "active", label: "In use" },
        { key: "idle", label: "Ready but not used" },
        { key: "pending", label: "Pending – add a key" },
      ];
      let rows = "";
      for (const grp of groupRows) {
        const list = providerGroups[grp.key];
        if (!list || list.length === 0) continue;
        rows += '<tr class="provider-group-row"><td colspan="7">' + esc(grp.label) + '</td></tr>';
        rows += list.map((p) => {
        let badge = '<span class="gc-tag gc-tag--warning">MISSING KEY</span>';
        if (p.configured) {
          if (p.quotaExhaustedUntilReset) {
            badge = '<span class="gc-tag gc-tag--danger">DAILY CAP REACHED</span>';
          } else if (p.cooldownRemainingSec > 0) {
            const liveCd = fmtCountdownMs(p.nextResetAtMs, nowMs) || (p.cooldownRemainingSec + "s");
            badge = '<span class="gc-tag gc-tag--warning">COOLDOWN ' + esc(liveCd) + '</span>';
          } else {
            badge = '<span class="gc-tag gc-tag--success">READY</span>';
          }
        }
        const trainBadge = p.trainsOnData
          ? '<span class="gc-tag gc-tag--warning">' + esc(p.trainsOnDataBadge || "YES (Free Tier)") + '</span>'
          : '<span class="gc-tag gc-tag--success">' + esc(p.trainsOnDataBadge || "NO (Zero-Train)") + '</span>';
        const hasCritModel = Array.isArray(p.models) && p.models.some((m) => m.criticalEligible);
        const critSeal = hasCritModel
          ? ' <button type="button" class="gc-badge gc-badge--accent jargon-term" data-jargon="Critical τ=0">τ=0 Ready</button>'
          : '';
        const trainCell =
          trainBadge +
          '<div class="reset-sub margin-top-4 max-w-210">' +
          esc(p.dataPolicyNote || "") +
          '</div>';

        let modelCell = "";
        if (!p.configured) {
          modelCell += '<div class="reset-sub margin-top-4">Run <code>gc freerouter add-key ' + esc(p.id) + '</code> to connect</div>';
        }
        if (p.lastUsedModel) {
          modelCell +=
            '<div><span class="gc-tag gc-tag--success live-tag">LIVE</span><code>' +
            esc(p.lastUsedModel) +
            '</code></div>';
        }
        const sameRingModel = p.activeCodingModel === p.activePatrolModel;
        if (sameRingModel && p.activeCodingModel) {
          modelCell += '<div class="reset-sub margin-top-4">Default: <code>' + esc(p.activeCodingModel) + '</code>' + critSeal + '</div>';
        } else {
          modelCell +=
            '<div class="reset-sub margin-top-4">' +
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
            "<a href=\"" + esc(p.signupUrl) + "\" target=\"_blank\" rel=\"noopener\"><strong>" + esc(p.name) + "</strong></a>" +
            "<div class=\"reset-sub margin-top-3\"><code>" + esc(p.authMode) + "</code> • " + esc(p.freeQuotaSummary) + "</div>" +
          "</td>" +
          "<td>" + modelCell + "</td>" +
          "<td>" + trainCell + "</td>" +
          "<td>" + badge + "</td>" +
          "<td>" + resetCell + "</td>" +
          "<td class=\"table-cell-num\">" + esc(p.requestsToday) + "</td>" +
          "<td class=\"table-cell-num\">" + esc(p.tokensInToday) + " / " + esc(p.tokensOutToday) + "</td>" +
          "</tr>";
      }).join("");
      }
      const pt1 = document.getElementById("providers-tbody"); if (pt1) pt1.innerHTML = rows;
      const pgList = document.getElementById("provider-groups-list");
      if (pgList) {
        const renderGroup = (label, list, cls) => {
          if (!list || list.length === 0) return "";
          const items = list.map((p) => {
            if (p.usageState === "pending" || !p.configured) {
              const link = p.signupUrl ? ' <a href="' + esc(p.signupUrl) + '" target="_blank" rel="noopener">Sign up</a>' : '';
              return '<div class="provider-group-item"><strong>' + esc(p.name) + '</strong> <span class="reset-sub">— run <code>gc freerouter add-key ' + esc(p.id) + '</code> to connect' + link + '</span></div>';
            }
            return '<div class="provider-group-item"><strong>' + esc(p.name) + '</strong> <span class="reset-sub">' + esc(p.requestsToday || 0) + ' reqs today</span></div>';
          }).join("");
          return '<div class="provider-group"><div class="provider-group-title ' + cls + '">' + esc(label) + '</div>' + items + '</div>';
        };
        pgList.innerHTML =
          renderGroup("In use", providerGroups.active, "active") +
          renderGroup("Ready but not used", providerGroups.idle, "idle") +
          renderGroup("Pending – add a key", providerGroups.pending, "pending");
      }
      const chipsEl = document.getElementById("ready-chips");
      if (chipsEl) {
        const renderChip = (p) => {
          const st = p.usageState || (p.configured ? "idle" : "pending");
          if (st === "pending") {
            return '<span class="ready-chip off">' + esc(p.id) + ' • NOT CONNECTED</span>';
          }
          if (p.quotaExhaustedUntilReset || p.cooldownRemainingSec > 0) {
            const why = p.quotaExhaustedUntilReset ? "cap reached" : "cooldown";
            return '<span class="ready-chip waiting">' + esc(p.id) + ' • WAITING (' + why + ')</span>';
          }
          if (st === "active") {
            return '<span class="ready-chip">' + esc(p.id) + ' • ACTIVE</span>';
          }
          return '<span class="ready-chip idle">' + esc(p.id) + ' • READY</span>';
        };
        const chipGroups = [
          { label: "In use", list: providerGroups.active },
          { label: "Ready but not used", list: providerGroups.idle },
          { label: "Pending – add a key", list: providerGroups.pending },
        ];
        chipsEl.innerHTML = chipGroups
          .filter((g) => g.list.length > 0)
          .map((g) =>
            '<span class="ready-chip-group"><span class="ready-chip-group-label">' + esc(g.label) + '</span>' +
            g.list.map(renderChip).join("") + '</span>'
          ).join('<span class="ready-chip-sep"></span>');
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
    let encyclopediaData = [];
    let encyclopediaFilter = "all";
    let currentDreamState = null;

    function setViewMode(mode) {
      const isOp = mode === "operator";
      document.body.classList.toggle("operator-view", isOp);
      document.body.classList.toggle("calm-view", !isOp);
      document.getElementById("view-calm-btn").classList.toggle("active", !isOp);
      document.getElementById("view-operator-btn").classList.toggle("active", isOp);
      try { localStorage.setItem("gascity:view", mode); } catch (e) {}
    }

    function switchTab(tabId) {
      ["overview", "packs", "encyclopedia", "dreamteam", "standalone", "live"].forEach((id) => {
        const panel = document.getElementById("tab-" + id);
        const btn = document.getElementById("tab-btn-" + id);
        if (panel) panel.classList.toggle("active", id === tabId);
        if (btn) btn.classList.toggle("active", id === tabId);
      });
    }

    function copyRawText(txt, btn) {
      const done = () => {
        if (!btn) return;
        const orig = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      };
      const fail = () => {
        if (!btn) return;
        const orig = btn.textContent;
        btn.textContent = "Copy failed – text shown";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      };
      const showPrompt = () => {
        window.prompt("Copy this text:", txt);
        fail();
      };
      const viaTextarea = () => {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        ta.style.pointerEvents = "none";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        if (ok) done(); else showPrompt();
      };
      if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(viaTextarea);
      } else {
        viaTextarea();
      }
    }

    function copyTextEl(elId, btn) {
      const el = document.getElementById(elId);
      if (el) copyRawText(el.textContent || "", btn);
    }

    async function loadActivityPacks() {
      try {
        const r = await fetch("/v1/collections");
        const d = await r.json();
        const wrap = document.getElementById("packs-wrap");
        wrap.innerHTML = (d.packs || []).map((p) => {
          const freeRows = (p.freeTierStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.modelId) + '</code> ' + (s.zeroTrain ? '<span class="gc-tag gc-tag--success">Zero-Train</span>' : '<span class="gc-tag gc-tag--warning">OSS</span>') + '</div>').join("");
          const paidRows = (p.paidApiStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.modelId) + '</code> (' + esc(s.estCostPerTask || "") + ')</div>').join("");
          const subRows = (p.subscriptionStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.tool) + '</code> (' + esc(s.model) + ')</div>').join("");
          return '<div class="gc-glass pack-card">' +
            '<div class="row-between"><h3>' + esc(p.icon) + ' ' + esc(p.title) + '</h3>' + renderToleranceBadge(p.recommendedTolerance) + '</div>' +
            '<div class="card-sub">' + esc(p.tagline) + '</div>' +
            '<div class="reset-sub margin-top-6"><strong>Why they pair well:</strong> ' + esc(p.whyTheseWorkTogether) + '</div>' +
            '<div class="pack-stack-grid">' +
              '<div class="stack-box"><div class="stack-title">$0.00 Free Tier Stack</div>' + freeRows + '</div>' +
              '<div class="stack-box"><div class="stack-title">Paid API Stack</div>' + paidRows + '</div>' +
              '<div class="stack-box"><div class="stack-title">Subscription Stack</div>' + subRows + '</div>' +
            '</div>' +
            '<div class="row-between margin-top-8">' +
              '<code>model = "' + esc(p.recommendedVirtualModel) + '"</code>' +
              '<button class="gc-btn" type="button" data-snippet="' + esc(p.applySnippet || "") + '">Copy Config Snippet</button>' +
            '</div>' +
          '</div>';
        }).join("");
      } catch (e) {}
    }

    async function loadEncyclopediaAndBenchmark() {
      try {
        const [gResp, bResp] = await Promise.all([fetch("/v1/model-guide"), fetch("/v1/benchmark-selector")]);
        const g = await gResp.json();
        const b = await bResp.json();
        encyclopediaData = g.models || [];
        renderEncyclopedia();

        const bRows = Object.values(b.results || {}).map((r) => {
          const isFr = /FreeRouter/i.test(r.label);
          return '<tr' + (isFr ? ' class="winner-row"' : '') + '>' +
            '<td><strong>' + esc(r.label) + '</strong>' + (isFr ? ' <span class="gc-badge gc-badge--accent">WINNER</span>' : '') + '</td>' +
            '<td>' + r.qualityGatePassPct.toFixed(1) + '%</td>' +
            '<td>' + r.privacyCompliancePct.toFixed(1) + '%</td>' +
            '<td>' + r.availabilityUnder429Pct.toFixed(1) + '%</td>' +
            '<td class="table-cell-num success-val">$' + r.simulatedDailyCostUsd.toFixed(2) + '</td>' +
            '<td><strong>' + r.overallCompositeScore.toFixed(1) + ' / 100</strong></td>' +
          '</tr>';
        }).join("");
        document.getElementById("benchmark-wrap").innerHTML =
          '<table class="gc-table"><thead><tr><th>Selector Strategy</th><th>Critical Quality Gate</th><th>Zero-Train Privacy</th><th>429 Storm Availability</th><th>Sim Cost/Day</th><th>Composite Score</th></tr></thead><tbody>' + bRows + '</tbody></table>';
      } catch (e) {}
    }

    function setEncyclopediaFilter(f) {
      encyclopediaFilter = f;
      document.querySelectorAll("#encyclopedia-pills .filter-pill").forEach((el) => {
        el.classList.toggle("active", el.getAttribute("data-filter") === f);
      });
      renderEncyclopedia();
    }

    function renderEncyclopedia() {
      const q = (document.getElementById("encyclopedia-search").value || "").toLowerCase().trim();
      const filtered = encyclopediaData.filter((m) => {
        if (encyclopediaFilter === "free" && m.tierType !== "free") return false;
        if (encyclopediaFilter === "zero-train" && m.trainsOnData) return false;
        if (encyclopediaFilter === "critical" && !m.criticalEligible) return false;
        if (encyclopediaFilter === "subscription" && m.tierType !== "subscription") return false;
        if (encyclopediaFilter === "paid-api" && m.tierType !== "paid-api") return false;
        if (!q) return true;
        const hay = [m.id, m.label, m.providerName, m.overview, ...(m.bestFor || []), ...(m.notSuitableFor || []), ...(m.recommendedRoles || [])].join(" ").toLowerCase();
        return hay.includes(q);
      });
      const badgeEl = document.getElementById("enc-count-badge");
      if (badgeEl) badgeEl.textContent = filtered.length + " of " + encyclopediaData.length + " models";
      document.getElementById("encyclopedia-wrap").innerHTML = filtered.map((m) => {
        const perf = m.measuredPerf && m.measuredPerf.benchmarkScore
          ? '<span class="gc-tag gc-tag--info">' + esc(m.measuredPerf.benchmarkScore) + ' • ' + esc(m.measuredPerf.speedTokPerSec || "-") + ' tok/s</span>'
          : '';
        return '<div class="gc-glass model-card">' +
          '<div class="row-between"><strong><code>' + esc(m.providerId + "/" + m.id) + '</code></strong>' +
            '<div class="model-card-chips">' +
              perf +
              (m.criticalEligible ? '<button type="button" class="gc-badge gc-badge--accent jargon-term" data-jargon="Critical τ=0">τ=0 Frontier</button>' : '') +
              '<span class="gc-tag gc-tag--' + (m.trainsOnData ? "warning" : "success") + '">' + esc(m.privacyBadge) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="card-sub model-card-meta">' + esc(m.overview) + '</div>' +
          '<div class="sub-box model-card-bestfor"><strong>Capable Of (Best For):</strong><br/>• ' + (m.bestFor || []).map(esc).join("<br/>• ") + '</div>' +
          '<div class="sub-box model-card-notsuitable"><strong>Not Suitable For:</strong><br/>• ' + (m.notSuitableFor || []).map(esc).join("<br/>• ") + '</div>' +
          '<div class="reset-sub margin-top-6">Context: ' + fmtNum(m.contextWindow) + ' tok • Best GC Roles: ' + (m.recommendedRoles || []).map((r) => '<code>' + esc(r) + '</code>').join(" ") + '</div>' +
        '</div>';
      }).join("");
    }

    async function loadDreamPreset(presetId) {
      const r = await fetch("/v1/dream-team?presetId=" + encodeURIComponent(presetId));
      const d = await r.json();
      applyDreamTeamToInputs(d.team);
      updateDreamPreview(d);
    }

    function applyDreamTeamToInputs(t) {
      if (!t) return;
      document.getElementById("dream-name").value = t.teamName || "";
      document.getElementById("dream-handle").value = t.handle || "";
      document.getElementById("dream-architect").value = (t.architect && (t.architect.model || t.architect.modelId)) || "";
      document.getElementById("dream-sprinter").value = (t.sprinter && (t.sprinter.model || t.sprinter.modelId)) || "";
      document.getElementById("dream-heavy").value = (t.heavyLifter && (t.heavyLifter.model || t.heavyLifter.modelId)) || "";
      document.getElementById("dream-scout").value = (t.scout && (t.scout.model || t.scout.modelId)) || "";
      document.getElementById("dream-creative").value = (t.creative && (t.creative.model || t.creative.modelId)) || "";
    }

    async function refreshDreamTeam() {
      const payload = {
        teamName: document.getElementById("dream-name").value,
        handle: document.getElementById("dream-handle").value,
        dailyCostLabel: "$0.00/day",
        zeroTrainOnly: true,
        architect: { role: "architect", model: document.getElementById("dream-architect").value, note: "Strategy & Critical ADRs" },
        sprinter: { role: "sprinter", model: document.getElementById("dream-sprinter").value, note: "Parallel Builder" },
        heavyLifter: { role: "heavyLifter", model: document.getElementById("dream-heavy").value, note: "Refinery & Verification" },
        scout: { role: "scout", model: document.getElementById("dream-scout").value, note: "High-RPM Patrol" },
        creative: { role: "creative", model: document.getElementById("dream-creative").value, note: "1M Research & Video" }
      };
      const r = await fetch("/v1/dream-team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      const d = await r.json();
      updateDreamPreview(d);
    }

    function updateDreamPreview(d) {
      currentDreamState = d;
      document.getElementById("dream-svg-img").src = d.svgCardEndpoint;
      document.getElementById("dream-post-preview").textContent = d.shareText || "";
    }

    function downloadDreamSvg() {
      const url = currentDreamState ? currentDreamState.svgCardEndpoint : "/v1/dream-team/card.svg";
      const a = document.createElement("a");
      a.href = url;
      a.download = "freerouter-dream-team.svg";
      a.click();
    }

    function copyDreamUrl(btn) {
      if (currentDreamState) copyRawText(currentDreamState.shareUrl, btn);
    }

    function copyDreamSocial(btn) {
      if (currentDreamState) copyRawText(currentDreamState.shareText, btn);
    }

    (function initViewAndUrlDreamTeam() {
      try {
        const savedView = localStorage.getItem("gascity:view");
        if (savedView === "operator") setViewMode("operator");
      } catch (e) {}
      const params = new URLSearchParams(window.location.search);
      const dtCode = params.get("dreamteam");
      if (dtCode) {
        switchTab("dreamteam");
        fetch("/v1/dream-team?code=" + encodeURIComponent(dtCode))
          .then((r) => r.json())
          .then((d) => { applyDreamTeamToInputs(d.team); updateDreamPreview(d); })
          .catch(() => {});
      } else {
        loadDreamPreset("zero-dollar-steampunk");
      }
    })();

    async function calibrateTool(provider) {
      const label = provider === "claude"
        ? "Paste your Anthropic Claude usage block — copy it from claude.ai -> Settings -> Usage (or '/usage'):"
        : "Paste your OpenAI ChatGPT / Codex usage block — copy it from chatgpt.com -> Settings -> Usage (or Codex /status):";
      const text = window.prompt(label, "");
      if (!text || !text.trim()) return;
      try {
        const resp = await fetch("/v1/accounts/calibrate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider, text }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          window.alert("Calibration rejected: " + (data?.error?.message || resp.status));
          return;
        }
        await refresh(true);
      } catch (err) {
        window.alert("Calibration failed: " + err.message);
      }
    }

    function wireCockpit() {
      function byId(id) { return document.getElementById(id); }
      function on(el, ev, fn) { if (el) el.addEventListener(ev, fn); }

      document.addEventListener("click", (e) => {
        const jargon = e.target.closest(".jargon-term,.jargon-chip");
        if (jargon) { showJargon(jargon.dataset.jargon || "Critical τ=0", jargon); return; }
        const tab = e.target.closest("[data-tab]");
        if (tab) { switchTab(tab.dataset.tab); return; }
        const view = e.target.closest("[data-view]");
        if (view) { setViewMode(view.dataset.view); return; }
        const pill = e.target.closest(".filter-pill");
        if (pill) { setEncyclopediaFilter(pill.dataset.filter); return; }
        const calib = e.target.closest("[data-calibrate]");
        if (calib) { calibrateTool(calib.dataset.calibrate); return; }
        const preset = e.target.closest("[data-preset]");
        if (preset) { loadDreamPreset(preset.dataset.preset); return; }
        const copyEl = e.target.closest("[data-copy-el]");
        if (copyEl) { copyTextEl(copyEl.dataset.copyEl, copyEl); return; }
        const snippetBtn = e.target.closest("[data-snippet]");
        if (snippetBtn) { copyRawText(snippetBtn.dataset.snippet, snippetBtn); return; }
        const stampBtn = e.target.closest("[data-copy-stamp]");
        if (stampBtn) { copyStampCmd(stampBtn); return; }
        const removeBtn = e.target.closest("[data-remove-policy]");
        if (removeBtn) { deleteProjectPolicy(removeBtn.dataset.removePolicy); return; }
        const link = e.target.closest(".aud-project-link");
        if (link) { e.preventDefault(); }
        const close = e.target.closest("#jargon-close-btn");
        if (close) { closeJargon(); return; }
        if (e.target.closest("#theme-toggle-btn")) { toggleGcTheme(); return; }
        if (e.target.closest("#sync-models-btn")) { syncUpstreamModels(); return; }
        if (e.target.closest("#refresh-btn")) { refresh(true); return; }
        if (e.target.closest("#pol-save-btn")) { saveProjectPolicy(); return; }
        if (e.target.closest("#aud-clear-btn")) { clearAuditFilters(); return; }
        if (e.target.closest("#dream-download-btn")) { downloadDreamSvg(); return; }
        if (e.target.closest("#dream-copy-url-btn")) { copyDreamUrl(e.target.closest("#dream-copy-url-btn")); return; }
        if (e.target.closest("#dream-copy-social-btn")) { copyDreamSocial(e.target.closest("#dream-copy-social-btn")); return; }
      });

      on(byId("encyclopedia-search"), "input", renderEncyclopedia);
      ["rec-role","rec-task","rec-tolerance","rec-notrain"].forEach((id) => on(byId(id), "change", loadRecommendation));
      ["aud-filter-project","aud-filter-job","aud-filter-model"].forEach((id) => on(byId(id), "input", loadAuditLog));
      on(byId("aud-filter-tolerance"), "change", loadAuditLog);
      ["dream-name","dream-handle","dream-architect","dream-sprinter","dream-heavy","dream-scout","dream-creative"].forEach((id) => on(byId(id), "input", refreshDreamTeam));
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireCockpit);
    else wireCockpit();

    syncThemeButtonLabel();
    loadActivityPacks();
    loadEncyclopediaAndBenchmark();
    refresh(false).then(() => {
      loadRecommendation();
      loadAuditLog();
    });
    setInterval(() => { refresh(false); loadAuditLog(); }, 5000);
    setInterval(pollInflightFast, 2000);
    setInterval(renderFromLatest, 1000);
