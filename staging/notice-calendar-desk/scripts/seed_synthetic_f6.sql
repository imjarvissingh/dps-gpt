-- cannot be mistaken for, or used as, institutional onboarding.
begin;
do $$ begin
  if current_database() !~ '(_qa|_test)$' then raise exception 'synthetic F6 seed refused: % is not a disposable *_qa/*_test database', current_database(); end if;
end $$;
update dps_att.settings set value = 'synthetic' where key = 'data_mode';

-- Tenants. A is the single intended institution (migration 007 creates it); B is an entirely fictional second institution used only to prove isolation.
insert into dps_core.tenants(id, code, name) values ('10000000-0000-4000-8000-000000000002', 'TB-FICT', 'Fictional Other School (tenant B)');
insert into dps_att.campuses(id, code, name, tenant_id) values
 ('c0000000-0000-4000-8000-000000000001', 'CMP-A', 'Sample Campus A (fictional)', '10000000-0000-4000-8000-000000000001'),
 ('c0000000-0000-4000-8000-000000000002', 'CMP-B', 'Second Campus (fictional)', '10000000-0000-4000-8000-000000000001'),
 ('c0000000-0000-4000-8000-000000000003', 'TB-1', 'Tenant B Campus (fictional)', '10000000-0000-4000-8000-000000000002');
-- Not in the ops daily-report rota, so the qualified leadership summaries are unchanged.
insert into dps_ops.departments(id, slug, name, expects_daily_report) values
 ('d0000000-0000-4000-8000-000000000011', 'att-teaching', 'Teaching (fictional)', false),
 ('d0000000-0000-4000-8000-000000000012', 'att-admin', 'Administration (fictional)', false),
 ('d0000000-0000-4000-8000-000000000013', 'att-support', 'Support (fictional)', false),
 ('d0000000-0000-4000-8000-000000000014', 'att-transport', 'Transport (fictional)', false),
 ('d0000000-0000-4000-8000-000000000015', 'att-campus-b', 'Second Campus Staff (fictional)', false),
 ('d0000000-0000-4000-8000-000000000021', 'att-tb-teaching', 'Tenant B Teaching (fictional)', false);
insert into dps_core.tenant_departments(department_id, tenant_id) values
 ('d0000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001'), ('d0000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000001'),
 ('d0000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000001'), ('d0000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000001'),
 ('d0000000-0000-4000-8000-000000000015', '10000000-0000-4000-8000-000000000001'), ('d0000000-0000-4000-8000-000000000021', '10000000-0000-4000-8000-000000000002');

insert into dps_att.employees(id, tenant_id, uid, employee_code, display_name, category) values
 ('e0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000007', 'TCH-001', 'Sample Teacher (fictional)', 'teaching'),
 ('e0000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000008', 'ADM-001', 'Sample Office Staff (fictional)', 'administration'),
 ('e0000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000009', 'SUP-001', 'Sample Support Staff (fictional)', 'support'),
 ('e0000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000010', 'TRN-001', 'Sample Driver (fictional)', 'transport'),
 ('e0000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001', null, 'SUP-002', 'Sample Night Watch, no login (fictional)', 'support'),
 ('e0000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000011', 'TCH-002', 'Sample Department Lead (fictional)', 'teaching'),
 ('e0000000-0000-4000-8000-000000000007', '10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000020', 'CB-001', 'Sample Second-Campus Teacher (fictional)', 'teaching'),
 ('e0000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000021', 'TB-001', 'Sample Tenant-B Teacher (fictional)', 'teaching');
insert into dps_att.employee_assignments(employee_id, campus_id, department_id, effective_from) values
 ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000011', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000012', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000013', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000014', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000013', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000011', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000015', '2026-01-01'),
 ('e0000000-0000-4000-8000-000000000008', 'c0000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000021', '2026-01-01');

-- Module grants. uids follow the test adapter's account order (scripts: lib/ops/test-adapter.mjs).
insert into dps_att.role_grants(uid, role, campus_id, department_id, display_name) values
 ('a0000000-0000-4000-8000-000000000011', 'dept_reviewer', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000011', 'Sample Department Lead (fictional)'),
 ('a0000000-0000-4000-8000-000000000012', 'hr_reviewer', 'c0000000-0000-4000-8000-000000000001', null, 'Sample HR Reviewer (fictional)'),
 ('a0000000-0000-4000-8000-000000000013', 'schedule_admin', 'c0000000-0000-4000-8000-000000000001', null, 'Sample Schedule Admin (fictional)'),
 ('a0000000-0000-4000-8000-000000000014', 'leadership_reviewer', 'c0000000-0000-4000-8000-000000000001', null, 'Sample Leadership (fictional)'),
 ('a0000000-0000-4000-8000-000000000018', 'product_admin', 'c0000000-0000-4000-8000-000000000001', null, 'Sample Product Admin (fictional)'),
 ('a0000000-0000-4000-8000-000000000019', 'hr_reviewer', 'c0000000-0000-4000-8000-000000000002', null, 'Sample Second-Campus HR (fictional)'),
 ('a0000000-0000-4000-8000-000000000022', 'hr_reviewer', 'c0000000-0000-4000-8000-000000000003', null, 'Sample Tenant-B HR (fictional)'),
 ('a0000000-0000-4000-8000-000000000025', 'hr_reviewer', 'c0000000-0000-4000-8000-000000000002', null, 'Sample Multi-Context HR (fictional)'),
 ('a0000000-0000-4000-8000-000000000025', 'hr_reviewer', 'c0000000-0000-4000-8000-000000000003', null, 'Sample Multi-Context HR (fictional)');
-- Institution administrators (tenant level). They hold no attendance role and no operations membership.
insert into dps_core.tenant_grants(uid, tenant_id, role, display_name) values
 ('a0000000-0000-4000-8000-000000000023', '10000000-0000-4000-8000-000000000001', 'institution_admin', 'Sample Institution Admin A (fictional)'),
 ('a0000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000002', 'institution_admin', 'Sample Institution Admin B (fictional)');
-- Invented thresholds, flagged synthetic. Campus B has NO policy on purpose (configuration_required).
insert into dps_att.policy_versions(id, campus_id, version_no, effective_from, grace_late_minutes, early_departure_minutes, half_day_threshold_minutes,
  min_working_minutes, correction_deadline_days, absence_evaluation_minutes, missing_clockout_review_minutes, synthetic) values
 ('90000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 1, '2026-01-01', 10, 15, 240, 360, 7, 120, 120, true);

insert into dps_att.policy_versions(id, campus_id, version_no, effective_from, grace_late_minutes, early_departure_minutes, half_day_threshold_minutes,
  min_working_minutes, correction_deadline_days, absence_evaluation_minutes, missing_clockout_review_minutes, synthetic) values
 ('90000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003', 1, '2026-01-01', 5, 5, 200, 300, 3, 90, 90, true);

-- Invented schedules. day_kind/weekday/shift values are demonstration data, not school timings.
insert into dps_att.schedule_definitions(id, campus_id, kind, department_id, employee_id, name) values
 ('b0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'default', null, null, 'SYNTHETIC default schedule'),
 ('b0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'department', 'd0000000-0000-4000-8000-000000000011', null, 'SYNTHETIC teaching schedule'),
 ('b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'department', 'd0000000-0000-4000-8000-000000000012', null, 'SYNTHETIC administration schedule'),
 ('b0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000001', 'department', 'd0000000-0000-4000-8000-000000000013', null, 'SYNTHETIC support schedule'),
 ('b0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000001', 'department', 'd0000000-0000-4000-8000-000000000014', null, 'SYNTHETIC transport split schedule'),
 ('b0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000001', 'employee', null, 'e0000000-0000-4000-8000-000000000005', 'SYNTHETIC night-watch overnight schedule'),
 ('b0000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000001', 'override', null, 'e0000000-0000-4000-8000-000000000003', 'SYNTHETIC individual override'),
 ('b0000000-0000-4000-8000-000000000008', 'c0000000-0000-4000-8000-000000000001', 'event', null, null, 'SYNTHETIC Saturday event duty'),
 ('b0000000-0000-4000-8000-000000000009', 'c0000000-0000-4000-8000-000000000001', 'default', null, null, 'SYNTHETIC weekly off (Sunday)');
insert into dps_att.schedule_definitions(id, campus_id, kind, department_id, employee_id, name) values
 ('b0000000-0000-4000-8000-000000000021', 'c0000000-0000-4000-8000-000000000003', 'department', 'd0000000-0000-4000-8000-000000000021', null, 'SYNTHETIC tenant-B teaching schedule');
insert into dps_att.schedule_event_assignees values
 ('b0000000-0000-4000-8000-000000000008', 'e0000000-0000-4000-8000-000000000001'),
 ('b0000000-0000-4000-8000-000000000008', 'e0000000-0000-4000-8000-000000000006');
insert into dps_att.schedule_versions(id, definition_id, version_no, effective_from, effective_to, weekdays, day_kind, shifts, grace_late_minutes, early_departure_minutes, half_day_threshold_minutes, min_working_minutes) values
 ('f0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"08:00","end":"15:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000002', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"07:30","end":"14:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000003', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"09:00","end":"17:00","breakMinutes":30}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000004', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"06:30","end":"14:30"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000005', 'b0000000-0000-4000-8000-000000000005', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"06:00","end":"09:00"},{"start":"13:00","end":"16:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000006', 'b0000000-0000-4000-8000-000000000006', 1, '2026-01-01', null, '{1,2,3,4,5,6,7}', 'work', '[{"start":"22:00","end":"06:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000007', 1, '2026-10-14', '2026-10-14', null, 'work', '[{"start":"10:00","end":"16:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000008', 'b0000000-0000-4000-8000-000000000008', 1, '2026-10-17', '2026-10-17', null, 'work', '[{"start":"09:00","end":"13:00"}]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000009', 1, '2026-01-01', null, '{7}', 'off', '[]', null, null, null, null),
 ('f0000000-0000-4000-8000-000000000021', 'b0000000-0000-4000-8000-000000000021', 1, '2026-01-01', null, '{1,2,3,4,5,6}', 'work', '[{"start":"09:00","end":"16:00"}]', null, null, null, null);
insert into dps_att.working_day_calendar values ('c0000000-0000-4000-8000-000000000001', '2026-10-02', 'holiday', 'SYNTHETIC holiday');

-- ---- scenario events (Asia/Kolkata wall times). ev(employee, type, local timestamp, evidence)
create function pg_temp.ev(emp text, typ text, at_ist text, evidence text default 'simulated_available', src text default 'self') returns void language plpgsql as $$
declare e uuid; a dps_att.employee_assignments;
begin
  a := dps_att.assignment_on(emp::uuid, at_ist::date);
  insert into dps_att.attendance_events(employee_id, campus_id, department_id, event_type, occurred_at, work_date, source, entered_by, client_request_id, request_fingerprint)
    values (emp::uuid, a.campus_id, a.department_id, typ, (at_ist || '+05:30')::timestamptz, at_ist::date, src,
      coalesce((select uid from dps_att.employees where id = emp::uuid), 'a0000000-0000-4000-8000-000000000012'), gen_random_uuid(), 'seed') returning id into e;
  insert into dps_att.presence_evidence_refs(event_id, status) values (e, evidence);
end $$;
select pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_in',  '2026-10-12 07:28'), pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_out', '2026-10-12 14:05'),  -- normal
       pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_in',  '2026-10-13 07:52'), pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_out', '2026-10-13 14:02'),  -- late arrival
       pg_temp.ev('e0000000-0000-4000-8000-000000000002', 'clock_in',  '2026-10-13 08:58'), pg_temp.ev('e0000000-0000-4000-8000-000000000002', 'clock_out', '2026-10-13 15:10'),  -- early departure
       pg_temp.ev('e0000000-0000-4000-8000-000000000003', 'clock_in',  '2026-10-14 10:02', 'simulated_location_unavailable'), pg_temp.ev('e0000000-0000-4000-8000-000000000003', 'clock_out', '2026-10-14 16:05'), -- override day, evidence gap
       pg_temp.ev('e0000000-0000-4000-8000-000000000004', 'clock_in',  '2026-10-13 06:01', 'simulated_photo_unavailable'),  -- missing clock-out
       pg_temp.ev('e0000000-0000-4000-8000-000000000005', 'clock_in',  '2026-10-12 22:01', 'simulated_available', 'assisted'), pg_temp.ev('e0000000-0000-4000-8000-000000000005', 'clock_out', '2026-10-13 06:03', 'simulated_available', 'assisted'), -- overnight
       pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_in',  '2026-10-17 08:55'), pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_out', '2026-10-17 13:10');  -- event duty

-- ---- scenario requests (approved leave, approved on-duty, pending correction)
create function pg_temp.req(emp text, k text, f date, t date, state text, extra jsonb) returns uuid language plpgsql as $$
declare a dps_att.employee_assignments := dps_att.assignment_on(emp::uuid, f); r uuid;
begin
  insert into dps_att.requests(employee_id, campus_id, department_id, kind, from_date, to_date, leave_type, part, duty_type, correction_event_type, proposed_at,
      reason, state, version, client_request_id, request_fingerprint, created_by, decided_by, decided_at)
    values (emp::uuid, a.campus_id, a.department_id, k, f, t, extra ->> 'leaveType', extra ->> 'part', extra ->> 'dutyType', extra ->> 'correctionEventType',
      (extra ->> 'proposedAt')::timestamptz, 'Fictional request for demonstration', state, case when state = 'pending' then 1 else 2 end, gen_random_uuid(), 'seed',
      (select uid from dps_att.employees where id = emp::uuid), case when state = 'pending' then null else 'a0000000-0000-4000-8000-000000000012'::uuid end,
      case when state = 'pending' then null else statement_timestamp() end) returning id into r;
  if state = 'approved' then
    insert into dps_att.approval_decisions(request_id, decision, decided_by, decider_role, client_request_id)
      values (r, 'approve', 'a0000000-0000-4000-8000-000000000012', 'hr_reviewer', gen_random_uuid());
  end if;
  return r;
end $$;
select pg_temp.req('e0000000-0000-4000-8000-000000000001', 'leave', '2026-10-15', '2026-10-15', 'approved', '{"leaveType":"casual","part":"full"}'),
       pg_temp.req('e0000000-0000-4000-8000-000000000002', 'on_duty', '2026-10-15', '2026-10-15', 'approved', '{"dutyType":"training"}'),
       pg_temp.req('e0000000-0000-4000-8000-000000000004', 'correction', '2026-10-13', '2026-10-13', 'pending', '{"correctionEventType":"clock_out","proposedAt":"2026-10-13T16:05:00+05:30"}');

-- ---- one finalized month (September 2026) with a preserved original and an amendment-ready history
select pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_in',  '2026-09-01 07:25'), pg_temp.ev('e0000000-0000-4000-8000-000000000001', 'clock_out', '2026-09-01 14:00');
insert into dps_att.daily_calculations(employee_id, campus_id, department_id, work_date, calc_no, kind, presence_state, review_required, flags, result,
  schedule_version_id, policy_version_id, engine_version, input_digest, reference_time, recorded_by) values
 ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000011', '2026-09-01', 1, 'calculated', 'present', false, '{}',
  '{"durations":{"scheduledMinutes":390,"recordedMinutes":395,"additionalMinutes":5}}', 'f0000000-0000-4000-8000-000000000002', '90000000-0000-4000-8000-000000000001',
  'att-policy-1', repeat('0', 64), '2026-10-01T00:00:00Z', 'a0000000-0000-4000-8000-000000000012');
insert into dps_att.monthly_periods(campus_id, month, finalized_by) values ('c0000000-0000-4000-8000-000000000001', '2026-09-01', 'a0000000-0000-4000-8000-000000000012');
insert into dps_att.monthly_summary_versions(campus_id, month, employee_id, revision, kind, counts, unresolved_count, policy_version_ids, schedule_version_ids, created_by)
  select 'c0000000-0000-4000-8000-000000000001', '2026-09-01', 'e0000000-0000-4000-8000-000000000001', 1, 'finalized',
    dps_att.summarize('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', '2026-09-01'), 0,
    '{90000000-0000-4000-8000-000000000001}', '{f0000000-0000-4000-8000-000000000002}', 'a0000000-0000-4000-8000-000000000012';

commit;
