#!/usr/bin/env bash
set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  cat "${PACK_DIR}/commands/test/help.md"
  exit 0
fi

cd "$PACK_DIR"
if command -v gc >/dev/null 2>&1; then
  echo "==> Running gc lint on pack.toml..."
  gc lint "$PACK_DIR"
fi

echo "==> Running automated Node test suite..."
node --test "${PACK_DIR}/test/router.test.mjs" "${PACK_DIR}/test/request-guard.test.mjs" \
  "${PACK_DIR}/test/cockpit.test.mjs" "${PACK_DIR}/test/cockpit-page.test.mjs" "${PACK_DIR}/test/local-ai-heavy.test.mjs"
