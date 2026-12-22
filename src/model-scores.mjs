// src/model-scores.mjs — Measured model-test scores, read from the runs `gc freerouter model-test` left on disk.
// Read only. A stage without a valid score is absent, never 0.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const STAGE_LABELS = {
  selfguide: "Self-guide",
  research: "Research",
  analyse: "Analyse",
  decide: "Decide",
  press: "Press release",
  design: "Design",
  build: "Build",
  test: "Test",
  video: "Release video",
};

export function defaultModelTestsDir() {
  return (
    process.env.GC_MODEL_TEST_OUT_DIR ||
    path.join(os.homedir(), ".local", "share", "gc-free-router", "model-tests")
  );
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// Runs whose scores for some stages were made before the scoring of those stages was corrected (gfr-o8z).
// They are shown as provisional and never count in a job score or a comparison.
const PROVISIONAL = {
  "run-2026-12-21T23-53-19-331Z": ["design", "build", "test", "video"],
};
// When the corrected scoring reached main (6f311a9). In such a run, a stage measured again after it (--resume), or whose
// saved answer was checked again after it (recheck, which keeps recorded_at), is settled. Without a date it is not.
const SCORING_CORRECTED_MS = Date.parse("2026-12-22T12:32:36Z");
const isProvisional = (runId, stage, r) =>
  (PROVISIONAL[runId] || []).includes(stage) && !(Date.parse(r.checked_at || r.recorded_at) >= SCORING_CORRECTED_MS);

// Every valid score per model and stage over all runs. `score` is the newest; `low`, `high` and `runs` say how far
// the runs differ. A provisional score only stands where there is no other.
export function mergeScores(runs) {
  const models = {};
  const all = {};
  for (const run of runs) {
    for (const m of Array.isArray(run.models) ? run.models : []) {
      if (!m || typeof m.model !== "string") continue;
      const out = (models[m.model] ||= { model: m.model, stages: {}, speed: null, unfinished: null });
      const found = (all[m.model] ||= {});
      let scoredHere = 0;
      let lastReason = null;
      for (const [stage, r] of Object.entries(m.stageResults || {})) {
        if (!r || !Object.hasOwn(STAGE_LABELS, stage)) continue;
        const at = String(r.recorded_at || run.generated_at || "");
        if (r.status !== "ok" || !isNum(r.score)) {
          lastReason = r.status || lastReason;
          continue;
        }
        scoredHere += 1;
        const provisional = isProvisional(run.run_id, stage, r);
        (found[stage] ||= []).push({ score: r.score, at, provisional });
      }
      const speed = m.capability && m.capability.speed;
      const long = m.capability && m.capability.long_output;
      const speedAt = String((m.stageResults && m.stageResults.probes && m.stageResults.probes.recorded_at) || run.generated_at || "");
      if (speed && isNum(speed.seconds) && (!out.speed || speedAt > out.speed.at)) {
        out.speed = { seconds: speed.seconds, tokensPerSecond: long && isNum(long.tokensPerSecond) ? long.tokensPerSecond : null, at: speedAt };
      }
      if (scoredHere === 0) out.unfinished = lastReason;
    }
  }
  for (const [model, found] of Object.entries(all)) {
    for (const [stage, results] of Object.entries(found)) {
      const settled = results.filter((r) => !r.provisional);
      const used = settled.length ? settled : results;
      const newest = used.reduce((a, b) => (b.at > a.at ? b : a));
      const points = used.map((r) => r.score);
      models[model].stages[stage] = {
        label: STAGE_LABELS[stage],
        score: newest.score,
        at: newest.at,
        runs: used.length,
        low: Math.min(...points),
        high: Math.max(...points),
        provisional: settled.length === 0,
      };
    }
  }
  return models;
}

const average = (values) => Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
const settledStages = (entry, stages) =>
  entry ? stages.filter((s) => entry.stages[s] && !entry.stages[s].provisional) : [];

// The average over the given stages that this model has a settled score for, and which stages those are.
export function jobScore(entry, stages) {
  const have = settledStages(entry, stages);
  if (have.length === 0) return null;
  const of = (key) => average(have.map((s) => entry.stages[s][key]));
  return { score: of("score"), low: of("low"), high: of("high"), stages: have.map((s) => STAGE_LABELS[s]) };
}

// Two models side by side, on the stages both have a settled score for and no others. null when they share none.
// `better` needs the candidate's worst runs to beat the current model's best runs, so luck in one run decides nothing.
export function compareScores(candidate, current, stages) {
  const shared = settledStages(candidate, settledStages(current, stages));
  if (shared.length === 0) return null;
  const mine = jobScore(candidate, shared);
  const theirs = jobScore(current, shared);
  return { stages: mine.stages, score: mine.score, currentScore: theirs.score, better: mine.low > theirs.high };
}

export class ModelScoreStore {
  constructor(dir = defaultModelTestsDir()) {
    this.dir = dir;
    this.key = null;
    this.models = {};
  }

  read() {
    let files = [];
    try {
      files = fs
        .readdirSync(this.dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(this.dir, d.name, "results.json"));
    } catch {
      // no tests on this machine
    }
    const found = [];
    for (const file of files) {
      try {
        const st = fs.statSync(file);
        found.push({ file, stamp: `${file}:${st.mtimeMs}:${st.size}` });
      } catch {
        // a run without results yet
      }
    }
    const key = found.map((f) => f.stamp).join("|");
    if (key === this.key) return this.models;
    const runs = [];
    for (const { file } of found) {
      try {
        runs.push(JSON.parse(fs.readFileSync(file, "utf8")));
      } catch {
        // half-written or damaged file
      }
    }
    this.models = mergeScores(runs);
    this.key = key;
    return this.models;
  }
}
