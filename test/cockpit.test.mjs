// The cockpit's numbers (src/insights.mjs), the crew roles, and the model choice per role.
import { liveRouterCalls } from "./no-live-router.mjs"; // first: no test may reach the router on port 4010
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AuditStore } from "../src/audit.mjs";
import { isInGeneralRing, listAllAllowlistedModels } from "../src/catalog.mjs";
import { CREW, roleOfAgent } from "../src/crew.mjs";
import {
  AuditWindowReader,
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
import { QuotaLedger } from "../src/ledger.mjs";
import { compareScores, jobScore, mergeScores } from "../src/model-scores.mjs";
import { RoleChoiceStore, applyRoleChoice } from "../src/role-choices.mjs";
import { createRouterServer } from "../src/server.mjs";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const catalogue = listAllAllowlistedModels();
const LIGHTNING = catalogue.find((m) => m.providerId === "nvidia" && /lightning/.test(m.id)).compositeId;
const INKLING = catalogue.find((m) => m.providerId === "nvidia" && /inkling-2-mini/.test(m.id)).compositeId;
const GROQ = catalogue.find((m) => m.providerId === "groq" && isInGeneralRing("groq", m.id));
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
    ["openrouter/z-ai/glm-5.3:free:skipped(charged-money)", "openrouter", "z-ai/glm-5.3:free", "skipped", "charged"],
    ["kilo/kilo/auto:free:skipped(file-may-cost-money)", "kilo", "kilo/auto:free", "skipped", "file-cost"],
    ["nvidia/a/b:skipped(something-new)", "nvidia", "a/b", "skipped", "other"],
    ["groq/m:http-429(cooldown-60s)", "groq", "m", "tried", "limited"],
    ['cloudflare/@cf/x:http-403(code=5018 kind=model-not-available "a: b")', "cloudflare", "@cf/x", "tried", "refused"],
    ["nvidia/a/b:http-503", "nvidia", "a/b", "tried", "provider-error"],
    ["nvidia/a/b:network-error", "nvidia", "a/b", "tried", "provider-error"],
    ["nvidia/a/b:client-disconnected", "nvidia", "a/b", "tried", "client-left"],
    ["nvidia/a/b:network-fallback-direct", "nvidia", "a/b", "note", "gateway"],
    ["nvidia/a/b:http-400-out-of-service", "nvidia", "a/b", "tried", "out-of-service"],
    ["nvidia/a/b:http-400-retry-without-usage-option", "nvidia", "a/b", "note", "asked-again"],
    ["nvidia/other-models:postponed(2-timeouts)", "nvidia", "other-models", "note", "postponed"],
    ["openrouter/z-ai/glm-5.3:free:body-cut(UND_ERR_SOCKET)", "openrouter", "z-ai/glm-5.3:free", "tried", "provider-error"],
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
  assert.deepEqual(s.refusals.cloudflare.map((r) => [r.modelId, r.status, r.why]), [["@cf/x", 403, null]]);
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
  // scan() returns nothing older than it was asked for: its oldest record is not where the log starts.
  const day = NOW - 86400e3;
  assert.deepEqual(windowCoverage({ ...scanned, oldestMs: NOW - 60e3, sinceMs: day }), { complete: true, reason: null, countedFrom: null });
  assert.equal(windowCoverage({ ...scanned, oldestMs: NOW - 60e3, wholeLog: false, sinceMs: day }).reason, "older-records-moved");
});

test("cockpit: the week is marked as adding nothing only when it holds the day's requests and no others", () => {
  assert.equal(build({ records: [record()] }).weekAddsNothing, true);
  assert.equal(build({ records: [record({ atMs: NOW - 2 * 86400e3 }), record()] }).weekAddsNothing, false);
});

// ---------------------------------------------------------------- readings that keep what they counted (gfr-ly5)

function logDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-cockpit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "audit.jsonl");
}
// The same numbers in every run.
function randomFrom(seed) {
  let s = seed;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  return { chance: (p) => rnd() < p, int: (n) => Math.floor(rnd() * n), pick: (list) => list[Math.floor(rnd() * list.length)] };
}
const STEPS = [
  "groq/a:skipped(no-key)", "groq/b:skipped(cooldown-9s)", "google/c:skipped(training-provider)", "groq/a:skipped(retired-upstream)", "nvidia/d:http-429(cooldown-60s)",
  "groq/a:http-403 kind=permission", "google/c:http-402 kind=payment-required", "nvidia/d:http-403 kind=quota", "nvidia/d:network-error", "cloudflare/cf-gateway:network-fallback-direct",
];
function randomRecord({ chance, int, pick }, atMs) {
  return record({
    atMs, model: pick([LIGHTNING, INKLING, GROQ.compositeId, CF.compositeId]), agent: pick(["gastown.boot", "gastown.mayor", "x/gastown.witness", "x/gastown.nux", "direct-client"]),
    status: pick(["ok", "ok", "ok", "exhausted", "blocked", "cancelled", "error"]), latencyMs: 100 * int(9), tokensIn: 1000 * int(9), tokensOut: 10 * int(3), costUsd: chance(0.1) ? int(1e6) / 1e6 : 0,
    failoverTrail: Array.from({ length: int(6) }, () => pick(STEPS)), droppedFields: chance(0.2) ? [pick(["store", "messages[3].x", "messages[5].x"]), "messages[3].x"] : [],
  });
}
const payloadOf = (audit, nowMs, st = status(), choices = {}) =>
  JSON.stringify(buildCockpitPayload({ status: st, ledgerProviders: {}, audit, choices, scores: {}, isRetired: () => false, nowMs }));

test("cockpit: on random logs, a reading that kept its sums equals a full one, whatever happens to the file", async (t) => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const random = randomFrom(seed);
    const { chance, int, pick } = random;
    const file = logDir(t);
    const store = new AuditStore(file);
    const reader = new AuditWindowReader(store);
    let now = NOW;
    let rest = ""; // of a line that is half written
    const write = (text) => {
      fs.appendFileSync(file, rest + text);
      rest = "";
    };
    const add = (n) => {
      let text = "";
      for (let i = 0; i < n; i += 1) {
        now += int(120e3);
        const at = chance(0.05) ? now - int(9 * 86400e3) : chance(0.01) ? 1000 : now;
        text += `${chance(0.03) ? pick(["{cut", "null", "[1]", ""]) : JSON.stringify(randomRecord(random, at))}\n`;
      }
      write(text);
    };
    const events = {
      one: () => add(1), some: () => add(int(40)), many: () => add(150 + int(300)), nothing: () => {}, "next day": () => (now += 86400e3), "next week": () => (now += 7 * 86400e3),
      "half a line": () => {
        const line = `${JSON.stringify(randomRecord(random, now))}\n`;
        const half = 1 + int(line.length - 2);
        write(line.slice(0, half));
        rest = line.slice(half);
      },
      rotated: () => {
        fs.renameSync(file, `${file}.1`);
        if (rest) fs.appendFileSync(`${file}.1`, rest);
        rest = "";
        add(1 + int(3));
      },
      shortened: () => { write(""); fs.truncateSync(file, int(fs.statSync(file).size)); add(1); },
      "another file": () => { fs.writeFileSync(`${file}.new`, ""); fs.renameSync(`${file}.new`, file); rest = ""; add(int(300)); },
      "written anew": () => { fs.writeFileSync(file, ""); rest = ""; add(int(300)); },
      gone: () => { fs.rmSync(file); rest = ""; add(1); },
    };
    add(int(600));
    const steps = [];
    for (let k = 0; k < 14; k += 1) {
      const event = pick(Object.keys(events));
      steps.push(event);
      events[event]();
      // Something else may happen between any two steps of the preparation, and another reader may read.
      if (chance(0.5)) {
        let left = 3;
        const between = async () => {
          if (left-- <= 0) return;
          const other = pick(["one", "some", "rotated", "shortened", "written anew", "gone"]);
          steps.push(`meanwhile ${other}`);
          events[other]();
          if (chance(0.5)) store.query({ limit: 5 });
        };
        await store.readAhead({ sinceMs: now - 7 * 86400e3, steps: { isOver: () => chance(0.02), next: between } });
      }
      if (chance(0.5)) await Promise.all([reader.prepare(now), reader.prepare(now)]);
      const st = status({ nvidia: { requestsToday: k } });
      const choices = chance(0.5) ? { boot: { model: LIGHTNING, setAt: new Date(now - int(3 * 86400e3)).toISOString() }, mayor: { model: INKLING, setAt: "" } } : {};
      const full = readAuditWindow(new AuditStore(file), now);
      assert.equal(payloadOf(reader.read(now), now, st, choices), payloadOf(full, now, st, choices), `seed ${seed}: ${steps.join(", ")}`);
    }
  }
});

test("cockpit: a window starts with the record at its very start, and records come in the order of their time", (t) => {
  const file = logDir(t);
  const since = NOW - 7 * 86400e3;
  const times = [since - 2, since - 1, since, NOW - 5, NOW - 9, since + 1];
  fs.writeFileSync(file, times.map((atMs) => `${JSON.stringify(record({ atMs }))}\n`).join(""));
  const audit = readAuditWindow(new AuditStore(file), NOW);
  assert.deepEqual(audit.records.map((r) => r.atMs), [since, since + 1, NOW - 9, NOW - 5]);
  const whole = { auditFilePath: file, readAll: () => times.map((atMs) => record({ atMs })) };
  assert.deepEqual(readAuditWindow(whole, NOW).records.map((r) => r.atMs), [since, since + 1, NOW - 9, NOW - 5]);
});

test("cockpit: a line that was half written when the log was rotated is read once, whole", (t) => {
  const file = logDir(t);
  const [a, b] = [NOW - 3, NOW - 2].map((atMs) => `${JSON.stringify(record({ atMs }))}\n`);
  fs.writeFileSync(file, a + b.slice(0, 40));
  const store = new AuditStore(file);
  assert.deepEqual([store.scan().records.length, store.scan().coverage.skippedLines], [1, 1]);
  fs.renameSync(file, `${file}.1`);
  fs.appendFileSync(`${file}.1`, b.slice(40));
  store.append(record({ atMs: NOW }));
  const { records, coverage } = store.scan();
  assert.deepEqual([records.map((r) => r.atMs), coverage.skippedLines], [[NOW - 3, NOW - 2, NOW], 0]);
});

test("cockpit: the page's request waits for the short steps before it reads", async (t) => {
  const store = new AuditStore(logDir(t));
  const order = [];
  store.readAhead = async () => {
    order.push("steps");
    await new Promise((r) => setTimeout(r, 20));
    order.push("steps done");
  };
  const scan = store.scan.bind(store);
  store.scan = (o) => { order.push("read"); return scan(o); };
  const { server } = createRouterServer({ envFilePath: `${store.auditFilePath}.env`, ledgerFilePath: path.join(path.dirname(store.auditFilePath), "ledger.json"), accountsCache: null, auditStore: store });
  const port = await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/cockpit`)).status, 200);
  assert.deepEqual(order.slice(0, 3), ["steps", "steps done", "read"]);
});

test("cockpit: sums made of blocks are the sums of all records", () => {
  const random = randomFrom(7);
  const records = Array.from({ length: 1000 }, (_, i) => randomRecord(random, NOW - 1000 + i));
  // Counted here in the plainest way, over all records at once.
  const counts = {};
  const perAnswer = [];
  let refusals = [];
  for (const r of records) {
    const skipped = r.failoverTrail.filter((s) => /skipped/.test(s));
    for (const s of skipped) counts[classifyStep(parseTrailStep(s).reason).group] = (counts[classifyStep(parseTrailStep(s).reason).group] || 0) + 1;
    refusals.push(...r.failoverTrail.filter((s) => s === "google/c:http-402 kind=payment-required").map(() => r.atMs));
    if (r.status === "ok") perAnswer.push(skipped.length);
  }
  const g = groupSkips(records);
  assert.deepEqual(Object.fromEntries(g.groups.map((x) => [x.id, x.count])), counts);
  assert.equal(g.total, Object.values(counts).reduce((a, b) => a + b));
  assert.equal(g.medianPerAnswer, perAnswer.sort((a, b) => a - b)[perAnswer.length >> 1]);
  assert.deepEqual(g.refusals.google.map((r) => r.atMs), refusals, "google never answered: all its refusals stand");
  // An answer settles the refusals of its provider in the blocks before it, not those of others.
  const answer = record({ atMs: NOW, model: "google/c" });
  assert.deepEqual(Object.keys(groupSkips([...records, answer]).refusals), Object.keys(g.refusals).filter((id) => id !== "google"));

  const w = summarizeWindow(records, { id: "x", label: "x", sinceMs: 0, coverage: {} });
  const ok = records.filter((r) => r.status === "ok");
  for (const m of w.byModel) assert.equal(m.requests, ok.filter((r) => r.modelId === m.modelId).length, m.modelId);
  assert.equal(w.byProvider.reduce((n, p) => n + p.requests, 0), ok.length);
  for (const [id, agent] of [["boot", "gastown.boot"], ["watchers", "x/gastown.witness"]]) {
    const role = w.roles.find((r) => r.id === id);
    assert.deepEqual([role.requests, role.answered], [records.filter((r) => r.agent === agent).length, ok.filter((r) => r.agent === agent).length]);
    assert.deepEqual(role.tokensIn, ok.filter((r) => r.agent === agent && r.tokensIn > 0).map((r) => r.tokensIn));
  }
  const left = records.filter((r) => r.droppedFields.length > 0);
  assert.equal(w.leftOut.requests, left.length);
  assert.deepEqual(w.leftOut.fields[0], { name: "messages[].x", count: left.length }, "one field, once per request");
});

test("cockpit: after one new request only that one is read and counted, also when the log is rotated", async (t) => {
  const file = logDir(t);
  const line = (atMs) => `${JSON.stringify(record({ atMs }))}\n`;
  fs.writeFileSync(file, Array.from({ length: 5000 }, (_, i) => line(NOW - 6 * 86400e3 + i * 100e3)).join(""));
  const reader = new AuditWindowReader(new AuditStore(file));
  let bytes = 0;
  let parsed = 0;
  const { readSync } = fs;
  const { parse } = JSON;
  t.after(() => Object.assign(JSON, { parse }) && (fs.readSync = readSync));
  fs.readSync = (...args) => { const n = readSync(...args); bytes += n; return n; };
  JSON.parse = (...args) => { parsed += 1; return parse(...args); };
  const reading = async () => {
    bytes = 0;
    parsed = 0;
    await reader.prepare(NOW);
    return reader.read(NOW).records;
  };
  assert.equal((await reading()).length, 5000);
  assert.equal(parsed, 5000);
  for (const rotate of [false, true]) {
    if (rotate) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line(NOW));
    assert.equal((await reading()).length, rotate ? 5002 : 5001);
    assert.deepEqual([parsed, bytes <= line(NOW).length + 256], [1, true], `rotated: ${rotate}, ${bytes} bytes`);
  }

  // How often a record's trail is looked at says how often it is counted. The page's lists show some of the last ones again.
  let looks = 0;
  const counted = (atMs) => Object.defineProperty(record({ atMs }), "failoverTrail", { get: () => { looks += 1; return []; } });
  const records = Array.from({ length: 5000 }, (_, i) => counted(NOW - 6 * 86400e3 + i * 100e3));
  const read = (nowMs = NOW) => {
    looks = 0;
    payloadOf({ records: [...records], oldestMs: 0, wholeLog: true }, nowMs);
    return looks;
  };
  assert.ok(read() >= 5000);
  records.push(counted(NOW - 1));
  const again = read();
  assert.ok(again < 500, `${again} looks for one more record`);
  // Time goes on: each window starts later, somewhere inside a block.
  const later = read(NOW + 1.5 * 86400e3);
  assert.ok(later < 700, `${later} looks a day later`);
});

test("cockpit: a long first reading lets other requests in between, and two readers share it", async (t) => {
  const file = logDir(t);
  const random = randomFrom(3);
  const lines = Array.from({ length: 4000 }, (_, i) => `${JSON.stringify({ ...randomRecord(random, NOW - 4000 + i), rationale: "x".repeat(600) })}\n`);
  fs.writeFileSync(file, lines.join(""));
  const store = new AuditStore(file);
  // Every step is as short as it can be: one for each MB, then one for each line.
  let turns = 0;
  await store.readAhead({ sinceMs: 0, steps: { isOver: () => true, next: async () => { turns += 1; } } });
  assert.equal(turns, Math.ceil(fs.statSync(file).size / 2 ** 20) - 1 + lines.length);
  turns = 0;
  await store.readAhead({ sinceMs: 0, steps: { isOver: () => true, next: async () => { turns += 1; } } });
  assert.equal(turns, 0, "all is kept");

  const reader = new AuditWindowReader(new AuditStore(file));
  let others = 0;
  let done = false;
  const other = () => { others += 1; if (!done) setImmediate(other); };
  setImmediate(other);
  const first = reader.prepare(NOW);
  assert.equal(reader.prepare(NOW), first, "the second reader waits for the same work");
  await first;
  done = true;
  assert.ok(others >= 2, `${others} turns for others`);
  assert.equal(reader.read(NOW).records.length, 4000);
  assert.notEqual(reader.prepare(NOW), first, "the next reading prepares anew");
  // A failure is that reading's alone.
  store.readAhead = () => Promise.reject(new Error("disk"));
  const failing = new AuditWindowReader(store);
  await assert.rejects(failing.prepare(NOW), /disk/);
  delete store.readAhead;
  await failing.prepare(NOW);
  assert.equal(failing.read(NOW).records.length, 4000);
});

// ---------------------------------------------------------------- headroom and opportunities

test("cockpit: free quota left is known only where the provider says so", () => {
  const groq = { id: "groq", configured: true, remainingRequestsHeader: "26" };
  assert.equal(headroomOf(groq, { ledgerState: { remainingRequestsModel: GROQ.id, resetRequestsAtMs: NOW + 1 }, nowMs: NOW }).left, 26);
  assert.equal(headroomOf(groq, { ledgerState: { lastUsedModel: GROQ.id, resetRequestsAtMs: NOW + 1 }, nowMs: NOW }).left, null, "a count without its model");
  assert.equal(headroomOf(groq, { ledgerState: { remainingRequestsModel: GROQ.id, resetRequestsAtMs: NOW - 1 }, nowMs: NOW }).left, null, "an old count after its reset");
  const ledgerState = { remainingRequestsModel: GROQ.id };
  assert.equal(headroomOf({ ...groq, remainingRequestsHeader: null }, { ledgerState, nowMs: NOW }).left, null);
  assert.equal(headroomOf({ ...groq, remainingRequestsHeader: "" }, { ledgerState, nowMs: NOW }).left, null, "an empty header is not 0");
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
  const ledgerProviders = { groq: { lastUsedModel: "another", remainingRequestsModel: GROQ.id, resetRequestsAtMs: NOW + 3600e3 } };
  const o = build({ records, st, ledgerProviders }).opportunities.find((x) => x.id === "room-groq");
  assert.match(o.title, /^Groq has 26 requests on /);
  assert.match(o.text, /^40 requests of 100 from Boot .* covers 26 of them\./);
  assert.deepEqual(o.action, { label: `Compare ${GROQ.id.split("/").pop()} for Boot jobs`, page: "models", role: "boot", model: GROQ.compositeId });
  // Unknown headroom is never turned into an offer.
  assert.equal(build({ records, st: status(), ledgerProviders }).opportunities.some((x) => x.id === "room-groq"), false);
});

test("cockpit: the count of requests left belongs to the model whose answer carried it, also when that was a refusal", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-cockpit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = new QuotaLedger(path.join(dir, "ledger.json"));
  ledger.recordSuccess({ providerId: "groq", modelId: "answered", requestedModel: "x", attempts: 1, failoverTrail: [], tokensIn: 1, tokensOut: 1 });
  ledger.updateRateLimitHeaders("groq", new Headers({ "x-ratelimit-remaining-requests": "5" }), Date.now(), "limited");
  const h = headroomOf({ id: "groq", configured: true, remainingRequestsHeader: ledger.state.providers.groq.remainingRequestsHeader }, { ledgerState: ledger.state.providers.groq });
  assert.deepEqual([h.left, h.model], [5, "limited"]);
});

test("cockpit: held-back providers say how much is left where that is known", () => {
  const st = status({ openrouter: { remainingRequestsHeader: "40" } });
  const ledgerProviders = { openrouter: { remainingRequestsModel: "z-ai/glm-5.3:free", resetRequestsAtMs: NOW + 1000 } };
  const text = build({ records: [record()], st, ledgerProviders }).opportunities.find((o) => o.id === "held-back").text;
  assert.match(text, /OpenRouter has 40 requests left on glm-5\.3:free\./);
  assert.match(text, /How much free quota is left at .*Google.* is not known\./);
  assert.doesNotMatch(text, /left at .*OpenRouter/);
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
  const top = { problemsToSolve: [{ providerId: "cloudflare", compositeId: CF.compositeId, lastAt: new Date(NOW - 5000).toISOString(), status: 403, message: "model offline", hint: "the catalogue offers only models that cannot be used" }] };
  const told = build({ records, st: status({ top }) }).providers.find((p) => p.id === "cloudflare");
  assert.match(told.refusalText, /The provider says: "model offline" The catalogue offers only models that cannot be used\.$/);
  // Nothing on the page itself explains a refusal.
  for (const f of ["public/cockpit.js", "src/dashboard.mjs", "src/insights.mjs"]) {
    const text = fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace('"permission"', ""); // a kind, not a sentence
    assert.ok(!/permission|cannot be used/i.test(text), f);
  }
  assert.equal(refusalText({ refusal: null }), null);
});

test("cockpit: one refused model or one old refusal does not make the whole provider refuse", () => {
  const groups = (records, top) => Object.fromEntries(build({ records, st: status({ top }) }).providers.map((p) => [p.id, p.group]));
  const groq = (status, over = {}) => record({ failoverTrail: [`${GROQ.compositeId}:http-${status}`], ...over });
  const other = catalogue.find((m) => m.providerId === "groq" && m.compositeId !== GROQ.compositeId);
  assert.equal(groups([groq(404)]).groq, "unused", "404 is about one model");
  assert.equal(groups([groq(404), groq(404)]).groq, "unused");
  assert.equal(groups([groq('403(code=1 kind=model-not-available "x")')]).groq, "unused");
  assert.equal(groups([groq(401, { atMs: NOW - 23 * 3600e3 })]).groq, "unused", "one 401 from 23 hours ago");
  assert.equal(groups([groq(401)]).groq, "attention", "a refused key a minute ago");
  assert.equal(groups([groq(401, { atMs: NOW - 9 * 3600e3 }), groq(401, { atMs: NOW - 8 * 3600e3 })]).groq, "attention", "again and again");
  const answer = record({ model: other.compositeId, atMs: NOW - 30_000 });
  assert.equal(groups([groq(401), answer]).groq, "in-use", "it answered after the refusal");
  assert.equal(groups([record({ model: other.compositeId, atMs: NOW - 9e6 }), groq(401)]).groq, "attention", "it answered only before");
  assert.equal(groups([groq('403(code=1 kind=quota "x")')]).groq, "unused", "a used-up quota ends by itself");
  // Every model refused, one by one, is a provider that refuses.
  const all = catalogue.filter((m) => m.providerId === "groq").map((m) => record({ failoverTrail: [`${m.compositeId}:http-404`] }));
  assert.equal(groups(all).groq, "attention");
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

// A provider's card with the given models resting: { id: seconds or the status fields }.
function cardWith(providerId, models, over = {}) {
  const st = status({ [providerId]: { models: Object.entries(models).map(([id, m]) => ({ id, ...(typeof m === "number" ? { cooldownSec: m, cooldown: { reason: "http-429", untilMs: NOW + m * 1000 } } : m) })), ...over } });
  return build({ st }).providers.find((p) => p.id === providerId);
}
const idsOf = (providerId) => catalogue.filter((m) => m.providerId === providerId).map((m) => m.id);

test("cockpit: every resting model has its own wait and reason, out of service first", () => {
  const [a, b, c, d, e] = idsOf("nvidia");
  const card = cardWith("nvidia", {
    [a]: 7200,
    [e]: 60,
    [b]: { cooldownSec: 30, cooldown: { reason: "network-error", untilMs: NOW + 30000 } },
    [c]: { cooldownSec: 590, cooldown: { reason: "http-400-out-of-service", untilMs: NOW + 590000 }, outOfServiceUntilMs: NOW + 590000 },
    [d]: { cooldownSec: 60, cooldown: { reason: "http-403", untilMs: NOW + 60000 }, refusal: { needsAction: true } },
  });
  assert.equal(card.group, "unused", "one resting model does not make the provider wait");
  assert.deepEqual(card.waits, [
    { model: c, sec: 590, why: "taken out of service by the provider", outOfService: true },
    { model: e, sec: 60, why: "over its limit (HTTP 429)", outOfService: false },
    { model: a, sec: 7200, why: "over its limit (HTTP 429)", outOfService: false },
  ], "a refusal does not end by waiting, so it is not a wait; a rest under a minute would hide the long ones");
  const short = card.models.find((m) => m.id === b);
  assert.deepEqual([short.coolingSec, short.coolingWhy], [30, "no connection, or no answer in time"], "the model list still has it");
  assert.equal(cardWith("nvidia", { [c]: { cooldownSec: 20, outOfServiceUntilMs: NOW + 20000 } }).waits.length, 1, "out of service is always said");
  assert.equal(cardWith("nvidia", { [c]: { cooldownSec: 0, outOfServiceUntilMs: NOW } }).models.find((m) => m.id === c).outOfService, false);
  // Without a key nothing waits, and a used-up daily allowance is one wait for all.
  assert.deepEqual(cardWith("nvidia", { [a]: 60 }, { configured: false }).waits, []);
  const capped = cardWith("nvidia", { [a]: 60 }, { quotaExhaustedUntilReset: true });
  assert.deepEqual([capped.waits, capped.group, capped.restReason], [[], "waiting", "the free quota is used up"]);
});

test("cockpit: when all models rest, the reason given is that of the first one back", () => {
  const ids = idsOf("nvidia");
  const all = Object.fromEntries(ids.map((id, i) => [id, { cooldownSec: 100 + i, cooldown: { reason: i ? "http-429" : "http-503", untilMs: NOW + 1e5 } }]));
  const card = cardWith("nvidia", all, { lastCooldownReason: "http-429(retry-86400s)" });
  assert.deepEqual([card.group, card.restSec, card.restReason], ["waiting", 100, "provider error (HTTP 503)"]);
});

test("cockpit: a later time the provider named, and a limit it reported, stay with their model", () => {
  const [a, b] = idsOf("groq");
  const at = (ms) => new Date(NOW + ms).toISOString();
  const said = (ms) => cardWith("groq", { [a]: { cooldownSec: 60, cooldown: { reason: "http-429", untilMs: NOW + 60000, namedResetAtIso: ms && at(ms) } } }).models.find((m) => m.id === a).providerSaysAt;
  assert.deepEqual([said(9e8), said(60000), said(null)], [at(9e8), null, null]);
  const limit = (over, models = {}, more = {}) => cardWith("groq", models, { headerReset: { modelId: b, atMs: NOW + 120000, ...over }, ...more }).limitReset;
  assert.deepEqual(limit({}), { model: b, atMs: NOW + 120000 });
  assert.equal(limit({ atMs: NOW + 7000 }), null, "over before it is read");
  assert.equal(limit({ modelId: null }), null, "nobody knows whose limit it is");
  assert.equal(limit({}, { [b]: 60 }), null, "its own wait is shown already");
  assert.equal(limit({}, {}, { configured: false }), null);
});

// ---------------------------------------------------------------- model scores and roles

const run = (id, at, model, stages, speed) => ({ run_id: id, generated_at: at, models: [{ model, capability: speed ? { speed: { seconds: speed } } : {}, stageResults: stages }] });

test("cockpit: every run of a test counts, and a failed stage is absent, not 0", () => {
  const scores = mergeScores([
    run("b", "2026-12-02", INKLING, { analyse: { status: "ok", score: 90 }, decide: { status: "unavailable", score: null } }, 2),
    run("a", "2026-12-01", INKLING, { analyse: { status: "ok", score: 50 }, decide: { status: "ok", score: 80 } }, 9),
    run("c", "2026-12-03", LIGHTNING, { analyse: { status: "unavailable" } }),
  ]);
  const { analyse, decide } = scores[INKLING].stages;
  assert.deepEqual([analyse.score, analyse.low, analyse.high, analyse.runs], [90, 50, 90, 2]);
  assert.deepEqual([decide.score, decide.low, decide.high, decide.runs], [80, 80, 80, 1]);
  assert.equal(scores[INKLING].speed.seconds, 2);
  assert.deepEqual(jobScore(scores[INKLING], ["analyse", "decide", "build"]), { score: 85, low: 65, high: 85, stages: ["Analyse", "Decide"] });
  assert.equal(jobScore(scores[LIGHTNING], ["analyse"]), null);
  assert.equal(jobScore(undefined, ["analyse"]), null);
  assert.equal(scores[LIGHTNING].unfinished, "unavailable");
});

test("cockpit: scores made before a test's scoring was corrected are provisional and decide nothing", () => {
  const ok = (score) => ({ status: "ok", score });
  const early = run("run-2026-12-21T23-53-19-331Z", "2026-12-22", INKLING, { build: ok(100), test: ok(100), analyse: ok(70) });
  const only = mergeScores([early])[INKLING];
  assert.deepEqual([only.stages.build.provisional, only.stages.analyse.provisional], [true, false]);
  assert.deepEqual(jobScore(only, ["build", "test", "analyse"]).stages, ["Analyse"]);
  const again = mergeScores([early, run("later", "2026-12-23", INKLING, { build: ok(60) })])[INKLING].stages.build;
  assert.deepEqual([again.score, again.runs, again.high, again.provisional], [60, 1, 60, false]);
});

test("cockpit: a stage measured or checked again in the same run is settled once the corrected scoring did it", () => {
  const RUN = "run-2026-12-21T23-53-19-331Z";
  const build = (over) => mergeScores([run(RUN, "2026-12-30T00:00:00Z", INKLING, { build: { status: "ok", score: 80, ...over }, test: { status: "ok", score: 70, recorded_at: "2026-12-22T00:08:08.063Z" } })])[INKLING].stages;
  const old = "2026-12-22T00:07:56.412Z";
  for (const [name, over, provisional] of [
    ["the first measurement", { recorded_at: old }, true],
    ["measured again before the correction", { recorded_at: "2026-12-22T12:32:35Z" }, true],
    ["measured again after it (--resume)", { recorded_at: "2026-12-22T12:32:36Z" }, false],
    ["the saved answer checked again after it (recheck)", { recorded_at: old, checked_at: "2026-12-23T09:00:00Z" }, false],
    ["no date: the run's own date says nothing about the stage", {}, true],
    ["a damaged date", { recorded_at: "soon" }, true],
  ]) {
    assert.equal(build(over).build.provisional, provisional, name);
    assert.equal(build(over).test.provisional, true, `${name}: the other stages stay as they are`);
  }
});

test("cockpit: two models are compared only on tests both took, and one lucky run decides nothing", () => {
  const ok = (score) => ({ status: "ok", score });
  const tests = ["build", "test", "analyse"];
  const s = mergeScores([
    run("a", "1", "a", { test: ok(100) }), run("a", "1", "b", { analyse: ok(99) }),
    run("a", "1", "c", { test: ok(80), analyse: ok(90) }), run("a", "1", "d", { analyse: ok(10) }), run("b", "2", "d", { analyse: ok(100) }),
    run("a", "1", "e", { build: ok(100), test: ok(100), analyse: ok(40) }), run("a", "1", "f", { build: ok(0), test: ok(0), analyse: ok(95) }), run("a", "1", "d2", { analyse: ok(50) }),
  ]);
  assert.equal(compareScores(s.a, s.b, tests), null);
  assert.equal(compareScores(s.a, undefined, tests), null);
  assert.deepEqual(compareScores(s.b, s.c, tests), { stages: ["Analyse"], score: 99, currentScore: 90, better: true });
  assert.equal(compareScores(s.c, s.b, tests).better, false);
  // The candidate's own extra tests count neither for it nor against it.
  assert.deepEqual(compareScores(s.c, s.a, tests), { stages: ["Test"], score: 80, currentScore: 100, better: false });
  assert.deepEqual(compareScores(s.e, s.b, tests), { stages: ["Analyse"], score: 40, currentScore: 99, better: false }, "100 in Build and Test do not help");
  assert.deepEqual(compareScores(s.f, s.d2, tests), { stages: ["Analyse"], score: 95, currentScore: 50, better: true }, "0 in Build and Test do not hurt");
  assert.equal(compareScores(s.d, s.c, tests).better, false, "10 in one run, 100 in another");
});

const google = catalogue.find((m) => m.providerId === "google" && isInGeneralRing("google", m.id)).compositeId;
const graded = (score) => ({ analyse: { status: "ok", score }, decide: { status: "ok", score } });
const bootOf = (o) => build(o).roles.find((r) => r.id === "boot");

test("cockpit: a better option beat the current model, does not train on data and fits the job's requests", () => {
  const scores = mergeScores([run("a", "1", INKLING, graded(95)), run("b", "1", google, graded(99)), run("c", "1", GROQ.compositeId, graded(98)), run("d", "1", LIGHTNING, graded(60))]);
  const records = Array.from({ length: 10 }, () => record({ tokensIn: 50000 }));
  const boot = bootOf({ records, scores });
  assert.equal(boot.current.model, LIGHTNING);
  assert.equal(boot.better, INKLING);
  const text = build({ records, scores }).opportunities.find((o) => o.id === "better-boot").text;
  assert.match(text, /^On the 2 tests for this job that both took \(Analyse and Decide\), inkling-2-mini scored 95 of 100 and .*lightning.*, used now, 60\.$/);
  const mayor = build({ records, scores }).roles.find((r) => r.id === "mayor");
  assert.deepEqual([mayor.current, mayor.better, mayor.requests], [null, null, 0]);
  const chosen = build({ records, scores, choices: { boot: { model: INKLING, setAt: null } } });
  assert.equal(chosen.roles.find((r) => r.id === "boot").current.chosen, true);
  assert.ok(!chosen.opportunities.some((o) => o.id === "better-boot"));
  assert.ok(typeof roleRows === "function" && typeof findOpportunities === "function");
});

test("cockpit: nothing is called better than an untested model, or when it scored lower, rests or is retired", () => {
  const records = [record()];
  assert.equal(bootOf({ records, scores: mergeScores([run("a", "1", INKLING, graded(5))]) }).better, null, "the current model was never tested");
  assert.equal(bootOf({ records, scores: mergeScores([run("a", "1", INKLING, graded(50)), run("b", "1", LIGHTNING, graded(60))]) }).better, null, "lower");
  const scores = mergeScores([run("a", "1", INKLING, graded(95)), run("b", "1", LIGHTNING, graded(60))]);
  assert.equal(bootOf({ records, scores }).better, INKLING);
  const nvidia = (over) => status({ nvidia: { requestsToday: 1, models: [{ id: split(INKLING)[1], cooldownSec: 0, ...over }] } });
  const resting = bootOf({ records, scores, st: nvidia({ cooldownSec: 72000 }) });
  assert.equal(resting.better, null);
  assert.equal(resting.options.find((o) => o.model === INKLING).restSec, 72000);
  assert.ok(!build({ records, scores, st: nvidia({ cooldownSec: 72000 }) }).opportunities.some((o) => o.kind === "better"));
  const refused = bootOf({ records, scores, st: nvidia({ refusal: { needsAction: true } }) });
  assert.ok(!refused.options.some((o) => o.model === INKLING));
  const retired = buildCockpitPayload({ status: status(), ledgerProviders: {}, audit: { records, oldestMs: NOW - 9e8, wholeLog: true }, choices: {}, scores, isRetired: (p, m) => `${p}/${m}` === INKLING, nowMs: NOW }).roles.find((r) => r.id === "boot");
  assert.ok(retired.better === null && !retired.options.some((o) => o.model === INKLING));
});

// ---------------------------------------------------------------- a free model that cost money

const charge = (compositeId, over = {}) => ({ compositeId, providerId: split(compositeId)[0], modelId: split(compositeId)[1], costUsd: 0.02, count: 1, answeredBy: "openai/gpt-5", firstAt: new Date(NOW - 9e6).toISOString(), lastAt: new Date(NOW - 6e6).toISOString(), ...over });
const charged = (ids, over = {}) => status({ ...over, top: { unexpectedCharges: ids.map((id) => charge(id)) } });

test("cockpit: a model stopped because it cost money is never recommended, offered or called free room", () => {
  const records = Array.from({ length: 10 }, () => record());
  const scores = mergeScores([run("a", "1", INKLING, graded(95)), run("b", "1", LIGHTNING, graded(60))]);
  assert.equal(bootOf({ records, scores }).better, INKLING);
  const stopped = build({ records, scores, st: charged([INKLING]) });
  const boot = stopped.roles.find((r) => r.id === "boot");
  assert.equal(boot.better, null);
  assert.ok(stopped.roles.every((r) => !r.options.some((o) => o.model === INKLING)), "not in any job's list either");
  assert.ok(!stopped.opportunities.some((o) => o.action.model === INKLING));
  // The next best takes its place in the data.
  const more = mergeScores([run("a", "1", INKLING, graded(95)), run("b", "1", LIGHTNING, graded(60)), run("c", "1", GROQ.compositeId, graded(80))]);
  assert.equal(bootOf({ records, scores: more, st: charged([INKLING]) }).better, GROQ.compositeId);
  // Room for more free use.
  const over = { groq: { remainingRequestsHeader: "26" } };
  const ledgerProviders = { groq: { remainingRequestsModel: GROQ.id, resetRequestsAtMs: NOW + 3600e3 } };
  const room = (st) => build({ records, st, ledgerProviders }).opportunities.some((o) => o.id === "room-groq");
  assert.deepEqual([room(status(over)), room(charged([GROQ.compositeId], over))], [true, false]);
});

test("cockpit: when the model in use is the stopped one, the sentence does not say it is used now", () => {
  const scores = mergeScores([run("a", "1", INKLING, graded(95)), run("b", "1", LIGHTNING, graded(60))]);
  const text = build({ records: [record()], scores, st: charged([LIGHTNING]) }).opportunities.find((o) => o.id === "better-boot").text;
  assert.match(text, /lightning.*, used until it was stopped, 60\.$/);
});

test("cockpit: a provider says which of its models cost money, and is not Off because its only model is stopped", () => {
  const cardsOf = (st, isRetired = () => false) => {
    const window = summarizeWindow([], { id: "24h", label: "", sinceMs: 0, coverage: {} });
    return Object.fromEntries(providerCards({ status: st, window, catalogue, isRetired, nowMs: NOW }).map((c) => [c.id, c]));
  };
  const [first, ...others] = idsOf("groq");
  const all = idsOf("groq").map((id) => `groq/${id}`);
  const one = cardsOf(charged([all[0]])).groq;
  assert.deepEqual([one.group, one.usableModels], ["unused", others.length]);
  assert.deepEqual(one.stopped, [{ compositeId: all[0], model: first, costUsd: 0.02, count: 1, lastAt: new Date(NOW - 6e6).toISOString(), answeredBy: "openai/gpt-5" }]);
  assert.deepEqual(one.models.filter((m) => m.stopped).map((m) => m.id), [first]);
  assert.equal(cardsOf(charged(all)).groq.group, "stopped");
  assert.equal(cardsOf(charged([all[0]]), (p, m) => p === "groq" && m !== first).groq.group, "stopped", "its only model that is left");
  assert.equal(cardsOf(status(), (p) => p === "groq").groq.group, "off");
  assert.equal(cardsOf(charged([all[0]]), (p) => p === "groq").groq.group, "off", "retired: clearing it would bring nothing back");
  assert.equal(cardsOf(charged(all, { groq: { configured: false } })).groq.group, "needs-key");
  // A resting model that is stopped does not end by waiting, and does not make the provider wait or ready.
  const resting = cardsOf(charged([all[0]], { groq: { models: [{ id: first, cooldownSec: 900 }] } })).groq;
  assert.deepEqual([resting.waits, resting.restSec], [[], 0]);
  // A model that has left the catalogue has still cost money.
  assert.equal(cardsOf(charged(["groq/gone"])).groq.stopped[0].model, "gone");
  assert.deepEqual(cardsOf(status()).groq.stopped, []);
});

test("cockpit: a provider whose other models are all refused refuses, whatever its stopped model does", () => {
  const [first, ...others] = idsOf("groq").map((id) => `groq/${id}`);
  assert.ok(others.length > 0);
  const records = others.map((m) => record({ failoverTrail: [`${m}:http-404`] }));
  const group = (st) => build({ records, st }).providers.find((p) => p.id === "groq").group;
  assert.deepEqual([group(status()), group(charged([first]))], ["unused", "attention"]);
});

test("cockpit: what is left on a stopped model is not offered as free quota", () => {
  const over = { openrouter: { remainingRequestsHeader: "40" } };
  const ledgerProviders = { openrouter: { remainingRequestsModel: "z-ai/glm-5.3:free", resetRequestsAtMs: NOW + 1000 } };
  const text = (st) => build({ records: [record()], st, ledgerProviders }).opportunities.find((o) => o.id === "held-back").text;
  assert.match(text(status(over)), /OpenRouter has 40 requests left/);
  assert.doesNotMatch(text(charged(["openrouter/z-ai/glm-5.3:free"], over)), /OpenRouter has 40/);
});

test("cockpit: only models that a ring uses are offered", () => {
  const out = catalogue.filter((m) => !isInGeneralRing(m.providerId, m.id)).map((m) => m.compositeId);
  assert.ok(out.length > 0);
  assert.ok(bootOf({ records: [record()] }).options.every((o) => !out.includes(o.model)));
});

test("cockpit: a role with a choice says which model really answered since", () => {
  const choices = { boot: { model: GROQ.compositeId, setAt: new Date(NOW - 3600e3).toISOString() } };
  const use = (records) => bootOf({ records, choices }).current.use;
  assert.deepEqual(use([record({ atMs: NOW - 7200e3, model: GROQ.compositeId }), record(), record()]), { answered: 2, byChoice: 0, mostUsed: LIGHTNING });
  assert.deepEqual(use([record({ model: GROQ.compositeId }), record({ agent: "gastown.mayor" })]), { answered: 1, byChoice: 1, mostUsed: GROQ.compositeId });
  assert.equal(bootOf({ records: [record()] }).current.use, null);
});

test("cockpit: the size most requests stay under is the 90th percentile, and what was paid is shown", () => {
  const records = Array.from({ length: 10 }, (_, i) => record({ tokensIn: (i + 1) * 1000, costUsd: 0.01 }));
  assert.equal(bootOf({ records }).tokensInP90, 9000);
  assert.equal(build({ records }).windows["24h"].costUsd, 0.1);
});

// ---------------------------------------------------------------- choosing a model for a role

const LOCAL = { "x-gc-local-admin": "1" }; // what the page and local programs send with a change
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
    const code = await behave(provider, model);
    res.writeHead(code, { "content-type": "application/json", "x-ratelimit-remaining-requests": "7" });
    res.end(JSON.stringify(code === 200 ? { choices: [{ message: { role: "assistant", content: "ok" } }] } : { error: { message: "no" } }));
  });
  const mockPort = await listen(mock);
  const env = { CF_GATEWAY_ENABLED: "0", NVIDIA_API_KEY: "test-key", GEMINI_API_KEY: "test-key", GROQ_API_KEY: "" };
  for (const k of ["CLOUDFLARE_API_TOKEN", "ZAI_API_KEY", "KILO_API_KEY", "OPENCODE_API_KEY", "TOKENROUTER_API_KEY", "BLOCKRUN_API_KEY", "OPENROUTER_API_KEY", "OVHCLOUD_API_KEY"]) env[k] = "";
  for (const id of PROVIDER_IDS) env[`GC_MOCK_${id.toUpperCase()}_BASE_URL`] = `http://127.0.0.1:${mockPort}/${id}`;
  const { server, ledger } = createRouterServer({ envFilePath: path.join(dir, ".env"), ledgerFilePath: path.join(dir, "ledger.json"), accountsCache: null, envOverrides: env });
  const port = await listen(server);
  t.after(async () => {
    for (const s of [server, mock]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    hits, base, ledger,
    choose: (role, model, headers = {}) => fetch(`${base}/v1/role-models`, { method: "POST", headers: { "content-type": "application/json", ...LOCAL, ...headers }, body: JSON.stringify({ role, model }) }),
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
  const del = await (await fetch(`${r.base}/v1/role-models?role=boot`, { method: "DELETE", headers: LOCAL })).json();
  assert.deepEqual([del.before, del.after], [INKLING, null]);
  assert.notEqual((await r.ask("gc-free-patrol", "gastown.boot")).served, INKLING);
});

test("role model: a choice leaves no pin, so nothing holds the role to it afterwards", async (t) => {
  const r = await rig(t);
  await r.choose("boot", LIGHTNING); // first of its provider in the patrol ring: only such a model can be held by a pin
  assert.equal((await r.ask("gc-free-patrol", "gastown.boot")).selection, "role-choice");
  await fetch(`${r.base}/v1/role-models?role=boot`, { method: "DELETE", headers: LOCAL });
  assert.notEqual((await r.ask("gc-free-patrol", "gastown.boot")).selection, "sticky");
  assert.equal((await r.ask("gc-free-patrol", "gastown.boot")).selection, "sticky", "the usual order does pin");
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

test("role model: a chosen model that cost money is not asked again until it is cleared", async (t) => {
  const r = await rig(t);
  await r.choose("boot", INKLING);
  r.ledger.recordUnexpectedCharge(...split(INKLING), { costUsd: 0.02 });
  const a = await r.ask("gc-free-patrol", "gastown.boot");
  assert.equal(a.status, 200);
  assert.ok(!r.hits.includes(INKLING), r.hits.join());
  assert.notEqual(a.selection, "role-choice");
  // The real status reaches the page: the choice stays, the model is marked and no job is offered it.
  const d = await (await fetch(`${r.base}/v1/cockpit`)).json();
  assert.deepEqual(d.providers.flatMap((p) => p.stopped).map((s) => [s.compositeId, s.costUsd]), [[INKLING, 0.02]]);
  assert.equal(d.windows["24h"].skips.groups.find((g) => g.id === "charged").count, 1);
  assert.equal(d.roles.find((x) => x.id === "boot").current.model, INKLING);
  assert.ok(d.roles.every((x) => !x.options.some((o) => o.model === INKLING)));
  const [providerId, modelId] = split(INKLING);
  r.ledger.clearRefusals({ providerId, modelId });
  assert.equal((await r.ask("gc-free-patrol", "gastown.boot")).served, INKLING);
});

test("role model: a choice never sends private work to a provider that may train on it", async (t) => {
  const r = await rig(t);
  await r.choose("boot", google);
  const a = await r.ask("gc-free-private", "gastown.boot");
  assert.equal(a.status, 200);
  assert.ok(r.hits.every((h) => !h.startsWith("google/")), r.hits.join());
  const policy = await fetch(`${r.base}/v1/policies`, { method: "POST", headers: { "content-type": "application/json", ...LOCAL }, body: JSON.stringify({ project: "locked", mode: "free-only", requireNoDataTraining: true }) });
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

test("role model: the choice itself checks quality, context size, privacy and the router's own reasons", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-role-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RoleChoiceStore(path.join(dir, "role-models.json"));
  const fast = catalogue.find((m) => m.providerId === "nvidia" && m.tierClass === "fast" && isInGeneralRing("nvidia", m.id));
  const apply = (over) => applyRoleChoice({ store, agent: "gastown.boot", job: "", candidateList: [], effectivePrivacy: "oss", tolerance: "moderate", precheck: () => null, fitsContext: () => true, ...over });
  assert.equal(apply(), null, "no choice yet");
  store.set("boot", fast.compositeId, NOW);
  assert.equal(apply().skip, null);
  assert.equal(`${apply().ordered[0].provider.id}/${apply().ordered[0].model.id}`, fast.compositeId);
  assert.match(apply({ tolerance: "strict" }).skip, /^skipped\(downtier-fast-below-strict\)$/);
  assert.equal(apply({ fitsContext: () => false }).skip, "skipped(over-context-limit)");
  assert.equal(apply({ precheck: () => "skipped(cooldown-5s)" }).skip, "skipped(cooldown-5s)");
  store.set("boot", google, NOW);
  assert.equal(apply({ effectivePrivacy: "private" }).skip, "skipped(training-provider)");
  assert.equal(apply({ agent: "gastown.mayor" }), null);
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

test("role model: only this machine, under a loopback name, may change it", async (t) => {
  // Through the real endpoint: fetch() sets Host itself, so this goes over http.request.
  const r = await rig(t);
  const { port } = new URL(r.base);
  const send = (method, url, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end(method === "POST" ? JSON.stringify({ role: "boot", model: INKLING }) : undefined);
  });
  const own = `localhost:${port}`;
  const refused = {
    "no local header": { host: own, origin: `http://${own}` },
    "DNS rebinding": { ...LOCAL, host: `evil.example:${port}`, origin: `http://evil.example:${port}` },
    "another local page": { ...LOCAL, host: own, origin: `http://127.0.0.1:${port}` },
    "a sandboxed frame": { ...LOCAL, host: own, origin: "null" },
    "same site, other port": { ...LOCAL, host: own, "sec-fetch-site": "same-site" },
  };
  for (const [name, headers] of Object.entries(refused)) {
    assert.equal(await send("POST", "/v1/role-models", headers), 403, name);
    assert.equal(await send("DELETE", "/v1/role-models?role=boot", headers), 403, name);
  }
  assert.deepEqual(await (await fetch(`${r.base}/v1/role-models`)).json(), { roles: {} });
  assert.equal(await send("POST", "/v1/role-models", { ...LOCAL, host: own, origin: `http://${own}`, "sec-fetch-site": "same-origin" }), 200);
});

test("role model: a request that is not a role and a model changes nothing and gets 400", async (t) => {
  const r = await rig(t);
  const post = (body) => fetch(`${r.base}/v1/role-models`, { method: "POST", headers: LOCAL, body }).then((x) => x.status);
  for (const body of ["null", "[]", "3", "{broken", "", JSON.stringify({ role: "boot", model: [INKLING] }), JSON.stringify({ role: ["boot"], model: INKLING }), JSON.stringify({ role: "boot" })]) {
    assert.equal(await post(body), 400, body);
  }
  const ringless = catalogue.find((m) => m.inputCostUsd === 0 && !isInGeneralRing(m.providerId, m.id));
  assert.equal(await post(JSON.stringify({ role: "boot", model: ringless.compositeId })), 400, "a model no ring uses");
  assert.deepEqual(await (await fetch(`${r.base}/v1/role-models`)).json(), { roles: {} });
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
  const { left, model } = after.providers.find((p) => p.id === split(r.hits[0])[0]).headroom;
  assert.deepEqual([left, model], [7, split(r.hits[0])[1]], "the count left goes with the model that answered");
  assert.equal(after.windows["1h"].answered, 1);
  assert.equal(after.windows["1h"].roles.find((x) => x.id === "boot").requests, 1);
  assert.ok(!JSON.stringify(after).includes("test-key"));
  assert.equal(r.hits.length, 1, "reading the page sends nothing to a provider");
});

test("cockpit: the page, its scripts and styles come with a strict policy and refuse to be framed", async (t) => {
  const r = await rig(t);
  for (const url of ["/", "/cockpit/cockpit.js", "/cockpit/cockpit.css", "/cockpit/gcds/icons.svg"]) {
    const csp = Object.fromEntries((((await fetch(r.base + url)).headers.get("content-security-policy")) || "").split(";").map((d) => d.trim().split(/ (.*)/s).slice(0, 2)));
    assert.equal(csp["default-src"], "'self'", url);
    assert.equal(csp["script-src"], "'self'", url);
    assert.equal(csp["style-src"], "'self'", url);
    assert.equal(csp["frame-ancestors"], "'none'", url);
  }
  assert.equal((await fetch(r.base)).headers.get("x-frame-options"), "DENY");
  for (const name of ["..%2Fpackage.json", "%00.js", "gcds"]) assert.equal((await fetch(`${r.base}/cockpit/${name}`)).status, 404, `${name}: only files under public/ are served`);
});

test("cockpit: a request in flight names its crew role at once", async (t) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const r = await rig(t, () => held.then(() => 200));
  const asked = r.ask("gc-free-patrol", "x/gastown.refinery");
  let list = [];
  for (let i = 0; i < 200 && !list.length; i += 1) {
    list = (await (await fetch(`${r.base}/v1/inflight`)).json()).inflight;
    if (!list.length) await new Promise((ok) => setTimeout(ok, 10));
  }
  release();
  await asked;
  assert.deepEqual(list.map((x) => x.role), ["reviewers"]);
});

test("no test here reached the router in use", () => assert.deepEqual(liveRouterCalls(), []));
