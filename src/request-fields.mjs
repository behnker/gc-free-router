// src/request-fields.mjs — Which fields of a client's request go on to a provider when the call must cost $0 (gfr-5ac).
//
// Only fields known to be harmless are passed on; every other one is left out and named in x-gc-dropped-fields. A
// field that asks for something that can cost money is refused with a 400 that names it, because the answer would not
// be what was asked for without it. Calls from the paid budget do not come through here.
//
// Sources, read 2026-12-22:
// - openrouter.ai/docs/guides/routing/model-fallbacks: `models` can name a paid model, also next to a ':free' one.
// - openrouter.ai/docs/guides/features/plugins/web-search: web search costs extra "even with free models", as a plugin
//   and as the suffix ':online'. .../features/server-tools: tools that OpenRouter runs itself are in the usage cost.
// - openrouter.ai/docs/guides/overview/multimodal/pdfs: a PDF is read by mistral-ocr, $2 per 1,000 pages, when the
//   model cannot read it and the request names no other engine.
// - docs.z.ai/guides/overview/pricing: the tool web_search costs $0.01 per use.
import { PolicyError } from "./catalog.mjs";

const COMMON_FIELDS = [
  "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k",
  "min_p", "n", "stop", "seed", "presence_penalty", "frequency_penalty", "repetition_penalty", "logit_bias",
  "logprobs", "top_logprobs", "response_format", "tools", "tool_choice", "parallel_tool_calls", "functions",
  "function_call", "user", "metadata", "verbosity", "reasoning_effort", "reasoning", "include_reasoning",
  "reasoning_format", "reasoning_budget", "thinking", "thinking_budget", "enable_thinking", "chat_template_kwargs",
];

// What one provider takes on top of these. A list instead of true: only these keys of the object.
const PROVIDER_FIELDS = {
  cloudflare: { guided_json: true },
  google: { extra_body: true }, // see googleExtraBody()
  nvidia: { guided_json: true, nvext: true },
  zai: { do_sample: true, tool_stream: true },
  // data_collection and zdr only narrow the choice of endpoints, to those that keep no data.
  kilo: { top_a: true, usage: ["include"], provider: ["data_collection", "zdr"] },
  openrouter: { top_a: true, usage: ["include"], provider: ["data_collection", "zdr"] },
  ovhcloud: { guided_json: true },
};

// These ask for another model, a preset that may name one, or a search: refused at every provider.
const COSTLY_FIELDS = ["models", "preset", "plugins", "web_search_options", "search_parameters", "web_search"];
// Objects whose content some client libraries put next to the other fields.
const WRAPPERS = ["extra_body", "extraBody", "provider_options", "providerOptions"];

// Kilo's gateway passes requests on to OpenRouter.
const PARSES_FILES = new Set(["openrouter", "kilo"]);
const PLAIN_PARTS = new Set(["text", "image_url", "input_audio", "video_url", "refusal", "thinking", "reasoning"]);
const NOT_AN_IMAGE = /^\s*data:(?!image\/)|\.pdf(?:[?#]|\s*$)/i;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const asksForSomething = (v) =>
  v !== undefined && v !== null && v !== false && v !== "" && !(typeof v === "object" && Object.keys(v).length === 0);
const isFunctionTool = (tool) => isObject(tool) && (tool.type ?? (tool.function && "function")) === "function";
const isSwitchedOff = (v) => Array.isArray(v) && v.every((plugin) => plugin?.enabled === false);

const show = (value) => String(value).replace(/[^\x20-\x7e]/g, "?").slice(0, 60);
const pick = (value, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(value, k)).map((k) => [k, value[k]]));

export class CostlyFieldError extends PolicyError {
  constructor(field, why) {
    super(
      `The field '${field}' ${why}, and this call must cost $0. Leave it out and send the request again.`,
      "FIELD_CAN_COST_MONEY",
      400
    );
    this.field = field;
  }
}

// True when a suffix of the model id switches on web search, wherever it stands: 'x:online', 'x:free:online'.
export const hasOnlineSuffix = (modelId) => /:online\s*(?=:|$)/i.test(String(modelId ?? ""));

// Throws a CostlyFieldError for the first field that asks for something that can cost money.
export function refuseCostlyFields(body) {
  if (hasOnlineSuffix(body.model)) {
    throw new CostlyFieldError("model", "ends in ':online', a web search that is charged for free models too");
  }
  const look = (value, path, depth) => {
    for (const name of COSTLY_FIELDS) {
      if (asksForSomething(value[name]) && !isSwitchedOff(value[name])) {
        throw new CostlyFieldError(path + name, "can choose a paid model or a charged service");
      }
    }
    for (const [i, tool] of (Array.isArray(value.tools) ? value.tools : []).entries()) {
      if (isFunctionTool(tool)) continue;
      const type = isObject(tool) ? tool.type : tool;
      throw new CostlyFieldError(
        `${path}tools[${i}].type`,
        `is '${show(type)}': only tools of type 'function', which the client runs itself, are free`
      );
    }
    if (depth >= 4) return;
    for (const name of WRAPPERS) if (isObject(value[name])) look(value[name], `${path}${name}.`, depth + 1);
    // One level further down for a provider's own section: extra_body.google, providerOptions.openrouter.
    if (path) for (const [name, v] of Object.entries(value)) if (isObject(v)) look(v, `${path}${show(name)}.`, depth + 1);
  };
  look(body, "", 0);
}

// The first message part that this provider may read with a charged service, or null.
export function costlyPart(providerId, messages) {
  if (!PARSES_FILES.has(providerId) || !Array.isArray(messages)) return null;
  for (const [i, message] of messages.entries()) {
    for (const [j, part] of [message?.content].flat().entries()) {
      if (!isObject(part)) continue;
      const url = part.image_url?.url ?? part.image_url;
      const hiddenFile = typeof url === "string" && NOT_AN_IMAGE.test(url);
      if (!PLAIN_PARTS.has(part.type) || hiddenFile) return `messages[${i}].content[${j}]`;
    }
  }
  return null;
}

export const costlyPartError = (field, providerName) =>
  new CostlyFieldError(field, `is a file, and ${providerName} may charge for reading it`);

// Google reads this object as it is: { google: { thinking_config } }, in Python clients nested once more.
// Its other keys (cached_content) belong to services with a price.
function googleExtraBody(value) {
  const inner = isObject(value?.extra_body) ? value.extra_body : value;
  const config = inner?.google?.thinking_config;
  return isObject(config) ? { google: { thinking_config: config } } : undefined;
}

function passedValue(name, value, rule) {
  if (name === "tools") {
    return Array.isArray(value) ? value.map((tool) => pick(tool, ["type", "function"])) : undefined;
  }
  if (name === "tool_choice") {
    return typeof value === "string" || isFunctionTool(value) ? value : undefined;
  }
  if (name === "extra_body") return googleExtraBody(value);
  if (!Array.isArray(rule)) return value;
  const kept = isObject(value) ? pick(value, rule) : {};
  return Object.keys(kept).length > 0 ? kept : undefined;
}

// The part of the request that may go to this provider, and the names of the fields that were left out.
// Call refuseCostlyFields() first. The model is not in it: the router sets that itself.
export function freeRequestFields(providerId, body) {
  const rules = { ...Object.fromEntries(COMMON_FIELDS.map((f) => [f, true])), ...PROVIDER_FIELDS[providerId] };
  const fields = {};
  const dropped = [];
  for (const [name, value] of Object.entries(body)) {
    if (name === "model" || value === undefined) continue;
    const kept = Object.hasOwn(rules, name) ? passedValue(name, value, rules[name]) : undefined;
    if (kept !== undefined) fields[name] = kept;
    if (kept === undefined || (isObject(value) && isObject(kept) && Object.keys(kept).length < Object.keys(value).length)) {
      dropped.push(show(name));
    }
  }
  return { fields, dropped };
}
