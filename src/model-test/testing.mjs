// Stage 6, Test: a small program with three planted faults. The model writes tests
// and the fixed module. The checks run its tests against the reference version and
// against one version per fault, and the hidden tests against its fix.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { importsOf, jsCode } from "./lex.mjs";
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
    `- ${p.tests_path} imports the module as "../${p.module_path}" and uses only node:test and node:assert. No other packages or modules, and no process, require, import() or import.meta: test what the module does, not its text. Tests that break this rule are not run.`,
    `- Write at least ${fixture.limits.minimum_tests} tests. They run with Node's permission model: no network, no files written, no child processes, ${fixture.limits.seconds_per_test_run} seconds in all.`,
    `- Give ${p.module_path} whole, with the faults fixed and everything else as the README says.`,
    "",
    fileFormatText(testStageFiles(fixture)),
  ].join("\n");
}

// "# tests 5", "# pass 4", "# fail 1" at the end of node's TAP output. The last of each
// counts: Node writes its own summary last, after anything a test printed.
export function tapCounts(out) {
  const n = (key) => {
    const all = [...String(out).matchAll(new RegExp(`^# ${key} (\\d+)$`, "gm"))];
    return all.length ? Number(all.at(-1)[1]) : null;
  };
  return { tests: n("tests"), pass: n("pass"), fail: n("fail") };
}

// What the model's tests do that the rules refuse: other imports, and the names that
// reach files or the module's text (process, require, import(), import.meta...).
export function testCodeProblems(text, fixture) {
  const rules = fixture.test_rules;
  if (!rules) return [];
  const found = [];
  for (const spec of importsOf(text)) if (!rules.imports_allowed.includes(spec)) found.push(`imports ${spec.slice(0, 80)}`);
  const code = jsCode(text, { blankLiterals: true });
  if (/\bimport\s*\(/.test(code)) found.push("uses import()");
  if (/\bimport\s*\.\s*meta\b/.test(code)) found.push("uses import.meta");
  for (const name of rules.names_refused) if (new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(code)) found.push(`uses ${name}`);
  return [...new Set(found)];
}

// The module as the model's tests see it in the reference and fault runs: no comments,
// and the fixture's names changed, so that its text matches nothing the model was shown.
export function disguise(moduleText, fixture) {
  const rename = fixture.disguise?.rename;
  return rename ? jsCode(moduleText, { rename }).replace(/\n\s*\n/g, "\n").trimStart() : moduleText;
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
  const refused = tests ? testCodeProblems(tests, fixture) : [];
  if (tests && !refused.length) {
    runs.on_reference = await runTest({ ...common, name: "model-tests-on-reference", moduleText: disguise(readFixtureFile(fixture, fixture.reference), fixture), testText: tests });
    for (const [id, f] of Object.entries(fixture.faults)) {
      runs[`on_${id}`] = await runTest({ ...common, name: `model-tests-on-${id}`, moduleText: disguise(readFixtureFile(fixture, f.variant), fixture), testText: tests });
    }
    if (fix) runs.on_own_fix = await runTest({ ...common, name: "model-tests-on-own-fix", moduleText: fix, testText: tests });
  }
  if (fix) {
    for (const [id, f] of Object.entries(fixture.faults)) {
      runs[`hidden_${id}`] = await runTest({ ...common, name: `hidden-${id}-on-fix`, moduleText: fix, testText: readFixtureFile(fixture, f.hidden_test) });
    }
    runs.hidden_unchanged = await runTest({ ...common, name: "hidden-unchanged-on-fix", moduleText: fix, testText: readFixtureFile(fixture, fixture.unchanged_test) });
  }
  return { parsed: { missing: parsed.missing, unknown: parsed.unknown, formatFollowed: parsed.formatFollowed }, runs, ...(refused.length ? { refused } : {}) };
}

const brief = (r) => (r ? `${r.passed ? "passed" : r.timedOut ? "stopped after the time limit" : "failed"}${r.tests !== null ? ` (${r.pass ?? 0} of ${r.tests} tests passed)` : ", no test report"}` : "not run");

export function scoreTestStage({ parsed, runs, refused }, fixture) {
  const card = scorecard(fixture.scoring.points);
  const p = fixture.program;
  const wanted = testStageFiles(fixture);
  const present = wanted.filter((f) => !parsed.missing.includes(f));
  card.add("files_present", present.length / wanted.length, { reason: `${present.length} of ${wanted.length} files`, missing: parsed.missing });

  const ref = runs.on_reference;
  const ranEnough = Boolean(ref && ref.tests !== null && ref.tests >= fixture.limits.minimum_tests && !ref.timedOut);
  card.add("tests_run", ranEnough ? 1 : 0, { reason: refused?.length ? `not run: the tests break the rules (${refused.slice(0, 5).join(", ")})` : !ref ? `no ${p.tests_path}` : ranEnough ? `${ref.tests} tests ran` : `the tests did not run as asked: ${brief(ref)}` });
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
