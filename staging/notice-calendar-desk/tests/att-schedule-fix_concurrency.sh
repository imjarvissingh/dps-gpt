#!/bin/bash
# Direct database regression for migration 010; run on a fresh synthetic reset.
set -euo pipefail
uid() { printf 'a0000000-0000-4000-8000-%012d' "$1"; }
sec() { printf '%02d%038d' "$1" 0 | tr 0 k; }
q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as() {
  local n=$1; shift
  printf '%s\n' 'begin; set local role authenticated;' "select set_config('request.jwt.claim.sub','$(uid "$n")',true);" "$1" 'commit;' | q | sed '1d'
}
fail() { echo "FAIL: $*" >&2; exit 1; }
camp=c0000000-0000-4000-8000-000000000001
dept=d0000000-0000-4000-8000-000000000012
def=b0000000-0000-4000-8000-000000000003
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
q -c "insert into dps_att.role_grants(uid,role,campus_id,display_name) values ('$(uid 12)','schedule_admin','$camp','Second Scheduler (fictional)')" >/dev/null
for n in 7 12 13; do as "$n" "select public.dps_ops_session('open','$(sec "$n")');" >/dev/null; done
version() { q -c "select version from dps_att.schedule_definitions where id='$def'"; }
count() { q -c "select count(*) from dps_att.schedule_versions where definition_id='$def'"; }
payload() { printf "jsonb_build_object('effectiveFrom','%s','dayKind','work','weekdays','[1,2,3,4,5]'::jsonb,'shifts','[{\"start\":\"%s\",\"end\":\"16:00\"}]'::jsonb)" "$1" "$2"; }
direct() { as "$1" "select public.dps_att_write('$(sec "$1")','save_schedule_version',jsonb_build_object('definitionId','$def','expectedVersion',$2,'version',$(payload "$3" "$4")),gen_random_uuid());"; }
publish() { as "$1" "select public.dps_attm_write('$(sec "$1")','publish_schedule_change',jsonb_build_object('campusId','$camp','departmentId','$dept','expectedVersion',$2,'version',$(payload "$3" "$4")),gen_random_uuid());"; }
check_pair() {
  local before=$1
  [ "$(grep -l '"schedule"' "$tmp"/a "$tmp"/b | wc -l | tr -d ' ')" = 1 ] || fail 'expected exactly one successful publication'
  [ "$(grep -l '"code": "conflict"' "$tmp"/a "$tmp"/b | wc -l | tr -d ' ')" = 1 ] || fail 'expected one stale-version conflict'
  [ "$(count)" = "$((before + 1))" ] || fail 'failed publication left a partial version'
}

before=$(count); ver=$(version)
direct 13 "$ver" 2027-02-01 08:00 >"$tmp/a" & a=$!
direct 12 "$ver" 2027-03-01 08:10 >"$tmp/b" & b=$!
wait "$a"; wait "$b"; check_pair "$before"
echo 'PASS two direct administrators: one version, one conflict'

before=$(count); ver=$(version)
direct 13 "$ver" 2027-04-01 08:20 >"$tmp/a" & a=$!
publish 12 "$ver" 2027-05-01 08:30 >"$tmp/b" & b=$!
wait "$a"; wait "$b"; check_pair "$before"
echo 'PASS direct and module publication share one version invariant'

ver=$(version); before=$(count)
direct 13 "$ver" 2027-06-01 08:40 >"$tmp/sequential"
grep -q '"schedule"' "$tmp/sequential" || fail 'valid sequential update failed'
[ "$(count)" = "$((before + 1))" ] || fail 'valid sequential update did not persist'
direct 7 "$(version)" 2027-07-01 08:50 >"$tmp/unauthorized"
grep -q '"code": "forbidden"' "$tmp/unauthorized" || fail 'unauthorized caller allowed'
as 13 "select public.dps_att_write('$(sec 13)','save_schedule_version',jsonb_build_object('definitionId','b0000000-0000-4000-8000-000000000021','expectedVersion',1,'version',$(payload 2027-07-01 08:50)),gen_random_uuid());" >"$tmp/tenant"
grep -q '"code": "forbidden"' "$tmp/tenant" || fail 'cross-tenant update allowed'
direct 13 "$(version)" 2026-09-15 09:00 >"$tmp/finalized"
grep -q '"code": "conflict"' "$tmp/finalized" || fail 'finalized-month edit allowed'
as 13 "select public.dps_att_write('$(sec 13)','save_schedule_version',jsonb_build_object('definitionId','$def','version',$(payload 2027-08-01 09:00)),gen_random_uuid());" >"$tmp/missing-version"
grep -q '"code": "conflict"' "$tmp/missing-version" || fail 'missing expected version allowed'
[ "$(count)" = "$((before + 1))" ] || fail 'denied calls wrote versions'
[ "$(q -c "select count(*) from dps_att.schedule_versions where definition_id='$def' and version_no > (select version from dps_att.schedule_definitions where id='$def')")" = 0 ] || fail 'orphan version'
echo 'PASS sequential, authorization, tenant, finalization and history checks'
