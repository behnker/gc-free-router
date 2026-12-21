// src/accounts.mjs — Live Subscription Quotas (Antigravity/Gemini, Claude Max, ChatGPT/Codex),
// Gas City .gc/usage.jsonl aggregator, and OpenRouter live credit balance & spend poller.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { formatCountdown } from "./ledger.mjs";

const execFileAsync = promisify(execFile);

const FIVE_HOURS_MS = 5 * 3600 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

export const DEFAULT_CALIBRATION_FILE =
  process.env.GC_SUBSCRIPTION_CALIBRATION_FILE ||
  path.join(
    os.homedir(),
    ".local",
    "share",
    "gc-freerouter",
    "subscription-calibration.json"
  );

function parseResetClause(text, nowMs = Date.now()) {
  const rel = text.match(/resets?\s+in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i);
  if (rel && (rel[1] || rel[2] || rel[3])) {
    const d = Number(rel[1] || 0);
    const h = Number(rel[2] || 0);
    const m = Number(rel[3] || 0);
    const deltaMs = ((d * 24 + h) * 60 + m) * 60 * 1000;
    if (deltaMs > 0) return nowMs + deltaMs;
  }
  const clock = text.match(/resets?\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (clock) {
    let hr = Number(clock[1]);
    const min = Number(clock[2] || 0);
    const ampm = (clock[3] || "").toUpperCase();
    if (ampm === "PM" && hr < 12) hr += 12;
    if (ampm === "AM" && hr === 12) hr = 0;
    const dt = new Date(nowMs);
    dt.setHours(hr, min, 0, 0);
    if (dt.getTime() <= nowMs) dt.setDate(dt.getDate() + 1);
    return dt.getTime();
  }
  return null;
}

/**
 * Parse Anthropic Claude usage text (claude.ai -> Settings -> Usage or `/usage`).
 * Strictly rejects OpenAI ChatGPT / Codex telemetry so tool statuses never mix.
 */
export function formatSubscriptionBucket(b) {
  const w = b || {};
  const reset = w.resetInHuman ? ` (resets in ${w.resetInHuman})` : "";
  if (w.usedPct == null || w.remainingPct == null) {
    return `unknown since reset${reset}`;
  }
  return `${w.usedPct}% used • ${w.remainingPct}% left${reset}`;
}

export function parseClaudeUsageText(rawText, nowMs = Date.now()) {
  const raw = String(rawText || "").trim();
  if (!raw) throw new Error("Empty Claude usage text");
  if (
    /shared across all of chatgpt|\bcodex\b/i.test(raw) &&
    !/\b(?:ultra|fable|claude|sonnet|opus|max)\b/i.test(raw)
  ) {
    throw new Error(
      "Tool mismatch: ChatGPT/Codex usage text cannot be applied to Anthropic Claude telemetry"
    );
  }
  const buckets = [];
  const fableSplit = raw.split(/\n\s*Fable\s*\n/i);
  const primarySection = fableSplit[0];
  const fableSection = fableSplit.length > 1 ? fableSplit.slice(1).join("\n") : "";

  const planMatch = primarySection.match(/\b(Ultra|Max|Pro)\b/i);
  const planLabel = planMatch ? planMatch[1] : "Plan";
  const primaryPctMatch = primarySection.match(/(\d+(?:\.\d+)?)\s*%\s*(left|remaining|used)?/i);
  if (primaryPctMatch) {
    const val = Math.min(100, Math.max(0, Number(primaryPctMatch[1])));
    const isLeft = /^(?:left|remaining)$/i.test(primaryPctMatch[2] || "");
    const usedPct = isLeft ? Number((100 - val).toFixed(1)) : val;
    const remainingPct = Number((100 - usedPct).toFixed(1));
    const dayMatch = primarySection.match(/day\s+\d+\s+of\s+\d+/i);
    const paceLine = primarySection
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /on track|behind|pace|room to spare/i.test(l));
    buckets.push({
      id: "claude-primary",
      name: `${planLabel} Weekly Limit`,
      window: "weekly",
      cycleMs: SEVEN_DAYS_MS,
      usedPct,
      remainingPct,
      resetAtMs: parseResetClause(primarySection, nowMs),
      dayOfCycle: dayMatch ? dayMatch[0] : null,
      note: paceLine || null,
    });
  }

  if (fableSection) {
    // Match the explicit usage percentage line (e.g. "20% of Fable limit"), ignoring the "Up to 50% of your weekly limit" descriptor line.
    const fableLines = fableSection
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => !/^up to\s+\d+%/i.test(l));
    const fableClean = fableLines.join("\n");
    const fPctMatch = fableClean.match(/(\d+(?:\.\d+)?)\s*%\s*(?:of\s+fable\s+limit|(left|remaining|used))?/i);
    if (fPctMatch) {
      const val = Math.min(100, Math.max(0, Number(fPctMatch[1])));
      const isLeft = /^(?:left|remaining)$/i.test(fPctMatch[2] || "");
      const usedPct = isLeft ? Number((100 - val).toFixed(1)) : val;
      const remainingPct = Number((100 - usedPct).toFixed(1));
      const capLine = fableSection
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => /^up to\s+\d+%/i.test(l));
      const dayMatch = fableSection.match(/day\s+\d+\s+of\s+\d+/i);
      buckets.push({
        id: "claude-fable",
        name: "Fable Limit",
        window: "fable-weekly",
        cycleMs: SEVEN_DAYS_MS,
        usedPct,
        remainingPct,
        resetAtMs: parseResetClause(fableSection, nowMs) || buckets[0]?.resetAtMs || null,
        dayOfCycle: dayMatch ? dayMatch[0] : buckets[0]?.dayOfCycle || null,
        note: capLine || "Dedicated Fable sub-limit",
      });
    }
  }

  if (!buckets.length) {
    throw new Error("Could not parse any Anthropic Claude usage percentage from text");
  }
  return {
    provider: "claude",
    toolScope: "anthropic-claude",
    planLabel,
    calibratedAtMs: nowMs,
    calibratedAtIso: new Date(nowMs).toISOString(),
    buckets,
  };
}

/**
 * Parse OpenAI ChatGPT / Codex usage text (chatgpt.com / Codex `/status`).
 * Strictly rejects Anthropic Claude telemetry so tool statuses never mix.
 */
export function parseCodexUsageText(rawText, nowMs = Date.now()) {
  const raw = String(rawText || "").trim();
  if (!raw) throw new Error("Empty ChatGPT/Codex usage text");
  if (
    /\b(?:fable|claude|sonnet|opus)\b/i.test(raw) &&
    !/\b(?:chatgpt|codex)\b|5-hour limit/i.test(raw)
  ) {
    throw new Error(
      "Tool mismatch: Anthropic Claude usage text cannot be applied to OpenAI ChatGPT/Codex telemetry"
    );
  }
  const buckets = [];
  const parseBlock = (id, name, window, cycleMs, blockText) => {
    if (!blockText) return;
    const pctMatch = blockText.match(/(\d+(?:\.\d+)?)\s*%\s*(left|remaining|used)?/i);
    if (!pctMatch) return;
    const val = Math.min(100, Math.max(0, Number(pctMatch[1])));
    const mode = (pctMatch[2] || "used").toLowerCase();
    const remainingPct = mode === "used" ? Number((100 - val).toFixed(1)) : val;
    const usedPct = Number((100 - remainingPct).toFixed(1));
    buckets.push({
      id,
      name,
      window,
      cycleMs,
      usedPct,
      remainingPct,
      resetAtMs: parseResetClause(blockText, nowMs),
      note: "Shared across ChatGPT and Codex (OpenAI only)",
    });
  };

  const fiveIdx = raw.search(/5-hour\s+limit/i);
  const weekIdx = raw.search(/weekly\s+limit/i);
  if (fiveIdx >= 0) {
    const end = weekIdx > fiveIdx ? weekIdx : raw.length;
    parseBlock("codex-5h", "5-Hour Limit", "5h", FIVE_HOURS_MS, raw.slice(fiveIdx, end));
  }
  if (weekIdx >= 0) {
    const end = fiveIdx > weekIdx ? fiveIdx : raw.length;
    parseBlock("codex-weekly", "Weekly Limit", "weekly", SEVEN_DAYS_MS, raw.slice(weekIdx, end));
  }
  if (!buckets.length) {
    parseBlock("codex-primary", "Usage Limit", "5h", FIVE_HOURS_MS, raw);
  }
  if (!buckets.length) {
    throw new Error("Could not parse any OpenAI ChatGPT/Codex usage percentage from text");
  }
  return {
    provider: "codex",
    toolScope: "openai-chatgpt-codex",
    scopeNote: "Shared across ChatGPT and Codex (OpenAI only)",
    calibratedAtMs: nowMs,
    calibratedAtIso: new Date(nowMs).toISOString(),
    buckets,
  };
}

export function loadSubscriptionCalibration(filePath = DEFAULT_CALIBRATION_FILE) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
  } catch {
    return {};
  }
}

export function saveSubscriptionCalibration(
  provider,
  rawText,
  filePath = DEFAULT_CALIBRATION_FILE,
  nowMs = Date.now()
) {
  const key = String(provider || "").toLowerCase();
  if (key !== "claude" && key !== "codex") {
    throw new Error("provider must be 'claude' or 'codex'");
  }
  const parsed =
    key === "claude"
      ? parseClaudeUsageText(rawText, nowMs)
      : parseCodexUsageText(rawText, nowMs);
  const current = loadSubscriptionCalibration(filePath);
  current[key] = parsed;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return parsed;
}

export function hydrateCalibratedBuckets(calEntry, nowMs = Date.now()) {
  if (!calEntry || !Array.isArray(calEntry.buckets)) return [];
  const calibratedAtMs = Number(calEntry.calibratedAtMs || 0);
  const ageSec = calibratedAtMs > 0 ? Math.max(0, Math.round((nowMs - calibratedAtMs) / 1000)) : null;
  const source = "manual-paste";
  const calibratedAtIso = calEntry.calibratedAtIso || (calibratedAtMs > 0 ? new Date(calibratedAtMs).toISOString() : null);
  return calEntry.buckets.map((b) => {
    let resetAtMs = Number.isFinite(b.resetAtMs) ? b.resetAtMs : null;
    let usedPct = Number(b.usedPct ?? 0);
    let remainingPct = Number(b.remainingPct ?? 100);
    let rolledAfterReset = false;
    let stale = false;
    const cycleMs = Number(b.cycleMs || SEVEN_DAYS_MS);
    if (resetAtMs && nowMs >= resetAtMs) {
      const cycles = Math.floor((nowMs - resetAtMs) / cycleMs) + 1;
      resetAtMs += cycles * cycleMs;
      usedPct = null;
      remainingPct = null;
      rolledAfterReset = true;
      stale = true;
    }
    const resetInSec =
      resetAtMs && resetAtMs > nowMs ? Math.ceil((resetAtMs - nowMs) / 1000) : null;
    return {
      id: b.id,
      name: b.name,
      window: b.window,
      usedPct,
      remainingPct,
      resetAtMs,
      resetAtIso: resetAtMs ? new Date(resetAtMs).toISOString() : null,
      resetInSec,
      resetInHuman: resetInSec ? formatCountdown(resetInSec) : null,
      dayOfCycle: rolledAfterReset ? "new cycle" : b.dayOfCycle || null,
      note: rolledAfterReset
        ? "Reset passed – current figure unknown; paste usage again"
        : b.note || null,
      rolledAfterReset,
      stale,
      source,
      calibratedAtIso,
      ageSec,
    };
  });
}

function resolveBinary(candidates) {
  for (const p of candidates) {
    if (p.startsWith("/") && fs.existsSync(p)) return p;
  }
  return candidates[candidates.length - 1];
}

function walkRecentJsonlFiles(rootDir, minMtimeMs, maxFiles = 120) {
  const results = [];
  function visit(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(full);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= minMtimeMs) {
            results.push({ path: full, mtimeMs: st.mtimeMs });
          }
        } catch {
          // ignore race
        }
      }
    }
  }
  visit(rootDir);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, maxFiles).map((r) => r.path);
}

export async function collectAntigravitySubscription(
  nowMs = Date.now(),
  prevAgy = null
) {
  const bin = resolveBinary([
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "agy",
  ]);
  const tokenFile = path.join(
    os.homedir(),
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token"
  );
  try {
    const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
      timeout: 35000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim());
    const rawGroups = parsed?.command?.data?.groups || [];
    const groups = rawGroups.map((g) => {
      const isInternal3p = /claude|gpt/i.test(g.name || "");
      return {
        name: g.name,
        displayName: isInternal3p
          ? "AGY Built-in 3P Pool (inside Antigravity only)"
          : g.name,
        toolScope: isInternal3p ? "antigravity-internal-3p" : "antigravity-gemini",
        description: isInternal3p
          ? "Antigravity IDE's hosted 3P allowance — separate from your direct Anthropic Claude and OpenAI ChatGPT/Codex subscriptions."
          : g.description || "",
        buckets: (g.buckets || []).map((b) => {
        const remFrac =
          typeof b.remaining_fraction === "number" ? b.remaining_fraction : null;
        const remainingPct =
          remFrac !== null ? Number((remFrac * 100).toFixed(1)) : null;
        const resetAtMs = b.reset_time ? Date.parse(b.reset_time) : null;
        const resetInSec =
          resetAtMs && resetAtMs > nowMs
            ? Math.ceil((resetAtMs - nowMs) / 1000)
            : null;
        return {
          id: b.id,
          name: b.name,
          window: b.window,
          disabled: Boolean(b.disabled),
          remainingPct,
          usedPct:
            remainingPct !== null
              ? Number(Math.max(0, 100 - remainingPct).toFixed(1))
              : null,
          resetAtIso: b.reset_time || null,
          resetAtMs: Number.isFinite(resetAtMs) ? resetAtMs : null,
          resetInSec,
          resetInHuman: resetInSec ? formatCountdown(resetInSec) : null,
          description: b.description || "",
        };
        }),
      };
    });
    return {
      provider: "antigravity",
      toolScope: "google-antigravity",
      label: "Google AI / Antigravity (agy)",
      installed: true,
      loggedIn: groups.length > 0,
      exactQuotaSupported: true,
      groups,
    };
  } catch (err) {
    const installed =
      (bin !== "agy" && fs.existsSync(bin)) || prevAgy?.installed === true;
    const loggedIn =
      fs.existsSync(tokenFile) || prevAgy?.loggedIn === true;
    const groups =
      prevAgy?.groups && prevAgy.groups.length > 0 ? prevAgy.groups : [];
    return {
      provider: "antigravity",
      toolScope: "google-antigravity",
      label: "Google AI / Antigravity (agy)",
      installed,
      loggedIn,
      exactQuotaSupported: true,
      error: err.message,
      stale: groups.length > 0,
      groups,
    };
  }
}

export async function collectClaudeSubscription(
  nowMs = Date.now(),
  calibrationFile = DEFAULT_CALIBRATION_FILE
) {
  const bin = resolveBinary([
    path.join(os.homedir(), ".local", "bin", "claude"),
    "/usr/local/bin/claude",
    "claude",
  ]);
  let auth = { loggedIn: false, subscriptionType: null, planTier: null };
  let installed = true;
  try {
    const { stdout } = await execFileAsync(bin, ["auth", "status"], {
      timeout: 4000,
      maxBuffer: 512 * 1024,
    });
    auth = JSON.parse(stdout.trim());
  } catch {
    installed = fs.existsSync(path.join(os.homedir(), ".claude"));
  }

  const cal = loadSubscriptionCalibration(calibrationFile)?.claude || null;
  const calibratedAtMs = Number(cal?.calibratedAtMs || 0);
  const buckets = hydrateCalibratedBuckets(cal, nowMs);

  // Scan local Claude project JSONL logs modified in last 7 days for 5h, 7d & post-calibration burn
  const projectsDir =
    auth.projectsDirectory || path.join(os.homedir(), ".claude", "projects");
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const files = walkRecentJsonlFiles(projectsDir, cutoff7d, 80);

  const burn = {
    turns5h: 0,
    tokensIn5h: 0,
    tokensOut5h: 0,
    cacheRead5h: 0,
    turns7d: 0,
    tokensIn7d: 0,
    tokensOut7d: 0,
    cacheRead7d: 0,
    turnsSinceSync: 0,
    tokensOutSinceSync: 0,
  };

  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('"usage"')) continue;
      try {
        const obj = JSON.parse(line);
        const ts = obj.timestamp ? Date.parse(obj.timestamp) : 0;
        if (!ts || ts < cutoff7d) continue;
        const u = obj?.message?.usage || obj?.usage;
        if (!u) continue;
        const tin = Number(u.input_tokens || 0);
        const tout = Number(u.output_tokens || 0);
        const cread = Number(u.cache_read_input_tokens || 0);
        if (tin === 0 && tout === 0 && cread === 0) continue;

        burn.turns7d += 1;
        burn.tokensIn7d += tin;
        burn.tokensOut7d += tout;
        burn.cacheRead7d += cread;
        if (ts >= cutoff5h) {
          burn.turns5h += 1;
          burn.tokensIn5h += tin;
          burn.tokensOut5h += tout;
          burn.cacheRead5h += cread;
        }
        if (calibratedAtMs > 0 && ts > calibratedAtMs) {
          burn.turnsSinceSync += 1;
          burn.tokensOutSinceSync += tout;
        }
      } catch {
        // skip malformed line
      }
    }
  }

  return {
    provider: "claude",
    toolScope: "anthropic-claude",
    label: "Anthropic Claude (Ultra & Fable)",
    installed,
    loggedIn: Boolean(auth.loggedIn),
    authMethod: auth.authMethod || null,
    subscriptionType: auth.subscriptionType || null,
    planTier: auth.planTier || null,
    planLabel: cal?.planLabel || null,
    loginExpiresAt: auth.loginExpiresAt || null,
    exactQuotaSupported: buckets.length > 0,
    calibratedAtIso: cal?.calibratedAtIso || null,
    buckets,
    quotaNote:
      buckets.length > 0
        ? `Anthropic Claude only (Ultra & Fable) • synced ${cal.calibratedAtIso}`
        : "Paste claude.ai Settings -> Usage (or '/usage') to track Ultra & Fable % bars",
    localBurn: burn,
  };
}

export async function collectCodexSubscription(
  nowMs = Date.now(),
  calibrationFile = DEFAULT_CALIBRATION_FILE
) {
  const bin = resolveBinary([
    "/usr/local/bin/codex",
    path.join(os.homedir(), ".local", "bin", "codex"),
    "codex",
  ]);
  let loggedIn = false;
  let authMode = null;
  let installed = true;
  try {
    const { stdout, stderr } = await execFileAsync(bin, ["login", "status"], {
      timeout: 4000,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    if (/logged in/i.test(combined)) {
      loggedIn = true;
      authMode = /chatgpt/i.test(combined) ? "ChatGPT Subscription" : combined;
    }
  } catch {
    installed = fs.existsSync(path.join(os.homedir(), ".codex"));
  }

  const cal = loadSubscriptionCalibration(calibrationFile)?.codex || null;
  const calibratedAtMs = Number(cal?.calibratedAtMs || 0);

  const sessionsDir = path.join(os.homedir(), ".codex", "sessions");
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const files = walkRecentJsonlFiles(sessionsDir, cutoff7d, 80);

  let sessions5h = 0;
  let sessions7d = 0;
  let sessionsSinceSync = 0;
  let tokens7d = 0;
  let tokens5h = 0;
  let latestPrimaryWindow = null;
  let latestSecondaryWindow = null;
  let latestRateLimitTs = 0;

  for (const file of files) {
    let st;
    let text;
    try {
      st = fs.statSync(file);
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    sessions7d += 1;
    if (st.mtimeMs >= cutoff5h) sessions5h += 1;
    if (calibratedAtMs > 0 && st.mtimeMs > calibratedAtMs) sessionsSinceSync += 1;

    let sessionMaxTotal = 0;
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('"token_count"')) continue;
      try {
        const obj = JSON.parse(line);
        const ts = obj?.timestamp ? Date.parse(obj.timestamp) : st.mtimeMs;
        const tot = Number(obj?.payload?.info?.total_token_usage?.total_tokens || 0);
        if (tot > sessionMaxTotal) sessionMaxTotal = tot;
        const rl = obj?.payload?.rate_limits;
        if (rl?.primary && typeof rl.primary.used_percent === "number" && ts >= latestRateLimitTs) {
          latestRateLimitTs = ts;
          latestPrimaryWindow = rl.primary;
          latestSecondaryWindow = rl.secondary || null;
        }
      } catch {
        // ignore
      }
    }
    tokens7d += sessionMaxTotal;
    if (st.mtimeMs >= cutoff5h) tokens5h += sessionMaxTotal;
  }

  let buckets = [];
  let sourceLabel = null;
  if (latestPrimaryWindow && latestRateLimitTs > calibratedAtMs) {
    const mk = (id, name, w) => {
      if (!w || typeof w.used_percent !== "number") return null;
      const usedPct = Number(Math.min(100, Math.max(0, w.used_percent)).toFixed(1));
      const remainingPct = Number((100 - usedPct).toFixed(1));
      const resetAtMs = w.resets_at ? Number(w.resets_at) * 1000 : null;
      const resetInSec = resetAtMs && resetAtMs > nowMs ? Math.ceil((resetAtMs - nowMs) / 1000) : null;
      return {
        id,
        name,
        window: w.window_minutes && w.window_minutes >= 1440 ? "weekly" : "5h",
        usedPct,
        remainingPct,
        resetAtMs,
        resetAtIso: resetAtMs ? new Date(resetAtMs).toISOString() : null,
        resetInSec,
        resetInHuman: resetInSec ? formatCountdown(resetInSec) : null,
        note: "Shared across ChatGPT and Codex (live Codex JSONL)",
      };
    };
    buckets = [mk("codex-5h", "5-Hour Limit", latestPrimaryWindow), mk("codex-weekly", "Weekly Limit", latestSecondaryWindow)].filter(Boolean);
    sourceLabel = "Live window from Codex session telemetry";
  } else {
    buckets = hydrateCalibratedBuckets(cal, nowMs);
    if (buckets.length) {
      sourceLabel = `Shared across ChatGPT and Codex (OpenAI only) • synced ${cal.calibratedAtIso}`;
    }
  }

  return {
    provider: "codex",
    toolScope: "openai-chatgpt-codex",
    label: "OpenAI ChatGPT & Codex",
    scopeNote: "Shared across ChatGPT and Codex (never mixed with Claude)",
    installed,
    loggedIn,
    authMode,
    exactQuotaSupported: buckets.length > 0,
    calibratedAtIso: cal?.calibratedAtIso || null,
    buckets,
    quotaNote:
      sourceLabel ||
      "Paste ChatGPT/Codex usage (5-hour & Weekly limit) or run '/status' in codex TUI",
    primaryWindow: latestPrimaryWindow,
    secondaryWindow: latestSecondaryWindow,
    localBurn: {
      sessions5h,
      tokens5h,
      sessions7d,
      tokens7d,
      sessionsSinceSync,
    },
  };
}

let cachedGcUsage = { mtimeMs: -1, size: -1, summary: null };

export function collectGasCityUsageLedger(
  usageFilePath = process.env.GC_USAGE_JSONL_PATH ||
    path.join(os.homedir(), "gas-city", ".gc", "usage.jsonl"),
  nowMs = Date.now()
) {
  try {
    const st = fs.statSync(usageFilePath);
    if (
      cachedGcUsage.summary &&
      cachedGcUsage.mtimeMs === st.mtimeMs &&
      cachedGcUsage.size === st.size
    ) {
      return cachedGcUsage.summary;
    }

    const text = fs.readFileSync(usageFilePath, "utf8");
    const cutoff24h = nowMs - TWENTY_FOUR_HOURS_MS;
    const byProvider = {};
    let totalInvocations = 0;
    let totalEstListUsd = 0;
    let estListUsd24h = 0;

    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row.kind !== "model") continue;
        const prov = row.provider || "unknown";
        if (!byProvider[prov]) {
          byProvider[prov] = {
            provider: prov,
            invocations: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            estListValueUsd: 0,
            estListValueUsd24h: 0,
          };
        }
        const entry = byProvider[prov];
        const est = Number(row.cost_usd_estimate || 0);
        entry.invocations += 1;
        entry.inputTokens += Number(row.input_tokens || 0);
        entry.outputTokens += Number(row.output_tokens || 0);
        entry.cacheReadTokens += Number(row.cache_read_tokens || 0);
        entry.estListValueUsd += est;
        totalInvocations += 1;
        totalEstListUsd += est;
        if (Number(row.at || 0) >= cutoff24h) {
          entry.estListValueUsd24h += est;
          estListUsd24h += est;
        }
      } catch {
        // ignore
      }
    }

    const providers = Object.values(byProvider).map((p) => ({
      ...p,
      estListValueUsd: Number(p.estListValueUsd.toFixed(4)),
      estListValueUsd24h: Number(p.estListValueUsd24h.toFixed(4)),
    }));

    const summary = {
      available: true,
      path: usageFilePath,
      totalInvocations,
      totalEstListValueUsd: Number(totalEstListUsd.toFixed(2)),
      estListValueUsd24h: Number(estListUsd24h.toFixed(2)),
      note: "List-price API equivalent covered by your flat-rate CLI subscriptions",
      providers,
    };
    cachedGcUsage = { mtimeMs: st.mtimeMs, size: st.size, summary };
    return summary;
  } catch {
    return {
      available: false,
      path: usageFilePath,
      totalInvocations: 0,
      totalEstListValueUsd: 0,
      estListValueUsd24h: 0,
      providers: [],
    };
  }
}

export async function collectOpenRouterBalance(env = {}) {
  const apiKey = (env.OPENROUTER_API_KEY || "").trim();
  const mgmtKey = (env.OPENROUTER_MGMT_KEY || apiKey).trim();
  const baseUrl = (
    env.GC_MOCK_OPENROUTER_API_BASE || "https://openrouter.ai/api/v1"
  ).replace(/\/+$/, "");

  if (!apiKey && !mgmtKey) {
    return {
      configured: false,
      signupUrl: "https://openrouter.ai/settings/keys",
      note: "Run 'gc freerouter add-key openrouter' to track live OpenRouter credits & daily/monthly spend",
    };
  }

  const result = {
    configured: true,
    keyScoped: null,
    accountCredits: null,
  };

  if (apiKey) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
      const resp = await fetch(`${baseUrl}/key`, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (resp.ok) {
        const json = await resp.json();
        const d = json.data || json;
        result.keyScoped = {
          label: d.label || null,
          isFreeTier: Boolean(d.is_free_tier),
          limitUsd: d.limit ?? null,
          limitRemainingUsd: d.limit_remaining ?? null,
          usageTotalUsd: Number((d.usage || 0).toFixed(4)),
          usageDailyUsd: Number((d.usage_daily || 0).toFixed(4)),
          usageWeeklyUsd: Number((d.usage_weekly || 0).toFixed(4)),
          usageMonthlyUsd: Number((d.usage_monthly || 0).toFixed(4)),
        };
      }
    } catch {
      // non-fatal
    }
  }

  if (mgmtKey) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
      const resp = await fetch(`${baseUrl}/credits`, {
        headers: { authorization: `Bearer ${mgmtKey}` },
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (resp.ok) {
        const json = await resp.json();
        const d = json.data || json;
        if (typeof d.total_credits === "number") {
          const totalCredits = Number(d.total_credits);
          const totalUsage = Number(d.total_usage || 0);
          result.accountCredits = {
            totalCreditsUsd: Number(totalCredits.toFixed(4)),
            totalUsageUsd: Number(totalUsage.toFixed(4)),
            remainingUsd: Number((totalCredits - totalUsage).toFixed(4)),
          };
        }
      }
    } catch {
      // non-fatal (standard non-management keys return 403 on /credits)
    }
  }

  return result;
}

export class AccountsTelemetryCache {
  constructor(ttlMs = 45000, calibrationFile = DEFAULT_CALIBRATION_FILE) {
    this.ttlMs = ttlMs;
    this.calibrationFile = calibrationFile;
    this.lastFetchedMs = 0;
    this.cached = null;
    this.inflightPromise = null;
  }

  invalidate() {
    this.lastFetchedMs = 0;
    this.cached = null;
  }

  async getSnapshot(env = {}, forceRefresh = false) {
    const nowMs = Date.now();
    if (
      !forceRefresh &&
      this.cached &&
      nowMs - this.lastFetchedMs < this.ttlMs
    ) {
      return this.cached;
    }
    if (this.inflightPromise) {
      return this.inflightPromise;
    }

    this.inflightPromise = (async () => {
      try {
        const prevAgy =
          this.cached?.subscriptions?.find(
            (s) => s.provider === "antigravity"
          ) || null;
        const [agy, claude, codex, openrouter] = await Promise.all([
          collectAntigravitySubscription(nowMs, prevAgy),
          collectClaudeSubscription(nowMs, this.calibrationFile),
          collectCodexSubscription(nowMs, this.calibrationFile),
          collectOpenRouterBalance(env),
        ]);
        const gasCityLedger = collectGasCityUsageLedger(
          env.GC_USAGE_JSONL_PATH || undefined,
          nowMs
        );
        const snap = {
          collectedAtIso: new Date().toISOString(),
          subscriptions: [agy, claude, codex],
          openrouter,
          gasCityLedger,
        };
        this.cached = snap;
        this.lastFetchedMs = Date.now();
        return snap;
      } finally {
        this.inflightPromise = null;
      }
    })();

    return this.inflightPromise;
  }
}
