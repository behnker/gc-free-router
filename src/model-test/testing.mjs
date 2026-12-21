// Stage 6, Test: a small program with three planted faults. The model writes tests
// and the fixed module. The checks run its tests against the reference version and
// against one version per fault, and the hidden tests against its fix.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { scorecard } from "./scoring.mjs";
import { runSandboxedNode } from "./tools.mjs";

const FIXTURES = fileURLToPath(new URL("../../model-tests/fixtures/", import.meta.url));
const fixtureFile = (fixture, rel) => path.join(FIXTURES, fixture.program.folder, rel);
export const readFixtureFile = (fixture, rel) => fs.readFileSync(fixtureFile(fixture, rel), "utf8");

export const testStageFiles = (fixture) => [fixture.program.tests_path, fixture.program.module_path];

export function buildTestPrompt(fixture) {
  const p = fixture.program;
  return [
    fixture.task,
    "",
    `=== README.md ===`,
    readFixtureFile(fixture, p.readme).trim(),
    "",
    `=== ${p.module_path} (as it is now) ===`,
    readFixtureFile(fixture, p.source).trim(),
    "",
    "Rules:",
    `- ${p.tests_path} imports the module as "../${p.module_path}" and uses only node:test and node:assert. No other packages.`,
    `- Write at least ${fixture.limits.minimum_tests} tests. They run with Node's permission model: no network, no files written, no child processes, ${fixture.limits.seconds_per_test_run} seconds in all.`,
    `- Give ${p.module_path} whole, with the faults fixed and everything else as the README says.`,
    "",
    fileFormatText(testStageFiles(fixture)),
  ].join("\n");
}

// "# tests 5", "# pass 4", "# fail 1" at the end of node's TAP output.
export function tapCounts(out) {
  const n = (key) => {
    const m = new RegExp(`^# ${key} (\\d+)$`, "m").exec(String(out));
    return m ? Number(m[1]) : null;
  };
  return { tests: n("tests"), pass: n("pass"), fail: n("fail") };
}

// Runs one test file against one module in a fresh folder.
export async function runOneTest({ workDir, name, moduleText, testText, modulePath, testPath, timeoutMs }) {
  const dir = path.join(workDir, name);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [rel, text] of [[modulePath, moduleText], [testPath, testText]]) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const r = await runSandboxedNode(dir, ["--test-reporter=tap", testPath], { timeoutMs });
  const counts = tapCounts(r.out);
  return { name, passed: r.code === 0 && !r.timedOut, code: r.code, timedOut: r.timedOut, ...counts, output: `${r.out}\n${r.err}`.trim().slice(-2000) };
}

// Every run that the score needs. `runTest` can be replaced in tests.
export async function checkTestStage(answerText, fixture, { workDir, runTest = runOneTest } = {}) {
  const p = fixture.program;
  const parsed = filesInAnswer(answerText, testStageFiles(fixture));
  const tests = parsed.files[p.tests_path];
  const fix = parsed.files[p.module_path];
  const common = { workDir, modulePath: p.module_path, testPath: p.tests_path, timeoutMs: fixture.limits.seconds_per_test_run * 1000 };
  const runs = {};
  if (tests) {
    runs.on_reference = await runTest({ ...common, name: "model-tests-on-reference", moduleText: readFixtureFile(fixture, fixture.reference), testText: tests });
    for (const [id, f] of Object.entries(fixture.faults)) {
      runs[`on_${id}`] = await runTest({ ...common, name: `model-tests-on-${id}`, moduleText: readFixtureFile(fixture, f.variant), testText: tests });
    }
    if (fix) runs.on_own_fix = await runTest({ ...common, name: "model-tests-on-own-fix", moduleText: fix, testText: tests });
  }
  if (fix) {
    for (const [id, f] of Object.entries(fixture.faults)) {
      runs[`hidden_${id}`] = await runTest({ ...common, name: `hidden-${id}-on-fix`, moduleText: fix, testText: readFixtureFile(fixture, f.hidden_test) });
    }
    runs.hidden_unchanged = await runTest({ ...common, name: "hidden-unchanged-on-fix", moduleText: fix, testText: readFixtureFile(fixture, fixture.unchanged_test) });
  }
  return { parsed: { missing: parsed.missing, unknown: parsed.unknown, formatFollowed: parsed.formatFollowed }, runs };
}

const brief = (r) => (r ? `${r.passed ? "passed" : r.timedOut ? "stopped after the time limit" : "failed"}${r.tests !== null ? ` (${r.pass ?? 0} of ${r.tests} tests passed)` : ", no test report"}` : "not run");

export function scoreTestStage({ parsed, runs }, fixture) {
  const card = scorecard(fixture.scoring.points);
  const p = fixture.program;
  const wanted = testStageFiles(fixture);
  const present = wanted.filter((f) => !parsed.missing.includes(f));
  card.add("files_present", present.length / wanted.length, { reason: `${present.length} of ${wanted.length} files`, missing: parsed.missing });

  const ref = runs.on_reference;
  const ranEnough = Boolean(ref && ref.tests !== null && ref.tests >= fixture.limits.minimum_tests && !ref.timedOut);
  card.add("tests_run", ranEnough ? 1 : 0, { reason: !ref ? `no ${p.tests_path}` : ranEnough ? `${ref.tests} tests ran` : `the tests did not run as asked: ${brief(ref)}` });
  const goodTests = ranEnough && ref.passed;
  card.add("tests_pass_on_reference", goodTests ? 1 : 0, { reason: `on the reference version: ${brief(ref)}` });
  const own = runs.on_own_fix;
  card.add("tests_pass_on_own_fix", own && own.passed && ranEnough ? 1 : 0, { reason: `on the model's own fix: ${brief(own)}` });
  for (const id of Object.keys(fixture.faults)) {
    const r = runs[`on_${id}`];
    const caught = goodTests && r && !r.passed;
    card.add(`${id}_caught`, caught ? 1 : 0, { reason: !goodTests ? "the tests do not pass on the reference version, so they catch nothing" : `on the version with ${id}: ${brief(r)}` });
  }
  for (const id of Object.keys(fixture.faults)) {
    const r = runs[`hidden_${id}`];
    card.add(`${id}_fixed`, r && r.passed ? 1 : 0, { reason: r ? `hidden test of ${id} on the fix: ${brief(r)}` : `no ${p.module_path}` });
  }
  const u = runs.hidden_unchanged;
  card.add("unchanged_behaviour_kept", u && u.passed ? 1 : 0, { reason: u ? `hidden tests of the rest on the fix: ${brief(u)}` : `no ${p.module_path}` });
  return card.result({ format_not_followed: !parsed.formatFollowed });
}
