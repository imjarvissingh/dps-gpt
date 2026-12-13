-- F6-C: attendance module read model and one atomic schedule publication. ADDITIVE ONLY (no 006/007 object is altered or replaced).
-- Why this exists: dps_att_read('list_schedules') exposes only a policy-version stub (no threshold values), no holidays, no
-- department names, no affected-staff counts and no way to list the employees a reviewer may calculate. These two functions add
-- exactly those, each gated by the existing dps_att.can capability matrix and tenant-bound through the campus.
-- Named dps_attm_* to keep these actions separate from the existing attendance RPCs.

create function dps_att.x_version(sv dps_att.schedule_versions) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('versionId', sv.id, 'versionNo', sv.version_no, 'effectiveFrom', sv.effective_from, 'effectiveTo', sv.effective_to,
    'weekdays', to_jsonb(sv.weekdays), 'dayKind', sv.day_kind, 'shifts', sv.shifts)
$$;
revoke all on function dps_att.x_version(dps_att.schedule_versions) from public, anon, authenticated;

-- ---------------------------------------------------------------- public.dps_attm_read
create function public.dps_attm_read(p_session text, p_action text, p jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  today date := dps_ops.today();
  cid uuid; did uuid; from_d date; to_d date; lim integer; off integer; def dps_att.schedule_definitions; cur dps_att.schedule_versions;
  weekdays smallint[]; scope_total integer; rows jsonb; t dps_att.employees; evid boolean;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if dps_att.my_roles(u) = '[]'::jsonb then return dps_att.deny(u, p_action, 'forbidden', 'This account has no attendance access.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
  cid := (p ->> 'campusId')::uuid;

  -- Everything a schedule/policy/calendar screen needs for one campus, in one bounded call.
  if p_action = 'overview' then
    if cid is null or not (dps_att.can(u, 'schedule.read', cid) or dps_att.can(u, 'campus.read', cid)) then
      return dps_att.deny(u, p_action, 'forbidden', 'This account cannot view this campus configuration.');
    end if;
    return jsonb_build_object(
      'today', today,
      'campus', (select jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name) from dps_att.campuses c where c.id = cid),
      'capabilities', jsonb_build_object('scheduleRead', dps_att.can(u, 'schedule.read', cid), 'scheduleWrite', dps_att.can(u, 'schedule.write', cid),
        'policyWrite', dps_att.can(u, 'policy.write', cid), 'calcRecord', dps_att.can(u, 'calc.record', cid),
        'monthRead', dps_att.can(u, 'month.read', cid), 'monthFinalize', dps_att.can(u, 'month.finalize', cid)),
      'campusDefault', (select jsonb_build_object('definitionId', sd.id, 'version', sd.version, 'name', sd.name,
          'current', (select dps_att.x_version(sv) from dps_att.schedule_versions sv where sv.definition_id = sd.id and sv.effective_from <= today order by sv.effective_from desc limit 1))
        from dps_att.schedule_definitions sd where sd.campus_id = cid and sd.kind = 'default' and sd.active order by sd.created_at limit 1),
      'departments', (select coalesce(jsonb_agg(x.item order by x.name), '[]'::jsonb) from (
          select d.name, jsonb_build_object('id', d.id, 'name', d.name,
            'employeeCount', (select count(distinct a.employee_id) from dps_att.employee_assignments a join dps_att.employees e on e.id = a.employee_id
                              where a.campus_id = cid and a.department_id = d.id and e.active and a.effective_from <= today and (a.effective_to is null or a.effective_to >= today)),
            'definitionId', sd.id, 'version', sd.version,
            'current', (select dps_att.x_version(sv) from dps_att.schedule_versions sv where sv.definition_id = sd.id and sv.effective_from <= today order by sv.effective_from desc limit 1),
            'upcoming', (select coalesce(jsonb_agg(dps_att.x_version(sv) order by sv.effective_from), '[]'::jsonb) from dps_att.schedule_versions sv where sv.definition_id = sd.id and sv.effective_from > today)) as item
          from dps_ops.departments d join dps_core.tenant_departments td on td.department_id = d.id
          left join dps_att.schedule_definitions sd on sd.campus_id = cid and sd.kind = 'department' and sd.department_id = d.id and sd.active
          where td.tenant_id = dps_core.tenant_of_campus(cid) and d.active
            and (sd.id is not null or exists (select 1 from dps_att.employee_assignments a where a.campus_id = cid and a.department_id = d.id))) x),
      'policy', jsonb_build_object(
        'latestVersionNo', coalesce((select max(pv.version_no) from dps_att.policy_versions pv where pv.campus_id = cid), 0),
        'versions', (select coalesce(jsonb_agg(jsonb_build_object('id', pv.id, 'versionNo', pv.version_no, 'effectiveFrom', pv.effective_from, 'synthetic', pv.synthetic,
            'values', jsonb_build_object('graceLateMinutes', pv.grace_late_minutes, 'earlyDepartureMinutes', pv.early_departure_minutes,
              'halfDayThresholdMinutes', pv.half_day_threshold_minutes, 'minWorkingMinutes', pv.min_working_minutes, 'correctionDeadlineDays', pv.correction_deadline_days,
              'absenceEvaluationMinutes', pv.absence_evaluation_minutes, 'missingClockoutReviewMinutes', pv.missing_clockout_review_minutes)) order by pv.version_no), '[]'::jsonb)
          from dps_att.policy_versions pv where pv.campus_id = cid)),
      'holidays', (select coalesce(jsonb_agg(jsonb_build_object('date', h.day, 'name', h.name) order by h.day), '[]'::jsonb)
                   from (select day, name from dps_att.working_day_calendar where campus_id = cid and day >= today - 60 order by day limit 200) h),
      'finalizedMonths', (select coalesce(jsonb_agg(m.month order by m.month desc), '[]'::jsonb) from (select month from dps_att.monthly_periods where campus_id = cid order by month desc limit 24) m));

  -- Informative preview of one department schedule change. Never a substitute for the checks made at publication.
  elsif p_action = 'schedule_impact' then
    did := (p ->> 'departmentId')::uuid; from_d := (p ->> 'effectiveFrom')::date; to_d := (p ->> 'effectiveTo')::date;
    if cid is null or not dps_att.can(u, 'schedule.read', cid) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot view schedules.'); end if;
    if from_d is null or (to_d is not null and to_d < from_d) or did is null then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
    if not dps_core.dept_in_tenant(did, cid) then return dps_att.deny(u, p_action, 'not_found', 'Department not found.'); end if;
    weekdays := case when p -> 'weekdays' is null or jsonb_typeof(p -> 'weekdays') = 'null' then null
                else (select array_agg(x::smallint) from jsonb_array_elements_text(p -> 'weekdays') x) end;
    select * into def from dps_att.schedule_definitions where campus_id = cid and kind = 'department' and department_id = did and active;
    select * into cur from dps_att.schedule_versions where definition_id = def.id order by effective_from desc limit 1;
    return jsonb_build_object(
      'department', (select name from dps_ops.departments where id = did),
      'currentVersion', def.version, 'currentFrom', cur.effective_from,
      'employeesAffected', (select count(distinct a.employee_id) from dps_att.employee_assignments a join dps_att.employees e on e.id = a.employee_id
          where a.campus_id = cid and a.department_id = did and e.active and a.effective_from <= coalesce(to_d, 'infinity'::date) and (a.effective_to is null or a.effective_to >= from_d)),
      'individualOverrides', (select count(distinct sd.id) from dps_att.schedule_definitions sd join dps_att.schedule_versions sv on sv.definition_id = sd.id
          where sd.campus_id = cid and sd.active and sd.kind in ('override', 'employee') and sv.effective_from <= coalesce(to_d, 'infinity'::date) and (sv.effective_to is null or sv.effective_to >= from_d)
            and exists (select 1 from dps_att.employee_assignments a where a.employee_id = sd.employee_id and a.campus_id = cid and a.department_id = did
              and a.effective_from <= coalesce(to_d, 'infinity'::date) and (a.effective_to is null or a.effective_to >= from_d))),
      'eventSchedules', (select count(distinct sd.id) from dps_att.schedule_definitions sd join dps_att.schedule_versions sv on sv.definition_id = sd.id
          join dps_att.schedule_event_assignees ea on ea.definition_id = sd.id
          where sd.campus_id = cid and sd.active and sd.kind = 'event' and sv.effective_from <= coalesce(to_d, 'infinity'::date) and (sv.effective_to is null or sv.effective_to >= from_d)
            and exists (select 1 from dps_att.employee_assignments a where a.employee_id = ea.employee_id and a.campus_id = cid and a.department_id = did
              and a.effective_from <= coalesce(to_d, 'infinity'::date) and (a.effective_to is null or a.effective_to >= from_d))),
      'holidaysInRange', (select count(*) from dps_att.working_day_calendar h where h.campus_id = cid and h.day >= from_d and (to_d is null or h.day <= to_d)),
      'recordedCalculations', (select count(distinct (c.employee_id, c.work_date)) from dps_att.daily_calculations c
          where c.campus_id = cid and c.department_id = did and c.work_date >= from_d and (to_d is null or c.work_date <= to_d)),
      'sameLevelConflict', dps_att.schedule_conflicts(cid, 'department', did, null, null, from_d, to_d, weekdays, def.id) > 0,
      'reachesFinalizedMonth', dps_att.reaches_finalized(cid, from_d),
      'startsAfterCurrent', cur.id is null or from_d > cur.effective_from);

  -- Employees a caller may see for scheduling or calculation (bounded, paged). Names only; never evidence.
  elsif p_action = 'scope_employees' then
    did := (p ->> 'departmentId')::uuid;
    lim := least(greatest(coalesce((p ->> 'limit')::integer, 50), 1), 100); off := greatest(coalesce((p ->> 'offset')::integer, 0), 0);
    from_d := coalesce((p ->> 'from')::date, today); to_d := coalesce((p ->> 'to')::date, from_d);
    if cid is null or to_d < from_d or to_d - from_d > 61 then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
    with scope as (
      select distinct on (e.id) e.id, e.employee_code, e.display_name, e.category, a.department_id, d.name as department
        from dps_att.employees e join dps_att.employee_assignments a on a.employee_id = e.id join dps_ops.departments d on d.id = a.department_id
       where e.active and a.campus_id = cid and (did is null or a.department_id = did)
         and a.effective_from <= to_d and (a.effective_to is null or a.effective_to >= from_d)
         and (dps_att.can(u, 'schedule.write', cid) or dps_att.can(u, 'dept.read', cid, a.department_id))
       order by e.id, a.effective_from desc)
    select (select count(*) from scope),
           (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'code', s.employee_code, 'name', s.display_name, 'category', s.category,
              'departmentId', s.department_id, 'department', s.department, 'self', exists (select 1 from dps_att.employees me where me.id = s.id and me.uid = u)) order by s.display_name, s.id), '[]'::jsonb)
              from (select * from scope order by display_name, id limit lim offset off) s)
      into scope_total, rows;
    return jsonb_build_object('employees', rows, 'total', scope_total, 'limit', lim, 'offset', off);

  -- The latest stored calculation of each day with the input digest it was made from, so a caller can tell a current record from a stale one.
  -- Authorization is exactly that of calc_inputs (own record, or department read on every assignment in range); evidence flags need evidence.read.
  elsif p_action = 'calc_state' then
    from_d := coalesce((p ->> 'from')::date, today); to_d := coalesce((p ->> 'to')::date, from_d);
    if to_d < from_d or to_d - from_d > 61 then return dps_ops.err('validation_failed', 'Choose a date range of 62 days or less.'); end if;
    select * into t from dps_att.employees where id = (p ->> 'employeeId')::uuid;
    if t.id is null or not (
        coalesce(t.uid = u, false)
        or (exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= to_d and (x.effective_to is null or x.effective_to >= from_d))
            and not exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= to_d and (x.effective_to is null or x.effective_to >= from_d)
              and not dps_att.can(u, 'dept.read', x.campus_id, x.department_id)))) then
      return dps_att.deny(u, p_action, 'not_found', 'Employee not found.');
    end if;
    evid := coalesce(t.uid = u, false) or not exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= to_d and (x.effective_to is null or x.effective_to >= from_d)
              and not dps_att.can(u, 'evidence.read', x.campus_id, x.department_id));
    select coalesce(jsonb_agg(jsonb_build_object('workDate', c.work_date, 'calcNo', c.calc_no, 'kind', c.kind, 'presenceState', c.presence_state, 'reviewRequired', c.review_required,
        'flags', case when evid then c.flags else (select coalesce(array_agg(f), '{}') from unnest(c.flags) f where f not like 'evidence\_%') end,
        -- the digest is derived from evidence statuses, so it is only disclosed to callers who may read evidence
        'inputDigest', case when evid then c.input_digest end, 'engineVersion', c.engine_version, 'scheduleVersionId', c.schedule_version_id, 'policyVersionId', c.policy_version_id) order by c.work_date), '[]'::jsonb)
      into rows from (select distinct on (c2.work_date) c2.* from dps_att.daily_calculations c2
                       where c2.employee_id = t.id and c2.work_date between from_d and to_d order by c2.work_date, c2.calc_no desc) c;
    return jsonb_build_object('calculations', rows);
  end if;
  return dps_ops.err('invalid_request', 'Unknown attendance operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

-- ---------------------------------------------------------------- public.dps_attm_write
-- publish_schedule_change: one department's working hours, optionally for a limited period. A temporary change needs two standing
-- versions (the change, then the previous timings from the day after it ends). Both are published by the original 006 save actions
-- inside one sub-transaction, so every 006 check applies and a failure of either leaves nothing behind.
create function public.dps_attm_write(p_session text, p_action text, p jsonb, p_request uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  cid uuid; did uuid; v jsonb; res jsonb; res2 jsonb; from_d date; to_d date; def dps_att.schedule_definitions; cur dps_att.schedule_versions; dname text;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if dps_att.my_roles(u) = '[]'::jsonb then return dps_att.deny(u, p_action, 'forbidden', 'This account has no attendance access.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;

  if p_action = 'publish_schedule_change' then
    cid := (p ->> 'campusId')::uuid; did := (p ->> 'departmentId')::uuid; v := p -> 'version';
    if cid is null or not dps_att.can(u, 'schedule.write', cid) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot edit schedules.'); end if;
    if did is null or jsonb_typeof(v) is distinct from 'object' then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
    if not dps_core.dept_in_tenant(did, cid) then return dps_att.deny(u, p_action, 'not_found', 'Department not found.'); end if;
    from_d := (v ->> 'effectiveFrom')::date; to_d := (v ->> 'effectiveTo')::date;
    -- Same campus lock the 006 schedule actions take, held BEFORE the definition and its latest version are read, so the expected-version
    -- check below and the saves it protects see one consistent state (the lock is re-entrant within this transaction).
    perform pg_advisory_xact_lock(hashtext('att:sched:' || cid));
    select * into def from dps_att.schedule_definitions where campus_id = cid and kind = 'department' and department_id = did and active;
    begin
      if def.id is null then
        if p ->> 'expectedVersion' is not null then res := dps_ops.err('conflict', 'The schedule changed. Reload and try again.'); raise exception 'rollback'; end if;
        select name into dname from dps_ops.departments where id = did;
        res := public.dps_att_write(p_session, 'create_schedule', jsonb_build_object('campusId', cid, 'kind', 'department', 'departmentId', did, 'name', left(dname || ' hours', 80), 'version', v), null);
        if res ? 'error' then raise exception 'rollback'; end if;
      else
        -- Fail closed: an existing schedule is only ever changed against the version the caller actually saw.
        if p ->> 'expectedVersion' is null or (p ->> 'expectedVersion')::integer is distinct from def.version then
          res := dps_ops.err('conflict', 'The schedule changed. Reload and try again.'); raise exception 'rollback';
        end if;
        select * into cur from dps_att.schedule_versions where definition_id = def.id order by effective_from desc limit 1;
        res := public.dps_att_write(p_session, 'save_schedule_version', jsonb_build_object('definitionId', def.id, 'expectedVersion', (p ->> 'expectedVersion')::integer, 'version', v), null);
        if res ? 'error' then raise exception 'rollback'; end if;
        if to_d is not null then
          res2 := public.dps_att_write(p_session, 'save_schedule_version', jsonb_build_object('definitionId', def.id, 'expectedVersion', (res -> 'schedule' ->> 'version')::integer,
            'version', jsonb_build_object('effectiveFrom', to_d + 1, 'weekdays', to_jsonb(cur.weekdays), 'dayKind', cur.day_kind, 'shifts', cur.shifts,
              'graceLateMinutes', cur.grace_late_minutes, 'earlyDepartureMinutes', cur.early_departure_minutes,
              'halfDayThresholdMinutes', cur.half_day_threshold_minutes, 'minWorkingMinutes', cur.min_working_minutes)), null);
          if res2 ? 'error' then res := res2; raise exception 'rollback'; end if;
        end if;
      end if;
    exception when raise_exception then
      if res ? 'error' then return res; end if;
      raise;
    end;
    perform dps_att.audit(u, p_action, 'ok', (res -> 'schedule' ->> 'id')::uuid, cid);
    -- 'version' is the definition's lock after the LAST save, which is what the next edit must send as expectedVersion.
    return jsonb_build_object('schedule', (res -> 'schedule') || jsonb_build_object('version', (coalesce(res2, res) -> 'schedule' ->> 'version')::integer),
      'recalculateFrom', from_d, 'returnsToPrevious', res2 is not null);
  end if;
  return dps_ops.err('invalid_request', 'Unknown attendance operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

revoke all on function public.dps_attm_read(text, text, jsonb), public.dps_attm_write(text, text, jsonb, uuid) from public, anon;
grant execute on function public.dps_attm_read(text, text, jsonb), public.dps_attm_write(text, text, jsonb, uuid) to authenticated;
