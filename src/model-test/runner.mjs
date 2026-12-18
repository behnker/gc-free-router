// Core runner for the model test set. Zero-dependency.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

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
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString("utf8")); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, body: json, raw: raw.toString("utf8"), responseTimeMs: Date.now() - started });
      });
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
  constructor({ dir, model, maxRequests, clock }) {
    this.dir = dir;
    this.model = model;
    this.maxRequests = maxRequests;
    this.clock = clock || { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    this.requestsUsed = 0;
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
    const requestBody = { ...body, model: this.model };
    const reqId = `${stage}-${++this.requestCounter}`;
    const startedAt = this.clock.now();
    let attempts = 0;
    let lastResponse = null;

    // Per-request retry window: 10 minutes of growing pauses.
    let elapsedPause = 0;
    let pauses = [15000, 30000, 60000, 120000];
    let pi = 0;
    let pause = pauses[0];
    while (true) {
      if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
      attempts += 1;
      this.requestsUsed += 1;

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

      lastResponse = resp;
      const servedBy = resp.headers["x-gc-model"] || resp.headers["x-gc_model"] || null;
      const served = servedBy ? String(servedBy).trim() : null;
      const askedBare = String(this.model).split("/").pop();
      const mismatch = served && served !== String(this.model).trim() && served !== askedBare;

      this._record(reqId, stage, requestBody, resp, {
        servedBy: servedBy || null,
        servedByAnotherModel: mismatch ? servedBy : null,
        durationMs: this.clock.now() - startedAt,
        attempts,
      });

      if (resp.status === 503 || resp.status === 429) {
        // model busy/unavailable: retry with growing pauses
        if (elapsedPause + pause > 10 * 60 * 1000) {
          return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: mismatch ? servedBy : null, unavailable: true, attempts, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
        }
        if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
        elapsedPause += pause;
        await this.clock.sleep(pause);
        pi = Math.min(pi + 1, pauses.length - 1);
        pause = pauses[pi];
        if (pi >= pauses.length - 1) pause = 120000;
        continue;
      }

      if (mismatch) {
        return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: servedBy || "unknown", modelServed: servedBy, attempts, unavailable: false, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
      }

      return { status: resp.status, headers: resp.headers, body: resp.body, servedByAnotherModel: null, modelServed: servedBy, modelAsked: this.model, attempts, unavailable: false, raw: resp.raw, usage: resp.body && resp.body.usage, responseTimeMs: resp.responseTimeMs, durationMs: this.clock.now() - startedAt };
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
