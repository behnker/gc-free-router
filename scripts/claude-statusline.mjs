#!/usr/bin/env node
// scripts/claude-statusline.mjs — Claude Code's status line command (https://code.claude.com/docs/en/statusline).
//
// Claude Code sends JSON on stdin. This keeps the 5-hour and 7-day usage figures from it for the Free Router page and
// prints one short line. It reads nothing else, calls nothing, and always exits 0: a status line must not get in the
// way of a session. Turn it on with `gc freerouter claude-statusline install`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STDIN_LIMIT_MS = 500;
const STDIN_LIMIT_CHARS = 4 * 1024 * 1024;
const SAME_RESET_MS = 60 * 1000;

// Text from the input is cut down to what a version or model name needs, so no path or terminal code gets through.
function label(value) {
  if (typeof value !== "string") return null;
  return value.replace(/[^\w .:()[\]-]/g, "").trim().slice(0, 60) || null;
}

function limitWindow(w) {
  const used = w?.used_percentage;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  const resetsAt = w.resets_at;
  return {
    usedPct: Number(Math.min(100, Math.max(0, used)).toFixed(1)),
    resetsAtMs: typeof resetsAt === "number" && resetsAt > 0 && resetsAt < 1e11 ? Math.round(resetsAt * 1000) : null,
  };
}

const dataDir = () => process.env.GC_FREEROUTER_DATA_DIR || path.join(os.homedir(), ".local", "share", "gc-freerouter");
const FILE_NAME = "claude-rate-limits.json";

function savedFigures() {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), FILE_NAME), "utf8"));
  } catch {
    return null;
  }
}

// A session that was idle still reports what it saw last. Usage only grows until the reset, so the saved figure is the
// newer one when it is higher for the same reset time, or belongs to a later reset.
function isOlder(now, saved) {
  if (!now?.resetsAtMs || !Number.isFinite(saved?.resetsAtMs) || !Number.isFinite(saved.usedPct)) return false;
  const later = now.resetsAtMs - saved.resetsAtMs;
  return later < -SAME_RESET_MS || (later <= SAME_RESET_MS && now.usedPct < saved.usedPct);
}

function save(figures) {
  const dir = dataDir();
  const file = path.join(dir, FILE_NAME);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, `${JSON.stringify(figures, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing more to do
    }
  }
}

function statusLine(raw) {
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // cut off or not JSON: there is nothing to keep
  }
  const model = label(input?.model?.display_name) || label(input?.model?.id);
  let five = limitWindow(input?.rate_limits?.five_hour);
  let seven = limitWindow(input?.rate_limits?.seven_day);
  // Without either window (an API key, a gateway's spend limit, no answer yet) the last known figures stay.
  if (!five && !seven) return model || "Claude";
  const saved = savedFigures();
  const [oldFive, oldSeven] = [isOlder(five, saved?.five_hour), isOlder(seven, saved?.seven_day)];
  // Nothing in it is new: the file keeps its figures and their age.
  const nothingNew = (oldFive || oldSeven) && (oldFive || !five) && (oldSeven || !seven);
  if (oldFive) five = saved.five_hour;
  if (oldSeven) seven = saved.seven_day;
  if (!nothingNew) save({ capturedAtMs: Date.now(), five_hour: five, seven_day: seven, claudeCodeVersion: label(input.version), model });
  return [five && `5h ${Math.round(five.usedPct)}%`, seven && `week ${Math.round(seven.usedPct)}%`].filter(Boolean).join(" • ");
}

let raw = "";
let done = false;
function finish() {
  if (done) return;
  done = true;
  let line = "Claude";
  try {
    line = statusLine(raw);
  } catch {
    // the plain line is enough
  }
  process.stdout.write(`${line}\n`, () => process.exit(0));
}

process.on("uncaughtException", () => process.exit(0));
process.stdout.on("error", () => process.exit(0));
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  raw += chunk;
  if (raw.length > STDIN_LIMIT_CHARS) finish();
});
process.stdin.on("end", finish);
process.stdin.on("error", finish);
// The extra turn lets input that is already waiting be read first, on a machine too busy to have done so.
setTimeout(() => setImmediate(finish), STDIN_LIMIT_MS);
