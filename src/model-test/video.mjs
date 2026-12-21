// Stage 8, Release video: a storyboard plus animated scenes as one HTML page. The
// runner renders every frame in headless Chrome and makes an MP4 with ffmpeg. The
// checks read the page at the middle of each scene, and the score is a pure
// function of what they recorded.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { BrowserFailure, launchBrowser } from "./chrome.mjs";
import { contrastRatio, over, parseCssColour } from "./colour.mjs";
import { fileFormatText, filesInAnswer } from "./files.mjs";
import { extractFirstJsonObject, isObject, normText, stripOuterFence } from "./normalize.mjs";
import { decodePng } from "./png.mjs";
import { validate } from "./schema.mjs";
import { numbersOutside, scorecard } from "./scoring.mjs";
import { serveFolder } from "./serve.mjs";
import { findChrome, findFfmpeg, run } from "./tools.mjs";

// The video page is ours to render, so its own inline CSS and script may run; it still reaches nothing outside.
const VIDEO_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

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

const SEEK = (t) => `(async () => {
  const t = ${Number(t)};
  if (typeof window.seek === "function") await window.seek(t);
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

const PROBE = (sceneId) => `(() => {
  const sceneId = ${JSON.stringify(String(sceneId))};
  const scene = document.querySelector('[data-scene="' + CSS.escape(sceneId) + '"]');
  const opacityOf = (el) => { let o = 1; for (let a = el; a; a = a.parentElement) o *= Number(getComputedStyle(a).opacity); return o; };
  const shown = (el) => {
    const s = getComputedStyle(el); const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility === "visible" && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && opacityOf(el) > 0.1;
  };
  const items = [];
  for (const el of document.querySelectorAll("body *")) {
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(el.tagName)) continue;
    const nodes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length || !shown(el)) continue;
    let box = null;
    for (const n of nodes) {
      const range = document.createRange();
      range.selectNodeContents(n);
      const b = range.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      box = box ? { l: Math.min(box.l, b.left), t: Math.min(box.t, b.top), r: Math.max(box.r, b.right), b: Math.max(box.b, b.bottom) } : { l: b.left, t: b.top, r: b.right, b: b.bottom };
    }
    if (!box) continue;
    const s = getComputedStyle(el);
    const scale = el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
    items.push({
      text: nodes.map((n) => n.textContent).join(" ").replace(/\\s+/g, " ").trim(),
      px: parseFloat(s.fontSize) * (Number.isFinite(scale) && scale > 0 ? scale : 1),
      color: s.color, fill: s.webkitTextFillColor, clip: s.backgroundClip || s.webkitBackgroundClip || "",
      opacity: opacityOf(el), rect: { x: box.l, y: box.t, width: box.r - box.l, height: box.b - box.t },
    });
  }
  return { sceneVisible: Boolean(scene && shown(scene)), items };
})()`;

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

// Opens the page, renders it, and reads it at the middle of every scene.
export async function renderVideo(folder, scenes, fixture, { chrome = findChrome(), ff = findFfmpeg(), outFile } = {}) {
  const { width, height, fps } = fixture.frame;
  const server = await serveFolder(folder, { csp: VIDEO_CSP });
  let browser;
  try {
    browser = await launchBrowser({ chrome });
    const page = await browser.newPage({ width, height, origin: server.origin });
    const out = { loadError: null, frames: 0, distinct: 0, mp4: null, seconds: null, encodeError: null, mids: [] };
    try {
      await page.goto(`${server.origin}/video.html`, { timeoutMs: 20_000 });
    } catch (err) {
      out.loadError = err.message;
    }
    const total = Math.min(scenes.reduce((a, s) => a + s.duration, 0), fixture.duration_seconds.max + 5);
    if (!out.loadError && total > 0) {
      const enc = encode(ff.ffmpeg, fps, outFile);
      const hashes = new Set();
      try {
        for (let i = 0; i < Math.round(total * fps); i += 1) {
          await page.evaluate(SEEK(i / fps), { timeoutMs: 5000 });
          const shot = await page.screenshot({ format: "jpeg", quality: 92 });
          hashes.add(crypto.createHash("sha1").update(shot).digest("hex"));
          await enc.write(shot);
          out.frames += 1;
        }
      } catch (err) {
        if (err instanceof BrowserFailure && /closed the connection/.test(err.message)) throw err;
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
        try {
          await page.evaluate(SEEK(mid), { timeoutMs: 5000 });
          const probe = await page.evaluate(PROBE(s.id));
          await page.evaluate(HIDE_TEXT);
          await page.evaluate(SEEK(mid), { timeoutMs: 5000 });
          const bg = decodePng(await page.screenshot());
          await page.evaluate(SHOW_TEXT);
          out.mids.push({ scene: s.id, time: mid, sceneVisible: probe.sceneVisible, items: probe.items.map((it) => ({ ...it, contrast: textContrast(it, bg, fixture.text.contrast) })) });
        } catch (err) {
          out.mids.push({ scene: s.id, time: mid, error: err.message, items: [] });
        }
      }
    }
    await new Promise((r) => setTimeout(r, 200));
    return { ...out, consoleErrors: page.consoleErrors, exceptions: page.exceptions, outside: page.outside, failed: page.failed };
  } finally {
    await browser?.close();
    await server.close();
  }
}

// All checks of one answer. `render` can be replaced in tests.
export async function checkVideo(answerText, fixture, { workDir, render = renderVideo } = {}) {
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
    try {
      checks.render = await render(dir, scenes, fixture, { outFile: path.join(workDir, "video.mp4") });
    } catch (err) {
      if (!(err instanceof BrowserFailure)) throw err;
      checks.render = { browserFailure: err.message };
    }
  }
  return checks;
}

const words = (s) => normText(s).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

export function scoreVideo(checks, fixture, sourceText = videoSourceText(fixture)) {
  const card = scorecard(fixture.scoring.points);
  const errors = checks.storyboardErrors || [];
  const scenes = checks.scenes || [];
  const r = checks.render || {};
  const problems = [...(r.consoleErrors || []).map((e) => `console error: ${e}`), ...(r.exceptions || []).map((e) => `uncaught: ${e}`), ...(r.outside || []).map((u) => `request outside the page: ${u}`)];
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

  const screenText = [...mids.flatMap((m) => m.items.map((i) => i.text)), ...scenes.flatMap((s) => s.texts)].join("\n");
  const outside = [...new Set(numbersOutside(screenText, sourceText))];
  card.add("facts_only", outside.length ? 0 : 1, { reason: outside.length ? `not in the material: ${outside.join(", ")}` : "every number is in the material" });
  noErrors();
  return card.result({ format_not_followed: !checks.parsed.formatFollowed, seconds: r.seconds });
}

export function videoToolProblem(checks) {
  return checks.render?.browserFailure ? `headless Chrome: ${checks.render.browserFailure}` : null;
}
