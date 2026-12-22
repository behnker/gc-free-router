// The programs the checks of part 2 use, and how they are run. Nothing here is
// installed system-wide: headless Chrome and ffmpeg are found where they are, Rust
// lives in ~/.cargo for this user, and the packages of the prepared project are
// installed into a folder of the run, never into this project's package.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { BOX_READY, boxArgs, boxAvailable, plainEnv } from "./sandbox.mjs";

const OUTPUT_LIMIT = 200_000;

// Output kept up to a limit: its first half and its last. Compilers name the first error
// at the start, a test report has its summary at the end.
export function keptOutput(limit = OUTPUT_LIMIT) {
  const half = Math.floor(limit / 2);
  let head = "";
  let tail = "";
  let cut = false;
  return {
    add(chunk) {
      let s = String(chunk);
      if (head.length < half) {
        const n = half - head.length;
        head += s.slice(0, n);
        s = s.slice(n);
      }
      tail += s;
      if (tail.length > half) {
        cut = true;
        tail = tail.slice(-half);
      }
    },
    text: () => (cut ? `${head}\n[output cut here]\n${tail}` : head + tail),
  };
}

// Runs a program without a shell, in a process group of its own. Resolves with its code,
// its output (the middle of a very long one cut out) and whether it was stopped for taking too long; never
// rejects for a failing program. At the time limit the whole group is killed, so the
// programs it started (rustc under cargo, the native tsc and esbuild under their Node
// shims) stop too. With `box` ({ keep, limits }), it runs in the box of sandbox.mjs,
// whose PID namespace dies with it; `env` is then required, and `boxMissing` in the result
// says that the box could not be made, so that the program never ran. `pipes` adds that many pipes
// from file descriptor 3 on, and `onSpawn(child, kill)` gets the program once it runs.
export function run(cmd, args, { cwd, timeoutMs = 120_000, env, input, box, pipes = 0, onSpawn } = {}) {
  return new Promise((resolve) => {
    const out = keptOutput();
    const err = keptOutput();
    let timedOut = false;
    let child;
    if (box && !boxAvailable()) {
      resolve({ code: null, out: "", err: "user namespaces (unshare) are not available, so the sandbox cannot be made", timedOut: false, missing: true, boxMissing: true });
      return;
    }
    if (box && !env) throw new Error("a boxed program needs its own environment");
    const line = box ? boxArgs([cmd, ...args], { keep: box.keep, cwd, limits: box.limits }) : [cmd, ...args];
    try {
      child = spawn(line[0], line.slice(1), { cwd: box ? "/" : cwd, env: env || process.env, stdio: Array(3 + pipes).fill("pipe"), detached: true });
    } catch (e) {
      resolve({ code: null, out: "", err: e.message, timedOut: false, missing: true });
      return;
    }
    const killAll = () => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      try { child.kill("SIGKILL"); } catch { /* gone */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killAll();
    }, timeoutMs);
    child.stdout.on("data", out.add);
    child.stderr.on("data", err.add);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, out: out.text(), err: `${err.text()}${e.message}`, timedOut, missing: e.code === "ENOENT", ...(box ? { boxMissing: true } : {}) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // nothing it started may outlive it
      if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* none left */ }
      const said = err.text();
      if (!box) return resolve({ code, out: out.text(), err: said, timedOut });
      const ready = `${BOX_READY}\n`;
      if (said.includes(ready)) return resolve({ code, out: out.text(), err: said.replace(ready, ""), timedOut });
      resolve({ code, out: out.text(), err: `the sandbox did not start${timedOut ? " within the time limit" : ""}: ${said.trim() || `exit ${code}`}`, timedOut, boxMissing: true });
    });
    child.stdin.on("error", () => {});
    if (child.pid) onSpawn?.(child, killAll);
    child.stdin.end(input ?? "");
  });
}

const executable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// The newest chrome-headless-shell that HyperFrames keeps in ~/.cache, or GC_MODEL_TEST_CHROME.
export function findChrome() {
  if (process.env.GC_MODEL_TEST_CHROME) return executable(process.env.GC_MODEL_TEST_CHROME) ? process.env.GC_MODEL_TEST_CHROME : null;
  const base = path.join(os.homedir(), ".cache", "hyperframes", "chrome", "chrome-headless-shell");
  let versions = [];
  try {
    versions = fs.readdirSync(base).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  } catch {
    return null;
  }
  for (const v of versions) {
    const file = path.join(base, v, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (executable(file)) return file;
  }
  return null;
}

export function findFfmpeg() {
  const ffmpeg = process.env.GC_MODEL_TEST_FFMPEG || "/usr/bin/ffmpeg";
  const ffprobe = process.env.GC_MODEL_TEST_FFPROBE || path.join(path.dirname(ffmpeg), "ffprobe");
  return executable(ffmpeg) && executable(ffprobe) ? { ffmpeg, ffprobe } : null;
}

export function findCargo() {
  const cargo = process.env.GC_MODEL_TEST_CARGO || path.join(os.homedir(), ".cargo", "bin", "cargo");
  return executable(cargo) ? cargo : null;
}

export function findNpm() {
  const npm = process.env.GC_MODEL_TEST_NPM || "npm";
  return npm;
}

// The tools of each stage. A stage whose tools are missing sends no request. "box" is
// the sandbox of sandbox.mjs (user namespaces), which every stage that runs model code
// outside the browser needs.
export function missingTools(stage, found = { chrome: findChrome(), ffmpeg: findFfmpeg(), cargo: findCargo(), box: boxAvailable() }) {
  const need = { build: ["chrome", "cargo", "box"], showcase: ["chrome", "cargo", "box"], test: ["box"], video: ["chrome", "ffmpeg"], promo: ["chrome", "ffmpeg"] }[stage] || [];
  const names = { chrome: "headless Chrome (~/.cache/hyperframes/chrome or GC_MODEL_TEST_CHROME)", ffmpeg: "ffmpeg and ffprobe (/usr/bin or GC_MODEL_TEST_FFMPEG)", cargo: "Rust's cargo (~/.cargo/bin or GC_MODEL_TEST_CARGO)", box: "user namespaces for the sandbox (unshare, prlimit and setpriv from util-linux)" };
  const has = (t) => (t === "box" && !("box" in found) ? boxAvailable() : Boolean(found[t]));
  return need.filter((t) => !has(t)).map((t) => names[t]);
}

// Runs a script written by a model with Node's permission model: it may read only the
// given folder, may write nothing, and has no network, child processes, workers or addons.
// Around that, the box of sandbox.mjs: it sees no file of the user but that folder (read
// only), can signal no process outside, has no network namespace to leave, and has
// limits on memory, CPU time, processes and file size.
export const SANDBOX_NODE_LIMITS = { memoryBytes: 1024 ** 3, cpuSeconds: 60, processes: 64, fileBytes: 16 * 1024 ** 2, openFiles: 256 };

export function runSandboxedNode(dir, args, { timeoutMs = 30_000, pipes, onSpawn } = {}) {
  const real = fs.realpathSync(dir);
  const env = plainEnv(real, { NODE_OPTIONS: "" });
  return run(process.execPath, ["--permission", `--allow-fs-read=${real}`, "--disallow-code-generation-from-strings", ...args], {
    cwd: real, timeoutMs, env, pipes, onSpawn, box: { keep: [{ path: real, write: false }], limits: SANDBOX_NODE_LIMITS },
  });
}

// Runs two such scripts, each in a box of its own, with what one writes to file
// descriptor 3 arriving at the other's 4. The result is the first one's; the second is
// killed once the first has ended, and only its error output is passed on, and whether its
// box could not be made.
export async function runSandboxedPair(main, helper, { timeoutMs = 30_000 } = {}) {
  const sides = [];
  const start = ({ dir, args }) => runSandboxedNode(dir, args, { timeoutMs, pipes: 2, onSpawn: (child, kill) => sides.push({ child, kill }) });
  const helping = start(helper);
  const running = start(main);
  if (sides.length === 2) {
    for (const [from, to] of [[0, 1], [1, 0]]) {
      const source = sides[from].child.stdio[3];
      const target = sides[to].child.stdio[4];
      for (const s of [source, target]) s.on("error", () => {});
      source.pipe(target);
    }
  }
  const result = await running;
  // the first has ended; the second, if it has not, is not waited for
  const left = sides[0]?.child;
  const stopped = Boolean(left && left.exitCode === null && left.signalCode === null);
  if (stopped) sides[0].kill();
  const other = await helping;
  // a box stopped here before it was made says nothing
  return { ...result, helperErr: other.err, ...(other.boxMissing && !stopped ? { boxMissing: true } : {}) };
}

// A version line of each tool, for the notes of a run.
export async function toolVersions() {
  const first = async (cmd, args) => {
    if (!cmd) return null;
    const r = await run(cmd, args, { timeoutMs: 20_000 });
    return r.code === 0 ? (r.out || r.err).split("\n")[0].trim() : null;
  };
  const chrome = findChrome();
  const ff = findFfmpeg();
  const cargo = findCargo();
  return {
    node: process.version,
    chrome: chrome ? (await first(chrome, ["--version"])) || path.basename(path.dirname(path.dirname(chrome))) : null,
    ffmpeg: ff ? await first(ff.ffmpeg, ["-version"]) : null,
    cargo: cargo ? await first(cargo, ["--version"]) : null,
    rustc: cargo ? await first(path.join(path.dirname(cargo), "rustc"), ["--version"]) : null,
  };
}
