// src/collections.mjs — 7 Templated Model Collections (Activity Packs)
export const ACTIVITY_PACKS = [
  {
    id: "research",
    title: "Research & Deep Synthesis",
    icon: "🔬",
    tagline: "1M-context repo/doc synthesis + fact verification",
    whyTheseWorkTogether:
      "Long-context Gemini handles the breadth (entire repos, full docs) while a frontier zero-train critic (DeepSeek/GLM) verifies facts and extracts structure without leaking prompts.",
    recommendedVirtualModel: "gc-free-private",
    recommendedTolerance: "moderate",
    freeTierStack: [
      { role: "synthesis", modelId: "gemini-3.5-flash", note: "1M-token context for full-repo synthesis", cost: "$0.00", zeroTrain: false },
      { role: "critic", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Zero-train fact verification", cost: "$0.00", zeroTrain: true },
      { role: "scout", modelId: "gemini-3.1-flash-lite", note: "High-RPD scouting of sources", cost: "$0.00", zeroTrain: false },
    ],
    paidApiStack: [
      { role: "synthesis", modelId: "deepseek/deepseek-chat", note: "Cheap frontier synthesis", estCostPerTask: "$0.02" },
      { role: "critic", modelId: "openai/gpt-4.1-mini", note: "1M-context verification", estCostPerTask: "$0.03" },
    ],
    subscriptionStack: [
      { role: "synthesis", tool: "agy", model: "Gemini 4 Neon", note: "1M-context repo research" },
      { role: "critic", tool: "claude", model: "Claude Sonnet", note: "Fact-checking and ADR-quality critique" },
    ],
    applySnippet: `# city.toml — research pack
[routing]
model = "gc-free-private"
tolerance = "moderate"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "coding",
    title: "Full-Stack Coding & Refactoring",
    icon: "💻",
    tagline: "Autonomous multi-file implementation + tests",
    whyTheseWorkTogether:
      "Frontier zero-train models (GLM 5.3, DeepSeek V4.1) write code, a fast-tier model triages failures, and subscription Codex/Claude handle the toughest refactors at $0 incremental cost.",
    recommendedVirtualModel: "gc-free-coding",
    recommendedTolerance: "strict",
    freeTierStack: [
      { role: "architect", modelId: "@cf/zai-org/glm-5.3", note: "Zero-train frontier coding", cost: "$0.00", zeroTrain: true },
      { role: "sprinter", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Fast zero-train implementation", cost: "$0.00", zeroTrain: true },
      { role: "scout", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "High-speed patrol & triage", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "architect", modelId: "anthropic/claude-sonnet-4.6", note: "Frontier multi-file reasoning", estCostPerTask: "$0.15" },
      { role: "sprinter", modelId: "deepseek/deepseek-chat", note: "Cheap implementation", estCostPerTask: "$0.02" },
    ],
    subscriptionStack: [
      { role: "architect", tool: "claude", model: "Claude Opus", note: "Critical tau=0 architecture" },
      { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Autonomous implementation + tests" },
    ],
    applySnippet: `# city.toml — coding pack
[routing]
model = "gc-free-coding"
tolerance = "strict"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "ui-ux",
    title: "UI / UX & Design Systems",
    icon: "🎨",
    tagline: "Layout hierarchy, accessibility, design tokens, Beginner UX",
    whyTheseWorkTogether:
      "Long-context Gemini reads the full design system while a fast model drafts token/ARIA tables; subscription Claude produces the polished accessibility audit.",
    recommendedVirtualModel: "gc-free-dgk",
    recommendedTolerance: "moderate",
    freeTierStack: [
      { role: "architect", modelId: "gemini-3.5-flash", note: "1M-context design-system reasoning", cost: "$0.00", zeroTrain: false },
      { role: "sprinter", modelId: "qwen/qwen4-35b-a3b", note: "MoE token/component generation", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "architect", modelId: "anthropic/claude-sonnet-4.6", note: "Polished accessibility audit", estCostPerTask: "$0.12" },
    ],
    subscriptionStack: [
      { role: "architect", tool: "agy", model: "Gemini 4 Neon", note: "Design-system hierarchy" },
      { role: "reviewer", tool: "claude", model: "Claude Sonnet", note: "WCAG/accessibility review" },
    ],
    applySnippet: `# city.toml — ui-ux pack
[routing]
model = "gc-free-dgk"
tolerance = "moderate"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "frontend",
    title: "Frontend & Motion Engineering",
    icon: "✨",
    tagline: "HTML/CSS/Glassmorphism, React, SVG/Canvas animation",
    whyTheseWorkTogether:
      "A fast zero-train model iterates CSS/SVG at sub-second latency while a frontier model handles React component architecture and animation math.",
    recommendedVirtualModel: "gc-free-dgk",
    recommendedTolerance: "moderate",
    freeTierStack: [
      { role: "architect", modelId: "openai/gpt-oss-120b", note: "React/motion architecture on Groq LPU", cost: "$0.00", zeroTrain: true },
      { role: "sprinter", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Sub-second CSS/SVG iteration", cost: "$0.00", zeroTrain: true },
      { role: "scout", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "High-RPM glassmorphism tweaks", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "architect", modelId: "anthropic/claude-sonnet-4.6", note: "Complex motion systems", estCostPerTask: "$0.10" },
    ],
    subscriptionStack: [
      { role: "architect", tool: "claude", model: "Claude Sonnet", note: "Motion/React architecture" },
      { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Component implementation" },
    ],
    applySnippet: `# city.toml — frontend pack
[routing]
model = "gc-free-dgk"
tolerance = "moderate"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "backend",
    title: "Backend, APIs & Distributed Systems",
    icon: "⚙️",
    tagline: "Node/Go services, SQL/Dolt schemas, concurrency, security gates",
    whyTheseWorkTogether:
      "Zero-train frontier models (GLM 5.3, Nemotron, Kimi) are mandatory for proprietary backend code; a fast-tier model handles schema validation and test triage.",
    recommendedVirtualModel: "gc-free-private",
    recommendedTolerance: "critical",
    freeTierStack: [
      { role: "architect", modelId: "@cf/zai-org/glm-5.3", note: "Zero-train critical backend architecture", cost: "$0.00", zeroTrain: true },
      { role: "sprinter", modelId: "nvidia/nemotron-3-ultra-550b-a55b", note: "Frontier concurrency reasoning", cost: "$0.00", zeroTrain: true },
      { role: "scout", modelId: "nvidia/nemotron-3.5-lightning-30b-a3b", note: "350ms schema/test triage", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "architect", modelId: "anthropic/claude-sonnet-4.6", note: "Security-gated architecture", estCostPerTask: "$0.15" },
      { role: "sprinter", modelId: "deepseek/deepseek-chat", note: "Implementation", estCostPerTask: "$0.02" },
    ],
    subscriptionStack: [
      { role: "architect", tool: "claude", model: "Claude Opus", note: "tau=0 security architecture" },
      { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Node/Go implementation" },
    ],
    applySnippet: `# city.toml — backend pack
[routing]
model = "gc-free-private"
tolerance = "critical"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "video",
    title: "Video, Remotion & Audio-Reactive Pipelines",
    icon: "🎬",
    tagline: "Remotion/HyperFrames TSX, storyboards, ElevenLabs/Suno scripting + Veo 3.1/Kling keyframes",
    whyTheseWorkTogether:
      "A long-context model holds the full storyboard and HyperFrames project while a fast model generates TSX compositions and keyframe prompts; subscription models script voiceover/music cues.",
    recommendedVirtualModel: "gc-free-dgk",
    recommendedTolerance: "moderate",
    freeTierStack: [
      { role: "architect", modelId: "gemini-3.5-flash", note: "1M-context storyboard & HyperFrames project", cost: "$0.00", zeroTrain: false },
      { role: "sprinter", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", note: "Remotion TSX compositions", cost: "$0.00", zeroTrain: true },
      { role: "creative", modelId: "openai/gpt-oss-120b", note: "Veo 3.1/Kling keyframe prompts", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "creative", modelId: "anthropic/claude-sonnet-4.6", note: "ElevenLabs/Suno scripting", estCostPerTask: "$0.10" },
    ],
    subscriptionStack: [
      { role: "architect", tool: "agy", model: "Gemini 4 Neon", note: "Storyboard & keyframe planning" },
      { role: "sprinter", tool: "codex", model: "ChatGPT Codex", note: "Remotion TSX pipeline" },
    ],
    applySnippet: `# city.toml — video pack
[routing]
model = "gc-free-dgk"
tolerance = "moderate"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
  {
    id: "illustration",
    title: "Illustration, Character Art & Visual Prompts",
    icon: "🖌️",
    tagline: "Nano Banana 3 / Flux prompt engineering, SVG iconography, brand lexicons",
    whyTheseWorkTogether:
      "Long-context Gemini (Nano Banana 3) handles image prompt engineering and brand lexicons while a fast zero-train model produces SVG iconography deterministically.",
    recommendedVirtualModel: "gc-free-dgk",
    recommendedTolerance: "moderate",
    freeTierStack: [
      { role: "creative", modelId: "gemini-3.5-flash", note: "Nano Banana 3 / Flux prompt engineering", cost: "$0.00", zeroTrain: false },
      { role: "sprinter", modelId: "nvidia/nemotron-3.5-lightning-30b-a3b", note: "Fast SVG iconography", cost: "$0.00", zeroTrain: true },
    ],
    paidApiStack: [
      { role: "creative", modelId: "anthropic/claude-sonnet-4.6", note: "Brand lexicon & art direction", estCostPerTask: "$0.08" },
    ],
    subscriptionStack: [
      { role: "creative", tool: "agy", model: "Gemini 4 Neon", note: "Image generation prompts" },
      { role: "reviewer", tool: "claude", model: "Claude Sonnet", note: "Brand consistency review" },
    ],
    applySnippet: `# city.toml — illustration pack
[routing]
model = "gc-free-dgk"
tolerance = "moderate"
OPENAI_BASE_URL=http://127.0.0.1:4010/v1`,
  },
];

export function getActivityPack(id) {
  return ACTIVITY_PACKS.find((p) => p.id === id);
}
