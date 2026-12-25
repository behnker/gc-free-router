Set or lock the daily paid USD spend cap for opt-in paid OpenRouter calls (gc-paid-budget).

Usage:
  gc freerouter set-budget <usd_per_day>

Arguments:
  <usd_per_day>    Maximum USD allowed per UTC day for paid OpenRouter models.
                   Set to 0 (the default) to strictly block all paid models ($0.00-only mode).

A paid request is sent only when the cap has room for its whole output limit (max_tokens, once per choice), next to
what other paid requests that are still running may cost. What it did not use is free again when it ends. A paid
request without max_tokens is sent with max_tokens 4096.
The router counts one input token per 4 bytes. Dense text, such as long numbers, can take more tokens than that.

Examples:
  gc freerouter set-budget 2.00    # Allow up to $2.00/day on gc-paid-budget / paid OpenRouter models
  gc freerouter set-budget 0       # Re-lock strict $0.00-only mode
