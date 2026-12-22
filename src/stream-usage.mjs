// src/stream-usage.mjs — How many tokens a streamed answer took: the provider's own figures, or the text in its parts

const LF = 0x0a;
const MAX_HELD_BYTES = 1024 * 1024; // a line longer than this is no stream part
const NOT_OUTPUT = new Set(["role", "type", "id", "format", "signature", "thought_signature"]);

const positive = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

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

// Reads a stream on its way to the client. push() and end() return the bytes to pass on.
export class StreamMeter {
  // dropUsagePart: the router asked for the usage part, the client did not, so the client does not get it.
  // byok: see reportedChargeUsd().
  constructor({ dropUsagePart = false, byok = false } = {}) {
    this.dropUsagePart = dropUsagePart;
    this.byok = byok;
    this.held = Buffer.alloc(0);
    this.dropBlankLine = false;
    this.usage = null; // { tokensIn, tokensOut, costUsd }
    this.chargedUsd = 0; // see reportedChargeUsd()
    this.model = null; // the model that the answer names
    this.parts = 0; // since the last usage figures
    this.textTokens = 0; // since the last usage figures
  }

  push(chunk) {
    let rest = this.held.length > 0 ? Buffer.concat([this.held, chunk]) : Buffer.from(chunk);
    const out = [];
    for (let end = rest.indexOf(LF); end !== -1; end = rest.indexOf(LF)) {
      const line = rest.subarray(0, end + 1);
      if (this.#keep(line)) out.push(line);
      rest = rest.subarray(end + 1);
    }
    if (rest.length > MAX_HELD_BYTES) {
      this.#keep(rest);
      out.push(rest);
      rest = Buffer.alloc(0);
    }
    this.held = rest;
    return this.dropUsagePart ? Buffer.concat(out) : chunk;
  }

  // Also call this when the stream broke off: the last line counts even if it is not complete.
  end() {
    const last = this.held;
    this.held = Buffer.alloc(0);
    return last.length > 0 && this.#keep(last) && this.dropUsagePart ? last : Buffer.alloc(0);
  }

  // The usage figures plus whatever came after them. Every part is at least one token.
  get tokensOut() {
    return (this.usage?.tokensOut ?? 0) + Math.max(this.parts, Math.ceil(this.textTokens));
  }

  #keep(line) {
    const text = line.toString("utf8").trim();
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
    if (/^(:|event:|id:|retry:)/.test(line)) return false;
    const data = line.replace(/^data:\s*/, "");
    if (data === "" || data === "[DONE]") return false;
    let part = null;
    try {
      part = JSON.parse(data);
    } catch {
      // Not a stream part: counted as text below.
    }
    if (!part || typeof part !== "object") {
      this.textTokens += estimateTextTokens(data);
      return false;
    }
    const choices = Array.isArray(part.choices) ? part.choices : [];
    const written = choices.map((c) => outputText(c?.delta ?? c?.message ?? { text: c?.text }));
    if (choices.length === 0 && typeof part.response === "string") written.push(part.response); // Cloudflare's own format
    this.parts += written.length;
    for (const text of written) this.textTokens += estimateTextTokens(text);

    if (typeof part.model === "string") this.model = part.model;
    const usage = part.usage ?? part.x_groq?.usage;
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
