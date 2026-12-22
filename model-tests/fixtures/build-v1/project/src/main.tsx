// The entry of the page. Given; the model does not change this file.
// It mounts the model's App, starts the model's three.js scene and loads the
// model's Rust module, and writes what happened into window.__pageReport for
// the checks. Each layer is reported on its own, so one broken layer does not
// hide the others.
import { createRoot } from "react-dom/client";
import App from "./App";
import { content } from "./content";
import { createScene } from "./scene";
import type { ContrastFn } from "./types";

interface PageReport {
  ready: boolean;
  wasm: "ok" | "missing" | "failed";
  wasmError: string | null;
  scene: "ok" | "failed" | "no-canvas";
  sceneError: string | null;
  webgl: boolean;
  react: "ok" | "failed";
  reactError: string | null;
  title: string;
  headings: string[];
}

declare global {
  interface Window {
    __pageReport?: PageReport;
  }
}

const report: PageReport = {
  ready: false, wasm: "missing", wasmError: null, scene: "no-canvas", sceneError: null, webgl: false,
  react: "ok", reactError: null, title: content.title, headings: content.sections.map((s) => s.heading),
};
window.__pageReport = report;

const toNumber = (hex: string): number | null => (/^#[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex.slice(1), 16) : null);
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function loadContrast(): Promise<ContrastFn> {
  const none: ContrastFn = () => null;
  const info = (await fetch("./dist/build-info.json").then((r) => r.json())) as { wasm: boolean };
  if (!info.wasm) return none;
  try {
    const { instance } = await WebAssembly.instantiateStreaming(fetch("./dist/contrast.wasm"), {});
    const fn = instance.exports.contrast_milli as (fg: number, bg: number) => number;
    if (typeof fn !== "function") throw new Error("contrast_milli is not exported");
    report.wasm = "ok";
    return (fg, bg) => {
      const a = toNumber(fg);
      const b = toNumber(bg);
      return a === null || b === null ? null : fn(a, b) / 1000;
    };
  } catch (err) {
    report.wasm = "failed";
    report.wasmError = String(err).slice(0, 300);
    return none;
  }
}

async function start(): Promise<void> {
  const contrast = await loadContrast();
  const canvas = document.getElementById("scene");
  if (canvas instanceof HTMLCanvasElement) {
    try {
      createScene(canvas);
      report.scene = "ok";
      report.webgl = Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
    } catch (err) {
      report.scene = "failed";
      report.sceneError = String(err).slice(0, 300);
    }
  }
  const root = document.getElementById("root");
  if (!root) {
    report.react = "failed";
    report.reactError = "no element with id root";
  } else {
    createRoot(root, {
      onUncaughtError: (err) => {
        report.react = "failed";
        report.reactError = String(err).slice(0, 300);
      },
    }).render(<App content={content} contrast={contrast} />);
  }
  for (let i = 0; i < 5; i += 1) await nextFrame();
  report.ready = true;
}

void start();
