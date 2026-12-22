// src/local-ai-heavy.mjs — Hardened Unified-DRAM Heavy-Slot `flock` Mutex & Supervised `llama-server` Coordinator
// Implements cockpit-spec v2.3 R3, R5, A9-M1..M9, A10a, and all Fable BUILD-AUDIT-1 fixes:
//   - Fail-closed `/proc/meminfo` reader (0 MiB on error, never 4096) + 1536 MiB Dolt reserve + 3x 500ms probes.
//   - Real kernel `flock(1)` locks on `/dev/shm` tmpfs (reboot-clean, atomic cross-process reservation accounting).
//   - `/proc/<pid>/cmdline` identity verification (`llama-server` + `--api-key-file`) before SIGTERM + 10s SIGKILL grace.
//   - Always-423 `evict_required` when an external unmanaged model port is still listening during `render`.
//   - Active render gate blocks `startSupervised()` (409) and `gc-local` inference (`503` + `Retry-After: 30`).
//   - Strict loopback `externalUrl`, `contextSize <= 8192` cap, and `NaN`-proof token pre-counting (`chars / 3.0`).

import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";

export const VALID_LOCAL_MODES = ["off", "supervised", "external"];
export const VALID_HEAVY_KINDS = ["render", "ci-verify", "still-preview"];
export const DEFAULT_LOCAL_CONTEXT_LIMIT = 8192;
export const DEFAULT_DOLT_RESERVE_MIB = 1536;
export const MAX_CGROUP_MEMORY_MIB = 4096;

export function defaultTmpfsLockDir() {
  const base = fs.existsSync("/dev/shm") ? "/dev/shm" : os.tmpdir();
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(base, `gc-freerouter-heavy-${uid}`);
}

/** Fail-closed `/proc/meminfo` reader: returns 0 MiB on missing/corrupt file (BUILD-AUDIT-1 MF-4). */
export function readMemAvailableMib(meminfoPath = "/proc/meminfo") {
  try {
    const text = fs.readFileSync(meminfoPath, "utf8");
    const mAvail = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text);
    if (mAvail) {
      return Math.floor(Number(mAvail[1]) / 1024);
    }
    // WSL1 (Linux 4.4) omits MemAvailable; fall back to MemFree + Buffers + Cached when MemFree is present.
    const mFree = /^MemFree:\s+(\d+)\s+kB/m.exec(text);
    if (mFree) {
      const mBuf = /^Buffers:\s+(\d+)\s+kB/m.exec(text);
      const mCache = /^Cached:\s+(\d+)\s+kB/m.exec(text);
      const totalKb =
        Number(mFree[1]) +
        (mBuf ? Number(mBuf[1]) : 0) +
        (mCache ? Number(mCache[1]) : 0);
      return Math.floor(totalKb / 1024);
    }
    return 0;
  } catch {
    return 0;
  }
}

export async function verifyStableMemAvailable(requiredTotalMib, opts = {}) {
  const probes = opts.probes ?? 3;
  const intervalMs = opts.intervalMs ?? 500;
  const readFn = opts.readMemFn || (() => readMemAvailableMib(opts.meminfoPath));
  const readings = [];

  for (let i = 0; i < probes; i += 1) {
    if (i > 0 && intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    const mib = Number(readFn());
    const safeMib = Number.isFinite(mib) && mib >= 0 ? mib : 0;
    readings.push(safeMib);
    if (safeMib < requiredTotalMib) {
      return {
        ok: false,
        readings,
        minMib: Math.min(...readings),
        requiredTotalMib,
      };
    }
  }
  return {
    ok: true,
    readings,
    minMib: Math.min(...readings),
    requiredTotalMib,
  };
}

/** NaN-proof conservative token pre-counter (BUILD-AUDIT-1 SF-2). */
export function estimateChatTokens(body = {}) {
  let chars = 0;
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const msg of msgs) {
    if (typeof msg?.content === "string") {
      chars += msg.content.length + 24;
    } else if (Array.isArray(msg?.content)) {
      for (const part of msg.content) {
        if (typeof part?.text === "string") chars += part.text.length + 12;
      }
    }
  }
  if (typeof body.prompt === "string") chars += body.prompt.length;
  const promptTokens = Math.ceil(chars / 3.0);

  const rawMax =
    body.max_tokens !== undefined
      ? body.max_tokens
      : body.max_completion_tokens !== undefined
        ? body.max_completion_tokens
        : 512;
  const parsedMax = Number(rawMax);
  if (!Number.isFinite(parsedMax) || parsedMax < 0) {
    return {
      promptTokens,
      maxCompletion: Infinity,
      totalEstimated: Infinity,
      invalidMaxTokens: true,
    };
  }
  return {
    promptTokens,
    maxCompletion: Math.ceil(parsedMax),
    totalEstimated: promptTokens + Math.ceil(parsedMax),
    invalidMaxTokens: false,
  };
}

export function validateLoopbackEndpointUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    const err = new Error(`Invalid externalUrl '${rawUrl}'`);
    err.statusCode = 400;
    throw err;
  }
  if (u.protocol !== "http:") {
    const err = new Error("externalUrl must use http:// on local loopback");
    err.statusCode = 400;
    throw err;
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    const err = new Error(
      `externalUrl host '${u.hostname}' rejected: terminal local ring permits loopback only`
    );
    err.statusCode = 400;
    throw err;
  }
  return u.toString().replace(/\/$/, "");
}

export async function isTcpEndpointListening(endpointUrl, timeoutMs = 400) {
  try {
    const u = new URL(endpointUrl);
    const port = Number(u.port || 80);
    const host = u.hostname === "[::1]" ? "::1" : u.hostname;
    return await new Promise((resolve) => {
      const sock = net.connect({ host, port });
      const done = (listening) => {
        try {
          sock.destroy();
        } catch {}
        resolve(listening);
      };
      sock.setTimeout(timeoutMs);
      sock.once("connect", () => done(true));
      sock.once("timeout", () => done(false));
      sock.once("error", () => done(false));
    });
  } catch {
    return false;
  }
}

export function buildSupervisedLlamaArgs(config = {}, keyFilePath = "") {
  const host = "127.0.0.1";
  const port = Number(config.port || 4015);
  const ctxSize = Math.min(
    DEFAULT_LOCAL_CONTEXT_LIMIT,
    Math.max(512, Number(config.contextSize || DEFAULT_LOCAL_CONTEXT_LIMIT))
  );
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

/** Checks whether kernel `flock -n` can acquire `lockFile` right now; if not, another live process holds it. */
export function isFlockHeld(lockFile) {
  if (!fs.existsSync(lockFile)) return false;
  const r = spawnSync("flock", ["-n", lockFile, "/bin/true"], { stdio: "ignore" });
  return r.status !== 0;
}

export class LocalAiSupervisor {
  constructor(options = {}) {
    this.configDir = options.configDir || DEFAULT_CONFIG_DIR;
    this.lockDir = options.lockDir || defaultTmpfsLockDir();
    this.configFile =
      options.configFile || path.join(this.configDir, "local-ai.json");
    this.keyFile =
      options.keyFile || path.join(this.configDir, "local-llama.key");
    this.pidFile =
      options.pidFile || path.join(this.configDir, "local-llama.pid");
    this.readMemFn =
      options.readMemFn || (() => readMemAvailableMib(options.meminfoPath));
    this.doltReserveMib =
      options.doltReserveMib ?? DEFAULT_DOLT_RESERVE_MIB;
    this.probeIntervalMs = options.probeIntervalMs ?? 500;
    this.probeExternalFn =
      options.probeExternalFn || ((url) => isTcpEndpointListening(url));
    this.spawnFn = options.spawnFn || spawn;
    this.verifyPidIdentityFn =
      options.verifyPidIdentityFn || ((pid, cfg) => this._verifyProcCmdline(pid, cfg));
    this.child = null;
    this.evictedByHeavyRun = false;
  }

  _ensureDir() {
    fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
  }

  isRenderSlotHeld() {
    return isFlockHeld(path.join(this.lockDir, "render.flock"));
  }

  getConfig() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configFile, "utf8"));
      const mode = VALID_LOCAL_MODES.includes(parsed.mode) ? parsed.mode : "off";
      const rawCtx = Number(parsed.contextSize || DEFAULT_LOCAL_CONTEXT_LIMIT);
      const contextSize =
        Number.isFinite(rawCtx) && rawCtx >= 512 && rawCtx <= DEFAULT_LOCAL_CONTEXT_LIMIT
          ? Math.floor(rawCtx)
          : DEFAULT_LOCAL_CONTEXT_LIMIT;
      let externalUrl = "http://127.0.0.1:8080/v1";
      try {
        if (parsed.externalUrl) {
          externalUrl = validateLoopbackEndpointUrl(parsed.externalUrl);
        }
      } catch {}
      return {
        mode,
        binaryPath: parsed.binaryPath || "llama-server",
        modelPath: parsed.modelPath || "",
        port: Number(parsed.port || 4015),
        contextSize,
        externalUrl,
        evictHook: parsed.evictHook || "",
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
        evictHook: "",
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

    let nextCtx = current.contextSize;
    if (patch.contextSize !== undefined) {
      const c = Number(patch.contextSize);
      if (!Number.isFinite(c) || c < 512 || c > DEFAULT_LOCAL_CONTEXT_LIMIT) {
        const err = new Error(
          `contextSize must be between 512 and ${DEFAULT_LOCAL_CONTEXT_LIMIT} (got ${patch.contextSize})`
        );
        err.statusCode = 400;
        throw err;
      }
      nextCtx = Math.floor(c);
    }

    let nextExtUrl = current.externalUrl;
    if (patch.externalUrl !== undefined) {
      nextExtUrl = validateLoopbackEndpointUrl(patch.externalUrl);
    }

    let nextBin = current.binaryPath;
    if (patch.binaryPath !== undefined) {
      const b = String(patch.binaryPath).trim();
      if (!b || /[;&|`$<>\\\n\r]/.test(b)) {
        const err = new Error("Invalid binaryPath");
        err.statusCode = 400;
        throw err;
      }
      nextBin = b;
    }

    const nextPort = Number(patch.port ?? current.port ?? 4015);
    if (!Number.isInteger(nextPort) || nextPort < 1024 || nextPort > 65535) {
      const err = new Error("port must be an integer between 1024 and 65535");
      err.statusCode = 400;
      throw err;
    }

    const updated = {
      ...current,
      ...patch,
      mode: nextMode,
      binaryPath: nextBin,
      port: nextPort,
      contextSize: nextCtx,
      externalUrl: nextExtUrl,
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

  /** Verifies PID is genuinely our supervised `llama-server` (prevents killing Dolt on PID reuse, MF-6). */
  _verifyProcCmdline(pid, cfg) {
    try {
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (!raw) return false;
      const parts = raw.split("\0").filter(Boolean);
      const binBase = path.basename(cfg.binaryPath || "llama-server");
      const matchesBin = parts[0] && path.basename(parts[0]) === binBase;
      const matchesKeyFile = parts.includes("--api-key-file") && parts.includes(this.keyFile);
      return Boolean(matchesBin && matchesKeyFile);
    } catch {
      return false;
    }
  }

  _runningPid() {
    const cfg = this.getConfig();
    if (this.child && this.child.exitCode === null && !this.child.killed && this.child.pid) {
      return this.child.pid;
    }
    try {
      const pid = Number(fs.readFileSync(this.pidFile, "utf8").trim());
      if (pid > 1) {
        process.kill(pid, 0);
        if (this.verifyPidIdentityFn(pid, cfg)) {
          return pid;
        }
        // Stale pidfile pointing to a reused unrelated PID: unlink without signalling!
        try {
          fs.unlinkSync(this.pidFile);
        } catch {}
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
    const renderActive = this.isRenderSlotHeld();
    let state = "off";
    if (cfg.mode === "supervised") {
      state = pid
        ? "running"
        : renderActive || this.evictedByHeavyRun
          ? "evicted"
          : "stopped";
    } else if (cfg.mode === "external") {
      state = renderActive ? "paused_for_heavy_slot" : "external_configured";
    }
    return {
      mode: cfg.mode,
      state,
      ready: state === "running" || state === "external_configured",
      pid,
      port: cfg.port,
      contextLimit: cfg.contextSize,
      doltReserveMib: this.doltReserveMib,
      renderHeavySlotActive: renderActive,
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
    if (this.isRenderSlotHeld()) {
      const err = new Error(
        "Cannot start supervised llama-server while a heavy render slot holds Unified DRAM"
      );
      err.statusCode = 409;
      err.code = "heavy_render_in_progress";
      throw err;
    }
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
    const reserveMib = probeOpts.doltReserveMib ?? this.doltReserveMib;
    const peerReservedMib = Number(probeOpts.peerReservedMib || 0);
    const requiredTotalMib = Number(needMib) + reserveMib + peerReservedMib;

    if (cfg.mode === "supervised" && pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
      // 10-second graceful drain before SIGKILL (BUILD-AUDIT-1 MF-6)
      const deadline = Date.now() + (probeOpts.killTimeoutMs ?? 10_000);
      while (Date.now() < deadline && this._runningPid()) {
        await new Promise((r) => setTimeout(r, 80));
      }
      const remaining = this._runningPid();
      if (remaining) {
        try {
          process.kill(remaining, "SIGKILL");
        } catch {}
      }
      try {
        fs.unlinkSync(this.pidFile);
      } catch {}
      this.child = null;
      this.evictedByHeavyRun = true;
    }

    // BUILD-AUDIT-1 MF-5: In external mode, run optional evictHook and ALWAYS verify external model port stopped listening!
    if (cfg.mode === "external") {
      if (cfg.evictHook) {
        try {
          execFileSync(cfg.evictHook, [], { stdio: "ignore", timeout: 10_000 });
        } catch {}
      }
      const stillListening = await this.probeExternalFn(cfg.externalUrl);
      if (stillListening) {
        const err = new Error(
          `External local AI endpoint (${cfg.externalUrl}) is still active. Stop external local model before running heavy workload.`
        );
        err.statusCode = 423;
        err.code = "evict_required";
        err.details = { endpoint: cfg.externalUrl, requiredTotalMib };
        throw err;
      }
    }

    const memCheck = await verifyStableMemAvailable(requiredTotalMib, {
      probes: probeOpts.probes ?? 3,
      intervalMs: probeOpts.intervalMs ?? this.probeIntervalMs,
      readMemFn: this.readMemFn,
    });

    if (!memCheck.ok && cfg.mode === "external") {
      const err = new Error(
        `Unified DRAM available (${memCheck.minMib} MiB) is below required ${requiredTotalMib} MiB (${needMib} MiB + ${reserveMib} MiB Dolt reserve) while external local mode is configured.`
      );
      err.statusCode = 423;
      err.code = "evict_required";
      err.details = memCheck;
      throw err;
    }

    if (!memCheck.ok) {
      const err = new Error(
        `Insufficient Unified DRAM: MemAvailable=${memCheck.minMib} MiB < required ${requiredTotalMib} MiB (${needMib} MiB + ${reserveMib} MiB Dolt reserve + ${peerReservedMib} MiB peer slots) across 3 probes.`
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
    this.lockDir = options.lockDir || defaultTmpfsLockDir();
    this.supervisor =
      options.supervisor ||
      new LocalAiSupervisor({
        configDir: options.configDir || DEFAULT_CONFIG_DIR,
        lockDir: this.lockDir,
        readMemFn: options.readMemFn,
        doltReserveMib: options.doltReserveMib,
        probeIntervalMs: options.probeIntervalMs,
      });
    this.supervisor.lockDir = this.lockDir;
  }

  _ensureLockDir() {
    fs.mkdirSync(this.lockDir, { recursive: true, mode: 0o700 });
  }

  _slotDefs() {
    return [
      { name: "render", lockFile: path.join(this.lockDir, "render.flock"), metaFile: path.join(this.lockDir, "render.meta.json") },
      { name: "ci-verify-0", lockFile: path.join(this.lockDir, "ci-verify-0.flock"), metaFile: path.join(this.lockDir, "ci-verify-0.meta.json") },
      { name: "ci-verify-1", lockFile: path.join(this.lockDir, "ci-verify-1.flock"), metaFile: path.join(this.lockDir, "ci-verify-1.meta.json") },
      { name: "still-preview", lockFile: path.join(this.lockDir, "still-preview.flock"), metaFile: path.join(this.lockDir, "still-preview.meta.json") },
    ];
  }

  getStatus() {
    this._ensureLockDir();
    const active = [];
    let reservedMib = 0;
    for (const s of this._slotDefs()) {
      if (isFlockHeld(s.lockFile)) {
        let meta = {};
        try {
          meta = JSON.parse(fs.readFileSync(s.metaFile, "utf8"));
        } catch {}
        const need = Number(meta.needMib || 0);
        reservedMib += need;
        active.push({ slot: s.name, ...meta });
      }
    }
    return {
      lockDir: this.lockDir,
      activeCount: active.length,
      reservedMib,
      activeSlots: active,
      memAvailableMib: this.supervisor.readMemFn(),
    };
  }

  isRenderActive() {
    this._ensureLockDir();
    return isFlockHeld(path.join(this.lockDir, "render.flock"));
  }

  /**
   * Acquires a real kernel `flock` holder process (`flock -n <lockFile> sleep infinity`) so:
   *  - Zero `open(wx)` / write race or stale-PID theft (`BUILD-AUDIT-1 MF-2`).
   *  - Locks live on `/dev/shm` tmpfs (auto-cleared on reboot).
   *  - Global `admission.flock` serializes cross-kind exclusion + memory reservation checks!
   */
  _tryAcquireKernelFlockSlot(kind, needMib, command) {
    this._ensureLockDir();
    const renderLock = path.join(this.lockDir, "render.flock");
    const ci0Lock = path.join(this.lockDir, "ci-verify-0.flock");
    const ci1Lock = path.join(this.lockDir, "ci-verify-1.flock");
    const stillLock = path.join(this.lockDir, "still-preview.flock");

    let candidates = [];
    if (kind === "render") {
      if (isFlockHeld(renderLock) || isFlockHeld(ci0Lock) || isFlockHeld(ci1Lock) || isFlockHeld(stillLock)) {
        return null;
      }
      candidates = [{ name: "render", lockFile: renderLock }];
    } else if (kind === "ci-verify") {
      if (isFlockHeld(renderLock)) return null;
      candidates = [
        { name: "ci-verify-0", lockFile: ci0Lock },
        { name: "ci-verify-1", lockFile: ci1Lock },
      ];
    } else if (kind === "still-preview") {
      if (isFlockHeld(renderLock)) return null;
      candidates = [{ name: "still-preview", lockFile: stillLock }];
    } else {
      throw new Error(`Invalid heavy-run kind '${kind}'`);
    }

    for (const c of candidates) {
      if (isFlockHeld(c.lockFile)) continue;
      // Spawn kernel flock holder reading stdin (`cat >/dev/null`): even if parent is SIGKILLed (`kill -9`),
      // kernel closes the pipe write-end -> EOF terminates `cat` & releases `flock` in <1ms (BUILD-AUDIT-1B)!
      const holder = spawn(
        "flock",
        ["-n", "-E", "75", c.lockFile, "/bin/sh", "-c", "printf 'LOCKED\\n'; cat >/dev/null"],
        { stdio: ["pipe", "pipe", "ignore"], detached: true }
      );
      const metaFile = c.lockFile.replace(/\.flock$/, ".meta.json");
      return { holder, slotName: c.name, lockFile: c.lockFile, metaFile, needMib, command };
    }
    return null;
  }

  async _awaitHolderLocked(lease) {
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      lease.holder.stdout.once("data", (chunk) => {
        if (String(chunk).includes("LOCKED")) {
          fs.writeFileSync(
            lease.metaFile,
            JSON.stringify({
              pid: process.pid,
              holderPid: lease.holder.pid,
              slot: lease.slotName,
              needMib: lease.needMib,
              command: lease.command,
              acquiredAt: new Date().toISOString(),
            }),
            { mode: 0o600 }
          );
          finish(true);
        }
      });
      lease.holder.once("exit", () => finish(false));
      setTimeout(() => finish(false), 1500).unref();
    });
  }

  _releaseLease(lease) {
    if (!lease) return;
    try {
      fs.unlinkSync(lease.metaFile);
    } catch {}
    try {
      lease.holder?.stdin?.destroy();
    } catch {}
    if (lease.holder?.pid) {
      try {
        process.kill(-lease.holder.pid, "SIGKILL");
      } catch {}
    }
    try {
      lease.holder.kill("SIGKILL");
    } catch {}
  }

  /** Serializes admission checks under a global kernel `flock` so concurrent callers cannot double-book DRAM (MF-2). */
  async _withAdmissionMutex(fn) {
    this._ensureLockDir();
    const admFile = path.join(this.lockDir, "admission.flock");
    const holder = spawn(
      "flock",
      ["-w", "30", admFile, "/bin/sh", "-c", "printf 'ADM\\n'; cat >/dev/null"],
      { stdio: ["pipe", "pipe", "ignore"], detached: true }
    );
    const locked = await new Promise((resolve) => {
      let done = false;
      holder.stdout.once("data", (d) => {
        if (!done && String(d).includes("ADM")) {
          done = true;
          resolve(true);
        }
      });
      holder.once("exit", () => {
        if (!done) {
          done = true;
          resolve(false);
        }
      });
    });
    if (!locked) {
      try {
        holder.stdin?.destroy();
      } catch {}
      if (holder.pid) {
        try {
          process.kill(-holder.pid, "SIGKILL");
        } catch {}
      }
      const err = new Error("Timed out acquiring heavy-slot admission mutex");
      err.statusCode = 423;
      err.code = "heavy_slot_busy";
      throw err;
    }
    try {
      return await fn();
    } finally {
      try {
        holder.stdin?.destroy();
      } catch {}
      if (holder.pid) {
        try {
          process.kill(-holder.pid, "SIGKILL");
        } catch {}
      }
      try {
        holder.kill("SIGKILL");
      } catch {}
    }
  }

  async runHeavyCommand(options = {}) {
    const kind = String(options.kind || "ci-verify");
    if (!VALID_HEAVY_KINDS.includes(kind)) {
      throw new Error(`Invalid --kind '${kind}'. Expected: ${VALID_HEAVY_KINDS.join(", ")}`);
    }
    const defaultMib = kind === "render" ? 4096 : kind === "still-preview" ? 1536 : 2560;
    const needMib = Number(options.needMib || defaultMib);
    const cgroupCapMib = Math.min(MAX_CGROUP_MEMORY_MIB, Math.max(512, needMib));
    const timeoutMs = Number(options.timeoutMs || 600_000);
    const command = options.command;
    const args = options.args || [];
    if (!command) {
      throw new Error("Missing command after '--' for heavy-run");
    }

    const waitDeadline = Date.now() + Number(options.acquireTimeoutMs ?? 120_000);
    let lease = null;

    while (Date.now() <= waitDeadline) {
      lease = await this._withAdmissionMutex(async () => {
        const snapBefore = this.getStatus();
        const candidate = this._tryAcquireKernelFlockSlot(kind, needMib, command);
        if (!candidate) return null;
        const ok = await this._awaitHolderLocked(candidate);
        if (!ok) {
          this._releaseLease(candidate);
          return null;
        }
        candidate.peerReservedMib = snapBefore.reservedMib;
        return candidate;
      });
      if (lease) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!lease) {
      const err = new Error(`Timed out waiting for heavy-slot (${kind})`);
      err.statusCode = 423;
      err.code = "heavy_slot_busy";
      throw err;
    }

    try {
      const reserveMib = options.doltReserveMib ?? this.supervisor.doltReserveMib;
      const probeIntervalMs = options.probeIntervalMs ?? this.supervisor.probeIntervalMs;

      if (kind === "still-preview") {
        // R5: 1.5 GiB still-preview does NOT evict supervised llama-server when DRAM + Dolt reserve is sufficient
        const requiredTotalMib = needMib + reserveMib + (lease.peerReservedMib || 0);
        const memCheck = await verifyStableMemAvailable(requiredTotalMib, {
          probes: options.probes ?? 3,
          intervalMs: probeIntervalMs,
          readMemFn: this.supervisor.readMemFn,
        });
        if (!memCheck.ok) {
          const err = new Error(
            `Insufficient Unified DRAM for still-preview: ${memCheck.minMib} MiB < ${requiredTotalMib} MiB`
          );
          err.statusCode = 503;
          err.code = "insufficient_unified_dram";
          err.details = memCheck;
          throw err;
        }
      } else if (kind === "render") {
        await this.supervisor.evictForHeavySlot(needMib, {
          probes: options.probes ?? 3,
          intervalMs: probeIntervalMs,
          doltReserveMib: reserveMib,
          peerReservedMib: lease.peerReservedMib || 0,
          killTimeoutMs: options.killTimeoutMs,
        });
      } else {
        // ci-verify: check return value strictly (BUILD-AUDIT-1 MF-3!) and evict supervised local AI if low
        const requiredTotalMib = needMib + reserveMib + (lease.peerReservedMib || 0);
        const initialMem = await verifyStableMemAvailable(requiredTotalMib, {
          probes: options.probes ?? 3,
          intervalMs: probeIntervalMs,
          readMemFn: this.supervisor.readMemFn,
        });
        if (!initialMem.ok) {
          await this.supervisor.evictForHeavySlot(needMib, {
            probes: options.probes ?? 3,
            intervalMs: probeIntervalMs,
            doltReserveMib: reserveMib,
            peerReservedMib: lease.peerReservedMib || 0,
            killTimeoutMs: options.killTimeoutMs,
          });
        }
      }

      // Cap MemoryMax at 4096M (BUILD-AUDIT-1 SF-1)
      let execCmd = command;
      let execArgs = args;
      let cgroupConfinement = "unconfined_fallback";
      if (options.useSystemdScope !== false && process.platform === "linux") {
        const probe = spawnSync(
          "systemd-run",
          [
            "--user",
            "--scope",
            "-q",
            "-p",
            `MemoryMax=${cgroupCapMib}M`,
            "-p",
            "MemorySwapMax=0",
            "/bin/true",
          ],
          { stdio: "ignore", timeout: 2000 }
        );
        if (probe.status === 0) {
          cgroupConfinement = `systemd-scope:${cgroupCapMib}M`;
          execCmd = "systemd-run";
          execArgs = [
            "--user",
            "--scope",
            "-q",
            "-p",
            `MemoryMax=${cgroupCapMib}M`,
            "-p",
            "MemorySwapMax=0",
            command,
            ...args,
          ];
        }
      }

      if (process.platform === "linux" && fs.existsSync("/usr/bin/python3")) {
        // Kernel PR_SET_PDEATHSIG=SIGKILL wrapper so even `kill -9` on heavy-run reaps the workload immediately!
        const pdeathScript =
          'import ctypes,os,signal,sys; pp=int(sys.argv[1]); ctypes.CDLL("libc.so.6").prctl(1, signal.SIGKILL); ' +
          "(os.kill(0, signal.SIGKILL) if os.getppid()!=pp else None); os.execvp(sys.argv[2], sys.argv[2:])";
        execArgs = ["-I", "-c", pdeathScript, String(process.pid), execCmd, ...execArgs];
        execCmd = "/usr/bin/python3";
      }

      return await new Promise((resolve, reject) => {
        // Spawn child in its own process group (`detached: true`) so timeout kills entire subtree (-child.pid)!
        const child = spawn(execCmd, execArgs, {
          stdio: options.stdio || "inherit",
          env: options.env || process.env,
          cwd: options.cwd || process.cwd(),
          detached: true,
        });
        let timedOut = false;
        const killTree = (sig) => {
          if (child.pid) {
            try {
              process.kill(-child.pid, sig);
              return;
            } catch {}
          }
          try {
            child.kill(sig);
          } catch {}
        };
        const timer = setTimeout(() => {
          timedOut = true;
          killTree("SIGTERM");
          setTimeout(() => killTree("SIGKILL"), 2000).unref();
        }, timeoutMs);

        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          killTree("SIGKILL");
          resolve({
            exitCode: timedOut ? 124 : code ?? 1,
            signal,
            timedOut,
            kind,
            needMib,
            cgroupConfinement,
          });
        });
      });
    } finally {
      this._releaseLease(lease);
    }
  }
}
