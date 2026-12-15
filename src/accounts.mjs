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

export async function collectAntigravitySubscription(nowMs = Date.now()) {
  const bin = resolveBinary([
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "agy",
  ]);
  try {
    const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
      timeout: 6500,
      maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim());
    const rawGroups = parsed?.command?.data?.groups || [];
    const groups = rawGroups.map((g) => ({
      name: g.name,
      description: g.description || "",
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
    }));
    return {
      provider: "antigravity",
      label: "Google AI / Antigravity (agy)",
      installed: true,
      loggedIn: groups.length > 0,
      exactQuotaSupported: true,
      groups,
    };
  } catch (err) {
    return {
      provider: "antigravity",
      label: "Google AI / Antigravity (agy)",
      installed: false,
      loggedIn: false,
      exactQuotaSupported: true,
      error: err.message,
      groups: [],
    };
  }
}

export async function collectClaudeSubscription(nowMs = Date.now()) {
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

  // Scan local Claude project JSONL logs modified in last 7 days for 5h & 7d burn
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
      } catch {
        // skip malformed line
      }
    }
  }

  return {
    provider: "claude",
    label: "Anthropic Claude Code",
    installed,
    loggedIn: Boolean(auth.loggedIn),
    authMethod: auth.authMethod || null,
    subscriptionType: auth.subscriptionType || null,
    planTier: auth.planTier || null,
    loginExpiresAt: auth.loginExpiresAt || null,
    exactQuotaSupported: false,
    quotaNote: "Run '/usage' inside interactive claude TUI for exact % bar",
    localBurn: burn,
  };
}

export async function collectCodexSubscription(nowMs = Date.now()) {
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

  const sessionsDir = path.join(os.homedir(), ".codex", "sessions");
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const files = walkRecentJsonlFiles(sessionsDir, cutoff7d, 80);

  let sessions5h = 0;
  let sessions7d = 0;
  let tokens7d = 0;
  let tokens5h = 0;
  let latestPrimaryWindow = null;
  let latestSecondaryWindow = null;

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

    let sessionMaxTotal = 0;
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('"token_count"')) continue;
      try {
        const obj = JSON.parse(line);
        const tot = Number(obj?.payload?.info?.total_token_usage?.total_tokens || 0);
        if (tot > sessionMaxTotal) sessionMaxTotal = tot;
        const rl = obj?.payload?.rate_limits;
        if (rl?.primary && !latestPrimaryWindow) {
          latestPrimaryWindow = rl.primary;
        }
        if (rl?.secondary && !latestSecondaryWindow) {
          latestSecondaryWindow = rl.secondary;
        }
      } catch {
        // ignore
      }
    }
    tokens7d += sessionMaxTotal;
    if (st.mtimeMs >= cutoff5h) tokens5h += sessionMaxTotal;
  }

  return {
    provider: "codex",
    label: "OpenAI Codex / ChatGPT",
    installed,
    loggedIn,
    authMode,
    exactQuotaSupported: Boolean(latestPrimaryWindow),
    quotaNote: latestPrimaryWindow
      ? "Live window from Codex telemetry"
      : "Run '/status' inside interactive codex TUI for exact % bar",
    primaryWindow: latestPrimaryWindow,
    secondaryWindow: latestSecondaryWindow,
    localBurn: {
      sessions5h,
      tokens5h,
      sessions7d,
      tokens7d,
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
  constructor(ttlMs = 45000) {
    this.ttlMs = ttlMs;
    this.lastFetchedMs = 0;
    this.cached = null;
    this.inflightPromise = null;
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
        const [agy, claude, codex, openrouter] = await Promise.all([
          collectAntigravitySubscription(nowMs),
          collectClaudeSubscription(nowMs),
          collectCodexSubscription(nowMs),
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
