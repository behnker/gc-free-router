Start, stop, or inspect the local zero-dependency $0-enforced OpenAI waterfall router daemon.

Usage:
  gc freerouter serve [--port PORT] [--host HOST] [--daemon] [--stop] [--status]

Flags:
  --port PORT      Port to bind (default: 4010)
  --host HOST      Interface to bind (default: 127.0.0.1)
  --daemon         Start in background and record PID in ~/.config/kilo/freerouter.pid
  --stop           Stop the running background daemon
  --status         Print daemon running state and exit

Examples:
  gc freerouter serve --daemon
  gc freerouter serve --port 4010
  gc freerouter serve --stop
