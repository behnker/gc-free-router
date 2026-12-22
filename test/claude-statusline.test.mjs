// Live Claude usage from Claude Code's status line (gfr-97r): the script, the reader and the install command.
// Everything happens in temp folders; no real settings, data folder, login or router is used.
import { liveRouterCalls } from "./no-live-router.mjs"; // first: no test may reach the router on port 4010
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-statusline-"));
process.on("exit", () => fs.rmSync(ROOT, { recursive: true, force: true }));
// collectClaudeSubscription asks the `claude` command who is signed in: here there is none, and no home folder.
process.env.HOME = ROOT;
process.env.PATH = ROOT;
const { collectClaudeSubscription, saveSubscriptionCalibration } = await import("../src/accounts.mjs");
const { installStatusLine, uninstallStatusLine, readClaudeLiveBuckets, STATUSLINE_SCRIPT } = await import("../src/claude-statusline.mjs");
const { renderDashboardHtml } = await import("../src/dashboard.mjs");

const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-22T12:00:00Z");
let count = 0;
const tempDir = () => {
  const dir = path.join(ROOT, `t${(count += 1)}`);
  fs.mkdirSync(dir);
  return dir;
};
const childEnv = (dir) => ({ HOME: dir, PATH: ROOT, GC_FREEROUTER_DATA_DIR: path.join(dir, "data"), GC_CLAUDE_SETTINGS_FILE: path.join(dir, "settings.json"), GC_FREEROUTER_CONFIG_DIR: dir });
const liveFile = (dir) => path.join(dir, "data", "claude-rate-limits.json");

function runScript(dir, input) {
  const r = spawnSync(process.execPath, [STATUSLINE_SCRIPT], { input: typeof input === "string" ? input : JSON.stringify(input), env: childEnv(dir), encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^[^\n]+\n$/, "one line of text");
  return r.stdout.trim();
}
const payload = (over = {}) => ({
  session_id: "secret-session", transcript_path: "/home/someone/secret.jsonl", cwd: "/home/someone/secret-project",
  version: "2.1.90", model: { id: "claude-opus-5-5", display_name: "Opus" },
  rate_limits: { five_hour: { used_percentage: 12.34, resets_at: 1738425600 }, seven_day: { used_percentage: 43, resets_at: 1738857600 } },
  ...over,
});

// ---------------------------------------------------------------- the script

test("1. A full payload is saved with only the listed keys, for the owner only", () => {
  const dir = tempDir();
  const before = Date.now();
  assert.equal(runScript(dir, payload()), "5h 12% • week 43%");
  const { capturedAtMs, ...saved } = JSON.parse(fs.readFileSync(liveFile(dir), "utf8"));
  assert.ok(capturedAtMs >= before && capturedAtMs <= Date.now());
  assert.deepEqual(saved, {
    five_hour: { usedPct: 12.3, resetsAtMs: 1738425600000 }, seven_day: { usedPct: 43, resetsAtMs: 1738857600000 },
    claudeCodeVersion: "2.1.90", model: "Opus",
  });
  assert.equal(fs.statSync(liveFile(dir)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.join(dir, "data")), ["claude-rate-limits.json"], "no temp file stays");
});

test("2. One window alone is saved, the other is null", () => {
  const dir = tempDir();
  assert.equal(runScript(dir, payload({ rate_limits: { seven_day: { used_percentage: 5, resets_at: 1738857600 } } })), "week 5%");
  const saved = JSON.parse(fs.readFileSync(liveFile(dir), "utf8"));
  assert.equal(saved.five_hour, null);
  assert.equal(saved.seven_day.usedPct, 5);
  assert.equal(runScript(dir, payload({ rate_limits: { five_hour: { used_percentage: 0 } } })), "5h 0%");
  assert.deepEqual(JSON.parse(fs.readFileSync(liveFile(dir), "utf8")).five_hour, { usedPct: 0, resetsAtMs: null });
});

test("3. Without usable limits, or with broken input, the script exits 0 and the file stays as it was", () => {
  const dir = tempDir();
  const inputs = [
    [payload({ rate_limits: undefined }), "Opus"],
    [payload({ rate_limits: { spend_limit: { used_percentage: 80, resets_at: 1738857600 } } }), "Opus"],
    [payload({ rate_limits: { five_hour: { used_percentage: "12" }, seven_day: null } }), "Opus"],
    [payload({ rate_limits: undefined, model: undefined }), "Claude"],
    ["", "Claude"], ["not json", "Claude"], ['{"rate_limits": {"five_hour"', "Claude"], ["null", "Claude"], ["[1]", "Claude"], ["7", "Claude"],
  ];
  for (const [input, line] of inputs) assert.equal(runScript(dir, input), line);
  assert.equal(fs.existsSync(path.join(dir, "data")), false, "nothing is written");
  runScript(dir, payload());
  const saved = fs.readFileSync(liveFile(dir), "utf8");
  for (const [input] of inputs) runScript(dir, input);
  assert.equal(fs.readFileSync(liveFile(dir), "utf8"), saved);
});

test("4. Paths and terminal codes in the version or model name do not get through", () => {
  const dir = tempDir();
  const model = { display_name: "\u001b[31m/home/x\nOpus" };
  const line = runScript(dir, payload({ model, version: { a: 1 }, rate_limits: undefined }));
  assert.equal(line, "[31mhomexOpus");
  runScript(dir, payload({ model, version: { a: 1 } }));
  const text = fs.readFileSync(liveFile(dir), "utf8");
  assert.doesNotMatch(text, /secret|\/home|\\u001b/);
  assert.equal(JSON.parse(text).claudeCodeVersion, null);
});

test("5. The script ends by itself when its input stays open, and when it cannot write", async () => {
  const dir = tempDir();
  const child = spawn(process.execPath, [STATUSLINE_SCRIPT], { env: childEnv(dir), stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stdin.write(JSON.stringify(payload()));
  const giveUp = setTimeout(() => child.kill("SIGKILL"), 15_000);
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0, "it ended by itself");
  clearTimeout(giveUp);
  assert.equal(out, "5h 12% • week 43%\n");

  const blocked = tempDir();
  fs.writeFileSync(path.join(blocked, "data"), "a file where the folder should be");
  assert.equal(runScript(blocked, payload()), "5h 12% • week 43%");
});

// ---------------------------------------------------------------- the reader

const PASTE = "Ultra\nResets in 3d 0h\n72%\nFable\nUp to 50% of your weekly limit\nResets in 3d 0h\n20% of Fable limit";
async function collect({ live, pastedAgoMs, nowMs = NOW }) {
  const dir = tempDir();
  const cal = path.join(dir, "cal.json");
  const file = path.join(dir, "live.json");
  if (pastedAgoMs !== undefined) saveSubscriptionCalibration("claude", PASTE, cal, nowMs - pastedAgoMs);
  if (live !== undefined) fs.writeFileSync(file, typeof live === "string" ? live : JSON.stringify(live));
  const sub = await collectClaudeSubscription(nowMs, cal, file);
  return { sub, by: Object.fromEntries(sub.buckets.map((b) => [b.id, b])) };
}
const live = (agoMs, over = {}) => ({ capturedAtMs: NOW - agoMs, five_hour: { usedPct: 12, resetsAtMs: NOW + 2 * HOUR }, seven_day: { usedPct: 43, resetsAtMs: NOW + 50 * HOUR }, ...over });

test("6. A fresh live file is used before the paste; the paste keeps only what the live file does not cover", async () => {
  const { sub, by } = await collect({ live: live(2 * MIN), pastedAgoMs: 1 * MIN });
  assert.deepEqual(sub.buckets.map((b) => b.id), ["claude-5h", "claude-primary", "claude-fable"]);
  assert.equal(by["claude-5h"].usedPct, 12);
  assert.equal(by["claude-5h"].resetInSec, 7200);
  const week = by["claude-primary"];
  assert.deepEqual([week.name, week.usedPct, week.remainingPct, week.source, week.ageSec, week.stale], ["Ultra Weekly Limit", 43, 57, "claude-code-statusline", 120, false]);
  assert.equal(week.capturedAtIso, new Date(NOW - 2 * MIN).toISOString());
  assert.deepEqual([by["claude-fable"].source, by["claude-fable"].usedPct], ["manual-paste", 20]);
});

test("7. The live file works without any paste, and no Fable figure is made up", async () => {
  const { sub } = await collect({ live: live(0) });
  assert.deepEqual(sub.buckets.map((b) => b.name), ["5-Hour Limit", "Weekly Limit"]);
  assert.equal(sub.exactQuotaSupported, true);
  assert.match(sub.quotaNote, /Claude Code's status line/);
});

test("8. After 30 minutes a live figure is stale but still shown", async () => {
  assert.equal((await collect({ live: live(30 * MIN) })).by["claude-5h"].stale, false);
  const { by } = await collect({ live: live(31 * MIN), pastedAgoMs: 5 * HOUR });
  assert.deepEqual([by["claude-primary"].stale, by["claude-primary"].usedPct, by["claude-primary"].ageSec], [true, 43, 31 * 60]);
});

test("9. After its reset a live window is unknown, also when the file gives no reset time", async () => {
  const { by } = await collect({ live: live(10 * MIN, { five_hour: { usedPct: 90, resetsAtMs: NOW } }) });
  const five = by["claude-5h"];
  assert.deepEqual([five.usedPct, five.remainingPct, five.resetAtMs, five.rolledAfterReset, five.stale], [null, null, null, true, true]);
  assert.equal(by["claude-primary"].usedPct, 43, "the other window goes on");
  const noTime = { five_hour: { usedPct: 90, resetsAtMs: null }, seven_day: { usedPct: 43, resetsAtMs: null } };
  const later = (await collect({ live: live(5 * HOUR, noTime) })).by;
  assert.deepEqual([later["claude-5h"].usedPct, later["claude-primary"].usedPct], [null, 43]);
});

test("10. The paste is used when there is no live figure, and when it is newer than a stale one", async () => {
  for (const broken of [undefined, "not json", "null", {}, live(0, { five_hour: null, seven_day: null }), live(0, { capturedAtMs: "x" }), live(-1e18)]) {
    const { sub } = await collect({ live: broken, pastedAgoMs: HOUR });
    assert.deepEqual(sub.buckets.map((b) => [b.id, b.source, b.usedPct]), [["claude-primary", "manual-paste", 72], ["claude-fable", "manual-paste", 20]]);
  }
  assert.equal((await collect({ live: live(40 * MIN), pastedAgoMs: 5 * MIN })).by["claude-primary"].source, "manual-paste");
  assert.equal((await collect({ live: live(40 * MIN), pastedAgoMs: 50 * MIN })).by["claude-primary"].source, "claude-code-statusline");
});

test("11. What the script saves, the reader reads", () => {
  const dir = tempDir();
  const resets = Math.floor(Date.now() / 1000) + 3600;
  runScript(dir, payload({ rate_limits: { five_hour: { used_percentage: 7.5, resets_at: resets } } }));
  const [five, ...rest] = readClaudeLiveBuckets(liveFile(dir));
  assert.deepEqual([five.usedPct, five.resetAtMs, five.stale, rest.length], [7.5, resets * 1000, false, 0]);
});

// ---------------------------------------------------------------- the page

test("12. The page says where each Claude figure comes from and how old it is", async () => {
  const drawn = async (buckets) => {
    const fields = new Map();
    const listeners = {};
    const getElementById = (id) => fields.get(id) || fields.set(id, { value: "", dataset: {}, addEventListener() {} }).get(id);
    const accounts = { subscriptions: [{ provider: "claude", loggedIn: true, buckets }] };
    const fetch = async () => ({ ok: true, status: 200, json: async () => ({ accounts }) });
    const document = { getElementById, addEventListener: (type, fn) => (listeners[type] = fn), querySelector: () => null };
    vm.runInNewContext(fs.readFileSync(new URL("../public/more.js", import.meta.url), "utf8"), { document, fetch, URLSearchParams, location: { search: "" }, setInterval() {}, setTimeout, console });
    getElementById("paste-claude").value = "x";
    listeners.click({ target: { closest: (s) => (s === "[data-calibrate]" ? { dataset: { calibrate: "claude" } } : null) } });
    await new Promise((r) => setTimeout(r, 20));
    return getElementById("claude-body").innerHTML;
  };
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const bucket = (over) => ({ name: "Weekly Limit", usedPct: 43, remainingPct: 57, source: "claude-code-statusline", stale: false, ...over });
  assert.match(await drawn([bucket({ capturedAtIso: ago(2 * MIN) })]), /Live from Claude Code, 2 min ago/);
  const old = await drawn([bucket({ capturedAtIso: ago(3 * HOUR), stale: true })]);
  assert.match(old, /Not live, last from Claude Code 3 h ago/);
  // A figure that is not live has no tick (gfr-aa2).
  const mark = (html) => html.match(/icons\.svg#gc-([a-z-]+)"\/><\/svg>\d+% used/)[1];
  assert.equal(mark(old), "clock");
  assert.equal(mark(await drawn([bucket({ capturedAtIso: ago(2 * MIN) })])), "check");
  assert.equal(mark(await drawn([bucket({ capturedAtIso: ago(3 * HOUR), stale: true, usedPct: 90 })])), "warning");
  assert.match(await drawn([bucket({ source: "manual-paste", calibratedAtIso: ago(3 * HOUR) })]), /Manual snapshot, 3 h ago/);
  assert.match(await drawn([bucket({ capturedAtIso: ago(MIN), usedPct: null, remainingPct: null, stale: true })]), /Unknown since reset/);
  const html = renderDashboardHtml({});
  assert.match(html, /Live figures come from Claude Code while a Claude Code session is running/);
  assert.match(html, /Paste Claude usage/);
});

// ---------------------------------------------------------------- install, uninstall, status

const SETTINGS = '{\n    "model": "opus",\n    "env": {"A": "a, \\"b\\" } ]"},\n\n    "hooks": { "Stop": [ {"x": 1} ] }  \n}\n\n';
const settingsIn = (text) => {
  const file = path.join(tempDir(), "settings.json");
  if (text !== undefined) fs.writeFileSync(file, text, { mode: 0o640 });
  return file;
};
const OURS = { type: "command", command: `node ${STATUSLINE_SCRIPT}` };
const backups = (file) => fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".backup-"));

test("13. Install keeps every other byte and makes a backup; uninstall gives the first text back", () => {
  for (const text of [SETTINGS, '{"a":1}', '{ "a": [1, {"statusLine": 2}] }', '{\r\n\t"a": "x"\r\n}']) {
    const settingsFile = settingsIn(text);
    const r = installStatusLine({ settingsFile, nowMs: NOW });
    const now = fs.readFileSync(settingsFile, "utf8");
    assert.deepEqual(JSON.parse(now), { ...JSON.parse(text), statusLine: OURS });
    const kept = text.slice(0, text.trimEnd().length - 1).trimEnd();
    assert.ok(now.startsWith(kept), "what was there before is untouched");
    assert.equal(fs.readFileSync(r.backup, "utf8"), text);
    assert.equal(fs.statSync(settingsFile).mode & 0o777, 0o640);
    assert.equal(installStatusLine({ settingsFile }).changed, false, "a second install changes nothing");
    assert.equal(backups(settingsFile).length, 1);
    assert.equal(uninstallStatusLine({ settingsFile, nowMs: NOW }).changed, true);
    assert.equal(fs.readFileSync(settingsFile, "utf8"), text);
    assert.equal(backups(settingsFile).length, 2, "a backup is never written over");
  }
});

test("14. Install works without a settings file and with an empty one", () => {
  for (const text of [undefined, "{}", "{\n}\n"]) {
    const settingsFile = settingsIn(text);
    assert.equal(installStatusLine({ settingsFile }).ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), { statusLine: OURS });
    uninstallStatusLine({ settingsFile });
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), {});
  }
});

test("15. Another status line is left alone; --force replaces only that value", () => {
  const text = '{\n  "statusLine": {"type": "command", "command": "~/mine.sh"},\n  "b": 2\n}\n';
  const settingsFile = settingsIn(text);
  assert.equal(installStatusLine({ settingsFile }).ok, false);
  assert.equal(uninstallStatusLine({ settingsFile }).ok, false);
  assert.equal(fs.readFileSync(settingsFile, "utf8"), text);
  assert.deepEqual(backups(settingsFile), []);
  assert.equal(installStatusLine({ settingsFile, force: true }).replaced.command, "~/mine.sh");
  assert.equal(fs.readFileSync(settingsFile, "utf8"), text.replace('{"type": "command", "command": "~/mine.sh"}', JSON.stringify(OURS)));
  uninstallStatusLine({ settingsFile });
  assert.equal(fs.readFileSync(settingsFile, "utf8"), '{\n  "b": 2\n}\n');
});

test("16. Settings that are not a JSON object are refused unchanged; a linked file stays a link; a path with a space is quoted", () => {
  for (const text of ["{ broken", "[]", "null", ""]) {
    const settingsFile = settingsIn(text);
    assert.throws(() => installStatusLine({ settingsFile }), /nothing was changed/);
    assert.equal(fs.readFileSync(settingsFile, "utf8"), text);
  }
  const real = settingsIn('{"a":1}');
  const link = path.join(tempDir(), "settings.json");
  fs.symlinkSync(real, link);
  const { command } = installStatusLine({ settingsFile: link, scriptPath: "/a b/it's.mjs" });
  assert.equal(command, `node '/a b/it'\\''s.mjs'`);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(real, "utf8")).statusLine.command, command);
});

test("17. The command: install, status with the age of the figures, refusal with exit 1, usage with exit 2", () => {
  const dir = tempDir();
  const gc = (...args) => spawnSync(process.execPath, [CLI, "claude-statusline", ...args], { env: childEnv(dir), encoding: "utf8", timeout: 20_000 });
  assert.match(gc("status").stdout, /not installed[\s\S]*none yet/);
  assert.match(gc("install").stdout, /^Installed in /);
  runScript(dir, payload({ rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 } } }));
  const status = JSON.parse(gc("status", "--json").stdout);
  assert.deepEqual([status.state, status.liveAgeSec < 60, status.buckets[0].usedPct], ["on", true, 12]);
  assert.match(gc("status").stdout, /: installed[\s\S]*less than a minute ago[\s\S]*5-Hour Limit: 12% used/);
  assert.match(gc("uninstall").stdout, /^Removed from /);
  fs.writeFileSync(path.join(dir, "settings.json"), '{"statusLine":{"type":"command","command":"mine"}}');
  const refused = gc("install");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /another status line[\s\S]*--force/);
  assert.equal(gc("nonsense").status, 2);
});

test("19. A session that was idle does not put its older figures in the place of newer ones", () => {
  const [reset5, reset7] = [1738425600, 1738857600];
  const send = (dir, five, seven, [r5, r7] = [reset5, reset7]) => {
    const window = (used, at) => (used === null ? undefined : { used_percentage: used, resets_at: at });
    const line = runScript(dir, payload({ rate_limits: { five_hour: window(five, r5), seven_day: window(seven, r7) } }));
    const saved = JSON.parse(fs.readFileSync(liveFile(dir), "utf8"));
    return [line, saved.five_hour?.usedPct ?? null, saved.seven_day?.usedPct ?? null];
  };
  const dir = tempDir();
  assert.deepEqual(send(dir, 60, 43), ["5h 60% • week 43%", 60, 43]);
  // The older session changes nothing, and does not make the figures look fresh.
  const aged = { ...JSON.parse(fs.readFileSync(liveFile(dir), "utf8")), capturedAtMs: 1738420000000 };
  fs.writeFileSync(liveFile(dir), JSON.stringify(aged));
  assert.deepEqual(send(dir, 20, 40), ["5h 60% • week 43%", 60, 43]);
  assert.deepEqual(send(dir, 20, null), ["5h 60%", 60, 43]);
  assert.deepEqual(send(dir, 99, 99, [reset5 - 5 * 3600, reset7 - 7 * 86400]), ["5h 60% • week 43%", 60, 43], "from before the last reset");
  assert.equal(JSON.parse(fs.readFileSync(liveFile(dir), "utf8")).capturedAtMs, 1738420000000);
  // Each limit for itself; the same figure again counts as seen now; a reset time may differ by a second.
  assert.deepEqual(send(dir, 61, 40), ["5h 61% • week 43%", 61, 43]);
  assert.ok(JSON.parse(fs.readFileSync(liveFile(dir), "utf8")).capturedAtMs > 1738420000000);
  assert.deepEqual(send(dir, 62, 44, [reset5 - 1, reset7 + 1]), ["5h 62% • week 44%", 62, 44]);
  // After a reset the lower figure is the newer one.
  assert.deepEqual(send(dir, 3, 44, [reset5 + 5 * 3600, reset7]), ["5h 3% • week 44%", 3, 44]);
  // A damaged file is replaced.
  for (const broken of ["not json", "null", '{"five_hour":{"usedPct":"99","resetsAtMs":1738425600000}}']) {
    fs.writeFileSync(liveFile(dir), broken);
    assert.deepEqual(send(dir, 5, 6), ["5h 5% • week 6%", 5, 6]);
  }
});

test("18. No test tried to reach the router in use on port 4010", () => {
  assert.deepEqual(liveRouterCalls(), []);
});
