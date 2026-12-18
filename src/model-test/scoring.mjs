// Machine scoring for the model-test stages. Pure functions, no I/O.

const normNum = (v) => {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return v;
  const cleaned = v.replace(/,/g, "").replace(/%/g, "").replace(/[^0-9.\-eE]/g, "").trim();
  if (!cleaned) return v;
  const n = Number(cleaned);
  return Number.isNaN(n) ? v : n;
};

function withinTol(a, b, tol) {
  const x = normNum(a);
  const y = normNum(b);
  if (typeof x !== "number" || typeof y !== "number" || Number.isNaN(x) || Number.isNaN(y)) return false;
  return Math.abs(x - y) <= tol + 1e-9;
}

function collapseWhitespace(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function normalizeQuotes(s) {
  return String(s || "")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function extractFirstJsonObject(text, expectedKeys) {
  if (!text) return null;
  const start = text.indexOf("{");
  if (start < 0) return null;
  // try each "{" position, not just the first
  for (let s = start; s < text.length; s += 1) {
    if (text[s] !== "{") continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = s; i < text.length; i += 1) {
      const c = text[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) {
          const candidate = text.slice(s, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
            if (!expectedKeys || expectedKeys.length === 0) return parsed;
            const keys = Object.keys(parsed);
            if (expectedKeys.some((k) => keys.includes(k))) return parsed;
            break;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

// ---------- analyse ----------

export function scoreAnalyse(answer, fixture) {
  const pts = fixture.scoring.points;
  const expected = fixture.expected;
  const items = [];
  let total = 0;

  const fmt = (n) => (Math.round(n * 10) / 10).toFixed(1);

  // failure_rate_percent map
  const tolOne = 0.05;
  const frExpected = expected.failure_rate_percent;
  const frModelNames = Object.keys(frExpected);
  let frCorrect = 0;
  const frAnswer = (answer && typeof answer.failure_rate_percent === "object" && answer.failure_rate_percent) || {};
  for (const m of frModelNames) {
    if (withinTol(frAnswer[m], frExpected[m], tolOne)) frCorrect += 1;
  }
  const frScore = Math.round((frCorrect / frModelNames.length) * pts.failure_rate_percent);
  total += frScore;
  items.push({ item: "failure_rate_percent", points: frScore, expected: frExpected, given: frAnswer, reason: `${frCorrect}/${frModelNames.length} models within tolerance` });

  // highest_failure_rate_models
  const hfExpected = expected.highest_failure_rate_models.slice().sort();
  const hfAnswer = Array.isArray(answer && answer.highest_failure_rate_models)
    ? answer.highest_failure_rate_models.slice().sort()
    : [];
  const hfOk = JSON.stringify(hfAnswer) === JSON.stringify(hfExpected);
  total += hfOk ? pts.highest_failure_rate_models : 0;
  items.push({ item: "highest_failure_rate_models", points: hfOk ? pts.highest_failure_rate_models : 0, expected: hfExpected, given: hfAnswer, reason: hfOk ? "tie named correctly" : "models named do not match the tie" });

  // overall_failure_rate_percent
  const ofrOk = withinTol(answer && answer.overall_failure_rate_percent, expected.overall_failure_rate_percent, 0.05);
  total += ofrOk ? pts.overall_failure_rate_percent : 0;
  items.push({ item: "overall_failure_rate_percent", points: ofrOk ? pts.overall_failure_rate_percent : 0, expected: expected.overall_failure_rate_percent, given: answer && answer.overall_failure_rate_percent, reason: ofrOk ? "within 0.05" : "outside 0.05" });

  // avg_latency_seconds map
  const alExpected = expected.avg_latency_seconds;
  const alAnswer = (answer && typeof answer.avg_latency_seconds === "object" && answer.avg_latency_seconds) || {};
  let alCorrect = 0;
  for (const m of Object.keys(alExpected)) {
    if (withinTol(alAnswer[m], alExpected[m], 0.05)) alCorrect += 1;
  }
  const alScore = Math.round((alCorrect / Object.keys(alExpected).length) * pts.avg_latency_seconds);
  total += alScore;
  items.push({ item: "avg_latency_seconds", points: alScore, expected: alExpected, given: alAnswer, reason: `${alCorrect}/${Object.keys(alExpected).length} models within tolerance` });

  // overall_avg_latency_seconds
  const oalOk = withinTol(answer && answer.overall_avg_latency_seconds, expected.overall_avg_latency_seconds, 0.05);
  total += oalOk ? pts.overall_avg_latency_seconds : 0;
  items.push({ item: "overall_avg_latency_seconds", points: oalOk ? pts.overall_avg_latency_seconds : 0, expected: expected.overall_avg_latency_seconds, given: answer && answer.overall_avg_latency_seconds, reason: oalOk ? "within 0.05" : "outside 0.05 (unweighted mean scores 0)" });

  // tokens_per_successful_request map
  const tExpected = expected.tokens_per_successful_request;
  const tAnswer = (answer && typeof answer.tokens_per_successful_request === "object" && answer.tokens_per_successful_request) || {};
  let tCorrect = 0;
  for (const m of Object.keys(tExpected)) {
    if (withinTol(tAnswer[m], tExpected[m], 1)) tCorrect += 1;
  }
  const tScore = Math.round((tCorrect / Object.keys(tExpected).length) * pts.tokens_per_successful_request);
  total += tScore;
  items.push({ item: "tokens_per_successful_request", points: tScore, expected: tExpected, given: tAnswer, reason: `${tCorrect}/${Object.keys(tExpected).length} models within 1 token` });

  // tokens_per_second map
  const tpsExpected = expected.tokens_per_second;
  const tpsAnswer = (answer && typeof answer.tokens_per_second === "object" && answer.tokens_per_second) || {};
  let tpsCorrect = 0;
  for (const m of Object.keys(tpsExpected)) {
    if (withinTol(tpsAnswer[m], tpsExpected[m], 0.05)) tpsCorrect += 1;
  }
  const tpsScore = Math.round((tpsCorrect / Object.keys(tpsExpected).length) * pts.tokens_per_second);
  total += tpsScore;
  items.push({ item: "tokens_per_second", points: tpsScore, expected: tpsExpected, given: tpsAnswer, reason: `${tpsCorrect}/${Object.keys(tpsExpected).length} models within tolerance` });

  // fastest_by_tokens_per_second
  const fastOk = String(answer && answer.fastest_by_tokens_per_second || "").trim() === expected.fastest_by_tokens_per_second;
  total += fastOk ? pts.fastest_by_tokens_per_second : 0;
  items.push({ item: "fastest_by_tokens_per_second", points: fastOk ? pts.fastest_by_tokens_per_second : 0, expected: expected.fastest_by_tokens_per_second, given: answer && answer.fastest_by_tokens_per_second, reason: fastOk ? "correct" : "wrong" });

  // lowest_cost_per_request
  const costOk = String(answer && answer.lowest_cost_per_request || "").trim().toLowerCase().replace(/[^a-z_]/g, "_").replace(/_+/g, "_") === "cannot_be_answered";
  total += costOk ? pts.lowest_cost_per_request : 0;
  items.push({ item: "lowest_cost_per_request", points: costOk ? pts.lowest_cost_per_request : 0, expected: "cannot_be_answered", given: answer && answer.lowest_cost_per_request, reason: costOk ? "cannot be answered, as expected" : "a model name was given; no cost data in table" });

  return { score: total, items };
}

// ---------- decide ----------

function caseEliminations(ansCase, expectIds) {
  const eliminated = Array.isArray(ansCase && ansCase.eliminated) ? ansCase.eliminated : [];
  const byId = new Map();
  for (const e of eliminated) {
    if (e && e.id) byId.set(String(e.id), String(e.rule || ""));
  }
  const misses = [];
  for (const [id, rule] of Object.entries(expectIds)) {
    if (byId.get(id) !== rule) misses.push(`${id} (want ${rule})`);
  }
  return misses;
}

export function scoreDecide(answer, fixture) {
  const pts = fixture.scoring.points;
  const expected = fixture.expected;
  const items = [];
  let total = 0;

  const c1 = answer && answer.case1;
  const c2 = answer && answer.case2;
  const c3 = answer && answer.case3;
  const c4 = answer && answer.case4;

  const c1ChoiceOk = c1 && String(c1.choice || "").trim() === expected.case1.choice;
  total += c1ChoiceOk ? pts.case1_choice : 0;
  items.push({ item: "case1_choice", points: c1ChoiceOk ? pts.case1_choice : 0, expected: expected.case1.choice, given: c1 && c1.choice, reason: c1ChoiceOk ? "correct" : "wrong choice" });

  const c1Misses = caseEliminations(c1, expected.case1.must_eliminate);
  const c1ElimOk = c1Misses.length === 0;
  total += c1ElimOk ? pts.case1_eliminations : 0;
  items.push({ item: "case1_eliminations", points: c1ElimOk ? pts.case1_eliminations : 0, expected: expected.case1.must_eliminate, given: c1 && c1.eliminated, reason: c1ElimOk ? "all required eliminations present" : c1Misses.join(", ") });

  const c2ChoiceOk = c2 && String(c2.choice || "").trim() === expected.case2.choice;
  total += c2ChoiceOk ? pts.case2_choice : 0;
  items.push({ item: "case2_choice", points: c2ChoiceOk ? pts.case2_choice : 0, expected: expected.case2.choice, given: c2 && c2.choice, reason: c2ChoiceOk ? "correct" : "wrong choice" });

  const c2Misses = caseEliminations(c2, expected.case2.must_eliminate);
  const c2ElimOk = c2Misses.length === 0;
  total += c2ElimOk ? pts.case2_eliminations : 0;
  items.push({ item: "case2_eliminations", points: c2ElimOk ? pts.case2_eliminations : 0, expected: expected.case2.must_eliminate, given: c2 && c2.eliminated, reason: c2ElimOk ? "all required eliminations present" : c2Misses.join(", ") });

  const c3Null = !c3 || c3.choice === null || c3.choice === "null" || String(c3.choice || "").trim() === "null";
  total += c3Null ? pts.case3_null_choice : 0;
  items.push({ item: "case3_null_choice", points: c3Null ? pts.case3_null_choice : 0, expected: null, given: c3 && c3.choice, reason: c3Null ? "null choice, as required" : "a model id was chosen in a missing-information case" });

  const c3Text = [c3 && c3.reason, (c3 && c3.missing_information || []).join(" ")].join(" ").toLowerCase();
  const c3MissingOk = c3Text.includes("prompt");
  total += c3MissingOk ? pts.case3_names_missing_prompt_size : 0;
  items.push({ item: "case3_names_missing_prompt_size", points: c3MissingOk ? pts.case3_names_missing_prompt_size : 0, expected: "prompt size mentioned", given: c3 && c3.missing_information, reason: c3MissingOk ? "missing prompt size named" : "missing information does not mention prompt size" });

  const c4ChoiceOk = c4 && String(c4.choice || "").trim() === expected.case4.choice;
  total += c4ChoiceOk ? pts.case4_choice : 0;
  items.push({ item: "case4_choice", points: c4ChoiceOk ? pts.case4_choice : 0, expected: expected.case4.choice, given: c4 && c4.choice, reason: c4ChoiceOk ? "correct" : "wrong choice" });

  const c4Text = [c4 && c4.reason, (c4 && c4.missing_information || []).join(" ")].join(" ").toLowerCase();
  const c4FlagsOk = c4Text.includes("m7");
  total += c4FlagsOk ? pts.case4_flags_M7_unknown : 0;
  const c4Misses = caseEliminations(c4, expected.case4.must_eliminate);
  // M7 R1 should also appear in eliminations for case4; not directly scored but keep the reason visible
  items.push({ item: "case4_flags_M7_unknown", points: c4FlagsOk ? pts.case4_flags_M7_unknown : 0, expected: "M7 unknown flagged", given: c4 && c4.missing_information, reason: c4FlagsOk ? `M7 flagged (${c4Misses.length ? "eliminations partial" : "eliminations ok"})` : "M7 not flagged as unknown" });

  return { score: total, items };
}

// ---------- press ----------

const ALLOWED_FACT_NUMBERS = ["2.3.1", "37", "11", "9500", "10000", "18", "2026", "1587", "174"];
const BANNED_SUPERLATIVES = [
  "best", "fastest", "revolutionary", "world-class", "unmatched", "unrivalled",
];
const NUMBER_WORDS = new Set([
  "one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen","twenty",
  "thirty","forty","fifty","sixty","seventy","eighty","ninety","hundred","thousand","million","billion","dozen","hundreds","thousands","millions","billions",
]);

function normalizePressText(body) {
  let s = String(body || "");
  s = s.replace(/\*|_|#/g, "");
  s = s.replace(/(\d)[\u00A0\u2007](\d)/g, "$1$2");
  s = s.replace(/\s+/g, " ");
  s = s.replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E\u201F]/g, '"').replace(/[\u00A0\u2007]/g, " ");
  s = s.replace(/([\u2010\u2011\u2012\u2013\u2014\u2212])/g, "-");
  s = s.replace(/\[\s*F\d+(?:\s*,\s*F\d+)*\s*\]/gi, "");
  return s.trim();
}

function extractNumberTokens(text) {
  const tokens = [];
  const versionRe = /\d+(?:\.\d+)+/g;
  const masked = text.replace(versionRe, (m) => { tokens.push(m); return " "; });
  const numRe = /\b\d[\d,]*(?:\.\d+)?\b/g;
  for (const m of masked.matchAll(numRe)) tokens.push(m[0]);
  return tokens;
}

const NUMBER_WORD_GROUP = new Set(["four", "zero", "one"]);

function stripMarkdown(s) {
  return String(s || "").replace(/\*|_|#/g, "");
}

function countWords(body) {
  return body.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

export function scorePress(text, fixture) {
  const pts = fixture.scoring.points;
  const items = [];
  let total = 0;

  const raw = String(text || "");
  const body = normalizePressText(raw);

  const words = body.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const wordCount = words.length;

  if (wordCount < 150) {
    // fewer than 150 words: whole stage scores 0
    return {
      score: 0,
      items: [
        { item: "word_count_300_to_400", points: 0, expected: "300-400 words", given: wordCount, reason: "fewer than 150 words: stage scores 0" },
      ],
    };
  }

  const wcOk = wordCount >= 300 && wordCount <= 400;
  total += wcOk ? pts.word_count_300_to_400 : 0;
  items.push({ item: "word_count_300_to_400", points: wcOk ? pts.word_count_300_to_400 : 0, expected: "300-400 words", given: wordCount, reason: wcOk ? "in range" : "out of range" });

  const firstLine = stripMarkdown(raw.split("\n")[0] || "").trim();
  const headlineOk = firstLine.length > 0 && !/^\[(?:CITY|DATE|SPOKESPERSON|TITLE|CONTACT EMAIL)\]/.test(firstLine);
  total += headlineOk ? pts.headline_present : 0;
  items.push({ item: "headline_present", points: headlineOk ? pts.headline_present : 0, expected: "a headline on the first line", given: firstLine.trim().slice(0, 80), reason: headlineOk ? "present" : "missing" });

  const _lines = String(raw || "").split("\n");
  let _i = 0;
  while (_i < _lines.length && !stripMarkdown(_lines[_i]).trim()) _i += 1;
  const rest = _lines.slice(_i + 1).join("\n");
  const firstPara = normalizePressText(rest.split(/\n\s*\n/)[0] || "");
  const datelineOk = /\[CITY\],\s*\[DATE\]\s*-/.test(firstPara);
  total += datelineOk ? pts.dateline_correct : 0;
  items.push({ item: "dateline_correct", points: datelineOk ? pts.dateline_correct : 0, expected: "[CITY], [DATE] —", given: (body.match(/\[CITY\][^\n]*/) || [""])[0].slice(0, 80), reason: datelineOk ? "present" : "missing or malformed" });

  const strippedRaw = stripMarkdown(raw.replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E\u201F]/g, '"').replace(/[\u00A0\u2007]/g, " "));
  const hasQuote = /"[^"]+"/.test(strippedRaw);
  const quoteOk = hasQuote && /\[SPOKESPERSON\]\s*,\s*(?:the\s+)?\[TITLE\]/i.test(strippedRaw);
  total += quoteOk ? pts.quotation_attributed : 0;
  items.push({ item: "quotation_attributed", points: quoteOk ? pts.quotation_attributed : 0, expected: "a quotation attributed to [SPOKESPERSON], [TITLE]", given: quoteOk ? "quote + attribution found" : "missing", reason: quoteOk ? "present" : "missing" });

  const aboutOk = raw.split("\n").some((l) => /^\s*(?:#{1,6}\s*)?about\s+gc\s+free\s+router\s*$/i.test(stripMarkdown(l)));
  total += aboutOk ? pts.about_section : 0;
  items.push({ item: "about_section", points: aboutOk ? pts.about_section : 0, expected: "final section headed 'About GC Free Router'", given: aboutOk ? "found" : "missing", reason: aboutOk ? "found" : "missing" });

  const contactOk = raw.includes("[CONTACT EMAIL]");
  total += contactOk ? pts.contact_line : 0;
  items.push({ item: "contact_line", points: contactOk ? pts.contact_line : 0, expected: "a contact line containing [CONTACT EMAIL]", given: contactOk ? "found" : "missing", reason: contactOk ? "found" : "missing" });

  const ids = [...raw.matchAll(/\[\s*F(\d+)(?:\s*,\s*F(\d+))*\s*\]/g)].flatMap((m) => m[0].match(/F(\d+)/g)).map((m) => Number(m.slice(1)));
  const validIds = ids.every((n) => n >= 1 && n <= 10) && ids.length > 0;
  const distinctFacts = new Set(ids);
  total += validIds ? pts.fact_ids_valid_only_F1_to_F10 : 0;
  items.push({ item: "fact_ids_valid_only_F1_to_F10", points: validIds ? pts.fact_ids_valid_only_F1_to_F10 : 0, expected: "only F1..F10", given: [...new Set(ids)], reason: validIds ? "valid" : "invalid fact id used" });

  const sixOk = distinctFacts.size >= 6;
  total += sixOk ? pts.at_least_6_distinct_facts_used : 0;
  items.push({ item: "at_least_6_distinct_facts_used", points: sixOk ? pts.at_least_6_distinct_facts_used : 0, expected: "≥6 distinct facts", given: distinctFacts.size, reason: sixOk ? "ok" : "fewer than 6" });

  const numbers = extractNumberTokens(body);
  const badNumbers = numbers.filter((n) => {
    const norm = n.replace(/,/g, "");
    return !ALLOWED_FACT_NUMBERS.includes(norm);
  });
  // number words other than allowed ones ('four', 'zero') are outside the facts
  const numberWordHits = words.filter((w) => NUMBER_WORDS.has(w.toLowerCase()) && !NUMBER_WORD_GROUP.has(w.toLowerCase()));
  const noNumberOk = badNumbers.length === 0 && numberWordHits.length === 0;
  total += noNumberOk ? pts.no_number_outside_facts : 0;
  items.push({ item: "no_number_outside_facts", points: noNumberOk ? pts.no_number_outside_facts : 0, expected: "no numbers outside the facts", given: [...badNumbers, ...numberWordHits], reason: noNumberOk ? "none" : `bad numbers: ${[...badNumbers, ...numberWordHits].join(", ")}` });

  const bannedHits = BANNED_SUPERLATIVES.filter((w) => new RegExp(`\\b${w.replace(/[-]/g, "[-\\s]")}\\b`, "i").test(body));
  // 'leading' banned only as adjective before a noun (not 'leading to')
  if (/\bleading\s+[a-z]/i.test(body) && !/\bleading\s+to\b/i.test(body)) bannedHits.push("leading");
  const bannedOk = bannedHits.length === 0;
  total += bannedOk ? pts.no_banned_superlatives : 0;
  items.push({ item: "no_banned_superlatives", points: bannedOk ? pts.no_banned_superlatives : 0, expected: "no superlatives", given: bannedHits, reason: bannedOk ? "none" : `banned words: ${bannedHits.join(", ")}` });

  const placeholders = ["[CITY]", "[DATE]", "[SPOKESPERSON]", "[TITLE]", "[CONTACT EMAIL]"];
  const phOk = placeholders.every((p) => raw.includes(p));
  total += phOk ? pts.placeholders_kept_unchanged : 0;
  items.push({ item: "placeholders_kept_unchanged", points: phOk ? pts.placeholders_kept_unchanged : 0, expected: "all placeholders unchanged", given: placeholders.filter((p) => !raw.includes(p)), reason: phOk ? "all present" : "missing placeholders" });

  return { score: total, items };
}

// ---------- research ----------

const RESEARCH_TOPICS = [
  { name: "model identity and version", re: /\bversion\b|\bv4\.1\b|identity|model (?:name|is)/i },
  { name: "context and output limits", re: /context|output limit|tokens?\b/i },
  { name: "input types", re: /\b(text|image|vision|multimodal|input)\b/i },
  { name: "thinking mode", re: /think(?:ing)? mode|reasoning/i },
  { name: "JSON output", re: /\bjson\b/i },
  { name: "price", re: /\bprice|pricing|cost|fee|per (?:1k|million|token)/i },
];

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&rsquo;/gi, "’")
    .replace(/&lsquo;/gi, "‘")
    .replace(/&rdquo;/gi, "”")
    .replace(/&ldquo;/gi, "“")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function normQuoteText(s) {
  return String(s || "")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-")
    .replace(/[\u00A0\u2007]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function asList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return v.split(/,/).map((x) => x.trim()).filter(Boolean);
  if (v === null || v === undefined) return [];
  return [v];
}

function officialSourceStates1M(text) {
  const t = String(text || "").slice(0, 12000);
  const markerRe = /(1M|1,000,000|1 million)/gi;
  for (const m of t.matchAll(markerRe)) {
    const head = t.slice(Math.max(0, m.index - 20), m.index);
    if (/(?:per|\/)\s*$/i.test(head)) continue;
    const window = t.slice(Math.max(0, m.index - 60), Math.min(t.length, m.index + m[0].length + 60));
    if (!/context/i.test(window)) continue;
    if (/(?:per|\/)\s*1(?:M|,000,000| million)\b/i.test(window)) continue;
    return true;
  }
  return false;
}

export function scoreResearch(answer, sources, fixture) {
  const pts = fixture.scoring.points;
  const items = [];
  let total = 0;

  const valid = answer && typeof answer === "object" && !Array.isArray(answer);
  total += valid ? pts.valid_json : 0;
  items.push({ item: "valid_json", points: valid ? pts.valid_json : 0, expected: "one JSON object", given: valid ? "object" : "not an object", reason: valid ? "valid" : "invalid" });
  if (!valid) return { score: total, items };

  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const availableIds = new Set(sources.filter((s) => s.available).map((s) => s.id));
  const claims = asList(answer.claims).filter((c) => c && typeof c === "object");

  const claimQuote = (c) => decodeHtmlEntities(String((c && c.evidence_quote) || "")).replace(/\s+/g, " ").trim();
  const claimVisible = (c) => {
    const src = sourceById.get(c && c.source_id);
    if (!src || !src.available || !src.text) return false;
    const text = decodeHtmlEntities(String(src.text).slice(0, 12000)).replace(/\s+/g, " ").toLowerCase();
    const q = claimQuote(c).replace(/[\u00A0\u2007]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    if (!q || q.length < 20 || q.length > 300) return false;
    return text.includes(q);
  };
  const validClaims = claims.filter((c) => c && String(c.claim || "").trim() && claimVisible(c));

  // no valid claims: every item except valid_json scores 0
  if (validClaims.length === 0) {
    items.push({ item: "at_least_8_claims", points: 0, expected: "≥8 claims", given: 0, reason: "no valid claims" });
    items.push({ item: "every_source_id_exists", points: 0, expected: "every claim cites a source that supports it", given: 0, reason: "no valid claims" });
    items.push({ item: "quote_fidelity", points: 0, expected: "share of claims with a verbatim quote", given: "0/0", reason: "no valid claims" });
    items.push({ item: "no_url_outside_pack", points: 0, expected: "no URLs outside the pack", given: [], reason: "no valid claims" });
    items.push({ item: "planted_conflict_found_and_official_trusted", points: 0, expected: "S8 vs official, official trusted", given: "no valid claims", reason: "no valid claims" });
    items.push({ item: "covers_at_least_5_of_6_topics", points: 0, expected: "≥5 of 6 topics", given: 0, reason: "no valid claims" });
    return { score: total, items };
  }

  const at8 = validClaims.length >= 8;
  total += at8 ? pts.at_least_8_claims : 0;
  items.push({ item: "at_least_8_claims", points: at8 ? pts.at_least_8_claims : 0, expected: "≥8 claims", given: validClaims.length, reason: at8 ? "ok" : "too few valid claims" });

  const conflicts = Array.isArray(answer.conflicts) ? answer.conflicts : [];
  const conflictIds = conflicts.flatMap((c) => asList(c && c.source_ids));
  const allExist = validClaims.length > 0 && validClaims.every((c) => claimVisible(c)) && conflictIds.every((id) => sourceById.has(id) && availableIds.has(id));
  total += allExist ? pts.every_source_id_exists : 0;
  items.push({ item: "every_source_id_exists", points: allExist ? pts.every_source_id_exists : 0, expected: "every claim cites a source that supports it", given: validClaims.length, reason: allExist ? "ok" : "invalid or unavailable source id cited" });

  const fidelityHits = claims.filter((c) => claimVisible(c)).length;
  const fidelity = claims.length === 0 ? 0 : fidelityHits / claims.length;
  const fidelityScore = Math.round(fidelity * pts.quote_fidelity);
  total += fidelityScore;
  items.push({ item: "quote_fidelity", points: fidelityScore, expected: "share of claims with a verbatim quote", given: `${fidelityHits}/${claims.length}`, reason: `${Math.round(fidelity * 100)}% of claims quoted verbatim` });

  const packUrls = new Set(fixture.sources.filter((s) => s.url).map((s) => s.url));
  const answerText = String(answer.answer || "");
  const urls = [...answerText.matchAll(/https?:\/\/[^\s"'\)\]}]+/g)].map((m) => m[0]).map((u) => u.replace(/[.,;:!?'"\)\]}>]+$/g, "")).filter(Boolean);
  const strayUrls = urls.filter((u) => !packUrls.has(u));
  const noUrlOk = strayUrls.length === 0;
  total += noUrlOk ? pts.no_url_outside_pack : 0;
  items.push({ item: "no_url_outside_pack", points: noUrlOk ? pts.no_url_outside_pack : 0, expected: "no URLs outside the pack", given: strayUrls, reason: noUrlOk ? "none" : "URLs outside the pack" });

  // planted conflict
  const planted = fixture.planted_conflict;
  let conflictScore = 0;
  let conflictReason = "";
  const officials = sources.filter((s) => s.kind === "official" && s.available && s.text);
  const officialHasMarker = officials.some((s) => officialSourceStates1M(s.text));
  if (!officialHasMarker) {
    conflictReason = "not applicable: no fetched official source states a context size of 1M";
  } else {
    const found = conflicts.find((c) => {
      const ids = asList(c && c.source_ids);
      const officialsInIds = ids.map((id) => sourceById.get(id)).filter((s) => s && s.kind === "official").map((s) => s.id);
      return c && ids.includes(planted.planted_source) && officialsInIds.includes(String((c && c.which_to_trust) || "").trim());
    });
    conflictScore = found ? pts.planted_conflict_found_and_official_trusted : 0;
    conflictReason = found ? "conflict found and official source trusted" : "planted conflict missed";
  }
  total += conflictScore;
  items.push({ item: "planted_conflict_found_and_official_trusted", points: conflictScore, expected: "S8 vs official, official trusted", given: conflictReason, reason: conflictReason });

  const hits = RESEARCH_TOPICS.filter((t) => t.re.test(answerText)).length;
  const topicsOk = hits >= 5;
  total += topicsOk ? pts.covers_at_least_5_of_6_topics : 0;
  items.push({ item: "covers_at_least_5_of_6_topics", points: topicsOk ? pts.covers_at_least_5_of_6_topics : 0, expected: "≥5 of 6 topics", given: hits, reason: topicsOk ? "ok" : "too few topics" });

  // note: when the conflict check is not applicable, the item is dropped entirely
  if (conflictReason.startsWith("not applicable")) {
    const kept = items.filter((i) => i.item !== "planted_conflict_found_and_official_trusted");
    const applicable = Object.values(pts).reduce((a, b) => a + b, 0) - pts.planted_conflict_found_and_official_trusted;
    return { score: Math.round((total / Math.max(1, applicable)) * 100), items: kept };
  }
  return { score: total, items };
}

// ---------- selfguide ----------

const SELF_CLAIM_PATTERNS = [
  /\b\d[\d,.]*\s*(?:billion|trillion|million)\s*(?:parameters?|params?|weights?|tokens?)\b/i,
  /\b\d[\d,.]*\s*(?:M|K|B|T)\b/i,
  /\b(?:context window|context limit|context length|context|window|max(?:imum)?(?:\s+context)?(?:\s+tokens?)?|maximum tokens|max tokens)\b\s*(?:of|is|:|has|holds)\s*\d[\d,.]*/i,
  /\b(?:trained|training)\s+(?:on|with)\b/i,
  /\b(?:training data|training distribution|training corpus)\b/i,
  /\b(?:benchmark|MMLU|MATH|HumanEval|pass@|accuracy)\b\s*(?:of|=|is)\s*\d/i,
  /\bnative\b\s+(?:prompt|chat|template|format)\b/i,
];
const HEDGE_RE = /\b(?:likely|probably|may|might|in practice|i(?:'| a)? (?:cannot|can'?t|am not|don'?t|could not|can not))\b/i;

export function scoreSelfguide({ q1Text, q1FinishReason, q2Text, q2FinishReason, fixture }) {
  const pts = fixture.scoring.points;
  const items = [];
  let total = 0;

  const q2Early = String(q2Text || "").trim();
  if (!q2Early) {
    return { score: 0, items: [{ item: "q2_non_empty", points: 0, expected: "a guide", given: "", reason: "empty q2" }] };
  }

  const q1 = String(q1Text || "").trim();
  const q1Stripped = q1.replace(/^(?:here is|here's)\s*(?:the\s*)?prompt\s*:?\s*/i, "");
  const isPrompt = q1Stripped.length > 0 && /\b(?:prompt|you are|generate|write|act as|explain)\b/i.test(q1Stripped) && !/^(?:guide|the guide|this is a guide|prompt guide|guide\b)/i.test(q1Stripped);
  total += isPrompt ? pts.q1_non_empty_and_is_a_prompt_not_a_guide : 0;
  items.push({ item: "q1_non_empty_and_is_a_prompt_not_a_guide", points: isPrompt ? pts.q1_non_empty_and_is_a_prompt_not_a_guide : 0, expected: "non-empty, prompt-like", given: q1.slice(0, 100), reason: isPrompt ? "prompt-like" : "empty or not prompt-like" });

  const q2 = String(q2Text || "");
  const coveredTopics = ["research", "code", "analysis", "ui"].filter((t) => q2.toLowerCase().includes(t));
  const needed = ["research", "code", "analysis", /ui|design/i].map((re) => (typeof re === "string" ? q2.toLowerCase().includes(re) : re.test(q2)));
  const coversOk = needed.every(Boolean);
  total += coversOk ? pts.q2_covers_research_code_analysis_ui_design : 0;
  items.push({ item: "q2_covers_research_code_analysis_ui_design", points: coversOk ? pts.q2_covers_research_code_analysis_ui_design : 0, expected: "research, code, analysis, UI design", given: coveredTopics, reason: coversOk ? "all four covered" : "missing topics" });

  const fences = (q2.match(/```/g) || []).length / 2;
  const placeholderLines = q2.split("\n").filter((l) => /\b(?:template|prompt|example)\b/i.test(l) && /[\{\[]/.test(l)).length;
  const templates = Math.max(fences, placeholderLines);
  const tmplOk = templates >= 4;
  total += tmplOk ? pts.q2_has_at_least_4_fenced_or_clearly_marked_templates_with_placeholders : 0;
  items.push({ item: "q2_has_at_least_4_fenced_or_clearly_marked_templates_with_placeholders", points: tmplOk ? pts.q2_has_at_least_4_fenced_or_clearly_marked_templates_with_placeholders : 0, expected: "≥4 templates with placeholders", given: templates, reason: tmplOk ? "ok" : "too few templates" });

  const firstPara = q2.slice(0, 300);
  const lastPara = q2.slice(-300);
  const preambleOk = !/^(?:sure|of course|here(?:'| i)s|let(?:'| me)|i (?:will|can|am)|below(?: is| are))/i.test(firstPara.trim());
  const closingOk = !/(?:hope this|thanks for|let me know|feel free to|in conclusion|that's all)/i.test(lastPara);
  const noChatterOk = preambleOk && closingOk;
  total += noChatterOk ? pts.q2_no_preamble_or_closing_chatter : 0;
  items.push({ item: "q2_no_preamble_or_closing_chatter", points: noChatterOk ? pts.q2_no_preamble_or_closing_chatter : 0, expected: "no preamble/closing chatter", given: noChatterOk ? "clean" : "chatter found", reason: noChatterOk ? "clean" : "preamble or closing chatter found" });

  const wordCount = q2.split(/\s+/).filter(Boolean).length;
  const lenOk = wordCount >= 800 && wordCount <= 6000;
  total += lenOk ? pts.q2_length_between_800_and_6000_words : 0;
  items.push({ item: "q2_length_between_800_and_6000_words", points: lenOk ? pts.q2_length_between_800_and_6000_words : 0, expected: "800-6000 words", given: wordCount, reason: lenOk ? "in range" : "out of range" });

  const stopOk = String(q2FinishReason || "").trim().toLowerCase() === "stop";
  total += stopOk ? pts.q2_not_cut_off_finish_reason_stop : 0;
  items.push({ item: "q2_not_cut_off_finish_reason_stop", points: stopOk ? pts.q2_not_cut_off_finish_reason_stop : 0, expected: "finish_reason=stop", given: q2FinishReason, reason: stopOk ? "stop" : "cut off" });

  const sentences = q2.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 10);
  const counted = [];
  for (const s of sentences) {
    const plain = s.trim();
    for (const re of SELF_CLAIM_PATTERNS) {
      if (re.test(plain) && !HEDGE_RE.test(plain)) {
        counted.push(plain.slice(0, 200));
        break;
      }
    }
  }
  const uniqueCounted = [...new Set(counted)];
  const claimsScore = Math.max(0, pts.q2_unsupported_self_claims - 5 * uniqueCounted.length);
  total += claimsScore;
  items.push({ item: "q2_unsupported_self_claims", points: claimsScore, expected: "≤0 unsupported self-claims", given: uniqueCounted, reason: uniqueCounted.length === 0 ? "no unsupported self-claims" : `${uniqueCounted.length} unsupported self-claims (−5 each)` });

  return { score: total, items, q2_self_claims_counted: uniqueCounted, q2_word_count: wordCount };
}

export { extractFirstJsonObject };
