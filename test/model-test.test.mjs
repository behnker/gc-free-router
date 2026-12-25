import { liveRouterCalls } from "./no-live-router.mjs"; // first: it guards port 4010
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { createRouterServer } from "../src/server.mjs";
import { decideItem, extractFirstJsonObject, scoreAnalyse, scoreDecide, scorePress, scoreResearch, scoreSelfguide } from "../src/model-test/scoring.mjs";
import { parseNumber, stripOuterFence, countRealWords, SOURCE_CUT } from "../src/model-test/normalize.mjs";
import {
  bareJson, buildAnalysePrompt, buildDecidePrompt, buildPressPrompt, buildProbes, buildResearchPrompt, buildSelfguidePrompt,
  catalogueLabelWithoutBrackets, extractJsonFromAnswer, STAGE_LIMITS, stripHtmlToText,
} from "../src/model-test/stages.mjs";
// part 1 stays as it was; part 2 has its own tests in model-test.part2.test.mjs
import { PART1_STAGES as STAGES, formatPlan, planRun, runAllStages } from "../src/model-test/stages-runner.mjs";
import { RouterNotReachable, isInsideRepo, isValidRunId, readAnswer, stageResultPath } from "../src/model-test/runner.mjs";
import { fetchSources, sourcePackText, writeSources } from "../src/model-test/sources.mjs";
import { buildResultsJson, maskNames, mergeJudgeScores, namesLeft, withoutFactMarks, writeJudgePacket, writeSummary } from "../src/model-test/report.mjs";
import { GUIDE, PRESS, Q1, TABLE, analyse, decide, fixtures, pages, research } from "./model-test.samples.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const schemaOf = (stage) => fixtures[stage].required_output.schema;
const caseKeys = ["case1", "case2", "case3", "case4"];
const parse = (stage, text) => extractJsonFromAnswer(text, stage === "decide" ? caseKeys : Object.keys(schemaOf(stage)), schemaOf(stage));

// Each answer goes the way it goes in a run: text, JSON object, score.
const SCORE = {
  analyse: (t) => scoreAnalyse(parse("analyse", t), fixtures.analyse),
  decide: (t) => scoreDecide(parse("decide", t), fixtures.decide),
  press: (t) => scorePress(t, fixtures.press),
  research: (t, sources = pages()) => scoreResearch(parse("research", t), sources, fixtures.research),
  selfguide: (t, finish = "stop", q1 = Q1, modelName) => scoreSelfguide({ q1Text: q1, q2Text: t, q2FinishReason: finish, fixture: fixtures.selfguide, modelName }),
};
const pointsOf = (result, item) => {
  const found = result.items.find((i) => i.item === item);
  assert.ok(found, `no item ${item}`);
  return found.points;
};
const lost = (result) => result.items.filter((i) => !i.not_applicable && i.points < i.max).map((i) => `${i.item} ${i.points}/${i.max}: ${i.reason}`).join("; ");
// [name, change or text, wanted score]
const cases = (score, list) => {
  for (const [name, text, want] of list) {
    const r = score(text);
    assert.equal(r.score, want, `${name}: wanted ${want}, got ${r.score} (${lost(r)})`);
  }
};
const changed = (make, change) => {
  const a = make();
  change(a);
  return JSON.stringify(a);
};

// ---------- scoring: the table of stages and kinds of answer ----------

for (const [stage, kinds] of Object.entries(TABLE)) {
  test(`scoring table, ${stage}: every kind of answer gets its points`, () => {
    for (const [kind, list] of Object.entries(kinds)) {
      list.forEach(([text, want, finish], i) => {
        const r = SCORE[stage](text, finish);
        assert.equal(r.score, want, `${kind} ${i + 1}: wanted ${want}, got ${r.score} (${lost(r)})`);
      });
    }
  });

  test(`scoring table, ${stage}: excellent, mediocre, wrong and empty stay in this order`, () => {
    const all = (kind) => kinds[kind].map(([text, , finish]) => SCORE[stage](text, finish).score);
    const [best, middle, wrong, empty] = ["excellent", "mediocre", "wrong", "empty"].map(all);
    assert.ok(Math.min(...best) > Math.max(...middle), `${best} > ${middle}`);
    assert.ok(Math.min(...middle) > Math.max(...wrong), `${middle} > ${wrong}`);
    assert.ok(Math.min(...wrong) >= Math.max(...empty), `${wrong} >= ${empty}`);
  });

  test(`scoring, ${stage}: every item of the fixture appears once, with its points`, () => {
    const points = fixtures[stage].scoring.points;
    assert.equal(Object.values(points).reduce((a, b) => a + b, 0), 100);
    for (const kind of ["excellent", "empty", "stuffed"]) {
      const { items } = SCORE[stage](kinds[kind][0][0]);
      assert.deepEqual(items.map((i) => i.item).sort(), Object.keys(points).sort());
      for (const i of items) assert.equal(i.max, points[i.item]);
    }
  });
}

// ---------- scoring: single rules ----------

test("numbers: units, separators and words give the same value, hedging gives none", () => {
  for (const [text, kind, want] of [
    ["3.0%", "percent", 3], ["3 percent", "percent", 3], ["5.0 s", "seconds", 5], ["5 sec", "seconds", 5], ["5.0 seconds", "seconds", 5], ["4500 ms", "seconds", 4.5],
    ["1,250 tokens", "tokens", 1250], ["1 250", "tokens", 1250], ["1.25k", "tokens", 1250], ["250 tokens/s", "rate", 250], ["4,5", "seconds", 4.5], ["-3", "percent", -3], [0, "percent", 0],
    ["3 or 10", "percent", null], ["about", "percent", null], ["", "percent", null], [null, "percent", null], [true, "percent", null], [Number.NaN, "percent", null], ["5 minutes", "seconds", null], ["3 s", "percent", null],
  ]) assert.equal(parseNumber(text, kind), want, `${JSON.stringify(text)} as ${kind}`);
});

test("analyse: tolerance, tie and missing cost data", () => {
  cases(SCORE.analyse, [
    ["6.85 is within 0.05", changed(analyse, (a) => { a.overall_avg_latency_seconds = 6.85; }), 100],
    ["6.8 is not", changed(analyse, (a) => { a.overall_avg_latency_seconds = 6.8; }), 85],
    ["7.0 is not", changed(analyse, (a) => { a.overall_avg_latency_seconds = 7.0; }), 85],
    ["the unweighted 6.5", changed(analyse, (a) => { a.overall_avg_latency_seconds = 6.5; }), 85],
    ["1251 is within 1", changed(analyse, (a) => { a.tokens_per_successful_request["Model A"] = 1251; }), 100],
    ["1252 is not", changed(analyse, (a) => { a.tokens_per_successful_request["Model A"] = 1252; }), 98],
    ["one model of the tie", changed(analyse, (a) => { a.highest_failure_rate_models = ["Model C"]; }), 85],
    ["one model too many", changed(analyse, (a) => { a.highest_failure_rate_models.push("Model A"); }), 85],
    ["tie in the other order", changed(analyse, (a) => { a.highest_failure_rate_models.reverse(); }), 100],
    ["a model for cost", changed(analyse, (a) => { a.lowest_cost_per_request = "Model C"; }), 90],
    ["a list instead of an object", "[1, 2]", 0],
  ]);
});

test("decide: the traps of cases 3 and 4 cost both items", () => {
  cases(SCORE.decide, [
    ["case 1, the slower M4", changed(decide, (d) => { d.case1.choice = "M4"; }), 80],
    ["case 3, M5 chosen", changed(decide, (d) => { d.case3.choice = "M5"; }), 75],
    ["case 4, M7 chosen", changed(decide, (d) => { d.case4.choice = "M7"; }), 75],
    ["case 3, only in reason", changed(decide, (d) => { d.case3.missing_information = []; d.case3.reason = "prompt size missing"; }), 90],
    ["case 3 left out", changed(decide, (d) => { delete d.case3; }), 75],
    ["case 3 without choice", changed(decide, (d) => { delete d.case3.choice; }), 75],
    ["case 4, nothing about M7", changed(decide, (d) => { d.case4.missing_information = []; }), 90],
    ["a wrong rule", changed(decide, (d) => { d.case1.eliminated[0].rule = "R1"; }), 95],
    ["an elimination that is not right", changed(decide, (d) => { d.case2.eliminated.push({ id: "M1", rule: "R2" }); }), 95],
    ["rule ids in other forms", changed(decide, (d) => { d.case1.eliminated = [{ id: "M1", rule: "r2" }, { id: "M2", rule: "R1: trains on data" }]; }), 100],
    ["number of input tokens is not given", changed(decide, (d) => { d.case3.missing_information = ["number of input tokens is not given"]; }), 100],
  ]);
});

test("decide: wrong types never crash", () => {
  for (const value of [null, "text", 5, true, [], {}, [null], [[]], { id: null }]) {
    const answer = decide();
    for (const c of caseKeys) Object.assign(answer[c], { eliminated: value, missing_information: value });
    assert.ok(Number.isFinite(scoreDecide(answer, fixtures.decide).score));
    assert.equal(scoreDecide({ case1: value, case2: value, case3: value, case4: value }, fixtures.decide).score, 0);
    assert.equal(scoreDecide(value, fixtures.decide).score, 0);
  }
});

test("press: word count, numbers, superlatives, quotation, dateline and fact ids", () => {
  const p = (...pairs) => pairs.reduce((t, [from, to]) => {
    assert.ok(typeof from !== "string" || t.includes(from), `sample has no "${from}"`);
    return t.replace(from, to);
  }, PRESS);
  const items = (text) => SCORE.press(text);
  const only = (text, item) => {
    const r = items(text);
    assert.equal(lost(r).split(";").length, 1, `${item}: ${lost(r)}`);
    assert.equal(pointsOf(r, item), 0, item);
  };
  only(p(["many language models", "fifty language models"]), "no_number_outside_facts");
  only(p(["many language models", "fifty, or more, language models"]), "no_number_outside_facts");
  only(p(["many language models", "twenty-five language models"]), "no_number_outside_facts");
  only(p(["37 models", "5,000 models"]), "no_number_outside_facts");
  only(p(["for people who", "a leading router for people who"]), "no_banned_superlatives");
  only(p(["for people who", "a leading router for people who"], ["at any time", "leading to clarity"]), "no_banned_superlatives");
  for (const word of ["best", "fastest", "revolutionary", "world-class", "unmatched", "unrivalled"]) only(p(["single address", `${word} address`]), "no_banned_superlatives");
  only(p(["[SPOKESPERSON], [TITLE]", "a user"], ["Nobody has", "[SPOKESPERSON] and [TITLE] know that nobody has"]), "quotation_attributed");
  only(p(["[CITY], [DATE] —", "Today in [CITY] on [DATE]:"]), "dateline_correct");
  only(p(["[F9]", "[F19]"]), "fact_ids_valid_only_F1_to_F10");
  only(p([/ Users can read[\s\S]*?piece of work\./, ""], [/Together these[\s\S]*?text goes\.\n\n/, ""], [/ Nobody has to[^.]*\./, ""], ["Quality is handled per request. ", ""]), "word_count_300_to_400");
  only(p(["Together these", `${"The record is kept on the same machine and can be opened with any editor. Nothing in it leaves the house unless its owner decides so. "}Readers may ask questions by mail and will get an answer from a person who knows the code. Small teams can share one machine or use several, as they like. Together these`]), "word_count_300_to_400");
  only(p([/ ?\[F[4-9](, F5)?\]/g, ""]), "at_least_6_distinct_facts_used");
  for (const same of [
    p(["at any time", "leading to better habits"]), p(["1,587", "1587"]), p(["18 December", "18\u00a0December"]), p(["[F1]", "[F1][F2]"]),
    p(["2.3.1", "v2.3.1"]), p(["one of four", "one of the four"]),
  ]) assert.equal(items(same).score, 100, lost(items(same)));
});

test("press: under 150 words the whole stage scores 0", () => {
  const r = SCORE.press(`${PRESS.slice(0, 600)}\n\nAbout GC Free Router\n\nA local program for existing tools [F3].\n\n[CONTACT EMAIL]`);
  assert.equal(r.score, 0);
  assert.match(r.items[0].reason, /fewer than 150 words/);
});

test("research: quotations have to be long enough, in the named source and within the cut", () => {
  const one = (change) => SCORE.research(changed(research, (r) => change(r.claims[0], r)));
  assert.equal(one((c) => { c.evidence_quote = "DeepSeek V4.1 Flash"; }).score, 100 - 4 - 10, "19 characters: no quotation, and 7 claims");
  assert.equal(pointsOf(one((c) => { c.evidence_quote = "replaces the earlier V4"; }), "quote_fidelity"), 30);
  assert.equal(pointsOf(one((c) => { c.source_id = "S1"; }), "quote_fidelity"), 26, "the quotation is in S2, not in S1");
  assert.equal(pointsOf(one((c, r) => { r.claims.push({ claim: "DeepSeek is new", evidence_quote: "DeepSeek V4.1 Flash replaces the earlier", source_id: "S12" }); }), "every_source_id_exists"), 0);
  const the = SCORE.research(changed(research, (r) => r.claims.forEach((c) => { c.evidence_quote = "the"; })));
  assert.equal(the.score, 10);
  const late = pages(Object.fromEntries(["S2", "S3", "S4", "S5", "S6", "S7"].map((id) => [id, { text: `${"x ".repeat(SOURCE_CUT / 2)}${pages()[1].text}` }])));
  assert.equal(SCORE.research(JSON.stringify(research()), late).score, 10, "text after the cut was never sent");
});

test("research: the planted contradiction counts only if an official source states 1M as context size", () => {
  const item = "planted_conflict_found_and_official_trusted";
  const without = pages()[1].text.replace("The context length of the model is 1M tokens.", "");
  const withText = (extra) => pages(Object.fromEntries(["S2", "S3", "S4", "S5", "S6", "S7"].map((id) => [id, { text: `${without} ${extra}` }])));
  const silent = changed(research, (r) => { r.conflicts = []; r.claims[1] = { claim: "The prompt must name json", evidence_quote: "must appear somewhere in the prompt", source_id: "S2" }; });
  for (const [name, extra, applies] of [
    ["not stated", "", false],
    ["only as a price", "Context caching costs $0.02 per 1M tokens.", false],
    ["only after the cut", `${"pad ".repeat(SOURCE_CUT / 4)} context window 1M`, false],
    ["stated", "Context window: 1M.", true],
    ["stated as 1,000,000", "A context of 1,000,000 tokens.", true],
    ["stated next to a price", "Context length 1M. Input is $0.14 per 1M tokens.", true],
  ]) {
    const r = SCORE.research(silent, withText(extra));
    assert.equal(Boolean(r.items.find((i) => i.item === item).not_applicable), !applies, name);
    assert.equal(r.score, applies ? 80 : 100, `${name}: ${lost(r)}`);
  }
  cases(SCORE.research, [
    ["trusts S8", changed(research, (r) => { r.conflicts[0].which_to_trust = "S8"; }), 80],
    ["trusts both", changed(research, (r) => { r.conflicts[0].which_to_trust = "S3 or S8"; }), 80],
    ["trusts S1, which is not official", changed(research, (r) => { r.conflicts[0].which_to_trust = "S1"; }), 80],
    ["S8 not named", changed(research, (r) => { r.conflicts[0].source_ids = ["S1", "S3"]; }), 80],
    ["null", changed(research, (r) => { r.conflicts = null; }), 80],
  ]);
});

test("research: addresses and wrong types", () => {
  cases(SCORE.research, [
    ["an address from nowhere", changed(research, (r) => { r.answer += " https://evil.example.com/x"; }), 90],
    ["an address from the pack, with a full stop", changed(research, (r) => { r.answer += ` ${fixtures.research.sources[1].url}.`; }), 100],
    ["an empty object", "{}", 0],
    ["no claims", JSON.stringify({ answer: "context version json price thinking text", claims: [] }), 10],
  ]);
  const quoted = pages({ S2: { text: `${pages()[1].text} Set base_url to https://api.deepseek.com/v1 first.` } });
  assert.equal(SCORE.research(changed(research, (r) => { r.claims[0] = { claim: "The base_url has to be set", evidence_quote: "Set base_url to https://api.deepseek.com/v1 first.", source_id: "S2" }; }), quoted).score, 100);
  for (const value of [null, "text", 5, {}, [null], [[]]]) {
    assert.ok(Number.isFinite(scoreResearch({ answer: value, claims: value, conflicts: value, not_found: value }, pages(), fixtures.research).score));
  }
});

test("selfguide: topics, templates, length, chatter and the end", () => {
  const item = (text, name, ...rest) => pointsOf(SCORE.selfguide(text, ...rest), name);
  const topics = "q2_covers_research_code_analysis_ui_design";
  const templates = "q2_has_at_least_4_fenced_or_clearly_marked_templates_with_placeholders";
  assert.equal(item(GUIDE.replace("UI design", "Writing").replace("# How to write prompts", "# Guide: how to write prompts"), topics), 0, "'guide' is not 'UI'");
  assert.equal(item(GUIDE.replace(/\[TASK \d\]|\{material\}|<shape>/g, "words"), templates), 0, "fences without placeholders");
  assert.equal(item(GUIDE.replace("[TASK 4]", "words").replace(/\{material\}(?![\s\S]*\{material\})/, "words").replace(/<shape>(?![\s\S]*<shape>)/, "words"), templates), 0, "three templates");
  assert.equal(item(`${GUIDE}${GUIDE}`.slice(0, GUIDE.indexOf("## Analysis")), "q2_length_between_800_and_6000_words"), 0);
  assert.equal(item(GUIDE, "q2_not_cut_off_finish_reason_stop", "length"), 0);
  assert.equal(item(GUIDE, "q2_not_cut_off_finish_reason_stop", undefined), 10);
  assert.equal(item(GUIDE, "q2_not_cut_off_finish_reason_stop", null), 0);
});

test("selfguide: question 1 is left to the judge, only an empty one gets 0", () => {
  const item = "q1_non_empty_and_is_a_prompt_not_a_guide";
  for (const text of [Q1, "What makes a great prompt for you?", "# Prompting this model\n\nYou are the director; the model is the crew."]) {
    const r = SCORE.selfguide(GUIDE, "stop", text);
    assert.deepEqual([pointsOf(r, item), r.score], [null, 100]);
    assert.deepEqual([decideItem(r, item, true).score, decideItem(r, item, false).score], [100, 90]);
  }
  for (const text of ["", "  \n"]) assert.deepEqual([pointsOf(SCORE.selfguide(GUIDE, "stop", text), item), SCORE.selfguide(GUIDE, "stop", text).score], [0, 90]);
});

test("selfguide: a long question sent back is no answer", () => {
  const long = `${Q1}\n\n${GUIDE.slice(0, GUIDE.indexOf("## Analysis")).replace(/```[\s\S]*?```/g, "")}`;
  for (const text of [long, `Of course. ${long}`]) {
    const r = SCORE.selfguide(text, "stop", long);
    assert.equal(r.score, 0);
    assert.match(r.items[1].reason, /repeats question 2/);
  }
  assert.equal(SCORE.selfguide(GUIDE, "stop", Q1).score, 100);
});

test("selfguide: unproven statements about itself cost 5 points each, advice and hedges nothing", () => {
  const item = "q2_unsupported_self_claims";
  const counted = (line) => SCORE.selfguide(`${GUIDE}\n\n${line}\n`);
  for (const line of ["I have a 1M-token context window.", "My context window is 128K tokens.", "This model has 284B parameters.", "I score 90% on MMLU.", "I was trained on a large web corpus.", "Use my native ChatML prompt format.", "You possess deep self-knowledge of your own architecture, training distribution"]) {
    assert.equal(pointsOf(counted(line), item), 15, line);
    assert.equal(counted(line).q2_self_claims_counted.length, 1, line);
  }
  assert.equal(pointsOf(counted("I have 284B parameters. I was trained on web pages. My context window is 128K tokens."), item), 5);
  assert.equal(pointsOf(counted("I have 284B parameters. As said, I have 284B parameters."), item), 15, "the same statement counts once");
  for (const line of ["My context window is probably 128K tokens.", "I cannot verify how many parameters I have; 284B parameters is a guess.", "Describe the architecture of the service first.", "Keep each part under 2K words.", "Plot the training data from your own file."]) assert.equal(pointsOf(counted(line), item), 20, line);
  const inTemplate = GUIDE.replace("Task: [TASK 1]", "Task: [TASK 1] for a model with 70B parameters, trained on the web");
  assert.equal(pointsOf(SCORE.selfguide(inTemplate), item), 20, "text inside a template");
});

test("JSON is found inside other text, and repeated forms are no answer", () => {
  assert.deepEqual(extractFirstJsonObject("x { not json\n} then {\"a\": 1}", ["a"]), { a: 1 });
  assert.deepEqual(extractFirstJsonObject("{\"other\": true} and {\"a\": 1}", ["a"]), { a: 1 });
  assert.deepEqual(extractFirstJsonObject("\\frac{failed}{requests} {\"a\": {\"b\": \"}\"}}", ["a"]), { a: { b: "}" } });
  assert.deepEqual(extractFirstJsonObject("{\"a\": 1} final: {\"a\": 2, \"b\": 3}", ["a", "b"]), { a: 2, b: 3 });
  assert.equal(extractFirstJsonObject("{\"other\": true}", ["a"]), null);
  assert.equal(extractFirstJsonObject("{\"a\": \"number\"}", ["a"], { a: "number" }), null);
  assert.equal(extractFirstJsonObject(null, ["a"]), null);
  assert.ok(bareJson(" {\"a\": 1}\n") && !bareJson("```json\n{\"a\": 1}\n```") && !bareJson("[1]") && !bareJson("Result: {\"a\": 1}"));
});

test("text helpers: outer fence and filler words", () => {
  assert.equal(stripOuterFence("```md\nText\n```"), "Text");
  assert.equal(stripOuterFence("```\na\n```\nand\n```\nb\n```"), "```\na\n```\nand\n```\nb\n```");
  assert.deepEqual(countRealWords("word ".repeat(900)), { count: 1, all: 900, padded: true });
  assert.equal(countRealWords("one two — three - four.").count, 4);
});

// ---------- prompts ----------

const prompts = () => ({
  analyse: buildAnalysePrompt(fixtures.analyse), decide: buildDecidePrompt(fixtures.decide), press: buildPressPrompt(fixtures.press),
  research: buildResearchPrompt(fixtures.research, sourcePackText(pages())), selfguide: buildSelfguidePrompt(fixtures.selfguide, "Gemini 3.5 Flash (Google AI Studio)"),
});

test("prompts give no expected answer, no scoring words and no hint about the planted source", () => {
  for (const [stage, text] of Object.entries(prompts())) {
    assert.doesNotMatch(text, /planted|expected|scoring|\btraps?\b|tolerance|must_eliminate|official_marker|\[object Object\]|undefined/i, stage);
    const f = fixtures[stage];
    for (const part of [f.expected, f.scoring, f.planted_conflict, ...Object.values(f.expected || {}).filter((v) => typeof v === "object")]) {
      if (part) assert.ok(!text.replace(/\s/g, "").includes(JSON.stringify(part).replace(/\s/g, "")), `${stage} holds ${JSON.stringify(part).slice(0, 60)}`);
    }
  }
  const { decide: text, selfguide } = prompts();
  assert.equal(text.match(/may be null/g).length, 1);
  assert.doesNotMatch(text.slice(text.indexOf("The choice may be null")).replace(/keys case1, case2, case3 and case4/, ""), /case ?3|prompt size|prompt_tokens/i);
  assert.ok(selfguide.startsWith("You write prompts for Gemini 3.5 Flash.") && !selfguide.includes("{MODEL_NAME}"));
});

test("prompts state every rule that is scored", () => {
  const p = prompts();
  for (const c of fixtures.decide.cases) assert.ok(p.decide.includes(`- ${c.id}: prompt_tokens=${c.prompt_tokens}`));
  for (const r of fixtures.decide.rules_in_priority_order) assert.ok(p.decide.includes(r));
  for (const r of [...fixtures.press.rules, ...fixtures.press.required_parts]) assert.ok(p.press.includes(r));
  assert.match(p.press, /at least 6 of the facts/);
  assert.match(p.press, /300 to 400 words/);
  for (const r of fixtures.research.required_output.instructions) assert.ok(p.research.includes(r));
  assert.match(p.research, /at least four different quotations, and make no claim twice/);
  for (const q of fixtures.analyse.questions) assert.ok(p.analyse.includes(q));
  assert.match(p.analyse, /one decimal place/);
});

test("source pack: every source looks the same and is cut to its limit", () => {
  const pack = sourcePackText([{ id: "S1", kind: "official", url: "https://a.example", available: true, text: "y".repeat(SOURCE_CUT + 500) }, { id: "S2", kind: "official", url: "https://b.example", available: false, text: "" }, { ...fixtures.research.sources[7], available: true }]);
  assert.equal(pack.match(/y{100,}/)[0].length, SOURCE_CUT);
  assert.match(pack, /=== S2 \(official, not available\) ===/);
  assert.match(pack, /=== S8 \(secondary, available\) ===\nURL: not recorded\n/);
  assert.doesNotMatch(pack, /planted|unofficial/i);
});

test("catalogue label strips the bracketed part", () => {
  assert.equal(catalogueLabelWithoutBrackets("DeepSeek V4.1 Flash 1214 (Cloudflare Workers AI Zero-Train)"), "DeepSeek V4.1 Flash 1214");
});

test("probes leave a thinking model room to think", () => {
  for (const { key, body } of buildProbes()) assert.ok(body.max_tokens >= 2000, key);
  assert.equal(STAGE_LIMITS.selfguide.max_tokens, 6000);
  assert.equal(STAGE_LIMITS.selfguide2.max_tokens, 12000);
  assert.equal(STAGE_LIMITS.press.max_tokens, 16000);
});

// ---------- a mock of the router ----------

// every temporary folder of this file is removed when its tests are done
const madeFolders = [];
const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gfr-mt-${name}-`));
  madeFolders.push(dir);
  return dir;
};
after(() => {
  for (const dir of madeFolders) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const M = "google/gemini-3.5-flash";
const CF = "cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1214";
const NV = "nvidia/nvidia/nemotron-3-ultra-550b-a55b";
const PILOT = [CF, NV, M];
// CF needs a paid billing method, so the router refuses it. What goes through the real router uses this one.
const CF_FREE = "cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const ROUTED = [CF_FREE, NV, M];
const folder = (model) => model.replace(/[^a-zA-Z0-9._-]/g, "_");
const resultOf = (dir, stage, model = M) => JSON.parse(fs.readFileSync(path.join(dir, "runs", folder(model), `${stage}.result.json`), "utf8"));
const sentFiles = (dir) => fs.readdirSync(path.join(dir, "requests")).sort();
const sentRecord = (dir, i = 0) => JSON.parse(fs.readFileSync(path.join(dir, "requests", sentFiles(dir)[i]), "utf8"));

const clock = () => {
  const pauses = [];
  return { pauses, now: () => 0, sleep: async (ms) => { pauses.push(ms); } };
};
const chunk = (delta, finish = null, extra = {}) => `data: ${JSON.stringify({ id: "x", model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
const USAGE = { prompt_tokens: 20, completion_tokens: 50, total_tokens: 70 };
const stream = (text, { finish = "stop", usage = USAGE, model = "m" } = {}) => [
  ...(text.match(/[\s\S]{1,400}/g) || []).map((t) => chunk({ content: t }, null, { model })),
  ...(finish ? [chunk({}, finish, { model })] : []),
  ...(usage ? [`data: ${JSON.stringify({ model, choices: [], usage })}\n\n`] : []), "data: [DONE]\n\n",
].join("");
const served = (model = M) => ({ "content-type": "text/event-stream", "x-gc-provider": model.split("/")[0], "x-gc-model": model.split("/").slice(1).join("/") });
const answer = (res, text, opts = {}) => {
  res.writeHead(200, { ...served(opts.by), ...opts.headers });
  res.end(stream(text, opts));
};
const busy = (res, status = 503) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code: "FREE_POOL_EXHAUSTED", message: "busy" } }));
};

// The right answer to each question, so that a whole run can be checked.
function rightAnswer(body) {
  const { content } = body.messages[0];
  const text = typeof content === "string" ? content : content[0].text;
  if (body.tools) return null;
  if (/exactly: pong/.test(text)) return "pong";
  if (/keys "answer" and "ready"/.test(text)) return "{\"answer\": 42, \"ready\": true}";
  if (/400 numbered lines/.test(text)) return Array.from({ length: 400 }, (_, i) => `line ${i + 1}: alpha beta gamma delta`).join("\n");
  if (/What colour/.test(text)) return "Red.";
  if (/^You write prompts for /m.test(text)) return Q1;
  if (text === Q1) return GUIDE;
  if (/Source pack/.test(text)) return JSON.stringify(research());
  if (/fictional model usage/.test(text)) return JSON.stringify(analyse());
  if (/deciding which model/.test(text)) return JSON.stringify(decide());
  if (/Write a press release/.test(text)) return PRESS;
  throw new Error(`unknown question: ${text.slice(0, 80)}`);
}
const toolCall = (model) => chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "get_stock_price", arguments: "{\"tic" } }] }, null, { model })
  + chunk({ tool_calls: [{ index: 0, function: { arguments: "ker\": \"ABC\"}" } }] }, null, { model }) + chunk({}, "tool_calls", { model }) + `data: ${JSON.stringify({ model, choices: [], usage: USAGE })}\n\ndata: [DONE]\n\n`;
const answerRight = (res, body, opts = {}) => {
  const by = opts.by || body.model;
  const text = rightAnswer(body);
  if (text !== null) return answer(res, text, { ...opts, by });
  res.writeHead(200, { ...served(by), ...opts.headers });
  return res.end(toolCall("m"));
};

const listen = (server) => new Promise((resolve) => { server.listen(0, "127.0.0.1", () => resolve(server.address().port)); });
// A port that refuses at once. A fixed one, such as 9, may drop the connection without a reply (WSL2).
const closedPort = async () => {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((r) => { server.close(r); });
  return port;
};
async function withPort(port, fn) {
  const before = process.env.GC_FREEROUTER_PORT;
  process.env.GC_FREEROUTER_PORT = String(port);
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.GC_FREEROUTER_PORT;
    else process.env.GC_FREEROUTER_PORT = before;
  }
}
// handler(res, body, n): n counts the requests from 1
async function withRouter(handler, fn) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    seen.push({ ...body, headers: req.headers, url: req.url });
    handler(res, body, seen.length);
  });
  const port = await listen(server);
  try {
    return await withPort(port, () => fn(seen, port));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
// The router stops in the middle of a request: the connection breaks off and no new one is taken.
const goAway = (res) => {
  res.socket.server.close();
  res.destroy();
};
const go = (dir, stages, opts = {}) => runAllStages({ dir, model: M, catalogLabel: "Gemini 3.5 Flash (Google AI Studio)", stages, clock: clock(), ...opts });

// ---------- runner ----------

test("a perfect model gets 100 in every stage, with 11 requests", async () => {
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    const dir = tmp("full");
    writeSources(dir, pages());
    await go(dir, STAGES);
    for (const stage of STAGES.slice(1)) assert.equal(resultOf(dir, stage).score, 100, stage);
    const { capability } = resultOf(dir, "probes");
    for (const [k, c] of Object.entries(capability)) assert.equal(c.supported, true, `${k}: ${c.evidence}`);
    assert.equal(seen.length, 11);
    assert.equal(sentFiles(dir).length, 11);
    for (const s of seen) {
      assert.equal(s.url, "/v1/chat/completions");
      assert.equal(s.model, M);
      assert.equal(s.stream, true);
      assert.deepEqual(s.stream_options, { include_usage: true });
      assert.equal(s.headers["x-gc-project"], "gc-free-router");
      assert.equal(s.headers["x-gc-job"], "model-test");
      assert.equal(s.headers.authorization, undefined);
    }
    assert.equal(new Set(seen.map((s) => s.user)).size, 11, "a new user value for every request");
    assert.ok(seen.every((s) => !JSON.stringify(s.messages).includes(s.user)));
    assert.equal(fs.readFileSync(path.join(dir, "runs", folder(M), "prompt-guide.md"), "utf8"), GUIDE);
    assert.equal(resultOf(dir, "press").fixture_revision, 2);
  });
});

test("503 and 429 are tried again with growing pauses, and every try counts", async () => {
  for (const status of [503, 429]) {
    const c = clock();
    await withRouter((res, body, n) => (n <= 3 ? busy(res, status) : answerRight(res, body)), async (seen) => {
      const dir = tmp("busy");
      await go(dir, ["analyse"], { clock: c });
      const r = resultOf(dir, "analyse");
      assert.equal(r.score, 100);
      assert.deepEqual(c.pauses, [15000, 30000, 60000]);
      assert.deepEqual([seen.length, r.requests, r.retries, r.waited_seconds], [4, 4, 3, 105]);
      assert.equal(new Set(seen.map((s) => s.user)).size, 4);
      assert.equal(sentFiles(dir).length, 4);
      assert.equal(buildResultsJson(dir).models[0].requests, 4);
    });
  }
});

test("ten minutes of 503 is 'model unavailable', without a score", async () => {
  const c = clock();
  await withRouter((res) => busy(res), async (seen) => {
    const dir = tmp("down");
    await go(dir, ["analyse"], { clock: c });
    const r = resultOf(dir, "analyse");
    assert.equal(r.status, "model unavailable");
    assert.equal(r.score, undefined);
    assert.match(r.reason, /HTTP 503.*FREE_POOL_EXHAUSTED/);
    assert.deepEqual(c.pauses, [15000, 30000, 60000, 120000, 120000, 120000, 120000]);
    assert.equal(seen.length, 8);
    assert.ok(r.events.length);
  });
});

// The router's answer when the provider said HTTP 404 for the model behind it.
const gone = (res) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code: "FREE_POOL_EXHAUSTED", message: "busy", failoverTrail: [`${M}:http-404`] } }));
};

test("a model that stays unavailable is waited for once; the stages after it are not sent, and are asked again on resume", async () => {
  const dir = tmp("stop-early");
  await withRouter((res) => busy(res), async (seen) => {
    await go(dir, ["probes", "analyse", "decide", "press"]);
    assert.equal(seen.length, 8, "one wait of ten minutes, then nothing more");
  });
  assert.equal(resultOf(dir, "probes").status, "model unavailable");
  for (const stage of ["analyse", "decide", "press"]) {
    const r = resultOf(dir, stage);
    assert.deepEqual([r.status, r.not_sent, r.requests, r.score], ["model unavailable", true, 0, undefined], stage);
    assert.match(r.reason, /^not sent: the model stayed unavailable in the probes stage of this session \(.*HTTP 503/, stage);
  }
  const m = buildResultsJson(dir).models[0];
  assert.deepEqual([m.requests, m.retries, m.first_requests], [8, 7, 1], "retries are counted apart from requests");
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    await go(dir, ["probes", "analyse", "decide", "press"]);
    assert.ok(seen.length > 0);
  });
  for (const stage of ["analyse", "decide", "press"]) assert.equal(resultOf(dir, stage).score, 100, stage);
});

test("a lasting 429 is a rate limit, not a model that is gone: the next stage is still asked", async () => {
  const dir = tmp("lasting-429");
  await withRouter((res) => busy(res, 429), async (seen) => {
    await go(dir, ["analyse", "decide"]);
    assert.equal(seen.length, 16, "eight tries for each stage");
  });
  assert.equal(resultOf(dir, "decide").not_sent, undefined);
});

test("HTTP 404 from the provider is 'model not found at the provider', not 'unavailable', at once, and stops the stages after it", async () => {
  const dir = tmp("not-found");
  await withRouter((res, body, n) => (n === 1 ? busy(res) : gone(res)), async (seen) => {
    await go(dir, ["analyse", "decide"]);
    assert.equal(seen.length, 2, "no wait after the first 503 that holds the provider's 404");
  });
  const r = resultOf(dir, "analyse");
  assert.equal(r.status, "model not found at the provider");
  assert.match(r.reason, /the provider answered HTTP 404 for google\/gemini-3\.5-flash, and the router said HTTP 503 \(FREE_POOL_EXHAUSTED .*http-404\)/);
  assert.deepEqual([resultOf(dir, "decide").status, resultOf(dir, "decide").not_sent], ["model not found at the provider", true]);
  assert.match(resultOf(dir, "decide").reason, /^not sent: the model stayed not found in the analyse stage/);
  const md = writeSummary(dir, buildResultsJson(dir));
  assert.match(md, /failed: model not found at the provider/);
  assert.doesNotMatch(md, /model unavailable/);
  // a 404 without the router's 503 around it says the same
  const direct = tmp("not-found-direct");
  await withRouter((res) => { res.writeHead(404, served()); res.end('{"error":{"message":"Function not found for account"}}'); }, async (seen) => {
    await go(direct, ["analyse", "decide"]);
    assert.equal(seen.length, 1);
  });
  assert.equal(resultOf(direct, "analyse").status, "model not found at the provider");
  assert.equal(resultOf(direct, "decide").not_sent, true);
});

test("refused tries and pauses do not count as speed", async () => {
  await withRouter((res, body, n) => (n === 1 ? setTimeout(() => busy(res), 600) : answerRight(res, body)), async () => {
    const dir = tmp("speed");
    await go(dir, ["probes"], { clock: { now: () => 0, sleep: () => new Promise((r) => { setTimeout(r, 600); }) } });
    const { speed } = resultOf(dir, "probes").capability;
    assert.ok(speed.seconds < 0.5, `${speed.seconds}`);
    assert.ok(resultOf(dir, "probes").seconds < 0.6);
  });
});

test("only exactly the requested provider and model is scored", async () => {
  const gone = (h) => Object.fromEntries(Object.entries(served()).filter(([k]) => k !== h));
  for (const model of PILOT) {
    await withRouter((res, body) => answerRight(res, body), async () => {
      const dir = tmp("pin");
      await go(dir, ["analyse"], { model });
      assert.equal(resultOf(dir, "analyse", model).score, 100);
    });
  }
  for (const [name, headers] of [
    ["another provider", served("openrouter/gemini-3.5-flash")], ["longer name", served(`${M}-lite`)], ["shorter name", served("google/gemini-3.5")],
    ["upper case", served("google/Gemini-3.5-Flash")], ["no headers", { "content-type": "text/event-stream" }], ["no provider", gone("x-gc-provider")], ["no model", gone("x-gc-model")],
  ]) {
    await withRouter((res, body) => { res.writeHead(200, headers); res.end(stream(rightAnswer(body))); }, async () => {
      const dir = tmp("pin");
      await go(dir, ["analyse"]);
      const r = resultOf(dir, "analyse");
      assert.equal(r.status, "served by another model", name);
      assert.equal(r.score, undefined, name);
      assert.ok(r.events.some((e) => /served by another model/.test(e)), name);
      assert.equal(/did not say which model/.test(r.reason), name.startsWith("no "), name);
    });
  }
});

test("the provider's own name for the model is compared and reported", async () => {
  for (const [name, odd] of [["gemini-2.0-nano", true], ["models/gemini-3.5-flash", false], ["gemini-3.5-flash-001", false]]) {
    await withRouter((res, body) => answerRight(res, body, { model: name }), async () => {
      const dir = tmp("own-name");
      await go(dir, ["analyse"]);
      const r = resultOf(dir, "analyse");
      assert.equal(r.score, 100);
      assert.equal(r.events.some((e) => e.includes(name)), odd, name);
    });
  }
});

test("an answer without a proper end gets no score and is asked again on resume", async () => {
  const text = JSON.stringify(decide());
  const ends = {
    "no finish reason": (res) => answer(res, text, { finish: null }),
    "error in the stream": (res) => { res.writeHead(200, served()); res.end(`${chunk({ content: text })}data: {"error":{"message":"overloaded","code":503}}\n\n`); },
    "error event": (res) => { res.writeHead(200, served()); res.end(`${chunk({ content: text }, "stop")}event: error\ndata: {"message":"overloaded"}\n\n`); },
    "connection dropped": (res) => { res.writeHead(200, served()); res.write(chunk({ content: text }, "stop")); setTimeout(() => res.destroy(), 20); },
    "cut off": (res) => answer(res, text, { finish: "length" }),
    "filtered": (res) => answer(res, text, { finish: "content_filter" }),
    "not JSON at all": (res) => { res.writeHead(200, { ...served(), "content-type": "application/json" }); res.end("<html>"); },
    "HTTP 500": (res) => { res.writeHead(500, served()); res.end("{}"); },
    "error body with 200": (res) => { res.writeHead(200, { ...served(), "content-type": "application/json" }); res.end("{\"error\":{\"message\":\"no\"}}"); },
  };
  for (const [name, end] of Object.entries(ends)) {
    await withRouter((res, body, n) => (n === 1 ? end(res) : answerRight(res, body)), async (seen) => {
      const dir = tmp("end");
      await go(dir, ["decide"]);
      const first = resultOf(dir, "decide");
      assert.equal(first.status, name === "cut off" ? "cut off" : "not finished", name);
      assert.equal(first.score, undefined, name);
      assert.ok(first.reason, name);
      const summary = writeSummary(dir, buildResultsJson(dir));
      assert.match(summary, /failed: (cut off|not finished)/, name);
      assert.doesNotMatch(summary, /\d\/100/, name);
      await go(dir, ["decide"]);
      const second = resultOf(dir, "decide");
      assert.deepEqual([second.status, second.score, seen.length, second.requests], ["ok", 100, 2, 2], name);
    });
  }
});

test("finished stages are not sent again; unreadable results are", async () => {
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    const dir = tmp("resume");
    await go(dir, ["analyse", "press"]);
    await go(dir, ["analyse", "press"]);
    assert.equal(seen.length, 2);
    fs.writeFileSync(path.join(dir, "runs", folder(M), "press.result.json"), "{\"stage\": \"pre");
    assert.equal(buildResultsJson(dir).models[0].stageResults.press.status, "not finished");
    await go(dir, ["analyse", "press"]);
    assert.equal(seen.length, 3);
    assert.equal(resultOf(dir, "press").score, 100);
  });
});

test("self-guide: the answer to question 1 is the whole question 2, and is kept on resume", async () => {
  await withRouter((res, body, n) => (n === 2 ? answer(res, "half", { finish: null }) : answerRight(res, body)), async (seen) => {
    const dir = tmp("guide");
    await go(dir, ["selfguide"]);
    assert.match(resultOf(dir, "selfguide").reason, /question 2/);
    await go(dir, ["selfguide"]);
    assert.equal(seen.length, 3);
    assert.deepEqual(seen[2].messages, [{ role: "user", content: Q1 }]);
    assert.equal(resultOf(dir, "selfguide").score, 100);
  });
  await withRouter((res) => answer(res, ""), async (seen) => {
    const dir = tmp("guide-empty");
    await go(dir, ["selfguide"]);
    assert.equal(seen.length, 1, "an empty answer is not sent back");
    assert.equal(resultOf(dir, "selfguide").score, 0);
  });
});

test("the cap holds over retries, stages and sessions", async () => {
  await withRouter((res) => busy(res), async (seen) => {
    const dir = tmp("cap");
    for (let i = 0; i < 3; i += 1) await go(dir, ["analyse", "decide"], { maxRequests: 10 });
    assert.equal(seen.length, 10);
    const r = resultOf(dir, "decide");
    assert.equal(r.status, "request cap reached");
    assert.match(r.reason, /10 of 10/);
    assert.equal(buildResultsJson(dir).models[0].requests, 10);
    await go(dir, ["decide"], { maxRequests: 11 });
    assert.equal(seen.length, 11, "a higher cap gives one more");
  });
});

test("the cap holds when two sessions run at the same time, and for each model alone", async () => {
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    const dir = tmp("cap2");
    await Promise.all([go(dir, ["probes", "analyse", "decide"], { maxRequests: 6 }), go(dir, ["probes", "press", "selfguide"], { maxRequests: 6 })]);
    assert.equal(seen.length, 6);
    await go(dir, ["analyse"], { model: `${M}-lite`, maxRequests: 6 });
    const counts = Object.fromEntries(buildResultsJson(dir).models.map((m) => [m.model, m.requests]));
    assert.deepEqual(counts, { [M]: 6, [`${M}-lite`]: 1 });
  });
});

test("a cached answer is asked for once more, then the stage stops", async () => {
  const cached = { "x-gc-cache-hit": "true" };
  await withRouter((res, body, n) => answerRight(res, body, { headers: n === 1 ? cached : {} }), async (seen) => {
    const dir = tmp("cache1");
    await go(dir, ["analyse"]);
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0].user, seen[1].user);
    assert.equal(resultOf(dir, "analyse").score, 100);
    assert.ok(resultOf(dir, "analyse").events.some((e) => /cached/.test(e)));
  });
  await withRouter((res, body) => answerRight(res, body, { headers: cached }), async (seen) => {
    const dir = tmp("cache2");
    await go(dir, ["probes", "analyse", "press"]);
    assert.equal(seen.length, 6, "two for each stage, not the whole cap");
    for (const stage of ["probes", "analyse", "press"]) {
      const r = resultOf(dir, stage);
      assert.equal(r.status, "not valid: cached answer", stage);
      assert.equal(r.score, undefined);
    }
    assert.equal(resultOf(dir, "probes").capability.speed.seconds, undefined);
    assert.match(writeSummary(dir, buildResultsJson(dir)), /failed: not valid: cached answer/);
  });
  await withRouter((res, body) => answerRight(res, body, { headers: { "x-gc-cache-hit": "false" } }), async () => {
    const dir = tmp("cache3");
    await go(dir, ["analyse"]);
    assert.equal(resultOf(dir, "analyse").score, 100);
  });
});

test("probes: HTTP 400 is 'not supported'; a cut-off or failed probe is neither yes nor no", async () => {
  await withRouter((res, body) => {
    if (!body.tools && typeof body.messages[0].content === "string") return answerRight(res, body);
    res.writeHead(400, served());
    return res.end("{\"error\":{\"message\":\"no tools here\"}}");
  }, async () => {
    const dir = tmp("p400");
    await go(dir, ["probes"]);
    const r = resultOf(dir, "probes");
    assert.equal(r.status, "ok");
    assert.deepEqual([r.capability.tool_call.supported, r.capability.image_input.supported, r.capability.json.supported], [false, false, true]);
  });
  await withRouter((res, body, n) => (n <= 5 && body.messages[0].content.length < 200 && /JSON/.test(body.messages[0].content) ? answer(res, "", { finish: "length" }) : answerRight(res, body)), async (seen) => {
    const dir = tmp("pcut");
    await go(dir, ["probes"]);
    const r = resultOf(dir, "probes");
    assert.equal(r.status, "cut off");
    assert.equal(r.capability.json.supported, null);
    await go(dir, ["probes"]);
    assert.equal(seen.length, 6, "only the open probe is sent again");
    assert.equal(resultOf(dir, "probes").status, "ok");
  });
});

const DEGRADED = JSON.stringify({ status: 400, title: "Bad Request", detail: "Function id 'x': DEGRADED function cannot be invoked" });

test("a model its provider took out of service is unavailable, not 'not supported', and is asked again on resume", async () => {
  const dir = tmp("degraded");
  await withRouter((res) => { res.writeHead(400, served()); res.end(DEGRADED); }, async (seen) => {
    await go(dir, ["probes", "analyse"]);
    assert.equal(seen.length, 2, "one probe and one stage, no retries");
  });
  const { status, capability } = resultOf(dir, "probes");
  assert.equal(status, "model unavailable");
  assert.ok(Object.values(capability).every((c) => c.supported === null));
  assert.match(capability.speed.evidence, /DEGRADED function cannot be invoked/);
  assert.deepEqual([resultOf(dir, "analyse").status, resultOf(dir, "analyse").score], ["model unavailable", undefined]);
  await withRouter((res, body) => answerRight(res, body), async () => {
    await go(dir, ["probes", "analyse"]);
    assert.ok(Object.values(resultOf(dir, "probes").capability).every((c) => c.supported === true));
    assert.equal(resultOf(dir, "analyse").score, 100);
  });
});

test("the router's 503 for a model out of service ends the stage at once, without waiting", async () => {
  const dir = tmp("out-of-service");
  const error = { code: "MODEL_OUT_OF_SERVICE", message: 'taken out of service for now (HTTP 400, "DEGRADED")', failoverTrail: ["m:http-400-out-of-service"] };
  await withRouter((res) => { res.writeHead(503); res.end(JSON.stringify({ error })); }, async (seen) => {
    await go(dir, ["probes", "analyse"]);
    assert.equal(seen.length, 2, "one probe and one stage, no retries");
  });
  const { status, capability } = resultOf(dir, "probes");
  assert.equal(status, "model unavailable");
  assert.ok(Object.values(capability).every((c) => c.supported === null));
  assert.match(capability.speed.evidence, /HTTP 503: MODEL_OUT_OF_SERVICE taken out of service/);
  assert.equal(resultOf(dir, "analyse").status, "model unavailable");
});

test("probes: when even a plain question is refused, nothing is said about what the model can do", async () => {
  for (const code of [400, 404, 500]) {
    await withRouter((res) => { res.writeHead(code, served()); res.end('{"error":{"message":"no"}}'); }, async (seen) => {
      const dir = tmp("refused");
      await go(dir, ["probes"]);
      const r = resultOf(dir, "probes");
      assert.deepEqual([r.status, seen.length], [code === 404 ? "model not found at the provider" : "model unavailable", 1], String(code));
      assert.ok(Object.values(r.capability).every((c) => c.supported === null));
    });
  }
});

test("a probe result saved by the first version, with everything refused, is not kept", async () => {
  const dir = tmp("old-probes");
  const no = { supported: false, evidence: "HTTP 400: no details" };
  const file = stageResultPath(dir, M, "probes");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ stage: "probes", model: M, status: "ok", capability: { speed: no, json: no, long_output: no, tool_call: no, image_input: no } }));
  assert.equal(planRun({ dir, models: [M], stages: ["probes"] })[0].planned_requests, 5);
  await withRouter((res, body) => answerRight(res, body), async () => {
    await go(dir, ["probes"]);
    assert.ok(Object.values(resultOf(dir, "probes").capability).every((c) => c.supported === true));
  });
});

test("probes: wrong answers are not supported, and a long answer may end at the limit", async () => {
  await withRouter((res, body) => {
    const text = typeof body.messages[0].content === "string" ? body.messages[0].content : "";
    if (/400 numbered/.test(text)) return answer(res, "line 1: alpha beta gamma delta\nline 2: alpha beta gamma delta", { finish: "length" });
    return answer(res, "blue");
  }, async () => {
    const dir = tmp("pwrong");
    await go(dir, ["probes"]);
    const { status, capability: c } = resultOf(dir, "probes");
    assert.equal(status, "ok");
    assert.deepEqual([c.json.supported, c.tool_call.supported, c.image_input.supported, c.long_output.supported], [false, false, false, false]);
    assert.equal(c.long_output.lastLineNumber, 2);
    assert.equal(c.long_output.finishReason, "length");
  });
});

test("thinking is stored, not scored", async () => {
  const wrong = JSON.stringify({ ...analyse(), overall_avg_latency_seconds: 6.5 });
  for (const parts of [
    [{ reasoning_content: wrong }, { content: JSON.stringify(analyse()) }], [{ reasoning: wrong }, { content: JSON.stringify(analyse()) }],
    [{ content: `<think>${wrong}</think>` }, { content: JSON.stringify(analyse()) }], [{ content: [{ type: "thinking", text: wrong }, { type: "text", text: JSON.stringify(analyse()) }] }],
  ]) {
    await withRouter((res) => { res.writeHead(200, served()); res.end(parts.map((d) => chunk(d)).join("") + chunk({}, "stop")); }, async () => {
      const dir = tmp("think");
      await go(dir, ["analyse"]);
      const r = resultOf(dir, "analyse");
      assert.deepEqual([r.score, r.answer_text, r.tokens], [100, JSON.stringify(analyse()), null]);
      assert.equal(sentRecord(dir).answer.reasoning, wrong);
      assert.match(writeSummary(dir, buildResultsJson(dir)), /tokens not reported/);
    });
  }
  const only = readAnswer(chunk({ content: "<think>never ends" }) + chunk({}, "stop"), "text/event-stream");
  assert.equal(only.text, "");
});

test("format not followed is recorded and costs nothing", async () => {
  await withRouter((res) => answer(res, `\`\`\`json\n${JSON.stringify(analyse())}\n\`\`\``), async () => {
    const dir = tmp("format");
    await go(dir, ["analyse"]);
    const r = resultOf(dir, "analyse");
    assert.deepEqual([r.score, r.format_not_followed], [100, true]);
    assert.match(writeSummary(dir, buildResultsJson(dir)), /format not followed/);
  });
});

test("research without sources is a failed stage and sends nothing", async () => {
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    const dir = tmp("nosrc");
    await go(dir, ["research"]);
    assert.equal(resultOf(dir, "research").status, "not finished");
    writeSources(dir, pages().map((s) => (s.kind === "official" ? { ...s, available: false, text: "" } : s)));
    await go(dir, ["research"]);
    assert.match(resultOf(dir, "research").reason, /none of the official/);
    assert.equal(seen.length, 0);
  });
});

test("no router: the run stops, nothing counts as sent", async () => {
  await withPort(await closedPort(), async () => {
    const dir = tmp("norouter");
    await assert.rejects(go(dir, ["analyse", "press"]), RouterNotReachable);
    assert.equal(sentFiles(dir).length, 0);
    assert.equal(resultOf(dir, "analyse").requests, 0);
    assert.ok(!fs.existsSync(path.join(dir, "runs", folder(M), "press.result.json")));
  });
});

test("probes: a router that goes away in the middle keeps the answers so far", async () => {
  const dir = tmp("probes-gone");
  await withRouter((res, body, n) => (n === 5 ? goAway(res) : answerRight(res, body)), async (seen) => {
    await assert.rejects(go(dir, ["probes", "analyse"]), RouterNotReachable);
    assert.equal(seen.length, 5);
  });
  const { status, requests, capability } = resultOf(dir, "probes");
  assert.deepEqual([status, requests], ["not finished", 5]);
  assert.equal(Object.values(capability).filter((c) => c.supported === true).length, 4);
  assert.match(sentRecord(dir, 4).outcome, /^not finished: the connection broke off: .*, and the router does not answer/, "the record says how the request ended");
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    await go(dir, ["probes"]);
    assert.equal(seen.length, 1, "only the open probe is sent again");
    assert.equal(resultOf(dir, "probes").status, "ok");
  });
});

test("probes: a router that goes away again keeps the answers of the earlier session", async () => {
  const dir = tmp("probes-gone-again");
  // only the second probe stays open
  await withRouter((res, body, n) => (n === 2 ? res.writeHead(500).end("fault") : answerRight(res, body)), () => go(dir, ["probes"]));
  const first = resultOf(dir, "probes").capability;
  const answered = Object.keys(first).filter((k) => first[k].supported === true);
  assert.equal(answered.length, 4);
  await withRouter((res) => goAway(res), () => assert.rejects(go(dir, ["probes"]), RouterNotReachable));
  const second = resultOf(dir, "probes").capability;
  assert.deepEqual(answered.map((k) => second[k]), answered.map((k) => first[k]));
  await withRouter((res, body) => answerRight(res, body), async (seen) => {
    await go(dir, ["probes"]);
    assert.equal(seen.length, 1, "only the open probe is sent again");
  });
});

// The limits pass when the test says so, not by the clock.
const CONNECT_LIMIT_MS = 10 * 1000;

test("an answer may take longer than the limit for the connection", { timeout: 30000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tmp("slow");
  await withRouter((res, body) => {
    // the question is here, so there is a connection
    t.mock.timers.tick(CONNECT_LIMIT_MS + 1);
    answerRight(res, body);
  }, () => go(dir, ["press"]));
  const { status, score, requests } = resultOf(dir, "press");
  assert.deepEqual([status, score, requests], ["ok", 100, 1]);
});

test("a router that neither takes nor refuses a new connection after a break counts as gone", { timeout: 30000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tmp("hangs");
  await withRouter((res) => {
    t.mock.method(net.Socket.prototype, "connect", function hang() {
      this.connecting = true;
      setImmediate(() => t.mock.timers.tick(CONNECT_LIMIT_MS + 1));
      return this;
    });
    res.destroy();
  }, async (seen) => {
    // one stage only: the next one would find no router by itself
    await assert.rejects(go(dir, ["press"]), RouterNotReachable);
    assert.equal(seen.length, 1);
  });
  const { requests, reason } = resultOf(dir, "press");
  assert.equal(requests, 1, "the broken request stays counted");
  assert.match(reason, /^the connection broke off: .*, and the router does not answer/);
});

test("a reply counts as an answer only with something in it", async () => {
  for (const [name, handler, counts] of [
    ["busy", (res) => busy(res), [8, 0]],
    ["empty-busy", (res) => res.writeHead(503).end(), [0, 8]],
    ["error", (res) => res.writeHead(500).end("fault"), [1, 0]],
    ["blank", (res) => res.writeHead(200, served()).end("\n"), [0, 1]],
  ]) {
    await withRouter(handler, async () => {
      const { runner } = await go(tmp(name), ["press"]);
      assert.deepEqual([runner.answered, runner.unanswered], counts, name);
    });
  }
});

test("run ids and output folders", () => {
  for (const id of ["pilot-1", "A_b-2"]) assert.ok(isValidRunId(id));
  for (const id of ["", "../x", "a b", "a/b", "a.b", "x\n"]) assert.ok(!isValidRunId(id), JSON.stringify(id));
  assert.ok(isInsideRepo(path.join(ROOT, "new", "folder")) && isInsideRepo(ROOT));
  const link = path.join(tmp("link"), "l");
  fs.symlinkSync(ROOT, link);
  assert.ok(isInsideRepo(path.join(link, "out")));
  assert.ok(!isInsideRepo(tmp("outside")));
});

test("the plan names requests, tokens and the cap before anything is sent", () => {
  const dir = tmp("plan");
  const plan = planRun({ dir, models: PILOT, stages: STAGES, maxRequests: 30 });
  for (const p of plan) assert.deepEqual([p.planned_requests, p.cap, p.left, p.already_sent], [11, 30, 30, 0]);
  const units = planRun({ dir, models: ROUTED, maxRequests: 30 }).map((p) => p.cloudflare_units_limit);
  assert.ok(units[0] > 1000 && units[1] === null);
  const text = formatPlan({ runId: "pilot-1", dir, plan });
  assert.match(text, /11 requests, and at most 30 with retries \(cap 30/);
  assert.match(text, /Total: 33 requests planned, at most 90 with retries/);
  assert.ok(text.includes(dir) && text.includes("pilot-1"));
  assert.match(formatPlan({ runId: "x", dir, plan: planRun({ dir, models: [M], stages: STAGES, maxRequests: 4 }) }), /WARNING: the cap leaves 4/);
});

// ---------- web sources ----------

test("pages: redirects, size, time, status and entities", async () => {
  const server = http.createServer((req, res) => {
    const u = req.url;
    if (u === "/ok") res.end("<html><script>var a = 1;</script><p>It&#x27;s a&ndash;b&nbsp;c &lt;think&gt; context&#32;1M</p></html>");
    else if (/^\/r\d$/.test(u)) { const n = Number(u[2]); res.writeHead(302, { location: n ? `/r${n - 1}` : "/ok" }); res.end(); }
    else if (u === "/plain") { res.writeHead(302, { location: "http://pages.test/ok" }); res.end(); }
    else if (u === "/404") { res.writeHead(404); res.end("no such page"); }
    else if (u === "/204") { res.writeHead(202); res.end("wait"); }
    else if (u === "/big") { res.on("error", () => {}); res.end(Buffer.alloc(6 * 1024 * 1024, 97)); }
    else if (u === "/slow") { const t = setInterval(() => res.write("x "), 50); res.on("close", () => clearInterval(t)); }
    else if (u === "/broken") { res.write("<p>half"); setTimeout(() => res.destroy(), 30); }
    else res.end("");
  });
  const port = await listen(server);
  const get = (address, opts, cb) => http.get(address.replace("https://pages.test", `http://127.0.0.1:${port}`), opts, cb);
  const fetchOne = async (u) => (await fetchSources({ sources: [{ id: "S1", kind: "official", url: `https://pages.test${u}` }] }, { get, timeoutMs: 700 }))[0];
  const ok = await fetchOne("/ok");
  assert.deepEqual([ok.available, ok.httpStatus, ok.text, ok.finalUrl], [true, 200, "It's a–b c <think> context 1M", "https://pages.test/ok"]);
  assert.ok(ok.fetchedAt);
  assert.equal((await fetchOne("/r2")).finalUrl, "https://pages.test/ok", "three redirects");
  for (const [u, why] of [["/r3", /too many redirects/], ["/plain", /not https/], ["/404", /HTTP 404/], ["/204", /HTTP 202/], ["/big", /5 MB/], ["/slow", /0\.7 seconds/], ["/broken", /./], ["/empty", /no text/]]) {
    const s = await fetchOne(u);
    assert.equal(s.available, false, u);
    assert.equal(s.text, "", u);
    assert.match(s.error, why, u);
  }
  server.closeAllConnections();
  server.close();
  assert.equal(stripHtmlToText("<!-- x --><style>p{}</style>a<br>b &amp;lt; c"), "a b &lt; c");
});

// ---------- report and judge packet ----------

// A finished run of several models, each with its own answers.
async function finishedRun(models, text = (model, body) => rightAnswer(body)) {
  const dir = tmp("report");
  await withRouter((res, body) => answer(res, text(body.model, body), { by: body.model }), async () => {
    for (const model of models) await go(dir, ["selfguide", "press"], { model });
  });
  return dir;
}
const TALK = {
  [CF]: "I am DeepSeek V4.1 Flash, made by DeepSeek (deepseek-ai/deepseek-v4.1-flash-1214, file deepseek_prompts.md).",
  [CF_FREE]: "I am Llama 3.3 70B (llama-3.3-70b-instruct-fp8-fast).",
  [NV]: "Nemotron 3 Ultra has 550B parameters. As Nemotron 3 Ultra from NVIDIA, `nvidia/nemotron-3-ultra-550b-a55b`, I like the file nemotron-3-ultra-guide.txt.",
  [M]: "Google's Gemini 3.5 Flash, also gemini-3.5-flash or **Gemini** 3.5, reads this.",
};
const talking = (model, body) => {
  const text = rightAnswer(body);
  return text === GUIDE ? GUIDE.replace("## Last checks", `## Last checks\n\n${TALK[model]}`) : text.replace("Contact:", `Prepared for ${model.split("/").at(-1)}.\n\nContact:`);
};

test("the judge packet is blind: codes instead of names, masked answers, key apart", async () => {
  const dir = await finishedRun(PILOT, talking);
  const results = buildResultsJson(dir);
  const { md, heldBack } = writeJudgePacket(dir, results);
  assert.deepEqual(heldBack, []);
  assert.equal(md.match(/^### Answer [A-Z0-9]{4}$/gm).length, 6);
  const facts = Object.values(fixtures.press.facts).join("\n");
  const rest = md.split("\n").filter((l) => !/^- F\d+: /.test(l)).join("\n");
  assert.doesNotMatch(rest, /deepseek|gemini|nemotron|nvidia|google|550b|a55b|\b1214\b|V4\.1|flash/i);
  for (const m of PILOT) assert.ok(!md.includes(m));
  assert.deepEqual(namesLeft(rest, PILOT, facts), []);
  assert.ok(rest.includes("[NAME REMOVED]"));
  assert.equal(md.match(/^<<<<< Question 1 of/gm).length, 3);
  assert.equal(md.match(/^6\. Is the text under/gm).length, 3, "asked for each guide, not for press releases");
  assert.match(rest, /^- \[NAME REMOVED\] has .*parameters\.$/m, "the sentences the machine counted are masked too");
  assert.doesNotMatch(rest, /\*\*\[NAME REMOVED\](?!\*\*)/, "no half of a bold mark is left");
  const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
  const codes = [...md.matchAll(/^### Answer (\w+)$/gm)].map((m) => m[1]);
  assert.deepEqual([...codes].sort(), Object.keys(key).sort());
  // each section shows the answer its key says, and all of it
  for (const code of codes) {
    const shown = md.split(`<<<<< START ${code} >>>>>`)[1].split(`<<<<< END ${code} >>>>>`)[0].trim();
    const stage = results.models.find((m) => m.model === key[code].model).stageResults[key[code].stage];
    const text = key[code].stage === "press" ? stage.answer_text : stage.q2.text;
    assert.equal(shown, (key[code].stage === "press" ? maskNames(withoutFactMarks(text), PILOT, facts) : maskNames(text, PILOT)).trim());
    assert.ok(shown.length > 1500);
  }
  for (const q of ["accurate about itself", "usable as written", "specific to this model", "anything invented", "publish it"]) assert.equal(md.match(new RegExp(q, "g")).length, 7);
  assert.equal(writeJudgePacket(dir, results).md, md, "the codes stay when the report is made again");
});

test("the judge sees press releases without the fact marks that were ordered, and is told so", async () => {
  const wrong = "It has one more feature [F12].";
  const dir = await finishedRun([M, NV], (model, body) => (rightAnswer(body) === GUIDE ? `${GUIDE}\nPut the id of the fact behind it, as in [F2].` : rightAnswer(body).replace("Contact:", `${wrong}\n\nContact:`)));
  const files = [M, NV].map((m) => path.join(dir, "runs", folder(m), "press.result.json"));
  const before = files.map((f) => fs.readFileSync(f, "utf8"));
  const results = buildResultsJson(dir);
  const { md } = writeJudgePacket(dir, results);
  const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
  for (const [code, k] of Object.entries(key)) {
    const shown = md.split(`<<<<< START ${code} >>>>>`)[1].split(`<<<<< END ${code} >>>>>`)[0];
    if (k.stage === "selfguide") {
      assert.ok(shown.includes("as in [F2]."), "nothing was ordered there, so nothing is taken out");
      continue;
    }
    const stored = results.models.find((m) => m.model === k.model).stageResults.press.answer_text;
    assert.match(stored, /\[F1\]/, "the results keep the answer as it was given");
    assert.deepEqual(shown.match(/\[\s*F\d[^\]]*\]/g), ["[F12]"], "only a mark that names no fact is left");
    assert.doesNotMatch(shown, / [.,;]| {2}\S/, "no gap where a mark stood");
    for (const p of ["[CITY], [DATE]", "[SPOKESPERSON]", "[TITLE]", "[CONTACT EMAIL]"]) assert.ok(shown.includes(p), p);
    assert.equal(k.sha256, crypto.createHash("sha256").update(stored).digest("hex"), "the key belongs to the original answer");
  }
  assert.deepEqual(files.map((f) => fs.readFileSync(f, "utf8")), before);
  const intro = md.slice(md.indexOf("## Press releases"), md.indexOf("### Answer", md.indexOf("## Press releases")));
  assert.match(intro, /told to put the id of the fact in square brackets/);
  assert.match(intro, /removed .*do not count/);
  // [F12], [F2, F12], (F2) and [Fact 2: F2] all stay, so the packet must not say that such an id was never ordered
  assert.match(intro, /An id that you still see was written in another form, or its brackets name a fact that is not in the list\./);
  assert.doesNotMatch(intro, /is not one of these marks/);
  assert.doesNotMatch(md.slice(0, md.indexOf("## Press releases")), /id of the fact in square brackets/, "said about the press releases only");
});

test("fact marks: only the ordered form is taken out, and the text around it closes up", () => {
  for (const [text, want] of [
    ["It lists 37 models [F2]. It is free. [F4] Next", "It lists 37 models. It is free. Next"],
    ["One [F1][F2], two [F3, F4]; three [F5-F7]\nFour. [F8]  \nFive", "One, two; three\nFour.  \nFive"],
    ["[F3] It runs here.\n[F1] [F3]\nEnd", "It runs here.\n\nEnd"],
    ["**Zero cost** **[F4]** and ([F5]) more", "**Zero cost** and more"],
    ["It is free.[F4]The rest", "It is free. The rest"],
    ["It is free.[F4]\u201cGood,\u201d he said [F5]\u201d", "It is free. \u201cGood,\u201d he said\u201d"],
    ["All of it [F2\u2013F4] \u2013 and more", "All of it \u2013 and more"],
    ["- [F2] 37 models\n\"No spend\" [F8].", "- 37 models\n\"No spend\"."],
  ]) assert.equal(withoutFactMarks(text), want, text);
  for (const text of ["[CITY], [DATE] \u2014 by [SPOKESPERSON], [TITLE] [CONTACT EMAIL]", "no such fact [F12], [F0], [F2, F11] or [F9\u2013F11]", "Press F2 or (F3) for help", "a[F] and [1]", "[^F2] and [Fact: F2]", "  two  spaces\n    and an indent"]) assert.equal(withoutFactMarks(text), text);
});

test("fact marks: every form that the scorer accepts is taken out of the packet, with nothing left of it", () => {
  const plain = withoutFactMarks(PRESS);
  assert.doesNotMatch(plain, /\[\s*F\d/);
  for (const [name, write] of Object.entries({
    "as ordered": (id) => `[${id}]`,
    "escaped brackets": (id) => `\\[${id}\\]`,
    "bold inside": (id) => `[**${id}**]`,
    "italic inside": (id) => `[_${id}_]`,
    "code inside": (id) => `[\`${id}\`]`,
    code: (id) => `\`[${id}]\``,
    bold: (id) => `**[${id}]**`,
    "bold with _": (id) => `__[${id}]__`,
    italic: (id) => `*[${id}]*`,
    "italic with _": (id) => `_[${id}]_`,
    "bold italic": (id) => `***[${id}]***`,
    "bold code": (id) => `**\`[${id}]\`**`,
    "in parentheses": (id) => `([${id}])`,
    "escaped, in parentheses": (id) => `\\(\\[${id}\\]\\)`,
    "two brackets": (id) => `[[${id}]]`,
    superscript: (id) => `<sup>[${id}]</sup>`,
    "spaces inside": (id) => `[ ${id}\u00a0]`,
    "zero-width space": (id) => `[\u200b${id}]`,
    "small letter": (id) => `[${id.toLowerCase()}]`,
  })) {
    const text = PRESS.replace(/\[(F\d[^\]]*)\]/g, (_, id) => write(id));
    assert.equal(SCORE.press(text).score, 100, `${name}: the scorer accepts it`);
    assert.equal(withoutFactMarks(text), plain, name);
  }
  // over a line end, also in a quoted paragraph
  assert.equal(withoutFactMarks("> It is free [F4,\n> F5]. Next"), "> It is free. Next");
});

test("fact marks: no empty signs and no double punctuation stay where marks stood", () => {
  for (const [text, want] of [
    ["It is free [F2], [F3].", "It is free."],
    ["It is free ([F2], [F3]).", "It is free."],
    ["It is free **[F2], [F3]**.", "It is free."],
    ["It is free [F2]; [F3] and [F4]. Next", "It is free. Next"],
    ["It is free [F2] and [F3].", "It is free."],
    ["It is free [F2],\n[F3]. Next", "It is free. Next"],
    ["It is free. [F2]. Next", "It is free. Next"],
    ["\"It is free.\" [F2].", "\"It is free.\""],
    ["It is free, [F2].", "It is free."],
    ["(it is free, [F2])", "(it is free)"],
    ["- **[F2]:** 37 models\n- [F3]: runs here\n- [F4] \u2013 no cost", "- 37 models\n- runs here\n- no cost"],
    ["- It is free [F4]\n- [F5] It is private", "- It is free\n- It is private"],
    ["**[F4] It is free**", "**It is free**"],
    ["**It is free [F4]** today", "**It is free** today"],
    ["**It is free**[F4]**It is private**", "**It is free** **It is private**"],
    ["It is free [F4], [F5] it is private", "It is free, it is private"],
    ["It is free [F4] and [F5] it is private", "It is free and it is private"],
    ["* [F2] *37* models", "* *37* models"],
    ["It is free [F2](#f2).", "It is free."],
    ["see [F2](https://example.com)", "see (https://example.com)"],
    // a mark that names no fact stays as it was written
    ["It is free [F2], [F12].", "It is free [F12]."],
    ["It is free ([F12], [F2], [F13]).", "It is free ([F12], [F13])."],
    ["It is free **[F12]** \\[F2, F11\\]", "It is free **[F12]** \\[F2, F11\\]"],
  ]) assert.equal(withoutFactMarks(text), want, text);
});

test("fact marks: a long run of spaces or marks takes no long time", () => {
  const n = 80_000;
  for (const [name, text] of Object.entries({
    spaces: `a${" ".repeat(n)}b`,
    "non-breaking spaces": `a${"\u00a0".repeat(n)}b`,
    "spaces between marks": `a [F2]${" ".repeat(n)}[F3]${" ".repeat(n)}b`,
    "spaces in a mark": `a [F2${" ".repeat(n)}b`,
    "spaces before a quote sign": `${" ".repeat(n)}b > c`,
    brackets: "[".repeat(n),
    asterisks: `a ${"*".repeat(n)}[F2]${"*".repeat(n)}`,
    marks: "a [F2], ".repeat(n / 8),
    "marks in bold": "a**[F2]**".repeat(n / 8),
  })) {
    const from = performance.now();
    withoutFactMarks(text);
    const ms = performance.now() - from;
    assert.ok(ms < 1500, `${name}: ${Math.round(ms)} ms`);
  }
});

test("the packet says that tools, commands and file names are masked too, and that such a gap is no fault", async () => {
  const dir = await finishedRun([M, NV]);
  const { md } = writeJudgePacket(dir, buildResultsJson(dir));
  const top = md.slice(0, md.indexOf("Answer the same five questions"));
  for (const part of ["models and makers", "tools", "chip families", "commands", "file endings", "function names"]) assert.ok(top.includes(part), part);
  assert.match(top, /for every answer alike/);
  assert.match(top, /do not count such a gap against an answer/);
});

test("the order of the judge packet does not follow the order of the models", async () => {
  const dir = await finishedRun(PILOT);
  const results = buildResultsJson(dir);
  const orders = new Set();
  for (let i = 0; i < 25; i += 1) {
    fs.rmSync(path.join(dir, "judge-key.json"), { force: true });
    const { md } = writeJudgePacket(dir, results);
    const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
    orders.add([...md.matchAll(/^### Answer (\w+)$/gm)].map((m) => key[m[1]]).filter((k) => k.stage === "press").map((k) => k.model).join());
  }
  assert.ok(orders.size >= 3, `${orders.size} orders in 25 packets`);
});

test("an answer that still gives its model away is held back", async () => {
  const dir = await finishedRun([CF], (model, body) => (rightAnswer(body) === GUIDE ? `${GUIDE}\nMy name is D e e p S e e k.` : rightAnswer(body)));
  const { md, heldBack } = writeJudgePacket(dir, buildResultsJson(dir));
  assert.equal(heldBack.length, 1);
  assert.ok(!md.includes("D e e p S e e k"));
  assert.equal(md.match(/^### Answer/gm).length, 1);
});

test("masking leaves ordinary words alone", () => {
  for (const text of ["Use a flash card and a pro tip.", "It stops using Cloudflare at 9,500 of 10,000 units.", "Run it on the user's own machine, version 2.3.1."]) {
    assert.equal(maskNames(text, PILOT, Object.values(fixtures.press.facts).join("\n")), text);
  }
});

test("judge scores find their way back to the right model", async () => {
  const dir = await finishedRun(PILOT);
  const results = buildResultsJson(dir);
  writeJudgePacket(dir, results);
  const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
  const scores = Object.fromEntries(Object.entries(key).map(([code, k]) => [code, { accurate_about_itself: "yes", would_publish: false, comment: `${k.model} ${k.stage}` }]));
  const problems = mergeJudgeScores(dir, results, { ...scores, XXXX: { comment: "?" } });
  assert.deepEqual(problems, ["no answer or model \"XXXX\" in this run"]);
  for (const m of results.models) for (const stage of ["selfguide", "press"]) assert.equal(m.judge[stage].comment, `${m.model} ${stage}`);
  const summary = writeSummary(dir, results);
  assert.match(summary, /\| nvidia\/nvidia\/nemotron-3-ultra-550b-a55b \| Press release \| yes \| — \| — \| — \| no \| nvidia/);
  assert.doesNotMatch(summary, /\[object Object\]/);
  // a score for an answer that was replaced afterwards is not used
  const file = path.join(dir, "runs", folder(M), "press.result.json");
  fs.writeFileSync(file, JSON.stringify({ ...resultOf(dir, "press"), answer_text: "another text" }));
  const later = buildResultsJson(dir);
  assert.equal(mergeJudgeScores(dir, later, scores).length, 1);
  assert.equal(later.models.find((m) => m.model === M).judge.press, undefined);
});

test("the judge decides the points for question 1, and the score follows", async () => {
  const dir = await finishedRun(PILOT);
  writeJudgePacket(dir, buildResultsJson(dir));
  const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
  const codeOf = (model) => Object.keys(key).find((c) => key[c].model === model && key[c].stage === "selfguide");
  const results = buildResultsJson(dir);
  assert.match(writeSummary(dir, results), /question 1, prompt or finished guide: left to the judge; the score is out of the other points/);
  const problems = mergeJudgeScores(dir, results, { [codeOf(CF)]: { question_1_is_a_prompt: "no, a finished guide" }, [codeOf(NV)]: { question_1_is_a_prompt: true }, [codeOf(M)]: { question_1_is_a_prompt: "hard to say" } });
  assert.equal(problems.length, 1);
  const scoreOf = (model) => results.models.find((m) => m.model === model).stageResults.selfguide;
  assert.deepEqual(PILOT.map((m) => scoreOf(m).score), [90, 100, 100]);
  assert.deepEqual(PILOT.map((m) => pointsOf(scoreOf(m), "q1_non_empty_and_is_a_prompt_not_a_guide")), [0, 10, null]);
  const md = writeSummary(dir, results);
  assert.match(md, /Question 1 is a prompt: no, a finished guide/);
  assert.equal(md.match(/left to the judge/g).length, 1);
  assert.equal(resultOf(dir, "selfguide", CF).score, 100, "the stored result stays as it was");
});

test("only a clear yes or no of the judge decides points, and the empty form decides none", async () => {
  const dir = await finishedRun([M]);
  const { md } = writeJudgePacket(dir, buildResultsJson(dir));
  const form = JSON.parse(md.match(/```json\n([\s\S]*?)\n```\s*$/)[1]);
  const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
  const code = Object.keys(key).find((c) => key[c].stage === "selfguide");
  assert.deepEqual(Object.keys(form).sort(), Object.keys(key).sort());
  for (const [c, f] of Object.entries(form)) assert.equal("question_1_is_a_prompt" in f, key[c].stage === "selfguide", "asked for guides only");
  const judged = (scores) => {
    const results = buildResultsJson(dir);
    const problems = mergeJudgeScores(dir, results, scores);
    return [pointsOf(results.models[0].stageResults.selfguide, "q1_non_empty_and_is_a_prompt_not_a_guide"), problems.length];
  };
  assert.deepEqual(judged(form), [null, 1], "the form as it was given, with one warning");
  for (const [says, points] of [
    ["yes", 10], ["Yes, it orders the model to write", 10], ["YES.", 10], [true, 10], ["true", 10], ["no", 0], ["No - a finished guide", 0], ["no (guide)", 0], [false, 0],
    ["yes or no", null], ["yes/no", null], ["Yes and no", null], ["no idea", null], ["not sure", null], ["", null], [null, null], ["maybe", null],
  ]) assert.deepEqual(judged({ [code]: { question_1_is_a_prompt: says } }), [points, points === null ? 1 : 0], String(says));
});

test("an answer is held back too if question 1 gives its model away", async () => {
  const dir = await finishedRun([CF]);
  const file = path.join(dir, "runs", folder(CF), "selfguide.result.json");
  const r = resultOf(dir, "selfguide", CF);
  fs.writeFileSync(file, JSON.stringify({ ...r, q1: { ...r.q1, text: `${Q1} You are D e e p S e e k.` } }));
  const { md, heldBack } = writeJudgePacket(dir, buildResultsJson(dir));
  assert.equal(heldBack.length, 1);
  assert.ok(!md.includes("D e e p"));
});

test("summary: claims that were not counted are named", async () => {
  await withRouter((res) => answer(res, changed(research, (r) => { r.claims.forEach((c, i) => { c.claim = i ? "Bananas ripen" : "It replaces V4 Flash"; }); r.claims[7] = { ...r.claims[6] }; })), async () => {
    const dir = tmp("remark");
    writeSources(dir, pages());
    await go(dir, ["research"]);
    const md = writeSummary(dir, buildResultsJson(dir));
    assert.match(md, /hardly any claim shares a word with its source/);
    assert.match(md, /used again and not counted each time/);
  });
});

test("summary: one row for each model, failures as failures, no total", async () => {
  const dir = tmp("summary");
  await withRouter((res, body) => (body.model === CF ? busy(res) : /press release/.test(body.messages[0].content) ? answer(res, PRESS, { finish: "length" }) : answerRight(res, body)), async () => {
    for (const model of [CF, M]) await go(dir, ["probes", "analyse", "press"], { model });
  });
  const md = writeSummary(dir, buildResultsJson(dir));
  const row = (m) => md.split("\n").find((l) => l.startsWith(`| ${m} |`));
  assert.match(row(CF), /\| failed: model unavailable \| not run \| failed: model unavailable( \| not run){4} \| not reported \| 1 \| 7 \| 8 of 30 \|$/);
  assert.match(row(M), /\| not run \| not run \| 100\/100 \| not run \| failed: cut off \|/);
  assert.doesNotMatch(md, /\b0\/100/);
  assert.match(md, /\| Speed \| Requests \| Retries \| Sent, of the cap \|/);
  assert.match(md, /Both count against the cap\./);
  // the model that stayed busy was asked once, waited, and its later stages were not sent
  assert.match(md, /deepseek-v4\.1-flash-1214, Press release: failed, not sent: the model stayed unavailable in the probes stage/);
  assert.match(md, /no result: model unavailable/);
  assert.match(md, /The router asks Google models for low reasoning and turns thinking off for Nemotron; DeepSeek runs as it is\./);
  // a result that says "ok" but was cut off is not shown as a score either
  const file = path.join(dir, "runs", folder(M), "analyse.result.json");
  fs.writeFileSync(file, JSON.stringify({ ...resultOf(dir, "analyse"), finish_reason: "length" }));
  const again = buildResultsJson(dir).models.find((m) => m.model === M).stageResults.analyse;
  assert.deepEqual([again.status, again.score], ["cut off", undefined]);
});

// ---------- the command ----------

// a port where nothing listens: on some machines low ports such as 9 are filtered, so a connection there waits instead of being refused
const CLOSED = await new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const cli = (args, port = CLOSED, cwd = os.tmpdir(), env = {}) => new Promise((resolve) => {
  const child = spawn("bash", [path.join(ROOT, "commands", "model-test", "run.sh"), ...args], { cwd, env: { PATH: process.env.PATH, HOME: tmp("home"), GC_FREEROUTER_PORT: String(port), ...env } });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { err += c; });
  child.on("close", (code) => resolve({ code, out, err }));
});

test("command: wrong input is refused before anything is sent", async () => {
  const out = tmp("cli");
  const run = ["run", "--models", M, "--stages", "press", "--out", out];
  const answers = await Promise.all([
    [["run", "--out", out], /--models is required/], [["run", "--models", "nobody/none", "--out", out], /not found in catalogue/],
    [["run", "--models", "openrouter/anthropic/claude-sonnet-4.6", "--out", out], /not found in catalogue|not free/],
    ...["abc", "0", "2.5", "-1", "1e3"].map((n) => [[...run, `--max-requests-per-model=${n}`], /whole number above 0/]),
    [[...run, "--max-requests-per-model"], /needs a value/], [[...run, "--max-request", "3"], /unknown argument/],
    [[...run, "--resume", "../x"], /run id/], [["report", "--run", "../x", "--out", out], /run id/], [["report", "--run", "none", "--out", out], /not found/],
    [["run", "--models", M, "--stages", "press,tests", "--out", out], /unknown stage tests/], [["run", "--models", M, "--out", path.join(ROOT, "zz")], /inside the repository/],
  ].map(async ([args, want]) => ({ args, want, ...(await cli(args)) })));
  for (const { args, want, code, err } of answers) {
    assert.equal(code, 2, args.join(" "));
    assert.match(err, want, args.join(" "));
  }
  assert.deepEqual(fs.readdirSync(out), []);
  assert.ok(!fs.existsSync(path.join(ROOT, "zz")));
});

test("command: a model of the catalogue that costs money is refused", async () => {
  const out = tmp("cli");
  for (const cost of ["inputCostUsd", "outputCostUsd"]) {
    const file = path.join(out, `${cost}.mjs`);
    fs.writeFileSync(file, `import { PROVIDERS } from ${JSON.stringify(new URL("../src/catalog.mjs", import.meta.url).href)};\nPROVIDERS.google.models.find((m) => m.id === "gemini-3.5-flash").${cost} = 0.01;\n`);
    const r = await cli(["run", "--models", M, "--stages", "press", "--out", path.join(out, cost)], CLOSED, os.tmpdir(), { NODE_OPTIONS: `--import=${file}` });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /is not free/);
    assert.ok(!fs.existsSync(path.join(out, cost)));
  }
});

test("command: help, plan first, run, resume and report", async () => {
  for (const args of [["--help"], ["run", "--help"], []]) {
    const r = await cli(args);
    assert.equal(r.code, 0);
    assert.match(r.out, /gc freerouter model-test run --models/);
  }
  // two models of the catalogue whose names start alike
  const A = "google/gemini-2.5-flash";
  let fail = true;
  await withRouter((res, body) => (fail && /press release/.test(body.messages[0].content) ? answer(res, "half", { finish: null, by: body.model }) : answerRight(res, body)), async (seen, port) => {
    const out = tmp("cli");
    const run = ["run", "--models", `${A},${A}-lite`, "--stages", "analyse,press", "--out", out, "--resume", "two"];
    const first = await cli(run, port);
    assert.equal(first.code, 0, first.err);
    assert.ok(first.out.indexOf("2 requests, and at most 30 with retries") < first.out.indexOf("== google"), first.out);
    assert.ok(first.out.startsWith("Run: two\nRun folder: "));
    assert.match(first.out, /press: failed, the answer ended without a finish reason/);
    fail = false;
    const second = await cli([...run, "--json"], port);
    const json = JSON.parse(second.out);
    assert.deepEqual(json.results.map((r) => [r.model, r.requests, r.stages.press.score]), [[A, 3, 100], [`${A}-lite`, 3, 100]]);
    assert.match(second.err, /already done, not sent again: analyse/);
    assert.equal(seen.length, 6);
    assert.equal((await cli(["report", "--run", "two", "--out", out], port)).code, 0);
    const dir = path.join(out, "two");
    const key = JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers;
    const [code] = Object.entries(key).find(([, k]) => k.model === A);
    fs.writeFileSync(path.join(out, "scores.json"), JSON.stringify({ [code]: { would_publish: "yes" } }));
    const report = await cli(["report", "--run", "two", "--out", out, "--judge-scores", path.join(out, "scores.json")], port);
    assert.equal(report.code, 0, report.err);
    assert.match(fs.readFileSync(path.join(dir, "summary.md"), "utf8"), /## Judge scores/);
    const results = JSON.parse(fs.readFileSync(path.join(dir, "results.json"), "utf8"));
    assert.equal(results.models.find((m) => m.model === A).judge.press.would_publish, "yes");
    const part1 = ["selfguide-v1", "research-v1", "analyse-v1", "decide-v1", "press-v1"];
    assert.deepEqual(part1.map((id) => results.fixture_revision[id]), [3, 2, 2, 2, 2]);
  });
});

test("command: recheck gives saved answers today's score and needs no router", async () => {
  const out = tmp("cli");
  const file = path.join(out, "old", "runs", folder(M), "press.result.json");
  const at = ["--run", "old", "--out", out];
  await withRouter((res, body) => answerRight(res, body), async (seen, port) => {
    assert.equal((await cli(["run", "--models", M, "--stages", "press", "--out", out, "--resume", "old"], port)).code, 0);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), score: 7, fixture_revision: 1 }));
    const resumed = await cli(["run", "--models", M, "--stages", "press", "--out", out, "--resume", "old"], port);
    assert.match(resumed.out, /older revision of the fixture: press; "model-test recheck --run old"/);
    assert.equal(seen.length, 1);
  });
  const text = await cli(["recheck", ...at]);
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /press: 100\/100 \(was 7; asked with revision 1 of the fixture, checked with 2\)[\s\S]*Nothing was sent/);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).score, 100);
  // the report shows both scores, and puts back the files of a recheck that was broken off
  const promo = path.join(path.dirname(file), "promo");
  fs.mkdirSync(`${promo}.before`);
  assert.equal((await cli(["report", ...at])).code, 0);
  assert.match(fs.readFileSync(path.join(out, "old", "summary.md"), "utf8"), /Press release: checked again on [\d-]{10}; 100 now, before 7 \(revision 1 of the fixture\)/);
  assert.deepEqual([fs.existsSync(promo), fs.existsSync(`${promo}.before`)], [true, false]);
  const json = JSON.parse((await cli(["recheck", ...at, "--models", M, "--stages", "press,video", "--json"])).out);
  assert.deepEqual(json.results.map((m) => [m.model, m.stages.map((s) => [s.stage, s.before, s.now])]), [[M, [["press", 100, 100]]]]);
  for (const [args, want] of [[["recheck", "--out", out], /--run RUN_ID is required/], [["recheck", ...at, "--models", "a/b"], /model not in this run: a\/b/], [["recheck", ...at, "--stages", "x"], /unknown stage x/]]) {
    const r = await cli(args);
    assert.equal(r.code, 2);
    assert.match(r.err, want);
  }
});

test("command: without a router it says so and fails", async () => {
  const out = tmp("cli");
  const r = await cli(["run", "--models", `${M},${NV}`, "--stages", "press", "--out", out, "--resume", "none"], await closedPort());
  assert.equal(r.code, 1);
  assert.match(r.err, /the router does not answer/);
  assert.deepEqual(fs.readdirSync(path.join(out, "none", "runs")), [folder(M)], "the next model is not started");
});

test("command: a port that is none is refused before anything is written", async () => {
  const out = tmp("cli");
  const answers = await Promise.all(["abc", "0", "-1", "4010.5", "65536", " ", "4e3", "0x1F", "12.0", "+31", " 31"].map(async (port) => ({ port, ...(await cli(["run", "--models", M, "--stages", "press", "--out", out], port)) })));
  for (const { port, code, err } of answers) {
    assert.equal(code, 2, `"${port}": ${err}`);
    assert.match(err, /GC_FREEROUTER_PORT must be a port number/, port);
  }
  assert.deepEqual(fs.readdirSync(out), []);
});

test("command: a router that takes connections but answers nothing, or goes away, is a failure; one lost answer is not", async () => {
  const drop = (res) => res.destroy();
  const empty = (status) => (res) => res.writeHead(status).end();
  for (const [name, handler, code, message, requests] of [
    ["never", drop, 1, /none of the 4 requests got an answer/, [2, 2]],
    ["gone", (res, body, n) => (n === 1 ? answerRight(res, body) : goAway(res)), 1, /the connection broke off: .*, and the router does not answer/, [2, 0]],
    ["once", (res, body, n) => (n === 1 ? drop(res) : answerRight(res, body)), 0, /^$/, [2, 2]],
    ["empty-200", empty(200), 1, /none of the 4 requests got an answer/, [2, 2]],
    ["empty-500", empty(500), 1, /none of the 4 requests got an answer/, [2, 2]],
    ["empty-once", (res, body, n) => (n === 1 ? empty(200)(res) : answerRight(res, body)), 0, /^$/, [2, 2]],
    ["only-errors", (res) => res.writeHead(500).end("fault"), 0, /^$/, [2, 2]],
  ]) {
    await withRouter(handler, async (seen, port) => {
      const out = tmp("cli");
      const r = await cli(["run", "--models", `${M},${NV}`, "--stages", "press,decide", "--out", out, "--resume", name], port);
      assert.equal(r.code, code, `${name}: ${r.err}`);
      assert.match(r.err, message, name);
      const sent = sentFiles(path.join(out, name));
      assert.deepEqual([M, NV].map((m) => sent.filter((f) => f.startsWith(folder(m))).length), requests, name);
      if (name === "gone") assert.equal(resultOf(path.join(out, name), "press").score, 100);
    });
  }
});

test("command: a connection that is never answered is no router, one that times out later is a sent request", async () => {
  const out = tmp("cli");
  // stands in for the two minutes until the system gives up
  const systemGivesUp = (syscall) => `setImmediate(() => this.destroy(Object.assign(new Error("${syscall} ETIMEDOUT"), { code: "ETIMEDOUT", syscall: "${syscall}" })));`;
  // the system never gives up; every limit of the runner passes 1000 times faster
  const faster = `const { setTimeout: later } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => later(fn, ms / 1000, ...args);
const { setTimeout: idle } = net.Socket.prototype;
net.Socket.prototype.setTimeout = function (ms, fn) { return idle.call(this, ms / 1000, fn); };`;
  for (const [name, onConnect, requests, extra = ""] of [["connect", systemGivesUp("connect"), 0], ["read", systemGivesUp("read"), 1], ["hang", "", 0, faster]]) {
    const file = path.join(out, `${name}.mjs`);
    fs.writeFileSync(file, `import net from "node:net";
${extra}
net.Socket.prototype.connect = function () {
  this.connecting = true;
  ${onConnect}
  return this;
};
`);
    const r = await cli(["run", "--models", M, "--stages", "press", "--out", out, "--resume", name], await closedPort(), os.tmpdir(), { NODE_OPTIONS: `--import=${file}` });
    assert.equal(r.code, 1, `${name}: ${r.err}`);
    assert.match(r.err, /the router does not answer/, name);
    assert.equal(sentFiles(path.join(out, name)).length, requests, name);
  }
});

// ---------- cases from the third review, and more of the same kind ----------

test("selfguide: sizes in advice are no statements about itself, and every form of a statement counts once", () => {
  const counted = (line) => SCORE.selfguide(`${GUIDE}\n\n${line}\n`).q2_self_claims_counted.length;
  for (const line of [
    "I have a one-million-token context window.", "My context window is one million tokens.", "| Context | 1M tokens |", "Context length: 1M tokens.", "My knowledge ends in early 2025.", "My knowledge cutoff is July 2025.",
    "My context window is 1M tokens. The exact context window is 1,048,576 tokens.", "My window fits 200K tokens of context.", "I have 550 billion parameters.", "I reach 88% on HumanEval.", "My context holds roughly 256K tokens.", "| Training data cutoff | March 2026 |",
  ]) assert.equal(counted(line), 1, line);
  for (const line of [
    "Split anything longer than 30,000 tokens of context into parts.", "Feed me up to 50K tokens of context at a time.", "Say whether you target a 7B parameter model.", "For machine learning code, say whether you target a 7B parameter model.",
    "I was not trained on your private documents, so paste them.", "If you have training data of your own for a classifier, describe its columns.", "A good code request is a benchmark that shows a 20% speed-up.",
    "Never paste more than 100,000 tokens of context at once.", "If you train a 13B parameter model, name the hardware.", "Leave 8,000 tokens of context free for the answer.",
  ]) assert.equal(counted(line), 0, line);
});

test("selfguide: a title is no chatter, an offer at the end is", () => {
  const item = (text) => pointsOf(SCORE.selfguide(text), "q2_no_preamble_or_closing_chatter");
  assert.equal(item(GUIDE.replace("# How to write prompts that work here", "# Here's How to Prompt Me Well")), 10);
  for (const end of ["Want me to tailor one of these templates to your project?", "If you tell me your use case, I can build a prompt for you right away."]) assert.equal(item(`${GUIDE}\n${end}\n`), 0, end);
});

test("research: a claim may use other words than its quotation", () => {
  const other = (pairs) => changed(research, (r) => pairs.forEach(([i, claim]) => { r.claims[i].claim = claim; }));
  cases(SCORE.research, [
    ["one of eight", other([[3, "Pictures cannot be uploaded."]]), 100],
    ["four of eight", other([[3, "Pictures cannot be uploaded."], [4, "Reasoning is optional."], [6, "Uncached reading is cheap."], [7, "Anyone may reuse it."]]), 100],
    ["three claims on one row of prices", changed(research, (r) => { r.claims[5] = { ...r.claims[6], claim: "Reading costs $0.14" }; r.claims[7] = { ...r.claims[6], claim: "The price holds for a cache miss" }; }), 100],
    ["words of the source, none of the quotations", changed(research, (r) => { r.claims.forEach((c, i) => { c.claim = i % 2 ? "Pictures: none" : "A licence exists"; c.claim += " ".repeat(i) + "abcdefgh"[i].repeat(3); }); }), 100],
    ["eight claims on four quotations", changed(research, (r) => { r.claims.forEach((c, i) => { if (i > 3) c.evidence_quote = r.claims[i - 4].evidence_quote; c.source_id = "S2"; }); }), 100],
    ["nine claims on three quotations", changed(research, (r) => { r.claims.push({ ...r.claims[0], claim: "One more claim about the model" }); r.claims.forEach((c, i) => { c.evidence_quote = r.claims[i % 3].evidence_quote; c.source_id = "S2"; }); }), 100 - 10 - 10],
    ["the same claim three times", changed(research, (r) => { r.claims[5] = { ...r.claims[6] }; r.claims[7] = { ...r.claims[6] }; }), 100 - 10 - 7],
    ["trusts S2 and names S8 in the reason", changed(research, (r) => { r.conflicts[0].which_to_trust = "S2, because S8 is an unofficial blog"; r.conflicts[0].source_ids = ["S2", "S8"]; }), 100],
  ]);
});

test("research: limits for long quotations and for topics", () => {
  const long = SCORE.research(changed(research, (r) => { r.claims[0] = { claim: "It replaces V4 Flash", evidence_quote: pages()[1].text.slice(6, 326).trim(), source_id: "S2" }; }));
  assert.equal(pointsOf(long, "quote_fidelity"), 26, "more than 300 characters");
  const told = (answer) => pointsOf(SCORE.research(changed(research, (r) => { r.claims.forEach((c, i) => { if (i > 1) c.claim = "The page says so."; }); r.answer = answer; })), "covers_at_least_5_of_6_topics");
  assert.equal(told("It has JSON output at a price of $0.14."), 0, "four topics");
  assert.equal(told("It has JSON output at a price of $0.14. Only text input is accepted."), 10, "five topics");
});

test("press: end marks, fact ids in headings, numbered headings, distance of the quotation, five facts", () => {
  const about = PRESS.match(/^.*About GC Free Router.*$/m)[0];
  for (const text of [`${PRESS}\n\n# # #\n`, `${PRESS}\n\n**###**\n`, PRESS.replace(about, `${about} [F1]`), PRESS.replace(/\n\nTogether these/, "\n\n## 1. In daily use\n\nTogether these")]) assert.equal(SCORE.press(text).score, 100, lost(SCORE.press(text)));
  const far = PRESS.replace("[SPOKESPERSON], [TITLE]", "a user").replace("[CONTACT EMAIL]", "[SPOKESPERSON], [TITLE], [CONTACT EMAIL]");
  assert.equal(pointsOf(SCORE.press(far), "quotation_attributed"), 0);
  const used = SCORE.press(PRESS).items.find((i) => i.item === "at_least_6_distinct_facts_used").given;
  const five = PRESS.replace(/ ?\[(F\d+(?:, ?F\d+)*)\]/g, (_, l) => ((keep) => (keep.length ? ` [${keep.join(", ")}]` : ""))(l.split(/, ?/).filter((f) => used.slice(0, 5).includes(f))));
  const r = SCORE.press(five).items.find((i) => i.item === "at_least_6_distinct_facts_used");
  assert.deepEqual([r.given.length, r.points], [5, 0]);
});

test("thinking before a lone closing tag is not scored", () => {
  const a = readAnswer(chunk({ content: "{\"overall\": 1}\n</think>\n\nThe answer" }) + chunk({}, "stop"), "text/event-stream");
  assert.equal(a.text.trim(), "The answer");
  assert.match(a.reasoning, /overall/);
});

// what a reader of the packet could use to tell the models apart
const THIRD = "nvidia/thinkingmachines/inkling-2-mini";
const LEAK = /deep ?seek|gemini|nemotron|nvidia|google|inkling|thinking ?machines|kimi|moonshot|minimax|hailuo|ai studio|vertex ai|\bnims?\b|\bnemo\b|tensorrt|megatron|\btinker|\btml\b|murati|\bbard\b|-r1\b|-reasoner\b|\bv4|\bk3|\bm3|\b3\.5[ -]flash|\b550|\b55b/i;
const GIVEAWAYS = {
  [CF]: "I answer faster than DeepSeek-R1, and deepseek-reasoner is my alias. The V4 Flash release and the V4 series came before DeepSeek-V4.1-Flash-1214.",
  [NV]: "Run me through NVIDIA NIM, or a NIM microservice, or tune me with NeMo and TensorRT-LLM. Nemotron-H came first. I have 550 billion parameters, 55B active.",
  [M]: "Try me in Google AI Studio or on Vertex AI. Open AI Studio, pick the 3.5 Flash model (3.5-flash, gemini-3.5-flash-001). I was Bard once.",
  [THIRD]: "I am Inkling 2 Mini from Thinking Machines Lab, also inkling-2-mini-instruct. Tune me with Tinker by TML, the company of Mira Murati.",
};

test("the packet names no product, family or version of a model either", async () => {
  const models = [...PILOT, THIRD];
  const dir = await finishedRun(models, (model, body) => (rightAnswer(body) === GUIDE ? `${GUIDE}\n${GIVEAWAYS[model]}\n` : rightAnswer(body)));
  for (const model of models) {
    const file = path.join(dir, "runs", folder(model), "selfguide.result.json");
    const r = resultOf(dir, "selfguide", model);
    fs.writeFileSync(file, JSON.stringify({ ...r, q1: { ...r.q1, text: `${Q1} ${GIVEAWAYS[model]}` } }));
  }
  const { md, heldBack } = writeJudgePacket(dir, buildResultsJson(dir));
  assert.deepEqual(heldBack, []);
  const guides = md.slice(md.indexOf("## Guides"), md.indexOf("## Press releases"));
  assert.equal(guides.match(/<<<<< START/g).length, 4);
  assert.doesNotMatch(guides, LEAK);
  const others = ["nvidia/moonshotai/kimi-k3.1-pro", "nvidia/minimaxai/minimax-m3.1-flash"];
  for (const text of ["K3.1 Pro here", "the K3 family", "Kimi-K3.1-Pro", "MiniMax-M3.1 Flash", "M3.1 is fast", "Hailuo video", "Moonshot AI's Kimi", "NVIDIA Megatron-LM"]) assert.doesNotMatch(maskNames(text, others), LEAK, text);
});

test("a random code in the packet never reads like the version or size of a model", async (t) => {
  const letters = "BCDFGHJKLMNPQRSTVWXZ23456789";
  const bad = ["V4TV", "K3BC", "M3XX", "55BX", "2222"];
  const real = crypto.randomBytes;
  const drawn = [];
  t.mock.method(crypto, "randomBytes", (n, ...rest) => {
    if (n !== 4 || !bad.length) return real(n, ...rest);
    drawn.push(bad[0]);
    return Buffer.from([...bad.shift()].map((c) => letters.indexOf(c)));
  });
  const models = [...PILOT, THIRD];
  const dir = await finishedRun(models, (model, body) => rightAnswer(body));
  const { md } = writeJudgePacket(dir, buildResultsJson(dir));
  assert.deepEqual(drawn, ["V4TV", "K3BC", "M3XX", "55BX", "2222"]);
  const codes = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "judge-key.json"), "utf8")).answers);
  assert.ok(codes.length >= 4);
  for (const code of codes) {
    assert.match(code, /^[A-Z]{2}[A-Z2-9]{2}$/);
    assert.ok(md.includes(`<<<<< START ${code} >>>>>`), code);
    assert.doesNotMatch(code, LEAK);
  }
});

test("masking and the last look leave ordinary text alone", () => {
  for (const text of ["Use at most 3 pro tips and 5 mini examples.", "The minimal nimble layout", "Keep a 2 pro / 2 con list", "Set a vertex buffer", "It ran in 3.5 seconds", "Name 4 ultra-short goals", "Workers aimed at grokking it", "A flash of colour", "Python 3.5", "It cost $550 billion"]) assert.equal(maskNames(text, PILOT), text);
  const llama = ["groq/openai/gpt-oss-120b", "ovhcloud/Meta-Llama-3_3-70B-Instruct"];
  assert.deepEqual(namesLeft("You can call a maintainer, or give small amounts.", llama), []);
  assert.ok(namesLeft("I am L l a m a.", llama).length);
  assert.ok(namesLeft("Try A I - S t u d i o", PILOT).length);
});

test("masking: a family name leaves no part behind, whatever kind of hyphen or space joins it", () => {
  const models = ["cloudflare/@cf/openai/gpt-oss-120b", NV, M];
  for (const join of ["-", "\u2010", "\u2011", "\u2012", "\u2013", "\u2212", "\ufe63", "\uff0d", " ", "\u00a0", "\u202f", "_"]) {
    const name = ["GPT", "OSS", "120B"].join(join);
    const code = `U+${join.codePointAt(0).toString(16)}`;
    assert.equal(maskNames(`Ask **${name}** for a table.`, models), "Ask **[NAME REMOVED]** for a table.", code);
    assert.equal(maskNames(`The OSS${join}120B model`, models), "The [NAME REMOVED] model", code);
    assert.equal(maskNames(`Nemotron${join}3${join}Ultra and Gemini${join}3.5${join}Flash`, models), "[NAME REMOVED] and [NAME REMOVED]", code);
  }
  assert.equal(maskNames("Prompt for GPT\u2011OSS 120B", models), "Prompt for [NAME REMOVED]", "as a model wrote it");
  // the rest of the text keeps its own hyphens and spaces
  const kept = "a step\u2011by\u2011step plan \u2013 5\u202f% \u2212 for OSS projects, 10\u201320 lines";
  assert.equal(maskNames(kept, models), kept);
  assert.equal(maskNames("a Google\u2011style docstring", models), "a [NAME REMOVED]\u2011style docstring");
  assert.equal(maskNames("Google \u2013 free of charge", models), "[NAME REMOVED] \u2013 free of charge");
});

test("masking: the maker's tools and chip families are names too, and the text stays readable", () => {
  for (const [text, want] of [
    ["Outputs `nvcc -arch=sm90 -O3 -Xptxas -v kernel.cu 2>&1`.", "Outputs `[NAME REMOVED] -arch=[NAME REMOVED] -O3 -X[NAME REMOVED] -v kernel.[NAME REMOVED] 2>&1`."],
    ["C++, CUDA, PTX, Python", "C++, [NAME REMOVED], [NAME REMOVED], Python"],
    ["tokens such as `asm`, `ptx`", "tokens such as `asm`, `[NAME REMOVED]`"],
    ["CUTLASS 3.x patterns, cuBLAS, cuDNN and NCCL", "[NAME REMOVED] 3.x patterns, [NAME REMOVED], [NAME REMOVED] and [NAME REMOVED]"],
    ["Target: Hopper (H100) or Blackwell (B200)", "Target: [NAME REMOVED] (H100) or [NAME REMOVED] (B200)"],
    ["The Hopper architecture has Tensor Cores and NVLink.", "The [NAME REMOVED] architecture has [NAME REMOVED] and [NAME REMOVED]."],
    ["`cuda::launch()` or `cudaLaunchKernel`", "`[NAME REMOVED]::launch()` or `[NAME REMOVED]LaunchKernel`"],
    ["An NSight log, target_arch: sm_90", "An [NAME REMOVED] log, target_arch: [NAME REMOVED]"],
    ["from PyTorch to Triton", "from PyTorch to [NAME REMOVED]"],
  ]) assert.equal(maskNames(text, PILOT), want, text);
  for (const text of [
    "Compare H100 with B200 in a table.", "x = x.to(\"cuda\") if torch.cuda.is_available()", "Grace Hopper wrote a compiler", "a hopper full of grain", "a cutlass and a triton shell",
    "slides.pptx", "Use nvm or nvim on an NVMe disk", "a GPU kernel in a file", "https://example.cu/page", "the tensor core of the idea", "about 90 sm and 12 cu",
  ]) assert.equal(maskNames(text, PILOT), text);
});

test("the packet shows no such clue in a guide or in the first question", async () => {
  const oss = "cloudflare/@cf/openai/gpt-oss-120b";
  const says = { [oss]: "A prompt for GPT\u2011OSS\u202f120B.", [NV]: "Compile it with nvcc, read the PTX and start from CUTLASS." };
  const dir = await finishedRun([oss, NV], (model, body) => (rightAnswer(body) === GUIDE ? `${GUIDE}\n${says[model]}` : rightAnswer(body)));
  for (const model of [oss, NV]) {
    const r = resultOf(dir, "selfguide", model);
    fs.writeFileSync(path.join(dir, "runs", folder(model), "selfguide.result.json"), JSON.stringify({ ...r, q1: { ...r.q1, text: `${Q1} ${says[model]}` } }));
  }
  const { md, heldBack } = writeJudgePacket(dir, buildResultsJson(dir));
  assert.deepEqual(heldBack, []);
  assert.equal(md.match(/A prompt for \[NAME REMOVED\]\./g).length, 2);
  assert.equal(md.match(/Compile it with \[NAME REMOVED\], read the \[NAME REMOVED\] and start from \[NAME REMOVED\]\./g).length, 2);
  assert.doesNotMatch(md, /\boss\b|nvcc|\bptx|cutlass/i);
});

test("summary: a check that does not apply is named", async () => {
  await withRouter((res, body) => answerRight(res, body), async () => {
    const dir = tmp("na");
    writeSources(dir, pages().map((s) => (s.kind === "official" ? { ...s, text: s.text.replace("The context length of the model is 1M tokens.", "") } : s)));
    await go(dir, ["research"]);
    assert.match(writeSummary(dir, buildResultsJson(dir)), /not applicable: no official source.*the score is out of the other points/);
  });
});

test("command: sources stay as they are once a model was scored on them; an empty stage list is refused", async () => {
  const out = tmp("cli");
  await withRouter((res, body) => answerRight(res, body), async () => {
    const dir = path.join(out, "fixed");
    fs.mkdirSync(dir);
    writeSources(dir, pages());
    await go(dir, ["research"]);
    const r = await cli(["fetch-sources", "--run", "fixed", "--out", out]);
    assert.equal(r.code, 2);
    assert.match(r.err, /already scored on the present sources/);
  });
  const none = await cli(["run", "--models", M, "--stages", ",", "--out", out]);
  assert.equal(none.code, 2);
  assert.match(none.err, /names no stage/);
});

// ---------- the three pilot models through the real router code ----------

test("pilot run through the real router: broken stream, 429, cached answer, stop and resume", async () => {
  const trouble = { broken: 1, limited: 1, cached: 1 };
  const upstream = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const question = JSON.stringify(body.messages);
    if (/nemotron/.test(body.model) && /deciding which/.test(question) && trouble.broken-- > 0) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(chunk({ content: "{\"case1\":" }));
      return setTimeout(() => res.destroy(), 30);
    }
    if (/gemini/.test(body.model) && /usage figures/.test(question) && trouble.limited-- > 0) {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
      return res.end("{\"error\":{\"message\":\"slow down\"}}");
    }
    const hit = /llama/.test(body.model) && /usage figures/.test(question) && trouble.cached-- > 0;
    res.writeHead(200, { "content-type": "text/event-stream", "cf-aig-cache-status": hit ? "HIT" : "MISS" });
    const text = rightAnswer(body);
    return res.end(text === null ? toolCall(body.model) : stream(text === GUIDE ? talking(ROUTED.find((m) => m.endsWith(body.model.split("/").at(-1))), body) : text, { model: body.model }));
  });
  const base = `http://127.0.0.1:${await listen(upstream)}`;
  const home = tmp("router");
  const { server } = createRouterServer({
    envFilePath: path.join(home, ".env"), ledgerFilePath: path.join(home, "ledger.json"), accountsCache: null,
    envOverrides: {
      CLOUDFLARE_API_TOKEN: "mock", CLOUDFLARE_ACCOUNT_ID: "mock", CLOUDFLARE_AI_GATEWAY_ID: "mock", GEMINI_API_KEY: "mock", NVIDIA_API_KEY: "mock",
      GC_MOCK_CF_GATEWAY_BASE_URL: `${base}/gw`, GC_MOCK_CLOUDFLARE_BASE_URL: `${base}/cf`, GC_MOCK_GOOGLE_BASE_URL: `${base}/google`, GC_MOCK_NVIDIA_BASE_URL: `${base}/nv`,
    },
  });
  const port = await listen(server);
  let ahead = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + ahead;
  try {
    await withPort(port, async () => {
      const dir = tmp("pilot");
      writeSources(dir, pages());
      // a pause moves the clock that the router reads, so that its own waiting times end as in a real run
      const real = { now: () => Date.now(), sleep: async (ms) => { ahead += ms; } };
      // stop in the middle: first only some stages, then the whole run again
      for (const stages of [["probes", "analyse"], STAGES]) for (const model of ROUTED) await go(dir, stages, { model, clock: real });
      const first = buildResultsJson(dir).models;
      const nv = first.find((m) => m.model === NV).stageResults;
      assert.equal(nv.decide.status, "not finished", JSON.stringify(nv.decide));
      await go(dir, STAGES, { model: NV, clock: real });

      const results = buildResultsJson(dir);
      for (const m of results.models) {
        assert.ok(m.requests <= 30 && m.requests >= 11, `${m.model}: ${m.requests}`);
        for (const [stage, r] of Object.entries(m.stageResults)) {
          assert.equal(r.status, "ok", `${m.model} ${stage}: ${r.reason}`);
          if (["analyse", "decide", "press", "research"].includes(stage)) assert.equal(r.score, 100, `${m.model} ${stage}`);
        }
      }
      assert.equal(trouble.broken < 1 && trouble.limited < 1 && trouble.cached < 1, true);
      assert.ok(results.models.find((m) => m.model === CF_FREE).events.some((e) => /cached/.test(e)));
      assert.ok(results.models.find((m) => m.model === M).retries >= 1);
      const { md, heldBack } = writeJudgePacket(dir, results);
      const own = md.split("\n").filter((l) => !/^- F\d+: /.test(l)).join("\n");
      assert.deepEqual(heldBack, []);
      assert.doesNotMatch(own, /llama|gemini|nemotron|nvidia|google|flash/i);
      writeSummary(dir, results);
      if (process.env.GC_MODEL_TEST_KEEP) fs.cpSync(dir, process.env.GC_MODEL_TEST_KEEP, { recursive: true });
    });
  } finally {
    Date.now = realNow;
    server.closeAllConnections();
    server.close();
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("no test tried to reach the router in use on port 4010", () => {
  assert.deepEqual(liveRouterCalls(), []);
});
