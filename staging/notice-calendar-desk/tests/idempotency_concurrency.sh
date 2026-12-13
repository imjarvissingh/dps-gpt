#!/bin/bash
# Cross-session idempotency checks. Run ONLY against a disposable database with migrations 001-003
# applied (it commits synthetic rows). Connection comes from libpq env: PGHOST, PGPORT, PGUSER, PGDATABASE.
set -uo pipefail
EDITOR=05000000-0000-4000-8000-000000000001
psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as_editor() { # $1 = SQL run as the editor inside one transaction
  printf '%s\n' "begin; set local role authenticated;" \
    "select set_config('request.jwt.claim.sub','$EDITOR',true) is null;" "$1" | psql_q | sed '1d'
}
call() { # $1 = request key, $2 = title
  echo "select public.dps_notice_write(jsonb_build_object('action','draft','title','$2','body','Synthetic','category','general','audience','public','start','2070-04-01','end','2070-04-02','requestKey','$1')); commit;"
}
count_for() { psql_q -c "select count(*) from dps_notice.create_requests c join dps_notice.entries e on e.id=c.notice_id where c.request_key='$1'"; }
fail() { echo "FAIL: $*"; exit 1; }

psql_q -c "insert into dps_notice.members values ('$EDITOR','editor') on conflict do nothing"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

# 1. Second request blocks on the in-flight first one, then replays its committed result.
K=0b000000-0000-4000-8000-000000000001
as_editor "select public.dps_notice_write(jsonb_build_object('action','draft','title','Race A','body','Synthetic','category','general','audience','public','start','2070-04-01','end','2070-04-02','requestKey','$K'))->>'id'; select pg_sleep(2); commit;" > "$tmp/a" &
sleep 0.5
start=$(date +%s)
as_editor "$(call $K 'Race A')" > "$tmp/b"; waited=$(( $(date +%s) - start ))
wait
grep -q '"replayed": true' "$tmp/b" || fail "blocked request did not replay: $(cat "$tmp/b")"
grep -q "$(head -1 "$tmp/a")" "$tmp/b" || fail "replay id differs from original"
[ "$waited" -ge 1 ] || fail "second request did not wait for the first (waited ${waited}s)"
[ "$(count_for $K)" = 1 ] || fail "expected one notice for key 1"
echo "PASS blocked identical-key request replays committed result (waited ${waited}s)"

# 2. Eight simultaneous identical requests: exactly one creation, seven replays, one id.
K=0b000000-0000-4000-8000-000000000002
for i in 1 2 3 4 5 6 7 8; do as_editor "$(call $K 'Race B')" > "$tmp/r$i" & done; wait
[ "$(count_for $K)" = 1 ] || fail "parallel requests created $(count_for $K) notices"
[ "$(grep -l '"replayed": true' "$tmp"/r? | wc -l | tr -d ' ')" = 7 ] || fail "expected 7 replays"
[ "$(grep -ho '"id": "[^"]*"' "$tmp"/r? | sort -u | wc -l | tr -d ' ')" = 1 ] || fail "parallel results disagree on id"
echo "PASS 8 parallel identical-key requests -> 1 notice, 7 replays"

# 3. First holder rolls back: the waiting request creates the notice itself (no phantom replay).
K=0b000000-0000-4000-8000-000000000003
as_editor "$(call $K 'Race C' | sed 's/commit;$//') select pg_sleep(2); rollback;" > /dev/null &
sleep 0.5
as_editor "$(call $K 'Race C')" > "$tmp/c"; wait
grep -q replayed "$tmp/c" && fail "request after rolled-back holder replayed a phantom: $(cat "$tmp/c")"
[ "$(count_for $K)" = 1 ] || fail "expected exactly one notice after rollback race"
echo "PASS rollback of first holder -> waiting request creates exactly one notice"

# 4. Concurrent same key, different payload: the loser gets unique_violation (23505), no second notice.
K=0b000000-0000-4000-8000-000000000004
as_editor "$(call $K 'Race D' | sed 's/commit;$//') select pg_sleep(2); commit;" > /dev/null &
sleep 0.5
as_editor "$(call $K 'Race D changed')" > "$tmp/d" 2>&1; wait
grep -q 'Request key already used for a different notice' "$tmp/d" || fail "mismatch was not rejected: $(cat "$tmp/d")"
[ "$(count_for $K)" = 1 ] || fail "mismatch race created a second notice"
echo "PASS concurrent payload mismatch -> conflict, one notice"

events=$(psql_q -c "select count(*) from dps_notice.events where actor='$EDITOR'")
[ "$events" = 4 ] || fail "expected 4 audit events (one per created notice), got $events"
echo "PASS audit events written exactly once per creation ($events)"
