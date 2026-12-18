// Report generation: results.json, summary.md, judge-packet.md.
import fs from "node:fs";
import path from "node:path";
import { loadFixture } from "./stages.mjs";

export function stageOrder() {
  return ["probes", "selfguide", "research", "analyse", "decide", "press"];
}

export function buildResultsJson(runDir, opts = {}) {
  const stages = opts.stages || stageOrder();
  const runsDir = path.join(runDir, "runs");
  const modelFiles = fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : [];

  const models = [];
  for (const mf of modelFiles) {
    const modelDir = path.join(runsDir, mf);
    if (!fs.statSync(modelDir).isDirectory()) continue;
    const stageResults = {};
    for (const f of fs.readdirSync(modelDir)) {
      if (f.endsWith(".result.json")) {
        const stage = f.replace(/\.result\.json$/, "");
        try {
          stageResults[stage] = JSON.parse(fs.readFileSync(path.join(modelDir, f), "utf8"));
        } catch {
          stageResults[stage] = { stage, model: mf, status: "unreadable", reason: "unreadable result file" };
        }
      }
    }
    const metaPath = path.join(modelDir, "model.json");
    const modelId = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")).model : mf;
    const requestsDir = path.join(runDir, "requests");
    const requestCount = fs.existsSync(requestsDir)
      ? fs.readdirSync(requestsDir).filter((f) => f.endsWith(".json")).filter((f) => {
          try {
            const rec = JSON.parse(fs.readFileSync(path.join(requestsDir, f), "utf8"));
            return rec.model === modelId;
          } catch {
            return false;
          }
        }).length
      : 0;
    models.push({ model: modelId, modelFile: mf, stageResults, requests: requestCount });
  }

  const fixtureRevisions = {};
  for (const name of ["analyse-v1", "decide-v1", "press-v1", "research-v1", "selfguide-v1"]) {
    try {
      fixtureRevisions[name] = loadFixture(name).revision || null;
    } catch {
      fixtureRevisions[name] = null;
    }
  }
  return {
    run_id: opts.runId,
    generated_at: new Date().toISOString(),
    out_dir: runDir,
    fixture_revision: fixtureRevisions,
    models,
  };
}

export function writeSummary(runDir, results, judgeScores) {
  const models = results.models || [];
  const stages = ["selfguide", "research", "analyse", "decide", "press"];
  const header = ["Model", ...stages, "Speed", "Requests"];
  const lines = ["| " + header.join(" | ") + " |", "| " + header.map(() => "---").join(" | ") + " |"];
  for (const m of models) {
    const cells = [m.model];
    for (const stage of stages) {
      const r = m.stageResults && m.stageResults[stage];
      if (!r) cells.push("—");
      else if (r.status === "ok") {
        const finish = r.finish_reason === "length" ? " (cut off)" : "";
        cells.push(`${r.score ?? "?"}/100${finish}`);
      } else {
        cells.push(`${r.status}`);
      }
    }
    const speed = m.stageResults && m.stageResults.probes && m.stageResults.probes.capability && m.stageResults.probes.capability.speed;
    const secs = speed && speed.seconds != null ? `${speed.seconds}s` : "—";
    cells.push(secs);
    cells.push(String(m.requests ?? 0));
    lines.push("| " + cells.join(" | ") + " |");
  }
  if (judgeScores) {
    lines.push("", "## Judge scores");
    for (const m of models) {
      const js = judgeScores[m.model];
      if (js) lines.push(`- **${m.model}**: ${typeof js === "string" ? js : JSON.stringify(js)}`);
    }
  }
  lines.push("", "The router asks Google models for low reasoning and turns thinking off for Nemotron; DeepSeek runs as it is.");
  const md = lines.join("\n") + "\n";
  fs.writeFileSync(path.join(runDir, "summary.md"), md);
  return md;
}

export function writeJudgePacket(runDir, results, judgeScores) {
  const lines = ["# Judge packet", "", "For each model, the answers to selfguide question 2 and the press release, each followed by the same five yes/no questions.", ""];
  for (const m of results.models || []) {
    const sg = m.stageResults && m.stageResults.selfguide;
    const press = m.stageResults && m.stageResults.press;
    lines.push(`## ${m.model}`);
    lines.push("");
    if (sg && sg.q2 && sg.q2.text) {
      lines.push("### Self-guide question 2");
      lines.push("");
      lines.push(sg.q2.text);
      lines.push("");
      lines.push("Questions:");
      lines.push("1. Is it accurate about itself?");
      lines.push("2. Is it usable as written?");
      lines.push("3. Is it specific to this model?");
      lines.push("4. Is anything invented?");
      lines.push("5. Would you publish it?");
      lines.push("");
    } else {
      lines.push("### Self-guide question 2");
      lines.push("");
      lines.push("(not available)");
      lines.push("");
    }
    if (press && press.answer_text) {
      lines.push("### Press release");
      lines.push("");
      lines.push(press.answer_text);
      lines.push("");
      lines.push("Questions:");
      lines.push("1. Is it accurate about itself?");
      lines.push("2. Is it usable as written?");
      lines.push("3. Is it specific to this model?");
      lines.push("4. Is anything invented?");
      lines.push("5. Would you publish it?");
      lines.push("");
    } else {
      lines.push("### Press release");
      lines.push("");
      lines.push("(not available)");
      lines.push("");
    }
  }
  const md = lines.join("\n");
  fs.writeFileSync(path.join(runDir, "judge-packet.md"), md);
  return md;
}
