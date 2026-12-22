#!/usr/bin/env bash
# gc freerouter serve — Start/stop the local $0-enforced 10-provider OpenAI waterfall router.
# Uses systemd --user service when available so the daemon persists across subshells and reboots.

set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
CFG_DIR="${GC_FREEROUTER_CONFIG_DIR:-${HOME}/.config/kilo}"
PID_FILE="${CFG_DIR}/freerouter.pid"
LOG_FILE="${CFG_DIR}/freerouter.log"
PORT="${GC_FREEROUTER_PORT:-4010}"
HOST="${GC_FREEROUTER_HOST:-127.0.0.1}"
UNIT_DIR="${HOME}/.config/systemd/user"
UNIT_NAME="gc-free-router.service"
UNIT_FILE="${UNIT_DIR}/${UNIT_NAME}"
NODE_BIN="$(command -v node)"
MODE="foreground"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#--port=}"; shift ;;
    --host) HOST="$2"; shift 2 ;;
    --host=*) HOST="${1#--host=}"; shift ;;
    --daemon) MODE="daemon"; shift ;;
    --stop) MODE="stop"; shift ;;
    --status) MODE="status"; shift ;;
    -h|--help)
      cat "${PACK_DIR}/commands/serve/help.md"
      exit 0
      ;;
    *)
      echo "error: unknown flag '$1'" >&2
      exit 2
      ;;
  esac
done

# 0.0.0.0 means "every interface"; the router's page does not open at that address.
SHOWN_HOST="${HOST/#0.0.0.0/127.0.0.1}"

mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

has_systemd_user() {
  command -v systemctl >/dev/null 2>&1 && systemctl --user is-system-running >/dev/null 2>&1
}

# The router refuses 0.0.0.0 and host names as Host, but it can be started with --host set to one.
is_listening() {
  curl -fsS --max-time 1 -H "Host: 127.0.0.1:${PORT}" "http://${HOST}:${PORT}/health" >/dev/null 2>&1
}

if [ "$MODE" = "stop" ]; then
  if has_systemd_user && [ -f "$UNIT_FILE" ]; then
    systemctl --user stop "$UNIT_NAME" 2>/dev/null || true
    systemctl --user disable "$UNIT_NAME" >/dev/null 2>&1 || true
    echo "Stopped systemd user service ${UNIT_NAME}."
  fi
  if [ -f "$PID_FILE" ]; then
    PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
      kill "$PID" 2>/dev/null || true
      echo "Stopped gc-free-router process (PID ${PID})."
    fi
    rm -f "$PID_FILE"
  fi
  exit 0
fi

if [ "$MODE" = "status" ]; then
  if is_listening; then
    echo "ONLINE: http://${SHOWN_HOST}:${PORT}/v1"
    exit 0
  else
    echo "STOPPED"
    exit 1
  fi
fi

if [ "$MODE" = "daemon" ]; then
  if is_listening; then
    echo "gc-free-router daemon is already online at http://${SHOWN_HOST}:${PORT}/v1"
    exit 0
  fi

  if has_systemd_user; then
    mkdir -p "$UNIT_DIR"
    cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Gas City 10-Provider Zero-Cost LLM Waterfall Router (gc-free-router)
After=network.target

[Service]
Type=simple
ExecStart=${NODE_BIN} ${PACK_DIR}/src/server.mjs --host ${HOST} --port ${PORT}
Restart=always
RestartSec=1
Environment=HOME=${HOME}
Environment=GC_FREEROUTER_HOST=${HOST}
Environment=GC_FREEROUTER_PORT=${PORT}

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable --now "$UNIT_NAME" >/dev/null 2>&1
  else
    setsid nohup "$NODE_BIN" "${PACK_DIR}/src/server.mjs" --host "$HOST" --port "$PORT" >>"$LOG_FILE" 2>&1 < /dev/null &
    echo $! > "$PID_FILE"
  fi

  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if is_listening; then
      echo "Started persistent gc-free-router daemon at http://${SHOWN_HOST}:${PORT}/ (API: http://${SHOWN_HOST}:${PORT}/v1)"
      exit 0
    fi
    sleep 0.15
  done
  echo "ERROR: gc-free-router failed to bind http://${HOST}:${PORT}; check 'systemctl --user status ${UNIT_NAME}' or ${LOG_FILE}" >&2
  exit 1
fi

exec "$NODE_BIN" "${PACK_DIR}/src/server.mjs" --host "$HOST" --port "$PORT"
