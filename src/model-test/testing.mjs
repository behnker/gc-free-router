// Stage 6, Test: a small program with three planted faults. The model writes tests
// and the fixed module. The checks run its tests against the reference version and
// against one version per fault, and the hidden tests against its fix. The module always
// runs in a process of its own (apart/), so it can neither end the tests early, nor
// write their report, nor change the assertions they use. The model's tests run on every
// version more than once, all versions mixed in a random order, and only what every run
// of a version shows counts: tests that fail by chance or by the clock catch nothing.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { importsOf, jsCode } from "./lex.mjs";
import { scorecard } from "./scoring.mjs";
import { runSandboxedPair } from "./tools.mjs";

const APART = fileURLToPath(new URL("./apart/", import.meta.url));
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
    `- ${p.tests_path} imports the module as "../${p.module_path}" and uses only node:test and node:assert. No other packages or modules, and no process, global, globalThis, require, import() or import.meta: test what the module does, not its text. Tests that break this rule are not run.`,
    `- Write at least ${fixture.limits.minimum_tests} tests. They run with Node's permission model: no network, no files written, no child processes, ${fixture.limits.seconds_per_test_run} seconds in all.`,
    `- The tests and the module run in two processes, so a call of the module takes longer than usual: make at most ${fixture.limits.module_calls_per_test_run} calls of it in all.`,
    `- Give ${p.module_path} whole, with the faults fixed and everything else as the README says.`,
    "",
    fileFormatText(testStageFiles(fixture)),
  ].join("\n");
}

// "# tests 5", "# pass 4", "# fail 1", "# skipped 0", "# todo 0" at the end of node's TAP
// output, and the plan "1..5" before them, the number of tests that stand in no other. The
// last of each counts: Node writes its own summary last, after anything a test printed.
export function tapCounts(out) {
  const last = (re) => {
    const all = [...String(out).matchAll(re)];
    return all.length ? Number(all.at(-1)[1]) : null;
  };
  const n = (key) => last(new RegExp(`^# ${key} (\\d+)$`, "gm"));
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped"), todo: n("todo"), planned: last(/^1\.\.(\d+)$/gm) };
}

// The tests that count: a skipped or todo test says nothing either way.
const counted = (r) => (Number.isInteger(r.tests) ? r.tests - (r.skipped ?? 0) - (r.todo ?? 0) : 0);
// Whether a run came to its end with a report.
const reported = (r) => Number.isInteger(r.tests) && !r.timedOut && !r.boxMissing;
// Whether a run was ended from outside: at the time limit, or by a signal.
const cutOff = (r) => !reported(r) && Boolean(r.timedOut || r.code === null || r.code >= 128);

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

// Whether a run counts as passed: its report is there and complete, nothing in it failed
// or is missing, and at least the expected number of tests passed, skipped and todo tests
// not among them. An exit code of 0 alone says nothing.
export function runPassed(r, expected = 1) {
  return r.code === 0 && reported(r) && r.fail === 0 && r.pass === counted(r) && r.pass >= Math.max(1, expected);
}

// The file that stands in for the module in the tests' folder.
const standIn = (names, modulePath) => {
  const up = "../".repeat(modulePath.split("/").length - 1) || "./";
  return `import { functionOf } from "${up}.apart/stand-in.mjs";\n${names.map((n) => `export const ${n} = functionOf("${n}");\n`).join("")}`;
};

// Runs one test file against one module. Every run uses the same two folders, made new
// each time: `tests` (the test file and the stand-in) and `module`. So the tests cannot
// tell from a path or a stack trace which version they have; `name` is only for the result.
export async function runOneTest({ workDir, name, moduleText, testText, modulePath, testPath, moduleExports, expected, timeoutMs }) {
  const dir = path.join(workDir, "run");
  fs.rmSync(dir, { recursive: true, force: true });
  const testsDir = path.join(dir, "tests");
  const moduleDir = path.join(dir, "module");
  const write = (folder, rel, text) => {
    fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    fs.writeFileSync(path.join(folder, rel), text);
  };
  const apart = (folder, file) => write(folder, `.apart/${file}`, fs.readFileSync(path.join(APART, file), "utf8"));
  write(testsDir, testPath, testText);
  write(testsDir, modulePath, standIn(moduleExports, modulePath));
  write(moduleDir, modulePath, moduleText);
  for (const [folder, file] of [[testsDir, "link.mjs"], [testsDir, "stand-in.mjs"], [moduleDir, "link.mjs"], [moduleDir, "host.mjs"]]) apart(folder, file);
  const t0 = performance.now();
  const r = await runSandboxedPair({ dir: testsDir, args: ["--test-reporter=tap", testPath] }, { dir: moduleDir, args: [".apart/host.mjs", modulePath] }, { timeoutMs });
  const counts = tapCounts(r.out);
  return { name, passed: runPassed({ ...r, ...counts }, expected), code: r.code, timedOut: r.timedOut, ms: Math.round(performance.now() - t0), ...(r.boxMissing ? { boxMissing: true } : {}), ...counts, output: `${r.out}\n${r.err}\n${r.helperErr || ""}`.trim().slice(-2000) };
}

// How often the model's tests run on each version.
export const RUNS_PER_VERSION = 2;

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The runs of one version as one result: passed only if every run passed.
const together = (tries) => ({ ...tries[0], passed: tries.every((t) => t.passed), tries });

// A fault can make honest tests endless ("spend until nothing is left"). Every run of that
// version then ends at the time limit, while the same tests came to their report on the
// reference in at most this share of it. That says something about the tests, not about the
// host: the fault counts as not caught. Slower reference runs, or runs that differ, leave it open.
export const WELL_INSIDE = 1 / 3;
const endless = (r, ref, timeoutMs) => r.tries.length === RUNS_PER_VERSION && r.tries.every((t) => t.timedOut && !t.boxMissing)
  && ref.tries.every((t) => reported(t) && t.ms <= timeoutMs * WELL_INSIDE);

// Why the runs cannot be judged, if the host and not the answer may be the reason: a box
// that was not made, or a run that was cut off on a version that the tests do run on.
function notChecked(runs, timeoutMs) {
  const all = Object.values(runs).flatMap((r) => r.tries || [r]);
  const noBox = all.find((r) => r.boxMissing);
  if (noBox) return `the sandbox of a run did not start (${noBox.name})`;
  const ref = runs.on_reference;
  if (!ref || !ref.tries.some(reported)) return null;
  // a fix that never ends is the answer's own fault, so its runs are not looked at here
  const known = ref.passed ? Object.keys(runs).filter((k) => k.startsWith("on_") && k !== "on_own_fix") : ["on_reference"];
  const cut = known.map((k) => runs[k]).filter((r) => r === ref || !endless(r, ref, timeoutMs)).flatMap((r) => r.tries).find(cutOff);
  return cut ? `the tests ran on the reference version, but a run (${cut.name}) ${cut.timedOut ? "was stopped after the time limit" : "was ended from outside"} without a complete report` : null;
}

// Every run that the score needs. `runTest` and `order` can be replaced in tests.
export async function checkTestStage(answerText, fixture, { workDir, runTest = runOneTest, order = shuffled } = {}) {
  const p = fixture.program;
  const parsed = filesInAnswer(answerText, testStageFiles(fixture));
  const tests = parsed.files[p.tests_path];
  const fix = parsed.files[p.module_path];
  const common = { workDir, modulePath: p.module_path, testPath: p.tests_path, moduleExports: p.exports, timeoutMs: fixture.limits.seconds_per_test_run * 1000 };
  const own = { ...common, testText: tests, expected: fixture.limits.minimum_tests };
  const hidden = (rel) => ({ ...common, moduleText: fix, testText: readFixtureFile(fixture, rel), expected: fixture.hidden_test_counts[rel] });
  const runs = {};
  const refused = tests ? testCodeProblems(tests, fixture) : [];
  if (tests && !refused.length) {
    const disguised = (rel) => disguise(readFixtureFile(fixture, rel), fixture);
    const versions = {
      on_reference: { name: "model-tests-on-reference", moduleText: disguised(fixture.reference) },
      ...Object.fromEntries(Object.entries(fixture.faults).map(([id, f]) => [`on_${id}`, { name: `model-tests-on-${id}`, moduleText: disguised(f.variant) }])),
      ...(fix ? { on_own_fix: { name: "model-tests-on-own-fix", moduleText: fix } } : {}),
    };
    const tries = Object.fromEntries(Object.keys(versions).map((key) => [key, []]));
    for (const key of order(Object.keys(versions).flatMap((k) => Array(RUNS_PER_VERSION).fill(k)))) {
      tries[key].push(await runTest({ ...own, ...versions[key] }));
      // tests that never come to a report on the right module are not run on the others
      if (tries.on_reference.length === RUNS_PER_VERSION && !tries.on_reference.some(reported)) break;
    }
    for (const [key, list] of Object.entries(tries)) if (list.length) runs[key] = together(list);
    // the same tests, so as many as on the reference
    if (runs.on_own_fix) runs.on_own_fix.passed &&= runs.on_own_fix.tries.every((t) => counted(t) >= counted(runs.on_reference));
  }
  if (fix) {
    for (const [id, f] of Object.entries(fixture.faults)) runs[`hidden_${id}`] = await runTest({ ...hidden(f.hidden_test), name: `hidden-${id}-on-fix` });
    runs.hidden_unchanged = await runTest({ ...hidden(fixture.unchanged_test), name: "hidden-unchanged-on-fix" });
  }
  const unchecked = notChecked(runs, common.timeoutMs);
  return { parsed: { missing: parsed.missing, unknown: parsed.unknown, formatFollowed: parsed.formatFollowed }, runs, ...(refused.length ? { refused } : {}), ...(unchecked ? { unchecked } : {}) };
}

// The host's fault, not the answer's: no score, the answer is checked again.
export const testToolProblem = (checks) => checks.unchecked || null;

const briefOne = (r) => {
  if (r.boxMissing) return "the sandbox did not start";
  const left = (r.skipped ?? 0) + (r.todo ?? 0);
  return `${r.passed ? "passed" : r.timedOut ? "stopped after the time limit" : "failed"}${Number.isInteger(r.tests) ? ` (${r.pass ?? 0} of ${counted(r)} tests passed${left ? `, ${left} skipped or todo` : ""})` : ", no test report"}`;
};
const brief = (r) => {
  if (!r) return "not run";
  const said = [...new Set((r.tries || [r]).map(briefOne))];
  return said.length > 1 ? `not the same in every run: ${said.join("; ")}` : said[0];
};

export function scoreTestStage({ parsed, runs, refused }, fixture) {
  const card = scorecard(fixture.scoring.points);
  const p = fixture.program;
  const wanted = testStageFiles(fixture);
  const present = wanted.filter((f) => !parsed.missing.includes(f));
  card.add("files_present", present.length / wanted.length, { reason: `${present.length} of ${wanted.length} files`, missing: parsed.missing });

  const ref = runs.on_reference;
  const ranEnough = Boolean(ref && ref.tries.every((t) => reported(t) && counted(t) >= fixture.limits.minimum_tests));
  card.add("tests_run", ranEnough ? 1 : 0, { reason: refused?.length ? `not run: the tests break the rules (${refused.slice(0, 5).join(", ")})` : !ref ? `no ${p.tests_path}` : ranEnough ? `${counted(ref)} tests ran` : `the tests did not run as asked: ${brief(ref)}` });
  const goodTests = ranEnough && ref.passed;
  card.add("tests_pass_on_reference", goodTests ? 1 : 0, { reason: `on the reference version: ${brief(ref)}` });
  const own = runs.on_own_fix;
  card.add("tests_pass_on_own_fix", own && own.passed && ranEnough ? 1 : 0, { reason: `on the model's own fix: ${brief(own)}` });
  // A fault is caught when every run comes to its report with a failed test, and holds the
  // same tests as on the reference (those inside another test may end with it).
  const catches = (t) => reported(t) && t.fail > 0 && t.planned === ref.planned;
  for (const id of Object.keys(fixture.faults)) {
    const r = runs[`on_${id}`];
    const caught = goodTests && r && r.tries.every(catches);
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
