#!/usr/bin/env bash
# Stop what local-mothership-up.sh started (mothership, bots, the fake test environment). Leaves the directory in place for inspection.
# Usage: ./local-mothership-down.sh --dir DIR
set -uo pipefail
[ "${1:-}" = "--dir" ] && [ -n "${2:-}" ] || { echo "usage: $0 --dir DIR" >&2; exit 2; }
D="$(cd "$2" && pwd)"
for f in "$D"/bots/*.pid "$D/ms.pid"; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; done
[ -f "$D/drill/deploy/env.pid" ] && kill "$(cat "$D/drill/deploy/env.pid")" 2>/dev/null
echo "stopped (directory kept: $D)"
