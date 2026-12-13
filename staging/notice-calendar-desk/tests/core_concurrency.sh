#!/bin/bash
# Parallel configuration writes through real sessions (F6-B1). Disposable database only; needs a fresh reset.
set -uo pipefail
uid() { printf 'a0000000-0000-4000-8000-%012d' "$1"; }
sec() { printf '%02d%038d' "$1" 0 | tr 0 k; }
psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as() { local n=$1; shift; printf '%s\n' "begin; set local role authenticated;" "select set_config('request.jwt.claim.sub','$(uid "$n")',true) is null;" "$1" "commit;" | psql_q | sed '1d'; }
fail() { echo "FAIL: $*"; exit 1; }
for n in 12 13 23; do as "$n" "select public.dps_ops_session('open','$(sec "$n")') ->> 'userId';" | grep -q "$(uid "$n")" || fail "session $n"; done
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
C1=c0000000-0000-4000-8000-000000000001

# 1. four administrators restore the same schedule version at once: one new version, three conflicts, history intact
DEF=b0000000-0000-4000-8000-000000000001; SRC=f0000000-0000-4000-8000-000000000001
for i in 1 2 3 4; do
  as 13 "select public.dps_core_write('$(sec 13)','restore_version',jsonb_build_object('kind','schedule','sourceVersionId','$SRC','effectiveFrom','2027-0$((i+1))-01','expectedVersion',1),gen_random_uuid());" > "$tmp/r$i" &
done; wait
[ "$(cat "$tmp"/r* | grep -c '"versionNo": 2')" = 1 ] || fail "exactly one restore should win"
[ "$(cat "$tmp"/r* | grep -c '"code": "conflict"')" = 3 ] || fail "three restores should conflict"
[ "$(psql_q -c "select count(*) from dps_att.schedule_versions where definition_id='$DEF'")" = 2 ] || fail "schedule history rows"
echo "PASS 4 parallel restores -> 1 new version, 3 conflicts, history intact"

# 2. the same policy restore from two HR sessions: one wins
for i in 1 2; do
  as 12 "select public.dps_core_write('$(sec 12)','restore_version',jsonb_build_object('kind','policy','sourceVersionId','90000000-0000-4000-8000-000000000001','effectiveFrom','2027-0$((i+1))-01','expectedVersionNo',1),gen_random_uuid());" > "$tmp/p$i" &
done; wait
[ "$(cat "$tmp"/p* | grep -c '"versionNo": 2')" = 1 ] && [ "$(psql_q -c "select count(*) from dps_att.policy_versions where campus_id='$C1'")" = 2 ] || fail "policy restore race"
echo "PASS 2 parallel policy restores -> 1 new version"

# 3. three parallel reassignments of one employee: exactly one open assignment afterwards, no overlap
E=e0000000-0000-4000-8000-000000000001
for i in 1 2 3; do
  as 23 "select public.dps_core_write('$(sec 23)','assign_employee',jsonb_build_object('employeeId','$E','campusId','$C1','departmentId','d0000000-0000-4000-8000-000000000012','effectiveFrom','2027-0$((i+3))-01'),gen_random_uuid());" > "$tmp/a$i" &
done; wait
open=$(psql_q -c "select count(*) from dps_att.employee_assignments where employee_id='$E' and effective_to is null")
[ "$open" = 1 ] || fail "expected one open assignment, got $open"
[ "$(psql_q -c "select count(*) from dps_att.employee_assignments a join dps_att.employee_assignments b on a.employee_id=b.employee_id and a.id<b.id and daterange(a.effective_from, coalesce(a.effective_to + 1, 'infinity')) && daterange(b.effective_from, coalesce(b.effective_to + 1, 'infinity')) where a.employee_id='$E'")" = 0 ] || fail "overlapping assignments"
echo "PASS 3 parallel reassignments -> 1 open assignment, no overlap"

# 4. two identical grants at once: one grant row (idempotent)
for i in 1 2; do
  as 23 "select public.dps_core_write('$(sec 23)','grant_role',jsonb_build_object('campusId','$C1','role','schedule_admin','uid','$(uid 90)','displayName','Sample Scheduler (fictional)'),gen_random_uuid());" > "$tmp/g$i" &
done; wait
[ "$(psql_q -c "select count(*) from dps_att.role_grants where uid='$(uid 90)' and role='schedule_admin'")" = 1 ] || fail "duplicate grant rows"
echo "PASS 2 parallel identical grants -> 1 grant row"
