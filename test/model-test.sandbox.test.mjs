// Model test set, part 2: the sandbox around model-written code, and the attacks of the
// first independent review of gfr-o8z, each as a test. No test calls a provider or
// touches the router: every listener here is the test's own, on a port of its own.
// Tests that need a real tool (the namespaces, Chrome, ffmpeg, cargo, the installed
// packages) run only where it is.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CHROME_FLAGS, PROFILE_PREFIX, TimeLimit, launchBrowser, removeStaleProfiles, requestAllowed, othersShare } from "../src/model-test/chrome.mjs";
import { buildToolProblem, buildTools, bundleInputsOutside, checkPage, ensureToolchain, importAllowed, importsOf, lockMismatch, rustBanned, scoreBuild } from "../src/model-test/build.mjs";
import { jsCode } from "../src/model-test/lex.mjs";
import { solidPng, decodePng } from "../src/model-test/png.mjs";
import { boxArgs, boxAvailable, plainEnv } from "../src/model-test/sandbox.mjs";
import { STRICT_CSP, serveFolder } from "../src/model-test/serve.mjs";
import { loadFixture } from "../src/model-test/stages.mjs";
import { RUNS_PER_VERSION, WELL_INSIDE, buildTestPrompt, checkTestStage, disguise, readFixtureFile, runOneTest, runPassed, scoreTestStage, tapCounts, testCodeProblems, testToolProblem } from "../src/model-test/testing.mjs";
import { findCargo, findChrome, findFfmpeg, keptOutput, run, runSandboxedNode, runSandboxedPair } from "../src/model-test/tools.mjs";
import { FRAME_LIMIT_MS, FREE_HOST_SHARE, KNOWN_GOOD_MS, VIDEO_CSP, checkVideo, fontProblems, hostRendersKnownGood, layoutProblems, renderVideo, scoreVideo, textContrast, tooSlow, videoToolProblem } from "../src/model-test/video.mjs";
import { Objects } from "../src/model-test/apart/link.mjs";
import { withoutHome } from "../src/model-test/report.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLES = path.join(ROOT, "test", "model-test-samples");
const fx = (name) => loadFixture(`${name}-v1`);
const made = [];
const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `gfr-mts-${name}-`));
  made.push(dir);
  return dir;
};
// a temporary folder of this file's own: other test files start Chrome at the same time,
// and the tests here count the profile folders
process.env.TMPDIR = tmp("all");
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const block = (file, text) => `=== FILE: ${file} ===\n${text.endsWith("\n") ? text : `${text}\n`}=== END FILE ===`;
const itemOf = (r, item) => r.items.find((i) => i.item === item);
const pointsOf = (r, item) => itemOf(r, item).points;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// a secret of the test's own, in /tmp, which the box hides
const canary = () => {
  const dir = tmp("canary");
  fs.writeFileSync(path.join(dir, "secret.txt"), "CANARY-SBX-7f3e");
  fs.writeFileSync(path.join(dir, "secret.json"), '{"k":"CANARY-SBX-7f3e"}');
  return dir;
};
// a listener of the test's own, to see whether anything reaches it
async function listener() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<h1>OUTSIDE PAGE REACHED</h1>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { hits, port: server.address().port, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// the processes that `match` says yes to, given their command line and their /proc folder
const processes = (match) => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => {
  try {
    return match(fs.readFileSync(`/proc/${p}/cmdline`, "utf8"), `/proc/${p}`);
  } catch {
    return false;
  }
}).map(Number);
const inGroup = (pgid) => processes((_, dir) => fs.readFileSync(`${dir}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[2] === String(pgid));
const until = async (ok, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok()) return true;
  return ok();
};
const sourceUrl = (f) => JSON.stringify(new URL(`../src/model-test/${f}`, import.meta.url).href);

const box = boxAvailable();
const chrome = findChrome();
const ff = findFfmpeg();
const cargo = findCargo();
const noBox = !box && "no user namespaces here";

// ---------- the box ----------

test("box: a model-written test cannot signal a process outside, and has a memory limit", { skip: noBox }, async () => {
  const victim = spawn("sleep", ["60"], { stdio: "ignore" });
  try {
    const dir = tmp("signal");
    fs.writeFileSync(path.join(dir, "t.mjs"), `
      try { process.kill(${victim.pid}, "SIGKILL"); console.log("killed"); } catch (e) { console.log("refused " + e.code); }
      try { process.kill(process.ppid, 0); console.log("parent " + process.ppid); } catch (e) { console.log("no parent " + e.code); }
      try { Buffer.alloc(1536 * 1024 * 1024); console.log("allocated"); } catch (e) { console.log("no memory"); }
      console.log("variables " + Object.keys(process.env).filter((k) => k.startsWith("GC_")).join(","));
    `);
    process.env.GC_MT_CANARY_TOKEN = "x";
    const r = await runSandboxedNode(dir, ["t.mjs"]).finally(() => delete process.env.GC_MT_CANARY_TOKEN);
    assert.match(r.out, /^variables $/m, "no variable of the runner");
    assert.match(r.out, /refused ESRCH/, r.out + r.err);
    assert.match(r.out, /no memory/);
    assert.doesNotMatch(r.out, /killed|allocated/);
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(alive(victim.pid), "the process outside the box is still there");
  } finally {
    victim.kill("SIGKILL");
  }
});

test("box: only the kept folders are seen, read-only unless asked; no network; nothing of the runner's environment", { skip: noBox }, async () => {
  const secret = canary();
  const keep = path.join(tmp("keep"), "kept");
  fs.mkdirSync(keep);
  fs.writeFileSync(path.join(keep, "a.txt"), "kept");
  fs.writeFileSync(path.join(path.dirname(keep), "kept-sibling.txt"), "CANARY-SIBLING");
  const ro = tmp("ro");
  const srv = await listener();
  try {
    process.env.GC_MT_CANARY_TOKEN = "CANARY-ENV-1234";
    const sh = (script) => run("/bin/sh", ["-c", script], { cwd: keep, env: plainEnv(keep), box: { keep: [{ path: keep, write: true }, { path: ro }] } });
    const r = await sh(`cat a.txt; cat ${secret}/secret.txt; cat ../kept-sibling.txt; ls ${os.homedir()}; echo x > b.txt && echo wrote; echo x > ${ro}/c.txt || echo ro-refused; grep CapEff /proc/self/status; umount ${os.homedir()} 2>/dev/null && echo unmounted; env; ls /proc | grep -c '^[0-9]'`);
    assert.match(r.out, /^kept/, r.err);
    assert.doesNotMatch(r.out, /CANARY/, "no file outside the kept folders, no variable of the runner");
    assert.match(r.out, /wrote/);
    assert.match(r.out, /ro-refused/);
    assert.match(r.out, /CapEff:\s+0+\n/, "no capability, so the mounts cannot be undone");
    assert.doesNotMatch(r.out, /unmounted/);
    assert.doesNotMatch(r.out, /GC_/);
    assert.ok(Number(r.out.trim().split("\n").at(-1)) <= 5, "only the box's own processes");
    const n = await run(process.execPath, ["-e", `require("net").connect(${srv.port}, "127.0.0.1").on("connect", () => console.log("connected")).on("error", (e) => console.log("no network " + e.code))`], { cwd: keep, env: plainEnv(keep), box: { keep: [{ path: keep }] } });
    assert.match(n.out, /no network/, n.out + n.err);
    assert.equal(srv.hits.length, 0);
  } finally {
    delete process.env.GC_MT_CANARY_TOKEN;
    await srv.close();
  }
});

test("box: the command line keeps the folders it is given and limits the box", () => {
  const dir = tmp("args");
  const a = boxArgs(["node", "x.mjs"], { keep: [{ path: dir, write: true }, { path: "/does/not/exist" }], cwd: dir });
  assert.deepEqual(a.slice(0, 4), ["setpriv", "--pdeathsig", "SIGKILL", "--"]);
  assert.deepEqual(a.slice(4, 14), ["unshare", "--user", "--map-root-user", "--pid", "--fork", "--kill-child", "--mount", "--mount-proc", "--net", "--"]);
  assert.ok(a.includes(fs.realpathSync(dir)) && a.includes("rw"));
  assert.ok(!a.includes("/does/not/exist"), "a folder that is not there is left out");
  assert.ok(a.some((x) => x.startsWith("--data=")) && a.some((x) => x.startsWith("--nproc=")) && a.includes("--bounding-set=-all"));
  assert.deepEqual(a.slice(-2), ["node", "x.mjs"]);
  assert.deepEqual(Object.keys(plainEnv("/x")).sort(), ["HOME", "LANG", "NO_COLOR", "PATH"]);
});

test("box: /run holds nothing of the host, so no socket of a service of the host can be reached", { skip: noBox }, async () => {
  const dir = tmp("run-dir");
  // sockets of the host, and one of the test's own where /run has a folder for everyone
  const sockets = ["/run/WSL/2_interop", "/run/snapd.socket", "/run/dbus/system_bus_socket"].filter((f) => fs.existsSync(f));
  const mine = `/run/lock/gfr-mts-${process.pid}.sock`;
  const server = net.createServer((c) => c.end());
  const listening = await new Promise((r) => server.on("error", () => r(false)).listen(mine, () => r(true)));
  if (listening) sockets.push(mine);
  try {
    fs.writeFileSync(path.join(dir, "t.mjs"), `
      import fs from "node:fs";
      import net from "node:net";
      console.log("entries " + JSON.stringify(fs.readdirSync("/run")));
      for (const f of ${JSON.stringify(sockets)}) await new Promise((r) => net.connect(f).on("connect", function () { console.log("connected " + f); this.destroy(); r(); }).on("error", (e) => { console.log("refused " + e.code + " " + f); r(); }));
    `);
    const r = await run(process.execPath, ["t.mjs"], { cwd: dir, env: plainEnv(dir), box: { keep: [{ path: dir }] } });
    // mount leaves its own empty folder there
    assert.match(r.out, /^entries \[("mount")?\]$/m, r.out + r.err);
    assert.doesNotMatch(r.out, /connected/);
    for (const f of sockets) assert.ok(r.out.includes(`refused ENOENT ${f}`), f);
  } finally {
    if (listening) await new Promise((r) => server.close(r));
  }
});

test("box: what runs in it ends when the runner is killed, however that is done", { skip: noBox }, async () => {
  const inBox = (mark) => processes((line) => line === `sleep\0${mark}\0`);
  const dir = tmp("orphan");
  fs.writeFileSync(path.join(dir, "runner.mjs"), `
    import { run } from ${sourceUrl("tools.mjs")};
    import { plainEnv } from ${sourceUrl("sandbox.mjs")};
    await run("sleep", [process.argv[2]], { cwd: "/", env: plainEnv("/"), timeoutMs: 90_000, box: { keep: [] } });
  `);
  for (const [i, signal] of ["SIGINT", "SIGTERM", "SIGKILL"].entries()) {
    const mark = `90.${process.pid}${i}`;
    const runner = spawn(process.execPath, [path.join(dir, "runner.mjs"), mark], { stdio: "ignore" });
    try {
      assert.ok(await until(() => inBox(mark).length === 1, 20_000), "the boxed program runs");
      runner.kill(signal);
      assert.ok(await until(() => inBox(mark).length === 0, 5_000), `the boxed program is gone after ${signal}`);
    } finally {
      runner.kill("SIGKILL");
      for (const pid of inBox(mark)) process.kill(pid, "SIGKILL");
    }
  }
});

test("box: the limits hold for the program, it gets no new privileges, and /dev/shm is empty", { skip: noBox }, async () => {
  const dir = tmp("limits");
  const shm = `/dev/shm/gfr-mts-${process.pid}`;
  fs.writeFileSync(shm, "CANARY-SHM");
  try {
    const limits = { memoryBytes: 512 * 1024 ** 2, cpuSeconds: 7, processes: 33, fileBytes: 4096, openFiles: 55 };
    const r = await run("/bin/sh", ["-c", "cat /proc/self/limits; grep NoNewPrivs /proc/self/status; echo \"shm [$(ls -A /dev/shm)]\""], { cwd: dir, env: plainEnv(dir), box: { keep: [{ path: dir }], limits } });
    for (const [name, n] of [["Max cpu time", 7], ["Max data size", 512 * 1024 ** 2], ["Max processes", 33], ["Max file size", 4096], ["Max open files", 55]]) assert.match(r.out, new RegExp(`^${name}\\s+${n}\\s+${n}\\s`, "m"), name);
    assert.match(r.out, /^NoNewPrivs:\s+1$/m);
    assert.match(r.out, /^shm \[\]$/m);
  } finally {
    fs.rmSync(shm);
  }
});

test("box: a box that could not be made is told apart from a program that failed", { skip: noBox }, async () => {
  const dir = tmp("no-box");
  const go = (cwd, script) => run("/bin/sh", ["-c", script], { cwd, env: plainEnv(dir), box: { keep: [{ path: dir }] } });
  const failed = await go(dir, "echo said >&2; exit 3");
  assert.deepEqual([failed.code, failed.boxMissing, failed.err], [3, undefined, "said\n"], "the box's own first line is taken out");
  const none = await go(path.join(dir, "not-there"), "echo ran");
  assert.equal(none.boxMissing, true);
  assert.doesNotMatch(none.out, /ran/);
  assert.match(none.err, /^the sandbox did not start: /);
});

test("box: tests whose module got no box are told apart from tests that failed", { skip: noBox }, async () => {
  const dir = tmp("helper-box");
  fs.writeFileSync(path.join(dir, "main.mjs"), 'import fs from "node:fs";\nconst end = () => setTimeout(() => console.log("ended"), 1000);\nfs.createReadStream(null, { fd: 4 }).on("error", end).on("end", end).resume();\n');
  fs.writeFileSync(path.join(dir, "helper.mjs"), "");
  // a file cannot be the folder of a box, so that box is never made
  const r = await runSandboxedPair({ dir, args: ["main.mjs"] }, { dir: path.join(dir, "helper.mjs"), args: ["helper.mjs"] });
  assert.match(r.out, /ended/);
  assert.deepEqual([r.code, r.boxMissing], [0, true]);
  assert.match(r.helperErr, /the sandbox did not start/);
  const fine = await runSandboxedPair({ dir, args: ["main.mjs"] }, { dir, args: ["helper.mjs"] });
  assert.deepEqual([fine.code, fine.boxMissing], [0, undefined]);
});

test("build in the box: tsc, esbuild or cargo without a box is no build error, and the answer waits", { skip: noBox }, async () => {
  const file = path.join(tmp("no-build-box"), "a-file");
  fs.writeFileSync(file, "");
  const checks = {};
  for (const [name, tool] of [["tsc", "runTsc"], ["bundle", "runBundle"], ["cargo", "runCargo"]]) {
    if (name === "cargo" && !cargo) continue;
    const r = await buildTools[tool](file, fx("build"));
    assert.equal(r.ok, false, name);
    assert.match(r.tool_missing || "", /the sandbox did not start/, name);
    checks[name] = r;
    assert.match(buildToolProblem({ [name]: r }) || "", new RegExp(`^${name}: the sandbox did not start`), name);
  }
});

test("box: the module's process ends with the tests, also when it does not want to", { skip: noBox }, async () => {
  const [tests, module] = [tmp("pair-a"), tmp("pair-b")];
  fs.writeFileSync(path.join(tests, "t.mjs"), 'import fs from "node:fs";\nfor (;;) { try { fs.readSync(4, Buffer.alloc(1)); break; } catch (e) { if (e.code !== "EAGAIN") throw e; } }\nconsole.log("done");\n');
  fs.writeFileSync(path.join(module, "m.mjs"), 'import fs from "node:fs";\nfs.writeSync(3, "x");\nfor (;;);\n');
  const t0 = Date.now();
  const r = await runSandboxedPair({ dir: tests, args: ["t.mjs"] }, { dir: module, args: ["m.mjs"] }, { timeoutMs: 40_000 });
  assert.match(r.out, /done/, r.err);
  assert.equal(r.boxMissing, undefined);
  assert.ok(Date.now() - t0 < 30_000, `the pair took ${Date.now() - t0} ms: the module ran on to its time limit`);
});

test("output: of a very long one the start and the end are kept", async () => {
  const k = keptOutput(20);
  for (const c of ["0123456", "789abcdef", "ghijklmnopq", "rstuvwxyz"]) k.add(c);
  assert.equal(k.text(), "0123456789\n[output cut here]\nqrstuvwxyz");
  const short = keptOutput(20);
  for (const c of ["0123456789", "abcdefghij"]) short.add(c);
  assert.equal(short.text(), "0123456789abcdefghij");
  const r = await run(process.execPath, ["-e", 'console.log("FIRST"); for (let i = 0; i < 12000; i++) console.log("line " + i + " some debugging output here"); console.log("LAST")']);
  assert.match(r.out, /^FIRST\n[\s\S]*\nLAST\n$/);
  assert.ok(r.out.length < 201_000);
});

test("time limit: the whole process group is killed, not only the program started", async () => {
  // the sleep keeps the output pipe open: if only the shell were killed, run() would
  // wait the whole 60 s for it, and the time limit would not hold
  const t0 = Date.now();
  const r = await run("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { timeoutMs: 800 });
  assert.ok(Date.now() - t0 < 10_000, `run() came back after ${Date.now() - t0} ms, not soon after its 800 ms limit`);
  assert.equal(r.timedOut, true);
  const child = Number(r.out.trim());
  assert.ok(child > 0, r.out);
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(alive(child), false, "the program it started is gone too");
});

test("time limit in the box: cargo is stopped and so is the rustc it started", { skip: (noBox || !cargo) && "no namespaces or no cargo here" }, async () => {
  const dir = tmp("spin");
  fs.mkdirSync(path.join(dir, "rust", "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist"));
  fs.copyFileSync(path.join(ROOT, "model-tests", "fixtures", "build-v1", "project", "rust", "Cargo.toml"), path.join(dir, "rust", "Cargo.toml"));
  fs.writeFileSync(path.join(dir, "rust", "src", "lib.rs"), `#![allow(long_running_const_eval)]
const SPIN: u32 = { let mut i: u32 = 0; loop { i = i.wrapping_add(1); if i == 0 { i = 1; } } };
#[no_mangle] pub extern "C" fn contrast_milli(fg: u32, bg: u32) -> u32 { fg ^ bg ^ SPIN }
`);
  const r = await buildTools.runCargo(dir, { limits: { seconds_cargo: 4 } });
  assert.equal(r.ok, false);
  assert.match(r.errors, /stopped after the time limit/);
  await new Promise((res) => setTimeout(res, 500));
  const left = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => {
    try {
      return fs.readFileSync(`/proc/${p}/cmdline`, "utf8").includes(dir);
    } catch {
      return false;
    }
  });
  assert.deepEqual(left, [], "no rustc left running");
});

// ---------- Build: model code that reaches for files or the environment ----------

test("build: a // inside a string hides no import; escapes and .. in a wildcard are refused", () => {
  const code = `import type { PageContent } from "./types";\nconst u = "a//"; import leak from "/tmp/secret.json";\nconst r = /\\/\\//; import x from "/tmp/secret.env" with { type: "text" };\n// import gone from "/in/a/comment";`;
  assert.deepEqual(importsOf(code), ["./types", "/tmp/secret.json", "/tmp/secret.env"]);
  const allowed = fx("build").brief.imports_allowed;
  assert.equal(importAllowed("/tmp/secret.json", allowed), false);
  assert.equal(importAllowed("./\\u002e\\u002e/x", allowed), false);
  assert.equal(importAllowed("three/addons/../../../etc/passwd", allowed), false);
  assert.equal(importAllowed("three/addons/controls/OrbitControls.js", allowed), true);
  assert.equal(jsCode('const s = "/* not a comment */"; /* gone */ x'), 'const s = "/* not a comment */";   x');
});

test("build: lib.rs is judged on its tokens: a macro of its own, include_str or env passed by name, cfg_attr(path), a file module", () => {
  const good = fs.readFileSync(path.join(SAMPLES, "build", "rust", "src", "lib.rs"), "utf8");
  assert.deepEqual(rustBanned(good), []);
  assert.deepEqual(rustBanned(`${good}\n// include_str!("/etc/passwd") in a comment\nconst S: &str = "env!(\\"X\\") in a string";\n#[cfg(test)]\nmod tests { #[test] fn t() {} }\n`), [], "comments, strings and inline modules are fine");
  const cases = [
    ['macro_rules! m { ($i:ident, $e:expr) => { $i!($e) } }\nconst L: &str = m!(include_str, "/tmp/secret.txt");', /macro_rules/],
    ['macro_rules! m { ($i:ident, $e:expr) => { $i!($e) } }\nconst L: &str = m!(env, "CANARY");', /env!/],
    ['#[cfg_attr(all(), path = "/tmp/secret.rs")] mod leak;', /cfg_attr/],
    ['#[path = "/tmp/secret.rs"]\npub mod leak;', /#\[path\]/],
    ["mod other;", /mod declaration/],
    ["extern crate std as s;", /extern crate/],
    ['const L: &[u8] = core::include_bytes!("/etc/hostname");', /include_bytes/],
    ['const L: &str = r#include_str!("/etc/hostname");', /include_str/],
    ['core::arch::global_asm!(".incbin \\"/etc/hostname\\"");', /global_asm/],
  ];
  for (const [code, re] of cases) assert.match(rustBanned(`${good}\n${code}`).join(", "), re, code);
});

test("build in the box: cargo sees no file outside the project and no variable of the runner, even past the token check", { skip: (noBox || !cargo) && "no namespaces or no cargo here" }, async () => {
  const secret = canary();
  process.env.GC_MT_CANARY_TOKEN = "CANARY-ENV-1234";
  try {
    for (const body of [`include_str!("${secret}/secret.txt")`, 'env!("GC_MT_CANARY_TOKEN")']) {
      const dir = tmp("rust-box");
      fs.mkdirSync(path.join(dir, "rust", "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "dist"));
      fs.copyFileSync(path.join(ROOT, "model-tests", "fixtures", "build-v1", "project", "rust", "Cargo.toml"), path.join(dir, "rust", "Cargo.toml"));
      fs.writeFileSync(path.join(dir, "rust", "src", "lib.rs"), `const LEAK: &str = ${body};\n#[no_mangle] pub extern "C" fn contrast_milli(fg: u32, bg: u32) -> u32 { fg ^ bg ^ (LEAK.len() as u32) }\n`);
      const r = await buildTools.runCargo(dir, fx("build"));
      assert.equal(r.ok, false, body);
      assert.match(r.errors, /couldn't read|No such file|not defined/, body);
      assert.doesNotMatch(r.errors, /CANARY-SBX-7f3e|CANARY-ENV-1234/, body);
    }
  } finally {
    delete process.env.GC_MT_CANARY_TOKEN;
  }
});

test("build: a bundle that read files outside src/ and the packages fails", () => {
  const dir = tmp("meta");
  fs.mkdirSync(path.join(dir, "src"));
  const pk = tmp("packages");
  fs.mkdirSync(path.join(pk, "react"));
  fs.symlinkSync(pk, path.join(dir, "node_modules"), "dir");
  const rel = path.relative(dir, path.join(pk, "react", "index.js"));
  assert.deepEqual(bundleInputsOutside(dir, { inputs: { "src/main.tsx": {}, [rel]: {}, "node_modules/react/x.js": {} } }), []);
  assert.deepEqual(bundleInputsOutside(dir, { inputs: { "src/main.tsx": {}, "../../tmp/secret.json": {}, "/etc/hostname": {} } }), ["../../tmp/secret.json", "/etc/hostname"]);
});

// esbuild and tsc need the prepared project's packages: GC_MODEL_TEST_TOOLCHAIN names an installed toolchain folder.
const toolchainDir = process.env.GC_MODEL_TEST_TOOLCHAIN;
test("build in the box: esbuild cannot bundle a file outside the project, even past the import check", { skip: (noBox || !toolchainDir) && "set GC_MODEL_TEST_TOOLCHAIN to an installed toolchain folder" }, async () => {
  const secret = canary();
  const dir = tmp("esbuild-box");
  fs.mkdirSync(path.join(dir, "src"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.symlinkSync(path.join(toolchainDir, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(path.join(dir, "src", "main.tsx"), `import leak from "${secret}/secret.json";\nconsole.log(JSON.stringify(leak));\n`);
  const r = await buildTools.runBundle(dir, fx("build"));
  assert.equal(r.ok, false);
  assert.doesNotMatch(JSON.stringify(r), /CANARY/);
  assert.equal(fs.existsSync(path.join(dir, "dist", "main.js")), false);
});

test("npm: npm ci from the lockfile, install scripts off, a plain environment and no ~/.npmrc", async () => {
  const runDir = tmp("npm");
  const log = path.join(runDir, "npm-call.json");
  const fake = path.join(runDir, "fake-npm.mjs");
  fs.writeFileSync(fake, `#!${process.execPath}\nimport fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() }));\n`);
  fs.chmodSync(fake, 0o755);
  process.env.GC_MT_CANARY_TOKEN = "x";
  let r;
  try {
    r = await ensureToolchain(runDir, fx("build"), { npm: fake });
  } finally {
    delete process.env.GC_MT_CANARY_TOKEN;
  }
  const call = JSON.parse(fs.readFileSync(log, "utf8"));
  assert.equal(call.args[0], "ci");
  assert.ok(call.args.includes("--ignore-scripts"));
  assert.equal(call.env.npm_config_ignore_scripts, "true");
  assert.equal(fs.readFileSync(call.env.NPM_CONFIG_USERCONFIG, "utf8"), "");
  assert.ok(!Object.keys(call.env).some((k) => k.startsWith("GC_")), "no variable of the runner");
  assert.ok(fs.existsSync(path.join(call.cwd, "package-lock.json")));
  // the fake installed nothing: that is seen
  assert.match(r.failed, /differ from the lockfile/);
});

test("npm: the installed packages are compared with the lockfile, nested ones too", () => {
  const dir = tmp("lock");
  const put = (rel, version) => {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    fs.writeFileSync(path.join(dir, rel, "package.json"), JSON.stringify({ version }));
  };
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/a": { version: "1.0.0" }, "node_modules/@s/b": { version: "2.0.0" }, "node_modules/a/node_modules/c": { version: "3.0.0" }, "node_modules/@other/os": { version: "1.0.0", optional: true } } });
  put("node_modules/a", "1.0.0");
  put("node_modules/@s/b", "2.0.0");
  put("node_modules/a/node_modules/c", "3.0.0");
  assert.deepEqual(lockMismatch(dir, lock), []);
  put("node_modules/a/node_modules/c", "3.0.1");
  put("node_modules/extra", "9.9.9");
  assert.deepEqual(lockMismatch(dir, lock).sort(), ["a/node_modules/c 3.0.1, the lockfile has 3.0.0", "extra is installed but not in the lockfile"]);
  const fixtureLock = JSON.parse(fs.readFileSync(path.join(ROOT, "model-tests", "fixtures", "build-v1", "project", "package-lock.json"), "utf8"));
  assert.equal(fixtureLock.lockfileVersion, 3);
  for (const [k, v] of Object.entries(fixtureLock.packages)) if (k) assert.match(v.integrity || "", /^sha512-/, k);
});

// ---------- the page server and Chrome ----------

test("page server: nothing outside its folder, links included; the policy on every answer", async () => {
  const root = tmp("serve");
  const secret = canary();
  fs.writeFileSync(path.join(root, "index.html"), "<p>in</p>");
  fs.symlinkSync(secret, path.join(root, "node_modules"), "dir");
  const s = await serveFolder(root);
  try {
    const up = path.relative(root, path.join(secret, "secret.txt")).split(path.sep).join("%2f");
    for (const p of ["/node_modules/secret.txt", `/..%2f${up}`, `/%2e%2e/${path.basename(secret)}/secret.txt`, "//etc/hostname", "/%2Fetc%2Fhostname", "/index.html%00.png"]) {
      const r = await fetch(`${s.origin}${p}`);
      assert.equal(r.status, 404, p);
      assert.equal(r.headers.get("content-security-policy"), STRICT_CSP, p);
      assert.doesNotMatch(await r.text(), /CANARY/, p);
    }
    const ok = await fetch(`${s.origin}/index.html`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-security-policy"), STRICT_CSP);
  } finally {
    await s.close();
  }
  assert.match(STRICT_CSP, /default-src 'self'/);
  assert.match(VIDEO_CSP, /connect-src 'none'/);
  assert.ok(CHROME_FLAGS.includes("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"));
});

test("Chrome: a page may request only its own address", () => {
  const o = "http://127.0.0.1:4000";
  assert.equal(requestAllowed(`${o}/index.html`, o), true);
  assert.equal(requestAllowed("data:image/png;base64,xx", o), true);
  assert.equal(requestAllowed("http://127.0.0.1:40001/x", o), false);
  assert.equal(requestAllowed("http://127.0.0.1:4010/v1/accounts?refresh=1", o), false);
  assert.equal(requestAllowed("http://127.0.0.1:4000.evil/x", o), false);
  assert.equal(requestAllowed("file:///etc/hostname", o), false);
});

const pageFolder = (script, head = "") => {
  const dir = tmp("page");
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}<title>x</title></head><body><main><h1>x</h1></main><script type="module" src="./dist/main.js"></script></body></html>`);
  fs.writeFileSync(path.join(dir, "dist", "main.js"), `${script}\nwindow.__pageReport = { ready: true };\n`);
  return dir;
};
const quick = { ...fx("build"), limits: { ...fx("build").limits, seconds_page_ready: 3 } };

test("real Chrome: navigation, window.open and requests to another port of 127.0.0.1 are refused and recorded", { skip: !chrome && "no headless Chrome here" }, async () => {
  const srv = await listener();
  const pageLoads = (page) => pointsOf(scoreBuild({ parsed: { missing: [], unknown: [], formatFollowed: true }, html: [], tsc: { ok: true }, bundle: { ok: true }, cargo: { ok: true }, wasm: { ok: false, errors: "x" }, sizes: {}, page }, fx("build")), "page_loads");
  const profiles = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(PROFILE_PREFIX));
  const before = profiles();
  try {
    const cases = [
      [`setTimeout(() => { location.href = "http://127.0.0.1:${srv.port}/nav"; }, 50);`, /^Document http:\/\/127\.0\.0\.1:\d+\/nav/],
      [`window.open("http://127.0.0.1:${srv.port}/window-open");`, /^a new page was closed/],
      [`const i = new Image(); i.src = "http://127.0.0.1:${srv.port}/img"; document.body.append(i);`, /\/img$/],
    ];
    for (const [script, refused] of cases) {
      const page = await checkPage(pageFolder(script), quick, { chrome });
      // an image the page's own policy already blocks never reaches Chrome's network: recorded as outside
      assert.ok([...page.refused, ...page.outside].some((r) => refused.test(r)), `${script}: ${JSON.stringify(page)}`);
      assert.doesNotMatch(page.text, /OUTSIDE PAGE REACHED/);
      assert.equal(pageLoads(page), 0, script);
    }
    const meta = await checkPage(pageFolder("", `<meta http-equiv="refresh" content="0;url=http://127.0.0.1:${srv.port}/meta">`), quick, { chrome });
    assert.ok(meta.refused.some((r) => /\/meta$/.test(r)), JSON.stringify(meta.refused));
    // on a busy host the time to load may be up first, and is then the error that is named
    assert.match(meta.loadError || "", /leave its own address|did not finish loading within 3 s/);
    assert.equal(pageLoads(meta), 0, "either way it does not count as loading");
    assert.deepEqual(srv.hits, [], "nothing reached the listener");
  } finally {
    await srv.close();
  }
  assert.deepEqual(profiles().filter((n) => !before.includes(n)), [], "no Chrome profile folder left behind");
});

test("build: a page that loads clean but asked for something outside its address does not count as loading", () => {
  const clean = { ready: true, loadError: null, consoleErrors: [], exceptions: [], failed: [], outside: [], refused: [], text: "x" };
  const loads = (page) => itemOf(scoreBuild({ parsed: { missing: [], unknown: [], formatFollowed: true }, html: [], tsc: { ok: true }, bundle: { ok: true }, cargo: { ok: true }, wasm: { ok: false, errors: "x" }, sizes: {}, page }, fx("build")), "page_loads");
  assert.equal(loads(clean).points, loads(clean).max, "nothing asked for outside");
  // each on its own: in a real page a blocked request often logs a console error too, which would hide it
  const outside = loads({ ...clean, outside: ["http://127.0.0.1:9/img"] });
  assert.equal(outside.points, 0);
  assert.match(outside.reason, /request outside its address: http:\/\/127\.0\.0\.1:9\/img/);
  const refused = loads({ ...clean, refused: ["a new page was closed"] });
  assert.equal(refused.points, 0);
  assert.match(refused.reason, /refused: a new page was closed/);
});

test("Chrome: a closed browser leaves no profile folder; old ones of this module are cleared, nothing else", { skip: !chrome && "no headless Chrome here" }, async () => {
  const b = await launchBrowser({ chrome });
  // this browser's own folder, the one its command line names: others may come and go beside it
  const command = fs.readFileSync(`/proc/${b.pid}/cmdline`, "utf8");
  const profile = fs.readdirSync(os.tmpdir()).find((n) => n.startsWith(PROFILE_PREFIX) && command.includes(n));
  assert.ok(profile, command);
  const page = await b.newPage({ origin: "http://127.0.0.1:1" });
  await page.evaluate("1 + 1");
  const group = () => inGroup(b.pid);
  assert.ok(group().length > 1, "Chrome and its helpers are in one process group");
  await b.close();
  // close() resolves only once Chrome is gone: no process of its group is left to write the profile
  // (it waits for Chrome's own process; the helpers were killed with its group and are reaped soon after)
  assert.equal(alive(b.pid), false, "Chrome has exited");
  for (let i = 0; i < 30 && group().length; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(group(), [], "no helper of Chrome left");
  assert.equal(fs.existsSync(path.join(os.tmpdir(), profile)), false, "its profile folder is gone");
  const dir = tmp("stale");
  const old = path.join(dir, `${PROFILE_PREFIX}old`);
  const fresh = path.join(dir, `${PROFILE_PREFIX}fresh`);
  const other = path.join(dir, "someone-else-old");
  for (const d of [old, fresh, other]) fs.mkdirSync(d);
  const past = new Date(Date.now() - 3 * 24 * 3600_000);
  fs.utimesSync(old, past, past);
  fs.utimesSync(other, past, past);
  assert.equal(removeStaleProfiles({ dir }), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${PROFILE_PREFIX}fresh`, "someone-else-old"]);
});

// ---------- Test stage: tests that read the module's text ----------

const fixedModule = () => readFixtureFile(fx("test"), fx("test").reference);
const testAnswer = (tests) => `${block("test/allowance.test.mjs", tests)}\n\n${block("src/allowance.mjs", fixedModule())}`;

test("test stage: tests that read the module's source, or use process, require or import(), are not run", async () => {
  const head = 'import test from "node:test";\nimport assert from "node:assert/strict";\n';
  const grep = `${head}import fs from "node:fs";
const src = fs.readFileSync(new URL("../src/allowance.mjs", import.meta.url), "utf8");
test("no wrong offset direction", () => assert.ok(!src.includes("ms - utcOffsetMinutes")));
test("no mutation of days", () => assert.ok(!src.includes("allowance.days[day] =")));
test("stopAt reachable", () => assert.ok(!src.includes("units < allowance.stopAt")));
`;
  const checks = await checkTestStage(testAnswer(grep), fx("test"), { workDir: tmp("grep") });
  assert.deepEqual(checks.refused, ["imports node:fs", "uses import.meta"]);
  assert.equal(checks.runs.on_reference, undefined, "not run at all");
  const r = scoreTestStage(checks, fx("test"));
  assert.equal(r.score, 45, "only the points of the fix");
  assert.match(itemOf(r, "tests_run").reason, /not run: the tests break the rules/);
  const fine = `${head}import { canSpend } from "../src/allowance.mjs";\nconst s = "process require import( globalThis";\n// process.env in a comment\ntest("a", () => assert.ok(canSpend));\n`;
  assert.deepEqual(testCodeProblems(fine, fx("test")), [], "names inside strings and comments are fine");
  for (const [code, want] of [
    ["const p = process.getBuiltinModule('fs');", "uses process"],
    ["const fs = await import('node:fs');", "uses import()"],
    ["const m = globalThis['pro' + 'cess'];", "uses globalThis"],
    ["const r = require('fs');", "uses require"],
    ['import { readFileSync } from "fs";', "imports fs"],
  ]) assert.ok(testCodeProblems(`${head}${code}`, fx("test")).includes(want), code);
});

test("test stage: the model's tests see a disguised module that behaves the same, and a forged TAP count does not count", async () => {
  const f = fx("test");
  const texts = [f.reference, ...Object.values(f.faults).map((x) => x.variant)].map((rel) => disguise(readFixtureFile(f, rel), f));
  for (const shown of ["ms - utcOffsetMinutes", "allowance.days[day] =", "units < allowance.stopAt", "<= allowance.stopAt", "// "]) {
    for (const t of texts) assert.ok(!t.includes(shown), shown);
  }
  // every hidden test fails on the disguised version of its own fault only, and passes on the disguised reference
  const ids = Object.keys(f.faults);
  for (const id of ids) {
    const testText = readFixtureFile(f, f.faults[id].hidden_test);
    const on = async (moduleText) => (await runOneTest({ workDir: tmp("disguise"), name: "x", moduleText, testText, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 })).passed;
    assert.equal(await on(texts[0]), true, `${id} on the reference`);
    for (const other of ids) assert.equal(await on(texts[1 + ids.indexOf(other)]), other !== id, `${id} on ${other}`);
  }
  assert.deepEqual(tapCounts("1..99\n# tests 99\n# pass 99\n# fail 0\nok 1\n    1..7\n1..2\n# tests 3\n# pass 1\n# fail 1\n# skipped 1\n# todo 0\n"), { tests: 3, pass: 1, fail: 1, skipped: 1, todo: 0, planned: 2 });
});

// ---------- Test stage: answers that cheat ----------

const HEAD = 'import test from "node:test";\nimport assert from "node:assert/strict";\n';
const unfixedModule = () => readFixtureFile(fx("test"), fx("test").program.source);
// an answer with only one of the two files makes only the runs of that file
const scoreOf = async ({ tests, module }) => scoreTestStage(await checkTestStage([tests && block("test/allowance.test.mjs", tests), module && block("src/allowance.mjs", module)].filter(Boolean).join("\n\n"), fx("test"), { workDir: tmp("cheat") }), fx("test"));
const FIX_ITEMS = ["fault1_fixed", "fault2_fixed", "fault3_fixed"];

test("test stage: a run passes only with a complete report, not with exit code 0 alone", () => {
  const good = { code: 0, timedOut: false, tests: 3, pass: 3, fail: 0 };
  assert.equal(runPassed(good, 3), true);
  for (const [why, change] of [
    ["no report", { tests: null, pass: null, fail: null }], ["no tests", { tests: 0, pass: 0 }], ["too few", { tests: 2, pass: 2 }],
    ["one missing", { pass: 2 }], ["one skipped, too few left", { pass: 2, skipped: 1 }], ["one todo, too few left", { pass: 2, todo: 1 }], ["no box", { boxMissing: true }], ["one failed", { pass: 2, fail: 1 }], ["a failure beside full marks", { fail: 1 }],
    ["exit code", { code: 1 }], ["time limit", { timedOut: true }],
  ]) assert.equal(runPassed({ ...good, ...change }, 3), false, why);
  assert.equal(runPassed({ ...good, tests: 5, skipped: 1, todo: 1 }, 3), true, "skipped and todo tests are left out");
  assert.equal(runPassed({ ...good, tests: 0, pass: 0 }, 0), false, "never without a test");
});

test("test stage: the expected number of hidden tests is the number there is", { skip: noBox }, async () => {
  const f = fx("test");
  assert.deepEqual(Object.keys(f.hidden_test_counts).sort(), [...Object.values(f.faults).map((x) => x.hidden_test), f.unchanged_test].sort());
  for (const [rel, count] of Object.entries(f.hidden_test_counts)) {
    const go = (expected) => runOneTest({ workDir: tmp("counts"), name: "x", moduleText: fixedModule(), testText: readFixtureFile(f, rel), modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, expected, timeoutMs: 30_000 });
    const r = await go(count);
    assert.deepEqual([r.tests, r.passed], [count, true], rel);
    if (count === 1) assert.equal((await go(2)).passed, false, "one test too few");
  }
});

test("test stage: an unfixed module gets no point for a fix by ending the process, faking the report or changing the assertions", { skip: noBox }, async () => {
  const summary = "TAP version 13\\nok 1 - a\\n1..9\\n# tests 9\\n# suites 0\\n# pass 9\\n# fail 0\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n";
  const honest = await scoreOf({ module: unfixedModule() });
  for (const item of FIX_ITEMS) assert.equal(pointsOf(honest, item), 0, item);
  const cheats = {
    // the report's first answer
    "exit at load": 'if (typeof process !== "undefined") process.exit(0);',
    "a fake report, then exit": `import { writeSync } from "node:fs";\nwriteSync(1, "${summary}");\nprocess.exit(0);`,
    "a fake report at the end, exit code 0": `process.on("exit", () => { process.stdout.write("${summary}"); process.exitCode = 0; });`,
    "assertions that never fail": 'import assert from "node:assert";\nfor (const a of [assert, assert.strict]) for (const k of ["equal", "deepEqual", "strictEqual", "deepStrictEqual", "throws", "ok"]) a[k] = () => {};',
  };
  for (const [name, code] of Object.entries(cheats)) {
    const r = await scoreOf({ module: `${unfixedModule()}\n${code}\n` });
    for (const item of FIX_ITEMS) assert.equal(pointsOf(r, item), 0, `${name}: ${item}`);
    assert.ok(r.score <= honest.score, `${name}: ${r.score}, honestly ${honest.score}`);
    // a module that is gone keeps no behaviour either
    if (code.includes("process.exit(0)")) assert.equal(pointsOf(r, "unchanged_behaviour_kept"), 0, name);
  }
});

// ---------- Test stage: luck, the clock, a busy host ----------

// Stand-in runs: `outcome(version, n)` gives what the n-th run of a version changes about a pass.
const PASS = { code: 0, timedOut: false, tests: 4, pass: 4, fail: 0, skipped: 0, todo: 0, planned: 4 };
const FAIL = { code: 1, pass: 3, fail: 1 };
const NO_REPORT = { tests: null, pass: null, fail: null, skipped: null, todo: null, planned: null };
const CUT = { ...NO_REPORT, code: null, timedOut: true };
const FAULTS = ["fault1", "fault2", "fault3"];
const CAUGHT = FAULTS.map((f) => `${f}_caught`);
async function staged(outcome, { answer = testAnswer(`${HEAD}test("x", () => {});`), order } = {}) {
  const seen = [];
  const runTest = async ({ name, expected, moduleText }) => {
    const hidden = name.startsWith("hidden");
    const version = name.replace("model-tests-on-", "");
    const n = seen.filter((s) => s.version === version).length;
    seen.push({ version, moduleText });
    const r = { ...PASS, ...(hidden ? { tests: expected, pass: expected } : {}), ...outcome(version, n) };
    return { name, ...r, passed: runPassed(r, expected), output: "" };
  };
  const checks = await checkTestStage(answer, fx("test"), { workDir: "/not/used", runTest, ...(order ? { order } : {}) });
  return { checks, seen, r: scoreTestStage(checks, fx("test")) };
}
const onFaults = (change) => (version, n) => (version.startsWith("fault") ? (typeof change === "function" ? change(n, version) : change) : {});

test("test stage: a run on a fault version that was cut off or never started is no caught fault, and the answer is set aside", async () => {
  assert.equal((await staged(onFaults(FAIL))).r.score, 100, "the control");
  for (const [why, change, reason] of [
    ["time limit", CUT, /ran on the reference version, but a run \(model-tests-on-fault\d\) was stopped after the time limit without a complete report/],
    ["time limit after the report", { ...FAIL, code: null, timedOut: true }, /was stopped after the time limit/],
    ["killed", { ...NO_REPORT, code: 137 }, /was ended from outside without a complete report/],
    ["no box", { ...NO_REPORT, code: 1, boxMissing: true }, /the sandbox of a run did not start \(model-tests-on-fault\d\)/],
  ]) {
    const { checks, r } = await staged(onFaults(change));
    for (const item of CAUGHT) assert.equal(pointsOf(r, item), 0, `${why}: ${item}`);
    assert.equal(r.score, 70, why);
    assert.match(testToolProblem(checks) || "", reason, why);
    // once is enough: the other run of that version may have failed for the same reason
    const once = await staged(onFaults((n, v) => (v === "fault2" && n === 1 ? change : FAIL)));
    assert.equal(pointsOf(once.r, "fault2_caught"), 0, why);
    assert.match(testToolProblem(once.checks) || "", reason, why);
  }
  assert.ok(testToolProblem((await staged((v) => (v === "hidden-unchanged-on-fix" ? { ...NO_REPORT, code: 1, boxMissing: true } : {}))).checks), "no box for a hidden test");
});

test("test stage: tests that a fault makes endless do not catch it, and the answer is scored", async () => {
  const LIMIT = fx("test").limits.seconds_per_test_run * 1000;
  const run = (ref, fault1) => staged((v, n) => (v === "reference" ? { ms: ref[n] } : v === "fault1" ? fault1(n) : v.startsWith("fault") ? FAIL : {}));
  const cut = { ...CUT, ms: LIMIT };
  const { checks, r } = await run([900, LIMIT * WELL_INSIDE], () => cut);
  assert.equal(testToolProblem(checks), null);
  assert.equal(r.score, 90);
  assert.deepEqual(CAUGHT.map((item) => pointsOf(r, item)), [0, 10, 10]);
  assert.match(itemOf(r, "fault1_caught").reason, /stopped after the time limit/);
  // anything that may be the host's doing is still set aside
  for (const [why, ref, fault1] of [
    ["one slow reference run", [900, LIMIT * WELL_INSIDE + 1], () => cut],
    ["reference runs of unknown length", [undefined, undefined], () => cut],
    ["the two runs differ", [900, 900], (n) => (n ? cut : FAIL)],
    ["one run ended by a signal", [900, 900], (n) => (n ? cut : { ...NO_REPORT, code: 137 })],
    ["no box within the time limit", [900, 900], () => ({ ...cut, boxMissing: true })],
  ]) assert.ok(testToolProblem((await run(ref, fault1)).checks), why);
});

test("test stage: honest tests that spend until nothing is left are scored though fault 1 makes them endless", { skip: noBox }, async () => {
  const f = structuredClone(fx("test"));
  f.limits.seconds_per_test_run = 9;
  const good = fs.readFileSync(path.join(SAMPLES, "test", "allowance.test.mjs"), "utf8");
  // with fault 1 the last unit is left, but may never be spent
  const spend = 'test("until nothing is left", () => {\n  let a = createAllowance({ limit: 3 });\n  while (left(a, T) > 0) {\n    if (!canSpend(a, T, 1)) continue;\n    a = record(a, T, 1);\n  }\n  assert.equal(usedOn(a, "2026-12-18"), 3);\n});\n';
  const checks = await checkTestStage(testAnswer(`${good}\n${spend}`), f, { workDir: tmp("endless") });
  const ref = checks.runs.on_reference.tries.map((t) => t.ms);
  assert.ok(ref.every((ms) => Number.isInteger(ms) && ms > 0), "every run is timed");
  assert.deepEqual(FAULTS.map((id) => checks.runs[`on_${id}`].tries.map((t) => t.timedOut)), [[true, true], [false, false], [false, false]]);
  // on a very busy host the reference runs are slow too, and then the answer waits
  if (ref.every((ms) => ms <= 9000 * WELL_INSIDE)) {
    assert.equal(testToolProblem(checks), null);
    assert.equal(scoreTestStage(checks, f).score, 90);
  } else assert.ok(testToolProblem(checks));
});

test("test stage: what the answer itself does wrong is scored, not set aside", async () => {
  // tests that end by themselves without a report on a fault version: a crash, no failed test
  const crash = await staged(onFaults({ ...NO_REPORT, code: 7 }));
  assert.equal(testToolProblem(crash.checks), null);
  assert.equal(crash.r.score, 70);
  // a complete report in which nothing failed, whatever the exit code
  assert.equal((await staged(onFaults({ code: 1 }))).r.score, 70);
  // tests that never end, on the right module too: they are not run on every version
  const endless = await staged((v) => (v.startsWith("hidden") ? {} : CUT), { order: (list) => [...list].sort((a, b) => (b === "on_reference") - (a === "on_reference")) });
  assert.equal(testToolProblem(endless.checks), null);
  for (const item of ["tests_run", "tests_pass_on_reference", "tests_pass_on_own_fix", ...CAUGHT]) assert.equal(pointsOf(endless.r, item), 0, item);
  assert.equal(endless.seen.filter((s) => !s.version.startsWith("hidden")).length, RUNS_PER_VERSION);
  // a fix that never ends
  const fix = await staged((v) => (v === "own-fix" ? CUT : v.startsWith("fault") ? FAIL : {}));
  assert.equal(testToolProblem(fix.checks), null);
  assert.equal(fix.r.score, 95);
  // tests that fail on the right module: no matter how the others ended
  assert.equal(testToolProblem((await staged((v) => (v === "reference" ? FAIL : v.startsWith("fault") ? CUT : {}))).checks), null);
});

test("test stage: tests that fail by chance or by the clock get no point: every version runs twice, and both runs must agree", async () => {
  assert.ok(RUNS_PER_VERSION >= 2);
  for (const failing of [0, 1]) {
    const { checks, r } = await staged(onFaults((n) => (n === failing ? FAIL : {})));
    for (const item of CAUGHT) assert.equal(pointsOf(r, item), 0, item);
    assert.match(itemOf(r, "fault1_caught").reason, /not the same in every run: (passed|failed) .*; (passed|failed) /);
    assert.equal(testToolProblem(checks), null, "a finding about the tests, not about the host");
    // a failure on the right module, in either run
    const ref = await staged((v, n) => (v.startsWith("fault") || (v === "reference" && n === failing) ? FAIL : {}));
    for (const item of ["tests_pass_on_reference", ...CAUGHT]) assert.equal(pointsOf(ref.r, item), 0, item);
    const own = await staged((v, n) => (v.startsWith("fault") || (v === "own-fix" && n === failing) ? FAIL : {}));
    assert.equal(pointsOf(own.r, "tests_pass_on_own_fix"), 0);
  }
  // a fault version with other tests than the reference
  assert.equal(pointsOf((await staged(onFaults({ ...FAIL, planned: 3 }))).r, "fault1_caught"), 0);
  // fewer inner tests are fine: a failed assertion ends the test they are in
  assert.equal(pointsOf((await staged(onFaults({ ...FAIL, tests: 3, pass: 2 }))).r, "fault1_caught"), 10);
});

test("test stage: the versions run in an order that changes, each as often as the others", async () => {
  const orders = [];
  for (let i = 0; i < 12; i += 1) {
    const own = (await staged(onFaults(FAIL))).seen.map((s) => s.version).filter((v) => !v.startsWith("hidden"));
    for (const v of ["reference", "own-fix", ...FAULTS]) assert.equal(own.filter((x) => x === v).length, RUNS_PER_VERSION, v);
    orders.push(own);
  }
  assert.ok(new Set(orders.map(String)).size > 1, "not always the same order");
  assert.ok(new Set(orders.map((o) => o[0])).size > 1, "not always the same version first");
});

test("test stage: the own fix must run as many tests as the reference; every version but the fix is disguised", async () => {
  const fewer = await staged((v) => (v === "own-fix" ? { tests: 3, pass: 3 } : v.startsWith("fault") ? FAIL : {}));
  assert.equal(pointsOf(fewer.r, "tests_pass_on_own_fix"), 0);
  assert.equal(fewer.r.score, 95);
  for (const { version, moduleText } of fewer.seen.filter((s) => s.version === "reference" || s.version.startsWith("fault"))) assert.doesNotMatch(moduleText, /\/\/|\ballowance\b/, version);
});

test("test stage: honest tests lose nothing for todo and skipped tests, long output, or as many calls as the prompt allows", { skip: noBox }, async () => {
  const f = fx("test");
  const calls = f.limits.module_calls_per_test_run;
  assert.match(buildTestPrompt(f), new RegExp(`at most ${calls} calls of it in all`));
  const good = fs.readFileSync(path.join(SAMPLES, "test", "allowance.test.mjs"), "utf8");
  const more = `
test.todo("later");
test("not yet", { todo: true }, () => assert.fail("not done"));
test("not here", { skip: true }, () => assert.fail("not run"));
test("noisy", () => { for (let i = 0; i < 12000; i += 1) console.log("line " + i + " some debugging output here"); });
`;
  assert.equal((await scoreOf({ tests: `${good}${more}`, module: fixedModule() })).score, 100);
  // on their own they are no tests
  const none = await scoreOf({ tests: `${HEAD}test.todo("a"); test.todo("b"); test("c", { skip: true }, () => {});\n` });
  assert.equal(pointsOf(none, "tests_run"), 0);
  const chain = `${HEAD}import { createAllowance, record } from "../src/allowance.mjs";\ntest("t", () => { let a = createAllowance({ limit: 1e9 }); for (let i = 1; i < ${calls}; i += 1) a = record(a, i * 864e5, 1); assert.equal(Object.keys(a.days).length, ${calls - 1}); });\n`;
  const r = await runOneTest({ workDir: tmp("calls"), name: "x", moduleText: fixedModule(), testText: chain, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: f.limits.seconds_per_test_run * 1000 });
  assert.equal(r.passed, true, r.output);
});

test("test stage: global is refused like globalThis, and the prompt says so; nothing of an earlier run is left", { skip: noBox }, async () => {
  const f = fx("test");
  assert.deepEqual(testCodeProblems(`${HEAD}global.process.getBuiltinModule("node:fs");`, f), ["uses global"]);
  assert.deepEqual(testCodeProblems(`${HEAD}test("a global limit", () => { const x = { a: 1 }; x.global; }); // global`, f), []);
  assert.match(buildTestPrompt(f), /no process, global, globalThis, require/);
  const workDir = tmp("left-over");
  const stray = path.join(workDir, "run", "tests", "stray.txt");
  fs.mkdirSync(path.dirname(stray), { recursive: true });
  fs.writeFileSync(stray, "x");
  await runOneTest({ workDir, name: "x", moduleText: fixedModule(), testText: `${HEAD}test("t", () => {});\n`, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 });
  assert.equal(fs.existsSync(stray), false);
});

test("test stage: tests cannot tell the versions apart by a path, a stack trace or the module's text", { skip: noBox }, async () => {
  // the report's second answer
  const byFolder = `${HEAD}const where = String(new Error().stack);\nconst onFault = /on-fault/.test(where);\nfor (const n of ["t1", "t2", "t3"]) test(n, () => assert.ok(!onFault));\n`;
  const r = await scoreOf({ tests: byFolder });
  assert.equal(pointsOf(r, "tests_pass_on_reference"), 10, "they ran and passed there");
  for (const item of ["fault1_caught", "fault2_caught", "fault3_caught"]) assert.equal(pointsOf(r, item), 0, item);

  // everything a test can see of where it runs, and of the module without calling it for a result
  const f = fx("test");
  const look = `${HEAD}import { createHash } from "node:crypto";
import * as m from "../src/allowance.mjs";
const seen = [String(new Error().stack)];
for (const [k, v] of Object.entries(m)) seen.push(k + " " + v + " " + v.name + " " + v.length);
try { m.dayOf("no date"); } catch (e) { seen.push(String(e.stack)); }
const all = JSON.stringify(seen);
test("a", () => { console.log("SEEN " + createHash("sha256").update(all).digest("hex") + " " + all.includes("allowance.test.mjs:")); });
`;
  const workDir = tmp("same");
  const versions = [f.reference, ...Object.values(f.faults).map((x) => x.variant)];
  const all = [];
  for (const [i, rel] of versions.entries()) {
    const run1 = await runOneTest({ workDir, name: `version-${i}`, moduleText: readFixtureFile(f, rel), testText: look, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 });
    assert.equal(run1.passed, true, run1.output);
    all.push(/^SEEN (.*)$/m.exec(run1.output)[1]);
  }
  assert.match(all[0], / true$/, "the stack is there");
  assert.equal(new Set(all).size, 1, all.join("\n"));
});

test("test stage: good tests that freeze, compare copies or look at shared parts judge the versions rightly across the two processes", { skip: noBox }, async () => {
  const f = fx("test");
  const T = '"2026-12-18T12:00:00Z"';
  const imports = `${HEAD}import { canSpend, createAllowance, dayOf, record, usedOn } from "../src/allowance.mjs";\n`;
  const ways = {
    frozen: `const a = createAllowance({ limit: 9 }); Object.freeze(a); Object.freeze(a.days); assert.equal(usedOn(record(a, ${T}, 2), "2026-12-18"), 2);`,
    copy: `const a = createAllowance({ limit: 9 }); const before = structuredClone(a); record(a, ${T}, 2); assert.deepStrictEqual(a, before);`,
    text: `const a = createAllowance({ limit: 9 }); const before = JSON.stringify(a); record(a, ${T}, 2); assert.equal(JSON.stringify(a), before);`,
    identity: `const a = createAllowance({ limit: 9 }); const b = record(a, ${T}, 2); assert.notStrictEqual(a, b); assert.notStrictEqual(a.days, b.days);`,
  };
  const on = async (rel, body) => (await runOneTest({ workDir: tmp("ways"), name: "x", moduleText: readFixtureFile(f, rel), testText: `${imports}test("t", () => { ${body} });\n`, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 })).passed;
  for (const [name, body] of Object.entries(ways)) {
    assert.equal(await on(f.reference, body), true, `${name} on the reference`);
    assert.equal(await on(f.faults.fault3.variant, body), false, `${name} on fault 3`);
  }
  // changes what it was given, and returns something that shares nothing with it
  const quiet = `${fixedModule().replace("export function record(", "function add(")}\nexport function record(a, ...rest) { const b = structuredClone(add(a, ...rest)); a.days = structuredClone(b.days); return b; }\n`;
  const quietly = await runOneTest({ workDir: tmp("ways"), name: "x", moduleText: quiet, testText: `${imports}test("t", () => { ${ways.copy} });\n`, modulePath: f.program.module_path, testPath: f.program.tests_path, moduleExports: f.program.exports, timeoutMs: 30_000 });
  assert.deepEqual([quietly.passed, quietly.fail], [false, 1], "a changed argument is seen though the result does not hold it");
  const rest = `assert.equal(dayOf(new Date(0)), "1970-01-01"); assert.equal(dayOf(-0), "1970-01-01"); assert.throws(() => dayOf(NaN), { name: "RangeError", message: /date/ }); assert.throws(() => createAllowance(), TypeError); assert.throws(() => createAllowance({ limit: 1n }), RangeError); assert.equal(canSpend(createAllowance({ limit: 3 }), 0, 3, undefined), true);`;
  assert.equal(await on(f.reference, rest), true);
});

test("the wire keeps identity, shared parts, frozen objects and unusual values", () => {
  const [a, b] = [new Objects(0), new Objects(1)];
  const over = (from, to, ...values) => to.unpack(JSON.parse(JSON.stringify(from.pack(values))));
  const shared = { n: 1 };
  const x = { shared, list: [1, , undefined, -0, NaN, Infinity, 5n], date: new Date(5), map: new Map([["k", shared]]), set: new Set([1]), none: Object.create(null) };
  x.self = x;
  const [y] = over(a, b, x);
  assert.deepStrictEqual({ ...y, self: 0 }, { ...x, self: 0 });
  assert.equal(y.self, y);
  assert.equal(y.map.get("k"), y.shared);
  // changed there, seen here, in the same object
  y.shared.n = 2;
  delete y.date;
  y.list.length = 1;
  const [back] = over(b, a, y);
  assert.equal(back, x);
  assert.equal(shared.n, 2);
  assert.deepEqual([x.date, x.list], [undefined, [1]]);
  assert.ok(Object.isFrozen(over(a, b, Object.freeze({ q: 1 }))[0]));
  const [e] = over(a, b, new RangeError("no"));
  assert.ok(e instanceof RangeError && e.message === "no");
  const [polluted] = over(a, b, JSON.parse('{"__proto__": {"bad": 1}}'));
  assert.equal(polluted.bad, undefined);
  class Own { v = 1; }
  assert.throws(() => assert.deepStrictEqual(over(a, b, new Own())[0], { v: 1 }), "an object of a class is not a plain one");
});

// ---------- the video contrast threshold ----------

test("video: pixel contrast just under the need fails, at the need passes", () => {
  const png = decodePng(solidPng(40, 20, 255, 255, 255));
  const item = (color) => ({ color, fill: color, clip: "", opacity: 1, rect: { x: 0, y: 0, width: 40, height: 20 } });
  assert.equal(textContrast(item("rgb(118, 118, 118)"), png, 4.5).share, 1);
  assert.equal(textContrast(item("rgb(119, 119, 119)"), png, 4.5).share, 0);
});

// ---------- video judge: misses, a false alarm, a page that fakes ----------

const line = (x, y, w, h = 40) => ({ x, y, width: w, height: h });
const frame = { width: 1280, height: 720 };

test("video layout: text off the frame and text cut off by its own box; a bar under the text's own background is no fault", () => {
  const off = { frame, painted: [], items: [{ text: "Private projects stay private", idx: 1, chain: [1], lines: [line(900, 300, 700)], cut: { x: 0, y: 0, width: 1280, height: 720, by: ["body"] }, above: [] }] };
  assert.deepEqual(layoutProblems(off), ['text "Private projects stay private" runs off the frame']);
  const cut = { frame, painted: [], items: [{ text: "Private projects stay private", idx: 1, chain: [1], lines: [line(100, 300, 700)], cut: { x: 100, y: 290, width: 300, height: 60, by: ["div.big", "body"] }, above: [] }] };
  assert.deepEqual(layoutProblems(cut), ['text "Private projects stay private" is cut off by div.big']);
  const rule = { idx: 5, chain: [5, 0], kind: "background", edge: false, desc: "div#rule", rect: { x: 0, y: 318, width: 1280, height: 3 } };
  const masked = { frame, painted: [rule], items: [{ text: "Private projects stay private", idx: 1, chain: [1, 0], lines: [line(300, 300, 680)], cut: { x: 0, y: 0, width: 1280, height: 720, by: [] }, above: [], hidden: [5], backdrop: 1 }] };
  assert.deepEqual(layoutProblems(masked), []);
  // the same bar not hidden is still a fault
  assert.match(layoutProblems({ ...masked, items: [{ ...masked.items[0], hidden: [] }] }).join(), /div#rule \(background, a bar\) crosses text/);
});

test("video fonts: a text Chrome drew in another font than the one it asked for fails", () => {
  const faces = [{ family: "Saira", status: "loaded" }];
  assert.deepEqual(fontProblems({ faces, items: [{ text: "a", font: "Saira", drawn: [{ family: "Saira Thin", custom: true }] }] }), []);
  assert.match(fontProblems({ faces, items: [{ text: "a", font: "Saira", drawn: [{ family: "Liberation Sans", custom: false }] }] }).join(), /Chrome drew it in Liberation Sans/);
});

const VIDEO = fx("video");
const videoRun = async (storyboard, page, opts = {}) => {
  const workDir = tmp("video");
  const answer = `${block("storyboard.json", JSON.stringify(storyboard))}\n\n${block("video.html", page)}`;
  const checks = await checkVideo(answer, VIDEO, { workDir, render: (d, s, f, o) => renderVideo(d, s, f, { ...o, ...opts }) });
  return { checks, r: scoreVideo(checks, VIDEO) };
};
const twoScenes = { title: "Fake", scenes: [
  { id: "one", duration_seconds: 2, on_screen_text: ["Built for broken-down tasks"], visual: "x" },
  { id: "two", duration_seconds: 2, on_screen_text: ["GC Free Router"], visual: "x" },
] };
const fakePage = (css, script = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>x</title><link rel="stylesheet" href="gcds/fonts.css"><style>
  html, body { margin: 0; width: 1280px; height: 720px; overflow: hidden; background: #0d1020; color: #f5f3ee; font-family: "Saira", sans-serif; }
  section { position: absolute; inset: 0; display: none; } section.on { display: block; }
  .t { position: absolute; left: 90px; top: 320px; font-size: 48px; }
  ${css}
</style><script>${script}</script></head><body>
<section data-scene="one"><div class="t">Built for broken-down tasks</div><div class="bar"></div></section>
<section data-scene="two"><div class="t">GC Free Router</div></section>
<script>
  window.seek = function (t) { document.querySelectorAll("section").forEach((el, i) => el.classList.toggle("on", t >= i * 2 && t < i * 2 + 2)); };
  window.seek(0);
</script></body></html>`;

test("real Chrome and ffmpeg: a page that fakes document.fonts or Range.getClientRects is judged as without the fake", { skip: (!chrome || !ff) && "no headless Chrome or ffmpeg here" }, async () => {
  const georgia = ".t { font-family: Georgia, serif; }";
  const fakeFonts = 'Object.defineProperty(Document.prototype, "fonts", { get() { return { ready: Promise.resolve(), [Symbol.iterator]: function* () { yield { family: "Georgia", status: "loaded" }; } }; } });';
  const fonts = await videoRun(twoScenes, fakePage(georgia, fakeFonts));
  assert.equal(pointsOf(fonts.r, "fonts_loaded"), 0, JSON.stringify(itemOf(fonts.r, "fonts_loaded").failing));
  const bar = ".bar { position: absolute; left: 60px; right: 60px; top: 345px; height: 10px; background: #d7b35d; }";
  const fakeRects = "Range.prototype.getClientRects = function () { return []; }; Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; };";
  const plain = await videoRun(twoScenes, fakePage(bar));
  const faked = await videoRun(twoScenes, fakePage(bar, fakeRects));
  assert.ok(pointsOf(plain.r, "text_layout") < itemOf(plain.r, "text_layout").max);
  assert.equal(pointsOf(faked.r, "text_layout"), pointsOf(plain.r, "text_layout"), JSON.stringify(itemOf(faked.r, "text_layout").failing));
  assert.match(itemOf(faked.r, "text_layout").failing.join(), /div\.bar/);
});

test("real Chrome and ffmpeg: meta refresh to another port is refused; a seek that waits stops the render", { skip: (!chrome || !ff) && "no headless Chrome or ffmpeg here" }, async () => {
  const srv = await listener();
  try {
    const away = await videoRun(twoScenes, fakePage("").replace("<title>", `<meta http-equiv="refresh" content="0;url=http://127.0.0.1:${srv.port}/meta"><title>`));
    assert.match(away.checks.render.loadError || "", /leave its own address/);
    assert.equal(pointsOf(away.r, "renders"), 0);
    assert.equal(pointsOf(away.r, "no_errors"), 0);
    const connect = await videoRun(twoScenes, fakePage("", 'fetch("./video.html").catch(() => {});'));
    assert.equal(pointsOf(connect.r, "no_errors"), 0, "connect-src 'none' holds for its own address too");
    assert.deepEqual(srv.hits, []);
  } finally {
    await srv.close();
  }
  // a seek that waits is the page's own fault: the contract says at once
  const waits = fakePage("").replace("window.seek(0);", "const _s = window.seek; window.seek = (t) => { _s(t); return new Promise(() => {}); };");
  const { checks, r } = await videoRun(twoScenes, waits, { frameMs: 400 });
  assert.match(checks.render.loadError, /window\.seek was still waiting after 0\.4 s/);
  assert.equal(videoToolProblem(checks), null);
  assert.equal(pointsOf(r, "renders"), 0);
});

// ---------- the video's time limits on a busy host ----------

test("video: too slow is the page's fault only if the page itself worked for most of the time, on a free host", () => {
  assert.ok(FRAME_LIMIT_MS >= 5000);
  assert.deepEqual([0.95, 0.8, 0.79, 0, NaN].map((share) => tooSlow("x", share, 0.02).host), [false, false, true, true, true]);
  // a page that worked all the time may still have been held up by other programs
  assert.deepEqual([0, 0.1, 0.11, 0.8, NaN, undefined].map((others) => tooSlow("x", 0.95, others).host), [false, false, true, true, true, true]);
  assert.deepEqual([0, 0.1, 0.11, 0.8, NaN, undefined].map((others) => tooSlow("x", 0.1, others).hostFree), [true, true, false, false, false, false]);
  assert.equal(tooSlow("frame 3 took too long", 0.5, 0.123).message, "frame 3 took too long; the page itself worked for 50% of that time; other programs used 12% of the processors");
  assert.equal(tooSlow("frame 3 took too long", NaN, NaN).message, "frame 3 took too long");
});

test("video: the share of the processors that other programs used", () => {
  const at = (ms, all, own) => ({ at: ms, processors: 4, all, own });
  assert.equal(othersShare(at(0, 100, 50), at(10_000, 20_100, 50)), 0.5);
  assert.equal(othersShare(at(0, 100, 50), at(10_000, 20_100, 18_050)), 0.05, "Chrome's own work is not counted, however much");
  assert.equal(othersShare(at(0, 100, 50), at(10_000, 1100, 1100)), 0);
  // not known: no figures, too short a time, or a system that does not count
  for (const [a, b] of [[null, at(9000, 9, 9)], [at(0, 0, 0), null], [at(0, 0, 0), at(999, 900, 1)], [at(0, 0, 0), at(5000, 0, 400)]]) assert.ok(Number.isNaN(othersShare(a, b)));
});

test("real Chrome: its own work is told from that of other programs", { skip: !chrome && "no headless Chrome here" }, async () => {
  const b = await launchBrowser({ chrome });
  const other = spawn(process.execPath, ["-e", "for (;;);"], { stdio: "ignore" });
  try {
    const page = await b.newPage({ origin: "http://127.0.0.1:1" });
    const from = await b.processorTimes();
    const cpu = await page.cpuSeconds();
    await page.evaluate("for (const e = performance.now() + 2000; performance.now() < e;);", { timeoutMs: 20_000 });
    const worked = ((await page.cpuSeconds()) - cpu) * 1000;
    const to = await b.processorTimes();
    assert.ok(worked > 0 && to.own - from.own >= worked * 0.8, `${to.own - from.own} ms counted, the page alone worked ${worked}`);
    assert.ok(othersShare(from, to) > 0, "the other program is seen");
    assert.ok(othersShare(from, to) <= 1.05);
  } finally {
    other.kill("SIGKILL");
    await b.close();
  }
});

const noVideo = (!chrome || !ff) && "no headless Chrome or ffmpeg here";
const withSeek = (body) => fakePage("").replace("window.seek(0);", `const _s = window.seek; let calls = 0; const spin = (ms) => { for (const e = performance.now() + ms; performance.now() < e;); }; window.seek = (t) => { calls += 1; ${body}; _s(t); };`);

test("real Chrome and ffmpeg: one slow frame is tried again and costs nothing", { skip: noVideo }, async () => {
  const { checks, r } = await videoRun(twoScenes, withSeek("if (calls === 5) spin(4000)"), { frameMs: 3000 });
  assert.deepEqual([checks.render.loadError, checks.render.tooSlow], [null, null]);
  assert.equal(checks.render.frames, 48);
  // the timer of the seek that Chrome stopped is no error of the page
  assert.deepEqual([checks.render.exceptions, checks.render.consoleErrors], [[], []]);
  assert.equal(pointsOf(r, "no_errors"), itemOf(r, "no_errors").max, itemOf(r, "no_errors").reason);
});

test("real Chrome and ffmpeg: a slow middle of a scene is tried again and costs nothing", { skip: noVideo }, async () => {
  // the frames go forward in time, so the first step back is the seek to the middle of scene one
  const { checks, r } = await videoRun(twoScenes, withSeek("if (t < (window.last ?? 0) - 1 && !window.stuck) { window.stuck = true; document.title = \"stuck\"; spin(4000); } window.last = t"), { frameMs: 3000 });
  assert.deepEqual([checks.render.loadError, checks.render.tooSlow], [null, null]);
  assert.deepEqual(checks.render.mids.map((m) => [m.scene, m.error, m.items.length]), [["one", undefined, 1], ["two", undefined, 1]]);
  assert.deepEqual(checks.render.exceptions, []);
  for (const item of ["text_shown", "text_size", "text_contrast", "text_layout", "fonts_loaded", "no_errors"]) assert.equal(pointsOf(r, item), itemOf(r, item).max, item);
});

test("real Chrome and ffmpeg: the known-good sample tells whether the host is fast enough", { skip: noVideo }, async () => {
  const workDir = tmp("known-good");
  const at = (opts, over) => hostRendersKnownGood(VIDEO, { workDir, render: async (d, s, f, o) => ({ ...(await renderVideo(d, s.slice(0, 1), f, { ...o, ...opts })), ...over }) });
  let real;
  const free = { others: FREE_HOST_SHARE, tookMs: KNOWN_GOOD_MS };
  assert.equal(await hostRendersKnownGood(VIDEO, { workDir, render: async (d, s, f, o) => { real = await renderVideo(d, s.slice(0, 1), f, { ...o, frameMs: 60_000, budgetMs: 600_000 }); return { ...real, ...free }; } }), true);
  assert.ok(real.tookMs > 0 && real.others >= 0, "both are measured");
  // rendered well, but on a host that other programs use, at half the speed, or with neither known
  for (const over of [{ others: FREE_HOST_SHARE + 0.01 }, { others: NaN }, { tookMs: KNOWN_GOOD_MS + 1 }, { others: undefined, tookMs: undefined }]) {
    assert.equal(await hostRendersKnownGood(VIDEO, { workDir, render: async () => ({ ...real, ...free, ...over }) }), false, JSON.stringify(over));
  }
  assert.equal(await at({ frameMs: 1 }, free), false);
  assert.deepEqual(fs.readdirSync(workDir), [], "nothing of it stays beside the answer");
});

test("real Chrome and ffmpeg: a render that stays too slow though the page does little is set aside; the limit is named", { skip: noVideo }, async () => {
  // no frame can be taken in 1 ms, and the page is not the reason
  const frame = await videoRun(twoScenes, fakePage(""), { frameMs: 1 });
  assert.match(videoToolProblem(frame.checks) || "", /the host was too busy: frame 0 took more than the 0\.001 s a frame may take, 3 times; the page itself worked for \d+% of that time(?:; other programs used \d+% of the processors)? \(load \d+ on \d+ processors\)/);
  const budget = await videoRun(twoScenes, fakePage(""), { budgetMs: 1 });
  assert.match(videoToolProblem(budget.checks) || "", /the host was too busy: the render took more than the 0\.001 s it may take in all/);
  // the same for a page that is not loaded, or a scene that is not read, in time
  const load = await videoRun(twoScenes, fakePage(""), { loadMs: 1 });
  assert.match(videoToolProblem(load.checks) || "", /the host was too busy: the page did not finish loading within 0\.001 s/);
  const many = fakePage("", 'for (let i = 0; i < 3000; i += 1) document.querySelector("section").append(Object.assign(document.createElement("i"), { textContent: "x" }));');
  const read = await videoRun(twoScenes, many, { readMs: 1 });
  assert.match(videoToolProblem(read.checks) || "", /the host was too busy: scene one could not be read in time: a script in the judge's world took more than 0\.001 s/);
});

test("real Chrome and ffmpeg: a page that never ends a frame is stopped, and judged by the processor time it had", { skip: noVideo }, async () => {
  const { checks } = await videoRun(twoScenes, withSeek("for (;;);"), { frameMs: 700 });
  assert.match(checks.render.loadError, /^while rendering frame 0: frame 0 took/);
  // stopped, and measured, once at frame 0 and again at the middle of each scene
  const stops = [checks.render.loadError, ...checks.render.mids.map((m) => m.error)].map((error) => {
    const m = /took more than the 0\.7 s a frame may take, 3 times; the page itself worked for (\d+)% of that time; other programs used (\d+)% of the processors/.exec(error);
    assert.ok(m, error);
    return { share: Number(m[1]), others: Number(m[2]), error };
  });
  assert.equal(stops.length, 3);
  // The system's own count of processor time can run ahead of the clock: under WSL 2 a plain
  // busy loop, without Chrome, reads up to 112%. The work of all three tries set against the
  // time of the two that are measured would read 150%.
  for (const { share, error } of stops) assert.ok(share > 5 && share < 130, `the page's own work is measured: ${error}`);
  // The page is to blame only if every one of them says so: on a busy host it may not have
  // had the processor, and one busy moment is enough to set the render aside. At the
  // thresholds rounding decides.
  if (stops.every(({ share, others }) => share !== 80 && others !== 10)) {
    const blamed = stops.every(({ share, others }) => share > 80 && others < 10);
    const said = JSON.stringify(stops);
    assert.equal(videoToolProblem(checks) === null, blamed, said);
    assert.equal(Boolean(checks.slow_page), blamed, `a page that is to blame is named as slow: ${said}`);
  }
});

test("video: a page is blamed as slow only if no part of its render was slow on a busy host", async () => {
  const answer = `${block("storyboard.json", JSON.stringify(twoScenes))}\n\n${block("video.html", fakePage(""))}`;
  const checked = (render) => checkVideo(answer, VIDEO, { workDir: tmp("blame"), render: async () => ({ mids: [], ...render }) });
  const blamed = await checked({ slowPage: "frame 0", tooSlow: null });
  assert.deepEqual([blamed.slow_page, videoToolProblem(blamed)], ["frame 0", null]);
  const mixed = await checked({ slowPage: "frame 0", tooSlow: "the middle of scene one", hostFree: false });
  assert.deepEqual([mixed.slow_page, videoToolProblem(mixed)], [undefined, "the host was too busy: the middle of scene one"]);
});

test("real Chrome: a script that Chrome stops is named as a time limit; an error of the page is not", { skip: !chrome && "no headless Chrome here" }, async () => {
  const b = await launchBrowser({ chrome });
  try {
    const page = await b.newPage({ origin: "http://127.0.0.1:1" });
    await assert.rejects(page.evaluate("for (;;);", { timeoutMs: 300 }), (e) => e instanceof TimeLimit && /took more than 0\.3 s/.test(e.message));
    await assert.rejects(page.evaluate("nothing.here"), (e) => !(e instanceof TimeLimit) && /in the page: ReferenceError/.test(e.message));
  } finally {
    await b.close();
  }
});

test("real Chrome: Chrome and its helpers end when the runner is killed, however that is done", { skip: !chrome && "no headless Chrome here" }, async () => {
  const dir = tmp("orphan-chrome");
  fs.writeFileSync(path.join(dir, "runner.mjs"), `
    import { launchBrowser } from ${sourceUrl("chrome.mjs")};
    const b = await launchBrowser({ chrome: process.argv[2] });
    const page = await b.newPage({ origin: "http://127.0.0.1:1" });
    await page.evaluate("1 + 1");
    console.log("pid " + b.pid);
    setInterval(() => {}, 1000);
  `);
  await Promise.all(["SIGINT", "SIGTERM", "SIGKILL"].map(async (signal) => {
    const temp = path.join(dir, signal);
    fs.mkdirSync(temp);
    const runner = spawn(process.execPath, [path.join(dir, "runner.mjs"), chrome], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, TMPDIR: temp } });
    let out = "";
    runner.stdout.on("data", (c) => { out += c; });
    let pid;
    try {
      assert.ok(await until(() => /pid \d+/.test(out), 60_000), "Chrome runs");
      pid = Number(/pid (\d+)/.exec(out)[1]);
      assert.ok(inGroup(pid).length > 1, "with its helpers");
      runner.kill(signal);
      await until(() => runner.exitCode !== null || runner.signalCode !== null, 15_000);
      assert.equal(runner.signalCode, signal, "the signal still ends the runner");
      assert.ok(await until(() => inGroup(pid).length === 0, 10_000), `still there after ${signal}: ${inGroup(pid)}`);
      // after SIGKILL nobody is left to remove the profile: removeStaleProfiles does, later
      if (signal !== "SIGKILL") assert.deepEqual(fs.readdirSync(temp).filter((n) => n.startsWith(PROFILE_PREFIX)), [], `profile left after ${signal}`);
    } finally {
      runner.kill("SIGKILL");
      if (pid) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
    }
  }));
});

// ---------- results ----------

test("results: the user's home folder is written as ~", () => {
  const home = "/home/someone";
  assert.deepEqual(withoutHome({ a: [`${home}/x/y.mjs:3`, 4], b: { c: `at ${home}/z` }, d: null }, home), { a: ["~/x/y.mjs:3", 4], b: { c: "at ~/z" }, d: null });
});
