Configure exclusive tier and data-training policies for specific Gas City projects/rigs.

Usage:
  gc freerouter project-policy list [--json]
  gc freerouter project-policy set <project> --mode <optimum-mix|free-only|subscription-only|paid-api-only> [--no-train] [--sub agy|claude|codex]
  gc freerouter project-policy remove <project>

Examples:
  gc freerouter project-policy set Gas_City_Tutor --mode free-only
  gc freerouter project-policy set client-vault --mode subscription-only --sub claude --no-train
  gc freerouter project-policy list
