#!/bin/bash
# Parallel attendance writes through real sessions. Disposable database only (commits synthetic rows);
# needs migrations + both seeds and a fresh database (scripts/testdb.sh reset).
set -uo pipefail
uid() { printf 'a0000000-0000-4000-8000-%012d' "$1"; }
sec() { printf '%02d%038d' "$1" 0 | tr 0 k; }
psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as() { local n=$1; shift; printf '%s\n' "begin; set local role authenticated;" "select set_config('request.jwt.claim.sub','$(uid "$n")',true) is null;" "$1" "commit;" | psql_q | sed '1d'; }
fail() { echo "FAIL: $*"; exit 1; }
for n in 7 11 12 13; do as "$n" "select public.dps_ops_session('open','$(sec "$n")') ->> 'userId';" | grep -q "$(uid "$n")" || fail "session $n"; done
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
V='{"effectiveFrom":"2027-02-01","dayKind":"work","weekdays":[1,2,3,4,5],"shifts":[{"start":"09:00","end":"17:00"}]}'
CAMPUS=c0000000-0000-4000-8000-000000000001

# 1. two administrators edit the same schedule from the same version: one wins, one conflicts
DEF=b0000000-0000-4000-8000-000000000001
for i in 1 2 3 4; do
  as 13 "select public.dps_att_write('$(sec 13)','save_schedule_version',jsonb_build_object('definitionId','$DEF','expectedVersion',1,'version','$V'::jsonb || '{\"effectiveFrom\":\"2027-0$((i+1))-01\"}'::jsonb),gen_random_uuid());" > "$tmp/s$i" &
done; wait
[ "$(cat "$tmp"/s* | grep -c '"versionNo": 2')" = 1 ] || fail "exactly one editor should win"
[ "$(cat "$tmp"/s* | grep -c '"code": "conflict"')" = 3 ] || fail "three editors should conflict"
[ "$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")" = 2 ] || fail "history rows"
echo "PASS 4 parallel schedule edits -> 1 new version, 3 conflicts, history intact"

# 2. a connectivity retry storm: the same punch id eight times is one event
RID=77000000-0000-4000-8000-0000000000aa
for i in {1..8}; do as 7 "select public.dps_att_write('$(sec 7)','punch','{\"type\":\"clock_in\"}',$(printf "'%s'" $RID)::uuid);" > "$tmp/p$i" & done; wait
[ "$(psql_q -c "select count(*) from dps_att.attendance_events where client_request_id='$RID'")" = 1 ] || fail "duplicate events"
[ "$(cat "$tmp"/p* | grep -c '"replayed": true')" = 7 ] || fail "expected 7 replays"
echo "PASS 8 parallel identical punches -> 1 event, 7 replays"

# 3. two reviewers approve the same request at once: one decision row
as 7 "select public.dps_att_write('$(sec 7)','create_request','{\"kind\":\"leave\",\"fromDate\":\"2027-03-01\",\"leaveType\":\"casual\",\"reason\":\"SYNTHETIC\"}',gen_random_uuid()) #>> '{request,id}';" > "$tmp/req"
REQ=$(cat "$tmp/req"); [ -n "$REQ" ] || fail "request"
as 11 "select public.dps_att_write('$(sec 11)','decide_request',jsonb_build_object('requestId','$REQ','decision','approve','expectedVersion',1),gen_random_uuid());" > "$tmp/d1" &
as 12 "select public.dps_att_write('$(sec 12)','decide_request',jsonb_build_object('requestId','$REQ','decision','approve','expectedVersion',1),gen_random_uuid());" > "$tmp/d2" &
wait
[ "$(cat "$tmp"/d1 "$tmp"/d2 | grep -c '"state": "approved"')" = 1 ] || fail "exactly one approval should succeed"
[ "$(psql_q -c "select count(*) from dps_att.approval_decisions where request_id='$REQ'")" = 1 ] || fail "decision rows"
echo "PASS 2 parallel approvals -> 1 decision, 1 conflict"

# 4. the month is finalized twice at once: one period row
for i in 1 2; do as 12 "select public.dps_att_write('$(sec 12)','finalize_month','{\"campusId\":\"$CAMPUS\",\"month\":\"2026-11-01\",\"acknowledgeUnresolved\":true}',null);" > "$tmp/f$i" & done; wait
[ "$(psql_q -c "select count(*) from dps_att.monthly_periods where month='2026-11-01'")" = 1 ] || fail "period rows"
[ "$(cat "$tmp"/f1 "$tmp"/f2 | grep -c '"finalized": true')" = 1 ] || fail "one finalization"
echo "PASS 2 parallel finalizations -> 1 period"

# 5. a writer that has checked the month holds it open: finalization must wait for that writer, never slip between check and write
( printf '%s\n' "begin;" "select dps_att.month_locked('$CAMPUS','2026-10-05');" "select pg_sleep(3);" "commit;" | psql_q >/dev/null ) &
sleep 1
t0=$(date +%s)
as 12 "select public.dps_att_write('$(sec 12)','finalize_month','{\"campusId\":\"$CAMPUS\",\"month\":\"2026-10-01\",\"acknowledgeUnresolved\":true}',null);" > "$tmp/lock"
t1=$(date +%s); wait
[ $((t1 - t0)) -ge 1 ] || fail "finalization did not wait for the in-flight writer"
grep -q '"finalized": true' "$tmp/lock" || fail "finalization result"
echo "PASS finalization waits for an in-flight writer ($((t1 - t0))s)"
