#!/bin/bash
# Real concurrent calls against migration 011; run on a fresh synthetic reset (it commits rows).
# Ordering is forced, not slept for: a blocker session holds one lock, each racer is started only after the
# previous one is seen waiting in pg_stat_activity, then the blocker commits.
set -euo pipefail
export PGOPTIONS='-c statement_timeout=30000'
uid() { printf 'a0000000-0000-4000-8000-%012d' "$1"; }
sec() { printf '%02d-%d%036d' "$1" "$2" 0 | tr 0 k; }
q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
# as <user> <session> <select ...> : one call in its own transaction, as the browser role. Prints the function's JSON.
as() {
  printf '%s\n' 'begin; set local role authenticated;' "select set_config('request.jwt.claim.sub','$(uid "$1")',true) \\g /dev/null" \
    "$3" 'commit;' | PGAPPNAME=racer q
}
fail() { echo "FAIL: $*" >&2; exit 1; }
camp=c0000000-0000-4000-8000-000000000001
dept=d0000000-0000-4000-8000-000000000011
def=b0000000-0000-4000-8000-000000000002
tmp=$(mktemp -d)
cleanup() { exec 3>&- 2>/dev/null || true; rm -rf "$tmp"; }
trap cleanup EXIT

prepare() { as "$1" "$2" "select public.dps_conv_prepare('$(sec "$1" "$2")', jsonb_build_object('campusId','$camp','departmentId','$dept','start','$4','end','15:00','effectiveFrom','$3'), '$5');"; }
confirm() { as "$1" "$2" "select public.dps_conv_confirm('$(sec "$1" "$2")', '$3', '${4:-approve}');"; }
direct() { as "$1" "$2" "select public.dps_att_write('$(sec "$1" "$2")','save_schedule_version',jsonb_build_object('definitionId','$def','expectedVersion',$3,
  'version',jsonb_build_object('effectiveFrom','$4','dayKind','work','weekdays','[1,2,3,4,5,6]'::jsonb,'shifts','[{\"start\":\"07:00\",\"end\":\"14:00\"}]'::jsonb)),gen_random_uuid());"; }
get() { python3 -I -c 'import json,sys
v=json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."):
    v=v.get(k) if isinstance(v,dict) else None
print("" if v is None else (str(v).lower() if isinstance(v,bool) else v))' "$1" "$2"; }
pid_of() { get "$1" confirmation.confirmationId; }
code() { get "$1" error.code; }
state() { q -c "select state from dps_conv.proposals where id='$1'"; }
versions() { q -c "select count(*) from dps_att.schedule_versions where definition_id='$def'"; }
lockno() { q -c "select version from dps_att.schedule_definitions where id='$def'"; }
rows() { q -c "select count(*) from dps_conv.proposals where request_id='$1'"; }
new_id() { q -c 'select gen_random_uuid()'; }
# Each publication needs a later start date and different hours than the one before.
k=0
next() { k=$((k + 1)); day=$(q -c "select ((d + ((8 - extract(isodow from d)::int) % 7))::date + 7 * $k) from (select dps_ops.today() + 14 as d) x"); start=$(printf '08:%02d' "$k"); }
propose() { next; prepare 13 1 "$day" "$start" "$(new_id)" >"$tmp/p"; [ -z "$(code "$tmp/p")" ] || fail "prepare: $(cat "$tmp/p")"; prop=$(pid_of "$tmp/p"); }

hold() { # hold "<sql that takes a lock>"
  rm -f "$tmp/ctl"; mkfifo "$tmp/ctl"
  PGAPPNAME=blocker q <"$tmp/ctl" >/dev/null & blocker=$!
  exec 3>"$tmp/ctl"
  printf 'begin;\n%s\nselect pg_advisory_lock(424242);\n' "$1" >&3
  until_is "select count(*) from pg_locks where locktype='advisory' and objid=424242 and granted" 1 'blocker ready'
}
release() { printf 'commit;\n' >&3; exec 3>&-; wait "$blocker"; }
until_is() { local i; for i in $(seq 1 100); do [ "$(q -c "$1")" = "$2" ] && return 0; sleep 0.1; done; fail "timed out: $3"; }
waiting() { until_is "select count(*) from pg_stat_activity where application_name='racer' and wait_event_type='Lock'" "$1" "$1 racer(s) waiting"; }
campus_lock="select pg_advisory_xact_lock(hashtext('att:sched:$camp'));"
actor_lock="select pg_advisory_xact_lock(hashtext('conv:prepare:$(uid 13)'));"

q -c "insert into dps_att.role_grants(uid,role,campus_id,display_name) values ('$(uid 15)','schedule_admin','$camp','Second Scheduler (fictional)')" >/dev/null
for who in '13 1' '13 2' '15 1'; do set -- $who; as "$1" "$2" "select public.dps_ops_session('open','$(sec "$1" "$2")');" >/dev/null; done

# 1. duplicate simultaneous confirmation
propose; v=$(versions)
hold "$campus_lock"
confirm 13 1 "$prop" >"$tmp/a" & a=$!; waiting 1
confirm 13 1 "$prop" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(get "$tmp/a" confirmation.state)" = executed ] && [ "$(get "$tmp/b" confirmation.state)" = executed ] || fail "1: $(cat "$tmp/a" "$tmp/b")"
[ -z "$(get "$tmp/a" result.replayed)" ] && [ "$(get "$tmp/b" result.replayed)" = true ] || fail '1: exactly one call is a replay'
[ "$(get "$tmp/a" result.schedule.versionId)" = "$(get "$tmp/b" result.schedule.versionId)" ] || fail '1: different results'
[ "$(versions)" = "$((v + 1))" ] || fail '1: published more than once'
echo 'PASS 1 parallel confirm: one publication, one replay'

# 2. same request id, same arguments; same sign-in and two sign-ins
next; rq=$(new_id)
hold "$actor_lock"
prepare 13 1 "$day" "$start" "$rq" >"$tmp/a" & a=$!; waiting 1
prepare 13 1 "$day" "$start" "$rq" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ -n "$(pid_of "$tmp/a")" ] && [ "$(pid_of "$tmp/a")" = "$(pid_of "$tmp/b")" ] && [ "$(rows "$rq")" = 1 ] || fail "2: $(cat "$tmp/a" "$tmp/b")"
next; rq=$(new_id)
hold "$actor_lock"
prepare 13 1 "$day" "$start" "$rq" >"$tmp/a" & a=$!; waiting 1
prepare 13 2 "$day" "$start" "$rq" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ -n "$(pid_of "$tmp/a")" ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(rows "$rq")" = 1 ] || fail "2b: $(cat "$tmp/a" "$tmp/b")"
echo 'PASS 2 parallel prepare, same request id: one proposal; another sign-in gets a conflict'

# 3. same request id, conflicting arguments
for second in 1 2; do
  next; rq=$(new_id)
  hold "$actor_lock"
  prepare 13 1 "$day" "$start" "$rq" >"$tmp/a" & a=$!; waiting 1
  prepare 13 "$second" "$day" 09:00 "$rq" >"$tmp/b" & b=$!; waiting 2
  release; wait "$a"; wait "$b"
  [ -n "$(pid_of "$tmp/a")" ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(rows "$rq")" = 1 ] || fail "3: $(cat "$tmp/a" "$tmp/b")"
done
echo 'PASS 3 parallel prepare, changed arguments: controlled conflict'

# 4. concurrent proposals for one department: one actor supersedes in order; two actors race at confirm
next
hold "$actor_lock"
prepare 13 1 "$day" "$start" "$(new_id)" >"$tmp/a" & a=$!; waiting 1
prepare 13 2 "$day" 09:00 "$(new_id)" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$(pid_of "$tmp/a")")" = superseded ] && [ "$(state "$(pid_of "$tmp/b")")" = pending ] || fail "4: $(cat "$tmp/a" "$tmp/b")"
[ "$(q -c "select count(*) from dps_conv.proposals where actor='$(uid 13)' and state='pending'")" = 1 ] || fail '4: more than one pending'
next
prepare 13 1 "$day" "$start" "$(new_id)" >"$tmp/a"; prepare 15 1 "$day" 09:00 "$(new_id)" >"$tmp/b"
one=$(pid_of "$tmp/a"); two=$(pid_of "$tmp/b"); v=$(versions)
hold "$campus_lock"
confirm 13 1 "$one" >"$tmp/a" & a=$!; waiting 1
confirm 15 1 "$two" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$one")" = executed ] && [ "$(state "$two")" = conflict ] && [ "$(versions)" = "$((v + 1))" ] || fail "4b: $(cat "$tmp/a" "$tmp/b")"
# 4c. the same property without holding the actor lock: block both writers on the table instead
q -c "update dps_conv.proposals set state='superseded' where state='pending'" >/dev/null
next
hold 'lock table dps_conv.proposals in exclusive mode;'
prepare 13 1 "$day" "$start" "$(new_id)" >"$tmp/a" & a=$!; waiting 1
prepare 13 2 "$day" 09:00 "$(new_id)" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(q -c "select count(*) from dps_conv.proposals where actor='$(uid 13)' and state='pending'")" = 1 ] || fail '4c: two proposals left pending for one scope'
echo 'PASS 4 same department: ordered supersession; two schedulers, one publication and one conflict'

# 5. confirmation after another publication advanced the version
propose; next
direct 13 2 "$(lockno)" "$day" >"$tmp/a"; [ -z "$(code "$tmp/a")" ] || fail "5: $(cat "$tmp/a")"
v=$(versions); confirm 13 1 "$prop" >"$tmp/b"
[ "$(code "$tmp/b")" = conflict ] && [ "$(state "$prop")" = conflict ] && [ "$(versions)" = "$v" ] || fail "5: $(cat "$tmp/b")"
echo 'PASS 5 stale proposal: conflict, nothing added'

# 6. confirm against cancel, both orders
propose; v=$(versions)
hold "$campus_lock"
confirm 13 1 "$prop" >"$tmp/a" & a=$!; waiting 1
confirm 13 1 "$prop" cancel >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$prop")" = executed ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(versions)" = "$((v + 1))" ] || fail "6a: $(cat "$tmp/a" "$tmp/b")"
propose; v=$(versions)
hold "select 1 from dps_conv.proposals where id='$prop' for update;"
confirm 13 1 "$prop" cancel >"$tmp/a" & a=$!; waiting 1
confirm 13 1 "$prop" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$prop")" = cancelled ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(versions)" = "$v" ] || fail "6b: $(cat "$tmp/a" "$tmp/b")"
echo 'PASS 6 confirm against cancel: the first decision wins, both orders'

# 7. confirm against supersession, both orders
propose; old=$prop; v=$(versions)
next
hold "$campus_lock"
confirm 13 1 "$old" >"$tmp/a" & a=$!; waiting 1
prepare 13 2 "$day" "$start" "$(new_id)" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$old")" = executed ] && [ "$(state "$(pid_of "$tmp/b")")" = pending ] && [ "$(versions)" = "$((v + 1))" ] || fail "7a: $(cat "$tmp/a" "$tmp/b")"
[ "$(get "$tmp/b" confirmation.payload.expectedVersion)" = "$(lockno)" ] || fail '7a: the new preview was read before the publication it waited for'
propose; old=$prop; v=$(versions); next
hold "select 1 from dps_conv.proposals where id='$old' for update;"
prepare 13 2 "$day" "$start" "$(new_id)" >"$tmp/a" & a=$!; waiting 1
confirm 13 1 "$old" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$old")" = superseded ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(versions)" = "$v" ] || fail "7b: $(cat "$tmp/a" "$tmp/b")"
echo 'PASS 7 confirm against supersession: executed is never overwritten, superseded never runs'

# 8. the existing form publication against the conversational one, both orders
propose; v=$(versions); ver=$(lockno); next
hold "$campus_lock"
direct 13 2 "$ver" "$day" >"$tmp/a" & a=$!; waiting 1
confirm 13 1 "$prop" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ -z "$(code "$tmp/a")" ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(versions)" = "$((v + 1))" ] || fail "8a: $(cat "$tmp/a" "$tmp/b")"
propose; v=$(versions); ver=$(lockno); next
hold "$campus_lock"
confirm 13 1 "$prop" >"$tmp/a" & a=$!; waiting 1
direct 13 2 "$ver" "$day" >"$tmp/b" & b=$!; waiting 2
release; wait "$a"; wait "$b"
[ "$(state "$prop")" = executed ] && [ "$(code "$tmp/b")" = conflict ] && [ "$(versions)" = "$((v + 1))" ] || fail "8b: $(cat "$tmp/a" "$tmp/b")"
echo 'PASS 8 form and conversation share one version invariant'

# 9. lost response. (a) the client goes away before commit; (b) the answer is lost after commit.
propose; v=$(versions)
hold "$campus_lock"
printf '%s\n' 'begin; set local role authenticated;' "select set_config('request.jwt.claim.sub','$(uid 13)',true) \\g /dev/null" \
  "select public.dps_conv_confirm('$(sec 13 1)', '$prop', 'approve');" 'commit;' >"$tmp/lost.sql"
PGAPPNAME=racer psql -X -q -At -v ON_ERROR_STOP=1 -f "$tmp/lost.sql" >/dev/null 2>&1 & lost=$!; waiting 1
kill -KILL "$lost"; wait "$lost" 2>/dev/null || true
release
until_is "select count(*) from pg_stat_activity where application_name='racer'" 0 'abandoned backend ended'
[ "$(state "$prop")" = pending ] && [ "$(versions)" = "$v" ] || fail '9a: an uncommitted confirmation persisted'
confirm 13 1 "$prop" >/dev/null   # committed, answer thrown away
confirm 13 1 "$prop" >"$tmp/b"
[ "$(get "$tmp/b" result.replayed)" = true ] && [ "$(versions)" = "$((v + 1))" ] || fail "9b: $(cat "$tmp/b")"
echo 'PASS 9 lost response: rolled back before commit; replayed after commit'

# 10. invariants over everything above
[ "$(q -c "select count(*) from dps_conv.proposals where (state='executed') <> (result is not null)")" = 0 ] || fail '10: state and result diverge'
[ "$(q -c "select count(*) from dps_conv.proposals p where state='executed' and not exists (select 1 from dps_att.schedule_versions v where v.id::text = p.result #>> '{schedule,versionId}')")" = 0 ] || fail '10: executed without a version'
[ "$(q -c "select count(*) - count(distinct result #>> '{schedule,versionId}') from dps_conv.proposals where state='executed'")" = 0 ] || fail '10: one version claimed twice'
until_is "select count(*) from pg_stat_activity where application_name in ('racer','blocker')" 0 'no leftover sessions'
[ "$(q -c "select deadlocks from pg_stat_database where datname = current_database()")" = 0 ] || fail '10: deadlock detected'
echo 'PASS 10 stored outcomes match stored versions; no deadlock'

# 11. Cleanup skips an executed row while its confirmation replay is in flight.
q -c "update dps_conv.proposals set decided_at=statement_timestamp()-interval '31 days' where id='$prop'" >/dev/null
v=$(versions)
hold "select 1 from dps_conv.proposals where id='$prop' for update;"
confirm 13 1 "$prop" >"$tmp/retained" & retained=$!; waiting 1
[ "$(q -c "select dps_conv.cleanup_proposals('$(uid 13)',100)")" = 0 ] || fail '11: cleanup removed a locked confirmation row'
release; wait "$retained"
[ "$(get "$tmp/retained" result.replayed)" = true ] && [ "$(state "$prop")" = executed ] || fail '11: replay failed during cleanup'
[ "$(q -c "select dps_conv.cleanup_proposals('$(uid 13)',100)")" -ge 1 ] || fail '11: old executed row not cleaned after replay'
[ "$(versions)" = "$v" ] || fail '11: cleanup changed schedule versions'
echo 'PASS 11 confirmation replay and cleanup preserve the one-version invariant'
