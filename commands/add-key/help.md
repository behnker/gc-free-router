Safely store a provider API key using hidden terminal input into ~/.config/kilo/.env (chmod 600).

Usage:
  gc freerouter add-key <provider>

Providers:
  cloudflare    Cloudflare Workers AI + AI Gateway (auto-provisions gas-city-gw)
  groq          Groq LPU Cloud (https://console.groq.com/keys)
  google        Google AI Studio / Gemini (https://aistudio.google.com/apikey)
  nvidia        NVIDIA NIM Build (https://build.nvidia.com/)
  zai           Z.AI / Zhipu GLM (https://z.ai/)
  kilo          Kilo AI Gateway (https://app.kilo.ai/)
  opencode      OpenCode Console / Zen (https://opencode.ai/)
  tokenrouter   TokenRouter (https://tokenrouter.com/)
  blockrun      BlockRun (https://blockrun.ai/)
  ovhcloud      No key needed, none is saved: OVHcloud is free only without a key and bills requests made with one
  openrouter    OpenRouter API Key — tracks usage/limits + :free & budgeted paid models (https://openrouter.ai/settings/keys)
  openrouter-mgmt OpenRouter Management Key — unlocks account-wide /api/v1/credits remaining balance

Examples:
  gc freerouter add-key cloudflare
  gc freerouter add-key groq
  gc freerouter add-key google
