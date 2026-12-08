#!/usr/bin/env bash
# Stop the test environment and delete a drill root created by setup.sh.
# Usage: ./teardown.sh --root DIR      (or set RELAY_DRILL_ROOT)
# Safety: only deletes a directory that contains the marker file .relay-drill written by setup.sh.
set -euo pipefail
ROOT="${RELAY_DRILL_ROOT:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -n "$ROOT" ] || { echo "give --root DIR (or RELAY_DRILL_ROOT)" >&2; exit 2; }
ROOT="$(cd "$ROOT" 2>/dev/null && pwd)" || { echo "no such directory: $ROOT" >&2; exit 2; }
[ -f "$ROOT/.relay-drill" ] || { echo "refusing: $ROOT has no .relay-drill marker (not created by setup.sh)" >&2; exit 2; }
if [ -f "$ROOT/deploy/env.pid" ]; then kill "$(cat "$ROOT/deploy/env.pid")" 2>/dev/null || true; fi
rm -rf "$ROOT"
echo "removed $ROOT"
