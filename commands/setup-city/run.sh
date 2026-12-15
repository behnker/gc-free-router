#!/usr/bin/env bash
# gc freerouter setup-city — Turn-key installer for non-technical & $0-budget Gas City users.
# Installs @kilocode/cli (user-local, no sudo), creates ~/.local/bin/kilo-gc & ~/.local/bin/freerouter,
# writes ~/.config/kilo/kilo.json, patches city.toml, and starts the local 127.0.0.1:4010 router daemon.

set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
ZERO_BUDGET=0
CITY_DIR="${GC_CITY:-}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --zero-budget) ZERO_BUDGET=1; shift ;;
    --city) CITY_DIR="$2"; shift 2 ;;
    --city=*) CITY_DIR="${1#--city=}"; shift ;;
    -h|--help)
      cat "${PACK_DIR}/commands/setup-city/help.md"
      exit 0
      ;;
    *)
      echo "error: unknown flag '$1'" >&2
      exit 2
      ;;
  esac
done

if [ -z "$CITY_DIR" ]; then
  d="$PWD"
  while [ "$d" != "/" ] && [ -n "$d" ]; do
    if [ -f "${d}/city.toml" ]; then
      CITY_DIR="$d"
      break
    fi
    d="$(dirname "$d")"
  done
fi

if [ -z "$CITY_DIR" ] || [ ! -f "${CITY_DIR}/city.toml" ]; then
  echo "ERROR: Could not find city.toml. Run inside your city folder (e.g. cd ~/gas-city) or pass --city ~/gas-city." >&2
  exit 1
fi

mkdir -p "${HOME}/.local/bin" "${HOME}/.config/kilo"
chmod 700 "${HOME}/.config/kilo"

# 1. Ensure @kilocode/cli (kilo) is installed without requiring sudo
KILO_BIN="$(command -v kilo || true)"
if [ -z "$KILO_BIN" ] && [ -x "${HOME}/.local/bin/kilo" ]; then
  KILO_BIN="${HOME}/.local/bin/kilo"
fi
if [ -z "$KILO_BIN" ]; then
  echo "==> Installing free open-source coding CLI (@kilocode/cli) into ~/.local..."
  npm install --prefix "${HOME}/.local" @kilocode/cli
  KILO_BIN="${HOME}/.local/bin/kilo"
fi
echo "PASS: Kilo CLI ready at ${KILO_BIN}"

# 2. Write portable ~/.config/kilo/kilo.json
KILO_JSON="${HOME}/.config/kilo/kilo.json"
if [ ! -s "$KILO_JSON" ] || ! grep -q '"gc-freerouter"' "$KILO_JSON" 2>/dev/null; then
  umask 077
  cat > "$KILO_JSON" <<'EOF'
{
  "$schema": "https://kilo.ai/config.json",
  "model": "gc-freerouter/gc-free-coding",
  "provider": {
    "gc-freerouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Gas City Model & Spend Router (127.0.0.1:4010)",
      "options": {
        "baseURL": "http://127.0.0.1:4010/v1",
        "apiKey": "{env:GC_FREEROUTER_CLIENT_TAG}"
      },
      "models": {
        "gc-free-coding": {
          "name": "Ring A: Free Coding & Reasoning Waterfall ($0)"
        },
        "gc-free-patrol": {
          "name": "Ring B: Fast Patrol & Low-Neuron Waterfall ($0)"
        },
        "gc-free-private": {
          "name": "Privacy Ring: Zero-Train Free Providers Only ($0)"
        },
        "gc-paid-budget": {
          "name": "Paid API Ring: OpenRouter Budgeted Waterfall"
        }
      }
    }
  }
}
EOF
  chmod 600 "$KILO_JSON"
fi
echo "PASS: Configured ${KILO_JSON}"

# 3. Install portable ~/.local/bin/kilo-gc & ~/.local/bin/freerouter
cat > "${HOME}/.local/bin/kilo-gc" <<EOF
#!/usr/bin/env bash
set -euo pipefail
KILO_BIN="${KILO_BIN}"
KILO_CFG_DIR="\${HOME}/.config/kilo"
KILO_ENV_FILE="\${KILO_CFG_DIR}/.env"
FREEROUTER_SERVE="${PACK_DIR}/commands/serve/run.sh"
FREEROUTER_PORT="\${GC_FREEROUTER_PORT:-4010}"

if [ -f "\$KILO_ENV_FILE" ]; then
  set -a
  . "\$KILO_ENV_FILE"
  set +a
fi

proj="\${GC_RIG:-}"
if [ -z "\$proj" ]; then
  git_top="\$(git rev-parse --show-toplevel 2>/dev/null || true)"
  proj="\$( [ -n "\$git_top" ] && basename "\$git_top" || basename "\$PWD" )"
fi
agent="\${GC_AGENT:-\${GC_ALIAS:-cli}}"
job="\${GC_BEAD_ID:-}"
if [ -z "\$job" ] && [ -n "\${GC_SESSION_NAME:-}" ] && command -v bd >/dev/null 2>&1; then
  job="\$(timeout 1 bd list --status in_progress --assignee="\$GC_SESSION_NAME" --json --limit=1 2>/dev/null | jq -r '.[0].id // empty' 2>/dev/null || true)"
fi
[ -n "\$job" ] || job="ad-hoc"
proj="\$(printf '%s' "\$proj" | tr -d '|\r\n\t ')"
job="\$(printf '%s' "\$job" | tr -d '|\r\n\t ')"
agent="\$(printf '%s' "\$agent" | tr -d '|\r\n\t ')"
export GC_FREEROUTER_CLIENT_TAG="\${GC_FREEROUTER_CLIENT_TAG:-gcctx|project=\${proj:-unassigned}|job=\${job:-ad-hoc}|agent=\${agent:-cli}}"

if ! curl -fsS --max-time 1 "http://127.0.0.1:\${FREEROUTER_PORT}/health" >/dev/null 2>&1; then
  [ -x "\$FREEROUTER_SERVE" ] && "\$FREEROUTER_SERVE" --port "\$FREEROUTER_PORT" --daemon >/dev/null 2>&1 || true
fi

exec "\$KILO_BIN" --auto "\$@"
EOF
chmod 700 "${HOME}/.local/bin/kilo-gc"

cat > "${HOME}/.local/bin/freerouter" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec gc --city "\${GC_CITY:-${CITY_DIR}}" freerouter "\$@"
EOF
chmod 755 "${HOME}/.local/bin/freerouter"
echo "PASS: Installed ~/.local/bin/kilo-gc and ~/.local/bin/freerouter"

# 4. Idempotently patch city.toml with freerouter providers (and --zero-budget role bindings if requested)
CITY_TOML="${CITY_DIR}/city.toml"
KILO_GC_PATH="${HOME}/.local/bin/kilo-gc" ZERO_BUDGET="$ZERO_BUDGET" CITY_TOML="$CITY_TOML" node <<'NODE_EOF'
const fs = require("node:fs");
const file = process.env.CITY_TOML;
const kiloGc = process.env.KILO_GC_PATH;
const zeroBudget = process.env.ZERO_BUDGET === "1";

let text = fs.readFileSync(file, "utf8");

if (zeroBudget) {
  if (/\[workspace\][\s\S]*?^provider\s*=/m.test(text)) {
    text = text.replace(/(\[workspace\][\s\S]*?^provider\s*=\s*)"[^"]*"/m, '$1"freerouter-coding"');
  } else if (text.includes("[workspace]")) {
    text = text.replace("[workspace]", '[workspace]\nprovider = "freerouter-coding"');
  } else {
    text = `[workspace]\nprovider = "freerouter-coding"\n\n` + text;
  }
}

const providerBlock = `
[providers.freerouter-coding]
display_name = "gc-free-router Ring A: $0 Free Coding Waterfall"
command = "${kiloGc}"
args = ["--model", "gc-freerouter/gc-free-coding"]
prompt_mode = "flag"
prompt_flag = "--prompt"
ready_delay_ms = 2500
process_names = ["kilo"]
resume_flag = "--session"
resume_style = "flag"
print_args = ["run"]

[providers.freerouter-patrol]
display_name = "gc-free-router Ring B: $0 Fast Patrol Waterfall"
command = "${kiloGc}"
args = ["--model", "gc-freerouter/gc-free-patrol"]
prompt_mode = "flag"
prompt_flag = "--prompt"
ready_delay_ms = 2500
process_names = ["kilo"]
resume_flag = "--session"
resume_style = "flag"
print_args = ["run"]

[providers.freerouter-private]
display_name = "gc-free-router Privacy Ring: Zero-Train $0 Providers Only"
command = "${kiloGc}"
args = ["--model", "gc-freerouter/gc-free-private"]
prompt_mode = "flag"
prompt_flag = "--prompt"
ready_delay_ms = 2500
process_names = ["kilo"]
resume_flag = "--session"
resume_style = "flag"
print_args = ["run"]
`;

if (!text.includes("[providers.freerouter-coding]")) {
  if (text.includes("[providers]")) {
    text = text.replace("[providers]", "[providers]\n" + providerBlock.trim());
  } else {
    text += "\n[providers]\n" + providerBlock.trim() + "\n";
  }
}

if (zeroBudget && !text.includes("# freerouter-zero-budget-roles")) {
  text += `
# freerouter-zero-budget-roles ($0.00 all-free Gas City configuration)
[[patches.agent]]
name = "gastown.mayor"
provider = "freerouter-coding"

[[patches.agent]]
name = "gastown.deacon"
provider = "freerouter-patrol"

[[patches.agent]]
name = "gastown.boot"
provider = "freerouter-patrol"

[[patches.agent]]
name = "gastown.dog"
provider = "freerouter-patrol"

[[patches.agent]]
name = "bd.dog"
provider = "freerouter-patrol"
`;
}

fs.writeFileSync(file, text, "utf8");
NODE_EOF
echo "PASS: Updated ${CITY_TOML}$( [ "$ZERO_BUDGET" = "1" ] && echo " (--zero-budget $0.00 all-roles mode enabled)" || true )"

# 5. Ensure PATH includes ~/.local/bin in ~/.bashrc if not present
if [ -f "${HOME}/.bashrc" ] && ! grep -q '\.local/bin' "${HOME}/.bashrc" 2>/dev/null; then
  printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "${HOME}/.bashrc"
fi

# 6. Start the local router daemon
"${PACK_DIR}/commands/serve/run.sh" --daemon

echo ""
echo "All set! Your $0.00 FreeRouter + Gas City configuration is ready."
echo "  • Live Web Cockpit:  http://127.0.0.1:4010/"
echo "  • Add Free API Keys: freerouter add-key groq | freerouter add-key google | freerouter add-key nvidia"
