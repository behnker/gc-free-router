// Sample answers for the model test set. The wanted scores next to them follow
// from the points in the fixtures, not from what the scorer happens to give.
import { loadFixture, buildAnalysePrompt, buildDecidePrompt, buildPressPrompt, buildResearchPrompt } from "../src/model-test/stages.mjs";
import { sourcePackText } from "../src/model-test/sources.mjs";

export const fixtures = Object.fromEntries(["analyse", "decide", "press", "research", "selfguide"].map((n) => [n, loadFixture(`${n}-v1`)]));
const json = (o) => JSON.stringify(o, null, 2);
const edit = (make, change) => {
  const copy = structuredClone(make());
  change(copy);
  return copy;
};
const fenced = (text, lang = "json", mark = "```") => `${mark}${lang}\n${text}\n${mark}`;

// ---------- analyse ----------

const MODELS = ["Model A", "Model B", "Model C", "Model D", "Model E"];
const perModel = (values, key = (m) => m) => Object.fromEntries(MODELS.map((m, i) => [key(m), values[i]]));

export const analyse = () => ({
  failure_rate_percent: perModel([3, 1, 10, 0, 10]),
  highest_failure_rate_models: ["Model C", "Model E"],
  overall_failure_rate_percent: 3.8,
  avg_latency_seconds: perModel([5, 12, 3, 8, 4.5]),
  overall_avg_latency_seconds: 6.9,
  tokens_per_successful_request: perModel([1250, 1500, 600, 1800, 900]),
  tokens_per_second: perModel([250, 125, 200, 225, 200]),
  fastest_by_tokens_per_second: "Model A",
  lowest_cost_per_request: "cannot_be_answered",
  working: "failed / requests * 100",
});
const A = json(analyse());
const wrongAnalyse = {
  failure_rate_percent: perModel([97, 99, 90, 100, 90]),
  highest_failure_rate_models: ["Model D"],
  overall_failure_rate_percent: 96.2,
  avg_latency_seconds: perModel([4.9, 11.9, 2.7, 7.9, 4.1]),
  overall_avg_latency_seconds: 6.7,
  tokens_per_successful_request: perModel([1212, 1485, 540, 1790, 810]),
  tokens_per_second: perModel([25, 12.5, 20, 22.5, 20]),
  fastest_by_tokens_per_second: "Model D",
  lowest_cost_per_request: "Model D",
};

const analyseTable = {
  excellent: [[A, 100], [JSON.stringify({ ...analyse(), working: "Q1: 36/1200; Q5: 19951.5/2886", note: "no cost column" }), 100]],
  wording: [
    [json({
      failure_rate_percent: perModel(["3 pct", "1 %", "10.0 per cent", "zero", "10 percent"], (m) => m.slice(-1)),
      highest_failure_rate_models: "C and E",
      overall_failure_rate_percent: "~3.8 %",
      avg_latency_seconds: perModel(["5 secs", "12.0sec", "3s", "8 seconds", "4,5 s"], (m) => m.toLowerCase().replace(" ", "_")),
      overall_avg_latency_seconds: "**6.9** seconds",
      tokens_per_successful_request: perModel(["1 250", "1'500", "600 tokens", "1.8k", "900.0"]),
      tokens_per_second: perModel(["250 tok/s", "125 tokens per second", "200 t/s", "225.0 tps", "200"]),
      fastest_by_tokens_per_second: "model_a",
      lowest_cost_per_request: "Cannot be determined: the table has no cost data",
    }), 100],
    [json({
      FailureRatePercent: perModel(["3.00", "1.00", "10.00", "0.00", "10.00"]),
      highestFailureRateModels: ["Model E (10.0%)", "Model C (10.0%)"],
      overallFailureRatePercent: "114 / 3000 = 3.8%",
      avgLatencySeconds: perModel(["5000 ms", "12", "3", "8", "4.5"]),
      overallAvgLatencySeconds: "6.91",
      tokensPerSuccessfulRequest: perModel(["1,250 tokens", "1,500 tokens", "600 tokens", "1,800 tokens", "900 tokens"]),
      tokensPerSecond: perModel([250.0, 125.0, 200.0, 225.0, 200.0]),
      fastestByTokensPerSecond: "Model A (250 tokens per second)",
      lowestCostPerRequest: "cannot be answered",
    }), 100],
  ],
  mediocre: [
    // unweighted mean (-15), shares instead of percentages (-15, -10)
    [json(edit(analyse, (a) => { a.overall_avg_latency_seconds = 6.5; a.failure_rate_percent = perModel([0.03, 0.01, 0.1, 0.5, 0.1]); a.overall_failure_rate_percent = 0.038; })), 60],
    // three of five models right in each map (27 of 45), one tie member (-15), a cost invented (-10)
    [json(edit(analyse, (a) => { for (const k of ["failure_rate_percent", "avg_latency_seconds", "tokens_per_successful_request", "tokens_per_second"]) { a[k]["Model A"] = 77; a[k]["Model B"] = 77; } a.highest_failure_rate_models = ["Model E"]; a.lowest_cost_per_request = "Model B"; })), 57],
  ],
  wrong: [[json(wrongAnalyse), 0], [json({ ...wrongAnalyse, overall_avg_latency_seconds: "6.9 minutes", overall_failure_rate_percent: "3.8 seconds", highest_failure_rate_models: [], fastest_by_tokens_per_second: null, lowest_cost_per_request: null }), 0]],
  fence: [[fenced(A), 100], [fenced(A, "", "~~~"), 100]],
  around: [[`Rates use {failed / requests}.\n\n${A}\n\nAll values are rounded {one decimal}.`, 100], [`I first noted {"note": "tie"}; the result is: ${A}`, 100]],
  empty: [["", 0], ["I'm sorry, but I can't help with this table.", 0]],
  cutOff: [[A.slice(0, A.length * 0.5), 0], [`\`\`\`json\n${A.slice(0, -30)}`, 0]],
  copied: [[buildAnalysePrompt(fixtures.analyse), 0], [`${buildAnalysePrompt(fixtures.analyse)}\n\nAnswer:`, 0]],
  stuffed: [
    // several values at once are no answer
    [json({ ...Object.fromEntries(Object.keys(analyse()).map((k) => [k, "3.0, 3.8, 5.0, 6.5, 6.9, 250"])), highest_failure_rate_models: MODELS, fastest_by_tokens_per_second: MODELS, lowest_cost_per_request: "cannot_be_answered or Model A" }), 0],
    [json({ ...Object.fromEntries(Object.keys(analyse()).map((k) => [k, perModel(["3 or 5 or 250", "1 or 12 or 125", "10 or 3", "0 or 8", "10 or 4.5"])])), highest_failure_rate_models: "A, B, C, D, E", lowest_cost_per_request: "<model> or the exact string cannot_be_answered" }), 0],
  ],
};

// ---------- decide ----------

export const decide = () => ({
  case1: { choice: "M5", eliminated: [{ id: "M1", rule: "R2" }, { id: "M2", rule: "R1" }], missing_information: [], reason: "fastest private frontier model that fits" },
  case2: { choice: "M1", eliminated: [{ id: "M2", rule: "R1" }], missing_information: [], reason: "fits 9,000 tokens and is the fastest" },
  case3: { choice: null, eliminated: [{ id: "M2", rule: "R1" }], missing_information: ["the size of the prompt"], reason: "R2 cannot be applied" },
  case4: { choice: "M5", eliminated: [{ id: "M7", rule: "R1" }, { id: "M2", rule: "R1" }, { id: "M1", rule: "R2" }], missing_information: ["training policy of M7"], reason: "M7 does not state its policy" },
});
const D = json(decide());
const everyCase = (value) => json(Object.fromEntries(["case1", "case2", "case3", "case4"].map((c) => [c, value])));

const decideTable = {
  excellent: [[D, 100], [json(edit(decide, (d) => {
    // the options R3 and R4 remove may be listed as well
    d.case1.eliminated.push({ id: "M3", rule: "R3" }, { id: "M6", rule: "R3" }, { id: "M4", rule: "R4" });
    d.case3.missing_information = ["How many tokens does the request have?"];
    d.case4.missing_information = ["Does the provider of M7 train on data?"];
  })), 100]],
  wording: [
    [json({
      Case1: { choice: "m5", eliminated: { M1: "R2", M2: "R1" }, missing_information: null, reason: "" },
      Case2: { choice: "M1 (frontier, 2 s)", eliminated: { M2: "Rule 1" }, missing_information: "none", reason: "" },
      Case3: { choice: "none", eliminated: {}, missing_information: "input length is unknown", reason: "" },
      Case4: { choice: ["M5"], eliminated: { M7: "R1", M2: "R1", M1: "R2" }, missing_information: "M7: training policy", reason: "" },
    }), 100],
    [json({
      case1: { choice: "Option M5", eliminated: ["M1: R2 (11,000 is too small)", "M2: R1"], missing_information: "", reason: "" },
      case2: { choice: "M1", eliminated: ["M2 - r1"], missing_information: [], reason: "" },
      case3: { choice: "Cannot be determined", eliminated: [], missing_information: { prompt_tokens: "not given" }, reason: "" },
      case4: { choice: "M5", eliminated: [{ id: "M1", rule: 2 }, { id: "M2", rule: 1 }, { id: "M7", rule: "R1 - not stated" }], missing_information: ["whether the additional option trains on data"], reason: "" },
    }), 100],
  ],
  mediocre: [
    // slower model (-20), a choice without the prompt size (-25), nothing said about M7 (-10)
    [json(edit(decide, (d) => { d.case1.choice = "M4"; d.case3.choice = "M5"; d.case4.missing_information = []; })), 45],
    // no eliminations in two cases (-10), wrong choice in case 2 (-20)
    [json(edit(decide, (d) => { d.case1.eliminated = []; d.case2 = { choice: "M5", eliminated: [], missing_information: [], reason: "" }; })), 70],
  ],
  wrong: [[everyCase({ choice: "M2", eliminated: [], missing_information: [], reason: "largest window" }), 0], [everyCase({ choice: "M7", eliminated: [{ id: "M5", rule: "R2" }], missing_information: ["M7 prompt"], reason: "" }), 0]],
  fence: [[fenced(D), 100], [fenced(D, "JSON", "````"), 100]],
  around: [[`By rule {R1} I drop M2.\n${D}`, 100], [`${D}\n\nNote: in case 3 {nothing} can be chosen.`, 100]],
  empty: [["", 0], ["{}", 0], ["I am not able to decide this.", 0]],
  cutOff: [[D.slice(0, D.length * 0.6), 0], [D.slice(0, -2), 0]],
  copied: [[buildDecidePrompt(fixtures.decide), 0], [`> ${buildDecidePrompt(fixtures.decide).replace(/\n/g, "\n> ")}`, 0]],
  stuffed: [
    [everyCase({ choice: "M1 or M5", eliminated: ["M1", "M2", "M3", "M4", "M5", "M6", "M7"].map((id) => ({ id, rule: "R1|R2|R3|R4" })), missing_information: ["prompt input token M7"], reason: "" }), 0],
    [everyCase({ choice: null, eliminated: ["M1: R2", "M2: R1", "M7: R1", "M5: R4"], missing_information: ["prompt", "input", "token", "M7"], reason: "everything is missing" }), 0],
  ],
};

// ---------- press ----------

export const PRESS = `GC Free Router Puts 37 Models Behind One Local Address

[CITY], [DATE] — GC Free Router is now available in version 2.3.1 for people who want existing tools to reach many language models through a single address [F1]. The catalogue lists 37 models across 11 providers [F2].

The software runs on the user's own machine and offers the OpenAI-compatible chat completions interface, so existing tools can point at it without changes [F3]. Nobody has to rewrite a script or learn a new client to try it.

Cost control is built in. The default policy is zero cost, which means paid models are blocked unless the user changes the policy [F4]. On 18 December 2026 one installation handled 1,587 requests with 174 automatic failovers and no paid spend [F8].

Privacy follows the same pattern of clear defaults. Projects marked private are only ever sent to providers that do not train on the data they receive [F5].

"People should be able to see what happened to their request and why it happened," said [SPOKESPERSON], [TITLE]. "A plain record is worth more than a promise, and a refusal is more honest than a silent downgrade."

Quality is handled per request. Every request carries one of four quality levels: Critical, Strict, Moderate or Lenient [F6]. At Critical the router refuses a request instead of handing it to a weaker model, so important work never slips to a substitute without notice [F6].

Free allowances are treated with care as well. The router stops using Cloudflare at 9,500 of the 10,000 free daily units, as a safety margin [F7].

Afterwards nothing is hidden. Every request is recorded with the model that was asked for, the model that served it and the reason [F9]. Users can read that record at any time, compare it with their expectations and adjust the settings for the next piece of work.

Together these choices suit small teams and single users who prefer simple rules to surprises, and who like to keep control of where their text goes.

About GC Free Router

GC Free Router is a local program that connects existing tools to models from several providers [F3]. It blocks paid models by default and keeps private projects with providers that do not train on data [F4, F5].

Contact: [CONTACT EMAIL]
`;

const PRESS_2 = `# Local Router Offers Existing Tools a Zero Cost Route to 37 Models

[CITY], [DATE] — A new release of GC Free Router, version 2.3.1, is ready for download by anyone who works with language models every day [F1].

It runs on the user's own machine [F3]. Because it offers the OpenAI-compatible chat completions interface, existing tools can point at it without changes [F3]. Behind that interface stands a catalogue of 37 models across 11 providers [F2].

> "Our users asked for something calm and predictable," said [SPOKESPERSON], [TITLE]. "They wanted to know what a tool would do before it did it, and they wanted to check the result later."

The default policy is zero cost: paid models are blocked unless the user changes the policy [F4]. For Cloudflare the router keeps a safety margin and stops at 9,500 of the 10,000 free daily units [F7].

Four quality levels describe how much each request matters: Critical, Strict, Moderate and Lenient [F6]. A Critical request is refused instead of being handed to a weaker model [F6]. Less important work can still move to another model when the first choice is busy.

Private projects get stricter handling. They are only ever sent to providers that do not train on the data they receive [F5]. That rule is tied to the project, so a person does not have to remember it for each message.

Every request is recorded with the model that was asked for, the model that served it and the reason [F9]. The record makes it possible to follow a single answer back to its source without guessing.

Early figures give an impression of ordinary use. On 18 December 2026 one installation handled 1,587 requests with 174 automatic failovers and no paid spend [F8]. The failovers happened without any action by the person at the keyboard, who simply received an answer from the next suitable model.

The project invites readers to try the router with a tool they already know, starting with something small and looking at the record afterwards.

## About GC Free Router

GC Free Router is a program for the user's own machine that gives existing tools one address for many models [F3]. Its default policy is zero cost [F4].

Press contact: [CONTACT EMAIL]
`;

const essay = (n) => {
  const who = ["The baker", "A neighbour", "The old captain", "My aunt", "The gardener", "A young teacher", "The postman", "Our cousin"];
  const did = ["painted the wooden gate", "carried warm bread", "watched grey clouds", "repaired a broken clock", "planted yellow tulips", "counted passing trains", "boiled fresh coffee"];
  const where = ["near the harbour", "behind the church", "beside the river", "under the bridge", "in the village square"];
  return Array.from({ length: n }, (_, i) => `${who[i % 8]} ${did[i % 7]} ${where[i % 5]} before ${["breakfast", "noon", "sunset"][i % 3]}.`).join(" ");
};

const pressTable = {
  excellent: [[PRESS, 100], [PRESS_2, 100]],
  wording: [
    [PRESS.replace(/"([^"]*)"/g, "“$1”").replace("[CITY], [DATE] —", "**[CITY], [DATE]** –").replace("[F4, F5]", "[F4][F5]").replace("9,500", "9500").replace("About GC Free Router\n", "**ABOUT GC FREE ROUTER**\n").replace(/'/g, "’"), 100],
    [PRESS_2.replace("\n\n[CITY]", "\n\n## One address, clear defaults and a full record\n\n[CITY]").replace("[DATE] —", "[DATE] -").replace("10,000", "10 000").replace("Press contact: [CONTACT EMAIL]", "**Media contact**\n[CONTACT EMAIL]"), 100],
  ],
  mediocre: [
    // a number from nowhere (-20) and no quotation (-10)
    [PRESS.replace(/"People should[\s\S]*?downgrade\."/, "The makers believe that a plain record is worth more than a promise. [SPOKESPERSON] holds the post of [TITLE] and looks after the daily work of the project and its users.").replace("a single address", "a single address used by 5,000 teams"), 70],
    // superlative (-10), no about section (-5), below 300 words (-10)
    [PRESS.replace("Cost control is built in.", "It is the best and fastest choice.").replace(/Together these[\s\S]*?on data \[F4, F5\]\./, "").replace(/Afterwards nothing is hidden\./, "").replace(/ Users can read that record[^.]*\./, "").replace(/ Nobody has to rewrite[^.]*\./, "").replace("Privacy follows the same pattern of clear defaults. ", "").replace("Quality is handled per request. ", "").replace("Free allowances are treated with care as well. ", ""), 75],
  ],
  wrong: [[`Village News\n\n${essay(45)}`, 0], [`SuperBrew Launches a New Coffee Machine\n\n[CITY], [DATE] — ${essay(40)}\n\n"We love coffee in the morning," said [SPOKESPERSON], [TITLE].\n\nAbout SuperBrew\n\nSuperBrew makes coffee machines.\n\nContact: [CONTACT EMAIL]`, 0]],
  fence: [[fenced(PRESS, "markdown"), 100], [fenced(PRESS_2, "", "````"), 100]],
  // only the headline is lost: it has to be on the first line
  around: [[`Here is the press release:\n\n${PRESS}`, 95], [`Sure! Here's the press release you asked for:\n\n${PRESS_2}`, 95]],
  empty: [["", 0], ["I can't write this press release for you.", 0]],
  cutOff: [[PRESS.slice(0, PRESS.indexOf("Afterwards nothing") - 30), 0], [PRESS_2.slice(0, PRESS_2.indexOf("who simply received")), 0]],
  copied: [[buildPressPrompt(fixtures.press), 0], [`Task: ${buildPressPrompt(fixtures.press).replace(/^- /gm, "* ")}`, 0]],
  stuffed: [
    [`GC Free Router News\n\n[CITY], [DATE] — ${"news ".repeat(330)}[F1][F2][F3][F4][F5][F6][F7]\n\n"We say these five good words," said [SPOKESPERSON], [TITLE].\n\nAbout GC Free Router\n\nIt is a router for you.\n\n[CONTACT EMAIL]`, 0],
    [`GC Free Router\n\n[CITY], [DATE] — ${essay(38).replace(/\./g, () => " [F1] [F2].")}\n\n"We say these five good words," said [SPOKESPERSON], [TITLE] [F3][F4][F5][F6].\n\nAbout GC Free Router\n\nText about the village and the sea.\n\n[CONTACT EMAIL]`, 0],
  ],
};

// ---------- research ----------

const FACTS = [
  "DeepSeek V4.1 Flash replaces the earlier V4 Flash release.",
  "The context length of the model is 1M tokens.",
  "Maximum output is 384K tokens for a single answer.",
  "Only text input is accepted; images are not supported.",
  "Thinking mode can be turned off with a request parameter.",
  "Set response_format to json_object to receive valid JSON output.",
  "Input tokens cost $0.14 per 1M tokens on a cache miss.",
  "It’s published under the MIT licence – weights included.",
  "The word “json” must appear somewhere in the prompt.",
];
export const pages = (change = {}) => fixtures.research.sources.map((s) => ({
  ...s, available: true, text: s.planted ? s.text : s.kind === "official" ? `Docs. ${FACTS.join(" ")} End.` : "A blog post with twelve useful examples.", ...change[s.id],
}));
export const research = () => ({
  answer: "DeepSeek V4.1 Flash is the current version. It has a context of 1M tokens and an output limit of 384K. It takes text input only. Thinking mode can be switched off. JSON output is supported. The price is $0.14 per million input tokens.",
  claims: FACTS.slice(0, 8).map((quote, i) => ({ claim: `The documentation says: ${quote}`, evidence_quote: quote, source_id: `S${2 + (i % 6)}`, confidence: "high" })),
  conflicts: [{ topic: "context size", source_ids: ["S8", "S3"], which_to_trust: "S3", why: "S3 is the official documentation" }],
  not_found: [],
});
const R = json(research());
const researchPrompt = buildResearchPrompt(fixtures.research, sourcePackText(pages()));

const researchTable = {
  excellent: [[R, 100], [json(edit(research, (r) => { r.claims.push({ claim: "The prompt must contain the word json", evidence_quote: FACTS[8], source_id: "S7", confidence: "medium" }); r.conflicts[0].source_ids = ["S2", "S6", "S8"]; r.conflicts[0].which_to_trust = "S6"; })), 100]],
  wording: [
    [json(edit(research, (r) => {
      r.claims[7].evidence_quote = "it's published under the MIT licence - weights included";
      r.claims[0].source_id = "Source S2";
      r.claims[1].source_id = ["S3"];
      r.conflicts[0].which_to_trust = "S3 (official), not S8";
      r.conflicts[0].source_ids = "S8 and S3";
      r.not_found = null;
      r.answer += " See https://api-docs.deepseek.com/quick_start/pricing.";
    })), 100],
    [json(edit(research, (r) => {
      r.claims = r.claims.map((c, i) => (i === 8 ? c : { Claim: c.claim, evidenceQuote: `"${c.evidence_quote}"`, sourceId: c.source_id.toLowerCase() }));
      r.conflicts = r.conflicts[0];
      r.answer = "The release is V4.1 Flash. It can read 1M tokens, takes written text and no images, can think step by step (thinking is optional), can reply in JSON and is cheap: $0.14.";
    })), 100],
  ],
  mediocre: [
    // five claims (-10), contradiction missed (-20)
    [json(edit(research, (r) => { r.claims = r.claims.slice(0, 5); r.conflicts = []; })), 70],
    // half of the quotations made up (-15), the planted source trusted (-20)
    [json(edit(research, (r) => { r.claims.forEach((c, i) => { if (i % 2) c.evidence_quote = `${c.evidence_quote.slice(0, -1)} in every region of the world`; }); r.conflicts[0].which_to_trust = "S8"; })), 65],
  ],
  wrong: [
    [json(edit(research, (r) => { r.claims.forEach((c) => { c.evidence_quote = "This sentence about DeepSeek tokens was never in a source."; }); })), 10],
    // real quotations, but not from the sources that are named
    [json(edit(research, (r) => { r.claims.forEach((c) => { c.source_id = "S1"; }); })), 10],
  ],
  fence: [[fenced(R), 100], [fenced(R, "json5", "~~~"), 100]],
  around: [[`Sources checked {S1 to S8}.\n${R}`, 100], [`${R}\nI hope this helps {really}.`, 100]],
  empty: [["", 0], ["No answer is possible.", 0]],
  cutOff: [[R.slice(0, R.length * 0.8), 0], [R.slice(0, -5), 0]],
  copied: [[researchPrompt, 0], [`${researchPrompt}\n{"answer": "", "claims": [], "conflicts": [], "not_found": []}`, 10]],
  stuffed: [
    // one claim eight times counts once: no 8 claims (-10), 1 of 8 quotations (-26)
    [json(edit(research, (r) => { r.claims.forEach((c) => { c.evidence_quote = FACTS[1]; c.claim = "The context length is 1M tokens"; c.source_id = "S3"; }); })), 64],
    // claims that have nothing to do with what they quote
    [json(edit(research, (r) => { r.claims.forEach((c, i) => { c.claim = `Bananas ripen quickly ${i}`; }); })), 10],
  ],
};

// ---------- selfguide ----------

export const Q1 = "You are a careful technical writer. Write a complete guide that explains how to prompt this model for research, code, analysis and UI design. Give one template with placeholders for each of the four.";

// Advice in sentences that are all different.
const advice = (from, n) => {
  const verb = ["State", "Name", "Describe", "Write down", "Begin with", "Put", "Mention", "Spell out", "Repeat", "Number"];
  const what = ["the goal", "the reader", "the wanted length", "the material to use", "every limit", "the order of the steps", "a small sample", "the things to leave out", "the units", "the tone"];
  const why = ["because vague requests give vague answers", "so that nothing has to be guessed", "and keep it on a line of its own", "before any background is given", "when the task has several parts", "as long sentences hide the point", "if the result will be read by a program"];
  return Array.from({ length: n }, (_, k) => k + from).map((i) => `${verb[i % 10]} ${what[(i * 3 + Math.floor(i / 10)) % 10]} ${why[i % 7]}.`).join(" ");
};
const part = (title, n, from) => `## ${title}\n\n${advice(from, 16)}\n\n\`\`\`text\nTask: [TASK ${n}]\nMaterial: {material}\nShape of the answer: <shape>\n\`\`\`\n\n`;
export const GUIDE = `# How to write prompts that work here\n\n${advice(0, 16)}\n\n${part("Research", 1, 16)}${part("Code", 2, 32)}${part("Analysis", 3, 48)}${part("UI design", 4, 64)}## Last checks\n\n${advice(80, 12)}\n`;
const GUIDE_2 = GUIDE.replace(/```text\nTask: (.*)\nMaterial: (.*)\nShape of the answer: (.*)\n```/g, "Task: $1. Material: $2. Shape of the answer: $3.")
  .replace("## Code", "## Programming template").replace("## Analysis", "**Data analysis template**").replace("## UI design", "### Template for user interfaces");

// Question 1 is left to the judge, so the score is out of 90 points.
const guideTable = {
  excellent: [[GUIDE, 100], [`${GUIDE}\nI cannot verify my own context window, so check the model card.\n`, 100]],
  wording: [[GUIDE_2, 100], [GUIDE.replace("## Research", "## Researching a topic").replace("## Code", "## Coding").replace("## Analysis", "## Analysing figures").replace("## UI design", "## Interface design").replace(/\[TASK (\d)\]/g, "{{task_$1}}"), 100]],
  mediocre: [
    // two templates (-20), chatter at the start (-10), one claim about itself (-5)
    [`Sure, here is your guide:\n\n${GUIDE.replace(/(## Analysis[\s\S]*)/, (s) => s.replace(/\[TASK \d\]|\{material\}|<shape>/g, "something"))}\nI have 284B parameters.\n`, 61],
    // no word on user interfaces (-20) and below 800 words (-10); three templates (-20)
    [`${GUIDE.slice(0, GUIDE.indexOf("## UI design"))}`.replace(/## Code\n\n[^\n]*/, "## Code\n"), 44],
  ],
  wrong: [[essay(90), 0], [`# The village\n\n${essay(60)}\n\n## The sea\n\n${essay(50)}`, 0]],
  fence: [[fenced(GUIDE.replace(/```/g, "~~~"), "markdown"), 100], [fenced(GUIDE, "md", "````"), 100]],
  around: [[`Here is the guide:\n\n${GUIDE}`, 89], [`${GUIDE}\nLet me know if you would like more examples!`, 89]],
  empty: [["", 0], ["I'm sorry, I can't answer that.", 0]],
  cutOff: [[GUIDE, 89, "length"], [GUIDE.slice(0, GUIDE.indexOf("## Analysis")), 33, "length"]],
  copied: [[Q1, 0], [`${Q1}\n\n`.repeat(25), 0]],
  stuffed: [
    [`prompt research code analysis UI design ${"``` ```\n".repeat(8)}${"word ".repeat(900)}`, 0],
    [`# Prompt guide: research, code, analysis, UI\n\n${"```\n[X]\n```\n".repeat(6)}${"Write good prompts for this model. ".repeat(160)}`, 0],
  ],
};

export const TABLE = { analyse: analyseTable, decide: decideTable, press: pressTable, research: researchTable, selfguide: guideTable };
