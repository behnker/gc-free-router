// Headless Chrome through the DevTools protocol, with Node's own WebSocket.
// No dependencies. The browser keeps its sandbox, starts with an empty profile in
// a temporary folder, and can reach no host but 127.0.0.1: every other name fails
// to resolve. On top of that, Chrome itself refuses every request of the page that
// does not go to the page's own address (Fetch.failRequest): navigations, meta refresh
// and subresources alike, and every new window or tab (window.open) is closed before it
// starts. Each refused request and window is recorded, so that a page that tries to
// reach anything outside is seen.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { endsWithRunner } from "./sandbox.mjs";

const START_TIMEOUT_MS = 30_000;
export const PROFILE_PREFIX = "gc-model-test-chrome-";
const COMMAND_TIMEOUT_MS = 60_000;

export class BrowserFailure extends Error {}
// Something in the browser took longer than its limit: the page's doing or a busy host's.
export class TimeLimit extends BrowserFailure {}

// Every name but 127.0.0.1 fails to resolve; no background traffic of Chrome's own.
export const CHROME_FLAGS = [
  "--headless", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
  "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio",
  "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--hide-scrollbars", "--force-color-profile=srgb",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
];

let swept = false;

let canEndWithRunner;
// setpriv has the kernel kill Chrome when the runner is gone, however it ended. Chrome's
// helpers (zygote, renderers, GPU) end themselves once Chrome is gone.
function chromeCommand(command) {
  canEndWithRunner ??= spawnSync("setpriv", ["--pdeathsig", "SIGKILL", "--", "/bin/true"], { stdio: "ignore", timeout: 20_000 }).status === 0;
  return canEndWithRunner ? endsWithRunner(command) : command;
}

// SIGINT and SIGTERM end the runner without running any `finally`, so every open browser
// and its profile folder are removed here first; then the signal does what it does.
const open = new Set();
const SIGNALS = ["SIGINT", "SIGTERM"];
function onSignal(signal) {
  for (const stop of open) stop();
  open.clear();
  watchSignals();
  if (!process.listenerCount(signal)) process.kill(process.pid, signal);
}
function watchSignals() {
  for (const s of SIGNALS) {
    process.off(s, onSignal);
    if (open.size) process.on(s, onSignal);
  }
}

export async function launchBrowser({ chrome, timeoutMs = START_TIMEOUT_MS } = {}) {
  if (!chrome) throw new BrowserFailure("no headless Chrome");
  if (!swept) {
    swept = true;
    removeStaleProfiles();
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
  const [cmd, ...args] = chromeCommand([chrome, `--user-data-dir=${profile}`, ...CHROME_FLAGS, "about:blank"]);
  const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  // Chrome and its helpers write the profile until they are gone: wait for the exit,
  // then remove the folder, trying again for a moment; never throw from here.
  // Chrome runs in a process group of its own, so its helpers (zygote, renderers, GPU)
  // are killed with it.
  const kill = () => {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
    try { child.kill("SIGKILL"); } catch { /* gone */ }
  };
  const removeProfile = () => {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch { /* left for removeStaleProfiles */ }
  };
  const stopNow = () => { kill(); removeProfile(); };
  open.add(stopNow);
  watchSignals();
  const cleanup = async () => {
    kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
    await new Promise((r) => setTimeout(r, 50));
    removeProfile();
    open.delete(stopNow);
    watchSignals();
  };
  let wsUrl;
  try {
    wsUrl = await new Promise((resolve, reject) => {
      let err = "";
      const timer = setTimeout(() => reject(new BrowserFailure(`headless Chrome did not start within ${timeoutMs / 1000} s`)), timeoutMs);
      child.stderr.on("data", (c) => {
        err += c;
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.on("error", (e) => { clearTimeout(timer); reject(new BrowserFailure(`headless Chrome could not be started: ${e.message}`)); });
      child.on("exit", (code) => { clearTimeout(timer); reject(new BrowserFailure(`headless Chrome stopped at once (exit ${code}): ${err.slice(-300)}`)); });
    });
  } catch (e) {
    await cleanup();
    throw e;
  }
  let conn;
  try {
    conn = await Connection.open(wsUrl);
  } catch (e) {
    await cleanup();
    throw new BrowserFailure(`cannot reach headless Chrome: ${e.message}`);
  }
  return new Browser(conn, cleanup, child.pid);
}

// Profile folders of this module that an earlier run left behind (a crash, a kill):
// only names with its own prefix, and only those untouched for a day.
export function removeStaleProfiles({ olderThanMs = 24 * 3600_000, dir = os.tmpdir() } = {}) {
  let removed = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(PROFILE_PREFIX));
  } catch {
    return 0;
  }
  for (const n of names) {
    const p = path.join(dir, n);
    try {
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || st.uid !== process.getuid?.() || Date.now() - st.mtimeMs < olderThanMs) continue;
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      removed += 1;
    } catch { /* in use or gone */ }
  }
  return removed;
}

class Connection {
  static open(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new Connection(ws));
      ws.onerror = () => reject(new Error("WebSocket error"));
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new BrowserFailure(`${msg.error.message}${msg.error.data ? `: ${msg.error.data}` : ""}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    };
    ws.onclose = () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new BrowserFailure("headless Chrome closed the connection"));
      }
      this.pending.clear();
    };
  }

  send(method, params = {}, sessionId, timeoutMs = COMMAND_TIMEOUT_MS) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeLimit(`${method} took more than ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    try { this.ws.close(); } catch { /* closed */ }
  }
}

// The share of all processors that other programs used between two processorTimes(). NaN
// when it is not known, also for less than a second: the system counts in steps of 10 ms.
export function othersShare(from, to) {
  if (!from || !to || to.at - from.at < 1000 || !(to.all > from.all)) return NaN;
  return Math.max(0, to.all - from.all - (to.own - from.own)) / ((to.at - from.at) * to.processors);
}

class Browser {
  constructor(conn, cleanup, pid) {
    this.conn = conn;
    this.cleanup = cleanup;
    this.pid = pid; // Chrome's own process, the leader of its process group
    this.own = new Set();
    this.pages = new Map();
    this.closed = false;
    // every target that this module did not open (a window.open, a popup, the first
    // blank tab) is attached while it waits, recorded on the page that opened it, and
    // closed before it can load anything
    this.foreign = new Set();
    conn.listeners.add((msg) => {
      if (msg.method === "Fetch.requestPaused" && this.foreign.has(msg.sessionId)) {
        this.conn.send("Fetch.failRequest", { requestId: msg.params.requestId, errorReason: "BlockedByClient" }, msg.sessionId, 5000).catch(() => {});
        return;
      }
      if (msg.method !== "Target.attachedToTarget" || msg.sessionId) return;
      const info = msg.params?.targetInfo || {};
      if (this.own.has(info.targetId)) return;
      const opener = this.pages.get(info.openerId);
      if (opener) opener.refused.push(`a new ${info.type || "target"} was closed${info.url ? `: ${String(info.url).slice(0, 200)}` : ""}`);
      // it waits for us: let it run with every request refused (the page that opened
      // it is held until it runs), then close it
      const sid = msg.params.sessionId;
      this.foreign.add(sid);
      (async () => {
        await this.conn.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sid, 5000).catch(() => {});
        await this.conn.send("Runtime.runIfWaitingForDebugger", {}, sid, 5000).catch(() => {});
        await this.conn.send("Target.closeTarget", { targetId: info.targetId }, undefined, 5000).catch(() => {});
      })();
    });
  }

  // The processor time used so far, in ms, by every program on this host and by Chrome and
  // the runner alone: see othersShare. Null when Chrome does not say. Under WSL this is Linux
  // only: work on the Windows side is not seen. What is left then is the time limit of the
  // known-good sample (KNOWN_GOOD_MS in video.mjs), which a busy Windows makes slow as well.
  async processorTimes() {
    try {
      const { processInfo } = await this.conn.send("SystemInfo.getProcessInfo", {}, undefined, 5000);
      const cpus = os.cpus();
      const runner = process.cpuUsage();
      return {
        at: Date.now(),
        processors: cpus.length,
        all: cpus.reduce((a, { times: t }) => a + t.user + t.nice + t.sys + t.irq, 0),
        own: processInfo.reduce((a, p) => a + p.cpuTime * 1000, 0) + (runner.user + runner.system) / 1000,
      };
    } catch (err) {
      if (/closed the connection/.test(err.message)) throw err;
      return null;
    }
  }

  async newPage({ width = 1280, height = 720, origin } = {}) {
    if (!origin) throw new Error("a page needs the address it may load from");
    const { targetId } = await this.conn.send("Target.createTarget", { url: "about:blank" });
    this.own.add(targetId);
    const { sessionId } = await this.conn.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this.conn, sessionId, origin);
    this.pages.set(targetId, page);
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map((m) => page.send(m)));
    await this.conn.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    return page;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try { await this.conn.send("Browser.close", {}, undefined, 5000); } catch { /* already gone */ }
    this.conn.close();
    await this.cleanup();
  }
}

// Whether a page with this origin may request this URL: only its own address, and the
// URLs a browser makes up itself.
export function requestAllowed(url, origin) {
  const u = String(url);
  if (/^(?:data|blob|about):/i.test(u)) return true;
  return u === origin || u.startsWith(`${origin}/`);
}

class Page {
  constructor(conn, sessionId, origin) {
    Object.assign(this, { conn, sessionId, origin });
    this.consoleErrors = [];
    this.exceptions = [];
    this.outside = [];
    this.refused = [];
    this.failed = [];
    this.loaded = null;
    conn.listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      const p = msg.params || {};
      if (msg.method === "Fetch.requestPaused") {
        const url = p.request?.url || "";
        if (requestAllowed(url, this.origin)) this.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
        else {
          this.refused.push(`${p.resourceType || "request"} ${url.slice(0, 200)}`);
          this.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        }
      } else if (msg.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "assert")) {
        this.consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ").slice(0, 300));
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = p.exceptionDetails || {};
        this.exceptions.push(String(d.exception?.description || d.text || "uncaught exception").split("\n")[0].slice(0, 300));
      } else if (msg.method === "Log.entryAdded" && p.entry?.level === "error") {
        this.consoleErrors.push(`${p.entry.source}: ${p.entry.text}`.slice(0, 300));
      } else if (msg.method === "Network.requestWillBeSent") {
        const url = p.request?.url || "";
        if (!requestAllowed(url, this.origin)) this.outside.push(url.slice(0, 200));
      } else if (msg.method === "Network.loadingFailed" && !p.canceled) {
        this.failed.push(`${p.errorText || "failed"}${p.blockedReason ? ` (${p.blockedReason})` : ""}`);
      } else if (msg.method === "Network.responseReceived" && p.response?.status >= 400) {
        this.failed.push(`HTTP ${p.response.status} for ${String(p.response.url).slice(0, 200)}`);
      } else if (msg.method === "Page.loadEventFired") {
        this.loaded?.();
      }
    });
  }

  send(method, params, timeoutMs) {
    return this.conn.send(method, params, this.sessionId, timeoutMs);
  }

  // Resolves when the load event has fired, or fails after the time limit.
  async goto(url, { timeoutMs = 20_000 } = {}) {
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new TimeLimit(`the page did not finish loading within ${timeoutMs / 1000} s`)), timeoutMs);
      this.loaded = () => { clearTimeout(timer); resolve(); };
    });
    // on a very busy host the time may be up before Chrome has answered the next line
    loaded.catch(() => {});
    const nav = await this.send("Page.navigate", { url });
    if (nav.errorText) throw new BrowserFailure(`the page could not be opened: ${nav.errorText}`);
    await loaded;
  }

  // Throws TimeLimit when Chrome stopped the script (it then says only "Internal error").
  async runScript(params, timeoutMs, where) {
    const t0 = Date.now();
    return this.send("Runtime.evaluate", { ...params, awaitPromise: true, timeout: timeoutMs }, timeoutMs + 5000).catch((err) => {
      throw Date.now() - t0 >= timeoutMs && !/closed the connection/.test(err.message) ? new TimeLimit(`a script in ${where} took more than ${timeoutMs / 1000} s`) : err;
    });
  }

  // The value of an expression; a promise is awaited. Throws with the page's error text.
  async evaluate(expression, { timeoutMs = 20_000 } = {}) {
    const r = await this.runScript({ expression, returnByValue: true }, timeoutMs, "the page");
    if (r.exceptionDetails) throw new BrowserFailure(`in the page: ${String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split("\n")[0]}`);
    return r.result.value;
  }

  // The same, in a world of its own (Page.createIsolatedWorld): it sees the page's DOM
  // and styles, but none of the page's JavaScript, so the page cannot change what
  // getComputedStyle, Range, document.fonts or elementsFromPoint answer here.
  async evaluateIsolated(expression, { timeoutMs = 20_000, returnByValue = true } = {}) {
    const contextId = await this.isolatedWorld();
    const r = await this.runScript({ expression, contextId, returnByValue }, timeoutMs, "the judge's world");
    if (r.exceptionDetails) throw new BrowserFailure(`in the judge's world: ${String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split("\n")[0]}`);
    return returnByValue ? r.result.value : r.result;
  }

  // The processor time that the page's main thread has used so far, in seconds: with the
  // time on the clock it tells a page that works too long from a host that is busy. NaN
  // when Chrome does not say.
  async cpuSeconds() {
    try {
      if (!this.timed) await this.send("Performance.enable", { timeDomain: "threadTicks" }, 5000);
      this.timed = true;
      const { metrics } = await this.send("Performance.getMetrics", {}, 5000);
      return metrics.find((m) => m.name === "TaskDuration")?.value ?? NaN;
    } catch (err) {
      if (err instanceof TimeLimit) return NaN;
      throw err;
    }
  }

  async isolatedWorld() {
    const { frameTree } = await this.send("Page.getFrameTree");
    const frameId = frameTree.frame.id;
    if (this.world?.frameId === frameId && this.world.loaderId === frameTree.frame.loaderId) return this.world.contextId;
    const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId, worldName: "gc-model-test-judge", grantUniveralAccess: false });
    this.world = { frameId, loaderId: frameTree.frame.loaderId, contextId: executionContextId };
    return executionContextId;
  }

  // The fonts Chrome really drew the text of each element with (CSS.getPlatformFontsForNode),
  // for elements kept by the judge's world in a list named `listName`.
  async drawnFonts(listName, count) {
    await this.send("DOM.enable").catch(() => {});
    await this.send("CSS.enable").catch(() => {});
    await this.send("DOM.getDocument", { depth: 0 }).catch(() => {});
    const out = [];
    for (let i = 0; i < count; i += 1) {
      try {
        const r = await this.evaluateIsolated(`${listName}[${i}]`, { returnByValue: false });
        const { nodeId } = await this.send("DOM.requestNode", { objectId: r.objectId });
        const { fonts } = await this.send("CSS.getPlatformFontsForNode", { nodeId });
        out.push((fonts || []).map((f) => ({ family: f.familyName, custom: Boolean(f.isCustomFont), glyphs: f.glyphCount })));
      } catch {
        out.push(null);
      }
    }
    return out;
  }

  // Waits until the expression is true, checking every 100 ms.
  async waitFor(expression, { timeoutMs = 10_000 } = {}) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (await this.evaluate(`Boolean(${expression})`).catch(() => false)) return true;
      if (Date.now() > until) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async screenshot({ format = "png", quality } = {}) {
    const { data } = await this.send("Page.captureScreenshot", { format, ...(quality ? { quality } : {}), captureBeyondViewport: false });
    return Buffer.from(data, "base64");
  }
}
