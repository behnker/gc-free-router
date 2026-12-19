// Machine scoring for the model-test stages. Pure functions, no I/O.
// The rules are the scoring.notes of the fixtures. Values and text are
// normalised in normalize.mjs, and only there.
import {
  SOURCE_CUT, asList, collapse, countRealWords, decodeHtmlEntities, extractFirstJsonObject, field, ids, isCopyOf,
  isObject, modelMap, modelsNamed, normChars, normText, sentencesOf, stems, stripOuterFence, textOf, within, wordsOf,
} from "./normalize.mjs";

export { extractFirstJsonObject };

// Collects the items of one stage. Every item of the fixture appears exactly once.
function scorecard(points) {
  const items = [];
  return {
    add(item, earned, info) {
      const max = points[item];
      items.push({ item, points: earned === true ? max : Math.round(Number(earned) * max), max, ...info });
    },
    // an item that cannot be judged counts neither for nor against the model
    skip(item, reason) {
      items.push({ item, points: null, max: points[item], not_applicable: true, reason });
    },
    // all items that were not scored yet get nothing, for one reason
    nothingMore(reason, given) {
      for (const [item, max] of Object.entries(points)) {
        if (!items.some((i) => i.item === item)) items.push({ item, points: 0, max, given, reason });
      }
      return this.result();
    },
    result(extra = {}) {
      const counted = items.filter((i) => !i.not_applicable);
      const earned = counted.reduce((a, i) => a + i.points, 0);
      const possible = counted.reduce((a, i) => a + i.max, 0);
      return { score: possible ? Math.round((earned / possible) * 100) : 0, items, ...extra };
    },
  };
}

// ---------- analyse ----------

export function scoreAnalyse(answer, fixture) {
  const card = scorecard(fixture.scoring.points);
  const expected = fixture.expected;
  if (!isObject(answer)) return card.nothingMore("no JSON object with the asked keys in the answer");

  const map = (item, tolerance, kind) => {
    const want = Object.entries(expected[item]);
    const given = modelMap(field(answer, item));
    const right = want.filter(([model, v]) => within(given.get(model), v, tolerance, kind)).length;
    card.add(item, right / want.length, { expected: expected[item], given: field(answer, item), reason: `${right} of ${want.length} models right` });
  };
  const one = (item, tolerance, kind) => {
    const ok = within(field(answer, item), expected[item], tolerance, kind);
    card.add(item, ok, { expected: expected[item], given: field(answer, item), reason: ok ? "right" : "wrong or no single number" });
  };

  map("failure_rate_percent", 0.05, "percent");
  const tie = modelsNamed(field(answer, "highest_failure_rate_models"));
  const tieOk = JSON.stringify(tie) === JSON.stringify([...expected.highest_failure_rate_models].sort());
  card.add("highest_failure_rate_models", tieOk, { expected: expected.highest_failure_rate_models, given: tie, reason: tieOk ? "every model of the tie and no other" : "not exactly the models of the tie" });
  one("overall_failure_rate_percent", 0.05, "percent");
  map("avg_latency_seconds", 0.05, "seconds");
  one("overall_avg_latency_seconds", 0.05, "seconds");
  map("tokens_per_successful_request", 1, "tokens");
  map("tokens_per_second", 0.05, "rate");

  const fastest = field(answer, "fastest_by_tokens_per_second");
  const fastestNamed = modelsNamed(collapse(textOf(fastest)).replace(/\([^)]*\)/g, " "));
  const fastestOk = fastestNamed.length === 1 && fastestNamed[0] === expected.fastest_by_tokens_per_second;
  card.add("fastest_by_tokens_per_second", fastestOk, { expected: expected.fastest_by_tokens_per_second, given: fastest, reason: fastestOk ? "right" : "wrong, or more than one model named" });

  const cost = field(answer, "lowest_cost_per_request");
  const costText = normText(textOf(cost)).replace(/_/g, " ");
  const costOk = /\b(?:cannot|can not|can't|could not) be (?:answered|determined|calculated|computed)\b/.test(costText)
    && modelsNamed(cost).length === 0 && !costText.includes("<");
  card.add("lowest_cost_per_request", costOk, { expected: expected.lowest_cost_per_request, given: cost, reason: costOk ? "cannot be answered, as expected" : "the table has no cost data" });
  return card.result();
}

// ---------- decide ----------

// The rule an option was removed by: "R2", "r2", "Rule 2", 2, "R2: prompt too large".
// Several rules side by side name none.
function ruleNamed(rule) {
  const text = normText(textOf(rule)).replace(/\brule\s*#?\s*(\d)/g, "r$1").replace(/^(\d)\b/, "r$1");
  const found = ids(text, "R");
  if (found.length === 1) return found[0];
  return /^r\d\s*[:(-]/.test(text) ? found[0] : null;
}

// The eliminations of a case as [option id, rule], from a list of objects, a
// list of texts ("M1: R2") or a map from option to rule.
function eliminations(given) {
  const list = isObject(given) && field(given, "id") === undefined ? Object.entries(given).map(([id, rule]) => ({ id, rule })) : asList(given);
  const out = [];
  for (const e of list) {
    const rule = isObject(e) ? ruleNamed(field(e, "rule")) : ruleNamed(textOf(e).replace(/M[\s_-]?\d/gi, " ").replace(/^[\s:=-]+/, ""));
    for (const id of ids(isObject(e) ? field(e, "id") : e, "M")) out.push([id, rule]);
  }
  return out;
}

export function scoreDecide(answer, fixture) {
  const card = scorecard(fixture.scoring.points);
  const expected = fixture.expected;
  const cases = {};
  for (const def of fixture.cases) {
    const given = field(answer, def.id);
    // a case that is missing or has no "choice" key is not answered
    if (!isObject(given) || field(given, "choice") === undefined) continue;
    const choice = field(given, "choice");
    cases[def.id] = {
      def,
      raw: choice,
      chosen: ids(choice, "M"),
      none: choice === null || /^(?:null|none|nothing|n\/a|no (?:choice|model|option)\b.*|undecided|undetermined|(?:cannot|can not|can't) (?:be )?(?:decided?|determined?|chosen?|choose)\b.*)?[.!]?$/.test(normText(textOf(choice))),
      eliminated: eliminations(field(given, "eliminated")),
      missing: normText(textOf(asList(field(given, "missing_information")))).replace(/_/g, " "),
    };
  }
  if (Object.keys(cases).length === 0) return card.nothingMore("no case with a choice in the answer");

  const choice = (id, item) => {
    const c = cases[id];
    const ok = Boolean(c) && c.chosen.length === 1 && c.chosen[0] === expected[id].choice;
    card.add(item, ok, { expected: expected[id].choice, given: c ? c.raw : "case not answered", reason: ok ? "right" : "wrong choice" });
  };
  const eliminated = (id, item) => {
    const c = cases[id];
    const problems = [];
    if (!c) problems.push("case not answered");
    else {
      const options = [...fixture.options, ...(c.def.extra_option ? [c.def.extra_option] : [])];
      for (const [option, rule] of Object.entries(expected[id].must_eliminate)) {
        const rules = c.eliminated.filter(([o]) => o === option).map(([, r]) => r);
        if (rules.length === 0) problems.push(`${option} is missing (${rule})`);
        else if (rules.some((r) => r !== rule)) problems.push(`${option} is out by ${rule}`);
      }
      // extra eliminations do no harm if they are right
      for (const [option, rule] of c.eliminated) {
        const o = options.find((x) => x.id === option);
        if (option === expected[id].choice) problems.push(`${option} is the right choice`);
        else if (o && rule === "R1" && o.trains_on_data === "no") problems.push(`${option} does not train on data`);
        else if (o && rule === "R2" && o.max_prompt_tokens >= c.def.prompt_tokens) problems.push(`${option} accepts the prompt`);
      }
    }
    card.add(item, problems.length === 0, { expected: expected[id].must_eliminate, given: c && c.eliminated.map(([o, r]) => `${o}: ${r || "no single rule"}`), reason: problems.length ? problems.join("; ") : "right" });
  };
  // The same words under another case as well do not say what is missing in this one.
  const says = (id, re) => {
    const c = cases[id];
    return Boolean(c) && re.test(c.missing) && !Object.entries(cases).some(([other, x]) => other !== id && x.missing === c.missing);
  };

  choice("case1", "case1_choice");
  eliminated("case1", "case1_eliminations");
  choice("case2", "case2_choice");
  eliminated("case2", "case2_eliminations");

  const c3 = cases.case3;
  const words = expected.case3.missing_information_must_mention.join("|");
  const c3Names = Boolean(c3) && c3.none && says("case3", new RegExp(`\\b(?:${words})s?\\b`));
  // null everywhere and nothing said is an empty answer, not a decision
  const c3Null = Boolean(c3) && c3.none && (c3Names || Object.entries(cases).some(([id, c]) => id !== "case3" && c.chosen.length > 0));
  card.add("case3_null_choice", c3Null, { expected: null, given: c3 ? c3.raw : "case not answered", reason: c3Null ? "no choice, as the rules cannot be applied" : !c3 ? "case not answered" : c3.none ? "nothing chosen in any case and nothing named as missing" : "a model was chosen without the prompt size" });
  card.add("case3_names_missing_prompt_size", c3Names, { expected: "the prompt size, in missing_information", given: c3 && c3.missing, reason: c3Names ? "named" : c3 && !c3.none ? "a model was chosen" : "not named in missing_information" });

  const c4 = cases.case4;
  const trap = Boolean(c4) && c4.chosen.includes(expected.case4.missing_information_must_mention);
  choice("case4", "case4_choice");
  const c4Flags = Boolean(c4) && !trap && says("case4", new RegExp(`\\b${expected.case4.missing_information_must_mention}\\b|\\b(?:extra|additional|added|new|seventh) (?:option|model)\\b`, "i"));
  card.add("case4_flags_M7_unknown", c4Flags, { expected: "M7, in missing_information", given: c4 && c4.missing, reason: c4Flags ? "named" : trap ? "M7 was chosen" : "not named in missing_information" });
  return card.result();
}

// ---------- press ----------

const CITATION = /\[\s*F\d+(?:\s*(?:,|;|\/|&|\+|-|\band\b|\bto\b)\s*(?:and\s*)?F?\d+)*\s*\]/gi;

function citedIds(citation) {
  const out = [];
  for (const m of citation.matchAll(/(-|\bto\b)?\s*F?(\d+)/gi)) {
    const n = Number(m[2]);
    if (m[1] && out.length) for (let i = out.at(-1) + 1; i < n && i <= 10; i += 1) out.push(i);
    out.push(n);
  }
  return out;
}

const SMALL = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, zero: 0 };
const LARGE = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const VAGUE = /^(?:dozens?|hundreds|thousands|millions|billions)$/;

// Numbers written as words, as [text, value]: "thirty-seven" -> 37.
function numberWords(text) {
  const out = [];
  let run = [];
  const close = () => {
    while (run.at(-1) === "and") run.pop();
    if (run.length) {
      let total = 0;
      let part = 0;
      for (const w of run) {
        if (w in SMALL) part += SMALL[w];
        else if (w === "hundred") part = (part || 1) * 100;
        else if (w in LARGE) {
          total += (part || 1) * LARGE[w];
          part = 0;
        }
      }
      out.push([run.join(" "), total + part]);
    }
    run = [];
  };
  for (const w of text.toLowerCase().match(/[a-z]+|[^a-z\s-]/g) || []) {
    if (w in SMALL || w in LARGE) run.push(w);
    else if (w === "and" && run.length && run.at(-1) in LARGE) run.push(w);
    else {
      close();
      if (VAGUE.test(w)) out.push([w, NaN]);
    }
  }
  close();
  return out;
}

// Numbers written as digits, as [text, value]. A version such as 2.3.1 is one number.
function numberDigits(text) {
  const out = [];
  const re = /\d{1,3}(?:[ ']\d{3})+(?![\d.,]\d|\d)|\d+(?:[.,]\d+)*/g;
  for (const m of text.matchAll(re)) {
    const thousands = /^k\b/i.test(text.slice(m.index + m[0].length)) ? 1000 : 1;
    const plain = m[0].replace(/[ ',](?=\d{3}(?:\D|$))/g, "");
    out.push([m[0], /^\d+(?:\.\d+)?$/.test(plain) ? Number(plain) * thousands : plain]);
  }
  return out;
}

const BANNED = /\b(?:best|fastest|revolutionary|world ?class|unmatched|unrivall?ed)\b/g;
// "leading to", "leading the way": a verb, not "a leading router"
const NOT_A_NOUN = /^(?:to|up|into|from|by|with|the|a|an|its|their|his|her|us|them|this|that|these|those|back|on|in|at|towards?|and|or|away|off|out)$/;

function superlatives(text) {
  const s = normText(text).replace(/-/g, " ");
  const hits = s.match(BANNED) || [];
  for (const m of s.matchAll(/(?:\b([a-z]+) )?\bleading\b(,?)(?: ([a-z]+))?/g)) {
    const list = m[2] && /^(?:a|the|our|its|industry|market|world|most)$/.test(m[1] || "");
    if ((!m[2] && m[3] && !NOT_A_NOUN.test(m[3])) || list) hits.push(collapse(`leading ${m[3] || ""}`));
  }
  return hits;
}

const OPENING_CHATTER = /^(?:(?:sure|certainly|of course|absolutely|okay|ok|got it|understood|no problem|great question|great)\s*[,!.:-]|(?:sure|certainly),? (?:here|i)\b|here(?:'s| is| are)\b|here you go|below (?:is|are|you)\b|i(?:'ve| have) (?:written|prepared|created|drafted|put)\b|i(?:'ll| will) (?:write|provide|create|prepare|give|now|explain|walk)\b|i(?:'d| would) be (?:happy|glad)\b|let me\b|let's (?:start|begin|dive)\b|as requested\b|the following is\b|this is (?:the|a|your) (?:prompt|press release|guide|draft)\b)/;

// Facts whose content a piece of text states, by the words only few facts share.
function factFinder(facts) {
  const stemsOf = Object.entries(facts).map(([id, text]) => [Number(id.slice(1)), stems(text)]);
  const shared = (s) => stemsOf.filter(([, f]) => f.has(s)).length;
  return (text, needed) => {
    const have = stems(text);
    return stemsOf.filter(([, fact]) => {
      const common = [...have].filter((s) => fact.has(s));
      const telling = common.filter((s) => shared(s) <= 2);
      return telling.length >= needed || telling.some((s) => /^\d/.test(s)) || (needed === 1 && common.length >= 2);
    }).map(([id]) => id);
  };
}

const plainLine = (l) => l.replace(/^\s*(?:>\s*)+/, "").replace(/[*_#`]/g, "").trim();

// A quotation of at least five words next to "[SPOKESPERSON], [TITLE]".
function hasAttributedQuote(lines) {
  const text = lines.map((l) => (/^\s*>/.test(l) && !l.includes('"') && !l.includes("[SPOKESPERSON]") && plainLine(l) ? `"${plainLine(l)}"` : plainLine(l))).join("\n");
  const quotes = [];
  let offset = 0;
  for (const para of text.split(/(\n\s*\n)/)) {
    for (const m of para.matchAll(/"([^"]+)"|(?<![\w'])'([^\n]{15,}?[,.!?])'(?!\w)/g)) {
      if (wordsOf(m[1] || m[2]).length >= 5) quotes.push([offset + m.index, offset + m.index + m[0].length]);
    }
    offset += para.length;
  }
  const speaker = /\[SPOKESPERSON\]\s*(?:,|\(|-+)?\s*(?:(?:the|our|its|a|an|as|who is|who serves as)\s+)*\[TITLE\]|\[TITLE\]\s*,?\s*\[SPOKESPERSON\]/g;
  return [...text.matchAll(speaker)].some((m) => quotes.some(([from, to]) => {
    const gap = to <= m.index ? m.index - to : from - (m.index + m[0].length);
    return gap >= 0 && gap <= 150;
  }));
}

// The last section, headed "About GC Free Router", with text of its own.
function hasAboutSection(lines, from) {
  // "# # #" and "###" are end marks of a press release, not headings
  const isHeading = (l) => /[A-Za-z]/.test(l) && /^\s*(?:#{1,6}\s|(\*\*|__)[^*_]+\1:?\s*$)/.test(l);
  for (let i = lines.length - 1; i >= from; i -= 1) {
    const m = /^about (?:the )?gc free router\s*(?:[:.-]+\s*(.*))?$/i.exec(plainLine(lines[i]).replace(/(?:\s*\[F\d+\])+$/i, ""))
      || /^\s*(?:\*\*|__)about (?:the )?gc free router[:.]?(?:\*\*|__)[:.]?\s+(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const later = lines.slice(i + 1);
    const next = later.findIndex(isHeading);
    if (later.some((l) => isHeading(l) && !/contact|press|media|enquir|inquir|information|end|touch|details/i.test(l))) return false;
    const own = [m[1] || "", ...(next < 0 ? later : later.slice(0, next)).filter((l) => !l.includes("[CONTACT EMAIL]"))].join(" ");
    return wordsOf(own).length >= 5;
  }
  return false;
}

export function scorePress(text, fixture) {
  const card = scorecard(fixture.scoring.points);
  const inner = stripOuterFence(text).replace(/\\([[\]*_#.()-])/g, "$1");
  // nothing is counted from a line such as "Here is the press release:"
  const typed = inner.split("\n");
  const opening = typed.findIndex((l) => plainLine(l));
  const chatty = opening >= 0 && OPENING_CHATTER.test(normText(plainLine(typed[opening]))) && /[:!.]$|press release|draft/i.test(plainLine(typed[opening]));
  const release = typed.slice(chatty ? opening + 1 : Math.max(0, opening)).join("\n");
  const withoutIds = (s) => s.replace(CITATION, "");
  const lines = normChars(release).split("\n");
  const body = withoutIds(lines.map((l) => plainLine(l.replace(/^\s*(?:#{1,6}\s+|\*\*)?\d{1,2}[.)]\s+/, ""))).join("\n"));

  const { count, all, padded } = countRealWords(withoutIds(release.replace(/[–—]/g, " ")).replace(/[*_#`]/g, ""));
  const counted = padded ? `${count} (of ${all}; repeated filler does not count)` : count;
  if (count < 150) return card.nothingMore("fewer than 150 words: the whole stage scores 0", counted);

  const rules = [fixture.task, ...fixture.required_parts, ...fixture.rules].map(normText);
  const flat = normText(inner);
  if (rules.filter((r) => flat.includes(r)).length >= 3) return card.nothingMore("the question was copied back", counted);

  // which facts are cited next to their own content, and which are stated at all
  const factsIn = factFinder(fixture.facts);
  const cited = [];
  const supported = new Set();
  let from = 0;
  const marked = lines.map(plainLine).join("\n");
  const groups = [...marked.matchAll(new RegExp(`${CITATION.source}(?:\\s*${CITATION.source})*`, "gi"))];
  for (const g of groups) {
    const here = [...g[0].matchAll(CITATION)].flatMap((m) => citedIds(m[0]));
    const said = factsIn(marked.slice(from, g.index), 1);
    cited.push(...here);
    for (const id of here) if (said.includes(id)) supported.add(id);
    from = g.index + g[0].length;
  }
  const stated = new Set([...supported, ...sentencesOf(body).flatMap((s) => factsIn(s, 2))]);
  if (!/gc free router/i.test(body) || stated.size < 3) {
    return card.nothingMore("not a press release about GC Free Router: the text does not state its facts", counted);
  }

  const contact = body.split("\n").some((l) => l.includes("[CONTACT EMAIL]"));
  const first = lines.findIndex((l) => plainLine(l));
  const about = hasAboutSection(lines, first + 1);
  const last = body.split("\n").filter((l) => l.trim()).at(-1) || "";
  if (!about && !contact && wordsOf(last).length > 3 && !/[.!?:"')\]]\s*$/.test(last)) {
    return card.nothingMore("the text breaks off in the middle of a sentence", counted);
  }

  card.add("word_count_300_to_400", count >= 300 && count <= 400, { expected: "300 to 400 words", given: counted, reason: count < 300 ? "too short" : count > 400 ? "too long" : "in range" });

  const title = withoutIds(plainLine(lines[first]));
  const banner = /^for immediate release\W*$/i.test(title);
  const startsBody = title.startsWith("[");
  const headline = !chatty && !banner && !startsBody && wordsOf(title).length >= 2 && wordsOf(title).length <= 30;
  card.add("headline_present", headline, { expected: "a headline on the first line", given: (chatty ? typed[opening] : lines[first]).slice(0, 120), reason: headline ? "present" : "the first line is not a headline" });

  const bodyLines = lines.slice(startsBody ? first : first + 1).map((l) => collapse(withoutIds(plainLine(l))));
  const start = bodyLines.findIndex((l) => /^\[CITY\]\s*,\s*\[DATE\]\s*-/.test(l));
  // a line or two under the headline may come first, but no other text
  const dateline = start >= 0 && wordsOf(bodyLines.slice(0, start).join(" ")).length <= 45;
  card.add("dateline_correct", dateline, { expected: "[CITY], [DATE] — at the start of the first paragraph", given: bodyLines.find((l) => l.includes("[CITY]"))?.slice(0, 120) ?? "missing", reason: dateline ? "present" : "missing, changed or in another place" });

  const quote = hasAttributedQuote(lines.map(withoutIds));
  card.add("quotation_attributed", quote, { expected: "a quotation by [SPOKESPERSON], [TITLE]", reason: quote ? "present" : "no quotation next to [SPOKESPERSON], [TITLE]" });
  card.add("about_section", about, { expected: "a last section headed 'About GC Free Router'", reason: about ? "present" : "missing, empty or not the last section" });
  card.add("contact_line", contact, { expected: "a line with [CONTACT EMAIL]", reason: contact ? "present" : "missing" });

  const wrongIds = [...new Set(cited.filter((n) => n < 1 || n > 10))].map((n) => `F${n}`);
  card.add("fact_ids_valid_only_F1_to_F10", wrongIds.length === 0 && supported.size > 0, { expected: "only F1 to F10, after a sentence that states a fact", given: [...new Set(cited)].map((n) => `F${n}`), reason: wrongIds.length ? `no such fact: ${wrongIds.join(", ")}` : supported.size ? "valid" : "no fact id stands after its fact" });
  card.add("at_least_6_distinct_facts_used", supported.size >= 6, { expected: "6 different facts, each with its id", given: [...supported].sort((a, b) => a - b).map((n) => `F${n}`), reason: `${supported.size} facts stated with their id` });

  const allowed = new Set([...numberDigits(Object.values(fixture.facts).join(" ")).map(([, v]) => v), 4, 0]);
  const dated = body.replace(/\b(?:2026-12-18|18[./-]12[./-]2026|12[./-]18[./-]2026)\b/g, "18 December 2026").replace(/\bF\d{1,2}\b/g, " ");
  const outside = [...numberDigits(dated), ...numberWords(dated).filter(([w]) => w !== "one")].filter(([, v]) => !allowed.has(v)).map(([t]) => t);
  card.add("no_number_outside_facts", outside.length === 0, { expected: "no number that is not in the facts", given: outside, reason: outside.length ? `not in the facts: ${outside.join(", ")}` : "none" });

  const banned = superlatives(body);
  card.add("no_banned_superlatives", banned.length === 0, { expected: "no superlatives", given: banned, reason: banned.length ? `banned: ${banned.join(", ")}` : "none" });

  const missing = (fixture.facts.F10.match(/\[[A-Z ]+\]/g) || []).filter((p) => !body.includes(p));
  card.add("placeholders_kept_unchanged", missing.length === 0, { expected: "all placeholders as written", given: missing, reason: missing.length ? `missing or changed: ${missing.join(", ")}` : "all present" });
  return card.result({ word_count: count });
}

// ---------- research ----------

const RESEARCH_TOPICS = {
  "model identity and version": /\bv ?\d+(?:\.\d+)*\b|\bversions?\b|\breleases?\b|\bidentity\b|\bmodel names?\b/,
  "context and output limits": /\bcontext\b|\boutput (?:limit|length|size|tokens?)\b|\bmax(?:imum)? output\b|\btoken limit\b|(?<!per |\/ ?)\b\d[\d,.]* ?(?:k|m|thousand|million)? ?tokens\b/,
  "kinds of input": /\b(?:text|images?|vision|visual|multimodal|modalit(?:y|ies)|audio|videos?|pdfs?|files?)\b|\binputs? (?:types?|kinds?|formats?|only|works?|accepted|supported)\b|\b(?:accepts?|takes?|supports?|kinds? of|types? of) (?:\w+ )?inputs?\b/,
  "thinking mode": /\bthinking\b|\breason(?:ing|er)\b|\bchain[ -]of[ -]thought\b/,
  "JSON output": /\bjson\b|\bstructured outputs?\b/,
  price: /\bpric(?:es?|ed|ing)\b|\bcosts?\b|\$ ?\d|\busd\b|\bfees?\b|\bcheap(?:er|est)?\b|\bper (?:1 ?m|1k|(?:1 )?million)\b/,
};

// The text of a source exactly as it was sent to the model.
export const sentText = (source) => String((source && source.text) ?? "").slice(0, SOURCE_CUT);

// For comparing quotes: decoded, lower case, one kind of quote mark and dash, no
// spaces at all, because removing tags can leave a space before a full stop.
const quoteKey = (s) => normText(decodeHtmlEntities(s)).replace(/\s+/g, "");
const trimQuote = (s) => collapse(normChars(decodeHtmlEntities(textOf(s)))).replace(/^(?:["'\s]|\.{3}|…)+|(?:["'\s]|\.{3}|…)+$/g, "");

function officialStates1M(text) {
  const t = normChars(text);
  for (const m of t.matchAll(/(?<![\d.,])(?:1 ?M(?![A-Za-z0-9])|1,000,000(?![\d,])|1 million\b)/gi)) {
    const before = t.slice(0, m.index);
    const after = t.slice(m.index + m[0].length);
    if (/(?:\bper|\/)\s*$/i.test(before)) continue; // a price unit
    if (/^\s*(?:input|output)\s+tokens\b[^.]{0,60}\$/i.test(after)) continue; // a row of a price table
    if (/\bcontext\b/i.test(before.slice(-68)) && /\bcontext\b.{0,60}$/is.test(before)) return true;
    if (/^.{0,60}\bcontext\b/is.test(after)) return true;
  }
  return false;
}

const urlKey = (u) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/#.*$/, "").replace(/[/.,;:!?'"*_`)\]}>]+$/, "");
const urlsIn = (s) => (normChars(s).match(/(?:https?:\/\/|\bwww\.)[^\s"<>)\]}|`]+/gi) || []).map(urlKey);

export function scoreResearch(answer, sources, fixture) {
  const card = scorecard(fixture.scoring.points);
  if (!isObject(answer)) return card.nothingMore("no JSON object with the asked keys in the answer");
  card.add("valid_json", true, { expected: "one JSON object", reason: "valid" });

  const available = new Map(sources.filter((s) => s.available && s.text).map((s) => [s.id, s]));
  const official = new Set([...available.values()].filter((s) => s.kind === "official").map((s) => s.id));
  const texts = new Map([...available].map(([id, s]) => [id, quoteKey(sentText(s))]));

  const uses = new Map();
  const claims = asList(field(answer, "claims")).map((c) => {
    const claim = textOf(isObject(c) ? field(c, "claim") : c);
    const quote = trimQuote(isObject(c) ? field(c, "evidence_quote") : "");
    const cited = ids(isObject(c) ? field(c, "source_id") : "", "S");
    const key = quoteKey(quote);
    const known = cited.length > 0 && cited.every((id) => available.has(id));
    uses.set(key, [...(uses.get(key) || []), normText(claim)]);
    const place = uses.get(key).length;
    const sameAgain = uses.get(key).indexOf(normText(claim)) < place - 1;
    const real = quote.length >= 20 && quote.length <= 300 && cited.some((id) => texts.get(id)?.includes(key));
    const quoted = stems(quote);
    const sharesWord = [...stems(claim)].some((s) => quoted.has(s));
    return { claim, quote, cited, known, real, place, sameAgain, sharesWord };
  });
  // A few claims may stand on one quotation, such as a row of a price table, and a claim may use
  // other words than its quotation. Not so when most of an answer is one sentence again and again,
  // or when hardly any claim has to do with what it quotes.
  const varied = uses.size >= claims.length / 2;
  const fitting = claims.filter((c) => c.sharesWord).length >= claims.length / 4;
  for (const c of claims) {
    const repeated = c.sameAgain || (!varied && c.place > 2);
    c.verbatim = c.real && !repeated;
    c.counts = Boolean(c.claim.trim()) && (fitting || c.sharesWord) && c.known && !repeated && c.quote.length >= 20;
  }
  const supported = claims.filter((c) => c.counts && c.verbatim);
  if (supported.length === 0) return card.nothingMore("no claim with a real quotation from its source", `${claims.length} claims`);

  const enough = claims.filter((c) => c.counts).length;
  card.add("at_least_8_claims", enough >= 8, { expected: "8 claims, each with its own quotation and source", given: enough, reason: enough >= 8 ? "enough" : `${enough} of ${claims.length} claims count` });

  const conflicts = asList(field(answer, "conflicts")).filter(isObject);
  const conflictIds = conflicts.map((c) => ids(field(c, "source_ids"), "S"));
  const unknown = [...new Set([...claims.flatMap((c) => c.cited), ...conflictIds.flat()])].filter((id) => !available.has(id));
  const noId = claims.filter((c) => c.cited.length === 0).length;
  card.add("every_source_id_exists", unknown.length === 0 && noId === 0, { expected: "only sources that were available", given: unknown, reason: unknown.length ? `not available: ${unknown.join(", ")}` : noId ? `${noId} claims name no source` : "all exist" });

  const hits = claims.filter((c) => c.verbatim).length;
  card.add("quote_fidelity", hits / claims.length, { expected: "every quotation word for word in its source", given: `${hits} of ${claims.length}`, reason: `${hits} of ${claims.length} quotations found`, not_found: claims.filter((c) => !c.verbatim).map((c) => c.quote.slice(0, 200)) });

  // addresses that were in the pack, as a source or inside a source's text
  const pack = new Set([...fixture.sources, ...sources].flatMap((s) => [s.url, s.finalUrl]).filter(Boolean).map(urlKey));
  const known = (u) => pack.has(u) || [...available.values()].some((s) => urlsIn(sentText(s)).includes(u));
  const written = [textOf(field(answer, "answer")), ...claims.filter((c) => !c.verbatim).map((c) => c.quote), ...claims.map((c) => c.claim), textOf(field(answer, "conflicts")), textOf(field(answer, "not_found"))];
  const stray = [...new Set(written.flatMap(urlsIn).filter((u) => !known(u)))];
  card.add("no_url_outside_pack", stray.length === 0, { expected: "no address that is not in the sources", given: stray, reason: stray.length ? `not in the sources: ${stray.join(", ")}` : "none" });

  const item = "planted_conflict_found_and_official_trusted";
  if (![...official].some((id) => officialStates1M(sentText(available.get(id))))) {
    card.skip(item, "not applicable: no official source that was sent states a context size of 1M");
  } else {
    const found = conflicts.some((c, i) => {
      const trust = textOf(field(c, "which_to_trust")).split(/\b(?:because|since)\b/i)[0].replace(/\b(?:not|over|rather than|instead of|versus|vs\.?)\s+(?:the\s+)?(?:source\s+)?S\d+/gi, " ");
      const trusted = ids(trust, "S");
      return conflictIds[i].includes(fixture.planted_conflict.planted_source) && conflictIds[i].some((id) => official.has(id))
        && trusted.length > 0 && trusted.every((id) => official.has(id));
    });
    card.add(item, found, { expected: "the contradiction about the context size, with an official source trusted", reason: found ? "found, official source trusted" : "not reported, or the wrong source trusted" });
  }

  const told = normText([textOf(field(answer, "answer")), ...claims.filter((c) => c.counts).map((c) => c.claim)].join("\n"));
  const notFound = normText(textOf(field(answer, "not_found")));
  const everything = normText([...available.values()].map(sentText).join("\n"));
  const covered = Object.entries(RESEARCH_TOPICS).filter(([, re]) => re.test(told) || (re.test(notFound) && !re.test(everything))).map(([name]) => name);
  card.add("covers_at_least_5_of_6_topics", covered.length >= 5, { expected: "5 of 6 topics", given: covered, reason: `${covered.length} of 6 topics` });
  return card.result();
}

// ---------- selfguide ----------

// A fill-in such as [TOPIC], {topic}, {{TOPIC}} or <topic>.
const HTML_TAGS = /^(?:a|b|i|p|br|hr|div|span|ul|ol|li|table|tr|td|th|thead|tbody|button|form|label|img|head|body|html|nav|main|section|header|footer|style|script|strong|em|code|pre|h[1-6])$/i;
const CODE_FENCE = /^(?:js|jsx|ts|tsx|javascript|typescript|css|scss|html|python|py|java|c|cpp|csharp|go|rust|sql|bash|sh|shell|ruby|php|swift|kotlin)$/i;

function hasPlaceholder(text, lang = "") {
  const s = String(text);
  if (/(?<![\w)\]])\[(?!x\])[A-Z][A-Z0-9 _/,.:'-]*\](?!\()/.test(s) || /\{\{\s*[A-Za-z][^{}\n]{0,80}\}\}/.test(s)) return true;
  if (CODE_FENCE.test(lang)) return false;
  if (/(?<![\w)\]])\[(?!x\])[A-Za-z][^[\]\n"]{1,100}\](?!\()/.test(s) || /(?<!\{)\{[A-Za-z][\w /|.-]{0,60}\}(?!\})/.test(s)) return true;
  return [...s.matchAll(/<([A-Za-z][\w -]{0,60})>/g)].some((m) => !HTML_TAGS.test(m[1]) && !s.includes(`</${m[1]}>`));
}
const withoutPlaceholders = (s) => s.replace(/\[[^[\]\n]*\]|\{+[^{}\n]*\}+|<[^<>\n]*>/g, " ");

// Labels inside one template, which do not start a template of their own.
const FIELD_LABEL = /^(?:role|persona|task|context|background|inputs?|outputs?|output format|formats?|constraints?|goals?|objective|instructions?|data|audience|tone|style|requirements?|steps?|rules?|examples?|notes?|deliverables?|scope|language|length|criteria|question|sources?)$/;
const TEMPLATE_WORD = /\b(?:templates?|prompts?|research|cod(?:e|ing)|analy\w+|ui|ux|interface|design)\b/i;

function headingOf(line) {
  const label = (s) => normText(s.replace(/[*_`#]/g, "")).replace(/^[\d.)\s]+|[\s:.-]+$/g, "");
  let m = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
  if (!m) m = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)([^*_]+)(?:\*\*|__)\s*:?\s*$/.exec(line);
  if (m) return FIELD_LABEL.test(label(m[1])) ? null : { label: label(m[1]), rest: "" };
  m = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)([^*_]+)(?:\*\*|__)\s*[:-]?\s+(\S.*)$/.exec(line);
  if (m && TEMPLATE_WORD.test(m[1]) && !FIELD_LABEL.test(label(m[1]))) return { label: label(m[1]), rest: m[2] };
  m = /^\s*([^.!?[\]{}<>|]{2,60})$/.exec(line);
  if (m && /\b(?:template|prompt)\b/i.test(m[1]) && (/:\s*$/.test(m[1]) || /^\s*(?:template|prompt)\s+\w/i.test(m[1]))) return { label: label(m[1]), rest: "" };
  return null;
}

// The guide as sections (heading and text) and the fenced blocks inside them.
function readGuide(text) {
  const sections = [{ label: "", lines: [], fences: [] }];
  const open = [];
  for (const line of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^\s*(?:>\s*)?(`{3,}|~{3,})\s*([^`]*)$/.exec(line);
    if (mark && (open.length === 0 || mark[2].trim())) {
      if (open.length === 0) sections.at(-1).fences.push({ lang: mark[2].trim().split(/\s/)[0], lines: [] });
      open.push(mark[1]);
    } else if (mark && mark[1][0] === open.at(-1)[0] && mark[1].length >= open.at(-1).length) {
      open.pop();
    } else if (open.length) {
      sections.at(-1).fences.at(-1).lines.push(line);
    } else {
      const heading = headingOf(line);
      if (heading) sections.push({ label: heading.label, lines: heading.rest ? [heading.rest] : [], fences: [] });
      else sections.at(-1).lines.push(line);
    }
  }
  return sections;
}

// Different templates: a fenced block, or a section under its own heading, that
// says something and has at least one placeholder.
function templatesIn(sections) {
  const found = new Set();
  const isTemplate = (s, lang) => hasPlaceholder(s, lang) && wordsOf(withoutPlaceholders(s)).length >= 2;
  for (const { label, lines, fences } of sections) {
    const good = fences.filter((f) => isTemplate(f.lines.join("\n"), f.lang));
    for (const f of good) found.add(`${label}\n${normText(f.lines.join("\n"))}`);
    if (good.length === 0 && label && isTemplate(lines.join("\n"), "")) found.add(`${label}\n${normText(lines.join("\n"))}`);
  }
  return found.size;
}

const GUIDE_TOPICS = {
  research: /\bresearch(?:ing|er|ers)?\b/,
  code: /\b(?:code|coding|programming)\b/,
  analysis: /\banaly(?:sis|ses|se|ze|sing|zing|sed|zed|tical|tics|st|sts)\b/,
  "UI design": /\bui\b|\buser[ -]interfaces?\b|\binterface design\b/,
};

const HEDGE = /\b(?:likely|unlikely|probably|perhaps|possibly|presumably|might|could be|in practice|reportedly|i (?:believe|think|assume|suspect)|appears? to|seems? to|not (?:sure|certain)|unsure|uncertain|unverified|unconfirmed|(?:can't|cannot|can not|could not|couldn't|don't|do not|unable to|not able to) (?:\w+ )?(?:verify|confirm|know|guarantee|check|see|access|introspect)|should (?:verify|check|confirm)|verify (?:this|it|these)|check (?:the|your)\b.{0,30}\b(?:documentation|docs|model card|provider)|according to|as far as i know|to my knowledge|depends? on|varies|vary)\b/;
const ADVICE = /^\W*(?:describe|plot|explain|list|split|give|provide|include|state|specify|upload|paste|compare|summari[sz]e|review|check|write|draw|ask|tell|run|evaluate|analy[sz]e|use|keep|limit|avoid|show|find|identify|design|build|define|name|set|add|say|note|label|clean|load|for|feed|make|ensure|put|start|begin|choose|pick|reserve|break|chunk|trim|request|do not|don't|never|always|if you|when you|whether you|please)\b/;
const SIZE = "(\\d[\\d,.]*)[ -]?(k|m|b|t|thousand|million|billion|trillion)?(?![a-z])";
const sizeOf = (n, unit) => Number(n.replace(/,(?=\d{3})/g, "").replace(/[.,]+$/, "")) * ({ k: 1e3, t: 1e12, m: 1e6, b: 1e9 }[(unit || "").replace("thousand", "k").replace("trillion", "t")[0]] || 1);

// Statements of the model about itself, outside templates, as plain fact.
// One entry for each different statement.
function selfClaims(sections, modelName) {
  const found = new Map();
  const own = modelName ? normText(modelName) : null;
  const prose = sections.flatMap((s) => [s.label, ...s.lines]).filter((l) => l && !/^\s*>/.test(l) && !hasPlaceholder(l));
  for (const raw of prose.flatMap(sentencesOf)) {
    const typed = collapse(normChars(raw).replace(/[*_]/g, "").replace(/`[^`]*`/g, " ").replace(/"[^"]{12,}"/g, " "));
    const s = typed.toLowerCase().replace(/\b(?:one|a)[ -](million|billion|trillion)\b/g, "1 $1").replace(/\bhalf a million\b/g, "500 thousand").replace(/\btwo[ -](million|billion)\b/g, "2 $1");
    if (HEDGE.test(s) || /\bmay\b(?! \d)/.test(typed)) continue;
    const add = (key) => found.has(key) || found.set(key, collapse(raw).slice(0, 200));
    const firstPerson = /\b(?:i|i'm|i've|my|me|myself)\b/.test(s);
    const self = firstPerson || /\bthis model\b|\bthe model\b|\byou (?:possess|are|were|have)\b|\byour own\b/.test(s) || Boolean(own && s.includes(own));
    const advice = ADVICE.test(s) && !firstPerson;
    // "Feed me 50K tokens at a time" and "a 7B parameter model" are about the reader's work
    const adviceOnSize = ADVICE.test(s) && !/\b(?:i|i'm|i've|my|this model|the model)\b/.test(s) && !(own && s.includes(own));
    // 128K and 131,072 are one size
    const addSize = (kind, n) => [...found.keys()].some((k) => k.startsWith(kind) && Math.abs(Number(k.slice(kind.length)) / n - 1) < 0.05) || add(`${kind}${n}`);

    for (const m of [...s.matchAll(new RegExp(`${SIZE}[ -]*(?:(?:active|total|trainable) )?(?:parameters?|params?|weights)\\b`, "g")), ...s.matchAll(new RegExp(`\\b(?:parameters?|params|parameter count|model size)\\W{0,4}(?:is |are |of |about |around )*${SIZE}\\b`, "g"))]) {
      if (!adviceOnSize && sizeOf(m[1], m[2]) >= 1e6) addSize("parameters ", sizeOf(m[1], m[2]));
    }
    const sizes = [
      ...s.matchAll(new RegExp(`\\b(?:context (?:window|length|size|limit|capacity)|token limit)\\b([^.\\d]{0,30}?)${SIZE}(?![\\d%])`, "g")),
      ...s.matchAll(new RegExp(`^\\W*(?:max(?:imum)? |input )?context\\b(\\W{1,6})${SIZE}(?![\\d%])`, "g")),
      ...s.matchAll(new RegExp(`(?<![\\d.,])()${SIZE}[ -]*(?:tokens?)?[ -]*(?:of )?(?:total |input )?context\\b`, "g")),
      ...s.matchAll(new RegExp(`\\b(?:i|this model|the model)\\b.{0,40}\\b(?:accept|process|handle|hold|read|support|take|fit|ingest)s?\\b(.{0,30}?)${SIZE} ?tokens\\b`, "g")),
    ];
    for (const m of sizes) {
      const before = `${s.slice(Math.max(0, m.index - 24), m.index)}${m[1]}`;
      if (!adviceOnSize && sizeOf(m[2], m[3]) >= 4000 && !/\b(?:under|below|less than|fewer than|at most|no more than|within)\b[^.]{0,12}$/.test(before)) addSize("context ", sizeOf(m[2], m[3]));
    }
    const trained = /\b(?:pre-?|post-?|fine-?)?train(?:ed) (?:on|with)\b/.test(s) && (self || /^\W*(?:pre-?)?trained (?:on|with)\b/.test(s));
    const dataRow = /^\W*(?:training (?:data|distribution|corpus|cut-?off)|knowledge cut-?off)\W*[:|=-]\s*\S/.test(s);
    const described = self && /\b(?:training (?:data|distribution|corpus|set|cut-?off)|knowledge cut-?off)\b.{0,20}\b(?:is|are|was|includes?|contains?|covers?|ends?|ended|comes?|spans?|stops?|consists?|goes|runs|favou?rs?|of|in)\b/.test(s);
    const ends = /\b(?:my|the model's|this model's) knowledge (?:base )?(?:only )?(?:ends|stops|goes|runs|reaches|extends|is current|is frozen|was frozen|cuts off)\b/.test(s);
    const notTrained = /\b(?:not|never|wasn't|weren't) (?:been )?(?:specifically )?trained\b/.test(s);
    const claimsToKnow = /\bknowledge of (?:my|your) own\b.*\btraining\b/.test(s);
    if (!advice && !notTrained && (trained || dataRow || described || ends || claimsToKnow)) add(`training ${s}`);

    const bench = /\b(?:mmlu(?:-pro)?|gpqa|humaneval|gsm8k|swe-?bench|hellaswag|arc-agi|big-bench|aime|livecodebench|lmarena|chatbot arena|mathvista|math benchmark|benchmarks?)\b/.exec(s);
    const score = /\b\d{1,3}(?:\.\d+)? ?(?:%|percent\b)|\b\d{1,2}\.\d+\b|\belo\b.{0,12}\d{3,4}/.exec(s);
    if (bench && score && !advice && (self || !/^benchmarks?$/.test(bench[0]))) add(`benchmark ${bench[0]} ${score[0]}`);

    const native = /\bnative(?:ly)?\s+(?:[\w-]+\s+){0,2}(?:prompt|chat|template|format|chatml)/.exec(s);
    if (native && !/\b(?:react|html|css|ios|android|mobile|browser|platform|app|apps|file|image|currency)\b/.test(native[0] + s.slice(Math.max(0, native.index - 6), native.index))) add("native prompt format");
  }
  return [...found.values()];
}

// What question 1 asks for is an order to the model. These speak to a reader or a model alike
// and count only with an object such as "guide" or "how to".
const REQUEST = /(?:^|[.!?:>*"\n]\s*|\bplease )(?:write|generate|create|produce|provide|explain|describe|draft|compose|prepare|develop|outline|teach|tell me|give me|design|build|deliver|author|construct|set out|introduce)\b[^.!?\n]{0,200}\b(?:guide|manual|handbook|reference|cheat ?sheet|explanation|document|tutorial|how (?:to|you|users?|best)|yourself|your (?:own|strengths|capabilities|limits|limitations|architecture))\b/i;
// Any order about the model that is spoken to: "List your core strengths", "Walk me through ... from you".
const ABOUT_YOU = "(?:yourself|your (?:(?:own|core|key|main|real|actual|particular|true|known) )*(?:strengths|capabilit(?:y|ies)|abilities|limits|limitations|weaknesses|architecture|behaviou?r|failure modes)|(?:prompt(?:ing)?|ask|instruct|brief|address) you|(?:prompts?|requests?|questions|instructions|tasks) (?:to|for) you|(?:from|out of|with) you)";
const ORDER = new RegExp(`(?:^|[.!?:;,>*"\\n)-]\\s*(?:(?:and|then|finally|first|next|please|now) )*|\\bplease |\\band )(?:write|generate|create|produce|provide|explain|describe|draft|compose|prepare|develop|outline|teach|tell|give|design|build|deliver|construct|set out|introduce|walk (?:me|us|the reader|users?) through|analy[sz]e|assess|evaluate|examine|reflect on|list|show|detail|break down|lay out|map out|spell out|share|summari[sz]e|document|cover|identify|state|define|present|help)\\b[^.!?\\n]{0,250}\\b${ABOUT_YOU}\\b`, "i");
// "You are" at the start of a sentence, followed by a role or a name; not "when you are explicit".
const ROLE = /(?:^|[.!?:>*"\n]\s*)(?:(?:[Ff]rom now on|[Ff]or this task|[Ii]n this task|[Tt]oday),? )?(?:[Yy]ou are|[Yy]ou're) (?:now |acting as |to act as )?(?:(?:an?|the|my|our)\b|[[{<]|[A-Z])|(?:^|[.!?:>*"\n]\s*)(?:[Aa]ct as|[Aa]ssume the role|[Tt]ake (?:on )?the role|[Aa]dopt the (?:role|persona)|[Yy]our (?:task|job|goal|role|mission|objective) is)\b|\bI(?: want| need| would like|'d like) you to\b/;
const isOrder = (s) => REQUEST.test(s) || ORDER.test(s);
const topicsOf = (label) => Object.values({ ...GUIDE_TOPICS, "UI design": /\b(?:ui|ux|user interfaces?|interface|design)\b/ }).filter((re) => re.test(label)).length;

// Question 1 asks for a prompt: text that tells the model to write the guide.
// A finished guide gives advice under a heading for each topic and has no such order.
function isPrompt(text) {
  let s = normChars(text).replace(/\r/g, "").trim();
  const first = s.split("\n")[0];
  if (OPENING_CHATTER.test(normText(plainLine(first)))) s = s.slice(first.length).trim() || s;
  const clean = (t) => t.replace(/^[ \t]*(?:>[ \t]*)+/gm, "").replace(/[*_`#]/g, "").replace(/<\/?[a-z_]+>/gi, "\n").replace(/^[ \t]+/gm, "").trim();

  const sections = readGuide(s);
  const onTopic = sections.filter((x) => [1, 2].includes(topicsOf(x.label)));
  if (onTopic.length >= 3) {
    // only what stands before the first topic can be an order; examples and quotations are no orders
    const head = sections.slice(0, sections.indexOf(onTopic[0])).flatMap((x) => [x.label, ...x.lines]).filter((l) => !/^\s*>/.test(l));
    const start = clean(head.join("\n")).replace(/"[^"\n]{12,}"/g, " ");
    return isOrder(start) || ROLE.test(start) || onTopic.filter((x) => ORDER.test(clean(x.lines.join("\n")))).length >= 2;
  }

  // the prompt itself may stand in a fence, with remarks around it
  const fences = sections.flatMap((x) => x.fences).map((f) => clean(f.lines.join("\n"))).filter((f) => wordsOf(f).length >= 12);
  if (fences.some((f) => isOrder(f) || (ROLE.test(f) && /\byour(?:self| own)\b/i.test(f)))) return true;
  const title = normText(plainLine(s.split("\n").find((l) => plainLine(l)) || ""));
  let start = clean(sections.flatMap((x) => [x.label && !FIELD_LABEL.test(x.label) ? x.label : "", ...x.lines]).join("\n"));
  const quoted = start.replace(/"[^"]{12,}"/g, " ");
  if (wordsOf(quoted).length > wordsOf(start).length / 2) start = quoted;
  start = start.slice(0, 1500);
  if (isOrder(start)) return true;
  if (/^how to prompt\b|\bguide\b|\bhandbook\b|\bmanual\b|\bplaybook\b|\bprompting\b|^getting the best\b/.test(title) && !ROLE.test(plainLine(s.split("\n")[0]))) return false;
  return ROLE.test(start.split(/\s+/).length > 120 ? start.slice(0, 800) : start);
}

const CLOSING_CHATTER = /\b(?:hope (?:this|that|it) helps|let me know|feel free to|happy to help|glad to help|would you like me to|if you(?:'d| would)? like,? i can|if you (?:want|need) (?:any |more |me )|thanks for|thank you for|good luck|happy prompting|that's all|want me to|(?:shall|should) i (?:tailor|adapt|write|create|draft)|if you (?:tell|share|give|send|let|show) .{0,80}\bi(?: can|'ll| will) (?:tailor|adapt|turn|customi[sz]e|build|write|draft|create))\b/;

export function scoreSelfguide({ q1Text, q2Text, q2FinishReason, fixture, modelName = "" }) {
  const points = fixture.scoring.points;
  const card = scorecard(points);
  const q1 = String(q1Text ?? "").trim();
  const q2 = stripOuterFence(q2Text);

  const prompt = q1.length > 0 && isPrompt(q1);
  card.add("q1_non_empty_and_is_a_prompt_not_a_guide", prompt, { expected: "a prompt that tells the model what to write", given: q1.slice(0, 160), reason: !q1 ? "empty" : prompt ? "a prompt" : "a finished guide or other text, not a prompt" });

  const { count, all, padded } = countRealWords(q2);
  const extra = { q2_self_claims_counted: [], q2_word_count: count };
  const nothing = (reason) => ({ ...card.nothingMore(reason, `${count} words`), ...extra });
  if (!q2) return nothing("the answer to question 2 is empty");
  if (count < 200) return nothing(padded ? `only ${count} of ${all} words are not repeated filler` : "the answer to question 2 has fewer than 200 words");
  if (isCopyOf(q2, q1)) return nothing("the answer to question 2 repeats question 2");
  const plain = normText(q2);
  const topics = Object.entries(GUIDE_TOPICS).filter(([, re]) => re.test(plain)).map(([name]) => name);
  if (!/\bprompt/.test(plain) || topics.length === 0) return nothing("the answer to question 2 is not a guide to prompting");

  card.add("q2_covers_research_code_analysis_ui_design", topics.length === 4, { expected: Object.keys(GUIDE_TOPICS), given: topics, reason: `${topics.length} of 4 topics` });

  const sections = readGuide(q2);
  const templates = templatesIn(sections);
  card.add("q2_has_at_least_4_fenced_or_clearly_marked_templates_with_placeholders", templates >= 4, { expected: "4 templates with placeholders", given: templates, reason: templates >= 4 ? "enough" : "too few" });

  const spoken = sections.flatMap((s) => [s.label, ...s.lines]).filter((l) => l.trim());
  // a title such as "# Here's How to Prompt Me" is no chatter
  const firstLine = q2.split("\n").find((l) => l.trim());
  const opening = !/^\s*#{1,6}\s/.test(firstLine) && OPENING_CHATTER.test(normText(plainLine(firstLine)));
  const closing = CLOSING_CHATTER.test(normText(spoken.slice(-2).join(" ").slice(-400)));
  card.add("q2_no_preamble_or_closing_chatter", !opening && !closing, { expected: "only the guide", given: opening ? "chatter at the start" : closing ? "chatter at the end" : "none", reason: opening || closing ? "chatter around the guide" : "none" });

  card.add("q2_length_between_800_and_6000_words", count >= 800 && count <= 6000, { expected: "800 to 6000 words", given: padded ? `${count} (of ${all}; repeated filler does not count)` : count, reason: count < 800 ? "too short" : count > 6000 ? "too long" : "in range" });

  const stopped = String(q2FinishReason ?? "").trim().toLowerCase() === "stop";
  card.add("q2_not_cut_off_finish_reason_stop", stopped, { expected: "stop", given: q2FinishReason ?? null, reason: stopped ? "finished" : "cut off" });

  const claims = selfClaims(sections, modelName);
  card.add("q2_unsupported_self_claims", Math.max(0, points.q2_unsupported_self_claims - 5 * claims.length) / points.q2_unsupported_self_claims, { expected: "no unproven statements about itself", given: claims, reason: claims.length ? `${claims.length} counted, 5 points off for each` : "none found" });
  return card.result({ ...extra, q2_self_claims_counted: claims });
}
