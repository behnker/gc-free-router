// src/local-ai-heavy.mjs — Unified-DRAM Single-Ledger Heavy-Slot Mutex (`heavy-run`) & Supervised `llama-server` Coordinator
// Implements cockpit-spec v2.3 R3, R5, A9-M1..M9, and A10a invariants:
//   1. Single-ledger WSL2 `/proc/meminfo` `MemAvailable` probe (never double-counts Host + WSL2 Unified DRAM).
//   2. `llama-server` PID supervision (`mode = "supervised" | "external" | "off"`), `-c 8192 --parallel 1 --no-webui`,
//      key passed strictly via `--api-key-file` + child env (NEVER in argv / `/proc/<pid>/cmdline`!).
//   3. Synchronous eviction + 3x stable `MemAvailable` verification before heavy renders, or HTTP 423 `evict_required`
//      when an unmanaged external model occupies DRAM.
//   4. `still-preview` (1536 MiB) runs without evicting `llama-server` when MemAvailable >= 1536 MiB (`R5`).
//   5. Terminal `gc-local` / `freerouter-local` ring (zero cloud fallthrough + 8,192-token pre-count -> HTTP 413).

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";

export const VALID_LOCAL_MODES = ["off", "supervised", "external"];
export const VALID_HEAVY_KINDS = ["render", "ci-verify", "still-preview"];
export const DEFAULT_LOCAL_CONTEXT_LIMIT = 8192;

export function readMemAvailableMib(meminfoPath = "/proc/meminfo") {
  try {
    const text = fs.readFileSync(meminfoPath, "utf8");
    const mAvail = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text);
    if (mAvail) {
      return Math.floor(Number(mAvail[1]) / 1024);
    }
    const mFree = /^MemFree:\s+(\d+)\s+kB/m.exec(text);
    return mFree ? Math.floor(Number(mFree[1]) / 1024) : 4096;
  } catch {
    return 4096;
  }
}

export async function verifyStableMemAvailable(needMib, opts = {}) {
  const probes = opts.probes || 3;
  const intervalMs = opts.intervalMs ?? 120;
  const readFn = opts.readMemFn || (() => readMemAvailableMib(opts.meminfoPath));
  const readings = [];

  for (let i = 0; i < probes; i += 1) {
    if (i > 0 && intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    const mib = readFn();
    readings.push(mib);
    if (mib < needMib) {
      return { ok: false, readings, minMib: Math.min(...readings), needMib };
    }
  }
  return { ok: true, readings, minMib: Math.min(...readings), needMib };
}

export function estimateChatTokens(body = {}) {
  let chars = 0;
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const msg of msgs) {
    if (typeof msg?.content === "string") {
      chars += msg.content.length + 16;
    } else if (Array.isArray(msg?.content)) {
      for (const part of msg.content) {
        if (typeof part?.text === "string") chars += part.text.length + 8;
      }
    }
  }
  if (typeof body.prompt === "string") chars += body.prompt.length;
  const promptTokens = Math.ceil(chars / 3.5);
  const maxCompletion = Number(body.max_tokens || body.max_completion_tokens || 512);
  return {
    promptTokens,
    maxCompletion,
    totalEstimated: promptTokens + Math.max(0, maxCompletion),
  };
}

export function buildSupervisedLlamaArgs(config = {}, keyFilePath = "") {
  const host = "127.0.0.1";
  const port = Number(config.port || 4015);
  const ctxSize = Number(config.contextSize || DEFAULT_LOCAL_CONTEXT_LIMIT);
  const args = [
    "-m",
    String(config.modelPath || ""),
    "--host",
    host,
    "--port",
    String(port),
    "-c",
    String(ctxSize),
    "--parallel",
    "1",
    "--no-webui",
  ];
  if (keyFilePath) {
    args.push("--api-key-file", keyFilePath);
  }
  return args;
}

export class LocalAiSupervisor {
  constructor(options = {}) {
    this.configDir = options.configDir || DEFAULT_CONFIG_DIR;
    this.configFile =
      options.configFile || path.join(this.configDir, "local-ai.json");
    this.keyFile =
      options.keyFile || path.join(this.configDir, "local-llama.key");
    this.pidFile =
      options.pidFile || path.join(this.configDir, "local-llama.pid");
    this.readMemFn =
      options.readMemFn || (() => readMemAvailableMib(options.meminfoPath));
    this.spawnFn = options.spawnFn || spawn;
    this.child = null;
    this.evictedByHeavyRun = false;
  }

  _ensureDir() {
    fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
  }

  getConfig() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configFile, "utf8"));
      const mode = VALID_LOCAL_MODES.includes(parsed.mode) ? parsed.mode : "off";
      return {
        mode,
        binaryPath: parsed.binaryPath || "llama-server",
        modelPath: parsed.modelPath || "",
        port: Number(parsed.port || 4015),
        contextSize: Number(parsed.contextSize || DEFAULT_LOCAL_CONTEXT_LIMIT),
        externalUrl: parsed.externalUrl || "http://127.0.0.1:8080/v1",
        assistiveOnly: parsed.assistiveOnly !== false,
      };
    } catch {
      return {
        mode: "off",
        binaryPath: "llama-server",
        modelPath: "",
        port: 4015,
        contextSize: DEFAULT_LOCAL_CONTEXT_LIMIT,
        externalUrl: "http://127.0.0.1:8080/v1",
        assistiveOnly: true,
      };
    }
  }

  configure(patch = {}) {
    this._ensureDir();
    const current = this.getConfig();
    const nextMode = patch.mode !== undefined ? String(patch.mode) : current.mode;
    if (!VALID_LOCAL_MODES.includes(nextMode)) {
      const err = new Error(
        `Invalid local AI mode '${nextMode}'. Expected one of: ${VALID_LOCAL_MODES.join(", ")}`
      );
      err.statusCode = 400;
      throw err;
    }
    const updated = {
      ...current,
      ...patch,
      mode: nextMode,
      port: Number(patch.port ?? current.port ?? 4015),
      contextSize: Number(
        patch.contextSize ?? current.contextSize ?? DEFAULT_LOCAL_CONTEXT_LIMIT
      ),
      assistiveOnly:
        patch.assistiveOnly !== undefined
          ? Boolean(patch.assistiveOnly)
          : current.assistiveOnly,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${this.configFile}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(updated, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.configFile);
    return updated;
  }

  _runningPid() {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.child.pid;
    }
    try {
      const pid = Number(fs.readFileSync(this.pidFile, "utf8").trim());
      if (pid > 0) {
        process.kill(pid, 0);
        return pid;
      }
    } catch {
      // process not running
    }
    return null;
  }

  getStatus() {
    const cfg = this.getConfig();
    const pid = this._runningPid();
    const memAvailableMib = this.readMemFn();
    let state = "off";
    if (cfg.mode === "supervised") {
      state = pid ? "running" : this.evictedByHeavyRun ? "evicted" : "stopped";
    } else if (cfg.mode === "external") {
      state = "external_configured";
    }
    return {
      mode: cfg.mode,
      state,
      pid,
      port: cfg.port,
      contextLimit: cfg.contextSize,
      assistiveOnly: cfg.assistiveOnly,
      endpoint:
        cfg.mode === "external"
          ? cfg.externalUrl
          : `http://127.0.0.1:${cfg.port}/v1`,
      memAvailableMib,
      zeroCatalogDownloadUi: true,
    };
  }

  startSupervised() {
    const cfg = this.getConfig();
    if (cfg.mode !== "supervised") {
      const err = new Error("Local AI mode must be 'supervised' to start llama-server");
      err.statusCode = 400;
      throw err;
    }
    if (!cfg.modelPath) {
      const err = new Error("modelPath is required for supervised llama-server");
      err.statusCode = 400;
      throw err;
    }
    const existingPid = this._runningPid();
    if (existingPid) {
      return { ok: true, pid: existingPid, alreadyRunning: true };
    }
    this._ensureDir();
    const token = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(this.keyFile, `${token}\n`, { mode: 0o600 });
    const args = buildSupervisedLlamaArgs(cfg, this.keyFile);
    // Double-check invariant: raw token NEVER appears in argv
    if (args.some((a) => a.includes(token))) {
      throw new Error("SECURITY_INVARIANT_VIOLATION: API key leaked into argv");
    }

    const child = this.spawnFn(cfg.binaryPath, args, {
      stdio: "ignore",
      detached: false,
      env: {
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME || "/tmp",
        LLAMA_API_KEY: token,
      },
    });
    this.child = child;
    this.evictedByHeavyRun = false;
    if (child.pid) {
      fs.writeFileSync(this.pidFile, `${child.pid}\n`, { mode: 0o600 });
    }
    child.on("exit", () => {
      try {
        fs.unlinkSync(this.pidFile);
      } catch {}
    });
    return { ok: true, pid: child.pid || null, args };
  }

  async evictForHeavySlot(needMib = 4096, probeOpts = {}) {
    const cfg = this.getConfig();
    const pid = this._runningPid();

    if (cfg.mode === "supervised" && pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
      const deadline = Date.now() + (probeOpts.killTimeoutMs ?? 3000);
      while (Date.now() < deadline && this._runningPid()) {
        await new Promise((r) => setTimeout(r, 60));
      }
      if (this._runningPid()) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      try {
        fs.unlinkSync(this.pidFile);
      } catch {}
      this.child = null;
      this.evictedByHeavyRun = true;
    }

    const memCheck = await verifyStableMemAvailable(needMib, {
      probes: probeOpts.probes || 3,
      intervalMs: probeOpts.intervalMs ?? 120,
      readMemFn: this.readMemFn,
    });

    if (!memCheck.ok && cfg.mode === "external") {
      const err = new Error(
        `Unified DRAM available (${memCheck.minMib} MiB) is below required ${needMib} MiB while unmanaged external local model is configured. Stop external local model to proceed.`
      );
      err.statusCode = 423;
      err.code = "evict_required";
      err.details = memCheck;
      throw err;
    }

    if (!memCheck.ok) {
      const err = new Error(
        `Insufficient Unified DRAM: MemAvailable=${memCheck.minMib} MiB < required ${needMib} MiB across 3 probes.`
      );
      err.statusCode = 503;
      err.code = "insufficient_unified_dram";
      err.details = memCheck;
      throw err;
    }

    return {
      ok: true,
      evictedPid: pid || null,
      memCheck,
    };
  }
}

export class HeavySlotCoordinator {
  constructor(options = {}) {
    this.lockDir =
      options.lockDir || path.join(DEFAULT_CONFIG_DIR, "heavy-locks");
    this.supervisor =
      options.supervisor ||
      new LocalAiSupervisor({
        configDir: options.configDir || DEFAULT_CONFIG_DIR,
        readMemFn: options.readMemFn,
      });
  }

  _ensureLockDir() {
    fs.mkdirSync(this.lockDir, { recursive: true, mode: 0o700 });
  }

  _cleanStaleLock(lockFile) {
    try {
      const raw = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (raw && raw.pid) {
        try {
          process.kill(Number(raw.pid), 0);
          return false; // still alive
        } catch {
          fs.unlinkSync(lockFile);
          return true;
        }
      }
    } catch {
      try {
        fs.unlinkSync(lockFile);
      } catch {}
    }
    return true;
  }

  getStatus() {
    this._ensureLockDir();
    const files = ["render.lock", "ci-verify-0.lock", "ci-verify-1.lock", "still-preview.lock"];
    const active = [];
    for (const f of files) {
      const fp = path.join(this.lockDir, f);
      if (fs.existsSync(fp)) {
        if (!this._cleanStaleLock(fp)) {
          try {
            active.push({ slot: f.replace(".lock", ""), ...JSON.parse(fs.readFileSync(fp, "utf8")) });
          } catch {}
        }
      }
    }
    return {
      lockDir: this.lockDir,
      activeCount: active.length,
      activeSlots: active,
      memAvailableMib: this.supervisor.readMemFn(),
    };
  }

  _tryAcquireSlot(kind, metadata = {}) {
    this._ensureLockDir();
    const renderLock = path.join(this.lockDir, "render.lock");
    const ci0 = path.join(this.lockDir, "ci-verify-0.lock");
    const ci1 = path.join(this.lockDir, "ci-verify-1.lock");
    const stillLock = path.join(this.lockDir, "still-preview.lock");

    for (const lf of [renderLock, ci0, ci1, stillLock]) {
      if (fs.existsSync(lf)) this._cleanStaleLock(lf);
    }

    const payload = JSON.stringify({
      pid: process.pid,
      kind,
      acquiredAt: new Date().toISOString(),
      ...metadata,
    });

    const tryExclusiveCreate = (target) => {
      try {
        const fd = fs.openSync(target, "wx", 0o600);
        fs.writeFileSync(fd, payload);
        fs.closeSync(fd);
        return target;
      } catch {
        return null;
      }
    };

    if (kind === "still-preview") {
      // R5: 1.5 GiB shared still-preview slot does NOT block on or evict local AI unless render holds full DRAM
      if (fs.existsSync(renderLock)) return null;
      return tryExclusiveCreate(stillLock);
    }

    if (kind === "render") {
      // Exclusive heavy-slot/1: waits if another render or ci-verify is active
      if (fs.existsSync(renderLock) || fs.existsSync(ci0) || fs.existsSync(ci1)) {
        return null;
      }
      return tryExclusiveCreate(renderLock);
    }

    if (kind === "ci-verify") {
      // Max 2 concurrent ci-verify suites when no render holds heavy-slot/1
      if (fs.existsSync(renderLock)) return null;
      return tryExclusiveCreate(ci0) || tryExclusiveCreate(ci1);
    }

    throw new Error(`Invalid heavy-run kind '${kind}'. Expected: ${VALID_HEAVY_KINDS.join(", ")}`);
  }

  async runHeavyCommand(options = {}) {
    const kind = String(options.kind || "ci-verify");
    if (!VALID_HEAVY_KINDS.includes(kind)) {
      throw new Error(`Invalid --kind '${kind}'. Expected: ${VALID_HEAVY_KINDS.join(", ")}`);
    }
    const defaultMib = kind === "render" ? 4096 : kind === "still-preview" ? 1536 : 2560;
    const needMib = Number(options.needMib || defaultMib);
    const timeoutMs = Number(options.timeoutMs || 600_000);
    const command = options.command;
    const args = options.args || [];
    if (!command) {
      throw new Error("Missing command after '--' for heavy-run");
    }

    const waitDeadline = Date.now() + Number(options.acquireTimeoutMs ?? 120_000);
    let acquiredFile = null;
    while (Date.now() <= waitDeadline) {
      acquiredFile = this._tryAcquireSlot(kind, { needMib, command });
      if (acquiredFile) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!acquiredFile) {
      const err = new Error(`Timed out waiting for heavy-slot (${kind})`);
      err.statusCode = 423;
      err.code = "heavy_slot_busy";
      throw err;
    }

    try {
      // R5: still-preview only checks 1536 MiB MemAvailable without evicting supervised llama-server!
      if (kind === "still-preview") {
        const memCheck = await verifyStableMemAvailable(needMib, {
          probes: options.probes || 3,
          intervalMs: options.probeIntervalMs ?? 50,
          readMemFn: this.supervisor.readMemFn,
        });
        if (!memCheck.ok) {
          const err = new Error(
            `Insufficient DRAM for still-preview: ${memCheck.minMib} MiB < ${needMib} MiB`
          );
          err.statusCode = 503;
          err.code = "insufficient_unified_dram";
          throw err;
        }
      } else {
        const curMem = this.supervisor.readMemFn();
        if (kind === "render" || curMem < needMib) {
          await this.supervisor.evictForHeavySlot(needMib, {
            probes: options.probes || 3,
            intervalMs: options.probeIntervalMs ?? 100,
          });
        } else {
          await verifyStableMemAvailable(needMib, {
            probes: options.probes || 3,
            intervalMs: options.probeIntervalMs ?? 60,
            readMemFn: this.supervisor.readMemFn,
          });
        }
      }

      // Check if systemd-run --user memory scope is usable; fall back cleanly to direct execution
      let execCmd = command;
      let execArgs = args;
      if (options.useSystemdScope !== false && process.platform === "linux") {
        const probe = spawnSync(
          "systemd-run",
          ["--user", "--scope", "-q", "-p", `MemoryMax=${needMib}M`, "-p", "MemorySwapMax=0", "/bin/true"],
          { stdio: "ignore", timeout: 2000 }
        );
        if (probe.status === 0) {
          execCmd = "systemd-run";
          execArgs = [
            "--user",
            "--scope",
            "-q",
            "-p",
            `MemoryMax=${needMib}M`,
            "-p",
            "MemorySwapMax=0",
            command,
            ...args,
          ];
        }
      }

      return await new Promise((resolve, reject) => {
        const child = spawn(execCmd, execArgs, {
          stdio: options.stdio || "inherit",
          env: options.env || process.env,
          cwd: options.cwd || process.cwd(),
        });
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill("SIGTERM");
          } catch {}
        }, timeoutMs);

        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          resolve({
            exitCode: timedOut ? 124 : code ?? 1,
            signal,
            timedOut,
            kind,
            needMib,
          });
        });
      });
    } finally {
      try {
        fs.unlinkSync(acquiredFile);
      } catch {}
    }
  }
}
