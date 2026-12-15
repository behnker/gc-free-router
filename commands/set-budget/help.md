Set or lock the daily paid USD spend cap for opt-in paid OpenRouter calls (gc-paid-budget).

Usage:
  gc freerouter set-budget <usd_per_day>

Arguments:
  <usd_per_day>    Maximum USD allowed per UTC day for paid OpenRouter models.
                   Set to 0 (the default) to strictly block all paid models ($0.00-only mode).

Examples:
  gc freerouter set-budget 2.00    # Allow up to $2.00/day on gc-paid-budget / paid OpenRouter models
  gc freerouter set-budget 0       # Re-lock strict $0.00-only mode
