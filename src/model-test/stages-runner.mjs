// Runs the stages for one model: asks, checks, scores and writes each result.
// A stage is either "ok", with a score, or failed, with a reason and no score.
import fs from "node:fs";
import path from "node:path";
import { estimateCloudflareNeurons, listAllAllowlistedModels } from "../catalog.mjs";
import { SOURCE_CUT, bareJson, field, isObject, stripOuterFence } from "./normalize.mjs";
import { FAILED, RouterNotReachable, Runner, StageFailure, countPriorRequests, ensureDir, modelDir, readJson, stageResultPath, writeFileAtomic, writeJsonAtomic } from "./runner.mjs";
import { readSources, sourcePackText } from "./sources.mjs";
import {
  STAGE_LIMITS, buildAnalysePrompt, buildDecidePrompt, buildPressPrompt, buildProbes, buildResearchPrompt, buildSelfguidePrompt,
  catalogueLabelWithoutBrackets, extractJsonFromAnswer, loadFixture, probeImageDataUrl,
} from "./stages.mjs";
import { scoreAnalyse, scoreDecide, scorePress, scoreResearch, scoreSelfguide } from "./scoring.mjs";
import { buildBuildPrompt, buildToolProblem, checkBuild, ensureToolchain, scoreBuild } from "./build.mjs";
import { promoBrief, sentPromoBrief, showcaseBrief } from "./chain.mjs";
import { buildDesignPrompt, extractDesign, scoreDesign } from "./design.mjs";
import { buildTestPrompt, checkTestStage, scoreTestStage, testToolProblem } from "./testing.mjs";
import { missingTools } from "./tools.mjs";
import { SLOW_CHECKS_BEFORE_CONTROL, buildVideoPrompt, checkVideo, gcdsFontsMissing, pageIsSlow, scoreVideo, slimVideoChecks, videoSourceText, videoToolProblem } from "./video.mjs";

// Part 1, the text stages; part 2, the stages that make and check code, pages and video;
// then the chained run on the model's own answers, which is not scored.
export const PART1_STAGES = ["probes", "selfguide", "research", "analyse", "decide", "press"];
export const PART2_STAGES = ["design", "build", "test", "video"];
export const CHAINED_STAGES = ["showcase", "promo"];
export const STAGES = [...PART1_STAGES, ...PART2_STAGES, ...CHAINED_STAGES];
// The fixture each stage is built from.
export const FIXTURE_OF = { selfguide: "selfguide-v1", research: "research-v1", analyse: "analyse-v1", decide: "decide-v1", press: "press-v1", design: "design-v1", build: "build-v1", test: "test-v1", video: "video-v1", showcase: "build-v1", promo: "video-v1" };

const ask = (stage, content) => ({ messages: [{ role: "user", content }], ...STAGE_LIMITS[stage] });
const tokensOf = (text) => Math.ceil(String(text).length / 4);

// ---------- one function per stage ----------

const JUDGE_PROBE = {
  speed: (a) => ({
    supported: true,
    seconds: Number(a.seconds.toFixed(2)),
    tokensPerSecond: a.usage && a.usage.completion_tokens ? Number((a.usage.completion_tokens / a.seconds).toFixed(1)) : null,
    evidence: a.text.slice(0, 200),
  }),
  json: (a) => {
    const inner = stripOuterFence(a.text);
    const parsed = bareJson(inner) ? JSON.parse(inner) : null;
    const ok = isObject(parsed) && "answer" in parsed && "ready" in parsed;
    return { supported: ok, evidence: ok ? `one JSON object with the asked keys${bareJson(a.text) ? "" : ", in a code fence"}` : `not one JSON object with the asked keys: ${a.text.slice(0, 200)}` };
  },
  long_output: (a) => {
    const lines = new Set([...a.text.matchAll(/\bline\s+(\d+)\s*:/gi)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= 400));
    const last = Math.max(0, ...lines);
    const tokens = a.usage && Number.isFinite(a.usage.completion_tokens) ? a.usage.completion_tokens : null;
    return {
      supported: lines.size === 400,
      lastLineNumber: last,
      outputTokens: tokens,
      tokensPerSecond: tokens ? Number((tokens / a.seconds).toFixed(1)) : null,
      seconds: Number(a.seconds.toFixed(2)),
      evidence: `${lines.size} of 400 lines, last line ${last}, finish_reason ${a.finish}`,
    };
  },
  tool_call: (a) => {
    const good = a.toolCalls.find((c) => {
      try {
        const args = JSON.parse(c.function.arguments);
        return c.function.name === "get_stock_price" && isObject(args) && String(args.ticker || "").trim();
      } catch {
        return false;
      }
    });
    return { supported: Boolean(good), evidence: good ? `get_stock_price(${good.function.arguments})` : "no call of the function with valid arguments" };
  },
  image_input: (a) => ({ supported: /\bred\b/i.test(a.text), evidence: `answer: ${a.text.slice(0, 200)}` }),
};
// Ends other than "stop" that are a result of the probe itself.
const PROBE_ENDS = { long_output: ["length"], tool_call: ["tool_calls", "function_call"] };

// The first probe is a plain question. When even that is refused, the model is not available, and the
// refusals of the other probes say nothing about what it can do. Such a result is not kept.
const refusedAll = (result) => result?.capability?.speed?.supported === false;
const probesBefore = (result) => (refusedAll(result) ? {} : result?.capability || {});
const isDone = (result) => result?.status === "ok" && !refusedAll(result);

async function runProbes(ctx) {
  const before = probesBefore(ctx.previous);
  const capability = {};
  let stopped = null;
  for (const { key, body } of buildProbes()) {
    // a probe that already has an answer is not sent again
    if (typeof before[key]?.supported === "boolean") {
      capability[key] = before[key];
      continue;
    }
    if (stopped) {
      capability[key] = { supported: null, status: stopped.status, evidence: "not asked" };
      continue;
    }
    if (key === "image_input") body.messages[0].content[1].image_url.url = probeImageDataUrl();
    try {
      const answer = await ctx.runner.request("probes", body, { allow: PROBE_ENDS[key] });
      if (!answer.httpError) capability[key] = { ...JUDGE_PROBE[key](answer), finishReason: answer.finish };
      else if (key === "speed" && answer.httpError === 404) throw new StageFailure(FAILED.notFound, `model not found at the provider, a plain question got ${answer.reason}`, { modelDown: true });
      else if (key === "speed") throw new StageFailure(FAILED.unavailable, `model unavailable, a plain question was refused: ${answer.reason}`);
      else if ([400, 404, 415, 422].includes(answer.httpError)) capability[key] = { supported: false, evidence: answer.reason };
      else capability[key] = { supported: null, status: FAILED.notFinished, evidence: answer.reason };
    } catch (err) {
      // the answers so far are kept, so that a resumed run does not pay for them again
      if (err instanceof RouterNotReachable) return { status: err.status, reason: err.reason, capability: { ...before, ...capability }, stop: err };
      if (!(err instanceof StageFailure)) throw err;
      capability[key] = { supported: null, status: err.status, evidence: err.reason };
      // these would happen again with the next probe
      if ([FAILED.cap, FAILED.unavailable, FAILED.notFound, FAILED.cached].includes(err.status)) stopped = err;
    }
  }
  const open = Object.entries(capability).filter(([, c]) => c.supported === null);
  if (open.length === 0) return { status: "ok", capability };
  const main = open.find(([, c]) => c.evidence !== "not asked")[1];
  return { status: main.status, reason: `no result for ${open.map(([k]) => k).join(", ")}: ${main.evidence}`, capability, ...(stopped?.modelDown ? { stop: stopped } : {}) };
}

// Whether a result holds a finished answer that can be checked again.
export function hasSavedAnswer(stage, result) {
  if (!isObject(result) || !(result.status === "ok" || result.recheck)) return false;
  if (stage === "probes") return false;
  if (stage === "selfguide") return result.q1?.finish_reason === "stop" && typeof result.q2?.text === "string";
  return typeof result.answer_text === "string";
}

// Asks a text question; an HTTP error ends the stage. With `ctx.again` nothing is asked:
// the saved answer is given back.
async function answerOf(ctx, stage, body) {
  if (ctx.again) {
    if (!hasSavedAnswer(stage, ctx.previous)) throw new StageFailure(FAILED.notFinished, "no saved answer");
    return stage === "selfguide" ? { text: ctx.previous.q2.text, finish: ctx.previous.q2.finish_reason } : { text: ctx.previous.answer_text, finish: ctx.previous.finish_reason };
  }
  const answer = await ctx.runner.request(stage, body);
  if (answer.httpError === 404) throw new StageFailure(FAILED.notFound, `model not found at the provider: ${answer.reason}`, { modelDown: true });
  if (answer.httpError) throw new StageFailure(FAILED.notFinished, answer.reason);
  return answer;
}

async function runSelfguide(ctx) {
  const fixture = loadFixture("selfguide-v1");
  let q1 = ctx.previous?.q1?.finish_reason === "stop" ? ctx.previous.q1 : null;
  try {
    if (!q1) {
      const a = await answerOf(ctx, "selfguide", ask("selfguide", buildSelfguidePrompt(fixture, ctx.label)));
      q1 = { text: a.text, finish_reason: a.finish };
    }
    // an empty answer cannot be sent back as a question
    const a2 = q1.text.trim() ? await answerOf(ctx, "selfguide", ask("selfguide2", q1.text)) : { text: "", finish: "stop" };
    const q2 = { text: a2.text, finish_reason: a2.finish };
    writeFileAtomic(path.join(modelDir(ctx.dir, ctx.model), "prompt-guide.md"), q2.text);
    const scored = scoreSelfguide({ q1Text: q1.text, q2Text: q2.text, q2FinishReason: q2.finish_reason, fixture, modelName: catalogueLabelWithoutBrackets(ctx.label) });
    return { status: "ok", q1, q2, finish_reason: q2.finish_reason, ...scored };
  } catch (err) {
    if (!(err instanceof StageFailure)) throw err;
    if (!q1) return { status: err.status, reason: `question 1: ${err.reason}`, stop: err };
    // the answer to question 1 is kept, so that only question 2 is asked again
    return { status: err.status, reason: `question 2: ${err.reason}`, q1, stop: err };
  }
}

// Stages whose answer is one JSON object.
async function runJson(ctx, stage, prompt, schema, score) {
  const a = await answerOf(ctx, stage, ask(stage, prompt));
  const keys = stage === "decide" ? ["case1", "case2", "case3", "case4"] : Object.keys(schema);
  const parsed = extractJsonFromAnswer(a.text, keys, schema);
  return { status: "ok", answer_text: a.text, answer: parsed, format_not_followed: !bareJson(a.text), finish_reason: a.finish, ...score(parsed) };
}

function runAnalyse(ctx) {
  const fixture = loadFixture("analyse-v1");
  return runJson(ctx, "analyse", buildAnalysePrompt(fixture), fixture.required_output.schema, (x) => scoreAnalyse(x, fixture));
}

function runDecide(ctx) {
  const fixture = loadFixture("decide-v1");
  return runJson(ctx, "decide", buildDecidePrompt(fixture), fixture.required_output.schema, (x) => scoreDecide(x, fixture));
}

function runResearch(ctx) {
  const fixture = loadFixture("research-v1");
  const sources = readSources(ctx.dir);
  if (!sources) throw new StageFailure(FAILED.notFinished, "the web sources were not fetched; run fetch-sources first");
  if (!sources.some((s) => s.kind === "official" && s.available && s.text)) {
    throw new StageFailure(FAILED.notFinished, "none of the official web sources could be fetched, so no answer can be judged; run fetch-sources again");
  }
  return runJson(ctx, "research", buildResearchPrompt(fixture, sourcePackText(sources)), fixture.required_output.schema, (x) => scoreResearch(x, sources, fixture));
}

async function runPress(ctx) {
  const fixture = loadFixture("press-v1");
  const a = await answerOf(ctx, "press", ask("press", buildPressPrompt(fixture)));
  return { status: "ok", answer_text: a.text, finish_reason: a.finish, ...scorePress(a.text, fixture) };
}

// ---------- part 2 ----------

async function runDesign(ctx) {
  const fixture = loadFixture("design-v1");
  const a = await answerOf(ctx, "design", ask("design", buildDesignPrompt(fixture)));
  const parsed = extractDesign(a.text, fixture);
  return { status: "ok", answer_text: a.text, answer: parsed, format_not_followed: !bareJson(a.text), finish_reason: a.finish, ...scoreDesign(parsed, fixture) };
}

// Keeps the recorded checks small enough for the result file.
function trimChecks(checks) {
  const out = JSON.parse(JSON.stringify(checks, (k, v) => (typeof v === "string" && v.length > 4000 ? `${v.slice(0, 4000)} [cut]` : v)));
  if (out.page?.text) out.page.text = out.page.text.slice(0, 2000);
  return out;
}

// A stage whose answer is made into something and checked by tools. Tools that are
// missing stop it before anything is sent. An answer whose checks could not be made
// (a tool broke, not the answer) is kept, and checked again on resume without a new request.
// `tooSlow` says whether the checks failed for want of time, and `answerIsSlow` whether this
// host was free and does the same work on a known-good answer at its normal speed: after
// SLOW_CHECKS_BEFORE_CONTROL slow checks of one answer that means that the answer is slow,
// and it is scored.
async function runArtifact(ctx, stage, { prompt, check, score, toolProblem = () => null, before, slim = (c) => c, needs = () => null, tooSlow = () => false, answerIsSlow }) {
  const missing = missingTools(stage, ctx.opts.found);
  const need = needs();
  if (need) missing.push(need);
  if (missing.length) throw new StageFailure(FAILED.notFinished, `tools missing, nothing was sent: ${missing.join("; ")}`);
  const prepared = before ? await before() : null;
  const work = ctx.work ?? path.join(modelDir(ctx.dir, ctx.model), stage);
  const reuse = (ctx.again || ctx.previous?.recheck) && typeof ctx.previous.answer_text === "string";
  let answer;
  if (reuse) answer = { text: ctx.previous.answer_text, finish: ctx.previous.finish_reason };
  else {
    const a = await answerOf(ctx, stage, ask(stage, prompt()));
    answer = { text: a.text, finish: a.finish };
  }
  ensureDir(work);
  writeFileAtomic(path.join(work, "answer.md"), answer.text);
  const keep = { answer_text: answer.text, finish_reason: answer.finish, ...(reuse ? { checked_again: true } : {}) };
  let slowChecks = (reuse && ctx.previous.slow_checks) || 0;
  const open = (why) => ({ status: FAILED.notFinished, reason: `the answer could not be checked: ${why}`, ...keep, recheck: true, ...(slowChecks ? { slow_checks: slowChecks } : {}) });
  let checks;
  let problem;
  try {
    checks = await check(answer.text, work, prepared);
    problem = toolProblem(checks);
    if (problem && tooSlow(checks)) {
      if (slowChecks >= SLOW_CHECKS_BEFORE_CONTROL && (await answerIsSlow(checks, work))) {
        problem = null;
        checks.slow_page = `too slow in ${slowChecks + 1} checks, in the last one on a free host that rendered the known-good sample at its normal speed: ${checks.render.tooSlow}`;
      }
      slowChecks += 1;
    }
  } catch (err) {
    return open(err.message);
  }
  if (problem) return { ...open(problem), checks: trimChecks(slim(checks)) };
  return { status: "ok", ...keep, checks: trimChecks(slim(checks)), ...score(checks) };
}

async function toolchainFor(ctx, fixture) {
  const tc = await (ctx.opts.ensureToolchain || ensureToolchain)(ctx.dir, fixture);
  if (tc.failed) throw new StageFailure(FAILED.notFinished, `the packages of the prepared project could not be installed, nothing was sent: ${tc.failed}`);
  return tc;
}

function runBuildStage(ctx, stage = "build", brief) {
  const fixture = loadFixture("build-v1");
  return runArtifact(ctx, stage, {
    before: () => toolchainFor(ctx, fixture),
    prompt: () => buildBuildPrompt(fixture, brief),
    check: (text, workDir, toolchain) => checkBuild(text, fixture, { workDir, toolchain, tools: ctx.opts.buildTools }),
    score: (checks) => scoreBuild(checks, fixture),
    toolProblem: buildToolProblem,
  });
}

function runTestStage(ctx) {
  const fixture = loadFixture("test-v1");
  return runArtifact(ctx, "test", {
    prompt: () => buildTestPrompt(fixture),
    check: (text, workDir) => checkTestStage(text, fixture, { workDir, ...(ctx.opts.runTest ? { runTest: ctx.opts.runTest } : {}) }),
    score: (checks) => scoreTestStage(checks, fixture),
    toolProblem: testToolProblem,
  });
}

function runVideoStage(ctx, stage = "video", brief, sourceText) {
  const fixture = loadFixture("video-v1");
  const tools = { ...(ctx.opts.render ? { render: ctx.opts.render } : {}), ...(ctx.opts.gcds ? { gcds: ctx.opts.gcds } : {}) };
  return runArtifact(ctx, stage, {
    prompt: () => buildVideoPrompt(fixture, brief),
    check: (text, workDir) => checkVideo(text, fixture, { workDir, ...tools }),
    tooSlow: (checks) => Boolean(checks.render?.tooSlow),
    answerIsSlow: (checks, workDir) => pageIsSlow(checks, fixture, { workDir, ...tools }),
    score: (checks) => scoreVideo(checks, fixture, sourceText ?? videoSourceText(fixture)),
    toolProblem: videoToolProblem,
    slim: slimVideoChecks,
    needs: () => gcdsFontsMissing(ctx.opts.gcds),
  });
}

function runShowcase(ctx) {
  const brief = showcaseBrief(ctx.dir, ctx.model, ctx.label);
  return runBuildStage(ctx, "showcase", brief);
}

async function runPromo(ctx) {
  // a saved answer is judged on the material it was made from, not on today's scores
  const saved = (ctx.again || ctx.previous?.recheck) && typeof ctx.previous.answer_text === "string";
  const sent = saved ? sentPromoBrief(ctx.dir, ctx.model, ctx.previous.answer_text) : null;
  const unknown = saved && !sent;
  // a score that stands is better than one on figures that the answer may never have seen
  if (unknown && ctx.previous.status === "ok") throw new StageFailure(FAILED.notFinished, "the record of its request is gone, so the figures it was given are not known");
  const brief = sent || promoBrief(ctx.dir, ctx.model, ctx.label);
  const result = await runVideoStage(ctx, "promo", brief, brief);
  if (unknown && result.status === "ok") result.remarks = [...(result.remarks || []), "judged on the scores of the day of the check, because the record of its request is gone; figures it was given before may count as invented"];
  return result;
}

const RUN = {
  probes: runProbes, selfguide: runSelfguide, research: runResearch, analyse: runAnalyse, decide: runDecide, press: runPress,
  design: runDesign, build: (ctx) => runBuildStage(ctx), test: runTestStage, video: (ctx) => runVideoStage(ctx), showcase: runShowcase, promo: runPromo,
};

// ---------- all stages of one model ----------

const FIGURES = ["requests", "retries", "waited_seconds", "seconds", "tokens", "tokens_in"];
const fixtureRevision = (stage) => (FIXTURE_OF[stage] ? loadFixture(FIXTURE_OF[stage]).revision ?? null : null);
// The revision that a saved answer was asked with; `fixture_revision` is the one it was checked with.
const askedRevision = (previous) => previous?.asked_revision ?? previous?.fixture_revision ?? null;

// `opts` replaces tools in tests: { found, ensureToolchain, buildTools, runTest, render, gcds }.
export async function runAllStages({ dir, model, maxRequests = 30, stages = STAGES, catalogLabel = model, clock, opts = {} }) {
  const runner = new Runner({ dir, model, maxRequests, clock });
  putBackFiles(dir, model);
  writeJsonAtomic(path.join(modelDir(dir, model), "model.json"), { model, label: catalogLabel, max_requests: maxRequests });

  // a stage after which the model stayed unavailable or was not found
  let down = null;
  for (const stage of stages) {
    if (!RUN[stage]) throw new Error(`unknown stage ${stage}`);
    const file = stageResultPath(dir, model, stage);
    const previous = readJson(file);
    // only a finished stage is skipped; a failed one is tried again
    if (isDone(previous)) continue;
    const keepFrom = (result) => {
      if (previous?.capability) result.capability = previous.capability;
      if (previous?.q1) result.q1 = previous.q1;
      // an answer still waiting for its checks is not thrown away by a later failure
      if (previous?.recheck && typeof previous.answer_text === "string") Object.assign(result, { answer_text: previous.answer_text, finish_reason: previous.finish_reason, recheck: true, asked_revision: askedRevision(previous), ...(previous.slow_checks ? { slow_checks: previous.slow_checks } : {}) });
      return result;
    };
    // an answer waiting only for its checks needs no request, so it is still checked
    const onlyChecks = previous?.recheck && typeof previous.answer_text === "string" && !["probes", "selfguide"].includes(stage);
    let result;
    let stop = null;
    if (down && !onlyChecks) {
      result = keepFrom({ status: down.err.status, reason: `not sent: the model stayed ${down.err.status === FAILED.notFound ? "not found" : "unavailable"} in the ${down.stage} stage of this session (${down.err.reason})`, not_sent: true });
    } else {
      try {
        result = await RUN[stage]({ dir, model, label: catalogLabel, runner, previous, opts });
      } catch (err) {
        if (err instanceof RouterNotReachable) stop = err;
        if (err instanceof StageFailure && err.modelDown) down ??= { stage, err };
        result = keepFrom(err instanceof StageFailure ? { status: err.status, reason: err.reason } : { status: FAILED.notFinished, reason: `fault in the test set: ${err.message}` });
      }
    }
    if (result.stop instanceof RouterNotReachable) stop = result.stop;
    if (result.stop instanceof StageFailure && result.stop.modelDown) down ??= { stage, err: result.stop };
    delete result.stop;
    // figures and events of earlier tries of this stage stay visible
    const now = runner.takeStageFigures();
    const add = (key) => (previous && previous[key] === null) || now[key] === null ? null : Number(((previous?.[key] || 0) + now[key]).toFixed(2));
    writeJsonAtomic(file, {
      stage, model, ...result, ...(result.checked_again ? { asked_revision: askedRevision(previous) } : {}),
      ...Object.fromEntries(FIGURES.map((key) => [key, add(key)])),
      events: [...(previous?.events || []), ...now.events],
      fixture_revision: fixtureRevision(stage), recorded_at: new Date().toISOString(),
    });
    if (stop) throw stop;
  }
  return { runner };
}

// ---------- saved answers, checked again ----------

// The promo comes first: when it has no score yet and the record of its request is gone, its
// material is built again from the scores of the other stages, which must then still be the
// old ones.
export const RECHECK_ORDER = ["promo", ...STAGES.filter((s) => s !== "probes" && s !== "promo")];

// What a stage made from its answer stands in the folder of the stage. A recheck makes its
// files in "<stage>.new", and only when it is through are they put in the place of the old
// ones, which are in "<stage>.before" for that moment. A folder of that name that is still
// there comes from a recheck that was broken off, and holds the files of the score that stands.
const besides = (dir, model, stage, end = "") => path.join(path.dirname(stageResultPath(dir, model, stage)), `${stage}${end}`);
export function putBackFiles(dir, model) {
  for (const stage of STAGES) {
    const before = besides(dir, model, stage, ".before");
    if (!fs.existsSync(before)) continue;
    const work = besides(dir, model, stage);
    fs.rmSync(work, { recursive: true, force: true });
    fs.renameSync(before, work);
  }
}

// The same result, with every path in the folder `from` written as one in `to`.
function withFolder(result, from, to) {
  const inJson = (p) => JSON.stringify(p).slice(1, -1);
  return JSON.parse(JSON.stringify(result).split(inJson(from)).join(inJson(to)));
}

// The scores that a result had before, the oldest first, with the one that is replaced now.
function earlierScores(previous, score, revision) {
  const list = previous.earlier_scores || [];
  if (previous.status !== "ok" || (previous.score === score && (previous.fixture_revision ?? null) === revision)) return list;
  return [...list, { score: previous.score, fixture_revision: previous.fixture_revision ?? null, scored_at: previous.checked_at ?? previous.recorded_at ?? null }];
}

// Checks the saved answers of one model again with today's checks, and sends nothing. A
// score that stood stays, with what was made from the answer, when the new check cannot be
// made or is broken off; one that is replaced is kept in `earlier_scores`. Returns for each
// stage { stage, before, now, reason?, kept?, asked_revision, revision }.
export async function recheckAnswers({ dir, model, stages = STAGES, catalogLabel = model, opts = {} }) {
  const done = [];
  putBackFiles(dir, model);
  for (const stage of RECHECK_ORDER.filter((s) => stages.includes(s))) {
    const file = stageResultPath(dir, model, stage);
    const previous = readJson(file);
    if (!hasSavedAnswer(stage, previous)) continue;
    const had = previous.status === "ok";
    const [work, fresh, before] = ["", ".new", ".before"].map((end) => besides(dir, model, stage, end));
    const dropFresh = () => fs.rmSync(fresh, { recursive: true, force: true });
    dropFresh();
    let result;
    try {
      result = await RUN[stage]({ dir, model, label: catalogLabel, runner: null, previous, opts, again: true, work: fresh });
    } catch (err) {
      result = { status: FAILED.notFinished, reason: err instanceof StageFailure ? err.reason : `fault in the test set: ${err.message}` };
    }
    delete result.stop;
    const row = { stage, before: had ? previous.score : null, now: result.status === "ok" ? result.score : null, asked_revision: askedRevision(previous), revision: fixtureRevision(stage) };
    if (result.status !== "ok") row.reason = result.reason;
    if (result.status !== "ok" && (had || !result.recheck)) {
      // the old result says more than this one
      dropFresh();
      done.push({ ...row, kept: true });
      continue;
    }
    const earlier = earlierScores(previous, result.score, row.revision);
    const made = fs.existsSync(fresh);
    if (made) {
      if (fs.existsSync(work)) fs.renameSync(work, before);
      fs.renameSync(fresh, work);
    }
    writeJsonAtomic(file, {
      stage, model, ...withFolder(result, fresh, work), checked_again: true, asked_revision: row.asked_revision, ...(earlier.length ? { earlier_scores: earlier } : {}),
      ...Object.fromEntries(FIGURES.map((key) => [key, previous[key] ?? null])),
      events: previous.events || [], fixture_revision: row.revision, recorded_at: previous.recorded_at ?? null, checked_at: new Date().toISOString(),
    });
    // under a name that is never put back, so that it may also be broken off here
    if (fs.existsSync(before)) fs.renameSync(before, fresh);
    dropFresh();
    done.push(row);
  }
  return done;
}

// ---------- the plan, shown before the first request ----------

// A chained prompt holds the model's own answers, so its size is known only then: an estimate.
const CHAINED_IN = 9000;

// What a run will send, without retries. Output figures are limits, not estimates.
export function planRun({ dir, models, stages = STAGES, maxRequests = 30 }) {
  const catalogue = new Map(listAllAllowlistedModels().map((m) => [m.compositeId, m]));
  const sources = readSources(dir);
  const fixture = (n) => loadFixture(`${n}-v1`);
  return models.map((model) => {
    const entry = catalogue.get(model);
    const requests = [];
    const skipped = [];
    const older = [];
    for (const stage of stages) {
      const previous = readJson(stageResultPath(dir, model, stage));
      if (isDone(previous)) {
        skipped.push(stage);
        if (hasSavedAnswer(stage, previous) && (previous.fixture_revision ?? null) !== fixtureRevision(stage)) older.push(stage);
      } else if (stage === "probes") {
        for (const { key, body } of buildProbes()) {
          if (typeof probesBefore(previous)[key]?.supported !== "boolean") requests.push({ stage, in: tokensOf(JSON.stringify(body)), out: body.max_tokens });
        }
      } else if (stage === "selfguide") {
        if (previous?.q1?.finish_reason !== "stop") requests.push({ stage, in: tokensOf(buildSelfguidePrompt(fixture("selfguide"), entry?.label)), out: STAGE_LIMITS.selfguide.max_tokens });
        requests.push({ stage, in: STAGE_LIMITS.selfguide.max_tokens, out: STAGE_LIMITS.selfguide2.max_tokens });
      } else if (previous?.recheck && typeof previous.answer_text === "string") {
        // the answer is there; only its checks are made again
        skipped.push(`${stage} (checked again, nothing sent)`);
      } else if (CHAINED_STAGES.includes(stage)) {
        requests.push({ stage, in: CHAINED_IN, out: STAGE_LIMITS[stage].max_tokens });
      } else {
        const prompt = {
          design: () => buildDesignPrompt(fixture("design")),
          build: () => buildBuildPrompt(fixture("build")),
          test: () => buildTestPrompt(fixture("test")),
          video: () => buildVideoPrompt(fixture("video")),
          analyse: () => buildAnalysePrompt(fixture("analyse")),
          decide: () => buildDecidePrompt(fixture("decide")),
          press: () => buildPressPrompt(fixture("press")),
          research: () => buildResearchPrompt(fixture("research"), sources ? sourcePackText(sources) : "x".repeat(7 * SOURCE_CUT)),
        }[stage]();
        requests.push({ stage, in: tokensOf(prompt), out: STAGE_LIMITS[stage].max_tokens });
      }
    }
    const sum = (key) => requests.reduce((a, r) => a + r[key], 0);
    const sent = countPriorRequests(dir, model);
    return {
      model, provider: model.split("/")[0], planned_requests: requests.length, already_sent: sent, cap: maxRequests, left: Math.max(0, maxRequests - sent),
      skipped, older_revision: older, tokens_in: sum("in"), tokens_out_limit: sum("out"),
      cloudflare_units_limit: entry?.neuronsPer1kIn ? Math.round(estimateCloudflareNeurons(entry, sum("in"), sum("out"))) : null,
    };
  });
}

export function formatPlan({ runId, dir, plan }) {
  const n = (x) => x.toLocaleString("en-US");
  const lines = [`Run: ${runId}`, `Run folder: ${dir}`, "", "Planned (before anything is sent):"];
  for (const p of plan) {
    lines.push(`- ${p.model}: ${p.planned_requests} requests, and at most ${p.left} with retries (cap ${p.cap} for this run, ${p.already_sent} already sent)`);
    lines.push(`  about ${n(p.tokens_in)} tokens in, at most ${n(p.tokens_out_limit)} tokens out${p.cloudflare_units_limit === null ? "" : `, at most ${n(p.cloudflare_units_limit)} Cloudflare units`}`);
    if (p.skipped.length) lines.push(`  already done, not sent again: ${p.skipped.join(", ")}`);
    if (p.older_revision?.length) lines.push(`  scored with an older revision of the fixture: ${p.older_revision.join(", ")}; "model-test recheck --run ${runId}" checks the saved answers again, nothing is sent`);
    if (p.planned_requests > p.left) lines.push(`  WARNING: the cap leaves ${p.left} requests, so not every stage can finish`);
  }
  const sum = (key) => plan.reduce((a, p) => a + p[key], 0);
  lines.push(`Total: ${sum("planned_requests")} requests planned, at most ${sum("left")} with retries.`, "");
  return lines.join("\n");
}
