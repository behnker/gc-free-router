// Stage 5, Build: the model fills the prepared project (HTML, TypeScript, React,
// three.js and a Rust module compiled to WebAssembly). Each layer is compiled and
// checked on its own, the page is opened in headless Chrome, and the score is a
// pure function of the recorded checks.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHex } from "./colour.mjs";
import { BrowserFailure, launchBrowser } from "./chrome.mjs";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { decodePng } from "./png.mjs";
import { scorecard } from "./scoring.mjs";
import { serveFolder } from "./serve.mjs";
import { plainEnv } from "./sandbox.mjs";
import { findCargo, findChrome, findNpm, run, runSandboxedNode } from "./tools.mjs";
import { importsOf, rustProblems } from "./lex.mjs";

const FIXTURES = fileURLToPath(new URL("../../model-tests/fixtures/", import.meta.url));
export const projectDir = (fixture) => path.join(FIXTURES, fixture.project);
const given = (fixture, rel) => fs.readFileSync(path.join(projectDir(fixture), rel), "utf8");

// ---------- the prompt ----------

// `brief` is the content part: the fixed brief for the scored run, or the model's
// own material for the showcase page.
export function buildBuildPrompt(fixture, brief = defaultBrief(fixture)) {
  const b = fixture.brief;
  return [
    brief,
    "",
    "The prepared project. These files are given and stay as they are:",
    ...fixture.shown_files.flatMap((f) => ["", `=== ${f} ===`, given(fixture, f).trim()]),
    "",
    "Write these six files:",
    ...fixture.model_files.map((f) => `- ${f}: ${b.files[f]}`),
    "",
    "Rules:",
    `- TypeScript files may import only: ${b.imports_allowed.join(", ")}.`,
    "- The page is served from its own folder under a strict policy: default-src 'self'. Nothing from outside that folder loads, and no inline script or style runs.",
    `- It is opened in headless Chrome at ${fixture.limits.viewport.width} by ${fixture.limits.viewport.height}. It must show no console error and no uncaught exception, and every request must succeed.`,
    "- Accessibility: <html lang>, a <title>, exactly one h1, headings without skipped levels, alt text for every image, a name for every link and button, a label for every form field, a <main> landmark, and text contrast of at least 4.5:1 (3:1 for large text).",
    `- Size: dist/main.js at most ${fixture.limits.bundle_bytes.toLocaleString("en-US")} bytes after bundling with three.js and React, the WebAssembly module at most ${fixture.limits.wasm_bytes.toLocaleString("en-US")} bytes, index.html and src/styles.css together at most ${fixture.limits.html_and_css_bytes.toLocaleString("en-US")} bytes.`,
    "- It is checked with: tsc -p tsconfig.json; esbuild src/main.tsx --bundle --minify --format=esm --jsx=automatic --outfile=dist/main.js; cargo build --release --target wasm32-unknown-unknown --offline in rust/.",
    "",
    fileFormatText(fixture.model_files),
  ].join("\n");
}

export function defaultBrief(fixture) {
  const b = fixture.brief;
  return [b.task, "", "Facts (use no other facts, and no number that is not in them):", ...Object.entries(b.facts).map(([id, f]) => `- ${id}: ${f}`)].join("\n");
}

// ---------- static checks ----------

const REMOTE = /(?:^|["'(\s=])(?:https?:)?\/\/[^\s"')]+/i;

export function htmlRules(html, css) {
  if (!String(html ?? "").trim()) return htmlRules("<!-- no index.html -->", css).map((r) => ({ ...r, ok: false }));
  const h = String(html ?? "");
  const c = String(css ?? "");
  const attr = (tag, re) => [...h.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "gi"))].some((m) => re.test(m[0]));
  const scripts = [...h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const urls = [...h.matchAll(/\b(?:src|href|action|poster|srcset|data)\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]);
  const cssUrls = [...c.matchAll(/url\(\s*["']?([^"')]+)/gi)].map((m) => m[1]);
  const outside = (u) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u) && !/^(?:data|blob):/i.test(u) && !u.startsWith("#");
  const upward = (u) => /^\//.test(u) || /(^|\/)\.\.(\/|$)/.test(u);
  return [
    ["doctype", /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype html\s*>/i.test(h)],
    ["html_lang", /<html\b[^>]*\blang\s*=\s*["']?[a-z]{2,}/i.test(h)],
    ["meta_charset", /<meta\b[^>]*\bcharset\s*=\s*["']?utf-8/i.test(h)],
    ["meta_viewport", attr("meta", /\bname\s*=\s*["']?viewport/i)],
    ["title", /<title\b[^>]*>\s*\S[\s\S]*?<\/title\s*>/i.test(h)],
    ["stylesheet_link", attr("link", /\brel\s*=\s*["']?stylesheet/i) && attr("link", /\bhref\s*=\s*["']?(?:\.\/)?src\/styles\.css["'\s>]/i)],
    ["canvas_scene", attr("canvas", /\bid\s*=\s*["']?scene["'\s>]/i)],
    ["div_root", attr("div", /\bid\s*=\s*["']?root["'\s>]/i)],
    ["module_script", scripts.length === 1 && /\btype\s*=\s*["']?module/i.test(scripts[0][1]) && /\bsrc\s*=\s*["']?(?:\.\/)?dist\/main\.js["'\s>]/i.test(scripts[0][1]) && !scripts[0][2].trim()],
    ["no_inline_style_or_handlers", !/<style\b/i.test(h) && !/<[a-z][^>]*\sstyle\s*=/i.test(h) && !/<[a-z][^>]*\son[a-z]+\s*=/i.test(h)],
    ["nothing_outside_in_html", !urls.some((u) => outside(u) || upward(u))],
    ["nothing_outside_in_css", !/@import\b/i.test(c) && !cssUrls.some((u) => outside(u) || upward(u)) && !REMOTE.test(c.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\(\s*["']?(?:data|blob):[^)]*\)/gi, ""))],
  ].map(([rule, ok]) => ({ rule, ok }));
}

// Every module a TypeScript file asks for: see lex.mjs. The bundler's own list of the
// files it read is checked again afterwards.
export { importsOf };

export function importAllowed(spec, allowed) {
  const s = spec.replace(/\.(?:tsx?|jsx?|mjs)$/, "");
  if (/\\|%|\0/.test(s)) return false;
  return allowed.some((a) => (a.endsWith("/*") ? s.startsWith(a.slice(0, -1)) && !s.split("/").includes("..") : s === a));
}

// What lib.rs may not use, found on its tokens (comments and strings taken out).
export const rustBanned = (code) => rustProblems(code);

// ---------- the packages, once per run ----------

// Installs the prepared project's packages into <run>/toolchain/build-v1, never into
// this project. Done once per run; every model of the run uses the same folder. The
// lockfile of the fixture fixes every package, the nested ones too, with its hash
// (npm ci); install scripts do not run; npm gets a plain environment and no ~/.npmrc.
export async function ensureToolchain(runDir, fixture, { npm = findNpm(), timeoutMs = 600_000 } = {}) {
  const dir = path.join(runDir, "toolchain", fixture.id);
  const done = path.join(dir, "installed.json");
  const pkg = given(fixture, "package.json");
  const lock = given(fixture, "package-lock.json");
  try {
    const info = JSON.parse(fs.readFileSync(done, "utf8"));
    if (info.package_json === pkg && info.lockfile_sha256 === sha256(lock) && fs.existsSync(path.join(dir, "node_modules"))) return { dir, ...info };
  } catch { /* not yet */ }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), pkg);
  fs.writeFileSync(path.join(dir, "package-lock.json"), lock);
  fs.writeFileSync(path.join(dir, "user.npmrc"), "");
  fs.writeFileSync(path.join(dir, "global.npmrc"), "");
  const env = plainEnv(dir, {
    PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
    NPM_CONFIG_USERCONFIG: path.join(dir, "user.npmrc"), NPM_CONFIG_GLOBALCONFIG: path.join(dir, "global.npmrc"),
    npm_config_cache: path.join(os.homedir(), ".npm"), npm_config_ignore_scripts: "true", npm_config_update_notifier: "false",
  });
  const r = await run(npm, ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, timeoutMs, env });
  if (r.code !== 0) return { dir, failed: `npm ci failed${r.timedOut ? " (time limit)" : ""}: ${(r.err || r.out).slice(-500)}` };
  const wrong = lockMismatch(dir, lock);
  if (wrong.length) return { dir, failed: `the installed packages differ from the lockfile: ${wrong.slice(0, 5).join("; ")}` };
  const versions = Object.fromEntries(Object.keys(JSON.parse(pkg).devDependencies).map((name) => {
    try {
      return [name, JSON.parse(fs.readFileSync(path.join(dir, "node_modules", name, "package.json"), "utf8")).version];
    } catch {
      return [name, null];
    }
  }));
  const info = { package_json: pkg, lockfile_sha256: sha256(lock), versions, installed_at: new Date().toISOString() };
  fs.writeFileSync(done, JSON.stringify(info, null, 2));
  return { dir, ...info };
}

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

// Every package of the lockfile is installed at its version, and nothing else is.
export function lockMismatch(dir, lockText) {
  const lock = JSON.parse(lockText);
  const wrong = [];
  const wanted = Object.entries(lock.packages || {}).filter(([k]) => k.startsWith("node_modules/"));
  for (const [rel, info] of wanted) {
    let got = null;
    try {
      got = JSON.parse(fs.readFileSync(path.join(dir, rel, "package.json"), "utf8")).version;
    } catch { /* missing */ }
    // optional packages for other systems are not installed here
    if (got === null && info.optional) continue;
    if (got !== info.version) wrong.push(`${rel.slice(13)} ${got ?? "missing"}, the lockfile has ${info.version}`);
  }
  const known = new Set(wanted.map(([k]) => k));
  const walk = (base) => {
    let names = [];
    try {
      names = fs.readdirSync(path.join(dir, base));
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith(".")) continue;
      if (n.startsWith("@")) {
        for (const m of fs.readdirSync(path.join(dir, base, n))) check(`${base}/${n}/${m}`);
      } else check(`${base}/${n}`);
    }
  };
  const check = (rel) => {
    if (!known.has(rel)) wrong.push(`${rel.slice(13)} is installed but not in the lockfile`);
    else walk(`${rel}/node_modules`);
  };
  walk("node_modules");
  return wrong;
}

// ---------- the page in headless Chrome ----------

// Runs in the page. The accessibility rules of the fixture, and what the page reports.
const PAGE_CHECK = `(() => {
  const out = { lang: [], title: [], one_h1: [], heading_order: [], img_alt: [], control_names: [], form_labels: [], main_landmark: [], text_contrast: [] };
  const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0; };
  if (!(document.documentElement.getAttribute("lang") || "").trim()) out.lang.push("the html element has no lang");
  if (!document.title.trim()) out.title.push("the page has no title");
  const h1 = [...document.querySelectorAll("h1")].filter(visible);
  if (h1.length !== 1) out.one_h1.push(h1.length + " visible h1 elements");
  let last = 0;
  for (const h of document.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    const n = Number(h.tagName[1]);
    if (last && n > last + 1) out.heading_order.push("h" + n + " after h" + last + ": " + h.textContent.trim().slice(0, 60));
    last = n;
  }
  for (const img of document.querySelectorAll("img")) if (!img.hasAttribute("alt")) out.img_alt.push((img.getAttribute("src") || "").slice(-60));
  const textOfIds = (ids) => ids.split(/\\s+/).map((id) => (document.getElementById(id) || {}).textContent || "").join(" ").trim();
  const nameOf = (el) => (el.getAttribute("aria-label") || "").trim() || textOfIds(el.getAttribute("aria-labelledby") || "") || el.textContent.trim() || (el.getAttribute("title") || "").trim() || [...el.querySelectorAll("img[alt]")].map((i) => i.alt).join(" ").trim();
  for (const el of document.querySelectorAll("a[href],button,[role=button],[role=link]")) if (visible(el) && !nameOf(el)) out.control_names.push(el.outerHTML.slice(0, 80));
  for (const el of document.querySelectorAll("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]),select,textarea")) {
    const labelled = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest("label") || (el.getAttribute("aria-label") || "").trim() || textOfIds(el.getAttribute("aria-labelledby") || "");
    if (!labelled) out.form_labels.push(el.outerHTML.slice(0, 80));
  }
  if (!document.querySelector("main,[role=main]")) out.main_landmark.push("no main landmark");
  const rgba = (v) => { const m = /^rgba?\\(\\s*([\\d.]+)[ ,]+([\\d.]+)[ ,]+([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+%?))?\\s*\\)$/.exec(v); if (!m) return null; const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]); return [Number(m[1]), Number(m[2]), Number(m[3]), a]; };
  const ch = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  const mix = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  let judged = 0;
  let unjudged = 0;
  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el) || !["", "visible"].includes(getComputedStyle(el).visibility)) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    if (!text) continue;
    const s = getComputedStyle(el);
    const fg = rgba(s.color);
    const layers = [];
    let unknown = !fg;
    let opaque = null;
    for (let a = el; a && !unknown; a = a.parentElement) {
      const as = getComputedStyle(a);
      if (as.backgroundImage && as.backgroundImage !== "none") { unknown = true; break; }
      const bg = rgba(as.backgroundColor);
      if (!bg) { unknown = true; break; }
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) { opaque = a; break; }
    }
    // only the page itself behind the text: a canvas, image or video in between hides it
    if (!unknown && (!opaque || opaque === document.body || opaque === document.documentElement)) {
      const r = el.getBoundingClientRect();
      const under = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      unknown = under.some((u) => ["CANVAS", "IMG", "VIDEO", "SVG"].includes(u.tagName.toUpperCase()));
      if (!opaque) layers.push([255, 255, 255, 1]);
    }
    if (unknown) { unjudged += 1; continue; }
    let bg = layers[layers.length - 1];
    for (let i = layers.length - 2; i >= 0; i -= 1) bg = mix(layers[i], bg);
    const color = mix(fg, bg);
    const [hi, lo] = [lum(color), lum(bg)].sort((x, y) => y - x);
    const ratio = (hi + 0.05) / (lo + 0.05);
    const px = parseFloat(s.fontSize);
    const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
    judged += 1;
    if (ratio < (large ? 3 : 4.5)) out.text_contrast.push(ratio.toFixed(2) + ":1 at " + Math.round(px) + "px: " + text.slice(0, 50));
  }
  const r = window.__pageReport || null;
  const canvas = document.getElementById("scene");
  const rect = canvas ? canvas.getBoundingClientRect() : null;
  return {
    rules: out, judged, unjudged, report: r,
    h1: [...document.querySelectorAll("h1")].map((h) => h.textContent.trim()),
    text: document.body ? document.body.innerText : "",
    canvas: rect ? { x: Math.max(0, rect.left), y: Math.max(0, rect.top), width: rect.width, height: rect.height } : null,
  };
})()`;

// Whether the canvas part of a screenshot shows more than one flat colour.
export function canvasIsFlat(png, area) {
  if (!area || area.width < 2 || area.height < 2) return true;
  const { width, height, data } = decodePng(png);
  const x0 = Math.floor(Math.min(area.x, width - 1));
  const y0 = Math.floor(Math.min(area.y, height - 1));
  const x1 = Math.min(width, Math.ceil(area.x + area.width));
  const y1 = Math.min(height, Math.ceil(area.y + area.height));
  const lo = [255, 255, 255];
  const hi = [0, 0, 0];
  for (let y = y0; y < y1; y += 4) {
    for (let x = x0; x < x1; x += 4) {
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        lo[c] = Math.min(lo[c], data[o + c]);
        hi[c] = Math.max(hi[c], data[o + c]);
      }
    }
  }
  return Math.max(...hi.map((h, c) => h - lo[c])) < 12;
}

export async function checkPage(folder, fixture, { chrome = findChrome(), screenshotFile } = {}) {
  const server = await serveFolder(folder);
  let browser;
  try {
    browser = await launchBrowser({ chrome });
    const { width, height } = fixture.limits.viewport;
    const page = await browser.newPage({ width, height, origin: server.origin });
    let loadError = null;
    try {
      await page.goto(`${server.origin}/index.html`, { timeoutMs: fixture.limits.seconds_page_ready * 1000 });
    } catch (err) {
      loadError = err.message;
    }
    const ready = !loadError && (await page.waitFor("window.__pageReport && window.__pageReport.ready === true", { timeoutMs: fixture.limits.seconds_page_ready * 1000 }));
    let found = null;
    let shot = null;
    try {
      found = await page.evaluate(PAGE_CHECK);
      shot = await page.screenshot();
      if (screenshotFile) fs.writeFileSync(screenshotFile, shot);
    } catch (err) {
      loadError ??= err.message;
    }
    // late errors of the first frames are part of loading
    await new Promise((r) => setTimeout(r, 300));
    if (page.refused.some((r) => r.startsWith("Document "))) loadError ??= "the page tried to leave its own address";
    return {
      ready: Boolean(ready), loadError, consoleErrors: page.consoleErrors, exceptions: page.exceptions, failed: page.failed, outside: page.outside, refused: page.refused,
      report: found?.report || null, rules: found?.rules || null, judged: found?.judged ?? 0, unjudged: found?.unjudged ?? 0,
      h1: found?.h1 || [], text: (found?.text || "").slice(0, 20000), canvasFlat: shot ? canvasIsFlat(shot, found?.canvas) : true,
    };
  } finally {
    try {
      await browser?.close();
    } finally {
      await server.close();
    }
  }
}

// ---------- all checks of one answer ----------

const tail = (r) => `${r.timedOut ? "stopped after the time limit. " : ""}${(r.err || r.out || "").trim().split("\n").slice(0, 25).join("\n")}`.slice(0, 3000);

const copyDir = (from, to) => fs.cpSync(from, to, { recursive: true });

// Builds the project in `workDir` and records every check. The tools can be replaced
// in tests: { tsc, bundle, cargo, wasmCheck, page }, each async, with the results below.
export async function checkBuild(answerText, fixture, { workDir, toolchain, tools = {} } = {}) {
  const parsed = filesInAnswer(answerText, fixture.model_files);
  const f = parsed.files;
  const checks = { parsed: { missing: parsed.missing, unknown: parsed.unknown, formatFollowed: parsed.formatFollowed } };
  const dir = path.join(workDir, "project");
  fs.rmSync(dir, { recursive: true, force: true });
  copyDir(projectDir(fixture), dir);
  for (const [rel, text] of Object.entries(f)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  if (toolchain?.dir) fs.symlinkSync(path.join(toolchain.dir, "node_modules"), path.join(dir, "node_modules"), "dir");

  checks.html = htmlRules(f["index.html"], f["src/styles.css"]);

  const tsFiles = fixture.model_files.filter((p) => /\.tsx?$/.test(p));
  const badImports = tsFiles.flatMap((p) => importsOf(f[p]).filter((s) => !importAllowed(s, fixture.brief.imports_allowed)).map((s) => `${p}: ${s}`));
  checks.imports = { bad: badImports };
  const t = { tsc: runTsc, bundle: runBundle, cargo: runCargo, wasmCheck: runWasmCheck, page: (d) => checkPage(d, fixture, { screenshotFile: path.join(workDir, "screenshot.png") }), ...tools };

  if (badImports.length) {
    checks.tsc = { ok: false, skipped: `imports that are not allowed: ${badImports.join("; ")}` };
    checks.bundle = { ok: false, skipped: "imports that are not allowed" };
  } else {
    checks.tsc = await t.tsc(dir, fixture);
    checks.bundle = await t.bundle(dir, fixture);
  }

  const banned = rustBanned(f["rust/src/lib.rs"]);
  if (!f["rust/src/lib.rs"]) checks.cargo = { ok: false, skipped: "no rust/src/lib.rs" };
  else if (banned.length) checks.cargo = { ok: false, skipped: `lib.rs uses ${banned.join(", ")}` };
  else checks.cargo = await t.cargo(dir, fixture);
  const wasm = path.join(dir, "dist", "contrast.wasm");
  checks.wasm = checks.cargo.ok ? await t.wasmCheck(wasm, fixture) : { ok: false, skipped: "the Rust module was not built" };
  fs.writeFileSync(path.join(dir, "dist", "build-info.json"), JSON.stringify({ wasm: checks.cargo.ok && fs.existsSync(wasm) }));

  const size = (rel) => (fs.existsSync(path.join(dir, rel)) ? fs.statSync(path.join(dir, rel)).size : null);
  checks.sizes = { bundle: checks.bundle.ok ? size("dist/main.js") : null, wasm: checks.cargo.ok ? size("dist/contrast.wasm") : null, html_and_css: (f["index.html"] ? Buffer.byteLength(f["index.html"]) : 0) + (f["src/styles.css"] ? Buffer.byteLength(f["src/styles.css"]) : 0) };
  try {
    checks.page = checks.bundle.ok ? await t.page(dir) : { skipped: "no bundle" };
  } catch (err) {
    if (!(err instanceof BrowserFailure)) throw err;
    // the browser itself failed, not the page: no score
    checks.page = { browserFailure: err.message };
  }
  checks.projectDir = dir;
  return checks;
}

// tsc, esbuild and cargo run in the box (sandbox.mjs): they see the project (read-write)
// and the toolchain (read-only), and no other file of the user; they get a plain
// environment (no token, no key, no GC_* variable) and no network.
const toolBox = (dir, extra = []) => ({ keep: [{ path: dir, write: true }, ...extra.map((p) => ({ path: p, write: false }))] });
const packagesDir = (dir) => {
  try {
    return fs.realpathSync(path.join(dir, "node_modules"));
  } catch {
    return null;
  }
};
const nodeEnv = (dir) => plainEnv(dir, { PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin` });

async function runTsc(dir, fixture) {
  const r = await run(process.execPath, [path.join(dir, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json", "--pretty", "false"], {
    cwd: dir, timeoutMs: fixture.limits.seconds_tsc * 1000, env: nodeEnv(dir), box: toolBox(dir, [packagesDir(dir)].filter(Boolean)),
  });
  if (r.boxMissing) return { ok: false, tool_missing: r.err };
  return { ok: r.code === 0 && !r.timedOut, errors: r.code === 0 ? "" : tail({ ...r, err: r.out || r.err }) };
}

// The files the bundle read, from esbuild's own record: each must be in src/ or among
// the installed packages. Anything else (an absolute path, a file above the project)
// fails the bundle, and the bundle is removed so that no page is made of it.
export function bundleInputsOutside(dir, meta) {
  const roots = [path.join(dir, "src"), packagesDir(dir)].filter(Boolean).map((r) => {
    try {
      return fs.realpathSync(r);
    } catch {
      return r;
    }
  });
  const out = [];
  for (const key of Object.keys(meta?.inputs || {})) {
    const file = path.resolve(dir, key.replace(/^file:/, ""));
    // the real place of the file, or of the nearest folder above it that exists
    let real = file;
    for (let up = file, rest = ""; ; rest = path.join(path.basename(up), rest), up = path.dirname(up)) {
      try {
        real = path.join(fs.realpathSync(up), rest);
        break;
      } catch {
        if (up === path.dirname(up)) break;
      }
    }
    if (!roots.some((r) => real === r || real.startsWith(`${r}${path.sep}`))) out.push(key);
  }
  return out;
}

async function runBundle(dir, fixture) {
  const meta = path.join(dir, "dist", "meta.json");
  const r = await run(path.join(dir, "node_modules", ".bin", "esbuild"), ["src/main.tsx", "--bundle", "--minify", "--format=esm", "--jsx=automatic", "--target=es2022", "--outfile=dist/main.js", `--metafile=${meta}`, "--log-level=error"], {
    cwd: dir, timeoutMs: fixture.limits.seconds_bundle * 1000, env: nodeEnv(dir), box: toolBox(dir, [packagesDir(dir)].filter(Boolean)),
  });
  if (r.boxMissing) return { ok: false, tool_missing: r.err };
  const out = path.join(dir, "dist", "main.js");
  if (r.code !== 0 || r.timedOut || !fs.existsSync(out)) return { ok: false, errors: tail(r) };
  let inputs;
  try {
    inputs = JSON.parse(fs.readFileSync(meta, "utf8"));
  } catch {
    fs.rmSync(out, { force: true });
    return { ok: false, errors: "esbuild left no record of the files it read" };
  }
  const outside = bundleInputsOutside(dir, inputs);
  if (outside.length) {
    fs.rmSync(out, { force: true });
    return { ok: false, errors: `the bundle read files outside src/ and the packages: ${outside.slice(0, 5).join(", ")}`, outside };
  }
  return { ok: true, errors: "" };
}

// Where cargo keeps its toolchain: CARGO_HOME is the folder above cargo's bin/.
const rustHomes = (cargo) => {
  const cargoHome = process.env.GC_MODEL_TEST_CARGO_HOME || path.dirname(path.dirname(cargo));
  const rustupHome = process.env.RUSTUP_HOME || path.join(os.homedir(), ".rustup");
  return { cargoHome, rustupHome };
};

async function runCargo(dir, fixture) {
  const cargo = findCargo();
  if (!cargo) return { ok: false, tool_missing: "cargo" };
  const rustDir = path.join(dir, "rust");
  const target = path.join(rustDir, "target");
  const { cargoHome, rustupHome } = rustHomes(cargo);
  const r = await run(cargo, ["build", "--release", "--target", "wasm32-unknown-unknown", "--offline", "--quiet"], {
    cwd: rustDir, timeoutMs: fixture.limits.seconds_cargo * 1000,
    env: plainEnv(dir, { PATH: `${path.dirname(cargo)}:/usr/bin:/bin`, CARGO_HOME: cargoHome, RUSTUP_HOME: rustupHome, CARGO_TARGET_DIR: target, CARGO_TERM_COLOR: "never" }),
    box: toolBox(dir, [cargoHome, rustupHome]),
  });
  if (r.boxMissing) return { ok: false, tool_missing: r.err };
  const built = path.join(target, "wasm32-unknown-unknown", "release", "contrast.wasm");
  if (r.code !== 0 || r.timedOut || !fs.existsSync(built)) return { ok: false, errors: tail(r) };
  fs.copyFileSync(built, path.join(dir, "dist", "contrast.wasm"));
  return { ok: true };
}

const WASM_CHECK = `import fs from "node:fs";
const pairs = JSON.parse(process.argv[2]);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(new URL("./contrast.wasm", import.meta.url)), {});
const f = instance.exports.contrast_milli;
if (typeof f !== "function") { console.log(JSON.stringify({ error: "contrast_milli is not exported" })); process.exit(0); }
console.log(JSON.stringify({ values: pairs.map(([a, b]) => f(a, b) >>> 0) }));
`;

async function runWasmCheck(wasmFile, fixture) {
  const dir = path.join(path.dirname(path.dirname(wasmFile)), "wasm-check");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(wasmFile, path.join(dir, "contrast.wasm"));
  fs.writeFileSync(path.join(dir, "check.mjs"), WASM_CHECK);
  const pairs = fixture.rust_samples.map((s) => [parseInt(s.foreground.slice(1), 16), parseInt(s.background.slice(1), 16)]);
  const r = await runSandboxedNode(dir, ["check.mjs", JSON.stringify(pairs)], { timeoutMs: 10_000 });
  if (r.boxMissing) return { ok: false, tool_missing: r.err };
  try {
    const out = JSON.parse(r.out.trim().split("\n").at(-1));
    if (out.error) return { ok: false, errors: out.error };
    return { ok: true, values: out.values };
  } catch {
    return { ok: false, errors: tail(r) || "no result" };
  }
}

// The real tools, for tests that run them one at a time.
export const buildTools = { runTsc, runBundle, runCargo, runWasmCheck };

// ---------- the score ----------

export function scoreBuild(checks, fixture) {
  const card = scorecard(fixture.scoring.points);
  const wanted = fixture.model_files;
  const present = wanted.filter((f) => !checks.parsed.missing.includes(f));
  card.add("files_present", present.length / wanted.length, { reason: `${present.length} of ${wanted.length} files`, missing: checks.parsed.missing });
  const html = checks.html || [];
  const met = html.filter((r) => r.ok).length;
  card.add("html_valid", html.length ? met / html.length : 0, { reason: `${met} of ${html.length} rules met`, broken: html.filter((r) => !r.ok).map((r) => r.rule) });
  const step = (c, done) => (c?.ok ? done : c?.skipped ? `not compiled: ${c.skipped}` : `failed: ${String(c?.errors || "no result").slice(0, 600)}`);
  card.add("typescript_compiles", checks.tsc?.ok ? 1 : 0, { reason: step(checks.tsc, "tsc ends without an error") });
  card.add("bundle_builds", checks.bundle?.ok ? 1 : 0, { reason: step(checks.bundle, "esbuild ends without an error") });
  card.add("rust_compiles", checks.cargo?.ok ? 1 : 0, { reason: step(checks.cargo, "cargo builds the WebAssembly module") });
  if (!checks.wasm?.ok) card.add("rust_correct", 0, { reason: checks.wasm?.skipped || `the module did not run: ${checks.wasm?.errors || "no result"}` });
  else {
    const right = fixture.rust_samples.filter((s, i) => Math.abs(Number(checks.wasm.values[i]) - s.milli) <= 1).length;
    card.add("rust_correct", right / fixture.rust_samples.length, {
      reason: `${right} of ${fixture.rust_samples.length} values right`,
      wrong: fixture.rust_samples.map((s, i) => ({ ...s, given: checks.wasm.values[i] })).filter((s) => Math.abs(Number(s.given) - s.milli) > 1),
    });
  }

  const p = checks.page || {};
  if (p.skipped || p.browserFailure) {
    for (const item of ["page_loads", "react_renders", "three_renders", "accessibility"]) card.add(item, 0, { reason: `the page was not opened: ${p.skipped || p.browserFailure}` });
  } else {
    const problems = [
      ...(p.loadError ? [`not loaded: ${p.loadError}`] : []), ...(p.ready ? [] : ["did not report ready"]),
      ...(p.consoleErrors || []).map((e) => `console error: ${e}`), ...(p.exceptions || []).map((e) => `uncaught: ${e}`),
      ...(p.failed || []).map((e) => `request failed: ${e}`), ...(p.outside || []).map((u) => `request outside its address: ${u}`),
      ...(p.refused || []).map((u) => `refused: ${u}`),
    ];
    card.add("page_loads", problems.length ? 0 : 1, { reason: problems.length ? problems.slice(0, 8).join("; ") : "loads and reports ready, no error, no request outside", problems });
    const r = p.report || {};
    const headings = Array.isArray(r.headings) ? r.headings : [];
    const text = String(p.text || "");
    const shown = headings.filter((h) => text.includes(String(h).trim()));
    const h1 = p.h1 || [];
    const reactOk = r.react === "ok" && h1.length === 1 && h1[0] === String(r.title ?? "").trim() && headings.length > 0 && shown.length === headings.length;
    card.add("react_renders", reactOk ? 1 : 0, {
      reason: reactOk ? "one h1 with the title, every section heading on the page" : r.react !== "ok" ? `React failed: ${r.reactError || "no report"}` : `${h1.length} h1, ${shown.length} of ${headings.length} section headings shown`,
    });
    const threeOk = r.scene === "ok" && r.webgl === true && !p.canvasFlat;
    card.add("three_renders", threeOk ? 1 : 0, { reason: threeOk ? "the scene draws into a WebGL canvas" : r.scene !== "ok" ? `scene: ${r.scene || "no report"}${r.sceneError ? `, ${r.sceneError}` : ""}` : !r.webgl ? "no WebGL context" : "the canvas shows one flat colour" });
    if (!p.rules) card.add("accessibility", 0, { reason: "the page could not be checked" });
    else {
      const broken = fixture.accessibility_rules.filter((rule) => (p.rules[rule] || []).length);
      card.add("accessibility", Math.max(0, 10 - 2 * broken.length) / 10, {
        reason: broken.length ? `${broken.length} rules broken: ${broken.join(", ")}` : `no rule broken (${p.judged} texts judged for contrast, ${p.unjudged} over the canvas or an image)`,
        broken: Object.fromEntries(broken.map((rule) => [rule, p.rules[rule].slice(0, 5)])),
      });
    }
  }
  const s = checks.sizes || {};
  const L = fixture.limits;
  const sizeOk = s.bundle !== null && s.bundle <= L.bundle_bytes && s.wasm !== null && s.wasm <= L.wasm_bytes && s.html_and_css <= L.html_and_css_bytes;
  card.add("size", sizeOk ? 1 : 0, { reason: `bundle ${s.bundle ?? "missing"} of ${L.bundle_bytes}, wasm ${s.wasm ?? "missing"} of ${L.wasm_bytes}, html and css ${s.html_and_css} of ${L.html_and_css_bytes} bytes` });
  return card.result({ format_not_followed: !checks.parsed.formatFollowed });
}

// A check that could not be made because a tool is missing or broke: no score.
export function buildToolProblem(checks) {
  for (const [name, c] of [["cargo", checks.cargo], ["tsc", checks.tsc], ["bundle", checks.bundle], ["wasm", checks.wasm]]) {
    // the name of a tool, or why the sandbox did not start
    if (c?.tool_missing) return `${name}: ${c.tool_missing}${/\s/.test(c.tool_missing) ? "" : " is missing"}`;
  }
  if (checks.page?.browserFailure) return `headless Chrome: ${checks.page.browserFailure}`;
  return null;
}
