Inspect per-project and per-job (bead ID) model audit history, quality-gate tolerance, plain-English routing rationale, data-training exposure, and spend rollups.

Usage:
  gc freerouter audit [--project NAME] [--job BEAD_ID] [--provider ID] [--model ID] [--tolerance critical|strict|moderate|lenient] [--limit N] [--json]

Examples:
  gc freerouter audit
  gc freerouter audit --project Gas_City_Tutor
  gc freerouter audit --job demo-101 --json
