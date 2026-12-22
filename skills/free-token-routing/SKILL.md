---
name: free-token-routing
description: Zero-cost ($0-guaranteed) 10-provider LLM waterfall routing, Cloudflare AI Gateway edge caching, 9,500-Neuron daily watermark enforcement, and privacy-ring role assignment for Gas City agents.
---

# Free-Token Routing (`gc-free-router`)

Use `gc freerouter` to pool **10 free-tier LLM providers** behind one self-healing local OpenAI-compatible proxy (`http://127.0.0.1:4010/v1`) while strictly guaranteeing **`$0.00` spend**.

## Capability Rings (Virtual Model IDs)

Assign agents by role and repo privacy:

| Virtual Model ID | Role Fit | Behavior |
|---|---|---|
| `gc-free-coding` *(or `auto`)* | Polecats, Refinery review | Cascades across highest-capability `$0` coding/reasoning models (`gemini-2.5-flash` → Groq `llama-3.3-70b` → NVIDIA `qwen2.5-coder-32b` → Cloudflare `qwen2.5-coder-32b` → Z.AI `glm-4.7-flash` → Kilo/TokenRouter/BlockRun/OpenCode → OVHcloud keyless) |
| `gc-free-patrol` | Witness, Deacon, Dogs | Cascades across ultra-fast, low-Neuron patrol models (Cloudflare `llama-3.3-70b-instruct-fp8-fast` → Groq `llama-3.1-8b-instant` → `gemini-2.5-flash-lite` → flash `$0` fallbacks → OVHcloud keyless) |
| `gc-free-private` | Proprietary / private repos | Restricts strictly to `private-safe` endpoints (`cloudflare`, `groq`, `nvidia`, `ovhcloud`) — never sends code to free tiers that train on prompts |

## Core Guardrails

1. **Strict `$0-Only` Allowlist:** Any request for a non-allowlisted or billable model ID returns `403 PAID_MODEL_BLOCKED` pre-flight.
2. **Cloudflare 9,500-Neuron Watermark:** Workers Free hard-stops at 10,000 Neurons/day, whereas Workers Paid ($5/mo) bills `$0.011 / 1k Neurons` past 10k. `gc-free-router` cuts off Cloudflare Workers AI locally at **9,500 Neurons/day** (95% watermark) and shifts overflow to Groq/NVIDIA/Google/OVHcloud at `$0`.
3. **Cloudflare AI Gateway Two-Header Rule:** When `gas-city-gw` is active, `cf-aig-authorization: Bearer <CLOUDFLARE_API_TOKEN>` authenticates to AI Gateway (enabling 1-hour edge prompt caching = 0 tokens burned on repeated patrols) while `Authorization: Bearer <PROVIDER_KEY>` authenticates to the upstream LLM.
4. **Cooldown Circuit Breakers & Concurrency Caps:** Upstream `429` + `Retry-After` responses place only that `(provider, model)` on timed cooldown and transparently retry the next provider within the same request (even for `stream: true` SSE requests). Z.AI (`maxConcurrency: 1`) automatically overflows concurrent requests without failing. A model that its provider took out of service (NVIDIA: HTTP 400 `DEGRADED`) rests for 10 minutes: rings go on to the next model, and a request for it by name gets `503 MODEL_OUT_OF_SERVICE`.

## Operational Commands

```bash
gc freerouter status                 # Live 10-provider quota, cooldown & Neuron table
gc freerouter doctor --probe         # Check 0600 secrets, $0 policy & live reachability
gc freerouter models --ring patrol   # Inspect verified $0 allowlisted models
gc freerouter add-key groq           # Save a provider key via hidden terminal prompt
gc freerouter clear-refusals groq    # Try a refused provider's models again after the cause is solved
gc freerouter serve --daemon         # Start background proxy on 127.0.0.1:4010
```
