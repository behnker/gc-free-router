// Headless Chrome through the DevTools protocol, with Node's own WebSocket.
// No dependencies. The browser keeps its sandbox, starts with an empty profile in
// a temporary folder, and can reach no host but 127.0.0.1: every other name fails
// to resolve, and every request is recorded, so that a page that tries to load
// anything from outside is seen.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const START_TIMEOUT_MS = 30_000;
const COMMAND_TIMEOUT_MS = 60_000;

export class BrowserFailure extends Error {}

export async function launchBrowser({ chrome, timeoutMs = START_TIMEOUT_MS } = {}) {
  if (!chrome) throw new BrowserFailure("no headless Chrome");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gc-model-test-chrome-"));
  const child = spawn(chrome, [
    "--headless", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio",
    "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--hide-scrollbars", "--force-color-profile=srgb",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const cleanup = () => {
    try { child.kill("SIGKILL"); } catch { /* gone */ }
    fs.rmSync(profile, { recursive: true, force: true });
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
    cleanup();
    throw e;
  }
  const conn = await Connection.open(wsUrl).catch((e) => { cleanup(); throw new BrowserFailure(`cannot reach headless Chrome: ${e.message}`); });
  return new Browser(conn, cleanup);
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
        reject(new BrowserFailure(`${method} took more than ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    try { this.ws.close(); } catch { /* closed */ }
  }
}

class Browser {
  constructor(conn, cleanup) {
    this.conn = conn;
    this.cleanup = cleanup;
  }

  async newPage({ width = 1280, height = 720, origin } = {}) {
    const { targetId } = await this.conn.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.conn.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this.conn, sessionId, origin);
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map((m) => page.send(m)));
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    return page;
  }

  async close() {
    try { await this.conn.send("Browser.close", {}, undefined, 5000); } catch { /* already gone */ }
    this.conn.close();
    this.cleanup();
  }
}

class Page {
  constructor(conn, sessionId, origin) {
    Object.assign(this, { conn, sessionId, origin });
    this.consoleErrors = [];
    this.exceptions = [];
    this.outside = [];
    this.failed = [];
    this.loaded = null;
    conn.listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      const p = msg.params || {};
      if (msg.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "assert")) {
        this.consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ").slice(0, 300));
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = p.exceptionDetails || {};
        this.exceptions.push(String(d.exception?.description || d.text || "uncaught exception").split("\n")[0].slice(0, 300));
      } else if (msg.method === "Log.entryAdded" && p.entry?.level === "error") {
        this.consoleErrors.push(`${p.entry.source}: ${p.entry.text}`.slice(0, 300));
      } else if (msg.method === "Network.requestWillBeSent") {
        const url = p.request?.url || "";
        if (this.origin && !url.startsWith(this.origin) && !/^(data|blob|about):/.test(url)) this.outside.push(url.slice(0, 200));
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
      const timer = setTimeout(() => reject(new BrowserFailure(`the page did not finish loading within ${timeoutMs / 1000} s`)), timeoutMs);
      this.loaded = () => { clearTimeout(timer); resolve(); };
    });
    const nav = await this.send("Page.navigate", { url });
    if (nav.errorText) throw new BrowserFailure(`the page could not be opened: ${nav.errorText}`);
    await loaded;
  }

  // The value of an expression; a promise is awaited. Throws with the page's error text.
  async evaluate(expression, { timeoutMs = 20_000 } = {}) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs }, timeoutMs + 5000);
    if (r.exceptionDetails) throw new BrowserFailure(`in the page: ${String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split("\n")[0]}`);
    return r.result.value;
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
