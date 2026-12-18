// fetch-sources: download the seven URLs once per run, strip HTML to text,
// store with fetch time and HTTP status. Third-party text is never committed.
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
let agent = null;

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&rsquo;/gi, "’")
    .replace(/&lsquo;/gi, "‘")
    .replace(/&rdquo;/gi, "”")
    .replace(/&ldquo;/gi, "“")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function fetchTextOnce(url, timeoutMs, redirectsLeft) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ status: null, url, finalUrl: null, text: "", error: "bad url" });
      return;
    }
    if (parsed.protocol !== "https:") {
      resolve({ status: null, url, finalUrl: url, text: "", error: "not https" });
      return;
    }
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    const req = https.get(url, {
      headers: { "user-agent": "gc-freerouter-model-test/1.0" },
      timeout: timeoutMs,
    }, (res) => {
      clearTimeout(deadline);
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          resolve({ status: res.statusCode, url, finalUrl: null, text: "", error: "too many redirects" });
          return;
        }
        let next = res.headers.location;
        try {
          next = new URL(next, url).toString();
        } catch {
          resolve({ status: res.statusCode, url, finalUrl: null, text: "", error: "bad redirect" });
          return;
        }
        if (!next.startsWith("https:")) {
          resolve({ status: res.statusCode, url, finalUrl: next, text: "", error: "redirect not https" });
          return;
        }
        resolve(fetchTextOnce(next, timeoutMs, redirectsLeft - 1));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error("too large"));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, url, finalUrl: url, text: raw.toString("utf8"), size });
      });
      res.on("error", (err) => {
        resolve({ status: null, url, finalUrl: null, text: "", error: String(err.message || err) });
      });
    });
    req.on("timeout", () => { clearTimeout(deadline); req.destroy(new Error("timeout")); });
    req.on("error", (err) => { clearTimeout(deadline); resolve({ status: null, url, finalUrl: null, text: "", error: String(err.message || err) }); });
  });
}

function fetchText(url, timeoutMs = 15000) {
  return fetchTextOnce(url, timeoutMs, MAX_REDIRECTS);
}

export function readSources(dir) {
  const file = path.join(dir, "sources.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeSources(dir, sources) {
  fs.writeFileSync(path.join(dir, "sources.json"), JSON.stringify(sources, null, 2));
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
    const text = fetched.text ? stripHtmlToText(decodeHtmlEntities(fetched.text)) : "";
    sources.push({
      id: src.id,
      kind: src.kind,
      url: src.url,
      finalUrl: fetched.finalUrl || src.url,
      title: null,
      text: text,
      fetchedAt: new Date().toISOString(),
      httpStatus: fetched.status,
      available: fetched.status === 200 && text.length > 0,
      error: fetched.error || (fetched.status !== 200 ? `HTTP ${fetched.status}` : null),
    });
  }
  if (dir) writeSources(dir, sources);
  return sources;
}
