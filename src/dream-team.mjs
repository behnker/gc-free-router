// src/dream-team.mjs — Viral LLM Dream Team Builder & Shareable SVG Card
const KEY_RE = /(nvapi-|sk-|AIza|gsk_|Bearer\s+|-----BEGIN)/gi;

export const DEFAULT_DREAM_TEAM_PRESETS = [
  {
    id: "zero-dollar-steampunk",
    teamName: "Zero-Dollar Steampunk Town",
    handle: "@SteampunkZero",
    dailyCostLabel: "$0.00/day",
    zeroTrainOnly: true,
    architect: { role: "architect", tool: "agy", model: "Gemini 4 Neon", note: "1M-context architecture" },
    sprinter: { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Autonomous implementation" },
    heavyLifter: { role: "heavyLifter", tool: "claude", model: "Claude Opus", note: "Critical architecture" },
    scout: { role: "scout", tool: "free", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "High-RPM triage" },
    creative: { role: "creative", tool: "free", modelId: "@cf/zai-org/glm-5.3", note: "Visual & copy" },
  },
  {
    id: "hybrid-zero-train-architect",
    teamName: "Hybrid Zero-Train Architect",
    handle: "@ZeroTrainArch",
    dailyCostLabel: "$0.00/day",
    zeroTrainOnly: true,
    architect: { role: "architect", tool: "free", modelId: "@cf/zai-org/glm-5.3", note: "Zero-train frontier" },
    sprinter: { role: "sprinter", tool: "free", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Sub-second implementation" },
    heavyLifter: { role: "heavyLifter", tool: "free", modelId: "nvidia/nemotron-3-ultra-550b-a55b", note: "Frontier reasoning" },
    scout: { role: "scout", tool: "free", modelId: "openai/gpt-oss-20b", note: "Fast high-RPM patrol" },
    creative: { role: "creative", tool: "free", modelId: "openai/gpt-oss-120b", note: "Frontier copy" },
  },
  {
    id: "creative-video-studio",
    teamName: "Creative Video & Design Studio",
    handle: "@CreativeStudio",
    dailyCostLabel: "$0.00/day",
    zeroTrainOnly: false,
    architect: { role: "architect", tool: "agy", model: "Gemini 4 Neon", note: "Storyboard & 1M-context project" },
    sprinter: { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Remotion TSX" },
    heavyLifter: { role: "heavyLifter", tool: "free", modelId: "gemini-3.5-flash", note: "1M-context review" },
    scout: { role: "scout", tool: "free", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Fast triage" },
    creative: { role: "creative", tool: "agy", model: "Gemini 4 Neon", note: "Veo 3.1/Kling prompts" },
  },
];

function sanitizeString(value) {
  if (typeof value !== "string") return value;
  return value.replace(KEY_RE, "[REDACTED]");
}

function normalizeSlot(slot) {
  if (!slot || typeof slot !== "object") return slot;
  const out = { ...slot };
  for (const k of Object.keys(out)) out[k] = sanitizeString(out[k]);
  return out;
}

export function normalizeDreamTeam(input = {}) {
  const preset = DEFAULT_DREAM_TEAM_PRESETS.find((p) => p.id === input.presetId) || DEFAULT_DREAM_TEAM_PRESETS[0];
  const merged = { ...preset, ...input };
  return {
    teamName: sanitizeString(merged.teamName || preset.teamName),
    handle: sanitizeString(merged.handle || preset.handle),
    dailyCostLabel: sanitizeString(merged.dailyCostLabel || preset.dailyCostLabel),
    zeroTrainOnly: Boolean(merged.zeroTrainOnly),
    architect: normalizeSlot(merged.architect),
    sprinter: normalizeSlot(merged.sprinter),
    heavyLifter: normalizeSlot(merged.heavyLifter),
    scout: normalizeSlot(merged.scout),
    creative: normalizeSlot(merged.creative),
  };
}

export function encodeDreamTeamShareCode(team) {
  const normalized = normalizeDreamTeam(team);
  const json = JSON.stringify(normalized);
  return Buffer.from(json, "utf8").toString("base64url");
}

export function decodeDreamTeamShareCode(code) {
  if (typeof code !== "string" || !code.trim()) return null;
  try {
    const json = Buffer.from(code.trim(), "base64url").toString("utf8");
    return normalizeDreamTeam(JSON.parse(json));
  } catch {
    return null;
  }
}

export function buildDreamTeamShareText(team, shareUrl) {
  const t = normalizeDreamTeam(team);
  const lines = [
    `${t.teamName} ${t.handle}`.trim(),
    `${t.dailyCostLabel} • ZERO-TRAIN ${t.zeroTrainOnly ? "YES" : "NO"}`,
    "",
    `Architect: ${t.architect?.model || t.architect?.modelId || "?"}`,
    `Sprinter: ${t.sprinter?.model || t.sprinter?.modelId || "?"}`,
    `Heavy Lifter: ${t.heavyLifter?.model || t.heavyLifter?.modelId || "?"}`,
    `Scout: ${t.scout?.model || t.scout?.modelId || "?"}`,
    `Creative: ${t.creative?.model || t.creative?.modelId || "?"}`,
  ];
  if (shareUrl) lines.push("", shareUrl);
  return lines.join("\n");
}

function escapeXml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function slotLine(x, y, label, slot) {
  const model = slot?.model || slot?.modelId || "?";
  const note = slot?.note || "";
  return `  <text x="90" y="${y}" font-family="monospace" font-size="22" fill="#f2d995">${escapeXml(label)}</text>
  <text x="300" y="${y}" font-family="monospace" font-size="20" fill="#ffffff">${escapeXml(model)}</text>
  <text x="300" y="${y + 26}" font-family="monospace" font-size="14" fill="#8fae9d">${escapeXml(note)}</text>`;
}

export function renderDreamTeamSvgCard(team) {
  const t = normalizeDreamTeam(team);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse">
      <path d="M 60 0 L 0 0 0 60" fill="none" stroke="#14213a" stroke-width="1"/>
    </pattern>
    <linearGradient id="frame" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#d7b35d"/>
      <stop offset="1" stop-color="#f2d995"/>
    </linearGradient>
    <radialGradient id="seal" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#2dd4a7"/>
      <stop offset="1" stop-color="#0e7a5a"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#050912"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect x="18" y="18" width="1164" height="594" fill="none" stroke="url(#frame)" stroke-width="4" rx="18"/>
  <text x="600" y="92" text-anchor="middle" font-family="Georgia, serif" font-size="44" font-weight="bold" fill="#f2d995">${escapeXml(t.teamName)}</text>
  <text x="600" y="132" text-anchor="middle" font-family="monospace" font-size="20" fill="#d7b35d">${escapeXml(t.handle)}</text>
  <circle cx="1050" cy="95" r="62" fill="url(#seal)" opacity="0.95"/>
  <text x="1050" y="88" text-anchor="middle" font-family="monospace" font-size="15" font-weight="bold" fill="#04130f">${escapeXml(t.dailyCostLabel)}</text>
  <text x="1050" y="108" text-anchor="middle" font-family="monospace" font-size="10" font-weight="bold" fill="#04130f">ZERO-TRAIN ${t.zeroTrainOnly ? "YES" : "NO"}</text>
  ${slotLine(0, 200, "ARCHITECT", t.architect)}
  ${slotLine(0, 272, "SPRINTER", t.sprinter)}
  ${slotLine(0, 344, "HEAVY LIFTER", t.heavyLifter)}
  ${slotLine(0, 416, "SCOUT", t.scout)}
  ${slotLine(0, 488, "CREATIVE", t.creative)}
  <text x="600" y="598" text-anchor="middle" font-family="monospace" font-size="16" fill="#d7b35d">github.com/behnker/gc-free-router</text>
</svg>`;
}
