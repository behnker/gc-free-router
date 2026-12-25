// The tools behind More: activity packs, Dream Team, snippets, project policy, job advisor, model guide,
// subscriptions and the request log. The markup is in src/dashboard.mjs; cockpit.js says which tool is open.
(function () {
    "use strict";

    const byId = (id) => document.getElementById(id);
    let openTool = "";
    let status = null;
    let guide = [];
    let currentDreamState = null;

    function esc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    const fmtNum = (n) => Number(n || 0).toLocaleString("en-US");
    const icon = (name) => '<svg class="gc-icon gc-icon--sm" aria-hidden="true"><use href="/cockpit/gcds/icons.svg#gc-' + name + '"/></svg>';
    const badge = (tone, name, text) => '<span class="gc-badge gc-badge--' + tone + '">' + icon(name) + esc(text) + "</span>";
    const trainBadge = (trains) => (trains ? badge("warning", "warning", "May train on data") : badge("success", "shield", "No training on data"));
    const QUALITY = { critical: "Top models only", strict: "Bigger models first", moderate: "Normal", lenient: "Any model" };
    const quality = (t) => QUALITY[t] || QUALITY.moderate;
    const items = (list) => "<ul>" + (list || []).map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>";
    const card = (title, body, right) => '<div class="gc-card"><div class="fr-row"><h3 class="gc-card__title">' + title + "</h3>" + (right || "") + "</div>" + body + "</div>";

    async function getJson(url, options) {
      // The router takes changes only with this header, which another web site cannot send.
      const r = await fetch(url, options && { ...options, headers: { ...options.headers, "x-gc-local-admin": "1" } });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((body.error && body.error.message) || "HTTP " + r.status);
      return body;
    }
    function failed(id, e) {
      byId(id).innerHTML = '<div class="gc-banner gc-banner--danger" role="alert">' + icon("error") + '<span class="gc-banner__text">This could not be loaded: ' + esc(e.message) + "</span></div>";
    }

    function fmtCountdownMs(targetMs, nowMs) {
      if (!targetMs) return null;
      const sec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
      if (sec <= 0) return "now";
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      return d > 0 ? d + " d " + h + " h" : h > 0 ? h + " h " + m + " min" : Math.max(1, m) + " min";
    }
    function fmtAgo(ms, nowMs) {
      const min = Math.floor(Math.max(0, nowMs - ms) / 60000);
      if (min < 1) return "less than a minute ago";
      return min < 60 ? min + " min ago" : min < 1440 ? Math.floor(min / 60) + " h ago" : Math.floor(min / 1440) + " d ago";
    }
    // Where a figure comes from. A stale one is not called live.
    function sourceText(b, nowMs) {
      if (b.source === "claude-code-statusline") return (b.stale ? "Not live, last from Claude Code " : "Live from Claude Code, ") + fmtAgo(Date.parse(b.capturedAtIso), nowMs);
      return b.calibratedAtIso ? "Manual snapshot, " + fmtAgo(Date.parse(b.calibratedAtIso), nowMs) : "";
    }
    function fmtLocalClock(ms) {
      if (!ms) return "";
      const dt = new Date(ms);
      const time = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return dt.toDateString() === new Date().toDateString() ? time : dt.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + time;
    }

    // ------------------------------------------------------------- copying

    function copyRawText(txt, btn) {
      const label = (text) => {
        if (!btn) return;
        if (!btn.dataset.label) btn.dataset.label = btn.innerHTML;
        btn.textContent = text;
        setTimeout(() => { btn.innerHTML = btn.dataset.label; }, 1400);
      };
      const showPrompt = () => {
        window.prompt("Copy this text:", txt);
        label("Copy failed, text shown");
      };
      const viaTextarea = () => {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        if (ok) label("Copied"); else showPrompt();
      };
      if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => label("Copied")).catch(viaTextarea);
      } else {
        viaTextarea();
      }
    }
    function copyTextEl(elId, btn) {
      const el = byId(elId);
      if (el) copyRawText(el.textContent || "", btn);
    }

    // ------------------------------------------------------------- activity packs

    async function loadActivityPacks() {
      try {
        const d = await getJson("/v1/collections");
        const stack = (title, list, line) => "<h4>" + title + "</h4><ul>" + (list || []).map((s) => "<li>" + line(s) + "</li>").join("") + "</ul>";
        byId("packs-wrap").innerHTML = '<div class="fr-cards">' + (d.packs || []).map((p) =>
          card(esc(p.title),
            "<p>" + esc(p.tagline) + '</p><p class="fr-muted">Why they fit together: ' + esc(p.whyTheseWorkTogether) + "</p>" +
            stack("Free", p.freeTierStack, (s) => esc(s.role) + ": <code>" + esc(s.modelId) + "</code> (" + (s.zeroTrain ? "no training on data" : "may train on data") + ")") +
            stack("Paid API", p.paidApiStack, (s) => esc(s.role) + ": <code>" + esc(s.modelId) + "</code> (" + esc(s.estCostPerTask || "") + ")") +
            stack("Subscription", p.subscriptionStack, (s) => esc(s.role) + ": <code>" + esc(s.tool) + "</code> (" + esc(s.model) + ")") +
            '<p class="fr-muted">Quality: ' + quality(p.recommendedTolerance) + ' · <code>model = "' + esc(p.recommendedVirtualModel) + '"</code></p>' +
            '<button class="gc-btn gc-btn--sm" type="button" data-snippet="' + esc(p.applySnippet || "") + '">' + icon("copy") + "Copy settings</button>")).join("") + "</div>";
      } catch (e) { failed("packs-wrap", e); }
    }

    // ------------------------------------------------------------- Dream Team

    const DREAM_FIELDS = { architect: "dream-architect", sprinter: "dream-sprinter", heavyLifter: "dream-heavy", scout: "dream-scout", creative: "dream-creative" };
    const DREAM_NOTES = { architect: "Strategy & Critical ADRs", sprinter: "Parallel Builder", heavyLifter: "Refinery & Verification", scout: "High-RPM Patrol", creative: "1M Research & Video" };

    function applyDreamTeamToInputs(t) {
      if (!t) return;
      byId("dream-name").value = t.teamName || "";
      byId("dream-handle").value = t.handle || "";
      for (const [role, id] of Object.entries(DREAM_FIELDS)) byId(id).value = (t[role] && (t[role].model || t[role].modelId)) || "";
    }
    function updateDreamPreview(d) {
      currentDreamState = d;
      byId("dream-svg-img").src = d.svgCardEndpoint;
      byId("dream-post-preview").textContent = d.shareText || "";
    }
    async function loadDream(query) {
      try {
        const d = await getJson("/v1/dream-team?" + query);
        applyDreamTeamToInputs(d.team);
        updateDreamPreview(d);
      } catch (e) { byId("dream-post-preview").textContent = "The team could not be loaded: " + e.message; }
    }
    async function refreshDreamTeam() {
      const payload = { teamName: byId("dream-name").value, handle: byId("dream-handle").value, dailyCostLabel: "$0.00/day", zeroTrainOnly: true };
      for (const [role, id] of Object.entries(DREAM_FIELDS)) payload[role] = { role, model: byId(id).value, note: DREAM_NOTES[role] };
      try {
        updateDreamPreview(await getJson("/v1/dream-team", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));
      } catch (e) { byId("dream-post-preview").textContent = "The card could not be drawn: " + e.message; }
    }
    function downloadDreamSvg() {
      const a = document.createElement("a");
      a.href = currentDreamState ? currentDreamState.svgCardEndpoint : "/v1/dream-team/card.svg";
      a.download = "freerouter-dream-team.svg";
      a.click();
    }

    // ------------------------------------------------------------- project policy

    const MODES = {
      "optimum-mix": ["neutral", "Free first, then paid within the budget"],
      "free-only": ["success", "Free models only"],
      "subscription-only": ["info", "A subscription only"],
      "paid-api-only": ["warning", "Paid APIs only"],
    };

    async function loadStatus(force) {
      status = await getJson(force ? "/v1/status?refresh=1" : "/v1/status");
    }
    const LEVELS = { standard: "No small models.", frontier: "Top models only." };
    // The model preferences of a rule, in words.
    function preferenceText(p) {
      const w = p.preferences || {};
      const names = (list) => list.map((m) => '<code class="gc-code">' + esc(m) + "</code>").join(", ");
      const prefer = w.prefer || [];
      const avoid = w.avoid || [];
      return (prefer.length ? "<p>Tries first: " + names(prefer) + ". " + (w.strict ? "Stops when none of them can answer." : "Then the best other model.") + "</p>" : "") +
        (avoid.length ? "<p>Never uses: " + names(avoid) + ".</p>" : "") + (LEVELS[w.minTier] ? "<p>" + LEVELS[w.minTier] + "</p>" : "");
    }
    let policies = [];
    let shownRule = ""; // the rule the form shows, as project and time of its last change
    const ruleKey = (p) => p.project + "|" + (p.updatedAt || "");
    function showRule(p) {
      const w = p.preferences || {};
      byId("pol-project").value = p.project;
      byId("pol-mode").value = p.mode;
      byId("pol-sub").value = p.preferredSubscription || "agy";
      byId("pol-notrain").checked = Boolean(p.requireNoDataTraining);
      byId("pol-prefer").value = (w.prefer || []).join("\n");
      byId("pol-avoid").value = (w.avoid || []).join("\n");
      byId("pol-mintier").value = LEVELS[w.minTier] ? w.minTier : "";
      byId("pol-strict").checked = Boolean(w.strict);
      shownRule = ruleKey(p);
    }
    const modelLines = (id) => byId(id).value.split(/[\n,]+/).map((m) => m.trim()).filter(Boolean);
    function addModel(listId) {
      const model = byId("pol-model").value;
      if (!model) { byId("pol-result").textContent = "Choose a model first."; byId("pol-model").focus(); return; }
      const lines = modelLines(listId);
      if (!lines.includes(model)) lines.push(model);
      byId(listId).value = lines.join("\n");
      byId("pol-result").textContent = model + " is in the list. Save the rule to use it.";
    }
    async function loadModelPicker() {
      if (byId("pol-model").dataset.filled) return;
      try {
        const models = ((await getJson("/v1/models")).data || []).filter((m) => m.meta && !m.meta.virtual);
        if (!models.length) return;
        byId("pol-model").innerHTML = '<option value="">Choose a model</option>' + models.map((m) => '<option value="' + esc(m.id) + '">' + esc(m.id) + (m.meta.privacyTier === "private-safe" ? "" : " (may train on data)") + "</option>").join("");
        byId("pol-model").dataset.filled = "1";
      } catch (e) { /* the lists can still be typed */ }
    }

    async function loadPolicies() {
      loadModelPicker();
      try {
        await loadStatus(false);
        policies = status.projectPolicies || [];
        byId("policies-output").innerHTML = policies.length
          ? policies.map((p) => {
              const mode = MODES[p.mode] || MODES["optimum-mix"];
              return card(esc(p.project),
                "<p>" + esc(mode[1]) + (p.mode === "subscription-only" ? " (" + esc(p.preferredSubscription || "agy") + ")" : "") + ". " +
                (p.requireNoDataTraining ? "Providers that may train on data are never used." : "Providers that may train on data are used only when no other free model can answer.") + "</p>" + preferenceText(p),
                '<button class="gc-btn gc-btn--sm gc-btn--ghost" type="button" data-edit-policy="' + esc(p.project) + '" aria-label="Change the rule for ' + esc(p.project) + '">' + icon("wrench") + 'Change</button><button class="gc-btn gc-btn--sm gc-btn--ghost" type="button" data-remove-policy="' + esc(p.project) + '" aria-label="Remove the rule for ' + esc(p.project) + '">' + icon("trash") + "Remove</button>");
            }).join("")
          : '<div class="gc-empty"><p class="gc-empty__title">No rule yet</p><p class="gc-empty__text">Every project uses free models first, then paid ones within the budget.</p></div>';
      } catch (e) { failed("policies-output", e); }
    }
    async function changePolicy(work, done) {
      const out = byId("pol-result");
      try {
        out.textContent = (await work()) || done;
        await loadPolicies();
      } catch (e) { out.textContent = "That did not work: " + e.message; }
    }
    function saveProjectPolicy() {
      const project = byId("pol-project").value.trim();
      if (!project) { byId("pol-result").textContent = "Enter a project name first."; byId("pol-project").focus(); return; }
      changePolicy(async () => {
        // The form replaces the whole rule, so a rule that it doesn't show yet is shown first, not overwritten.
        const now = ((await getJson("/v1/policies")).policies || []).find((p) => p.project.toLowerCase() === project.toLowerCase());
        if (now && ruleKey(now) !== shownRule) {
          showRule(now);
          return "Nothing was saved: " + now.project + " already has a rule. The form shows it now. Change it and save again.";
        }
        const saved = await getJson("/v1/policies", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            project, mode: byId("pol-mode").value, preferredSubscription: byId("pol-sub").value, requireNoDataTraining: byId("pol-notrain").checked,
            preferences: { prefer: modelLines("pol-prefer"), avoid: modelLines("pol-avoid"), minTier: byId("pol-mintier").value || null, strict: byId("pol-strict").checked },
          }),
        });
        if (saved.policy) shownRule = ruleKey(saved.policy);
      }, "Rule for " + project + " saved.");
    }
    function deleteProjectPolicy(project) {
      changePolicy(async () => { await getJson("/v1/policies?project=" + encodeURIComponent(project), { method: "DELETE" }); }, "Rule for " + project + " removed.");
    }

    // ------------------------------------------------------------- job advisor

    async function loadRecommendation() {
      const qs = new URLSearchParams({ role: byId("rec-role").value, task: byId("rec-task").value, tolerance: byId("rec-tolerance").value, noTrain: byId("rec-notrain").checked ? "1" : "0" });
      try {
        const d = await getJson("/v1/recommend?" + qs.toString());
        const c = d.comparison || {};
        const f = c.bestFreeReadyNow || c.bestFreeOverall;
        const s = c.bestSubscriptionReadyNow;
        const p = c.bestPaidApi;
        const fm = d.formulaMetadata;
        let html = card("Advice", "<p>" + esc(d.rationale) + "</p>", badge("neutral", "shield", quality(d.tolerance)));
        if (f) {
          html += card("Best free: <code>" + esc(f.id) + "</code>",
            '<p class="fr-row"><span>Fit for the job: <span class="gc-tag gc-tag--info">' + (f.suitabilityScore == null ? "not measured" : esc(f.suitabilityScore) + "/100") + '</span></span><span class="fr-muted">' + (f.readyNow ? "Ready now, $0.00" : "Needs a key or is resting, $0.00") + "</span></p>", trainBadge(f.trainsOnData));
        }
        if (s) html += card("Best subscription: <code>" + esc(s.id) + "</code>", '<p>Fit for the job: ' + esc(s.suitabilityScore) + "/100 · " + esc(s.quotaStatus) + ' · provider in city.toml: <code>' + esc(s.cityProvider) + "</code></p>", trainBadge(false));
        if (p) html += card("Best paid API: <code>" + esc(p.id) + "</code>", "<p>Fit for the job: " + esc(p.suitabilityScore) + "/100 · " + esc(p.costSummary) + "</p>", trainBadge(false));
        if (fm) {
          html += card("Use it for a bead", '<p class="fr-muted">Runs ' + esc(fm["gc.run_target"]) + " with " + esc(fm["gc.provider"]) + " and " + esc(fm["gc.model"]) + ".</p>" +
            (d.beadStampCommand ? '<pre class="fr-code" id="formula-stamp-cmd">' + esc(d.beadStampCommand) + "</pre>" : ""),
            d.beadStampCommand ? '<button class="gc-btn gc-btn--sm" type="button" data-copy-el="formula-stamp-cmd">' + icon("copy") + "Copy command</button>" : "");
        }
        byId("rec-output").innerHTML = html;
      } catch (e) { failed("rec-output", e); }
    }

    // ------------------------------------------------------------- model guide

    async function loadGuide() {
      try {
        guide = (await getJson("/v1/model-guide")).models || [];
        renderGuide();
      } catch (e) { failed("encyclopedia-wrap", e); }
      try {
        const b = await getJson("/v1/benchmark-selector");
        byId("benchmark-wrap").innerHTML = '<div class="gc-table-wrap" tabindex="0" role="region" aria-label="Selector simulation"><table class="gc-table"><thead><tr><th>Way to choose</th><th>Quality kept</th><th>Privacy kept</th><th>Available under limits</th><th>Cost per day</th><th>Total</th></tr></thead><tbody>' +
          Object.values(b.results || {}).map((r) => "<tr><td>" + esc(r.label) + "</td><td>" + r.qualityGatePassPct.toFixed(1) + "%</td><td>" + r.privacyCompliancePct.toFixed(1) + "%</td><td>" + r.availabilityUnder429Pct.toFixed(1) + '%</td><td class="fr-num">$' + r.simulatedDailyCostUsd.toFixed(2) + '</td><td class="fr-num">' + r.overallCompositeScore.toFixed(1) + " of 100</td></tr>").join("") + "</tbody></table></div>";
      } catch (e) { failed("benchmark-wrap", e); }
    }
    function renderGuide() {
      const q = byId("encyclopedia-search").value.toLowerCase().trim();
      const show = byId("encyclopedia-filter").value;
      const hits = guide.filter((m) => {
        if (show === "zero-train" && m.trainsOnData) return false;
        if (show === "critical" && !m.criticalEligible) return false;
        if (["free", "subscription", "paid-api"].includes(show) && m.tierType !== show) return false;
        return !q || [m.id, m.label, m.providerName, m.overview, ...(m.bestFor || []), ...(m.notSuitableFor || []), ...(m.recommendedRoles || [])].join(" ").toLowerCase().includes(q);
      });
      byId("enc-count").textContent = hits.length + " of " + guide.length + " models";
      byId("encyclopedia-wrap").innerHTML = '<div class="fr-cards">' + hits.map((m) =>
        card("<code>" + esc(m.providerId + "/" + m.id) + "</code>",
          "<p>" + esc(m.overview) + "</p><h4>Good for</h4>" + items(m.bestFor) + "<h4>Not for</h4>" + items(m.notSuitableFor) +
          '<p class="fr-muted">Context: ' + (m.contextWindow ? fmtNum(m.contextWindow) + " tokens" : "not known") + " · Roles: " + esc((m.recommendedRoles || []).join(", ")) +
          (m.measuredPerf && m.measuredPerf.benchmarkScore ? " · " + esc(m.measuredPerf.benchmarkScore) + " · " + esc(m.measuredPerf.speedTokPerSec || "-") + " tokens per second" : "") + "</p>",
          (m.criticalEligible ? badge("accent", "check", "Top model") : "") + trainBadge(m.trainsOnData))).join("") + "</div>";
    }

    // ------------------------------------------------------------- subscriptions

    function usedFillPct(b) {
      const u = b.usedPct != null ? b.usedPct : (b.remainingPct != null ? 100 - b.remainingPct : null);
      return u == null ? null : Math.max(0, Math.min(100, u));
    }
    function bucketCards(buckets, nowMs, prefix) {
      return (buckets || []).filter((b) => !b.disabled).map((b) => {
        const used = usedFillPct(b);
        const cd = fmtCountdownMs(b.resetAtMs, nowMs);
        const text = used == null ? "Unknown since reset" : Math.round(used) + "% used, " + Math.round(100 - used) + "% left";
        const facts = [sourceText(b, nowMs)].filter(Boolean);
        if (cd) facts.push("Resets in " + cd + " (" + fmtLocalClock(b.resetAtMs) + ")");
        else if (b.description) facts.push(b.description);
        if (b.dayOfCycle) facts.push(b.dayOfCycle);
        if (b.note) facts.push(b.note);
        return card(esc((prefix ? prefix + ": " : "") + String(b.name).replace(" Limit Remaining", "")),
          (used == null ? "" : '<progress class="gc-progress gc-progress--' + (used >= 85 ? "warning" : "success") + '" max="100" value="' + used + '" aria-label="' + esc(text) + '"></progress>') +
          '<p class="fr-muted">' + esc(facts.join(" · ")) + "</p>",
          used == null ? badge("neutral", "info", text) : used >= 85 ? badge("warning", "warning", text) : b.stale ? badge("neutral", "clock", text) : badge("info", "check", text));
      }).join("");
    }
    async function loadAccounts(force) {
      const ids = ["agy-body", "claude-body", "codex-body", "or-body", "cf-body", "ledger-body"];
      try { await loadStatus(force); } catch (e) { ids.forEach((id) => failed(id, e)); return; }
      const nowMs = Date.now();
      const a = status.accounts || {};
      const sub = (name) => (a.subscriptions || []).find((s) => s.provider === name) || {};
      const line = (text) => '<p class="fr-muted">' + text + "</p>";

      const agy = sub("antigravity");
      byId("agy-body").innerHTML = agy.loggedIn
        ? (agy.groups || []).map((g) => bucketCards(g.buckets, nowMs, g.displayName || g.name)).join("") || line("No active limits reported.")
        : line("Not signed in. Run <code>agy login</code> to see what is left.");

      const claude = sub("claude");
      const cb = claude.localBurn || {};
      byId("claude-body").innerHTML = (bucketCards(claude.buckets, nowMs) || line("No figures yet.")) +
        line((claude.loggedIn ? "Signed in. " : "Not signed in. ") + "On this machine: " + fmtNum(cb.turns5h) + " turns in 5 hours, " + fmtNum(cb.turns7d) + " in 7 days" + (cb.turnsSinceSync ? ", " + fmtNum(cb.turnsSinceSync) + " since the last paste" : "") + ".");

      const codex = sub("codex");
      const xb = codex.localBurn || {};
      byId("codex-body").innerHTML = (bucketCards(codex.buckets, nowMs) || line("Nothing pasted yet.")) +
        line((codex.loggedIn ? "Signed in. " : "Not signed in. ") + "On this machine: " + fmtNum(xb.sessions5h) + " sessions in 5 hours, " + fmtNum(xb.sessions7d) + " in 7 days" + (xb.sessionsSinceSync ? ", " + fmtNum(xb.sessionsSinceSync) + " since the last paste" : "") + ".");

      const or = a.openrouter || {};
      const usd = (n, digits) => "$" + Number(n || 0).toFixed(digits);
      let html = "";
      if (or.accountCredits) html += card("Account balance", line("Bought " + usd(or.accountCredits.totalCreditsUsd, 2) + ", used " + usd(or.accountCredits.totalUsageUsd, 4)), badge("success", "coin", usd(or.accountCredits.remainingUsd, 4) + " left"));
      if (or.keyScoped) html += card("This key", line((or.keyScoped.limitUsd != null ? usd(or.keyScoped.limitRemainingUsd, 2) + " of " + usd(or.keyScoped.limitUsd, 2) + " left. " : "") + "Today " + usd(or.keyScoped.usageDailyUsd, 4) + ", 7 days " + usd(or.keyScoped.usageWeeklyUsd, 4) + ", month " + usd(or.keyScoped.usageMonthlyUsd, 4)));
      byId("or-body").innerHTML = html || line(or.configured ? "Key set. The balance is not known." : "No key. Run <code>gc freerouter add-key openrouter</code>, then optionally <code>gc freerouter set-budget 2.00</code>.");

      const cf = status.cloudflare || {};
      byId("cf-body").innerHTML = line(cf.gatewayRoutingReady ? "On: <code>" + esc(cf.gatewayId) + "</code>. Repeated prompts are answered from its cache for an hour." : "Off: requests go to the providers directly. Run <code>gc freerouter add-key cloudflare</code> to set it up.") +
        line("Free allowance today: " + fmtNum(cf.neuronsUsedToday) + " of " + fmtNum(cf.neuronWatermarkCap) + " units used, resets in " + esc(fmtCountdownMs(cf.resetsAtMs, nowMs) || "an unknown time") + ".");

      const gcl = a.gasCityLedger;
      byId("ledger-body").innerHTML = line(gcl && gcl.available
        ? usd(gcl.totalEstListValueUsd, 2) + " at list price over " + fmtNum(gcl.totalInvocations) + " agent runs, " + usd(gcl.estListValueUsd24h, 2) + " of it in the last 24 hours."
        : "Not known: Gas City's usage log was not found.");
    }
    async function calibrateTool(provider) {
      const box = byId("paste-" + provider);
      const out = byId("paste-" + provider + "-result");
      if (!box.value.trim()) { out.textContent = "Paste the usage text first."; box.focus(); return; }
      try {
        await getJson("/v1/accounts/calibrate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, text: box.value }) });
        box.value = "";
        out.textContent = "Saved.";
        await loadAccounts(true);
      } catch (e) { out.textContent = "Not saved: " + e.message; }
    }

    // ------------------------------------------------------------- request log

    // The router's full sentence is long: its start is shown, the rest opens on demand.
    function why(e) {
      const text = String(e.rationale || e.errorCode || e.status);
      const asked = e.preference && e.preference.why ? "<p>" + esc(e.preference.why) + "</p>" : "";
      if (text.length <= 90) return asked + esc(text);
      return asked + '<details class="fr-details"><summary>' + esc(text.slice(0, 80).replace(/\s+\S*$/, "")) + "…</summary>" + esc(text) + "</details>";
    }

    async function loadAuditLog() {
      const qs = new URLSearchParams({ limit: "60" });
      ["project", "job", "model", "tolerance"].forEach((k) => { const v = byId("aud-filter-" + k).value.trim(); if (v) qs.set(k, v); });
      try {
        const d = await getJson("/v1/audit?" + qs.toString());
        const entries = d.entries || [];
        byId("audit-count").textContent = fmtNum(d.totalMatched) + " requests match" + (d.attemptLines ? ", with " + fmtNum(d.attemptLines) + " more lines about a single try" : "") + ". Showing the last " + fmtNum(entries.length) + ".";
        byId("audit-projects-wrap").innerHTML = d.byProject && d.byProject.length
          ? '<div class="gc-table-wrap" tabindex="0" role="region" aria-label="By project"><table class="gc-table"><thead><tr><th>Project</th><th>Jobs</th><th>Requests</th><th>Tokens in / out</th><th>Models</th><th>Sent to providers that may train</th><th>Spent</th></tr></thead><tbody>' +
            d.byProject.map((p) => '<tr><td><button class="gc-btn gc-btn--ghost gc-btn--sm aud-project-link" type="button" data-project="' + esc(p.project) + '">' + esc(p.project) + '</button></td><td class="fr-num">' + fmtNum(p.jobsCount) + '</td><td class="fr-num">' + fmtNum(p.requests) + '</td><td class="fr-num">' + fmtNum(p.tokensIn) + " / " + fmtNum(p.tokensOut) + '</td><td class="fr-model">' + (p.modelsUsed || []).map(esc).join("<br>") + '</td><td class="fr-num">' + fmtNum(p.trainedOnDataRequests) + '</td><td class="fr-num">$' + Number(p.costUsd || 0).toFixed(4) + "</td></tr>").join("") + "</tbody></table></div>"
          : '<p class="fr-muted">No project matches.</p>';
        byId("audit-rows").innerHTML = entries.length
          ? '<div class="gc-table-wrap" tabindex="0" role="region" aria-label="Requests"><table class="gc-table"><thead><tr><th>Time</th><th>Project</th><th>Job</th><th>Agent</th><th>Model</th><th>Quality</th><th>Why this model</th><th>Your data</th><th>Wait</th><th>Tokens in / out</th><th>Cost</th></tr></thead><tbody>' +
            entries.map((e) => '<tr><td class="fr-num">' + esc(fmtLocalClock(Date.parse(e.at))) + "</td><td>" + esc(e.project) + "</td><td><code>" + esc(e.job) + "</code></td><td>" + esc(e.agent) + '</td><td class="fr-model">' + esc(e.compositeModel || e.requestedModel || "-") + (e.status === "ok" ? "" : "<br>" + badge("danger", "error", e.errorCode || e.status)) + "</td><td>" + quality(e.tolerance) + '</td><td class="fr-why-cell">' + why(e) + "</td><td>" + (e.status !== "ok" ? "Not sent" : e.trainsOnData ? "May train" : "No training") + '</td><td class="fr-num">' + fmtNum(e.latencyMs) + ' ms</td><td class="fr-num">' + fmtNum(e.tokensIn) + " / " + fmtNum(e.tokensOut) + '</td><td class="fr-num">$' + Number(e.costUsd || 0).toFixed(4) + "</td></tr>").join("") + "</tbody></table></div>"
          : '<p class="fr-muted">No request matches.</p>';
      } catch (e) { failed("audit-rows", e); }
    }
    function clearAuditFilters() {
      ["project", "job", "model", "tolerance"].forEach((k) => { byId("aud-filter-" + k).value = ""; });
      loadAuditLog();
    }

    // ------------------------------------------------------------- wiring

    const LOADERS = {
      packs: loadActivityPacks,
      "dream-team": () => {
        if (currentDreamState) return;
        const code = new URLSearchParams(location.search).get("dreamteam");
        loadDream(code ? "code=" + encodeURIComponent(code) : "presetId=zero-dollar-steampunk");
      },
      policy: loadPolicies,
      advisor: loadRecommendation,
      guide: loadGuide,
      accounts: () => loadAccounts(false),
      requests: loadAuditLog,
    };
    document.addEventListener("fr:page", (ev) => {
      openTool = ev.detail.tool;
      if (Object.prototype.hasOwnProperty.call(LOADERS, openTool)) LOADERS[openTool]();
    });

    document.addEventListener("click", (e) => {
      const at = (sel) => e.target.closest(sel);
      let el;
      if ((el = at("[data-copy-el]"))) copyTextEl(el.dataset.copyEl, el);
      else if ((el = at("[data-snippet]"))) copyRawText(el.dataset.snippet, el);
      else if ((el = at("[data-preset]"))) loadDream("presetId=" + encodeURIComponent(el.dataset.preset));
      else if ((el = at("[data-calibrate]"))) calibrateTool(el.dataset.calibrate);
      else if ((el = at("[data-remove-policy]"))) deleteProjectPolicy(el.dataset.removePolicy);
      else if ((el = at("[data-edit-policy]"))) {
        const rule = policies.find((p) => p.project === el.dataset.editPolicy);
        if (rule) { showRule(rule); byId("pol-result").textContent = "The form shows the rule for " + rule.project + "."; byId("pol-project").focus(); }
      }
      else if ((el = at("[data-add-model]"))) addModel(el.dataset.addModel);
      else if ((el = at(".aud-project-link"))) { byId("aud-filter-project").value = el.dataset.project || ""; loadAuditLog(); }
      else if (at("#pol-save-btn")) saveProjectPolicy();
      else if (at("#aud-clear-btn")) clearAuditFilters();
      else if (at("#dream-download-btn")) downloadDreamSvg();
      else if ((el = at("#dream-copy-url-btn")) && currentDreamState) copyRawText(currentDreamState.shareUrl, el);
      else if ((el = at("#dream-copy-social-btn")) && currentDreamState) copyRawText(currentDreamState.shareText, el);
    });
    ["rec-role", "rec-task", "rec-tolerance", "rec-notrain"].forEach((id) => byId(id).addEventListener("change", loadRecommendation));
    byId("encyclopedia-search").addEventListener("input", renderGuide);
    byId("encyclopedia-filter").addEventListener("change", renderGuide);
    ["project", "job", "model"].forEach((k) => byId("aud-filter-" + k).addEventListener("input", loadAuditLog));
    byId("aud-filter-tolerance").addEventListener("change", loadAuditLog);
    ["dream-name", "dream-handle", ...Object.values(DREAM_FIELDS)].forEach((id) => byId(id).addEventListener("input", refreshDreamTeam));
    setInterval(() => { if (openTool === "requests" && !document.hidden && !document.querySelector('[data-tool="requests"] details[open]') && !document.activeElement.closest("#audit-projects-wrap, #audit-rows")) loadAuditLog(); }, 10000);
})();
