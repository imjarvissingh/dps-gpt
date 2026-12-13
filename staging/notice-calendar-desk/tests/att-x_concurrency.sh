#!/bin/bash
# Parallel schedule publishing through real sessions (F6-C, migration 008). Disposable database only; needs a fresh reset.
set -uo pipefail
uid() { printf 'a0000000-0000-4000-8000-%012d' "$1"; }
sec() { printf '%02d%038d' "$1" 0 | tr 0 k; }
psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as() { local n=$1; shift; printf '%s\n' "begin; set local role authenticated;" "select set_config('request.jwt.claim.sub','$(uid "$n")',true) is null;" "$1" "commit;" | psql_q | sed '1d'; }
fail() { echo "FAIL: $*"; exit 1; }
as 13 "select public.dps_ops_session('open','$(sec 13)') ->> 'userId';" | grep -q "$(uid 13)" || fail "session 13"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
C1=c0000000-0000-4000-8000-000000000001; D12=d0000000-0000-4000-8000-000000000012
DEF=$(psql_q -c "select id from dps_att.schedule_definitions where kind='department' and department_id='$D12' and campus_id='$C1'")
VER=$(psql_q -c "select version from dps_att.schedule_definitions where id='$DEF'")
BEFORE=$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")

# 1. four schedule administrators publish a change against the same version at once (temporary: two versions each)
for i in 1 2 3 4; do
  as 13 "select public.dps_attm_write('$(sec 13)','publish_schedule_change',jsonb_build_object('campusId','$C1','departmentId','$D12','expectedVersion',$VER,'version',jsonb_build_object('effectiveFrom','2027-0$((i+1))-01','effectiveTo','2027-0$((i+1))-05','weekdays','[1,2,3,4,5,6]'::jsonb,'dayKind','work','shifts','[{\"start\":\"08:00\",\"end\":\"15:00\"}]'::jsonb)),gen_random_uuid());" > "$tmp/p$i" &
done; wait
wins=$(grep -l '"returnsToPrevious"' "$tmp"/p* | wc -l | tr -d ' '); conf=$(cat "$tmp"/p* | grep -c '"code": "conflict"')
[ "$wins" = 1 ] || fail "exactly one publish should win, got $wins"
[ "$conf" = 3 ] || fail "three publishes should conflict, got $conf"
AFTER=$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")
[ "$AFTER" = "$((BEFORE + 2))" ] || fail "expected the winner's change and return only ($BEFORE -> $AFTER)"
[ "$(psql_q -c "select count(*) - count(distinct effective_from) from dps_att.schedule_versions where definition_id='$DEF'")" = 0 ] || fail "two versions share a start date"
[ "$(psql_q -c "select count(*) from (select version_no, effective_from, lag(effective_from) over (order by version_no) p from dps_att.schedule_versions where definition_id='$DEF') x where p >= effective_from")" = 0 ] || fail "history does not move forward"
echo "PASS 4 parallel temporary publishes -> 1 change + 1 return, 3 conflicts, start dates unique and increasing"

# 2. the same publish replayed with one request id: one effect
RID=$(psql_q -c "select gen_random_uuid()")
VER2=$(psql_q -c "select version from dps_att.schedule_definitions where id='$DEF'")
for i in 1 2 3; do
  as 13 "select public.dps_attm_write('$(sec 13)','publish_schedule_change',jsonb_build_object('campusId','$C1','departmentId','$D12','expectedVersion',$VER2,'version',jsonb_build_object('effectiveFrom','2027-08-01','weekdays','[1,2,3,4,5,6]'::jsonb,'dayKind','work','shifts','[{\"start\":\"08:15\",\"end\":\"15:00\"}]'::jsonb)),'$RID');" > "$tmp/q$i" &
done; wait
N=$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF' and effective_from='2027-08-01'")
[ "$N" = 1 ] || fail "expected one version for the replayed publish, got $N"
echo "PASS 3 parallel publishes with the same request id -> 1 version"

# 3. two DIFFERENT administrators publish later-starting changes against the same version at once: exactly one wins.
#    (A second schedule_admin grant exists only in this disposable database.)
psql_q -c "insert into dps_att.role_grants(uid, role, campus_id, display_name) values ('$(uid 12)', 'schedule_admin', '$C1', 'Second Scheduler (fictional)')" >/dev/null
as 12 "select public.dps_ops_session('open','$(sec 12)') ->> 'userId';" | grep -q "$(uid 12)" || fail "session 12"
VER3=$(psql_q -c "select version from dps_att.schedule_definitions where id='$DEF'")
BEF3=$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")
PAY() { echo "jsonb_build_object('campusId','$C1','departmentId','$D12','expectedVersion',$VER3,'version',jsonb_build_object('effectiveFrom','$1','weekdays','[1,2,3,4,5,6]'::jsonb,'dayKind','work','shifts','[{\"start\":\"$2\",\"end\":\"15:00\"}]'::jsonb))"; }
as 13 "select public.dps_attm_write('$(sec 13)','publish_schedule_change',$(PAY 2027-10-01 08:20),gen_random_uuid());" > "$tmp/m1" &
as 12 "select public.dps_attm_write('$(sec 12)','publish_schedule_change',$(PAY 2027-11-01 08:25),gen_random_uuid());" > "$tmp/m2" &
wait
W=$(cat "$tmp"/m1 "$tmp"/m2 | grep -c '"schedule"'); K=$(cat "$tmp"/m1 "$tmp"/m2 | grep -c '"code": "conflict"')
[ "$W" = 1 ] && [ "$K" = 1 ] || fail "two administrators: expected 1 win + 1 conflict, got $W wins / $K conflicts"
[ "$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")" = "$((BEF3 + 1))" ] || fail "exactly one version should have been added"
echo "PASS 2 different administrators, different dates, same expected version -> 1 version, 1 conflict"
