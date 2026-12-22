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

function payload({ records = [record()], runs = SCORES, choices = {}, provider = {}, inflight = [] } = {}) {
  const providers = [...new Set(catalogue.map((m) => m.providerId))].map((p) => ({
    id: p, name: p, configured: true, authMode: "key", trainsOnData: ["google", "openrouter", "zai", "kilo", "opencode", "tokenrouter", "blockrun"].includes(p),
    requestsToday: 0, quotaExhaustedUntilReset: false, remainingRequestsHeader: null, lastCooldownReason: null, models: [], ...(provider[p] || {}),
  }));
  const status = { policy: { utcDate: "2026-12-22" }, totalsToday: { requests: 0, costUsd: 0 }, paidBudget: { enabled: false }, cloudflare: { neuronsUsedToday: 0, neuronWatermarkCap: 9500, resetsAtMs: NOW + 1000 }, providers };
  const data = buildCockpitPayload({ status, ledgerProviders: {}, audit: { records, oldestMs: NOW - 9 * 86400e3, wholeLog: true }, choices, scores: mergeScores(runs), isRetired: () => false, inflight, nowMs: NOW });
  return JSON.parse(JSON.stringify(data));
}

// A page on `hash`. `answer` gives the current payload; every request that changes something lands in `sent`.
async function open(hash, answer, { onPost } = {}) {
  const elements = new Map();
  const element = (name) => {
    if (!elements.has(name)) {
      elements.set(name, { id: name, innerHTML: "", dataset: {}, hidden: false, value: "", setAttribute() {}, removeAttribute() {}, contains: () => false, querySelectorAll: () => [], focus() {}, scrollIntoView() {}, getBoundingClientRect: () => ({ top: 0 }) });
    }
    return elements.get(name);
  };
  const listeners = {};
  const timers = [];
  const sent = [];
  const on = (type, fn) => { (listeners[type] ||= []).push(fn); };
  const document = {
    title: "", hidden: false, activeElement: null, body: {}, documentElement: { getAttribute: () => "dark", setAttribute() {} },
    getElementById: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: on, dispatchEvent() {},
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
    assert.match(page.button("apply-role"), /gc-btn--primary.*Send Builder jobs to gemini-3\.5-flash/, name);
    assert.match(page.text(), /may train on your data/i, name);
  }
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
  data.testedModels = [{ model: evil, stages: [], unfinished: evil }];
  for (const hash of ["#overview", "#traffic", "#traffic?unanswered=1", "#models", "#providers"]) {
    const html = (await open(hash, () => data)).html();
    assert.ok(html.length > 500, hash);
    assert.ok(!/<img/i.test(html), hash);
    assert.ok(!/<[^>]*\sonerror=/i.test(html), hash);
  }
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

test("no test here reached the router in use", () => assert.deepEqual(liveRouterCalls(), []));
