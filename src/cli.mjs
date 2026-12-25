#!/usr/bin/env node
// src/cli.mjs — Backing CLI logic for `gc freerouter status | doctor | models`
import { AccountsTelemetryCache, formatSubscriptionBucket, saveSubscriptionCalibration } from "./accounts.mjs";
import { installStatusLine, statusLineStatus, uninstallStatusLine } from "./claude-statusline.mjs";
import { VERSION } from "./version.mjs";
import { AuditStore, DEFAULT_AUDIT_FILE, parseAuditWindow } from "./audit.mjs";
import {
  CF_HIGHEST_NEURONS_PER_1K,
  PROVIDERS,
  VIRTUAL_MODELS,
  addableModelId,
  billedModelReason,
  findBilledModel,
  freeOnlyRule,
  isCompoundModelId,
  listAllAllowlistedModels,
  providerApiKey,
  unusedKeyNote,
} from "./catalog.mjs";
import { ACTIVITY_PACKS } from "./collections.mjs";
import { DEFAULT_DISCOVERY_FILE, ModelDiscoveryStore } from "./discovery.mjs";
import {
  DEFAULT_DREAM_TEAM_PRESETS,
  buildDreamTeamShareText,
  encodeDreamTeamShareCode,
  normalizeDreamTeam,
  renderDreamTeamSvgCard,
} from "./dream-team.mjs";
import {
  DEFAULT_ENV_FILE,
  DEFAULT_LEDGER_FILE,
  inspectEnvSecurity,
  loadEnv,
} from "./env.mjs";
import { formatCountdown, QuotaLedger } from "./ledger.mjs";
import { getModelGuidePayload } from "./model-guide.mjs";
import { DEFAULT_POLICIES_FILE, ProjectPolicyStore } from "./policies.mjs";
import { MIN_TIERS, preferenceProblems, storedPreferences } from "./preferences.mjs";
import { parsePromptTokens, recommendModels } from "./recommender.mjs";
import { buildStatusPayload } from "./router.mjs";
import { describeOfflinePin } from "./server.mjs";
import { runSelectorBenchmark } from "../scripts/benchmark-selector.mjs";

const rawArgs = process.argv.slice(2);
const [subcmd, ...rawRest] = rawArgs;
const rest = [];
for (let i = 0; i < rawRest.length; i += 1) {
  if (rawRest[i] === "--city" || rawRest[i] === "--rig") {
    i += 1;
    continue;
  }
  if (rawRest[i].startsWith("--city=") || rawRest[i].startsWith("--rig=")) {
    continue;
  }
  rest.push(rawRest[i]);
}
const wantJson = rest.includes("--json");
const wantProbe = rest.includes("--probe");
const portArgIdx = rest.indexOf("--port");
const daemonPort =
  portArgIdx >= 0 && rest[portArgIdx + 1]
    ? Number(rest[portArgIdx + 1])
    : Number(process.env.GC_FREEROUTER_PORT || 4010);

async function fetchDaemonStatus(port) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(`http://127.0.0.1:${port}/v1/status`, {
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (resp.ok) {
      const json = await resp.json();
      return { running: true, port, payload: json };
    }
  } catch {
    // Daemon not running; fall back to disk snapshot
  }
  return { running: false, port, payload: null };
}

async function runStatus() {
  const daemon = await fetchDaemonStatus(daemonPort);
  const env = loadEnv(DEFAULT_ENV_FILE);
  const ledger = new QuotaLedger(DEFAULT_LEDGER_FILE);
  let payload = daemon.payload;
  if (!payload || !payload.accounts) {
    const accountsSnap = await new AccountsTelemetryCache().getSnapshot(env);
    payload = payload
      ? { ...payload, accounts: accountsSnap }
      : buildStatusPayload(env, ledger, Date.now(), accountsSnap, { discoveryStore: new ModelDiscoveryStore() });
  }
  const output = {
    daemon: {
      running: daemon.running,
      endpoint: `http://127.0.0.1:${daemon.port}/v1`,
    },
    ...payload,
  };

  if (wantJson) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  const pb = output.paidBudget || { enabled: false, dailyCapUsd: 0, spentTodayUsd: 0 };
  console.log(`=== Gas City Model, Spend & Policy Cockpit (gc-free-router v${VERSION}) ===`);
  console.log(
    `Daemon:       ${
      daemon.running
        ? `ONLINE (http://127.0.0.1:${daemon.port}/) • In-Flight Now: ${(output.inflightRequests || []).length}`
        : `STOPPED (start with: gc freerouter serve --daemon)`
    }`
  );
  console.log(
    `Policy:       ${
      pb.enabled
        ? `FREE RINGS $0.00 + PAID CAP $${pb.dailyCapUsd.toFixed(2)}/day ($${pb.spentTodayUsd.toFixed(4)} spent)`
        : `STRICT $0.00 ONLY (paid models blocked)`
    } | UTC Day: ${output.policy.utcDate} (reset in ${output.policy.nextUtcResetHuman})`
  );
  console.log(
    `CF Neurons:   ${output.cloudflare.neuronsUsedToday} / ${output.cloudflare.neuronWatermarkCap} cap (10,000 daily free limit • resets in ${output.cloudflare.resetsInHuman})`
  );
  console.log(
    `CF Gateway:   ${
      output.cloudflare.gatewayRoutingReady
        ? `READY (${output.cloudflare.gatewayId})`
        : "DIRECT MODE (run: gc freerouter add-key cloudflare, to activate gas-city-gw edge caching)"
    }`
  );
  console.log(
    `Today Totals: ${output.totalsToday.requests} reqs | ${output.totalsToday.failovers} auto-failovers | ${output.totalsToday.cacheHits} cache hits | $${Number(output.totalsToday.costUsd || 0).toFixed(6)} paid spend`
  );

  if (output.accounts) {
    console.log("");
    console.log("SUBSCRIPTIONS & PAID CREDITS:");
    for (const sub of output.accounts.subscriptions || []) {
      if (sub.provider === "antigravity" && sub.loggedIn) {
        const parts = [];
        for (const g of sub.groups || []) {
          const gPrefix = g.toolScope === "antigravity-internal-3p" ? "AGY-hosted-3P" : g.name.split(" ")[0];
          for (const b of g.buckets || []) {
            if (b.disabled) continue;
            parts.push(`${gPrefix} ${b.window}: ${formatSubscriptionBucket(b)}`);
          }
        }
        console.log(`  • Antigravity (agy):    ${parts.join(" | ")}`);
      } else if (sub.provider === "claude") {
        const b = sub.localBurn || {};
        const bk = (sub.buckets || [])
          .map((w) => `${w.name}: ${formatSubscriptionBucket(w)}`)
          .join(" | ");
        console.log(
          `  • Anthropic Claude:     ${
            sub.loggedIn ? `ACTIVE (${sub.planTier || sub.subscriptionType})` : "LOGGED OUT"
          }${bk ? ` | ${bk}` : ""} | CLI 7d: ${b.turns7d || 0} turns`
        );
      } else if (sub.provider === "codex") {
        const cb = sub.localBurn || {};
        const bk = (sub.buckets || [])
          .map((w) => `${w.name}: ${formatSubscriptionBucket(w)}`)
          .join(" | ");
        console.log(
          `  • ChatGPT + Codex:      ${
            sub.loggedIn ? `ACTIVE (${sub.authMode || "ChatGPT"})` : "LOGGED OUT"
          }${bk ? ` | ${bk}` : ""} | CLI 7d: ${cb.sessions7d || 0} sess`
        );
      }
    }
    const or = output.accounts.openrouter;
    if (or && or.configured) {
      const bal = or.accountCredits
        ? `wallet=$${or.accountCredits.remainingUsd.toFixed(2)} [$${or.accountCredits.totalCreditsUsd.toFixed(2)} bought - $${or.accountCredits.totalUsageUsd.toFixed(2)} acct used]`
        : "key-scoped";
      const kl =
        or.keyScoped && or.keyScoped.limitUsd != null
          ? ` | keyLimit=$${Number(or.keyScoped.limitRemainingUsd || 0).toFixed(2)}/$${Number(or.keyScoped.limitUsd).toFixed(2)} left`
          : "";
      const ks = or.keyScoped
        ? ` | today=$${or.keyScoped.usageDailyUsd.toFixed(4)} month=$${or.keyScoped.usageMonthlyUsd.toFixed(4)}`
        : "";
      console.log(`  • OpenRouter API:       CONNECTED (${bal}${kl}${ks})`);
    } else {
      console.log(
        `  • OpenRouter API:       NOT CONFIGURED (run: gc freerouter add-key openrouter)`
      );
    }
    const gcl = output.accounts.gasCityLedger;
    if (gcl && gcl.available) {
      console.log(
        `  • Gas City Ledger:      $${gcl.totalEstListValueUsd.toFixed(2)} list-price value covered ($${gcl.estListValueUsd24h.toFixed(2)} last 24h across ${gcl.totalInvocations} runs)`
      );
    }
  }
  console.log("");
  console.log(
    "PROVIDER               ACTIVE / DEFAULT MODEL           TRAINS?      STATE           NEXT RESET       REQS"
  );
  console.log(
    "-----------------------------------------------------------------------------------------------------------"
  );
  for (const p of output.providers) {
    const nameCol = p.name.padEnd(22).slice(0, 22);
    const chosenModel = p.lastUsedModel
      ? `*${p.lastUsedModel}`
      : p.activeCodingModel || p.activePatrolModel || "-";
    const modCol = chosenModel.padEnd(32).slice(0, 32);
    const trainStr = p.trainsOnData ? "YES (free)" : "NO";
    const trainCol = trainStr.padEnd(12).slice(0, 12);
    let stateStr = "MISSING KEY";
    if (p.configured) {
      if (p.quotaExhaustedUntilReset) {
        stateStr = "DAILY CAP HIT";
      } else if (p.stoppedModels > 0) {
        stateStr = `COST STOP ${p.stoppedModels}/${p.models.length}`;
      } else if (p.needsAction) {
        stateStr = `REFUSED ${p.refusedModels}/${p.models.length}`;
      } else if (p.cooldownRemainingSec > 0) {
        stateStr = `COOLDOWN ${p.nextResetHuman}`;
      } else {
        stateStr = "READY";
      }
    }
    const stateCol = stateStr.padEnd(15).slice(0, 15);
    const resetStr = p.nextResetAtMs
      ? `in ${p.nextResetHuman}`
      : (p.resetScheduleLabel || "rolling").slice(0, 16);
    const resetCol = resetStr.padEnd(16).slice(0, 16);
    const reqCol = String(p.requestsToday).padStart(4);
    console.log(
      `${nameCol} ${modCol} ${trainCol} ${stateCol} ${resetCol} ${reqCol}`
    );
    if (p.keyNote) console.log(`  ${p.keyNote}`);
    for (const m of p.models.filter((m) => m.stoppedForCharge)) {
      console.log(`  stopped: ${m.id} named a cost, see MONEY WAS CHARGED below`);
    }
    for (const line of describeModelWaits(p)) console.log(`  ${line}`);
  }
  console.log("(* = model actively used in recent requests; 'NO' = private-safe zero-train endpoint)");
  printUnexpectedCharges(output.unexpectedCharges);
  printProblemsToSolve(output.problemsToSolve);
}

// One line per model that should have been free: what it cost, and what to do.
function describeCharge(c) {
  const by = c.answeredBy ? `, answered by ${c.answeredBy}` : "";
  return `${c.compositeId}: $${c.costUsd} in ${c.count} answer${c.count === 1 ? "" : "s"}, last ${c.lastAt}${by}; stopped. What to do: check the bill at the provider, then 'gc freerouter clear-refusals ${c.compositeId}' to use it again`;
}

function printUnexpectedCharges(charges) {
  if (!Array.isArray(charges) || charges.length === 0) return;
  console.log("");
  console.log("MONEY WAS CHARGED (these models were asked for as free, and their answers named a cost):");
  for (const c of charges) console.log(`  ! ${describeCharge(c)}`);
}

// One line per resting model: how long, why, and which header said so.
function describeModelWaits(p) {
  if (!p.configured || p.quotaExhaustedUntilReset) return []; // the daily cap is one wait for all models
  const resting = p.models.filter((m) => m.cooldown);
  const lines = resting.map(
    ({ id, cooldown: c }) => `resting: ${id} for ${formatCountdown(c.remainingSec)} (${c.why})`
  );
  const h = p.headerReset;
  if (h?.modelId && p.models.length > 1 && !resting.some((m) => m.id === h.modelId)) {
    lines.push(`limit of ${h.modelId} resets in ${h.human} (${h.header})`);
  }
  return lines;
}

// One block per refused model: what the provider said, and what to do. It does not end by waiting.
function describeProblem(r) {
  const code = r.code ? ` code ${r.code}` : "";
  const via = r.viaGateway ? " via AI Gateway" : "";
  const msg = r.message ? ` "${r.message}"` : "";
  return {
    head: `${r.compositeId}: HTTP ${r.status}${code}${via} (${r.kind})${msg}`,
    seen: `seen ${r.count}x, last ${r.lastAt}${r.excludedFromFreeRings ? "; left out of the free rings" : ""}`,
    hint: r.hint,
  };
}

function printProblemsToSolve(problems) {
  if (!Array.isArray(problems) || problems.length === 0) return;
  console.log("");
  console.log(`PROBLEMS TO SOLVE (${problems.length} refused model${problems.length === 1 ? "" : "s"}; these do not end by waiting):`);
  for (const r of problems) {
    const d = describeProblem(r);
    console.log(`  ! ${d.head}`);
    console.log(`      ${d.seen}`);
    console.log(`      what to do: ${d.hint}`);
  }
  console.log("When one is solved, 'gc freerouter clear-refusals <provider>' makes the router try it again at once.");
}

async function runModels() {
  let filterRing = null;
  let filterPrivacy = null;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--ring" && rest[i + 1]) filterRing = rest[i + 1];
    else if (rest[i].startsWith("--ring=")) filterRing = rest[i].split("=")[1];
    else if (rest[i] === "--privacy" && rest[i + 1]) filterPrivacy = rest[i + 1];
    else if (rest[i].startsWith("--privacy=")) filterPrivacy = rest[i].split("=")[1];
  }

  let models = listAllAllowlistedModels();
  if (filterRing && filterRing !== "all") {
    models = models.filter((m) => m.rings.includes(filterRing));
  }
  if (filterPrivacy === "private") {
    models = models.filter((m) => m.privacyTier === "private-safe");
  }

  if (wantJson) {
    console.log(
      JSON.stringify({ virtualRings: VIRTUAL_MODELS, models }, null, 2)
    );
    return;
  }

  console.log("Virtual Smart Capability Rings (use as model ID):");
  for (const [id, cfg] of Object.entries(VIRTUAL_MODELS)) {
    console.log(
      `  - ${id.padEnd(24)} ring=${cfg.ring.padEnd(7)} privacy=${cfg.privacy.padEnd(8)} tolerance=${cfg.defaultTolerance || "moderate"}`
    );
  }
  console.log("");
  console.log("Verified $0.00 Allowlisted Provider Models:");
  for (const m of models) {
    const critTag = m.criticalEligible ? "critical:τ=0" : `tier:${m.tierClass || "standard"}`;
    console.log(
      `  - ${m.compositeId.padEnd(50)} [${m.rings.join(",")}] (${m.privacyTier}, ${critTag}, ctx=${m.contextWindow})`
    );
  }
}

async function runDoctor() {
  const checks = [];
  const envSec = inspectEnvSecurity(DEFAULT_ENV_FILE);
  if (!envSec.exists) {
    checks.push({
      name: "secrets-file",
      ok: true,
      detail: `${envSec.path} not created yet (keyless OVHcloud tier still active; run 'gc freerouter add-key <provider>')`,
    });
  } else {
    checks.push({
      name: "secrets-file-permissions",
      ok: envSec.isSecure,
      detail: `${envSec.path} mode=${envSec.modeOctal} (${
        envSec.isSecure ? "secure owner-only" : "INSECURE: run chmod 600"
      })`,
    });
  }

  const allModels = listAllAllowlistedModels();
  const anyPaid = allModels.some(
    (m) => m.inputCostUsd !== 0 || m.outputCostUsd !== 0
  );
  checks.push({
    name: "zero-cost-catalog-policy",
    ok: !anyPaid && allModels.length >= 10,
    detail: `${allModels.length} allowlisted models across ${
      Object.keys(PROVIDERS).length
    } providers verified at $0.00 input / $0.00 output`,
  });

  const env = loadEnv(DEFAULT_ENV_FILE);
  const configuredProviders = Object.values(PROVIDERS).filter((p) => {
    return providerApiKey(p, env).length > 0 || p.keylessAllowed;
  });
  checks.push({
    name: "configured-free-providers",
    ok: configuredProviders.length >= 1,
    detail: `${configuredProviders.length}/10 providers ready (${configuredProviders
      .map((p) => p.id)
      .join(", ")})`,
  });
  for (const p of configuredProviders) {
    const note = unusedKeyNote(p, env);
    if (note) checks.push({ name: `unused-key:${p.id}`, ok: true, detail: note });
  }

  checks.push({ name: "offline-pin", ...describeOfflinePin(env) });

  const daemon = await fetchDaemonStatus(daemonPort);
  const state = daemon.payload && Array.isArray(daemon.payload.problemsToSolve)
    ? daemon.payload
    : buildStatusPayload(env, new QuotaLedger(DEFAULT_LEDGER_FILE), Date.now(), null, {
        discoveryStore: new ModelDiscoveryStore(),
      });
  const problems = state.problemsToSolve;
  const charges = state.unexpectedCharges || []; // a running router of an older version has none
  checks.push({
    name: "unexpected-charges",
    ok: charges.length === 0,
    detail: charges.length === 0 ? "no free model has named a cost" : charges.map(describeCharge).join("\n    "),
  });
  checks.push({
    name: "provider-refusals",
    ok: problems.length === 0,
    detail:
      problems.length === 0
        ? "no provider refuses a model (HTTP 401/402/403/404)"
        : problems
            .map((r) => {
              const d = describeProblem(r);
              return `${d.head}; ${d.seen}; what to do: ${d.hint}`;
            })
            .join("\n    "),
  });
  checks.push({
    name: "local-daemon",
    ok: true,
    detail: daemon.running
      ? `Listening on http://127.0.0.1:${daemon.port}/v1`
      : `Not running yet (auto-starts via kilo-gc or 'gc freerouter serve --daemon')`,
  });

  if (wantProbe) {
    for (const p of configuredProviders) {
      const key = providerApiKey(p, env);
      const base = p.buildDirectBaseUrl(env).replace(/\/+$/, "");
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4000);
        const headers = {};
        if (key) headers.authorization = `Bearer ${key}`;
        const resp = await fetch(`${base}/models`, {
          headers,
          signal: ctrl.signal,
        });
        clearTimeout(t);
        checks.push({
          name: `probe:${p.id}`,
          ok: resp.status < 500,
          detail: `GET ${base}/models -> HTTP ${resp.status}`,
        });
      } catch (err) {
        checks.push({
          name: `probe:${p.id}`,
          ok: false,
          detail: `GET ${base}/models failed: ${err.message}`,
        });
      }
    }
  }

  const allOk = checks.every((c) => c.ok);
  if (wantJson) {
    console.log(JSON.stringify({ ok: allOk, checks }, null, 2));
  } else {
    console.log("=== gc freerouter doctor ===");
    for (const c of checks) {
      console.log(`[${c.ok ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`);
    }
  }
  process.exit(allOk ? 0 : 1);
}

async function runAudit() {
  const getFlag = (name) => {
    const idx = rest.indexOf(name);
    if (idx >= 0 && rest[idx + 1]) return rest[idx + 1];
    const eq = rest.find((a) => a.startsWith(`${name}=`));
    return eq ? eq.split("=")[1] : "";
  };
  const store = new AuditStore(DEFAULT_AUDIT_FILE);
  let sinceMs;
  try {
    sinceMs = parseAuditWindow({ since: getFlag("--since"), hours: getFlag("--hours") });
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const report = store.query({
    sinceMs,
    project: getFlag("--project"),
    job: getFlag("--job"),
    provider: getFlag("--provider"),
    model: getFlag("--model"),
    tier: getFlag("--tier"),
    tolerance: getFlag("--tolerance"),
    limit: Number(getFlag("--limit") || 40),
  });

  if (wantJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const tries = report.attemptLines > 0 ? `, and ${report.attemptLines} about a single try` : "";
  console.log(`=== freerouter audit (${report.totalMatched} matched records${tries}) ===`);
  if (report.coverage && report.coverage.note) console.log(report.coverage.note);
  if (report.byProject.length > 0) {
    console.log("\nPER-PROJECT ROLLUP:");
    for (const p of report.byProject) {
      console.log(
        `  • ${p.project.padEnd(20)} reqs=${String(p.requests).padStart(3)} | jobs=${p.jobsCount} | tok=${p.tokensIn}/${p.tokensOut} | zeroTrain=${p.zeroTrainRequests} trained=${p.trainedOnDataRequests} | cost=$${p.costUsd.toFixed(4)} | models=[${p.modelsUsed.join(", ")}]`
      );
    }
  }
  console.log("\nRECENT CALLS:");
  if (report.entries.length === 0) {
    console.log("  (no matching audit entries yet)");
    return;
  }
  for (const e of report.entries) {
    console.log(
      `  ${e.at} | proj=${e.project} job=${e.job} agent=${e.agent} [tol=${e.tolerance || "moderate"}] -> ${
        e.compositeModel || e.requestedModel
      } [${e.tier}, trains=${e.trainsOnData ? "YES" : "NO"}] (${e.latencyMs}ms, ${e.tokensIn}/${e.tokensOut} tok, $${e.costUsd.toFixed(4)}, ${e.status})${
        e.rationale ? `\n    rationale: ${e.rationale}` : ""
      }${e.droppedFields?.length > 0 ? `\n    fields left out: ${e.droppedFields.join(", ")}` : ""}`
    );
  }
}

async function runRecommend() {
  const getFlag = (name) => {
    const idx = rest.indexOf(name);
    if (idx >= 0 && rest[idx + 1]) return rest[idx + 1];
    const eq = rest.find((a) => a.startsWith(`${name}=`));
    return eq ? eq.split("=")[1] : "";
  };
  const role = getFlag("--role") || "polecat";
  const taskType = getFlag("--task") || null;
  const tolerance = getFlag("--tolerance") || "moderate";
  const project = getFlag("--project") || "";
  const noTrain = rest.includes("--no-train");
  let promptTokens = null;
  try {
    promptTokens = parsePromptTokens(getFlag("--prompt-tokens"));
  } catch (err) {
    console.error(`error: --prompt-tokens: ${err.message}`);
    process.exit(2);
  }

  const env = loadEnv(DEFAULT_ENV_FILE);
  const ledger = new QuotaLedger(DEFAULT_LEDGER_FILE);
  const accountsSnap = await new AccountsTelemetryCache().getSnapshot(env);
  const statusSnap = buildStatusPayload(env, ledger, Date.now(), accountsSnap, {
    discoveryStore: new ModelDiscoveryStore(),
  });
  const policyStore = new ProjectPolicyStore(DEFAULT_POLICIES_FILE);
  const projPolicy = project ? policyStore.getPolicy(project) : null;

  const rec = recommendModels({
    role,
    taskType,
    tolerance,
    requireNoDataTraining: noTrain,
    projectName: project,
    projectPolicy: projPolicy,
    statusPayload: statusSnap,
    promptTokens,
  });

  if (wantJson) {
    console.log(JSON.stringify(rec, null, 2));
    return;
  }

  console.log(
    `=== freerouter recommend (role=${rec.role.id}, task=${rec.taskType}, tolerance=${rec.tolerance} [${rec.toleranceProfile.tauExpression}], zeroTrain=${rec.enforceNoDataTraining}) ===`
  );
  console.log(`VERDICT: ${rec.rationale}\n`);
  const f = rec.comparison.bestFreeReadyNow || rec.comparison.bestFreeOverall;
  const s = rec.comparison.bestSubscriptionReadyNow;
  const p = rec.comparison.bestPaidApi;
  if (f) {
    console.log(
      `  1. Best Free Model:         ${f.id.padEnd(42)} score=${f.suitabilityScore === null ? "not measured" : `${f.suitabilityScore}/100`} | trainsOnData=${f.trainsOnData ? "YES" : "NO "} | ${f.readyNow ? "READY NOW ($0)" : "needs key/reset ($0)"}`
    );
  }
  if (s) {
    console.log(
      `  2. Best Subscription Model: ${s.id.padEnd(42)} score=${s.suitabilityScore}/100 | trainsOnData=NO  | ${s.quotaStatus} (city.toml: ${s.cityProvider})`
    );
  }
  if (p) {
    console.log(
      `  3. Best Paid API Model:     ${p.id.padEnd(42)} score=${p.suitabilityScore}/100 | trainsOnData=NO  | ${p.costSummary}`
    );
  }
  if (rec.tooSmall.length > 0) {
    console.log(`\nToo small for ${rec.promptTokens.toLocaleString("en-US")} tokens, left out (most they take):`);
    for (const m of rec.tooSmall) console.log(`  ${m.id} (${m.promptLimit.toLocaleString("en-US")})`);
  }
  if (rec.formulaMetadata && rec.beadStampCommand) {
    console.log("\nFORMULA BEAD METADATA (provider-forge):");
    console.log(`  ${JSON.stringify(rec.formulaMetadata)}`);
    console.log(`  ${rec.beadStampCommand}`);
  }
}

function preferenceLines(policy) {
  const p = storedPreferences(policy.preferences);
  return [
    p.prefer.length > 0 ? `try first:     ${p.prefer.join(", ")}` : "",
    p.avoid.length > 0 ? `never use:     ${p.avoid.join(", ")}` : "",
    p.minTier ? `minimum level: ${p.minTier}` : "",
    p.prefer.length > 0 ? `if none of the first can answer: ${p.strict ? "stop (strict)" : "use the best other model"}` : "",
  ].filter(Boolean);
}

async function runProjectPolicy() {
  const action = rest[0] || "list";
  const store = new ProjectPolicyStore(DEFAULT_POLICIES_FILE);

  if (action === "list") {
    const list = store.listAll();
    if (wantJson) {
      console.log(JSON.stringify({ policies: list }, null, 2));
      return;
    }
    console.log("=== freerouter project-policy list ===");
    if (list.length === 0) {
      console.log("  No custom project policies configured (all projects use 'optimum-mix').");
      return;
    }
    for (const p of list) {
      console.log(
        `  • ${p.project.padEnd(22)} mode=${p.mode.padEnd(18)} zeroTrain=${p.requireNoDataTraining} sub=${p.preferredSubscription}`
      );
      for (const line of preferenceLines(p)) console.log(`      ${line}`);
    }
    return;
  }

  if (action === "set") {
    const project = rest[1];
    const fail = (message) => {
      console.error(`error: ${message} Nothing was changed.`);
      process.exit(2);
    };
    if (!project || project.startsWith("--")) fail("Name the project: project-policy set <project> ...");
    // A flag without its value, or a misspelled one, must not pass for "leave it as it is".
    const WITH_VALUE = ["--mode", "--sub", "--prefer", "--avoid", "--min-tier"];
    const ALONE = ["--no-train", "--allow-train", "--strict", "--fallback", "--json"];
    const given = {};
    for (let i = 2; i < rest.length; i += 1) {
      const [name, ...value] = rest[i].split("=");
      if (ALONE.includes(rest[i])) given[name] = true;
      else if (!WITH_VALUE.includes(name)) fail(`Unknown option '${rest[i]}'.`);
      else if (name in given) fail(`${name} was given twice. Write several models with commas between them.`);
      else {
        given[name] = value.length > 0 ? value.join("=") : rest[(i += 1)];
        if (!given[name] || given[name].startsWith("--")) fail(`${name} needs a value.`);
      }
    }
    if (given["--no-train"] && given["--allow-train"]) fail("Use --no-train or --allow-train, not both.");
    if (given["--strict"] && given["--fallback"]) fail("Use --strict or --fallback, not both.");
    if (given["--min-tier"] && ![...MIN_TIERS, "none"].includes(given["--min-tier"])) fail(`--min-tier must be one of: ${MIN_TIERS.join(", ")}, none.`);
    const preferences = {
      prefer: given["--prefer"],
      avoid: given["--avoid"],
      minTier: given["--min-tier"],
      strict: given["--strict"] ? true : given["--fallback"] ? false : undefined,
    };
    let saved;
    try {
      saved = store.setPolicy(project, {
        mode: given["--mode"],
        preferredSubscription: given["--sub"],
        requireNoDataTraining: given["--no-train"] ? true : given["--allow-train"] ? false : undefined,
        preferences: Object.values(preferences).some((v) => v !== undefined) ? preferences : undefined,
      });
    } catch (err) {
      fail(err.message);
    }
    if (wantJson) {
      console.log(
        JSON.stringify(
          { policy: saved, cityTomlSnippet: store.buildCityTomlSnippet(saved.project) },
          null,
          2
        )
      );
      return;
    }
    console.log(
      `PASS: Set policy for '${saved.project}': mode=${saved.mode}, requireNoDataTraining=${saved.requireNoDataTraining}`
    );
    for (const line of preferenceLines(saved)) console.log(`  ${line}`);
    for (const { message } of preferenceProblems(storedPreferences(saved.preferences), {
      isPrivate: saved.requireNoDataTraining,
      allowPaid: saved.mode === "paid-api-only",
      who: "project",
    })) {
      console.log(`NOTE: ${message} It is skipped until you change it.`);
    }
    console.log("\nRecommended city.toml binding:");
    console.log(store.buildCityTomlSnippet(saved.project));
    return;
  }

  if (action === "remove" || action === "delete") {
    const project = rest[1] || "";
    const removed = store.removePolicy(project);
    console.log(
      removed
        ? `PASS: Removed custom policy for '${project}' (reverted to optimum-mix).`
        : `No custom policy existed for '${project}'.`
    );
    return;
  }

  console.error("Usage: freerouter project-policy <list | set <project> [--mode <mode>] [--no-train] [--prefer <models>] [--avoid <models>] [--min-tier <level>] [--strict] | remove <project>>");
  process.exit(2);
}

async function runSyncModels() {
  const env = loadEnv(DEFAULT_ENV_FILE);
  const store = new ModelDiscoveryStore(DEFAULT_DISCOVERY_FILE);
  const report = await store.syncAll(env);
  if (wantJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`=== freerouter sync-models (${report.syncedAt}) ===`);
  for (const [id, r] of Object.entries(report.results)) {
    if (!r.synced) {
      console.log(`  [SKIP] ${id.padEnd(14)} (${r.reason || r.error || `HTTP ${r.httpStatus}`})`);
    } else {
      console.log(
        `  [SYNC] ${id.padEnd(14)} ${r.totalUpstreamModels} upstream models | verified=${r.verifiedCatalogIds.length} | retired=${r.retiredCatalogIds.length}`
      );
    }
  }
}

async function runAddModel() {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const os = await import("node:os");
  const cfgDir =
    process.env.GC_FREEROUTER_CONFIG_DIR ||
    path.join(os.homedir(), ".config", "kilo");
  const customFile =
    process.env.GC_FREEROUTER_CUSTOM_MODELS_FILE ||
    path.join(cfgDir, "freerouter-custom-models.json");

  const readCustom = () => {
    try {
      if (fs.existsSync(customFile)) {
        const parsed = JSON.parse(fs.readFileSync(customFile, "utf8"));
        if (Array.isArray(parsed.models)) return parsed.models;
      }
    } catch {}
    return [];
  };

  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok === "--city" || tok === "--rig" || tok === "--ring" || tok === "--port") {
      i += 1;
      continue;
    }
    if (tok.startsWith("--city=") || tok.startsWith("--rig=") || tok.startsWith("--ring=") || tok.startsWith("--port=")) {
      continue;
    }
    if (tok.startsWith("-")) continue;
    positional.push(tok);
  }

  const arg0 = (positional[0] || "").trim();
  if (!arg0 || arg0 === "list") {
    const custom = readCustom();
    if (wantJson) {
      console.log(JSON.stringify({ customModelsFile: customFile, models: custom }, null, 2));
      return;
    }
    console.log(`=== User-Provisioned Custom Models (${customFile}) ===`);
    if (custom.length === 0) {
      console.log("  (none added yet — built-in catalog already includes nvidia/z-ai/glm-5.3-flash, moonshotai/kimi-k3.1-pro, nvidia/nemotron-3-ultra-550b-a55b, qwen/qwen4-35b-a3b)");
    } else {
      for (const m of custom) {
        console.log(`  • ${m.providerId}/${m.id}  [rings=${(m.rings || []).join(",")}, critical=${Boolean(m.criticalEligible)}]`);
      }
    }
    return;
  }

  let providerId = arg0.toLowerCase();
  if (providerId === "nim") providerId = "nvidia";
  if (providerId === "gemini") providerId = "google";
  if (providerId === "ovh") providerId = "ovhcloud";
  if (providerId === "zhipu") providerId = "zai";

  const provider = PROVIDERS[providerId];
  if (!provider) {
    console.error(`ERROR: Unknown provider '${providerId}'. Supported: ${Object.keys(PROVIDERS).join(", ")}`);
    process.exit(2);
  }

  let rawModel = (positional[1] || "").trim();
  if (!rawModel) {
    console.error("Usage: freerouter add-model <provider> <model-id-or-url> [--ring coding|patrol] [--critical]");
    process.exit(2);
  }

  let slugAlias = null;
  if (/^https?:\/\//i.test(rawModel)) {
    try {
      const u = new URL(rawModel);
      rawModel = u.pathname.replace(/^\/+|\/+$/g, "");
      slugAlias = rawModel;
    } catch {}
  }

  // Auto-resolve URL slug hyphens vs dots against upstream /models when available (e.g. z-ai/glm-5-3-flash -> z-ai/glm-5.3-flash)
  let resolvedId = rawModel;
  let verifiedUpstream = false;
  try {
    const env = loadEnv(DEFAULT_ENV_FILE);
    const baseUrl = provider.buildDirectBaseUrl(env);
    const headers = {};
    const key = providerApiKey(provider, env);
    if (key) headers.Authorization = `Bearer ${key}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { headers, signal: ctrl.signal });
    clearTimeout(timer);
    if (resp.ok) {
      const data = await resp.json();
      const upstreamIds = (data.data || []).map((x) => String(x.id || "")).filter(Boolean);
      const norm = (s) => s.toLowerCase().replace(/[._-]+/g, "-");
      const exact = upstreamIds.find((id) => id.toLowerCase() === rawModel.toLowerCase());
      const fuzzy = upstreamIds.find((id) => norm(id) === norm(rawModel));
      if (exact) {
        resolvedId = exact;
        verifiedUpstream = true;
      } else if (fuzzy) {
        slugAlias = rawModel;
        resolvedId = fuzzy;
        verifiedUpstream = true;
      }
    }
  } catch {}

  const billed = findBilledModel(providerId, resolvedId);
  if (billed) {
    console.error(`ERROR: ${billedModelReason(billed)} Nothing saved.`);
    process.exit(1);
  }
  if (isCompoundModelId(resolvedId)) {
    console.error(
      `ERROR: ${JSON.stringify(resolvedId)} is not the id of one model: a preset ('@preset'), a comma or a space can bring in a paid model. Nothing saved.`
    );
    process.exit(1);
  }
  const addableId = addableModelId(providerId, resolvedId);
  if (!addableId) {
    console.error(
      `ERROR: '${resolvedId}' is not a model that ${provider.name} lists as free. Free there: ${freeOnlyRule(providerId)}. Nothing saved.`
    );
    process.exit(1);
  }
  resolvedId = addableId;

  const ringIdx = rest.indexOf("--ring");
  const ring = ringIdx >= 0 && rest[ringIdx + 1] ? rest[ringIdx + 1] : "coding";
  const isCritical = rest.includes("--critical");

  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  const existing = readCustom().filter(
    (m) => !(m.providerId === providerId && m.id === resolvedId)
  );
  const entry = {
    providerId,
    id: resolvedId,
    aliases: slugAlias && slugAlias !== resolvedId ? [slugAlias] : [],
    label: `${resolvedId} (${provider.name} Provisioned)`,
    rings: ring === "patrol" ? ["patrol", "coding"] : ["coding"],
    tierClass: isCritical ? "frontier" : "standard",
    criticalEligible: isCritical || undefined,
    contextWindow: 128000,
    inputCostUsd: 0,
    outputCostUsd: 0,
    addedAt: new Date().toISOString(),
  };
  existing.push(entry);
  fs.writeFileSync(customFile, JSON.stringify({ models: existing }, null, 2) + "\n", { mode: 0o600 });

  if (wantJson) {
    console.log(JSON.stringify({ ok: true, verifiedUpstream, entry, customModelsFile: customFile }, null, 2));
    return;
  }
  console.log(`PASS: Provisioned '${providerId}/${resolvedId}'${verifiedUpstream ? " (verified live on upstream /models!)" : ""} into ${customFile}`);
  if (slugAlias && slugAlias !== resolvedId) {
    console.log(`  Auto-resolved URL slug '${slugAlias}' -> exact API model ID '${resolvedId}'`);
  }
  if (providerId === "cloudflare" && !provider.models.some((m) => m.id === resolvedId && m.neuronsPer1kIn)) {
    console.log(
      `  Neuron rate not known: counted at the highest published rate (${CF_HIGHEST_NEURONS_PER_1K.in} in / ${CF_HIGHEST_NEURONS_PER_1K.out} out per 1,000 tokens), so the daily stop comes early for this model.`
    );
  }
  console.log(`  Gas City virtual waterfall rings: ${entry.rings.join(", ")} | Direct model ID: ${providerId}/${resolvedId}`);
}

async function runCollections() {
  if (wantJson) {
    console.log(JSON.stringify({ packs: ACTIVITY_PACKS }, null, 2));
    return;
  }
  console.log(`=== freerouter collections (${ACTIVITY_PACKS.length} Templated Activity Packs) ===`);
  for (const p of ACTIVITY_PACKS) {
    console.log(`\n  ${p.icon} [${p.id}] ${p.title} — ${p.tagline}`);
    console.log(`     Why:  ${p.whyTheseWorkTogether}`);
    console.log(`     Free: ${p.freeTierStack.map((s) => `${s.role}=${s.modelId}`).join(" | ")}`);
    console.log(`     Paid: ${p.paidApiStack.map((s) => `${s.role}=${s.modelId}`).join(" | ")}`);
    console.log(`     Subs: ${p.subscriptionStack.map((s) => `${s.role}=${s.tool}:${s.model}`).join(" | ")}`);
  }
}

async function runModelGuide() {
  const payload = getModelGuidePayload();
  if (wantJson) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`=== freerouter model-guide (${payload.totalModels} Models: ${payload.totalFree} Free, ${payload.totalPaid} Paid API, ${payload.totalSubscription} Subscriptions) ===`);
  for (const m of payload.models) {
    console.log(`\n  • [${m.tierType}] ${m.providerId}/${m.id} (${m.privacyBadge}, ctx=${m.contextWindow})`);
    console.log(`      Overview:     ${m.overview}`);
    console.log(`      Best For:     ${m.bestFor.join("; ")}`);
    console.log(`      Not Suitable: ${m.notSuitableFor.join("; ")}`);
  }
}

async function runDreamTeam() {
  const presetId = rest.find((a) => !a.startsWith("-")) || "zero-dollar-steampunk";
  const wantSvg = rest.includes("--svg");
  const team = normalizeDreamTeam({ presetId });
  if (wantSvg) {
    console.log(renderDreamTeamSvgCard(team));
    return;
  }
  const code = encodeDreamTeamShareCode(team);
  if (wantJson) {
    console.log(JSON.stringify({ team, shareCode: code, presets: DEFAULT_DREAM_TEAM_PRESETS }, null, 2));
    return;
  }
  console.log(buildDreamTeamShareText(team, `http://127.0.0.1:${daemonPort}/?dreamteam=${code}`));
}

async function runBenchmark() {
  const results = runSelectorBenchmark();
  if (wantJson) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  for (const r of Object.values(results)) {
    console.log(
      `${r.label.padEnd(38)} quality=${r.qualityGatePassPct.toFixed(1)}% privacy=${r.privacyCompliancePct.toFixed(1)}% avail429=${r.availabilityUnder429Pct.toFixed(1)}% cost=$${r.simulatedDailyCostUsd.toFixed(2)}/day composite=${r.overallCompositeScore.toFixed(1)}`
    );
  }
}

async function runCalibrate() {
  const fsMod = await import("node:fs");
  const provider = (rest[0] || "").toLowerCase();
  if (provider !== "claude" && provider !== "codex") {
    console.error("Usage: gc freerouter calibrate <claude|codex> --text \"<usage text>\"");
    process.exit(2);
  }
  const textIdx = rest.indexOf("--text");
  let text = textIdx >= 0 && rest[textIdx + 1] ? rest[textIdx + 1] : "";
  if (!text && !process.stdin.isTTY) {
    text = fsMod.default.readFileSync(0, "utf8");
  }
  if (!text.trim()) {
    console.error("error: provide --text \"...\" or pipe usage text on stdin");
    process.exit(2);
  }
  try {
    const resp = await fetch(`http://127.0.0.1:${daemonPort}/v1/accounts/calibrate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
      body: JSON.stringify({ provider, text }),
    });
    if (resp.ok) {
      const json = await resp.json();
      if (wantJson) console.log(JSON.stringify(json.calibration, null, 2));
      else console.log(`Calibrated ${provider} (${json.calibration.buckets.map((b) => `${b.name}: ${b.usedPct == null ? "unknown" : b.usedPct + "% used"}`).join(" | ")})`);
      return;
    }
    if (resp.status === 422) {
      const json = await resp.json();
      console.error(`error: ${json?.error?.message || "invalid usage text"}`);
      process.exit(1);
    }
  } catch {
    // Daemon offline: write directly to calibration store
  }
  const cal = saveSubscriptionCalibration(provider, text);
  if (wantJson) console.log(JSON.stringify(cal, null, 2));
  else console.log(`Calibrated ${provider} (${cal.buckets.map((b) => `${b.name}: ${b.usedPct == null ? "unknown" : b.usedPct + "% used"}`).join(" | ")})`);
}

function agoText(sec) {
  if (sec < 60) return "less than a minute ago";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  return `${Math.floor(sec / 86400)} d ago`;
}

function runClaudeStatusline() {
  const action = rest.find((a) => !a.startsWith("-"));
  const run = { install: () => installStatusLine({ force: rest.includes("--force") }), uninstall: uninstallStatusLine, status: statusLineStatus }[action];
  if (!run) {
    console.error("Usage: gc freerouter claude-statusline <install|uninstall|status> [--force] [--json]");
    process.exit(2);
  }
  let r;
  try {
    r = run();
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
  if (r.ok === false) process.exitCode = 1;
  if (wantJson) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  if (action === "status") {
    console.log(`Status line: ${{ on: "installed", off: "not installed", other: "another status line is set" }[r.state]} (${r.settingsFile})`);
    if (r.state === "other") console.log(`  Set now: ${JSON.stringify(r.current)}`);
    console.log(r.liveAgeSec == null ? `Live figures: none yet (${r.liveFile})` : `Live figures: saved ${agoText(r.liveAgeSec)} (${r.liveFile})`);
    for (const b of r.buckets) console.log(`  ${b.name}: ${formatSubscriptionBucket(b)}`);
  } else if (!r.ok) {
    console.error(`error: ${r.settingsFile} has another status line, which was left alone: ${JSON.stringify(r.current)}`);
    if (action === "install") console.error("Run it again with --force to replace it. The settings are backed up first.");
  } else if (!r.changed) {
    console.log(action === "install" ? `Already installed in ${r.settingsFile}.` : `Not installed in ${r.settingsFile}; nothing to remove.`);
  } else {
    console.log(action === "install" ? `Installed in ${r.settingsFile}: ${r.command}` : `Removed from ${r.settingsFile}.`);
    if (r.replaced) console.log(`Replaced: ${JSON.stringify(r.replaced)}`);
    if (r.backup) console.log(`Backup: ${r.backup}`);
    if (action === "install") console.log("Figures appear after the next answer in a Claude Code session with a Claude subscription.");
  }
}

// Forgets why a provider refused its models, so that the rings try them again at once.
async function runClearRefusals() {
  const target = rest.find((a, i) => !a.startsWith("-") && rest[i - 1] !== "--port") || "";
  const slash = target.indexOf("/");
  const providerId = slash > 0 ? target.slice(0, slash) : target || null;
  const modelId = slash > 0 ? target.slice(slash + 1) : null;
  if (Boolean(target) === rest.includes("--all") || modelId === "" || (providerId && !PROVIDERS[providerId])) {
    if (providerId && !PROVIDERS[providerId]) {
      console.error(`error: unknown provider '${providerId}' (known: ${Object.keys(PROVIDERS).join(", ")})`);
    }
    console.error("Usage: gc freerouter clear-refusals <provider> | <provider>/<model> | --all [--json]");
    process.exit(2);
  }

  const request = !providerId ? { all: true } : modelId ? { providerId, modelId } : { providerId };
  let cleared;
  let stillStopped = [];
  let resp = null;
  try {
    resp = await fetch(`http://127.0.0.1:${daemonPort}/v1/refusals/clear`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gc-local-admin": "1" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    if (err?.cause?.code !== "ECONNREFUSED") {
      console.error(`error: the router on port ${daemonPort} did not answer (${err.message}); nothing was cleared`);
      process.exit(1);
    }
  }
  if (!resp) {
    // No router is running: change the file it will read when it starts.
    const ledger = new QuotaLedger(DEFAULT_LEDGER_FILE);
    cleared = ledger.clearRefusals(request);
    stillStopped = ledger.listUnexpectedCharges().map((c) => c.compositeId);
  } else if (resp.ok) {
    ({ cleared, stillStopped = [] } = await resp.json());
  } else {
    console.error(
      `error: the router on port ${daemonPort} answered HTTP ${resp.status}; nothing was cleared. If it is an older version, restart it and try again`
    );
    process.exit(1);
  }
  if (!wantJson && stillStopped.length > 0) {
    console.log(`Still stopped, because an answer named a cost (clear each by its name): ${stillStopped.join(", ")}`);
  }
  if (wantJson) console.log(JSON.stringify({ ok: true, cleared, stillStopped }, null, 2));
  else if (cleared.length === 0) console.log(`No refusal to clear for ${target || "any provider"}.`);
  else console.log(`Cleared ${cleared.length} refusal${cleared.length === 1 ? "" : "s"}; the router tries again: ${cleared.join(", ")}`);
}

if (subcmd === "status") {
  await runStatus();
} else if (subcmd === "models") {
  await runModels();
} else if (subcmd === "doctor") {
  await runDoctor();
} else if (subcmd === "audit") {
  await runAudit();
} else if (subcmd === "recommend") {
  await runRecommend();
} else if (subcmd === "project-policy") {
  await runProjectPolicy();
} else if (subcmd === "sync-models") {
  await runSyncModels();
} else if (subcmd === "add-model") {
  await runAddModel();
} else if (subcmd === "collections") {
  await runCollections();
} else if (subcmd === "model-guide") {
  await runModelGuide();
} else if (subcmd === "dream-team") {
  await runDreamTeam();
} else if (subcmd === "benchmark") {
  await runBenchmark();
} else if (subcmd === "calibrate") {
  await runCalibrate();
} else if (subcmd === "claude-statusline") {
  runClaudeStatusline();
} else if (subcmd === "clear-refusals") {
  await runClearRefusals();
} else {
  console.error(
    "Usage: node src/cli.mjs <status|models|doctor|audit|recommend|project-policy|sync-models|add-model|collections|model-guide|dream-team|benchmark|calibrate|claude-statusline|clear-refusals> [--json]"
  );
  process.exit(2);
}
