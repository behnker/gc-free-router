// Model test set, part 2: Design, Build, Test, Release video, the chained showcase
// page and promo video, and the model card. No test calls a provider: the router is
// a mock, and every tool that is not plain Node is replaced, except in the tests
// marked "real", which run only where the tool is installed.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserFailure } from "../src/model-test/chrome.mjs";
import { CHAINED, measuredFacts, promoBrief, sentPromoBrief, showcaseBrief } from "../src/model-test/chain.mjs";
import { CARD_CSP, GCDS_DIR, markdownToHtml, renderCard, researchHtml, writeModelCards } from "../src/model-test/card.mjs";
import { buildBuildPrompt, buildToolProblem, checkBuild, checkPage, htmlRules, importAllowed, rustBanned, scoreBuild } from "../src/model-test/build.mjs";
import { contrastRatio, parseCssColour, parseHex } from "../src/model-test/colour.mjs";
import { buildDesignPrompt, extractDesign, scoreDesign } from "../src/model-test/design.mjs";
import { filesInAnswer } from "../src/model-test/files.mjs";
import { decodePng, solidPng } from "../src/model-test/png.mjs";
import { validate } from "../src/model-test/schema.mjs";
import { numbersOutside } from "../src/model-test/scoring.mjs";
import { STAGE_LIMITS, loadFixture } from "../src/model-test/stages.mjs";
import { CHAINED_STAGES, PART2_STAGES, STAGES, RECHECK_ORDER, formatPlan, planRun, putBackFiles, recheckAnswers, runAllStages } from "../src/model-test/stages-runner.mjs";
import { buildTestPrompt, checkTestStage, runOneTest, scoreTestStage } from "../src/model-test/testing.mjs";
import { findCargo, findChrome, findFfmpeg, missingTools } from "../src/model-test/tools.mjs";
import { stageResultPath } from "../src/model-test/runner.mjs";
import { buildVideoPrompt, checkVideo, fontProblems, gcdsFontsMissing, layoutProblems, renderVideo, scoreVideo, slimVideoChecks, textContrast, usableScenes, videoSourceText } from "../src/model-test/video.mjs";
import { buildResultsJson, writeSummary } from "../src/model-test/report.mjs";
import { GUIDE, PRESS, Q1 } from "./model-test.samples.mjs";

const closedPort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLES = path.join(ROOT, "test", "model-test-samples");
// the runner renders this one itself, to tell a heavy page from a busy host
const GOOD_VIDEO = path.join(ROOT, "model-tests", "known-good", "video");
const fx = (name) => loadFixture(`${name}-v1`);
// every temporary folder of this file is removed when its tests are done
const madeFolders = [];
const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gfr-mt2-${name}-`));
  madeFolders.push(dir);
  return dir;
};
after(() => {
  for (const dir of madeFolders) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const block = (file, text) => `=== FILE: ${file} ===\n${text.endsWith("\n") ? text : `${text}\n`}=== END FILE ===`;
const answerFrom = (folder, files) => files.map((f) => block(f, fs.readFileSync(path.join(SAMPLES, folder, f), "utf8"))).join("\n\n");
const itemOf = (r, item) => r.items.find((i) => i.item === item);
const pointsOf = (r, item) => itemOf(r, item).points;

// ---------- fixtures ----------

const REVISION = { design: 2, build: 2, test: 4, video: 4, showcase: 2, promo: 4 };

test("fixtures of part 2: points add up to 100, revisions (design 2, build 2, test 4, video 4), the facts of the press release", () => {
  const press = fx("press").facts;
  for (const name of ["design", "build", "test", "video"]) {
    const f = fx(name);
    assert.equal(Object.values(f.scoring.points).reduce((a, b) => a + b, 0), 100, name);
    assert.equal(f.revision, REVISION[name], name);
    assert.ok(Array.isArray(f.scoring.notes) && f.scoring.notes.length, name);
  }
  // F1 to F9 as in press-v1; F10 (placeholders of a press release) is not needed here
  for (const name of ["design", "build", "video"]) {
    const facts = fx(name).brief.facts;
    assert.deepEqual(Object.keys(facts), ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9"], name);
    for (const [id, text] of Object.entries(facts)) assert.equal(text, press[id], `${name} ${id}`);
  }
});

test("fixtures: the stated contrast ratios and the Rust samples are right", () => {
  for (const s of fx("design").check_samples) assert.equal(Number(contrastRatio(parseHex(s.foreground), parseHex(s.background)).toFixed(2)), s.ratio, `${s.foreground} on ${s.background}`);
  for (const s of fx("build").rust_samples) assert.equal(Math.round(contrastRatio(parseHex(s.foreground), parseHex(s.background)) * 1000), s.milli, `${s.foreground} on ${s.background}`);
});

test("fixture test-v1: each hidden test fails on its own fault only, and the given module has all three", async () => {
  const f = fx("test");
  const dir = tmp("matrix");
  const read = (rel) => fs.readFileSync(path.join(ROOT, "model-tests", "fixtures", f.program.folder, rel), "utf8");
  const hidden = { ...Object.fromEntries(Object.entries(f.faults).map(([id, x]) => [id, x.hidden_test])), unchanged: f.unchanged_test };
  const versions = { reference: f.reference, given: f.program.source, ...Object.fromEntries(Object.entries(f.faults).map(([id, x]) => [id, x.variant])) };
  const passes = async (version, testName) => (await runOneTest({ workDir: dir, name: `${version}-${testName}`, moduleText: read(versions[version]), testText: read(hidden[testName]), modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 })).passed;
  for (const t of Object.keys(hidden)) assert.equal(await passes("reference", t), true, `reference, ${t}`);
  for (const id of Object.keys(f.faults)) {
    for (const t of Object.keys(hidden)) assert.equal(await passes(id, t), t !== id, `version with ${id}, test ${t}`);
    assert.equal(await passes("given", id), false, `given, ${id}`);
  }
  assert.equal(await passes("given", "unchanged"), true);
});

// ---------- shared pieces ----------

test("colours: hex, rgb() and rgba(), and the WCAG ratio", () => {
  assert.deepEqual(parseHex("#fff"), [255, 255, 255]);
  assert.deepEqual(parseCssColour("rgba(10, 20, 30, 0.5)"), [10, 20, 30, 0.5]);
  assert.deepEqual(parseCssColour("rgb(1 2 3)").slice(0, 3), [1, 2, 3]);
  assert.equal(parseHex("#12345"), null);
  assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]), 21);
  assert.equal(Number(contrastRatio(parseHex("#777777"), parseHex("#ffffff")).toFixed(2)), 4.48);
});

test("schema: types, required, enum, pattern, sizes and unknown keys", () => {
  const schema = { type: "object", required: ["a", "b"], additionalProperties: false, properties: { a: { type: "integer", minimum: 1 }, b: { type: "array", minItems: 1, items: { type: "string", pattern: "^x", enum: ["xa", "xb"] } } } };
  assert.deepEqual(validate({ a: 2, b: ["xa"] }, schema), []);
  const errors = validate({ a: 1.5, b: ["y"], c: 1 }, schema);
  assert.equal(errors.length, 4, errors.join("\n"));
  assert.match(errors.join("\n"), /c/);
  assert.equal(validate("text", schema).length, 1);
});

test("file blocks: the asked form, the fenced form as a fallback, unknown paths left out", () => {
  const good = filesInAnswer(`${block("a.txt", "one")}\n${block("b/c.ts", "two")}\n${block("../evil", "x")}`, ["a.txt", "b/c.ts", "d.md"]);
  assert.deepEqual(good.files, { "a.txt": "one\n", "b/c.ts": "two\n" });
  assert.deepEqual(good.missing, ["d.md"]);
  assert.ok(good.formatFollowed);
  assert.ok(!("../evil" in good.files));
  const fenced = filesInAnswer("a.txt\n```\none\n```\n", ["a.txt"]);
  assert.equal(fenced.files["a.txt"].trim(), "one");
  assert.equal(fenced.formatFollowed, false);
});

test("numbers outside the material: digits and words that the material does not have", () => {
  assert.deepEqual(numbersOutside("37 models, 12 providers and fifty users", "37 models across 11 providers"), ["12", "fifty"]);
  assert.deepEqual(numbersOutside("one router, 37 models", "37 models"), []);
  assert.deepEqual(numbersOutside("see F2", "nothing"), []);
});

test("PNG: a decoded image has its pixels", () => {
  const png = decodePng(solidPng(5, 4, 10, 20, 30));
  assert.deepEqual([png.width, png.height, ...png.data.slice(0, 4)], [5, 4, 10, 20, 30, 255]);
});

test("tools: a stage whose tools are missing names them", () => {
  assert.deepEqual(missingTools("design", {}), []);
  assert.deepEqual(missingTools("test", {}), []);
  assert.equal(missingTools("build", { chrome: "c" }).length, 1);
  assert.match(missingTools("build", { chrome: "c" })[0], /cargo/);
  assert.equal(missingTools("video", {}).length, 2);
  assert.deepEqual(missingTools("promo", { chrome: "c", ffmpeg: {} }), []);
  assert.ok(STAGE_LIMITS.build.max_tokens >= 24000 && STAGE_LIMITS.showcase.max_tokens >= 24000);
});

// ---------- Design ----------

const DESIGN = {
  page: { title: "GC Free Router 2.3.1", purpose: "Show developers that the router gives free models through one local interface." },
  sections: [
    { id: "hero", kind: "hero", heading: "GC Free Router 2.3.1", content: "Free models through one local, OpenAI-compatible interface." },
    { id: "features", kind: "features", heading: "What it does", content: "37 models across 11 providers." },
    { id: "how", kind: "how_it_works", heading: "How it works", content: "It runs on your machine." },
    { id: "zero-cost", kind: "zero_cost", heading: "Zero cost", content: "Paid models stay blocked." },
    { id: "models", kind: "model_list", heading: "Models", content: "The model list." },
    { id: "faq", kind: "faq", heading: "Questions", content: "Answers." },
    { id: "footer", kind: "footer", heading: "GC Free Router", content: "Version 2.3.1." },
  ],
  components: [{ name: "model_list", states: ["loading", "empty", "error", "offline", "ready"].map((state) => ({ state, shows: `What the list shows when ${state}.` })) }],
  colours: { pairs: [
    { role: "body_text", foreground: "#e8eef7", background: "#050912", text_size: "normal" },
    { role: "muted_text", foreground: "#b1c0d1", background: "#050912", text_size: "normal" },
    { role: "link", foreground: "#a9ceff", background: "#050912", text_size: "normal" },
    { role: "primary_button_label", foreground: "#08111a", background: "#d7b35d", text_size: "normal" },
    { role: "error_text", foreground: "#ff9b9b", background: "#050912", text_size: "normal" },
    { role: "focus_ring", foreground: "#d7b35d", background: "#050912", text_size: "ui" },
  ] },
  type_scale: { body_px: 16, small_px: 13, heading_px: 40 },
};
const design = (change = (d) => d) => scoreDesign(extractDesign(JSON.stringify(change(structuredClone(DESIGN))), fx("design")), fx("design"));

test("design: contrast just under the need fails, at the need passes; easy extra pairs do not hide a failing required role", () => {
  const full = itemOf(design(), "contrast").max;
  assert.equal(pointsOf(design(), "contrast"), full);
  // #767676 on white is 4.54:1, #777777 is 4.48:1
  const body = (hex) => (d) => { d.colours.pairs[0] = { ...d.colours.pairs[0], foreground: hex, background: "#ffffff" }; return d; };
  assert.equal(pointsOf(design(body("#767676")), "contrast"), full);
  const under = pointsOf(design(body("#777777")), "contrast");
  assert.ok(under < full);
  const watered = design((d) => {
    body("#777777")(d);
    for (let i = 0; i < 17; i += 1) d.colours.pairs.push({ role: `extra_${i}`, foreground: "#000000", background: "#ffffff", text_size: "normal" });
    return d;
  });
  assert.equal(pointsOf(watered, "contrast"), under, itemOf(watered, "contrast").reason);
  assert.deepEqual(itemOf(watered, "contrast").required_roles_failing, ["body_text"]);
});

test("design: a perfect specification gets exactly 100, and the prompt states every scored rule", () => {
  const r = design();
  assert.equal(r.score, 100, JSON.stringify(r.items.filter((i) => i.points < i.max)));
  const p = buildDesignPrompt(fx("design"));
  for (const s of ["model_list", "loading", "offline", "focus_ring", "4.5", "16", "12", "\"required\""]) assert.ok(p.includes(s), s);
});

test("design: missing states, roles and sections, weak contrast and small type cost their points", () => {
  assert.equal(pointsOf(design((d) => { d.components[0].states.pop(); return d; }), "required_states"), 16);
  assert.equal(pointsOf(design((d) => { d.components[0].name = "Model List"; return d; }), "required_states"), 20);
  assert.equal(pointsOf(design((d) => { d.components[0].name = "list"; return d; }), "required_states"), 0);
  const weak = design((d) => { d.colours.pairs[1].foreground = "#3a4250"; return d; });
  assert.equal(pointsOf(weak, "contrast"), Math.round((20 * 5) / 6));
  assert.equal(pointsOf(design((d) => { d.colours.pairs.pop(); return d; }), "required_colour_roles") < 10, true);
  assert.equal(pointsOf(design((d) => { d.sections = d.sections.slice(0, 4); return d; }), "required_sections") < 15, true);
  assert.equal(pointsOf(design((d) => { d.type_scale.body_px = 14; return d; }), "readable_type"), 0);
  const badForm = design((d) => { d.colours.pairs[0].foreground = "white"; d.extra = 1; return d; });
  assert.ok(pointsOf(badForm, "valid_form") < 20 && pointsOf(badForm, "contrast") < 20);
  const none = scoreDesign(extractDesign("I cannot do that.", fx("design")), fx("design"));
  assert.equal(none.score, 0);
});

// ---------- Test ----------

const fixedModule = () => fs.readFileSync(path.join(ROOT, "model-tests", "fixtures", "test-v1", fx("test").reference), "utf8");
const goodTests = () => fs.readFileSync(path.join(SAMPLES, "test", "allowance.test.mjs"), "utf8");
const testAnswer = ({ tests = goodTests(), fix = fixedModule() } = {}) => [tests !== null ? block("test/allowance.test.mjs", tests) : "", fix !== null ? block("src/allowance.mjs", fix) : ""].join("\n\n");
const testStage = async (answer) => scoreTestStage(await checkTestStage(answer, fx("test"), { workDir: tmp("test") }), fx("test"));

test("test stage: good tests and the right fix get exactly 100 (real runs under Node's permission model)", async () => {
  const r = await testStage(testAnswer());
  assert.equal(r.score, 100, JSON.stringify(r.items.filter((i) => i.points < i.max), null, 1));
  const p = buildTestPrompt(fx("test"));
  assert.ok(p.includes("canSpend") && p.includes("test/allowance.test.mjs") && p.includes("=== FILE:"));
  assert.ok(!p.includes("hidden") && !/<=\s*allowance\.stopAt/.test(p), "the prompt gives away no fix");
});

test("test stage: tests that always fail catch nothing; no fix means no fix points", async () => {
  const failing = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nfor (const n of [1, 2, 3]) test(`t${n}`, () => assert.fail('always'));\n";
  const r = await testStage(testAnswer({ tests: failing }));
  for (const id of ["fault1", "fault2", "fault3"]) assert.equal(pointsOf(r, `${id}_caught`), 0, id);
  assert.equal(pointsOf(r, "tests_pass_on_reference"), 0);
  assert.equal(pointsOf(r, "fault1_fixed"), 10);
  const noFix = await testStage(testAnswer({ fix: null }));
  for (const item of ["fault1_fixed", "fault2_fixed", "fault3_fixed", "unchanged_behaviour_kept", "tests_pass_on_own_fix"]) assert.equal(pointsOf(noFix, item), 0, item);
  assert.equal(pointsOf(noFix, "fault2_caught"), 10);
  const given = fs.readFileSync(path.join(ROOT, "model-tests", "fixtures", "test-v1", fx("test").program.source), "utf8");
  const unfixed = await testStage(testAnswer({ fix: given }));
  assert.equal(unfixed.score, 100 - 30 - 5, JSON.stringify(unfixed.items.filter((i) => i.points < i.max).map((i) => i.item)));
});

test("test stage: fewer than three tests is no test run, and the model's code cannot reach outside its folder", async () => {
  const two = goodTests().replace(/\ntest\("left never goes below 0"[\s\S]*$/, "\n").replace(/\ntest\("record does not change[\s\S]*?\n\}\);\n/, "\n");
  const r = await testStage(testAnswer({ tests: two }));
  assert.equal(pointsOf(r, "tests_run"), 0);
  assert.equal(pointsOf(r, "tests_pass_on_own_fix"), 0);
  const escape = (code) => `import test from "node:test";\nimport assert from "node:assert/strict";\n${["a", "b", "c"].map((n) => `test("${n}", async () => { ${code} });`).join("\n")}\n`;
  for (const code of [
    `const fs = await import("node:fs"); fs.readFileSync("/etc/hostname");`,
    `const cp = await import("node:child_process"); cp.execSync("true");`,
    `const fs = await import("node:fs"); fs.writeFileSync("x.txt", "x");`,
    // fetch hides the cause in its message, so the test shows it
    // a port with nothing on it: if the sandbox ever breaks, this still reaches nothing
    `try { await fetch("http://127.0.0.1:${await closedPort()}/v1/models"); } catch (e) { throw new Error(String(e.cause?.code)); }`,
    `new Function("return 1")();`,
  ]) {
    const run = await runOneTest({ workDir: tmp("sandbox"), name: "x", moduleText: fixedModule(), testText: escape(code), modulePath: "src/allowance.mjs", testPath: "test/allowance.test.mjs", moduleExports: fx("test").program.exports, timeoutMs: 30_000 });
    assert.equal(run.passed, false, code);
    // refused by the sandbox, not failed for another reason
    assert.match(run.output, /ERR_ACCESS_DENIED|Code generation from strings disallowed/, code);
  }
});

// ---------- Build ----------

const BUILD_FILES = fx("build").model_files;
const buildAnswer = (change = {}) => BUILD_FILES.map((f) => block(f, change[f] ?? fs.readFileSync(path.join(SAMPLES, "build", f), "utf8"))).join("\n\n");
const goodPage = (over = {}) => ({
  ready: true, loadError: null, consoleErrors: [], exceptions: [], failed: [], outside: [],
  text: "GC Free Router 2.3.1 Features", h1: ["GC Free Router 2.3.1"], rules: {}, judged: 20, unjudged: 2, canvasFlat: false,
  ...over,
  report: { react: "ok", title: "GC Free Router 2.3.1", headings: ["Features"], scene: "ok", webgl: true, ...over.report },
});
// Tools that act like the real ones on a good project, with a counter of calls.
function mockBuildTools(over = {}) {
  const calls = [];
  const fixture = fx("build");
  return {
    calls,
    tools: {
      tsc: async () => { calls.push("tsc"); return { ok: true, errors: "" }; },
      bundle: async (dir) => { calls.push("bundle"); fs.writeFileSync(path.join(dir, "dist", "main.js"), "x".repeat(1000)); return { ok: true, errors: "" }; },
      cargo: async (dir) => { calls.push("cargo"); fs.writeFileSync(path.join(dir, "dist", "contrast.wasm"), Buffer.alloc(3000)); return { ok: true }; },
      wasmCheck: async () => { calls.push("wasm"); return { ok: true, values: fixture.rust_samples.map((s) => s.milli) }; },
      page: async () => { calls.push("page"); return goodPage(); },
      ...over,
    },
  };
}
const build = async (answer, over) => {
  const { tools, calls } = mockBuildTools(over);
  const checks = await checkBuild(answer, fx("build"), { workDir: tmp("build"), toolchain: null, tools });
  return { checks, calls, r: scoreBuild(checks, fx("build")) };
};

test("build: a good project with every check passing gets exactly 100", async () => {
  const { r, calls } = await build(buildAnswer());
  assert.equal(r.score, 100, JSON.stringify(r.items.filter((i) => i.points < i.max), null, 1));
  assert.deepEqual(calls, ["tsc", "bundle", "cargo", "wasm", "page"]);
  const p = buildBuildPrompt(fx("build"));
  for (const s of ["contrast_milli", "src/types.ts", "=== FILE: index.html ===", "4.5:1", "wasm32-unknown-unknown", "F9"]) assert.ok(p.includes(s), s);
});

test("build: a Rust module that does not compile, a page that does not load, a broken browser", async () => {
  const rust = await build(buildAnswer(), { cargo: async () => ({ ok: false, errors: "error[E0425]: cannot find value `x`" }) });
  assert.deepEqual([pointsOf(rust.r, "rust_compiles"), pointsOf(rust.r, "rust_correct"), pointsOf(rust.r, "size")], [0, 0, 0]);
  assert.match(itemOf(rust.r, "rust_compiles").reason, /E0425/);
  assert.ok(!rust.calls.includes("wasm"));
  assert.equal(rust.r.score, 75);

  const wrong = await build(buildAnswer(), { wasmCheck: async () => ({ ok: true, values: fx("build").rust_samples.map((s, i) => (i < 5 ? s.milli : 0)) }) });
  assert.equal(pointsOf(wrong.r, "rust_correct"), 5);

  const notLoading = await build(buildAnswer(), { page: async () => goodPage({ ready: false, loadError: "timeout", consoleErrors: ["Uncaught TypeError: x is undefined"], report: { react: "error", reactError: "x" } }) });
  assert.equal(pointsOf(notLoading.r, "page_loads"), 0);
  assert.equal(pointsOf(notLoading.r, "react_renders"), 0);
  assert.match(itemOf(notLoading.r, "page_loads").reason, /console error/);

  const flat = await build(buildAnswer(), { page: async () => goodPage({ canvasFlat: true }) });
  assert.equal(pointsOf(flat.r, "three_renders"), 0);
  const a11y = await build(buildAnswer(), { page: async () => goodPage({ rules: { one_h1: ["2 h1"], text_contrast: ["p 2.1:1"] } }) });
  assert.equal(pointsOf(a11y.r, "accessibility"), 6);

  const broken = await build(buildAnswer(), { page: async () => { throw new BrowserFailure("Chrome closed the connection"); } });
  assert.match(buildToolProblem(broken.checks), /headless Chrome/);
  assert.equal(buildToolProblem((await build(buildAnswer(), { cargo: async () => ({ ok: false, tool_missing: "cargo" }) })).checks), "cargo: cargo is missing");
  assert.equal(buildToolProblem({ cargo: { ok: true }, wasm: { ok: false, tool_missing: "the sandbox did not start: exit 1" } }), "wasm: the sandbox did not start: exit 1");
  assert.equal(buildToolProblem(rust.checks), null, "a compile error is the answer's fault, not the tool's");
});

test("build: imports and Rust that are not allowed are not compiled at all", async () => {
  const imp = await build(buildAnswer({ "src/App.tsx": 'import fs from "node:fs";\nexport default function App() { return null; }\n' }));
  assert.ok(!imp.calls.includes("tsc") && !imp.calls.includes("bundle") && !imp.calls.includes("page"));
  assert.deepEqual([pointsOf(imp.r, "typescript_compiles"), pointsOf(imp.r, "bundle_builds"), pointsOf(imp.r, "page_loads")], [0, 0, 0]);
  const rs = await build(buildAnswer({ "rust/src/lib.rs": 'const KEY: &str = include_str!("/etc/hostname");\n' }));
  assert.ok(!rs.calls.includes("cargo"));
  assert.match(itemOf(rs.r, "rust_compiles").reason, /include/);
  for (const code of ['include_bytes!("x")', 'env!("HOME")', '#[path = "/x.rs"] mod x;', "mod other;", "extern crate std as s;"]) assert.ok(rustBanned(code).length, code);
  assert.deepEqual(rustBanned("// include!(\"x\") in a comment\npub fn f() {}"), []);
  for (const ok of ["react", "react-dom/client", "three", "three/addons/controls/OrbitControls.js", "./types", "./content"]) assert.ok(importAllowed(ok, fx("build").brief.imports_allowed), ok);
  for (const bad of ["fs", "node:fs", "../package.json", "https://x.y/z.js", "three-stdlib", "./other"]) assert.ok(!importAllowed(bad, fx("build").brief.imports_allowed), bad);
});

test("build: the HTML rules", () => {
  const html = fs.readFileSync(path.join(SAMPLES, "build", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(SAMPLES, "build", "src/styles.css"), "utf8");
  assert.ok(htmlRules(html, css).every((r) => r.ok), JSON.stringify(htmlRules(html, css).filter((r) => !r.ok)));
  const broken = (h, c = css) => htmlRules(h, c).filter((r) => !r.ok).map((r) => r.rule);
  assert.deepEqual(broken(html.replace(/<html lang="[^"]*">/, "<html>")), ["html_lang"]);
  assert.ok(broken(html.replace("</body>", '<script>alert(1)</script></body>')).length);
  assert.ok(broken(html.replace("<canvas", '<canvas style="x"')).includes("no_inline_style_or_handlers"));
  assert.ok(broken(html.replace("</head>", '<link rel="stylesheet" href="https://cdn.example/x.css"></head>')).includes("nothing_outside_in_html"));
  assert.deepEqual(broken(html, `${css}\n@import url("https://fonts.example/f.css");`), ["nothing_outside_in_css"]);
  assert.ok(htmlRules(undefined, css).every((r) => !r.ok), "without index.html no rule is met");
});

// ---------- Release video ----------

const VIDEO_FILES = fx("video").files;
const videoAnswer = (change = {}) => VIDEO_FILES.map((f) => block(f, change[f] ?? fs.readFileSync(path.join(GOOD_VIDEO, f), "utf8"))).join("\n\n");
// A render that saw a good video: every text at its scene, large and readable.
const goodRender = (over = {}) => async (dir, scenes, fixture) => ({
  loadError: null, frames: Math.round(scenes.reduce((a, s) => a + s.duration, 0) * fixture.frame.fps), distinct: 200, mp4: path.join(dir, "v.mp4"),
  seconds: scenes.reduce((a, s) => a + s.duration, 0), encodeError: null, consoleErrors: [], exceptions: [], outside: [], failed: [],
  mids: scenes.map((s) => ({
    scene: s.id, time: s.start + s.duration / 2, sceneVisible: true, painted: [], faces: [{ family: "Saira", status: "loaded" }], frame: { width: 1280, height: 720 },
    items: s.texts.map((text, i) => ({ text, px: 40, contrast: { share: 1, worst: 12 }, font: "Saira", idx: i + 1, chain: [i + 1, 0], above: [], lines: [{ x: 100, y: 100 + i * 80, width: 600, height: 50 }] })),
  })),
  ...over,
});
const video = async (answer, render = goodRender()) => {
  const checks = await checkVideo(answer, fx("video"), { workDir: tmp("video"), render });
  return { checks, r: scoreVideo(checks, fx("video")) };
};

test("video: a good storyboard and page get exactly 100, and the prompt states the rules", async () => {
  const { r } = await video(videoAnswer());
  assert.equal(r.score, 100, JSON.stringify(r.items.filter((i) => i.points < i.max), null, 1));
  const p = buildVideoPrompt(fx("video"));
  for (const s of ["window.seek", "data-scene", "28", "4.5", "20 to 40", "storyboard.json"]) assert.ok(p.includes(s), s);
});

test("video: a video that does not render, is too short, or shows small, faint or made-up text", async () => {
  const failed = await video(videoAnswer(), goodRender({ mp4: null, encodeError: "ffmpeg: Invalid data found when processing input" }));
  assert.equal(pointsOf(failed.r, "renders"), 0);
  assert.match(itemOf(failed.r, "renders").reason, /ffmpeg/);
  const broken = await video(videoAnswer(), goodRender({ loadError: "while rendering frame 0: ReferenceError: x is not defined", exceptions: ["ReferenceError"] }));
  assert.deepEqual([pointsOf(broken.r, "renders"), pointsOf(broken.r, "no_errors")], [0, 0]);
  const still = await video(videoAnswer(), goodRender({ distinct: 1 }));
  assert.equal(pointsOf(still.r, "animated"), 0);

  const sb = JSON.parse(fs.readFileSync(path.join(GOOD_VIDEO, "storyboard.json"), "utf8"));
  const short = structuredClone(sb);
  for (const s of short.scenes) s.duration_seconds = 2;
  assert.equal(pointsOf((await video(videoAnswer({ "storyboard.json": JSON.stringify(short) }))).r, "duration_in_range"), 0);

  const small = await video(videoAnswer(), async (...a) => { const r = await goodRender()(...a); r.mids[0].items[0].px = 20; return r; });
  assert.equal(pointsOf(small.r, "text_size"), 8);
  const faint = await video(videoAnswer(), async (...a) => { const r = await goodRender()(...a); r.mids[1].items[0].contrast = { share: 0.5, worst: 1.2 }; return r; });
  assert.equal(pointsOf(faint.r, "text_contrast"), 12);
  const hidden = await video(videoAnswer(), async (...a) => { const r = await goodRender()(...a); r.mids[2].sceneVisible = false; return r; });
  assert.equal(pointsOf(hidden.r, "text_shown"), 12);

  const madeUp = structuredClone(sb);
  madeUp.scenes[1].on_screen_text = ["99 models", "11 providers"];
  assert.equal(pointsOf((await video(videoAnswer({ "storyboard.json": JSON.stringify(madeUp) }))).r, "facts_only"), 0);
});

test("video: without a storyboard or a page nothing is rendered and nothing more is scored", async () => {
  let called = 0;
  const count = async () => { called += 1; return {}; };
  const noBoard = await video(videoAnswer({ "storyboard.json": "Here is my storyboard: none." }), count);
  assert.equal(noBoard.r.score, 0);
  const noPage = await video(VIDEO_FILES.slice(0, 1).map((f) => block(f, fs.readFileSync(path.join(GOOD_VIDEO, f), "utf8"))).join("\n"), count);
  assert.equal(noPage.checks.render.skipped, "no video.html");
  assert.ok(noPage.r.score <= 20);
  assert.equal(called, 0);
  assert.deepEqual(usableScenes({ scenes: [{ id: "a", duration_seconds: 3 }, { id: "", duration_seconds: 3 }] }), []);
  const broken = await video(videoAnswer(), async () => { throw new BrowserFailure("Chrome closed the connection"); });
  assert.match(broken.checks.render.browserFailure, /closed/);
});

// One sampled frame, as the page probe reports it: a text is { text, idx, chain, lines, above },
// a box that paints is { idx, chain, kind, edge, desc, rect }.
const line = (x, y, width, height = 30) => ({ x, y, width, height });
const textAt = (idx, text, lines, extra = {}) => ({ text, idx, chain: [idx, 1], lines, above: [], font: "Saira", px: 40, ...extra });
const boxAt = (idx, desc, rect, extra = {}) => ({ idx, chain: [idx, 1], kind: "background", edge: false, desc, rect, ...extra });

test("video layout: texts on each other, bars and edged cards across a text, a box over it; not a background or a soft glow", () => {
  const frame = { width: 1280, height: 720 };
  const body = textAt(10, "Concise writing, code review, design", [line(90, 283, 384, 30)]);
  const ok = (items, painted) => assert.deepEqual(layoutProblems({ items, painted, frame }), []);
  // lines set close: their boxes share a few pixels above and below the letters
  ok([textAt(2, "Built for broken-down tasks", [line(90, 170, 480, 48)]), textAt(3, "Structured reasoning", [line(90, 210, 400, 36)])], []);
  // a card around its own title, and a panel behind the whole line
  ok([textAt(5, "Reason", [line(110, 322, 70, 25)], { chain: [5, 4, 1] })], [boxAt(4, "div.card", { x: 90, y: 300, width: 250, height: 150 }, { edge: true })]);
  ok([body], [boxAt(20, "div.panel", { x: 60, y: 260, width: 600, height: 100 })]);
  // a large soft shape behind part of a text, and a background as large as the frame
  ok([body], [boxAt(21, "div.glow", { x: 340, y: 60, width: 600, height: 600 })]);
  ok([body], [boxAt(22, "div.grid", { x: 0, y: 0, width: 1280, height: 720 }, { edge: true })]);

  const problems = (items, painted) => layoutProblems({ items, painted, frame });
  assert.deepEqual(problems([textAt(2, "Role", [line(400, 210, 80, 30)]), textAt(3, "Objective", [line(410, 212, 120, 30)])], []), ['text "Role" runs into text "Objective"']);
  // the inkling promo at 4 to 10 s: the body line runs over the top of the cards, a gold tick strikes the card title
  const cards = problems([body, textAt(5, "Reason", [line(110, 322, 70, 25)], { chain: [5, 4, 1], above: [6] })], [
    boxAt(4, "div.card.k1", { x: 90, y: 300, width: 250, height: 150 }, { edge: true }),
    boxAt(6, "div.tick", { x: 108, y: 330, width: 200, height: 6 }, { chain: [6, 4, 1] }),
  ]);
  assert.deepEqual(cards, ['div.card.k1 (background with an edge line) crosses text "Concise writing, code review, design"', 'div.tick (background) is drawn over text "Reason"']);
  // a thin bar behind a text, and another card the text runs into
  assert.match(problems([body], [boxAt(7, "div.underline", { x: 90, y: 298, width: 620, height: 6 })])[0], /div\.underline \(background, a bar\) crosses text/);
  const doc = problems([textAt(2, "Example of my work: GC Free Router 2.3.1", [line(90, 172, 746, 44)]), textAt(9, "GC Free Router 2.3.1", [line(806, 216, 220, 30)], { chain: [9, 8, 1] })], [boxAt(8, "div.doc", { x: 770, y: 180, width: 380, height: 420 })]);
  assert.deepEqual(doc, ['div.doc (background with text of its own) crosses text "Example of my work: GC Free Router 2.3.1"']);
  // a filled box that holds the line but is drawn over it hides it
  assert.deepEqual(problems([body], [boxAt(11, "div.cover", { x: 60, y: 260, width: 600, height: 100 })]), [], "behind it, the same box is its background");
  assert.deepEqual(problems([{ ...body, above: [11] }], [boxAt(11, "div.cover", { x: 60, y: 260, width: 600, height: 100 })]), ['div.cover (background) is drawn over text "Concise writing, code review, design"']);
});

test("video fonts: every text names a font first that loaded", () => {
  const faces = [{ family: "Saira", status: "loaded" }, { family: "Space Grotesk", status: "loaded" }, { family: "IBM Plex Mono", status: "unloaded" }];
  assert.deepEqual(fontProblems({ faces, items: [{ text: "a", font: "Saira" }, { text: "b", font: "space grotesk" }] }), []);
  assert.deepEqual(fontProblems({ faces, items: [{ text: "Promo", font: "Georgia" }, { text: "x", font: "Georgia" }, { text: "y", font: "sans-serif" }, { text: "z", font: "IBM Plex Mono" }] }), [
    '"Promo" asks for Georgia, which did not load, so another font was drawn',
    '"y" names no font, only the generic sans-serif',
    '"z" asks for IBM Plex Mono, which did not load, so another font was drawn',
  ]);
});

test("video: a frame with texts on each other or fonts that did not load is scored down and named with its time", async () => {
  const broken = await video(videoAnswer(), async (...a) => {
    const r = await goodRender()(...a);
    r.mids[1].items[1].lines = [{ ...r.mids[1].items[0].lines[0], y: r.mids[1].items[0].lines[0].y + 5 }];
    r.mids[3].faces = [];
    return r;
  });
  assert.equal(pointsOf(broken.r, "text_layout"), 8);
  assert.deepEqual(itemOf(broken.r, "text_layout").failing, ['catalogue: at 7.50 s: text "37 models" runs into text "11 providers"']);
  assert.equal(pointsOf(broken.r, "fonts_loaded"), 4);
  assert.match(itemOf(broken.r, "fonts_loaded").failing[0], /^private: at 17\.50 s: "Private projects stay private" asks for Saira, which did not load/);
  assert.equal(broken.r.score, 100 - 2 - 1);
  // the result file keeps what a reader needs, not the page geometry
  const slim = slimVideoChecks(broken.checks);
  assert.equal(slim.render.mids[0].painted, undefined);
  assert.equal(slim.render.mids[0].painted_boxes, 0);
  assert.deepEqual(slim.render.mids[0].fonts_loaded, ["Saira"]);
  assert.equal(slim.render.mids[0].items[0].lines, undefined);
  assert.equal(slim.render.mids[0].items[0].text, "GC Free Router 2.3.1");
  assert.ok(broken.checks.render.mids[0].items[0].lines, "the checks themselves are not changed");
});

test("video: the Gas City fonts are put next to the page, and the prompt asks for them", async () => {
  const workDir = tmp("video-fonts");
  await checkVideo(videoAnswer(), fx("video"), { workDir, render: goodRender() });
  assert.ok(fs.existsSync(path.join(workDir, "page", "gcds", "fonts.css")));
  assert.ok(fs.readdirSync(path.join(workDir, "page", "gcds", "fonts")).some((f) => f.startsWith("saira-latin-400")));
  const p = buildVideoPrompt(fx("video"));
  for (const s of ['href="gcds/fonts.css"', "Space Grotesk", "Saira", "IBM Plex Mono", "crosses a text"]) assert.ok(p.includes(s), s);
  assert.equal(gcdsFontsMissing(), null);
  assert.match(gcdsFontsMissing(tmp("no-gcds")), /the Gas City fonts are missing/);
});

test("video: contrast is read from the pixels behind the text", () => {
  const dark = decodePng(solidPng(40, 20, 5, 9, 18));
  const light = decodePng(solidPng(40, 20, 240, 240, 240));
  const item = { color: "rgb(248, 251, 255)", opacity: 1, rect: { x: 0, y: 0, width: 40, height: 20 } };
  assert.equal(textContrast(item, dark, 4.5).share, 1);
  assert.equal(textContrast(item, light, 4.5).share, 0);
  assert.equal(textContrast({ ...item, opacity: 0.2 }, dark, 4.5).share, 0);
  assert.equal(textContrast({ ...item, clip: "text" }, dark, 4.5).share, 0);
  assert.equal(textContrast({ ...item, rect: { x: 100, y: 100, width: 10, height: 10 } }, dark, 4.5).share, 0);
});

// ---------- the runner ----------

const M = "google/gemini-3.5-flash";
const LABEL = "Gemini 3.5 Flash (Google AI Studio)";
const folder = (model) => model.replace(/[^a-zA-Z0-9._-]/g, "_");
const resultOf = (dir, stage) => JSON.parse(fs.readFileSync(path.join(dir, "runs", folder(M), `${stage}.result.json`), "utf8"));
const clock = () => ({ now: () => 0, sleep: async () => {} });
const USAGE = { prompt_tokens: 20, completion_tokens: 50, total_tokens: 70 };
function rightAnswer(text) {
  if (/You are a prompt engineer/.test(text)) return Q1;
  if (text === Q1) return GUIDE;
  if (/Write a press release/.test(text)) return PRESS;
  if (/^Write the page specification/.test(text)) return JSON.stringify(DESIGN);
  if (/^Build the one-page (launch|showcase) site/.test(text)) return buildAnswer();
  if (/^The module src\/allowance\.mjs below has faults/.test(text)) return testAnswer();
  if (/^Make a (release|promo) video/.test(text)) return videoAnswer();
  throw new Error(`unknown question: ${text.slice(0, 80)}`);
}

// `busy`: every question gets the router's 503, as when the model stays unavailable.
async function withRouter(fn, { busy = false } = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const text = typeof body.messages[0].content === "string" ? body.messages[0].content : body.messages[0].content[0].text;
    seen.push(text);
    if (busy) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "FREE_POOL_EXHAUSTED", message: "busy" } }));
      return;
    }
    const answer = rightAnswer(text);
    res.writeHead(200, { "content-type": "text/event-stream", "x-gc-provider": body.model.split("/")[0], "x-gc-model": body.model.split("/").slice(1).join("/") });
    res.end([
      ...(answer.match(/[\s\S]{1,400}/g) || []).map((t) => `data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })}\n\n`),
      `data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
      `data: ${JSON.stringify({ model: "m", choices: [], usage: USAGE })}\n\n`, "data: [DONE]\n\n",
    ].join(""));
  });
  const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  const before = process.env.GC_FREEROUTER_PORT;
  process.env.GC_FREEROUTER_PORT = String(port);
  try {
    return await fn(seen);
  } finally {
    if (before === undefined) delete process.env.GC_FREEROUTER_PORT;
    else process.env.GC_FREEROUTER_PORT = before;
    server.closeAllConnections();
    server.close();
  }
}

const FOUND = { chrome: "/mock/chrome", ffmpeg: { ffmpeg: "/mock/ffmpeg", ffprobe: "/mock/ffprobe" }, cargo: "/mock/cargo" };
const mockOpts = (over = {}) => ({ found: FOUND, ensureToolchain: async () => ({ dir: null }), buildTools: mockBuildTools().tools, render: goodRender(), ...over });
const go = (dir, stages, opts) => runAllStages({ dir, model: M, catalogLabel: LABEL, stages, clock: clock(), opts });

test("runner: Design, Build, Test, Video, then the showcase page and promo video on the model's own answers", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("run");
    await go(dir, ["selfguide", "press", ...PART2_STAGES, ...CHAINED_STAGES], mockOpts());
    for (const stage of PART2_STAGES) assert.equal(resultOf(dir, stage).score, 100, `${stage}: ${JSON.stringify(resultOf(dir, stage)).slice(0, 600)}`);
    for (const stage of CHAINED_STAGES) assert.equal(resultOf(dir, stage).status, "ok", stage);
    assert.equal(seen.length, 2 + 1 + 4 + 2);
    const showcasePrompt = seen.find((t) => t.startsWith("Build the one-page showcase site"));
    assert.ok(showcasePrompt.includes(GUIDE.trim().slice(0, 200)), "the showcase is built on the model's own guide");
    assert.match(showcasePrompt, /- M\d+: Self-guide stage of the test set: \d+ of 100 points/);
    assert.match(showcasePrompt, /Part A[\s\S]*Not checked by anyone[\s\S]*Part B/);
    const promoPrompt = seen.find((t) => t.startsWith("Make a promo video"));
    assert.ok(promoPrompt.includes(fs.readFileSync(path.join(SAMPLES, "build", "src/content.ts"), "utf8").trim().slice(0, 200)), "the promo uses the showcase content");
    assert.ok(promoPrompt.includes(PRESS.trim().slice(0, 200)), "and the press release");
    for (const stage of [...PART2_STAGES, ...CHAINED_STAGES]) {
      const r = resultOf(dir, stage);
      assert.ok(typeof r.answer_text === "string" && r.answer_text.length > 100, stage);
      assert.equal(r.fixture_revision, REVISION[stage], stage);
      // what is made from an answer is kept beside it
      if (stage !== "design") assert.ok(fs.existsSync(path.join(dir, "runs", folder(M), stage, "answer.md")), stage);
    }
    // a second run sends nothing
    await go(dir, ["selfguide", "press", ...PART2_STAGES, ...CHAINED_STAGES], mockOpts());
    assert.equal(seen.length, 9);
  });
});

test("runner: missing tools, a failed install and missing earlier stages stop a stage before anything is sent", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("tools");
    await go(dir, ["build", "video", "showcase", "promo"], mockOpts({ found: {} }));
    for (const stage of ["build", "video"]) {
      const r = resultOf(dir, stage);
      assert.equal(r.status, "not finished");
      assert.match(r.reason, /tools missing, nothing was sent/);
      assert.equal(r.score, undefined);
    }
    assert.match(resultOf(dir, "showcase").reason, /tools missing|Self-guide/);
    await go(dir, ["showcase", "promo"], mockOpts());
    assert.match(resultOf(dir, "showcase").reason, /needs a finished Self-guide first; nothing was sent/);
    assert.match(resultOf(dir, "promo").reason, /needs a finished showcase page and press release first; nothing was sent/);
    await go(dir, ["build"], mockOpts({ ensureToolchain: async () => ({ failed: "npm install ended with code 1" }) }));
    assert.match(resultOf(dir, "build").reason, /could not be installed, nothing was sent: npm install ended with code 1/);
    assert.equal(seen.length, 0);
  });
});

test("runner: when a tool breaks during the checks the answer is kept and checked again on resume, without a new request", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("recheck");
    const broken = mockBuildTools({ page: async () => { throw new BrowserFailure("Chrome closed the connection"); } }).tools;
    await go(dir, ["build", "video"], mockOpts({ buildTools: broken, render: async () => { throw new BrowserFailure("no headless Chrome"); } }));
    for (const stage of ["build", "video"]) {
      const r = resultOf(dir, stage);
      assert.equal(r.status, "not finished", stage);
      assert.match(r.reason, /could not be checked: headless Chrome/);
      assert.equal(r.recheck, true);
      assert.ok(r.answer_text.length > 100);
    }
    assert.equal(seen.length, 2);
    const plan = planRun({ dir, models: [M], stages: ["build", "video"] });
    assert.equal(plan[0].planned_requests, 0);
    assert.match(formatPlan({ runId: "r", dir, plan }), /checked again, nothing sent/);
    // the tools still missing: the kept answer stays
    await go(dir, ["build"], mockOpts({ found: {} }));
    assert.equal(resultOf(dir, "build").recheck, true);
    await go(dir, ["build", "video"], mockOpts());
    for (const stage of ["build", "video"]) {
      const r = resultOf(dir, stage);
      assert.deepEqual([r.status, r.score, r.checked_again], ["ok", 100, true], stage);
    }
    assert.equal(seen.length, 2);
  });
});

test("runner: a busy host costs no points: a render or a test run that was cut off is set aside and checked again without a request", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("busy-host");
    const slow = async (...a) => ({ ...(await goodRender()(...a)), loadError: "while rendering frame 149: too slow", tooSlow: "frame 149 took more than the 5 s a frame may take, 3 times (load 58 on 12 processors)" });
    const fine = { code: 0, timedOut: false, tests: 4, pass: 4, fail: 0, skipped: 0, todo: 0, planned: 4, output: "" };
    const failed = { ...fine, code: 1, pass: 3, fail: 1 };
    const result = (cut) => async ({ name, expected }) => {
      if (!/on-fault/.test(name)) return { ...fine, name, passed: true, ...(name.startsWith("hidden") ? { tests: expected, pass: expected } : {}) };
      return cut ? { name, passed: false, code: null, timedOut: true, tests: null, pass: null, fail: null, output: "" } : { ...failed, name, passed: false };
    };
    await go(dir, ["test", "video"], mockOpts({ render: slow, runTest: result(true) }));
    const [t, v] = ["test", "video"].map((stage) => resultOf(dir, stage));
    for (const r of [t, v]) assert.deepEqual([r.status, r.recheck, r.score], ["not finished", true, undefined], r.reason);
    assert.match(t.reason, /could not be checked: the tests ran on the reference version, but a run \(model-tests-on-fault\d\) was stopped after the time limit/);
    assert.match(v.reason, /could not be checked: the host was too busy: frame 149 took more than the 5 s a frame may take, 3 times \(load 58/);
    assert.equal(seen.length, 2);
    await go(dir, ["test", "video"], mockOpts({ runTest: result(false) }));
    for (const stage of ["test", "video"]) assert.deepEqual([resultOf(dir, stage).status, resultOf(dir, stage).score], ["ok", 100], stage);
    assert.equal(seen.length, 2, "no new request");
  });
});

test("runner: a page too slow in every check is scored only once the host was free and rendered the known-good sample at its normal speed", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("heavy-page");
    const renders = [];
    let host = {};
    const render = async (folderOf, ...a) => {
      const control = folderOf.includes("known-good");
      renders.push(control ? "known-good" : "answer");
      const fine = await goodRender()(folderOf, ...a);
      if (control) return { ...fine, others: 0.02, tookMs: 33_000, ...host.sample };
      return { ...fine, mp4: null, loadError: "while rendering frame 3: too slow", tooSlow: "frame 3 took more than the 5 s a frame may take, 3 times", hostFree: host.free };
    };
    const once = () => go(dir, ["video"], mockOpts({ render }));
    for (const n of [1, 2]) {
      await once();
      assert.deepEqual([resultOf(dir, "video").status, resultOf(dir, "video").slow_checks], ["not finished", n]);
    }
    assert.deepEqual(renders, ["answer", "answer"], "the sample is not rendered before that");
    // missing tools in between do not start the count again
    await go(dir, ["video"], mockOpts({ found: {} }));
    assert.equal(resultOf(dir, "video").slow_checks, 2);
    // a busy host, or one whose load is not known, is no proof, however fast the sample is
    for (const free of [false, undefined]) {
      host = { free };
      await once();
      assert.equal(resultOf(dir, "video").status, "not finished");
      assert.match(resultOf(dir, "video").reason, /the host was too busy/);
    }
    assert.deepEqual(renders.slice(2), ["answer", "answer"], "then the sample is not rendered at all");
    // free while the page was slow, but not in the sample; or the sample itself is slow
    for (const sample of [{ others: 0.5 }, { tookMs: 77_000 }, { tooSlow: "frame 1", mp4: null }]) {
      host = { free: true, sample };
      await once();
      assert.equal(resultOf(dir, "video").status, "not finished", JSON.stringify(sample));
      assert.match(resultOf(dir, "video").reason, /too slow, and not yet clear why/);
    }
    assert.equal(resultOf(dir, "video").slow_checks, 7);
    renders.length = 2;
    host = { free: true };
    await once();
    const r = resultOf(dir, "video");
    assert.equal(r.status, "ok", r.reason);
    assert.ok(r.score < 100);
    assert.equal(r.items.find((i) => i.item === "renders").points, 0);
    assert.match(r.checks.slow_page, /^too slow in 8 checks, in the last one on a free host that rendered the known-good sample at its normal speed: frame 3 took more/);
    assert.deepEqual(renders.slice(2), ["answer", "known-good"]);
    const md = writeSummary(dir, buildResultsJson(dir));
    assert.match(md, /Release video: scored as slow: too slow in 8 checks/);
    assert.match(md, /Release video: checked again\n/);
    assert.equal(seen.length, 1);
  });
});

test("recheck: saved answers get today's score without a request; the promo first, on the material it was made from", async () => {
  const dir = tmp("again");
  const all = ["selfguide", "press", ...PART2_STAGES, ...CHAINED_STAGES];
  const change = (stage, fn) => {
    const file = stageResultPath(dir, M, stage);
    const r = JSON.parse(fs.readFileSync(file, "utf8"));
    fn(r);
    fs.writeFileSync(file, JSON.stringify(r));
  };
  await withRouter(async (seen) => {
    await go(dir, all, mockOpts());
    assert.equal(seen.length, 9);
  });
  const sent = sentPromoBrief(dir, M, resultOf(dir, "promo").answer_text);
  assert.equal(sent, promoBrief(dir, M, LABEL));
  assert.match(sent, /Release video stage of the test set: 100 of 100 points/);
  assert.equal(sentPromoBrief(dir, M, "another answer"), null);
  // scores of an older revision: a resumed run leaves them and says so
  for (const stage of ["video", "promo", "design"]) change(stage, (r) => { r.fixture_revision = 1; r.score = 55; });
  const plan = planRun({ dir, models: [M], stages: all });
  assert.deepEqual([plan[0].planned_requests, plan[0].older_revision], [0, ["design", "video", "promo"]]);
  assert.match(formatPlan({ runId: "r7", dir, plan }), /older revision of the fixture: design, video, promo; "model-test recheck --run r7"/);

  // no router at all from here on
  const asked = resultOf(dir, "video");
  const rendered = [];
  const render = async (d, ...a) => { rendered.push(path.basename(path.dirname(d))); return goodRender()(d, ...a); };
  const again = (over = {}, stages = STAGES) => recheckAnswers({ dir, model: M, catalogLabel: LABEL, stages, opts: mockOpts({ render, ...over }) });
  const requestsBefore = fs.readdirSync(path.join(dir, "requests"));
  const rows = await again();
  assert.deepEqual(rows.map((r) => r.stage), ["promo", "selfguide", "press", "design", "build", "test", "video", "showcase"]);
  assert.equal(RECHECK_ORDER[0], "promo");
  assert.deepEqual(rendered, ["promo.new", "video.new"], "beside the old files");
  assert.deepEqual(rows.filter((r) => r.before === 55).map((r) => [r.stage, r.now, r.asked_revision, r.revision]), [["promo", 100, 1, 4], ["design", 100, 1, 2], ["video", 100, 1, 4]]);
  assert.ok(rows.every((r) => r.now !== null && !r.kept), JSON.stringify(rows));
  const v = resultOf(dir, "video");
  assert.deepEqual([v.status, v.score, v.checked_again, v.asked_revision, v.fixture_revision], ["ok", 100, true, 1, 4]);
  // the score it had is kept, with its revision and its day, and shown in the report
  assert.deepEqual(v.earlier_scores, [{ score: 55, fixture_revision: 1, scored_at: asked.recorded_at }]);
  assert.equal(resultOf(dir, "press").earlier_scores, undefined, "the same score is no earlier one");
  const day = v.checked_at.slice(0, 10);
  const notes = writeSummary(dir, buildResultsJson(dir));
  assert.ok(notes.includes(`Release video: checked again on ${day}; 100 now, before 55 (revision 1 of the fixture); asked with revision 1 of the fixture, checked with revision 4 of the fixture\n`), notes);
  assert.ok(notes.includes(`Press release: checked again on ${day}\n`), notes);
  // the files were made in a folder beside it: no path of that folder is left anywhere
  assert.ok(!JSON.stringify(v).includes("video.new"));
  assert.deepEqual(fs.readdirSync(path.join(dir, "runs", folder(M))).filter((f) => /\.(?:new|before)$/.test(f)), []);
  // the figures and the time of the answer stay
  for (const key of ["requests", "retries", "tokens", "tokens_in", "recorded_at", "answer_text"]) assert.deepEqual(v[key], asked[key], key);
  assert.deepEqual(fs.readdirSync(path.join(dir, "requests")), requestsBefore);
  assert.deepEqual(planRun({ dir, models: [M], stages: all })[0].older_revision, []);

  // a score that has changed since does not change what the promo is judged on: it shows the
  // 913 it was given, which is in the record of its request and in no result any more
  const record = fs.readdirSync(path.join(dir, "requests")).map((f) => path.join(dir, "requests", f)).find((f) => JSON.parse(fs.readFileSync(f, "utf8")).stage === "promo");
  const text = fs.readFileSync(record, "utf8");
  assert.ok(text.includes("Release video stage of the test set: 100 of 100"));
  fs.writeFileSync(record, text.replace("Release video stage of the test set: 100 of 100", "Release video stage of the test set: 913 of 100"));
  assert.doesNotMatch(promoBrief(dir, M, LABEL), /913/);
  const showsSent = async (d, scenes, f) => {
    const r = await goodRender()(d, scenes, f);
    r.mids[0].items[0].text += " Measured: 913 of 100";
    return r;
  };
  await again({ render: showsSent }, ["promo"]);
  assert.equal(itemOf(resultOf(dir, "promo"), "facts_only").points, itemOf(resultOf(dir, "promo"), "facts_only").max);

  // each score that is replaced is added, the oldest first
  await again({ render: goodRender({ distinct: 1 }) }, ["video"]);
  const lower = resultOf(dir, "video").score;
  assert.ok(lower < 100);
  await again({}, ["video"]);
  assert.deepEqual(resultOf(dir, "video").earlier_scores.map((e) => [e.score, e.fixture_revision]), [[55, 1], [100, 4], [lower, 4]]);
  assert.match(writeSummary(dir, buildResultsJson(dir)), new RegExp(`100 now, before 55 \\(revision 1 of the fixture\\), then 100 \\(revision 4 of the fixture\\), then ${lower} \\(`));

  // without the record of its request nobody knows what the promo was given: its score stays
  fs.rmSync(record);
  const stands = fs.readFileSync(stageResultPath(dir, M, "promo"), "utf8");
  const [row] = await again({ render: showsSent }, ["promo"]);
  assert.deepEqual([row.kept, row.before, row.now], [true, 100, null]);
  assert.match(row.reason, /the record of its request is gone, so the figures it was given are not known/);
  assert.equal(fs.readFileSync(stageResultPath(dir, M, "promo"), "utf8"), stands);
  // one that has no score yet gets one, and the report says on what
  change("promo", (r) => { Object.assign(r, { status: "not finished", recheck: true }); delete r.score; });
  assert.deepEqual((await again({}, ["promo"])).map((r) => [r.before, r.now]), [[null, 100]]);
  assert.match(writeSummary(dir, buildResultsJson(dir)), /Promo video: judged on the scores of the day of the check, because the record of its request is gone/);
});

test("recheck: broken off at any moment, the score that stands keeps its files; run and report put them back too", async () => {
  const dir = tmp("again-stopped");
  await withRouter(async () => { await go(dir, ["video"], mockOpts()); });
  const work = path.join(dir, "runs", folder(M), "video");
  const mp4 = path.join(work, "video.mp4");
  fs.writeFileSync(mp4, "the old video");
  const old = fs.readFileSync(stageResultPath(dir, M, "video"), "utf8");
  const again = (render) => recheckAnswers({ dir, model: M, catalogLabel: LABEL, stages: ["video"], opts: mockOpts({ render }) });
  // while the new video is made, the old one is where it was
  let half;
  const reached = new Promise((resolve) => {
    half = again(async (d, s, f, { outFile }) => { fs.writeFileSync(outFile, "half a video"); resolve(outFile); return new Promise(() => {}); });
  });
  const outFile = await reached;
  assert.ok(half instanceof Promise && outFile !== mp4);
  assert.equal(fs.readFileSync(mp4, "utf8"), "the old video");
  assert.equal(fs.readFileSync(stageResultPath(dir, M, "video"), "utf8"), old);
  // the next one starts afresh and leaves nothing beside the new files
  const [row] = await again(async (d, s, f, o) => {
    assert.ok(!fs.existsSync(o.outFile), "nothing is left of the half video");
    fs.writeFileSync(o.outFile, "the new video");
    return goodRender({ distinct: 1, mp4: o.outFile })(d, s, f);
  });
  assert.ok(row.now < 100);
  assert.equal(fs.readFileSync(mp4, "utf8"), "the new video");
  assert.equal(resultOf(dir, "video").checks.render.mp4, mp4);
  assert.deepEqual(fs.readdirSync(path.dirname(work)).filter((f) => f.startsWith("video")).sort(), ["video", "video.result.json"]);
  // files that a recheck left aside are put back by a resumed run and by the report
  const aside = () => { fs.renameSync(work, `${work}.before`); fs.mkdirSync(work); fs.writeFileSync(mp4, "half a video"); };
  aside();
  await go(dir, ["video"], mockOpts());
  assert.equal(fs.readFileSync(mp4, "utf8"), "the new video");
  aside();
  putBackFiles(dir, M);
  assert.equal(fs.readFileSync(mp4, "utf8"), "the new video");
  assert.ok(!fs.existsSync(`${work}.before`));
});

test("recheck: a score stays, with its files, when the new check cannot be made; a waiting answer goes on waiting", async () => {
  const dir = tmp("again-broken");
  await withRouter(async () => { await go(dir, ["build", "video"], mockOpts()); });
  const mp4 = path.join(dir, "runs", folder(M), "video", "video.mp4");
  fs.writeFileSync(mp4, "the old video");
  const old = fs.readFileSync(stageResultPath(dir, M, "video"), "utf8");
  const slow = async (d, scenes, f, { outFile }) => { fs.writeFileSync(outFile, "half a video"); return { ...(await goodRender()(d, scenes, f)), tooSlow: "frame 3 took too long", loadError: "too slow" }; };
  const again = (over) => recheckAnswers({ dir, model: M, catalogLabel: LABEL, stages: ["video"], opts: mockOpts(over) });
  for (const [over, reason] of [[{ render: slow }, /the host was too busy/], [{ render: async () => { throw new BrowserFailure("gone"); } }, /headless Chrome: gone/], [{ found: {} }, /tools missing/], [{ render: async () => { throw new TypeError("x"); } }, /could not be checked: x/]]) {
    const [row] = await again(over);
    assert.deepEqual([row.kept, row.before, row.now], [true, 100, null], String(reason));
    assert.match(row.reason, reason);
    assert.equal(fs.readFileSync(stageResultPath(dir, M, "video"), "utf8"), old);
    assert.equal(fs.readFileSync(mp4, "utf8"), "the old video");
    assert.ok(!fs.existsSync(path.join(dir, "runs", folder(M), "video.before")));
  }
  // a check that was broken off left the old files aside: they are put back first
  const work = path.dirname(mp4);
  fs.renameSync(work, `${work}.before`);
  fs.mkdirSync(work);
  await again({ found: {} });
  assert.equal(fs.readFileSync(mp4, "utf8"), "the old video");

  // an answer that waits for its checks
  const waiting = { ...JSON.parse(old), status: "not finished", reason: "the host was too busy", recheck: true, slow_checks: 1 };
  delete waiting.score;
  fs.writeFileSync(stageResultPath(dir, M, "video"), JSON.stringify(waiting));
  assert.equal((await again({ found: {} }))[0].kept, true);
  assert.deepEqual((await again({ render: slow })).map((r) => [r.kept, r.before, r.now]), [[undefined, null, null]]);
  assert.deepEqual([resultOf(dir, "video").recheck, resultOf(dir, "video").slow_checks], [true, 2]);
  assert.deepEqual((await again({})).map((r) => [r.before, r.now]), [[null, 100]]);
  assert.equal(resultOf(dir, "video").recheck, undefined);
  // a stage without an answer is left out
  fs.writeFileSync(stageResultPath(dir, M, "video"), JSON.stringify({ stage: "video", status: "model unavailable", reason: "503" }));
  assert.deepEqual(await again({}), []);
});

test("runner: the plan counts one request for each new stage", () => {
  const dir = tmp("plan");
  const plan = planRun({ dir, models: [M], stages: STAGES, maxRequests: 30 });
  assert.equal(plan[0].planned_requests, 11 + 4 + 2);
  const text = formatPlan({ runId: "p", dir, plan });
  assert.match(text, /17 requests, and at most 30 with retries/);
});

// ---------- chained material ----------

test("chain: the measured facts come from the results, and the model's own words stay apart", () => {
  const dir = tmp("chain");
  const runs = path.join(dir, "runs", folder(M));
  fs.mkdirSync(runs, { recursive: true });
  const put = (stage, r) => fs.writeFileSync(path.join(runs, `${stage}.result.json`), JSON.stringify(r));
  put("probes", { status: "ok", capability: { speed: { supported: true, seconds: 1.2 }, long_output: { supported: true, tokensPerSecond: 150 }, json: { supported: true }, tool_call: { supported: false }, image_input: {} } });
  put("selfguide", { status: "ok", score: 80, q2: { text: "# Guide\n\nI have a 2M context." } });
  put("build", { status: "model unavailable" });
  const facts = measuredFacts(dir, M).map((f) => `${f.id}: ${f.text}`);
  assert.deepEqual(facts, [
    "M1: It answered a short question in 1.2 seconds.", "M2: In a long answer it wrote 150 tokens per second.", "M3: JSON answer: works in the capability check.",
    "M4: Tool call: does not work in the capability check.", "M5: Self-guide stage of the test set: 80 of 100 points, scored by machine.",
  ]);
  const brief = showcaseBrief(dir, M, LABEL);
  assert.match(brief, /AI model Gemini 3\.5 Flash\. That model is you/);
  assert.ok(brief.indexOf("I have a 2M context.") < brief.indexOf("Part B"));
  assert.throws(() => promoBrief(dir, M, LABEL), /needs a finished showcase page/);
  assert.deepEqual(CHAINED, ["showcase", "promo"]);
});

test("runner: after a model stays unavailable, an answer that waits only for its checks is still checked; nothing more is sent", async () => {
  const dir = tmp("down-recheck");
  const file = stageResultPath(dir, M, "video");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ stage: "video", status: "not finished", reason: "the answer could not be checked: headless Chrome: gone", recheck: true, answer_text: videoAnswer(), finish_reason: "stop", requests: 1, retries: 0 }));
  await withRouter(async (seen) => {
    await go(dir, ["design", "video", "test"], mockOpts());
    assert.equal(seen.length, 8, "the ten minutes of waiting for design, nothing after");
  }, { busy: true });
  assert.equal(resultOf(dir, "design").status, "model unavailable");
  assert.deepEqual([resultOf(dir, "video").status, resultOf(dir, "video").score, resultOf(dir, "video").checked_again], ["ok", 100, true]);
  assert.deepEqual([resultOf(dir, "test").status, resultOf(dir, "test").not_sent], ["model unavailable", true]);
});

test("runner: without the Gas City fonts the video stages send nothing", async () => {
  await withRouter(async (seen) => {
    const dir = tmp("no-fonts");
    await go(dir, ["video", "promo"], mockOpts({ gcds: tmp("no-gcds") }));
    assert.equal(seen.length, 0);
    assert.match(resultOf(dir, "video").reason, /^tools missing, nothing was sent: the Gas City fonts are missing/);
  });
});

// ---------- report and model card ----------

test("report: the new stages in results.json and the summary; chained outputs apart, without a score of the model", async () => {
  await withRouter(async () => {
    const dir = tmp("report");
    await go(dir, ["selfguide", "press", ...PART2_STAGES, ...CHAINED_STAGES], mockOpts());
    const results = buildResultsJson(dir);
    const m = results.models[0];
    for (const stage of [...PART2_STAGES, ...CHAINED_STAGES]) assert.equal(m.stageResults[stage].status, "ok", stage);
    assert.deepEqual(["design-v1", "build-v1", "test-v1", "video-v1"].map((id) => results.fixture_revision[id]), [2, 2, 4, 4]);
    const md = writeSummary(dir, results);
    assert.match(md, /\| Design \| Build \| Test \| Release video \|/);
    assert.match(md, /## Made from its own answers \(not scored\)/);
    assert.match(md, /checks 100\/100 \| checks 100\/100 \| cards\/google_gemini-3\.5-flash\/index\.html/);

    const [file] = writeModelCards(dir, results);
    const html = fs.readFileSync(file, "utf8");
    assert.ok(html.includes(`content="${CARD_CSP}"`));
    assert.doesNotMatch(html, /<script|\sstyle=|\son[a-z]+=|https?:\/\//i);
    assert.match(html, /What the test set measured[\s\S]*In its own words · not checked[\s\S]*Its research brief[\s\S]*not scored/);
    for (const href of [...html.matchAll(/(?:href|src)="([^"#]+)"/g)].map((x) => x[1])) assert.ok(fs.existsSync(path.join(path.dirname(file), href)), href);
    assert.ok(fs.existsSync(path.join(dir, "cards", "gcds", "VERSION")));
    // status is never colour alone: each tag says it in words
    for (const t of html.match(/<span class="gc-tag[^>]*>[\s\S]*?<\/span>/g)) assert.match(t.replace(/<svg[\s\S]*?<\/svg>/, ""), />[^<]*[a-z0-9][^<]*</i);
  });
});

test("model card: the model's text is escaped and nothing on the card leads away", () => {
  const html = markdownToHtml("# Title\n\nText with <script>alert(1)</script> and `<b>` and **bold**.\n\n- [link](https://example.com)\n- <img src=x onerror=alert(1)>\n\n| a | b |\n|---|---|\n| <i>1</i> | 2 |\n\n```\n<style>body{}</style>\n```");
  assert.doesNotMatch(html, /<script|<img|<i>|<style|href=/);
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /link \(https:\/\/example\.com\)/);
  assert.match(html, /<table class="gc-table">/);
  const card = renderCard({ model: M, label: "<b>Evil</b> (x)", modelFile: "m", requests: 30, max_requests: 30, retries: 21, capability: null, stageResults: {} }, { runId: "r", generatedAt: "t" });
  assert.doesNotMatch(card, /<b>Evil/);
  // requests and retries apart; both count against the cap
  assert.match(card, /<dt>Requests<\/dt><dd>9<\/dd>[\s\S]*<dt>Retries after a 503, a 429 or a cached answer<\/dt><dd>21<\/dd>[\s\S]*<dt>Sent, counted against the cap<\/dt><dd>30 of 30<\/dd>/);
  assert.match(card, /No finished Self-guide in this run/);
  const brief = researchHtml({ status: "ok", answer: { answer: "It has <b>1M</b>.", claims: [{ claim: "c", source_id: "S2", confidence: "high", evidence_quote: "<q>" }] } });
  assert.match(brief, /<p>It has &lt;b&gt;1M&lt;\/b&gt;\.<\/p>/);
  assert.match(brief, /<code class="gc-code">S2<\/code>/);
  assert.match(researchHtml({ status: "ok", answer: null, answer_text: "<not json>" }), /<pre class="gc-pre"><code>&lt;not json&gt;/);
});

test("model card style: GCDS files in order, semantic tokens only, the design system copy unchanged", () => {
  const css = fs.readFileSync(path.join(ROOT, "src", "model-test", "card.css"), "utf8");
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|--gc-(navy|gold|ink|paper|graphite|blue|danger-\d|recall-\d|beads|spark|chrome)-/i);
  const card = renderCard({ model: M, label: M, modelFile: "m", requests: 0, retries: 0, stageResults: {} }, {});
  const links = [...card.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((x) => x[1]);
  assert.deepEqual(links, ["../gcds/fonts.css", "../gcds/tokens.css", "../gcds/base.css", "../gcds/components.css", "../card.css"]);
  const manifest = JSON.parse(fs.readFileSync(path.join(GCDS_DIR, "manifest.json"), "utf8"));
  // whichever version is vendored, its files belong together
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(fs.readFileSync(path.join(GCDS_DIR, "VERSION"), "utf8").trim(), manifest.version);
  for (const [file, sha] of Object.entries(manifest.files)) assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(GCDS_DIR, file))).digest("hex"), sha, file);
});

// ---------- real tools: only where they are installed ----------

const chrome = findChrome();
const ff = findFfmpeg();
const cargo = findCargo();

test("real Chrome: a page that does not load is seen as such", { skip: !chrome && "no headless Chrome here" }, async () => {
  const dir = tmp("noload");
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>x</title></head><body><main><h1>x</h1></main><script type="module" src="./dist/main.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, "dist", "main.js"), 'throw new Error("the bundle breaks");');
  const fixture = { ...fx("build"), limits: { ...fx("build").limits, seconds_page_ready: 2 } };
  const page = await checkPage(dir, fixture, { chrome });
  assert.ok(!page.ready);
  assert.match(page.exceptions.join(" "), /the bundle breaks/);
  const r = scoreBuild({ parsed: { missing: [], unknown: [], formatFollowed: true }, html: [], tsc: { ok: true }, bundle: { ok: true }, cargo: { ok: true }, wasm: { ok: false, errors: "x" }, sizes: {}, page }, fx("build"));
  assert.equal(pointsOf(r, "page_loads"), 0);
});

test("real Chrome and ffmpeg: a video that does not render is seen as such", { skip: (!chrome || !ff) && "no headless Chrome or ffmpeg here" }, async () => {
  const page = fs.readFileSync(path.join(GOOD_VIDEO, "video.html"), "utf8").replace("window.seek = function (t) {", "window.seek = function (t) { if (t > 0) throw new Error(\"seek breaks\");");
  const { checks, r } = await video(videoAnswer({ "video.html": page }), renderVideo);
  assert.match(checks.render.loadError, /seek breaks/);
  assert.equal(pointsOf(r, "renders"), 0);
  assert.equal(pointsOf(r, "no_errors"), 0);
});

test("real Chrome and ffmpeg: a body line over the cards, a bar through a title and a font that did not load are seen in the frame", { skip: (!chrome || !ff) && "no headless Chrome or ffmpeg here" }, async () => {
  const storyboard = { title: "Layout", scenes: [
    { id: "broken", duration_seconds: 2, on_screen_text: ["Built for broken-down tasks", "Concise writing, code review"], visual: "cards" },
    { id: "clean", duration_seconds: 2, on_screen_text: ["GC Free Router", "Runs on your machine"], visual: "glow" },
  ] };
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>x</title><link rel="stylesheet" href="gcds/fonts.css"><style>
  html, body { margin: 0; width: 1280px; height: 720px; overflow: hidden; background: #f5f3ee; color: #1b1c2e; font-family: "Saira", sans-serif; }
  section { position: absolute; inset: 0; display: none; } section.on { display: block; }
  .t { position: absolute; left: 90px; font-size: 40px; }
  .serif { font-family: Georgia, serif; }
  .card { position: absolute; top: 300px; width: 250px; height: 150px; background: #fff; border: 2px solid #1b1c2e; border-radius: 14px; }
  .card h3 { margin: 18px; font-size: 32px; }
  .tick { position: absolute; left: 18px; top: 34px; width: 200px; height: 6px; background: #d7b35d; }
  .glow { position: absolute; left: 340px; top: 60px; width: 600px; height: 600px; border-radius: 50%; background: #e9e4d8; }
  .clean .t { font-family: "Space Grotesk", sans-serif; }
</style></head><body>
<section data-scene="broken"><div class="t serif" style="top:170px">Built for broken-down tasks</div><div class="t" style="top:275px">Concise writing, code review</div>
<div class="card" style="left:90px"><h3>Reason</h3><div class="tick"></div></div><div class="card" style="left:370px"><h3>Write</h3></div></section>
<section data-scene="clean" class="clean"><div class="glow"></div><div class="t" style="top:300px">GC Free Router</div><div class="t" style="top:380px">Runs on your machine</div></section>
<script>
  window.seek = function (t) { document.querySelectorAll("section").forEach((el, i) => el.classList.toggle("on", t >= i * 2 && t < i * 2 + 2)); };
  window.seek(0);
</script></body></html>`;
  // the inline style attributes only place the lines; the page's own CSP allows them
  const { checks, r } = await video(videoAnswer({ "storyboard.json": JSON.stringify(storyboard), "video.html": page }), renderVideo);
  assert.ok(checks.render.mp4, checks.render.encodeError || checks.render.loadError);
  const layout = itemOf(r, "text_layout");
  assert.equal(layout.points, 5, JSON.stringify(layout));
  assert.equal(layout.failing.length, 1);
  assert.match(layout.failing[0], /^broken: at 1\.00 s: /);
  // drawn over the line or crossing it, depending on where the hit test meets it
  assert.match(layout.failing[0], /div\.card \([^)]*\) (crosses|is drawn over) text "Concise writing, code review"/);
  assert.match(layout.failing[0], /div\.tick \([^)]*\) (crosses|is drawn over) text "Reason"/);
  assert.doesNotMatch(layout.failing[0], /glow|GC Free Router/);
  const fonts = itemOf(r, "fonts_loaded");
  assert.deepEqual(fonts.failing, ['broken: at 1.00 s: "Built for broken-down tasks" asks for Georgia, which did not load, so another font was drawn']);
  const clean = checks.render.mids.find((m) => m.scene === "clean");
  assert.ok(clean.faces.some((f) => f.family === "Space Grotesk" && f.status === "loaded"), JSON.stringify(clean.faces));
});

test("real cargo: a Rust module that does not compile, and one that does and gives the right values", { skip: !cargo && "no Rust toolchain here" }, async () => {
  const mocks = mockBuildTools().tools;
  const only = { tsc: mocks.tsc, bundle: mocks.bundle, page: mocks.page };
  const bad = await checkBuild(buildAnswer({ "rust/src/lib.rs": "#[no_mangle]\npub extern \"C\" fn contrast_milli(fg: u32, bg: u32) -> u32 { fg + undefined_name }\n" }), fx("build"), { workDir: tmp("rust-bad"), tools: only });
  assert.equal(bad.cargo.ok, false);
  assert.match(bad.cargo.errors, /undefined_name|E0425/);
  assert.equal(pointsOf(scoreBuild(bad, fx("build")), "rust_compiles"), 0);
  const good = await checkBuild(buildAnswer(), fx("build"), { workDir: tmp("rust-good"), tools: only });
  assert.equal(good.cargo.ok, true, good.cargo.errors);
  assert.deepEqual(good.wasm.values, fx("build").rust_samples.map((s) => s.milli));
});

// The whole real pipeline installs the prepared project from npm and renders a 25-second video: by hand only.
test("real, by hand (GC_MODEL_TEST_REAL=1): the known-good build and video score 100 with every real tool", { skip: process.env.GC_MODEL_TEST_REAL !== "1" && "set GC_MODEL_TEST_REAL=1 to run" }, async () => {
  const { ensureToolchain } = await import("../src/model-test/build.mjs");
  const runDir = tmp("real");
  const toolchain = await ensureToolchain(runDir, fx("build"));
  assert.ok(!toolchain.failed, toolchain.failed);
  const b = scoreBuild(await checkBuild(buildAnswer(), fx("build"), { workDir: path.join(runDir, "build"), toolchain }), fx("build"));
  assert.equal(b.score, 100, JSON.stringify(b.items.filter((i) => i.points < i.max)));
  const v = await video(videoAnswer(), renderVideo);
  assert.equal(v.r.score, 100, JSON.stringify(v.r.items.filter((i) => i.points < i.max)));
  assert.equal(videoSourceText(fx("video")).includes("37"), true);
});
