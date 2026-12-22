#!/usr/bin/env bash
# gc freerouter add-key <provider> — Portable hidden-input secret saver for the providers that need a key.
# Keys are stored OUTSIDE the repo in ~/.config/kilo/.env (chmod 600) so public clones never touch git.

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
  cat "${PACK_DIR}/commands/add-key/help.md"
  exit 0
fi

PROVIDER="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"

# A new key may solve what the provider refused before: let the router try its models again at once.
clear_refusals() {
  node "${PACK_DIR}/src/cli.mjs" clear-refusals "$1" ||
    echo "WARN: The key is saved, but old refusals of '$1' were not cleared. Run: gc freerouter clear-refusals $1" >&2
}

# OVHcloud is free only without a key, so a key is neither asked for nor saved.
if [ "$PROVIDER" = "ovhcloud" ] || [ "$PROVIDER" = "ovh" ]; then
  cat >&2 <<'EOF'
No key saved: OVHcloud AI Endpoints is free only WITHOUT a key.
  Without a key: free, 2 requests per minute per IP and per model. FreeRouter already uses it this way.
  With a key:    needs a payment method on your OVHcloud project, and requests are billed per token.
FreeRouter never sends an OVHcloud key. If OVHCLOUD_API_KEY is already set, it is ignored; you can remove it.
Source: https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started
EOF
  exit 1
fi

mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

# Portable multi-user Cloudflare setup: auto-discovers user's own Account ID & provisions gas-city-gw
if [ "$PROVIDER" = "cloudflare" ]; then
  echo "Provider: Cloudflare Workers AI + AI Gateway (gas-city-gw)"
  echo "Create a Custom API Token at: https://dash.cloudflare.com/profile/api-tokens"
  echo "  Permissions: Account -> Workers AI (Edit), AI Gateway (Edit/Run), Workers Scripts (Edit)"
  printf "Paste your CLOUDFLARE_API_TOKEN (input is hidden) and press Enter: "
  read -r -s RAW_CF_TOK
  echo ""
  CF_TOK="$(printf '%s' "$RAW_CF_TOK" | tr -d '\000-\037\177[:space:]"'\''')"
  if [ "${#CF_TOK}" -eq 0 ]; then
    echo "ERROR: Empty token entered." >&2
    exit 1
  fi

  # Auto-discover user's Cloudflare Account ID via API (or prompt if token lacks account-list scope)
  ACCTS_JSON="$(curl -sS --max-time 6 -H "Authorization: Bearer ${CF_TOK}" "https://api.cloudflare.com/client/v4/accounts?per_page=5" || true)"
  ACCT_ID="$(printf '%s' "$ACCTS_JSON" | node -e '
    let d=""; process.stdin.on("data",c=>d+=c).on("end",()=>{
      try { const j=JSON.parse(d); console.log((j.result && j.result[0] && j.result[0].id) || ""); }
      catch { console.log(""); }
    });
  ')"

  if [ -z "$ACCT_ID" ] && [ -f "$ENV_FILE" ]; then
    ACCT_ID="$(grep -E '^CLOUDFLARE_ACCOUNT_ID=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '"'\''' || true)"
  fi
  if [ -z "$ACCT_ID" ]; then
    printf "Enter your 32-char Cloudflare Account ID (from Cloudflare Dashboard URL): "
    read -r RAW_ACCT
    ACCT_ID="$(printf '%s' "$RAW_ACCT" | tr -d '[:space:]"'\''')"
  fi

  if [ -n "$ACCT_ID" ]; then
    echo "PASS: Using Cloudflare Account ID ${ACCT_ID:0:6}...${ACCT_ID: -4}"
    GW_ID="gas-city-gw"
    GW_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 \
      -H "Authorization: Bearer ${CF_TOK}" \
      "https://api.cloudflare.com/client/v4/accounts/${ACCT_ID}/ai-gateway/gateways/${GW_ID}" || echo "000")"
    if [ "$GW_CODE" = "200" ]; then
      echo "PASS: AI Gateway '${GW_ID}' verified active."
    else
      CREATE_RESP="$(curl -sS --max-time 8 -X POST \
        "https://api.cloudflare.com/client/v4/accounts/${ACCT_ID}/ai-gateway/gateways" \
        -H "Authorization: Bearer ${CF_TOK}" \
        -H "Content-Type: application/json" \
        --data "{\"id\":\"${GW_ID}\",\"cache_invalidate_on_update\":true,\"cache_ttl\":3600,\"collect_logs\":true,\"rate_limiting_technique\":\"sliding\",\"rate_limiting_interval\":60,\"rate_limiting_limit\":120,\"authentication\":true}" || true)"
      if printf '%s' "$CREATE_RESP" | grep -q '"success":true'; then
        echo "PASS: Auto-provisioned Cloudflare AI Gateway '${GW_ID}'!"
      fi
    fi
  fi

  TMP_ENV="${ENV_FILE}.tmp.$$"
  umask 077
  if [ -f "$ENV_FILE" ]; then
    grep -v -E '^(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE_AI_GATEWAY_ID)=' "$ENV_FILE" > "$TMP_ENV" || true
  fi
  {
    [ -n "$ACCT_ID" ] && printf 'CLOUDFLARE_ACCOUNT_ID="%s"\n' "$ACCT_ID"
    printf 'CLOUDFLARE_AI_GATEWAY_ID="gas-city-gw"\n'
    printf 'CLOUDFLARE_API_TOKEN="%s"\n' "$CF_TOK"
  } >> "$TMP_ENV"
  chmod 600 "$TMP_ENV"
  mv -f "$TMP_ENV" "$ENV_FILE"
  echo "PASS: Saved Cloudflare credentials to ${ENV_FILE} (chmod 600)."
  clear_refusals cloudflare
  exit 0
fi

ENV_VAR=""
SIGNUP_URL=""
VERIFY_URL=""

case "$PROVIDER" in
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
    SIGNUP_URL="https://build.nvidia.com/settings/api-keys"
    VERIFY_URL="https://integrate.api.nvidia.com/v1/models"
    ;;
  zai|zhipu)
    ENV_VAR="ZAI_API_KEY"
    SIGNUP_URL="https://z.ai/manage-apikey/apikey-list"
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
  elevenlabs|11labs)
    ENV_VAR="ELEVENLABS_API_KEY"
    SIGNUP_URL="https://elevenlabs.io/app/settings/api-keys"
    VERIFY_URL="https://api.elevenlabs.io/v1/user"
    ;;
  *)
    echo "ERROR: Unknown provider '${PROVIDER}'." >&2
    echo "Run 'gc freerouter add-key --help' for supported providers." >&2
    exit 2
    ;;
esac

echo "Provider: ${PROVIDER} (${ENV_VAR})"
echo "Get a key at: ${SIGNUP_URL}"
printf "Paste your %s (input is hidden) and press Enter: " "$ENV_VAR"
read -r -s RAW_KEY
echo ""

CLEAN_KEY="$(printf '%s' "$RAW_KEY" | tr -d '\000-\037\177[:space:]"'\''')"
if [ "${#CLEAN_KEY}" -eq 0 ]; then
  echo "ERROR: Empty key entered." >&2
  exit 1
fi

if [ "$ENV_VAR" = "GEMINI_API_KEY" ]; then
  case "$CLEAN_KEY" in
    gen-*)
      echo "ERROR: You pasted the Google Project ID ('gen-lang-client-...'), not the API key." >&2
      echo "On https://aistudio.google.com/apikey click the masked key in the 'Key' column (not the Project column) and click 'Copy API key' — a real Google API key starts with 'AIzaSy'." >&2
      exit 2
      ;;
  esac
fi

if [ -n "$VERIFY_URL" ] && [ -n "$CLEAN_KEY" ]; then
  if [ "$ENV_VAR" = "ELEVENLABS_API_KEY" ]; then
    HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 \
      -H "xi-api-key: ${CLEAN_KEY}" \
      "$VERIFY_URL" || echo "000")"
  else
    HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 \
      -H "Authorization: Bearer ${CLEAN_KEY}" \
      "$VERIFY_URL" || echo "000")"
  fi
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

case "$PROVIDER" in
  gemini) clear_refusals google ;;
  nim) clear_refusals nvidia ;;
  zhipu) clear_refusals zai ;;
  openrouter-mgmt|elevenlabs|11labs) ;; # not a key the rings use
  *) clear_refusals "$PROVIDER" ;;
esac
