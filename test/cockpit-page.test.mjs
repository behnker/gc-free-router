// What public/cockpit.js draws and sends. The page's own script runs in a small stand-in for the browser: enough DOM
// for its innerHTML, its listeners and its requests. Layout and focus are checked in a real browser, not here.
import { liveRouterCalls } from "./no-live-router.mjs"; // first: no test may reach the router on port 4010
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { listAllAllowlistedModels } from "../src/catalog.mjs";
import { renderDashboardHtml } from "../src/dashboard.mjs";
import { buildCockpitPayload } from "../src/insights.mjs";
import { mergeScores } from "../src/model-scores.mjs";

const SCRIPT = fs.readFileSync(new URL("../public/cockpit.js", import.meta.url), "utf8");
const NOW = Date.now();
const catalogue = listAllAllowlistedModels();
const id = (re) => catalogue.find((m) => m.providerId === "nvidia" && re.test(m.id)).compositeId;
const LIGHTNING = id(/lightning/);
const INKLING = id(/inkling-2-mini/);
const ULTRA = id(/nemotron-3-ultra/);
const GEMINI = "google/gemini-3.5-flash";
const short = (m) => m.split("/").pop();

function record(over = {}) {
  const model = over.model || LIGHTNING;
  const atMs = over.atMs ?? NOW - 60_000;
  return {
    at: new Date(atMs).toISOString(), atMs, project: "p", job: "j", agent: "gc-x/gastown.nux", status: "ok", providerId: model.slice(0, model.indexOf("/")), modelId: model.slice(model.indexOf("/") + 1),
    latencyMs: 1000, tokensIn: 5000, tokensOut: 100, costUsd: 0, trainsOnData: false, failoverTrail: [], ...over,
  };
}
const graded = (runId, model, score) => ({ run_id: runId, generated_at: runId, models: [{ model, stageResults: { analyse: { status: "ok", score } } }] });
const SCORES = [graded("1", LIGHTNING, 50), graded("1", ULTRA, 90), graded("1", INKLING, 80), graded("1", GEMINI, 99)];

function payload({ records = [record()], runs = SCORES, choices = {}, provider = {}, inflight = [], oldestMs = NOW - 9 * 86400e3, wholeLog = true, charges = [] } = {}) {
  const providers = [...new Set(catalogue.map((m) => m.providerId))].map((p) => ({
    id: p, name: p, configured: true, authMode: "key", trainsOnData: ["google", "openrouter", "zai", "kilo", "opencode", "tokenrouter", "blockrun"].includes(p),
    requestsToday: 0, quotaExhaustedUntilReset: false, remainingRequestsHeader: null, lastCooldownReason: null, models: [], ...(provider[p] || {}),
  }));
  const status = { policy: { utcDate: "2026-12-22" }, totalsToday: { requests: 0, costUsd: 0 }, paidBudget: { enabled: false }, cloudflare: { neuronsUsedToday: 0, neuronWatermarkCap: 9500, resetsAtMs: NOW + 1000 }, providers, unexpectedCharges: charges };
  const data = buildCockpitPayload({ status, ledgerProviders: {}, audit: { records, oldestMs, wholeLog }, choices, scores: mergeScores(runs), isRetired: () => false, inflight, nowMs: NOW });
  return JSON.parse(JSON.stringify(data));
}

// A page on `hash`. `answer` gives the current payload; every request that changes something lands in `sent`.
async function open(hash, answer, { onPost } = {}) {
  const elements = new Map();
  const element = (name) => {
    if (!elements.has(name)) {
      elements.set(name, { id: name, innerHTML: "", dataset: {}, hidden: false, value: "", setAttribute() {}, removeAttribute() {}, contains: (el) => Boolean(el) && isDrawn(el.id), querySelectorAll: () => [], focus() { document.activeElement = this; }, scrollIntoView() {}, getBoundingClientRect: () => ({ top: 0 }) });
    }
    return elements.get(name);
  };
  const SHELL = ["page", "live-line", "spent-line", "decision-bar", "theme-toggle-btn"];
  const isDrawn = (name) => elements.has("page") && elements.get("page").innerHTML.includes(`id="${name}"`);
  const listeners = {};
  const timers = [];
  const sent = [];
  const on = (type, fn) => { (listeners[type] ||= []).push(fn); };
  const document = {
    title: "", hidden: false, activeElement: null, body: {}, documentElement: { getAttribute: () => "dark", setAttribute() {} },
    getElementById: (name) => (SHELL.includes(name) || isDrawn(name) ? element(name) : null), querySelector: () => null, querySelectorAll: () => [], addEventListener: on, dispatchEvent() {},
  };
  const location = { hash, search: "" };
  const window = { addEventListener: on, scrollTo() {}, scrollBy() {} };
  const fetch = async (url, options = {}) => {
    if (options.method) assert.equal(options.headers["x-gc-local-admin"], "1", `${options.method} ${url}: the router refuses a change without it`);
    const body = options.method ? await (async () => {
      sent.push({ method: options.method, url, body: options.body ? JSON.parse(options.body) : null });
      return onPost ? onPost(sent.at(-1)) : { ok: true };
    })() : answer();
    return { ok: true, status: 200, json: async () => body };
  };
  vm.runInNewContext(SCRIPT, { document, window, location, fetch, history: { replaceState() {} }, localStorage: { setItem() {} }, CustomEvent: class {}, URLSearchParams, setInterval: (fn, ms) => timers.push({ fn, ms }), console });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  await settle();
  const html = () => element("page").innerHTML;
  return {
    html, sent, settle,
    bar: () => element("decision-bar").innerHTML,
    focus: (name) => { assert.ok(isDrawn(name), name); element(name).focus(); },
    focused: () => document.activeElement && document.activeElement.id,
    text: () => html().replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    button: (act) => (html().match(new RegExp(`<button[^>]*data-act="${act}"[^>]*>.*?</button>`)) || [null])[0],
    // Presses the button that is on the page now, like a browser would; a press where none is does nothing.
    press(act, attrs) {
      const tag = html().match(new RegExp(`<button[^>]*data-act="${act}"${attrs || ""}[^>]*>`));
      if (!tag) return false;
      const dataset = Object.fromEntries([...tag[0].matchAll(/data-([a-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      for (const fn of listeners.click) fn({ target: { closest: () => ({ dataset }) } });
      return true;
    },
    pick(what, value) {
      element("pick-role").value = what === "role" ? value : (html().match(/<select[^>]*id="pick-role".*?<option value="([^"]+)" selected/s) || [])[1];
      for (const fn of listeners.change) fn({ target: { dataset: { pick: what }, value } });
    },
    refresh: async () => { for (const t of timers.filter((x) => x.ms === 15000)) t.fn(); await settle(); },
  };
}
const golds = (html) => html.split("<section").map((pane) => (pane.match(/gc-btn--primary/g) || []).length);

// ---------------------------------------------------------------- choosing a model

test("page: the recommended model is sent for the job shown, and a second click sends nothing", async () => {
  let choices = {};
  const page = await open("#models", () => payload({ choices }), {
    onPost: ({ body }) => { choices = { [body.role]: { model: body.model, setAt: new Date().toISOString() } }; return { ok: true, role: body.role, after: body.model }; },
  });
  assert.match(page.button("apply-role"), new RegExp(`gc-btn--primary.*>Send Builder jobs to ${short(ULTRA)}<`));
  assert.equal(page.press("apply-role"), true);
  page.press("apply-role"); // while the first is under way
  await page.settle();
  assert.equal(page.press("apply-role"), false, "no button offers another model after the change");
  await page.refresh();
  assert.equal(page.press("apply-role"), false, "nor after the next reading");
  assert.deepEqual(page.sent, [{ method: "POST", url: "/v1/role-models", body: { role: "builders", model: ULTRA } }]);
  assert.match(page.html(), new RegExp(`id="role-apply" aria-disabled="true">Sent Builder jobs to ${short(ULTRA)}<`));
  assert.match(page.text(), /Builder jobs go to \S+ first, from the next request on\./);
  assert.ok(golds(page.html()).every((n) => n === 0));
  // Another pick starts another change.
  page.pick("model", INKLING);
  page.press("apply-role");
  await page.settle();
  assert.deepEqual(page.sent[1].body, { role: "builders", model: INKLING });
});

test("page: a new reading never changes what the button sends", async () => {
  let runs = SCORES;
  const page = await open("#models", () => payload({ runs }));
  assert.match(page.button("apply-role"), new RegExp(short(ULTRA)));
  runs = [...SCORES, graded("2", id(/qwen4-35b/), 100)];
  await page.refresh();
  assert.match(page.text(), /qwen4-35b-a3b 100 against 50/, "the table does show the new result");
  assert.match(page.button("apply-role"), new RegExp(short(ULTRA)));
  page.press("apply-role");
  await page.settle();
  assert.equal(page.sent[0].body.model, ULTRA);
});

test("page: a button does not appear by itself, and one whose model went away is taken back", async () => {
  let runs = [];
  let provider = {};
  const page = await open("#models", () => payload({ runs, provider }));
  assert.equal(page.button("apply-role"), null);
  runs = SCORES;
  await page.refresh();
  assert.equal(page.button("apply-role"), null, "a recommendation that arrives later waits in the table");
  page.pick("model", ULTRA);
  assert.match(page.button("apply-role"), new RegExp(short(ULTRA)));
  provider = { nvidia: { models: [{ id: ULTRA.slice(7), cooldownSec: 0, refusal: { needsAction: true } }] } };
  await page.refresh();
  assert.equal(page.button("apply-role"), null);
  assert.match(page.text(), new RegExp(`${short(ULTRA)} can't be chosen now`));
});

test("page: without a real recommendation there is no button until a model is picked", async () => {
  for (const [name, runs] of [["no scores at all", []], ["current model untested", [graded("1", INKLING, 79)]], ["others scored lower", [graded("1", INKLING, 79), graded("1", LIGHTNING, 99)]], ["only one that trains on data is better", [graded("1", GEMINI, 99), graded("1", LIGHTNING, 50)]]]) {
    const page = await open("#models", () => payload({ runs }));
    assert.equal(page.button("apply-role"), null, name);
    assert.ok(golds(page.html()).every((n) => n === 0), name);
    page.pick("model", GEMINI);
    assert.match(page.button("apply-role"), /class="gc-btn" .*Send Builder jobs to gemini-3\.5-flash/, `${name}: never gold for a model that may train on data`);
    assert.match(page.text(), /may train on your data/i, name);
  }
});

test("page: an offered button goes with its recommendation and does not come back by itself", async () => {
  const id7 = ULTRA.slice(7);
  const rest = { nvidia: { models: [{ id: id7, cooldownSec: 600 }] } };
  for (const [name, change] of [["it rests", { provider: rest }], ["a worse run", { runs: [...SCORES, graded("2", ULTRA, 20)] }], ["it is refused", { provider: { nvidia: { models: [{ id: id7, cooldownSec: 0, refusal: { needsAction: true } }] } } }]]) {
    let now = {};
    const page = await open("#models", () => payload(now));
    assert.match(page.button("apply-role"), new RegExp(`gc-btn--primary.*${short(ULTRA)}`), name);
    now = change;
    await page.refresh();
    assert.equal(page.button("apply-role"), null, name);
    assert.ok(golds(page.html()).every((n) => n === 0), name);
    assert.match(page.text(), new RegExp(`${short(ULTRA)} is no longer recommended for this job\\. Pick a model above`), name);
    now = {};
    await page.refresh();
    assert.equal(page.button("apply-role"), null, `${name}: nothing appears under the pointer`);
  }
  // What the operator picked stays, with a warning.
  let now = {};
  const page = await open("#models", () => payload(now));
  page.pick("model", ULTRA);
  now = { provider: rest };
  await page.refresh();
  assert.match(page.button("apply-role"), new RegExp(short(ULTRA)));
  assert.match(page.text(), /This model is resting for another 10 minutes/);
});

test("page: a linked model that may train on data gets a plain button and the warning", async () => {
  const page = await open(`#models?role=builders&model=${encodeURIComponent(GEMINI)}`, () => payload());
  assert.match(page.button("apply-role"), /^<button class="gc-btn" /);
  assert.match(page.text(), /This provider may train on your data\. Private projects never use it/);
  page.press("apply-role");
  await page.settle();
  assert.equal(page.sent[0].body.model, GEMINI, "it can still be chosen");
});

test("page: a link that names a job and a model shows exactly those", async () => {
  const page = await open(`#models?role=watchers&model=${encodeURIComponent(INKLING)}`, () => payload());
  assert.match(page.button("apply-role"), new RegExp(`data-role="watchers" data-model="${INKLING}"`));
  const odd = await open("#models?role=nobody&model=x", () => payload());
  assert.match(odd.button("apply-role"), /data-role="builders"/);
});

test("page: letting the router choose again asks once and offers nothing right after", async () => {
  let choices = { builders: { model: INKLING, setAt: new Date(NOW - 1000).toISOString() } };
  const page = await open("#models?role=builders", () => payload({ choices }), { onPost: () => { choices = {}; return { ok: true }; } });
  page.press("clear-role");
  await page.settle();
  assert.deepEqual(page.sent.map((s) => [s.method, s.url]), [["DELETE", "/v1/role-models?role=builders"]]);
  assert.equal(page.button("apply-role"), null);
  assert.equal(page.button("clear-role"), null);
});

test("page: it says when another model than the chosen one does the work", async () => {
  const choices = { builders: { model: INKLING, setAt: new Date(NOW - 3600e3).toISOString() } };
  const page = await open("#models", () => payload({ choices, records: [record(), record()] }));
  assert.match(page.text(), new RegExp(`${short(LIGHTNING)} Your choice, ${short(INKLING)}, gave 0 of 2 answers since you chose it`));
});

test("page: scores show how many runs and how far apart, and mark provisional ones", async () => {
  const early = { run_id: "run-2026-12-21T23-53-19-331Z", generated_at: "3", models: [{ model: INKLING, stageResults: { build: { status: "ok", score: 100 }, selfguide: { status: "ok", score: 100 } } }] };
  const first = { run_id: "0", generated_at: "0", models: [{ model: INKLING, stageResults: { selfguide: { status: "ok", score: 0 } } }] };
  const text = (await open("#models", () => payload({ runs: [first, early, graded("1", INKLING, 80)] }))).text();
  assert.match(text, /Self-guide 0 to 100 \(2 runs\)/);
  assert.match(text, /Build 100 \(provisional\)/);
  assert.match(text, /Analyse 80 ·|Analyse 80 /);
  assert.match(text, /Provisional: measured before/);
});

// ---------------------------------------------------------------- what is drawn

test("page: text from the log is shown as text, never as markup", async () => {
  const evil = '<img src=x onerror="alert(1)">';
  const records = [record({ project: evil, agent: evil, modelId: `a/${evil}` }), record({ status: "exhausted", project: evil, requestedModel: evil, providerId: null, modelId: null, failoverTrail: [`nvidia/${evil}:http-500`] })];
  const inflight = [{ reqId: "1", project: evil, agent: evil, modelId: evil, elapsedMs: 5 }];
  const data = payload({ records, inflight });
  data.providers[0].refusal = { status: 403, message: evil };
  data.providers[0].group = "attention";
  data.providers[0].refusalText = evil;
  data.providers[1].waits = [{ model: evil, sec: 60, why: evil, outOfService: false }, { model: evil, sec: 60, why: evil, outOfService: true }];
  data.providers[1].models = [{ id: evil, coolingSec: 60, coolingWhy: evil }];
  data.providers[1].limitReset = { model: evil, atMs: NOW };
  data.testedModels = [{ model: evil, stages: [], unfinished: evil }];
  for (const hash of ["#overview", "#traffic", "#traffic?unanswered=1", "#models", "#providers"]) {
    const html = (await open(hash, () => data)).html();
    assert.ok(html.length > 500, hash);
    assert.ok(!/<img/i.test(html), hash);
    assert.ok(!/<[^>]*\sonerror=/i.test(html), hash);
  }
  const { bar } = await open("#overview", () => data);
  assert.match(bar(), /refuses requests \(HTTP 403\): “&lt;img src=x/);
  assert.ok(!/<img/i.test(bar()), "the provider's own words in the top bar");
  assert.match((await open("#traffic", () => data)).html(), /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("page: a number nobody recorded reads not known, not 0", async () => {
  const data = payload({ records: [] });
  assert.match((await open("#overview", () => data)).text(), /Answered not known .*Median wait not known/);
  assert.match((await open("#providers", () => data)).text(), /Left today: not known/);
  const used = payload();
  used.roles.find((r) => r.id === "builders").current.contextWindow = null;
  assert.match((await open("#models", () => used)).text(), /chosen by the router 50 of 100 1 test of 3 1\.0 s not known /);
});

test("page: at most one gold button per pane, on every page", async () => {
  const records = [record(), record({ status: "exhausted", providerId: null, modelId: null }), record({ failoverTrail: ["groq/openai/gpt-oss-20b:http-401"] })];
  const data = payload({ records });
  assert.ok(data.opportunities.length >= 3);
  for (const hash of ["#overview", "#traffic", "#models", "#providers", "#more"]) {
    const n = golds((await open(hash, () => data)).html());
    assert.ok(n.every((x) => x <= 1), `${hash}: ${n}`);
  }
  assert.ok(golds((await open("#overview", () => data)).html()).includes(1), "the first opportunity");
});

test("page: 24 hours and 7 days are drawn once when they hold the same requests", async () => {
  const bars = (html) => (html.match(/class="fr-share"/g) || []).length;
  const same = await open("#overview", () => payload());
  assert.equal(bars(same.html()), 1);
  assert.match(same.text(), /The last 7 days hold the same requests/);
  assert.equal(bars((await open("#overview", () => payload({ records: [record({ atMs: NOW - 3 * 86400e3 }), record()] }))).html()), 2);
  // Older requests are no longer read: nobody knows that the week holds nothing else, so the page doesn't say so.
  const cut = await open("#overview", () => payload({ oldestMs: NOW - 3 * 3600e3, wholeLog: false }));
  assert.equal(bars(cut.html()), 1);
  assert.match(cut.text(), /older requests of this period are no longer in the log.*The last 7 days have no bar of their own for the same reason/);
  assert.doesNotMatch(cut.text(), /hold the same requests/);
});

// ---------------------------------------------------------------- a free model that cost money

const charge = (model, over = {}) => ({ compositeId: model, providerId: model.slice(0, model.indexOf("/")), modelId: model.slice(model.indexOf("/") + 1), costUsd: 0.02, count: 1, answeredBy: "openai/gpt-5", lastAt: new Date(NOW).toISOString(), ...over });

test("page: a model stopped because it cost money loses its gold button, and the page says why", async () => {
  let charges = [];
  const page = await open("#models", () => payload({ charges }));
  assert.match(page.button("apply-role"), new RegExp(`gc-btn--primary.*${short(ULTRA)}`));
  assert.equal(page.bar(), "");
  charges = [charge(ULTRA)];
  await page.refresh();
  assert.equal(page.button("apply-role"), null);
  assert.ok(golds(page.html()).every((n) => n === 0));
  assert.match(page.text(), new RegExp(`${short(ULTRA)} is stopped: an answer cost \\$0\\.02\\. Pick another model above\\.`));
  assert.ok(!page.html().includes(`<option value="${ULTRA}"`), "it can't be picked");
  // Opened afresh, the next best is recommended; a link to the stopped one gives no button.
  assert.match((await open("#models", () => payload({ charges }))).button("apply-role"), new RegExp(short(INKLING)));
  const linked = await open(`#models?role=builders&model=${encodeURIComponent(ULTRA)}`, () => payload({ charges }));
  assert.equal(linked.button("apply-role"), null);
  assert.match(linked.text(), new RegExp(`${short(ULTRA)} is stopped: an answer cost`));
});

test("page: a job whose model is stopped says so, chosen or not", async () => {
  const charges = [charge(LIGHTNING, { count: 3, costUsd: 0.06 })];
  const page = await open("#models", () => payload({ charges }));
  assert.match(page.text(), new RegExp(`${short(LIGHTNING)} Stopped: it cost money 50 of 100`));
  assert.match(page.text(), new RegExp(`${short(LIGHTNING)} is stopped: 3 answers cost \\$0\\.06\\. The router uses its other models until you clear it\\.`));
  const choices = { builders: { model: LIGHTNING, setAt: new Date(NOW - 3600e3).toISOString() } };
  const chosen = await open("#models?role=builders", () => payload({ charges, choices, records: [record({ model: INKLING })] }));
  assert.match(chosen.text(), new RegExp(`Your choice, ${short(LIGHTNING)}, gave 0 of 1 answer since you chose it; it is stopped, because it cost money`));
  assert.match(chosen.text(), new RegExp(`${short(LIGHTNING)}, your choice for this job, is stopped`));
  assert.ok(chosen.button("clear-role"), "the choice can be taken back");
  assert.match((await open("#models", () => payload({ charges, choices }))).text(), /Stopped: it cost money · your choice/);
  assert.doesNotMatch((await open("#models", () => payload())).text(), /stopped/i);
});

test("page: Test results says which tested model is stopped, in words and not with a green dot", async () => {
  const item = (page, model) => page.html().match(/<ul class="fr-tested">.*?<\/ul>/s)[0].split("<li>").find((li) => li.includes(short(model)));
  const before = await open("#models", () => payload());
  assert.match(item(before, ULTRA), /gc-dot--success/);
  assert.doesNotMatch(item(before, ULTRA), /Stopped/);
  const after = await open("#models", () => payload({ charges: [charge(ULTRA)] }));
  assert.match(item(after, ULTRA), /gc-dot--danger.*Stopped: it cost money.*Analyse 90/s);
  assert.doesNotMatch(item(after, ULTRA), /gc-dot--success/);
  assert.match(item(after, INKLING), /gc-dot--success/);
});

test("page: Traffic names the fields that were left out of requests, once each and as text", async () => {
  const evil = "<img src=x onerror=alert(1)>";
  assert.doesNotMatch((await open("#traffic", () => payload())).text(), /left out/);
  const records = [
    record({ droppedFields: ["store", "messages[0].file", "messages[7].file"] }),
    record({ droppedFields: ["store", evil], status: "exhausted", providerId: null, modelId: null }),
    record({ droppedFields: [] }),
    record({ droppedFields: ["a", "b", "c", "d"] }),
  ];
  const page = await open("#traffic", () => payload({ records }));
  assert.match(page.text(), /Fields left out of 3 requests, because .*: store \(2\), .* and 2 more\./);
  assert.ok(!page.html().includes("<img"));
  const one = await open("#traffic", () => payload({ records: [records[0]] }));
  assert.match(one.text(), /Fields left out of 1 request, .*: messages\[\]\.file \(1\), store \(1\)\./);
});

test("page: Providers and the top bar say what a stopped model cost, when, and how to bring it back", async () => {
  const GLM = "openrouter/z-ai/glm-5.3:free";
  const tileOf = (html, id) => html.slice(html.indexOf(`id="provider-${id}"`)).split('<li class="fr-tile')[0];
  const words = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const one = await open("#providers", () => payload({ charges: [charge(GLM)] }));
  const tile = tileOf(one.html(), "openrouter");
  assert.match(words(tile), /glm-5\.3:free is stopped: it is free, but an answer cost \$0\.02 \([^()]*\d\d:\d\d[^()]*, answered by openai\/gpt-5\)\. Check the bill at OpenRouter\. To use it again: gc freerouter clear-refusals openrouter\/z-ai\/glm-5\.3:free /);
  const twice = await open("#providers", () => payload({ charges: [charge(GLM, { count: 2, answeredBy: null })] }));
  assert.match(words(tileOf(twice.html(), "openrouter")), /2 answers cost \$0\.02 \(last: [^()]*\d\d:\d\d[^()]*\)\. Check/);
  assert.match(words(tile), /usable models?, 1 stopped(,| z| <|$| )/);
  assert.match(words(tile), /glm-5\.3:free \(stopped: it cost money\)/);
  assert.match(words(one.bar()), /glm-5\.3:free is stopped: it is free, but an answer cost \$0\.02\. Check the bill at OpenRouter\. Open Providers/);
  assert.match(one.bar(), /href="#providers\?provider=openrouter"/);
  // Money comes before a refusal, and a tiny cost is not shown as $0.
  const refusing = { records: [record({ failoverTrail: ["groq/openai/gpt-oss-20b:http-401"] })] };
  assert.match((await open("#overview", () => payload(refusing))).bar(), /Groq refuses requests/);
  assert.match((await open("#overview", () => payload({ ...refusing, charges: [charge(GLM, { costUsd: 0.000003 })] }))).bar(), /an answer cost less than \$0\.0001/);
  assert.match((await open("#overview", () => payload({ charges: [charge(GLM), charge(ULTRA, { count: 2, costUsd: 0.03 })] }))).bar(), /2 free models are stopped: their answers cost \$0\.05\. Check the bill at NVIDIA and OpenRouter\./);
  // Its only model is stopped: a group of its own, not Off.
  const all = catalogue.filter((m) => m.providerId === "openrouter").map((m) => charge(m.compositeId));
  const html = (await open("#providers", () => payload({ charges: all }))).html();
  const group = html.slice(html.indexOf('aria-label="Stopped after a cost"')).split("</section>")[0];
  assert.match(group, /id="provider-openrouter"/);
  assert.doesNotMatch(words(html), /no longer offers any of the listed models for free/);
  assert.doesNotMatch((await open("#providers", () => payload())).html(), /Stopped after a cost/);
  // The answering model's name comes from the provider.
  const evil = await open("#providers", () => payload({ charges: [charge(GLM, { modelId: "<img src=x>", compositeId: "openrouter/<img src=x>", answeredBy: "<img src=x>" })] }));
  assert.ok(!/<img/i.test(evil.html() + evil.bar()));
});

// ---------------------------------------------------------------- the offer that Overview links to

test("page: the gold link on Overview is the page's offer: its button goes with the recommendation", async () => {
  const link = payload().opportunities.find((o) => o.kind === "better");
  assert.ok(link);
  const href = ((await open("#overview", () => payload())).html().match(/href="(#models[^"]*offered=1[^"]*)"/) || [])[1].replace(/&amp;/g, "&");
  let now = {};
  const page = await open(href, () => payload(now));
  assert.match(page.button("apply-role"), new RegExp(`gc-btn--primary.*data-model="${ULTRA}"`));
  now = { provider: { nvidia: { models: [{ id: ULTRA.slice(7), cooldownSec: 600 }] } } };
  await page.refresh();
  assert.equal(page.button("apply-role"), null);
  assert.match(page.text(), new RegExp(`${short(ULTRA)} is no longer recommended for this job`));
  // Also when it was no longer recommended before the page was open, and never another one in its place.
  const late = await open(href, () => payload(now));
  assert.equal(late.button("apply-role"), null);
  assert.match(late.text(), new RegExp(`${short(ULTRA)} is no longer recommended for this job`));
  // Picked by hand after all, it stays.
  late.pick("model", ULTRA);
  await late.refresh();
  assert.match(late.button("apply-role"), new RegExp(short(ULTRA)));
});

test("page: when the offered button goes, the keyboard moves to the model list", async () => {
  let provider = {};
  const page = await open("#models", () => payload({ provider }));
  page.focus("role-apply");
  await page.refresh();
  assert.equal(page.focused(), "role-apply", "nothing changed");
  provider = { nvidia: { models: [{ id: ULTRA.slice(7), cooldownSec: 600 }] } };
  await page.refresh();
  assert.equal(page.button("apply-role"), null);
  assert.equal(page.focused(), "pick-model");
});

test("page: Providers shows what is in use first and what needs a key near the end, not the catalogue's order", async () => {
  const order = [...new Set(catalogue.map((m) => m.providerId))];
  const [noKey, waits, refuses, ...others] = order;
  const used = others.pop();
  const modelsOf = (p) => catalogue.filter((m) => m.providerId === p);
  // One request: a key refused a minute ago, then an answer from the last provider of the catalogue.
  const records = [record({ model: modelsOf(used)[0].compositeId, failoverTrail: [`${modelsOf(refuses)[0].compositeId}:http-401`] })];
  const html = (await open("#providers", () => payload({ records, provider: {
    [noKey]: { configured: false },
    [waits]: { models: modelsOf(waits).map((m) => ({ id: m.id, cooldownSec: 60 })) },
  } }))).html();
  const groups = html.split('<section class="fr-group" aria-label="').slice(1).map((g) => [g.slice(0, g.indexOf('"')), [...g.matchAll(/id="provider-([^"]+)"/g)].map((m) => m[1])]);
  assert.deepEqual(groups, [
    ["In use", [used]],
    ["Ready but unused", others],
    ["Refusing requests", [refuses]],
    ["Cooling down or out of quota", [waits]],
    ["Needs a key", [noKey]],
    ["Off: no usable model", []],
  ]);
});

test("page: Providers says which model rests, how long and why, and which is out of service", async () => {
  const ids = catalogue.filter((m) => m.providerId === "nvidia").map((m) => m.id);
  const rest = (id, sec, reason = "http-429", more = {}) => ({ id, cooldownSec: sec, cooldown: { reason, untilMs: NOW + sec * 1000 }, ...more });
  const gone = (id) => rest(id, 540, "http-400-out-of-service", { outOfServiceUntilMs: NOW + 540000 });
  const nvidia = async (models, over = {}) => {
    const html = (await open("#providers", () => payload({ provider: { nvidia: { models, ...over } } }))).html();
    const tile = html.slice(html.indexOf('id="provider-nvidia"')).split('<li class="fr-tile')[0];
    return { tile, waits: (tile.match(/<ul class="fr-waits">.*?<\/ul>/) || [""])[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), text: tile.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  };
  const two = await nvidia([rest(ids[0], 18000), gone(ids[1])]);
  assert.equal(two.waits, `${short(ids[1])} is out of service at the provider. The router asks again in 9 minutes. ${short(ids[0])} rests for another 5 hours: over its limit (HTTP 429).`);
  assert.match(two.tile, /icons\.svg#gc-error.*icons\.svg#gc-clock/s);
  assert.match(two.text, new RegExp(`${short(ids[0])} · rests 5 hours: over its limit \\(HTTP 429\\)`));
  assert.match(two.text, new RegExp(`${short(ids[1])} · out of service, asked again in 9 minutes`));
  assert.match((await nvidia(ids.slice(0, 5).map((id) => rest(id, 60)))).waits, /2 more rest, see the list below\.$/);
  assert.equal((await nvidia([])).waits, "");
  assert.equal((await nvidia([rest(ids[0], 60)], { configured: false })).waits, "");
  // All rest: one sentence, and a line only for what is out of service.
  const all = await nvidia(ids.map((id, i) => (i ? rest(id, 18000) : gone(id))));
  assert.match(all.text, /All its models rest\. The first is back in 9 minutes: taken out of service by the provider\./);
  assert.match(all.waits, /^\S+ is out of service at the provider\. The router asks again in 9 minutes\.$/);
  const limited = await nvidia([], { headerReset: { modelId: ids[0], atMs: NOW + 7200e3, header: "x-ratelimit-reset" } });
  assert.match(limited.text, new RegExp(`The limit of ${short(ids[0])} starts again at `));
  const later = await nvidia([rest(ids[0], 60)].map((m) => ({ ...m, cooldown: { ...m.cooldown, namedResetAtIso: new Date(NOW + 9e8).toISOString() } })));
  assert.match(later.text, /the provider says until .+, the router asks sooner /);
});

test("page: main panes are brass plates, the crew are GCDS characters, and every icon exists", async () => {
  const sprite = fs.readFileSync(new URL("../public/gcds/icons.svg", import.meta.url), "utf8");
  const data = payload();
  let html = renderDashboardHtml();
  for (const hash of ["#overview", "#traffic", "#models", "#providers", "#more"]) html += (await open(hash, () => data)).html();
  for (const [, name] of html.matchAll(/icons\.svg#(gc-[a-z-]+)/g)) assert.ok(sprite.includes(`id="${name}"`), name);
  for (const name of ["mayor", "polecat", "refinery", "witness", "deacon", "boot", "dog"]) assert.ok(html.includes(`gc-character__tile gc-glass"><svg class="gc-icon" aria-hidden="true"><use href="/cockpit/gcds/icons.svg#gc-${name}"`), name);
  for (const [section] of html.matchAll(/<section class="gc-pane[^"]*"/g)) assert.match(section, /gc-plate gc-plate--pane/);
});

// public/more.js, with every text the router could send replaced by markup.
test("more: the tools behind More show text as text, never as markup", async () => {
  const evil = '<img src=x onerror="alert(1)">';
  const long = evil.repeat(5);
  const answers = {
    "/v1/collections": { packs: [{ title: evil, tagline: evil, whyTheseWorkTogether: evil, recommendedTolerance: evil, recommendedVirtualModel: evil, applySnippet: evil, freeTierStack: [{ role: evil, modelId: evil }], paidApiStack: [{ role: evil, modelId: evil, estCostPerTask: evil }], subscriptionStack: [{ role: evil, tool: evil, model: evil }] }] },
    "/v1/recommend": {
      rationale: evil, tolerance: evil, beadStampCommand: evil, formulaMetadata: { "gc.run_target": evil, "gc.provider": evil, "gc.model": evil },
      comparison: { bestFreeReadyNow: { id: evil, suitabilityScore: evil, readyNow: true }, bestSubscriptionReadyNow: { id: evil, suitabilityScore: evil, quotaStatus: evil, cityProvider: evil }, bestPaidApi: { id: evil, suitabilityScore: evil, costSummary: evil } },
    },
    "/v1/model-guide": { models: [{ id: evil, providerId: evil, label: evil, providerName: evil, overview: evil, bestFor: [evil], notSuitableFor: [evil], recommendedRoles: [evil], contextWindow: 5, measuredPerf: { benchmarkScore: evil, speedTokPerSec: evil } }] },
    "/v1/benchmark-selector": { results: { a: { label: evil, qualityGatePassPct: 1, privacyCompliancePct: 1, availabilityUnder429Pct: 1, simulatedDailyCostUsd: 0, overallCompositeScore: 1 } } },
    "/v1/status": {
      projectPolicies: ["free-only", "subscription-only"].map((mode) => ({ project: evil, mode, preferredSubscription: evil })),
      cloudflare: { gatewayRoutingReady: true, gatewayId: evil, neuronsUsedToday: 1, neuronWatermarkCap: 2, resetsAtMs: NOW + 1e6 },
      accounts: {
        subscriptions: [
          { provider: "antigravity", loggedIn: true, groups: [{ name: evil, displayName: evil, buckets: [{ name: evil, usedPct: 5, resetAtMs: NOW + 1e6, note: evil, dayOfCycle: evil }, { name: evil, description: evil }] }] },
          { provider: "claude", loggedIn: true, buckets: [{ name: evil, usedPct: 90, note: evil }] }, { provider: "codex", loggedIn: true, buckets: [{ name: evil, note: evil }] },
        ],
        openrouter: { configured: true, accountCredits: { totalCreditsUsd: 1 }, keyScoped: { limitUsd: 1 } }, gasCityLedger: { available: true, totalInvocations: 3 },
      },
    },
    "/v1/audit": {
      totalMatched: 2, byProject: [{ project: evil, jobsCount: 1, requests: 2, tokensIn: 1, tokensOut: 1, modelsUsed: [evil], trainedOnDataRequests: 1, costUsd: 0 }],
      entries: [{ at: new Date(NOW).toISOString(), project: evil, job: evil, agent: evil, compositeModel: evil, tolerance: evil, rationale: long, status: "ok", latencyMs: 1, tokensIn: 1, tokensOut: 1, costUsd: 0 }, { at: evil, project: evil, job: evil, agent: evil, requestedModel: evil, rationale: evil, errorCode: evil, status: evil }],
    },
  };
  const fields = new Map();
  const getElementById = (name) => {
    if (!fields.has(name)) fields.set(name, { value: "", checked: false, dataset: {}, innerHTML: "", textContent: "", focus() {}, addEventListener() {} });
    return fields.get(name);
  };
  const listeners = {};
  let failing = false;
  const fetch = async (url) => (failing
    ? { ok: false, status: 500, json: async () => ({ error: { message: evil } }) }
    : { ok: true, status: 200, json: async () => answers[url.split("?")[0]] || {} });
  const document = { getElementById, addEventListener: (type, fn) => (listeners[type] = fn), querySelector: () => null };
  vm.runInNewContext(fs.readFileSync(new URL("../public/more.js", import.meta.url), "utf8"), { document, fetch, URLSearchParams, location: { search: "" }, setInterval() {}, setTimeout, console });
  const outputs = ["packs-wrap", "policies-output", "rec-output", "encyclopedia-wrap", "benchmark-wrap", "agy-body", "claude-body", "codex-body", "cf-body", "audit-projects-wrap", "audit-rows"];
  for (failing of [false, true]) {
    for (const tool of ["packs", "policy", "advisor", "guide", "accounts", "requests"]) {
      listeners["fr:page"]({ detail: { tool } });
      await new Promise((r) => setTimeout(r, 5));
    }
    for (const [name, field] of fields) {
      assert.ok(!field.innerHTML.includes("<img"), name);
      assert.ok(!field.innerHTML.includes('onerror="'), `${name}: a raw quote could end an attribute`);
    }
    for (const name of outputs.filter((n) => !failing || n !== "audit-projects-wrap")) assert.match(getElementById(name).innerHTML, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/, `${name}: the text is there, as text`);
  }
});

test("no test here reached the router in use", () => assert.deepEqual(liveRouterCalls(), []));
