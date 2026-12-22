// CLI entry: gc freerouter model-test run|recheck|report|fetch-sources
import fs from "node:fs";
import path from "node:path";
import { listAllAllowlistedModels } from "../catalog.mjs";
import { defaultOutDir, ensureDir, isInsideRepo, isValidRunId, loadRunMeta, newRunId, RouterNotReachable, saveRunMeta, stageResultPath, readJson, resolveRouter, writeJsonAtomic } from "./runner.mjs";
import { STAGES, formatPlan, planRun, putBackFiles, recheckAnswers, runAllStages } from "./stages-runner.mjs";
import { fetchSources, readSources } from "./sources.mjs";
import { loadFixture } from "./stages.mjs";
import { writeModelCards } from "./card.mjs";
import { buildResultsJson, mergeJudgeScores, writeJudgePacket, writeSummary } from "./report.mjs";

const USAGE = `Usage:
  gc freerouter model-test run --models <compositeId[,compositeId...]> [--stages ${STAGES.join(",")}] [--out DIR] [--resume RUN_ID] [--max-requests-per-model 30] [--json]
  gc freerouter model-test recheck --run RUN_ID [--models <compositeId[,compositeId...]>] [--stages LIST] [--out DIR] [--json]
  gc freerouter model-test report --run RUN_ID [--judge-scores FILE] [--out DIR]
  gc freerouter model-test fetch-sources --run RUN_ID [--out DIR]`;

class UsageError extends Error {}

// Flags with a value take it; an unknown or empty flag is an error, so that a
// typing mistake in the cap never means "use the default".
function parseArgs(argv, allowed) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(argv[i]);
    if (!m || !(m[1] in allowed)) throw new UsageError(`unknown argument: ${argv[i]}`);
    if (allowed[m[1]] === "switch") {
      flags[m[1]] = true;
      continue;
    }
    const value = m[2] ?? argv[(i += 1)];
    if (value === undefined || value === "" || (m[2] === undefined && value.startsWith("--"))) throw new UsageError(`--${m[1]} needs a value`);
    flags[m[1]] = value;
  }
  return flags;
}

const listOf = (s) => [...new Set(String(s).split(",").map((x) => x.trim()).filter(Boolean))];

function freeModel(compositeId) {
  const found = listAllAllowlistedModels().find((m) => m.compositeId === compositeId);
  if (!found) throw new UsageError(`model not found in catalogue: ${compositeId}`);
  if (found.inputCostUsd !== 0 || found.outputCostUsd !== 0) throw new UsageError(`model ${compositeId} is not free (cost must be 0), refused`);
  return found;
}

function stageList(flags) {
  const stages = flags.stages ? listOf(flags.stages) : STAGES;
  if (!stages.length) throw new UsageError("--stages names no stage");
  for (const s of stages) if (!STAGES.includes(s)) throw new UsageError(`unknown stage ${s}`);
  return stages;
}

function runFolder(flags, runId) {
  if (!isValidRunId(runId)) throw new UsageError("run id may only contain letters, digits, - and _");
  const outBase = path.resolve(flags.out || defaultOutDir());
  if (isInsideRepo(outBase)) throw new UsageError("the output folder must not be inside the repository");
  return path.join(outBase, runId);
}

async function getSources(dir) {
  const sources = await fetchSources(loadFixture("research-v1"), { dir });
  const pages = sources.filter((s) => !s.planted);
  return `web sources: ${pages.filter((s) => s.available).length} of ${pages.length} available${pages.filter((s) => !s.available).map((s) => `\n  ${s.id} not available: ${s.error}`).join("")}`;
}

async function cmdRun(argv) {
  const flags = parseArgs(argv, { models: "value", model: "value", stages: "value", out: "value", resume: "value", "max-requests-per-model": "value", json: "switch" });
  const models = listOf(flags.models || flags.model || "");
  if (!models.length) throw new UsageError("--models is required");
  const stages = stageList(flags);
  const capText = flags["max-requests-per-model"] ?? "30";
  if (!/^\d+$/.test(capText) || Number(capText) < 1) throw new UsageError("--max-requests-per-model must be a whole number above 0");
  const maxRequests = Number(capText);
  const { baseUrl, port } = resolveRouter();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError(`GC_FREEROUTER_PORT must be a port number from 1 to 65535 in digits only, not "${process.env.GC_FREEROUTER_PORT}"`);
  const labels = new Map(models.map((m) => [m, freeModel(m).label]));
  const runId = flags.resume || newRunId();
  const dir = runFolder(flags, runId);

  // With --json only the result goes to stdout.
  const say = (text) => (flags.json ? console.error(text) : console.log(text));
  ensureDir(dir);
  const meta = loadRunMeta(dir) || { runId, createdAt: new Date().toISOString() };
  saveRunMeta(dir, { ...meta, runId, models: [...new Set([...(meta.models || []), ...models])], stages: [...new Set([...(meta.stages || []), ...stages])], maxRequests });

  say(formatPlan({ runId, dir, plan: planRun({ dir, models, stages, maxRequests }) }));
  const researchOpen = stages.includes("research") && models.some((m) => readJson(stageResultPath(dir, m, "research"))?.status !== "ok");
  if (researchOpen && !readSources(dir)) say(await getSources(dir));

  let unreachable = null;
  let answered = 0;
  let unanswered = 0;
  for (const model of models) {
    try {
      const { runner } = await runAllStages({ dir, model, stages, catalogLabel: labels.get(model), maxRequests });
      answered += runner.answered;
      unanswered += runner.unanswered;
    } catch (err) {
      if (!(err instanceof RouterNotReachable)) throw err;
      unreachable = err;
      break;
    }
  }

  const { models: all } = buildResultsJson(dir, { runId });
  const results = models.map((id) => all.find((m) => m.model === id)).filter(Boolean);
  if (flags.json) {
    console.log(JSON.stringify({ runId, outDir: dir, results: results.map((m) => ({ model: m.model, label: m.label, requests: m.requests, stages: m.stageResults })) }, null, 2));
  } else {
    for (const m of results) {
      console.log(`\n== ${m.model} (${m.first_requests} requests and ${m.retries} retries: ${m.requests} of ${maxRequests} under the cap)`);
      for (const [stage, r] of Object.entries(m.stageResults)) {
        console.log(`  ${stage}: ${r.status === "ok" ? (stage === "probes" ? "done" : `${r.score}/100`) : `failed, ${r.reason}`}`);
      }
    }
  }
  if (unreachable) {
    console.error(`error: ${unreachable.reason}; stopped`);
    process.exitCode = 1;
  } else if (unanswered && !answered) {
    console.error(`error: the router on ${baseUrl} takes connections, but none of the ${unanswered} requests got an answer`);
    process.exitCode = 1;
  }
  const failed = results.some((m) => Object.values(m.stageResults).some((r) => r.status !== "ok"));
  if (failed || unreachable) say(`\nFailed stages have no score. To try only those again, repeat the same command with --resume ${runId}`);
  say(`\nRun folder: ${dir}`);
}

function existingRun(flags) {
  if (!flags.run) throw new UsageError("--run RUN_ID is required");
  const dir = runFolder(flags, flags.run);
  if (!fs.existsSync(dir)) throw new UsageError(`run folder not found: ${dir}`);
  return dir;
}

// Checks the saved answers of a run again. Nothing is sent to the router.
async function cmdRecheck(argv) {
  const flags = parseArgs(argv, { run: "value", models: "value", stages: "value", out: "value", json: "switch" });
  const stages = stageList(flags);
  const dir = existingRun(flags);
  const known = buildResultsJson(dir).models;
  const wanted = flags.models ? listOf(flags.models) : known.map((m) => m.model);
  for (const m of wanted) if (!known.some((k) => k.model === m)) throw new UsageError(`model not in this run: ${m}`);
  const results = [];
  for (const { model, label } of known.filter((k) => wanted.includes(k.model))) {
    const rows = await recheckAnswers({ dir, model, stages, catalogLabel: label });
    results.push({ model, stages: rows });
    if (flags.json) continue;
    console.log(`\n== ${model}`);
    if (!rows.length) console.log("  no saved answer in these stages");
    for (const r of rows) {
      const was = r.before === null ? "had no score" : `was ${r.before}`;
      const asked = r.asked_revision === r.revision ? "" : `; asked with revision ${r.asked_revision ?? "unknown"} of the fixture, checked with ${r.revision}`;
      if (r.now !== null) console.log(`  ${r.stage}: ${r.now}/100 (${was}${asked})`);
      else console.log(`  ${r.stage}: not checked, ${r.reason}; ${r.before === null ? "still without a score" : `the score of ${r.before} stays`}`);
    }
  }
  if (flags.json) console.log(JSON.stringify({ runId: flags.run, outDir: dir, results }, null, 2));
  else console.log(`\nNothing was sent. To write the new scores into the report: gc freerouter model-test report --run ${flags.run}`);
}

function cmdReport(argv) {
  const flags = parseArgs(argv, { run: "value", "judge-scores": "value", out: "value" });
  const dir = existingRun(flags);
  const results = buildResultsJson(dir, { runId: flags.run });
  // the cards show the files of the scores
  for (const { model } of results.models) putBackFiles(dir, model);
  if (flags["judge-scores"]) {
    const scores = readJson(flags["judge-scores"]);
    if (!scores) throw new UsageError(`cannot read the judge scores as JSON: ${flags["judge-scores"]}`);
    for (const p of mergeJudgeScores(dir, results, scores)) console.error(`warning: ${p}`);
  }
  const { heldBack } = writeJudgePacket(dir, results);
  for (const code of heldBack) console.error(`warning: answer ${code} still names its model after masking and was left out of the judge packet`);
  writeJsonAtomic(path.join(dir, "results.json"), results);
  writeSummary(dir, results);
  const cards = writeModelCards(dir, results);
  console.log(`Report written to ${dir} (results.json, summary.md, judge-packet.md, ${cards.length} model card${cards.length === 1 ? "" : "s"} in cards/; judge-key.json is not for the judge)`);
}

async function cmdFetchSources(argv) {
  const flags = parseArgs(argv, { run: "value", out: "value" });
  if (!flags.run) throw new UsageError("--run RUN_ID is required");
  const dir = runFolder(flags, flags.run);
  // every model of a run gets the same pack
  const used = fs.existsSync(dir) ? buildResultsJson(dir).models.filter((m) => m.stageResults.research?.status === "ok") : [];
  if (used.length) throw new UsageError("a model of this run was already scored on the present sources; start a new run for new ones");
  ensureDir(dir);
  console.log(`${await getSources(dir)}\nstored in ${dir}/sources.json`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || ["help", "--help", "-h"].includes(cmd) || rest.includes("--help") || rest.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const commands = { run: cmdRun, recheck: cmdRecheck, report: cmdReport, "fetch-sources": cmdFetchSources };
  if (!commands[cmd]) throw new UsageError(`unknown command: ${cmd}`);
  await commands[cmd](rest);
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  if (err instanceof UsageError) console.error(USAGE);
  process.exitCode = err instanceof UsageError ? 2 : 1;
});
