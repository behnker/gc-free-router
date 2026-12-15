Check secret permissions (0600), $0-only policy integrity, configured providers, and optional live /models reachability.

Usage:
  gc freerouter doctor [--probe] [--json]

Flags:
  --probe          Perform live HTTP /models reachability checks on configured providers
  --json           Output structured JSON report

Examples:
  gc freerouter doctor
  gc freerouter doctor --probe
