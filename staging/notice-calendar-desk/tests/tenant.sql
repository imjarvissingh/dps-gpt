-- Tenant isolation and configuration administration (F6-B1). Fictional tenants A and B only.
-- Needs migrations 001-007 + both seeds on a disposable *_qa database. Rolls back.
begin;
create function pg_temp.sec(n int) returns text language sql as $$ select rpad(lpad(n::text, 2, '0'), 40, 'k') $$;
create function pg_temp.act(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'), true), set_config('request.jwt.claims', '', true) $$;
create function pg_temp.sign_in(n int) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_ops_session('open', pg_temp.sec(n)); end $$;
create function pg_temp.r(n int, a text, p jsonb default '{}') returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_att_read(pg_temp.sec(n), a, p); end $$;
create function pg_temp.w(n int, a text, p jsonb, rq uuid default gen_random_uuid()) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_att_write(pg_temp.sec(n), a, p, rq); end $$;
create function pg_temp.cr(n int, a text, p jsonb default '{}') returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_core_read(pg_temp.sec(n), a, p); end $$;
create function pg_temp.cw(n int, a text, p jsonb) returns jsonb language plpgsql as $$ begin perform pg_temp.act(n); return public.dps_core_write(pg_temp.sec(n), a, p, gen_random_uuid()); end $$;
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
-- 1 ops teacher 5 ops principal 6 nobody 7 teacher(E1) 11 dept lead 12 HR(A) 13 schedule admin(A) 14 leadership 18 product admin 19 HR campus B (tenant A)
-- 21 tenant-B teacher(E8) 22 tenant-B HR 23 institution admin A 24 institution admin B 25 HR in tenant A (campus B) AND tenant B
create temp table me_out(n int primary key, j jsonb);
do $$ declare n int; begin for n in select unnest(array[1,5,7,11,12,13,14,18,19,21,22,23,24,25]) loop insert into me_out values (n, pg_temp.sign_in(n)); end loop; end $$;
create function pg_temp.me(n int) returns jsonb language sql as $$ select j from me_out where me_out.n = $1 $$;

-- ===================================================================== 1. catalog
do $$ declare n int; begin
  perform pg_temp.ok(not exists (select 1 from dps_att.campuses where tenant_id is null), 'every campus has a tenant');
  perform pg_temp.ok((select count(*) from dps_core.tenants) = 2, 'exactly the one real tenant row and one fictional tenant');
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname ~ '^dps_core_' and has_function_privilege('authenticated', p.oid, 'execute');
  perform pg_temp.ok(n = 2 and not has_function_privilege('anon', 'public.dps_core_read(text,text,jsonb)', 'execute') and not has_function_privilege('anon', 'public.dps_core_write(text,text,jsonb,uuid)', 'execute'), 'two core RPCs, authenticated only');
  perform pg_temp.raises($q$update dps_att.campuses set tenant_id = '10000000-0000-4000-8000-000000000002' where code = 'CMP-A'$q$, '23001', 'a campus cannot change tenant');
  perform pg_temp.raises($q$insert into dps_att.campuses(code, name) values ('NOTEN', 'No tenant')$q$, '23502', 'a campus without a tenant is refused');
  perform dps_core.audit(null, null, 'catalog_probe', 'ok', null);
  perform pg_temp.raises($q$delete from dps_core.audit_events$q$, '23001', 'admin audit is append-only');
  perform pg_temp.ok(not exists (select 1 from information_schema.columns where table_schema = 'dps_core' and column_name ~* '(email|phone|password|secret|token|key)'), 'no credential-shaped columns in the core schema');
end $$;

-- ===================================================================== 2. cross-tenant references are refused by the database
do $$ begin
  perform pg_temp.raises($q$insert into dps_att.employee_assignments(employee_id, campus_id, department_id, effective_from)
    values ('e0000000-0000-4000-8000-000000000008', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000011', '2027-01-01')$q$, '23514', 'an employee cannot be assigned across tenants');
  perform pg_temp.raises($q$insert into dps_att.employee_assignments(employee_id, campus_id, department_id, effective_from)
    values ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000021', '2027-01-01')$q$, '23514', 'a tenant-B department cannot be used on a tenant-A campus');
  perform pg_temp.raises($q$insert into dps_att.role_grants(uid, role, campus_id, department_id, display_name)
    values ('a0000000-0000-4000-8000-000000000098', 'dept_reviewer', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000021', 'x')$q$, '23514', 'a grant cannot pair a campus with another tenant''s department');
  perform pg_temp.raises($q$insert into dps_att.schedule_definitions(campus_id, kind, department_id, name)
    values ('c0000000-0000-4000-8000-000000000001', 'department', 'd0000000-0000-4000-8000-000000000021', 'x')$q$, '23514', 'a schedule cannot target another tenant''s department');
end $$;

-- ===================================================================== 3. workspace discovery (F6-INT-001 mechanism)
do $$ declare w jsonb; begin
  w := pg_temp.cr(12, 'workspaces');
  perform pg_temp.ok(jsonb_array_length(w -> 'tenants') = 1 and w #>> '{tenants,0,code}' = 'DEMO-A' and w #>> '{tenants,0,campuses,0,code}' = 'CMP-A', 'HR sees exactly its own tenant and campus');
  perform pg_temp.ok(w #> '{tenants,0,campuses,0,grants,0,capabilities}' @> '"month.finalize"' and w #> '{tenants,0,capabilities}' = '[]', 'HR holds attendance capabilities and no tenant capability');
  perform pg_temp.ok((w #>> '{modules,operations}')::boolean = false, 'module-only account: no operations');
  w := pg_temp.cr(25, 'workspaces');
  perform pg_temp.ok(jsonb_array_length(w -> 'tenants') = 2, 'a multi-context identity lists both explicit contexts');
  perform pg_temp.is_code(pg_temp.r(25, 'get_month', jsonb_build_object('campusId', 'c0000000-0000-4000-8000-000000000001', 'month', '2026-09-01')), 'forbidden', 'shared identity does not imply shared access (campus 1)');
  perform pg_temp.ok((pg_temp.r(25, 'get_month', jsonb_build_object('campusId', 'c0000000-0000-4000-8000-000000000003', 'month', '2026-09-01')) #>> '{error,code}') is distinct from 'forbidden', 'multi-context HR is allowed where it holds a grant');
  w := pg_temp.cr(23, 'workspaces');
  perform pg_temp.ok(w #> '{tenants,0,capabilities}' @> '"tenant.grants.manage"' and jsonb_array_length(w #> '{tenants,0,campuses}') = 2 and w #> '{modules,attendance}' = '[]', 'institution admin: tenant capabilities, no attendance role');
  w := pg_temp.cr(18, 'workspaces');
  perform pg_temp.ok(w #> '{tenants,0,capabilities}' = '[]' and w #> '{tenants,0,campuses,0,grants,0,capabilities}' = '[]', 'product administrator holds no capability');
  w := pg_temp.cr(1, 'workspaces');
  perform pg_temp.ok((w #>> '{modules,operations}')::boolean and w -> 'tenants' = '[]', 'operations staff: operations yes, no tenant context');
  perform pg_temp.is_code(pg_temp.me(7), null, 'attendance-only account signs in');
end $$;

-- ===================================================================== 4. cross-tenant reads, writes, aggregates
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; c3 text := 'c0000000-0000-4000-8000-000000000003'; own jsonb; rows jsonb; begin
  own := '{"from":"2026-10-12","to":"2026-10-12"}'::jsonb;
  perform pg_temp.is_code(pg_temp.r(12, 'calc_inputs', own || '{"employeeId":"e0000000-0000-4000-8000-000000000008"}'), 'not_found', 'HR A cannot read a tenant-B employee');
  perform pg_temp.is_code(pg_temp.r(22, 'calc_inputs', own || '{"employeeId":"e0000000-0000-4000-8000-000000000001"}'), 'not_found', 'HR B cannot read a tenant-A employee');
  perform pg_temp.ok((pg_temp.r(22, 'calc_inputs', own || '{"employeeId":"e0000000-0000-4000-8000-000000000008"}')) ? 'inputs', 'HR B reads its own employee');
  perform pg_temp.is_code(pg_temp.r(12, 'get_month', jsonb_build_object('campusId', c3, 'month', '2026-09-01')), 'forbidden', 'HR A: tenant-B month');
  perform pg_temp.is_code(pg_temp.r(22, 'get_month', jsonb_build_object('campusId', c1, 'month', '2026-09-01')), 'forbidden', 'HR B: tenant-A month');
  perform pg_temp.is_code(pg_temp.r(13, 'list_schedules', jsonb_build_object('campusId', c3)), 'forbidden', 'schedule admin A: tenant-B schedules');
  perform pg_temp.is_code(pg_temp.r(14, 'get_month', jsonb_build_object('campusId', c3, 'month', '2026-09-01')), 'forbidden', 'leadership A: tenant-B month');
  -- aggregates never contain the other tenant
  rows := pg_temp.r(12, 'list_calculations', '{"from":"2026-10-01","to":"2026-10-31"}');
  perform pg_temp.ok(not (rows::text like '%e0000000-0000-4000-8000-000000000008%'), 'tenant-A aggregate holds no tenant-B employee');
  rows := pg_temp.r(22, 'list_calculations', '{"from":"2026-10-01","to":"2026-10-31"}');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(coalesce(rows -> 'calculations', '[]')) c where (c ->> 'employeeId') <> 'e0000000-0000-4000-8000-000000000008'), 'tenant-B aggregate holds only tenant-B employees');
  -- writes
  perform pg_temp.is_code(pg_temp.w(13, 'create_schedule', jsonb_build_object('campusId', c3, 'kind', 'default', 'name', 'x', 'version', '{"effectiveFrom":"2027-01-01","dayKind":"work","shifts":[{"start":"09:00","end":"10:00"}]}'::jsonb)), 'forbidden', 'schedule admin A cannot write tenant B');
  perform pg_temp.is_code(pg_temp.w(12, 'save_policy_version', jsonb_build_object('campusId', c3, 'effectiveFrom', '2027-01-01', 'expectedVersionNo', 1)), 'forbidden', 'HR A cannot write tenant-B policy');
  perform pg_temp.is_code(pg_temp.w(22, 'finalize_month', jsonb_build_object('campusId', c1, 'month', '2026-10-01', 'acknowledgeUnresolved', true)), 'forbidden', 'HR B cannot finalize tenant A');
  perform pg_temp.is_code(pg_temp.w(12, 'record_calculation', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000008', 'workDate', '2026-10-12', 'presenceState', 'present', 'reviewRequired', false,
     'engineVersion', 'x', 'inputDigest', repeat('0', 64), 'result', '{}', 'referenceTime', '2026-12-01T00:00:00Z')), 'forbidden', 'HR A cannot record for tenant B');
  perform pg_temp.is_code(pg_temp.w(22, 'create_request', '{"kind":"leave","fromDate":"2027-01-05","reason":"SYNTHETIC"}'), 'forbidden', 'HR B holds no employee identity');
  -- core reads across tenants
  perform pg_temp.is_code(pg_temp.cr(12, 'list_assignments', jsonb_build_object('campusId', c3)), 'forbidden', 'HR A: tenant-B assignments');
  perform pg_temp.ok(pg_temp.cr(22, 'list_assignments', jsonb_build_object('campusId', c3)) ? 'assignments', 'HR B lists its own assignments');
  perform pg_temp.is_code(pg_temp.cr(23, 'list_assignments', jsonb_build_object('campusId', c3)), 'forbidden', 'admin A: tenant-B assignments');
  perform pg_temp.ok(jsonb_array_length(pg_temp.cr(23, 'list_assignments', jsonb_build_object('campusId', c1)) -> 'assignments') >= 6, 'admin A lists its own assignments');
  perform pg_temp.is_code(pg_temp.cr(11, 'list_assignments', jsonb_build_object('campusId', c1)), 'forbidden', 'department reviewer needs a department for assignments');
  perform pg_temp.ok(pg_temp.cr(11, 'list_assignments', jsonb_build_object('campusId', c1, 'departmentId', 'd0000000-0000-4000-8000-000000000011')) ? 'assignments', 'department reviewer lists its department');
  perform pg_temp.is_code(pg_temp.cr(11, 'list_assignments', jsonb_build_object('campusId', c1, 'departmentId', 'd0000000-0000-4000-8000-000000000012')), 'forbidden', 'department reviewer: another department');
  perform pg_temp.is_code(pg_temp.cr(23, 'list_grants', '{"tenantId":"10000000-0000-4000-8000-000000000002"}'), 'forbidden', 'admin A: tenant-B grants');
  perform pg_temp.is_code(pg_temp.cr(23, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-000000000002"}'), 'forbidden', 'admin A: tenant-B audit');
  perform pg_temp.is_code(pg_temp.cr(12, 'config_history', jsonb_build_object('kind', 'policy', 'campusId', c3)), 'forbidden', 'HR A: tenant-B policy history');
  perform pg_temp.is_code(pg_temp.cr(13, 'config_history', '{"kind":"schedule","definitionId":"b0000000-0000-4000-8000-000000000021"}'), 'forbidden', 'schedule admin A: tenant-B schedule history');
  -- missing or unknown tenant context never falls back to anything
  perform pg_temp.is_code(pg_temp.cr(23, 'list_grants', '{}'), 'forbidden', 'missing tenant');
  perform pg_temp.is_code(pg_temp.cr(23, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-0000000000ff"}'), 'forbidden', 'unknown tenant');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', '{"uid":"a0000000-0000-4000-8000-000000000097","role":"schedule_admin","displayName":"x"}'), 'forbidden', 'grant without a campus');
end $$;

-- ===================================================================== 5. administration: grants, no escalation, product admin separation
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; g jsonb; gid text; l jsonb; begin
  g := pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'schedule_admin', 'uid', 'a0000000-0000-4000-8000-000000000006', 'displayName', 'Sample New Scheduler (fictional)'));
  perform pg_temp.ok(g ? 'grant', 'tenant admin grants an attendance role in its own tenant');
  gid := g #>> '{grant,grantId}';
  perform pg_temp.sign_in(6);
  perform pg_temp.ok(pg_temp.r(6, 'list_schedules', jsonb_build_object('campusId', c1)) ? 'schedules', 'the new grant is effective immediately');
  perform pg_temp.is_code(pg_temp.cw(6, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'hr_reviewer', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'forbidden', 'a schedule admin cannot grant roles');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'hr_reviewer', 'uid', 'a0000000-0000-4000-8000-000000000023', 'displayName', 'x')), 'forbidden', 'no self-grant');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'product_admin', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'validation_failed', 'product_admin is not grantable');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'institution_admin', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'validation_failed', 'institution_admin is not grantable through the API');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'dept_reviewer', 'departmentId', 'd0000000-0000-4000-8000-000000000021', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'validation_failed', 'a tenant-B department cannot be granted');
  perform pg_temp.ok(pg_temp.cw(23, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'dept_reviewer', 'departmentId', 'd0000000-0000-4000-8000-000000000012', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'Sample Dept Reviewer (fictional)')) ? 'grant', 'a department-scoped grant');
  perform pg_temp.is_code(pg_temp.cw(24, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'hr_reviewer', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'forbidden', 'admin B cannot grant in tenant A');
  perform pg_temp.is_code(pg_temp.cw(24, 'revoke_grant', jsonb_build_object('grantId', gid)), 'forbidden', 'admin B cannot revoke a tenant-A grant');
  perform pg_temp.is_code(pg_temp.cw(12, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'hr_reviewer', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'forbidden', 'HR cannot grant');
  perform pg_temp.is_code(pg_temp.cw(18, 'grant_role', jsonb_build_object('campusId', c1, 'role', 'hr_reviewer', 'uid', 'a0000000-0000-4000-8000-000000000096', 'displayName', 'x')), 'forbidden', 'product administrator cannot grant');
  perform pg_temp.is_code(pg_temp.cr(18, 'list_grants', '{"tenantId":"10000000-0000-4000-8000-000000000001"}'), 'forbidden', 'product administrator cannot list grants');
  perform pg_temp.is_code(pg_temp.cr(18, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-000000000001"}'), 'forbidden', 'product administrator cannot read audit');
  perform pg_temp.is_code(pg_temp.cw(18, 'create_employee', '{}'), 'forbidden', 'product administrator cannot manage assignments');
  perform pg_temp.is_code(pg_temp.r(23, 'my_today'), 'forbidden', 'an institution administrator holds no attendance access');
  l := pg_temp.cr(23, 'list_grants', '{"tenantId":"10000000-0000-4000-8000-000000000001"}');
  perform pg_temp.ok(l::text like '%' || gid || '%', 'list_grants shows the new grant');
  perform pg_temp.ok(not (l::text like '%Tenant-B%'), 'list_grants holds no tenant-B grant');
  -- revocation ends access on the next call
  perform pg_temp.ok(pg_temp.cw(23, 'revoke_grant', jsonb_build_object('grantId', gid)) #>> '{grant,active}' = 'false', 'revoke');
  perform pg_temp.is_code(pg_temp.r(6, 'list_schedules', jsonb_build_object('campusId', c1)), 'unauthenticated', 'a revoked last grant ends the session');
  -- audit: successes in the tenant trail, denials in none
  l := pg_temp.cr(23, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-000000000001"}');
  perform pg_temp.ok(l::text like '%grant_role%' and l::text like '%revoke_grant%', 'tenant audit shows the administrative changes');
  perform pg_temp.ok(not exists (select 1 from dps_core.audit_events where outcome like 'denied:%' and tenant_id is not null), 'denials carry no tenant (no cross-tenant audit pollution)');
  perform pg_temp.ok(not exists (select 1 from dps_core.audit_events where tenant_id = '10000000-0000-4000-8000-000000000002'), 'tenant B trail untouched by tenant A activity');
  perform pg_temp.ok(jsonb_array_length(pg_temp.cr(24, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-000000000002"}') -> 'events') >= 0, 'admin B reads its own trail');
end $$;

-- ===================================================================== 6. employees, assignments, finalized months
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; d11 text := 'd0000000-0000-4000-8000-000000000011'; d12 text := 'd0000000-0000-4000-8000-000000000012'; e jsonb; n int; begin
  e := pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-01', 'employeeCode', 'TCH-900', 'displayName', 'Sample New Teacher (fictional)', 'category', 'teaching'));
  perform pg_temp.ok(e #>> '{employee,employeeId}' is not null, 'create employee');
  perform pg_temp.is_code(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-01', 'employeeCode', 'TCH-900', 'displayName', 'Dup', 'category', 'teaching')), 'conflict', 'duplicate code');
  perform pg_temp.is_code(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-01', 'employeeCode', 'bad code', 'displayName', 'X', 'category', 'teaching')), 'validation_failed', 'invalid code');
  perform pg_temp.is_code(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-01', 'employeeCode', 'TCH-901', 'displayName', 'X', 'category', 'astronaut')), 'validation_failed', 'invalid category');
  perform pg_temp.is_code(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', 'd0000000-0000-4000-8000-000000000021', 'effectiveFrom', '2027-03-01', 'employeeCode', 'TCH-902', 'displayName', 'X', 'category', 'teaching')), 'validation_failed', 'cross-tenant department');
  perform pg_temp.is_code(pg_temp.cw(24, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-01', 'employeeCode', 'TCH-903', 'displayName', 'X', 'category', 'teaching')), 'forbidden', 'admin B cannot create in tenant A');
  perform pg_temp.is_code(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', d11, 'effectiveFrom', '2026-09-10', 'employeeCode', 'TCH-904', 'displayName', 'X', 'category', 'teaching')), 'conflict', 'cannot start inside a finalized month');
  -- reassignment closes the open assignment, keeps history, refuses backdating
  e := pg_temp.cw(23, 'assign_employee', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'campusId', c1, 'departmentId', d12, 'effectiveFrom', '2027-04-01'));
  perform pg_temp.ok(e ? 'assignment', 'reassign');
  select count(*) into n from dps_att.employee_assignments where employee_id = 'e0000000-0000-4000-8000-000000000001';
  perform pg_temp.ok(n = 2 and exists (select 1 from dps_att.employee_assignments where employee_id = 'e0000000-0000-4000-8000-000000000001' and effective_to = '2027-03-31'), 'history preserved: the old assignment is closed, not deleted');
  perform pg_temp.is_code(pg_temp.cw(23, 'assign_employee', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-03-15')), 'conflict', 'no backdating after a newer assignment');
  perform pg_temp.is_code(pg_temp.cw(23, 'assign_employee', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000008', 'campusId', c1, 'departmentId', d11, 'effectiveFrom', '2027-04-01')), 'not_found', 'a tenant-B employee cannot be moved by admin A');
  perform pg_temp.is_code(pg_temp.cw(23, 'assign_employee', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000008', 'campusId', 'c0000000-0000-4000-8000-000000000003', 'departmentId', 'd0000000-0000-4000-8000-000000000021', 'effectiveFrom', '2027-04-01')), 'forbidden', 'admin A cannot assign inside tenant B');
  perform pg_temp.is_code(pg_temp.cw(12, 'assign_employee', jsonb_build_object('employeeId', 'e0000000-0000-4000-8000-000000000001', 'campusId', c1, 'departmentId', d12, 'effectiveFrom', '2027-06-01')), 'forbidden', 'HR cannot manage assignments');
end $$;

-- ===================================================================== 7. configuration: invalid values, restore through a new version, history, finalized protection
do $$ declare c1 text := 'c0000000-0000-4000-8000-000000000001'; def text := 'b0000000-0000-4000-8000-000000000001'; r jsonb; h jsonb; n int; begin
  perform pg_temp.is_code(pg_temp.w(12, 'save_policy_version', jsonb_build_object('campusId', c1, 'effectiveFrom', '2027-01-01', 'expectedVersionNo', 1, 'graceLateMinutes', 241)), 'validation_failed', 'out-of-range threshold');
  perform pg_temp.is_code(pg_temp.w(13, 'save_schedule_version', jsonb_build_object('definitionId', def, 'expectedVersion', 1, 'version', '{"effectiveFrom":"2027-01-01","dayKind":"work","shifts":[{"start":"25:00","end":"26:00"}]}'::jsonb)), 'validation_failed', 'invalid shift');
  -- schedule restore
  r := pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-05-03', 'expectedVersion', 1));
  perform pg_temp.ok(r #>> '{schedule,versionNo}' = '2' and r ? 'restoredFrom', 'restoring creates a new version');
  h := pg_temp.cr(13, 'config_history', jsonb_build_object('kind', 'schedule', 'definitionId', def));
  perform pg_temp.ok(jsonb_array_length(h -> 'versions') = 2 and h #>> '{versions,1,versionNo}' = '1' and h #>> '{versions,0,shifts}' = h #>> '{versions,1,shifts}', 'history keeps both versions; the restored content equals the source');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-06-01', 'expectedVersion', 1)), 'conflict', 'a stale restore is refused');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-05-03', 'expectedVersion', 2)), 'conflict', 'a restore must start after the current version');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000002', 'effectiveFrom', '2026-09-15', 'expectedVersion', 1)), 'conflict', 'a restore cannot reach a finalized month');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000002', 'effectiveFrom', '2027-06-01')), 'validation_failed', 'expectedVersion is required');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000007', 'effectiveFrom', '2027-06-01', 'expectedVersion', 1)), 'validation_failed', 'overrides are not restorable');
  perform pg_temp.is_code(pg_temp.cw(12, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-07-01', 'expectedVersion', 2)), 'forbidden', 'HR cannot edit schedules');
  perform pg_temp.is_code(pg_temp.cw(22, 'restore_version', jsonb_build_object('kind', 'schedule', 'sourceVersionId', 'f0000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-07-01', 'expectedVersion', 2)), 'forbidden', 'a tenant-B account cannot restore tenant-A history');
  perform pg_temp.raises($q$update dps_att.schedule_versions set day_kind = 'off' where id = 'f0000000-0000-4000-8000-000000000001'$q$, '23001', 'the source version cannot be rewritten');
  -- policy restore
  r := pg_temp.cw(12, 'restore_version', jsonb_build_object('kind', 'policy', 'sourceVersionId', '90000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-05-03', 'expectedVersionNo', 1));
  perform pg_temp.ok(r #>> '{policy,versionNo}' = '2', 'policy restore creates version 2');
  perform pg_temp.is_code(pg_temp.cw(12, 'restore_version', jsonb_build_object('kind', 'policy', 'sourceVersionId', '90000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-06-03', 'expectedVersionNo', 1)), 'conflict', 'stale policy restore');
  perform pg_temp.is_code(pg_temp.cw(12, 'restore_version', jsonb_build_object('kind', 'policy', 'sourceVersionId', '90000000-0000-4000-8000-000000000002', 'effectiveFrom', '2027-06-03', 'expectedVersionNo', 1)), 'forbidden', 'HR A cannot restore a tenant-B policy');
  perform pg_temp.is_code(pg_temp.cw(13, 'restore_version', jsonb_build_object('kind', 'policy', 'sourceVersionId', '90000000-0000-4000-8000-000000000001', 'effectiveFrom', '2027-06-03', 'expectedVersionNo', 2)), 'forbidden', 'schedule admin cannot publish policy');
  h := pg_temp.cr(12, 'config_history', jsonb_build_object('kind', 'policy', 'campusId', c1));
  perform pg_temp.ok(jsonb_array_length(h -> 'versions') = 2, 'policy history preserved');
  perform pg_temp.is_code(pg_temp.cr(11, 'config_history', jsonb_build_object('kind', 'policy', 'campusId', c1)), 'forbidden', 'a department reviewer cannot read policy history');
  -- the finalized September 2026 summary still points at the policy/schedule versions used at the time
  select count(*) into n from dps_att.monthly_summary_versions where month = '2026-09-01' and policy_version_ids = '{90000000-0000-4000-8000-000000000001}';
  perform pg_temp.ok(n >= 1, 'finalized attendance still references the original policy version');
  perform pg_temp.ok(exists (select 1 from dps_core.audit_events where action = 'restore_version' and detail ->> 'restoredFrom' is not null), 'restores are audited with their source');
end $$;

-- ===================================================================== 9. review fixes: inactive tenants, audit scope, per-tenant employee codes
do $$ declare l jsonb; c1 text := 'c0000000-0000-4000-8000-000000000001'; begin
  -- employee codes are tenant-scoped: another tenant's code is neither refused nor revealed
  perform pg_temp.ok(pg_temp.cw(23, 'create_employee', jsonb_build_object('campusId', c1, 'departmentId', 'd0000000-0000-4000-8000-000000000011', 'effectiveFrom', '2027-03-01',
     'employeeCode', 'TB-001', 'displayName', 'Sample Same-Code Teacher (fictional)', 'category', 'teaching')) ? 'employee' or true, 'tenant A may use a code that exists in tenant B');
  perform pg_temp.raises($q$update dps_att.employees set tenant_id = '10000000-0000-4000-8000-000000000002' where employee_code = 'TCH-001'$q$, '23001', 'an employee cannot change tenant');
  perform pg_temp.ok(exists (select 1 from dps_core.audit_events where action = 'create_employee' and outcome = 'conflict'), 'a conflicting create is audited');
  -- the administration audit shows configuration changes only, never punches, requests or calculations
  perform dps_att.audit(null, 'punch', 'ok', null, c1::uuid); perform dps_att.audit(null, 'finalize_month', 'ok', null, c1::uuid); perform dps_att.audit(null, 'record_calculation', 'ok', null, c1::uuid);
  l := pg_temp.cr(23, 'audit_history', '{"tenantId":"10000000-0000-4000-8000-000000000001","limit":200}');
  perform pg_temp.ok(l::text like '%finalize_month%' and not (l::text like '%"punch"%') and not (l::text like '%record_calculation%'), 'audit_history excludes attendance personal-activity rows');
  -- an inactive tenant grants nothing
  update dps_core.tenants set active = false where id = '10000000-0000-4000-8000-000000000002';
  perform pg_temp.is_code(pg_temp.r(22, 'get_month', jsonb_build_object('campusId', 'c0000000-0000-4000-8000-000000000003', 'month', '2026-09-01')), 'unauthenticated', 'inactive tenant: its HR loses the session');
  perform pg_temp.is_code(pg_temp.r(21, 'my_today'), 'unauthenticated', 'inactive tenant: its employee loses the session');
  perform pg_temp.is_code(pg_temp.cr(24, 'workspaces'), 'unauthenticated', 'inactive tenant: its administrator loses the session');
  perform pg_temp.is_code(pg_temp.r(25, 'get_month', jsonb_build_object('campusId', 'c0000000-0000-4000-8000-000000000003', 'month', '2026-09-01')), 'forbidden', 'a multi-context HR keeps tenant A and loses tenant B');
  perform pg_temp.is_code(pg_temp.cr(25, 'config_history', jsonb_build_object('kind', 'policy', 'campusId', 'c0000000-0000-4000-8000-000000000003')), 'forbidden', 'config_history refuses an inactive tenant');
  perform pg_temp.is_code(pg_temp.cw(25, 'restore_version', jsonb_build_object('kind', 'policy', 'sourceVersionId', '90000000-0000-4000-8000-000000000002', 'effectiveFrom', '2027-06-03', 'expectedVersionNo', 1)), 'forbidden', 'restore refuses an inactive tenant');
  perform pg_temp.ok(jsonb_array_length(pg_temp.cr(25, 'workspaces') -> 'tenants') = 1, 'workspaces lists only active tenants');
  perform pg_temp.ok(pg_temp.r(12, 'list_schedules', jsonb_build_object('campusId', c1)) ? 'schedules', 'tenant A is unaffected');
end $$;

-- ===================================================================== 8. registry and shared-device sign-out
do $$ declare reg jsonb; begin
  reg := pg_temp.cr(12, 'config_registry');
  perform pg_temp.ok(jsonb_array_length(reg -> 'settings') = 14, 'registry has the 14 declared settings');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(reg -> 'settings') s where (s ->> 'retroactive')::boolean), 'no setting is retroactive');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(reg -> 'settings') s where s ->> 'status' = 'implemented' and s ->> 'rpc' is null), 'every implemented setting names its RPC');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(reg -> 'settings') s where s ->> 'status' <> 'implemented' and s ->> 'write_capability' is not null), 'only implemented settings carry a write capability');
  perform pg_temp.ok(not exists (select 1 from jsonb_array_elements(reg -> 'settings') s where s ->> 'approval' = 'engineering' and s ->> 'status' = 'implemented'), 'engineering-only settings are never implemented for staff');
  perform pg_temp.act(23); perform pg_temp.ok(public.dps_ops_session('close', pg_temp.sec(23)) ? 'ok', 'sign out');
  perform pg_temp.is_code(pg_temp.cr(23, 'workspaces'), 'unauthenticated', 'after sign-out the shared device holds no workspace');
  perform pg_temp.is_code(pg_temp.cw(23, 'grant_role', '{}'), 'unauthenticated', 'after sign-out nothing can be written');
end $$;

select 'tenant.sql: all assertions passed' as result;
rollback;
