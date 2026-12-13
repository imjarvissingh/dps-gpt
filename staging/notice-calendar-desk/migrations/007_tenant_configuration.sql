-- 007_tenant_configuration.sql (F6-B1): tenant boundary and configuration administration. Additive; 001-006 unchanged.
--
-- Isolation model, stated precisely:
--  * Attendance is tenant-isolated. Every attendance row and every attendance grant is bound to a campus,
--    and a campus now belongs to exactly one tenant (immutable). A department, an employee and a grant
--    can therefore never reach across tenants (enforced by triggers below, not by client input).
--    Multi-tenant operation stays disabled for them: this migration creates no second tenant and
--  * Authorization stays in SECURITY DEFINER functions with search_path = ''. Tables have RLS enabled with no
--    policy and no API privileges; RLS is defence in depth, the functions are the enforcement point.
--  * There is deliberately no platform role in data: creating a tenant or a tenant's first administrator is an
--    engineering operation. A platform operator therefore has no implicit access to institutional data.

create table dps_core.tenants (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9-]{2,16}$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  active boolean not null default true
);
insert into dps_core.tenants(id, code, name) values ('10000000-0000-4000-8000-000000000001', 'DEMO-A', 'Sample School');

-- Existing campuses all belong to the one existing institution. No default afterwards: a campus without a tenant is refused.
alter table dps_att.campuses add column tenant_id uuid references dps_core.tenants(id);
update dps_att.campuses set tenant_id = '10000000-0000-4000-8000-000000000001';
alter table dps_att.campuses alter column tenant_id set not null;
create index campuses_tenant on dps_att.campuses (tenant_id);
create function dps_core.campus_tenant_immutable() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tenant_id is distinct from old.tenant_id then raise exception 'a campus cannot change tenant' using errcode = '23001'; end if;
  return new;
end $$;
create trigger campus_tenant_immutable before update on dps_att.campuses for each row execute function dps_core.campus_tenant_immutable();

-- An employee belongs to exactly one tenant (immutable); codes are unique per tenant, so a code in one tenant says nothing about another.
alter table dps_att.employees add column tenant_id uuid references dps_core.tenants(id);
update dps_att.employees e set tenant_id = coalesce((select c.tenant_id from dps_att.employee_assignments a join dps_att.campuses c on c.id = a.campus_id
  where a.employee_id = e.id order by a.effective_from limit 1), '10000000-0000-4000-8000-000000000001');
alter table dps_att.employees alter column tenant_id set not null;
alter table dps_att.employees drop constraint employees_employee_code_key;
alter table dps_att.employees add constraint employees_tenant_code_key unique (tenant_id, employee_code);
create index employees_tenant on dps_att.employees (tenant_id);
create trigger employee_tenant_immutable before update on dps_att.employees for each row execute function dps_core.campus_tenant_immutable();

-- A department (a shared catalogue row in dps_ops) is usable by exactly one tenant for attendance.
create table dps_core.tenant_departments (
  department_id uuid primary key references dps_ops.departments(id),
  tenant_id uuid not null references dps_core.tenants(id)
);
insert into dps_core.tenant_departments(department_id, tenant_id) select id, '10000000-0000-4000-8000-000000000001' from dps_ops.departments;

create function dps_core.tenant_of_campus(p_campus uuid) returns uuid language sql stable set search_path = '' as $$
  select c.tenant_id from dps_att.campuses c join dps_core.tenants t on t.id = c.tenant_id where c.id = p_campus and t.active
$$;
create function dps_core.dept_in_tenant(p_dept uuid, p_campus uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from dps_core.tenant_departments td join dps_att.campuses c on c.tenant_id = td.tenant_id
                  where td.department_id = p_dept and c.id = p_campus)
$$;
-- Cross-tenant references are refused at write time (23514 is reported as validation_failed).
create function dps_core.tenant_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.department_id is not null and not dps_core.dept_in_tenant(new.department_id, new.campus_id) then
    raise exception 'department does not belong to the campus tenant' using errcode = '23514';
  end if;
  if tg_table_name = 'employee_assignments' then
    if (select e.tenant_id from dps_att.employees e where e.id = new.employee_id) is distinct from (select c.tenant_id from dps_att.campuses c where c.id = new.campus_id) then
      raise exception 'an employee belongs to one tenant' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger a0_tenant_guard before insert or update on dps_att.employee_assignments for each row execute function dps_core.tenant_guard();
create trigger a0_tenant_guard before insert or update on dps_att.schedule_definitions for each row execute function dps_core.tenant_guard();
create trigger a0_tenant_guard before insert or update on dps_att.role_grants for each row execute function dps_core.tenant_guard();

-- An inactive tenant grants nothing: the three shared attendance authorization primitives now require the campus's tenant to be active.
-- (Replaces dps_att.has_grant / my_roles / assignment_on from 006 with the same signatures; recorded as a frozen-core change in ADR-002.)
create or replace function dps_att.has_grant(u uuid, p_roles text[], p_campus uuid, p_dept uuid default null) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from dps_att.role_grants g join dps_att.campuses c on c.id = g.campus_id join dps_core.tenants t on t.id = c.tenant_id
    where g.uid = u and g.active and t.active and g.role = any(p_roles)
    and (g.expires_on is null or g.expires_on >= dps_ops.today())
    and g.campus_id = p_campus and (g.department_id is null or g.department_id = p_dept))
$$;
create or replace function dps_att.my_roles(u uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(distinct r order by r), '[]'::jsonb) from (
    select 'employee' as r from dps_att.employees e join dps_core.tenants t on t.id = e.tenant_id where e.uid = u and e.active and t.active
    union all select g.role from dps_att.role_grants g join dps_att.campuses c on c.id = g.campus_id join dps_core.tenants t on t.id = c.tenant_id
      where g.uid = u and g.active and t.active and (g.expires_on is null or g.expires_on >= dps_ops.today())) x
$$;
create or replace function dps_att.assignment_on(emp uuid, d date) returns dps_att.employee_assignments language sql stable set search_path = '' as $$
  select a.* from dps_att.employee_assignments a join dps_att.employees e on e.id = a.employee_id join dps_att.campuses c on c.id = a.campus_id
    join dps_core.tenants t on t.id = c.tenant_id
   where a.employee_id = emp and e.active and c.active and t.active and a.effective_from <= d and (a.effective_to is null or a.effective_to >= d) limit 1
$$;

-- Institution administrators: the only tenant-level role. Granted by engineering, never through the API (no escalation path).
create table dps_core.tenant_grants (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null,
  tenant_id uuid not null references dps_core.tenants(id),
  role text not null check (role in ('institution_admin')),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  active boolean not null default true,
  expires_on date,
  unique (uid, role, tenant_id)
);
create index tenant_grants_uid on dps_core.tenant_grants (uid) where active;

-- A tenant administrator is a valid session holder even with no attendance or operations role.
create or replace function dps_core.has_access(u uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id where m.uid = u and m.active and d.active)
      or dps_att.my_roles(u) <> '[]'::jsonb
      or exists (select 1 from dps_core.tenant_grants g join dps_core.tenants t on t.id = g.tenant_id
                  where g.uid = u and g.active and t.active and (g.expires_on is null or g.expires_on >= dps_ops.today()))
$$;

-- Tenant capabilities. Institution administrators manage structure and people assignments; they are NOT attendance
-- reviewers, HR, or evidence readers, and gain no attendance data access from this role.
create function dps_core.tcan(u uuid, cap text, p_tenant uuid) returns boolean language sql stable set search_path = '' as $$
  select coalesce(cap in ('tenant.grants.manage', 'tenant.assignments.manage', 'tenant.audit.read', 'tenant.config.read')
    and p_tenant is not null and exists (select 1 from dps_core.tenant_grants g join dps_core.tenants t on t.id = g.tenant_id
      where g.uid = u and g.active and t.active and g.tenant_id = p_tenant and g.role = 'institution_admin'
        and (g.expires_on is null or g.expires_on >= dps_ops.today())), false)
$$;

-- Administrative audit. Successes carry the tenant; denials carry none (a caller must not be able to write rows into another tenant's trail).
create table dps_core.audit_events (
  id bigint generated always as identity primary key,
  tenant_id uuid references dps_core.tenants(id),
  actor uuid, action text not null, outcome text not null, target_id uuid, detail jsonb,
  at timestamptz not null default statement_timestamp()
);
create index core_audit_tenant on dps_core.audit_events (tenant_id, id desc);
create trigger append_only before update or delete on dps_core.audit_events for each row execute function dps_core.append_only();
create trigger no_truncate before truncate on dps_core.audit_events for each statement execute function dps_core.append_only();
create function dps_core.audit(u uuid, p_tenant uuid, p_action text, p_outcome text, p_target uuid, p_detail jsonb default null) returns void
language sql volatile set search_path = '' as $$
  insert into dps_core.audit_events(tenant_id, actor, action, outcome, target_id, detail) values (p_tenant, u, left(p_action, 60), left(p_outcome, 60), p_target, p_detail)
$$;
create function dps_core.deny(u uuid, p_action text, p_code text, p_message text) returns jsonb language plpgsql volatile set search_path = '' as $$
begin perform dps_core.audit(u, null, p_action, 'denied:' || p_code, null); return dps_ops.err(p_code, p_message); end $$;

-- Configuration registry: engineering-owned catalogue of what an administrator may change, with its rules.
-- It describes; the capability checks live in the functions that serve each setting.
create table dps_core.config_registry (
  setting_id text primary key check (setting_id ~ '^[a-z]+(\.[a-z_]+)+$'),
  domain text not null, scope text not null check (scope in ('tenant', 'campus', 'department', 'employee', 'platform')),
  data_type text not null, constraints jsonb not null default '{}',
  read_capability text, write_capability text,
  approval text not null check (approval in ('routine', 'material', 'restricted', 'engineering')),
  effective_dating text not null check (effective_dating in ('effective_from', 'date', 'none')),
  versioning text not null check (versioning in ('append_only_versions', 'overwrite', 'none')),
  sensitivity text not null check (sensitivity in ('low', 'personnel', 'restricted')),
  retroactive boolean not null,  -- may it change an already calculated or finalized result? never true here
  audit text not null, rpc text,
  status text not null check (status in ('implemented', 'contract_only', 'engineering_only')),
  note text
);
insert into dps_core.config_registry values
 ('org.employee_record', 'organization', 'campus', 'record', '{"employeeCode":"^[A-Z0-9-]{2,24}$","category":["teaching","administration","support","transport"]}', 'tenant.assignments.manage | campus.read', 'tenant.assignments.manage', 'routine', 'effective_from', 'none', 'personnel', false, 'core.audit_events', 'dps_core_write.create_employee', 'implemented', 'Login linking is an identity-provider task (contract-only).'),
 ('org.department_assignment', 'organization', 'campus', 'record', '{"department":"must belong to the campus tenant","oneOpenAssignment":true}', 'tenant.assignments.manage | campus.read | dept.read', 'tenant.assignments.manage', 'routine', 'effective_from', 'append_only_versions', 'personnel', false, 'core.audit_events', 'dps_core_write.assign_employee', 'implemented', 'Cannot start inside a finalized month.'),
 ('org.department', 'organization', 'tenant', 'record', '{}', null, null, 'engineering', 'none', 'none', 'low', false, 'none', null, 'engineering_only', 'Departments are a shared dps_ops catalogue; a tenant-scoped department editor is contract-only.'),
 ('org.approval_responsibility', 'organization', 'campus', 'grant', '{"roles":["dept_reviewer","hr_reviewer","schedule_admin","leadership_reviewer"],"notGrantable":["institution_admin","product_admin"],"noSelfGrant":true}', 'tenant.grants.manage', 'tenant.grants.manage', 'restricted', 'none', 'none', 'restricted', false, 'core.audit_events', 'dps_core_write.grant_role | revoke_grant', 'implemented', 'Per-request-type approver routing is contract-only.'),
 ('attendance.schedule.standing', 'attendance', 'department', 'schedule_version', '{"dayKind":["work","off"],"shifts":"max 3","weekdays":"1..7"}', 'schedule.read', 'schedule.write', 'routine', 'effective_from', 'append_only_versions', 'low', false, 'att.audit_events', 'dps_att_write.create_schedule | save_schedule_version | dps_core_write.restore_version', 'implemented', 'Default, department and employee levels.'),
 ('attendance.schedule.override', 'attendance', 'employee', 'schedule_version', '{"endDateRequired":true}', 'schedule.read', 'schedule.write', 'routine', 'effective_from', 'append_only_versions', 'low', false, 'att.audit_events', 'dps_att_write.create_schedule | save_schedule_version', 'implemented', 'Override and event levels; restore applies to standing schedules only.'),
 ('attendance.calendar.holiday', 'attendance', 'campus', 'date', '{"nameMax":120}', 'schedule.read', 'schedule.write', 'routine', 'date', 'overwrite', 'low', false, 'att.audit_events', 'dps_att_write.save_holiday', 'implemented', 'Holiday removal is contract-only.'),
 ('attendance.policy.thresholds', 'attendance', 'campus', 'policy_version', '{"graceLateMinutes":"0..240","earlyDepartureMinutes":"0..240","halfDayThresholdMinutes":"0..1440","minWorkingMinutes":"0..1440","correctionDeadlineDays":"0..90","absenceEvaluationMinutes":"0..1440","missingClockoutReviewMinutes":"0..2880"}', 'campus.read', 'policy.write', 'material', 'effective_from', 'append_only_versions', 'low', false, 'att.audit_events', 'dps_att_write.save_policy_version | dps_core_write.restore_version', 'implemented', 'A second-person approval step for material changes is contract-only; values are institutional decisions.'),
 ('attendance.leave_categories', 'attendance', 'tenant', 'enum_set', '{}', null, null, 'material', 'effective_from', 'append_only_versions', 'low', false, 'core.audit_events', null, 'contract_only', 'Leave types are a database enum today.'),
 ('platform.module_availability', 'platform', 'tenant', 'flag', '{"attendance":"dps_att.settings"}', null, null, 'engineering', 'none', 'overwrite', 'restricted', false, 'none', null, 'engineering_only', 'Never exposed to school staff.'),
 ('notifications.preferences', 'notifications', 'tenant', 'record', '{}', null, null, 'routine', 'none', 'overwrite', 'low', false, 'core.audit_events', null, 'contract_only', 'Extension point.'),
 ('public.school_information', 'public_knowledge', 'tenant', 'document', '{}', null, null, 'material', 'effective_from', 'append_only_versions', 'low', false, 'core.audit_events', null, 'contract_only', 'Public knowledge is not tenant-aware.'),
 ('branding.identity', 'branding', 'tenant', 'record', '{}', null, null, 'material', 'effective_from', 'append_only_versions', 'low', false, 'core.audit_events', null, 'contract_only', 'Extension point.'),
 ('privacy.retention', 'privacy', 'tenant', 'policy', '{}', null, null, 'restricted', 'effective_from', 'append_only_versions', 'restricted', false, 'core.audit_events', null, 'contract_only', 'Needs a signed institutional retention policy first.');

-- ---------------------------------------------------------------- dps_core_read
create function public.dps_core_read(p_session text, p_action text, p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  today date := dps_ops.today();
  tid uuid; cid uuid; did uuid; lim integer; res jsonb; knd text;
  caps constant text[] := array['dept.read','campus.read','request.decide','assisted.punch','evidence.read','schedule.read','schedule.write','policy.write','calc.record','month.read','month.finalize'];
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;

  -- Workspace discovery: what this identity may open. Never takes a tenant from the client.
  if p_action = 'workspaces' then
    return jsonb_build_object(
      'userId', u,
      'modules', jsonb_build_object(
        'operations', exists (select 1 from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id where m.uid = u and m.active and d.active),
        'attendance', dps_att.my_roles(u)),
      'tenants', coalesce((select jsonb_agg(jsonb_build_object(
          'tenantId', t.id, 'code', t.code, 'name', t.name,
          'roles', (select coalesce(jsonb_agg(g.role), '[]') from dps_core.tenant_grants g where g.uid = u and g.tenant_id = t.id and g.active and (g.expires_on is null or g.expires_on >= today)),
          'capabilities', (select coalesce(jsonb_agg(c), '[]') from unnest(array['tenant.grants.manage','tenant.assignments.manage','tenant.audit.read','tenant.config.read']) c where dps_core.tcan(u, c, t.id)),
          'campuses', (select coalesce(jsonb_agg(jsonb_build_object(
              'campusId', c.id, 'code', c.code, 'name', c.name,
              'employee', exists (select 1 from dps_att.employees e where e.uid = u and e.active and (dps_att.assignment_on(e.id, today)).campus_id = c.id),
              'grants', (select coalesce(jsonb_agg(jsonb_build_object('role', g.role, 'departmentId', g.department_id,
                    'capabilities', (select coalesce(jsonb_agg(k), '[]') from unnest(caps) k where dps_att.can(u, k, c.id, g.department_id)))), '[]')
                  from dps_att.role_grants g where g.uid = u and g.campus_id = c.id and g.active and (g.expires_on is null or g.expires_on >= today))
            ) order by c.code), '[]')
            from dps_att.campuses c where c.tenant_id = t.id and c.active and (
              dps_core.tcan(u, 'tenant.config.read', t.id)
              or exists (select 1 from dps_att.role_grants g where g.uid = u and g.campus_id = c.id and g.active and (g.expires_on is null or g.expires_on >= today))
              or exists (select 1 from dps_att.employees e join dps_att.employee_assignments a on a.employee_id = e.id
                          where e.uid = u and e.active and a.campus_id = c.id and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today))))
        ) order by t.name)
        from dps_core.tenants t where t.active and (
          dps_core.tcan(u, 'tenant.config.read', t.id)
          or exists (select 1 from dps_att.role_grants g join dps_att.campuses c on c.id = g.campus_id where g.uid = u and c.tenant_id = t.id and g.active and (g.expires_on is null or g.expires_on >= today))
          or exists (select 1 from dps_att.employees e join dps_att.employee_assignments a on a.employee_id = e.id join dps_att.campuses c on c.id = a.campus_id
                      where e.uid = u and e.active and c.tenant_id = t.id and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)))), '[]'));

  elsif p_action = 'config_registry' then
    return jsonb_build_object('settings', (select coalesce(jsonb_agg(to_jsonb(r) order by r.setting_id), '[]') from dps_core.config_registry r));

  elsif p_action = 'list_grants' then
    tid := (p ->> 'tenantId')::uuid;
    if not dps_core.tcan(u, 'tenant.grants.manage', tid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot manage grants.'); end if;
    return jsonb_build_object(
      'attendanceGrants', (select coalesce(jsonb_agg(jsonb_build_object('grantId', g.id, 'uid', g.uid, 'role', g.role, 'campusId', g.campus_id, 'departmentId', g.department_id,
          'displayName', g.display_name, 'active', g.active, 'expiresOn', g.expires_on) order by g.display_name, g.id), '[]')
          from dps_att.role_grants g join dps_att.campuses c on c.id = g.campus_id where c.tenant_id = tid),
      'tenantGrants', (select coalesce(jsonb_agg(jsonb_build_object('grantId', g.id, 'uid', g.uid, 'role', g.role, 'displayName', g.display_name, 'active', g.active) order by g.display_name), '[]')
          from dps_core.tenant_grants g where g.tenant_id = tid));

  elsif p_action = 'list_assignments' then
    cid := (p ->> 'campusId')::uuid; did := (p ->> 'departmentId')::uuid; tid := dps_core.tenant_of_campus(cid);
    if tid is null or not (dps_core.tcan(u, 'tenant.assignments.manage', tid) or dps_att.can(u, 'campus.read', cid)
        or (did is not null and dps_att.can(u, 'dept.read', cid, did))) then
      return dps_core.deny(u, p_action, 'forbidden', 'This account cannot list assignments.');
    end if;
    return jsonb_build_object('assignments', (select coalesce(jsonb_agg(jsonb_build_object('assignmentId', a.id, 'employeeId', e.id, 'employeeCode', e.employee_code,
        'displayName', e.display_name, 'category', e.category, 'departmentId', a.department_id, 'effectiveFrom', a.effective_from, 'effectiveTo', a.effective_to) order by e.display_name, a.effective_from), '[]')
      from (select * from dps_att.employee_assignments x where x.campus_id = cid and (did is null or x.department_id = did)
              and (coalesce((p ->> 'includeEnded')::boolean, false) or x.effective_to is null or x.effective_to >= today) order by x.effective_from limit 500) a
      join dps_att.employees e on e.id = a.employee_id));

  elsif p_action = 'config_history' then
    knd := p ->> 'kind';
    if knd = 'schedule' then
      select campus_id into cid from dps_att.schedule_definitions where id = (p ->> 'definitionId')::uuid;
      if cid is null or not dps_att.can(u, 'schedule.read', cid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot read schedule history.'); end if;
      return jsonb_build_object('versions', (select coalesce(jsonb_agg(jsonb_build_object('versionId', v.id, 'versionNo', v.version_no, 'effectiveFrom', v.effective_from, 'effectiveTo', v.effective_to,
          'weekdays', v.weekdays, 'dayKind', v.day_kind, 'shifts', v.shifts, 'graceLateMinutes', v.grace_late_minutes, 'earlyDepartureMinutes', v.early_departure_minutes,
          'halfDayThresholdMinutes', v.half_day_threshold_minutes, 'minWorkingMinutes', v.min_working_minutes, 'createdBy', v.created_by, 'createdAt', v.created_at) order by v.version_no desc), '[]')
          from dps_att.schedule_versions v where v.definition_id = (p ->> 'definitionId')::uuid));
    elsif knd = 'policy' then
      cid := (p ->> 'campusId')::uuid;
      if cid is null or not dps_att.can(u, 'campus.read', cid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot read policy history.'); end if;
      return jsonb_build_object('versions', (select coalesce(jsonb_agg(jsonb_build_object('versionId', v.id, 'versionNo', v.version_no, 'effectiveFrom', v.effective_from,
          'graceLateMinutes', v.grace_late_minutes, 'earlyDepartureMinutes', v.early_departure_minutes, 'halfDayThresholdMinutes', v.half_day_threshold_minutes,
          'minWorkingMinutes', v.min_working_minutes, 'correctionDeadlineDays', v.correction_deadline_days, 'absenceEvaluationMinutes', v.absence_evaluation_minutes,
          'missingClockoutReviewMinutes', v.missing_clockout_review_minutes, 'synthetic', v.synthetic, 'createdBy', v.created_by, 'createdAt', v.created_at) order by v.version_no desc), '[]')
          from dps_att.policy_versions v where v.campus_id = cid));
    end if;
    return dps_ops.err('validation_failed', 'Check the submitted values.');

  elsif p_action = 'audit_history' then
    tid := (p ->> 'tenantId')::uuid; lim := least(greatest(coalesce((p ->> 'limit')::integer, 100), 1), 200);
    if not dps_core.tcan(u, 'tenant.audit.read', tid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot read the audit history.'); end if;
    return jsonb_build_object('events', (select coalesce(jsonb_agg(to_jsonb(x) order by x.at desc), '[]') from (
      select * from (
        select 'admin' as source, a.at, a.actor, a.action, a.outcome, a.target_id as "targetId", a.detail from dps_core.audit_events a where a.tenant_id = tid
        union all
        select 'attendance', a.at, a.actor, a.action, a.outcome, a.target_id, null::jsonb from dps_att.audit_events a join dps_att.campuses c on c.id = a.campus_id
          where c.tenant_id = tid and a.action in ('create_schedule', 'save_schedule_version', 'save_policy_version', 'save_holiday', 'finalize_month')) y
      order by y.at desc limit lim) x));
  end if;
  return dps_ops.err('invalid_request', 'Unknown configuration operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

-- ---------------------------------------------------------------- dps_core_write
create function public.dps_core_write(p_session text, p_action text, p jsonb, p_request uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  tid uuid; cid uuid; did uuid; target uuid; emp uuid; from_d date; rl text; gid uuid; cur dps_att.employee_assignments; src_s dps_att.schedule_versions;
  src_p dps_att.policy_versions; def dps_att.schedule_definitions; res jsonb; new_id uuid; fut boolean;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;

  -- Grant an attendance role inside the administrator's own tenant. No self-grant; institution_admin and product_admin are never grantable.
  if p_action = 'grant_role' then
    cid := (p ->> 'campusId')::uuid; did := (p ->> 'departmentId')::uuid; rl := p ->> 'role'; target := (p ->> 'uid')::uuid; tid := dps_core.tenant_of_campus(cid);
    if tid is null or not dps_core.tcan(u, 'tenant.grants.manage', tid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot manage grants.'); end if;
    if rl not in ('dept_reviewer', 'hr_reviewer', 'schedule_admin', 'leadership_reviewer') or target is null or length(btrim(coalesce(p ->> 'displayName', ''))) not between 1 and 80
       or (rl = 'dept_reviewer') <> (did is not null) or (did is not null and not dps_core.dept_in_tenant(did, cid)) then
      return dps_ops.err('validation_failed', 'Check the submitted values.');
    end if;
    if target = u then return dps_core.deny(u, p_action, 'forbidden', 'You cannot grant a role to yourself.'); end if;
    perform pg_advisory_xact_lock(hashtext('core:grants:' || tid));
    insert into dps_att.role_grants(uid, role, campus_id, department_id, display_name, expires_on)
      values (target, rl, cid, did, btrim(p ->> 'displayName'), (p ->> 'expiresOn')::date)
      on conflict (uid, role, campus_id, department_id) do update set active = true, display_name = excluded.display_name, expires_on = excluded.expires_on
      returning id into gid;
    perform dps_core.audit(u, tid, p_action, 'ok', gid, jsonb_build_object('role', rl, 'campusId', cid, 'departmentId', did));
    return jsonb_build_object('grant', jsonb_build_object('grantId', gid, 'role', rl));

  elsif p_action = 'revoke_grant' then
    select g.id, c.tenant_id, g.role into gid, tid, rl from dps_att.role_grants g join dps_att.campuses c on c.id = g.campus_id where g.id = (p ->> 'grantId')::uuid;
    if gid is null or not dps_core.tcan(u, 'tenant.grants.manage', tid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot manage grants.'); end if;
    perform pg_advisory_xact_lock(hashtext('core:grants:' || tid));
    update dps_att.role_grants set active = false where id = gid;
    perform dps_core.audit(u, tid, p_action, 'ok', gid, jsonb_build_object('role', rl));
    return jsonb_build_object('grant', jsonb_build_object('grantId', gid, 'active', false));

  elsif p_action in ('create_employee', 'assign_employee') then
    cid := (p ->> 'campusId')::uuid; did := (p ->> 'departmentId')::uuid; from_d := (p ->> 'effectiveFrom')::date; tid := dps_core.tenant_of_campus(cid);
    if tid is null or not dps_core.tcan(u, 'tenant.assignments.manage', tid) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot manage assignments.'); end if;
    if did is null or from_d is null or not dps_core.dept_in_tenant(did, cid) then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
    if p_action = 'create_employee' then
      perform pg_advisory_xact_lock(hashtext('core:assign:' || tid));
      if dps_att.reaches_finalized(cid, from_d) then return dps_ops.err('conflict', 'That month is finalized. Assignments cannot reach back into it.'); end if;
      insert into dps_att.employees(tenant_id, employee_code, display_name, category) values (tid, p ->> 'employeeCode', btrim(p ->> 'displayName'), p ->> 'category') returning id into emp;
      insert into dps_att.employee_assignments(employee_id, campus_id, department_id, effective_from) values (emp, cid, did, from_d);
      perform dps_core.audit(u, tid, p_action, 'ok', emp, jsonb_build_object('campusId', cid, 'departmentId', did));
      return jsonb_build_object('employee', jsonb_build_object('employeeId', emp));
    end if;
    emp := (p ->> 'employeeId')::uuid;
    perform pg_advisory_xact_lock(hashtext('core:assign:' || tid));
    perform pg_advisory_xact_lock(hashtext('core:assign-emp:' || emp));
    -- An employee of another tenant is indistinguishable from a missing one; a person is never moved across tenants.
    if not exists (select 1 from dps_att.employees where id = emp and active and tenant_id = tid) then return dps_core.deny(u, p_action, 'not_found', 'Employee not found.'); end if;
    if dps_att.reaches_finalized(cid, from_d) then return dps_ops.err('conflict', 'That month is finalized. Assignments cannot reach back into it.'); end if;
    select * into cur from dps_att.employee_assignments where employee_id = emp and effective_to is null order by effective_from desc limit 1;
    select exists (select 1 from dps_att.employee_assignments where employee_id = emp and effective_from >= from_d) into fut;
    if fut then return dps_ops.err('conflict', 'A new assignment must start after the current one.'); end if;
    if cur.id is not null then
      if dps_att.reaches_finalized(cur.campus_id, from_d) then return dps_ops.err('conflict', 'That month is finalized. Assignments cannot reach back into it.'); end if;
      update dps_att.employee_assignments set effective_to = from_d - 1 where id = cur.id;
    end if;
    insert into dps_att.employee_assignments(employee_id, campus_id, department_id, effective_from) values (emp, cid, did, from_d) returning id into new_id;
    perform dps_core.audit(u, tid, p_action, 'ok', new_id, jsonb_build_object('employeeId', emp, 'campusId', cid, 'departmentId', did));
    return jsonb_build_object('assignment', jsonb_build_object('assignmentId', new_id), 'recalculateFrom', from_d);

  -- Restore = a NEW version copied from an earlier one. All checks (capability, optimistic lock, finalized month, same-level conflict,
  -- start-after-current) are those of the original save action, which this calls; history is never rewritten.
  elsif p_action = 'restore_version' then
    from_d := (p ->> 'effectiveFrom')::date;
    if p ->> 'kind' = 'schedule' then
      select * into src_s from dps_att.schedule_versions where id = (p ->> 'sourceVersionId')::uuid;
      select * into def from dps_att.schedule_definitions where id = src_s.definition_id;
      if def.id is null or not dps_att.can(u, 'schedule.write', def.campus_id) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot edit schedules.'); end if;
      if def.kind not in ('default', 'department', 'employee') or from_d is null or p ->> 'expectedVersion' is null then return dps_ops.err('validation_failed', 'Only standing schedules can be restored.'); end if;
      res := public.dps_att_write(p_session, 'save_schedule_version', jsonb_build_object('definitionId', def.id, 'expectedVersion', (p ->> 'expectedVersion')::integer,
        'version', jsonb_build_object('effectiveFrom', from_d, 'weekdays', to_jsonb(src_s.weekdays), 'dayKind', src_s.day_kind, 'shifts', src_s.shifts,
          'graceLateMinutes', src_s.grace_late_minutes, 'earlyDepartureMinutes', src_s.early_departure_minutes,
          'halfDayThresholdMinutes', src_s.half_day_threshold_minutes, 'minWorkingMinutes', src_s.min_working_minutes)), p_request);
      cid := def.campus_id; target := def.id;
    elsif p ->> 'kind' = 'policy' then
      select * into src_p from dps_att.policy_versions where id = (p ->> 'sourceVersionId')::uuid;
      if src_p.id is null or not dps_att.can(u, 'policy.write', src_p.campus_id) then return dps_core.deny(u, p_action, 'forbidden', 'This account cannot edit policy.'); end if;
      if from_d is null then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
      res := public.dps_att_write(p_session, 'save_policy_version', jsonb_build_object('campusId', src_p.campus_id, 'effectiveFrom', from_d,
        'expectedVersionNo', (p ->> 'expectedVersionNo')::integer, 'graceLateMinutes', src_p.grace_late_minutes, 'earlyDepartureMinutes', src_p.early_departure_minutes,
        'halfDayThresholdMinutes', src_p.half_day_threshold_minutes, 'minWorkingMinutes', src_p.min_working_minutes, 'correctionDeadlineDays', src_p.correction_deadline_days,
        'absenceEvaluationMinutes', src_p.absence_evaluation_minutes, 'missingClockoutReviewMinutes', src_p.missing_clockout_review_minutes), p_request);
      cid := src_p.campus_id; target := src_p.id;
    else
      return dps_ops.err('validation_failed', 'Check the submitted values.');
    end if;
    if res ? 'error' then return res; end if;
    perform dps_core.audit(u, dps_core.tenant_of_campus(cid), p_action, 'ok', target, jsonb_build_object('kind', p ->> 'kind', 'restoredFrom', p ->> 'sourceVersionId', 'effectiveFrom', from_d));
    return res || jsonb_build_object('restoredFrom', p ->> 'sourceVersionId');
  end if;
  return dps_ops.err('invalid_request', 'Unknown configuration operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
when unique_violation then
  perform dps_core.audit(u, null, p_action, 'conflict', null);
  return dps_ops.err('conflict', 'That record already exists.');
end $$;

alter table dps_core.tenants enable row level security;
alter table dps_core.tenant_departments enable row level security;
alter table dps_core.tenant_grants enable row level security;
alter table dps_core.audit_events enable row level security;
alter table dps_core.config_registry enable row level security;
revoke all on all tables in schema dps_core from public, anon, authenticated;
revoke all on all functions in schema dps_core from public, anon, authenticated;
revoke all on function public.dps_core_read(text, text, jsonb), public.dps_core_write(text, text, jsonb, uuid) from public, anon;
grant execute on function public.dps_core_read(text, text, jsonb), public.dps_core_write(text, text, jsonb, uuid) to authenticated;
