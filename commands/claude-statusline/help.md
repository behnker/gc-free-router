Show live Claude usage (5-hour and weekly limits) on the Free Router page, from Claude Code's status line.

Usage:
  gc freerouter claude-statusline install [--force] [--json]
  gc freerouter claude-statusline uninstall [--json]
  gc freerouter claude-statusline status [--json]

install    Sets statusLine in ~/.claude/settings.json to this pack's scripts/claude-statusline.mjs. The settings are
           backed up beside the file first and every other setting stays. Another status line is only replaced with --force.
uninstall  Removes the status line, only if it is this one.
status     Says whether it is installed and how old the live figures are.

Claude Code sends the figures only for a Claude subscription, after the first answer of a session. No login file is
read and nothing is sent anywhere. The figures are kept in ~/.local/share/gc-freerouter/claude-rate-limits.json.

Environment (for tests): GC_CLAUDE_SETTINGS_FILE, GC_FREEROUTER_DATA_DIR
