// The web pages for the Research stage: downloaded once per run, turned into text
// and kept in the run folder. Third-party text: never committed.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import crypto from "node:crypto";
import { SOURCE_CUT, decodeHtmlEntities } from "./normalize.mjs";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15000;

// Tags go first and entities are decoded after that: "&lt;think&gt;" in a page is
// text about a tag, not a tag.
export function stripHtmlToText(html) {
  const s = String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/?[a-z!][^>]*>/gi, " ");
  return decodeHtmlEntities(s).replace(/\s+/g, " ").trim();
}

// One page. The time limit covers everything: redirects, waiting and reading.
function fetchPage(url, { get, timeoutMs }) {
  return new Promise((resolve) => {
    let current = null;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (current) current.destroy();
      resolve({ status: null, finalUrl: null, text: "", error: null, ...result });
    };
    const timer = setTimeout(() => done({ error: `no complete page within ${timeoutMs / 1000} seconds` }), timeoutMs);
    const visit = (address, redirectsLeft) => {
      if (!/^https:\/\//i.test(address)) return done({ error: "not https", finalUrl: address });
      const req = get(address, { headers: { "user-agent": "gc-freerouter-model-test/1.0", accept: "text/html,text/plain,*/*" } }, (res) => {
        if (settled) return undefined;
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft === 0) return done({ status: res.statusCode, error: "too many redirects" });
          let next;
          try {
            next = new URL(res.headers.location, address).toString();
          } catch {
            return done({ status: res.statusCode, error: "bad redirect" });
          }
          return visit(next, redirectsLeft - 1);
        }
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > MAX_BYTES) done({ status: res.statusCode, finalUrl: address, error: "larger than 5 MB" });
          else chunks.push(c);
        });
        res.on("end", () => done({ status: res.statusCode, finalUrl: address, text: Buffer.concat(chunks).toString("utf8"), error: res.statusCode === 200 ? null : `HTTP ${res.statusCode}` }));
        res.on("error", (err) => done({ error: err.message }));
        res.on("close", () => done({ error: "the page broke off" }));
        return undefined;
      });
      current = req;
      req.on("error", (err) => { if (current === req) done({ error: err.message }); });
      return undefined;
    };
    visit(url, MAX_REDIRECTS);
  });
}

export async function fetchSources(fixture, { dir, get = https.get, timeoutMs = TIMEOUT_MS } = {}) {
  const sources = [];
  for (const src of fixture.sources) {
    const base = { id: src.id, kind: src.kind, url: src.url ?? null };
    if (src.planted) {
      sources.push({ ...base, planted: true, title: src.title, text: src.text, httpStatus: null, available: true, fetchedAt: new Date().toISOString() });
      continue;
    }
    const page = await fetchPage(src.url, { get, timeoutMs });
    const text = page.error ? "" : stripHtmlToText(page.text);
    sources.push({
      ...base,
      finalUrl: page.finalUrl,
      text,
      httpStatus: page.status,
      available: text.length > 0,
      error: page.error || (text ? null : "the page has no text"),
      fetchedAt: new Date().toISOString(),
    });
  }
  if (dir) writeSources(dir, sources);
  return sources;
}

export function readSources(dir) {
  try {
    const sources = JSON.parse(fs.readFileSync(path.join(dir, "sources.json"), "utf8"));
    return Array.isArray(sources) ? sources : null;
  } catch {
    return null;
  }
}

export function writeSources(dir, sources) {
  const file = path.join(dir, "sources.json");
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(sources, null, 2));
  fs.renameSync(tmp, file);
}

// The pack as every model of the run gets it. All sources look the same.
export function sourcePackText(sources) {
  return (sources || []).map((s) => {
    const usable = s.available && s.text;
    return [`=== ${s.id} (${s.kind}, ${usable ? "available" : "not available"}) ===`, `URL: ${s.url || "not recorded"}`, usable ? s.text.slice(0, SOURCE_CUT) : "not available", ""].join("\n");
  }).join("\n");
}
