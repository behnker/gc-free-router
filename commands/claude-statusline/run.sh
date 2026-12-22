#!/usr/bin/env bash
set -euo pipefail
PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  cat "${PACK_DIR}/commands/claude-statusline/help.md"
  exit 0
fi
exec node "${PACK_DIR}/src/cli.mjs" claude-statusline "$@"
