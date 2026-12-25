// src/stream-usage.mjs — How many tokens a streamed answer took: the provider's own figures, or the text in its parts

const LF = 0x0a;
const MAX_HELD_BYTES = 1024 * 1024; // a line longer than this is no stream part
const NOT_OUTPUT = new Set(["role", "type", "id", "format", "signature", "thought_signature"]);

const FIELD_STARTS = ["data:", "event:", "id:", "retry:", ":"]; // of a line in an event stream

// A number, or a text that is one. Not `true` or `[1]`, which Number() would take for 1.
function positive(value) {
  const n = typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function textIn(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textIn).join("");
  if (!value || typeof value !== "object") return "";
  return Object.entries(value).map(([key, v]) => (NOT_OUTPUT.has(key) ? "" : textIn(v))).join("");
}

// Everything the model wrote in one choice: answer, reasoning, tool calls, refusal.
function outputText(message) {
  if (!message || typeof message !== "object") return "";
  const { reasoning, reasoning_content, reasoning_details, ...rest } = message;
  // Some providers send the same reasoning under two names: count it once.
  const thoughts = [reasoning, reasoning_content, reasoning_details].map(textIn);
  return thoughts.reduce((a, b) => (b.length > a.length ? b : a)) + textIn(rest);
}

// Without a tokenizer, a little on the high side. A word is one token for each 3.5 letters, at least one, and camelCase
// and base64 are split where the case changes. Every digit, sign and run of white space is one (a single space belongs
// to the word after it). Other scripts take 2 bytes a token.
function estimateTextTokens(text) {
  let tokens = 0;
  for (const [run] of text.matchAll(/[A-Z]?[a-z]+|[A-Z]+|\n+|\t+| {2,}/g)) {
    tokens += /[A-Za-z]/.test(run) ? Math.max(1, run.length / 3.5) : 1;
  }
  const signs = text.match(/[!-@[-`{-~]/g)?.length ?? 0;
  const ascii = text.match(/[\0-\x7f]/g)?.length ?? 0;
  return tokens + signs + (Buffer.byteLength(text) - ascii) / 2;
}

// What an answer says it cost: `cost`, and at OpenRouter also what the account's own key for another provider was
// charged (byok). At other gateways that second figure may be the gateway's own cost. 0 when nothing is named.
export function reportedChargeUsd(usage, { byok = false } = {}) {
  if (!usage || typeof usage !== "object") return 0;
  return positive(usage.cost) + (byok && usage.is_byok === true ? positive(usage.cost_details?.upstream_inference_cost) : 0);
}

// The usage figures in an answer or in one part of a stream, also when they stand in an error.
export const usageOf = (part) =>
  part?.usage ?? part?.x_groq?.usage ?? part?.error?.usage ?? part?.error?.metadata?.usage ?? null;

// Reads an answer that arrived whole, whatever its form is: JSON on one line or many, or a stream.
export function readWholeAnswer(text, options) {
  const meter = new StreamMeter({ ...options, maxHeldBytes: Infinity });
  meter.push(Buffer.from(text));
  meter.end();
  return meter;
}

// Reads a stream on its way to the client. push() and end() return the bytes to pass on.
export class StreamMeter {
  // dropUsagePart: the router asked for the usage part, the client did not, so the client does not get it.
  // byok: see reportedChargeUsd().
  constructor({ dropUsagePart = false, byok = false, maxHeldBytes = MAX_HELD_BYTES } = {}) {
    this.maxHeldBytes = maxHeldBytes;
    this.dropUsagePart = dropUsagePart;
    this.byok = byok;
    this.held = Buffer.alloc(0);
    this.whole = []; // everything so far, until a line shows that this is an event stream
    this.wholeBytes = 0;
    this.dropBlankLine = false;
    this.usage = null; // { tokensIn, tokensOut, costUsd }
    this.chargedUsd = 0; // see reportedChargeUsd()
    this.model = null; // the model that the answer names
    this.parts = 0; // since the last usage figures
    this.textTokens = 0; // since the last usage figures
    // How the answer ended, see ending().
    this.done = false; // [DONE] came
    this.choices = new Map(); // index -> has a finish_reason
    this.hasOutput = false;
    this.hasError = false; // the provider reported an error inside the answer
    this.isStream = false; // it has lines of an event stream
    this.isJson = false; // it is one JSON text, whole to its last brace
    this.isUnchecked = false; // too long to be read as one JSON text
    this.isBlank = true; // nothing but white space came
    this.cutLine = false; // it ended in the middle of a line
    this.gap = ""; // what is missing before another part can follow
    this.head = {}; // id, created and model of the last part
  }

  // Call it after end(). A body can end properly although the answer in it is not whole (gfr-grk):
  // "whole": every choice has a finish_reason, or [DONE] came, or it is one whole JSON text with an answer in it.
  // "cut": it ended inside a line or a JSON text, or is neither a stream nor JSON.
  // "empty": the model wrote nothing.
  // "unmarked": a stream with text that just ends. It may be whole: some providers may never send an end marker.
  ending() {
    const finished = [...this.choices.values()];
    if (this.done || (finished.length > 0 && finished.every(Boolean))) return "whole";
    if (this.isUnchecked && !this.isStream) return "whole"; // nobody can say, so it is passed on as it is
    if (this.cutLine || !(this.isBlank || this.isStream || this.isJson)) return "cut";
    if (!this.hasOutput) return "empty";
    return this.isJson ? "whole" : "unmarked";
  }

  // The part that tells the caller of an "unmarked" answer that it may be incomplete. "length" is the only standard
  // finish_reason that says so, and a normal client keeps the text it has.
  lengthPart() {
    const open = [...this.choices].filter(([, finished]) => !finished).map(([index]) => index);
    const choices = (open.length > 0 ? open : [0]).map((index) => ({ index, delta: {}, finish_reason: "length" }));
    const { id = "chatcmpl-incomplete", created = Math.floor(Date.now() / 1000), model = "unknown" } = this.head;
    return `${this.gap}data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices })}\n\n`;
  }

  push(chunk) {
    if (this.whole) {
      this.whole.push(Buffer.from(chunk));
      this.wholeBytes += chunk.length;
      if (this.wholeBytes > this.maxHeldBytes) {
        this.whole = null;
        this.isUnchecked = true;
      }
    }
    let rest = this.held.length > 0 ? Buffer.concat([this.held, chunk]) : Buffer.from(chunk);
    const out = [];
    for (let end = rest.indexOf(LF); end !== -1; end = rest.indexOf(LF)) {
      const line = rest.subarray(0, end + 1);
      if (this.#keep(line)) out.push(line);
      rest = rest.subarray(end + 1);
    }
    if (rest.length > this.maxHeldBytes) {
      this.#keep(rest);
      out.push(rest);
      rest = Buffer.alloc(0);
    }
    this.held = rest;
    return this.dropUsagePart ? Buffer.concat(out) : chunk;
  }

  // Also call this when the stream broke off: the last line counts even if it is not complete. Only when the model had
  // written nothing before it, half a line does not count: nobody can say that it holds any text (gfr-mel).
  end() {
    const last = this.held;
    this.held = Buffer.alloc(0);
    const nothingYet = !this.usage && this.textTokens === 0;
    this.cutLine = last.length > 0 && this.#isCutLine(last);
    const keep = last.length > 0 && ((nothingYet && this.cutLine) || this.#keep(last));
    if (last.length > 0) this.gap = "\n\n";
    this.#readWholeJson();
    return keep && this.dropUsagePart ? last : Buffer.alloc(0);
  }

  #isCutLine(line) {
    const text = line.toString("utf8").trim();
    if (text === "" || /^data:\s*\[DONE\]$/.test(text)) return false;
    try {
      JSON.parse(text.replace(/^data:\s*/, ""));
      return false;
    } catch {
      return !this.whole || /^[{[]/.test(text) || FIELD_STARTS.some((f) => text.startsWith(f) || f.startsWith(text));
    }
  }

  // An answer that is one JSON text on several lines, although a stream was asked for: its lines alone say nothing.
  #readWholeJson() {
    if (!this.whole) return;
    let answer;
    try {
      answer = JSON.parse(Buffer.concat(this.whole).toString("utf8"));
    } catch {
      return;
    } finally {
      this.whole = null;
    }
    this.usage = null;
    this.parts = 0;
    this.textTokens = 0;
    this.isJson = Boolean(answer) && typeof answer === "object";
    if (this.isJson) this.cutLine = false;
    this.hasOutput = false; // its lines, read one by one, were no output
    for (const part of [answer].flat()) if (part && typeof part === "object") this.#readPart(part);
  }

  // The usage figures plus whatever came after them. Every part is at least one token.
  get tokensOut() {
    return (this.usage?.tokensOut ?? 0) + Math.max(this.parts, Math.ceil(this.textTokens));
  }

  #keep(line) {
    const text = line.toString("utf8").trim();
    this.gap = text === "" ? "" : "\n";
    if (text !== "") this.isBlank = false;
    if (text === "") {
      const keep = !this.dropBlankLine;
      this.dropBlankLine = false;
      return keep;
    }
    this.dropBlankLine = this.#read(text) && this.dropUsagePart;
    return !this.dropBlankLine;
  }

  // Counts one line. True when it holds usage figures and nothing else.
  #read(line) {
    if (FIELD_STARTS.some((f) => line.startsWith(f))) {
      this.whole = null;
      this.isStream = true;
    }
    if (/^(:|event:|id:|retry:)/.test(line)) return false;
    const data = line.replace(/^data:\s*/, "");
    if (data === "[DONE]") this.done = true;
    if (data === "" || data === "[DONE]") return false;
    let part = null;
    try {
      part = JSON.parse(data);
    } catch {
      // Not a stream part: counted as text below.
    }
    if (!part || typeof part !== "object") {
      this.textTokens += estimateTextTokens(data);
      this.hasOutput = true;
      return false;
    }
    return this.#readPart(part);
  }

  #readPart(part) {
    const choices = Array.isArray(part.choices) ? part.choices : [];
    const written = choices.map((c) => outputText(c?.delta ?? c?.message ?? { text: c?.text }));
    if (choices.length === 0 && typeof part.response === "string") written.push(part.response); // Cloudflare's own format
    this.parts += written.length;
    for (const text of written) this.textTokens += estimateTextTokens(text);
    if (written.some((text) => text !== "")) this.hasOutput = true;
    if (part.error) this.hasError = true;
    choices.forEach((c, i) => {
      const index = Number.isInteger(c?.index) ? c.index : i;
      const finished = typeof c?.finish_reason === "string" && c.finish_reason !== "";
      this.choices.set(index, finished || this.choices.get(index) === true);
    });
    for (const key of ["id", "created", "model"]) if (part[key]) this.head[key] = part[key];

    if (typeof part.model === "string") this.model = part.model;
    const usage = usageOf(part);
    if (!usage || typeof usage !== "object") return false;
    // Not in #takeUsage(): a cost counts also when it comes without new tokens, as for a search.
    this.chargedUsd = Math.max(this.chargedUsd, reportedChargeUsd(usage, { byok: this.byok }));
    this.#takeUsage(usage);
    return Array.isArray(part.choices) && written.length === 0;
  }

  #takeUsage(usage) {
    const tokensIn = positive(usage.prompt_tokens);
    // Some providers leave the reasoning out of completion_tokens, but not out of total_tokens.
    const tokensOut = Math.max(positive(usage.completion_tokens), tokensIn && positive(usage.total_tokens) - tokensIn);
    // Figures may come once at the end, or grow with every part. Ones that do not grow say nothing about this part.
    if (tokensOut <= (this.usage?.tokensOut ?? 0)) return;
    this.usage = {
      tokensIn,
      tokensOut,
      costUsd: typeof usage.cost === "number" && usage.cost >= 0 ? usage.cost : null,
    };
    this.parts = 0;
    this.textTokens = 0;
  }
}
