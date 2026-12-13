-- Conversational proposals (migration 011): privileges, authorization, lifecycle, replay, atomicity, carry-forward.
-- Needs migrations 001-011 and the synthetic seeds on a disposable *_qa database. Run as the cluster superuser with
-- ON_ERROR_STOP=1. The whole file rolls back. Start dates are relative to today so the suite does not expire.
-- Test-only triggers and grants below exist only inside this rolled-back transaction.
begin;

create function pg_temp.act(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'), true), set_config('request.jwt.claims', '', true) $$;
create function pg_temp.sec(n int, s int default 1) returns text language sql as $$ select rpad(lpad(n::text, 2, '0') || '-' || s, 40, 'k') $$;
create function pg_temp.sign_in(n int, s int default 1) returns jsonb language plpgsql as $$
begin perform pg_temp.act(n); return public.dps_ops_session('open', pg_temp.sec(n, s)); end $$;
create function pg_temp.ok(c boolean, label text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAILED: %', label; end if; end $$;
create function pg_temp.is_code(got jsonb, want text, label text) returns void language plpgsql as $$
begin if (got #>> '{error,code}') is distinct from want then raise exception 'FAILED %: expected %, got %', label, coalesce(want, 'success'), got; end if; end $$;
create function pg_temp.raises(stmt text, state text, label text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then
    if sqlstate = state then return; end if;
    raise exception 'FAILED %: wrong error % (%)', label, sqlstate, sqlerrm;
  end;
  raise exception 'FAILED %: no error raised', label;
end $$;

-- The first Monday at least two weeks away, then k weeks later.
create function pg_temp.mon(k int default 0) returns date language sql as $$
  select (d + ((8 - extract(isodow from d)::int) % 7))::date + 7 * k from (select dps_ops.today() + 14 as d) x $$;
create function pg_temp.args(from_d date, start text default '08:00', finish text default '15:00', to_d date default null, dept text default '11', campus text default '1')
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('campusId', 'c0000000-0000-4000-8000-00000000000' || campus, 'departmentId', 'd0000000-0000-4000-8000-0000000000' || dept,
    'start', start, 'end', finish, 'effectiveFrom', from_d, 'effectiveTo', to_d)) $$;
create function pg_temp.prep(n int, p jsonb, rq uuid default gen_random_uuid(), s int default 1) returns jsonb language plpgsql as $$
begin perform pg_temp.act(n); return public.dps_conv_prepare(pg_temp.sec(n, s), p, rq); end $$;
create function pg_temp.conf(n int, id uuid, decision text default 'approve', s int default 1) returns jsonb language plpgsql as $$
begin perform pg_temp.act(n); return public.dps_conv_confirm(pg_temp.sec(n, s), id, decision); end $$;
create function pg_temp.pid(j jsonb) returns uuid language sql as $$ select (j #>> '{confirmation,confirmationId}')::uuid $$;
create function pg_temp.state(id uuid) returns text language sql as $$ select state from dps_conv.proposals where proposals.id = state.id $$;
create function pg_temp.def() returns uuid language sql as $$ select 'b0000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.versions() returns bigint language sql as $$ select count(*) from dps_att.schedule_versions where definition_id = pg_temp.def() $$;
create function pg_temp.lock_no() returns int language sql as $$ select version from dps_att.schedule_definitions where id = pg_temp.def() $$;
-- A direct publication by the existing form function, used to move the schedule underneath a proposal.
create function pg_temp.direct(from_d date, extra jsonb default '{}') returns jsonb language plpgsql as $$
begin
  perform pg_temp.act(13);
  return public.dps_att_write(pg_temp.sec(13), 'save_schedule_version', jsonb_build_object('definitionId', pg_temp.def(), 'expectedVersion', pg_temp.lock_no(),
    'version', jsonb_build_object('effectiveFrom', from_d, 'weekdays', '[1,2,3,4,5,6]'::jsonb, 'dayKind', 'work',
      'shifts', '[{"start":"07:30","end":"14:00"}]'::jsonb) || extra), gen_random_uuid());
end $$;

-- A second schedule administrator, to prove one scheduler cannot touch another's proposal.
insert into dps_att.role_grants(uid, role, campus_id, display_name)
  values ('a0000000-0000-4000-8000-000000000015', 'schedule_admin', 'c0000000-0000-4000-8000-000000000001', 'Second Scheduler (fictional)');
select pg_temp.sign_in(15);
do $$ declare n int; begin
  foreach n in array array[1,7,11,12,13,14,18,19,22] loop perform pg_temp.sign_in(n); end loop;
  perform pg_temp.sign_in(13, 2);
end $$;

-- ===================================================================== 1. catalog and privileges
do $$ declare f record; n int; begin
  perform pg_temp.ok((select relrowsecurity from pg_class where oid = 'dps_conv.proposals'::regclass), 'RLS enabled');
  perform pg_temp.ok(not has_schema_privilege('anon', 'dps_conv', 'usage') and not has_schema_privilege('authenticated', 'dps_conv', 'usage'), 'schema closed');
  perform pg_temp.ok(not has_table_privilege('anon', 'dps_conv.proposals', 'select,insert,update,delete,truncate,references,trigger'), 'anon has no table privilege');
  perform pg_temp.ok(not has_table_privilege('authenticated', 'dps_conv.proposals', 'select,insert,update,delete,truncate,references,trigger'), 'authenticated has no table privilege');
  n := 0;
  for f in select p.oid, p.proname, p.prosecdef, p.proconfig, ns.nspname from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
            where ns.nspname = 'dps_conv' or (ns.nspname = 'public' and p.proname like 'dps\_conv\_%') loop
    n := n + 1;
    perform pg_temp.ok(f.proconfig::text like '%search_path=%', f.proname || ' pins search_path');
    perform pg_temp.ok(not has_function_privilege('anon', f.oid, 'execute'), 'anon cannot execute ' || f.proname);
    if f.nspname = 'public' then
      perform pg_temp.ok(f.prosecdef and has_function_privilege('authenticated', f.oid, 'execute'), f.proname || ' is the definer entry point');
    else
      perform pg_temp.ok(not has_function_privilege('authenticated', f.oid, 'execute'), 'authenticated cannot execute ' || f.proname);
    end if;
  end loop;
  perform pg_temp.ok(n = 6, 'exactly six conversational functions');
end $$;
set local role authenticated;
select pg_temp.raises('select * from dps_conv.proposals', '42501', 'no direct read of proposals');
select pg_temp.raises('update dps_conv.proposals set state = ''executed''', '42501', 'no direct write of proposals');
reset role;
set local role anon;
select pg_temp.raises('select public.dps_conv_confirm(''x'', gen_random_uuid(), ''approve'')', '42501', 'anon cannot confirm');
select pg_temp.raises('select public.dps_conv_prepare(''x'', ''{}'', gen_random_uuid())', '42501', 'anon cannot prepare');
reset role;

-- ===================================================================== 2. authorization and tenant boundaries
do $$ declare n int; p jsonb := pg_temp.args(pg_temp.mon()); begin
  foreach n in array array[1,7,11,12,14,18,19,22] loop
    perform pg_temp.is_code(pg_temp.prep(n, p), 'forbidden', 'user ' || n || ' cannot prepare');
  end loop;
  perform pg_temp.act(13);
  perform pg_temp.is_code(public.dps_conv_prepare('not-a-session-secret-not-a-session', p, gen_random_uuid()), 'unauthenticated', 'unknown sign-in');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), campus => '2')), 'forbidden', 'other campus');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), campus => '3')), 'forbidden', 'other tenant campus');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), dept => '21')), 'not_found', 'other tenant department');
  perform pg_temp.is_code(pg_temp.prep(13, p || '{"actor":"x"}'), 'invalid_request', 'authority field refused');
  perform pg_temp.is_code(pg_temp.prep(13, p || '{"expectedVersion":9}'), 'invalid_request', 'client version refused');
  perform pg_temp.is_code(pg_temp.prep(13, p || '{"departmentId":"nope"}'), 'validation_failed', 'bad uuid');
  perform pg_temp.is_code(pg_temp.prep(13, p, null), 'invalid_request', 'request id required');
  perform pg_temp.ok((select count(*) from dps_conv.proposals) = 0, 'refusals store nothing');
end $$;

-- ===================================================================== 3. unsupported configurations are refused, not approximated
do $$ declare j jsonb; begin
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(dps_ops.today() - 1)), 'validation_failed', 'past start');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), '15:00', '08:00')), 'validation_failed', 'end before start');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), to_d => pg_temp.mon() - 1)), 'validation_failed', 'end date before start date');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), '07:30', '14:00')), 'validation_failed', 'unchanged');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), dept => '14')), 'validation_failed', 'split shift');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), dept => '15')), 'validation_failed', 'no department schedule');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), '09:00', '09:20', dept => '12')), 'validation_failed', 'shorter than the break');
  perform pg_temp.ok((select count(*) from dps_conv.proposals) = 0, 'refusals store nothing');
end $$;
savepoint s;
insert into dps_att.monthly_periods(campus_id, month, finalized_by)
  values ('c0000000-0000-4000-8000-000000000001', date_trunc('month', pg_temp.mon()), 'a0000000-0000-4000-8000-000000000012');
select pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon())), 'validation_failed', 'finalized month');
rollback to s;
select pg_temp.is_code(pg_temp.direct(pg_temp.mon(2)), null, 'publish an upcoming version');
select pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(1))), 'validation_failed', 'before an upcoming version');
rollback to s;
select pg_temp.is_code(pg_temp.direct(pg_temp.mon(), jsonb_build_object('effectiveTo', pg_temp.mon(1))), null, 'publish an ending version');
select pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(2))), 'validation_failed', 'latest hours have an end date');
rollback to s;
select pg_temp.is_code(pg_temp.direct(pg_temp.mon(), '{"shifts":[{"start":"07:30","end":"14:00","label":"x"}]}'), null, 'publish an unknown shift setting');
select pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(1))), 'validation_failed', 'unknown setting is not dropped');
rollback to s;

-- ===================================================================== 4. prepare, replay, supersession, sign-in binding
do $$ declare a jsonb; b jsonb; c jsonb; rq uuid := gen_random_uuid(); p jsonb := pg_temp.args(pg_temp.mon()); v bigint := pg_temp.versions(); begin
  a := pg_temp.prep(13, p, rq);
  perform pg_temp.is_code(a, null, 'prepare');
  perform pg_temp.ok(a #>> '{confirmation,state}' = 'pending' and a #> '{confirmation,result}' = 'null', 'pending, no result');
  perform pg_temp.ok((a #>> '{confirmation,payload,expectedVersion}')::int = pg_temp.lock_no(), 'authoritative version');
  perform pg_temp.ok(a #>> '{confirmation,preview,before,shifts,0,start}' = '07:30' and a #>> '{confirmation,payload,version,shifts,0,start}' = '08:00', 'before and after');
  perform pg_temp.ok(a #> '{confirmation,payload,version,weekdays}' = '[1,2,3,4,5,6]', 'working days carried');
  perform pg_temp.ok((a #>> '{confirmation,preview,impact,employeesAffected}')::int = 2, 'informative staff count');
  perform pg_temp.ok((a #>> '{confirmation,expiresAt}')::timestamptz = statement_timestamp() + interval '10 minutes', 'ten minutes, server time');
  perform pg_temp.ok(a::text !~* 'session|actor|tenant|fingerprint|request', 'no internal fields in the view');
  perform pg_temp.ok(pg_temp.versions() = v, 'preparing publishes nothing');
  perform pg_temp.ok(exists (select 1 from dps_att.audit_events where action = 'conv_prepare' and target_id = pg_temp.pid(a)), 'prepare audited');

  b := pg_temp.prep(13, p, rq);
  perform pg_temp.ok(pg_temp.pid(b) = pg_temp.pid(a) and (select count(*) from dps_conv.proposals) = 1, 'same request id returns the same proposal');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), '08:30'), rq), 'conflict', 'same request id, other arguments');
  perform pg_temp.is_code(pg_temp.prep(13, p, rq, 2), 'conflict', 'a newer sign-in cannot retrieve it');
  perform pg_temp.is_code(pg_temp.conf(13, pg_temp.pid(a), 'approve', 2), 'conflict', 'a newer sign-in cannot confirm it');
  perform pg_temp.ok(pg_temp.state(pg_temp.pid(a)) = 'pending', 'still pending for its own sign-in');

  c := pg_temp.prep(13, pg_temp.args(pg_temp.mon(), '08:30'));
  perform pg_temp.ok(pg_temp.state(pg_temp.pid(a)) = 'superseded' and pg_temp.state(pg_temp.pid(c)) = 'pending', 'newer proposal supersedes');
  perform pg_temp.is_code(pg_temp.conf(13, pg_temp.pid(a)), 'conflict', 'superseded cannot run');
  perform pg_temp.is_code(pg_temp.conf(13, pg_temp.pid(a), 'cancel'), 'conflict', 'superseded cannot be cancelled');
  perform pg_temp.is_code(pg_temp.prep(13, p, rq), 'conflict', 'a superseded request id is not revived');
  perform pg_temp.prep(13, pg_temp.args(pg_temp.mon(), dept => '13'));
  perform pg_temp.ok(pg_temp.state(pg_temp.pid(c)) = 'pending', 'another department is not superseded');
  perform pg_temp.ok(pg_temp.versions() = v, 'no version written');
end $$;
rollback to s;

-- ===================================================================== 5. ownership, cancel, expiry, revoked authority
do $$ declare a uuid; v bigint := pg_temp.versions(); begin
  a := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon())));
  perform pg_temp.is_code(pg_temp.conf(15, a), 'not_found', 'another scheduler cannot confirm it');
  perform pg_temp.is_code(pg_temp.conf(15, a, 'cancel'), 'not_found', 'or cancel it');
  perform pg_temp.is_code(pg_temp.conf(13, gen_random_uuid()), 'not_found', 'missing proposal');
  perform pg_temp.is_code(pg_temp.conf(13, a, 'publish'), 'invalid_request', 'unknown decision');
  perform pg_temp.is_code(pg_temp.conf(13, a, 'cancel'), null, 'cancel');
  perform pg_temp.ok(pg_temp.state(a) = 'cancelled', 'cancelled');
  perform pg_temp.is_code(pg_temp.conf(13, a), 'conflict', 'cancelled cannot run');
  perform pg_temp.is_code(pg_temp.conf(13, a, 'cancel'), 'conflict', 'cancelled stays terminal');

  a := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon())));
  update dps_conv.proposals set expires_at = statement_timestamp() where id = a;
  perform pg_temp.is_code(pg_temp.conf(13, a), 'confirmation_expired', 'expired');
  perform pg_temp.ok(pg_temp.state(a) = 'pending', 'expiry is derived, not a new state');
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon()), (select request_id from dps_conv.proposals where id = a)), 'confirmation_expired', 'expired replay');
  perform pg_temp.is_code(pg_temp.conf(13, a, 'cancel'), null, 'an expired proposal can still be cancelled');
  perform pg_temp.ok(pg_temp.versions() = v, 'nothing published');
end $$;
savepoint t;
do $$ declare a uuid := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon()))); begin
  update dps_att.role_grants set active = false where uid = 'a0000000-0000-4000-8000-000000000013';
  perform pg_temp.is_code(pg_temp.conf(13, a), 'unauthenticated', 'all access revoked');
  insert into dps_att.role_grants(uid, role, campus_id, display_name)
    values ('a0000000-0000-4000-8000-000000000013', 'leadership_reviewer', 'c0000000-0000-4000-8000-000000000001', 'Sample (fictional)');
  perform pg_temp.is_code(pg_temp.conf(13, a), 'forbidden', 'schedule.write revoked');
  perform pg_temp.is_code(pg_temp.conf(13, a, 'cancel'), 'forbidden', 'cancel also needs current authority');
  perform pg_temp.ok(pg_temp.state(a) = 'pending', 'left to expire');
end $$;
rollback to t;
do $$ declare a uuid := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon()))); begin
  update dps_ops.departments set active = false where id = 'd0000000-0000-4000-8000-000000000011';
  perform pg_temp.is_code(pg_temp.conf(13, a), 'forbidden', 'department deactivated');
  update dps_ops.departments set active = true where id = 'd0000000-0000-4000-8000-000000000011';
  update dps_core.tenants set active = false where code = 'DEMO-A';
  perform pg_temp.ok((pg_temp.conf(13, a) #>> '{error,code}') in ('forbidden', 'unauthenticated'), 'tenant deactivated');
end $$;
rollback to t;
do $$ declare a uuid := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon()))); begin
  update dps_ops.sessions set revoked_at = statement_timestamp() where uid = 'a0000000-0000-4000-8000-000000000013';
  perform pg_temp.is_code(pg_temp.conf(13, a), 'unauthenticated', 'revoked session');
  perform pg_temp.ok(pg_temp.state(a) = 'pending', 'no decision recorded');
end $$;
rollback to s;

-- ===================================================================== 6. the preview must still hold
do $$ declare a uuid; v bigint; begin
  a := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon(1))));
  perform pg_temp.is_code(pg_temp.direct(pg_temp.mon()), null, 'form publishes first');
  v := pg_temp.versions();
  perform pg_temp.is_code(pg_temp.conf(13, a), 'conflict', 'stale version');
  perform pg_temp.ok(pg_temp.state(a) = 'conflict' and pg_temp.versions() = v, 'conflict recorded, nothing added');
  perform pg_temp.is_code(pg_temp.conf(13, a), 'conflict', 'conflict is terminal');
end $$;
rollback to s;
do $$ declare a uuid := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon()))); begin
  -- Informative count: a change seen before publication invalidates the review.
  update dps_att.employee_assignments set effective_to = pg_temp.mon() - 1 where employee_id = 'e0000000-0000-4000-8000-000000000006';
  perform pg_temp.is_code(pg_temp.conf(13, a), 'conflict', 'affected staff changed since review');
  perform pg_temp.ok(pg_temp.state(a) = 'conflict', 'recorded');
end $$;
rollback to s;

-- ===================================================================== 7. atomicity: publication and recorded outcome never diverge
create function public.zz_fail() returns trigger language plpgsql as $$ begin raise exception 'injected' using errcode = tg_argv[0]; end $$;
create temp table kept(a uuid, v bigint, d int);
insert into kept select pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon()))), pg_temp.versions(), pg_temp.lock_no();
create function pg_temp.unchanged(label text) returns void language plpgsql as $$
begin
  perform pg_temp.ok((select pg_temp.state(a) = 'pending' and pg_temp.versions() = v and pg_temp.lock_no() = d from kept), label);
end $$;
savepoint u;
-- A raised SQL error inside publication.
create trigger zz before insert on dps_att.schedule_versions for each row execute function public.zz_fail('XX000');
select pg_temp.raises(format('select pg_temp.conf(13, %L)', a), 'XX000', 'raised domain error') from kept;
select pg_temp.unchanged('raised domain error rolls everything back');
rollback to u;
-- Recording the outcome fails after the publication.
create trigger zz before update on dps_conv.proposals for each row when (new.state = 'executed') execute function public.zz_fail('XX001');
select pg_temp.raises(format('select pg_temp.conf(13, %L)', a), 'XX001', 'state update fails') from kept;
select pg_temp.unchanged('a failed state update undoes the publication');
rollback to u;
-- The audit insert fails after the publication.
create trigger zz before insert on dps_att.audit_events for each row when (new.action = 'conv_confirm') execute function public.zz_fail('XX002');
select pg_temp.raises(format('select pg_temp.conf(13, %L)', a), 'XX002', 'audit fails') from kept;
select pg_temp.unchanged('a failed audit undoes the publication');
rollback to u;
-- A structured domain error: returned, nothing written, proposal closed as failed.
create trigger zz before insert on dps_att.schedule_versions for each row execute function public.zz_fail('23514');
do $$ declare k kept; res jsonb; begin
  select * into k from kept;
  res := pg_temp.conf(13, k.a);
  perform pg_temp.is_code(res, 'validation_failed', 'structured domain error');
  perform pg_temp.ok(pg_temp.state(k.a) = 'failed' and pg_temp.versions() = k.v and pg_temp.lock_no() = k.d, 'failed, nothing published');
  perform pg_temp.ok((select result is null from dps_conv.proposals where id = k.a), 'no result stored');
  perform pg_temp.is_code(pg_temp.conf(13, k.a), 'conflict', 'failed is terminal');
end $$;
rollback to u;
-- Temporary change whose return version fails: the first save is undone too.
do $$ declare a uuid; v bigint := pg_temp.versions(); begin
  a := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), to_d => pg_temp.mon(1))));
  create trigger zz before insert on dps_att.schedule_versions for each row when (new.effective_to is null) execute function public.zz_fail('23514');
  perform pg_temp.is_code(pg_temp.conf(13, a), 'validation_failed', 'return version fails');
  perform pg_temp.ok(pg_temp.versions() = v and pg_temp.state(a) = 'failed', 'no half of a temporary change');
end $$;
rollback to s;

-- ===================================================================== 8. confirm once, replay, carry-forward
-- Give the current hours every setting a version can carry.
select pg_temp.is_code(pg_temp.direct(pg_temp.mon(), '{"shifts":[{"start":"07:30","end":"14:00","breakMinutes":30}],"graceLateMinutes":7,"earlyDepartureMinutes":9,"halfDayThresholdMinutes":200,"minWorkingMinutes":300}'), null, 'seed settings');
do $$ declare a jsonb; res jsonb; again jsonb; w dps_att.schedule_versions; old dps_att.schedule_versions; v bigint := pg_temp.versions(); f date := pg_temp.mon(1); begin
  select * into old from dps_att.schedule_versions where definition_id = pg_temp.def() order by version_no desc limit 1;
  a := pg_temp.prep(13, pg_temp.args(f));
  res := pg_temp.conf(13, pg_temp.pid(a));
  perform pg_temp.is_code(res, null, 'confirm');
  perform pg_temp.ok(res #>> '{confirmation,state}' = 'executed' and res #>> '{result,proposalId}' = a #>> '{confirmation,confirmationId}', 'executed result');
  perform pg_temp.ok(res #> '{result}' ?& array['proposalId','schedule','recalculateFrom','returnsToPrevious'] and not (res -> 'result') ? 'replayed', 'frozen result fields');
  perform pg_temp.ok(not (res #>> '{result,returnsToPrevious}')::boolean and pg_temp.versions() = v + 1, 'exactly one version');
  select * into w from dps_att.schedule_versions where id = (res #>> '{result,schedule,versionId}')::uuid;
  perform pg_temp.ok(w.definition_id = pg_temp.def() and w.effective_from = f and w.effective_to is null, 'the reviewed period');
  perform pg_temp.ok(w.shifts = '[{"start":"08:00","end":"15:00","breakMinutes":30}]', 'new hours, same break');
  perform pg_temp.ok((w.weekdays, w.day_kind, w.grace_late_minutes, w.early_departure_minutes, w.half_day_threshold_minutes, w.min_working_minutes)
    = (old.weekdays, old.day_kind, old.grace_late_minutes, old.early_departure_minutes, old.half_day_threshold_minutes, old.min_working_minutes), 'everything else carried');
  perform pg_temp.ok((select to_jsonb(o) = to_jsonb(old) from dps_att.schedule_versions o where o.id = old.id), 'earlier version untouched');
  perform pg_temp.ok(exists (select 1 from dps_att.audit_events where action = 'conv_confirm' and outcome = 'ok' and target_id = pg_temp.pid(a))
    and exists (select 1 from dps_att.audit_events where action = 'publish_schedule_change' and outcome = 'ok' and target_id = pg_temp.def()), 'both audits');

  again := pg_temp.conf(13, pg_temp.pid(a));
  perform pg_temp.ok(again #>> '{result,replayed}' = 'true' and again #> '{result,schedule}' = res #> '{result,schedule}', 'replay returns the stored result');
  perform pg_temp.ok(again -> 'confirmation' = res -> 'confirmation' and pg_temp.versions() = v + 1, 'and publishes nothing');
  perform pg_temp.is_code(pg_temp.conf(13, pg_temp.pid(a), 'cancel'), 'conflict', 'executed cannot be cancelled');
  perform pg_temp.is_code(pg_temp.conf(13, pg_temp.pid(a), 'approve', 2), 'conflict', 'replay needs the same sign-in');
  perform pg_temp.is_code(pg_temp.conf(15, pg_temp.pid(a)), 'not_found', 'replay is not shown to another scheduler');
  update dps_conv.proposals set expires_at = statement_timestamp() - interval '1 hour' where id = pg_temp.pid(a);
  perform pg_temp.ok(pg_temp.conf(13, pg_temp.pid(a)) #>> '{result,replayed}' = 'true', 'replay survives expiry');
  perform pg_temp.prep(13, pg_temp.args(pg_temp.mon(2), '08:30', '15:30'));
  perform pg_temp.ok(pg_temp.state(pg_temp.pid(a)) = 'executed', 'a newer proposal does not overwrite an executed one');
  perform pg_temp.act(13);
  perform pg_temp.ok(jsonb_array_length(public.dps_core_read(pg_temp.sec(13), 'config_history', jsonb_build_object('kind', 'schedule', 'definitionId', pg_temp.def())) -> 'versions') = v + 1, 'history');
end $$;
rollback to s;

-- ===================================================================== 9. temporary change
do $$ declare a jsonb; res jsonb; rows jsonb; v bigint := pg_temp.versions(); f date := pg_temp.mon(); t date := pg_temp.mon(1) + 4; begin
  a := pg_temp.prep(13, pg_temp.args(f, to_d => t));
  res := pg_temp.conf(13, pg_temp.pid(a));
  perform pg_temp.is_code(res, null, 'confirm temporary');
  perform pg_temp.ok((res #>> '{result,returnsToPrevious}')::boolean and pg_temp.versions() = v + 2, 'change plus return version');
  select jsonb_agg(jsonb_build_array(effective_from, effective_to, weekdays, shifts) order by effective_from) into rows
    from dps_att.schedule_versions where definition_id = pg_temp.def() and effective_from >= f;
  perform pg_temp.ok(rows = jsonb_build_array(
    jsonb_build_array(f, t, '{1,2,3,4,5,6}'::smallint[], '[{"start":"08:00","end":"15:00"}]'::jsonb),
    jsonb_build_array(t + 1, null, '{1,2,3,4,5,6}'::smallint[], '[{"start":"07:30","end":"14:00"}]'::jsonb)), 'periods and return timings: ' || rows::text);
end $$;
rollback to s;

-- ===================================================================== 10. age alone does not remove proposals before A6 lifecycle thresholds
do $$ declare mine uuid; done uuid; theirs uuid; begin
  done := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon())));
  perform pg_temp.is_code(pg_temp.conf(13, done), null, 'executed row');
  mine := pg_temp.pid(pg_temp.prep(13, pg_temp.args(pg_temp.mon(), dept => '13')));
  theirs := pg_temp.pid(pg_temp.prep(15, pg_temp.args(pg_temp.mon(), dept => '13')));
  update dps_conv.proposals set created_at = statement_timestamp() - interval '25 hours' where id in (mine, done, theirs);
  perform pg_temp.is_code(pg_temp.prep(13, pg_temp.args(pg_temp.mon(1), '08:30')), null, 'next prepare runs the cleanup');
  perform pg_temp.ok(pg_temp.state(mine) = 'pending', 'created_at alone does not expire a proposal');
  perform pg_temp.ok(pg_temp.state(done) = 'executed', 'executed record kept');
  perform pg_temp.ok(pg_temp.state(theirs) = 'pending', 'another actor''s row kept');
end $$;

select 'conv.sql PASSED';
rollback;
