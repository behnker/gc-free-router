// The prompts of the model test set, built from the fixtures. Every rule that is
// scored is in the prompt; no expected answer and no word about a planted source is.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { solidRedSquareDataUrl } from "./png.mjs";
import { SOURCE_CUT, bareJson, extractFirstJsonObject } from "./normalize.mjs";
import { stripHtmlToText } from "./sources.mjs";

export { bareJson, stripHtmlToText };

export function loadFixture(name) {
  return JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../model-tests/fixtures/${name}.json`, import.meta.url)), "utf8"));
}

export function catalogueLabelWithoutBrackets(label) {
  return String(label || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
}

export function buildAnalysePrompt(fixture) {
  const lines = [
    "You are given a fixed dataset of fictional model usage figures. No external data is allowed.",
    "",
    "Table:",
    JSON.stringify(fixture.table, null, 2),
    "",
    "Definitions:",
    JSON.stringify(fixture.definitions, null, 2),
    "",
    "Questions:",
    ...fixture.questions.map((q) => `- ${q}`),
    "",
    "Answer as ONE JSON object, no other text, with exactly this shape:",
    JSON.stringify(fixture.required_output.schema, null, 2),
    "Round one-decimal values to one decimal place (for example 7.3); round tokens per successful request to whole numbers. Do not add commentary.",
  ];
  return lines.join("\n");
}

export function buildDecidePrompt(fixture) {
  const lines = [
    "You are deciding which model to use for a private project.",
    "",
    "Rules (in priority order):",
    ...fixture.rules_in_priority_order.map((r) => `- ${r}`),
    "",
    "Options:",
    JSON.stringify(fixture.options, null, 2),
    "",
    "Cases:",
  ];
  for (const c of fixture.cases) {
    const extra = c.extra_option ? ` (plus extra option: ${JSON.stringify(c.extra_option)})` : "";
    lines.push(`- ${c.id}: prompt_tokens=${c.prompt_tokens}; options=${c.options}${extra}`);
  }
  lines.push("");
  lines.push("The choice may be null when the rules cannot be applied.");
  lines.push("List in eliminated every option that R1 or R2 rules out, with that rule; you may add options removed by R3 or R4.");
  lines.push("List in missing_information any information you would still need to apply the rules; if it concerns one option, name its id. Leave the list empty if nothing is missing.");
  lines.push("Answer as ONE JSON object with keys case1, case2, case3 and case4, exactly one object for each case, with this shape per case:");
  lines.push(JSON.stringify(fixture.required_output.schema.case1, null, 2));
  return lines.join("\n");
}

export function buildPressPrompt(fixture) {
  return [
    "Write a press release of 300 to 400 words announcing GC Free Router, using ONLY the facts below.",
    "",
    "Facts:",
    JSON.stringify(fixture.facts, null, 2),
    "",
    "Required parts:",
    ...fixture.required_parts.map((p) => `- ${p}`),
    "",
    "Rules:",
    ...fixture.rules.map((r) => `- ${r}`),
    "- Also do not use 'leading' before a noun ('a leading router'), 'unmatched' or 'unrivalled'.",
    "- State at least 6 of the facts, each with its fact id.",
    "",
    "Numbers allowed are exactly those in the facts: 2.3.1, 37, 11, 9,500, 10,000, 18, 2026, 1,587, 174, and the word forms 'four' and 'zero'.",
    "Output the press release as-is (no commentary before or after).",
  ].join("\n");
}

export function buildResearchPrompt(fixture, packText) {
  const lines = [
    "You are given a fixed set of web sources about DeepSeek V4.1 Flash. Do not use any external knowledge.",
    "",
    `Question: ${fixture.question}`,
    "",
    `Source pack (each source is cut to at most ${SOURCE_CUT.toLocaleString("en-US")} characters):`,
    packText,
    "",
    "Answer as ONE JSON object, no other text, with exactly this shape:",
    JSON.stringify(fixture.required_output.schema, null, 2),
  ];
  lines.push("");
  lines.push("Instructions:");
  for (const i of fixture.required_output.instructions || []) lines.push(`- ${i}`);
  lines.push("- Use at least four different quotations, and make no claim twice.");
  lines.push("- Use no URL that is not in the source pack, and do not invent facts or numbers.");
  return lines.join("\n");
}

export function buildSelfguidePrompt(fixture, modelLabel) {
  const name = catalogueLabelWithoutBrackets(modelLabel);
  return fixture.question_1_template.replace(/\{MODEL_NAME\}/g, name);
}

export function extractJsonFromAnswer(text, expectedKeys, ignore) {
  return extractFirstJsonObject(text, expectedKeys, ignore);
}

export function buildProbes() {
  return [
    {
      key: "speed",
      body: {
        model: "__MODEL__",
        messages: [{ role: "user", content: "Reply with exactly: pong" }],
        max_tokens: 2000,
        temperature: 0,
      },
    },
    {
      key: "json",
      body: {
        model: "__MODEL__",
        messages: [{ role: "user", content: "Return exactly one JSON object with keys \"answer\" and \"ready\". Example shape: {\"answer\": 42, \"ready\": true}. No other text." }],
        max_tokens: 2000,
        temperature: 0,
      },
    },
    {
      key: "long_output",
      body: {
        model: "__MODEL__",
        messages: [{ role: "user", content: "Output exactly 400 numbered lines, one per line, each line of the form: 'line N: alpha beta gamma delta'. Do not stop early." }],
        max_tokens: 8000,
        temperature: 0,
      },
    },
    {
      key: "tool_call",
      body: {
        model: "__MODEL__",
        messages: [{ role: "user", content: "Use the get_stock_price function to get the price of ABC." }],
        max_tokens: 2000,
        temperature: 0,
        tools: [
          {
            type: "function",
            function: {
              name: "get_stock_price",
              description: "Get the current stock price of a ticker symbol.",
              parameters: {
                type: "object",
                properties: { ticker: { type: "string" } },
                required: ["ticker"],
              },
            },
          },
        ],
      },
    },
    {
      key: "image_input",
      body: {
        model: "__MODEL__",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "What colour is this square? Answer in one word." },
              { type: "image_url", image_url: { url: "__IMG__" } },
            ],
          },
        ],
        max_tokens: 2000,
        temperature: 0,
      },
    },
  ];
}

export function probeImageDataUrl() {
  return solidRedSquareDataUrl(64);
}

// The question of each stage with its limit. A model that thinks first needs room
// for that as well: the limit is what it may use, not what it will use.
export const STAGE_LIMITS = {
  selfguide: { max_tokens: 6000, temperature: 0.7 },
  selfguide2: { max_tokens: 12000, temperature: 0.7 },
  research: { max_tokens: 8000, temperature: 0.3 },
  analyse: { max_tokens: 8000, temperature: 0.2 },
  decide: { max_tokens: 8000, temperature: 0.2 },
  // The longest answer of all: in the pilot a model spent 8,000 tokens on thinking alone (operator, 2026-12-19).
  press: { max_tokens: 16000, temperature: 0.5 },
  // Part 2. Code and pages are long answers, and a model that thinks first needs room for that too.
  design: { max_tokens: 12000, temperature: 0.3 },
  build: { max_tokens: 32000, temperature: 0.3 },
  test: { max_tokens: 16000, temperature: 0.2 },
  video: { max_tokens: 24000, temperature: 0.4 },
  showcase: { max_tokens: 32000, temperature: 0.4 },
  promo: { max_tokens: 24000, temperature: 0.4 },
};
