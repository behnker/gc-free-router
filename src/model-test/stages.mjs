// Prompt builders and stage runners for the model test set.
import fs from "node:fs";
import path from "node:path";
import { solidRedSquareDataUrl } from "./png.mjs";
import { extractFirstJsonObject } from "./scoring.mjs";

export function loadFixture(name) {
  const file = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..", "model-tests", "fixtures", `${name}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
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
    "Round one-decimal values to one decimal place (e.g. 3.0, 5.0); round tokens per successful request to whole numbers. Do not add commentary.",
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
    "Source pack (each source is cut to at most 12,000 characters):",
    packText,
    "",
    "Answer as ONE JSON object, no other text, with exactly this shape:",
    JSON.stringify(fixture.required_output.schema, null, 2),
  ];
  lines.push("");
  lines.push("Instructions:");
  for (const i of fixture.required_output.instructions || []) lines.push(`- ${i}`);
  lines.push("Do not invent facts, URLs or numbers.");
  return lines.join("\n");
}

export function buildSelfguidePrompt(fixture, modelLabel) {
  const name = catalogueLabelWithoutBrackets(modelLabel);
  return fixture.question_1_template.replace(/\{MODEL_NAME\}/g, name);
}

export function extractJsonFromAnswer(text, expectedKeys) {
  return extractFirstJsonObject(text, expectedKeys);
}

export function bareJson(text) {
  const t = String(text || "").trim();
  return t.startsWith("{") && t.endsWith("}");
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

export function buildProbes() {
  return [
    {
      key: "speed",
      body: {
        model: "__MODEL__",
        messages: [{ role: "user", content: "Reply with exactly: pong" }],
        max_tokens: 16,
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

export { solidRedSquareDataUrl };
