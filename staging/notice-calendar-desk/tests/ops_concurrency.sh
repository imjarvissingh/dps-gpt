#!/bin/bash
# Parallel approvals across real sessions. Disposable database only (commits synthetic rows);
# needs migrations + scripts/seed_synthetic.sql, and a fresh database.
set -uo pipefail
STAFF=a0000000-0000-4000-8000-000000000001
DEPT=d0000000-0000-4000-8000-000000000001
SECRET=$(printf 'c%.0s' {1..40})
psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
as_staff() { printf '%s\n' "begin; set local role authenticated;" \
  "select set_config('request.jwt.claim.sub','$STAFF',true) is null;" "$1" "commit;" | psql_q | sed '1d'; }
fail() { echo "FAIL: $*"; exit 1; }

as_staff "select public.dps_ops_session('open','$SECRET') ->> 'userId';" | grep -q $STAFF || fail "session"
C=$(as_staff "select public.dps_ops_prepare('$SECRET','submit_daily_report','{\"departmentId\":\"$DEPT\",\"completed\":[\"Synthetic work\"],\"pending\":[],\"followUps\":[{\"title\":\"Synthetic follow-up\"}]}') #>> '{confirmation,confirmationId}';")
[ -n "$C" ] || fail "prepare"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
for i in {1..8}; do as_staff "select public.dps_ops_confirm('$SECRET','$C') -> 'result';" > "$tmp/$i" & done
wait
[ "$(cat "$tmp"/* | grep -c reportId)" = 8 ] || fail "every caller should get the result"
[ "$(cat "$tmp"/* | grep -c replayed)" = 7 ] || fail "expected 7 replays"
[ "$(cat "$tmp"/* | grep -o '"reportId": "[^"]*"' | sort -u | wc -l | tr -d ' ')" = 1 ] || fail "ids differ"
[ "$(psql_q -c 'select count(*) from dps_ops.daily_reports')/$(psql_q -c 'select count(*) from dps_ops.tasks')" = 1/1 ] || fail "duplicate rows"
[ "$(psql_q -c "select count(*) from dps_ops.events where outcome='executed'")" = 1 ] || fail "audit count"
echo "PASS 8 parallel approvals -> 1 report, 1 task, 1 audit event, 7 replays"

# Two separate confirmations approved at once are two intents: both save.
ids=()
for n in 1 2; do ids+=("$(as_staff "select public.dps_ops_prepare('$SECRET','create_task','{\"departmentId\":\"$DEPT\",\"title\":\"Parallel $n\"}','0e000000-0000-4000-8000-00000000000$n') #>> '{confirmation,confirmationId}';")"); done
for n in 0 1; do as_staff "select public.dps_ops_confirm('$SECRET','${ids[$n]}') -> 'result';" >/dev/null & done
wait
[ "$(psql_q -c 'select count(*) from dps_ops.tasks')" = 3 ] || fail "distinct task intents should both save"
echo "PASS distinct confirmations stay independent"

# Two report drafts for the same day, both forced pending (prepare normally supersedes the older one),
# approved at once: the unique constraint must leave exactly one report.
psql_q -c 'delete from dps_ops.tasks' -c 'delete from dps_ops.daily_reports'
draft() { as_staff "select public.dps_ops_prepare('$SECRET','submit_daily_report','{\"departmentId\":\"$DEPT\",\"completed\":[\"Draft $1\"],\"pending\":[]}') #>> '{confirmation,confirmationId}';"; }
A=$(draft A); B=$(draft B)
psql_q -c "update dps_ops.confirmations set state='pending' where id in ('$A','$B')"
as_staff "select public.dps_ops_confirm('$SECRET','$A');" > "$tmp/A" &
as_staff "select public.dps_ops_confirm('$SECRET','$B');" > "$tmp/B" &
wait
[ "$(psql_q -c 'select count(*) from dps_ops.daily_reports')" = 1 ] || fail "expected one report for the day"
[ "$(cat "$tmp/A" "$tmp/B" | grep -c '"code": "conflict"')" = 1 ] || fail "the other draft should conflict"
echo "PASS two same-day drafts approved together -> 1 report, 1 conflict"
