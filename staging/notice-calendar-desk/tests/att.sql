-- Attendance database invariants, authorization matrix and lifecycle (F6-B).
-- Needs migrations 001-006 + scripts/seed_synthetic.sql + scripts/seed_synthetic_f6.sql on a disposable
-- *_qa database. Run as the cluster superuser with ON_ERROR_STOP=1. The whole file rolls back.
-- Each section is its own top-level statement so statement_timestamp() advances between punches.
begin;

create function pg_temp.sec(n int) returns text language sql as $$ select rpad(lpad(n::text, 2, '0'), 40, 'k') $$;
create function pg_temp.act(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'), true), set_config('request.jwt.claims', '', true) $$;
create function pg_temp.sign_in(n int) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_ops_session('open', pg_temp.sec(n)); end $$;
create function pg_temp.r(n int, a text, p jsonb default '{}') returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_att_read(pg_temp.sec(n), a, p); end $$;
create function pg_temp.w(n int, a text, p jsonb, rq uuid default gen_random_uuid()) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_att_write(pg_temp.sec(n), a, p, rq); end $$;
create function pg_temp.code(j jsonb) returns text language sql as $$ select j #>> '{error,code}' $$;
create function pg_temp.ok(c boolean, label text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAILED: %', label; end if; end $$;
create function pg_temp.is_code(got jsonb, want text, label text) returns void language plpgsql as $$
begin if (got #>> '{error,code}') is distinct from want then raise exception 'FAILED %: expected %, got %', label, coalesce(want, 'success'), got; end if; end $$;
create function pg_temp.raises(stmt text, state_prefix text, label text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then
    if sqlstate like state_prefix || '%' then return; end if;
    raise exception 'FAILED %: wrong error % (%)', label, sqlstate, sqlerrm;
  end;
  raise exception 'FAILED %: no error raised', label;
end $$;

-- Users: 7 teacher(E1) 8 office(E2) 9 support(E3) 10 driver(E4) 11 dept lead(E6) 12 hr 13 schedule admin 14 leadership
create temp table me_out(n int primary key, j jsonb);
do $$ declare n int; begin for n in 1..20 loop insert into me_out values (n, pg_temp.sign_in(n)); end loop; end $$;
create function pg_temp.me(n int) returns jsonb language sql as $$ select j from me_out where me_out.n = $1 $$;
create function pg_temp.e3() returns text language sql as $$ select 'e0000000-0000-4000-8000-000000000003' $$;
create function pg_temp.today() returns date language sql as $$ select dps_ops.today() $$;

-- ===================================================================== 1. catalog invariants
do $$ declare t record; f record; n int; begin
  for t in select c.oid, n.nspname, c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind = 'r' and n.nspname in ('dps_att','dps_core') loop
    perform pg_temp.ok(t.relrowsecurity, 'RLS enabled on ' || t.nspname || '.' || t.relname);
    perform pg_temp.ok(not has_table_privilege('anon', t.oid, 'select,insert,update,delete,truncate,references,trigger'), 'anon has no privilege on ' || t.relname);
    perform pg_temp.ok(not has_table_privilege('authenticated', t.oid, 'select,insert,update,delete,truncate,references,trigger'), 'authenticated has no privilege on ' || t.relname);
  end loop;
  for f in select p.oid, n.nspname, p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('dps_att','dps_core') loop
    perform pg_temp.ok(not has_function_privilege('anon', f.oid, 'execute') and not has_function_privilege('authenticated', f.oid, 'execute'),
      'internal function is not callable by API roles: ' || f.nspname || '.' || f.proname);
  end loop;
  for f in select p.oid, p.proname, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and (n.nspname in ('dps_att','dps_core') or p.proname ~ '^dps_(att|ops)_') loop
    perform pg_temp.ok(f.proconfig is not null and exists (select 1 from unnest(f.proconfig) c where c in ('search_path=""','search_path=')), 'search_path is pinned: ' || f.proname);
  end loop;
  -- Anonymous callers have no attendance RPC; authenticated callers have two.
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname ~ '^dps_att_' and has_function_privilege('anon', p.oid, 'execute');
  perform pg_temp.ok(n = 0, 'anon cannot execute attendance RPCs');
  perform pg_temp.ok(not has_function_privilege('anon', 'public.dps_ops_read(text,text,jsonb)', 'execute'), 'anon cannot execute ops functions');
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname ~ '^dps_att_' and has_function_privilege('authenticated', p.oid, 'execute');
  perform pg_temp.ok(n = 2, 'authenticated can execute exactly two attendance RPCs');
  -- nothing biometric, geographic or contact-shaped is stored
  perform pg_temp.ok(not exists (select 1 from information_schema.columns where table_schema = 'dps_att'
     and column_name ~* '(email|phone|mobile|aadhaar|latitude|longitude|geo|gps|biometric|face|selfie|image|photo_data|passport|licen[cs]e|document)'), 'no personal, location or biometric columns');
end $$;

-- ===================================================================== 2. sessions, module gate, ops unchanged
do $$ declare me jsonb; begin
  me := pg_temp.me(7);
  perform pg_temp.ok(me -> 'departments' = '[]'::jsonb and me #>> '{modules,attendance,0}' = 'employee', 'attendance-only account signs in with no ops departments');
  perform pg_temp.is_code(pg_temp.me(6), 'forbidden', 'account with no access of any kind is still refused');
  me := pg_temp.me(1);
  perform pg_temp.ok(jsonb_array_length(me -> 'departments') = 1 and me #>> '{departments,0,role}' = 'non_teaching', 'ops staff sign-in keeps its departments');
  perform pg_temp.ok(me #>> '{modules,attendance}' = '[]', 'ops staff has no module roles');
  perform pg_temp.act(7); perform pg_temp.is_code(public.dps_ops_read(pg_temp.sec(7), 'list_pending_tasks'), 'unauthenticated', 'attendance account gets nothing from ops');
  perform pg_temp.is_code(pg_temp.r(5, 'my_today'), 'forbidden', 'ops principal has no attendance access');
  perform pg_temp.is_code(pg_temp.r(1, 'my_today'), 'forbidden', 'ops staff has no attendance access');
  perform pg_temp.act(5); perform pg_temp.ok(public.dps_ops_read(pg_temp.sec(5), 'get_operations_summary') ? 'counts', 'ops leadership read is unchanged');
  perform pg_temp.act(6); perform pg_temp.is_code(public.dps_att_read(pg_temp.sec(6), 'my_today'), 'unauthenticated', 'no-access account has no session');
  -- no session secret, wrong secret, other user's secret
  perform pg_temp.act(7); perform pg_temp.is_code(public.dps_att_read(null, 'my_today'), 'unauthenticated', 'no session secret');
  perform pg_temp.is_code(public.dps_att_read(repeat('z', 40), 'my_today'), 'unauthenticated', 'wrong secret');
  perform pg_temp.is_code(public.dps_att_read(pg_temp.sec(8), 'my_today'), 'unauthenticated', 'another user''s secret');
end $$;
-- revocation, idle expiry and grant expiry take effect on the next call
do $$ begin
  perform pg_temp.act(8); perform public.dps_ops_session('close', pg_temp.sec(8));
  perform pg_temp.is_code(pg_temp.r(8, 'my_today'), 'unauthenticated', 'a closed session is refused');
  update dps_ops.sessions set last_seen_at = statement_timestamp() - interval '21 minutes' where uid = 'a0000000-0000-4000-8000-000000000009';
  perform pg_temp.is_code(pg_temp.r(9, 'my_today'), 'unauthenticated', 'an idle session is refused');
  update dps_att.role_grants set expires_on = pg_temp.today() - 1 where uid = 'a0000000-0000-4000-8000-000000000012';
  perform pg_temp.is_code(pg_temp.r(12, 'list_requests'), 'unauthenticated', 'an expired grant ends access with no other role');
  update dps_att.role_grants set expires_on = null where uid = 'a0000000-0000-4000-8000-000000000012';
  update dps_att.role_grants set active = false where uid = 'a0000000-0000-4000-8000-000000000011';
  perform pg_temp.ok(pg_temp.code(pg_temp.r(11, 'list_requests')) is null, 'a deactivated reviewer grant leaves the employee role intact');
  update dps_att.role_grants set active = true where uid = 'a0000000-0000-4000-8000-000000000011';
  update dps_ops.sessions set revoked_at = null where uid in ('a0000000-0000-4000-8000-000000000008');
  perform pg_temp.act(8);
end $$;

-- ===================================================================== 3. read scope matrix
do $$
declare
  e1 constant text := 'e0000000-0000-4000-8000-000000000001'; e2 constant text := 'e0000000-0000-4000-8000-000000000002';
  e5 constant text := 'e0000000-0000-4000-8000-000000000005'; e7 constant text := 'e0000000-0000-4000-8000-000000000007';
  c1 constant text := 'c0000000-0000-4000-8000-000000000001';
  r jsonb;
begin
  r := pg_temp.r(7, 'my_today');
  perform pg_temp.ok(r #>> '{inputs,employee,code}' = 'TCH-001', 'employee reads own today');
  perform pg_temp.ok(jsonb_array_length(r #> '{inputs,assignments}') = 1, 'own assignment present');
  perform pg_temp.is_code(pg_temp.r(7, 'calc_inputs', jsonb_build_object('employeeId', e2, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'employee cannot read a colleague');
  perform pg_temp.ok(pg_temp.code(pg_temp.r(7, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13'))) is null, 'employee reads own calc inputs');
  perform pg_temp.is_code(pg_temp.r(7, 'list_schedules', jsonb_build_object('campusId', c1)), 'forbidden', 'employee cannot list schedules');
  perform pg_temp.is_code(pg_temp.r(7, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'employee cannot read monthly summaries');
  -- department reviewer: own department only
  perform pg_temp.ok(pg_temp.code(pg_temp.r(11, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13'))) is null, 'dept reviewer reads own department');
  perform pg_temp.is_code(pg_temp.r(11, 'calc_inputs', jsonb_build_object('employeeId', e2, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'dept reviewer cannot read another department');
  perform pg_temp.is_code(pg_temp.r(11, 'calc_inputs', jsonb_build_object('employeeId', e5, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'dept reviewer cannot read support staff');
  perform pg_temp.is_code(pg_temp.r(11, 'list_schedules', jsonb_build_object('campusId', c1)), 'forbidden', 'dept reviewer cannot list schedules');
  perform pg_temp.is_code(pg_temp.r(11, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'dept reviewer cannot read monthly summaries');
  -- HR: campus-wide, but never another campus
  perform pg_temp.ok(pg_temp.code(pg_temp.r(12, 'calc_inputs', jsonb_build_object('employeeId', e2, 'from', '2026-10-12', 'to', '2026-10-13'))) is null, 'HR reads any department of its campus');
  perform pg_temp.is_code(pg_temp.r(12, 'calc_inputs', jsonb_build_object('employeeId', e7, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'HR of campus A cannot read campus B');
  perform pg_temp.ok(pg_temp.code(pg_temp.r(19, 'calc_inputs', jsonb_build_object('employeeId', e7, 'from', '2026-10-12', 'to', '2026-10-13'))) is null, 'HR of campus B reads campus B');
  perform pg_temp.is_code(pg_temp.r(19, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'HR of campus B cannot read campus A');
  perform pg_temp.is_code(pg_temp.r(19, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'HR of campus B cannot read campus A months');
  perform pg_temp.ok(pg_temp.r(12, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')) -> 'finalized' is not null, 'HR reads a finalized month');
  -- leadership: explicit read, no evidence, no schedules writes
  perform pg_temp.ok(pg_temp.r(14, 'calc_inputs', jsonb_build_object('employeeId', pg_temp.e3(), 'from', '2026-10-14', 'to', '2026-10-14')) #>> '{inputs,events,0,evidence}' is null, 'leadership does not receive presence evidence');
  perform pg_temp.ok(pg_temp.r(12, 'calc_inputs', jsonb_build_object('employeeId', pg_temp.e3(), 'from', '2026-10-14', 'to', '2026-10-14')) #>> '{inputs,events,0,evidence}' = 'simulated_location_unavailable', 'HR receives presence evidence');
  perform pg_temp.ok(pg_temp.r(11, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13')) #>> '{inputs,events,0,evidence}' = 'simulated_available', 'dept reviewer receives evidence for own department');
  perform pg_temp.ok(pg_temp.r(7, 'my_today') is not null and pg_temp.r(7, 'my_history', '{"from":"2026-10-12","to":"2026-10-13"}') #>> '{inputs,events,0,evidence}' = 'simulated_available', 'employee sees own evidence status');
  -- schedule administrator: schedules only
  perform pg_temp.ok(jsonb_array_length(pg_temp.r(13, 'list_schedules', jsonb_build_object('campusId', c1)) -> 'schedules') >= 8, 'schedule admin lists schedules');
  perform pg_temp.is_code(pg_temp.r(13, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'schedule admin has no attendance records');
  perform pg_temp.is_code(pg_temp.r(13, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'schedule admin cannot read HR months');
  perform pg_temp.is_code(pg_temp.r(19, 'list_schedules', jsonb_build_object('campusId', c1)), 'forbidden', 'campus B HR cannot list campus A schedules');
  -- product administrator: no implicit access anywhere
  perform pg_temp.is_code(pg_temp.r(18, 'my_today'), 'forbidden', 'product admin has no employee record');
  perform pg_temp.is_code(pg_temp.r(18, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-13')), 'not_found', 'product admin cannot read attendance');
  perform pg_temp.is_code(pg_temp.r(18, 'list_schedules', jsonb_build_object('campusId', c1)), 'forbidden', 'product admin cannot read schedules');
  perform pg_temp.is_code(pg_temp.r(18, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'product admin cannot read months');
  perform pg_temp.ok(pg_temp.r(18, 'list_requests') -> 'requests' = '[]'::jsonb, 'product admin sees no requests');
  perform pg_temp.ok(pg_temp.r(18, 'list_calculations', '{"from":"2026-09-01","to":"2026-09-30"}') -> 'calculations' = '[]'::jsonb, 'product admin sees no calculations');
  perform pg_temp.is_code(pg_temp.w(18, 'save_policy_version', '{}'), 'forbidden', 'product admin cannot write policy');
  perform pg_temp.is_code(pg_temp.w(18, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'default', 'name', 'x', 'version', '{}'::jsonb)), 'forbidden', 'product admin cannot write schedules');
  perform pg_temp.is_code(pg_temp.w(18, 'finalize_month', jsonb_build_object('campusId', c1, 'month', '2026-10-01')), 'forbidden', 'product admin cannot finalize');
  -- engine inputs are scoped to the employee and carry only the schedules that apply to them
  r := pg_temp.r(12, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-10-12', 'to', '2026-10-17')) -> 'inputs';
  perform pg_temp.ok((select array_agg(distinct s ->> 'definitionId' order by s ->> 'definitionId') from jsonb_array_elements(r -> 'schedules') s)
    = array['b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000002','b0000000-0000-4000-8000-000000000008','b0000000-0000-4000-8000-000000000009'], 'inputs contain only applicable schedules');
  perform pg_temp.ok(jsonb_array_length(r -> 'holidays') = 0 and jsonb_array_length(r -> 'policies') = 1, 'policies and holidays are scoped to the campus and range');
  perform pg_temp.is_code(pg_temp.r(12, 'calc_inputs', jsonb_build_object('employeeId', e1, 'from', '2026-01-01', 'to', '2026-12-31')), 'validation_failed', 'ranges are bounded');
end $$;

-- ===================================================================== 4. punches: server time, idempotency, ordering, assisted entry
create function pg_temp.rid(n int) returns uuid language sql as $$ select ('77000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
do $$ declare r jsonb; e1 constant uuid := 'e0000000-0000-4000-8000-000000000001'; n0 int; begin
  select count(*) into n0 from dps_att.attendance_events where employee_id = e1;
  r := pg_temp.w(7, 'punch', '{"type":"clock_in"}', pg_temp.rid(1));
  perform pg_temp.ok(r #>> '{event,type}' = 'clock_in' and (r ->> 'replayed')::boolean = false, 'employee punches in');
  perform pg_temp.ok((r #>> '{event,at}')::timestamptz between statement_timestamp() - interval '1 minute' and statement_timestamp() + interval '1 minute', 'the server, not the client, decides the time');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', '{"type":"clock_in","occurredAt":"2020-01-01T00:00:00Z"}', pg_temp.rid(9)), 'conflict', 'a client supplied time is ignored and a second clock-in is refused');
  r := pg_temp.w(7, 'punch', '{"type":"clock_in"}', pg_temp.rid(1));
  perform pg_temp.ok((r ->> 'replayed')::boolean and (select count(*) from dps_att.attendance_events where employee_id = e1) = n0 + 1, 'a connectivity retry replays without a second event');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', '{"type":"clock_out"}', pg_temp.rid(1)), 'conflict', 'the same request id with different content is refused');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', '{"type":"clock_in","evidenceStatus":"real_photo"}', pg_temp.rid(2)), 'validation_failed', 'only the four simulated evidence statuses exist');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', '{"type":"clock_in","latitude":12.3}', null), 'invalid_request', 'a request id is mandatory');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000002'), pg_temp.rid(3)), 'forbidden', 'an employee cannot punch for a colleague');
  perform pg_temp.is_code(pg_temp.w(19, 'punch', '{"type":"clock_in"}', pg_temp.rid(4)), 'forbidden', 'an HR account without an employee record has no own attendance');
end $$;
do $$ declare r jsonb; e1 constant uuid := 'e0000000-0000-4000-8000-000000000001'; begin
  r := pg_temp.w(7, 'punch', '{"type":"clock_out","evidenceStatus":"simulated_location_unavailable"}', pg_temp.rid(5));
  perform pg_temp.ok(r #>> '{event,type}' = 'clock_out' and r #>> '{event,workDate}' = pg_temp.today()::text, 'clock-out pairs with the open clock-in');
  perform pg_temp.is_code(pg_temp.w(7, 'punch', '{"type":"clock_out"}', pg_temp.rid(6)), 'conflict', 'a second clock-out is refused');
  perform pg_temp.ok((select status from dps_att.presence_evidence_refs where event_id = (r #>> '{event,id}')::uuid) = 'simulated_location_unavailable', 'evidence is stored as a status only');
  -- assisted entry: only a reviewer of that department or HR, and it is labelled
  perform pg_temp.is_code(pg_temp.w(11, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000002'), pg_temp.rid(7)), 'forbidden', 'a reviewer cannot record for another department');
  r := pg_temp.w(11, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000003'), pg_temp.rid(7));
  perform pg_temp.is_code(r, 'forbidden', 'a teaching reviewer cannot record for support staff');
  r := pg_temp.w(12, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000002'), pg_temp.rid(8));
  perform pg_temp.ok(r #>> '{event,source}' = 'assisted', 'HR can record assisted entry, labelled as such');
  perform pg_temp.ok((select entered_by from dps_att.attendance_events where id = (r #>> '{event,id}')::uuid) = 'a0000000-0000-4000-8000-000000000012', 'the enterer is recorded');
  perform pg_temp.is_code(pg_temp.w(19, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000001'), pg_temp.rid(10)), 'forbidden', 'HR of another campus cannot record');
  perform pg_temp.is_code(pg_temp.w(13, 'punch', jsonb_build_object('type', 'clock_in', 'employeeId', 'e0000000-0000-4000-8000-000000000001'), pg_temp.rid(11)), 'forbidden', 'a schedule administrator cannot record attendance');
  perform pg_temp.ok(not exists (select 1 from dps_att.attendance_events where employee_id = 'e0000000-0000-4000-8000-000000000005' and source = 'self' and entered_by is null), 'every event has an actor');
end $$;

-- ===================================================================== 5. immutability, even for the table owner
do $$ declare id1 uuid; begin
  select id into id1 from dps_att.attendance_events limit 1;
  perform pg_temp.raises(format('update dps_att.attendance_events set event_type = ''clock_in'' where id = %L', id1), '23001', 'events cannot be updated');
  perform pg_temp.raises(format('delete from dps_att.attendance_events where id = %L', id1), '23001', 'events cannot be deleted');
  perform pg_temp.raises('truncate dps_att.attendance_events', '0A000', 'events cannot be truncated (foreign key)');
  perform pg_temp.raises('truncate dps_att.audit_events', '23001', 'audit cannot be truncated (trigger)');
  perform pg_temp.raises('truncate dps_att.presence_evidence_refs', '23001', 'evidence cannot be truncated (trigger)');
  perform pg_temp.raises('update dps_att.presence_evidence_refs set status = ''simulated_available''', '23001', 'evidence cannot be updated');
  perform pg_temp.raises('delete from dps_att.schedule_versions', '23001', 'schedule history cannot be deleted');
  perform pg_temp.raises('update dps_att.policy_versions set grace_late_minutes = 99', '23001', 'policy history cannot be updated');
  perform pg_temp.raises('delete from dps_att.approval_decisions', '23001', 'decisions cannot be deleted');
  perform pg_temp.raises('update dps_att.audit_events set outcome = ''x''', '23001', 'audit cannot be updated');
  perform pg_temp.raises('delete from dps_att.daily_calculations', '23001', 'calculations cannot be deleted');
  perform pg_temp.raises('delete from dps_att.monthly_periods', '23001', 'finalization cannot be reopened');
  perform pg_temp.raises('update dps_att.monthly_summary_versions set reason = ''x''', '23001', 'summary revisions cannot be updated');
  perform pg_temp.raises('delete from dps_att.requests', '', 'requests cannot be deleted');
end $$;

-- ===================================================================== 6. requests: lifecycle, separation of duties, finalized months
create temp table rq(k text primary key, id uuid, v int);
do $$ declare r jsonb; leave_id uuid; begin
  r := pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-12-21', 'toDate', '2026-12-22', 'leaveType', 'casual', 'reason', 'SYNTHETIC reason'), pg_temp.rid(20));
  perform pg_temp.ok(r #>> '{request,state}' = 'pending' and (r #>> '{request,version}')::int = 1, 'leave request is created pending');
  insert into rq values ('leave', (r #>> '{request,id}')::uuid, 1);
  perform pg_temp.ok((pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-12-21', 'toDate', '2026-12-22', 'leaveType', 'casual', 'reason', 'SYNTHETIC reason'), pg_temp.rid(20)) ->> 'replayed')::boolean, 'a retried request is a replay');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-12-22', 'leaveType', 'casual'), pg_temp.rid(21)), 'conflict', 'overlapping open requests are refused');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-09-10', 'leaveType', 'casual'), pg_temp.rid(22)), 'conflict', 'a request inside a finalized month is refused');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'correction', 'fromDate', '2026-12-01', 'correctionEventType', 'clock_out', 'proposedAt', '2026-12-01T14:00:00+05:30'), pg_temp.rid(23)), 'validation_failed', 'a correction past its deadline is refused');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'correction', 'fromDate', '2026-12-11', 'correctionEventType', 'clock_out', 'proposedAt', '2026-12-30T14:00:00+05:30'), pg_temp.rid(24)), 'validation_failed', 'a correction cannot be proposed for the future');
  perform pg_temp.is_code(pg_temp.w(18, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-12-28', 'leaveType', 'casual'), pg_temp.rid(25)), 'forbidden', 'a product administrator has no requests');
  -- the person deciding must be allowed and must not be the requester
  perform pg_temp.is_code(pg_temp.w(10, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(30)), 'forbidden', 'a colleague in another department cannot decide');
  perform pg_temp.is_code(pg_temp.w(7, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(31)), 'forbidden', 'the requester cannot approve their own request');
  perform pg_temp.is_code(pg_temp.w(14, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(32)), 'forbidden', 'leadership cannot approve (open institutional question)');
  perform pg_temp.is_code(pg_temp.w(13, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(33)), 'forbidden', 'a schedule administrator cannot approve');
  perform pg_temp.is_code(pg_temp.w(19, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(34)), 'forbidden', 'HR of another campus cannot approve');
  perform pg_temp.is_code(pg_temp.w(11, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'reject', 'expectedVersion', 1), pg_temp.rid(35)), 'validation_failed', 'rejection needs a reason');
  -- the reviewer is also an employee (E6): deactivate the reviewer grant and the decision is refused
  update dps_att.role_grants set active = false where uid = 'a0000000-0000-4000-8000-000000000011';
  perform pg_temp.is_code(pg_temp.w(11, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(36)), 'forbidden', 'a deactivated reviewer cannot decide');
  update dps_att.role_grants set active = true where uid = 'a0000000-0000-4000-8000-000000000011';
  r := pg_temp.w(11, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(37));
  perform pg_temp.ok(r #>> '{request,state}' = 'approved' and (r #>> '{request,version}')::int = 2, 'the department reviewer approves');
  perform pg_temp.ok((pg_temp.w(11, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(37)) ->> 'replayed')::boolean, 'a duplicate approval is a replay');
  perform pg_temp.is_code(pg_temp.w(12, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'approve', 'expectedVersion', 1), pg_temp.rid(38)), 'conflict', 'a competing second approval conflicts on the stale version');
  perform pg_temp.ok((select count(*) from dps_att.approval_decisions where request_id = (select id from rq where k = 'leave')) = 1, 'exactly one decision row exists');
  perform pg_temp.is_code(pg_temp.w(7, 'cancel_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'expectedVersion', 2)), 'conflict', 'an approved request cannot be cancelled by the employee');
  perform pg_temp.is_code(pg_temp.w(12, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'revoke', 'expectedVersion', 2), pg_temp.rid(39)), 'validation_failed', 'revocation needs a reason');
  r := pg_temp.w(12, 'decide_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'decision', 'revoke', 'reason', 'SYNTHETIC revoke', 'expectedVersion', 2), pg_temp.rid(40));
  perform pg_temp.ok(r #>> '{request,state}' = 'revoked', 'an approved request can be revoked and keeps its history');
  perform pg_temp.raises(format('update dps_att.requests set state = ''pending'' where id = %L', (select id from rq where k = 'leave')), '', 'a revoked request cannot reopen');
  perform pg_temp.raises(format('update dps_att.requests set from_date = ''2026-12-01'' where id = %L', (select id from rq where k = 'leave')), '', 'request content is immutable');
  -- pending then cancel by the owner
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'on_duty', 'fromDate', '2026-12-28', 'dutyType', 'training'), pg_temp.rid(42)), 'validation_failed', 'a missing reason is a validation error, not a crash');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', 'not-a-date', 'reason', 'x'), pg_temp.rid(43)), 'validation_failed', 'a malformed date is a validation error');
  r := pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'on_duty', 'fromDate', '2026-12-28', 'dutyType', 'training', 'reason', 'SYNTHETIC duty'), pg_temp.rid(41));
  r := pg_temp.w(7, 'cancel_request', jsonb_build_object('requestId', r #>> '{request,id}', 'expectedVersion', 1));
  perform pg_temp.ok(r #>> '{request,state}' = 'cancelled', 'the owner cancels a pending request');
  perform pg_temp.is_code(pg_temp.w(10, 'cancel_request', jsonb_build_object('requestId', (select id from rq where k = 'leave'), 'expectedVersion', 3)), 'not_found', 'nobody else can cancel it');
  -- visibility of requests
  perform pg_temp.ok(jsonb_array_length(pg_temp.r(10, 'list_requests', '{"from":"2026-10-01","to":"2026-10-31"}') -> 'requests') >= 1 and not exists (select 1 from jsonb_array_elements(pg_temp.r(10, 'list_requests', '{"from":"2026-12-01","to":"2026-12-31"}') -> 'requests') q where q ->> 'id' = (select id::text from rq where k = 'leave')), 'an employee sees only their own requests');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(pg_temp.r(11, 'list_requests', '{"from":"2026-12-01","to":"2026-12-31"}') -> 'requests') q where q ->> 'id' = (select id::text from rq where k = 'leave')), 'the department reviewer sees the department request');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(pg_temp.r(19, 'list_requests', '{"from":"2026-12-01","to":"2026-12-31"}') -> 'requests') q where q ->> 'id' = (select id::text from rq where k = 'leave')), 'HR of another campus does not');
end $$;

-- ===================================================================== 7. schedules: ownership, scope, conflicts, optimistic version
create temp table sc(k text primary key, id uuid, v int);
do $$
declare
  c1 constant uuid := 'c0000000-0000-4000-8000-000000000001'; e3 constant uuid := 'e0000000-0000-4000-8000-000000000003'; e7 constant uuid := 'e0000000-0000-4000-8000-000000000007';
  ver constant jsonb := '{"effectiveFrom":"2026-12-20","dayKind":"work","weekdays":[1,2,3,4,5],"shifts":[{"start":"09:00","end":"17:00"}]}';
  r jsonb;
begin
  perform pg_temp.is_code(pg_temp.w(12, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC x', 'version', ver)), 'forbidden', 'HR cannot edit schedules');
  perform pg_temp.is_code(pg_temp.w(11, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC x', 'version', ver)), 'forbidden', 'a department reviewer cannot edit schedules');
  perform pg_temp.is_code(pg_temp.w(14, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC x', 'version', ver)), 'forbidden', 'leadership cannot edit schedules');
  perform pg_temp.is_code(pg_temp.w(19, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC x', 'version', ver)), 'forbidden', 'another campus cannot edit schedules');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e7, 'name', 'SYNTHETIC x', 'version', ver)), 'validation_failed', 'a schedule cannot target an employee of another campus');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'department', 'name', 'SYNTHETIC x', 'version', ver)), 'validation_failed', 'a department schedule needs a department');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'override', 'employeeId', e3, 'name', 'SYNTHETIC x', 'version', ver)), 'validation_failed', 'an override needs an end date');
  r := pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC support shift', 'version', ver));
  perform pg_temp.ok(r #>> '{schedule,versionNo}' = '1' and (r #>> '{schedule,version}')::int = 1, 'schedule admin creates a schedule');
  insert into sc values ('emp', (r #>> '{schedule,id}')::uuid, 1);
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC overlap',
    'version', ver || '{"effectiveFrom":"2026-12-25"}')), 'conflict', 'same-level overlap is refused at save time');
  r := pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC disjoint',
    'version', ver || '{"effectiveFrom":"2026-11-01","effectiveTo":"2026-11-30","weekdays":[6]}'));
  perform pg_temp.ok(r #>> '{schedule,versionNo}' = '1', 'a disjoint range at the same level is accepted');
  r := pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC other weekdays',
    'version', ver || '{"effectiveFrom":"2026-12-20","weekdays":[6,7]}'));
  perform pg_temp.ok(r ? 'schedule', 'overlap is judged on weekdays too: disjoint weekdays are accepted');
  -- optimistic version
  perform pg_temp.is_code(pg_temp.w(13, 'save_schedule_version', jsonb_build_object('definitionId', (select id from sc where k = 'emp'), 'expectedVersion', 7, 'version', ver || '{"effectiveFrom":"2027-02-01"}')), 'conflict', 'a stale edit is refused');
  perform pg_temp.is_code(pg_temp.w(13, 'save_schedule_version', jsonb_build_object('definitionId', (select id from sc where k = 'emp'), 'expectedVersion', 1, 'version', ver || '{"effectiveFrom":"2026-12-20"}')), 'conflict', 'a new version must start after the current one');
  r := pg_temp.w(13, 'save_schedule_version', jsonb_build_object('definitionId', (select id from sc where k = 'emp'), 'expectedVersion', 1, 'version', ver || '{"effectiveFrom":"2027-02-01","shifts":[{"start":"10:00","end":"18:00"}]}'));
  perform pg_temp.ok(r #>> '{schedule,versionNo}' = '2' and (r #>> '{schedule,version}')::int = 2, 'a new version is appended');
  perform pg_temp.is_code(pg_temp.w(13, 'save_schedule_version', jsonb_build_object('definitionId', (select id from sc where k = 'emp'), 'expectedVersion', 1, 'version', ver || '{"effectiveFrom":"2027-03-01"}')), 'conflict', 'the second of two simultaneous editors loses');
  perform pg_temp.ok((select count(*) from dps_att.schedule_versions where definition_id = (select id from sc where k = 'emp')) = 2, 'the earlier version is preserved, so history is not rewritten');
  perform pg_temp.ok(exists (select 1 from jsonb_array_elements(pg_temp.r(13, 'list_schedules', jsonb_build_object('campusId', c1)) -> 'schedules') s where s ->> 'id' = (select id::text from sc where k = 'emp') and jsonb_array_length(s -> 'versions') = 2 and s #>> '{versions,0,versionNo}' = '1'), 'history is listed with every version');
  -- event schedule: assignees only
  r := pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'event', 'name', 'SYNTHETIC event', 'employeeIds', jsonb_build_array(e3),
    'version', '{"effectiveFrom":"2026-12-19","effectiveTo":"2026-12-19","dayKind":"work","shifts":[{"start":"09:00","end":"13:00"}]}'::jsonb));
  perform pg_temp.ok(r ? 'schedule' and (select count(*) from dps_att.schedule_event_assignees where definition_id = (r #>> '{schedule,id}')::uuid) = 1, 'event schedule keeps its assignees separately');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'event', 'name', 'SYNTHETIC event', 'employeeIds', jsonb_build_array(e7),
    'version', '{"effectiveFrom":"2026-12-19","effectiveTo":"2026-12-19","dayKind":"work","shifts":[]}'::jsonb)), 'validation_failed', 'event assignees must belong to the campus');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'event', 'name', 'SYNTHETIC event', 'employeeIds', '[]'::jsonb,
    'version', '{"effectiveFrom":"2026-12-19","effectiveTo":"2026-12-19","dayKind":"work","shifts":[]}'::jsonb)), 'validation_failed', 'an event needs at least one assignee');
  perform pg_temp.raises('update dps_att.schedule_versions set day_kind = ''off''', '23001', 'a stored schedule version cannot change');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'employee', 'employeeId', e3, 'name', 'SYNTHETIC bad',
    'version', ver || '{"shifts":[{"start":"25:00","end":"17:00"}],"effectiveFrom":"2027-06-01"}')), 'validation_failed', 'an impossible time is refused');
  -- policy and holidays
  r := pg_temp.w(12, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2027-01-01","expectedVersionNo":1,"graceLateMinutes":15,"earlyDepartureMinutes":15,"halfDayThresholdMinutes":240,"minWorkingMinutes":360,"correctionDeadlineDays":7,"absenceEvaluationMinutes":120,"missingClockoutReviewMinutes":120}');
  perform pg_temp.ok(r #>> '{policy,versionNo}' = '2' and (r #>> '{policy,synthetic}')::boolean, 'HR saves a policy version, marked synthetic in a synthetic deployment');
  perform pg_temp.is_code(pg_temp.w(12, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2027-02-01","expectedVersionNo":1,"graceLateMinutes":5}'), 'conflict', 'a stale policy edit is refused');
  perform pg_temp.is_code(pg_temp.w(12, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2026-12-01","expectedVersionNo":2}'), 'conflict', 'a policy cannot start before the current one');
  perform pg_temp.is_code(pg_temp.w(13, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2027-03-01","expectedVersionNo":2}'), 'forbidden', 'a schedule administrator cannot edit policy');
  perform pg_temp.is_code(pg_temp.w(19, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2027-03-01","expectedVersionNo":2}'), 'forbidden', 'another campus cannot edit policy');
  perform pg_temp.is_code(pg_temp.w(18, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2027-03-01","expectedVersionNo":2}'), 'forbidden', 'the product administrator cannot edit policy');
  r := pg_temp.w(19, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000002","effectiveFrom":"2026-12-01","expectedVersionNo":0}');
  perform pg_temp.ok(r #>> '{policy,versionNo}' = '1', 'a campus with no policy can acquire its own (unknown values stay null)');
  perform pg_temp.ok((select grace_late_minutes from dps_att.policy_versions where campus_id = 'c0000000-0000-4000-8000-000000000002') is null, 'unspecified policy values are stored as unknown, never defaulted');
  perform pg_temp.is_code(pg_temp.w(12, 'save_holiday', '{"campusId":"c0000000-0000-4000-8000-000000000001","date":"2026-12-25","name":"SYNTHETIC holiday"}'), 'forbidden', 'HR cannot edit the calendar');
  perform pg_temp.ok(pg_temp.w(13, 'save_holiday', '{"campusId":"c0000000-0000-4000-8000-000000000001","date":"2026-12-25","name":"SYNTHETIC holiday"}') ? 'holiday', 'the schedule administrator saves a holiday');
end $$;

-- ===================================================================== 8. calculations, monthly finalization, amendment
do $$
declare
  c1 constant uuid := 'c0000000-0000-4000-8000-000000000001'; e1 constant uuid := 'e0000000-0000-4000-8000-000000000001';
  base constant jsonb := '{"employeeId":"e0000000-0000-4000-8000-000000000001","presenceState":"present","reviewRequired":false,"flags":["late_arrival"],"result":{"s":1},"engineVersion":"att-policy-1","inputDigest":"1111111111111111111111111111111111111111111111111111111111111111"}';
  r jsonb;
begin
  perform pg_temp.is_code(pg_temp.w(11, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}'), 'forbidden', 'a department reviewer cannot record calculations');
  perform pg_temp.is_code(pg_temp.w(14, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}'), 'forbidden', 'leadership cannot record calculations');
  perform pg_temp.is_code(pg_temp.w(19, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}'), 'forbidden', 'another campus cannot record calculations');
  perform pg_temp.is_code(pg_temp.w(12, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2027-12-01T00:00:00Z"}'), 'validation_failed', 'a calculation cannot be stamped in the future');
  perform pg_temp.is_code(pg_temp.w(12, 'record_calculation', (base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}') || '{"presenceState":"teleported"}'), 'validation_failed', 'an unknown presence state is refused');
  -- separation of duties: a person holding the HR grant cannot record or amend a calculation about themselves
  insert into dps_att.role_grants(uid, role, campus_id, display_name) values ('a0000000-0000-4000-8000-000000000007', 'hr_reviewer', c1, 'SYNTHETIC teacher who is also HR');
  perform pg_temp.is_code(pg_temp.w(7, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}'), 'forbidden', 'HR cannot record a calculation about their own attendance');
  delete from dps_att.role_grants where uid = 'a0000000-0000-4000-8000-000000000007' and role = 'hr_reviewer';
  r := pg_temp.w(12, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-01T00:00:00Z"}');
  perform pg_temp.ok(r #>> '{calculation,calcNo}' = '1' and r #>> '{calculation,kind}' = 'calculated', 'HR records a calculation snapshot');
  r := pg_temp.w(12, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z","presenceState":"absent"}');
  perform pg_temp.ok(r #>> '{calculation,calcNo}' = '2', 'a recalculation is a new row; the previous one stays');
  perform pg_temp.ok((select count(*) from dps_att.daily_calculations where employee_id = e1 and work_date = '2026-10-12') = 2, 'both calculations are retained');
  perform pg_temp.is_code(pg_temp.w(12, 'amend_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z","reason":"SYNTHETIC reason text"}'), 'conflict', 'an amendment is only for a finalized month');
  -- evidence-derived flags are visible only to those who may see evidence (leadership may not)
  perform pg_temp.w(12, 'record_calculation', (base || '{"workDate":"2026-10-14","referenceTime":"2026-12-02T00:00:00Z"}') || '{"employeeId":"e0000000-0000-4000-8000-000000000003","flags":["late_arrival","evidence_location_unavailable"]}');
  perform pg_temp.ok(pg_temp.r(12, 'list_calculations', '{"from":"2026-10-14","to":"2026-10-14"}') #>> '{calculations,0,flags}' like '%evidence_location_unavailable%', 'HR sees the evidence flag');
  perform pg_temp.ok(pg_temp.r(14, 'list_calculations', '{"from":"2026-10-14","to":"2026-10-14"}') #>> '{calculations,0,flags}' = '["late_arrival"]', 'leadership sees the calculation without the evidence flag');
  perform pg_temp.is_code(pg_temp.w(12, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-12-01"}'), 'validation_failed', 'an incomplete month cannot be finalized');
  perform pg_temp.is_code(pg_temp.w(12, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-15"}'), 'validation_failed', 'a month must be the first day');
  perform pg_temp.is_code(pg_temp.w(11, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}'), 'forbidden', 'a department reviewer cannot finalize');
  perform pg_temp.is_code(pg_temp.w(14, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}'), 'forbidden', 'leadership cannot finalize');
  perform pg_temp.is_code(pg_temp.w(19, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}'), 'forbidden', 'another campus cannot finalize');
  perform pg_temp.is_code(pg_temp.w(13, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}'), 'forbidden', 'a schedule administrator cannot finalize');
  perform pg_temp.is_code(pg_temp.w(18, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}'), 'forbidden', 'the product administrator cannot finalize');
  -- October holds unresolved items (pending correction, missing clock-out): finalization must say so
  r := pg_temp.w(12, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01"}');
  perform pg_temp.is_code(r, 'conflict', 'finalization refuses while unresolved items remain');
  perform pg_temp.ok(r #>> '{error,message}' ~ 'Unresolved items remain: [1-9]', 'the refusal states how many items remain');
  perform pg_temp.ok(not exists (select 1 from dps_att.monthly_periods where month = '2026-10-01'), 'a refused finalization leaves nothing behind');
  r := pg_temp.w(12, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01","acknowledgeUnresolved":true}');
  perform pg_temp.ok((r ->> 'finalized')::boolean and (r ->> 'unresolvedAcknowledged')::int > 0, 'HR can finalize with the unresolved count explicitly acknowledged');
  perform pg_temp.is_code(pg_temp.w(12, 'finalize_month', '{"campusId":"c0000000-0000-4000-8000-000000000001","month":"2026-10-01","acknowledgeUnresolved":true}'), 'conflict', 'a month cannot be finalized twice');
  perform pg_temp.ok((select count(*) from dps_att.monthly_summary_versions where month = '2026-10-01' and kind = 'finalized' and revision = 1) >= 6, 'a summary revision exists for every employee of the campus');
  -- nothing can reach back into a finalized month
  perform pg_temp.is_code(pg_temp.w(12, 'record_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z"}'), 'conflict', 'a normal calculation is refused in a finalized month');
  perform pg_temp.raises('insert into dps_att.attendance_events(employee_id, campus_id, department_id, event_type, work_date, source, entered_by, client_request_id, request_fingerprint, occurred_at)
    values (''e0000000-0000-4000-8000-000000000001'', ''c0000000-0000-4000-8000-000000000001'', ''d0000000-0000-4000-8000-000000000011'', ''clock_in'', ''2026-10-20'', ''self'', null, gen_random_uuid(), ''x'', ''2026-10-20T04:00:00Z'')', '', 'an event cannot be inserted into a finalized month');
  perform pg_temp.is_code(pg_temp.w(7, 'create_request', jsonb_build_object('kind', 'leave', 'fromDate', '2026-10-28', 'leaveType', 'casual', 'reason', 'SYNTHETIC late'), pg_temp.rid(60)), 'conflict', 'no request can be filed into a finalized month');
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c1, 'kind', 'default', 'name', 'SYNTHETIC reach', 'version', '{"effectiveFrom":"2026-10-20","dayKind":"work","shifts":[]}'::jsonb)), 'conflict', 'a schedule change cannot reach into a finalized month');
  perform pg_temp.is_code(pg_temp.w(13, 'save_holiday', '{"campusId":"c0000000-0000-4000-8000-000000000001","date":"2026-10-20","name":"SYNTHETIC"}'), 'conflict', 'a holiday cannot be added to a finalized month');
  perform pg_temp.is_code(pg_temp.w(12, 'save_policy_version', '{"campusId":"c0000000-0000-4000-8000-000000000001","effectiveFrom":"2026-10-20","expectedVersionNo":2}'), 'conflict', 'a policy cannot reach into a finalized month');
  perform pg_temp.raises('update dps_att.requests set state = ''revoked'' where from_date = ''2026-10-13''', '', 'a request inside a finalized month cannot change state');
  -- amendment: HR only, reason mandatory, and it appends rather than overwrites
  perform pg_temp.is_code(pg_temp.w(12, 'amend_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z"}'), 'validation_failed', 'an amendment needs a reason');
  perform pg_temp.is_code(pg_temp.w(11, 'amend_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z","reason":"SYNTHETIC reason text"}'), 'forbidden', 'a department reviewer cannot amend');
  r := pg_temp.w(12, 'amend_calculation', base || '{"workDate":"2026-10-12","referenceTime":"2026-12-02T00:00:00Z","reason":"SYNTHETIC correction after review"}');
  perform pg_temp.ok(r #>> '{calculation,kind}' = 'amended' and r #>> '{calculation,calcNo}' = '3', 'HR amends; the earlier calculations are retained');
  perform pg_temp.ok((select max(revision) from dps_att.monthly_summary_versions where month = '2026-10-01' and employee_id = e1) = 2
    and (select supersedes_id from dps_att.monthly_summary_versions where month = '2026-10-01' and employee_id = e1 and revision = 2) = (select id from dps_att.monthly_summary_versions where month = '2026-10-01' and employee_id = e1 and revision = 1), 'an amendment appends a summary revision that supersedes the finalized one');
  perform pg_temp.ok((select count(*) from dps_att.monthly_summary_versions where month = '2026-10-01' and employee_id = e1) = 2, 'the finalized summary is still there');
  r := pg_temp.r(12, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-10-01'));
  perform pg_temp.ok((r #>> '{finalized}') is not null and jsonb_array_length(r -> 'summaries') >= 6, 'HR reads the month with its summaries');
  perform pg_temp.is_code(pg_temp.r(11, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-10-01')), 'forbidden', 'a department reviewer cannot read months');
  perform pg_temp.ok(pg_temp.r(14, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-10-01')) ? 'summaries', 'leadership reads the month');
  -- the audit trail records denials and successes
  perform pg_temp.ok(exists (select 1 from dps_att.audit_events where outcome like 'denied:forbidden%') and exists (select 1 from dps_att.audit_events where action = 'finalize_month' and outcome = 'ok'), 'denials and successes are both audited');
  perform pg_temp.ok(not exists (select 1 from dps_att.audit_events where action ~* 'secret|token|password'), 'the audit trail names no credential');
end $$;

select 'att.sql: all assertions passed' as result;
rollback;
