#!/usr/bin/env bash
# Start a throw-away local setup for the relay drill, all inside ONE directory (default: a fresh temp dir):
#   - a mothership listening on 127.0.0.1 only, data in <dir>/ms-data, relay enabled for the repo "toy-app"
#   - the drill root (setup.sh): bare repo "Codeup", fake pipeline, test environment port
#   - service tokens (<dir>/tokens/*.token, mode 0600): drill-dev, drill-review, relay-merge, relay-deploy, relay-test, and an admin token
#   - the relay-bots processes: one merge bot, two deploy bots (the second one proves the environment lock), one test bot
# Usage: ./local-mothership-up.sh [--dir DIR] [--mothership-port N] [--env-port N]
# Browser for the test bot: set CHROME_PATH to a Chrome / Chromium executable if Playwright's own Chromium is not installed.
# Afterwards:  export RELAY_DRILL_ADMIN_TOKEN=$(cat DIR/tokens/admin.token) RELAY_DRILL_DEV_TOKEN=$(cat DIR/tokens/dev.token) RELAY_DRILL_REVIEW_TOKEN=$(cat DIR/tokens/review.token)
#              ./run-scenarios --mothership http://127.0.0.1:PORT --root DIR/drill      Stop everything with ./local-mothership-down.sh --dir DIR
set -euo pipefail
KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOTS="$KIT/../../packages/relay-bots"; MS="$KIT/../../packages/bot-mothership"
D=""; MPORT=18701; EPORT=18080
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) D="$2"; shift 2 ;;
    --mothership-port) MPORT="$2"; shift 2 ;;
    --env-port) EPORT="$2"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -z "$D" ] && D="$(mktemp -d "${TMPDIR:-/tmp}/relay-local.XXXXXX")"
mkdir -p "$D"; D="$(cd "$D" && pwd)"
[ -z "$(ls -A "$D")" ] || { echo "refusing: $D is not empty" >&2; exit 2; }
mkdir -p "$D/ms-data" "$D/tokens" "$D/bots"
ROOT="$(bash "$KIT/setup.sh" --root "$D/drill" --env-port "$EPORT" | sed -n 's/^RELAY_DRILL_ROOT=//p')"

# 9.5 / 9.7: the repo is enabled for relay; the drill's plan carries `repo`, so confirming it opens the first dev handoff (no global autoRoute switch)
cat > "$D/ms-data/config.json" <<JSON
{
  "defaultPerson": "owner",
  "services": { "dev": ["drill-dev"], "review": ["drill-review"] },
  "relay": { "timeoutMinutes": 30, "repos": { "toy-app": { "enabled": true, "testBranch": "dev-test", "env": "test", "gates": { "merge": "human", "deploy": "auto" }, "rounds": { "review": 3, "test": 3 } } } }
}
JSON
export MOTHERSHIP_DATA_DIR="$D/ms-data"
cli() { node "$MS/src/cli.ts" "$@" 2>/dev/null >/dev/null; }
cli admin token create --name drill-admin --token-file "$D/tokens/admin.token"
cli service token create --name drill-dev --types plan,mr --roles dev --token-file "$D/tokens/dev.token"
cli service token create --name drill-review --types review --roles review --token-file "$D/tokens/review.token"
cli service token create --name relay-merge --types merge --roles merge --token-file "$D/tokens/merge.token"
cli service token create --name relay-deploy --types deploy --roles deploy --token-file "$D/tokens/deploy.token"
cli service token create --name relay-test --types test --roles test --token-file "$D/tokens/test.token"
nohup node "$MS/src/cli.ts" serve --host 127.0.0.1 --port "$MPORT" > "$D/ms.log" 2>&1 & echo $! > "$D/ms.pid"
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$MPORT/healthz" >/dev/null 2>&1 && break; sleep 0.3; done
URL="http://127.0.0.1:$MPORT"; echo "$URL" > "$D/ms.url"

BROWSER='{ "headless": true }'
[ -n "${CHROME_PATH:-}" ] && BROWSER="{ \"headless\": true, \"executablePath\": \"$CHROME_PATH\" }"
cfg() { printf '{ "mothership": { "url": "%s" }, "role": "%s", "serviceName": "relay-%s", "pollMs": 1000, "stateDir": "%s/bots/state-shared", %s }\n' "$URL" "$1" "$1" "$D" "$2" > "$D/bots/$1.json"; }
cfg merge "\"merge\": { \"repos\": { \"toy-app\": { \"path\": \"$ROOT/remote.git\", \"testBranch\": \"dev-test\" } } }"
cfg deploy "\"deploy\": { \"repos\": { \"toy-app\": { \"env\": \"test\" } }, \"envs\": { \"test\": { \"command\": [\"bash\", \"$KIT/pipeline.sh\", \"--root\", \"$ROOT\"], \"timeoutMs\": 120000 } } }"
cfg test "\"test\": { \"repos\": { \"toy-app\": { \"env\": \"test\", \"specRoot\": \"$KIT/toy-app\" } }, \"envs\": { \"test\": { \"baseUrl\": \"http://127.0.0.1:$EPORT\", \"versionPath\": \"/version\" } }, \"artifactsDir\": \"$D/bots/shots\", \"browser\": $BROWSER }"
start() { RELAY_BOT_TOKEN="$(cat "$D/tokens/$3.token")" nohup node "$BOTS/bin/relay-bot" run --config "$D/bots/$2.json" > "$D/bots/$1.log" 2>&1 & echo $! > "$D/bots/$1.pid"; }
start merge merge merge; start deploy1 deploy deploy; start deploy2 deploy deploy; start test test test
echo "mothership: $URL (admin page $URL/admin/)   work dir: $D"
echo "RELAY_LOCAL_DIR=$D"
