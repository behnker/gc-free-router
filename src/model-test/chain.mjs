// The chained run: what a model made from its own answers, not from the fixed
// inputs. Its showcase page is the Build stage on its own material, and its promo
// video is the Video stage on its own material. Neither is a scored stage.
//
// The material keeps two things apart: what the model says about itself (its
// Self-guide, never checked) and what the test set measured (facts with ids M1,
// M2, ...). The pages and the video are asked to keep them apart as well.
import fs from "node:fs";
import path from "node:path";
import { FAILED, StageFailure, modelDir, readJson, requestFiles, stageResultPath } from "./runner.mjs";
import { catalogueLabelWithoutBrackets } from "./stages.mjs";

export const CHAINED = ["showcase", "promo"];
export const SCORED_STAGES = ["selfguide", "research", "analyse", "decide", "press", "design", "build", "test", "video"];
export const STAGE_TITLES = {
  probes: "Capabilities", selfguide: "Self-guide", research: "Research", analyse: "Analyse", decide: "Decide", press: "Press release",
  design: "Design", build: "Build", test: "Test", video: "Release video", showcase: "Showcase page", promo: "Promo video",
};
const PROBE_TITLES = { speed: "Short answer", json: "JSON answer", long_output: "Long output", tool_call: "Tool call", image_input: "Image input" };

// The guide is long; the material keeps its start, cut at a paragraph.
const GUIDE_CUT = 12000;
export function cutGuide(text, limit = GUIDE_CUT) {
  const s = String(text ?? "").trim();
  if (s.length <= limit) return s;
  const cut = s.lastIndexOf("\n\n", limit);
  return `${s.slice(0, cut > limit / 2 ? cut : limit).trim()}\n\n[the rest of the guide is left out here]`;
}

// What the test set measured for one model in this run, as numbered facts.
export function measuredFacts(dir, model) {
  const facts = [];
  const add = (text) => facts.push({ id: `M${facts.length + 1}`, text });
  const probes = readJson(stageResultPath(dir, model, "probes"));
  const cap = probes?.capability || {};
  if (Number.isFinite(cap.speed?.seconds)) add(`It answered a short question in ${cap.speed.seconds} seconds.`);
  if (Number.isFinite(cap.long_output?.tokensPerSecond)) add(`In a long answer it wrote ${cap.long_output.tokensPerSecond} tokens per second.`);
  for (const key of ["json", "tool_call", "image_input"]) {
    const c = cap[key];
    if (typeof c?.supported === "boolean") add(`${PROBE_TITLES[key]}: ${c.supported ? "works" : "does not work"} in the capability check.`);
  }
  for (const stage of SCORED_STAGES) {
    const r = readJson(stageResultPath(dir, model, stage));
    if (r?.status === "ok" && Number.isFinite(r.score)) add(`${STAGE_TITLES[stage]} stage of the test set: ${r.score} of 100 points, scored by machine.`);
  }
  return facts;
}

const factLines = (facts) => (facts.length ? facts.map((f) => `- ${f.id}: ${f.text}`) : ["- (nothing was measured yet)"]);
const ownGuide = (dir, model) => {
  const r = readJson(stageResultPath(dir, model, "selfguide"));
  return r?.status === "ok" && String(r.q2?.text ?? "").trim() ? r.q2.text : null;
};

// The material of the showcase page: its own guide and the measured facts.
export function showcaseBrief(dir, model, label) {
  const name = catalogueLabelWithoutBrackets(label) || model;
  const guide = ownGuide(dir, model);
  if (!guide) throw new StageFailure(FAILED.notFinished, "the showcase page needs a finished Self-guide first; nothing was sent");
  return [
    `Build the one-page showcase site of the AI model ${name}. That model is you: the page presents you.`,
    "",
    "Use only this material. Keep its two parts apart on the page: every section is either in your own words (part A) or measured (part B), and says which in its heading or first line. The palette, factIds and the rest of the files follow the rules below; in factIds name the M ids of the measured facts a section states, and [] for a section in your own words.",
    "",
    "Part A. What you wrote about yourself earlier in this test (your guide \"How to prompt\" this model). Not checked by anyone:",
    "<<<<< GUIDE",
    cutGuide(guide),
    "GUIDE >>>>>",
    "",
    "Part B. What the test set measured (facts; use no other number than these and those in part A):",
    ...factLines(measuredFacts(dir, model)),
  ].join("\n");
}

// The showcase content the model wrote: the text of its content.ts, when it built one.
function showcaseContent(dir, model) {
  const file = path.join(modelDir(dir, model), "showcase", "project", "src", "content.ts");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

// The material of the promo video: its showcase content, its press release and the measured facts.
export function promoBrief(dir, model, label) {
  const name = catalogueLabelWithoutBrackets(label) || model;
  const press = readJson(stageResultPath(dir, model, "press"));
  const showcase = readJson(stageResultPath(dir, model, "showcase"));
  const content = showcase?.status === "ok" ? showcaseContent(dir, model) : null;
  if (!content || press?.status !== "ok") throw new StageFailure(FAILED.notFinished, "the promo video needs a finished showcase page and press release first; nothing was sent");
  return [
    `Make a promo video of 20 to 40 seconds for the AI model ${name}. That model is you: the video presents you.`,
    "",
    "Use only this material, all of it written by you earlier in this test or measured by it:",
    "",
    "1. The content of your showcase page (src/content.ts):",
    "<<<<< SHOWCASE",
    content.trim(),
    "SHOWCASE >>>>>",
    "",
    "2. Your press release from this test. It announces another product, GC Free Router; you may show it as an example of your work, marked as such, but its facts are not about you:",
    "<<<<< PRESS RELEASE",
    String(press.answer_text ?? "").trim(),
    "PRESS RELEASE >>>>>",
    "",
    "3. What the test set measured (facts):",
    ...factLines(measuredFacts(dir, model)),
    "",
    "Keep what you say about yourself apart from what was measured: a scene with a measured figure says so (for example \"Measured:\").",
  ].join("\n");
}

// The material that a saved promo answer was made from, taken from the record of its
// request. It holds the scores of that day, so it cannot be built again once a score has
// changed. Null when there is no such record.
export function sentPromoBrief(dir, model, answerText) {
  for (const file of requestFiles(dir, model).reverse()) {
    const r = readJson(file);
    if (r?.stage !== "promo" || r.answer?.text !== answerText) continue;
    const prompt = String(r.request_body?.messages?.[0]?.content ?? "");
    // buildVideoPrompt puts the rules of the video after the material
    const end = prompt.lastIndexOf("\n\nThe video is ");
    return end > 0 ? prompt.slice(0, end) : null;
  }
  return null;
}

// All text of the material, for the check that every number on screen comes from it.
export const materialText = (brief) => String(brief ?? "");
