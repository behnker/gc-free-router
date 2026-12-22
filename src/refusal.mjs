// src/refusal.mjs — Read why a provider refused a request (HTTP 401, 402, 403, 404) without leaking secrets.
//
// The provider's own error code and a short message are kept, so the failover trail, the audit log,
// `gc freerouter status` and `doctor` can say why a model is refused. No key, token, account or project id
// and no e-mail address is kept, in the message or in the code, and the message is cut to
// MAX_MESSAGE_CHARS of printable ASCII.

export const REFUSAL_STATUSES = new Set([401, 402, 403, 404]);
export const MAX_MESSAGE_CHARS = 160;
// A refusal that needs action is shown until the model answers again, or for this long after it was last seen.
export const REFUSAL_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_BODY_BYTES = 64 * 1024;
export const MAX_BODY_WAIT_MS = 1500;
// For all refusals of one request together: many slow ones must not add up. After it only the status is used.
export const REFUSAL_READ_BUDGET_MS = 5000;
// The same for 5xx answers, where only a cost in the body is wanted: each one, all of one request together, and what
// each still gets after that, enough for a body that is already there.
export const FAULT_READ_WAIT_MS = 300;
export const FAULT_READ_BUDGET_MS = 1000;
export const FAULT_READ_MIN_MS = 25;
const MAX_TEXT_CHARS = 4096;

// Used only for an answer that comes from Cloudflare: another provider may give the same number another meaning.
// Sources: developers.cloudflare.com/workers-ai/platform/errors/ and /ai-gateway/reference/troubleshooting/
// (both read 2026-12-22). 10000 and 9109 are the Cloudflare API's general authentication errors; they are not
// on those pages.
const CF_CODE_KINDS = {
  10000: "permission",
  9109: "permission",
  5016: "terms-not-accepted",
  5018: "model-not-available",
  3041: "model-not-available",
  3042: "model-not-available",
  5007: "model-not-available",
  5035: "paid-plan-required",
  3023: "account-blocked", // Service unavailable for account
  2042: "account-blocked", // AI Gateway is not enabled for this account
  2021: "payment-required",
  2049: "payment-required",
  2052: "payment-required",
};
// "Could not route to /accounts/...": only on a 404; the AI Gateway also uses 7003 for a bad request.
const CF_ROUTE_CODES = new Set([7000, 7003]);

// These end by themselves, or concern one request only. Every other refusal stays until someone acts.
const PASSING_KINDS = new Set(["quota", "input-flagged", "bot-check"]);

// Reads the start of an error answer: at most MAX_BODY_BYTES, for at most MAX_BODY_WAIT_MS. The reason is
// wanted, not a wait. What arrived before a limit, a cut or an abort is kept, with complete: false.
export async function readErrorBody(resp, controller, { maxBytes = MAX_BODY_BYTES, waitMs = MAX_BODY_WAIT_MS } = {}) {
  if (!resp.body) return { text: "", complete: true };
  if (waitMs <= 0) {
    controller.abort();
    return { text: "", complete: false };
  }
  const chunks = [];
  let bytes = 0;
  let complete = false;
  const timer = setTimeout(() => controller.abort(), waitMs);
  try {
    const reader = resp.body.getReader();
    while (bytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      chunks.push(value);
      bytes += value.length;
    }
  } catch {
    // The body was cut, or took too long: use the part that arrived.
  } finally {
    clearTimeout(timer);
  }
  if (!complete) controller.abort();
  return { text: Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8"), complete };
}

// ---- Redaction ----

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", commat: "@", period: ".", lowbar: "_",
  hyphen: "-", sol: "/", colon: ":", equals: "=", shy: "", zwj: "", zwnj: "", zerowidthspace: "", nobreak: "",
};

function fromCodePoint(n, fallback) {
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
}

function decodeEscapes(text) {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (m, h) => fromCodePoint(parseInt(h, 16), m))
    .replace(/&#(\d{1,7});?/g, (m, d) => fromCodePoint(Number(d), m))
    .replace(/&([a-z]{2,15});/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m)
    .replace(/\\+u([0-9a-f]{4})/gi, (m, h) => fromCodePoint(parseInt(h, 16), m))
    .replace(/\\+x([0-9a-f]{2})/gi, (m, h) => fromCodePoint(parseInt(h, 16), m))
    .replace(/\\+[nrt]/g, " ")
    .replace(/%([0-7][0-9a-f])/gi, (m, h) => fromCodePoint(parseInt(h, 16), m));
}

// Undoes what could hide a secret from the patterns below: escapes, invisible characters, tags, line breaks.
function normaliseText(text) {
  let out = text;
  for (let i = 0; i < 3; i += 1) {
    const next = decodeEscapes(out);
    if (next === out) break;
    out = next;
  }
  return out
    .normalize("NFKC")
    .replace(/[\p{Cf}\u034F\u115F\u1160\u3164\uFE00-\uFE0F]/gu, "")
    .replace(/<[/!]?[a-z][^<>]{0,300}>/gi, " ")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

// The value in base64, at each of the three places it can have inside a longer encoded text.
function base64Forms(value) {
  const bytes = Buffer.from(value, "utf8");
  const forms = [];
  for (let shift = 0; shift < 3; shift += 1) {
    const whole = Buffer.concat([Buffer.alloc(shift), bytes]).toString("base64").replace(/=+$/, "");
    const core = whole.slice(shift ? shift + 1 : 0, (shift + bytes.length) % 3 ? -1 : undefined);
    if (core.length >= 8) forms.push(core, core.replace(/\+/g, "-").replace(/\//g, "_"));
  }
  return forms;
}

const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase()); // keeps every position

// Removes each word that holds a piece of a known value: its first PIECE characters, or any PIECE characters
// in a row with a letter and a digit. (A piece of letters only, inside the value, may be an ordinary word.)
const PIECE = 8;
function redactPieces(text, value) {
  const hay = lowerAscii(text);
  const val = lowerAscii(value);
  const spans = [];
  for (let i = 0; i + PIECE <= val.length; i += 1) {
    const piece = val.slice(i, i + PIECE);
    if (i > 0 && !(/\d/.test(piece) && /[a-z]/.test(piece))) continue;
    for (let at = hay.indexOf(piece); at >= 0; at = hay.indexOf(piece, at + 1)) spans.push([at, at + PIECE]);
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0]);
  const inWord = (i) => i >= 0 && i < text.length && /[A-Za-z0-9_-]/.test(text[i]);
  let out = "";
  let done = 0;
  for (let [from, to] of spans) {
    if (to <= done) continue;
    while (from > done && inWord(from - 1)) from -= 1;
    while (inWord(to)) to += 1;
    out += from >= done ? `${text.slice(done, from)}[redacted]` : "";
    done = to;
  }
  return out + text.slice(done);
}

// Providers often name a key by its last characters ("key ending in StUv"). The last 4 to 7 characters of a known
// value of 12 or more go when they stand alone. An end that looks like a word or a number only goes when the text
// says that it is an end: "test" or "5018" may be an ordinary part of the message. Any other also goes behind a
// hyphen or an underscore ("key-9xYz").
function redactEnds(text, value) {
  let out = text;
  for (let n = Math.min(PIECE - 1, value.length - PIECE); n >= 4; n -= 1) {
    const end = value.slice(-n);
    if (!/^[A-Za-z0-9]+$/.test(end)) continue;
    const ordinary = /^(?:\d+|[A-Z]?[a-z]+|[A-Z]+)$/.test(end);
    const before = ordinary ? "\\b(?:end(?:s|ing)?|last)\\b[^.]{0,25}?" : "";
    const alone = ordinary ? "(?<![\\w-])" : "(?<![A-Za-z0-9])";
    out = out.replace(new RegExp(`(${before})${alone}${end}(?![\\w-])`, "g"), "$1[redacted]");
  }
  return out;
}

// Every key, token, password and account, project or gateway id in the environment, however it is broken up.
function redactKnownValues(text, env) {
  let out = text;
  for (const [name, raw] of Object.entries(env || {})) {
    if (!/(KEY|TOKEN|SECRET|PASSWORD|(ACCOUNT|GATEWAY|PROJECT|ORG|ORGANIZATION)_ID)$/i.test(name)) continue;
    const value = String(raw || "").trim();
    if (value.length < 6) continue;
    for (const form of [value, ...base64Forms(value)]) out = out.split(form).join("[redacted]");
    const core = value.replace(/[^A-Za-z0-9]/g, "");
    if (core.length >= 8) {
      out = out.replace(new RegExp(core.split("").join("[^A-Za-z0-9]{0,6}"), "gi"), "[redacted]");
    }
    out = redactEnds(redactPieces(out, value), value);
  }
  return out;
}

// Long words made of letters only, such as an error code in snake case, are not tokens.
const isPlainWords = (s) => /^(?:[a-z]+(?:[_-][a-z]+)+|[A-Z]+(?:[_-][A-Z]+)+)$/.test(s);

// What follows a word that announces an id or a key: "account_id=...", "API key provided: ...", "tenant '...'".
// In "@cf/zai-org/glm-5.3" and "zai-org/glm-5.3" the word is part of a model's name and announces nothing.
const OWNER = "accounts?|acct|tenant|org|organi[sz]ation|users?|projects?|team|workspace|customer";
const announced = (words, value) =>
  new RegExp(
    `(?<![A-Za-z]|@(?:cf|hf)/[\\w.-]{0,40}|\\bzai-(?=org/))((?:${words})(?:[\\s_-]?id)?` +
      "(?:\\s+(?:is|was|with|id|number|no\\.?|named|provided|given|used|value))*" +
      `[\\s:=#/"'\`(\\[_-]{1,4})(${value})`,
    "gi"
  );
const NAMED_VALUE = announced(
  `${OWNER}|(?:api|access|auth|secret)?[_-]?(?:key|token|secret)`,
  "[A-Za-z0-9][A-Za-z0-9_.-]{5,}"
);
// Account numbers of five digits, or with spaces: "account number: 12345", "ACCOUNT 1234 5678 9012". An amount
// ("per user: 10000 tokens", "10 000 requests") is none.
const NAMED_NUMBER = announced(
  OWNER,
  "(?:\\d{1,9}(?: \\d{1,9})+|\\d{5})(?![\\w-]|[.,]\\d| \\d)" +
    "(?! ?(?:/|(?:[a-z]+ )?(?:requests?|tokens?|neurons?|credits?|calls?|characters?|images?|seconds?|minutes?|hours?|days?|per)\\b))"
);
// A word with a digit, or a long one that is no word: not "account restricted" or "key authentication_failed".
const looksLikeId = (s) => /\d/.test(s) || (s.length >= 16 && !isPlainWords(s) && !/^(?:[a-z]+|[A-Z]+)$/.test(s));

// Expects the output of normaliseText(). ownNames: the provider and the model that were asked; no secret.
function redactSecrets(text, env, ownNames = []) {
  const isOwnName = (s) => ownNames.some((n) => lowerAscii(n).includes(lowerAscii(s).replace(/[.]+$/, "")));
  return redactKnownValues(text, env)
    .replace(/\bBearer\s+[^\s"',;()]+/gi, "[redacted]")
    .replace(
      /(?<![A-Za-z0-9])(?:sk-or-v1-|sk-or-|sk-ant-|sk-|sk_|gsk_|cfut_|nvapi-|xai-|hf_|AIza|eyJ)[A-Za-z0-9_\-.*•]{4,}/g,
      "[redacted]"
    )
    .replace(/(?<![A-Za-z0-9])[0-9a-f]{32}\.[A-Za-z0-9]{8,}/gi, "[redacted]") // Z.AI: <id>.<secret>
    // A masked key still shows its ends.
    .replace(
      /(?<![A-Za-z0-9_-])(?:[\w-]{2,64}[*•]{3,}[\w-]{0,64}|[\w-]{2,64}(?:[*•]{2}|\.{3})[\w-]{2,64}|[*•]{4,}[\w-]{2,64})/g,
      "[redacted]"
    )
    .replace(/\b(accounts|projects)\/[^/\s"']+/gi, "$1/[id]")
    .replace(/gen-lang-client-\d+/gi, "[id]")
    .replace(
      /(?<![A-Za-z0-9])(?:org|user|proj|project|acct|account|team|tenant)[_-](?:(?=[A-Za-z]{0,64}\d)[A-Za-z0-9]{8,}|[A-Za-z0-9]{16,})/gi,
      "[id]"
    )
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}/g, "[email]")
    .replace(/([?&][\w.-]*(?:key|token|secret|sig|auth|password|code|id)[\w.-]*=)[^&\s"'<>]+/gi, "$1[redacted]") // in a URL
    .replace(NAMED_NUMBER, (m, name, value) => (value.replace(/ /g, "").length >= 5 ? `${name}[id]` : m))
    .replace(NAMED_VALUE, (m, name, value) => (looksLikeId(value) && !isOwnName(value) ? `${name}[id]` : m))
    .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}/g, (m) => (isPlainWords(m) || isOwnName(m) ? m : "[redacted]"))
    // Shorter than that: hex digits, or a mix of digits, small and capital letters.
    .replace(/(?<![A-Za-z0-9])(?=[0-9]*[a-f])(?=[a-f]*[0-9])[0-9a-f]{16,}(?![A-Za-z0-9])/gi, "[redacted]")
    .replace(/(?<![A-Za-z0-9])(?=[A-Za-z]*\d)(?=[A-Z0-9]*[a-z])(?=[a-z0-9]*[A-Z])[A-Za-z0-9]{16,}/g, "[redacted]")
    .replace(/(?<!\d)\d{10,}(?!\d)/g, "[id]");
}

function toPrintableAscii(text) {
  return text
    .replace(/[—–]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Text that ends in the middle of a word may end in the middle of a key, which no pattern would know.
function dropLastWord(text) {
  let i = text.length;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return text.slice(0, i);
}

// Safe to show, but not yet cut to its length.
function cleanText(text, env, ownNames) {
  const raw = String(text || "");
  const start = raw.length > MAX_TEXT_CHARS ? dropLastWord(raw.slice(0, MAX_TEXT_CHARS)) : raw;
  return toPrintableAscii(redactSecrets(normaliseText(start), env, ownNames));
}

function shorten(text) {
  if (text.length <= MAX_MESSAGE_CHARS) return text;
  return `${text.slice(0, MAX_MESSAGE_CHARS - 3).trimEnd()}...`;
}

export function sanitizeRefusalMessage(text, env = {}) {
  return shorten(cleanText(text, env));
}

// A code is shown whole or not at all: part of an id or a key is of no use.
function sanitizeCode(code, env) {
  if (typeof code !== "string" && typeof code !== "number") return null;
  const plain = normaliseText(String(code).slice(0, MAX_TEXT_CHARS));
  if (redactSecrets(plain, env) !== plain) return "redacted";
  // A long number, or long digits and letters in one piece, is an id: error codes are short or made of words.
  if (/^\d{7,}$/.test(plain) || /^(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{10,}$/i.test(plain)) return "redacted";
  return plain.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || null;
}

// ---- The user's own text ----

const REPEATS_REQUEST = "(message left out: it repeats text of the request)";
const wordsOf = (text) => toPrintableAscii(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// The texts of a request's messages, without its structure (roles, ids) and embedded files.
function collectTexts(value, into, depth = 0) {
  if (typeof value === "string") {
    if (!/^data:/i.test(value)) into.push(value);
  } else if (value && typeof value === "object" && depth < 8) {
    for (const [key, v] of Object.entries(value)) {
      if (!/^(?:role|type|id|tool_call_id|detail)$/.test(key)) collectTexts(v, into, depth + 1);
    }
  }
  return into;
}

// Returns a test for text that repeats what the user sent: four words in a row, something in quotes, or a whole
// short message. The request is read once, and only when a provider refuses it.
export function requestQuoteTest(messages) {
  let all = null;
  let short = [];
  return (text, ownNames = []) => {
    if (all === null) {
      const texts = collectTexts(messages, []).map((t) => wordsOf(normaliseText(t)));
      all = ` ${texts.join(" ")} `;
      short = texts.filter((t) => t.length >= 4 && t.length <= 200);
    }
    const start = text.slice(0, 3 * MAX_MESSAGE_CHARS); // no more than the start is ever kept
    const said = ` ${wordsOf(start)} `;
    if (short.some((t) => said.includes(` ${t} `))) return true;
    const names = ownNames.map((n) => ` ${wordsOf(n)} `);
    const isOwn = (t) => names.some((n) => n.includes(` ${t} `));
    const words = said.trim().split(" ");
    for (let i = 0; i + 4 <= words.length; i += 1) {
      const run = words.slice(i, i + 4).join(" ");
      if (run.length >= 16 && all.includes(` ${run} `) && !isOwn(run)) return true;
    }
    for (const [, double, single, back] of start.matchAll(/"([^"]{4,})(?:"|$)|(?<![A-Za-z0-9])'([^']{4,})(?:'|$)|`([^`]{4,})(?:`|$)/g)) {
      const quoted = wordsOf(double || single || back);
      if (quoted.length >= 4 && all.includes(` ${quoted} `) && !isOwn(quoted)) return true;
    }
    return false;
  };
}

// ---- Reading the answer ----

// The text in a value that may be a string, a list or an object: providers use all three.
function textOf(value, depth = 0) {
  if (typeof value === "string") return value;
  if (value === null || value === undefined || depth > 4) return "";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) {
    return value.slice(0, 5).map((v) => textOf(v, depth + 1)).filter(Boolean).join("; ");
  }
  for (const key of ["message", "msg", "detail", "description", "reason", "error", "errors"]) {
    const text = textOf(value[key], depth + 1);
    if (text) return text;
  }
  return "";
}

// JSON that does not parse because it was cut: take the first code and message that can be read.
function scanCutJson(raw) {
  const code = raw.match(/"code"\s*:\s*(?:"((?:\\.|[^"\\]){1,200})"|(\d{1,12})\s*[,}\]])/);
  const msg = raw.match(/"(?:message|msg|detail|error)"\s*:\s*"((?:\\.|[^"\\]){1,4000})("?)/);
  let message = msg ? msg[1] : "";
  if (msg && !msg[2]) message = dropLastWord(message);
  try {
    message = JSON.parse(`"${message}"`);
  } catch {
    // an escape was cut: normaliseText() decodes what is left
  }
  return {
    code: code ? code[1] ?? code[2] : null,
    message,
    cfEnvelope: /"success"\s*:\s*false|"errors?"\s*:\s*\[/.test(raw),
  };
}

// Finds { code, message } in the error shapes providers use: Cloudflare's { errors: [...] } or { error: [...] },
// OpenAI's { error: { code, message } }, Google's { error: { code, status, message } }, plain text or HTML.
// cfEnvelope: the answer has the form that Cloudflare itself uses, not one it passed on from a provider.
export function extractProviderError(bodyText, httpStatus, complete = true) {
  const raw = String(bodyText || "");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (/^\s*[{[]/.test(raw)) return scanCutJson(raw);
    const title = raw.match(/<title[^>]{0,200}>([^<]{1,400})/i);
    if (title) return { code: null, message: title[1], cfEnvelope: false };
    return { code: null, message: complete ? raw : dropLastWord(raw), cfEnvelope: false };
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (!parsed || typeof parsed !== "object") {
    return { code: null, message: textOf(parsed), cfEnvelope: false };
  }
  const list = [parsed.errors, parsed.error].find((v) => Array.isArray(v) && v.length > 0);
  const cfEnvelope = parsed.success === false || Boolean(list);
  if (list) {
    return { code: list[0]?.code ?? parsed.code ?? null, message: textOf(list[0]) || textOf(list), cfEnvelope };
  }
  const e = parsed.error;
  if (e && typeof e === "object") {
    // Google repeats the HTTP status as code: its status word says more.
    const ownCode = e.code !== undefined && e.code !== null && Number(e.code) !== httpStatus;
    return { code: (ownCode ? e.code : e.status || e.type || e.code) ?? null, message: textOf(e), cfEnvelope };
  }
  return {
    code: parsed.code ?? null,
    message: typeof e === "string" && e ? e : textOf(parsed),
    cfEnvelope,
  };
}

// ---- A model out of service (HTTP 400) ----

// NVIDIA answers HTTP 400 "Function id '...': DEGRADED function cannot be invoked" to every request for a model
// it has taken out of service for now. In any other wording the word counts only when the request does not hold
// it: a provider may quote the request in its complaint.
export function saysOutOfService(status, bodyText, requestText = "") {
  if (status !== 400 || !/\bDEGRADED\b/.test(bodyText)) return false;
  const { message } = extractProviderError(bodyText, status);
  return /^Function id '[^']{0,200}': DEGRADED function\b/.test(message) || !requestText.includes("DEGRADED");
}

// ---- A provider key that the AI Gateway did not see (HTTP 400) ----

// With cf-aig-no-wholesale the gateway answers with its error 2044, instead of paying with Cloudflare credits, when it
// finds no key for the provider. The request is not at fault, and the provider never saw it.
export function gatewayMissedKey(status, bodyText) {
  if (status !== 400) return false;
  const { code, message, cfEnvelope } = extractProviderError(bodyText, status);
  return (cfEnvelope && Number(code) === 2044) || /\bAiGatewayError: 2044\b/.test(message);
}

// ---- A request that one model cannot take (HTTP 400, 413, 422) ----

const TOO_LONG =
  /\bcontext[ _](?:length|window|size)|\btoo many (?:\w+ )?tokens|\b(?:prompt|input|request|messages?|payload)\b[^.]{0,20}\btoo (?:long|large)|reduce the length|\bmax\w*[ _]tokens\b/i;
const NOT_SUPPORTED = /\b(?:not|n't|cannot|only) (?:\w+ )?(?:support|accept)|\bunsupported\b/i;
// A field that this provider does not know, as Groq, Google, NVIDIA and OpenAI say it (gfr-mel).
const UNKNOWN_FIELD =
  /\bunsupported\b|\bunrecogni[sz]ed\b|\b(?:unknown|unexpected) (?:name|field|parameter|argument|property|key|keyword)\b|\bextra (?:inputs?|fields?) (?:are |is )?not (?:permitted|allowed)\b/i;
const A_FEATURE =
  /\b(?:images?|image_url|vision|audio|video|files?|multi-?modal|modalit\w+|tools?|tool_\w+|functions?|function.call\w*|reasoning\w*|thinking|json\w*|response_format|structured|system)\b/i;

// True when the complaint is about what this model can do or which fields its provider knows, so that another model may well take the same request.
// hasMedia: the request holds more than text.
export function saysModelLimit(status, bodyText, hasMedia = false) {
  if (status === 413) return true;
  const { message } = extractProviderError(bodyText, status);
  const text = message.slice(0, MAX_TEXT_CHARS);
  if (TOO_LONG.test(text) || UNKNOWN_FIELD.test(text) || (NOT_SUPPORTED.test(text) && A_FEATURE.test(text))) return true;
  return hasMedia && /\bmust be a string\b|\bcontent\b/i.test(text);
}

const MAY_BE_THE_SIZE = /token|context|length|\blong|large|\bbig\b|\bsize|exceed|limit|maximum/i;
const SAYS_NOTHING = /^\W*(?:(?:http |error )?4\d\d\W*)?(?:bad request|invalid request|unprocessable(?: entity| content)?|error)?\W*$/i;

// True when the answer names a fault that is neither the size of the request nor a limit of this model.
export function saysOtherFault(status, bodyText, hasMedia = false) {
  if (saysModelLimit(status, bodyText, hasMedia)) return false;
  const { message } = extractProviderError(bodyText, status);
  const text = message.slice(0, MAX_TEXT_CHARS);
  return !SAYS_NOTHING.test(text) && !MAY_BE_THE_SIZE.test(text);
}

// ---- What the refusal means ----

// A limit that ends by itself: the text names a time or a used-up amount. "Try again", "retry" or "today" alone
// do not say that: "Requires a paid plan. Please upgrade and try again", "Upgrade today!".
const NAMES_A_TIME = new RegExp(
  [
    "\\b(?:resets?|tomorrow|daily|hourly|midnight|24 hours|temporar(?:y|ily))\\b",
    "\\b(?:try again|retry) (?:later|shortly|soon)\\b",
    "\\b(?:in|after) (?:an?|a few|\\d+(?:\\.\\d+)?) ?(?:ms|s|m|h|milliseconds?|sec(?:ond)?s?|min(?:ute)?s?|hours?|days?|moments?)\\b",
    "\\b(?:in|after) (?:\\d+(?:\\.\\d+)?(?:d|h|ms|m|s)){2,}\\b", // "5h12m3s", "2m59.56s"
    "\\b(?:in|after) (?:\\d+[dhm])+\\d{1,2}\\b", // "1h30"
    "\\bretry[-_ ]after\\b\\W{0,4}\\d", // "Retry-After: 60"
  ].join("|"),
  "i"
);
const USED_UP = new RegExp(
  [
    "\\b(?:used up|exhausted)\\b",
    "\\b(?:limit|quota|allowance|allocation) (?:is |was |has been |have been )?(?:reached|exceeded|hit)\\b",
    "\\b(?:reached|exceeded|hit) (?:the|your)\\b[^.]{0,40}\\b(?:limit|quota|allowance|allocation)\\b",
  ].join("|"),
  "i"
);
const NEEDS_PAID_PLAN = new RegExp(
  [
    "workers paid",
    "(?<!\\b(?:not|never) |n't )\\b(?:needs?|requires?)\\b(?! no\\b)[^.]{0,40}\\bpaid\\b",
    "(?<!\\bno )\\bpaid (?:plan|tier|subscription|account)s? (?:is |are )?(?:needed|required|only)",
    "\\bonly (?:available|offered|included|accessible)\\b[^.]{0,40}\\bpaid\\b",
    "\\bnot (?:available|offered|included|supported)\\b[^.]{0,40}\\bfree (?:plan|tier|account)",
  ].join("|"),
  "i"
);
const NO_FREE_QUOTA = /\bfree (?:quota|allowance|limit|tier)\b[^.]{0,60}\bis (?:0|zero)\b(?![.\d]\d)|\blimit: 0\b(?!\.\d)/i;
// Said next to a quota it is only an advertisement, so it counts after the quota has been ruled out.
const SUGGESTS_PAID_PLAN = /\bupgrade\b[^.]{0,40}\b(?:plan|paid|subscription)\b/i;
const TERMS = /\b(?:terms|licen[cs]e|agreement|conditions|'agree')/i;
const TERMS_OPEN =
  /\b(?:not|must|need|needs|required?|please|first|before|prior|haven't|hasn't)\b[^.]{0,80}\b(?:accept|agree|sign)|\b(?:accept|agree)\w*[^.]{0,60}\b(?:before|first|required)\b/i;

// Returns [kind, known]. known: false means that only the HTTP status, not the provider's words, gave the kind.
function classify({ status, code, text, fromCloudflare }) {
  if (fromCloudflare) {
    const kind = CF_CODE_KINDS[Number(code)];
    if (kind) return [kind, true];
    if (status === 404 && CF_ROUTE_CODES.has(Number(code))) return ["wrong-account-id", true];
  }
  const m = `${code || ""} ${text}`;
  const known = (kind) => [kind, true];
  if (/just a moment|checking your browser|verify (?:that )?you are (?:a )?human|enable javascript and cookies/i.test(m)) {
    return known("bot-check");
  }
  if (status === 401) return ["permission", /auth|key|token|credential/i.test(m)];
  if (/\b(?:input|prompt|content|messages?|request)\b[^.]{0,40}\bflagged\b|requires moderation/i.test(m)) {
    return known("input-flagged");
  }
  // "Daily limit reached, upgrade to a paid plan" is a used-up allowance: the model answers again tomorrow.
  const namesATime = NAMES_A_TIME.test(m);
  const passesLater = namesATime || USED_UP.test(m);
  if (NEEDS_PAID_PLAN.test(m)) return known(passesLater ? "quota" : "paid-plan-required");
  // "Quota exceeded, limit: 0": there was nothing to use up, so only a time says that it ends.
  if (NO_FREE_QUOTA.test(m) && !namesATime && !/\bremaining\b|(?<!\bupgrade )\btoday\b/i.test(m)) {
    return known("paid-plan-required");
  }
  if (/\btotal limit\b/i.test(m)) return known("key-limit-reached");
  if (/quota|rate.?limit|too many requests|exhausted|limit exceeded/i.test(m)) return known("quota");
  if (status === 402) return ["payment-required", /credit|balance|payment|billing|fund/i.test(m)];
  if (SUGGESTS_PAID_PLAN.test(m)) return known(passesLater ? "quota" : "paid-plan-required");
  if (TERMS.test(m) && TERMS_OPEN.test(m)) return known("terms-not-accepted");
  if (
    /no such model|\bmodel\b.{0,120}(?:not found|not available|does not exist|unknown|not supported)|unknown model|NOT_FOUND|model access denied|(?:not allowed to|not have|no) (?:access|use)\b[^.]{0,40}\bmodel/i.test(m)
  ) {
    return known("model-not-available");
  }
  if (status === 404) return ["model-not-available", false];
  if (
    /\b(?:un)?auth(?:enticat|ori[sz])|permission|forbidden|\bscopes?\b|not allowed|invalid.{0,40}(?:key|token)/i.test(m)
  ) {
    return known("permission");
  }
  return ["refused", false];
}

// OVHcloud bills every request made with a key, so no hint may advise one.
const OVH_NO_KEY = "OVHcloud is always called without a key: read the message, no key is needed or used";

function hintFor(kind, providerId, viaGateway, gatewayRefused) {
  switch (kind) {
    case "permission":
      if (gatewayRefused) {
        return `the AI Gateway refuses the Cloudflare API token, not the ${providerId} key: make a token with AI Gateway access and save it with 'gc freerouter add-key cloudflare'`;
      }
      if (providerId === "ovhcloud") return OVH_NO_KEY;
      return providerId === "cloudflare"
        ? `the Cloudflare API token lacks Workers AI permission${
            viaGateway ? " or AI Gateway permission" : ""
          }, or the account id is wrong: make a token with Workers AI (and AI Gateway) access and save it with 'gc freerouter add-key cloudflare'`
        : `the provider refuses the key or what it may do: read the message, then check the key, or save a new one with 'gc freerouter add-key ${providerId}'`;
    case "wrong-account-id":
      return "Cloudflare does not know this account id: check CLOUDFLARE_ACCOUNT_ID, or save the token again with 'gc freerouter add-key cloudflare'";
    case "account-blocked":
      return "Cloudflare does not offer this service to the account: a new token does not help, ask Cloudflare support";
    case "terms-not-accepted":
      return "the model's terms of use were not accepted on this account: accept them once with the provider, then the model can be used";
    case "model-not-available":
      return "this account or key cannot use this model: check the model id and the models the account may use";
    case "paid-plan-required":
      return `the model needs a paid plan: it is left out of the free rings (no paid plan and no paid fallback are used). If this is wrong or has changed, bring it back with 'gc freerouter clear-refusals ${providerId}', or ask for the model by name once; without that it is tried again 7 days after the last refusal`;
    case "payment-required":
      return "the provider asks for payment or credit: nothing is bought, other providers answer instead";
    case "key-limit-reached":
      if (providerId === "ovhcloud") return OVH_NO_KEY;
      return `the key has reached its own total limit, which does not reset: change the limit with the provider, or save another key with 'gc freerouter add-key ${providerId}'`;
    case "quota":
      return "a free allowance is used up for now: it ends by itself";
    case "input-flagged":
      return "the provider's filter refused this one request: the model itself can be used";
    case "bot-check":
      return "the provider showed a page against bots instead of an answer: it usually ends by itself";
    default:
      return "read the provider's message: the cause is not one the router knows";
  }
}

// The reason a provider gave for a 401/402/403/404, in a form that is safe to show and to log.
// quotesRequest: see requestQuoteTest(); a message that repeats the user's text is not kept.
export function describeRefusal({
  status,
  bodyText,
  bodyComplete = true,
  env = {},
  providerId = "",
  modelId = "",
  viaGateway = false,
  quotesRequest = () => false,
}) {
  const { code, message, cfEnvelope } = extractProviderError(bodyText, status, bodyComplete);
  const ownNames = [providerId, modelId];
  const text = cleanText(message, env, ownNames);
  const fromCfApi = providerId === "cloudflare";
  // Another provider's request that the gateway itself refused, instead of passing on the provider's answer.
  const gatewayRefused = Boolean(viaGateway) && !fromCfApi && cfEnvelope;
  const fromCloudflare = fromCfApi || gatewayRefused;
  // Cloudflare may give the code only in the text: "AiError: 5035: ..." or "AiGatewayError: 2042: ...".
  const codeInText = fromCloudflare ? text.match(/\bAi(?:Gateway)?Error: (\d{4,5})\b/) : null;
  const codeQuotes = typeof code === "string" && quotesRequest(cleanText(code, env), ownNames);
  const safeCode = codeQuotes ? "redacted" : sanitizeCode(code, env) ?? (codeInText ? codeInText[1] : null);
  const messageLeftOut = quotesRequest(text, ownNames);
  const [kind, known] = classify({ status, code: safeCode, text, fromCloudflare });
  return {
    status,
    code: safeCode,
    message: messageLeftOut ? REPEATS_REQUEST : shorten(text),
    messageLeftOut,
    kind,
    known,
    needsAction: !PASSING_KINDS.has(kind),
    excludeFromFreeRings: kind === "paid-plan-required",
    viaGateway: Boolean(viaGateway),
    gatewayRefused,
    hint: hintFor(kind, providerId, viaGateway, gatewayRefused),
  };
}

// True when the newer refusal says less than the one already kept, so that the older reason must stay.
export function saysLess(newer, older) {
  if (!older || !older.needsAction) return false;
  if (!newer.code && !newer.message) return true;
  if (newer.kind === "input-flagged" || newer.kind === "bot-check") return true;
  return newer.known === false && older.known !== false;
}

// One failover-trail step, for example: http-403(cf-gateway code=5018 kind=model-not-available "No such model")
export function formatRefusalStep(refusal) {
  const parts = [];
  if (refusal.viaGateway) parts.push("cf-gateway");
  if (refusal.code) parts.push(`code=${refusal.code}`);
  parts.push(`kind=${refusal.kind}`);
  const msg = (refusal.message || "").replace(/"/g, "'").replace(/->/g, "-");
  if (msg) parts.push(`"${msg}"`);
  return `http-${refusal.status}(${parts.join(" ")})`;
}

// The trail as a response header of at most `max` characters: when it is too long, the providers' messages are
// left out first, so that the last steps stay readable. The audit log keeps everything.
export function trailForHeader(failoverTrail, max = 512) {
  const full = failoverTrail.join(" -> ");
  if (full.length <= max) return full;
  return failoverTrail.map((step) => step.replace(/ "[^"]*"\)/, ")")).join(" -> ").slice(0, max);
}
