#!/usr/bin/env bash
# Build the local drill environment inside ONE directory (default: a fresh temp dir):
#   remote.git/   bare repository playing "Codeup" (branches main, dev-test)
#   seed/         a working clone used to seed the repo and to make "teammate" commits
#   deploy/       where the fake pipeline checks out, builds and runs the test environment
#   work/         scratch clones for the drill dev bot
#   inject/       flag files that make the fake pipeline slow or broken
#   drill.json    paths, ports and names for the drill tools; env.sh = same for shell scripts
# Usage: ./setup.sh [--root DIR] [--env-port N] [--repo NAME] [--test-branch NAME]
# Prints the root on the last line as RELAY_DRILL_ROOT=...   Nothing outside the root is touched.
set -euo pipefail

KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT=""
ENV_PORT=18080
REPO="toy-app"
TEST_BRANCH="dev-test"
ENV_NAME="test"

while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --env-port) ENV_PORT="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --test-branch) TEST_BRANCH="$2"; shift 2 ;;
    --env-name) ENV_NAME="$2"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$ROOT" ]; then
  ROOT="$(mktemp -d "${TMPDIR:-/tmp}/relay-drill.XXXXXX")"
  ROOT="$(cd "$ROOT" && pwd)"
else
  mkdir -p "$ROOT"
  ROOT="$(cd "$ROOT" && pwd)"
  if [ -n "$(ls -A "$ROOT")" ]; then echo "refusing: $ROOT is not empty" >&2; exit 2; fi
fi
case "$ENV_PORT" in ''|*[!0-9]*) echo "bad --env-port" >&2; exit 2 ;; esac

export GIT_AUTHOR_NAME="drill" GIT_AUTHOR_EMAIL="drill@example.com" GIT_COMMITTER_NAME="drill" GIT_COMMITTER_EMAIL="drill@example.com"

mkdir -p "$ROOT/deploy" "$ROOT/work" "$ROOT/inject"
touch "$ROOT/.relay-drill"
git init -q --bare -b main "$ROOT/remote.git"
git clone -q "$ROOT/remote.git" "$ROOT/seed" 2>/dev/null
git -C "$ROOT/seed" checkout -q -b main
# copy the toy project (without build output)
(cd "$KIT/toy-app" && tar --exclude node_modules --exclude dist --exclude VERSION -cf - .) | (cd "$ROOT/seed" && tar -xf -)
git -C "$ROOT/seed" add -A
git -C "$ROOT/seed" commit -q -m "Initial toy-app (with two planted bugs)"
git -C "$ROOT/seed" push -q origin main
git -C "$ROOT/seed" push -q origin "main:refs/heads/$TEST_BRANCH"

cat > "$ROOT/drill.json" <<JSON
{
  "root": "$ROOT",
  "remote": "$ROOT/remote.git",
  "repo": "$REPO",
  "mainBranch": "main",
  "testBranch": "$TEST_BRANCH",
  "envName": "$ENV_NAME",
  "envPort": $ENV_PORT,
  "envUrl": "http://127.0.0.1:$ENV_PORT",
  "seedDir": "$ROOT/seed",
  "deployDir": "$ROOT/deploy",
  "workDir": "$ROOT/work",
  "injectDir": "$ROOT/inject",
  "pipeline": "$KIT/pipeline.sh",
  "specsDir": "relay-tests"
}
JSON
cat > "$ROOT/env.sh" <<SH
DRILL_ROOT="$ROOT"
DRILL_REMOTE="$ROOT/remote.git"
DRILL_TEST_BRANCH="$TEST_BRANCH"
DRILL_ENV_PORT=$ENV_PORT
DRILL_DEPLOY_DIR="$ROOT/deploy"
DRILL_INJECT_DIR="$ROOT/inject"
SH

echo "Drill environment ready."
echo "  fake Codeup : $ROOT/remote.git (main, $TEST_BRANCH)   repo name: $REPO"
echo "  test env    : http://127.0.0.1:$ENV_PORT (started by $KIT/pipeline.sh)"
echo "  tear down   : $KIT/teardown.sh --root $ROOT"
echo "RELAY_DRILL_ROOT=$ROOT"
