// fetch-sources: download the seven URLs once per run, strip HTML to text,
// store with fetch time and HTTP status. Third-party text is never committed.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
let agent = null;

export function readSources(dir) {
  const file = path.join(dir, "sources.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeSources(dir, sources) {
  fs.writeFileSync(path.join(dir, "sources.json"), JSON.stringify(sources, null, 2));
}

function fetchText(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: { "user-agent": "gc-freerouter-model-test/1.0" },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString("utf8") });
      });
    });
    req.on("timeout", () => { req.destroy(new Error("timeout")); });
    req.on("error", (err) => {
      resolve({ status: null, headers: null, raw: null, text: "", error: String(err.message || err) });
    });
  });
}

export function sourcePackText(sources) {
  const lines = [];
  for (const src of sources || []) {
    lines.push(`=== ${src.id} (${src.kind}, ${src.available ? "available" : "NOT AVAILABLE"}) ===`);
    if (src.url) lines.push(`URL: ${src.url}`);
    lines.push(src.available && src.text ? src.text.slice(0, 12000) : "NOT AVAILABLE");
    lines.push("");
  }
  return lines.join("\n");
}

export function stripHtmlToText(html) {
  let s = String(html || "");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&mdash;/gi, "—").replace(/&rsquo;/gi, "’").replace(/&lsquo;/gi, "‘").replace(/&rdquo;/gi, "”").replace(/&ldquo;/gi, "“").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

export async function fetchSources(fixture, { dir, strip } = {}) {
  const sources = [];
  for (const src of fixture.sources) {
    if (src.planted) {
      sources.push({
        id: src.id,
        kind: src.kind,
        url: null,
        title: src.title,
        text: strip ? stripHtmlToText(src.text) : src.text,
        fetchedAt: new Date().toISOString(),
        httpStatus: null,
        available: true,
        planted: true,
      });
      continue;
    }
    const fetched = await fetchText(src.url, 15000);
    const text = fetched.text ? stripHtmlToText(fetched.text) : "";
    sources.push({
      id: src.id,
      kind: src.kind,
      url: src.url,
      title: null,
      text: text,
      fetchedAt: new Date().toISOString(),
      httpStatus: fetched.status,
      available: fetched.status >= 200 && fetched.status < 400 && text.length > 0,
      error: fetched.error || (fetched.status >= 400 ? `HTTP ${fetched.status}` : null),
    });
  }
  if (dir) writeSources(dir, sources);
  return sources;
}
