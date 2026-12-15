#!/usr/bin/env node
// src/cli.mjs — Backing CLI logic for `gc freerouter status | doctor | models`
import {
  PROVIDERS,
  VIRTUAL_MODELS,
  listAllAllowlistedModels,
} from "./catalog.mjs";
import {
  DEFAULT_ENV_FILE,
  DEFAULT_LEDGER_FILE,
  inspectEnvSecurity,
  loadEnv,
} from "./env.mjs";
import { QuotaLedger } from "./ledger.mjs";
import { buildStatusPayload } from "./router.mjs";

const [subcmd, ...rest] = process.argv.slice(2);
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
    const t = setTimeout(() => ctrl.abort(), 1200);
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
  const payload = daemon.payload || buildStatusPayload(env, ledger);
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

  console.log("=== Gas City Free-Token Router (gc-free-router v1.0) ===");
  console.log(
    `Daemon:       ${
      daemon.running
        ? `ONLINE (http://127.0.0.1:${daemon.port}/v1)`
        : `STOPPED (start with: gc freerouter serve --daemon)`
    }`
  );
  console.log(
    `Policy:       STRICT $0.00 ONLY (paid models blocked) | UTC Day: ${output.policy.utcDate} (00:00 UTC reset in ${output.policy.nextUtcResetHuman})`
  );
  console.log(
    `CF Neurons:   ${output.cloudflare.neuronsUsedToday} / ${output.cloudflare.neuronWatermarkCap} cap (10,000 daily free limit • resets in ${output.cloudflare.resetsInHuman})`
  );
  console.log(
    `CF Gateway:   ${
      output.cloudflare.gatewayRoutingReady
        ? `READY (${output.cloudflare.gatewayId})`
        : "DIRECT MODE (run save-cloudflare-key to activate gas-city-gw edge caching)"
    }`
  );
  console.log(
    `Today Totals: ${output.totalsToday.requests} reqs | ${output.totalsToday.failovers} auto-failovers | ${output.totalsToday.cacheHits} cache hits | $0.000000 spend`
  );
  console.log("");
  console.log(
    "PROVIDER                 AUTH       PRIVACY       STATE           NEXT RESET         REQS   TOKENS(IN/OUT)"
  );
  console.log(
    "----------------------------------------------------------------------------------------------------------"
  );
  for (const p of output.providers) {
    const nameCol = p.name.padEnd(24).slice(0, 24);
    const authCol = p.authMode.padEnd(10).slice(0, 10);
    const privCol = p.privacyTier.padEnd(13).slice(0, 13);
    let stateStr = "MISSING KEY";
    if (p.configured) {
      if (p.quotaExhaustedUntilReset) {
        stateStr = "DAILY CAP HIT";
      } else if (p.cooldownRemainingSec > 0) {
        stateStr = `COOLDOWN ${p.nextResetHuman}`;
      } else {
        stateStr = "READY";
      }
    }
    const stateCol = stateStr.padEnd(15).slice(0, 15);
    const resetStr = p.nextResetAtMs
      ? `in ${p.nextResetHuman}`
      : p.resetScheduleLabel || "rolling";
    const resetCol = resetStr.padEnd(18).slice(0, 18);
    const reqCol = String(p.requestsToday).padStart(4);
    const tokCol = `${p.tokensInToday}/${p.tokensOutToday}`;
    console.log(
      `${nameCol} ${authCol} ${privCol} ${stateCol} ${resetCol} ${reqCol}   ${tokCol}`
    );
  }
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
      `  - ${id.padEnd(24)} ring=${cfg.ring.padEnd(7)} privacy=${cfg.privacy}`
    );
  }
  console.log("");
  console.log("Verified $0.00 Allowlisted Provider Models:");
  for (const m of models) {
    console.log(
      `  - ${m.compositeId.padEnd(50)} [${m.rings.join(",")}] (${m.privacyTier}, ctx=${m.contextWindow})`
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
    const k = (env[p.envKey] || "").trim();
    return k.length > 0 || p.keylessAllowed;
  });
  checks.push({
    name: "configured-free-providers",
    ok: configuredProviders.length >= 1,
    detail: `${configuredProviders.length}/10 providers ready (${configuredProviders
      .map((p) => p.id)
      .join(", ")})`,
  });

  const daemon = await fetchDaemonStatus(daemonPort);
  checks.push({
    name: "local-daemon",
    ok: true,
    detail: daemon.running
      ? `Listening on http://127.0.0.1:${daemon.port}/v1`
      : `Not running yet (auto-starts via kilo-gc or 'gc freerouter serve --daemon')`,
  });

  if (wantProbe) {
    for (const p of configuredProviders) {
      const key = (env[p.envKey] || "").trim();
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

if (subcmd === "status") {
  await runStatus();
} else if (subcmd === "models") {
  await runModels();
} else if (subcmd === "doctor") {
  await runDoctor();
} else {
  console.error("Usage: node src/cli.mjs <status|models|doctor> [--json]");
  process.exit(2);
}
