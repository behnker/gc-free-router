#!/usr/bin/env bash
# scripts/pre-commit-secret-guard.sh — Blocks accidental commits of .env files,
# Gas City runtime directories (.beads/, .gc/), or live API key prefixes.

set -euo pipefail

STAGED_FILES="$(git diff --cached --name-only --diff-filter=ACM || true)"
if [ -z "$STAGED_FILES" ]; then
  exit 0
fi

# 1. Block forbidden filenames / runtime paths
if printf '%s\n' "$STAGED_FILES" | grep -Eq '(^|/)\.env($|\.[^e])|^\.beads/|^\.gc/|^\.agents/|^\.claude/'; then
  echo "BLOCKED BY SECRET GUARD: Refusing to commit .env or Gas City runtime files (.beads/.gc/.agents/.claude)." >&2
  exit 1
fi

# 2. Scan staged diff additions for live API key signatures
ADDED_LINES="$(git diff --cached -U0 | grep -E '^\+[^+]' || true)"
if printf '%s\n' "$ADDED_LINES" | grep -Eq '(gsk_[A-Za-z0-9]{20,}|cfut_[A-Za-z0-9_-]{20,}|sk-or-v1-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{20,}|AIzaSy[A-Za-z0-9_-]{25,}|brk_live_[A-Za-z0-9_-]{16,})'; then
  echo "BLOCKED BY SECRET GUARD: Detected a live API key token pattern in staged changes!" >&2
  echo "Store secrets only in ~/.config/kilo/.env via 'gc freerouter add-key <provider>'." >&2
  exit 1
fi

exit 0
