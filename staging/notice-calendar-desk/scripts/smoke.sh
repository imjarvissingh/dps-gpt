#!/bin/bash
# Real-HTTP smoke test of the slice on loopback, against a freshly reset test database.
#   scripts/testdb.sh reset && scripts/smoke.sh dev|start [port]
# "start" serves the production build (run npm run build first) and must refuse the test adapter.
set -uo pipefail
cd "$(dirname "$0")/.."
MODE=${1:-dev}; PORT=${2:-55481}; B=http://localhost:$PORT
export DPS_OPS_TEST_ADAPTER=1 DPS_OPS_TEST_DATABASE=${DPS_OPS_TEST_DATABASE:-dps_f2a_qa} NEXT_TELEMETRY_DISABLED=1
export DPS_OPS_TEST_PASSWORD=$(openssl rand -hex 16)
tmp=$(mktemp -d)
node node_modules/next/dist/bin/next "$MODE" -H 127.0.0.1 -p "$PORT" > "$tmp/server.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null; wait $server 2>/dev/null; rm -rf "$tmp"' EXIT
curl -s --retry 60 --retry-delay 1 --retry-connrefused -o /dev/null "$B/"
post() { curl -s --max-time 60 -c "$tmp/$1" -b "$tmp/$1" -H "Origin: $B" -H 'Content-Type: application/json' -d "$3" "$B$2"; }
login() { local body="{\"action\":\"login\",\"email\":\"$2@example.test\",\"password\":\"$DPS_OPS_TEST_PASSWORD\"}"; post "$1" /api/ops/session "$body"; }
chat() { local body="{\"message\":\"$2\",\"clientRequestId\":\"$(uuidgen)\"}"; post "$1" /api/ops/chat "$body"; }
field() { node -e 'const d=JSON.parse(require("fs").readFileSync(0));console.log(process.argv[1].split(".").reduce((o,k)=>o?.[k],d) ?? "")' "$1"; }

R=$(login staff maintenance); echo "login:   ${R:0:110}"
D=$(chat staff 'Fixed the pump. Tank cleaning pending.'); echo "chat:    status=$(echo "$D" | field status)"
body="{\"confirmationId\":\"$(echo "$D" | field confirmation.confirmationId)\",\"decision\":\"approve\"}"
R=$(post staff /api/ops/confirm "$body"); echo "confirm: ${R:0:110}"
R=$(post staff /api/ops/confirm "$body"); echo "replay:  replayed=$(echo "$R" | field result.replayed)"
login lead principal >/dev/null
echo "summary: $(chat lead 'Prepare the operations summary' | field assistantMessage)"
echo "logout:  $(post staff /api/ops/session '{"action":"logout"}')"
echo "after:   $(curl -s -b "$tmp/staff" "$B/api/ops/confirm")"
echo "desk:    / $(curl -s -o /dev/null -w '%{http_code}' "$B/"), GET /api/desk $(curl -s -o /dev/null -w '%{http_code}' "$B/api/desk") (503 expected without Supabase)"
curl -sI "$B/" | grep -i content-security
