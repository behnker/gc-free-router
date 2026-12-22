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

// Newest valid score per model and stage over all runs.
export function mergeScores(runs) {
  const models = {};
  for (const run of runs) {
    for (const m of Array.isArray(run.models) ? run.models : []) {
      if (!m || typeof m.model !== "string") continue;
      const out = (models[m.model] ||= { model: m.model, stages: {}, speed: null, unfinished: null });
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
        const prev = out.stages[stage];
        if (!prev || at > prev.at) out.stages[stage] = { label: STAGE_LABELS[stage], score: r.score, at, runId: run.run_id || null };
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
  return models;
}

export function averageScore(entry, stages) {
  if (!entry) return null;
  const got = stages.map((s) => entry.stages[s]).filter(Boolean);
  if (got.length === 0) return null;
  return Math.round(got.reduce((sum, s) => sum + s.score, 0) / got.length);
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
