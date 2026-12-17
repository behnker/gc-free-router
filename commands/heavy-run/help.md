Coordinate Unified-DRAM heavy workloads (`render`, `ci-verify`, `still-preview`) with local AI eviction and `MemAvailable` verification.

Usage:
  gc freerouter heavy-run --kind render|ci-verify|still-preview [--need-mib MIB] [--timeout-sec SEC] -- <command> [args...]
  gc freerouter heavy-run --status

Flags:
  --kind KIND         Workload class: render (4096 MiB exclusive), ci-verify (2560 MiB max-2), still-preview (1536 MiB shared, no local AI eviction)
  --need-mib MIB      Required WSL2 MemAvailable floor in MiB
  --timeout-sec SEC   Child execution timeout in seconds (default: 600)
  --status            Print active heavy-slot lock status and current MemAvailable MiB
