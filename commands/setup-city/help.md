Automatically wire gc-free-router + Kilo CLI into a Gas City workspace (zero manual TOML/JSON editing).

Usage:
  gc freerouter setup-city [--zero-budget] [--city PATH]

Flags:
  --zero-budget    Configure ALL city roles (Mayor, Deacon, Witness, Polecats) to run 100% on $0.00 free allowances
  --city PATH      Target Gas City directory (default: current directory or $GC_CITY)

Examples:
  gc freerouter setup-city --zero-budget
  gc freerouter setup-city
