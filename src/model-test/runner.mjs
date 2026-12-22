// Core runner for the model test set: folders, the request cap, one request at a
// time to the local router, and the decision whether an answer may be scored.
// Zero-dependency.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = 4010;
const PACK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PAUSES_MS = [15000, 30000, 60000, 120000];
const MAX_WAIT_MS = 10 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 10 * 1000;
const IDLE_TIMEOUT_MS = 3 * 60 * 1000;
const TOTAL_TIMEOUT_MS = 20 * 60 * 1000;

// ---------- run folder ----------

export function defaultOutDir() {
  return process.env.GC_MODEL_TEST_OUT_DIR || path.join(os.homedir(), ".local", "share", "gc-free-router", "model-tests");
}

export function newRunId() {
  return `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

export const isValidRunId = (id) => /^[A-Za-z0-9_-]+$/.test(String(id));

export function resolveRouter() {
  const given = String(process.env.GC_FREEROUTER_PORT || DEFAULT_PORT);
  // digits only: Number() would also read 4e3 as 4000 and 0x1F as 31
  const port = /^\d+$/.test(given) ? Number(given) : NaN;
  return { baseUrl: `http://127.0.0.1:${port}`, port };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export const writeJsonAtomic = (file, obj) => writeFileAtomic(file, JSON.stringify(obj, null, 2));

// A JSON file, or null when it is missing or unreadable.
export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export const loadRunMeta = (dir) => readJson(path.join(dir, "run.json"));
export const saveRunMeta = (dir, meta) => writeJsonAtomic(path.join(dir, "run.json"), meta);

// Run output holds web pages of third parties and must never be committed, so it
// may not be inside this project, in whatever folder the command was started.
export function isInsideRepo(outBase) {
  let dir = path.resolve(outBase);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  for (let d = fs.realpathSync(dir); ; d = path.dirname(d)) {
    if (d === fs.realpathSync(PACK_ROOT) || fs.existsSync(path.join(d, "model-tests", "fixtures"))) return true;
    if (path.dirname(d) === d) return false;
  }
}

export const safeName = (model) => model.replace(/[^a-zA-Z0-9._-]/g, "_");

export function modelDir(dir, model) {
  return ensureDir(path.join(dir, "runs", safeName(model)));
}

export const stageResultPath = (dir, model, stage) => path.join(dir, "runs", safeName(model), `${stage}.result.json`);

// ---------- one file for every request ----------

const requestPrefix = (model) => `${safeName(model)}--`;

// Every request of this run to one model, from all sessions, retries included.
// The name alone counts, so that an unreadable record is still one request.
export function requestFiles(dir, model) {
  const reqDir = path.join(dir, "requests");
  if (!fs.existsSync(reqDir)) return [];
  return fs.readdirSync(reqDir).filter((f) => f.startsWith(requestPrefix(model)) && f.endsWith(".json")).sort().map((f) => path.join(reqDir, f));
}

export const countPriorRequests = (dir, model) => requestFiles(dir, model).length;

// ---------- reading the answer ----------

// delta.content is text, or a list of parts with the thinking in parts of its own
function addContent(out, content) {
  if (typeof content === "string") out.text += content;
  for (const part of Array.isArray(content) ? content : []) {
    if (typeof part === "string") out.text += part;
    else if (part && typeof part.text === "string") out[/think|reason/.test(part.type || "") ? "reasoning" : "text"] += part.text;
    else if (part && Array.isArray(part.thinking)) out.reasoning += part.thinking.map((t) => (t && t.text) || "").join("");
  }
}

function addReasoning(out, m) {
  const r = typeof m.reasoning_content === "string" ? m.reasoning_content : m.reasoning;
  if (typeof r === "string") out.reasoning += r;
}

// Some models write their thinking into the answer. It is kept, but not scored.
function splitThinking(out) {
  const m = /^\s*<(think|thinking|thought)>/i.exec(out.text);
  if (m) {
    const end = out.text.toLowerCase().indexOf(`</${m[1].toLowerCase()}>`);
    out.reasoning += end < 0 ? out.text.slice(m[0].length) : out.text.slice(m[0].length, end);
    out.text = end < 0 ? "" : out.text.slice(end + m[1].length + 3).trimStart();
    return;
  }
  // the opening tag is sometimes part of the model's own template
  const close = /^[ \t]*<\/think>[ \t]*$/im.exec(out.text);
  if (close && !/<think>/i.test(out.text.slice(0, close.index))) {
    out.reasoning += out.text.slice(0, close.index);
    out.text = out.text.slice(close.index + close[0].length).trimStart();
  }
}

const errorText = (e) => (typeof e === "string" ? e : [e && e.code, e && e.message].filter(Boolean).join(" ") || "no details").slice(0, 300);

// A stream or a plain JSON body as one answer. `finish` stays null when the
// provider never said that the answer was finished: nothing is filled in.
export function readAnswer(raw, contentType = "") {
  const out = { text: "", reasoning: "", toolCalls: [], finish: null, usage: null, providerModel: null, error: null };
  const streamed = contentType.includes("text/event-stream") || /^\s*(?:data:|event:|:)/.test(raw);
  if (!streamed) {
    let json = null;
    try { json = JSON.parse(raw); } catch { /* reported below */ }
    const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
    if (json && json.error) out.error = `error in the answer: ${errorText(json.error)}`;
    else if (!choice) out.error = "malformed response";
    else {
      const m = choice.message || {};
      addContent(out, m.content);
      addReasoning(out, m);
      out.toolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      out.finish = typeof choice.finish_reason === "string" ? choice.finish_reason : null;
      out.usage = json.usage || null;
      out.providerModel = json.model || null;
    }
    splitThinking(out);
    return out;
  }
  const calls = new Map();
  let event = "";
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) event = "";
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      out.error ??= "unreadable part in the stream";
      continue;
    }
    if (event === "error" || (chunk && chunk.error)) {
      out.error ??= `error in the stream: ${errorText((chunk && chunk.error) || chunk)}`;
      continue;
    }
    if (!chunk || typeof chunk !== "object") continue;
    if (chunk.model) out.providerModel = chunk.model;
    if (chunk.usage) out.usage = chunk.usage;
    const choice = (Array.isArray(chunk.choices) ? chunk.choices : []).find((c) => c && (c.index ?? 0) === 0);
    if (!choice) continue;
    const delta = choice.delta || choice.message || {};
    addContent(out, delta.content);
    addReasoning(out, delta);
    if (typeof choice.finish_reason === "string" && choice.finish_reason) out.finish = choice.finish_reason;
    for (const tc of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const i = tc.index ?? 0;
      const call = calls.get(i) || { id: null, type: "function", function: { name: "", arguments: "" } };
      if (tc.id) call.id = tc.id;
      if (tc.function && tc.function.name) call.function.name += tc.function.name;
      if (tc.function && tc.function.arguments) call.function.arguments += tc.function.arguments;
      calls.set(i, call);
    }
  }
  out.toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  splitThinking(out);
  return out;
}

function post(body, headers) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const started = performance.now();
    const chunks = [];
    let done = false;
    let timer = null;
    let connectTimer = null;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(connectTimer);
      fn(value);
    };
    const fail = (err) => {
      err.partial = Buffer.concat(chunks).toString("utf8");
      finish(reject, err);
    };
    const req = http.request(`${resolveRouter().baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": data.length, ...headers },
      timeout: IDLE_TIMEOUT_MS,
    }, (res) => {
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => finish(resolve, { status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks).toString("utf8"), seconds: (performance.now() - started) / 1000 }));
      res.on("error", fail);
      res.on("close", () => fail(new Error("connection closed before the answer was complete")));
    });
    timer = setTimeout(() => req.destroy(new Error("no complete answer within 20 minutes")), TOTAL_TIMEOUT_MS);
    // Nothing leaves before there is a connection, so this limit ends like a refused connection.
    req.on("socket", (socket) => {
      if (!socket.connecting) return;
      connectTimer = setTimeout(() => req.destroy(Object.assign(new Error("no connection within 10 seconds"), { syscall: "connect" })), CONNECT_TIMEOUT_MS);
      socket.once("connect", () => clearTimeout(connectTimer));
    });
    req.on("timeout", () => req.destroy(new Error("no data for 3 minutes")));
    req.on("error", fail);
    req.end(data);
  });
}

// Is the router still there? One plain connection, on which nothing is sent.
function routerConnects() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: resolveRouter().port });
    const end = (ok) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => end(false), CONNECT_TIMEOUT_MS);
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
  });
}

// ---------- the runner ----------

// How a stage failed. None of these is a score, and all are tried again on resume.
export const FAILED = {
  cached: "not valid: cached answer",
  another: "served by another model",
  unavailable: "model unavailable",
  notFound: "model not found at the provider",
  cap: "request cap reached",
  cutOff: "cut off",
  notFinished: "not finished",
};

// Ends a stage without a score. `modelDown`: the model stayed unavailable or was not
// found, so the stages after this one are not sent in this session.
export class StageFailure extends Error {
  constructor(status, reason, { modelDown = false } = {}) {
    super(reason);
    this.status = status;
    this.reason = reason;
    this.modelDown = modelDown;
  }
}

// The router's error and its failover trail, when the body holds them.
function routerError(raw) {
  try {
    const e = JSON.parse(raw).error;
    return { code: e?.code ?? null, trail: Array.isArray(e?.failoverTrail) ? e.failoverTrail.map(String) : [] };
  } catch {
    return { code: null, trail: [] };
  }
}

// `broke` says how the last connection ended, when there was one.
export class RouterNotReachable extends StageFailure {
  constructor(broke) {
    super(FAILED.notFinished, `${broke ? `the connection broke off: ${broke}, and ` : ""}the router does not answer on ${resolveRouter().baseUrl}`);
  }
}

const isCacheHit = (headers) => /^(?:true|1|yes|hit)$/i.test(String(headers["x-gc-cache-hit"] ?? "").trim());

export class Runner {
  constructor({ dir, model, maxRequests = 30, clock }) {
    Object.assign(this, { dir, model, maxRequests });
    this.clock = clock || { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    this.used = { requests: 0, retries: 0, waitedSeconds: 0, seconds: 0, usage: [] };
    this.events = [];
    // sent requests of this session, by whether the router gave a complete reply with anything in it
    this.answered = 0;
    this.unanswered = 0;
  }

  get requestsUsed() {
    return countPriorRequests(this.dir, this.model);
  }

  // Figures and events since the last call, for one stage.
  takeStageFigures() {
    const { requests, retries, waitedSeconds, seconds, usage } = this.used;
    // one answer without figures makes the sum unknown: nothing is guessed
    const sum = (key) => (usage.every((u) => Number.isFinite(u && u[key])) ? usage.reduce((a, u) => a + u[key], 0) : null);
    const figures = { requests, retries, waited_seconds: waitedSeconds, seconds: Number(seconds.toFixed(2)), tokens: sum("completion_tokens"), tokens_in: sum("prompt_tokens"), events: this.events };
    this.used = { requests: 0, retries: 0, waitedSeconds: 0, seconds: 0, usage: [] };
    this.events = [];
    return figures;
  }

  // Writes the record before the request leaves, so that a request is counted
  // even if this process is stopped. The exclusive flag keeps two sessions of
  // the same run from using the same place under the cap.
  reserve(stage, body) {
    const reqDir = ensureDir(path.join(this.dir, "requests"));
    for (;;) {
      const files = requestFiles(this.dir, this.model);
      if (files.length >= this.maxRequests) {
        throw new StageFailure(FAILED.cap, `request cap reached: ${files.length} of ${this.maxRequests} requests sent to this model in this run`);
      }
      const last = files.length ? Number(path.basename(files.at(-1)).slice(requestPrefix(this.model).length, -5)) || files.length : 0;
      const file = path.join(reqDir, `${requestPrefix(this.model)}${String(last + 1).padStart(4, "0")}.json`);
      const record = { request: last + 1, stage, model: this.model, request_body: body, sent_at: new Date().toISOString(), outcome: "sent" };
      try {
        fs.writeFileSync(file, JSON.stringify(record, null, 2), { flag: "wx" });
        this.used.requests += 1;
        return { file, record };
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
  }

  // Sends one question and returns the answer, or throws a StageFailure.
  // `allow` names ends other than "stop" that this question accepts. HTTP errors
  // other than 429 and 503 are returned as { httpError }.
  async request(stage, body, { allow = [] } = {}) {
    let waited = 0;
    let cacheHits = 0;
    let refusals = 0;
    // the provider said HTTP 404 for this model behind one of the router's refusals
    let notFound = false;
    for (let attempt = 1; ; attempt += 1) {
      const sent = { ...body, model: this.model, stream: true, stream_options: { include_usage: true }, user: `model-test-${crypto.randomUUID()}` };
      const { file, record } = this.reserve(stage, sent);
      if (attempt > 1) this.used.retries += 1;
      const save = (fields) => writeJsonAtomic(file, Object.assign(record, fields));
      const fail = (status, reason, opts) => {
        save({ outcome: `${status}: ${reason}` });
        this.events.push(reason);
        throw new StageFailure(status, reason, opts);
      };

      let resp;
      try {
        resp = await post(sent, { "x-gc-project": "gc-free-router", "x-gc-job": "model-test" });
      } catch (err) {
        // No connection was made: refused, or no reply at all (a firewall drops it, ETIMEDOUT).
        // After a connection the system call is another one, and the request counts as sent.
        if (err.syscall === "connect") {
          fs.unlinkSync(file); // nothing was sent
          this.used.requests -= 1;
          throw new RouterNotReachable();
        }
        this.unanswered += 1;
        save({ response_raw: err.partial });
        // the request stays counted, but without a router the next ones would be wasted
        if (!(await routerConnects())) {
          const gone = new RouterNotReachable(err.message);
          save({ outcome: `${gone.status}: ${gone.reason}` });
          this.events.push(gone.reason);
          throw gone;
        }
        fail(FAILED.notFinished, `the connection broke off: ${err.message}`);
      }
      const { status, headers, raw, seconds } = resp;
      // an error is an answer too, an empty reply is none
      if (raw.trim()) this.answered += 1;
      else this.unanswered += 1;
      save({
        outcome: `HTTP ${status}`,
        response_status: status,
        response_headers_x_gc: Object.fromEntries(Object.entries(headers).filter(([k]) => k.startsWith("x-gc"))),
        seconds: Number(seconds.toFixed(3)),
        response_raw: raw,
      });

      // The router's word for a model that its provider took out of service for now: do not wait for it.
      if (status === 503) {
        let error = null;
        try { error = JSON.parse(raw).error; } catch { /* no details */ }
        if (error?.code === "MODEL_OUT_OF_SERVICE") {
          this.used.seconds += seconds;
          fail(FAILED.unavailable, `model unavailable: HTTP ${status}: ${errorText(error)}`);
        }
      }
      if (status === 429 || status === 503) {
        const pause = PAUSES_MS[Math.min(refusals, PAUSES_MS.length - 1)];
        refusals += 1;
        const { code, trail } = routerError(raw);
        if (status === 503 && trail.some((t) => t === `${this.model}:http-404`)) notFound = true;
        // the provider said it has no such model: waiting will not bring it back
        if (notFound) {
          const why = code || trail.length ? errorText({ code, message: trail.join(", ") }) : "";
          fail(FAILED.notFound, `model not found at the provider: the provider answered HTTP 404 for ${this.model}, and the router said HTTP ${status}${why ? ` (${why})` : ""}`, { modelDown: true });
        }
        if (waited + pause > MAX_WAIT_MS) {
          const why = code || trail.length ? errorText({ code, message: trail.join(", ") }) : "";
          const minutes = Math.round(waited / 60000);
          // a lasting 429 is a rate limit, not a model that is gone: the next stages are still asked
          fail(FAILED.unavailable, `model unavailable: still HTTP ${status} after ${minutes} minutes of waiting${why ? ` (${why})` : ""}`, { modelDown: status === 503 });
        }
        waited += pause;
        this.used.waitedSeconds += pause / 1000;
        await this.clock.sleep(pause);
        continue;
      }
      if (status !== 200) {
        this.used.seconds += seconds;
        let why = raw;
        try {
          const j = JSON.parse(raw);
          why = errorText(j.error ?? { code: j.title, message: j.detail ?? j.message });
        } catch { /* plain text */ }
        // NVIDIA's word for a model it has taken out of service for now. It says nothing about the question.
        if (/\bDEGRADED\b/.test(raw)) fail(FAILED.unavailable, `model unavailable: HTTP ${status}: ${why}`);
        return { httpError: status, reason: `HTTP ${status}: ${String(why).slice(0, 300)}` };
      }

      if (isCacheHit(headers)) {
        cacheHits += 1;
        save({ outcome: "cached answer" });
        if (cacheHits >= 2) fail(FAILED.cached, "not valid: cached answer, twice in a row, also with a new user value");
        this.events.push("a cached answer was thrown away and the question sent again");
        continue;
      }

      // exactly the model and provider that were asked for; no header is a failure
      const provider = headers["x-gc-provider"];
      const served = headers["x-gc-model"];
      if (!provider || !served) fail(FAILED.another, "served by another model: the router did not say which model answered");
      if (`${provider}/${served}` !== this.model) fail(FAILED.another, `served by another model: ${provider}/${served}`);

      const answer = readAnswer(raw, String(headers["content-type"] || ""));
      const end = String(answer.finish ?? "").toLowerCase();
      this.used.seconds += seconds;
      this.used.usage.push(answer.usage);
      save({ answer });
      if (answer.providerModel && !sameModel(answer.providerModel, served)) this.events.push(`the provider calls the answering model "${answer.providerModel}"`);
      if (answer.error) fail(FAILED.notFinished, answer.error);
      if (!end) fail(FAILED.notFinished, "the answer ended without a finish reason");
      if (end !== "stop" && !allow.includes(end)) {
        if (end === "length") fail(FAILED.cutOff, `cut off at the limit of ${body.max_tokens} tokens`);
        fail(FAILED.notFinished, `the answer ended with "${end}"`);
      }
      save({ outcome: "answered" });
      return { ...answer, finish: end, seconds };
    }
  }
}

// "models/gemini-3.5-flash" and "gemini-3.5-flash-001" are the model "gemini-3.5-flash".
function sameModel(reported, asked) {
  const key = (s) => String(s).toLowerCase().split("/").at(-1).replace(/[^a-z0-9]/g, "");
  const extra = key(reported).startsWith(key(asked)) ? key(reported).slice(key(asked).length) : null;
  return extra !== null && /^\d*$/.test(extra);
}
