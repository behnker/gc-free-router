#!/usr/bin/env bash
# gc freerouter add-key <provider> — Hidden-input secret saver for all 10 free providers.

set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
CFG_DIR="${GC_FREEROUTER_CONFIG_DIR:-${HOME}/.config/kilo}"
ENV_FILE="${GC_FREEROUTER_ENV_FILE:-${CFG_DIR}/.env}"

if [ "$#" -lt 1 ] || [ "$1" = "-h" ] || [ "$1" = "--help" ]; then
  cat "${PACK_DIR}/commands/add-key/help.md"
  exit 0
fi

PROVIDER="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"

if [ "$PROVIDER" = "cloudflare" ] && [ -x "${HOME}/.local/bin/save-cloudflare-key" ]; then
  exec "${HOME}/.local/bin/save-cloudflare-key"
fi

ENV_VAR=""
SIGNUP_URL=""
VERIFY_URL=""

case "$PROVIDER" in
  cloudflare)
    ENV_VAR="CLOUDFLARE_API_TOKEN"
    SIGNUP_URL="https://dash.cloudflare.com/profile/api-tokens"
    VERIFY_URL="https://api.cloudflare.com/client/v4/user/tokens/verify"
    ;;
  groq)
    ENV_VAR="GROQ_API_KEY"
    SIGNUP_URL="https://console.groq.com/keys"
    VERIFY_URL="https://api.groq.com/openai/v1/models"
    ;;
  google|gemini)
    ENV_VAR="GEMINI_API_KEY"
    SIGNUP_URL="https://aistudio.google.com/apikey"
    VERIFY_URL="https://generativelanguage.googleapis.com/v1beta/openai/models"
    ;;
  nvidia|nim)
    ENV_VAR="NVIDIA_API_KEY"
    SIGNUP_URL="https://build.nvidia.com/"
    VERIFY_URL="https://integrate.api.nvidia.com/v1/models"
    ;;
  zai|zhipu)
    ENV_VAR="ZAI_API_KEY"
    SIGNUP_URL="https://z.ai/"
    VERIFY_URL=""
    ;;
  kilo)
    ENV_VAR="KILO_API_KEY"
    SIGNUP_URL="https://app.kilo.ai/"
    VERIFY_URL=""
    ;;
  opencode)
    ENV_VAR="OPENCODE_API_KEY"
    SIGNUP_URL="https://opencode.ai/"
    VERIFY_URL=""
    ;;
  tokenrouter)
    ENV_VAR="TOKENROUTER_API_KEY"
    SIGNUP_URL="https://tokenrouter.com/"
    VERIFY_URL="https://api.tokenrouter.com/v1/models"
    ;;
  blockrun)
    ENV_VAR="BLOCKRUN_API_KEY"
    SIGNUP_URL="https://blockrun.ai/"
    VERIFY_URL="https://api.blockrun.ai/v1/models"
    ;;
  ovhcloud|ovh)
    ENV_VAR="OVHCLOUD_API_KEY"
    SIGNUP_URL="https://endpoints.ai.cloud.ovh.net/"
    VERIFY_URL="https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models"
    ;;
  openrouter)
    ENV_VAR="OPENROUTER_API_KEY"
    SIGNUP_URL="https://openrouter.ai/settings/keys"
    VERIFY_URL="https://openrouter.ai/api/v1/key"
    ;;
  openrouter-mgmt)
    ENV_VAR="OPENROUTER_MGMT_KEY"
    SIGNUP_URL="https://openrouter.ai/settings/management-keys"
    VERIFY_URL="https://openrouter.ai/api/v1/credits"
    ;;
  *)
    echo "ERROR: Unknown provider '${PROVIDER}'." >&2
    echo "Run 'gc freerouter add-key --help' for the 10 supported providers." >&2
    exit 2
    ;;
esac

mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

echo "Provider: ${PROVIDER} (${ENV_VAR})"
echo "Get a free key at: ${SIGNUP_URL}"
printf "Paste your %s (input is hidden) and press Enter: " "$ENV_VAR"
read -r -s RAW_KEY
echo ""

CLEAN_KEY="$(printf '%s' "$RAW_KEY" | tr -d '\000-\037\177[:space:]"'\''')"
if [ "${#CLEAN_KEY}" -eq 0 ] && [ "$ENV_VAR" != "OVHCLOUD_API_KEY" ]; then
  echo "ERROR: Empty key entered." >&2
  exit 1
fi

if [ -n "$VERIFY_URL" ] && [ -n "$CLEAN_KEY" ]; then
  HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 \
    -H "Authorization: Bearer ${CLEAN_KEY}" \
    "$VERIFY_URL" || echo "000")"
  if [ "$HTTP_CODE" = "200" ]; then
    echo "PASS: Verified ${ENV_VAR} against ${VERIFY_URL} (HTTP 200)."
  else
    echo "WARN: Verification probe returned HTTP ${HTTP_CODE} (saving key anyway in case endpoint requires POST)."
  fi
fi

TMP_ENV="${ENV_FILE}.tmp.$$"
umask 077
if [ -f "$ENV_FILE" ]; then
  grep -v -E "^${ENV_VAR}=" "$ENV_FILE" > "$TMP_ENV" || true
fi
printf '%s="%s"\n' "$ENV_VAR" "$CLEAN_KEY" >> "$TMP_ENV"
chmod 600 "$TMP_ENV"
mv -f "$TMP_ENV" "$ENV_FILE"

echo "PASS: Saved ${ENV_VAR} to ${ENV_FILE} (permissions 600). Hot-reload active!"
