#!/usr/bin/env bash
# gc freerouter serve — Start/stop the local $0-enforced 10-provider OpenAI waterfall router.

set -euo pipefail

PACK_DIR="${GC_PACK_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
CFG_DIR="${GC_FREEROUTER_CONFIG_DIR:-${HOME}/.config/kilo}"
PID_FILE="${CFG_DIR}/freerouter.pid"
LOG_FILE="${CFG_DIR}/freerouter.log"
PORT="${GC_FREEROUTER_PORT:-4010}"
HOST="${GC_FREEROUTER_HOST:-127.0.0.1}"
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

mkdir -p "$CFG_DIR"
chmod 700 "$CFG_DIR"

is_listening() {
  curl -fsS --max-time 1 "http://${HOST}:${PORT}/health" >/dev/null 2>&1
}

if [ "$MODE" = "stop" ]; then
  if [ -f "$PID_FILE" ]; then
    PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
      kill "$PID" 2>/dev/null || true
      echo "Stopped gc-free-router daemon (PID ${PID})."
    fi
    rm -f "$PID_FILE"
  else
    echo "gc-free-router daemon is not running (no PID file)."
  fi
  exit 0
fi

if [ "$MODE" = "status" ]; then
  if is_listening; then
    echo "ONLINE: http://${HOST}:${PORT}/v1"
    exit 0
  else
    echo "STOPPED"
    exit 1
  fi
fi

if [ "$MODE" = "daemon" ]; then
  if is_listening; then
    echo "gc-free-router daemon is already online at http://${HOST}:${PORT}/v1"
    exit 0
  fi
  nohup node "${PACK_DIR}/src/server.mjs" --host "$HOST" --port "$PORT" >>"$LOG_FILE" 2>&1 &
  NEW_PID=$!
  echo "$NEW_PID" > "$PID_FILE"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if is_listening; then
      echo "Started gc-free-router daemon (PID ${NEW_PID}) at http://${HOST}:${PORT}/v1"
      exit 0
    fi
    sleep 0.1
  done
  echo "ERROR: gc-free-router failed to bind http://${HOST}:${PORT}; check ${LOG_FILE}" >&2
  exit 1
fi

exec node "${PACK_DIR}/src/server.mjs" --host "$HOST" --port "$PORT"
