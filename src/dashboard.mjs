import { VERSION } from "./version.mjs";

// src/dashboard.mjs — Gas City Steampunk-Glassmorphic Calm + Operator Cockpit for gc-free-router
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en" data-theme="night">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>gc-free-router v${VERSION} • Calm Cockpit, Activity Packs, Model Encyclopedia &amp; Dream Teams</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Saira:wght@500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <script>
    (function() {
      try {
        var saved = localStorage.getItem('gascity:theme');
        if (saved === 'daylight' || saved === 'paper' || saved === 'light') {
          document.documentElement.setAttribute('data-theme', 'daylight');
        } else {
          document.documentElement.setAttribute('data-theme', 'night');
        }
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --gc-navy-900: #050912;
      --gc-navy-880: #0a1422;
      --gc-navy-820: #101d30;
      --gc-navy-760: #16263d;
      --gc-grid-line: rgba(124, 170, 222, 0.05);
      --gc-panel-border: rgba(206, 215, 226, 0.18);
      --gc-panel-border-subtle: rgba(206, 215, 226, 0.11);
      --gc-subbox-bg: rgba(7, 13, 24, 0.62);
      --gc-code-bg: rgba(5, 9, 18, 0.78);
      --gc-input-bg: rgba(11, 20, 34, 0.88);
      --gc-bar-track: rgba(206, 215, 226, 0.12);

      --gc-text-primary: #ecf2fa;
      --gc-text-secondary: #c2cfdf;
      --gc-text-muted: #8ea1ba;

      /* Restrained, focused burnished brass-gold (focal controls, active failover trim, Critical τ=0 locks) */
      --gc-gold-300: #f2d995;
      --gc-gold-400: #d7b35d;
      --gc-gold-600: #a97e37;
      --gc-gradient-gold: linear-gradient(135deg, #f2d995, #d7b35d 55%, #a97e37);

      /* Semantic Gas City operational accents */
      --gc-emerald: #6db58a;
      --gc-amber: #d8b45a;
      --gc-copper: #ff8f5a;
      --gc-crimson: #e56b6f;
      --gc-sky: #7caade;

      --gc-font-sans: 'Space Grotesk', ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      --gc-font-display: 'Saira', 'Space Grotesk', ui-sans-serif, system-ui, sans-serif;
      --gc-font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    html[data-theme="daylight"] {
      --gc-navy-900: #f3eee3;
      --gc-navy-880: #ebe3d3;
      --gc-navy-820: #e2d9c5;
      --gc-navy-760: #d8cdb6;
      --gc-grid-line: rgba(34, 58, 94, 0.06);
      --gc-panel-border: rgba(28, 44, 68, 0.18);
      --gc-panel-border-subtle: rgba(28, 44, 68, 0.11);
      --gc-subbox-bg: rgba(255, 252, 245, 0.76);
      --gc-code-bg: rgba(235, 228, 213, 0.85);
      --gc-input-bg: rgba(255, 252, 246, 0.94);
      --gc-bar-track: rgba(28, 44, 68, 0.13);

      --gc-text-primary: #111b2b;
      --gc-text-secondary: #26364d;
      --gc-text-muted: #51627a;

      --gc-gold-300: #b8892d;
      --gc-gold-400: #966c1e;
      --gc-gold-600: #735012;
      --gc-gradient-gold: linear-gradient(135deg, #f2d995, #d7b35d 55%, #a97e37);

      --gc-emerald: #1f7a4c;
      --gc-amber: #a36a14;
      --gc-copper: #c44f1a;
      --gc-crimson: #b93138;
      --gc-sky: #255c99;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 24px 20px 44px;
      font-family: var(--gc-font-sans);
      color: var(--gc-text-primary);
      background-color: var(--gc-navy-900);
      background-image:
        linear-gradient(to right, var(--gc-grid-line) 1px, transparent 1px),
        linear-gradient(to bottom, var(--gc-grid-line) 1px, transparent 1px),
        radial-gradient(circle at 15% 0%, var(--gc-navy-880) 0%, var(--gc-navy-900) 72%);
      background-size: 32px 32px, 32px 32px, 100% 100%;
      line-height: 1.48;
      min-height: 100vh;
    }

    .wrap { max-width: 1320px; margin: 0 auto; }

    /* Authentic Gas City Steampunk-Glassmorphic Surface */
    .glass-panel {
      background:
        linear-gradient(180deg, rgba(255,255,255,0.07), rgba(255,255,255,0) 18%),
        linear-gradient(135deg, rgba(24,36,53,0.88), rgba(10,16,25,0.95));
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(206,215,226,0.18);
      box-shadow: 0 28px 56px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.07);
      border-radius: 14px;
    }

    html[data-theme="daylight"] .glass-panel {
      background:
        linear-gradient(180deg, rgba(255,255,255,0.92), rgba(255,255,255,0.45) 24%),
        linear-gradient(135deg, rgba(252,248,239,0.92), rgba(240,233,218,0.95));
      border: 1px solid var(--gc-panel-border);
      box-shadow: 0 18px 38px rgba(17, 27, 43, 0.09), inset 0 1px 0 rgba(255,255,255,0.85);
    }

    header.cockpit-header {
      padding: 18px 22px;
      margin-bottom: 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }

    .brand-eyebrow {
      font-family: var(--gc-font-mono);
      font-size: 0.72rem;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--gc-text-muted);
      margin-bottom: 3px;
    }

    h1 {
      font-family: var(--gc-font-display);
      font-size: 1.42rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      margin: 0;
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    h2 {
      font-family: var(--gc-font-display);
      font-size: 1.02rem;
      font-weight: 600;
      letter-spacing: 0.015em;
      margin: 0 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Badges: Emerald for Zero-Train/$0, Copper-Amber for Trains/Cooldown, Gold ONLY for Critical τ=0 & focal locks */
    .badge {
      font-family: var(--gc-font-mono);
      font-size: 0.71rem;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(109, 181, 138, 0.14);
      color: var(--gc-emerald);
      border: 1px solid rgba(109, 181, 138, 0.36);
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .badge.warn {
      background: rgba(216, 180, 90, 0.14);
      color: var(--gc-amber);
      border-color: rgba(255, 143, 90, 0.38);
    }
    .badge.copper {
      background: rgba(255, 143, 90, 0.14);
      color: var(--gc-copper);
      border-color: rgba(255, 143, 90, 0.40);
    }
    .badge.danger {
      background: rgba(229, 107, 111, 0.15);
      color: var(--gc-crimson);
      border-color: rgba(229, 107, 111, 0.40);
    }
    .badge.info {
      background: rgba(124, 170, 222, 0.13);
      color: var(--gc-sky);
      border-color: rgba(124, 170, 222, 0.34);
    }
    .badge.slate {
      background: rgba(206, 215, 226, 0.08);
      color: var(--gc-text-secondary);
      border-color: var(--gc-panel-border);
    }
    .badge.critical {
      background: linear-gradient(135deg, rgba(242, 217, 149, 0.20), rgba(169, 126, 55, 0.24));
      color: var(--gc-gold-300);
      border: 1px solid var(--gc-gold-400);
      box-shadow: inset 0 1px 0 rgba(242, 217, 149, 0.25);
    }
    html[data-theme="daylight"] .badge.critical {
      color: #5c3e08;
      background: linear-gradient(135deg, rgba(242, 217, 149, 0.55), rgba(215, 179, 93, 0.35));
      border-color: #a97e37;
    }

    /* Controls & Focal Gold Primary Button */
    button.btn, select.inp, input.inp {
      font-family: var(--gc-font-sans);
      background: var(--gc-input-bg);
      color: var(--gc-text-primary);
      border: 1px solid var(--gc-panel-border);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 0.8rem;
      transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.1s ease;
    }
    select.inp:focus, input.inp:focus, button.btn:focus-visible {
      outline: none;
      border-color: var(--gc-gold-400);
      box-shadow: 0 0 0 2px rgba(215, 179, 93, 0.22);
    }
    button.btn {
      font-weight: 600;
      cursor: pointer;
    }
    button.btn:hover {
      border-color: rgba(215, 179, 93, 0.55);
    }
    button.btn.primary {
      background: var(--gc-gradient-gold);
      color: #141007;
      border: 1px solid #f2d995;
      font-weight: 700;
      box-shadow: 0 6px 18px rgba(169, 126, 55, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.45);
    }
    button.btn.primary:hover {
      filter: brightness(1.05);
    }

    /* Clickable Plain-English Jargon Tooltip Triggers & Frosted Popover */
    .glossary-bar {
      padding: 10px 16px;
      margin-bottom: 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .jargon-term:not(.badge) {
      background: none;
      border: none;
      border-bottom: 1.5px dotted var(--gc-gold-400);
      color: inherit;
      font: inherit;
      font-weight: 600;
      padding: 0 2px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      transition: color 0.15s ease, background-color 0.15s ease;
    }
    .jargon-term:not(.badge):hover, .jargon-term:not(.badge).active {
      color: var(--gc-gold-300);
      background: rgba(215, 179, 93, 0.10);
      border-radius: 4px 4px 0 0;
    }
    .jargon-chip {
      font-family: var(--gc-font-mono);
      font-size: 0.73rem;
      background: rgba(215, 179, 93, 0.08);
      color: var(--gc-text-primary);
      border: 1px dotted var(--gc-gold-400);
      border-radius: 999px;
      padding: 3px 10px;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .jargon-chip:hover, .jargon-chip.active {
      background: rgba(215, 179, 93, 0.20);
      border-style: solid;
    }
    .jargon-popover {
      display: none;
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%);
      max-width: min(680px, 92vw);
      z-index: 1000;
      padding: 14px 18px;
      margin-bottom: 16px;
      border-left: 3px solid var(--gc-gold-400);
      background: var(--gc-navy-820);
      box-shadow: 0 18px 46px rgba(0,0,0,0.5);
      border-radius: 10px;
      animation: fadeSlide 0.16s ease-out;
    }
    .jargon-popover.open {
      display: block;
    }
    @keyframes fadeSlide {
      from { opacity: 0; transform: translateY(-4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* Live In-Flight Active Calls Bar (burnished brass-gold trim when active/failing over) */
    .inflight-bar {
      padding: 13px 18px;
      margin-bottom: 16px;
    }
    .inflight-bar.active {
      border-color: var(--gc-gold-400);
      box-shadow: 0 22px 48px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(215, 179, 93, 0.28);
    }
    .dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--gc-text-muted);
      margin-right: 8px;
    }
    .dot.live {
      background: var(--gc-emerald);
      box-shadow: 0 0 9px var(--gc-emerald);
    }

    /* Layout Grids */
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(470px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    @media (max-width: 600px) {
      .grid-2, .grid-3 { grid-template-columns: 1fr; }
    }

    .card {
      padding: 16px 18px;
    }
    .sub-box {
      background: var(--gc-subbox-bg);
      border: 1px solid var(--gc-panel-border-subtle);
      border-radius: 10px;
      padding: 10px 13px;
      margin-top: 8px;
    }
    .sub-box.gold-trim {
      border-color: rgba(215, 179, 93, 0.48);
    }
    .sub-box.emerald-trim {
      border-color: rgba(109, 181, 138, 0.45);
    }
    .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
    }

    .card-label {
      font-family: var(--gc-font-display);
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--gc-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .card-val {
      font-family: var(--gc-font-display);
      font-size: 1.48rem;
      font-weight: 700;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .card-sub {
      font-size: 0.8rem;
      color: var(--gc-text-muted);
      margin-top: 5px;
    }

    .bar {
      height: 7px;
      background: var(--gc-bar-track);
      border-radius: 999px;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--gc-sky), var(--gc-emerald));
      width: 0%;
      transition: width 0.3s ease;
    }
    .bar-fill.low, .bar-fill.exhausted {
      background: linear-gradient(90deg, var(--gc-amber), var(--gc-copper), var(--gc-crimson));
    }

    table { width: 100%; border-collapse: collapse; font-size: 0.83rem; }
    th, td {
      text-align: left;
      padding: 10px 10px;
      border-bottom: 1px solid var(--gc-panel-border-subtle);
      vertical-align: middle;
    }
    th {
      font-family: var(--gc-font-display);
      color: var(--gc-text-muted);
      font-weight: 600;
      font-size: 0.73rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    code {
      font-family: var(--gc-font-mono);
      background: var(--gc-code-bg);
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--gc-panel-border-subtle);
      font-size: 0.77rem;
      color: var(--gc-sky);
    }
    .stamp-cmd {
      font-family: var(--gc-font-mono);
      font-size: 0.75rem;
      background: var(--gc-code-bg);
      border: 1px solid var(--gc-panel-border);
      border-radius: 8px;
      padding: 8px 10px;
      margin-top: 7px;
      color: var(--gc-text-primary);
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .rationale-cell {
      font-size: 0.78rem;
      color: var(--gc-text-secondary);
      max-width: 320px;
      line-height: 1.38;
    }
    .reset-main { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--gc-text-primary); }
    .reset-sub { font-size: 0.74rem; color: var(--gc-text-muted); }
    a { color: var(--gc-sky); text-decoration: none; }
    a:hover { text-decoration: underline; }
  
    /* v2.3.2 — Calm Simple View vs Operator Telemetry View, 6 Tabs, Activity Packs, Encyclopedia, Dream Team & Standalone */
    .version-pill { font-family: var(--gc-font-mono); font-size: 0.72rem; color: var(--gc-gold-300); border: 1px solid rgba(215,179,93,0.45); background: rgba(215,179,93,0.12); padding: 3px 10px; border-radius: 999px; letter-spacing: 0.08em; }
    .seg-switch { display: inline-flex; border: 1px solid var(--gc-panel-border); border-radius: 10px; overflow: hidden; background: var(--gc-input-bg); }
    .seg-switch button { border: none; background: transparent; color: var(--gc-text-muted); font: 600 0.8rem var(--gc-font-sans); padding: 8px 14px; cursor: pointer; transition: background .15s ease, color .15s ease; }
    .seg-switch button.active { background: var(--gc-gradient-gold); color: #141007; }
    .tabs-nav { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 14px; }
    .tab-btn { font: 600 0.83rem var(--gc-font-display); letter-spacing: 0.02em; padding: 10px 16px; border-radius: 10px; border: 1px solid var(--gc-panel-border-subtle); background: rgba(10,18,32,0.52); color: var(--gc-text-secondary); cursor: pointer; transition: all .15s ease; }
    html[data-theme="daylight"] .tab-btn { background: rgba(252,248,239,0.72); }
    .tab-btn:hover { color: var(--gc-gold-300); border-color: rgba(215,179,93,0.45); }
    .tab-btn.active { color: var(--gc-gold-300); border-color: var(--gc-gold-400); background: rgba(215,179,93,0.14); box-shadow: 0 -2px 0 var(--gc-gold-400) inset; }
    .tab-panel { display: none; }
    .tab-panel.active { display: block; }
    body.calm-view .operator-only { display: none !important; }
    .hero-spend { padding: 22px 26px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; margin-bottom: 14px; }
    .hero-spend .hero-val { font-family: var(--gc-font-display); font-size: 2.7rem; font-weight: 700; color: var(--gc-emerald); font-variant-numeric: tabular-nums; line-height: 1.05; }
    .hero-spend .hero-val.charged { color: var(--gc-crimson); }
    .ready-chips { display: flex; flex-wrap: wrap; gap: 7px; }
    .ready-chip.idle { background: rgba(139, 152, 181, 0.12); color: var(--gc-text-dim); border-color: rgba(139, 152, 181, 0.3); }
    .provider-group { margin-bottom: 10px; }
    .provider-group-title { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--gc-text-dim); margin-bottom: 6px; }
    .provider-group-title.pending { color: var(--gc-amber); }
    .provider-group-title.active { color: var(--gc-emerald); }
    .provider-group-item { padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
    .provider-group-item:last-child { border-bottom: none; }
    .provider-group-row td { background: rgba(0,0,0,0.35); color: var(--gc-text-dim); font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.05); }
    .ready-chip { font: 600 0.73rem var(--gc-font-mono); padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(109,181,138,0.45); background: rgba(109,181,138,0.13); color: var(--gc-emerald); }
    .ready-chip.off { border-color: var(--gc-panel-border); background: rgba(206,215,226,0.06); color: var(--gc-text-muted); }
    .ready-chip.waiting { border-color: rgba(255,143,90,0.45); background: rgba(255,143,90,0.14); color: var(--gc-copper); }
    .ready-chip-group { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px; }
    .ready-chip-group-label { font: 600 0.62rem var(--gc-font-mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--gc-text-dim); margin-right: 3px; }
    .ready-chip-sep { display: none; }
    .pack-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; }
    .pack-card { padding: 18px 20px; }
    .pack-stack-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin: 12px 0; }
    .stack-box { background: var(--gc-subbox-bg); border: 1px solid var(--gc-panel-border-subtle); border-radius: 10px; padding: 10px 12px; font-size: 0.8rem; }
    .stack-box .stack-title { font-family: var(--gc-font-display); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--gc-gold-300); margin-bottom: 6px; }
    .model-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
    .model-card { padding: 16px 18px; }
    .filter-pill { font: 600 0.75rem var(--gc-font-sans); padding: 6px 13px; border-radius: 999px; border: 1px solid var(--gc-panel-border); background: var(--gc-input-bg); color: var(--gc-text-secondary); cursor: pointer; }
    .filter-pill.active { background: var(--gc-gradient-gold); color: #141007; border-color: #f2d995; }
    .dream-slot { padding: 11px 13px; border: 1px dashed var(--gc-panel-border); border-radius: 10px; background: var(--gc-subbox-bg); margin-bottom: 9px; }
    .dream-slot label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--gc-gold-300); display: block; margin-bottom: 5px; font-weight: 600; }
    .dream-slot select, .dream-slot input { width: 100%; }
    .svg-card-preview { border-radius: 14px; overflow: hidden; border: 1px solid var(--gc-gold-400); background: #050912; box-shadow: 0 18px 42px rgba(0,0,0,0.45); }
    .svg-card-preview img { width: 100%; height: auto; display: block; }
    .standalone-card { padding: 18px 20px; }
    .standalone-card pre { background: var(--gc-code-bg); border: 1px solid var(--gc-panel-border-subtle); border-radius: 8px; padding: 11px 13px; overflow-x: auto; font-family: var(--gc-font-mono); font-size: 0.76rem; color: var(--gc-text-primary); margin: 10px 0; }
</style>
</head>
<body class="calm-view">
  <div class="wrap">
    <header class="glass-panel cockpit-header">
      <div>
        <div class="brand-eyebrow">Gas City &amp; Universal Standalone AI Dispatch Cockpit</div>
        <h1>
          gc-free-router v${VERSION} <span class="version-pill">CALM + OPERATOR UX</span>
          <span class="badge" id="policy-badge">ONLINE • STRICT $0.00 ONLY</span>
        </h1>
        <div class="card-sub">
          Calm Simple View by default • Switch to Operator Telemetry anytime •
          <button type="button" class="jargon-term" onclick="showJargon('Waterfall', this)">11-Provider Waterfall</button> •
          <button type="button" class="jargon-term" onclick="showJargon('Critical τ=0', this)">Quality Gate (Critical τ=0)</button> •
          <button type="button" class="jargon-term" onclick="showJargon('Zero-Train', this)">Zero-Train Privacy</button>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div id="utc-pill" class="badge info">Loading...</div>
        <div class="seg-switch" role="group" aria-label="Experience Density">
          <button id="view-calm-btn" class="active" type="button" onclick="setViewMode('calm')">Calm Simple View</button>
          <button id="view-operator-btn" type="button" onclick="setViewMode('operator')">Operator Telemetry</button>
        </div>
        <button class="btn" id="theme-toggle-btn" type="button" onclick="toggleGcTheme()">Daylight Paper</button>
        <button class="btn operator-only" id="sync-models-btn" type="button" onclick="syncUpstreamModels()">Sync Models</button>
        <button class="btn primary" id="refresh-btn" type="button" title="Refresh Quotas updates Gemini/agy and OpenRouter only; Claude/ChatGPT figures are manual" onclick="refresh(true)">Refresh Quotas</button>
      </div>
    </header>

    <nav class="tabs-nav" role="tablist" aria-label="FreeRouter Sections">
      <button class="tab-btn active" id="tab-btn-overview" type="button" onclick="switchTab('overview')">1. Calm Overview</button>
      <button class="tab-btn" id="tab-btn-packs" type="button" onclick="switchTab('packs')">2. Activity Packs (7)</button>
      <button class="tab-btn" id="tab-btn-encyclopedia" type="button" onclick="switchTab('encyclopedia')">3. Model Encyclopedia &amp; Benchmark</button>
      <button class="tab-btn" id="tab-btn-dreamteam" type="button" onclick="switchTab('dreamteam')">4. Viral Dream Team &amp; Share</button>
      <button class="tab-btn" id="tab-btn-standalone" type="button" onclick="switchTab('standalone')">5. Use Outside Gas City</button>
      <button class="tab-btn" id="tab-btn-live" type="button" onclick="switchTab('live')">6. Live In-Flight &amp; Audit</button>
    </nav>

    <div class="glass-panel glossary-bar" role="region" aria-label="Plain-English Jargon Guide">
      <span class="reset-sub" style="font-weight:600;color:var(--gc-text-secondary);">Plain-English Guide (click any term):</span>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        <button type="button" class="jargon-chip" onclick="showJargon('Zero-Train', this)">Zero-Train ?</button>
        <button type="button" class="jargon-chip" onclick="showJargon('Neurons', this)">Neurons ?</button>
        <button type="button" class="jargon-chip" onclick="showJargon('Critical τ=0', this)">Critical τ=0 ?</button>
        <button type="button" class="jargon-chip" onclick="showJargon('5h Window', this)">5h Window ?</button>
        <button type="button" class="jargon-chip" onclick="showJargon('Waterfall', this)">Waterfall ?</button>
        <button type="button" class="jargon-chip" onclick="showJargon('Project Policy', this)">Project Policy ?</button>
      </div>
    </div>

    <div class="glass-panel jargon-popover" id="jargon-popover" role="status" aria-live="polite">
      <div class="row-between">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge critical" id="jargon-popover-badge">PLAIN ENGLISH</span>
          <strong id="jargon-popover-title" style="font-family:var(--gc-font-display);font-size:1rem;"></strong>
        </div>
        <button type="button" class="btn" onclick="closeJargon()" style="padding:3px 9px;">Close ×</button>
      </div>
      <div id="jargon-popover-body" style="margin-top:6px;font-size:0.86rem;color:var(--gc-text-primary);"></div>
      <div id="jargon-popover-tip" class="reset-sub" style="margin-top:5px;"></div>
    </div>

    <!-- TAB 1: CALM OVERVIEW -->
    <section class="tab-panel active" id="tab-overview">
      <div class="glass-panel hero-spend">
        <div>
          <div class="card-label">Today's Paid API Spend Guarantee</div>
          <div class="hero-val" id="paid-spend-val">$0.0000</div>
          <div class="bar" style="max-width:260px;"><div class="bar-fill" id="paid-bar"></div></div>
          <div class="card-sub" id="paid-spend-sub">All paid API models blocked pre-flight (HTTP 403)</div>
        </div>
        <div style="flex:1;min-width:280px;">
          <div class="card-label">Provider Health At-A-Glance</div>
          <div class="ready-chips" id="ready-chips"></div>
          <div class="card-sub" id="req-summary-inline" style="margin-top:8px;"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <button class="btn primary" type="button" onclick="switchTab('packs')">Pick an Activity Pack →</button>
          <button class="btn" type="button" onclick="switchTab('dreamteam')">Build &amp; Share Dream Team →</button>
        </div>
      </div>

      <div class="glass-panel card" id="provider-groups" style="margin-top:14px;">
        <div class="card-label">Providers</div>
        <div id="provider-groups-list" class="card-sub">Loading...</div>
      </div>

      <div class="grid">
        <div class="glass-panel card">
          <div class="card-label">Cloudflare Free <button type="button" class="jargon-term" onclick="showJargon('Neurons', this)">Neurons</button></div>
          <div class="card-val" id="cf-neurons">0 / 9,500</div>
          <div class="bar"><div class="bar-fill" id="cf-bar"></div></div>
          <div class="card-sub" id="cf-reset-sub">Resets at 00:00 UTC</div>
        </div>
        <div class="glass-panel card">
          <div class="card-label">Cloudflare AI Gateway Cache</div>
          <div class="card-val" id="cf-gw">Checking...</div>
          <div class="card-sub" id="cf-gw-sub">1h edge prompt cache + unified analytics</div>
        </div>
        <div class="glass-panel card">
          <div class="card-label">Subscription List-Value Covered</div>
          <div class="card-val" id="gc-ledger-val" style="color: var(--gc-sky)">$0.00</div>
          <div class="card-sub" id="gc-ledger-sub">From .gc/usage.jsonl list-price equivalent</div>
        </div>
      </div>

      <div class="grid">
        <div class="glass-panel card">
          <h2><span>Google Antigravity (<button type="button" class="jargon-term" onclick="showJargon('5h Window', this)">agy</button>)</span><span class="badge info" id="agy-badge">agy</span></h2>
          <div id="agy-body" class="card-sub">Polling <code>agy usage --json</code>...</div>
        </div>
        <div class="glass-panel card">
          <h2><span>Anthropic Claude (Ultra &amp; Fable)</span><span class="badge slate" id="claude-badge">Claude</span></h2>
          <div id="claude-body" class="card-sub">Polling <code>claude</code> telemetry...</div>
          <div style="margin-top:8px;"><button type="button" class="btn" onclick="calibrateTool('claude')">Paste Claude usage…</button></div>
        </div>
        <div class="glass-panel card">
          <h2><span>OpenAI ChatGPT &amp; Codex</span><span class="badge slate" id="codex-badge">ChatGPT/Codex</span></h2>
          <div id="codex-body" class="card-sub">Polling <code>codex</code> telemetry...</div>
          <div style="margin-top:8px;"><button type="button" class="btn" onclick="calibrateTool('codex')">Paste ChatGPT usage…</button></div>
        </div>
        <div class="glass-panel card">
          <h2><span>OpenRouter &amp; Paid Token Credits</span><span class="badge warn" id="or-badge">Checking</span></h2>
          <div id="or-body" class="card-sub">Checking OpenRouter key &amp; credit balance...</div>
        </div>
      </div>

      <div class="glass-panel card operator-only" style="margin-top:14px;">
        <h2><span>Full 11-Provider Free-Token Waterfall Telemetry</span><span class="badge slate">Operator View</span></h2>
        <div style="overflow-x:auto;">
          <table>
            <thead><tr><th>Provider</th><th>Active / Ring Model(s)</th><th>Trains on Data?</th><th>State</th><th>Next Quota Reset</th><th>Reqs</th><th>Tokens (In/Out)</th></tr></thead>
            <tbody id="providers-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- TAB 2: ACTIVITY PACKS -->
    <section class="tab-panel" id="tab-packs">
      <div class="glass-panel card" style="margin-bottom:14px;">
        <h2><span>7 Templated Activity Packs — Curated Specialist Model Stacks</span><span class="badge info">$0 Free • Paid API • Subscription</span></h2>
        <div class="card-sub">Stop guessing which single model fits every job. Select a curated Activity Pack for Research, Coding, UI &amp; UX, Frontend, Backend, Video, or Illustration — with side-by-side $0 Free, Paid API, and Subscription stacks.</div>
      </div>
      <div class="pack-grid" id="packs-wrap"><div class="glass-panel card">Loading 7 Activity Packs...</div></div>
    </section>

    <!-- TAB 3: MODEL ENCYCLOPEDIA & BENCHMARK -->
    <section class="tab-panel" id="tab-encyclopedia">
      <div class="glass-panel card" style="margin-bottom:14px;">
        <h2><span>Head-to-Head Model Selector Benchmark (6 Workloads • 120 Simulated Requests)</span><span class="badge critical">Verified v2.3.2</span></h2>
        <div class="card-sub" style="margin-bottom:10px;">Benchmarked deterministically across Mayor Critical ADRs, Proprietary Zero-Train Refactors, 3-Polecat 429 Burst Storms, 1M-Token Repo Synthesis, Witness Patrols, and 9,500-Neuron Cap Protection.</div>
        <div id="benchmark-wrap" style="overflow-x:auto;">Running head-to-head selector benchmark...</div>
      </div>

      <div class="glass-panel card" style="margin-bottom:14px;">
        <h2><span>Model Capability &amp; Unsuitability Encyclopedia</span><span class="badge info" id="enc-count-badge">All Models</span></h2>
        <div class="controls">
          <input class="inp" id="encyclopedia-search" placeholder="Search model, capability, role, or unsuitability..." oninput="renderEncyclopedia()" style="min-width:240px;flex:1;" />
          <div style="display:flex;flex-wrap:wrap;gap:6px;" id="encyclopedia-pills">
            <button class="filter-pill active" type="button" data-filter="all" onclick="setEncyclopediaFilter('all')">All Tiers</button>
            <button class="filter-pill" type="button" data-filter="free" onclick="setEncyclopediaFilter('free')">$0 Free Pool</button>
            <button class="filter-pill" type="button" data-filter="zero-train" onclick="setEncyclopediaFilter('zero-train')">Zero-Train Only</button>
            <button class="filter-pill" type="button" data-filter="critical" onclick="setEncyclopediaFilter('critical')">Critical τ=0 Frontier</button>
            <button class="filter-pill" type="button" data-filter="subscription" onclick="setEncyclopediaFilter('subscription')">Subscriptions</button>
            <button class="filter-pill" type="button" data-filter="paid-api" onclick="setEncyclopediaFilter('paid-api')">Paid API</button>
          </div>
        </div>
      </div>
      <div class="model-grid" id="encyclopedia-wrap"></div>
    </section>

    <!-- TAB 4: VIRAL DREAM TEAM & SHARE -->
    <section class="tab-panel" id="tab-dreamteam">
      <div class="grid-2">
        <div class="glass-panel card">
          <h2><span>Build &amp; Share Your LLM Dream Team</span><span class="badge critical">Zero-Secret Sanitized</span></h2>
          <div class="card-sub" style="margin-bottom:10px;">Assemble your 5-role AI roster, preview a 1200×630 Steampunk-Glassmorphic trading card, and share a URL or social card — API keys are never included.</div>
          <div class="controls">
            <button class="btn" type="button" onclick="loadDreamPreset('zero-dollar-steampunk')">Preset: $0 Steampunk Town</button>
            <button class="btn" type="button" onclick="loadDreamPreset('hybrid-zero-train-architect')">Preset: 100% Zero-Train</button>
            <button class="btn" type="button" onclick="loadDreamPreset('creative-video-studio')">Preset: Video &amp; Design Studio</button>
          </div>
          <div class="dream-slot"><label>Team Name &amp; Handle</label>
            <div style="display:flex;gap:8px;">
              <input class="inp" id="dream-name" value="Zero-Dollar Steampunk Town" oninput="refreshDreamTeam()" />
              <input class="inp" id="dream-handle" value="@SteampunkZero" oninput="refreshDreamTeam()" style="max-width:170px;" />
            </div>
          </div>
          <div class="dream-slot"><label>1. Architect (Strategy &amp; ADRs)</label><input class="inp" id="dream-architect" value="Gemini 4 Carbon (agy)" oninput="refreshDreamTeam()" /></div>
          <div class="dream-slot"><label>2. Sprinter (Fast Multi-File Coding)</label><input class="inp" id="dream-sprinter" value="thinkingmachines/inkling-2-mini ($0 NIM)" oninput="refreshDreamTeam()" /></div>
          <div class="dream-slot"><label>3. Heavy Lifter (Refinery &amp; Critical τ=0)</label><input class="inp" id="dream-heavy" value="nvidia/nemotron-3-ultra-550b-a55b ($0 NIM)" oninput="refreshDreamTeam()" /></div>
          <div class="dream-slot"><label>4. High-RPM Scout (Patrol &amp; Triage)</label><input class="inp" id="dream-scout" value="openai/gpt-oss-20b ($0 Groq + CF Cache)" oninput="refreshDreamTeam()" /></div>
          <div class="dream-slot"><label>5. Creative &amp; 1M Researcher (Video &amp; Docs)</label><input class="inp" id="dream-creative" value="gemini-3.5-flash (1M Context $0)" oninput="refreshDreamTeam()" /></div>
          <div class="controls" style="margin-top:12px;">
            <button class="btn primary" type="button" onclick="downloadDreamSvg()">Download 1200×630 SVG Card</button>
            <button class="btn" type="button" onclick="copyDreamUrl(this)">Copy Share URL</button>
            <button class="btn" type="button" onclick="copyDreamSocial(this)">Copy X / LinkedIn / Discord Post</button>
          </div>
        </div>
        <div class="glass-panel card">
          <h2><span>Steampunk-Glassmorphic Trading Card Preview</span><span class="badge info">1200 × 630 SVG</span></h2>
          <div class="svg-card-preview" id="dream-svg-box"><img id="dream-svg-img" src="/v1/dream-team/card.svg" alt="LLM Dream Team SVG Trading Card" /></div>
          <div class="sub-box" style="margin-top:12px;">
            <div class="card-label">Shareable Post Preview</div>
            <pre id="dream-post-preview" style="white-space:pre-wrap;font-family:var(--gc-font-mono);font-size:0.76rem;margin:6px 0 0;color:var(--gc-text-primary);"></pre>
          </div>
        </div>
      </div>
    </section>

    <!-- TAB 5: STANDALONE UNIVERSAL PROXY -->
    <section class="tab-panel" id="tab-standalone">
      <div class="glass-panel card" style="margin-bottom:14px;">
        <h2><span>Works Outside Gas City — Zero-Dependency Universal OpenAI Proxy</span><span class="badge">Node &ge; 20 • 0 npm deps</span></h2>
        <div class="card-sub">FreeRouter works standalone with <strong>any OpenAI-compatible IDE, CLI, or SDK</strong> — no Gas City installation required. Every client gets the 11-provider $0 waterfall, Critical τ=0 gate, Zero-Train privacy shield, and live :4010 audit ledger.</div>
      </div>
      <div class="grid-2">
        <div class="glass-panel standalone-card">
          <h3>Cursor &amp; Continue.dev</h3>
          <pre id="snip-cursor">OPENAI_BASE_URL=http://127.0.0.1:4010/v1
OPENAI_API_KEY=gcctx|project=my-app|tolerance=moderate
Model: gc-free-private  (or gc-free-coding / gc-critical)</pre>
          <button class="btn" type="button" onclick="copyTextEl('snip-cursor', this)">Copy Cursor / Continue Config</button>
        </div>
        <div class="glass-panel standalone-card">
          <h3>Aider, OpenCode &amp; CLI Agents</h3>
          <pre id="snip-aider">export OPENAI_API_BASE="http://127.0.0.1:4010/v1"
export OPENAI_API_KEY="gcctx|project=my-app|tolerance=critical"
aider --model openai/gc-critical</pre>
          <button class="btn" type="button" onclick="copyTextEl('snip-aider', this)">Copy Aider / CLI Snippet</button>
        </div>
        <div class="glass-panel standalone-card">
          <h3>Python (openai / LangChain / CrewAI)</h3>
          <pre id="snip-py">from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:4010/v1",
                api_key="gcctx|project=my-app|tolerance=strict")
res = client.chat.completions.create(
    model="gc-free-private",
    messages=[{"role": "user", "content": "Review auth.py"}])</pre>
          <button class="btn" type="button" onclick="copyTextEl('snip-py', this)">Copy Python Snippet</button>
        </div>
        <div class="glass-panel standalone-card">
          <h3>TypeScript / Vercel AI SDK</h3>
          <pre id="snip-ts">import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
const freerouter = createOpenAICompatible({
  name: "freerouter",
  baseURL: "http://127.0.0.1:4010/v1",
  apiKey: "gcctx|project=my-app|tolerance=moderate"
});</pre>
          <button class="btn" type="button" onclick="copyTextEl('snip-ts', this)">Copy TypeScript Snippet</button>
        </div>
      </div>
    </section>

    <!-- TAB 6: LIVE IN-FLIGHT, RECOMMENDER, POLICIES & AUDIT -->
    <section class="tab-panel" id="tab-live">
      <div class="glass-panel inflight-bar" id="inflight-panel">
        <div class="row-between">
          <div>
            <span class="dot" id="inflight-dot"></span>
            <strong id="inflight-title">Live In-Flight Model Calls: 0 active</strong>
          </div>
          <span class="reset-sub" id="discovery-sub">Auto-tagged by Project (Rig), Job (Bead ID), Quality Gate &amp; Plain-English Rationale</span>
        </div>
        <div id="inflight-list"></div>
      </div>

      <div class="grid-2">
        <div class="glass-panel card">
          <h2>
            <span>Role, Task &amp; <button type="button" class="jargon-term" onclick="showJargon('Critical τ=0', this)">Quality Gate</button> Recommender</span>
            <span class="badge info">provider-forge</span>
          </h2>
          <div class="controls">
            <select class="inp" id="rec-role" onchange="loadRecommendation()">
              <option value="polecat">Role: Polecat (Feature/Bug Worker)</option>
              <option value="mayor">Role: Mayor (Global Coordinator)</option>
              <option value="refinery">Role: Refinery (PR Review &amp; Merge)</option>
              <option value="witness">Role: Witness (Rig Health Patrol)</option>
              <option value="deacon">Role: Deacon (Town Watchdog)</option>
              <option value="dog">Role: Dog (Utility/Cleanup Runner)</option>
            </select>
            <select class="inp" id="rec-task" onchange="loadRecommendation()">
              <option value="">Task: Role Default</option>
              <option value="feature-coding">Task: Feature Coding</option>
              <option value="deep-architecture">Task: Deep Architecture</option>
              <option value="code-review">Task: Code Review &amp; Security</option>
              <option value="long-context-research">Task: Long-Context Repo Scan</option>
              <option value="fast-patrol">Task: Fast Patrol / Triage</option>
            </select>
            <select class="inp" id="rec-tolerance" onchange="loadRecommendation()">
              <option value="moderate">Gate: Moderate (τ &lt; 0.05 • Default)</option>
              <option value="critical">Gate: Critical (τ = 0 • Never Downgrade)</option>
              <option value="strict">Gate: Strict (τ &lt; 0.02 • ≥30B/70B+)</option>
              <option value="lenient">Gate: Lenient (τ &lt; 0.10 • Fast Patrols)</option>
            </select>
            <label style="font-size:0.79rem;color:var(--gc-text-muted);display:flex;align-items:center;gap:5px;">
              <input type="checkbox" id="rec-notrain" onchange="loadRecommendation()" />
              Zero-Train Only
            </label>
          </div>
          <div id="rec-output" class="card-sub">Computing live suitability scores &amp; formula bead metadata...</div>
        </div>

        <div class="glass-panel card">
          <h2>
            <span>Per-Project Exclusive Tier &amp; <button type="button" class="jargon-term" onclick="showJargon('Project Policy', this)">Project Policy</button></span>
            <span class="badge slate">Rig Guardrails</span>
          </h2>
          <div class="controls">
            <input class="inp" id="pol-project" placeholder="Project / Rig (e.g. Gas_City_Tutor)" style="min-width:175px;" />
            <select class="inp" id="pol-mode">
              <option value="optimum-mix">Mode: Optimum Mix (Free + Budgeted)</option>
              <option value="free-only">Mode: Free Allowance Only ($0)</option>
              <option value="subscription-only">Mode: Subscription Only (agy/claude/codex)</option>
              <option value="paid-api-only">Mode: Paid Commercial API Only</option>
            </select>
            <select class="inp" id="pol-sub">
              <option value="agy">Sub: agy (Gemini)</option>
              <option value="claude">Sub: claude (Max)</option>
              <option value="codex">Sub: codex (ChatGPT)</option>
            </select>
            <label style="font-size:0.79rem;color:var(--gc-text-muted);display:flex;align-items:center;gap:5px;">
              <input type="checkbox" id="pol-notrain" />
              Block Data-Training
            </label>
            <button class="btn primary" type="button" onclick="saveProjectPolicy()">Save Policy</button>
          </div>
          <div id="policies-output" class="card-sub">No custom project overrides yet.</div>
        </div>
      </div>

      <div class="glass-panel card" style="margin-bottom: 16px;">
        <h2>
          <span>Live In-Flight &amp; Audit History by Project, Job (Bead ID), Quality Gate &amp; Plain-English Rationale</span>
          <span class="badge info" id="audit-count-badge">0 logged calls</span>
        </h2>
        <div id="audit-projects-wrap" style="margin-bottom: 14px;"></div>
        <div class="controls">
          <input class="inp" id="aud-filter-project" placeholder="Filter by Project (e.g. Gas_City_Tutor)" oninput="loadAuditLog()" />
          <input class="inp" id="aud-filter-job" placeholder="Filter by Job / Bead (e.g. gct-429)" oninput="loadAuditLog()" />
          <input class="inp" id="aud-filter-model" placeholder="Filter by Provider/Model" oninput="loadAuditLog()" />
          <select class="inp" id="aud-filter-tolerance" onchange="loadAuditLog()">
            <option value="">All Quality Gates</option>
            <option value="critical">Gate: Critical (τ = 0)</option>
            <option value="strict">Gate: Strict (τ &lt; 0.02)</option>
            <option value="moderate">Gate: Moderate (τ &lt; 0.05)</option>
            <option value="lenient">Gate: Lenient (τ &lt; 0.10)</option>
          </select>
          <button class="btn" type="button" onclick="clearAuditFilters()">Clear Filters</button>
        </div>
        <div style="overflow-x:auto;">
          <table>
            <thead><tr><th>Time (Local)</th><th>Project / Rig</th><th>Job / Bead</th><th>Agent Role</th><th>Provider / Model Used</th><th>Quality Gate</th><th>Plain-English Rationale</th><th>Tier &amp; Privacy</th><th>Latency</th><th>Tokens</th><th>Cost</th></tr></thead>
            <tbody id="audit-tbody"><tr><td colspan="11" style="color:var(--gc-text-muted);">No audited model calls yet.</td></tr></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>

  <script>
let latestData = null;

    const JARGON_DICTIONARY = {
      "Zero-Train": {
        title: "Zero-Train (Private-Safe AI Endpoint)",
        body: "The AI provider contractually guarantees your prompts, source code, and model replies are never stored to train or fine-tune future AI models.",
        tip: "Gas City Tip: Enable 'Zero-Train Only' or use model 'gc-free-private' when working on proprietary or non-public repositories."
      },
      "Neurons": {
        title: "Cloudflare Workers AI Neurons (Daily Compute Budget)",
        body: "Neurons measure GPU inference work on Cloudflare Workers AI. Every account gets 10,000 free Neurons per UTC day, but paid Workers accounts auto-bill past 10,000.",
        tip: "Gas City Tip: gc-free-router enforces a local 9,500-Neuron safety watermark (95%) and seamlessly fails over to Groq or OVHcloud before any charge can occur."
      },
      "Critical τ=0": {
        title: "Critical (τ=0) — Top-tier only",
        body: "Only top-tier models may answer. In practice, the model name must contain 70b/120b/405b/550b, R1, Kimi-K3, Opus, Sonnet, GPT-5, Gemini-2.5-Pro, DeepSeek-V4 (non-flash), DeepSeek-chat or Qwen3-coder, or be flagged top-tier in the catalog. If none is available, the request fails (HTTP 503) instead of silently using a smaller model. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Pass header 'x-gc-tolerance: critical' or virtual model 'gc-critical' for ADRs, threat models, and security reviews."
      },
      "Strict": {
        title: "Strict (τ<0.02) — Prefer bigger models",
        body: "The router tries the bigger standard/frontier models first and moves small fast models to the end of the queue, but it will still use them if nothing else is free. The recommendation panel hides the fast models completely, so the router and the panel behave differently. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Use for careful work where a slightly slower but stronger model is worth it."
      },
      "Moderate": {
        title: "Moderate (τ<0.05, default) — No quality filter",
        body: "No quality filter. The router tries providers in its fixed priority order and uses the first one that has a key, is free and is not rate-limited. All current traffic uses this. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: This is the default for most work."
      },
      "Lenient": {
        title: "Lenient (τ<0.10) — Fast models OK",
        body: "Routing is identical to Moderate. Only the recommendation panel scores fast, cheap models a little higher. τ is only a label; the router never measures it.",
        tip: "Gas City Tip: Use for patrol/background work where cost matters more than quality."
      },
      "5h Window": {
        title: "5-Hour Rolling Subscription Quota Window",
        body: "Flat-rate CLI coding subscriptions (Antigravity Gemini, Claude Max, ChatGPT Codex) meter usage in rolling 5-hour buckets plus a 7-day weekly cap rather than charging per token.",
        tip: "Gas City Tip: Offload background patrols (Witness, Deacon, Dogs) to $0 free API allowances so your 5h subscription window stays 100% available for Mayor and complex refactors."
      },
      "Waterfall": {
        title: "Self-Healing 11-Provider Free-Token Waterfall",
        body: "Instead of failing when one free provider hits a 429 rate limit, gc-free-router walks an ordered priority list of 11 providers — placing rate-limited endpoints on Retry-After cooldown and streaming from the next healthy provider.",
        tip: "Gas City Tip: Even with zero API keys configured, the waterfall falls through cleanly to OVHcloud's keyless EU Zero-Train sandbox."
      },
      "Project Policy": {
        title: "Per-Project (Rig) Exclusive Tier & Privacy Policy",
        body: "A durable rule tying a specific repository or Gas City rig to Free-Only ($0), Subscription-Only, Paid-API-Only, or Optimum Mix — plus optional mandatory Zero-Train enforcement.",
        tip: "Gas City Tip: Lock public tutorials to 'free-only' ($0) while locking private client rigs to 'Zero-Train' or 'subscription-only'."
      }
    };

    function syncThemeButtonLabel() {
      const btn = document.getElementById("theme-toggle-btn");
      if (!btn) return;
      const cur = document.documentElement.getAttribute("data-theme") || "night";
      btn.textContent = cur === "daylight" ? "Steampunk Night" : "Daylight Paper";
    }

    function toggleGcTheme() {
      const cur = document.documentElement.getAttribute("data-theme") || "night";
      const next = cur === "daylight" ? "night" : "daylight";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("gascity:theme", next);
      } catch (e) {}
      syncThemeButtonLabel();
    }

    function showJargon(termKey, triggerEl) {
      const info = JARGON_DICTIONARY[termKey];
      if (!info) return;
      const pop = document.getElementById("jargon-popover");
      const titleEl = document.getElementById("jargon-popover-title");
      const bodyEl = document.getElementById("jargon-popover-body");
      const tipEl = document.getElementById("jargon-popover-tip");
      const badgeEl = document.getElementById("jargon-popover-badge");

      document.querySelectorAll(".jargon-chip, .jargon-term").forEach((el) => el.classList.remove("active"));
      if (triggerEl) triggerEl.classList.add("active");

      badgeEl.textContent = termKey.toUpperCase();
      titleEl.textContent = info.title;
      bodyEl.textContent = info.body;
      tipEl.textContent = info.tip;
      pop.classList.add("open");
    }

    function closeJargon() {
      document.getElementById("jargon-popover").classList.remove("open");
      document.querySelectorAll(".jargon-chip, .jargon-term").forEach((el) => el.classList.remove("active"));
    }

    document.addEventListener("click", (ev) => {
      const link = ev.target && ev.target.closest ? ev.target.closest(".aud-project-link") : null;
      if (!link) return;
      ev.preventDefault();
      const el = document.getElementById("aud-filter-project");
      if (el) el.value = link.dataset.project || "";
      loadAuditLog();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeJargon();
    });

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString();
    }

    function renderToleranceBadge(tol) {
      const t = String(tol || "moderate").toLowerCase();
      const map = {
        critical: { key: "Critical τ=0", cls: "badge critical", html: "🔒 Critical τ=0" },
        strict: { key: "Strict", cls: "badge info", html: "Strict τ&lt;0.02" },
        lenient: { key: "Lenient", cls: "badge slate", html: "Lenient τ&lt;0.10" },
        moderate: { key: "Moderate", cls: "badge slate", html: "Moderate τ&lt;0.05" },
      };
      const m = map[t] || map.moderate;
      return '<button type="button" class="' + m.cls + ' jargon-term" data-jargon="' + esc(m.key) + '" onclick="showJargon(this.dataset.jargon, this)">' + m.html + '</button>';
    }

    function fmtCountdownMs(targetMs, nowMs) {
      if (!targetMs) return null;
      const sec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
      if (sec <= 0) return "resetting now...";
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      if (d > 0) return d + "d " + h + "h " + String(m).padStart(2, "0") + "m";
      if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m " + String(s).padStart(2, "0") + "s";
      if (m > 0) return m + "m " + String(s).padStart(2, "0") + "s";
      return s + "s";
    }

    function fmtAge(ageSec) {
      const s = Number(ageSec || 0);
      if (s < 3600) return Math.max(1, Math.round(s / 60)) + "m";
      if (s < 86400) return Math.round(s / 3600) + "h";
      return Math.round(s / 86400) + "d";
    }

    function fmtLocalClock(targetMs) {
      if (!targetMs) return "";
      try {
        const dt = new Date(targetMs);
        const sameDay = dt.toDateString() === new Date().toDateString();
        return sameDay
          ? dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " local"
          : dt.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
            dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      } catch {
        return "";
      }
    }

    // One line per resting model: its own wait, never the provider's.
    function renderModelWaits(p, nowMs) {
      if (!p.configured || p.quotaExhaustedUntilReset) return "";
      const line = (text) => '<div class="reset-sub">' + text + '</div>';
      const resting = (p.models || []).filter((m) => m.cooldown);
      let html = resting.map((m) =>
        line('<code>' + esc(m.id) + '</code> rests ' + esc(fmtCountdownMs(m.cooldown.untilMs, nowMs)) + " (" + esc(m.cooldown.why) + ")")
      ).join("");
      const h = p.headerReset;
      if (h && h.modelId && p.models.length > 1 && !resting.some((m) => m.id === h.modelId)) {
        html += line('Limit of <code>' + esc(h.modelId) + '</code> resets in ' + esc(fmtCountdownMs(h.atMs, nowMs)) + " (" + esc(h.header) + ")");
      }
      return html;
    }

    // One line per model that its provider has taken out of service for now.
    function renderOutOfService(p, nowMs) {
      return (p.configured ? p.models || [] : [])
        .filter((m) => m.outOfServiceUntilMs > nowMs)
        .map((m) =>
          '<div class="reset-sub"><span class="badge copper">OUT OF SERVICE</span> <code>' + esc(m.id) +
          '</code> taken out of service by the provider; asked again in ' + esc(fmtCountdownMs(m.outOfServiceUntilMs, nowMs)) + '</div>'
        ).join("");
    }

    // One line per free model that is stopped because an answer of it named a cost. It does not end by waiting.
    function renderStoppedForCharge(p, charges) {
      return (charges || [])
        .filter((c) => c.providerId === p.id)
        .map((c) =>
          '<div class="reset-sub"><span class="badge danger">STOPPED: COST</span> <code>' + esc(c.modelId) +
          '</code> is free, but named a cost of $' + esc(c.costUsd) + ' in ' + esc(c.count) + (c.count === 1 ? ' answer' : ' answers') +
          '. Check the bill at the provider, then run <code>gc freerouter clear-refusals ' + esc(c.compositeId) + '</code></div>'
        ).join("");
    }

    function renderInflight(inflight, nowMs) {
      const panel = document.getElementById("inflight-panel");
      const dot = document.getElementById("inflight-dot");
      const title = document.getElementById("inflight-title");
      const listEl = document.getElementById("inflight-list");
      const items = Array.isArray(inflight) ? inflight : [];

      if (items.length === 0) {
        panel.classList.remove("active");
        dot.classList.remove("live");
        title.textContent = "Live In-Flight Model Calls: 0 active right now";
        listEl.innerHTML = "";
        return;
      }

      panel.classList.add("active");
      dot.classList.add("live");
      title.textContent = "Live In-Flight Model Calls: " + items.length + " streaming/running right now";
      listEl.innerHTML = items.map((it) => {
        const elapsedSec = ((nowMs - it.startedAtMs) / 1000).toFixed(1);
        const mod = it.providerId && it.modelId ? (it.providerId + "/" + it.modelId) : it.requestedModel;
        const trainBadge = it.trainsOnData
          ? '<span class="badge copper">Trains: YES</span>'
          : '<span class="badge">Zero-Train</span>';
        const tolBadge = renderToleranceBadge(it.tolerance);
        return '<div class="sub-box gold-trim">' +
          '<div class="row-between">' +
            '<div>' +
              '<span class="badge info">' + esc(it.project) + '</span> ' +
              '<code>' + esc(it.job) + '</code> • ' +
              '<span class="reset-sub">' + esc(it.agent) + '</span> → ' +
              '<strong><code>' + esc(mod) + '</code></strong>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              tolBadge +
              trainBadge +
              '<span class="badge slate">' + esc(elapsedSec) + 's</span>' +
            '</div>' +
          '</div>' +
          (it.rationale ? '<div class="reset-sub" style="margin-top:5px;">' + esc(it.rationale) + '</div>' : '') +
        '</div>';
      }).join("");
    }

    function usedFillPct(b) {
      const u = b.usedPct != null ? b.usedPct : (b.remainingPct != null ? 100 - b.remainingPct : null);
      return u == null ? null : Math.max(0, Math.min(100, u));
    }

    function renderSubscriptions(accounts, paidBudget, nowMs) {
      if (!accounts) return;
      const subs = accounts.subscriptions || [];
      const agy = subs.find((s) => s.provider === "antigravity");
      const claude = subs.find((s) => s.provider === "claude");
      const codex = subs.find((s) => s.provider === "codex");

      const agyBadge = document.getElementById("agy-badge");
      const agyBody = document.getElementById("agy-body");
      if (agy && agy.loggedIn) {
        agyBadge.textContent = "LIVE • ZERO-TRAIN";
        agyBadge.className = "badge";
        const boxes = [];
        for (const g of agy.groups || []) {
          const gLabel = g.displayName || g.name;
          for (const b of g.buckets || []) {
            if (b.disabled) continue;
            const used = usedFillPct(b);
            const cd = fmtCountdownMs(b.resetAtMs, nowMs);
            const loc = fmtLocalClock(b.resetAtMs);
            const lowClass = used != null && used >= 85 ? "low" : "";
            const barPct = used == null ? 0 : used;
            const badge = used == null ? "Unknown" : Math.round(used) + "% used • " + Math.round(100 - used) + "% left";
            boxes.push(
              '<div class="sub-box">' +
                '<div class="row-between">' +
                  '<strong>' + esc(gLabel) + ' • ' + esc(b.name.replace(" Limit Remaining", "")) + '</strong>' +
                  '<span class="badge ' + (used != null && used >= 85 ? "danger" : "info") + '">' + esc(badge) + '</span>' +
                '</div>' +
                '<div class="bar"><div class="bar-fill ' + lowClass + '" style="width:' + barPct + '%"></div></div>' +
                '<div class="reset-sub" style="margin-top:5px;">' +
                  (cd ? 'Resets in <strong>' + esc(cd) + '</strong> (' + esc(loc) + ')' : esc(b.description)) +
                '</div>' +
              '</div>'
            );
          }
        }
        agyBody.innerHTML = boxes.join("") || "No active quota buckets.";
      } else {
        agyBadge.textContent = "OFFLINE";
        agyBadge.className = "badge warn";
        agyBody.innerHTML = "Run <code>agy login</code> to view live Gemini &amp; AGY quota bars.";
      }

      function renderBucketList(buckets) {
        return (buckets || []).map((bk) => {
          const used = usedFillPct(bk);
          const cd = fmtCountdownMs(bk.resetAtMs, nowMs);
          const loc = fmtLocalClock(bk.resetAtMs);
          const lowClass = used != null && used >= 85 ? "low" : "";
          const barPct = used == null ? 0 : used;
          const isUnknown = used == null;
          const badge = isUnknown ? "Unknown since reset — click Paste usage" : Math.round(used) + "% used • " + Math.round(100 - used) + "% left";
          const ageNote = bk.calibratedAtIso ? "Manual snapshot from " + esc(fmtLocalClock(bk.calibratedAtMs || Date.parse(bk.calibratedAtIso)) || bk.calibratedAtIso) + (bk.ageSec != null ? " (" + esc(fmtAge(bk.ageSec)) + " ago)" : "") : "";
          return (
            '<div class="sub-box">' +
              '<div class="row-between">' +
                '<strong>' + esc(bk.name) + '</strong>' +
                '<span class="badge ' + (used != null && used >= 85 ? "danger" : "info") + '">' + esc(badge) + '</span>' +
              '</div>' +
              '<div class="bar"><div class="bar-fill ' + lowClass + '" style="width:' + barPct + '%"></div></div>' +
              '<div class="reset-sub" style="margin-top:5px;">' +
                (cd ? 'Resets in <strong>' + esc(cd) + '</strong> (' + esc(loc) + ')' : '') +
                (bk.dayOfCycle ? (cd ? ' • ' : '') + esc(bk.dayOfCycle) : '') +
                (bk.note ? ' • ' + esc(bk.note) : '') +
                (ageNote ? ' • <em>' + ageNote + '</em>' : '') +
              '</div>' +
            '</div>'
          );
        }).join("");
      }

      const claudeBadge = document.getElementById("claude-badge");
      const claudeBody = document.getElementById("claude-body");
      if (claude && claudeBody) {
        const plan = claude.planTier
          ? claude.planTier.toUpperCase().replace("_", " ")
          : (claude.subscriptionType || "Not signed in");
        if (claudeBadge) {
          claudeBadge.textContent = claude.loggedIn ? "ACTIVE • " + plan + " • ZERO-TRAIN" : "LOGGED OUT";
          claudeBadge.className = "badge " + (claude.loggedIn ? "" : "warn");
        }
        const b = claude.localBurn || {};
        const claudeBars = renderBucketList(claude.buckets);
        claudeBody.innerHTML =
          (claudeBars || '<div class="sub-box"><div class="reset-sub">Click <strong>Paste Claude usage…</strong> to paste your claude.ai Ultra &amp; Fable % bars.</div></div>') +
          '<div class="reset-sub" style="margin-top:6px;">Anthropic Claude CLI only • <strong>5h:</strong> ' +
          fmtNum(b.turns5h) + ' turns (' + fmtNum((b.tokensIn5h || 0) + (b.tokensOut5h || 0)) + ' tok) • <strong>7d:</strong> ' +
          fmtNum(b.turns7d) + ' turns' +
          (b.turnsSinceSync ? ' • <strong>Since sync:</strong> +' + fmtNum(b.turnsSinceSync) + ' turns' : '') +
          '</div>';
      }

      const codexBadge = document.getElementById("codex-badge");
      const codexBody = document.getElementById("codex-body");
      if (codex && codexBody) {
        if (codexBadge) {
          codexBadge.textContent = codex.loggedIn ? (codex.authMode || "ChatGPT Active") : "LOGGED OUT";
          codexBadge.className = "badge " + (codex.loggedIn ? "" : "warn");
        }
        const cb = codex.localBurn || {};
        const codexBars = renderBucketList(codex.buckets);
        codexBody.innerHTML =
          (codexBars || '<div class="sub-box"><div class="reset-sub">Click <strong>Paste ChatGPT usage…</strong> to paste your 5-hour &amp; Weekly % bars.</div></div>') +
          '<div class="reset-sub" style="margin-top:6px;">Shared across ChatGPT &amp; Codex (OpenAI only) • <strong>5h:</strong> ' +
          fmtNum(cb.sessions5h) + ' sess • <strong>7d:</strong> ' + fmtNum(cb.sessions7d) + ' sess' +
          (cb.sessionsSinceSync ? ' • <strong>Since sync:</strong> +' + fmtNum(cb.sessionsSinceSync) + ' sess' : '') +
          '</div>';
      }

      const or = accounts.openrouter || {};
      const orBadge = document.getElementById("or-badge");
      const orBody = document.getElementById("or-body");
      if (or.configured) {
        orBadge.textContent = "CONNECTED";
        orBadge.className = "badge";
        const acct = or.accountCredits;
        const ks = or.keyScoped;
        let orHtml = "";
        if (acct) {
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Account Balance</strong><span class="badge">$' +
            esc(acct.remainingUsd.toFixed(4)) + ' left</span></div>' +
            '<div class="reset-sub">Purchased: $' + esc(acct.totalCreditsUsd.toFixed(2)) + ' • Used: $' + esc(acct.totalUsageUsd.toFixed(4)) + '</div></div>';
        }
        if (ks) {
          const limitInfo = ks.limitUsd != null
            ? 'Key Limit: $' + esc(Number(ks.limitRemainingUsd || 0).toFixed(2)) + ' / $' + esc(Number(ks.limitUsd).toFixed(2)) + ' left • '
            : '';
          orHtml +=
            '<div class="sub-box"><div class="row-between"><strong>Key Allowance &amp; Spend</strong><span class="badge info">Today $' +
            esc(ks.usageDailyUsd.toFixed(4)) + '</span></div>' +
            '<div class="reset-sub">' + limitInfo + '7d: $' + esc(ks.usageWeeklyUsd.toFixed(4)) + ' • Month: $' + esc(ks.usageMonthlyUsd.toFixed(4)) + '</div></div>';
        }
        orBody.innerHTML = orHtml || "OpenRouter key active.";
      } else {
        orBadge.textContent = "NO KEY YET";
        orBadge.className = "badge warn";
        orBody.innerHTML =
          '<div class="sub-box">' +
            '<strong>OpenRouter Credits &amp; Paid Cap</strong>' +
            '<div class="reset-sub" style="margin-top:5px;">Run <code>freerouter add-key openrouter</code> and optional <code>freerouter set-budget 2.00</code>.</div>' +
          '</div>';
      }

      const gcl = accounts.gasCityLedger;
      if (gcl && gcl.available) {
        document.getElementById("gc-ledger-val").textContent = "$" + Number(gcl.totalEstListValueUsd || 0).toFixed(2);
        document.getElementById("gc-ledger-sub").textContent =
          "$" + Number(gcl.estListValueUsd24h || 0).toFixed(2) + " last 24h • " + fmtNum(gcl.totalInvocations) + " agent runs";
      }
    }

    function renderPolicies(policies) {
      const el = document.getElementById("policies-output");
      if (!Array.isArray(policies) || policies.length === 0) {
        el.innerHTML = '<div class="sub-box">All projects currently use <strong>Optimum Mix</strong> ($0 free allowance + budgeted paid overflow). Add a project rule above to lock a repo exclusively to <code>free-only</code>, <code>subscription-only</code>, or <code>paid-api-only</code>.</div>';
        return;
      }
      el.innerHTML = policies.map((p) => {
        const modeBadge = p.mode === "free-only"
          ? '<span class="badge">FREE ONLY ($0)</span>'
          : p.mode === "subscription-only"
            ? '<span class="badge info">SUBSCRIPTION ONLY (' + esc(p.preferredSubscription || "agy") + ')</span>'
            : p.mode === "paid-api-only"
              ? '<span class="badge warn">PAID API ONLY</span>'
              : '<span class="badge slate">OPTIMUM MIX</span>';
        const trainBadge = p.requireNoDataTraining
          ? '<span class="badge">ZERO-TRAIN LOCKED</span>'
          : '<span class="badge warn">OSS / FREE OK</span>';
        return '<div class="sub-box row-between">' +
          '<div><strong>' + esc(p.project) + '</strong> ' + modeBadge + ' ' + trainBadge + '</div>' +
          '<button class="btn" type="button" data-project="' + esc(p.project) + '" onclick="deleteProjectPolicy(this.dataset.project)">Remove</button>' +
        '</div>';
      }).join("");
    }

    // The router takes changes only with this header, which another web site cannot send.
    const CHANGE_HEADERS = { "content-type": "application/json", "x-gc-local-admin": "1" };

    async function changePolicy(url, options) {
      try {
        const r = await fetch(url, { ...options, headers: CHANGE_HEADERS });
        if (r.ok) return true;
        const d = await r.json();
        alert("The policy was not changed: " + (d?.error?.message || "HTTP " + r.status));
      } catch (e) {
        alert("The policy was not changed: " + e.message);
      }
      return false;
    }

    async function saveProjectPolicy() {
      const project = document.getElementById("pol-project").value.trim();
      if (!project) return alert("Enter a Project / Rig name (e.g. Gas_City_Tutor)");
      const mode = document.getElementById("pol-mode").value;
      const preferredSubscription = document.getElementById("pol-sub").value;
      const requireNoDataTraining = document.getElementById("pol-notrain").checked;
      const body = JSON.stringify({ project, mode, preferredSubscription, requireNoDataTraining });
      if (!(await changePolicy("/v1/policies", { method: "POST", body }))) return;
      document.getElementById("pol-project").value = "";
      await refresh(false);
      await loadRecommendation();
    }

    async function deleteProjectPolicy(project) {
      if (!(await changePolicy("/v1/policies?project=" + encodeURIComponent(project), { method: "DELETE" }))) return;
      await refresh(false);
      await loadRecommendation();
    }

    function copyStampCmd(btn) {
      const codeEl = document.getElementById("formula-stamp-cmd");
      if (!codeEl) return;
      copyRawText(codeEl.textContent || "", btn);
    }

    async function loadRecommendation() {
      const role = document.getElementById("rec-role").value;
      const task = document.getElementById("rec-task").value;
      const tolerance = document.getElementById("rec-tolerance").value;
      const noTrain = document.getElementById("rec-notrain").checked ? "1" : "0";
      const out = document.getElementById("rec-output");
      try {
        const qs = new URLSearchParams({
          role,
          task,
          tolerance,
          noTrain
        });
        const r = await fetch("/v1/recommend?" + qs.toString());
        const d = await r.json();
        const c = d.comparison || {};
        const f = c.bestFreeReadyNow || c.bestFreeOverall;
        const s = c.bestSubscriptionReadyNow;
        const p = c.bestPaidApi;
        const fm = d.formulaMetadata || {};
        const isCrit = d.tolerance === "critical";

        let html = '<div class="sub-box ' + (isCrit ? "gold-trim" : "emerald-trim") + '">' +
          '<div class="row-between">' +
            '<strong>Optimum Mix Verdict</strong>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
              renderToleranceBadge(d.tolerance) +
              '<span class="badge">' + esc(d.recommendedChoice ? d.recommendedChoice.tier.toUpperCase() : "RECOMMENDED") + '</span>' +
            '</div>' +
          '</div>' +
          '<div style="color:var(--gc-text-primary);margin-top:6px;">' + esc(d.rationale) + '</div>' +
        '</div>';

        if (d.formulaMetadata) {
          html += '<div class="sub-box">' +
            '<div class="row-between">' +
              '<strong>Formula Bead Metadata (<code>provider-forge</code>)</strong>' +
              '<button type="button" class="btn" style="padding:3px 9px;font-size:0.74rem;" onclick="copyStampCmd(this)">Copy Stamp Cmd</button>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">' +
              '<code>gc.run_target=' + esc(fm["gc.run_target"]) + '</code>' +
              '<code>gc.provider=' + esc(fm["gc.provider"]) + '</code>' +
              '<code>gc.model=' + esc(fm["gc.model"]) + '</code>' +
              '<code>gc.tolerance=' + esc(fm["gc.tolerance"]) + '</code>' +
            '</div>' +
            (d.beadStampCommand ? '<div class="stamp-cmd" id="formula-stamp-cmd">' + esc(d.beadStampCommand) + '</div>' : '') +
          '</div>';
        }

        if (f) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Qualifying Free:</strong> <code>' + esc(f.id) + '</code></span>' +
            '<span><span class="badge info">' + (f.suitabilityScore == null ? "not measured" : esc(f.suitabilityScore) + "/100") + '</span> ' +
            '<span class="badge ' + (f.trainsOnData ? "copper" : "") + '">' + (f.trainsOnData ? "Trains: YES" : "Zero-Train") + '</span></span>' +
          '</div><div class="reset-sub">' + esc(f.readyNow ? "READY NOW • $0.00" : "Add key / waiting reset • $0.00") + '</div></div>';
        }
        if (s) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Subscription:</strong> <code>' + esc(s.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(s.suitabilityScore) + '/100</span> <span class="badge">Zero-Train</span></span>' +
          '</div><div class="reset-sub">' + esc(s.quotaStatus) + ' • city.toml provider: <code>' + esc(s.cityProvider) + '</code></div></div>';
        }
        if (p) {
          html += '<div class="sub-box"><div class="row-between">' +
            '<span><strong>Best Paid API:</strong> <code>' + esc(p.id) + '</code></span>' +
            '<span><span class="badge info">' + esc(p.suitabilityScore) + '/100</span> <span class="badge">Zero-Train</span></span>' +
          '</div><div class="reset-sub">' + esc(p.costSummary) + '</div></div>';
        }
        out.innerHTML = html;
      } catch (e) {
        out.textContent = "Failed to compute recommendation.";
      }
    }

    async function syncUpstreamModels() {
      const btn = document.getElementById("sync-models-btn");
      btn.textContent = "Syncing /models...";
      try {
        await fetch("/v1/models/sync", { method: "POST", headers: CHANGE_HEADERS });
        await refresh(false);
      } finally {
        btn.textContent = "Sync Provider Models";
      }
    }

    function clearAuditFilters() {
      document.getElementById("aud-filter-project").value = "";
      document.getElementById("aud-filter-job").value = "";
      document.getElementById("aud-filter-model").value = "";
      document.getElementById("aud-filter-tolerance").value = "";
      loadAuditLog();
    }

    async function loadAuditLog() {
      const proj = document.getElementById("aud-filter-project").value.trim();
      const job = document.getElementById("aud-filter-job").value.trim();
      const mod = document.getElementById("aud-filter-model").value.trim();
      const tol = document.getElementById("aud-filter-tolerance").value.trim();
      const qs = new URLSearchParams({ limit: "60" });
      if (proj) qs.set("project", proj);
      if (job) qs.set("job", job);
      if (mod) qs.set("model", mod);
      if (tol) qs.set("tolerance", tol);

      try {
        const r = await fetch("/v1/audit?" + qs.toString());
        const d = await r.json();
        document.getElementById("audit-count-badge").textContent = fmtNum(d.totalMatched) + " audited calls";

        const pWrap = document.getElementById("audit-projects-wrap");
        if (d.byProject && d.byProject.length > 0) {
          pWrap.innerHTML =
            '<div class="card-sub" style="margin-bottom:6px;"><strong>Per-Project Summary (click project to filter):</strong></div>' +
            '<div style="overflow-x:auto;"><table><thead><tr><th>Project / Rig</th><th>Jobs</th><th>Calls</th><th>Tokens (In/Out)</th><th>Models Used</th><th>Data-Training Exposure</th><th>Paid Spend</th></tr></thead><tbody>' +
            d.byProject.map((p) => {
              const expBadge = p.trainedOnDataRequests > 0
                ? '<span class="badge copper">' + p.trainedOnDataRequests + ' trained / ' + p.zeroTrainRequests + ' zero-train</span>'
                : '<span class="badge">100% Zero-Train (' + p.zeroTrainRequests + ')</span>';
              return '<tr>' +
                '<td><a href="#" class="aud-project-link" data-project="' + esc(p.project) + '"><strong>' + esc(p.project) + '</strong></a></td>' +
                '<td>' + esc(p.jobsCount) + '</td>' +
                '<td>' + esc(p.requests) + '</td>' +
                '<td>' + fmtNum(p.tokensIn) + ' / ' + fmtNum(p.tokensOut) + '</td>' +
                '<td>' + (p.modelsUsed || []).map((m) => '<code>' + esc(m) + '</code>').join(" ") + '</td>' +
                '<td>' + expBadge + '</td>' +
                '<td style="color:var(--gc-emerald);font-family:var(--gc-font-mono);">$' + Number(p.costUsd || 0).toFixed(4) + '</td>' +
              '</tr>';
            }).join("") +
            '</tbody></table></div>';
        } else {
          pWrap.innerHTML = "";
        }

        const tbody = document.getElementById("audit-tbody");
        if (!d.entries || d.entries.length === 0) {
          tbody.innerHTML = '<tr><td colspan="11" style="color:var(--gc-text-muted);">No matching audit records yet. Send a request via kilo-gc or /v1/chat/completions to see live project, quality gate &amp; plain-English rationale tracking.</td></tr>';
          return;
        }
        tbody.innerHTML = d.entries.map((e) => {
          const tLocal = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          const modStr = e.compositeModel || e.requestedModel || "-";
          const statusWarn = e.status !== "ok" ? ' <span class="badge danger">' + esc(e.errorCode || e.status) + '</span>' : '';
          const tierBadge = e.tier === "paid-api"
            ? '<span class="badge info">paid-api</span>'
            : '<span class="badge">free ($0)</span>';
          const trBadge = e.trainsOnData
            ? '<span class="badge copper">Trains: YES</span>'
            : '<span class="badge">Zero-Train</span>';
          const tolBadge = renderToleranceBadge(e.tolerance);
          const rationaleText = e.rationale || (e.status === "ok" ? "Routed via free-token waterfall" : (e.errorCode || e.status));
          const costNum = Number(e.costUsd || 0);
          return '<tr>' +
            '<td style="white-space:nowrap;font-family:var(--gc-font-mono);font-size:0.76rem;">' + esc(tLocal) + '</td>' +
            '<td><strong>' + esc(e.project) + '</strong></td>' +
            '<td><code>' + esc(e.job) + '</code></td>' +
            '<td class="reset-sub">' + esc(e.agent) + '</td>' +
            '<td><code>' + esc(modStr) + '</code>' + statusWarn + '</td>' +
            '<td>' + tolBadge + '</td>' +
            '<td class="rationale-cell">' + esc(rationaleText) + (e.droppedFields && e.droppedFields.length > 0 ? '<div class="reset-sub">Fields left out: ' + esc(e.droppedFields.join(", ")) + '</div>' : '') + '</td>' +
            '<td style="white-space:nowrap;">' + tierBadge + ' ' + trBadge + '</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;">' + esc(e.latencyMs) + 'ms</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;">' + fmtNum(e.tokensIn) + '/' + fmtNum(e.tokensOut) + '</td>' +
            '<td style="font-family:var(--gc-font-mono);font-size:0.76rem;color:' + (costNum === 0 ? 'var(--gc-emerald)' : 'var(--gc-amber)') + ';">$' + costNum.toFixed(4) + '</td>' +
          '</tr>';
        }).join("");
      } catch (e) {
        // ignore transient fetch failure
      }
    }

    function renderFromLatest() {
      if (!latestData) return;
      const d = latestData;
      const nowMs = Date.now();

      renderInflight(d.inflightRequests, nowMs);
      if (d.discoveryLastSyncedAt) {
        document.getElementById("discovery-sub").textContent =
          "Catalog verified upstream: " + new Date(d.discoveryLastSyncedAt).toLocaleTimeString();
      }

      const utcCd = fmtCountdownMs(d.policy.nextUtcResetAtMs, nowMs);
      document.getElementById("utc-pill").textContent =
        "UTC Day: " + d.policy.utcDate + (utcCd ? " • 00:00 UTC in " + utcCd : "");

      const pb = d.paidBudget || { enabled: false, dailyCapUsd: 0, spentTodayUsd: 0 };
      const policyBadge = document.getElementById("policy-badge");
      const paidVal = document.getElementById("paid-spend-val");
      const paidSub = document.getElementById("paid-spend-sub");
      const paidBar = document.getElementById("paid-bar");

      if (pb.enabled) {
        policyBadge.textContent = "OPTIMUM MIX • PAID CAP $" + pb.dailyCapUsd.toFixed(2) + "/DAY";
        policyBadge.className = "badge info";
        paidVal.textContent = "$" + pb.spentTodayUsd.toFixed(4) + " / $" + pb.dailyCapUsd.toFixed(2);
        if (paidBar) paidBar.style.width = Math.min(100, (pb.spentTodayUsd / pb.dailyCapUsd) * 100).toFixed(1) + "%";
        paidSub.textContent = "$" + pb.remainingTodayUsd.toFixed(4) + " remaining today before auto-cutoff";
      } else {
        policyBadge.textContent = "ONLINE • STRICT $0.00 ONLY";
        policyBadge.className = "badge";
        paidVal.textContent = "$0.0000";
        if (paidBar) paidBar.style.width = "0%";
        paidSub.textContent = "All paid API models blocked pre-flight (HTTP 403)";
      }
      const charges = d.unexpectedCharges || [];
      if (charges.length > 0) {
        policyBadge.textContent = "MONEY WAS CHARGED • " + charges.length + (charges.length === 1 ? " MODEL" : " MODELS") + " STOPPED";
        policyBadge.className = "badge danger";
        if (!pb.enabled) paidVal.textContent = "$" + pb.spentTodayUsd.toFixed(4);
        paidSub.textContent = charges.length + (charges.length === 1 ? " free model" : " free models") + " named a cost: stopped, see Providers";
      }
      paidVal.classList.toggle("charged", charges.length > 0);

      const used = d.cloudflare.neuronsUsedToday;
      const cap = d.cloudflare.neuronWatermarkCap;
      document.getElementById("cf-neurons").textContent = used + " / " + cap;
      const barEl = document.getElementById("cf-bar");
      barEl.style.width = Math.min(100, (used / cap) * 100).toFixed(1) + "%";
      if (used >= cap) barEl.classList.add("exhausted");
      else barEl.classList.remove("exhausted");

      const cfCd = fmtCountdownMs(d.cloudflare.resetsAtMs, nowMs);
      const cfLocal = fmtLocalClock(d.cloudflare.resetsAtMs);
      document.getElementById("cf-reset-sub").textContent =
        (used >= cap ? "10k exhausted — resets in " : "Resets in ") +
        (cfCd || d.cloudflare.resetsInHuman) +
        (cfLocal ? " (" + cfLocal + " / 00:00 UTC)" : " (00:00 UTC)");

      const gwEl = document.getElementById("cf-gw");
      const gwSub = document.getElementById("cf-gw-sub");
      if (d.cloudflare.gatewayRoutingReady) {
        gwEl.textContent = d.cloudflare.gatewayId;
        gwEl.style.color = "var(--gc-emerald)";
        gwSub.textContent = "Edge caching & cf-aig-authorization active";
      } else {
        gwEl.textContent = "Direct Mode";
        gwEl.style.color = "var(--gc-amber)";
        gwSub.textContent = "Run freerouter add-key cloudflare for gas-city-gw";
      }

      const readyProviders = d.providers.filter((p) => p.configured && p.cooldownRemainingSec === 0).length;
      const cfgProviders = d.providers.filter((p) => p.configured).length;
      document.getElementById("req-summary-inline").innerHTML =
        esc(d.totalsToday.requests) + " reqs • " +
        esc(d.totalsToday.failovers) + " failovers • " +
        esc(d.totalsToday.cacheHits) + " cache hits • <strong>" +
        readyProviders + " ready</strong> (" + cfgProviders + "/" + d.providers.length + " configured)";

      renderSubscriptions(d.accounts, pb, nowMs);
      renderPolicies(d.projectPolicies);

      function groupProviders(list) {
        const byId = new Map();
        for (const p of list) {
          const st = p.usageState || (p.configured ? "idle" : "pending");
          if (!byId.has(st)) byId.set(st, []);
          byId.get(st).push(p);
        }
        const groups = {
          active: (byId.get("active") || []).sort((a, b) => (b.requestsToday || 0) - (a.requestsToday || 0)),
          idle: (byId.get("idle") || []).sort((a, b) => String(a.name).localeCompare(String(b.name))),
          pending: (byId.get("pending") || []).sort((a, b) => String(a.name).localeCompare(String(b.name))),
        };
        return groups;
      }

      const providerGroups = groupProviders(d.providers);
      const groupRows = [
        { key: "active", label: "In use" },
        { key: "idle", label: "Ready but not used" },
        { key: "pending", label: "Pending – add a key" },
      ];
      let rows = "";
      for (const grp of groupRows) {
        const list = providerGroups[grp.key];
        if (!list || list.length === 0) continue;
        rows += '<tr class="provider-group-row"><td colspan="7">' + esc(grp.label) + '</td></tr>';
        rows += list.map((p) => {
        let badge = '<span class="badge warn">MISSING KEY</span>';
        if (p.configured) {
          if (p.quotaExhaustedUntilReset) {
            badge = '<span class="badge danger">DAILY CAP REACHED</span>';
          } else if (p.stoppedModels > 0) {
            badge = '<span class="badge danger">COST STOP ' + esc(p.stoppedModels) + '/' + esc(p.models.length) + '</span>';
          } else if (p.cooldownRemainingSec > 0) {
            const liveCd = fmtCountdownMs(p.nextResetAtMs, nowMs) || (p.cooldownRemainingSec + "s");
            badge = '<span class="badge copper">COOLDOWN ' + esc(liveCd) + '</span>';
          } else {
            badge = '<span class="badge">READY</span>';
          }
        }
        badge += renderModelWaits(p, nowMs);
        const trainBadge = p.trainsOnData
          ? '<span class="badge copper">' + esc(p.trainsOnDataBadge || "YES (Free Tier)") + '</span>'
          : '<span class="badge">' + esc(p.trainsOnDataBadge || "NO (Zero-Train)") + '</span>';
        const hasCritModel = Array.isArray(p.models) && p.models.some((m) => m.criticalEligible);
        const critSeal = hasCritModel
          ? ' <button type="button" class="badge critical jargon-term" data-jargon="Critical τ=0" onclick="showJargon(this.dataset.jargon, this)">τ=0 Ready</button>'
          : '';
        const trainCell =
          trainBadge +
          '<div class="reset-sub" style="margin-top:4px;max-width:210px;">' +
          esc(p.dataPolicyNote || "") +
          '</div>';

        let modelCell = "";
        if (!p.configured) {
          modelCell += '<div class="reset-sub" style="margin-top:4px;">Run <code>gc freerouter add-key ' + esc(p.id) + '</code> to connect</div>';
        }
        if (p.lastUsedModel) {
          modelCell +=
            '<div><span class="badge" style="margin-right:5px;">LIVE</span><code>' +
            esc(p.lastUsedModel) +
            '</code></div>';
        }
        modelCell += renderStoppedForCharge(p, d.unexpectedCharges);
        modelCell += renderOutOfService(p, nowMs);
        const sameRingModel = p.activeCodingModel === p.activePatrolModel;
        if (sameRingModel && p.activeCodingModel) {
          modelCell += '<div class="reset-sub" style="margin-top:4px;">Default: <code>' + esc(p.activeCodingModel) + '</code>' + critSeal + '</div>';
        } else {
          modelCell +=
            '<div class="reset-sub" style="margin-top:4px;">' +
            (p.activeCodingModel ? 'Code: <code>' + esc(p.activeCodingModel) + '</code>' + critSeal + '<br/>' : '') +
            (p.activePatrolModel ? 'Patrol: <code>' + esc(p.activePatrolModel) + '</code>' : '') +
            '</div>';
        }

        let resetCell = "";
        if (p.nextResetAtMs) {
          const cdStr = fmtCountdownMs(p.nextResetAtMs, nowMs);
          const locStr = fmtLocalClock(p.nextResetAtMs);
          resetCell =
            '<div class="reset-main">in ' + esc(cdStr) + '</div>' +
            '<div class="reset-sub">' + esc(locStr ? locStr + " • " : "") + esc(p.resetScheduleLabel || "") + '</div>';
        } else {
          resetCell =
            '<div class="reset-main">Rolling window</div>' +
            '<div class="reset-sub">' + esc(p.resetScheduleLabel || "") + '</div>';
        }

        return "<tr>" +
          "<td>" +
            "<a href=\\"" + esc(p.signupUrl) + "\\" target=\\"_blank\\" rel=\\"noopener\\"><strong>" + esc(p.name) + "</strong></a>" +
            "<div class=\\"reset-sub\\" style=\\"margin-top:3px;\\"><code>" + esc(p.authMode) + "</code> • " + esc(p.freeQuotaSummary) + "</div>" +
            (p.keyNote ? "<div class=\\"reset-sub\\">" + esc(p.keyNote) + "</div>" : "") +
          "</td>" +
          "<td>" + modelCell + "</td>" +
          "<td>" + trainCell + "</td>" +
          "<td>" + badge + "</td>" +
          "<td>" + resetCell + "</td>" +
          "<td style=\\"font-family:var(--gc-font-mono);\\">" + esc(p.requestsToday) + "</td>" +
          "<td style=\\"font-family:var(--gc-font-mono);\\">" + esc(p.tokensInToday) + " / " + esc(p.tokensOutToday) + "</td>" +
          "</tr>";
      }).join("");
      }
      const pt1 = document.getElementById("providers-tbody"); if (pt1) pt1.innerHTML = rows;
      const pgList = document.getElementById("provider-groups-list");
      if (pgList) {
        const renderGroup = (label, list, cls) => {
          if (!list || list.length === 0) return "";
          const items = list.map((p) => {
            if (p.usageState === "pending" || !p.configured) {
              const link = p.signupUrl ? ' <a href="' + esc(p.signupUrl) + '" target="_blank" rel="noopener">Sign up</a>' : '';
              return '<div class="provider-group-item"><strong>' + esc(p.name) + '</strong> <span class="reset-sub">— run <code>gc freerouter add-key ' + esc(p.id) + '</code> to connect' + link + '</span></div>';
            }
            return '<div class="provider-group-item"><strong>' + esc(p.name) + '</strong> <span class="reset-sub">' + esc(p.requestsToday || 0) + ' reqs today</span>' + renderStoppedForCharge(p, d.unexpectedCharges) + renderOutOfService(p, nowMs) + '</div>';
          }).join("");
          return '<div class="provider-group"><div class="provider-group-title ' + cls + '">' + esc(label) + '</div>' + items + '</div>';
        };
        pgList.innerHTML =
          renderGroup("In use", providerGroups.active, "active") +
          renderGroup("Ready but not used", providerGroups.idle, "idle") +
          renderGroup("Pending – add a key", providerGroups.pending, "pending");
      }
      const chipsEl = document.getElementById("ready-chips");
      if (chipsEl) {
        const renderChip = (p) => {
          const st = p.usageState || (p.configured ? "idle" : "pending");
          if (st === "pending") {
            return '<span class="ready-chip off">' + esc(p.id) + ' • NOT CONNECTED</span>';
          }
          if (p.quotaExhaustedUntilReset || p.cooldownRemainingSec > 0) {
            const why = p.quotaExhaustedUntilReset ? "cap reached" : "cooldown";
            return '<span class="ready-chip waiting">' + esc(p.id) + ' • WAITING (' + why + ')</span>';
          }
          if (st === "active") {
            return '<span class="ready-chip">' + esc(p.id) + ' • ACTIVE</span>';
          }
          return '<span class="ready-chip idle">' + esc(p.id) + ' • READY</span>';
        };
        const chipGroups = [
          { label: "In use", list: providerGroups.active },
          { label: "Ready but not used", list: providerGroups.idle },
          { label: "Pending – add a key", list: providerGroups.pending },
        ];
        chipsEl.innerHTML = chipGroups
          .filter((g) => g.list.length > 0)
          .map((g) =>
            '<span class="ready-chip-group"><span class="ready-chip-group-label">' + esc(g.label) + '</span>' +
            g.list.map(renderChip).join("") + '</span>'
          ).join('<span class="ready-chip-sep"></span>');
      }
    }

    async function refresh(force) {
      const btn = document.getElementById("refresh-btn");
      try {
        if (force && btn) btn.textContent = "Refreshing...";
        const r = await fetch(force ? "/v1/status?refresh=1" : "/v1/status");
        latestData = await r.json();
        renderFromLatest();
      } catch (e) {
        document.getElementById("utc-pill").textContent = "Reconnecting...";
      } finally {
        if (btn) btn.textContent = "Refresh Quotas";
      }
    }

    async function pollInflightFast() {
      try {
        const r = await fetch("/v1/inflight");
        const d = await r.json();
        if (latestData) {
          latestData.inflightRequests = d.inflight || [];
          renderInflight(latestData.inflightRequests, Date.now());
        }
      } catch (e) {}
    }
    let encyclopediaData = [];
    let encyclopediaFilter = "all";
    let currentDreamState = null;

    function setViewMode(mode) {
      const isOp = mode === "operator";
      document.body.classList.toggle("operator-view", isOp);
      document.body.classList.toggle("calm-view", !isOp);
      document.getElementById("view-calm-btn").classList.toggle("active", !isOp);
      document.getElementById("view-operator-btn").classList.toggle("active", isOp);
      try { localStorage.setItem("gascity:view", mode); } catch (e) {}
    }

    function switchTab(tabId) {
      ["overview", "packs", "encyclopedia", "dreamteam", "standalone", "live"].forEach((id) => {
        const panel = document.getElementById("tab-" + id);
        const btn = document.getElementById("tab-btn-" + id);
        if (panel) panel.classList.toggle("active", id === tabId);
        if (btn) btn.classList.toggle("active", id === tabId);
      });
    }

    function copyRawText(txt, btn) {
      const done = () => {
        if (!btn) return;
        const orig = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      };
      const fail = () => {
        if (!btn) return;
        const orig = btn.textContent;
        btn.textContent = "Copy failed – text shown";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      };
      const showPrompt = () => {
        window.prompt("Copy this text:", txt);
        fail();
      };
      const viaTextarea = () => {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        ta.style.pointerEvents = "none";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        if (ok) done(); else showPrompt();
      };
      if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(viaTextarea);
      } else {
        viaTextarea();
      }
    }

    function copyTextEl(elId, btn) {
      const el = document.getElementById(elId);
      if (el) copyRawText(el.textContent || "", btn);
    }

    async function loadActivityPacks() {
      try {
        const r = await fetch("/v1/collections");
        const d = await r.json();
        const wrap = document.getElementById("packs-wrap");
        wrap.innerHTML = (d.packs || []).map((p) => {
          const freeRows = (p.freeTierStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.modelId) + '</code> ' + (s.zeroTrain ? '<span class="badge">Zero-Train</span>' : '<span class="badge copper">OSS</span>') + '</div>').join("");
          const paidRows = (p.paidApiStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.modelId) + '</code> (' + esc(s.estCostPerTask || "") + ')</div>').join("");
          const subRows = (p.subscriptionStack || []).map((s) => '<div>• <strong>' + esc(s.role) + ':</strong> <code>' + esc(s.tool) + '</code> (' + esc(s.model) + ')</div>').join("");
          return '<div class="glass-panel pack-card">' +
            '<div class="row-between"><h3>' + esc(p.icon) + ' ' + esc(p.title) + '</h3>' + renderToleranceBadge(p.recommendedTolerance) + '</div>' +
            '<div class="card-sub">' + esc(p.tagline) + '</div>' +
            '<div class="reset-sub" style="margin-top:6px;"><strong>Why they pair well:</strong> ' + esc(p.whyTheseWorkTogether) + '</div>' +
            '<div class="pack-stack-grid">' +
              '<div class="stack-box"><div class="stack-title">$0.00 Free Tier Stack</div>' + freeRows + '</div>' +
              '<div class="stack-box"><div class="stack-title">Paid API Stack</div>' + paidRows + '</div>' +
              '<div class="stack-box"><div class="stack-title">Subscription Stack</div>' + subRows + '</div>' +
            '</div>' +
            '<div class="row-between" style="margin-top:8px;">' +
              '<code>model = "' + esc(p.recommendedVirtualModel) + '"</code>' +
              '<button class="btn" type="button" data-snippet="' + esc(p.applySnippet || "") + '" onclick="copyRawText(this.dataset.snippet, this)">Copy Config Snippet</button>' +
            '</div>' +
          '</div>';
        }).join("");
      } catch (e) {}
    }

    async function loadEncyclopediaAndBenchmark() {
      try {
        const [gResp, bResp] = await Promise.all([fetch("/v1/model-guide"), fetch("/v1/benchmark-selector")]);
        const g = await gResp.json();
        const b = await bResp.json();
        encyclopediaData = g.models || [];
        renderEncyclopedia();

        const bRows = Object.values(b.results || {}).map((r) => {
          const isFr = /FreeRouter/i.test(r.label);
          return '<tr' + (isFr ? ' style="background:rgba(215,179,93,0.10);"' : '') + '>' +
            '<td><strong>' + esc(r.label) + '</strong>' + (isFr ? ' <span class="badge critical">WINNER</span>' : '') + '</td>' +
            '<td>' + r.qualityGatePassPct.toFixed(1) + '%</td>' +
            '<td>' + r.privacyCompliancePct.toFixed(1) + '%</td>' +
            '<td>' + r.availabilityUnder429Pct.toFixed(1) + '%</td>' +
            '<td style="font-family:var(--gc-font-mono);color:var(--gc-emerald);">$' + r.simulatedDailyCostUsd.toFixed(2) + '</td>' +
            '<td><strong>' + r.overallCompositeScore.toFixed(1) + ' / 100</strong></td>' +
          '</tr>';
        }).join("");
        document.getElementById("benchmark-wrap").innerHTML =
          '<table><thead><tr><th>Selector Strategy</th><th>Critical Quality Gate</th><th>Zero-Train Privacy</th><th>429 Storm Availability</th><th>Sim Cost/Day</th><th>Composite Score</th></tr></thead><tbody>' + bRows + '</tbody></table>';
      } catch (e) {}
    }

    function setEncyclopediaFilter(f) {
      encyclopediaFilter = f;
      document.querySelectorAll("#encyclopedia-pills .filter-pill").forEach((el) => {
        el.classList.toggle("active", el.getAttribute("data-filter") === f);
      });
      renderEncyclopedia();
    }

    function renderEncyclopedia() {
      const q = (document.getElementById("encyclopedia-search").value || "").toLowerCase().trim();
      const filtered = encyclopediaData.filter((m) => {
        if (encyclopediaFilter === "free" && m.tierType !== "free") return false;
        if (encyclopediaFilter === "zero-train" && m.trainsOnData) return false;
        if (encyclopediaFilter === "critical" && !m.criticalEligible) return false;
        if (encyclopediaFilter === "subscription" && m.tierType !== "subscription") return false;
        if (encyclopediaFilter === "paid-api" && m.tierType !== "paid-api") return false;
        if (!q) return true;
        const hay = [m.id, m.label, m.providerName, m.overview, ...(m.bestFor || []), ...(m.notSuitableFor || []), ...(m.recommendedRoles || [])].join(" ").toLowerCase();
        return hay.includes(q);
      });
      const badgeEl = document.getElementById("enc-count-badge");
      if (badgeEl) badgeEl.textContent = filtered.length + " of " + encyclopediaData.length + " models";
      document.getElementById("encyclopedia-wrap").innerHTML = filtered.map((m) => {
        const perf = m.measuredPerf && m.measuredPerf.benchmarkScore
          ? '<span class="badge info">' + esc(m.measuredPerf.benchmarkScore) + ' • ' + esc(m.measuredPerf.speedTokPerSec || "-") + ' tok/s</span>'
          : '';
        return '<div class="glass-panel model-card">' +
          '<div class="row-between"><strong><code>' + esc(m.providerId + "/" + m.id) + '</code></strong>' +
            '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
              perf +
              (m.criticalEligible ? '<button type="button" class="badge critical jargon-term" data-jargon="Critical τ=0" onclick="showJargon(this.dataset.jargon, this)">τ=0 Frontier</button>' : '') +
              '<span class="badge ' + (m.trainsOnData ? "copper" : "") + '">' + esc(m.privacyBadge) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="card-sub" style="margin-top:6px;">' + esc(m.overview) + '</div>' +
          '<div class="sub-box" style="margin-top:8px;"><strong>Capable Of (Best For):</strong><br/>• ' + (m.bestFor || []).map(esc).join("<br/>• ") + '</div>' +
          '<div class="sub-box" style="margin-top:6px;border-color:rgba(229,107,111,0.35);"><strong>Not Suitable For:</strong><br/>• ' + (m.notSuitableFor || []).map(esc).join("<br/>• ") + '</div>' +
          '<div class="reset-sub" style="margin-top:6px;">Context: ' + fmtNum(m.contextWindow) + ' tok • Best GC Roles: ' + (m.recommendedRoles || []).map((r) => '<code>' + esc(r) + '</code>').join(" ") + '</div>' +
        '</div>';
      }).join("");
    }

    async function loadDreamPreset(presetId) {
      const r = await fetch("/v1/dream-team?presetId=" + encodeURIComponent(presetId));
      const d = await r.json();
      applyDreamTeamToInputs(d.team);
      updateDreamPreview(d);
    }

    function applyDreamTeamToInputs(t) {
      if (!t) return;
      document.getElementById("dream-name").value = t.teamName || "";
      document.getElementById("dream-handle").value = t.handle || "";
      document.getElementById("dream-architect").value = (t.architect && (t.architect.model || t.architect.modelId)) || "";
      document.getElementById("dream-sprinter").value = (t.sprinter && (t.sprinter.model || t.sprinter.modelId)) || "";
      document.getElementById("dream-heavy").value = (t.heavyLifter && (t.heavyLifter.model || t.heavyLifter.modelId)) || "";
      document.getElementById("dream-scout").value = (t.scout && (t.scout.model || t.scout.modelId)) || "";
      document.getElementById("dream-creative").value = (t.creative && (t.creative.model || t.creative.modelId)) || "";
    }

    async function refreshDreamTeam() {
      const payload = {
        teamName: document.getElementById("dream-name").value,
        handle: document.getElementById("dream-handle").value,
        dailyCostLabel: "$0.00/day",
        zeroTrainOnly: true,
        architect: { role: "architect", model: document.getElementById("dream-architect").value, note: "Strategy & Critical ADRs" },
        sprinter: { role: "sprinter", model: document.getElementById("dream-sprinter").value, note: "Parallel Builder" },
        heavyLifter: { role: "heavyLifter", model: document.getElementById("dream-heavy").value, note: "Refinery & Verification" },
        scout: { role: "scout", model: document.getElementById("dream-scout").value, note: "High-RPM Patrol" },
        creative: { role: "creative", model: document.getElementById("dream-creative").value, note: "1M Research & Video" }
      };
      const r = await fetch("/v1/dream-team", {
        method: "POST",
        headers: CHANGE_HEADERS,
        body: JSON.stringify(payload)
      });
      const d = await r.json();
      updateDreamPreview(d);
    }

    function updateDreamPreview(d) {
      currentDreamState = d;
      document.getElementById("dream-svg-img").src = d.svgCardEndpoint;
      document.getElementById("dream-post-preview").textContent = d.shareText || "";
    }

    function downloadDreamSvg() {
      const url = currentDreamState ? currentDreamState.svgCardEndpoint : "/v1/dream-team/card.svg";
      const a = document.createElement("a");
      a.href = url;
      a.download = "freerouter-dream-team.svg";
      a.click();
    }

    function copyDreamUrl(btn) {
      if (currentDreamState) copyRawText(currentDreamState.shareUrl, btn);
    }

    function copyDreamSocial(btn) {
      if (currentDreamState) copyRawText(currentDreamState.shareText, btn);
    }

    (function initViewAndUrlDreamTeam() {
      try {
        const savedView = localStorage.getItem("gascity:view");
        if (savedView === "operator") setViewMode("operator");
      } catch (e) {}
      const params = new URLSearchParams(window.location.search);
      const dtCode = params.get("dreamteam");
      if (dtCode) {
        switchTab("dreamteam");
        fetch("/v1/dream-team?code=" + encodeURIComponent(dtCode))
          .then((r) => r.json())
          .then((d) => { applyDreamTeamToInputs(d.team); updateDreamPreview(d); })
          .catch(() => {});
      } else {
        loadDreamPreset("zero-dollar-steampunk");
      }
    })();

    async function calibrateTool(provider) {
      const label = provider === "claude"
        ? "Paste your Anthropic Claude usage block — copy it from claude.ai -> Settings -> Usage (or '/usage'):"
        : "Paste your OpenAI ChatGPT / Codex usage block — copy it from chatgpt.com -> Settings -> Usage (or Codex /status):";
      const text = window.prompt(label, "");
      if (!text || !text.trim()) return;
      try {
        const resp = await fetch("/v1/accounts/calibrate", {
          method: "POST",
          headers: CHANGE_HEADERS,
          body: JSON.stringify({ provider, text }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          window.alert("Calibration rejected: " + (data?.error?.message || resp.status));
          return;
        }
        await refresh(true);
      } catch (err) {
        window.alert("Calibration failed: " + err.message);
      }
    }

    syncThemeButtonLabel();
    loadActivityPacks();
    loadEncyclopediaAndBenchmark();
    refresh(false).then(() => {
      loadRecommendation();
      loadAuditLog();
    });
    setInterval(() => { refresh(false); loadAuditLog(); }, 5000);
    setInterval(pollInflightFast, 2000);
    setInterval(renderFromLatest, 1000);
  </script>
</body>
</html>`;
}
