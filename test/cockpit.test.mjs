// The cockpit's numbers (src/insights.mjs), the crew roles, and the model choice per role.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listAllAllowlistedModels } from "../src/catalog.mjs";
import { CREW, roleOfAgent } from "../src/crew.mjs";
import {
  buildCockpitPayload,
  classifyStep,
  findOpportunities,
  fittingRequests,
  groupSkips,
  headroomOf,
  parseTrailStep,
  plainCooldownReason,
  providerCards,
  readAuditWindow,
  refusalText,
  roleRows,
  summarizeWindow,
  windowCoverage,
} from "../src/insights.mjs";
import { mergeScores, averageScore } from "../src/model-scores.mjs";
import { RoleChoiceStore } from "../src/role-choices.mjs";
import { createRouterServer } from "../src/server.mjs";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const catalogue = listAllAllowlistedModels();
const LIGHTNING = catalogue.find((m) => m.providerId === "nvidia" && /lightning/.test(m.id)).compositeId;
const INKLING = catalogue.find((m) => m.providerId === "nvidia" && /inkling-2-mini/.test(m.id)).compositeId;
const GROQ = catalogue.find((m) => m.providerId === "groq");
const CF = catalogue.find((m) => m.providerId === "cloudflare" && m.inputCostUsd === 0);
const split = (composite) => [composite.slice(0, composite.indexOf("/")), composite.slice(composite.indexOf("/") + 1)];

function record(over = {}) {
  const [providerId, modelId] = split(over.model || LIGHTNING);
  const atMs = over.atMs ?? NOW - 60_000;
  return { at: new Date(atMs).toISOString(), atMs, project: "p", job: "j", agent: "gastown.boot", status: "ok", providerId, modelId, latencyMs: 1000, tokensIn: 5000, tokensOut: 100, costUsd: 0, trainsOnData: false, failoverTrail: [], ...over };
}
const PROVIDER_IDS = [...new Set(catalogue.map((m) => m.providerId))];
function status(over = {}) {
  return {
    policy: { utcDate: "2026-12-22" },
    totalsToday: { requests: 0, costUsd: 0 },
    paidBudget: { enabled: false },
    cloudflare: { neuronsUsedToday: 0, neuronWatermarkCap: 9500, resetsAtMs: NOW + 1000 },
    providers: PROVIDER_IDS.map((id) => ({
      id, name: id, configured: true, authMode: "key", trainsOnData: ["google", "openrouter", "zai", "kilo", "opencode", "tokenrouter", "blockrun"].includes(id),
      requestsToday: 0, cooldownRemainingSec: 0, quotaExhaustedUntilReset: false, remainingRequestsHeader: null, lastCooldownReason: null, models: [],
      ...(over[id] || {}),
    })),
    ...(over.top || {}),
  };
}
const build = ({ records = [], st = status(), ledgerProviders = {}, choices = {}, scores = {}, oldestMs = NOW - 8 * 86400e3 } = {}) =>
  buildCockpitPayload({ status: st, ledgerProviders, audit: { records, oldestMs, wholeLog: true }, choices, scores, isRetired: () => false, nowMs: NOW });

// ---------------------------------------------------------------- roles

test("cockpit: the agent field names the crew role", () => {
  for (const [agent, role] of [
    ["mayor", "mayor"], ["gastown.mayor", "mayor"], ["gastown.boot", "boot"], ["gastown.deacon", "deacon"], ["gastown.dog", "dogs"], ["gastown.dog-2", "dogs"],
    ["gc-herald/gastown.witness", "watchers"], ["gc-herald/gastown.refinery", "reviewers"], ["gc-free-router/gastown.nux", "builders"], ["x/polecat", "builders"],
    ["gc-wisp-abc", "unnamed"], ["direct-client", "other"], ["", "other"], ["constructor", "other"],
  ]) assert.equal(roleOfAgent(agent), role, agent);
  assert.equal(roleOfAgent("direct-client", "model-test"), "model-tests");
});

// ---------------------------------------------------------------- skip reasons

test("cockpit: every kind of trail step the router writes gets a plain reason", () => {
  for (const [step, provider, model, kind, group] of [
    ["zai/glm-5.3:skipped(no-key)", "zai", "glm-5.3", "skipped", "no-key"],
    ["openrouter/z-ai/glm-5.3:free:skipped(training-provider)", "openrouter", "z-ai/glm-5.3:free", "skipped", "training"],
    ["groq/m:skipped(cooldown-42s)", "groq", "m", "skipped", "cooling"],
    ["groq/m:skipped(prompt-70000tok-exceeds-groq-11k-tpm)", "groq", "m", "skipped", "too-big"],
    ["nvidia/a/b:skipped(over-context-limit)", "nvidia", "a/b", "skipped", "too-big"],
    ["nvidia/a/b:skipped(retired-upstream)", "nvidia", "a/b", "skipped", "retired"],
    ["google/g:skipped(openai-tool-thought-signature-incompat)", "google", "g", "skipped", "tools"],
    ["cloudflare/@cf/x:skipped(headroom)", "cloudflare", "@cf/x", "skipped", "quota"],
    ["nvidia/a/b:skipped(downtier-fast-below-strict)", "nvidia", "a/b", "skipped", "weaker"],
    ["cloudflare/@cf/x:skipped(paid-plan-required)", "cloudflare", "@cf/x", "skipped", "not-free"],
    ["nvidia/a/b:skipped(something-new)", "nvidia", "a/b", "skipped", "other"],
    ["groq/m:http-429(cooldown-60s)", "groq", "m", "tried", "limited"],
    ['cloudflare/@cf/x:http-403(code=5018 kind=model-not-available "a: b")', "cloudflare", "@cf/x", "tried", "refused"],
    ["nvidia/a/b:http-503", "nvidia", "a/b", "tried", "provider-error"],
    ["nvidia/a/b:network-error", "nvidia", "a/b", "tried", "provider-error"],
    ["nvidia/a/b:client-disconnected", "nvidia", "a/b", "tried", "client-left"],
    ["nvidia/a/b:network-fallback-direct", "nvidia", "a/b", "note", "gateway"],
  ]) {
    const p = parseTrailStep(step);
    assert.deepEqual([p.providerId, p.modelId], [provider, model], step);
    const c = classifyStep(p.reason);
    assert.deepEqual([c.kind, c.group], [kind, group], step);
  }
});

test("cockpit: the skip groups add up to the steps in the log", () => {
  const s = groupSkips([
    record({ failoverTrail: ["zai/a:skipped(no-key)", "zai/b:skipped(no-key)", "groq/m:skipped(cooldown-5s)", "nvidia/a/b:network-fallback-direct"] }),
    record({ failoverTrail: ["zai/a:skipped(no-key)"] }),
    record({ status: "exhausted", failoverTrail: ["cloudflare/@cf/x:http-403", "zai/a:skipped(no-key)"] }),
    record({ failoverTrail: undefined }),
  ]);
  assert.equal(s.total, 5);
  assert.equal(s.groups.reduce((n, g) => n + g.count, 0), s.total);
  assert.deepEqual(s.groups.map((g) => [g.id, g.count]), [["no-key", 4], ["cooling", 1]]);
  assert.deepEqual(s.byProvider, { zai: { "no-key": 4 }, groq: { cooling: 1 } });
  assert.equal(s.refusals.cloudflare.count, 1);
  assert.equal(s.medianPerAnswer, 1); // answered requests skipped 3, 1 and 0
  assert.ok(s.groups.every((g) => g.label && g.icon && g.why));
});

// ---------------------------------------------------------------- traffic windows

test("cockpit: a window counts only its own requests and never rounds a failure away", () => {
  const records = [
    ...Array.from({ length: 199 }, (_, i) => record({ latencyMs: 100 + i })),
    record({ status: "exhausted", providerId: null, modelId: null }),
    record({ atMs: NOW - 2 * 3600e3, latencyMs: 9e6 }),
  ];
  const w = summarizeWindow(records, { id: "1h", label: "x", sinceMs: NOW - 3600e3, coverage: {}, providerNames: { nvidia: "NVIDIA" } });
  assert.equal(w.requests, 200);
  assert.equal(w.answered, 199);
  assert.equal(w.answeredPct, 99);
  assert.equal(w.noModelFree, 1);
  assert.equal(w.unansweredTotal, 1);
  assert.equal(w.medianWaitMs, 199);
  assert.deepEqual(w.byProvider, [{ id: "nvidia", name: "NVIDIA", requests: 199, sharePct: 100 }]);
  assert.equal(w.roles.find((r) => r.id === "boot").requests, 200);
  const empty = summarizeWindow([], { id: "1h", label: "x", sinceMs: 0, coverage: {} });
  assert.deepEqual([empty.answeredPct, empty.medianWaitMs, empty.requests], [null, null, 0]);
});

test("cockpit: a window that the log does not reach says from when it counts", (t) => {
  const since = NOW - 86400e3;
  assert.equal(windowCoverage({ sinceMs: since, oldestMs: since - 1, wholeLog: false }).complete, true);
  assert.deepEqual(windowCoverage({ sinceMs: since, oldestMs: since + 5, wholeLog: false }), { complete: false, reason: "older-records-moved", countedFrom: new Date(since + 5).toISOString() });
  assert.equal(windowCoverage({ sinceMs: since, oldestMs: since + 5, wholeLog: true }).reason, "history-starts");
  assert.equal(windowCoverage({ sinceMs: since, oldestMs: null, wholeLog: true }).reason, "no-history");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-cockpit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = { auditFilePath: path.join(dir, "audit.jsonl"), readAll: () => [record()] };
  assert.equal(readAuditWindow(store, NOW).wholeLog, true);
  fs.writeFileSync(`${store.auditFilePath}.1`, "");
  assert.equal(readAuditWindow(store, NOW).wholeLog, false);
  // With gfr-g3i merged, scan() reads the rotated file too and is used instead.
  const scanned = readAuditWindow({ ...store, scan: ({ sinceMs }) => ({ records: [record({ atMs: sinceMs + 1 })], coverage: { complete: true } }) }, NOW);
  assert.deepEqual([scanned.records.length, scanned.wholeLog], [1, true]);
});

// ---------------------------------------------------------------- headroom and opportunities

test("cockpit: free quota left is known only where the provider says so", () => {
  const groq = { id: "groq", configured: true, remainingRequestsHeader: "26" };
  assert.equal(headroomOf(groq, { ledgerState: { lastUsedModel: GROQ.id, resetRequestsAtMs: NOW + 1 }, nowMs: NOW }).left, 26);
  assert.equal(headroomOf(groq, { ledgerState: { resetRequestsAtMs: NOW - 1 }, nowMs: NOW }).left, null, "an old count after its reset");
  assert.equal(headroomOf({ ...groq, remainingRequestsHeader: null }, { nowMs: NOW }).left, null);
  assert.equal(headroomOf({ ...groq, remainingRequestsHeader: "" }, { nowMs: NOW }).left, null, "an empty header is not 0");
  assert.equal(headroomOf({ ...groq, configured: false }, { nowMs: NOW }).left, null);
  assert.equal(headroomOf({ id: "cloudflare", configured: true }, { cloudflare: { neuronWatermarkCap: 9500, neuronsUsedToday: 9600 } }).left, 0);
});

test("cockpit: an opportunity counts only requests that fit and that the quota covers", () => {
  const role = { tokensIn: [500, 5000, 11000, 11001, 60000], tokensOutMedian: 100 };
  const left = (n) => ({ unit: "requests", left: n });
  assert.deepEqual(fittingRequests({ model: GROQ, role, headroom: left(26) }), { fits: 3, of: 5, covered: 3, limit: 11000 });
  assert.equal(fittingRequests({ model: GROQ, role, headroom: left(2) }).covered, 2);
  assert.equal(fittingRequests({ model: GROQ, role, headroom: left(null) }).covered, null);
  const cf = fittingRequests({ model: CF, role, headroom: { unit: "allowance", left: 0 } });
  assert.equal(cf.covered, 0);
});

test("cockpit: Groq's spare requests become an opportunity with the real sums", () => {
  const records = [
    ...Array.from({ length: 40 }, () => record({ tokensIn: 5000 })),
    ...Array.from({ length: 60 }, () => record({ tokensIn: 50000 })),
  ];
  const st = status({ groq: { remainingRequestsHeader: "26" }, nvidia: { requestsToday: 100 } });
  const ledgerProviders = { groq: { lastUsedModel: GROQ.id, resetRequestsAtMs: NOW + 3600e3 } };
  const o = build({ records, st, ledgerProviders }).opportunities.find((x) => x.id === "room-groq");
  assert.match(o.title, /^Groq has 26 requests on /);
  assert.match(o.text, /^40 requests of 100 from Boot .* covers 26 of them\./);
  assert.deepEqual(o.action, { label: `Compare ${GROQ.id.split("/").pop()} for Boot jobs`, page: "models", role: "boot", model: GROQ.compositeId });
  // Unknown headroom is never turned into an offer.
  assert.equal(build({ records, st: status(), ledgerProviders }).opportunities.some((x) => x.id === "room-groq"), false);
});

test("cockpit: a refusing provider is no free room, and the reason comes from the router", () => {
  const records = [
    record(),
    record({ failoverTrail: [`${CF.compositeId}:http-403(cooldown-900s)`] }),
    record({ failoverTrail: [`${CF.compositeId}:http-403(cooldown-900s)`] }),
  ];
  const plain = build({ records });
  const card = plain.providers.find((p) => p.id === "cloudflare");
  assert.equal(card.group, "attention");
  assert.equal(card.refusalText, "It refused 2 requests in this period with HTTP 403. The router did not record the provider's reason.");
  assert.ok(!plain.opportunities.some((o) => o.id === "room-cloudflare"));
  assert.ok(plain.opportunities.some((o) => o.id === "refused-cloudflare"));
  // With gfr-0yl merged the status names the reason.
  const top = { problemsToSolve: [{ providerId: "cloudflare", status: 403, message: "model offline", hint: "the catalogue offers only models that cannot be used" }] };
  const told = build({ records, st: status({ top }) }).providers.find((p) => p.id === "cloudflare");
  assert.match(told.refusalText, /The provider says: "model offline" The catalogue offers only models that cannot be used\.$/);
  // Nothing on the page itself explains a refusal.
  for (const f of ["public/cockpit.js", "src/dashboard.mjs", "src/insights.mjs"]) {
    assert.ok(!/permission|cannot be used/i.test(fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8")), f);
  }
  assert.equal(refusalText({ refusal: null }), null);
});

test("cockpit: providers are grouped by what can be done with them", () => {
  const nv = catalogue.filter((m) => m.providerId === "nvidia").map((m) => ({ id: m.id, cooldownSec: 60 }));
  const st = status({ zai: { configured: false }, nvidia: { models: nv, lastCooldownReason: "http-429(retry-86400s)" }, groq: { requestsToday: 3 } });
  const window = summarizeWindow([], { id: "24h", label: "", sinceMs: 0, coverage: {} });
  const cards = providerCards({ status: st, window, catalogue, isRetired: (p) => p === "kilo", nowMs: NOW });
  const g = Object.fromEntries(cards.map((c) => [c.id, c.group]));
  assert.deepEqual([g.zai, g.nvidia, g.groq, g.kilo, g.ovhcloud], ["needs-key", "waiting", "in-use", "off", "unused"]);
  assert.equal(cards.find((c) => c.id === "nvidia").restReason, "over its limit (HTTP 429), told to wait 24 hours");
  assert.equal(plainCooldownReason(null), null);
});

// ---------------------------------------------------------------- model scores and roles

const run = (id, at, model, stages, speed) => ({ run_id: id, generated_at: at, models: [{ model, capability: speed ? { speed: { seconds: speed } } : {}, stageResults: stages }] });

test("cockpit: scores are the newest valid ones, and a failed stage is absent, not 0", () => {
  const scores = mergeScores([
    run("b", "2026-12-02", INKLING, { analyse: { status: "ok", score: 90 }, decide: { status: "unavailable", score: null } }, 2),
    run("a", "2026-12-01", INKLING, { analyse: { status: "ok", score: 50 }, decide: { status: "ok", score: 80 } }, 9),
    run("c", "2026-12-03", LIGHTNING, { analyse: { status: "unavailable" } }),
  ]);
  assert.equal(scores[INKLING].stages.analyse.score, 90);
  assert.equal(scores[INKLING].stages.decide.score, 80);
  assert.equal(scores[INKLING].speed.seconds, 2);
  assert.equal(averageScore(scores[INKLING], ["analyse", "decide", "build"]), 85);
  assert.equal(averageScore(scores[LIGHTNING], ["analyse"]), null);
  assert.equal(averageScore(undefined, ["analyse"]), null);
  assert.equal(scores[LIGHTNING].unfinished, "unavailable");
});

test("cockpit: a better option is tested, does not train on data and fits the job's requests", () => {
  const google = catalogue.find((m) => m.providerId === "google").compositeId;
  const ok = (score) => ({ analyse: { status: "ok", score }, decide: { status: "ok", score } });
  const scores = mergeScores([run("a", "1", INKLING, ok(95)), run("b", "1", google, ok(99)), run("c", "1", GROQ.compositeId, ok(98))]);
  const records = Array.from({ length: 10 }, () => record({ tokensIn: 50000 }));
  const boot = build({ records, scores }).roles.find((r) => r.id === "boot");
  assert.equal(boot.current.model, LIGHTNING);
  assert.equal(boot.current.jobScore, null);
  assert.equal(boot.better, INKLING);
  const mayor = build({ records, scores }).roles.find((r) => r.id === "mayor");
  assert.deepEqual([mayor.current, mayor.better, mayor.requests], [null, null, 0]);
  const chosen = build({ records, scores, choices: { boot: { model: INKLING, setAt: null } } });
  assert.equal(chosen.roles.find((r) => r.id === "boot").current.chosen, true);
  assert.ok(!chosen.opportunities.some((o) => o.id === "better-boot"));
  assert.ok(typeof roleRows === "function" && typeof findOpportunities === "function");
});

// ---------------------------------------------------------------- choosing a model for a role

const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

async function rig(t, behave = () => 200) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-role-"));
  const hits = [];
  const mock = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const { model } = JSON.parse(raw);
    const provider = req.url.split("/")[1];
    hits.push(`${provider}/${model}`);
    const code = behave(provider, model);
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(code === 200 ? { choices: [{ message: { role: "assistant", content: "ok" } }] } : { error: { message: "no" } }));
  });
  const mockPort = await listen(mock);
  const env = { CF_GATEWAY_ENABLED: "0", NVIDIA_API_KEY: "test-key", GEMINI_API_KEY: "test-key", GROQ_API_KEY: "" };
  for (const k of ["CLOUDFLARE_API_TOKEN", "ZAI_API_KEY", "KILO_API_KEY", "OPENCODE_API_KEY", "TOKENROUTER_API_KEY", "BLOCKRUN_API_KEY", "OPENROUTER_API_KEY", "OVHCLOUD_API_KEY"]) env[k] = "";
  for (const id of PROVIDER_IDS) env[`GC_MOCK_${id.toUpperCase()}_BASE_URL`] = `http://127.0.0.1:${mockPort}/${id}`;
  const { server } = createRouterServer({ envFilePath: path.join(dir, ".env"), ledgerFilePath: path.join(dir, "ledger.json"), accountsCache: null, envOverrides: env });
  const port = await listen(server);
  t.after(async () => {
    for (const s of [server, mock]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    hits, base,
    choose: (role, model, headers = {}) => fetch(`${base}/v1/role-models`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ role, model }) }),
    ask: async (model, agent, headers = {}, content = "hi") => {
      const r = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", "x-gc-agent": agent, ...headers }, body: JSON.stringify({ model, messages: [{ role: "user", content }] }) });
      await r.text();
      return { status: r.status, served: `${r.headers.get("x-gc-provider")}/${r.headers.get("x-gc-model")}`, selection: r.headers.get("x-gc-selection"), trail: r.headers.get("x-gc-failover-trail") || "" };
    },
  };
}

test("role model: a choice goes first for that role only, and taking it back works at once", async (t) => {
  const r = await rig(t);
  const usual = await r.ask("gc-free-patrol", "gastown.boot");
  assert.notEqual(usual.served, INKLING);
  assert.equal((await r.choose("boot", INKLING)).status, 200);
  const chosen = await r.ask("gc-free-patrol", "gastown.boot");
  assert.deepEqual([chosen.served, chosen.selection], [INKLING, "role-choice"]);
  assert.notEqual((await r.ask("gc-free-patrol", "x/gastown.witness")).selection, "role-choice");
  assert.equal((await r.ask(LIGHTNING, "gastown.boot")).served, LIGHTNING, "an exact model stays as asked");
  assert.notEqual((await r.ask("gc-free-dgk", "gastown.boot")).served, INKLING, "a named model family stays as asked");
  const del = await (await fetch(`${r.base}/v1/role-models?role=boot`, { method: "DELETE" })).json();
  assert.deepEqual([del.before, del.after], [INKLING, null]);
  assert.notEqual((await r.ask("gc-free-patrol", "gastown.boot")).served, INKLING);
});

test("role model: when the chosen model fails, the usual order answers", async (t) => {
  const r = await rig(t, (p, m) => (`${p}/${m}` === INKLING ? 503 : 200));
  await r.choose("boot", INKLING);
  const a = await r.ask("gc-free-patrol", "gastown.boot");
  assert.equal(a.status, 200);
  assert.equal(r.hits[0], INKLING);
  assert.notEqual(a.served, INKLING);
  const b = await r.ask("gc-free-patrol", "gastown.boot");
  assert.equal(b.status, 200);
  assert.equal(r.hits.filter((h) => h === INKLING).length, 1, "a resting model is not asked again");
});

test("role model: a choice never sends private work to a provider that may train on it", async (t) => {
  const r = await rig(t);
  const google = catalogue.find((m) => m.providerId === "google").compositeId;
  await r.choose("boot", google);
  const a = await r.ask("gc-free-private", "gastown.boot");
  assert.equal(a.status, 200);
  assert.ok(r.hits.every((h) => !h.startsWith("google/")), r.hits.join());
  const policy = await fetch(`${r.base}/v1/policies`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "locked", mode: "free-only", requireNoDataTraining: true }) });
  assert.equal(policy.status, 200);
  await r.ask("gc-free-patrol", "gastown.boot", { "x-gc-project": "locked" });
  assert.ok(r.hits.every((h) => !h.startsWith("google/")), r.hits.join());
});

test("role model: a choice below the asked quality is not used", async (t) => {
  const r = await rig(t);
  const fast = catalogue.find((m) => m.providerId === "nvidia" && m.tierClass === "fast");
  assert.ok(fast, "the catalogue has a fast NVIDIA model");
  await r.choose("boot", fast.compositeId);
  await r.ask("gc-free-patrol", "gastown.boot", { "x-gc-tolerance": "critical" });
  assert.ok(!r.hits.includes(fast.compositeId), r.hits.join());
});

test("role model: only known roles, free models and this machine's own page may change it", async (t) => {
  const r = await rig(t);
  assert.equal((await r.choose("nobody", INKLING)).status, 400);
  assert.equal((await r.choose("__proto__", INKLING)).status, 400);
  assert.equal((await r.choose("boot", "openai/gpt-5")).status, 400);
  const foreign = await r.choose("boot", INKLING, { origin: "http://evil.example" });
  assert.equal(foreign.status, 403);
  assert.notEqual(foreign.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await (await fetch(`${r.base}/v1/role-models`)).json(), { roles: {} });
  assert.equal((await r.choose("boot", INKLING, { origin: r.base })).status, 200);
});

test("role model: a damaged file or a model that left the catalogue counts as no choice", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-role-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "role-models.json");
  const store = new RoleChoiceStore(file);
  assert.deepEqual(store.list(), {});
  fs.writeFileSync(file, "{ not json");
  assert.deepEqual(store.list(), {});
  fs.writeFileSync(file, JSON.stringify({ roles: { boot: { model: "nvidia/gone" }, mayor: { model: INKLING } } }));
  assert.deepEqual(Object.keys(store.list()), ["mayor"]);
  store.set("boot", INKLING, NOW);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

// ---------------------------------------------------------------- the endpoint

test("cockpit: GET /v1/cockpit answers from an empty log without inventing anything", async (t) => {
  const r = await rig(t);
  const d = await (await fetch(`${r.base}/v1/cockpit`)).json();
  assert.deepEqual(Object.keys(d.windows), ["1h", "24h", "7d"]);
  assert.equal(d.windows["24h"].requests, 0);
  assert.equal(d.windows["24h"].coverage.reason, "no-history");
  assert.equal(d.windows["24h"].answeredPct, null);
  assert.deepEqual(d.testedModels, []);
  assert.equal(d.roles.length, CREW.length);
  assert.equal(d.providers.length, PROVIDER_IDS.length);
  assert.ok(!d.opportunities.some((o) => ["room", "better", "refused", "unanswered"].includes(o.kind)));
  await r.ask("gc-free-patrol", "gastown.boot");
  const after = await (await fetch(`${r.base}/v1/cockpit`)).json();
  assert.equal(after.windows["1h"].answered, 1);
  assert.equal(after.windows["1h"].roles.find((x) => x.id === "boot").requests, 1);
  assert.ok(!JSON.stringify(after).includes("test-key"));
  assert.equal(r.hits.length, 1, "reading the page sends nothing to a provider");
});
