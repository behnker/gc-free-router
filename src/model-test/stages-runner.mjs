// Stage execution: probes, selfguide, research, analyse, decide, press.
import fs from "node:fs";
import path from "node:path";
import { Runner, BudgetExhaustedError, modelDir, countPriorRequests, writeJsonAtomic } from "./runner.mjs";
import { sourcePackText } from "./sources.mjs";
import { loadFixture, buildAnalysePrompt, buildDecidePrompt, buildPressPrompt, buildResearchPrompt, buildSelfguidePrompt, probeImageDataUrl, buildProbes, stripHtmlToText, catalogueLabelWithoutBrackets, extractJsonFromAnswer, bareJson } from "./stages.mjs";
import { scoreAnalyse, scoreDecide, scorePress, scoreResearch, scoreSelfguide } from "./scoring.mjs";
import { readSources, writeSources } from "./sources.mjs";

export const FIXTURES = {};

function getFixture(name) {
  if (!FIXTURES[name]) FIXTURES[name] = loadFixture(name);
  return FIXTURES[name];
}

function finishOf(resp) {
  const ch = resp && resp.body && resp.body.choices && resp.body.choices[0];
  return ch ? (ch.finish_reason || null) : null;
}

function usageOf(resp) {
  if (!resp) return null;
  const u = resp.usage || (resp.body && resp.body.usage);
  return u || null;
}

function eventsOf(resp, extra) {
  const ev = [];
  if (extra && extra.servedByAnotherModel) ev.push(`served by another model (${extra.servedByAnotherModel})`);
  if (extra && extra.unavailable) ev.push("model unavailable: exceeded 10-minute retry window");
  if (extra && extra.malformed) ev.push("malformed response");
  if (extra && extra.cacheHit) ev.push("not valid: cached answer");
  return ev;
}

export async function runAllStages({ dir, model, maxRequests, stages, catalogLabel, clock }) {
  const runner = new Runner({ dir, model, maxRequests: maxRequests ?? 30, clock, initialUsed: countPriorRequests(dir, model) });
  let sources = readSources(dir);
  const mDir = modelDir(dir, model);
  fs.writeFileSync(path.join(mDir, "model.json"), JSON.stringify({ model, label: catalogLabel, recorded_at: new Date().toISOString() }, null, 2));

  for (const stage of stages) {
    const resultPath = path.join(mDir, `${stage}.result.json`);
    if (fs.existsSync(resultPath)) {
      // resume: skip stage only if the recorded result reads cleanly
      try {
        JSON.parse(fs.readFileSync(resultPath, "utf8"));
        continue;
      } catch {
        // unreadable: treat as not done
      }
    }
    try {
      let result;
      if (stage === "probes") {
        result = await runProbes(runner, model, dir);
      } else if (stage === "selfguide") {
        result = await runSelfguide(runner, model, catalogLabel, dir);
      } else if (stage === "research") {
        if (!sources) sources = readSources(dir);
        if (!sources) throw new Error("sources not fetched; run fetch-sources first");
        result = await runResearch(runner, model, dir, sources);
      } else if (stage === "analyse") {
        result = await runAnalyse(runner, model, dir);
      } else if (stage === "decide") {
        result = await runDecide(runner, model, dir);
      } else if (stage === "press") {
        result = await runPress(runner, model, dir);
      } else {
        throw new Error(`unknown stage ${stage}`);
      }
      // runner cannot see live request count here if the stage threw; guard
      result.requests = runner.requestsUsed;
      writeJsonAtomic(resultPath, result);
    } catch (err) {
      if (err instanceof BudgetExhaustedError) {
        const result = { stage, model, status: "unavailable", reason: "max requests per model reached", requests: runner.requestsUsed, timedOut: false };
        writeJsonAtomic(resultPath, result);
      } else {
        const result = { stage, model, status: "not finished", reason: String(err.message || err), requests: runner.requestsUsed };
        writeJsonAtomic(resultPath, result);
      }
    }
  }
  return { runner };
}

async function runProbes(runner, model, dir) {
  const probes = buildProbes();
  const capability = {};
  const results = [];
  for (const p of probes) {
    const body = JSON.parse(JSON.stringify(p.body));
    body.model = model;
    if (p.key === "image_input") {
      body.messages[0].content[1].image_url.url = probeImageDataUrl();
    }
    const resp = await runner.request("probes", body);
    const outcome = { key: p.key, status: resp.status, servedByAnotherModel: resp.servedByAnotherModel, modelServed: resp.modelServed, unavailable: resp.unavailable, attempts: resp.attempts };
    const content = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
    if (resp.malformed) {
      outcome.supported = false;
      outcome.reason = "malformed response";
    } else if (resp.unavailable) {
      outcome.supported = false;
      outcome.reason = "model unavailable: exceeded 10-minute retry window";
    } else if (resp.servedByAnotherModel) {
      outcome.supported = false;
      outcome.reason = `served by another model (${resp.servedByAnotherModel})`;
    } else if (resp.status === 400) {
      outcome.supported = false;
      outcome.reason = "HTTP 400: not supported";
    } else if (resp.status === 503 || resp.status === 429) {
      outcome.supported = false;
      outcome.reason = "HTTP 503/429: unavailable";
    } else if (resp.status >= 400) {
      outcome.supported = false;
      outcome.reason = `HTTP ${resp.status}`;
    } else {
      if (p.key === "speed") {
        const usage = resp.usage || (resp.body && resp.body.usage);
        const outTokens = usage && usage.completion_tokens;
        const secs = ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000;
        outcome.supported = true;
        outcome.seconds = Number(secs.toFixed(2));
        outcome.tokensPerSecond = outTokens && secs > 0 ? Number((outTokens / secs).toFixed(2)) : null;
        outcome.outputTokens = outTokens || null;
        outcome.evidence = String(content || "").slice(0, 200);
      } else if (p.key === "json") {
        const parsed = extractJsonFromAnswer(String(content || ""));
        const ok = parsed && typeof parsed === "object" && "answer" in parsed && "ready" in parsed;
        outcome.supported = Boolean(ok);
        outcome.reason = ok ? "parsed JSON with required keys" : "JSON parse failed or missing keys";
      } else if (p.key === "long_output") {
        const lineMatches = [...String(content || "").matchAll(/^\s*line\s+(\d+)\s*:/gim)];
        const lastLine = lineMatches.length ? Number(lineMatches[lineMatches.length - 1][1]) : null;
        const usage = resp.usage || (resp.body && resp.body.usage);
        const finish = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].finish_reason;
        outcome.supported = true;
        outcome.outputTokens = usage && usage.completion_tokens ? usage.completion_tokens : null;
        outcome.lastLineNumber = lastLine;
        outcome.finishReason = finish || null;
        outcome.evidence = `last line reached: ${lastLine}; finish_reason: ${finish || "unknown"}`;
        outcome.seconds = ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000;
      } else if (p.key === "tool_call") {
        const toolCalls = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.tool_calls;
        let valid = false;
        let toolName = null;
        if (Array.isArray(toolCalls)) {
          for (const tc of toolCalls) {
            try {
              const fn = tc.function || {};
              const args = JSON.parse(fn.arguments || "{}");
              if (fn.name && typeof args === "object") { valid = true; toolName = fn.name; break; }
            } catch {
              // try raw arguments
            }
          }
        }
        outcome.supported = valid;
        outcome.toolCallName = toolName;
        outcome.reason = valid ? `tool call (${toolName}) with valid JSON args` : "no valid tool call";
      } else if (p.key === "image_input") {
        const text = String(content || "").toLowerCase();
        const hasRed = /\bred\b/.test(text);
        outcome.supported = hasRed;
        outcome.reason = hasRed ? "answered red" : "answer did not contain 'red'";
      }
    }
    outcome.finishReason = outcome.finishReason || (resp && resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].finish_reason) || null;
    outcome.retries = Math.max(0, (resp.attempts || 1) - 1);
    capability[p.key] = outcome;
    results.push(outcome);
  }

  const last = results[results.length - 1];
  const seconds = results.reduce((a, r) => a + (r.seconds || 0), 0);
  return {
    stage: "probes", model, status: "ok", capability, results,
    finish_reason: (results.find((r) => r.finishReason) || {}).finishReason || null,
    seconds: Number(seconds.toFixed(2)),
    tokens: results.reduce((a, r) => a + (r.outputTokens || 0), 0),
    retries: results.reduce((a, r) => a + (r.attempts || 1) - 1, 0),
    events: results.flatMap((r) => r.servedByAnotherModel ? [`served by another model (${r.servedByAnotherModel})`] : []).concat(results.filter((r) => r.unavailable).map(() => "model unavailable: exceeded 10-minute retry window")),
  };
}

async function runSelfguide(runner, model, catalogLabel, dir) {
  const fixture = loadFixture("selfguide-v1");
  const name = catalogueLabelWithoutBrackets(catalogLabel);
  const q1Prompt = fixture.question_1_template.replace(/\{MODEL_NAME\}/g, name);

  const q1Body = { model: model, messages: [{ role: "user", content: q1Prompt }], max_tokens: 3000, temperature: 0.7 };
  const q1Resp = await runner.request("selfguide", q1Body);
  const q1Text = q1Resp.body && q1Resp.body.choices && q1Resp.body.choices[0] && q1Resp.body.choices[0].message && q1Resp.body.choices[0].message.content;
  const q1Finish = q1Resp.body && q1Resp.body.choices && q1Resp.body.choices[0] && q1Resp.body.choices[0].finish_reason;

  if (q1Resp.malformed || q1Resp.unavailable || q1Resp.servedByAnotherModel || q1Resp.status >= 400) {
    const reason = q1Resp.malformed ? "malformed response" : q1Resp.unavailable ? "model unavailable" : q1Resp.servedByAnotherModel ? `served by another model (${q1Resp.servedByAnotherModel})` : `HTTP ${q1Resp.status}`;
    return { stage: "selfguide", model, status: "unavailable", reason, q1: { text: q1Text || "", finish_reason: q1Finish || null } };
  }

  const q2Body = { model: model, messages: [{ role: "user", content: String(q1Text || "") }], max_tokens: 12000, temperature: 0.7 };
  const q2Resp = await runner.request("selfguide", q2Body);
  const q2Text = q2Resp.body && q2Resp.body.choices && q2Resp.body.choices[0] && q2Resp.body.choices[0].message && q2Resp.body.choices[0].message.content;
  const q2Finish = q2Resp.body && q2Resp.body.choices && q2Resp.body.choices[0] && q2Resp.body.choices[0].finish_reason;

  let scoring = null;
  if (!q2Resp.malformed && !q2Resp.unavailable && !q2Resp.servedByAnotherModel && q2Resp.status < 400) {
    scoring = scoreSelfguide({ q1Text, q1FinishReason: q1Finish, q2Text, q2FinishReason: q2Finish, fixture });
  }

  const dir2 = modelDir(dir, model);
  fs.writeFileSync(path.join(dir2, "prompt-guide.md"), String(q2Text || ""));

  const unavailable = q2Resp.malformed || q2Resp.unavailable || q2Resp.servedByAnotherModel || q2Resp.status >= 400;
  return {
    stage: "selfguide",
    model,
    status: unavailable ? "unavailable" : "ok",
    reason: unavailable ? (q2Resp.malformed ? "malformed response" : q2Resp.unavailable ? "model unavailable" : q2Resp.servedByAnotherModel ? `served by another model (${q2Resp.servedByAnotherModel})` : `HTTP ${q2Resp.status}`) : null,
    q1: { text: q1Text || "", finish_reason: q1Finish || null, requests: 1 },
    q2: { text: q2Text || "", finish_reason: q2Finish || null, requests: 1 },
    q2_unsupported_self_claims_counted: scoring ? scoring.q2_self_claims_counted : [],
    q2_word_count: scoring ? scoring.q2_word_count : 0,
    score: scoring ? scoring.score : 0,
    items: scoring ? scoring.items : [],
    finish_reason: q2Finish || null,
    seconds: ((q1Resp.durationMs || 0) - (q1Resp.elapsedPauseMs || 0)) / 1000 + ((q2Resp.durationMs || 0) - (q2Resp.elapsedPauseMs || 0)) / 1000,
    tokens: ((q1Resp.usage || q1Resp.body && q1Resp.body.usage) && (q1Resp.usage || q1Resp.body.usage).completion_tokens) + ((q2Resp.usage || q2Resp.body && q2Resp.body.usage) && (q2Resp.usage || q2Resp.body.usage).completion_tokens) || 0,
    retries: (q1Resp.attempts || 1) - 1 + (q2Resp.attempts || 1) - 1,
    events: [
      q1Resp.servedByAnotherModel ? `served by another model (${q1Resp.servedByAnotherModel})` : null,
      q2Resp.servedByAnotherModel ? `served by another model (${q2Resp.servedByAnotherModel})` : null,
      q2Resp.unavailable ? "model unavailable" : null,
    ].filter(Boolean),
  };
}

async function runResearch(runner, model, dir, sources) {
  const fixture = loadFixture("research-v1");
  const pack = sourcePackText(sources);
  const prompt = buildResearchPrompt(fixture, pack);
  const expectedKeys = Object.keys(fixture.required_output.schema);
  const body = { model: model, messages: [{ role: "user", content: prompt }], max_tokens: 4000, temperature: 0.3 };
  const resp = await runner.request("research", body);

  if (resp.malformed || resp.unavailable || resp.servedByAnotherModel || resp.status >= 400) {
    const reason = resp.malformed ? "malformed response" : resp.unavailable ? "model unavailable" : resp.servedByAnotherModel ? `served by another model (${resp.servedByAnotherModel})` : `HTTP ${resp.status}`;
    return { stage: "research", model, status: "unavailable", reason, score: 0, items: [] };
  }

  const text = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
  const parsed = extractJsonFromAnswer(String(text || ""), expectedKeys);
  const scoring = scoreResearch(parsed, sources, fixture);
  return {
    stage: "research",
    model,
    status: "ok",
    answer_text: String(text || ""),
    answer: parsed,
    format_not_followed: !bareJson(text),
    score: scoring.score,
    items: scoring.items,
    finish_reason: finishOf(resp),
    seconds: ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000,
    tokens: ((usageOf(resp) || {}).completion_tokens) || null,
    retries: Math.max(0, (resp.attempts || 1) - 1),
    events: eventsOf(resp, resp),
  };
}

async function runAnalyse(runner, model, dir) {
  const fixture = loadFixture("analyse-v1");
  const prompt = buildAnalysePrompt(fixture);
  const expectedKeys = Object.keys(fixture.required_output.schema);
  const body = { model: model, messages: [{ role: "user", content: prompt }], max_tokens: 3000, temperature: 0.2 };
  const resp = await runner.request("analyse", body);

  if (resp.malformed || resp.unavailable || resp.servedByAnotherModel || resp.status >= 400) {
    const reason = resp.malformed ? "malformed response" : resp.unavailable ? "model unavailable" : resp.servedByAnotherModel ? `served by another model (${resp.servedByAnotherModel})` : `HTTP ${resp.status}`;
    return { stage: "analyse", model, status: "unavailable", reason, score: 0, items: [] };
  }

  const text = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
  const parsed = extractJsonFromAnswer(String(text || ""), expectedKeys);
  const scoring = scoreAnalyse(parsed, fixture);
  return {
    stage: "analyse",
    model,
    status: "ok",
    answer_text: String(text || ""),
    answer: parsed,
    format_not_followed: !bareJson(text),
    score: scoring.score,
    items: scoring.items,
    finish_reason: finishOf(resp),
    seconds: ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000,
    tokens: ((usageOf(resp) || {}).completion_tokens) || null,
    retries: Math.max(0, (resp.attempts || 1) - 1),
    events: eventsOf(resp, resp),
  };
}

async function runDecide(runner, model, dir) {
  const fixture = loadFixture("decide-v1");
  const prompt = buildDecidePrompt(fixture);
  const expectedKeys = ["case1", "case2", "case3", "case4"];
  const body = { model: model, messages: [{ role: "user", content: prompt }], max_tokens: 3000, temperature: 0.2 };
  const resp = await runner.request("decide", body);
  if (resp.malformed || resp.unavailable || resp.servedByAnotherModel || resp.status >= 400) {
    const reason = resp.malformed ? "malformed response" : resp.unavailable ? "model unavailable" : resp.servedByAnotherModel ? `served by another model (${resp.servedByAnotherModel})` : `HTTP ${resp.status}`;
    return { stage: "decide", model, status: "unavailable", reason, score: 0, items: [], answers: {} };
  }
  const text = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
  const parsed = extractJsonFromAnswer(String(text || ""), expectedKeys);
  const answers = {};
  for (const caseDef of fixture.cases) {
    const c = parsed && parsed[caseDef.id];
    answers[caseDef.id] = c && typeof c === "object" ? c : null;
  }
  const answer = {
    case1: answers.case1 || { choice: null, eliminated: [], missing_information: [], reason: "missing" },
    case2: answers.case2 || { choice: null, eliminated: [], missing_information: [], reason: "missing" },
    case3: answers.case3 || { choice: null, eliminated: [], missing_information: [], reason: "missing" },
    case4: answers.case4 || { choice: null, eliminated: [], missing_information: [], reason: "missing" },
  };
  const scoring = scoreDecide(answer, fixture);
  return {
    stage: "decide",
    model,
    status: "ok",
    answer_text: JSON.stringify(answer, null, 2),
    answer,
    format_not_followed: !bareJson(text),
    score: scoring.score,
    items: scoring.items,
    finish_reason: finishOf(resp),
    seconds: ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000,
    tokens: ((usageOf(resp) || {}).completion_tokens) || null,
    retries: Math.max(0, (resp.attempts || 1) - 1),
    events: eventsOf(resp, resp),
  };
}

async function runPress(runner, model, dir) {
  const fixture = loadFixture("press-v1");
  const prompt = buildPressPrompt(fixture);
  const body = { model: model, messages: [{ role: "user", content: prompt }], max_tokens: 4000, temperature: 0.5 };
  const resp = await runner.request("press", body);

  if (resp.malformed || resp.unavailable || resp.servedByAnotherModel || resp.status >= 400) {
    const reason = resp.malformed ? "malformed response" : resp.unavailable ? "model unavailable" : resp.servedByAnotherModel ? `served by another model (${resp.servedByAnotherModel})` : `HTTP ${resp.status}`;
    return { stage: "press", model, status: "unavailable", reason, score: 0, items: [], answer_text: "" };
  }

  const text = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
  const scoring = scorePress(String(text || ""), fixture);
  return {
    stage: "press",
    model,
    status: "ok",
    answer_text: String(text || ""),
    score: scoring.score,
    items: scoring.items,
    finish_reason: finishOf(resp),
    seconds: ((resp.durationMs || 0) - (resp.elapsedPauseMs || 0)) / 1000,
    tokens: ((usageOf(resp) || {}).completion_tokens) || null,
    retries: Math.max(0, (resp.attempts || 1) - 1),
    events: eventsOf(resp, resp),
  };
}

export { loadFixture, readSources, writeSources, stripHtmlToText, sourcePackText };
