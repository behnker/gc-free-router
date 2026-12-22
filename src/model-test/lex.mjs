// Small lexers for the checks on model-written code. They do not judge the code by
// text search: comments, strings and characters are told apart first, so that a "//"
// inside a string, or a banned name inside a comment, is read for what it is.

// JavaScript and TypeScript with the comments taken out (each replaced by a space).
// Strings, templates and regular expressions are kept as they are, or, with
// { blankLiterals: true }, kept with their contents blanked out. With `rename` (a map of
// identifier to identifier), names in the code are changed, never inside a literal,
// after a dot, or as an object key written before a colon.
export function jsCode(code, { blankLiterals = false, rename = null } = {}) {
  const s = String(code ?? "");
  let out = "";
  let i = 0;
  let last = ""; // the last character of code that is not white space, to tell a regex from a division
  const regexCanStart = () => last === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.test(out.trimEnd());
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (c === "/" && d === "/") {
      while (i < s.length && s[i] !== "\n") i += 1;
      out += " ";
    } else if (c === "/" && d === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 2;
      out += " ";
    } else if (c === '"' || c === "'" || c === "`") {
      const start = i;
      i += 1;
      while (i < s.length && s[i] !== c) {
        if (s[i] === "\\") i += 1;
        else if (c !== "`" && s[i] === "\n") break;
        i += 1;
      }
      i += 1;
      out += blankLiterals ? `${c}${" ".repeat(Math.max(0, i - start - 2))}${c}` : s.slice(start, i);
      last = c;
    } else if (rename && /[A-Za-z_$]/.test(c) && !/[A-Za-z0-9_$]/.test(s[i - 1] || "")) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(s.slice(i, i + 200));
      const name = m[0];
      const afterDot = /\.\s*$/.test(out) && !/\.\.\.\s*$/.test(out);
      const asKey = /^\s*:/.test(s.slice(i + name.length)) && /[{,]\s*$/.test(out);
      out += !afterDot && !asKey && Object.hasOwn(rename, name) ? rename[name] : name;
      i += name.length;
      last = name.at(-1);
    } else if (c === "/" && regexCanStart()) {
      const start = i;
      i += 1;
      let cls = false;
      while (i < s.length && s[i] !== "\n" && (cls || s[i] !== "/")) {
        if (s[i] === "\\") i += 1;
        else if (s[i] === "[") cls = true;
        else if (s[i] === "]") cls = false;
        i += 1;
      }
      i += 1;
      while (i < s.length && /[a-z]/i.test(s[i])) i += 1;
      out += blankLiterals ? `/${" ".repeat(Math.max(0, i - start - 2))}/` : s.slice(start, i);
      last = "/";
    } else {
      out += c;
      if (!/\s/.test(c)) last = c;
      i += 1;
    }
  }
  return out;
}

// Every module a JavaScript or TypeScript file asks for. Comments are taken out by the
// lexer above, so a "//" inside a string hides nothing.
// The patterns are found in the code with every literal blanked out (so that nothing
// inside a string counts), and the specifier is then read at the same place in the code
// with its literals kept: both have the same length, character for character.
export function importsOf(code) {
  const blank = jsCode(code, { blankLiterals: true });
  const kept = jsCode(code);
  const found = [];
  for (const re of [/\bimport\s+(?:type\s+)?[^'"`;]*?\bfrom\s*["'`]([^"'`]+)["'`]/g, /\bimport\s*["'`]([^"'`]+)["'`]/g, /\bexport\s+[^'"`;]*?\bfrom\s*["'`]([^"'`]+)["'`]/g, /\bimport\s*\(\s*([^)]*)\)/g, /\brequire\s*\(\s*([^)]*)\)/g]) {
    for (const m of blank.matchAll(re)) {
      const again = new RegExp(re.source).exec(kept.slice(m.index, m.index + m[0].length)) || m;
      found.push(again[1].trim().replace(/^["'`]|["'`]$/g, ""));
    }
  }
  return found;
}

// The tokens of Rust code: identifiers (raw ones by their name) and single punctuation
// characters. Comments (nested block comments too), strings, raw strings, byte strings,
// characters and lifetimes are skipped.
export function rustTokens(code) {
  const s = String(code ?? "");
  const tokens = [];
  let i = 0;
  const ident = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*/y;
  const skipString = (from) => {
    let j = from + 1;
    while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
    return j + 1;
  };
  const rawString = (from) => {
    // at r, br or cr: r#*"..."#*
    let j = from;
    while (s[j] !== "r") j += 1;
    j += 1;
    let hashes = 0;
    while (s[j] === "#") { hashes += 1; j += 1; }
    if (s[j] !== '"') return null;
    const end = s.indexOf(`"${"#".repeat(hashes)}`, j + 1);
    return end < 0 ? s.length : end + 1 + hashes;
  };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < s.length && depth) {
        if (s[i] === "/" && s[i + 1] === "*") { depth += 1; i += 2; } else if (s[i] === "*" && s[i + 1] === "/") { depth -= 1; i += 2; } else i += 1;
      }
      continue;
    }
    if (/^(?:b|c)?r#*"/.test(s.slice(i, i + 260)) && !/[A-Za-z0-9_]/.test(s[i - 1] || "")) {
      const end = rawString(i);
      if (end !== null) { i = end; tokens.push({ kind: "literal" }); continue; }
    }
    if (c === '"' || ((c === "b" || c === "c") && s[i + 1] === '"' && !/[A-Za-z0-9_]/.test(s[i - 1] || ""))) {
      i = skipString(c === '"' ? i : i + 1);
      tokens.push({ kind: "literal" });
      continue;
    }
    if (c === "'" || (c === "b" && s[i + 1] === "'" && !/[A-Za-z0-9_]/.test(s[i - 1] || ""))) {
      const q = c === "'" ? i : i + 1;
      // a character: 'x', '\n', '\u{1F600}'; otherwise a lifetime or label
      const m = /^'(?:\\(?:u\{[0-9a-fA-F_]{1,8}\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/su.exec(s.slice(q, q + 16));
      if (m) { i = q + m[0].length; tokens.push({ kind: "literal" }); continue; }
      i = q + 1;
      ident.lastIndex = i;
      const l = ident.exec(s);
      if (l) i += l[0].length;
      tokens.push({ kind: "lifetime" });
      continue;
    }
    if (c === "r" && s[i + 1] === "#" && /[A-Za-z_]/.test(s[i + 2] || "")) {
      ident.lastIndex = i + 2;
      const m = ident.exec(s);
      tokens.push({ kind: "ident", v: m[0] });
      i += 2 + m[0].length;
      continue;
    }
    ident.lastIndex = i;
    const m = ident.exec(s);
    if (m) {
      tokens.push({ kind: "ident", v: m[0] });
      i += m[0].length;
      continue;
    }
    tokens.push({ kind: "punct", v: c });
    i += 1;
  }
  return tokens;
}

// Names that reach files, the environment or code outside lib.rs, wherever they stand:
// called as macros, passed to a macro of the model's own, or named in a path.
const RUST_BANNED_NAMES = new Map([
  ["include", "include!"], ["include_str", "include_str!"], ["include_bytes", "include_bytes!"],
  ["env", "env!"], ["option_env", "option_env!"], ["macro_rules", "macro_rules! (macros of its own)"],
  ["cfg_attr", "#[cfg_attr]"], ["asm", "asm!"], ["global_asm", "global_asm!"], ["naked_asm", "naked_asm!"],
  ["proc_macro", "proc_macro"],
]);

// What lib.rs uses that is not allowed. Inline modules (mod x { ... }) are fine; a
// module in another file (mod x;) is not, nor is #[path] anywhere, nor extern crate.
export function rustProblems(code) {
  const t = rustTokens(code);
  const found = new Set();
  for (let k = 0; k < t.length; k += 1) {
    const tok = t[k];
    if (tok.kind === "punct" && tok.v === "#") {
      const open = t[k + 1]?.v === "!" ? k + 2 : k + 1;
      if (t[open]?.v === "[") {
        let depth = 0;
        for (let j = open; j < t.length; j += 1) {
          if (t[j].v === "[") depth += 1;
          else if (t[j].v === "]") { depth -= 1; if (!depth) break; }
          else if (t[j].kind === "ident" && t[j].v === "path") found.add("#[path]");
        }
      }
    }
    if (tok.kind !== "ident") continue;
    if (RUST_BANNED_NAMES.has(tok.v)) found.add(RUST_BANNED_NAMES.get(tok.v));
    if (tok.v === "mod" && t[k + 1]?.kind === "ident" && t[k + 2]?.v === ";") found.add("a mod declaration of another file");
    if (tok.v === "extern" && t[k + 1]?.v === "crate") found.add("extern crate");
  }
  return [...found];
}
