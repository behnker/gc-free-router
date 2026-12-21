// The programs the checks of part 2 use, and how they are run. Nothing here is
// installed system-wide: headless Chrome and ffmpeg are found where they are, Rust
// lives in ~/.cargo for this user, and the packages of the prepared project are
// installed into a folder of the run, never into this project's package.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const OUTPUT_LIMIT = 200_000;

// Runs a program without a shell. Resolves with its code, its output (cut to a limit)
// and whether it was stopped for taking too long; never rejects for a failing program.
export function run(cmd, args, { cwd, timeoutMs = 120_000, env, input } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env || process.env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, out: "", err: e.message, timedOut: false, missing: true });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (c) => { if (out.length < OUTPUT_LIMIT) out += c; });
    child.stderr.on("data", (c) => { if (err.length < OUTPUT_LIMIT) err += c; });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, out, err: `${err}${e.message}`, timedOut, missing: e.code === "ENOENT" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, timedOut });
    });
    child.stdin.on("error", () => {});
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

// The tools of each stage. A stage whose tools are missing sends no request.
export function missingTools(stage, found = { chrome: findChrome(), ffmpeg: findFfmpeg(), cargo: findCargo() }) {
  const need = { build: ["chrome", "cargo"], showcase: ["chrome", "cargo"], video: ["chrome", "ffmpeg"], promo: ["chrome", "ffmpeg"] }[stage] || [];
  const names = { chrome: "headless Chrome (~/.cache/hyperframes/chrome or GC_MODEL_TEST_CHROME)", ffmpeg: "ffmpeg and ffprobe (/usr/bin or GC_MODEL_TEST_FFMPEG)", cargo: "Rust's cargo (~/.cargo/bin or GC_MODEL_TEST_CARGO)" };
  return need.filter((t) => !found[t]).map((t) => names[t]);
}

// Runs a script written by a model with Node's permission model: it may read only the
// given folder, may write nothing, and has no network, child processes, workers or addons.
export function runSandboxedNode(dir, args, { timeoutMs = 30_000 } = {}) {
  const real = fs.realpathSync(dir);
  const env = { PATH: process.env.PATH, HOME: real, NODE_OPTIONS: "", NO_COLOR: "1" };
  return run(process.execPath, ["--permission", `--allow-fs-read=${real}`, "--disallow-code-generation-from-strings", ...args], { cwd: real, timeoutMs, env });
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
