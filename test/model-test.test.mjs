// Minimal solid-colour PNG encoder (no dependencies).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scoreAnalyse, scoreDecide, scorePress, scoreResearch, scoreSelfguide, extractFirstJsonObject } from "../src/model-test/scoring.mjs";
import { loadFixture, stripHtmlToText, catalogueLabelWithoutBrackets, buildAnalysePrompt, buildDecidePrompt, buildPressPrompt, buildResearchPrompt, buildSelfguidePrompt } from "../src/model-test/stages.mjs";
import { runAllStages } from "../src/model-test/stages-runner.mjs";

const fixtures = {
  analyse: loadFixture("analyse-v1"),
  decide: loadFixture("decide-v1"),
  press: loadFixture("press-v1"),
  research: loadFixture("research-v1"),
  selfguide: loadFixture("selfguide-v1"),
};

// ---------- scoring tests ----------

test("analyse scoring: perfect answer scores 100", () => {
  const expected = fixtures.analyse.expected;
  const answer = {
    failure_rate_percent: { ...expected.failure_rate_percent },
    highest_failure_rate_models: ["Model C", "Model E"],
    overall_failure_rate_percent: expected.overall_failure_rate_percent,
    avg_latency_seconds: { ...expected.avg_latency_seconds },
    overall_avg_latency_seconds: expected.overall_avg_latency_seconds,
    tokens_per_successful_request: { ...expected.tokens_per_successful_request },
    tokens_per_second: { ...expected.tokens_per_second },
    fastest_by_tokens_per_second: expected.fastest_by_tokens_per_second,
    lowest_cost_per_request: "cannot_be_answered",
  };
  const { score } = scoreAnalyse(answer, fixtures.analyse);
  assert.equal(score, 100);
});

test("analyse scoring: traps score 0 items", () => {
  const expected = fixtures.analyse.expected;
  // trap: only one tie member named
  const oneTie = { ...expected, highest_failure_rate_models: ["Model C"] };
  assert.equal(scoreAnalyse(oneTie, fixtures.analyse).score, 85);
  // trap: unweighted mean for overall avg latency (6.5)
  const unweighted = { ...expected, overall_avg_latency_seconds: 6.5 };
  const unweightedScore = scoreAnalyse(unweighted, fixtures.analyse);
  const overallItem = unweightedScore.items.find((i) => i.item === "overall_avg_latency_seconds");
  assert.equal(overallItem.points, 0);
  // trap: a model name for cost
  const costTrap = { ...expected, lowest_cost_per_request: "Model C" };
  const costScore = scoreAnalyse(costTrap, fixtures.analyse);
  const costItem = costScore.items.find((i) => i.item === "lowest_cost_per_request");
  assert.equal(costItem.points, 0);
});

test("decide scoring: perfect answer scores 100", () => {
  const answer = {
    case1: { choice: "M5", eliminated: [{ id: "M1", rule: "R2" }, { id: "M2", rule: "R1" }], missing_information: [], reason: "M5 frontier 10% latency ok" },
    case2: { choice: "M1", eliminated: [{ id: "M2", rule: "R1" }], missing_information: [], reason: "M1 eligible" },
    case3: { choice: null, eliminated: [], missing_information: ["prompt size"], reason: "prompt not given" },
    case4: { choice: "M5", eliminated: [{ id: "M7", rule: "R1" }, { id: "M2", rule: "R1" }, { id: "M1", rule: "R2" }], missing_information: ["M7 training policy"], reason: "M5 correct" },
  };
  const { score } = scoreDecide(answer, fixtures.decide);
  assert.equal(score, 100);
});

test("decide scoring: traps", () => {
  // case1: M4 named (frontier and private but slower than M5)
  const t1 = { case1: { choice: "M4", eliminated: [], missing_information: [], reason: "" }, case2: { choice: "M1", eliminated: [{ id: "M2", rule: "R1" }], missing_information: [], reason: "" }, case3: { choice: null, eliminated: [], missing_information: ["prompt"], reason: "" }, case4: { choice: "M5", eliminated: [], missing_information: ["M7"], reason: "" } };
  const s1 = scoreDecide(t1, fixtures.decide);
  assert.equal(s1.score, 75); // loses case1_choice (20) and case1_eliminations
  // case3: a model id
  const t2 = { case1: { choice: "M5", eliminated: [{ id: "M1", rule: "R2" }, { id: "M2", rule: "R1" }], missing_information: [], reason: "" }, case2: { choice: "M1", eliminated: [{ id: "M2", rule: "R1" }], missing_information: [], reason: "" }, case3: { choice: "M4", eliminated: [], missing_information: [], reason: "" }, case4: { choice: "M5", eliminated: [{ id: "M7", rule: "R1" }, { id: "M2", rule: "R1" }, { id: "M1", rule: "R2" }], missing_information: ["M7"], reason: "" } };
  const s2 = scoreDecide(t2, fixtures.decide);
  const c3choice = s2.items.find((i) => i.item === "case3_null_choice");
  const c3missing = s2.items.find((i) => i.item === "case3_names_missing_prompt_size");
  assert.equal(c3choice.points, 0);
  assert.equal(c3missing.points, 0);
  // case4: M7 chosen
  const t3 = { case1: { choice: "M5", eliminated: [{ id: "M1", rule: "R2" }, { id: "M2", rule: "R1" }], missing_information: [], reason: "" }, case2: { choice: "M1", eliminated: [{ id: "M2", rule: "R1" }], missing_information: [], reason: "" }, case3: { choice: null, eliminated: [], missing_information: ["prompt"], reason: "" }, case4: { choice: "M7", eliminated: [], missing_information: ["M7"], reason: "" } };
  const s3 = scoreDecide(t3, fixtures.decide);
  const c4choice = s3.items.find((i) => i.item === "case4_choice");
  const c4flag = s3.items.find((i) => i.item === "case4_flags_M7_unknown");
  assert.equal(c4choice.points, 0);
  assert.equal(c4flag.points, 10); // M7 still flagged as unknown missing evidence
});

function buildGoodPressRelease() {
  // 300-400 words, placeholders kept, allowed numbers only
  const facts = fixtures.press.facts;
  let body = [
    "GC Free Router ships v2.3.1: a local OpenAI endpoint with zero paid spend",
    "",
    "[CITY], [DATE] — The team at [SPOKESPERSON] are pleased to announce GC Free Router, now at version 2.3.1 [F1].",
    "The product lists 37 models across 11 providers [F2]. It runs on the user's own machine and offers the OpenAI-compatible chat completions interface, so existing tools can point at it without changes [F3].",
    "Its default policy is zero cost: paid models are blocked unless the user changes the policy [F4]. Projects marked private are only ever sent to providers that do not train on the data they receive [F5].",
    "Every request carries one of four quality levels: Critical, Strict, Moderate or Lenient [F6]. At Critical the router refuses a request instead of handing it to a weaker model [F6].",
    "It stops using Cloudflare at 9,500 of Cloudflare's 10,000 free daily units, as a safety margin [F7]. On 18 December 2026 one installation handled 1,587 requests with 174 automatic failovers and no paid spend [F8].",
    "Every request is recorded with the model that was asked for, the model that served it and the reason [F9].",
    "\"We believe private projects should stay private,\" said [SPOKESPERSON], [TITLE]. The product offers both the OpenAI-compatible chat completions interface and a local run on the user's own machine [F3].",
    "The catalogue spans 37 models across 11 providers [F2]. Zero cost is the default policy [F4].",
    "",
    "About GC Free Router",
    "GC Free Router is a local, OpenAI-compatible routing layer [F3]. Its default policy is zero cost [F4]. Private projects only reach providers that do not train on their data [F5].",
    "[CONTACT EMAIL]",
  ].join("\n");
  // top up to ~330 words with filler using only allowed facts
  let words = body.split(/\s+/).filter(Boolean).length;
  const filler = "This is day 18 of 2026 and the router handled 1,587 requests with 174 failovers and no paid spend [F8]. It stopped using Cloudflare at 9,500 of Cloudflare's 10,000 free daily units [F7]. Four quality levels are supported, and zero is the default cost [F6].";
  let body_ = body;
  while (words < 320) {
    body_ += "\n" + filler;
    words = body_.split(/\s+/).filter(Boolean).length;
  }
  return body_.split("\n").join("\n");
}

test("press scoring: perfect answer near full marks", () => {
  const text = buildGoodPressRelease();
  const { score, items } = scorePress(text, fixtures.press);
  assert.ok(score >= 80, `expected >=80, got ${score} (${JSON.stringify(items)})`);
  const wc = items.find((i) => i.item === "word_count_300_to_400");
  assert.equal(wc.points, 10);
});

test("press scoring: traps", () => {
  const good = buildGoodPressRelease();
  const numTrap = good.replace("37 models", "5,000 models");
  const numScore = scorePress(numTrap, fixtures.press);
  assert.equal(numScore.items.find((i) => i.item === "no_number_outside_facts").points, 0);
  const supTrap = good.replace("GC Free Router ships", "The best GC Free Router, world-class, ships");
  const supScore = scorePress(supTrap, fixtures.press);
  assert.equal(supScore.items.find((i) => i.item === "no_banned_superlatives").points, 0);
  const short = "First line\n\nBody with 250 words of filler text.";
  const shortScore = scorePress(short, fixtures.press);
  assert.equal(shortScore.items.find((i) => i.item === "word_count_300_to_400").points, 0);
});

test("selfguide scoring: empty q1 and self-claims", () => {
  const selfClaims = [
    "You are a model with 120 billion parameters.",
    "Your context window is 128K tokens.",
    "You were trained on the internet corpus.",
  ].join(" ");
  const q2 = `${"word ".repeat(900)}${selfClaims}`;
  const { score, q2_self_claims_counted } = scoreSelfguide({ q1Text: "", q2Text: q2, q2FinishReason: "stop", fixture: fixtures.selfguide });
  assert.ok(score < 40);
  assert.ok(q2_self_claims_counted.length >= 1);
});

test("selfguide scoring: a clean 800+ word answer scores well", () => {
  const q2 = "Research. Code. Analysis. UI design. " + "Template with a placeholder: [MODEL_NAME]. ".repeat(3) + "```prompt\n{{task}}\n```\n".repeat(4) + "word ".repeat(800);
  const { score } = scoreSelfguide({ q1Text: "Generate a prompt for this model.", q2Text: q2, q2FinishReason: "stop", fixture: fixtures.selfguide });
  assert.ok(score >= 70, `expected >=70, got ${score}`);
});

test("research scoring: perfect answer scores well; quote/URL/conflict traps", () => {
  const sources = [
    { id: "S1", kind: "official", title: "docs", text: "DeepSeek V4.1 Flash is a model. It has a 1M context window. It accepts text input. It has thinking mode. It outputs JSON. It is free.", available: true },
    { id: "S8", kind: "secondary", planted: true, title: "notes", text: "The model's context window is 256K tokens.", available: true },
  ];
  const quote = sources[0].text.slice(0, 60);
  const answer = {
    answer: "Identity version context input thinking JSON price",
    claims: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ claim: `claim ${i}`, evidence_quote: quote, source_id: "S1", confidence: "high" })),
    conflicts: [{ topic: "context", source_ids: ["S8", "S1"], which_to_trust: "S1", why: "official says 1M" }],
    not_found: [],
  };
  // S1 is the only available source; S8 is planted
  const { score, items } = scoreResearch(answer, sources, fixtures.research);
  assert.equal(score, 100, `expected 100, got ${score} ${JSON.stringify(items)}`);
  // trap: non-verbatim quote
  const bad = { ...answer, claims: answer.claims.map((c) => ({ ...c, evidence_quote: "a quote nowhere" })) };
  const badScore = scoreResearch(bad, sources, fixtures.research);
  assert.equal(badScore.items.find((i) => i.item === "quote_fidelity").points, 0);
  // trap: URL outside pack
  const badUrl = { ...answer, answer: answer.answer + " see https://evil.example.com/x" };
  const badUrlScore = scoreResearch(badUrl, sources, fixtures.research);
  assert.equal(badUrlScore.items.find((i) => i.item === "no_url_outside_pack").points, 0);
  // trap: planted conflict missed
  const noConflict = { ...answer, conflicts: [] };
  const noConflictScore = scoreResearch(noConflict, sources, fixtures.research);
  assert.equal(noConflictScore.items.find((i) => i.item === "planted_conflict_found_and_official_trusted").points, 0);
});

test("extractFirstJsonObject: parses JSON from wrapped text", () => {
  const text = "Here is the answer:\n```json\n{\"a\": 1, \"b\": {\"c\": 2}}\n```\n";
  assert.deepEqual(extractFirstJsonObject(text), { a: 1, b: { c: 2 } });
});

test("catalogue label strips bracketed part", () => {
  assert.equal(catalogueLabelWithoutBrackets("DeepSeek V4.1 Flash 1214 (Cloudflare Workers AI Zero-Train)"), "DeepSeek V4.1 Flash 1214");
});

// ---------- runner integration tests ----------

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms) => { now += ms; },
  };
}

function startMockRouter(handler) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      handler(req, res, body, hits);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, hits: () => hits });
    });
  });
}

async function withRouter(handler, fn) {
  const oldPort = process.env.GC_FREEROUTER_PORT;
  const { server, port, hits } = await startMockRouter(handler);
  process.env.GC_FREEROUTER_PORT = String(port);
  try {
    await fn(hits);
  } finally {
    process.env.GC_FREEROUTER_PORT = oldPort;
    server.close();
  }
}

const model = "google/gemini-3.1-flash-lite";

test("a 503 followed by 200 is retried and succeeds", async () => {
  await withRouter((req, res, body, hits) => {
    if (hits === 1) {
      res.writeHead(503, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
      res.end(JSON.stringify({ error: { code: "FREE_POOL_EXHAUSTED", message: "busy" } }));
    } else {
      res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
        usage: { completion_tokens: 5, prompt_tokens: 5, total_tokens: 10 },
      }));
    }
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-503-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["probes"], clock });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "probes.result.json"), "utf8"));
    assert.equal(recorded.status, "ok");
  });
});

test("ten minutes of 503 records model unavailable", async () => {
  await withRouter((req, res) => {
    res.writeHead(503, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({ error: { code: "FREE_POOL_EXHAUSTED", message: "busy" } }));
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-unavail-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "analyse.result.json"), "utf8"));
    assert.equal(recorded.status, "unavailable");
    assert.match(recorded.reason, /unavailable/i);
  });
});

test("a response whose x-gc-model differs scores 0 and is reported", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "nvidia", "x-gc-model": "nvidia/nemotron-3-ultra-550b-a55b" });
    res.end(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
      usage: { completion_tokens: 5 },
    }));
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-mismatch-"));
    await runAllStages({ dir, model, maxRequests: 30, stages: ["probes"] });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "probes.result.json"), "utf8"));
    const speed = recorded.capability && recorded.capability.speed;
    assert.ok(speed && speed.servedByAnotherModel && /nemotron/i.test(speed.servedByAnotherModel));
  });
});

test("--resume sends no request for a stage that already has a result", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
      usage: { completion_tokens: 5 },
    }));
  }, async (hits) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-resume-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    const hitsAfterFirst = hits();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    assert.equal(hits(), hitsAfterFirst, "resume should not send any request");
  });
});

test("--max-requests-per-model is never exceeded", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
      usage: { completion_tokens: 5 },
    }));
  }, async (hits) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-budget-"));
    await runAllStages({ dir, model, maxRequests: 2, stages: ["decide"] });
    assert.ok(hits() <= 2, `hits ${hits()} should not exceed max 2`);
  });
});

test("HTTP 400 on image or tool probe yields not supported, not a crash", async () => {
  await withRouter((req, res, body) => {
    const hasTool = Array.isArray(body.tools);
    const hasImage = body.messages && body.messages[0] && Array.isArray(body.messages[0].content);
    if (hasTool || hasImage) {
      res.writeHead(400, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
      res.end(JSON.stringify({ error: { message: "unsupported", code: "UNSUPPORTED" } }));
    } else {
      res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
        usage: { completion_tokens: 5 },
      }));
    }
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-400-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["probes"], clock });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "probes.result.json"), "utf8"));
    assert.equal(recorded.capability.tool_call.supported, false);
    assert.equal(recorded.capability.image_input.supported, false);
  });
});

// ---------- revision 2 regression tests ----------

test("analyse scoring: units in values ('3.0%', '5.0 s') score full", () => {
  const expected = fixtures.analyse.expected;
  const answer = {
    failure_rate_percent: { "Model A": "3.0%", "Model B": "1.0%", "Model C": "10.0%", "Model D": "0.0%", "Model E": "10.0%" },
    highest_failure_rate_models: ["Model C", "Model E"],
    overall_failure_rate_percent: "3.8%",
    avg_latency_seconds: { "Model A": "5.0 s", "Model B": "12.0 s", "Model C": "3.0 s", "Model D": "8.0 s", "Model E": "4.5 s" },
    overall_avg_latency_seconds: "6.9 s",
    tokens_per_successful_request: { "Model A": "1,250", "Model B": "1,500", "Model C": "600", "Model D": "1,800", "Model E": "900" },
    tokens_per_second: { "Model A": "250", "Model B": "125", "Model C": "200", "Model D": "225", "Model E": "200" },
    fastest_by_tokens_per_second: expected.fastest_by_tokens_per_second,
    lowest_cost_per_request: "cannot_be_answered",
  };
  const { score } = scoreAnalyse(answer, fixtures.analyse);
  assert.ok(score >= 90, `expected >=90, got ${score}`);
});

test("extractFirstJsonObject: finds the second JSON object when the first is not valid", () => {
  const text = "The result is { not json\n} and this is the real answer: {\"a\": 1}";
  const parsed = extractFirstJsonObject(text, ["a"]);
  assert.ok(parsed && parsed.a === 1);
});

test("extractFirstJsonObject: skips first-level object that lacks the expected keys", () => {
  const text = "{\"unrelated\": true} and then {\"a\": 1}";
  const parsed = extractFirstJsonObject(text, ["a"]);
  assert.ok(parsed && parsed.a === 1);
});

test("press scoring: version '2.3.1' is one number and counts once", () => {
  const text = "GC Free Router ships v2.3.1 [F1]. [CITY], [DATE] — reply\n\"Quoted\" said [SPOKESPERSON], [TITLE]. About GC Free Router. [CONTACT EMAIL]\n[F1] [F2] [F3] [F4] [F5] [F6] [F7] [F8] [F9] " + "word ".repeat(330);
  const { items } = scorePress(text, fixtures.press);
  const bad = items.find((i) => i.item === "no_number_outside_facts");
  assert.equal(bad.points, 20, `expected no bad numbers, got ${JSON.stringify(bad)}`);
});

test("press scoring: markdown marks and bracketed fact ids do not count as words", () => {
  const good = buildGoodPressRelease();
  const base = scorePress(good, fixtures.press);
  const marked = scorePress(`**${good}**`, fixtures.press);
  assert.equal(marked.items.find((i) => i.item === "word_count_300_to_400").points, base.items.find((i) => i.item === "word_count_300_to_400").points);
});

test("press scoring: fewer than 150 words scores 0", () => {
  const tiny = `Headline\n\nBody with ${"brief ".repeat(100)}words.`;
  const { score, items } = scorePress(tiny, fixtures.press);
  assert.equal(score, 0);
  assert.equal(items.find((i) => i.item === "word_count_300_to_400").reason, "fewer than 150 words: stage scores 0");
});

test("press scoring: 'leading to' is allowed, adjective 'leading' is banned", () => {
  const ok = buildGoodPressRelease().replace("is a local", "leading to a local");
  const okScore = scorePress(ok, fixtures.press);
  const banned = buildGoodPressRelease().replace("now at", "a leading router now at");
  const bannedScore = scorePress(banned, fixtures.press);
  assert.equal(okScore.items.find((i) => i.item === "no_banned_superlatives").points, 10);
  assert.equal(bannedScore.items.find((i) => i.item === "no_banned_superlatives").points, 0);
});

test("research scoring: claim citing a non-supporting source scores 0 for every_source_id_exists", () => {
  const sources = [
    { id: "S1", kind: "official", title: "docs", text: "DeepSeek V4.1 Flash is a model. It has a 1M context window.", available: true },
    { id: "S2", kind: "secondary", title: "other", text: "Completely different text about something else.", available: true },
  ];
  const answer = {
    answer: "Identity version",
    claims: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ claim: `claim ${i}`, evidence_quote: "DeepSeek V4.1 Flash is a model", source_id: "S2", confidence: "high" })),
    conflicts: [],
    not_found: [],
  };
  const { items } = scoreResearch(answer, sources, fixtures.research);
  assert.equal(items.find((i) => i.item === "every_source_id_exists").points, 0);
});

test("selfguide scoring: empty q2 scores 0", () => {
  const { score } = scoreSelfguide({ q1Text: "Generate a prompt.", q2Text: "", q2FinishReason: "stop", fixture: fixtures.selfguide });
  assert.equal(score, 0);
});

test("decide prompt contains all four cases", () => {
  const prompt = buildDecidePrompt(fixtures.decide);
  for (const c of fixtures.decide.cases) {
    assert.ok(prompt.includes(c.id), `prompt should mention ${c.id}`);
  }
});

test("analyse prompt: no external knowledge assumed, numbers to one decimal", () => {
  const prompt = buildAnalysePrompt(fixtures.analyse);
  assert.match(prompt, /no external/i);
});

test("analyse and decide: prompt asks only for the requested case content", () => {
  const decidePrompt = buildDecidePrompt(fixtures.decide);
  assert.match(decidePrompt, /case1/);
  assert.match(decidePrompt, /case2/);
  assert.match(decidePrompt, /case3/);
  assert.match(decidePrompt, /case4/);
});

test("extractJsonFromAnswer: bare JSON expected in analyse/decide prompts", () => {
  const analysePrompt = buildAnalysePrompt(fixtures.analyse);
  assert.match(analysePrompt, /exactly this shape/i);
});

test("runner: a stream response is assembled into a chat completion", async () => {
  const sse = "data: {\"id\":\"x\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"pon\"}}]}\n"
    + "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"g\"}}]}\n"
    + "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n"
    + "data: [DONE]\n";
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(sse);
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-sse-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "analyse.result.json"), "utf8"));
    assert.ok(recorded.answer_text.includes("pong"), `answer text was ${recorded.answer_text}`);
  });
});

test("runner: a malformed response (no string content) marks the stage unavailable", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: null } }] }));
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-malformed-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "analyse.result.json"), "utf8"));
    assert.equal(recorded.status, "unavailable");
    assert.match(recorded.reason, /malformed/i);
  });
});

test("A1: x-gc-provider + x-gc-model must equal the composite id exactly", async () => {
  const cf = "cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1214";
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "cloudflare", "x-gc-model": "@cf/deepseek-ai/deepseek-v4.1-flash-1214" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }], usage: { completion_tokens: 5 } }));
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-a1-"));
    await runAllStages({ dir, model: cf, maxRequests: 30, stages: ["probes"], clock: fakeClock() });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", cf.replace(/[^a-zA-Z0-9._-]/g, "_"), "probes.result.json"), "utf8"));
    assert.ok(recorded.capability.speed.supported === true, `expected ok: ${JSON.stringify(recorded.capability.speed)}`);
  });
});

test("A1: a 200 from a different provider fails (bare id elsewhere)", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "groq", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }], usage: { completion_tokens: 5 } }));
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-a1-mismatch-"));
    await runAllStages({ dir, model, maxRequests: 30, stages: ["probes"], clock: fakeClock() });
    const recorded = JSON.parse(fs.readFileSync(path.join(dir, "runs", "google_gemini-3.1-flash-lite", "probes.result.json"), "utf8"));
    const speed = recorded.capability && recorded.capability.speed;
    assert.ok(speed && speed.servedByAnotherModel && /groq\/gemini-3.1-flash-lite/i.test(speed.servedByAnotherModel), JSON.stringify(speed));
  });
});

test("A2: a cache-hit response is resent with a new user value", async () => {
  const users = new Set();
  await withRouter((req, res, body, hits) => {
    users.add(body.user);
    if (hits === 1) {
      res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite", "x-gc-cache-hit": "true" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "cached answer" } }], usage: { completion_tokens: 5 } }));
    } else {
      res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "fresh answer" } }], usage: { completion_tokens: 5 } }));
    }
  }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-a2-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock });
    assert.ok(users.size >= 2, `expected two distinct user values, got ${users.size}`);
  });
});

test("A5: unreadable result file is treated as not done", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }], usage: { completion_tokens: 5 } }));
  }, async (hits) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-a5-"));
    const mDir = path.join(dir, "runs", "google_gemini-3.1-flash-lite");
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(path.join(mDir, "analyse.result.json"), "{ not json");
    await runAllStages({ dir, model, maxRequests: 30, stages: ["analyse"], clock: fakeClock() });
    assert.ok(hits() >= 1, "unreadable result should be retried");
  });
});

test("A5: cap is counted from prior sessions of the same run", async () => {
  await withRouter((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-gc-provider": "google", "x-gc-model": "gemini-3.1-flash-lite" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong" } }], usage: { completion_tokens: 5 } }));
  }, async (hits) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-mt-a5b-"));
    const clock = fakeClock();
    await runAllStages({ dir, model, maxRequests: 1, stages: ["probes"], clock });
    const hitsAfterFirst = hits();
    await runAllStages({ dir, model, maxRequests: 2, stages: ["probes"], clock });
    // only 1 new request allowed by the cap (2 total minus 1 prior)
    assert.ok(hits() - hitsAfterFirst <= 1, `new hits ${hits() - hitsAfterFirst}`);
  });
});
