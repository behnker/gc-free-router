// Core runner for the model test set. Zero-dependency.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execSync } from "node:child_process";

const DEFAULT_PORT = 4010;

export function defaultOutDir() {
  return process.env.GC_MODEL_TEST_OUT_DIR || path.join(os.homedir(), ".local", "share", "gc-free-router", "model-tests");
}

export function newRunId() {
  return `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

export function resolveRouter() {
  const port = Number(process.env.GC_FREEROUTER_PORT || DEFAULT_PORT);
  return { baseUrl: `http://127.0.0.1:${port}`, port };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadRunMeta(dir) {
  const file = path.join(dir, "run.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function saveRunMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify(meta, null, 2));
}

export function recordedStages(dir) {
  const stages = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".result.json")) {
      const key = f.replace(/\.result\.json$/, "");
      try {
        stages[key] = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      } catch {
        // ignore malformed
      }
    }
  }
  return stages;
}

export function stageResultPath(dir, stage) {
  return path.join(dir, `${stage}.result.json`);
}

export function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

export function countPriorRequests(dir, model) {
  const reqDir = path.join(dir, "requests");
  if (!fs.existsSync(reqDir)) return 0;
  const sanitized = model.replace(/[^a-zA-Z0-9._-]/g, "_");
  let n = 0;
  for (const f of fs.readdirSync(reqDir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(reqDir, f), "utf8"));
      if (rec.model === model) n += 1;
    } catch { /* unreadable */ }
  }
  return n;
}

export function isInsideRepo(outBase) {
  const gitRoot = (() => {
    try {
      return execSync("git rev-parse --show-toplevel", { encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  })();
  if (!gitRoot) return false;
  const resolved = path.resolve(outBase);
  return resolved === gitRoot || resolved.startsWith(gitRoot + path.sep);
}

export function modelDir(dir, model) {
  const d = path.join(dir, "runs", model.replace(/[^a-zA-Z0-9._-]/g, "_"));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function requestRecordPath(dir, model, reqId) {
  return path.join(dir, "requests", `${model.replace(/[^a-zA-Z0-9._-]/g, "_")}-${reqId}.json`);
}

export function recordRequest(dir, model, reqId, rec) {
  fs.mkdirSync(path.join(dir, "requests"), { recursive: true });
  fs.writeFileSync(requestRecordPath(dir, model, reqId), JSON.stringify(rec, null, 2));
}

function assembleSseBody(raw) {
  const lines = String(raw || "").split(/\r?\n/);
  let content = "";
  let finishReason = null;
  let model = null;
  let usage = null;
  let id = null;
  let created = null;
  let reasoning = "";
  const toolCalls = new Map();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("data:")) continue;
    const data = t.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let chunk = null;
    try { chunk = JSON.parse(data); } catch { continue; }
    if (chunk.id) id = chunk.id;
    if (chunk.created) created = chunk.created;
    if (chunk.model) model = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    const ch = chunk && chunk.choices && chunk.choices[0];
    if (!ch) continue;
    const delta = ch.delta || {};
    if (typeof delta.content === "string") content += delta.content;
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
    if (typeof delta.reasoning === "string") reasoning += delta.reasoning;
    if (typeof ch.finish_reason === "string") finishReason = ch.finish_reason;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const prev = toolCalls.get(idx) || { index: idx, id: tc.id || null, type: tc.type || "function", function: { name: "", arguments: "" } };
        if (tc.id) prev.id = tc.id;
        if (tc.type) prev.type = tc.type;
        if (tc.function) {
          if (tc.function.name) prev.function.name += tc.function.name;
          if (tc.function.arguments) prev.function.arguments += tc.function.arguments;
        }
        toolCalls.set(idx, prev);
      }
    }
  }
  const toolCallArr = [...toolCalls.values()].sort((a, b) => a.index - b.index);
  const message = { role: "assistant", content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCallArr.length) message.tool_calls = toolCallArr;
  return {
    id: id || null,
    created: created || null,
    model: model || null,
    object: "chat.completion",
    choices: [{ index: 0, message, finish_reason: finishReason || "stop" }],
    usage: usage || null,
  };
}

function postJson(baseUrl, pathname, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const started = Date.now();
    const parsed = new URL(`${baseUrl}${pathname}`);
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: "POST",
      headers: { "content-type": "application/json", "content-length": data.length, ...headers },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const contentType = String(res.headers["content-type"] || "");
        let json = null;
        let assembled = null;
        if (contentType.includes("text/event-stream")) {
          try { assembled = assembleSseBody(raw); } catch { assembled = null; }
          json = assembled;
        } else {
          try { json = JSON.parse(raw); } catch { json = null; }
        }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw, assembled: !!assembled, responseTimeMs: Date.now() - started });
      });
      res.on("error", (err) => reject(err));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => reject(err));
    req.write(data);
    req.end();
  });
}

export class BudgetExhaustedError extends Error {
  constructor() {
    super("max requests per model reached");
    this.name = "BudgetExhaustedError";
  }
}

export class Runner {
  constructor({ dir, model, maxRequests, clock, initialUsed = 0 }) {
    this.dir = dir;
    this.model = model;
    this.maxRequests = maxRequests;
    this.clock = clock || { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    this.requestsUsed = initialUsed;
    this.requestCounter = 0;
    this.modelDir = modelDir(dir, model);
  }

  _headers() {
    return {
      "x-gc-project": "gc-free-router",
      "x-gc-job": "model-test",
    };
  }

  budgetLeft() {
    return this.maxRequests - this.requestsUsed;
  }

  async request(stage, body, { timeoutMs = 120000 } = {}) {
    if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();

    const headers = this._headers();
    const startedAt = this.clock.now();
    let attempts = 0;
    let pausedMs = 0;
    let userValue = `model-test-${this.model.replace(/[^a-zA-Z0-9._-]/g, "_")}-${stage}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const reqId = `${stage}-${++this.requestCounter}`;

    // Per-request retry window: 10 minutes of growing pauses.
    let elapsedPause = 0;
    const pauses = [15000, 30000, 60000, 120000];
    let pi = 0;
    let pause = pauses[0];
    while (true) {
      if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
      attempts += 1;
      this.requestsUsed += 1;

      const requestBody = { ...body, model: this.model, stream: true, stream_options: { include_usage: true }, user: userValue };
      let resp;
      try {
        resp = await postJson(resolveRouter().baseUrl, "/v1/chat/completions", requestBody, headers, timeoutMs);
      } catch (err) {
        this._record(reqId, stage, requestBody, null, {
          error: String(err.message || err),
          servedByAnotherModel: null,
          durationMs: this.clock.now() - startedAt,
          attempts,
        });
        if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
        throw err;
      }

      const provider = resp.headers["x-gc-provider"] || resp.headers["x-gc_provider"] || null;
      const modelHdr = resp.headers["x-gc-model"] || resp.headers["x-gc_model"] || null;
      const servedComposite = provider && modelHdr ? `${provider}/${modelHdr}` : null;
      const cacheHit = String(resp.headers["x-gc-cache-hit"] || resp.headers["x-gc_cache_hit"] || "").toLowerCase() === "true";
      const mismatch = servedComposite ? servedComposite.trim() !== String(this.model).trim() : (resp.status < 400);

      this._record(reqId, stage, requestBody, resp, {
        servedBy: modelHdr || null,
        servedByAnotherModel: mismatch ? (servedComposite || "unknown") : null,
        durationMs: this.clock.now() - startedAt,
        attempts,
      });

      if (cacheHit && resp.status < 400) {
        // Cache hit: resend with a new user value (counts against the cap)
        userValue = `model-test-${this.model.replace(/[^a-zA-Z0-9._-]/g, "_")}-${stage}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        continue;
      }

      if (resp.status === 503 || resp.status === 429) {
        if (elapsedPause + pause > 10 * 60 * 1000) {
          return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: mismatch ? (servedComposite || "unknown") : null, unavailable: true, attempts, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt, elapsedPauseMs: elapsedPause };
        }
        if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
        elapsedPause += pause;
        pausedMs += pause;
        await this.clock.sleep(pause);
        pi = Math.min(pi + 1, pauses.length - 1);
        pause = pauses[pi];
        if (pi >= pauses.length - 1) pause = 120000;
        continue;
      }

      if (mismatch) {
        return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: servedComposite || "unknown", modelServed: servedComposite, attempts, unavailable: false, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
      }

      if (resp.status < 400 && !resp.unavailable && resp.body != null && typeof resp.body.choices === "undefined") {
        return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: null, modelServed: servedComposite, modelAsked: this.model, attempts, unavailable: false, malformed: true, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
      }

      const content = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && resp.body.choices[0].message.content;
      const hasToolCalls = resp.body && resp.body.choices && resp.body.choices[0] && resp.body.choices[0].message && Array.isArray(resp.body.choices[0].message.tool_calls) && resp.body.choices[0].message.tool_calls.length > 0;
      if (resp.status < 400 && resp.body != null && typeof content !== "string" && !hasToolCalls) {
        return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: null, modelServed: servedComposite, modelAsked: this.model, attempts, unavailable: false, malformed: true, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
      }

      return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: null, modelServed: servedComposite, modelAsked: this.model, attempts, unavailable: false, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt, elapsedPauseMs: elapsedPause };
    }
  }

  _record(reqId, stage, requestBody, resp, extra) {
    const rec = {
      request_id: reqId,
      stage,
      model: this.model,
      request_body: requestBody,
      response_status: resp ? resp.status : null,
      response_headers_x_gc: resp ? Object.fromEntries(Object.entries(resp.headers).filter(([k]) => k.startsWith("x-gc"))) : {},
      response_body: resp ? resp.body : null,
      response_raw: resp ? resp.raw : null,
      ...extra,
      recorded_at: new Date().toISOString(),
    };
    recordRequest(this.dir, this.model, reqId, rec);
  }
}

export function retryPauses() {
  return [15000, 30000, 60000, 120000];
}

export function markServedByAnother(resp) {
  const modelAsked = resp.request_body && resp.request_body.model;
  const served = resp.headers && (resp.headers["x-gc-model"] || resp.headers["x-gc_model"]);
  return modelAsked && served && String(modelAsked).trim() !== String(served).trim();
}
