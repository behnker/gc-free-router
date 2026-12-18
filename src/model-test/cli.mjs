// CLI entry: gc freerouter model-test run|report|fetch-sources
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listAllAllowlistedModels } from "../catalog.mjs";
import { newRunId, defaultOutDir, resolveRouter, ensureDir, loadRunMeta, saveRunMeta } from "./runner.mjs";
import { runAllStages } from "./stages-runner.mjs";
import { fetchSources, readSources, writeSources } from "./sources.mjs";
import { loadFixture, catalogueLabelWithoutBrackets } from "./stages.mjs";
import { buildResultsJson, writeSummary, writeJudgePacket } from "./report.mjs";
import { isInsideRepo } from "./runner.mjs";

const STAGE_NAMES = ["probes", "selfguide", "research", "analyse", "decide", "press"];

function parseArgs(argv) {
  const out = { positional: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq >= 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          out.flags[a.slice(2)] = next;
          i += 1;
        } else {
          out.flags[a.slice(2)] = true;
        }
      }
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

function printHelp() {
  console.log(`Usage:
  gc freerouter model-test run --models <compositeId[,compositeId...]> [--stages probes,selfguide,research,analyse,decide,press] [--out DIR] [--resume RUN_ID] [--max-requests-per-model 30] [--json]
  gc freerouter model-test report --run RUN_ID [--judge-scores FILE] [--out DIR]
  gc freerouter model-test fetch-sources --run RUN_ID [--out DIR]`);
}

function freeModelById(compositeId) {
  const list = listAllAllowlistedModels();
  const found = list.find((m) => m.compositeId === compositeId);
  if (!found) return { error: `model not found in catalogue: ${compositeId}` };
  if (found.inputCostUsd !== 0 || found.outputCostUsd !== 0) {
    return { error: `model ${compositeId} is not free (cost must be 0) — refused` };
  }
  return { model: found };
}

async function cmdRun(args) {
  const modelsRaw = args.flags.models || args.flags.model;
  if (!modelsRaw) {
    console.error("error: --models is required");
    process.exit(2);
  }
  const models = String(modelsRaw).split(",").map((m) => m.trim()).filter(Boolean);
  const stages = args.flags.stages ? String(args.flags.stages).split(",").map((s) => s.trim()).filter(Boolean) : ["probes", "selfguide", "research", "analyse", "decide", "press"];
  for (const s of stages) {
    if (!STAGE_NAMES.includes(s)) {
      console.error(`error: unknown stage ${s}`);
      process.exit(2);
    }
  }
  const maxRequests = args.flags["max-requests-per-model"] ? Number(args.flags["max-requests-per-model"]) : 30;
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    console.error("error: --max-requests-per-model must be a whole number above 0");
    process.exit(2);
  }
  const outBase = args.flags.out || defaultOutDir();
  if (isInsideRepo(outBase)) {
    console.error("error: --out must not be inside the repository");
    process.exit(2);
  }
  let runId = args.flags.resume ? String(args.flags.resume) : newRunId();
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) {
    console.error("error: run id may only contain letters, digits, - and _");
    process.exit(2);
  }
  const dir = path.join(outBase, runId);
  ensureDir(dir);

  for (const modelId of models) {
    const lookup = freeModelById(modelId);
    if (lookup.error) {
      console.error(`error: ${lookup.error}`);
      process.exit(2);
    }
  }

  // Research needs sources fetched once per run; if not yet, fetch them now.
  const wantsResearch = stages.includes("research");
  if (wantsResearch && !readSources(dir)) {
    const fixture = loadFixture("research-v1");
    const sources = await fetchSources(fixture, { dir });
    writeSources(dir, sources);
  }

  const catalogLabels = new Map();
  for (const modelId of models) {
    const found = freeModelById(modelId).model;
    catalogLabels.set(modelId, found.label);
  }

  const results = [];
  for (const modelId of models) {
    const label = catalogLabels.get(modelId);
    try {
      await runAllStages({ dir, model: modelId, stages, catalogLabel: label, maxRequests });
    } catch (err) {
      console.error(`note: ${err.message}`);
    }
    // record resumable stage results
    const recorded = {};
    for (const f of fs.readdirSync(path.join(dir, "runs", modelId.replace(/[^a-zA-Z0-9._-]/g, "_")))) {
      if (f.endsWith(".result.json")) {
        recorded[f.replace(/\.result\.json$/, "")] = JSON.parse(fs.readFileSync(path.join(dir, "runs", modelId.replace(/[^a-zA-Z0-9._-]/g, "_"), f), "utf8"));
      }
    }
    results.push({ model: modelId, label, stages: recorded });
  }

  if (!args.flags.resume) {
    saveRunMeta(dir, { runId, models, stages, maxRequests, createdAt: new Date().toISOString() });
  } else {
    const meta = loadRunMeta(dir);
    if (meta) saveRunMeta(dir, { ...meta, models, stages });
  }

  if (args.flags.json) {
    console.log(JSON.stringify({ runId, outDir: dir, results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`\n== ${r.model}`);
      for (const [stage, res] of Object.entries(r.stages)) {
        if (res.status === "ok") {
          console.log(`  ${stage}: ok (score ${res.score ?? "?"})`);
        } else {
          console.log(`  ${stage}: ${res.status}${res.reason ? ` (${res.reason})` : ""}`);
        }
      }
    }
    console.log(`\nRun folder: ${dir}`);
  }
}

async function cmdReport(args) {
  const runId = args.flags.run || (args.positional[0]);
  if (!runId) {
    console.error("error: --run RUN_ID is required");
    process.exit(2);
  }
  const outBase = args.flags.out || defaultOutDir();
  const dir = path.join(outBase, runId);
  if (!fs.existsSync(dir)) {
    console.error(`error: run folder not found: ${dir}`);
    process.exit(2);
  }
  let judgeScores = null;
  if (args.flags["judge-scores"]) {
    judgeScores = JSON.parse(fs.readFileSync(args.flags["judge-scores"], "utf8"));
  }
  const results = buildResultsJson(dir, { runId, models: null });
  if (judgeScores) {
    for (const m of results.models) {
      if (judgeScores[m.model]) {
        m.judge = judgeScores[m.model];
      }
    }
  }
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(results, null, 2));
  writeSummary(dir, results, judgeScores);
  writeJudgePacket(dir, results, judgeScores);
  console.log(`Report written to ${dir} (results.json, summary.md, judge-packet.md)`);
}

async function cmdFetchSources(args) {
  const runId = args.flags.run || (args.positional[0]);
  if (!runId) {
    console.error("error: --run RUN_ID is required");
    process.exit(2);
  }
  const outBase = args.flags.out || defaultOutDir();
  const dir = path.join(outBase, runId);
  ensureDir(dir);
  const fixture = loadFixture("research-v1");
  const sources = await fetchSources(fixture, { dir });
  writeSources(dir, sources);
  const ok = sources.filter((s) => s.available).length;
  console.log(`sources fetched: ${ok}/${sources.length} available (stored in ${dir}/sources.json)`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  if (!cmd || args.flags.help || args.flags.h || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "run") return cmdRun(args);
  if (cmd === "report") return cmdReport(args);
  if (cmd === "fetch-sources") return cmdFetchSources(args);
  console.error(`unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
