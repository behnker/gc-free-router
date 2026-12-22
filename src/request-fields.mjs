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
// - openrouter.ai/docs/guides/features/plugins: the account can switch a plugin on for every request; a request
//   switches it off with { id, enabled: false }, unless "Prevent overrides" is on in the account (gfr-mel).
// - openrouter.ai/openapi.json, ChatRequest: the keys of a message and of the objects in the other fields (gfr-s1q).
import { PolicyError } from "./catalog.mjs";

const COMMON_FIELDS = [
  "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "top_k",
  "min_p", "n", "stop", "seed", "presence_penalty", "frequency_penalty", "repetition_penalty", "logit_bias",
  "logprobs", "top_logprobs", "response_format", "tools", "tool_choice", "parallel_tool_calls", "functions",
  "function_call", "user", "metadata", "verbosity", "reasoning_effort", "reasoning", "include_reasoning",
  "reasoning_format", "reasoning_budget", "thinking", "thinking_budget", "enable_thinking", "chat_template_kwargs",
];

// Fields of the vLLM server that shape the answer. Free at the providers that list them below (gfr-mel).
const VLLM_FIELDS = {
  guided_json: true, guided_choice: true, guided_regex: true, guided_grammar: true, structured_outputs: true,
  stop_token_ids: true,
};

// What one provider takes on top of these. A list instead of true: only these keys of the object.
const PROVIDER_FIELDS = {
  cloudflare: { guided_json: true },
  google: { extra_body: true }, // see googleExtraBody()
  nvidia: { ...VLLM_FIELDS, nvext: true },
  zai: { do_sample: true, tool_stream: true },
  // data_collection and zdr only narrow the choice of endpoints, to those that keep no data.
  kilo: { top_a: true, usage: ["include"], provider: ["data_collection", "zdr"] },
  openrouter: { top_a: true, usage: ["include"], provider: ["data_collection", "zdr"] },
  ovhcloud: VLLM_FIELDS,
};

// These ask for another model, a preset that may name one, or a search: refused at every provider.
const COSTLY_FIELDS = ["models", "preset", "plugins", "web_search_options", "search_parameters", "web_search"];
// Objects whose content some client libraries put next to the other fields.
const WRAPPERS = ["extra_body", "extraBody", "provider_options", "providerOptions"];

// Kilo's gateway passes requests on to OpenRouter.
const PARSES_FILES = new Set(["openrouter", "kilo"]);
const IS_A_FILE = {
  image_url: /^\s*data:(?!image\/)|\.pdf(?:[?#]|\s*$)/i,
  video_url: /^\s*data:(?!video\/)|\.pdf(?:[?#]|\s*$)/i,
  input_audio: /^\s*(?:data:(?!audio\/)|JVBERi0)/i, // JVBERi0: how every PDF starts in base64
};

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

const partsOf = (message) => (Array.isArray(message.content) ? message.content : [message.content]);

function isFilePart(part) {
  if (!Object.hasOwn(PLAIN_PARTS, String(part.type))) return true;
  const value = part[part.type];
  const data = isObject(value) ? value.url ?? value.data : value;
  return typeof data === "string" && Boolean(IS_A_FILE[part.type]?.test(data));
}

// The first place in the messages where this provider may find a file and read it with a charged service, or null.
// malformed: it has a form that no message may have, so nobody can say what the provider reads in it.
export function costlyPart(providerId, messages) {
  if (!PARSES_FILES.has(providerId) || messages === undefined || messages === null) return null;
  if (!Array.isArray(messages)) return { field: "messages", malformed: true };
  for (const [i, message] of messages.entries()) {
    if (!isObject(message)) return { field: `messages[${i}]`, malformed: true };
    for (const [j, part] of partsOf(message).entries()) {
      const field = `messages[${i}].content[${j}]`;
      if (Array.isArray(part)) return { field, malformed: true };
      if (isObject(part) && isFilePart(part)) return { field, malformed: false };
    }
  }
  return null;
}

export const costlyPartError = ({ field, malformed }, providerName) =>
  new CostlyFieldError(
    field,
    malformed
      ? `does not have the form of a message, and ${providerName} may charge for reading a file in it`
      : `is a file, and ${providerName} may charge for reading it`
  );

// ---- What the providers that parse files get: known keys only, with values that hold no file (gfr-s1q) ----
//
// A shape is a function (value, path, note) that returns the part of the value that may go on, or undefined.

// note() gets the place of everything that was left out, unless it was empty: clients send `audio: null` back.
function tidy(value, shape, path, note) {
  const kept = shape(value, path, note);
  if (kept === undefined && value !== null && !(typeof value === "object" && Object.keys(value).length === 0)) note(path);
  return kept;
}
const plain = (v) => (v === null || typeof v !== "object" ? v : undefined);
const anything = (v) => v; // a JSON Schema, whose keys the client makes up
const noFile = (type) => (v) => (typeof v === "string" && !IS_A_FILE[type].test(v) ? v : undefined);
const listOf = (shape) => (v, path, note) =>
  Array.isArray(v) ? v.map((x, i) => tidy(x, shape, `${path}[${i}]`, note)).filter((x) => x !== undefined) : undefined;
const objectWith = (shapeOf) => (v, path, note) => {
  if (!isObject(v)) return undefined;
  const entries = Object.entries(v).map(([key, x]) => [key, tidy(x, shapeOf(key), `${path}.${show(key)}`, note)]);
  return Object.fromEntries(entries.filter(([, x]) => x !== undefined));
};
const object = (shapes) => objectWith((key) => (Object.hasOwn(shapes, key) ? shapes[key] : () => undefined));
const oneOf = (...shapes) => (v, path, note) => {
  for (const shape of shapes) {
    const kept = shape(v, path, note);
    if (kept !== undefined) return kept;
  }
  return undefined;
};
const texts = (...keys) => object(Object.fromEntries(keys.map((key) => [key, plain])));
const values = objectWith(() => plain);
const valueOrList = oneOf(plain, listOf(plain));

const REASONING_TEXTS = oneOf(plain, listOf(texts("type", "text")));
// The kinds of message parts that hold no file, with the keys that each may have besides `type` and `cache_control`.
const PLAIN_PARTS = {
  text: { text: plain },
  image_url: { image_url: oneOf(plain, object({ url: noFile("image_url"), detail: plain })) },
  input_audio: { input_audio: oneOf(plain, object({ data: noFile("input_audio"), format: plain })) },
  video_url: { video_url: oneOf(plain, object({ url: noFile("video_url") })) },
  refusal: { refusal: plain },
  thinking: { thinking: plain, signature: plain },
  reasoning: {
    reasoning: plain, text: plain, summary: REASONING_TEXTS, content: REASONING_TEXTS, signature: plain,
    encrypted_content: plain, id: plain, format: plain,
  },
};
// Call costlyPart() first: it refuses the kinds that are not in the list.
const part = (v, path, note) =>
  isObject(v) ? object({ type: plain, cache_control: texts("type", "ttl"), ...PLAIN_PARTS[v.type] })(v, path, note) : plain(v);

const FUNCTION = object({ name: plain, description: plain, parameters: anything, strict: plain });
const MESSAGE = object({
  role: plain,
  content: oneOf(plain, listOf(part), part),
  name: plain,
  tool_call_id: plain,
  tool_calls: listOf(object({ id: plain, type: plain, index: plain, function: texts("name", "arguments") })),
  function_call: texts("name", "arguments"),
  refusal: plain,
  model: plain, // which model wrote the message
  reasoning: plain,
  reasoning_content: plain,
  reasoning_details: listOf(
    texts("type", "id", "index", "format", "text", "summary", "data", "signature", "tool_call_id", "tool_name", "arguments", "result")
  ),
  configuration_update: object({ reasoning: texts("effort") }),
  audio: object({ id: plain, data: noFile("input_audio"), expires_at: plain, transcript: plain }),
  images: listOf(object({ type: plain, index: plain, image_url: object({ url: noFile("image_url") }) })),
});
// Every field that is not in this list may hold a value or a list of values.
const FIELD_SHAPES = {
  messages: listOf(MESSAGE),
  tools: listOf(object({ type: plain, function: FUNCTION })),
  tool_choice: (v, path, note) =>
    typeof v === "string" ? v : isFunctionTool(v) ? object({ type: plain, function: texts("name") })(v, path, note) : undefined,
  functions: listOf(FUNCTION),
  function_call: oneOf(plain, texts("name")),
  response_format: object({
    type: plain, grammar: plain, json_schema: object({ name: plain, description: plain, strict: plain, schema: anything }),
  }),
  stream_options: texts("include_usage"),
  reasoning: texts("effort", "enabled", "exclude", "max_tokens", "mode", "summary", "context"),
  thinking: values,
  chat_template_kwargs: values,
  metadata: values,
  logit_bias: values,
};

// OpenRouter runs a paid web search on every request, ':free' models included, when the account has its plugin on.
// Every free call switches it off (gfr-mel). It is the only plugin in the request: what a client switches off itself
// is not passed on, because not every plugin has a switch, and one without may run because it is named (gfr-s1q).
const WEB_SWITCHED_OFF = { id: "web", enabled: false };
const isOnlyWeb = (v) => isSwitchedOff(v) && v.every((plugin) => plugin.id === "web");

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
// Call refuseCostlyFields() and costlyPart() first. The model is not in it: the router sets that itself.
export function freeRequestFields(providerId, body) {
  const rules = { ...Object.fromEntries(COMMON_FIELDS.map((f) => [f, true])), ...PROVIDER_FIELDS[providerId] };
  const fields = {};
  const dropped = [];
  for (const [name, value] of Object.entries(body)) {
    if (name === "model" || value === undefined) continue;
    if (name === "plugins" && providerId === "openrouter" && isOnlyWeb(value)) continue; // added below
    const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
    if (rule === true && PARSES_FILES.has(providerId)) {
      const tidied = tidy(value, Object.hasOwn(FIELD_SHAPES, name) ? FIELD_SHAPES[name] : valueOrList, name, (path) => dropped.push(path));
      if (tidied !== undefined) fields[name] = tidied;
      continue;
    }
    let kept = rule ? passedValue(name, value, rule) : undefined;
    if (kept !== undefined && PARSES_FILES.has(providerId)) kept = values(kept, name, () => {});
    if (kept !== undefined) fields[name] = kept;
    if (kept === undefined || (isObject(value) && isObject(kept) && Object.keys(kept).length < Object.keys(value).length)) {
      dropped.push(show(name));
    }
  }
  if (providerId === "openrouter") fields.plugins = [{ ...WEB_SWITCHED_OFF }];
  return { fields, dropped };
}
