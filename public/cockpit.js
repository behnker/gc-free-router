// Free Router cockpit: the shell and the four pages (Overview, Traffic, Models, Providers).
// Every number comes from GET /v1/cockpit (src/insights.mjs). A number that is not recorded reads "not known".
// The tools behind More live in more.js.
(function () {
  "use strict";

  const PAGES = {
    overview: { title: "Overview", render: overviewPage },
    traffic: { title: "Traffic", render: trafficPage },
    models: { title: "Models", render: modelsPage },
    providers: { title: "Providers", render: providersPage },
    more: { title: "More", render: morePage },
  };
  const RANGES = [["1h", "Last hour"], ["24h", "24 hours"], ["7d", "7 days"]];

  const state = {
    data: null,
    page: "overview",
    sub: "",
    range: "24h",
    unanswered: false,
    role: null, // the job shown under "Change a job's model"
    model: null, // the model shown as "After"
    picked: false, // the operator picked that model; otherwise the page offers it
    withdrawn: null, // a model that was offered until its recommendation went away
    shownFor: null, // the job that role and model were settled for: a refresh never swaps them
    done: null, // the change just made: { role, before, after }, as it was shown
    provider: null,
    lastOkMs: null,
    offline: false,
    busy: null,
    notice: null,
  };

  // ------------------------------------------------------------- small helpers

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function icon(name, small) {
    return '<svg class="gc-icon' + (small ? " gc-icon--sm" : "") + '" aria-hidden="true"><use href="/cockpit/gcds/icons.svg#gc-' + esc(name) + '"/></svg>';
  }
  const num = (n) => (n == null ? "not known" : Number(n).toLocaleString("en-US"));
  const count = (n, one, many) => num(n) + " " + (n === 1 ? one : many || one + "s");
  const wait = (ms) => (ms == null ? "not known" : ms < 950 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s");
  const shortModel = (id) => String(id || "").split("/").pop();
  function pct(p) {
    if (p == null) return "not known";
    if (p > 0 && p < 0.1) return "<0.1%";
    if (p > 99.9 && p < 100) return ">99.9%";
    return (Math.round(p * 10) / 10) + "%";
  }
  function clock(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === new Date().toDateString()) return time;
    return d.toLocaleDateString([], { day: "numeric", month: "short" }) + ", " + time;
  }
  function duration(sec) {
    if (sec >= 86400) return Math.round(sec / 86400) + " days";
    if (sec >= 7200) return Math.round(sec / 3600) + " hours";
    if (sec >= 120) return Math.round(sec / 60) + " minutes";
    return Math.max(1, Math.round(sec)) + " seconds";
  }
  const list = (names) => (names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]);

  function plate(span, iconName, title, body, extra) {
    const id = "h-" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return '<section class="gc-pane gc-glass gc-plate gc-plate--pane fr-span-' + span + '" aria-labelledby="' + id + '"><div class="gc-pane-head"><h2 class="gc-pane-title" id="' + id + '">' +
      icon(iconName) + esc(title) + "</h2>" + (extra || "") + "</div>" + body + "</section>";
  }
  const characterTile = (role) => '<span class="gc-character__tile gc-glass">' + icon(role.icon) + "</span>";
  const character = (role) => '<span class="gc-character gc-character--sm">' + characterTile(role) + "</span>";

  const note = (iconName, text) => '<p class="fr-note">' + icon(iconName, true) + "<span>" + text + "</span></p>";
  const head = (name, question, answer) =>
    '<header class="fr-page-head"><span class="gc-eyebrow">' + esc(name) + '</span><h1 id="page-title" tabindex="-1">' + esc(question) + "</h1><p>" + answer + "</p></header>";
  const badge = (tone, iconName, text) => '<span class="gc-badge gc-badge--' + tone + '">' + icon(iconName, true) + esc(text) + "</span>";
  const crewOf = (id) => state.data.crew.find((c) => c.id === id) || { id, label: id, icon: "user" };

  function coverageNote(w) {
    const c = w.coverage;
    if (c.complete && !c.reason) return "";
    if (c.reason === "no-history") return "No request is in the log yet.";
    if (!c.complete) return "Counted from " + esc(clock(c.countedFrom)) + " only: older requests of this period are no longer in the log the router reads.";
    if (c.reason === "history-starts") return "The log starts at " + esc(clock(c.countedFrom)) + ".";
    return "";
  }

  // ------------------------------------------------------------- Overview

  const SHARE_TONES = ["info", "success", "accent"];

  function shareBar(w) {
    if (!w.byProvider.length) return '<p class="fr-muted">No answered request in this period.</p>';
    const idle = state.data.providers.filter((p) => p.configured && !w.byProvider.some((b) => b.id === p.id));
    const label = w.byProvider.map((p) => p.name + " " + num(p.requests) + " requests, " + pct(p.sharePct)).join("; ");
    return '<div class="fr-share" role="img" aria-label="' + esc(label) + '">' +
      w.byProvider.map((p, i) => '<span class="fr-seg fr-seg--' + (SHARE_TONES[i] || "neutral") + '" data-grow="' + p.requests + '"></span>').join("") +
      '</div><ul class="fr-legend">' +
      w.byProvider.map((p, i) =>
        '<li><span class="fr-key fr-seg--' + (SHARE_TONES[i] || "neutral") + '"></span>' + esc(p.name) + '<span class="fr-num">' + num(p.requests) + '</span><span class="fr-muted fr-small">' + pct(p.sharePct) + "</span></li>").join("") +
      (idle.length ? '<li class="fr-muted">' + icon("pause", true) + "No answers: " + esc(list(idle.map((p) => p.name))) + "</li>" : "") +
      "</ul>";
  }

  function stat(iconName, label, value) {
    return '<div class="fr-stat"><span class="gc-eyebrow">' + icon(iconName, true) + esc(label) + '</span><span class="fr-num">' + esc(value) + "</span></div>";
  }
  const money = (usd) => (usd > 0 && usd < 0.0001 ? "less than $0.0001" : "$" + Number(usd || 0).toFixed(usd > 0 && usd < 0.01 ? 4 : 2));

  function overviewPage() {
    const d = state.data;
    const day = d.windows["24h"];
    const week = d.windows["7d"];
    const top = day.byProvider[0];
    const unused = d.providers.filter((p) => p.group === "unused");
    const answer = !day.requests
      ? "No request came in during the last 24 hours."
      : (top ? esc(pct(top.sharePct)) + " of the answers came from " + esc(top.name) + ". " : "") +
        num(day.answered) + " of " + count(day.requests, "request") + " got an answer, and it cost " + (day.costUsd ? money(day.costUsd) : "nothing") + "." +
        (unused.length ? " " + esc(list(unused.map((p) => p.name))) + (unused.length === 1 ? " is ready and unused." : " are ready and unused.") : "");

    const windowBlock = (w) => '<div class="fr-window"><h3>' + esc(w.label) + "</h3>" + shareBar(w) + (coverageNote(w) ? note("info", coverageNote(w)) : "") + "</div>";
    // The same requests are not drawn twice.
    const sameWeek = week.coverage.complete ? "The last 7 days hold the same requests, so they have no bar of their own."
      : "The last 7 days have no bar of their own for the same reason.";
    const traffic = windowBlock(day) + (d.weekAddsNothing ? (week.requests ? note("info", sameWeek) : "") : windowBlock(week)) +
      '<div class="fr-stats" aria-label="Last 24 hours">' +
      stat("queue", "Requests, 24 h", num(day.requests)) + stat("check", "Answered", day.answeredPct == null ? "not known" : day.answeredPct + "%") +
      stat("clock", "Median wait", wait(day.medianWaitMs)) + stat("coin", "Spent", money(day.costUsd)) + "</div>";

    const crew = d.crew.map((role) => {
      const r = day.roles.find((x) => x.id === role.id);
      if (!role.jobs && !r.requests) return "";
      const m = r.models[0];
      const other = r.models.length - 1;
      return '<li class="gc-character gc-character--row"' + (r.requests ? "" : ' data-state="idle"') + ">" + characterTile(role) + '<span class="gc-character__name">' + esc(role.label) + '<span class="fr-num">' + num(r.requests) + "</span></span>" +
        '<span class="gc-character__state">' + (m ? esc(shortModel(m.model)) + (other ? " and " + count(other, "other") : "") : r.requests ? "No answer yet" : "No requests through Free Router") + "</span></li>";
    }).join("");

    const opps = d.opportunities.slice(0, 3).map((o, i) =>
      '<li class="fr-opp">' + icon(o.icon) + "<h3>" + esc(o.title) + "</h3><p>" + esc(o.text) + '</p><a class="gc-btn gc-btn--sm ' + (i === 0 ? "gc-btn--primary" : "gc-btn--ghost") + '" href="' + esc(actionHref(o.action)) + '">' + esc(o.action.label) + icon("arrow-right", true) + "</a></li>").join("");

    return head("Overview", "Where is my traffic going, and is it healthy?", answer) + '<div class="fr-grid">' +
      plate(12, "convoy", "Answers by provider", traffic, '<a class="gc-btn gc-btn--ghost gc-btn--sm" href="#traffic">See every request' + icon("arrow-right", true) + "</a>") +
      plate(7, "user", "Who the crew talks to", '<p class="fr-small fr-muted">Requests in the last 24 hours, by the agent that sent them.</p><ul class="fr-crew">' + crew + "</ul>") +
      plate(5, "coin", "Room for more free use", opps ? '<ol class="fr-opps">' + opps + "</ol>" : '<div class="gc-empty"><p class="gc-empty__title">Nothing to improve right now</p><p class="gc-empty__text">No unused free quota, refusal or unanswered request was found.</p></div>') +
      "</div>";
  }

  function actionHref(a) {
    const q = new URLSearchParams();
    ["role", "model", "provider"].forEach((k) => { if (a[k]) q.set(k, a[k]); });
    if (a.unanswered) q.set("unanswered", "1");
    if (a.offered) q.set("offered", "1");
    const s = q.toString();
    return "#" + a.page + (s ? "?" + s : "");
  }

  // ------------------------------------------------------------- Traffic

  function inflightBody() {
    const items = state.data.inflight || [];
    if (!items.length) return '<div class="gc-empty"><p class="gc-empty__title">Nothing in flight</p><p class="gc-empty__text">A running request shows its sender, model and wait time here.</p></div>';
    return '<div class="gc-table-wrap"><table class="gc-table"><thead><tr><th>Sent by</th><th>Project</th><th>Model</th><th class="fr-right">Waiting</th></tr></thead><tbody>' +
      items.map((r) => {
        const role = crewOf(r.role);
        return '<tr><td><span class="fr-cell-icon">' + icon(role.icon, true) + esc(role.label) + "</span></td><td>" + esc(r.project) + '</td><td class="fr-model">' + esc(r.modelId ? shortModel(r.modelId) : "choosing a model") + '</td><td class="fr-num fr-right">' + wait(r.elapsedMs) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  const RESULTS = {
    ok: ["success", "Answered"],
    exhausted: ["warning", "No free model"],
    blocked: ["danger", "Blocked by a rule"],
    cancelled: ["idle", "Client left"],
  };

  function requestTable(rows, withReason) {
    return '<div class="gc-table-wrap" tabindex="0" role="region" aria-label="Requests"><table class="gc-table"><thead><tr><th>Time</th><th>Sent by</th><th>Project</th><th>Model</th><th>Result</th>' +
      (withReason ? "<th>Last reason</th>" : '<th class="fr-right">Wait</th>') + "</tr></thead><tbody>" +
      rows.map((r) => {
        const role = crewOf(r.role);
        const res = RESULTS[r.status] || ["danger", "Failed"];
        const model = r.modelId ? shortModel(r.modelId) : "asked for " + shortModel(r.requestedModel);
        return '<tr><td class="fr-num">' + esc(clock(r.at)) + '</td><td><span class="fr-cell-icon">' + icon(role.icon, true) + esc(role.label) + "</span></td><td>" + esc(r.project || "not known") + '</td><td><span class="fr-model">' + esc(model) + "</span>" + (r.preference ? '<p class="fr-asked">' + esc(r.preference) + "</p>" : "") +
          '</td><td><span class="fr-cell-icon"><span class="gc-dot gc-dot--' + res[0] + '"></span>' + res[1] + "</span></td>" +
          (withReason ? "<td>" + esc(r.lastReason || "not recorded") + "</td>" : '<td class="fr-num fr-right">' + (r.waitMs == null ? "none" : wait(r.waitMs)) + "</td>") + "</tr>";
      }).join("") + "</tbody></table></div>";
  }

  // The names only: what the fields held is never logged.
  function leftOutNote(w) {
    const l = w.leftOut;
    if (!l.requests) return "";
    const more = l.total - l.fields.length;
    return note("info", "Fields left out of " + count(l.requests, "request") + ", because a free call sends only fields known to be harmless: " +
      l.fields.map((f) => '<code class="gc-code">' + esc(f.name) + "</code> (" + num(f.count) + ")").join(", ") + (more > 0 ? " and " + num(more) + " more" : "") + ".");
  }

  function trafficPage() {
    const w = state.data.windows[state.range];
    const s = w.skips;
    const topModel = w.byModel[0];
    const answer = !w.requests
      ? "No request came in during this period."
      : (topModel ? pct((topModel.requests / w.answered) * 100) + " of the answers came from " + esc(shortModel(topModel.modelId)) + ". " : "No request was answered. ") +
        (s.medianPerAnswer ? "Before an answer, a request typically passed over " + count(s.medianPerAnswer, "other model") + (s.groups[0] ? ", most often because: " + esc(s.groups[0].label.toLowerCase()) : "") + "." : "");
    const names = Object.fromEntries(state.data.providers.map((p) => [p.id, p.name]));
    const outcome = (iconName, label, n) => n ? '<tr><td><span class="fr-cell-icon">' + icon(iconName, true) + label + '</span></td><td class="fr-num fr-right">' + num(n) + '</td><td class="fr-right fr-muted">none</td></tr>' : "";

    const answered = '<div class="gc-table-wrap"><table class="gc-table"><thead><tr><th>Provider and model</th><th class="fr-right">Requests</th><th class="fr-right">Median wait</th></tr></thead><tbody>' +
      w.byModel.map((m) => '<tr><td><span class="fr-cell-icon">' + icon("cloud", true) + esc(names[m.providerId] || m.providerId) + '</span><span class="fr-model">' + esc(shortModel(m.modelId)) + '</span></td><td class="fr-num fr-right">' + num(m.requests) + '</td><td class="fr-num fr-right">' + wait(m.medianWaitMs) + "</td></tr>").join("") +
      outcome("warning", "No free model was left", w.noModelFree) + outcome("shield", "Blocked by a project rule or the spending cap", w.blockedByRule) + outcome("minus", "The client left first", w.cancelled) + outcome("error", "Broke off or failed", w.failed) +
      (w.requests ? "" : '<tr><td colspan="3" class="fr-muted">No requests in this period.</td></tr>') + "</tbody></table></div>" + (coverageNote(w) ? note("info", coverageNote(w)) : "") + leftOutNote(w);

    const reasons = s.groups.length
      ? '<p class="fr-small fr-muted">' + num(s.total) + " skips across " + count(w.requests, "request") + '.</p><ul class="fr-reasons">' +
        s.groups.map((g) => "<li>" + icon(g.icon) + "<span>" + esc(g.label) + '</span><span class="fr-num">' + num(g.count) + '</span><progress class="gc-progress gc-progress--info" value="' + g.count + '" max="' + s.total + '" aria-label="' + esc(g.label) + '"></progress><p class="fr-why">' + esc(g.why) + "</p></li>").join("") + "</ul>" +
        (s.tried.length ? '<ul class="gc-meta">' + s.tried.map((t) => "<li>" + esc(t.label) + ": " + num(t.count) + "</li>").join("") + "</ul>" : "")
      : '<p class="fr-muted">No model was skipped in this period.</p>';

    const showing = state.unanswered && w.unansweredTotal > 0;
    const rows = showing ? w.unanswered : w.latest;
    const toggle = showing
      ? '<button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" id="list-toggle" data-act="show-latest">' + icon("arrow-right", true) + "Show the latest requests</button>"
      : w.unansweredTotal
        ? '<button class="gc-btn gc-btn--primary gc-btn--sm" type="button" id="list-toggle" data-act="show-unanswered">List the ' + count(w.unansweredTotal, "unanswered request") + "</button>"
        : "";
    const listed = rows.length
      ? requestTable(rows, showing) + note("info", (showing ? "Showing the last " + num(rows.length) + " of " + num(w.unansweredTotal) + ". " : "Showing the last " + num(rows.length) + " of " + num(w.requests) + ". ") + '<a href="#more/requests">Search the whole request log</a>')
      : '<p class="fr-muted">No requests in this period.</p>';

    return head("Traffic", "Where did requests go, and why?", answer) +
      '<div class="fr-range" role="group" aria-label="Time range"><span class="fr-small fr-muted">Show</span>' +
      RANGES.map(([id, label]) => '<button class="gc-btn gc-btn--sm' + (id === state.range ? "" : " gc-btn--ghost") + '" type="button" id="range-' + id + '" data-act="range" data-range="' + id + '" aria-pressed="' + (id === state.range) + '">' + (id === state.range ? icon("check", true) : "") + label + "</button>").join("") + "</div>" +
      '<div class="fr-grid">' +
      plate(12, "play", "In flight now", '<div id="inflight-body">' + inflightBody() + "</div>") +
      plate(7, "check", "Who answered", answered) +
      plate(5, "filter", "Why other models were skipped", reasons) +
      plate(12, "clock", showing ? "Unanswered requests" : "Latest requests", listed, toggle) + "</div>";
  }

  // ------------------------------------------------------------- Models

  function stageText(s) {
    const points = s.low === s.high ? s.score : s.low + " to " + s.high;
    const notes = (s.runs > 1 ? [s.runs + " runs"] : []).concat(s.provisional ? ["provisional"] : []);
    return s.label + " " + points + (notes.length ? " (" + notes.join(", ") + ")" : "");
  }
  const stagesText = (stages) => stages.map(stageText).join(" · ");
  const contextText = (m) => (m.contextWindow ? num(m.contextWindow) + " tokens" : "not known");
  const jobScoreText = (j) => (j.low === j.high ? j.score : j.low + " to " + j.high) + " of 100";
  const onTests = (names) => (names.length === 1 ? "on " + names[0] + " alone" : "on " + names.length + " tests: " + list(names));

  // Shows a job. A model given with picked is the operator's choice; without one the page offers the recommended model, if any.
  function showJob(role, model, picked) {
    state.role = role;
    state.model = model;
    state.picked = Boolean(picked);
    state.withdrawn = null;
    state.shownFor = picked ? role : null;
    state.done = null;
    state.notice = null;
  }

  // Settles the job and the offered model once. After that only the operator changes them; a refresh may only take back
  // an offer that is no longer a recommendation, and never puts another one in its place.
  function settleJob(rows) {
    let row = rows.find((r) => r.id === state.shownFor && r.id === state.role);
    if (!row) {
      row = rows.find((r) => r.id === state.role) || rows.find((r) => r.better) || rows.find((r) => r.requests > 0) || rows[0];
      if (row.id !== state.role || !state.model) { state.model = row.better; state.picked = false; }
      state.role = row.id;
      state.shownFor = row.id;
    }
    if (state.model && !state.picked && !state.done && !row.options.some((o) => o.model === state.model && o.recommended)) {
      state.withdrawn = row.current && row.current.model === state.model ? null : state.model;
      state.model = null;
    }
  }

  // The record of a free model that the router stopped because an answer cost money, or null.
  function stopOf(compositeId) {
    for (const p of state.data.providers) for (const s of p.stopped) if (s.compositeId === compositeId) return s;
    return null;
  }
  const costText = (s) => (s.count === 1 ? "an answer" : num(s.count) + " answers") + " cost " + money(s.costUsd);

  function side(label, m, cls, empty, compared) {
    if (!m) return '<div class="fr-side' + (cls || "") + '"><span class="gc-eyebrow">' + label + "</span><p>" + empty + "</p></div>";
    const job = compared ? compared.points + " of 100 " + onTests(compared.stages) : m.jobScore ? jobScoreText(m.jobScore) + " " + onTests(m.jobScore.stages) : "no score";
    return '<div class="fr-side' + (cls || "") + '"><span class="gc-eyebrow">' + label + '</span><span class="fr-model">' + esc(shortModel(m.modelId)) + "</span><dl><dt>Provider</dt><dd>" + esc(m.providerName) +
      "</dd><dt>For this job</dt><dd>" + esc(job) + "</dd><dt>All tests</dt><dd>" + esc(m.scores.length ? stagesText(m.scores) : "Never tested here") +
      "</dd><dt>Speed</dt><dd>" + (m.medianWaitMs != null ? wait(m.medianWaitMs) + " median wait" : m.testSpeedSec != null ? m.testSpeedSec + " s for a short answer (test)" : "not known") +
      "</dd><dt>Context</dt><dd>" + contextText(m) + "</dd><dt>Your data</dt><dd>" + (m.trainsOnData ? "May be used for training" : "Not used for training") + "</dd></dl></div>";
  }

  function changeWarnings(row, before, after, compared) {
    const warn = [];
    if (after.restSec) warn.push("This model is resting for another " + duration(after.restSec) + ". Until then the router's usual order answers.");
    if (after.fitsMostJobs === false) warn.push("Some of these requests are up to " + num(row.tokensInP90) + " tokens and this model takes " + num(after.promptLimit) + ". The bigger ones go to the router's other models.");
    if (after.trainsOnData) warn.push("This provider may train on your data. Private projects never use it, whatever you choose here.");
    if (before && before.providerId === after.providerId) warn.push("Both models are on " + after.providerName + ", so this changes quality, not how the load is spread.");
    if (!after.jobScore) warn.push("This model has no settled test score for this job.");
    else if (before && !before.jobScore) warn.push(shortModel(before.modelId) + ", used now, has no settled test score for this job, so nobody can say which of the two is better.");
    else if (before && !compared) warn.push("The two models took no test for this job in common, so their scores can't be compared.");
    else if (before && !compared.better) warn.push("The tests don't show that this model is better for the job.");
    return warn;
  }

  function changePane(rows) {
    const row = rows.find((r) => r.id === state.role);
    const role = crewOf(row.id);
    const done = state.done && state.done.role === row.id ? state.done : null;
    const cur = row.current;
    // After a change both sides stay as they were, so that nothing moves under the pointer.
    const before = done ? done.before : cur;
    const after = done ? done.after : row.options.find((o) => o.model === state.model) || null;
    const compared = after ? after.compared : null;
    const gone = !done && state.model && !after && !(cur && cur.model === state.model);
    const select = '<div class="fr-pick"><label class="gc-field"><span class="gc-label">Job</span><select class="gc-select" id="pick-role" data-pick="role">' +
      rows.map((r) => '<option value="' + r.id + '"' + (r.id === row.id ? " selected" : "") + ">" + esc(crewOf(r.id).label) + "</option>").join("") +
      '</select></label><label class="gc-field"><span class="gc-label">Free model to use</span><select class="gc-select" id="pick-model" data-pick="model"><option value=""' + (after && !done ? "" : " selected") + ">Pick a model</option>" +
      row.options.map((o) => '<option value="' + esc(o.model) + '"' + (after && !done && o.model === after.model ? " selected" : "") + ">" + esc(shortModel(o.modelId) + " · " + o.providerName + (o.model === row.better ? " · scored better" : o.jobScore ? " · tested for this job" : "") + (o.restSec ? " · resting" : "")) + "</option>").join("") + "</select></label></div>";
    const warn = after ? changeWarnings(row, before, after, compared) : [];
    const stop = cur && stopOf(cur.model);
    if (stop) warn.unshift(shortModel(cur.modelId) + (cur.chosen ? ", your choice for this job," : "") + " is stopped: " + costText(stop) + ". The router uses its other models until you clear it. Providers says how.");
    const busy = state.busy === "role" ? ' aria-disabled="true" aria-busy="true"' : "";
    const send = !after ? ""
      : done
        ? '<button class="gc-btn" type="button" id="role-apply" aria-disabled="true">' + "Sent " + esc(role.jobs) + " to " + esc(shortModel(after.modelId)) + "</button>"
        : '<button class="gc-btn' + (after.trainsOnData ? "" : " gc-btn--primary") + '" type="button" id="role-apply" data-act="apply-role" data-role="' + row.id + '" data-model="' + esc(after.model) + '"' + busy + ">Send " + esc(role.jobs) + " to " + esc(shortModel(after.modelId)) + "</button>";
    const undo = cur && cur.chosen ? '<div class="gc-btn-row"><button class="gc-btn gc-btn--ghost" type="button" id="role-clear" data-act="clear-role" data-role="' + row.id + '"' + busy + ">Let the router choose again</button></div>" : "";
    const blocked = stopOf(state.withdrawn || (gone ? state.model : null));
    const pickOne = blocked ? esc(shortModel(blocked.model)) + " is stopped: " + esc(costText(blocked)) + ". Pick another model above." : gone ? esc(shortModel(state.model)) + " can't be chosen now. Pick another model above." : state.withdrawn ? esc(shortModel(state.withdrawn)) + " is no longer recommended for this job. Pick a model above to compare it." : row.better ? "Pick a model above to compare it." : "No model is recommended for this job. Pick one above to compare it.";
    return select + '<div class="fr-change">' + side("Before", before, "", "The router chooses for each request. No recent requests to compare with.", compared && { points: compared.currentScore, stages: compared.stages }) + icon("arrow-right") +
      side("After", after, " fr-side--after", pickOne, compared && { points: compared.score, stages: compared.stages }) + "</div>" +
      note("info", "This applies to requests that let the router choose. If the model is resting or refuses, the router goes on with its usual order.") +
      warn.map((t) => note("warning", esc(t))).join("") +
      (send ? '<div class="gc-btn-row">' + send + "</div>" : "") + undo + noticeHtml();
  }

  function noticeHtml() {
    const n = state.notice;
    return n ? '<div class="gc-banner gc-banner--' + n.tone + '" id="notice" role="status" tabindex="-1">' + icon(n.tone === "danger" ? "error" : "check") + '<span class="gc-banner__text">' + esc(n.text) + "</span></div>" : "";
  }

  // The model that does the work, and the operator's choice when that is another one.
  function usesNow(c) {
    const use = c.use;
    if (stopOf(c.model) && !(c.chosen && use.answered && use.mostUsed !== c.model)) {
      return '<span class="fr-model">' + esc(shortModel(c.modelId)) + '</span><br><span class="fr-small fr-cell-icon">' + icon("error", true) + "Stopped: it cost money" + (c.chosen ? " · your choice" : "") + "</span>";
    }
    if (!c.chosen) return '<span class="fr-model">' + esc(shortModel(c.modelId)) + '</span><br><span class="fr-small fr-muted">' + esc(c.providerName) + " · chosen by the router</span>";
    if (!use.answered || use.mostUsed === c.model) {
      return '<span class="fr-model">' + esc(shortModel(c.modelId)) + '</span><br><span class="fr-small fr-muted">' + esc(c.providerName) + " · your choice" + (use.answered ? "" : ", no answer since") + "</span>";
    }
    return '<span class="fr-model">' + esc(shortModel(use.mostUsed)) + '</span><br><span class="fr-small fr-muted">Your choice, ' + esc(shortModel(c.modelId)) + ", gave " + num(use.byChoice) + " of " + count(use.answered, "answer") + " since you chose it" + (stopOf(c.model) ? "; it is stopped, because it cost money" : "") + "</span>";
  }

  function betterText(r) {
    const c = r.current;
    const b = r.better ? r.options.find((o) => o.model === r.better) : null;
    if (b) return '<span class="fr-model">' + esc(shortModel(b.modelId)) + '</span><br><span class="fr-small fr-muted">' + b.compared.score + " against " + b.compared.currentScore + " " + esc(onTests(b.compared.stages)) + "</span>";
    if (!c) return "";
    return c.jobScore ? "None found" : "Not known: the model used now has no score";
  }

  function modelsPage() {
    const d = state.data;
    const rows = d.roles;
    settleJob(rows);
    const active = rows.filter((r) => r.requests > 0);
    const names = (some) => (some.length === active.length && some.length > 1 ? "all of them" : esc(list(some.map((r) => crewOf(r.id).label))));
    const better = active.filter((r) => r.better);
    const unknown = active.filter((r) => r.current && !r.current.jobScore);
    const answer = !active.length
      ? "No crew job has used Free Router in the last 7 days."
      : esc(list(active.map((r) => crewOf(r.id).label))) + (active.length === 1 ? " uses" : " use") + " Free Router. " +
        (better.length ? "For " + names(better) + ", a free model that scored better on the same tests is ready. " : "") +
        (unknown.length ? "For " + names(unknown) + ", the model used now has no settled test score, so no model can be called better. " : "") +
        (!better.length && !unknown.length ? "No free model that is ready scored better on the same tests." : "");
    const table = '<div class="gc-table-wrap" tabindex="0" role="region" aria-label="Jobs and their models"><table class="gc-table fr-jobs"><thead><tr><th>Job</th><th>Uses now</th><th>Job score</th><th>Median wait</th><th>Context</th><th>Better free option</th><th><span class="gc-sr-only">Change</span></th></tr></thead><tbody>' +
      rows.map((r) => {
        const role = crewOf(r.id);
        const c = r.current;
        return "<tr" + (c ? "" : ' class="fr-muted"') + '><td><span class="fr-cell-icon">' + character(role) + esc(role.label) + "</span></td><td>" + (c ? usesNow(c) : "No requests in 7 days") + "</td><td>" +
          (c ? (c.jobScore ? esc(jobScoreText(c.jobScore)) + '<br><span class="fr-small fr-muted">' + count(c.jobScore.stages.length, "test") + " of " + r.tests.length + "</span>" : "No score") : "") + '</td><td class="fr-num">' + (c ? wait(c.medianWaitMs) : "") + '</td><td class="fr-num">' + (c ? num(c.contextWindow) : "") + "</td><td>" + betterText(r) +
          '</td><td><button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" id="change-' + r.id + '" data-act="pick-role" data-role="' + r.id + '" aria-label="Change the model for ' + esc(role.label) + '">Change</button></td></tr>';
      }).join("") + "</tbody></table></div>" + note("info", "The job score is the average of the tests that matter for the job, from this machine's model tests. Two models are only compared on tests both took. Provisional results don't count. Context is in tokens.");
    const tested = d.testedModels.length
      ? '<ul class="fr-tested">' + d.testedModels.map((m) => {
          const ok = m.stages.length > 0;
          const stopped = stopOf(m.model);
          return '<li><span class="fr-cell-icon"><span class="gc-dot gc-dot--' + (stopped ? "danger" : ok ? "success" : "warning") + '"></span><span class="fr-model">' + esc(shortModel(m.model)) + '</span></span><span class="fr-small fr-muted">' + (stopped ? "Stopped: it cost money · " : "") + esc(ok ? stagesText(m.stages) : "No score yet: " + (m.unfinished || "not finished")) + "</span></li>";
        }).join("") + "</ul>" + (d.testedModels.some((m) => m.stages.some((s) => s.provisional)) ? note("warning", "Provisional: measured before the scoring of that test was corrected. It counts once it is measured or checked again.") : "")
      : '<div class="gc-empty"><p class="gc-empty__title">No model was tested on this machine</p></div>';
    return head("Models", "Which model should do which job?", answer) + '<div class="fr-grid">' +
      plate(12, "chip", "Jobs and their models", table) +
      plate(7, "refresh", "Change a job's model", changePane(rows)) +
      plate(5, "formula", "Test results, points of 100", tested + note("play", 'To test another model, run <code class="gc-code">gc freerouter model-test</code>.'), '<a class="gc-btn gc-btn--ghost gc-btn--sm" href="#more/guide">Model guide' + icon("arrow-right", true) + "</a>") + "</div>";
  }

  // ------------------------------------------------------------- Providers

  const GROUPS = [
    ["in-use", "In use", "online", "success", "check", "In use"],
    ["unused", "Ready but unused", "pause", "info", "pause", "Ready"],
    ["stopped", "Stopped after a cost", "error", "danger", "error", "Stopped"],
    ["attention", "Refusing requests", "warning", "danger", "error", "Refuses"],
    ["waiting", "Cooling down or out of quota", "clock", "warning", "clock", "Waiting"],
    ["needs-key", "Needs a key", "key", "warning", "key", "No key"],
    ["off", "Off: no usable model", "minus", "info", "minus", "Off"],
  ];

  function leftText(p) {
    const h = p.headroom;
    if (!p.configured) return null;
    if (h.unit === "allowance") return h.left == null ? "Left today: not known" : num(h.left) + " of " + num(h.total) + " units left today";
    if (h.left == null) return "Left today: not known";
    return num(h.left) + " left on " + shortModel(h.model);
  }

  function whyText(p) {
    const parts = [];
    if (p.group === "attention") parts.push(p.refusalText);
    if (p.group !== "attention" && p.refusedModels) parts.push(count(p.refusedModels, "model") + (p.refusedModels === 1 ? " is" : " are") + " refused by the provider.");
    if (p.keyNote) parts.push(p.keyNote);
    if (p.group === "needs-key") parts.push("Add one with: gc freerouter add-key " + p.id + ".");
    if (p.group === "waiting") parts.push(p.outOfQuota && !p.restSec ? "The free quota is used up." : (p.usableModels === 1 ? "Its only usable model rests for another " : "All its models rest. The first is back in ") + duration(p.restSec) + (p.restReason ? ": " + p.restReason : "") + ".");
    if (p.group === "off") parts.push("The provider no longer offers any of the listed models for free.");
    if (["unused", "in-use"].includes(p.group) && p.topSkip && p.answered < p.topSkip.count) parts.push("Skipped " + num(p.topSkip.count) + " times in 24 h, mostly: " + p.topSkip.label.toLowerCase() + ".");
    if (p.headroom.left != null && p.headroom.resetsAtMs && p.group !== "attention") parts.push("The count starts again at " + clock(p.headroom.resetsAtMs) + ".");
    if (p.limitReset && !(p.headroom.left != null && p.headroom.resetsAtMs)) parts.push("The limit of " + shortModel(p.limitReset.model) + " starts again at " + clock(p.limitReset.atMs) + ".");
    return parts.join(" ");
  }

  // Which models rest, each with its own wait. The first few here, all of them in the model list below.
  const SHOWN_WAITS = 3;
  function waitLines(p) {
    // When all rest, the sentence above says it; only what is out of service gets its own line then.
    const all = p.group === "waiting" ? p.waits.filter((w) => w.outOfService) : p.waits;
    if (!all.length) return "";
    const more = all.length - SHOWN_WAITS;
    return '<ul class="fr-waits">' + all.slice(0, SHOWN_WAITS).map((w) =>
      "<li>" + icon(w.outOfService ? "error" : "clock", true) + '<span><span class="fr-model">' + esc(shortModel(w.model)) + "</span> " +
      (w.outOfService ? "is out of service at the provider. The router asks again in " + duration(w.sec) + "." : "rests for another " + duration(w.sec) + (w.why ? ": " + esc(w.why) : "") + ".") + "</span></li>").join("") +
      (more > 0 ? "<li>" + icon("more", true) + "<span>" + num(more) + " more " + (more === 1 ? "rests" : "rest") + ", see the list below.</span></li>" : "") + "</ul>";
  }
  // Each model that cost money although it is free: how much, when, and how to bring it back.
  function stopLines(p) {
    if (!p.stopped.length) return "";
    return '<ul class="fr-waits fr-stops">' + p.stopped.map((s) =>
      "<li>" + icon("error", true) + '<span><span class="fr-model">' + esc(shortModel(s.model)) + "</span> is stopped: it is free, but " + esc(costText(s)) + (s.count === 1 ? " (" : " (last: ") + esc(clock(s.lastAt)) +
      (s.answeredBy ? ", answered by " + esc(s.answeredBy) : "") + "). Check the bill at " + esc(p.name) + '. To use it again: <code class="gc-code">gc freerouter clear-refusals ' + esc(s.compositeId) + "</code></span></li>").join("") + "</ul>";
  }
  function modelState(m) {
    if (m.stopped) return " (stopped: it cost money)";
    if (m.retired) return " (retired)";
    if (m.refused) return " (refused)";
    if (m.notFree) return " (needs a paid plan)";
    if (m.outOfService) return " · out of service, asked again in " + duration(m.coolingSec);
    if (m.coolingSec) return " · rests " + duration(m.coolingSec) + (m.coolingWhy ? ": " + m.coolingWhy : "") + (m.providerSaysAt ? "; the provider says until " + clock(m.providerSaysAt) + ", the router asks sooner" : "");
    return "";
  }

  function notUsable(p) {
    const stopped = p.models.filter((m) => m.stopped && !m.retired).length;
    const retired = p.models.length - p.usableModels - stopped;
    return (stopped ? ", " + num(stopped) + " stopped" : "") + (retired ? ", " + num(retired) + " retired" : "");
  }

  function tile(p, tone, badgeIcon, badgeText) {
    const left = leftText(p);
    const why = whyText(p);
    const meta = [icon(p.configured ? "key" : "minus", true) + (p.keyless ? "No key needed" : p.configured ? "Key set" : "No key")];
    if (p.configured) meta.push(num(p.requestsToday) + " today");
    if (left) meta.push(esc(left));
    return '<li class="fr-tile' + (state.provider === p.id ? " fr-tile--focus" : "") + '" id="provider-' + p.id + '" tabindex="-1"><div class="fr-tile-head">' + icon("cloud") + "<h3>" + esc(p.name) + "</h3>" + badge(tone, badgeIcon, badgeText) + '</div><ul class="gc-meta">' +
      meta.map((m) => "<li>" + m + "</li>").join("") + "</ul>" + (why ? "<p>" + esc(why) + "</p>" : "") + stopLines(p) + waitLines(p) + '<details class="fr-details" id="models-of-' + p.id + '"><summary>' + count(p.usableModels, "usable model") + notUsable(p) + "</summary><ul>" +
      p.models.map((m) => '<li class="fr-model">' + esc(shortModel(m.id) + modelState(m)) + "</li>").join("") + "</ul>" + (p.quotaRule ? '<p>Quota: ' + esc(p.quotaRule) + "</p>" : "") + "</details>" +
      (!p.configured && p.signupUrl ? '<a class="fr-small" href="' + esc(p.signupUrl) + '" target="_blank" rel="noopener">Get a key from ' + esc(p.name) + "</a>" : "") +
      '<span class="gc-id">' + icon(p.trainsOnData ? "warning" : "shield", true) + " " + (p.trainsOnData ? "May train on your data" : "Doesn't train on your data") + "</span></li>";
  }

  function providersPage() {
    const all = state.data.providers;
    const by = (g) => all.filter((p) => p.group === g);
    const says = GROUPS.map(([id, label]) => [by(id).length, id === "needs-key" ? "without a key" : label.toLowerCase()]).filter(([n]) => n).map(([n, label]) => n + " " + label);
    const group = ([id, label, iconName, tone, bIcon, bText]) => {
      const items = by(id);
      if (!items.length && ["stopped", "attention"].includes(id)) return "";
      return '<section class="fr-group" aria-label="' + label + '"><h2>' + icon(iconName) + label + '<span class="gc-badge gc-badge--' + tone + '">' + items.length + "</span></h2>" +
        (items.length ? '<ul class="fr-tiles">' + items.map((p) => tile(p, tone, bIcon, bText)).join("") + "</ul>" : '<p class="fr-empty-group">None.</p>') + "</section>";
    };
    const pick = (ids) => GROUPS.filter((g) => ids.includes(g[0])).map(group).join("");
    const ready = all.filter((p) => p.configured).length;
    const synced = state.data.modelListsSyncedAt;
    const buttons = '<div class="gc-btn-row"><button class="gc-btn gc-btn--ghost gc-btn--sm" type="button" id="refresh-btn" data-act="refresh-quotas"' + (state.busy === "refresh" ? ' aria-disabled="true" aria-busy="true"' : "") + ">" + (state.busy === "refresh" ? "" : icon("refresh", true)) + 'Refresh quotas</button><button class="gc-btn gc-btn--primary gc-btn--sm" type="button" id="sync-models-btn" data-act="sync-models"' + (state.busy === "sync" ? ' aria-disabled="true" aria-busy="true"' : "") + ">" + (state.busy === "sync" ? "" : icon("refresh", true)) + "Sync model lists from " + count(ready, "provider") + "</button></div>";
    return head("Providers", "Which providers can I use, and how much is left?", esc(list(says)) + ".") + '<div class="fr-grid">' +
      plate(12, "cloud", all.length + " providers", noticeHtml() + '<div class="fr-groups"><div>' + pick(["in-use", "unused"]) + "</div><div>" + pick(["stopped", "attention", "waiting", "needs-key", "off"]) + "</div></div>" +
        note("info", (synced ? "Model lists were last synced " + esc(clock(synced)) + ". " : "Model lists were never synced. ") + "Requests today are counted from 00:00 UTC. A provider that doesn't report what is left shows “not known”."), buttons) + "</div>";
  }

  // ------------------------------------------------------------- More

  const TOOLS = [
    ["packs", "formula", "Activity packs", "Ready-made model sets for research, coding, design, video and more.", "Open activity packs"],
    ["dream-team", "artifact", "Dream Team and share", "Trading card of your five favourite models, to save or share.", "Open Dream Team"],
    ["outside", "external-link", "Use outside Gas City", "Copy-ready settings for editors, command-line tools and SDKs.", "Open the snippets"],
    ["policy", "shield", "Project policy", "Which projects are free-only or private, and which may train on data.", "Open project policy"],
    ["advisor", "wrench", "Job advisor", "Ask for the best free, subscription and paid model for one role and task.", "Open the advisor"],
    ["guide", "search", "Model guide", "What every model is good and bad at, and how the router compares with others.", "Open the model guide"],
    ["accounts", "coin", "Subscriptions and credits", "What is left on Gemini, Claude, ChatGPT and OpenRouter.", "Open subscriptions"],
    ["requests", "inbox", "Request log", "Search every logged request by project, job or model.", "Open the request log"],
  ];

  function morePage() {
    return head("More", "Everything else, in one place", "These tools work as before. They moved here so that the four main pages stay short.") + '<div class="fr-grid">' +
      plate(12, "more", "Tools", '<ul class="fr-more">' + TOOLS.map(([id, ic, title, text, label]) => '<li><article class="gc-card"><h3 class="gc-card__title">' + icon(ic) + title + "</h3><p>" + text + '</p><a class="gc-btn gc-btn--ghost gc-btn--sm" href="#more/' + id + '">' + label + "</a></article></li>").join("") + "</ul>") + "</div>";
  }

  // ------------------------------------------------------------- shell

  let lastHtml = null;

  // Redraws only when something changed, and keeps focus, open details and scrolled tables where they were.
  function draw() {
    const root = document.getElementById("page");
    const isTool = state.page === "more" && TOOLS.some(([id]) => id === state.sub);
    document.querySelectorAll("[data-tool]").forEach((el) => { el.hidden = !(isTool && el.dataset.tool === state.sub); });
    root.hidden = isTool;
    drawShell();
    if (isTool) { lastHtml = null; root.innerHTML = ""; return; }
    if (!state.data && state.page !== "more") {
      root.innerHTML = head(PAGES[state.page].title, state.offline ? "Free Router doesn't answer" : "Reading the router's log", state.offline ? "This page tries again every few seconds." : "One moment.");
      lastHtml = null;
      return;
    }
    const html = PAGES[state.page].render();
    if (html === lastHtml) return;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusId = focused ? focused.id : "";
    const wasAt = focused ? focused.getBoundingClientRect().top : 0;
    const open = [...root.querySelectorAll("details[open]")].map((el) => el.id);
    const scrolled = [...root.querySelectorAll(".gc-table-wrap")].map((el) => el.scrollLeft);
    root.innerHTML = html;
    lastHtml = html;
    // Share of the bar: set through the DOM, because the page's policy blocks inline styles.
    root.querySelectorAll("[data-grow]").forEach((el) => { el.style.flexGrow = el.dataset.grow; });
    open.forEach((id) => { const el = document.getElementById(id); if (el) el.open = true; });
    root.querySelectorAll(".gc-table-wrap").forEach((el, i) => { if (scrolled[i]) el.scrollLeft = scrolled[i]; });
    const again = focusId && document.getElementById(focusId);
    if (again) {
      again.focus({ preventScroll: true });
      // What the operator is using stays where it was, also when something above it grew.
      window.scrollBy(0, again.getBoundingClientRect().top - wasAt);
    } else if (focusId === "role-apply" && document.getElementById("pick-model")) {
      document.getElementById("pick-model").focus({ preventScroll: true }); // the offer was taken back: the keyboard stays with the choice
    }
  }

  function drawShell() {
    document.querySelectorAll("[data-page]").forEach((a) => {
      if (a.dataset.page === state.page) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    const tool = TOOLS.find(([id]) => state.page === "more" && id === state.sub);
    document.title = (tool ? tool[2] : PAGES[state.page].title) + " · Free Router";

    const live = document.getElementById("live-line");
    live.dataset.state = state.offline ? "error" : state.data ? "online" : "offline";
    live.innerHTML = icon(state.offline ? "offline" : state.data ? "online" : "clock") + '<span class="gc-status-line__text">' +
      (state.offline ? "Not live" + (state.lastOkMs ? " · last data " + esc(clock(state.lastOkMs)) : "") : state.data ? "Live · updated " + esc(clock(state.data.generatedAt)) : "Connecting") + "</span>";

    const d = state.data;
    document.getElementById("spent-line").innerHTML = icon("coin") + '<span class="gc-status-line__text">' + (d ? money(d.today.costUsd) + " spent today" + (d.today.paidCapUsd ? " of " + money(d.today.paidCapUsd) : "") : "Spent today: not known") + "</span>";

    const bar = document.getElementById("decision-bar");
    const refused = d ? d.providers.filter((p) => p.group === "attention") : [];
    const paid = d ? d.providers.filter((p) => p.stopped.length) : [];
    if (paid.length) {
      const all = paid.flatMap((p) => p.stopped);
      const text = all.length === 1
        ? shortModel(all[0].model) + " is stopped: it is free, but " + costText(all[0]) + ". Check the bill at " + paid[0].name + "."
        : num(all.length) + " free models are stopped: their answers cost " + money(all.reduce((sum, s) => sum + s.costUsd, 0)) + ". Check the bill at " + list(paid.map((p) => p.name)) + ".";
      bar.dataset.state = "decisions";
      bar.innerHTML = icon("error", true) + '<span class="gc-decision-bar__text">' + esc(text) + '</span><a class="gc-decision-bar__open" href="#providers?provider=' + paid[0].id + '">Open Providers' + icon("arrow-right", true) + "</a>";
    } else if (refused.length) {
      const p = refused[0];
      const why = p.refusal.message ? "“" + p.refusal.message + "”" : "the router did not record why";
      bar.dataset.state = "decisions";
      bar.innerHTML = icon("warning", true) + '<span class="gc-decision-bar__text">' + esc(p.name + " refuses requests" + (p.refusal.status ? " (HTTP " + p.refusal.status + ")" : "") + ": " + why) + '</span><a class="gc-decision-bar__open" href="#providers?provider=' + p.id + '">Open Providers' + icon("arrow-right", true) + "</a>";
    } else {
      bar.dataset.state = "healthy";
      bar.innerHTML = "";
    }
  }

  function readHash() {
    const [route, query] = (location.hash.slice(1) || "overview").split("?");
    const [page, sub] = route.split("/");
    const q = new URLSearchParams(query || "");
    const moved = page !== state.page || (sub || "") !== state.sub;
    state.page = Object.prototype.hasOwnProperty.call(PAGES, page) ? page : "overview";
    state.sub = sub || "";
    if (moved) showJob(null, null);
    if (state.page === "models" && (q.get("role") || q.get("model"))) showJob(q.get("role"), q.get("model"), Boolean(q.get("model")) && q.get("offered") !== "1");
    if (state.page === "traffic") state.unanswered = q.get("unanswered") === "1";
    state.provider = state.page === "providers" ? q.get("provider") : null;
    return moved;
  }

  function go() {
    const moved = readHash();
    draw();
    document.dispatchEvent(new CustomEvent("fr:page", { detail: { tool: state.page === "more" ? state.sub : "" } }));
    if (!moved && !state.provider) return;
    window.scrollTo(0, 0);
    const target = (state.provider && document.getElementById("provider-" + state.provider)) ||
      (state.page === "models" && state.model && document.getElementById("role-apply")) ||
      (state.page === "traffic" && state.unanswered && document.getElementById("list-toggle")) ||
      document.querySelector("#page:not([hidden]) h1, [data-tool]:not([hidden]) h1");
    if (target) { target.focus({ preventScroll: true }); if (target.id !== "page-title") target.scrollIntoView({ block: "center" }); }
  }

  async function load() {
    try {
      const r = await fetch("/v1/cockpit");
      if (!r.ok) throw new Error("HTTP " + r.status);
      state.data = await r.json();
      state.lastOkMs = Date.now();
      state.offline = false;
    } catch (e) {
      state.offline = true;
    }
    draw();
  }

  async function pollInflight() {
    if (state.page !== "traffic" || !state.data || document.hidden) return;
    try {
      const d = await (await fetch("/v1/inflight")).json();
      state.data.inflight = d.inflight || [];
      const el = document.getElementById("inflight-body");
      if (el) { el.innerHTML = inflightBody(); lastHtml = PAGES.traffic.render(); }
    } catch (e) { /* the next load() says that the router is away */ }
  }

  // Runs one change, shows what happened, and reads the numbers again.
  // It stays busy until the page shows the new numbers, so no click can act on the old ones.
  async function run(name, work) {
    if (state.busy) return;
    state.busy = name;
    state.notice = null;
    draw();
    try {
      state.notice = { tone: "success", text: await work() };
    } catch (e) {
      state.notice = { tone: "danger", text: "That did not work: " + e.message };
    }
    await load();
    state.busy = null;
    draw();
    // The button that was pressed may be gone: the keyboard goes on from the result.
    const told = document.getElementById("notice");
    if (told && (!document.activeElement || document.activeElement === document.body)) told.focus({ preventScroll: true });
  }
  async function call(url, options) {
    // The router takes changes only with this header, which another web site cannot send.
    const r = await fetch(url, options && { ...options, headers: { ...options.headers, "x-gc-local-admin": "1" } });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((body.error && body.error.message) || "HTTP " + r.status);
    return body;
  }

  const ACTIONS = {
    range: (el) => { state.range = el.dataset.range; draw(); },
    "show-unanswered": () => { state.unanswered = true; draw(); },
    "show-latest": () => { state.unanswered = false; draw(); },
    "pick-role": (el) => {
      showJob(el.dataset.role, null); draw();
      const pick = document.getElementById("pick-model");
      if (pick) { pick.focus({ preventScroll: true }); pick.scrollIntoView({ block: "center" }); }
    },
    "apply-role": (el) => {
      if (state.done) return; // sent already; another change starts with another pick
      const role = crewOf(el.dataset.role);
      const model = el.dataset.model;
      const row = state.data.roles.find((r) => r.id === role.id);
      const shown = { role: role.id, before: row.current, after: row.options.find((o) => o.model === model) };
      return run("role", async () => {
        const r = await call("/v1/role-models", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: role.id, model }) });
        state.done = shown;
        return role.jobs + " go to " + shortModel(r.after) + " first, from the next request on.";
      });
    },
    "clear-role": (el) => run("role", async () => {
      const role = crewOf(el.dataset.role);
      await call("/v1/role-models?role=" + encodeURIComponent(role.id), { method: "DELETE" });
      showJob(role.id, null);
      state.shownFor = role.id; // nothing is offered right after a change
      return "The router chooses the model for " + role.jobs + " again.";
    }),
    "refresh-quotas": () => run("refresh", async () => {
      await call("/v1/status?refresh=1");
      return "Subscriptions and OpenRouter credit were read again. Other providers report what is left only when they answer a request.";
    }),
    "sync-models": () => run("sync", async () => {
      const r = Object.values((await call("/v1/models/sync", { method: "POST" })).results || {});
      const ok = r.filter((x) => x.synced).length;
      const failed = r.filter((x) => !x.synced && x.reason !== "not-configured").map((x) => x.providerId);
      if (!ok) throw new Error("no provider sent its model list.");
      return count(ok, "model list") + " synced." + (failed.length ? " No list from " + list(failed) + "." : "");
    }),
    theme: () => {
      const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("gascity:theme", next); } catch (e) { /* private window */ }
      themeButton();
    },
  };

  function themeButton() {
    const btn = document.getElementById("theme-toggle-btn");
    const light = document.documentElement.getAttribute("data-theme") === "light";
    btn.innerHTML = icon(light ? "moon" : "sun");
    btn.setAttribute("aria-label", light ? "Switch to the dark theme" : "Switch to the light theme");
  }

  document.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-act]");
    if (el && Object.prototype.hasOwnProperty.call(ACTIONS, el.dataset.act)) ACTIONS[el.dataset.act](el);
  });
  document.addEventListener("change", (ev) => {
    const pick = ev.target.dataset ? ev.target.dataset.pick : null;
    if (!pick) return;
    if (state.busy) { lastHtml = null; draw(); return; } // the change under way decides what comes next
    if (pick === "role") showJob(ev.target.value, null);
    if (pick === "model") showJob(document.getElementById("pick-role").value, ev.target.value || null, true);
    draw();
  });
  window.addEventListener("hashchange", go);

  // Old share links (?dreamteam=CODE) open the Dream Team tool.
  if (!location.hash && new URLSearchParams(location.search).get("dreamteam")) history.replaceState(null, "", location.search + "#more/dream-team");
  themeButton();
  readHash();
  draw();
  document.addEventListener("DOMContentLoaded", go);
  load();
  setInterval(() => { if (!document.hidden && !state.busy) load(); }, 15000);
  setInterval(pollInflight, 2000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !state.busy) load(); });
})();
