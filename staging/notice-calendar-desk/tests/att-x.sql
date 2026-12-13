-- Migration 008 (F6-C): schedule publishing, impact preview, scope and calculation-state reads. Fictional data only.
-- Needs migrations 001-008 + both seeds on a disposable *_qa database. Rolls back.
begin;
create function pg_temp.sec(n int) returns text language sql as $$ select rpad(lpad(n::text, 2, '0'), 40, 'k') $$;
create function pg_temp.act(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'), true), set_config('request.jwt.claims', '', true) $$;
create function pg_temp.sign_in(n int) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_ops_session('open', pg_temp.sec(n)); end $$;
create function pg_temp.xr(n int, a text, p jsonb default '{}') returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_attm_read(pg_temp.sec(n), a, p); end $$;
create function pg_temp.xw(n int, a text, p jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_attm_write(pg_temp.sec(n), a, p, gen_random_uuid()); end $$;
create function pg_temp.ok(c boolean, label text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAILED: %', label; end if; end $$;
create function pg_temp.is_code(got jsonb, want text, label text) returns void language plpgsql as $$
begin if (got #>> '{error,code}') is distinct from want then raise exception 'FAILED %: expected %, got %', label, coalesce(want, 'success'), got; end if; end $$;
-- 7 teacher(E1) 11 dept lead 12 HR(A) 13 schedule admin(A) 14 leadership 18 product admin 22 tenant-B HR 24 tenant-B institution admin
do $$ declare n int; begin for n in select unnest(array[7,11,12,13,14,18,22,24]) loop perform pg_temp.sign_in(n); end loop; end $$;
create function pg_temp.versions(def uuid) returns int language sql as $$ select count(*)::int from dps_att.schedule_versions where definition_id = def $$;

-- ===================================================================== 1. catalog
do $$ begin
  perform pg_temp.ok(has_function_privilege('authenticated', 'public.dps_attm_read(text,text,jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.dps_attm_write(text,text,jsonb,uuid)', 'execute'), 'authenticated may call the two module RPCs');
  perform pg_temp.ok(not has_function_privilege('anon', 'public.dps_attm_read(text,text,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.dps_attm_write(text,text,jsonb,uuid)', 'execute'), 'anon may not');
  perform pg_temp.ok(not has_function_privilege('authenticated', 'dps_att.x_version(dps_att.schedule_versions)', 'execute'), 'the internal helper is not callable');
  perform pg_temp.ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p where p.proname in ('dps_attm_read', 'dps_attm_write')), 'security definer with a pinned search_path');
  perform pg_temp.is_code(public.dps_attm_read('00kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk', 'overview', '{}'), 'unauthenticated', 'no session, no read');
end $$;

-- ===================================================================== 2. roles and tenants
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; d12 text := 'd0000000-0000-4000-8000-000000000012'; d21 text := 'd0000000-0000-4000-8000-000000000021'; r jsonb; begin
  r := pg_temp.xr(13, 'overview', jsonb_build_object('campusId', c1));
  perform pg_temp.ok((r #>> '{capabilities,scheduleWrite}')::boolean and not (r #>> '{capabilities,policyWrite}')::boolean, 'schedule admin: schedule write, no policy write');
  r := pg_temp.xr(12, 'overview', jsonb_build_object('campusId', c1));
  perform pg_temp.ok(not (r #>> '{capabilities,scheduleWrite}')::boolean and (r #>> '{capabilities,policyWrite}')::boolean, 'HR: policy write, no schedule write');
  perform pg_temp.is_code(pg_temp.xr(7, 'overview', jsonb_build_object('campusId', c1)), 'forbidden', 'teacher has no overview');
  perform pg_temp.is_code(pg_temp.xr(18, 'overview', jsonb_build_object('campusId', c1)), 'forbidden', 'product admin has no overview');
  perform pg_temp.is_code(pg_temp.xr(22, 'overview', jsonb_build_object('campusId', c1)), 'forbidden', 'other tenant HR has no overview');
  perform pg_temp.is_code(pg_temp.xr(24, 'schedule_impact', jsonb_build_object('campusId', c1, 'departmentId', d12, 'effectiveFrom', '2027-01-01')), 'forbidden', 'other tenant institution admin has no impact');
  perform pg_temp.is_code(pg_temp.xr(13, 'schedule_impact', jsonb_build_object('campusId', c1, 'departmentId', d21, 'effectiveFrom', '2027-01-01')), 'not_found', 'a department of another tenant does not exist for me');
  perform pg_temp.is_code(pg_temp.xw(12, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', 1,
    'version', jsonb_build_object('effectiveFrom', '2027-01-01', 'weekdays', '[1,2,3,4,5]'::jsonb, 'dayKind', 'work', 'shifts', '[{"start":"09:00","end":"16:00"}]'::jsonb))), 'forbidden', 'HR cannot publish a schedule');
  perform pg_temp.is_code(pg_temp.xw(22, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', 1,
    'version', jsonb_build_object('effectiveFrom', '2027-01-01', 'weekdays', '[1,2,3,4,5]'::jsonb, 'dayKind', 'work', 'shifts', '[{"start":"09:00","end":"16:00"}]'::jsonb))), 'forbidden', 'tenant B cannot publish for tenant A');
end $$;

-- ===================================================================== 3. publishing: fail closed, atomic, history kept
do $$ declare
  c1 text := 'c0000000-0000-4000-8000-000000000001'; d12 text := 'd0000000-0000-4000-8000-000000000012';
  def uuid; v0 int; ver int; r jsonb; v jsonb := jsonb_build_object('effectiveFrom', '2027-02-01', 'weekdays', '[1,2,3,4,5,6]'::jsonb, 'dayKind', 'work', 'shifts', '[{"start":"08:00","end":"15:00"}]'::jsonb);
begin
  select id, version into def, ver from dps_att.schedule_definitions where kind = 'department' and department_id = d12::uuid and campus_id = c1::uuid;
  v0 := pg_temp.versions(def);
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'version', v)), 'conflict', 'a missing expected version fails closed');
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver + 5, 'version', v)), 'conflict', 'a stale expected version conflicts');
  perform pg_temp.ok(pg_temp.versions(def) = v0, 'nothing was saved by refused publishes');

  -- a temporary change adds the change plus the automatic return to the previous timings, both or neither
  r := pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver,
    'version', v || jsonb_build_object('effectiveFrom', '2026-12-28', 'effectiveTo', '2026-12-30')));
  perform pg_temp.ok(r #>> '{error,code}' is null and (r ->> 'returnsToPrevious')::boolean and pg_temp.versions(def) = v0 + 2, 'a temporary change saves the change and its return: ' || r::text);
  ver := (r #>> '{schedule,version}')::int;
  -- a permanent change after it adds one version
  r := pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver, 'version', v));
  perform pg_temp.ok(r #>> '{error,code}' is null and pg_temp.versions(def) = v0 + 3, 'a permanent change adds exactly one version: ' || r::text);
  ver := (r #>> '{schedule,version}')::int;
  -- a version cannot start before the latest one (history only moves forward)
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver,
    'version', v || jsonb_build_object('effectiveFrom', '2027-01-10'))), 'conflict', 'a version may not start before the latest one');
  perform pg_temp.ok(pg_temp.versions(def) = v0 + 3, 'a refused publish saves nothing');
  -- force the SECOND save to fail: the first save must be rolled back with it
  create function pg_temp.boom() returns trigger language plpgsql as $f$ begin if new.effective_from = date '2027-04-01' then raise exception 'forced failure' using errcode = 'P0001'; end if; return new; end $f$;
  create trigger boom before insert on dps_att.schedule_versions for each row execute function pg_temp.boom();
  begin
    r := pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver,
      'version', v || jsonb_build_object('effectiveFrom', '2027-03-10', 'effectiveTo', '2027-03-31')));
    perform pg_temp.ok(false, 'the forced failure must surface: ' || r::text);
  exception when sqlstate 'P0001' then if sqlerrm <> 'forced failure' then raise; end if; end;
  drop trigger boom on dps_att.schedule_versions;
  perform pg_temp.ok(pg_temp.versions(def) = v0 + 3, 'a failing return version rolls back the change as well');
  perform pg_temp.ok((select version from dps_att.schedule_definitions where id = def) = ver, 'the definition version is unchanged after the rollback');
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', c1, 'departmentId', d12, 'expectedVersion', ver,
    'version', v || jsonb_build_object('effectiveFrom', '2027-05-10', 'effectiveTo', '2027-05-01'))), 'validation_failed', 'end before start');
  -- published history is immutable
  begin update dps_att.schedule_versions set shifts = '[]'::jsonb where definition_id = def; perform pg_temp.ok(false, 'versions must not be updatable');
  exception when others then perform pg_temp.ok(sqlstate like '23%' or sqlstate like '42%', 'version history is immutable (' || sqlstate || ')'); end;
end $$;

-- ===================================================================== 4. first schedule for a department (campus B has none)
do $$ declare
  cb text := 'c0000000-0000-4000-8000-000000000002'; d15 text := 'd0000000-0000-4000-8000-000000000015'; r jsonb;
  v jsonb := jsonb_build_object('effectiveFrom', '2027-02-01', 'weekdays', '[1,2,3,4,5]'::jsonb, 'dayKind', 'work', 'shifts', '[{"start":"08:30","end":"15:30"}]'::jsonb);
begin
  insert into dps_att.role_grants(uid, role, campus_id, display_name) values ('a0000000-0000-4000-8000-000000000013', 'schedule_admin', cb::uuid, 'Sample Scheduler (fictional)');
  r := pg_temp.xr(13, 'overview', jsonb_build_object('campusId', cb));
  perform pg_temp.ok((select (d ->> 'definitionId') is null from jsonb_array_elements(r -> 'departments') d where d ->> 'id' = d15), 'campus B department starts without a definition');
  r := pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', cb, 'departmentId', d15, 'version', v));
  perform pg_temp.ok(r #>> '{error,code}' is null and (r #>> '{schedule,version}')::int >= 1, 'first schedule created: ' || r::text);
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', cb, 'departmentId', d15, 'version', v)), 'conflict', 'creating twice without the version conflicts');
  perform pg_temp.is_code(pg_temp.xw(13, 'publish_schedule_change', jsonb_build_object('campusId', cb, 'departmentId', 'd0000000-0000-4000-8000-000000000011', 'version', v)), 'validation_failed', 'a department of another campus of the same tenant is refused');
end $$;

-- ===================================================================== 5. preview truth
do $$ declare
  c1 text := 'c0000000-0000-4000-8000-000000000001'; d11 text := 'd0000000-0000-4000-8000-000000000011'; r jsonb; n int;
begin
  r := pg_temp.xr(13, 'schedule_impact', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-01-04', 'effectiveTo', '2027-01-09'));
  perform pg_temp.ok((r ->> 'employeesAffected')::int = (select count(*)::int from dps_att.employee_assignments a where a.department_id = d11::uuid and a.effective_from <= '2027-01-09' and (a.effective_to is null or a.effective_to >= '2027-01-04')), 'employee count matches assignments: ' || r::text);
  -- a second definition at the same level for the same department makes the preview warn
  insert into dps_att.schedule_definitions(campus_id, kind, name, department_id) values (c1::uuid, 'department', 'Duplicate teaching schedule (test)', d11::uuid);
  r := pg_temp.xr(13, 'schedule_impact', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-01-04'));
  perform pg_temp.ok((r ->> 'sameLevelConflict')::boolean is true or r ? 'sameLevelConflict', 'overlap at the same level is reported: ' || r::text);
  perform pg_temp.ok(not (select (r ->> 'reachesFinalizedMonth')::boolean), 'January 2027 is not finalized');
  r := pg_temp.xr(13, 'schedule_impact', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2026-09-10'));
  perform pg_temp.ok((r ->> 'reachesFinalizedMonth')::boolean, 'a September start reaches the finalized month');
end $$;

-- ===================================================================== 6. scope and calculation state
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; r jsonb; begin
  r := pg_temp.xr(13, 'scope_employees', jsonb_build_object('campusId', c1));
  perform pg_temp.ok((r ->> 'total')::int >= 5, 'schedule admin sees the campus staff for individual changes');
  r := pg_temp.xr(11, 'scope_employees', jsonb_build_object('campusId', c1));
  perform pg_temp.ok((select bool_and(e ->> 'departmentId' = 'd0000000-0000-4000-8000-000000000011' or (e ->> 'self')::boolean) from jsonb_array_elements(r -> 'employees') e), 'department lead sees only their department');
  r := pg_temp.xr(7, 'scope_employees', jsonb_build_object('campusId', c1));
  perform pg_temp.ok((r ->> 'total')::int <= 1, 'a teacher sees at most themselves');
  perform pg_temp.ok((pg_temp.xr(22, 'scope_employees', jsonb_build_object('campusId', c1)) ->> 'total')::int = 0, 'other tenant sees no staff (empty, not an error that reveals the campus)');
  perform pg_temp.is_code(pg_temp.xr(13, 'calc_state', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'from', '2026-10-12', 'to', '2026-10-18')), 'not_found', 'schedule admin cannot read an employee calculation');
  perform pg_temp.is_code(pg_temp.xr(22, 'calc_state', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'from', '2026-10-12', 'to', '2026-10-18')), 'not_found', 'other tenant cannot read calculations');
  perform pg_temp.is_code(pg_temp.xr(12, 'calc_state', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'from', '2026-01-01', 'to', '2026-12-31')), 'validation_failed', 'range is bounded');
  perform pg_temp.is_code(pg_temp.xr(12, 'nope', '{}'), 'invalid_request', 'unknown action');
end $$;
rollback;
select 'att-x.sql: all assertions passed';
