#!/usr/bin/env bash
# Fake pipeline: check out a commit from the local "Codeup", build it, run it on the test-environment port.
# WHAT IS DEPLOYED: the sha in the environment variable RELAY_VERSION (set by the deploy bot to the merged sha) — ALWAYS, even if the test branch moved on
# since; only when RELAY_VERSION is empty does it fall back to --ref (branch or sha) and then to the head of the test branch. A deploy script MUST deploy RELAY_VERSION.
# Also passed by the deploy bot (informational): RELAY_ENV, RELAY_WORK_ITEMS.
# Usage: RELAY_VERSION=<sha> ./pipeline.sh --root DIR      (or: ./pipeline.sh --root DIR [--ref BRANCH_OR_SHA])
# Exit codes (the deploy bot maps them to failureKind):
#   0  deployed                              -> ok
#   10 the build failed (code does not compile) -> failed, failureKind=build
#   20 environment problem (cannot fetch / start / port busy / injected) -> failed, failureKind=infra
#   30 anything else (e.g. two pipelines running at once)               -> failed, failureKind=unknown
# Knobs: file $ROOT/inject/infra-fail (exit 20), file $ROOT/inject/delay-sec (sleep N seconds first), env PIPELINE_DELAY_SEC.
# Every run appends "start <pid> <epoch-ms> <ref>" and "end <pid> <epoch-ms> <ref> <exit>" lines to $ROOT/deploy/history.log (used to prove deployments never overlap).
set -uo pipefail

ROOT=""; REF=""
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --ref) REF="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 30 ;;
  esac
done
[ -f "$ROOT/.relay-drill" ] || { echo "not a drill root: $ROOT" >&2; exit 30; }
# shellcheck disable=SC1091
. "$ROOT/env.sh"
REF="${RELAY_VERSION:-${REF:-$DRILL_TEST_BRANCH}}"
SRC="$DRILL_DEPLOY_DIR/src"
HISTORY="$DRILL_DEPLOY_DIR/history.log"
now_ms() { node -e 'console.log(Date.now())'; }

LOCK="$DRILL_DEPLOY_DIR/.lock"
echo "start $$ $(now_ms) $REF" >> "$HISTORY"
LOCKED=0
finish() { code=$1; [ "$LOCKED" = 1 ] && rmdir "$LOCK" 2>/dev/null; echo "end $$ $(now_ms) $REF $code" >> "$HISTORY"; exit "$code"; }
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "another pipeline run is in progress (the environment lock was not respected)" >&2
  finish 30
fi
LOCKED=1

DELAY="${PIPELINE_DELAY_SEC:-}"
[ -z "$DELAY" ] && [ -f "$DRILL_INJECT_DIR/delay-sec" ] && DELAY="$(tr -dc '0-9' < "$DRILL_INJECT_DIR/delay-sec")"
[ -n "$DELAY" ] && [ "$DELAY" -gt 0 ] && sleep "$DELAY"

if [ -f "$DRILL_INJECT_DIR/infra-fail" ]; then echo "injected environment failure"; finish 20; fi

echo "[1/4] checkout $REF"
if [ ! -d "$SRC/.git" ]; then git clone -q "$DRILL_REMOTE" "$SRC" 2>&1 || { echo "cannot clone the repository"; finish 20; }; fi
git -C "$SRC" fetch -q origin 2>&1 || { echo "cannot fetch"; finish 20; }
if echo "$REF" | grep -Eq '^[0-9a-f]{7,40}$'; then TARGET="$REF"; else TARGET="origin/$REF"; fi
git -C "$SRC" checkout -q -f --detach "$TARGET" 2>&1 || { echo "cannot check out $REF"; finish 20; }
SHA="$(git -C "$SRC" rev-parse HEAD)"

echo "[2/4] build"
if ! (cd "$SRC" && node build.mjs); then echo "BUILD FAILED"; finish 10; fi
echo "$SHA" > "$SRC/dist/VERSION"

echo "[3/4] (re)start the test environment on port $DRILL_ENV_PORT"
if [ -f "$DRILL_DEPLOY_DIR/env.pid" ]; then kill "$(cat "$DRILL_DEPLOY_DIR/env.pid")" 2>/dev/null || true; rm -f "$DRILL_DEPLOY_DIR/env.pid"; sleep 0.3; fi
(
  cd "$SRC/dist" || exit 1
  PORT="$DRILL_ENV_PORT" nohup node server.js < /dev/null >> "$DRILL_DEPLOY_DIR/env.log" 2>&1 &
  echo $! > "$DRILL_DEPLOY_DIR/env.pid"
)

echo "[4/4] wait for health"
for _ in $(seq 1 50); do
  if curl -fsS "http://127.0.0.1:$DRILL_ENV_PORT/healthz" >/dev/null 2>&1; then
    # make sure it is OUR server (a stranger on the port would not know the version)
    if [ "$(curl -fsS "http://127.0.0.1:$DRILL_ENV_PORT/version" 2>/dev/null | tr -d ' ')" = "{\"sha\":\"$SHA\"}" ]; then
      echo "DEPLOYED sha=$SHA url=http://127.0.0.1:$DRILL_ENV_PORT"
      finish 0
    fi
  fi
  sleep 0.2
done
echo "the environment did not come up on port $DRILL_ENV_PORT with version $SHA (port busy?)"
tail -5 "$DRILL_DEPLOY_DIR/env.log" 2>/dev/null
finish 20
