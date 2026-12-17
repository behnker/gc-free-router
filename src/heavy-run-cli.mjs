#!/usr/bin/env node
// src/heavy-run-cli.mjs — CLI entrypoint for `gc freerouter heavy-run` & `gc freerouter local-ai`
import { HeavySlotCoordinator, LocalAiSupervisor } from "./local-ai-heavy.mjs";

const argv = process.argv.slice(2);

if (argv[0] === "local-ai") {
  const sub = argv[1] || "status";
  const sup = new LocalAiSupervisor();
  if (sub === "status") {
    console.log(JSON.stringify(sup.getStatus(), null, 2));
    process.exit(0);
  }
  if (sub === "configure") {
    const patch = {};
    for (let i = 2; i < argv.length; i += 1) {
      if (argv[i] === "--mode" && argv[i + 1]) patch.mode = argv[++i];
      else if (argv[i] === "--model-path" && argv[i + 1]) patch.modelPath = argv[++i];
      else if (argv[i] === "--binary-path" && argv[i + 1]) patch.binaryPath = argv[++i];
      else if (argv[i] === "--port" && argv[i + 1]) patch.port = Number(argv[++i]);
      else if (argv[i] === "--external-url" && argv[i + 1]) patch.externalUrl = argv[++i];
    }
    const cfg = sup.configure(patch);
    console.log(JSON.stringify({ ok: true, config: cfg, status: sup.getStatus() }, null, 2));
    process.exit(0);
  }
  if (sub === "start") {
    const res = sup.startSupervised();
    console.log(JSON.stringify({ ...res, status: sup.getStatus() }, null, 2));
    process.exit(0);
  }
  if (sub === "evict" || sub === "stop") {
    const needIdx = argv.indexOf("--need-mib");
    const needMib = needIdx >= 0 && argv[needIdx + 1] ? Number(argv[needIdx + 1]) : (sub === "stop" ? 0 : 4096);
    const res = await sup.evictForHeavySlot(needMib, { doltReserveMib: sub === "stop" ? 0 : undefined });
    console.log(JSON.stringify({ ...res, status: sup.getStatus() }, null, 2));
    process.exit(0);
  }
  console.error(`Unknown local-ai subcommand '${sub}'. Expected: status | configure | start | stop | evict`);
  process.exit(2);
}

const coord = new HeavySlotCoordinator();

if (argv.includes("--status")) {
  console.log(JSON.stringify(coord.getStatus(), null, 2));
  process.exit(0);
}

let kind = "ci-verify";
let needMib = 0;
let timeoutSec = 600;
let sepIdx = argv.indexOf("--");
const flagSlice = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
const cmdSlice = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];

for (let i = 0; i < flagSlice.length; i += 1) {
  const a = flagSlice[i];
  if (a === "--kind" && flagSlice[i + 1]) kind = flagSlice[++i];
  else if (a.startsWith("--kind=")) kind = a.slice(7);
  else if (a === "--need-mib" && flagSlice[i + 1]) needMib = Number(flagSlice[++i]);
  else if (a.startsWith("--need-mib=")) needMib = Number(a.slice(11));
  else if (a === "--timeout-sec" && flagSlice[i + 1]) timeoutSec = Number(flagSlice[++i]);
  else if (a.startsWith("--timeout-sec=")) timeoutSec = Number(a.slice(14));
}

if (cmdSlice.length === 0) {
  console.error("Usage: gc freerouter heavy-run --kind render|ci-verify|still-preview [--need-mib N] -- <command> [args...]");
  process.exit(2);
}

try {
  const result = await coord.runHeavyCommand({
    kind,
    needMib: needMib || undefined,
    timeoutMs: timeoutSec * 1000,
    command: cmdSlice[0],
    args: cmdSlice.slice(1),
  });
  process.exit(result.exitCode);
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      code: err.code || "heavy_run_failed",
      statusCode: err.statusCode || 500,
      message: err.message,
      details: err.details,
    })
  );
  process.exit(err.statusCode === 423 ? 75 : 1);
}
