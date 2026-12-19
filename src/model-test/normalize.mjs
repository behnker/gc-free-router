// The one place where answers are normalised before they are scored.
// Every scorer compares normalised values and text, so that the same correct
// answer in another wording, number format or quote style scores the same.
// Pure functions, no I/O.

// Each source is cut to this length, both in the prompt and when quotes are checked.
export const SOURCE_CUT = 12000;

const ENTITIES = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  ndash: "–", mdash: "—", minus: "−", hellip: "…", bull: "•", middot: "·",
  rsquo: "’", lsquo: "‘", sbquo: "‚", rdquo: "”", ldquo: "“", bdquo: "„", laquo: "«", raquo: "»",
  times: "×", deg: "°", plusmn: "±", le: "≤", ge: "≥", ne: "≠", asymp: "≈",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", cent: "¢",
  ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "", shy: "",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓",
};

// One pass, so that "&amp;lt;" becomes "&lt;" and not "<".
export function decodeHtmlEntities(s) {
  return String(s ?? "").replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return all;
    return code === 0xa0 ? " " : String.fromCodePoint(code);
  });
}

// Characters that look alike become one character. Line breaks are kept.
export function normChars(s) {
  return String(s ?? "")
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\t]/g, " ")
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u02BC\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-");
}

export const collapse = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export const normText = (s) => collapse(normChars(s)).toLowerCase();

// Plain text of any JSON value, for values given in another type than asked.
export function textOf(v) {
  if (v === null || v === undefined || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("; ");
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}: ${textOf(x)}`).join("; ");
  return String(v);
}

// Wrong types never crash: a single value is a one-element list, null is empty.
export function asList(v) {
  if (v === null || v === undefined || v === "") return [];
  return Array.isArray(v) ? v : [v];
}

export const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

const canonKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");

// A field by its name, ignoring case, spaces, hyphens and underscores.
export function field(obj, name) {
  if (!isObject(obj)) return undefined;
  if (Object.hasOwn(obj, name)) return obj[name];
  const want = canonKey(name);
  const key = Object.keys(obj).find((k) => canonKey(k) === want);
  return key === undefined ? undefined : obj[key];
}

// ---------- numbers ----------

const UNIT_KINDS = {
  percent: /^(?:%|percent\b|per cent\b|pct\b)/,
  rate: /^(?:tokens?|toks?|t)\s*(?:\/|per|p)\s*(?:seconds?|secs?|s)\b|^tps\b/,
  millis: /^(?:milliseconds?|millisecs?|msecs?|ms)\b/,
  seconds: /^(?:seconds?|secs?|s)\b/,
  otherTime: /^(?:minutes?|mins?|hours?|hrs?|h)\b/,
  tokens: /^(?:tokens?|toks?)\b/,
};
// Which units may follow a number of each kind; no unit at all is always fine.
const ALLOWED_UNITS = {
  percent: ["percent"],
  seconds: ["seconds", "millis"],
  tokens: ["tokens"],
  rate: ["rate", "tokens"],
};

// The text of one number as a value: "1,250", "1 250", "1'250", "3,0", "1.25k".
function numberValue(digits) {
  let s = digits.replace(/\s/g, " ").trim();
  if (/^[+-]?\d{1,3}(?:([ ,'])\d{3})(?:\1\d{3})*(?:\.\d+)?$/.test(s)) s = s.replace(/[ ,']/g, "");
  else if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^[+-]?\d+,\d+$/.test(s)) s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const NUMBER_RE = /(?<![\w.])[+-]?\d+(?:[ ,']\d{3}(?!\d))*(?:[.,]\d+)*(?:e[+-]?\d+)?/g;

// One number out of a value of the given kind ("percent", "seconds", "tokens",
// "rate"), or null. Text with no number, with two different numbers or with the
// unit of something else is not a number: an answer that hedges is no answer.
export function parseNumber(v, kind) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = normText(v).replace(/[*_`~≈]/g, (c) => (c === "_" ? " " : "")).replace(/\([^)]*\)/g, " ");
  if (s.includes("=")) s = s.slice(s.lastIndexOf("=") + 1);
  if (/^\s*zero\b/.test(s)) s = s.replace("zero", "0");
  const found = [...s.matchAll(NUMBER_RE)];
  if (found.length !== 1) return null;
  let n = numberValue(found[0][0]);
  if (n === null) return null;
  let rest = s.slice(found[0].index + found[0][0].length).trim();
  const scale = kind === "tokens" || kind === "rate" ? /^(k|thousand|m|million)\b\s*/.exec(rest) : null;
  if (scale) {
    n *= scale[1] === "k" || scale[1] === "thousand" ? 1e3 : 1e6;
    rest = rest.slice(scale[0].length);
  }
  const unit = Object.keys(UNIT_KINDS).find((u) => UNIT_KINDS[u].test(rest));
  if (unit && kind && !ALLOWED_UNITS[kind].includes(unit)) return null;
  return unit === "millis" ? n / 1000 : n;
}

export function within(v, expected, tolerance, kind) {
  const n = parseNumber(v, kind);
  return n !== null && Math.abs(n - expected) <= tolerance + 1e-9;
}

// ---------- names and ids ----------

// All models of the Analyse table named in a value, as "Model A": from "Model A",
// "model_a", "A", "Models C and E" or a list of any of these.
export function modelsNamed(v) {
  const s = normText(textOf(v)).replace(/[*_`"'[\]]/g, " ");
  const letters = [...s.matchAll(/\bmodels?[\s-]*([a-z])\b/g)].map((m) => m[1]);
  for (const m of s.matchAll(/\bmodels\s+[a-z]((?:(?:\s*,\s*and|\s*[,&+/]|\s+and)\s*[a-z]\b)+)/g)) {
    letters.push(...m[1].replace(/\band\b/g, " ").match(/[a-z]/g));
  }
  const tokens = s.replace(/\b(?:models?|and)\b/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.length && tokens.every((t) => /^[a-z]$/.test(t))) letters.push(...tokens);
  return [...new Set(letters)].sort().map((l) => `Model ${l.toUpperCase()}`);
}

// A map from model to value, whatever the keys look like ("Model A", "model_a", "A").
export function modelMap(v) {
  const out = new Map();
  if (!isObject(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    const named = modelsNamed(k);
    if (named.length === 1) out.set(named[0], out.has(named[0]) && out.get(named[0]) !== x ? null : x);
  }
  return out;
}

// All ids with the given letter in a value: ids("Source S3 (official)", "S") -> ["S3"].
export function ids(v, letter) {
  const re = new RegExp(`(?<![A-Za-z0-9])${letter}[\\s_-]?(\\d{1,3})(?![0-9])`, "gi");
  return [...new Set([...normChars(textOf(v)).matchAll(re)].map((m) => `${letter}${Number(m[1])}`))];
}

// ---------- JSON in an answer ----------

function objectsIn(text) {
  const out = [];
  let tries = 0;
  for (let s = text.indexOf("{"); s >= 0 && tries < 2000; s = text.indexOf("{", s + 1)) {
    tries += 1;
    let depth = 0;
    let inString = false;
    for (let i = s; i < text.length; i += 1) {
      const c = text[i];
      if (inString) {
        if (c === "\\") i += 1;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth += 1;
      else if (c === "}" && (depth -= 1) === 0) {
        try {
          const parsed = JSON.parse(text.slice(s, i + 1));
          if (isObject(parsed)) out.push({ start: s, end: i, value: parsed });
        } catch { /* not JSON: try the next brace */ }
        break;
      }
    }
  }
  return out;
}

// The JSON object that answers the question: the first one with the most expected
// keys. `ignore` is the empty form shown in the prompt; repeating it is no answer.
export function extractFirstJsonObject(text, expectedKeys = [], ignore = null) {
  const skip = ignore ? JSON.stringify(ignore) : null;
  let best = null;
  let bestHits = expectedKeys.length ? 0 : -1;
  for (const { value } of objectsIn(String(text ?? ""))) {
    if (skip && JSON.stringify(value) === skip) continue;
    const hits = expectedKeys.filter((k) => field(value, k) !== undefined).length;
    if (hits > bestHits) {
      best = value;
      bestHits = hits;
    }
  }
  return best;
}

export function bareJson(text) {
  try {
    return isObject(JSON.parse(String(text ?? "").trim()));
  } catch {
    return false;
  }
}

// ---------- running text ----------

// An answer that is wrapped as a whole in one code fence is the answer inside it.
export function stripOuterFence(text) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  const m = /^(`{3,}|~{3,})[^\n`]*\n([\s\S]*?)\n?[ \t]*\1[ \t]*$/.exec(s);
  return m && !new RegExp(`^${m[1]}`, "m").test(m[2]) ? m[2].trim() : s;
}

// Words with at least one letter or digit. A dash between spaces or a long dash is no word.
export const wordsOf = (s) => String(s ?? "").replace(/[—–]/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));

export const sentencesOf = (s) => String(s ?? "").split(/\n+|(?<=[.!?]["')\]]*)\s+/).map((x) => x.trim()).filter(Boolean);

// How many words an answer really has. Text that is filled up by repeating itself
// counts once: the same word over and over, one sentence that makes up more than a
// quarter of the text, or a long text out of very few different words.
export function countRealWords(text) {
  const collapsed = normChars(text).replace(/(?<!\S)(\S+)(?:\s+\1(?!\S)){3,}/g, "$1");
  const all = wordsOf(text).length;
  let count = wordsOf(collapsed).length;
  const seen = new Map();
  for (const s of sentencesOf(collapsed)) {
    const key = normText(s);
    const e = seen.get(key) || { words: wordsOf(s).length, times: 0 };
    e.times += 1;
    seen.set(key, e);
  }
  if ([...seen.values()].some((e) => e.times > 2 && e.times * e.words > count / 4)) {
    count = [...seen.values()].reduce((a, e) => a + e.words, 0);
  }
  const different = new Set(wordsOf(normText(collapsed)).map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))).size;
  if (count >= 200 && different < 50) count = different;
  return { count, all, padded: count < all };
}

// True when an answer is mostly its own question sent back.
export function isCopyOf(answer, prompt) {
  const grams = (s) => {
    const w = normText(s).replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
    return w.length < 8 ? [] : w.slice(0, -7).map((_, i) => w.slice(i, i + 8).join(" "));
  };
  const given = grams(answer);
  if (given.length === 0) return false;
  const known = new Set(grams(prompt));
  return given.filter((g) => known.has(g)).length / given.length >= 0.5;
}

const STOP_WORDS = new Set("the and for are was were has have had with that this these those from into onto than then its it's our your their they them you can will may not but all any each every one also only more most such when which who whom whose what where while been being does did how out over under about after before between because there here very just like".split(" "));

// Content words cut to their first five letters, and numbers without separators,
// so that "stays private" and "private projects" share something.
export function stems(text) {
  const s = normText(text).replace(/(\d)[,'](?=\d{3})/g, "$1");
  const out = new Set();
  for (const w of s.match(/\d+(?:\.\d+)*[a-z]*|[\p{L}]+(?:'[a-z]+)?/gu) || []) {
    if (/^\d/.test(w)) out.add(w);
    else if (w.length >= 3 && !STOP_WORDS.has(w)) out.add(w.replace(/'s$/, "").replace(/(?<=\w{3})s$/, "").slice(0, 5));
  }
  return out;
}
