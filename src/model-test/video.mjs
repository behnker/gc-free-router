// Stage 8, Release video: a storyboard plus animated scenes as one HTML page. The
// runner renders every frame in headless Chrome and makes an MP4 with ffmpeg. The
// checks read the page at the middle of each scene, and the score is a pure
// function of what they recorded.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BrowserFailure, TimeLimit, launchBrowser, othersShare } from "./chrome.mjs";
import { contrastRatio, over, parseCssColour } from "./colour.mjs";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { extractFirstJsonObject, isObject, normText, stripOuterFence } from "./normalize.mjs";
import { decodePng } from "./png.mjs";
import { validate } from "./schema.mjs";
import { numbersOutside, scorecard } from "./scoring.mjs";
import { serveFolder } from "./serve.mjs";
import { findChrome, findFfmpeg, run } from "./tools.mjs";
import { GCDS_DIR } from "./card.mjs";

// The Gas City fonts, put next to every video page so that it is drawn in Gas City type.
export function gcdsFontsMissing(gcds = GCDS_DIR) {
  return fs.existsSync(path.join(gcds, "fonts.css")) && fs.existsSync(path.join(gcds, "fonts")) ? null : `the Gas City fonts are missing: ${path.join(gcds, "fonts.css")}`;
}
export function copyGcdsFonts(dir, gcds = GCDS_DIR) {
  const missing = gcdsFontsMissing(gcds);
  if (missing) throw new Error(missing);
  fs.mkdirSync(path.join(dir, "gcds"), { recursive: true });
  fs.copyFileSync(path.join(gcds, "fonts.css"), path.join(dir, "gcds", "fonts.css"));
  fs.cpSync(path.join(gcds, "fonts"), path.join(dir, "gcds", "fonts"), { recursive: true });
}

// The video page is ours to render, so its own inline CSS and script may run; it still reaches nothing outside.
export const VIDEO_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export const defaultVideoBrief = (fixture) => [fixture.brief.task, "", "Facts (use no other facts, and no number that is not in them):", ...Object.entries(fixture.brief.facts).map(([id, f]) => `- ${id}: ${f}`)].join("\n");
export const videoSourceText = (fixture) => Object.values(fixture.brief.facts).join("\n");

export function buildVideoPrompt(fixture, brief = defaultVideoBrief(fixture)) {
  return [
    brief,
    "",
    `The video is ${fixture.duration_seconds.min} to ${fixture.duration_seconds.max} seconds long, made of 4 to 8 scenes, with moving graphics and text only: no footage, no photos, no sound.`,
    "",
    "storyboard.json is one JSON object, valid against this JSON Schema:",
    JSON.stringify(fixture.storyboard_schema, null, 2),
    "",
    "video.html:",
    ...fixture.page_contract.map((r) => `- ${r}`),
    "- Do not show fact ids, and show no number that is not in the material above.",
    "",
    fileFormatText(fixture.files),
  ].join("\n");
}

// A seek that only waits (for a timer, for something that never comes) is the page's own
// fault, also on a busy host: the page says so itself, after the limit.
const SEEK = (t, limitMs) => `(async () => {
  const t = ${Number(t)};
  if (typeof window.seek === "function") {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error("window.seek was still waiting after ${limitMs / 1000} s")), ${Number(limitMs)}); });
    // when Chrome stops this script inside the seek, the timer is left behind: its error is then nobody's
    late.catch(() => {});
    try { await Promise.race([window.seek(t), late]); } finally { clearTimeout(timer); }
  }
  if (document.fonts) await document.fonts.ready;
  for (const a of document.getAnimations()) { try { a.pause(); a.currentTime = t * 1000; } catch (e) {} }
  await new Promise((r) => requestAnimationFrame(() => r()));
  return true;
})()`;

const HIDE_TEXT = `(() => {
  const s = document.createElement("style");
  s.id = "__gc_hide_text";
  s.textContent = "*, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; -webkit-text-stroke-width: 0 !important; text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important; }";
  document.documentElement.appendChild(s);
  return new Promise((r) => requestAnimationFrame(() => r(true)));
})()`;
const SHOW_TEXT = `(() => { document.getElementById("__gc_hide_text")?.remove(); return true; })()`;

// Runs at one moment in the judge's own world of the page (Page.createIsolatedWorld),
// where the page's JavaScript cannot reach: every visible text (its line boxes, size,
// colour, first font, and the box that clips it), every box that paints something
// (background, border, picture, shape), the boxes drawn above each text line and those
// hidden behind the text's own background, and the font faces that loaded. Nothing is
// judged here; layoutProblems and fontProblems judge it in Node. The text elements are
// kept in __gcJudgeItems for drawnFonts.
function probePage(sceneId) {
  const scene = document.querySelector('[data-scene="' + CSS.escape(sceneId) + '"]');
  const opacityOf = (el) => { let o = 1; for (let a = el; a; a = a.parentElement) o *= Number(getComputedStyle(a).opacity); return o; };
  const shown = (el) => {
    const s = getComputedStyle(el); const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility === "visible" && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && opacityOf(el) > 0.1;
  };
  const all = [...document.querySelectorAll("body *")];
  const index = new Map(all.map((e, i) => [e, i]));
  const chainOf = (el) => { const c = []; for (let a = el; a && index.has(a); a = a.parentElement) c.push(index.get(a)); return c; };
  const box = (r) => ({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top });
  const clips = (a) => { const s = getComputedStyle(a); return /hidden|clip|auto|scroll/.test(s.overflowX + s.overflowY); };
  const describe = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
  // the part of the frame where an element's content can be seen: cut by every box that
  // clips it (from `from` up), and by the frame; and the boxes that cut it
  const clipOf = (from) => {
    let l = 0; let t = 0; let rr = innerWidth; let b = innerHeight; const by = [];
    for (let a = from; a && a !== document.documentElement; a = a.parentElement) {
      if (clips(a)) {
        const c = a.getBoundingClientRect();
        l = Math.max(l, c.left); t = Math.max(t, c.top); rr = Math.min(rr, c.right); b = Math.min(b, c.bottom);
        by.push(describe(a));
      }
    }
    return { x: l, y: t, width: Math.max(0, rr - l), height: Math.max(0, b - t), by };
  };
  // the part of an element that can be seen
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    const c = clipOf(el.parentElement);
    const l = Math.max(c.x, r.left); const t = Math.max(c.y, r.top); const rr = Math.min(c.x + c.width, r.right); const b = Math.min(c.y + c.height, r.bottom);
    return rr > l && b > t ? { x: l, y: t, width: rr - l, height: b - t } : null;
  };
  const alpha = (c) => {
    if (!c || c === "transparent") return 0;
    const m = /^rgba?\(([^)]*)\)$/.exec(c);
    if (!m) return 1;
    const p = m[1].split(/[\s,/]+/).filter(Boolean);
    return p.length > 3 ? parseFloat(p[3]) : 1;
  };
  // what an element paints, and whether it draws a line along its edge (a border or a stroke)
  const paints = (el) => {
    const s = getComputedStyle(el);
    if (typeof SVGGeometryElement !== "undefined" && el instanceof SVGGeometryElement) {
      const fill = s.fill !== "none" && alpha(s.fill) > 0.05;
      const stroke = s.stroke !== "none" && alpha(s.stroke) > 0.05 && parseFloat(s.strokeWidth) > 0;
      return fill || stroke ? { kind: "shape", edge: stroke } : null;
    }
    const edge = ["Top", "Right", "Bottom", "Left"].some((k) => parseFloat(s["border" + k + "Width"]) > 0 && s["border" + k + "Style"] !== "none" && alpha(s["border" + k + "Color"]) > 0.05);
    if (["IMG", "CANVAS", "VIDEO"].includes(el.tagName)) return { kind: "picture", edge };
    if (alpha(s.backgroundColor) > 0.05 || (s.backgroundImage && s.backgroundImage !== "none")) return { kind: "background", edge };
    return edge ? { kind: "border", edge } : null;
  };
  const opaqueBackground = (el) => { const s = getComputedStyle(el); return alpha(s.backgroundColor) >= 0.95 && (!s.backgroundImage || s.backgroundImage === "none"); };
  const firstFamily = (list) => (String(list).match(/"[^"]*"|'[^']*'|[^,]+/g) || [""])[0].trim().replace(/^["']|["']$/g, "");
  const meets = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
  const core = (r) => ({ x: r.x + 2, y: r.y + r.height * 0.2, width: Math.max(0, r.width - 4), height: r.height * 0.6 });

  // hit testing must see every element, also those that let the pointer through
  const hit = document.createElement("style");
  hit.textContent = "* { pointer-events: auto !important; }";
  document.documentElement.appendChild(hit);
  const items = [];
  const painted = [];
  const textEls = [];
  const paintedEls = [];
  try {
    for (const el of all) {
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(el.tagName)) continue;
      if (!shown(el)) continue;
      const paint = paints(el);
      if (paint) {
        const r = visibleRect(el);
        if (r && r.width >= 2 && r.height >= 2 && painted.length < 300) { painted.push({ idx: index.get(el), chain: chainOf(el), ...paint, desc: describe(el), rect: r }); paintedEls.push(el); }
      }
      const nodes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
      if (!nodes.length) continue;
      let all1 = null;
      const lines = [];
      for (const n of nodes) {
        const range = document.createRange();
        range.selectNodeContents(n);
        const b = range.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        all1 = all1 ? { l: Math.min(all1.l, b.left), t: Math.min(all1.t, b.top), r: Math.max(all1.r, b.right), b: Math.max(all1.b, b.bottom) } : { l: b.left, t: b.top, r: b.right, b: b.bottom };
        for (const lr of range.getClientRects()) if (lr.width > 0 && lr.height > 0 && lines.length < 20) lines.push(box(lr));
      }
      if (!all1) continue;
      const s = getComputedStyle(el);
      const scale = el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
      // the elements drawn above the middle of each line, up to the text's own element
      const above = new Set();
      for (const ln of lines) {
        for (const fx of [0.25, 0.5, 0.75]) {
          const stack = document.elementsFromPoint(ln.x + ln.width * fx, ln.y + ln.height / 2);
          const at = stack.indexOf(el);
          if (at > 0) for (const e of stack.slice(0, at)) if (index.has(e)) above.add(index.get(e));
        }
      }
      let backdrop = null;
      for (let a = el; a && a !== document.documentElement; a = a.parentElement) if (opaqueBackground(a)) { backdrop = a; break; }
      const clip = clipOf(el);
      items.push({
        text: nodes.map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim(),
        px: parseFloat(s.fontSize) * (Number.isFinite(scale) && scale > 0 ? scale : 1),
        color: s.color, fill: s.webkitTextFillColor, clip: s.backgroundClip || s.webkitBackgroundClip || "",
        opacity: opacityOf(el), rect: { x: all1.l, y: all1.t, width: all1.r - all1.l, height: all1.b - all1.t },
        lines, font: firstFamily(s.fontFamily), idx: index.get(el), chain: chainOf(el), above: [...above],
        cut: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, by: clip.by.slice(0, 3) },
        backdrop: backdrop ? index.get(backdrop) : null, el,
      });
      textEls.push(el);
    }
    // a box that meets a line of a text but lies under the text's own opaque background
    // there cannot be seen through the letters: it is hidden, not crossing
    for (const it of items) {
      const hidden = new Set();
      const back = it.backdrop === null ? null : all[it.backdrop];
      const backRect = back ? visibleRect(back) : null;
      for (let k = 0; k < painted.length; k += 1) {
        const p = painted[k];
        if (!back || p.idx === it.backdrop || it.chain.includes(p.idx)) continue;
        for (const ln of it.lines) {
          const c = core(ln);
          if (!meets(c, p.rect)) continue;
          const x0 = Math.max(c.x, p.rect.x); const y0 = Math.max(c.y, p.rect.y);
          const x1 = Math.min(c.x + c.width, p.rect.x + p.rect.width); const y1 = Math.min(c.y + c.height, p.rect.y + p.rect.height);
          const inside = backRect && backRect.x <= x0 + 0.5 && backRect.y <= y0 + 0.5 && backRect.x + backRect.width >= x1 - 0.5 && backRect.y + backRect.height >= y1 - 0.5;
          const stack = document.elementsFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
          const bi = stack.indexOf(back); const pi = stack.indexOf(paintedEls[k]); const ti = stack.indexOf(it.el);
          if (pi >= 0 && ti >= 0 && pi < ti) it.above.includes(p.idx) || it.above.push(p.idx);
          if (inside && bi >= 0 && (pi < 0 || pi > bi)) hidden.add(p.idx);
        }
      }
      it.hidden = [...hidden];
    }
  } finally {
    hit.remove();
  }
  for (const it of items) delete it.el;
  globalThis.__gcJudgeItems = textEls;
  const faces = document.fonts ? [...document.fonts].map((f) => ({ family: f.family.replace(/^["']|["']$/g, ""), status: f.status })) : [];
  return { sceneVisible: Boolean(scene && shown(scene)), items, painted, faces, frame: { width: innerWidth, height: innerHeight } };
}
const PROBE = (sceneId) => `(${probePage.toString()})(${JSON.stringify(String(sceneId))})`;

const GENERIC_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "math", "emoji", "fangsong", "-apple-system", "blinkmacsystemfont", ""]);

// Two boxes meet when they share more than a pixel each way.
const meet = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
const holds = (outer, inner) => outer.x <= inner.x + 0.5 && outer.y <= inner.y + 0.5 && outer.x + outer.width >= inner.x + inner.width - 0.5 && outer.y + outer.height >= inner.y + inner.height - 0.5;
// The core of a line: a line box has room above and below the letters, which lines set close may share.
const core = (r) => ({ x: r.x + 2, y: r.y + r.height * 0.2, width: Math.max(0, r.width - 4), height: r.height * 0.6 });
const quote = (t) => `"${String(t).slice(0, 40)}"`;
const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const related = (a, b) => a.chain?.includes(b.idx) || b.chain?.includes(a.idx);

// What is wrong with the layout of one sampled frame: texts on each other, a box it is
// not part of drawn over a text, or one behind it whose edge cuts through the letters:
// a bar or line no thicker than the text line, a box with a border or stroke, or a box
// that holds text of its own (another card or panel the text runs into). A box
// that holds a whole line and lies behind it is its background, and a large soft shape
// behind part of a text is left to the contrast check.
export function layoutProblems(mid) {
  const items = (mid.items || []).filter((i) => Array.isArray(i.lines));
  const frameArea = (mid.frame?.width || 1280) * (mid.frame?.height || 720);
  const boxes = (mid.painted || []).filter((p) => p.rect.width * p.rect.height < 0.6 * frameArea);
  const withText = new Set(items.flatMap((i) => i.chain || []));
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (related(items[i], items[j])) continue;
      if (items[i].lines.some((a) => items[j].lines.some((b) => meet(core(a), core(b))))) out.push(`text ${quote(items[i].text)} runs into text ${quote(items[j].text)}`);
    }
  }
  const fw = mid.frame?.width || 1280;
  const fh = mid.frame?.height || 720;
  const frame = { x: 0, y: 0, width: fw, height: fh };
  for (const it of items) {
    // a text that runs off the frame, or that a box cuts off (overflow hidden)
    const shownShare = (c, by) => (c.width * c.height ? overlapArea(c, by) / (c.width * c.height) : 1);
    const cores = it.lines.map(core).filter((c) => c.width > 0 && c.height > 0);
    const byBox = it.cut && cores.find((c) => shownShare(c, it.cut) < 0.95 && shownShare(c, it.cut) < shownShare(c, frame) - 0.01);
    const boxName = (it.cut?.by || []).find((d) => !/^(?:body|html)\b/.test(d));
    if (byBox && boxName) out.push(`text ${quote(it.text)} is cut off by ${boxName}`);
    else if (cores.some((c) => Math.min(shownShare(c, frame), it.cut ? shownShare(c, it.cut) : 1) < 0.95)) out.push(`text ${quote(it.text)} runs off the frame`);
  }
  for (const it of items) {
    const seen = new Set();
    for (const p of boxes) {
      if (related(it, p) || seen.has(p.idx)) continue;
      // under the text's own opaque background there: it cannot be seen through the letters
      if ((it.hidden || []).includes(p.idx) && !(it.above || []).includes(p.idx)) continue;
      const lines = it.lines.map(core).filter((c) => c.width > 0 && c.height > 0);
      const over = (it.above || []).includes(p.idx);
      const tall = Math.max(...it.lines.map((l) => l.height));
      const thin = Math.min(p.rect.width, p.rect.height) <= tall;
      const cutting = p.edge || thin || withText.has(p.idx);
      if (over && p.kind !== "border" && lines.some((c) => meet(c, p.rect))) {
        seen.add(p.idx);
        out.push(`${p.desc} (${p.kind}) is drawn over text ${quote(it.text)}`);
      } else if (cutting && lines.some((c) => meet(c, p.rect) && !holds(p.rect, c))) {
        seen.add(p.idx);
        out.push(`${p.desc} (${p.edge ? `${p.kind} with an edge line` : thin ? `${p.kind}, a bar` : `${p.kind} with text of its own`}) crosses text ${quote(it.text)}`);
      }
    }
  }
  return out;
}

// The fonts of one sampled frame: every text names a font first, that font loaded, and
// Chrome really drew the text with it (CSS.getPlatformFontsForNode, which the page cannot
// change). A face of the family ("Space Grotesk Light" for "Space Grotesk") counts.
const fontKey = (f) => String(f ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function fontProblems(mid) {
  const loaded = new Set((mid.faces || []).filter((f) => f.status === "loaded").map((f) => String(f.family).toLowerCase()));
  const out = [];
  const said = new Set();
  for (const it of mid.items || []) {
    const font = String(it.font ?? "");
    const key = font.toLowerCase();
    if (GENERIC_FAMILIES.has(key)) {
      if (said.has(key)) continue;
      said.add(key);
      out.push(`${quote(it.text)} names no font, only ${font ? `the generic ${font}` : "none"}`);
    } else if (!loaded.has(key)) {
      if (said.has(key)) continue;
      said.add(key);
      out.push(`${quote(it.text)} asks for ${font}, which did not load, so another font was drawn`);
    } else if (Array.isArray(it.drawn) && it.drawn.length && !it.drawn.some((d) => d.custom && fontKey(d.family).startsWith(fontKey(font)))) {
      const k = `${key} drawn`;
      if (said.has(k)) continue;
      said.add(k);
      out.push(`${quote(it.text)} asks for ${font}, but Chrome drew it in ${[...new Set(it.drawn.map((d) => d.family))].join(", ")}`);
    }
  }
  return out;
}

// The scenes that can be rendered: an id and a positive length each.
export function usableScenes(storyboard) {
  const scenes = isObject(storyboard) && Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
  const ok = scenes.filter((s) => isObject(s) && typeof s.id === "string" && s.id && Number.isFinite(s.duration_seconds) && s.duration_seconds > 0);
  if (!ok.length || ok.length !== scenes.length) return [];
  let start = 0;
  return ok.map((s) => {
    const scene = { id: s.id, start, duration: s.duration_seconds, texts: (Array.isArray(s.on_screen_text) ? s.on_screen_text : []).filter((x) => typeof x === "string") };
    start += s.duration_seconds;
    return scene;
  });
}

// For each text: the share of background pixels behind it with enough contrast.
export function textContrast(item, png, needed) {
  const fg = parseCssColour(item.fill && item.fill !== item.color && !/currentcolor/i.test(item.fill) ? item.fill : item.color);
  if (!fg || fg[3] === 0 || /text/.test(item.clip)) return { share: 0, why: "no solid text colour" };
  const { width, height, data } = png;
  const x0 = Math.max(0, Math.floor(item.rect.x));
  const y0 = Math.max(0, Math.floor(item.rect.y));
  const x1 = Math.min(width, Math.ceil(item.rect.x + item.rect.width));
  const y1 = Math.min(height, Math.ceil(item.rect.y + item.rect.height));
  let good = 0;
  let all = 0;
  let worst = Infinity;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const o = (y * width + x) * 4;
      const bg = [data[o], data[o + 1], data[o + 2]];
      const text = over([fg[0], fg[1], fg[2], fg[3] * (item.opacity ?? 1)], bg);
      const ratio = contrastRatio(text, bg);
      worst = Math.min(worst, ratio);
      all += 1;
      if (ratio >= needed) good += 1;
    }
  }
  return all ? { share: good / all, worst: Number(worst.toFixed(2)) } : { share: 0, why: "the text is outside the frame" };
}

function encode(ffmpeg, fps, file) {
  const child = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-",
    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-r", String(fps), file], { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", (c) => { err += c; });
  const done = new Promise((resolve) => {
    child.on("error", (e) => resolve({ code: null, err: e.message }));
    child.on("close", (code) => resolve({ code, err: err.slice(-1000) }));
  });
  child.stdin.on("error", () => {});
  return {
    write: (buf) => new Promise((resolve) => (child.stdin.write(buf) ? resolve() : child.stdin.once("drain", resolve))),
    end: () => { child.stdin.end(); return done; },
  };
}

async function probeSeconds(ffprobe, file) {
  const r = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { timeoutMs: 30_000 });
  const n = Number(r.out.trim());
  return r.code === 0 && Number.isFinite(n) ? n : null;
}

// The time a render may take: in all (frames and the reading of every scene), and for
// one frame (seek and screenshot). A frame that takes longer is tried again, and stops
// the render when it stays too slow.
export const RENDER_BUDGET_MS = 240_000;
export const FRAME_LIMIT_MS = 5000;
export const FRAME_TRIES = 3;
// A render that is too slow is held against the page at once only if the page itself had
// the processor for this share of the time, on a free host. Otherwise there is no score,
// and the answer is checked again.
export const PAGE_BUSY_SHARE = 0.8;
// The host is free when other programs use no more than this share of its processors.
export const FREE_HOST_SHARE = 0.1;

class TooSlow extends Error {}

// What a render that was too slow says, and whether the page is to blame: `share` is the
// part of that time that the page itself worked, `others` the share of the processors that
// other programs used. A host whose load is not known is not free.
export function tooSlow(message, share, others) {
  const percent = (x) => `${Math.round(x * 100)}%`;
  const page = Number.isFinite(share) ? `; the page itself worked for ${percent(share)} of that time` : "";
  const rest = Number.isFinite(others) ? `; other programs used ${percent(others)} of the processors` : "";
  const err = new TooSlow(`${message}${page}${rest}`);
  err.hostFree = others <= FREE_HOST_SHARE;
  err.host = !(share >= PAGE_BUSY_SHARE && err.hostFree);
  return err;
}

// Opens the page, renders it, and reads it at the middle of every scene.
export async function renderVideo(folder, scenes, fixture, { chrome = findChrome(), ff = findFfmpeg(), outFile, budgetMs = RENDER_BUDGET_MS, frameMs = FRAME_LIMIT_MS, loadMs = 20_000, readMs = 20_000 } = {}) {
  const started = Date.now();
  const overBudget = () => Date.now() - started > budgetMs;
  const { width, height, fps } = fixture.frame;
  const server = await serveFolder(folder, { csp: VIDEO_CSP });
  let browser;
  try {
    browser = await launchBrowser({ chrome });
    const page = await browser.newPage({ width, height, origin: server.origin });
    const out = { loadError: null, tooSlow: null, slowPage: null, frames: 0, distinct: 0, mp4: null, seconds: null, encodeError: null, mids: [] };
    const slow = (err) => {
      if (!(err instanceof TooSlow)) return;
      if (!err.host) {
        out.slowPage ??= err.message;
        return;
      }
      out.tooSlow ??= `${err.message} (load ${os.loadavg()[0].toFixed(0)} on ${os.availableParallelism()} processors)`;
      // free only if it was free each time
      out.hostFree = (out.hostFree ?? true) && err.hostFree;
    };
    // A limit that was reached once and is not tried again: how much of the time the page
    // itself worked is not known then, so more checks have to tell.
    const once = async (what, from) => tooSlow(what, NaN, othersShare(from, await browser.processorTimes()));
    const hostAtLoad = await browser.processorTimes();
    try {
      await page.goto(`${server.origin}/video.html`, { timeoutMs: loadMs });
    } catch (err) {
      out.loadError = err.message;
      if (err instanceof TimeLimit) slow(await once(err.message, hostAtLoad));
    }
    const renderStart = Date.now();
    const cpuAtStart = out.loadError ? 0 : await page.cpuSeconds();
    const hostAtStart = await browser.processorTimes();
    const overall = async () => tooSlow(`the render took more than the ${budgetMs / 1000} s it may take in all`, ((await page.cpuSeconds()) - cpuAtStart) * 1000 / (Date.now() - renderStart), othersShare(hostAtStart, await browser.processorTimes()));
    // Runs `work`, again if it was too slow, and gives its value. The tries after the
    // first are measured, for the share of the time that the page itself worked.
    const inTime = async (what, work) => {
      const spent = { ms: 0, cpu: 0 };
      let host = null;
      for (let n = 1; ; n += 1) {
        const cpu = n > 1 ? await page.cpuSeconds() : 0;
        if (n === 2) host = await browser.processorTimes();
        const t0 = Date.now();
        try {
          const value = await work();
          if (Date.now() - t0 <= frameMs) return value;
        } catch (err) {
          if (!(err instanceof TimeLimit)) throw err;
        }
        if (overBudget()) throw await overall();
        if (n > 1) {
          spent.ms += Date.now() - t0;
          spent.cpu += ((await page.cpuSeconds()) - cpu) * 1000;
        }
        if (n === FRAME_TRIES) throw tooSlow(`${what} took more than the ${frameMs / 1000} s a frame may take, ${n} times`, spent.cpu / spent.ms, othersShare(host, await browser.processorTimes()));
      }
    };
    const total = Math.min(scenes.reduce((a, s) => a + s.duration, 0), fixture.duration_seconds.max + 5);
    if (!out.loadError && total > 0) {
      const enc = encode(ff.ffmpeg, fps, outFile);
      const hashes = new Set();
      try {
        for (let i = 0; i < Math.round(total * fps); i += 1) {
          const shot = await inTime(`frame ${i}`, async () => {
            await page.evaluate(SEEK(i / fps, frameMs), { timeoutMs: frameMs });
            return page.screenshot({ format: "jpeg", quality: 92 });
          });
          if (overBudget()) throw await overall();
          hashes.add(crypto.createHash("sha1").update(shot).digest("hex"));
          await enc.write(shot);
          out.frames += 1;
        }
      } catch (err) {
        if (err instanceof BrowserFailure && /closed the connection/.test(err.message)) throw err;
        slow(err);
        out.loadError = `while rendering frame ${out.frames}: ${err.message}`;
      }
      const e = await enc.end();
      out.distinct = hashes.size;
      if (e.code !== 0) out.encodeError = `ffmpeg: ${e.err || `exit ${e.code}`}`;
      else if (fs.existsSync(outFile)) {
        out.mp4 = outFile;
        out.seconds = await probeSeconds(ff.ffprobe, outFile);
      }
      for (const s of scenes) {
        const mid = s.start + s.duration / 2;
        const seekMid = () => inTime(`the middle of scene ${s.id}`, () => page.evaluate(SEEK(mid, frameMs), { timeoutMs: frameMs }));
        let host = null;
        try {
          if (overBudget()) throw await overall();
          await seekMid();
          host = await browser.processorTimes();
          const probe = await page.evaluateIsolated(PROBE(s.id), { timeoutMs: readMs });
          const drawn = await page.drawnFonts("globalThis.__gcJudgeItems", probe.items.length);
          probe.items.forEach((it, k) => { it.drawn = drawn[k]; });
          await page.evaluateIsolated(HIDE_TEXT);
          await seekMid();
          const bg = decodePng(await page.screenshot());
          await page.evaluateIsolated(SHOW_TEXT);
          out.mids.push({ scene: s.id, time: mid, sceneVisible: probe.sceneVisible, items: probe.items.map((it) => ({ ...it, contrast: textContrast(it, bg, fixture.text.contrast) })), painted: probe.painted, faces: probe.faces, frame: probe.frame });
        } catch (err) {
          slow(err instanceof TimeLimit ? await once(`scene ${s.id} could not be read in time: ${err.message}`, host) : err);
          out.mids.push({ scene: s.id, time: mid, error: err.message, items: [] });
        }
      }
    }
    out.tookMs = Date.now() - renderStart;
    out.others = othersShare(hostAtStart, await browser.processorTimes().catch(() => null));
    await new Promise((r) => setTimeout(r, 200));
    if (page.refused.some((r) => r.startsWith("Document "))) out.loadError ??= "the page tried to leave its own address";
    return { ...out, consoleErrors: page.consoleErrors, exceptions: page.exceptions, outside: page.outside, refused: page.refused, failed: page.failed };
  } finally {
    try {
      await browser?.close();
    } finally {
      await server.close();
    }
  }
}

// All checks of one answer. `render` can be replaced in tests.
export async function checkVideo(answerText, fixture, { workDir, render = renderVideo, gcds = GCDS_DIR } = {}) {
  const parsed = filesInAnswer(answerText, fixture.files);
  const checks = { parsed: { missing: parsed.missing, unknown: parsed.unknown, formatFollowed: parsed.formatFollowed } };
  const sbText = parsed.files["storyboard.json"];
  let storyboard = null;
  if (sbText) {
    try {
      storyboard = JSON.parse(stripOuterFence(sbText));
    } catch {
      storyboard = extractFirstJsonObject(sbText, ["title", "scenes"]);
    }
  }
  checks.storyboard = storyboard;
  checks.storyboardErrors = storyboard ? validate(storyboard, fixture.storyboard_schema) : ["storyboard.json is missing or holds no JSON object"];
  const scenes = usableScenes(storyboard);
  checks.scenes = scenes;
  const dir = path.join(workDir, "page");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  if (!parsed.files["video.html"]) checks.render = { skipped: "no video.html" };
  else if (!scenes.length) checks.render = { skipped: "no usable list of scenes" };
  else {
    fs.writeFileSync(path.join(dir, "video.html"), parsed.files["video.html"]);
    copyGcdsFonts(dir, gcds);
    try {
      checks.render = await render(dir, scenes, fixture, { outFile: path.join(workDir, "video.mp4") });
    } catch (err) {
      if (!(err instanceof BrowserFailure)) throw err;
      checks.render = { browserFailure: err.message };
    }
    if (checks.render.slowPage && !checks.render.tooSlow) checks.slow_page = checks.render.slowPage;
  }
  return checks;
}

const words = (s) => normText(s).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

export function scoreVideo(checks, fixture, sourceText = videoSourceText(fixture)) {
  const card = scorecard(fixture.scoring.points);
  const errors = checks.storyboardErrors || [];
  const scenes = checks.scenes || [];
  const r = checks.render || {};
  const problems = [...(r.consoleErrors || []).map((e) => `console error: ${e}`), ...(r.exceptions || []).map((e) => `uncaught: ${e}`), ...(r.outside || []).map((u) => `request outside the page: ${u}`), ...(r.refused || []).map((u) => `refused: ${u}`)];
  const noErrors = () => card.add("no_errors", !r.skipped && !problems.length && !r.loadError ? 1 : 0, { reason: r.skipped ? `not rendered: ${r.skipped}` : r.loadError ? `the page broke: ${r.loadError}` : problems.length ? problems.slice(0, 6).join("; ") : "no error, nothing outside" });
  if (!checks.storyboard || !scenes.length) {
    card.add("storyboard_valid", checks.storyboard ? Math.max(0, 10 - 4 * errors.length) / 10 : 0, { reason: checks.storyboard ? `no usable list of scenes; ${errors.length} errors` : "no storyboard", errors: errors.slice(0, 20) });
    noErrors();
    return card.nothingMore("no usable list of scenes");
  }
  card.add("storyboard_valid", Math.max(0, 10 - 4 * errors.length) / 10, { reason: errors.length ? `${errors.length} errors against the form` : "valid against the form", errors: errors.slice(0, 20) });
  const total = Number(scenes.reduce((a, s) => a + s.duration, 0).toFixed(3));
  const { min, max } = fixture.duration_seconds;
  card.add("duration_in_range", total >= min && total <= max ? 1 : 0, { reason: `${total} seconds, wanted ${min} to ${max}` });

  if (r.skipped || r.browserFailure) {
    noErrors();
    return card.nothingMore(`not rendered: ${r.skipped || r.browserFailure}`);
  }
  const rendered = Boolean(r.mp4) && Number.isFinite(r.seconds) && Math.abs(r.seconds - total) <= fixture.render_tolerance_seconds && !r.loadError;
  card.add("renders", rendered ? 1 : 0, { reason: rendered ? `an MP4 of ${r.seconds.toFixed(2)} seconds, ${r.frames} frames` : r.loadError ? `the page broke: ${r.loadError}` : r.encodeError || (r.mp4 ? `the MP4 is ${r.seconds} seconds long, the storyboard ${total}` : "no MP4") });
  card.add("animated", r.distinct >= fixture.min_distinct_frames ? 1 : 0, { reason: `${r.distinct} different frames of ${r.frames}, at least ${fixture.min_distinct_frames} wanted` });

  const mids = r.mids || [];
  const byScene = (fn) => scenes.map((s) => fn(s, mids.find((m) => m.scene === s.id) || { items: [], error: "not read" }));
  const shown = byScene((s, m) => {
    const onPage = words(m.items.map((i) => i.text).join(" "));
    const missing = s.texts.filter((t) => !onPage.includes(words(t)));
    return { scene: s.id, ok: !m.error && m.sceneVisible && s.texts.length > 0 && !missing.length, why: m.error || (!m.sceneVisible ? "its data-scene element is not visible" : missing.length ? `not visible: ${missing.join(" | ")}` : "") };
  });
  const share = (list) => list.filter((x) => x.ok).length / list.length;
  const failing = (list) => list.filter((x) => !x.ok).map((x) => `${x.scene}: ${x.why}`);
  card.add("text_shown", share(shown), { reason: `${shown.filter((x) => x.ok).length} of ${scenes.length} scenes show their text`, failing: failing(shown) });

  const sized = byScene((s, m) => {
    const small = m.items.filter((i) => i.px < fixture.text.min_px);
    return { scene: s.id, ok: !m.error && m.items.length > 0 && !small.length, why: m.error || (!m.items.length ? "no text" : `${small.map((i) => `${Math.round(i.px)} px "${i.text.slice(0, 30)}"`).join(", ")}`) };
  });
  card.add("text_size", share(sized), { reason: `${sized.filter((x) => x.ok).length} of ${scenes.length} scenes with every text at least ${fixture.text.min_px} px`, failing: failing(sized) });

  const contrasted = byScene((s, m) => {
    const weak = m.items.filter((i) => !(i.contrast && i.contrast.share >= fixture.text.background_share));
    return { scene: s.id, ok: !m.error && m.items.length > 0 && !weak.length, why: m.error || (!m.items.length ? "no text" : weak.map((i) => `"${i.text.slice(0, 30)}" ${i.contrast?.why || `${Math.round((i.contrast?.share || 0) * 100)}% of its background, worst ${i.contrast?.worst}:1`}`).join(", ")) };
  });
  card.add("text_contrast", share(contrasted), { reason: `${contrasted.filter((x) => x.ok).length} of ${scenes.length} scenes with readable text`, failing: failing(contrasted) });

  // a failing frame is named by its scene and its time
  const at = (s, m) => `at ${Number(m.time ?? s.start + s.duration / 2).toFixed(2)} s`;
  const laidOut = byScene((s, m) => {
    const p = m.error ? [] : layoutProblems(m);
    return { scene: s.id, ok: !m.error && m.items.length > 0 && !p.length, why: m.error || (!m.items.length ? "no text" : `${at(s, m)}: ${p.slice(0, 6).join("; ")}`) };
  });
  card.add("text_layout", share(laidOut), { reason: `${laidOut.filter((x) => x.ok).length} of ${scenes.length} scenes where no text meets another text or a shape`, failing: failing(laidOut) });

  const typed = byScene((s, m) => {
    const p = m.error ? [] : fontProblems(m);
    return { scene: s.id, ok: !m.error && m.items.length > 0 && !p.length, why: m.error || (!m.items.length ? "no text" : `${at(s, m)}: ${p.slice(0, 6).join("; ")}`) };
  });
  card.add("fonts_loaded", share(typed), { reason: `${typed.filter((x) => x.ok).length} of ${scenes.length} scenes drawn only in fonts that loaded`, failing: failing(typed) });

  const screenText = [...mids.flatMap((m) => m.items.map((i) => i.text)), ...scenes.flatMap((s) => s.texts)].join("\n");
  const outside = [...new Set(numbersOutside(screenText, sourceText))];
  card.add("facts_only", outside.length ? 0 : 1, { reason: outside.length ? `not in the material: ${outside.join(", ")}` : "every number is in the material" });
  noErrors();
  return card.result({ format_not_followed: !checks.parsed.formatFollowed, seconds: r.seconds });
}

// The page geometry is only needed for the score; the result file keeps what a reader needs.
export function slimVideoChecks(checks) {
  if (!Array.isArray(checks?.render?.mids)) return checks;
  const mids = checks.render.mids.map(({ painted, faces, frame, ...m }) => ({
    ...m,
    painted_boxes: Array.isArray(painted) ? painted.length : undefined,
    fonts_loaded: Array.isArray(faces) ? [...new Set(faces.filter((f) => f.status === "loaded").map((f) => f.family))] : undefined,
    items: (m.items || []).map(({ chain, above, idx, lines, cut, hidden, backdrop, drawn, ...i }) => ({ ...i, ...(Array.isArray(drawn) ? { drawn: [...new Set(drawn.map((d) => d.family))] } : {}) })),
  }));
  return { ...checks, render: { ...checks.render, mids } };
}

// The host's fault, not the answer's: no score, the answer is checked again.
export function videoToolProblem(checks) {
  if (checks.render?.browserFailure) return `headless Chrome: ${checks.render.browserFailure}`;
  if (!checks.render?.tooSlow) return null;
  return `${checks.render.hostFree ? "too slow, and not yet clear why" : "the host was too busy"}: ${checks.render.tooSlow}`;
}

// Drawing is not counted as the page's own work, so a page that is too heavy to draw looks
// like a busy host each time. After this many such checks the next one decides, if the
// host is free then: see pageIsSlow.
export const SLOW_CHECKS_BEFORE_CONTROL = 2;
// About twice what the known-good sample takes on a free host (33 s on 12 processors).
export const KNOWN_GOOD_MS = 60_000;
const KNOWN_GOOD = fileURLToPath(new URL("../../model-tests/known-good/video/", import.meta.url));

// Whether a page that was too slow is itself the reason. The sample alone cannot tell: it is
// light, and in time on a very busy host too, where a page with more to draw is not. So
// other programs must have left the processors free while the page was slow, and the sample
// must be rendered at its normal speed right after.
export const pageIsSlow = async (checks, fixture, opts) => checks.render?.hostFree === true && (await hostRendersKnownGood(fixture, opts));

// Whether this host, as it is now, is free and renders the known-good sample at its normal speed.
export async function hostRendersKnownGood(fixture, { workDir, ...opts }) {
  const answer = fixture.files.map((f) => `=== FILE: ${f} ===\n${fs.readFileSync(path.join(KNOWN_GOOD, f), "utf8").trimEnd()}\n=== END FILE ===`).join("\n\n");
  const dir = path.join(workDir, "known-good");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const { render } = await checkVideo(answer, fixture, { ...opts, workDir: dir });
    const good = Boolean(render.mp4) && !render.browserFailure && !render.tooSlow && !render.loadError && render.mids.every((m) => !m.error);
    return good && render.tookMs <= KNOWN_GOOD_MS && render.others <= FREE_HOST_SHARE;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
