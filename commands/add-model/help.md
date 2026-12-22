# gc freerouter add-model

Provision any free/serverless model (by ID or vendor URL such as `https://build.nvidia.com/z-ai/glm-5-3-flash`) into `gc-free-router` and Gas City.

## Usage

```bash
freerouter add-model <provider> <model-id-or-url> [--ring coding|patrol] [--critical]
freerouter add-model list
```

## Examples

```bash
# Paste a build.nvidia.com URL directly — auto-resolves slug hyphens vs dots (glm-5-3-flash -> z-ai/glm-5.3-flash)!
freerouter add-model nvidia https://build.nvidia.com/z-ai/glm-5-3-flash

# Or pass an explicit upstream model ID:
freerouter add-model nvidia moonshotai/kimi-k3.1-pro --critical
freerouter add-model groq qwen/qwen3.8-27b
```

Every model added here is counted as `$0`. A model its provider is known to bill (`BILLED_MODELS` in `src/catalog.mjs`, for example `zai glm-5.3-flash`) is refused and nothing is saved.

- **Z.AI** bills most of its models, so only the ones its price page lists as free are accepted: `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash`.
- **Cloudflare**: the models that its price page says need a paid billing method are refused, for example `@cf/zai-org/glm-5.3`. A model without a known Neuron rate is counted at the highest published rate, so the daily stop comes early rather than late.
