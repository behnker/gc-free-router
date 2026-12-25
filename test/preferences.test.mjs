// Model preferences: prefer, avoid, minimum level, strict (gfr-sp9), and a recommendation that knows the prompt size.
// Every provider here is a mock on this machine.
import { liveRouterCalls } from "./no-live-router.mjs"; // first: no test may reach the router on port 4010
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { AuditStore } from "../src/audit.mjs";
import { GROQ_MAX_PROMPT_TOKENS, PROVIDERS } from "../src/catalog.mjs";
import { summarizeWindow } from "../src/insights.mjs";
import { ProjectPolicyStore } from "../src/policies.mjs";
import { describePreference, preferencesForRequest, storedPreferences, whyNot } from "../src/preferences.mjs";
import { TYPICAL_PROMPT_TOKENS, recommendModels, takesPrompt } from "../src/recommender.mjs";
import { createRouterServer } from "../src/server.mjs";

const outsideCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "127.0.0.1") return realFetch(input, init);
  outsideCalls.push(hostname);
  return Promise.reject(new TypeError(`test blocked a call to ${hostname}`));
};

const ULTRA = "nvidia/nvidia/nemotron-3-ultra-550b-a55b";
const KIMI = "nvidia/moonshotai/kimi-k3.1-pro";
const INKLING = "nvidia/thinkingmachines/inkling-2-mini";
const LIGHTNING = "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b";
const GROQ = "groq/openai/gpt-oss-120b";
const GROQ_FAST = "groq/openai/gpt-oss-20b";
const GEMINI = "google/gemini-3.5-flash";
const PAID = "openrouter/anthropic/claude-sonnet-4";
const LOCAL = { "content-type": "application/json", "x-gc-local-admin": "1" };
const split = (id) => [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

// A router whose Groq, NVIDIA, Google and OpenRouter are one mock. `status` says how a model answers (200 if not named).
async function router(t, { env = {}, policy = null, project = "shop" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pref-"));
  const asked = [];
  const status = {};
  const mock = http.createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const id = `${req.url.split("/")[1]}/${JSON.parse(text).model}`;
    asked.push(id);
    const code = status[id] || 200;
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(code === 200 ? { choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } } : { error: { message: `mock ${code}` } }));
  });
  const up = await listen(mock);
  const url = (id) => `http://127.0.0.1:${up}/${id}`;
  const blank = Object.fromEntries(Object.values(PROVIDERS).map((p) => [p.envKey, ""]).filter(([k]) => k));
  const made = createRouterServer({
    envFilePath: path.join(dir, ".env"), ledgerFilePath: path.join(dir, "ledger.json"), accountsCache: null,
    envOverrides: {
      ...blank, CF_GATEWAY_ENABLED: "0", GC_PAID_DAILY_CAP_USD: "0", GC_MOCK_OVHCLOUD_BASE_URL: "http://127.0.0.1:9/v1",
      GROQ_API_KEY: "k", NVIDIA_API_KEY: "k", GEMINI_API_KEY: "k", OPENROUTER_API_KEY: "k",
      GC_MOCK_GROQ_BASE_URL: url("groq"), GC_MOCK_NVIDIA_BASE_URL: url("nvidia"), GC_MOCK_GOOGLE_BASE_URL: url("google"), GC_MOCK_OPENROUTER_BASE_URL: url("openrouter"), ...env,
    },
  });
  const base = `http://127.0.0.1:${await listen(made.server)}`;
  t.after(() => { made.server.close(); mock.close(); made.server.closeAllConnections(); mock.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  if (policy) made.policyStore.setPolicy(project, policy);
  const ask = async ({ model = "gc-free-private", headers = {}, content = "hi", ...body } = {}) => {
    const r = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", "x-gc-project": project, ...headers }, body: JSON.stringify({ model, messages: [{ role: "user", content }], ...body }) });
    const json = await r.json();
    return { status: r.status, json, code: json.error?.code, by: r.headers.get("x-gc-model") ? `${r.headers.get("x-gc-provider")}/${r.headers.get("x-gc-model")}` : null, header: (n) => r.headers.get(n) };
  };
  const audit = () => made.auditStore.query({ limit: 100 }).entries;
  return { ...made, base, dir, asked, status, ask, audit, rest: (id, reason = "http-500", sec = 600) => made.ledger.markCooldown(...split(id), sec, reason) };
}
const tokens = (n) => "x".repeat(n * 4);

test("preferred models are tried first, in the order given, also without spreading", async (t) => {
  for (const spread of ["1", "0"]) {
    const r = await router(t, { env: { GC_ROUTER_SPREAD: spread }, policy: { preferences: { prefer: [ULTRA, KIMI] } } });
    const first = await r.ask();
    assert.equal(first.by, ULTRA);
    assert.equal(first.header("x-gc-asked-for"), ULTRA);
    assert.equal(first.header("x-gc-selection"), "preferred");
    assert.match(first.header("x-gc-why"), /^Asked for nemotron-3-ultra-550b-a55b, and it answered\.$/);
    r.rest(ULTRA);
    assert.equal((await r.ask()).by, KIMI, "the second of the list, not another model");
    assert.deepEqual(r.asked, [ULTRA, KIMI]);
  }
});

test("a preferred model that is out of allowance, resting or too small falls through, and says why", async (t) => {
  const r = await router(t, { policy: { preferences: { prefer: [GROQ] } } });
  // Too big for Groq: the case of one large project.
  const big = await r.ask({ content: tokens(33000) });
  assert.equal(big.status, 200);
  assert.notEqual(big.by, GROQ);
  assert.match(big.header("x-gc-why"), /^Asked for gpt-oss-120b, served by \S+, because gpt-oss-120b cannot take a request this big\.$/);
  assert.ok(!r.asked.includes(GROQ));
  // Turned down with a 429 now, and resting for it at the next request.
  r.status[GROQ] = 429;
  for (const round of ["now", "before"]) {
    const limited = await r.ask();
    assert.equal(limited.status, 200, round);
    assert.match(limited.header("x-gc-why"), /because gpt-oss-120b was out of allowance\.$/, round);
  }
  assert.equal(r.asked.filter((id) => id === GROQ).length, 1);
  const [entry] = r.audit();
  assert.equal(entry.preference.askedFor, GROQ);
  assert.equal(entry.preference.servedBy, entry.compositeModel);
  assert.deepEqual(entry.preference.missed, [{ model: GROQ, why: "was out of allowance" }]);
  assert.match(entry.preference.why, /^Asked for gpt-oss-120b, served by /);
});

test("a preferred model with no request left waits behind the others until its reset", async (t) => {
  const r = await router(t, { policy: { preferences: { prefer: [ULTRA] } } });
  const s = r.ledger.state.providers.nvidia;
  Object.assign(s, { remainingRequestsHeader: "0", remainingRequestsModel: split(ULTRA)[1], resetRequestsAtMs: Date.now() + 60_000 });
  const other = await r.ask();
  assert.notEqual(other.by, ULTRA);
  assert.match(other.header("x-gc-why"), /was out of allowance/);
  s.resetRequestsAtMs = Date.now() - 1;
  assert.equal((await r.ask()).by, ULTRA, "a count whose reset has passed says nothing");
});

test("an avoided model is never served: not by the ring, a role's choice, a failover or its name", async (t) => {
  const r = await router(t, { policy: { preferences: { avoid: [INKLING, GROQ] } } });
  r.roleChoices.set("builders", INKLING);
  for (const id of [ULTRA, LIGHTNING]) r.status[id] = 500;
  for (let i = 0; i < 6; i += 1) assert.equal((await r.ask({ headers: { "x-gc-agent": "shop/gastown.nux" } })).status, 200);
  for (const model of [INKLING, "gc-free-dgk"]) await r.ask({ model });
  assert.ok(r.asked.length >= 7);
  assert.ok(!r.asked.includes(INKLING) && !r.asked.includes(GROQ), r.asked.join());
  const named = await r.ask({ model: INKLING });
  assert.deepEqual([named.status, named.code], [403, "MODEL_AGAINST_PREFERENCES"]);
  assert.equal(r.audit()[0].status, "blocked");
  // Another project is not concerned.
  assert.equal((await r.ask({ model: INKLING, headers: { "x-gc-project": "other" } })).by, INKLING);
});

test("a minimum level holds for the ring, a role's choice and a named model", async (t) => {
  const r = await router(t, { policy: { preferences: { minTier: "frontier" } } });
  r.roleChoices.set("builders", LIGHTNING);
  for (const model of ["gc-free-private", "gc-free-patrol", "gc-free-coding"]) {
    for (let i = 0; i < 3; i += 1) await r.ask({ model, headers: { "x-gc-agent": "shop/gastown.nux" } });
  }
  assert.ok(r.asked.length >= 9);
  for (const id of r.asked) {
    const [p, m] = split(id);
    assert.equal(PROVIDERS[p].models.find((x) => x.id === m).tierClass, "frontier", id);
  }
  assert.equal((await r.ask({ model: LIGHTNING })).code, "MODEL_AGAINST_PREFERENCES");
});

test("strict stops instead of using another model, and says why", async (t) => {
  const r = await router(t, { policy: { preferences: { prefer: [ULTRA, KIMI], strict: true } } });
  r.roleChoices.set("builders", INKLING);
  r.rest(ULTRA, "http-429(retry-600s)");
  assert.equal((await r.ask({ headers: { "x-gc-agent": "shop/gastown.nux" } })).by, KIMI, "the second preferred model is still allowed");
  r.status[KIMI] = 503;
  const stopped = await r.ask();
  assert.deepEqual([stopped.status, stopped.code], [503, "PREFERRED_MODEL_UNAVAILABLE"]);
  assert.match(stopped.json.error.message, /nemotron-3-ultra-550b-a55b was out of allowance and kimi-k3\.1-pro failed or gave no answer in time/);
  assert.equal(stopped.header("x-gc-asked-for"), ULTRA);
  assert.deepEqual([...new Set(r.asked)], [KIMI]);
  assert.equal(r.audit()[0].preference.servedBy, null);
  // One request may ask for the fallback.
  const fallback = await r.ask({ headers: { "x-gc-strict": "false" } });
  assert.equal(fallback.status, 200);
  assert.ok(![ULTRA, KIMI].includes(fallback.by));
});

test("strict also stops when the request is too big for the preferred model, or it has no request left", async (t) => {
  const SMALL = "nvidia/qwen/qwen2.5-coder-32b-instruct"; // 32,768 tokens
  for (const spread of ["1", "0"]) {
    const r = await router(t, { env: { GC_ROUTER_SPREAD: spread }, policy: { preferences: { prefer: [SMALL], strict: true } } });
    const big = await r.ask({ content: tokens(34000) });
    assert.deepEqual([big.status, big.code], [503, "PREFERRED_MODEL_UNAVAILABLE"]);
    assert.match(big.json.error.message, /qwen2\.5-coder-32b-instruct cannot take a request this big/);
    Object.assign(r.ledger.state.providers.nvidia, { remainingRequestsHeader: "0", remainingRequestsModel: split(SMALL)[1], resetRequestsAtMs: Date.now() + 60_000 });
    const none = await r.ask();
    assert.deepEqual([none.status, none.code], [503, "PREFERRED_MODEL_UNAVAILABLE"]);
    assert.match(none.json.error.message, /was out of allowance/);
    assert.deepEqual(r.asked, [], "nobody was asked");
    r.ledger.state.providers.nvidia.resetRequestsAtMs = Date.now() - 1;
    assert.equal((await r.ask()).by, SMALL);
  }
});

test("the privacy rule wins over preferences", async (t) => {
  const r = await router(t, { policy: { requireNoDataTraining: true } });
  const refused = (preferences, project = "shop") => assert.throws(() => r.policyStore.setPolicy(project, { preferences }), (e) => e.code === "PREFERENCE_AGAINST_PRIVACY" && /may train on your data/.test(e.message));
  refused({ prefer: [ULTRA, GEMINI] });
  assert.equal(r.policyStore.getPolicy("shop").preferences, undefined, "nothing was saved");
  // Per request, on a private project and on a private ring.
  for (const [project, model] of [["shop", "gc-free-coding"], ["open", "gc-free-private"]]) {
    const x = await r.ask({ model, headers: { "x-gc-project": project, "x-gc-prefer": GEMINI } });
    assert.deepEqual([x.status, x.code], [403, "PREFERENCE_AGAINST_PRIVACY"], project);
  }
  // Preferred while the project was open, or written into the file by hand: turning privacy on works, and holds.
  r.policyStore.setPolicy("open", { preferences: { prefer: [GEMINI] } });
  assert.equal((await r.ask({ model: "gc-free-coding", headers: { "x-gc-project": "open" } })).by, GEMINI);
  r.policyStore.setPolicy("open", { requireNoDataTraining: true });
  r.asked.length = 0;
  for (const strict of ["false", "true"]) {
    const x = await r.ask({ model: "gc-free-coding", headers: { "x-gc-project": "open", "x-gc-strict": strict } });
    assert.equal(x.status, strict === "true" ? 503 : 200);
    assert.match(x.header("x-gc-why"), /gemini-3\.5-flash may train on your data and this request is private/);
  }
  assert.ok(r.asked.every((id) => !id.startsWith("google/")));
});

test("a preference never unlocks a paid model", async (t) => {
  const r = await router(t, { env: { GC_PAID_DAILY_CAP_USD: "5" } });
  for (const mode of ["optimum-mix", "free-only"]) {
    assert.throws(() => r.policyStore.setPolicy("shop", { mode, preferences: { prefer: [PAID] } }), { code: "PREFERENCE_NEEDS_PAID" });
  }
  assert.equal((await r.ask({ headers: { "x-gc-prefer": PAID } })).code, "PREFERENCE_NEEDS_PAID");
  // Left over from a time when the project was paid only.
  r.policyStore.setPolicy("shop", { mode: "paid-api-only", preferences: { prefer: [PAID] } });
  r.policyStore.setPolicy("shop", { mode: "optimum-mix" });
  assert.equal((await r.ask()).header("x-gc-tier"), "free");
  assert.ok(r.asked.every((id) => id !== PAID));
  // Where paid is allowed already, the order and the rules hold there too.
  r.policyStore.setPolicy("shop", { mode: "paid-api-only", preferences: { avoid: ["openrouter/deepseek/deepseek-chat"] } });
  assert.equal((await r.ask()).by, PAID);
  for (const model of ["openrouter/deepseek/deepseek-chat", "openrouter/DeepSeek/deepseek-chat:nitro"]) assert.equal((await r.ask({ model })).code, "MODEL_AGAINST_PREFERENCES", model);
  r.asked.length = 0;
  assert.equal((await r.ask({ model: PAID, models: ["deepseek/deepseek-chat"] })).code, "MODEL_AGAINST_PREFERENCES", "OpenRouter would choose");
  assert.equal((await r.ask({ model: "openrouter/openrouter/auto" })).code, "MODEL_AGAINST_PREFERENCES");
  assert.deepEqual(r.asked, []);
});

test("headers change one request: prefer replaces, avoid and the minimum level only get stricter", async (t) => {
  const r = await router(t, { policy: { preferences: { prefer: [ULTRA], avoid: [GROQ], minTier: "standard" } } });
  assert.equal((await r.ask({ headers: { "x-gc-prefer": `${KIMI}, ${INKLING}` } })).by, KIMI);
  assert.equal((await r.ask()).by, ULTRA, "the next request is the project's again");
  assert.notEqual((await r.ask({ headers: { "x-gc-avoid": ULTRA } })).by, ULTRA);
  const ctx = { isPrivate: true, allowPaid: false, isVirtual: true };
  const own = r.policyStore.getPolicy("shop").preferences;
  assert.deepEqual(preferencesForRequest(own, { "x-gc-avoid": INKLING, "x-gc-min-tier": "fast" }, ctx), { prefer: [ULTRA], avoid: [GROQ, INKLING], minTier: "standard", strict: false });
  assert.equal(preferencesForRequest(own, { "x-gc-min-tier": "frontier" }, ctx).minTier, "frontier");
  assert.deepEqual(preferencesForRequest(own, { "x-gc-prefer": "none", "x-gc-avoid": "none" }, ctx), { prefer: [], avoid: [GROQ], minTier: "standard", strict: false });
  assert.equal(preferencesForRequest(undefined, {}, ctx), null);
  for (const headers of [{ "x-gc-prefer": "nvidia/not-a-model" }, { "x-gc-prefer": GROQ }, { "x-gc-prefer": LIGHTNING }, { "x-gc-min-tier": "medium" }, { "x-gc-strict": "maybe" }, { "x-gc-strict": "true", "x-gc-prefer": "none" }]) {
    const x = await r.ask({ headers });
    assert.deepEqual([x.status, x.code], [400, "PREFERENCE_INVALID"], JSON.stringify(headers));
  }
});

test("without preferences the choice, the audit entry and named models are as before", async (t) => {
  const plain = await router(t, { env: { GC_ROUTER_SPREAD: "0" } });
  const ruled = await router(t, { env: { GC_ROUTER_SPREAD: "0" }, policy: { mode: "free-only", requireNoDataTraining: false } });
  for (const r of [plain, ruled]) {
    assert.equal((await r.ask({ model: "gc-free-coding" })).by, GEMINI, "the first of the coding ring");
    const x = await r.ask();
    assert.equal(x.by, GROQ, "the first private one");
    assert.equal(x.header("x-gc-selection"), "waterfall");
    assert.equal(x.header("x-gc-asked-for"), "gc-free-private");
    assert.equal(x.header("x-gc-why"), null);
    assert.equal((await r.ask({ model: LIGHTNING })).by, LIGHTNING);
    r.status[LIGHTNING] = 503;
    assert.equal((await r.ask({ model: LIGHTNING })).status, 503, "a named model has no fallback");
    assert.ok(r.audit().every((e) => e.preference === null));
  }
  // Spreading and its pins too, also for a project whose only preference is about a model outside the ring.
  const spread = await router(t);
  const by = [];
  for (let i = 0; i < 4; i += 1) by.push((await spread.ask({ headers: { "x-gc-agent": `a${i}` } })).by);
  assert.ok(new Set(by).size > 1, by.join());
  spread.policyStore.setPolicy("shop", { preferences: { avoid: [GEMINI] } });
  assert.equal((await spread.ask({ headers: { "x-gc-agent": "a0" } })).header("x-gc-selection"), "sticky");
});

test("when the rules leave no model, the answer says that the preferences did it", async (t) => {
  const r = await router(t, { env: { NVIDIA_API_KEY: "", GEMINI_API_KEY: "", OPENROUTER_API_KEY: "" }, policy: { preferences: { avoid: [GROQ, "groq/qwen/qwen3.8-27b", GROQ_FAST, "ovhcloud/DeepSeek-V4.1-Flash-1017", "ovhcloud/Mistral-Small-3.2-24B-Instruct-2506", "ovhcloud/Meta-Llama-3_3-70B-Instruct"] } } });
  const x = await r.ask();
  assert.deepEqual([x.status, x.code], [503, "FREE_POOL_EXHAUSTED"]);
  assert.match(x.json.error.message, /left out 6 more/);
  assert.deepEqual(r.asked, []);
});

test("a preferred model whose provider was silent a moment ago waits behind the others, except with strict", async (t) => {
  const r = await router(t, { policy: { preferences: { prefer: [KIMI, ULTRA] } } });
  const step = (id) => `${id}:postponed(silent-a-moment-ago)`;
  r.spreadState.noteSilent("nvidia");
  const x = await r.ask();
  assert.equal(x.status, 200);
  assert.ok(r.asked.length === 1 && !x.by.startsWith("nvidia/"), r.asked.join());
  assert.match(x.header("x-gc-why"), /because kimi-k3\.1-pro gave no answer in time a moment ago and nemotron-3-ultra-550b-a55b gave no answer in time a moment ago\.$/);
  const [entry] = r.audit();
  assert.ok(entry.failoverTrail.includes(step(KIMI)) && entry.failoverTrail.includes(step(ULTRA)), entry.failoverTrail.join());

  // A preferred model of another provider still goes first.
  assert.equal((await r.ask({ headers: { "x-gc-prefer": `${KIMI},${GROQ}` } })).by, GROQ);

  // Strict has nobody else to ask, and says nothing about waiting.
  const strict = await r.ask({ headers: { "x-gc-strict": "true" } });
  assert.equal(strict.by, KIMI);
  assert.ok(!r.audit()[0].failoverTrail.some((s) => /postponed/.test(s)));

  // Nobody else can answer: it is asked at once, in the order given.
  const alone = await router(t, { env: { GROQ_API_KEY: "", GEMINI_API_KEY: "", OPENROUTER_API_KEY: "" }, policy: { preferences: { prefer: [KIMI, ULTRA] } } });
  for (const m of PROVIDERS.ovhcloud.models) alone.rest(`ovhcloud/${m.id}`);
  alone.spreadState.noteSilent("nvidia");
  assert.equal((await alone.ask()).by, KIMI);
  assert.deepEqual(alone.asked, [KIMI]);

  // The others fail after all: the silent provider still gets its turn.
  const last = await router(t, { env: { GEMINI_API_KEY: "", OPENROUTER_API_KEY: "" }, policy: { preferences: { prefer: [KIMI] } } });
  for (const m of PROVIDERS.groq.models) last.status[`groq/${m.id}`] = 500;
  last.spreadState.noteSilent("nvidia");
  assert.match((await last.ask()).by, /^nvidia\//);
  assert.match(last.asked[0], /^groq\//);
});

test("strict on a paid request refuses the fields with which OpenRouter may answer with another model", async (t) => {
  const r = await router(t, { env: { GC_PAID_DAILY_CAP_USD: "5" }, policy: { mode: "paid-api-only", preferences: { prefer: [PAID], strict: true } } });
  assert.equal((await r.ask()).by, PAID);
  r.asked.length = 0;
  for (const field of [{ models: ["openai/o1-pro"] }, { preset: "mine" }]) {
    const x = await r.ask(field);
    assert.deepEqual([x.status, x.code], [403, "MODEL_AGAINST_PREFERENCES"], JSON.stringify(field));
    assert.match(x.json.error.message, new RegExp(`'${Object.keys(field)[0]}'.*strict`));
  }
  assert.deepEqual(r.asked, []);
  // Without strict and without rules the field goes through, as before.
  assert.equal((await r.ask({ models: ["openai/o1-pro"], headers: { "x-gc-strict": "false" } })).status, 200);
});

test("a paid model that is not in the catalogue has no known level, so a minimum level refuses it", async (t) => {
  const TINY = "openrouter/meta-llama/llama-3.2-1b-instruct";
  const r = await router(t, { env: { GC_PAID_DAILY_CAP_USD: "5" } });
  for (const minTier of ["standard", "frontier"]) {
    for (const model of [TINY, "openrouter/example/huge-70b-instruct"]) {
      const x = await r.ask({ model, headers: { "x-gc-min-tier": minTier } });
      assert.deepEqual([x.status, x.code], [403, "MODEL_AGAINST_PREFERENCES"], `${model} ${minTier}`);
      assert.match(x.json.error.message, /not in the router's catalogue, so it is not known whether it reaches the minimum level/);
    }
  }
  assert.deepEqual(r.asked, []);
  // "fast" means any level; without a minimum level nothing changes; a model of the catalogue has its level.
  for (const [model, headers] of [[TINY, { "x-gc-min-tier": "fast" }], [TINY, {}], ["openrouter/openai/gpt-4.1-mini", { "x-gc-min-tier": "standard" }], [PAID, { "x-gc-min-tier": "frontier" }]]) {
    assert.equal((await r.ask({ model, headers })).by, model);
  }
});

// ---------------------------------------------------------------- the stored policy and the command

test("a policy is removed under the same name in any case, as it is found and changed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pref-remove-"));
  const store = new ProjectPolicyStore(path.join(dir, "p.json"));
  store.setPolicy("Shop", { mode: "free-only" });
  store.setPolicy("shop", { requireNoDataTraining: true });
  assert.equal(store.removePolicy("other"), false);
  assert.equal(store.removePolicy(" shop "), true);
  assert.deepEqual([store.listAll(), store.getPolicy("Shop").isDefault], [[], true]);
  assert.equal(store.removePolicy("shop"), false);
  // Two entries from an older version: the exact name goes first.
  const project = (name) => ({ project: name, mode: "free-only" });
  fs.writeFileSync(path.join(dir, "p.json"), JSON.stringify({ schema: 1, projects: { Shop: project("Shop"), shop: project("shop") } }));
  assert.equal(store.removePolicy("shop"), true);
  assert.deepEqual(store.listAll().map((p) => p.project), ["Shop"]);
  assert.equal(store.removePolicy("constructor"), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a policy change touches only what it names, in any case of the project's name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pref-store-"));
  const store = new ProjectPolicyStore(path.join(dir, "p.json"));
  store.setPolicy("My-Shop", { mode: "free-only", requireNoDataTraining: true });
  assert.ok(!("preferences" in store.getPolicy("My-Shop")));
  store.setPolicy("my-shop", { preferences: { prefer: `${ULTRA},${KIMI}`, avoid: [INKLING] } });
  assert.equal(store.listAll().length, 1, "no second entry that would hide the privacy rule");
  const p = store.setPolicy("My-Shop", { preferences: { minTier: "standard" } });
  assert.deepEqual([p.mode, p.requireNoDataTraining], ["free-only", true]);
  assert.deepEqual(p.preferences, { prefer: [ULTRA, KIMI], avoid: [INKLING], minTier: "standard", strict: false });
  const before = fs.readFileSync(path.join(dir, "p.json"), "utf8");
  for (const bad of [{ prefer: ["nvidia/typo"] }, { avoid: ["typo"] }, { prefer: [INKLING] }, { prefer: [LIGHTNING] }, { minTier: "big" }, { strict: "yes" }, { preferr: [] }, { prefer: [5] }, { prefer: [], strict: true }, [], "x", null]) {
    assert.throws(() => store.setPolicy("My-Shop", { preferences: bad }), { code: "PREFERENCE_INVALID" }, JSON.stringify(bad));
  }
  assert.equal(fs.readFileSync(path.join(dir, "p.json"), "utf8"), before);
  assert.ok(!("preferences" in store.setPolicy("My-Shop", { preferences: { prefer: [], avoid: [], minTier: null } })));
  assert.deepEqual(storedPreferences({ prefer: "x", avoid: [1, "a/b"], minTier: "big", strict: 1 }), { prefer: [], avoid: ["a/b"], minTier: null, strict: false });
  fs.rmSync(dir, { recursive: true });
});

test("gc freerouter project-policy sets preferences with one command and keeps the rest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pref-cli-"));
  const cli = path.join(import.meta.dirname, "../src/cli.mjs");
  const env = { PATH: process.env.PATH, HOME: dir, GC_FREEROUTER_POLICIES_FILE: path.join(dir, "p.json") };
  const run = (...args) => execFileSync(process.execPath, [cli, "project-policy", ...args], { env, encoding: "utf8" });
  run("set", "shop", "--mode", "free-only", "--no-train");
  const out = run("set", "shop", "--prefer", `${ULTRA},${KIMI}`, `--avoid=${INKLING}`, "--min-tier", "standard", "--strict");
  assert.match(out, /mode=free-only, requireNoDataTraining=true/);
  assert.match(out, /try first: +nvidia\/nvidia\/nemotron-3-ultra/);
  assert.match(run("list"), /stop \(strict\)/);
  const saved = () => JSON.parse(run("list", "--json")).policies[0];
  for (const args of [["--prefer"], ["--prefer", "--strict"], ["--prefer", GEMINI], ["--avoid", "typo"], ["--min-tier", "big"], ["--perfer", ULTRA], ["--strict", "--fallback"], ["--prefer", "none"]]) {
    const r = spawnSync(process.execPath, [cli, "project-policy", "set", "shop", ...args], { env, encoding: "utf8" });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /^error: .*Nothing was changed\.\n$/, args.join(" "));
  }
  assert.deepEqual(saved().preferences, { prefer: [ULTRA, KIMI], avoid: [INKLING], minTier: "standard", strict: true });
  run("set", "shop", "--prefer", "none", "--fallback", "--allow-train");
  assert.deepEqual([saved().preferences.prefer, saved().preferences.strict, saved().requireNoDataTraining], [[], false, false]);
  fs.rmSync(dir, { recursive: true });
});

test("the policies address takes preferences and answers a bad one with 400 or 403", async (t) => {
  const r = await router(t);
  const post = async (body) => { const x = await fetch(`${r.base}/v1/policies`, { method: "POST", headers: LOCAL, body: JSON.stringify(body) }); return [x.status, await x.json()]; };
  const [ok, saved] = await post({ project: "shop", mode: "free-only", requireNoDataTraining: true, preferences: { prefer: [ULTRA] } });
  assert.equal(ok, 200);
  assert.deepEqual(saved.policy.preferences.prefer, [ULTRA]);
  const [bad, err] = await post({ project: "shop", preferences: { prefer: ["x/y"] } });
  assert.deepEqual([bad, err.error.code], [400, "PREFERENCE_INVALID"]);
  assert.equal((await post({ project: "shop", preferences: { prefer: [GEMINI] } }))[0], 403);
  assert.equal(r.policyStore.getPolicy("shop").requireNoDataTraining, true);
});

// ---------------------------------------------------------------- words, page

test("the reason is told in plain words", () => {
  for (const [step, cooldown, words] of [
    ["skipped(cooldown-9s)", "http-429", "was out of allowance"], ["skipped(cooldown-9s)", "http-502", "was resting after an error"], ["skipped(cooldown-9s)", "", "was resting after an error"],
    ["skipped(neuron-watermark-1/2)", "", "was out of allowance"], ["skipped(no-key)", "", "has no key on this machine"], ["skipped(concurrency-cap-1)", "", "was busy with other requests"],
    ["http-429(cooldown-60s)", "", "was out of allowance"], ["http-400-compat-failover", "", "turned the request down"], ["skipped(preference-avoid)", "", "must not be used"],
  ]) assert.equal(whyNot(step, cooldown), words, step);
  const prefs = { prefer: ["openrouter/z-ai/glm-5.3:free", ULTRA], avoid: [], minTier: null, strict: false };
  const d = describePreference({ prefs, requestedModel: "auto", servedBy: ULTRA, failoverTrail: ["openrouter/z-ai/glm-5.3:free:http-429(cooldown-60s)"], skipWhy: new Map() });
  assert.equal(d.why, "Asked for glm-5.3:free, served by nemotron-3-ultra-550b-a55b, because glm-5.3:free was out of allowance.");
  const rules = describePreference({ prefs: { prefer: [], avoid: [GROQ], minTier: "standard", strict: false }, requestedModel: "gc-free-private", servedBy: ULTRA, failoverTrail: [], skipWhy: new Map() });
  assert.equal(rules.why, "Asked for gc-free-private (never gpt-oss-120b, no small models), served by nemotron-3-ultra-550b-a55b.");
});

test("the Traffic page gets the sentence only when another model answered", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-pref-audit-"));
  const store = new AuditStore(path.join(dir, "a.jsonl"));
  const add = (servedBy) => store.append({ status: "ok", providerId: "nvidia", modelId: split(servedBy)[1], preference: { askedFor: ULTRA, servedBy, why: `because ${servedBy}`, missed: [] } });
  const now = Date.now();
  const { latest } = summarizeWindow([add(ULTRA), add(KIMI)], { id: "1h", label: "", sinceMs: now - 1000, coverage: {} });
  assert.deepEqual(latest.map((r) => r.preference), [`because ${KIMI}`, null]);
  fs.rmSync(dir, { recursive: true });
});

test("the policy form shows an existing rule before it can replace it, and sends the lists", async () => {
  const fields = new Map();
  const listeners = {};
  const getElementById = (id) => {
    if (!fields.has(id)) fields.set(id, { value: "", checked: false, dataset: {}, innerHTML: "", textContent: "", focus() {}, addEventListener() {} });
    return fields.get(id);
  };
  const rule = { project: "Shop", mode: "free-only", requireNoDataTraining: true, preferredSubscription: "agy", updatedAt: "1", preferences: { prefer: [ULTRA], avoid: [], minTier: "standard", strict: false } };
  const posted = [];
  const fetch = async (url, init) => {
    if (init?.method === "POST") posted.push(JSON.parse(init.body));
    const body = init ? { policy: { ...rule, updatedAt: "2" } } : url === "/v1/models" ? { data: [{ id: KIMI, meta: { privacyTier: "private-safe" } }, { id: "auto", meta: { virtual: true } }] } : { policies: [rule], projectPolicies: [rule] };
    return { ok: true, status: 200, json: async () => body };
  };
  const document = { getElementById, addEventListener: (type, fn) => (listeners[type] = fn), querySelector: () => null };
  vm.runInNewContext(fs.readFileSync(new URL("../public/more.js", import.meta.url), "utf8"), { document, fetch, URLSearchParams, location: { search: "" }, setInterval() {}, setTimeout, console });
  const press = async (selector, dataset = {}) => { listeners.click({ target: { closest: (s) => (s === selector ? { dataset } : null) } }); await new Promise((r) => setTimeout(r, 5)); };
  listeners["fr:page"]({ detail: { tool: "policy" } });
  await new Promise((r) => setTimeout(r, 5));
  assert.match(fields.get("policies-output").innerHTML, /Tries first: <code class="gc-code">nvidia\/nvidia\/nemotron-3-ultra[^<]*<\/code>\. Then the best other model\..*No small models\./);
  assert.ok(fields.get("pol-model").innerHTML.includes(KIMI) && !fields.get("pol-model").innerHTML.includes('"auto"'));
  getElementById("pol-project").value = "shop";
  await press("#pol-save-btn");
  assert.deepEqual(posted, [], "a rule the form did not show is not replaced");
  assert.match(fields.get("pol-result").textContent, /^Nothing was saved: Shop already has a rule\./);
  assert.equal(fields.get("pol-notrain").checked, true);
  getElementById("pol-model").value = KIMI;
  await press("[data-add-model]", { addModel: "pol-prefer" });
  await press("#pol-save-btn");
  assert.deepEqual(posted, [{ project: "Shop", mode: "free-only", preferredSubscription: "agy", requireNoDataTraining: true, preferences: { prefer: [ULTRA, KIMI], avoid: [], minTier: "standard", strict: false } }]);
});

// ---------------------------------------------------------------- recommend

const everythingReady = { providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, configured: true, cooldownRemainingSec: 0, models: p.models.map((m) => ({ id: m.id, cooldownSec: 0 })) })) };

test("recommend never names a model that cannot take the prompt", () => {
  const rec = (over) => recommendModels({ role: "polecat", statusPayload: everythingReady, requireNoDataTraining: true, ...over });
  const all = (r) => [r.recommendedChoice, r.comparison.bestFreeReadyNow, r.comparison.bestFreeOverall, r.comparison.bestPaidApi, ...r.rankings.freeTop5, ...r.rankings.paidApi].filter(Boolean).map((c) => c.id);
  const builder = rec();
  assert.equal(builder.promptTokens, 33000);
  assert.ok(all(builder).every((id) => !id.startsWith("groq/")), all(builder).join());
  assert.ok(builder.tooSmall.some((m) => m.id === GROQ && m.promptLimit === GROQ_MAX_PROMPT_TOKENS));
  for (const small of ["cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast", "cloudflare/@cf/qwen/qwen2.5-coder-32b-instruct", "nvidia/qwen/qwen2.5-coder-32b-instruct"]) assert.ok(builder.tooSmall.some((m) => m.id === small), small);
  assert.match(builder.rationale, /checked for requests of about 33,000 tokens, usual for polecat; \d+ models are too small/);
  // A stated size decides instead of the usual one.
  assert.ok(rec({ promptTokens: 5000 }).tooSmall.length < builder.tooSmall.length);
  assert.ok(all(rec({ promptTokens: 5000 })).includes(GROQ));
  assert.ok(all(rec({ promptTokens: 150000 })).every((id) => id !== "openrouter/deepseek/deepseek-chat"));
  for (const role of Object.keys(TYPICAL_PROMPT_TOKENS)) {
    for (const id of all(rec({ role })).filter((x) => PROVIDERS[split(x)[0]] && !x.startsWith("openrouter/"))) {
      const [providerId, modelId] = split(id);
      assert.ok(takesPrompt({ ...PROVIDERS[providerId].models.find((m) => m.id === modelId), providerId }, TYPICAL_PROMPT_TOKENS[role]), `${role}: ${id}`);
    }
  }
  const none = rec({ promptTokens: 9_000_000, projectPolicy: { mode: "free-only" } });
  assert.equal(none.recommendedChoice, null);
  assert.match(none.rationale, /^Nothing to recommend for polecat: .* takes requests of about 9,000,000 tokens/);
  assert.deepEqual([none.formulaMetadata, none.beadStampCommand], [null, null]);
});

test("recommend keeps to a project's Avoid list and minimum level", () => {
  const best = recommendModels({ role: "polecat", statusPayload: everythingReady }).comparison.bestFreeReadyNow.id;
  const r = recommendModels({ role: "polecat", statusPayload: everythingReady, projectPolicy: { mode: "free-only", preferences: { avoid: [best], minTier: "frontier" } } });
  assert.ok(r.rankings.freeTop5.length > 0);
  assert.ok(r.rankings.freeTop5.every((c) => c.id !== best && c.tierClass === "frontier"));
});

test("GET /v1/recommend takes promptTokens and refuses nonsense", async (t) => {
  const r = await router(t);
  const get = async (q) => { const x = await fetch(`${r.base}/v1/recommend?role=polecat&${q}`); return [x.status, await x.json()]; };
  assert.equal((await get("promptTokens=5000"))[1].promptTokens, 5000);
  assert.equal((await get(""))[1].promptTokensFrom, "typical-for-role");
  for (const q of ["promptTokens=many", "promptTokens=0", "promptTokens=1.5"]) assert.equal((await get(q))[0], 400, q);
});

test("no test here left this machine or reached the router in use", () => {
  assert.deepEqual(outsideCalls, []);
  assert.deepEqual(liveRouterCalls(), []);
});
