// src/claude-statusline.mjs — Live Claude usage from Claude Code's status line: reads the figures that
// scripts/claude-statusline.mjs saves, and switches that script on and off in Claude Code's settings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatCountdown } from "./ledger.mjs";

export const DEFAULT_CLAUDE_LIVE_FILE = path.join(
  process.env.GC_FREEROUTER_DATA_DIR || path.join(os.homedir(), ".local", "share", "gc-freerouter"),
  "claude-rate-limits.json"
);
export const DEFAULT_CLAUDE_SETTINGS_FILE =
  process.env.GC_CLAUDE_SETTINGS_FILE || path.join(os.homedir(), ".claude", "settings.json");
export const STATUSLINE_SCRIPT = fileURLToPath(new URL("../scripts/claude-statusline.mjs", import.meta.url));

const LIVE_STALE_AFTER_MS = 30 * 60 * 1000;
// The seven-day window is the plan's weekly limit, so it takes the place of that bucket from a paste.
const LIVE_WINDOWS = [
  { key: "five_hour", id: "claude-5h", name: "5-Hour Limit", window: "5h", cycleMs: 5 * 3600 * 1000 },
  { key: "seven_day", id: "claude-primary", name: "Weekly Limit", window: "weekly", cycleMs: 7 * 24 * 3600 * 1000 },
];

// ---------------------------------------------------------------- the live figures

export function readClaudeLiveBuckets(filePath = DEFAULT_CLAUDE_LIVE_FILE, nowMs = Date.now()) {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
  const capturedAtMs = saved?.capturedAtMs;
  if (!Number.isFinite(capturedAtMs) || capturedAtMs <= 0 || capturedAtMs > 8.64e15) return [];
  const ageMs = Math.max(0, nowMs - capturedAtMs);
  return LIVE_WINDOWS.flatMap(({ key, id, name, window, cycleMs }) => {
    const w = saved[key];
    if (!Number.isFinite(w?.usedPct)) return [];
    const savedResetMs = Number.isFinite(w.resetsAtMs) ? w.resetsAtMs : null;
    // Without a reset time, a figure older than the whole window is from an earlier one.
    const hasReset = savedResetMs ? nowMs >= savedResetMs : ageMs >= cycleMs;
    const usedPct = hasReset ? null : Math.min(100, Math.max(0, w.usedPct));
    const resetAtMs = hasReset ? null : savedResetMs; // when the next window ends is not known
    const resetInSec = resetAtMs ? Math.ceil((resetAtMs - nowMs) / 1000) : null;
    return [{
      id,
      name,
      window,
      usedPct,
      remainingPct: usedPct == null ? null : Number((100 - usedPct).toFixed(1)),
      resetAtMs,
      resetAtIso: resetAtMs ? new Date(resetAtMs).toISOString() : null,
      resetInSec,
      resetInHuman: resetInSec ? formatCountdown(resetInSec) : null,
      dayOfCycle: null,
      note: hasReset ? "Reset passed; the next answer in Claude Code brings the new figure" : null,
      rolledAfterReset: hasReset,
      stale: hasReset || ageMs > LIVE_STALE_AFTER_MS,
      source: "claude-code-statusline",
      capturedAtIso: new Date(capturedAtMs).toISOString(),
      ageSec: Math.round(ageMs / 1000),
    }];
  });
}

/**
 * The live figure wins for each limit it covers; a paste fills the rest. One exception: a paste made after a live
 * figure that has gone stale is newer, so it is shown. Without it, pasting would do nothing once the script is off.
 */
export function mergeClaudeBuckets(live, pasted) {
  const pastedById = new Map(pasted.map((b) => [b.id, b]));
  const covered = live.map((b) => {
    const paste = pastedById.get(b.id);
    if (!paste) return b;
    pastedById.delete(b.id);
    const pasteIsNewer = b.stale && paste.usedPct != null && paste.ageSec != null && paste.ageSec < b.ageSec;
    return pasteIsNewer ? paste : { ...b, name: paste.name };
  });
  return [...covered, ...pastedById.values()];
}

// ---------------------------------------------------------------- on and off in Claude Code's settings

function scriptCommand(scriptPath) {
  const safe = /^[\w@%+=:,./-]+$/.test(scriptPath);
  return `node ${safe ? scriptPath : `'${scriptPath.replace(/'/g, `'\\''`)}'`}`;
}

function readSettings(settingsFile) {
  let text;
  try {
    text = fs.readFileSync(settingsFile, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { text: null, settings: {} };
    throw err;
  }
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (err) {
    throw new Error(`${settingsFile} is not valid JSON (${err.message}); nothing was changed`);
  }
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error(`${settingsFile} does not hold a JSON object; nothing was changed`);
  }
  return { text, settings };
}

// Where each top-level member of a valid JSON object starts and ends in its text.
function topLevelMembers(text) {
  const members = [];
  let depth = 0;
  let member = null;
  let lastSolid = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (/\s/.test(c)) continue;
    if (depth === 1 && (c === "," || c === "}")) {
      if (member) members.push({ ...member, end: lastSolid });
      member = null;
      if (c === "}") break;
      continue;
    }
    if (c === '"') {
      const start = i;
      for (i += 1; text[i] !== '"'; i += 1) if (text[i] === "\\") i += 1;
      if (depth === 1 && !member) member = { key: JSON.parse(text.slice(start, i + 1)), start, valueStart: null };
      else if (depth === 1 && member.valueStart === null) member.valueStart = start;
    } else {
      if (depth === 1 && member && member.valueStart === null && c !== ":") member.valueStart = i;
      if (c === "{" || c === "[") depth += 1;
      else if (c === "}" || c === "]") depth -= 1;
    }
    lastSolid = i + 1;
  }
  return members;
}

// The settings text with statusLine set to `value`, or without it when `value` is undefined. Every other byte stays.
function editStatusLine(text, settings, value) {
  const wanted = { ...settings };
  if (value === undefined) delete wanted.statusLine;
  else wanted.statusLine = value;
  const plain = `${JSON.stringify(wanted, null, 2)}\n`;
  if (text === null) return plain;

  const members = topLevelMembers(text);
  const at = members.findLastIndex((m) => m.key === "statusLine");
  let edited;
  if (at >= 0 && value !== undefined) {
    edited = text.slice(0, members[at].valueStart) + JSON.stringify(value) + text.slice(members[at].end);
  } else if (at >= 0) {
    const from = at > 0 ? members[at - 1].end : members[at].start;
    const to = at > 0 || members.length === 1 ? members[at].end : members[at + 1].start;
    edited = text.slice(0, from) + text.slice(to);
  } else if (members.length > 0) {
    const first = members[0].start;
    const gap = text.slice(text.indexOf("{") + 1, first);
    const end = members.at(-1).end;
    edited = `${text.slice(0, end)},${gap}"statusLine": ${JSON.stringify(value)}${text.slice(end)}`;
  } else {
    return plain;
  }
  // A shape this does not know, such as a key given twice, is written out whole instead.
  try {
    if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(wanted)) return edited;
  } catch {
    // fall through
  }
  return plain;
}

// A linked settings file stays a link: the file it points at is the one that changes.
function writeSettings(settingsFile, text, nowMs) {
  let target = settingsFile;
  let mode = 0o600;
  let backup = null;
  if (fs.existsSync(settingsFile)) {
    target = fs.realpathSync(settingsFile);
    mode = fs.statSync(target).mode & 0o777;
    const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, "-");
    for (let n = 0; backup === null; n += 1) {
      const name = `${settingsFile}.backup-${stamp}${n ? `-${n}` : ""}`;
      try {
        fs.copyFileSync(target, name, fs.constants.COPYFILE_EXCL);
        backup = name;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
  } else {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true, mode: 0o700 });
  }
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  return backup;
}

function lookAt(settings, scriptPath) {
  const command = scriptCommand(scriptPath);
  const current = settings.statusLine;
  const state = current == null ? "off" : current.type === "command" && current.command === command ? "on" : "other";
  return { command, current: current ?? null, state };
}

export function installStatusLine({ settingsFile = DEFAULT_CLAUDE_SETTINGS_FILE, scriptPath = STATUSLINE_SCRIPT, force = false, nowMs = Date.now() } = {}) {
  const { text, settings } = readSettings(settingsFile);
  const { command, current, state } = lookAt(settings, scriptPath);
  if (state === "on") return { ok: true, changed: false, settingsFile, command, backup: null, replaced: null };
  if (state === "other" && !force) return { ok: false, changed: false, settingsFile, command, current };
  const backup = writeSettings(settingsFile, editStatusLine(text, settings, { type: "command", command }), nowMs);
  return { ok: true, changed: true, settingsFile, command, backup, replaced: current };
}

export function uninstallStatusLine({ settingsFile = DEFAULT_CLAUDE_SETTINGS_FILE, scriptPath = STATUSLINE_SCRIPT, nowMs = Date.now() } = {}) {
  const { text, settings } = readSettings(settingsFile);
  const { command, current, state } = lookAt(settings, scriptPath);
  if (state === "off") return { ok: true, changed: false, settingsFile, command, backup: null };
  if (state === "other") return { ok: false, changed: false, settingsFile, command, current };
  const backup = writeSettings(settingsFile, editStatusLine(text, settings, undefined), nowMs);
  return { ok: true, changed: true, settingsFile, command, backup };
}

export function statusLineStatus({ settingsFile = DEFAULT_CLAUDE_SETTINGS_FILE, scriptPath = STATUSLINE_SCRIPT, liveFile = DEFAULT_CLAUDE_LIVE_FILE, nowMs = Date.now() } = {}) {
  const { command, current, state } = lookAt(readSettings(settingsFile).settings, scriptPath);
  const buckets = readClaudeLiveBuckets(liveFile, nowMs);
  return { state, settingsFile, command, current, liveFile, liveAgeSec: buckets[0]?.ageSec ?? null, buckets };
}
