Forget why a provider refused its models (HTTP 401/402/403/404), so that the router tries them again at once.

Use it after you solved a problem that 'gc freerouter status' lists under PROBLEMS TO SOLVE, or to bring back a
model that was left out of the free rings because it seemed to need a paid plan. 'gc freerouter add-key' does this
by itself for the provider whose key it saves. If the cause is still there, the next request records it again.

Usage:
  gc freerouter clear-refusals <provider> | <provider>/<model> | --all [--port PORT] [--json]

Examples:
  gc freerouter clear-refusals cloudflare
  gc freerouter clear-refusals cloudflare/@cf/zai-org/glm-5.3
  gc freerouter clear-refusals --all
