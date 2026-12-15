#!/usr/bin/env bash
# gc freerouter set-budget <usd_per_day> — Configure daily paid USD circuit breaker.
set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
CFG_DIR="${GC_FREEROUTER_CONFIG_DIR:-${HOME}/.config/kilo}"
ENV_FILE="${GC_FREEROUTER_ENV_FILE:-${CFG_DIR}/.env}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --city|--rig) shift 2 ;;
    --city=*|--rig=*) shift ;;
    *) break ;;
  esac
done

if [ "$#" -lt 1 ] || [ "$1" = "-h" ] || [ "$1" = "--help" ]; then
  cat "${PACK_DIR}/commands/set-budget/help.md"
  exit 0
fi

RAW_CAP="$1"
if ! printf '%s' "$RAW_CAP" | grep -Eq '^[0-9]+(\.[0-9]+)?$'; then
  echo "ERROR: Budget must be a non-negative USD number (e.g. 0 or 2.50)." >&2
  exit 2
fi

mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

TMP_ENV="${ENV_FILE}.tmp.$$"
umask 077
if [ -f "$ENV_FILE" ]; then
  grep -v -E "^GC_PAID_DAILY_CAP_USD=" "$ENV_FILE" > "$TMP_ENV" || true
fi
printf 'GC_PAID_DAILY_CAP_USD="%s"\n' "$RAW_CAP" >> "$TMP_ENV"
chmod 600 "$TMP_ENV"
mv -f "$TMP_ENV" "$ENV_FILE"

if [ "$RAW_CAP" = "0" ] || [ "$RAW_CAP" = "0.0" ] || [ "$RAW_CAP" = "0.00" ]; then
  echo "PASS: Locked strict \$0.00-only mode (GC_PAID_DAILY_CAP_USD=0). All paid models blocked."
else
  echo "PASS: Set daily paid OpenRouter cap to \$${RAW_CAP}/UTC day (free rings remain \$0.00)."
fi
