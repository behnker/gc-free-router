#!/usr/bin/env bash
set -euo pipefail
PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
if [ "$#" -lt 1 ] || [ "$1" = "-h" ] || [ "$1" = "--help" ]; then
  cat "${PACK_DIR}/commands/add-model/help.md"
  exit 0
fi
exec node "${PACK_DIR}/src/cli.mjs" add-model "$@"
