#!/usr/bin/env node
// Gas City Design System conformance checker. gcds-sync copies it into every synced
// folder (for example public/gcds/check.mjs), so a consumer repo can run it without
// access to the design system repository. Node 20 or later, no dependencies.
//
//   node gcds/check.mjs [--root DIR]... [--gcds DIR] [--allow FILE | --no-allow] [--json]
//
//   import { check } from './public/gcds/check.mjs';
//   const { ok, problems } = check();          // same defaults as the command line
//
// Rules (each problem names one):
//   integrity   a file in the synced folder differs from its manifest.json, is missing or is extra
//   remote-url  an http(s), ws(s) or protocol-relative URL in served HTML, CSS or JS
//   raw-colour  a hex, rgb(), hsl() (or other colour function) value in CSS outside the synced folder
//   inline      style="", <style>, an inline <script>, an on*= handler or a javascript: URL in HTML,
//               and the same in markup that JS string literals build; setAttribute('style' | 'on*')
//   gold-cta    more than one .gc-btn--primary inside one .gc-pane, .gc-sheet or .gc-drawer
//   allow-list  the allow-list file is unreadable or has an entry without a reason
//
// An "ignore" entry in the allow-list exempts files from remote-url and raw-colour only:
// inline and gold-cta always run, because a strict CSP blocks inline code whatever the file.
//
// The checker reads files; it never runs them. Markup that JavaScript builds is only partly
// covered: see NOT_COVERED.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GENERATOR = 'gas-city-design-system';
const OWN = ['VERSION', 'manifest.json'];
const ALLOW_NAME = 'gcds-allow.json';
const SKIP_DIRS = new Set(['node_modules', 'bower_components']);
const KINDS = { '.html': 'html', '.htm': 'html', '.svg': 'svg', '.css': 'css', '.js': 'js', '.mjs': 'js', '.cjs': 'js' };

export const RULES = ['integrity', 'remote-url', 'raw-colour', 'inline', 'gold-cta', 'allow-list'];
export const NOT_COVERED = 'inline and gold-cta read HTML files in full, but markup that JavaScript builds only in part: ' +
  'they see markup inside one JS string or template literal, not markup put together from pieces, made with DOM calls, ' +
  'or rendered by a server in another language, and not panes whose buttons are added later. Check those in the running app.';

/**
 * Check a consumer of the design system.
 * @param {object} [options]
 * @param {string} [options.gcdsDir]  the synced folder; default: the folder this file is in
 * @param {string|string[]} [options.root]  the folder(s) to scan; default: the synced folder's parent.
 *                                    With several, paths are relative to the folder that holds them all
 * @param {string|false} [options.allow]  allow-list file; default: gcds-allow.json in the project root, the
 *                                         nearest folder at or above the scanned root with package.json or .git
 * @returns {{ ok: boolean, version: string|null, gcdsDir: string, root: string, allowFile: string|null,
 *             scanned: { html: number, svg: number, css: number, js: number }, ignored: string[],
 *             problems: { rule: string, file: string, line: number|null, message: string }[],
 *             warnings: string[], notCovered: string }}
 */
export function check(options = {}) {
  const gcdsDir = resolve(options.gcdsDir ?? HERE);
  const roots = [options.root ?? dirname(gcdsDir)].flat().map((r) => resolve(r));
  for (const r of roots) if (!existsSync(r) || !statSync(r).isDirectory()) throw new Error(`${r} is not a folder`);
  const root = commonParent(roots);
  const problems = [];
  const warnings = [];
  const add = (rule, file, line, message) => problems.push({ rule, file, line, message });

  const allowFile = options.allow === false ? null : options.allow ? resolve(options.allow) : findAllowFile(root, roots, warnings);
  const allow = loadAllow(allowFile, add);

  const version = checkIntegrity(gcdsDir, root, add);

  const scanned = { html: 0, svg: 0, css: 0, js: 0 };
  const ignored = [];
  const seen = new Set();
  const files = roots.flatMap((r) => [...walk(r, gcdsDir)]).filter((abs) => !seen.has(abs) && seen.add(abs));
  for (const abs of files) {
    const kind = KINDS[extOf(abs)];
    if (!kind) continue;
    const rel = relative(root, abs).split(sep).join('/');
    const skip = allow.ignore.find((g) => g.re.test(rel));
    if (skip) {
      skip.used = true;
      ignored.push(rel);
    }
    scanned[kind]++;
    const text = readFileSync(abs, 'utf8');
    const lineAt = lineIndex(text);
    const js = kind === 'js' ? lexJs(text) : null;
    const markup = kind === 'html' || kind === 'svg'; // a served SVG can carry <style>, <script>, on*= and remote hrefs
    for (const hit of skip ? [] : remoteUrls(text, markup ? 'html' : kind, js?.code)) {
      if (allow.urls.some((u) => u.use(hit.url))) continue;
      add('remote-url', rel, lineAt(hit.at), `remote URL ${hit.url}`);
    }
    if (kind === 'css' && !skip) {
      for (const hit of rawColours(text)) {
        if (allow.colours.some((c) => c.use(rel, hit.value))) continue;
        add('raw-colour', rel, lineAt(hit.at), `raw colour ${hit.value}: use a --gc-* token`);
      }
    }
    if (markup || js) {
      const { inline, panes } = js ? scanJsMarkup(text, js) : scanHtml(text);
      const where = js ? ' (markup built in JavaScript)' : '';
      for (const hit of inline) add('inline', rel, lineAt(hit.at), hit.message + where);
      for (const p of panes) {
        if (p.primaries.length <= 1) continue;
        const lines = p.primaries.map((at) => lineAt(at)).join(', ');
        add('gold-cta', rel, lineAt(p.at), `.${p.kind} has ${p.primaries.length} .gc-btn--primary (lines ${lines}); at most one filled gold CTA per pane${where}`);
      }
    }
  }
  if (scanned.html === 0) {
    warnings.push('no HTML file was scanned: inline and gold-cta saw only markup inside JS strings. ' +
      'If the page comes from a server template or another folder, add that folder with another --root.');
  }

  for (const entry of [...allow.ignore, ...allow.urls, ...allow.colours]) if (!entry.used) warnings.push(`${ALLOW_NAME}: entry ${entry.label} matched nothing`);
  problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || a.rule.localeCompare(b.rule));
  return { ok: problems.length === 0, version, gcdsDir, root, roots, allowFile, scanned, ignored, problems, warnings, notCovered: NOT_COVERED };
}

// ---- integrity ---------------------------------------------------------------

function checkIntegrity(dir, root, add) {
  const here = (relative(root, dir) || '.').split(sep).join('/');
  if (!existsSync(join(dir, 'manifest.json'))) {
    add('integrity', here, null, `no manifest.json in ${here}: re-sync it with gcds-sync`);
    return null;
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch (err) {
    add('integrity', `${here}/manifest.json`, null, `manifest.json is not valid JSON (${err.message})`);
    return null;
  }
  if (!manifest || manifest.generator !== GENERATOR || !manifest.files || typeof manifest.files !== 'object') {
    add('integrity', `${here}/manifest.json`, null, `manifest.json was not written by gcds-sync`);
    return null;
  }
  const versionFile = join(dir, 'VERSION');
  const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : null;
  if (version !== manifest.version) add('integrity', `${here}/VERSION`, null, `VERSION (${version}) does not match manifest.json (${manifest.version})`);
  for (const [rel, hash] of Object.entries(manifest.files)) {
    const p = resolve(dir, rel);
    if (!p.startsWith(dir + sep)) {
      add('integrity', `${here}/manifest.json`, null, `manifest.json lists ${rel}, which is outside the folder`);
      continue;
    }
    if (!existsSync(p)) add('integrity', `${here}/${rel}`, null, `${rel} was deleted`);
    else if (createHash('sha256').update(readFileSync(p)).digest('hex') !== hash) add('integrity', `${here}/${rel}`, null, `${rel} was edited: override in your own CSS instead`);
  }
  for (const rel of listFiles(dir)) {
    if (!OWN.includes(rel) && !(rel in manifest.files)) add('integrity', `${here}/${rel}`, null, `unexpected file ${rel} in the synced folder`);
  }
  return manifest.version ?? null;
}

// ---- remote URLs --------------------------------------------------------------

// Namespace identifiers are names, not loads.
const NAMESPACES = /^http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|1998\/Math\/MathML|XML\/1998\/namespace|2000\/xmlns\/?)$/;
const ABSOLUTE = /\b(?:https?|wss?):\/\/[^\s"'`<>()\\]+/gi;
// Protocol-relative: only where a URL can start (after a quote, =, url( or a comma, as between srcset
// candidates), so JS comments don't match.
const RELATIVE = /(?<=["'`=(,]\s*)\/\/(?:localhost|\[[0-9a-f:]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?[^\s"'`<>()\\]*/gi;

export function remoteUrls(text, kind, code) {
  const src = code ?? stripComments(text, kind);
  const hits = [];
  for (const re of [ABSOLUTE, RELATIVE]) {
    for (const m of src.matchAll(re)) {
      const url = m[0].replace(/[.,;:]+$/, '');
      if (!NAMESPACES.test(url)) hits.push({ url, at: m.index });
    }
  }
  return hits.sort((a, b) => a.at - b.at);
}

/** Blank comments out (newlines kept, so line numbers stay right). */
function stripComments(text, kind) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  if (kind === 'html') return text.replace(/<!--[\s\S]*?-->/g, blank);
  if (kind === 'css') return text.replace(/\/\*[\s\S]*?\*\//g, blank);
  return lexJs(text).code;
}

// ---- JavaScript: comments and string literals ---------------------------------

// After these words a / starts a regular expression, not a division.
const REGEX_AFTER = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const WORD = /[\w$]/;

/**
 * Lex JavaScript just far enough to tell code, comments, strings and regular expressions apart.
 * Returns `code` (the text with comments blanked; strings kept, newlines kept) and `strings`: the
 * top-level string and template literals as { start, end } offsets of their content. A template's
 * ${...} expressions, and any strings inside them, are part of that template's content.
 * A heuristic, not a parser: a / after ) or ] is taken as a division.
 */
export function lexJs(text) {
  const n = text.length;
  const comments = [];
  const strings = [];
  let i = 0;
  let prev = ''; // the last token of code: a punctuator, a word, or 'x' for a literal

  const regexAllowed = () => (WORD.test(prev[0] ?? '') ? REGEX_AFTER.has(prev) : !/^[)\]}]$/.test(prev) && prev !== 'x');
  const quoted = (q) => {
    const start = ++i;
    while (i < n && text[i] !== q && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
    const end = Math.min(i, n);
    if (text[i] === q) i++;
    return { start, end };
  };
  const template = () => {
    const start = ++i;
    while (i < n) {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '`') return { start, end: i++ };
      else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        code(true);
      } else i++;
    }
    return { start, end: n };
  };
  const regex = () => {
    let inClass = false;
    for (i++; i < n && text[i] !== '\n'; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (inClass) inClass = c !== ']';
      else if (c === '[') inClass = true;
      else if (c === '/') {
        i++;
        break;
      }
    }
    while (i < n && /[a-z]/i.test(text[i])) i++;
  };
  function code(inTemplate) {
    let depth = 0;
    while (i < n) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '/') {
        const s = i;
        while (i < n && text[i] !== '\n') i++;
        comments.push([s, i]);
      } else if (c === '/' && text[i + 1] === '*') {
        const s = i;
        const e = text.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
        comments.push([s, i]);
      } else if (c === '"' || c === "'" || c === '`') {
        const r = c === '`' ? template() : quoted(c);
        if (!inTemplate) strings.push(r);
        prev = 'x';
      } else if (c === '/') {
        if (regexAllowed()) {
          regex();
          prev = 'x';
        } else {
          i++;
          prev = '/';
        }
      } else if (WORD.test(c)) {
        const s = i;
        while (i < n && WORD.test(text[i])) i++;
        prev = text.slice(s, i);
      } else {
        if (inTemplate && c === '{') depth++;
        else if (inTemplate && c === '}' && depth-- === 0) {
          i++;
          return;
        }
        if (!/\s/.test(c)) prev = c;
        i++;
      }
    }
  }
  code(false);

  let out = '';
  let at = 0;
  for (const [s, e] of comments) {
    out += text.slice(at, s) + text.slice(s, e).replace(/[^\n]/g, ' ');
    at = e;
  }
  return { code: out + text.slice(at), strings };
}

// ---- raw colours --------------------------------------------------------------

const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi;
const COLOUR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

export function rawColours(css) {
  // Look only at declaration values, so ID selectors such as #add are not colours.
  // Comments, strings and url(...) are blanked first.
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const src = css
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, blank)
    .replace(/\burl\(\s*[^)]*\)/gi, blank);
  const hits = [];
  for (const d of src.matchAll(/(?<=^|[{};])(\s*)(--[\w-]+|-?[a-z][\w-]*)(\s*):([^;{}]*)(?=[;}]|$)/gi)) {
    const valueAt = d.index + d[1].length + d[2].length + d[3].length + 1;
    const value = d[4];
    for (const m of value.matchAll(HEX)) hits.push({ value: m[0], at: valueAt + m.index });
    for (const m of value.matchAll(COLOUR_FN)) {
      let depth = 0;
      let end = m.index;
      for (; end < value.length; end++) {
        if (value[end] === '(') depth++;
        else if (value[end] === ')' && --depth === 0) break;
      }
      hits.push({ value: value.slice(m.index, end + 1).replace(/\s+/g, ' ').trim(), at: valueAt + m.index });
    }
  }
  return hits.sort((a, b) => a.at - b.at);
}

// ---- HTML: inline code and panes -------------------------------------------

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const PANES = ['gc-pane', 'gc-sheet', 'gc-drawer'];
// A <script> the browser runs (and the CSP blocks when inline). Data blocks such as application/json are not run.
const RUNS = (type) => type === '' || /^(?:module|importmap|speculationrules)$|(?:java|ecma|j|live)script/i.test(type);
const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?|\s*\/(?!>))*)\s*(\/?)>/g;
const ATTR = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export function scanHtml(html) {
  const inline = [];
  const panes = [];
  const stack = [];
  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(html))) {
    const [whole, closeName, openName, attrText = '', selfClose] = m;
    if (closeName) {
      const name = closeName.toLowerCase();
      const i = stack.findLastIndex((e) => e.name === name);
      if (i >= 0) stack.length = i;
      continue;
    }
    if (!openName) continue; // comment, doctype, CDATA
    const name = openName.toLowerCase();
    const attrs = new Map();
    for (const a of attrText.matchAll(ATTR)) attrs.set(a[1].toLowerCase(), a[2] ?? a[3] ?? a[4] ?? '');
    const at = m.index;

    if (attrs.has('style')) inline.push({ at, message: `inline style="" on <${name}>: use a class` });
    for (const key of attrs.keys()) if (/^on[a-z]/.test(key)) inline.push({ at, message: `inline ${key}= handler on <${name}>: attach it from a same-origin script` });
    for (const key of ['href', 'src', 'action', 'formaction']) {
      if (/^\s*javascript:/i.test(attrs.get(key) ?? '')) inline.push({ at, message: `javascript: URL in ${key}= on <${name}>` });
    }

    const classes = (attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
    if (classes.includes('gc-btn--primary')) {
      const pane = stack.findLast((e) => e.pane);
      if (pane) pane.pane.primaries.push(at);
    }

    if (RAW_TEXT.has(name) && !selfClose) {
      const close = new RegExp(`</${name}\\s*>`, 'ig');
      close.lastIndex = TAG.lastIndex;
      const end = close.exec(html);
      const body = html.slice(TAG.lastIndex, end ? end.index : html.length);
      TAG.lastIndex = end ? close.lastIndex : html.length;
      if (name === 'style') inline.push({ at, message: '<style> block: move it to a stylesheet' });
      if (name === 'script' && !attrs.has('src') && body.trim() && RUNS((attrs.get('type') ?? '').trim())) {
        inline.push({ at, message: 'inline <script>: move it to a same-origin .js file' });
      }
      continue;
    }

    const kind = PANES.find((p) => classes.includes(p));
    const pane = kind ? { kind, at, primaries: [] } : null;
    if (pane) panes.push(pane);
    if (selfClose || VOID.has(name)) continue;
    stack.push({ name, pane });
  }
  return { inline, panes };
}

// Markup put together from pieces: ' style="…"' or ' onclick="…"' in a string with no tag in it.
const ATTR_PIECE = /(?:^|\s)(style|on[a-z]+)\s*=\s*(?=["'`]|\$\{)/gi;
const SET_ATTR = /\.setAttribute(?:NS)?\(\s*(?:[^,()]*,\s*)??(["'`])(style|on[a-z]+)\1/gi;

/**
 * Markup that JavaScript builds: each top-level string or template literal that holds a tag is read
 * as HTML (inline code, javascript: URLs, panes); a string without a tag is checked for a style= or
 * on*= piece; setAttribute('style' | 'on*', …) calls are reported too. el.style.* and
 * style.setProperty() are CSSOM, which a strict CSP allows, so they are not reported.
 */
export function scanJsMarkup(text, lexed = lexJs(text)) {
  const inline = [];
  const panes = [];
  for (const { start, end } of lexed.strings) {
    // \" -> ' "' keeps every offset, so line numbers stay right, and lets attributes parse.
    const s = text.slice(start, end).replace(/\\(["'`])/g, ' $1');
    // A tag the string leaves open ('<div style="width:' + pct + '%">') is checked as a piece.
    const open = /<[a-zA-Z][^<>]*$/.exec(s);
    if (/<[a-zA-Z]/.test(s)) {
      const r = scanHtml(s);
      for (const h of r.inline) inline.push({ at: start + h.at, message: h.message });
      for (const p of r.panes) panes.push({ ...p, at: start + p.at, primaries: p.primaries.map((a) => start + a) });
    }
    if (open || !/<[a-zA-Z]/.test(s)) {
      const from = open ? open.index : 0;
      for (const m of s.slice(from).matchAll(ATTR_PIECE)) {
        const key = m[1].toLowerCase();
        inline.push({ at: start + from + m.index, message: key === 'style' ? 'inline style="" in a markup string: use a class' : `inline ${key}= handler in a markup string: use addEventListener` });
      }
    }
  }
  for (const m of lexed.code.matchAll(SET_ATTR)) {
    const key = m[2].toLowerCase();
    inline.push({ at: m.index, message: key === 'style' ? "setAttribute('style', …): the CSP blocks it; use a class or el.style" : `setAttribute('${key}', …): the CSP blocks it; use addEventListener` });
  }
  return { inline: inline.sort((a, b) => a.at - b.at), panes };
}

// ---- allow-list ----------------------------------------------------------------

/** The nearest folder at or above `start` with a package.json or .git, looking at most 12 levels up. */
function projectRoot(start) {
  for (let dir = start, n = 0; n <= 12; n++) {
    if (existsSync(join(dir, 'package.json')) || existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
    dir = dirname(dir);
  }
  return null;
}

/** gcds-allow.json in the project root only. One in a scanned folder is not read: it may be served. */
function findAllowFile(root, roots, warnings) {
  const project = projectRoot(root);
  const file = project ? join(project, ALLOW_NAME) : null;
  for (const r of roots) {
    const stray = join(r, ALLOW_NAME);
    if (stray !== file && existsSync(stray)) {
      warnings.push(`${stray} is not read: a scanned folder may be served. Move it to the project root${project ? ` ${project}` : ''}, or pass --allow`);
    }
  }
  return file && existsSync(file) ? file : null;
}

function loadAllow(file, add) {
  const out = { ignore: [], urls: [], colours: [] };
  if (!file) return out;
  const name = ALLOW_NAME;
  let json;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    add('allow-list', name, null, `cannot read ${file}: ${err.message}`);
    return out;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    add('allow-list', name, null, `${file} must hold a JSON object with "ignore", "urls" and "colours" lists`);
    return out;
  }
  for (const key of Object.keys(json)) {
    if (!['ignore', 'urls', 'colours', '$comment'].includes(key)) add('allow-list', name, null, `unknown key "${key}" (expected "ignore", "urls" or "colours")`);
  }
  const list = (key) => (Array.isArray(json?.[key]) ? json[key] : json?.[key] === undefined ? [] : (add('allow-list', name, null, `"${key}" must be a list`), []));
  for (const [i, e] of list('ignore').entries()) {
    if (typeof e === 'string') { add('allow-list', name, null, `ignore[${i}] (${e}) needs a "reason": write { "path": ${JSON.stringify(e)}, "reason": "…" }`); continue; }
    if (!e || typeof e.path !== 'string' || !e.path) { add('allow-list', name, null, `ignore[${i}] needs a "path"`); continue; }
    if (typeof e.reason !== 'string' || !e.reason.trim()) { add('allow-list', name, null, `ignore[${i}] (${e.path}) needs a "reason"`); continue; }
    out.ignore.push({ re: globToRegExp(e.path), label: `ignore[${i}] ${e.path}`, used: false });
  }
  for (const [i, e] of list('urls').entries()) {
    if (!e || typeof e.prefix !== 'string' || !e.prefix) { add('allow-list', name, null, `urls[${i}] needs a "prefix"`); continue; }
    if (typeof e.reason !== 'string' || !e.reason.trim()) { add('allow-list', name, null, `urls[${i}] (${e.prefix}) needs a "reason"`); continue; }
    const base = parseUrl(e.prefix);
    if (!base || !/^(?:https?|wss?):$/.test(base.protocol) || !base.hostname) {
      add('allow-list', name, null, `urls[${i}] (${e.prefix}) must be a full URL with a scheme (https, http, wss or ws) and a host`);
      continue;
    }
    if (base.search || base.hash || base.username || base.password) {
      add('allow-list', name, null, `urls[${i}] (${e.prefix}) must be an origin and a path, without ?, # or a user name`);
      continue;
    }
    // Same origin (scheme, host, port), and the path on a / boundary: an entry for docs.gascity.com
    // allows docs.gascity.com/x but not docs.gascity.com.evil.example/x; the path /ref allows /ref and
    // /ref/x but not /reference. A protocol-relative URL is read with the entry's scheme.
    const path = base.pathname;
    const entry = { label: `urls[${i}] ${e.prefix}`, used: false };
    entry.use = (url) => {
      const u = parseUrl(url.startsWith('//') ? base.protocol + url : url);
      if (!u || u.origin !== base.origin || u.username || u.password) return false;
      const inside = path.endsWith('/') ? u.pathname.startsWith(path) : u.pathname === path || u.pathname.startsWith(path + '/');
      return inside && (entry.used = true);
    };
    out.urls.push(entry);
  }
  const norm = (v) => v.toLowerCase().replace(/\s+/g, '');
  for (const [i, e] of list('colours').entries()) {
    if (!e || typeof e.value !== 'string' || !e.value) { add('allow-list', name, null, `colours[${i}] needs a "value"`); continue; }
    if (typeof e.reason !== 'string' || !e.reason.trim()) { add('allow-list', name, null, `colours[${i}] (${e.value}) needs a "reason"`); continue; }
    if (e.file !== undefined && typeof e.file !== 'string') { add('allow-list', name, null, `colours[${i}] "file" must be a path pattern`); continue; }
    const fileRe = e.file ? globToRegExp(e.file) : null;
    const entry = { label: `colours[${i}] ${e.value}${e.file ? ` in ${e.file}` : ''}`, used: false };
    entry.use = (rel, value) => norm(value) === norm(e.value) && (!fileRe || fileRe.test(rel)) && (entry.used = true);
    out.colours.push(entry);
  }
  return out;
}

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** "legacy/**", "*.min.css", "styles/app.css": paths are relative to the scanned root, with / separators. */
function globToRegExp(pattern) {
  const glob = pattern.replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// ---- files ----------------------------------------------------------------------

function commonParent(paths) {
  let base = paths[0];
  for (const p of paths.slice(1)) while (p !== base && !p.startsWith(base.endsWith(sep) ? base : base + sep)) base = dirname(base);
  return base;
}

function* walk(dir, skip) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (p === skip || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      yield* walk(p, skip);
    } else if (e.isFile()) yield p;
  }
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(relative(base, p).split(sep).join('/'));
  }
  return out;
}

const extOf = (p) => (/\.[^./\\]+$/.exec(p)?.[0] ?? '').toLowerCase();

function lineIndex(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// ---- command line -------------------------------------------------------------

function main(argv) {
  const opts = {};
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log('Usage: node gcds/check.mjs [--root DIR]... [--gcds DIR] [--allow FILE | --no-allow] [--json]\n\n' +
        'Checks this synced Gas City Design System folder against its manifest.json, and the HTML, SVG, CSS and JS\n' +
        `under --root (default: this folder's parent) for remote URLs, raw colours, inline code and more than one\n` +
        'filled gold CTA per pane.\n\n' +
        '  --root DIR    a folder to scan; repeat it to add a server template folder such as src/\n' +
        '  --gcds DIR    the synced folder to check (default: the folder this file is in)\n' +
        `  --allow FILE  the allow-list (default: ${ALLOW_NAME} in the project root); --no-allow reads none\n` +
        '  --json        print the result as JSON\n\n' +
        'Exit 0 = conforms, 1 = problems, 2 = usage error.');
      return 0;
    }
    if (a === '--json') json = true;
    else if (a === '--no-allow') opts.allow = false;
    else if (a === '--root' && argv[i + 1]) (opts.root ??= []).push(argv[++i]);
    else if ((a === '--allow' || a === '--gcds') && argv[i + 1]) opts[a === '--gcds' ? 'gcdsDir' : 'allow'] = argv[++i];
    else {
      console.error(`gcds check: unknown argument ${a} (try --help)`);
      return 2;
    }
  }
  let r;
  try {
    r = check(opts);
  } catch (err) {
    console.error(`gcds check: ${err.message}`);
    return 2;
  }
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }
  // Relative to the working folder when that is shorter to read, else absolute.
  const show = (p) => {
    const rel = relative(process.cwd(), p);
    return rel === '' ? '.' : rel.startsWith('..') ? p : rel;
  };
  const where = r.roots.map(show).join(', ');
  const n = r.scanned;
  console.log(`gcds check: Gas City Design System ${r.version ?? '(unknown version)'}; scanned ${n.html} HTML, ${n.svg} SVG, ${n.css} CSS, ${n.js} JS file(s) under ${where}`);
  if (r.allowFile) console.log(`  allow-list: ${show(r.allowFile)}`);
  if (r.ignored.length) {
    console.log(`  ignored for remote-url and raw-colour (${ALLOW_NAME}): ${r.ignored.length} file(s)`);
    for (const f of r.ignored.slice(0, 20)) console.log(`    ${f}`);
    if (r.ignored.length > 20) console.log(`    … and ${r.ignored.length - 20} more (see --json)`);
  }
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  if (r.ok) console.log('  conforms: no problems found');
  else {
    console.log(`  ${r.problems.length} problem(s):`);
    for (const p of r.problems) console.log(`  - [${p.rule}] ${p.file}${p.line ? `:${p.line}` : ''}  ${p.message}`);
  }
  console.log(`  not covered: ${NOT_COVERED}`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
