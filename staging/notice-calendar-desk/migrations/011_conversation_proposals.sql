-- F7-E: stored proposals for the one conversational write, a department's working hours. ADDITIVE ONLY: a new schema and two
-- functions; nothing from 001-010 is altered or replaced. Publication stays in public.dps_attm_write; this file never writes a
-- schedule table. Rollback: drop function public.dps_conv_prepare, public.dps_conv_confirm; drop schema dps_conv cascade.
-- A proposal is also the idempotency ledger: the exact payload reviewed, and once run, the result of running it.
--
-- Lock order (no cycle): session row (taken by dps_core.actor) -> then
--   prepare: per-actor advisory lock -> that actor's pending proposal rows. Prepare never takes the campus lock.
--   confirm: the proposal row -> campus schedule lock 'att:sched:<campus>' (shared with 008 and 010).
--   direct publication (008/010): campus schedule lock only.
begin;

create schema dps_conv;
revoke all on schema dps_conv from public, anon, authenticated;

create table dps_conv.proposals (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  session_hash text not null,          -- sha256 of the sign-in secret, as dps_ops.sessions.token_hash; never returned
  tenant_id uuid not null references dps_core.tenants(id),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid not null references dps_ops.departments(id),
  action text not null check (action = 'att.publish_schedule_change'),
  payload jsonb not null,              -- the exact publish_schedule_change argument
  preview jsonb not null,              -- {before, impact} as reviewed
  request_id uuid not null,
  request_fingerprint text not null,
  state text not null default 'pending' check (state in ('pending','executed','cancelled','superseded','conflict','failed')),
  created_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null,
  decided_at timestamptz,
  result jsonb,
  unique (actor, request_id),
  check ((state = 'executed') = (result is not null))
);
create index proposals_pending on dps_conv.proposals (actor, campus_id, department_id) where state = 'pending';
alter table dps_conv.proposals enable row level security;
revoke all on table dps_conv.proposals from public, anon, authenticated;

-- What the browser may see. Actor, session hash, tenant and request identifiers stay here.
create function dps_conv.view(r dps_conv.proposals) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('confirmationId', r.id, 'action', r.action, 'state', r.state,
    'department', (select jsonb_build_object('id', d.id, 'name', d.name) from dps_ops.departments d where d.id = r.department_id),
    'payload', r.payload, 'preview', r.preview, 'expiresAt', r.expires_at,
    'executedAt', case when r.state = 'executed' then r.decided_at end, 'result', r.result)
$$;
revoke all on function dps_conv.view(dps_conv.proposals) from public, anon, authenticated;

-- The campus and department are still an active part of one active tenant. dps_att.can does not check this.
create function dps_conv.live_scope(p_tenant uuid, p_campus uuid, p_dept uuid) returns boolean language sql stable set search_path = '' as $$
  select coalesce(dps_core.tenant_of_campus(p_campus) = p_tenant, false)
    and dps_core.dept_in_tenant(p_dept, p_campus)
    and exists (select 1 from dps_att.campuses c where c.id = p_campus and c.active)
    and exists (select 1 from dps_ops.departments d where d.id = p_dept and d.active)
$$;
revoke all on function dps_conv.live_scope(uuid, uuid, uuid) from public, anon, authenticated;

-- p = {campusId, departmentId, start, end, effectiveFrom, effectiveTo?}. Publishes nothing.
create function public.dps_conv_prepare(p_session text, p jsonb, p_request uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  today date := dps_ops.today();
  cid uuid; did uuid; tid uuid; from_d date; to_d date; t_start text; t_end text; hash text; fp text; n integer;
  r dps_conv.proposals; def dps_att.schedule_definitions; cur dps_att.schedule_versions;
  shift jsonb; version jsonb; imp jsonb;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if p_request is null or jsonb_typeof(p) is distinct from 'object' then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
  if pg_column_size(p) > 2000 or exists (select 1 from jsonb_object_keys(p) k
      where k not in ('campusId','departmentId','start','end','effectiveFrom','effectiveTo')) then
    return dps_ops.err('invalid_request', 'Invalid request.');
  end if;
  cid := (p ->> 'campusId')::uuid; did := (p ->> 'departmentId')::uuid;
  t_start := p ->> 'start'; t_end := p ->> 'end';
  from_d := (p ->> 'effectiveFrom')::date; to_d := (p ->> 'effectiveTo')::date;

  if cid is null or not dps_att.can(u, 'schedule.write', cid) then
    return dps_att.deny(u, 'conv_prepare', 'forbidden', 'Only a schedule administrator of this campus can change working hours.');
  end if;
  tid := dps_core.tenant_of_campus(cid);
  if did is null or not dps_conv.live_scope(tid, cid, did) then
    return dps_att.deny(u, 'conv_prepare', 'not_found', 'Department not found.');
  end if;

  -- One actor's prepares run one at a time, so a repeated request id finds its row and supersession is ordered.
  perform pg_advisory_xact_lock(hashtext('conv:prepare:' || u));
  hash := encode(sha256(convert_to(p_session, 'UTF8')), 'hex');
  fp := dps_att.fingerprint(p);
  select * into r from dps_conv.proposals where actor = u and request_id = p_request;
  if found then
    if r.request_fingerprint <> fp then return dps_ops.err('conflict', 'That request id was already used for a different change.'); end if;
    if r.session_hash <> hash then return dps_ops.err('conflict', 'That change was prepared in an earlier sign-in. Ask again.'); end if;
    if r.state <> 'pending' then return dps_ops.err('conflict', 'That proposal is no longer open. Ask again.'); end if;
    if r.expires_at <= statement_timestamp() then return dps_ops.err('confirmation_expired', 'That proposal expired. Ask again.'); end if;
    return jsonb_build_object('confirmation', dps_conv.view(r));
  end if;
  -- Wait for a decision already in flight on this scope, so the schedule read below is the one after it.
  perform 1 from dps_conv.proposals where actor = u and campus_id = cid and department_id = did and state = 'pending' for update;

  if from_d is null or from_d < today then return dps_ops.err('validation_failed', 'The start date has already passed.'); end if;
  if to_d < from_d then return dps_ops.err('validation_failed', 'The end date is before the start date.'); end if;
  if coalesce(t_start, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(t_end, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or t_end <= t_start then
    return dps_ops.err('validation_failed', 'The end time must be after the start time.');
  end if;

  select count(*) into n from dps_att.schedule_definitions where campus_id = cid and kind = 'department' and department_id = did and active;
  if n = 0 then return dps_ops.err('validation_failed', 'This department has no working hours of its own yet. Create them in HR Attendance.'); end if;
  if n > 1 then return dps_ops.err('validation_failed', 'This department has more than one schedule. Change it in HR Attendance.'); end if;
  select * into def from dps_att.schedule_definitions where campus_id = cid and kind = 'department' and department_id = did and active;
  select * into cur from dps_att.schedule_versions where definition_id = def.id order by version_no desc limit 1;
  if cur.id is null or cur.day_kind <> 'work' or jsonb_array_length(cur.shifts) <> 1 then
    return dps_ops.err('validation_failed', 'Only a single working shift can be changed here. Use HR Attendance.');
  end if;
  if cur.effective_to is not null then return dps_ops.err('validation_failed', 'The latest hours have an end date. Change them in HR Attendance.'); end if;
  if from_d <= cur.effective_from then
    return dps_ops.err('validation_failed', 'Another change already applies from ' || cur.effective_from || '. Choose a later start date.');
  end if;
  shift := cur.shifts -> 0;
  -- Refuse rather than drop or reshape a setting this function does not know.
  if exists (select 1 from jsonb_object_keys(shift) k where k not in ('start','end','breakMinutes'))
     or coalesce(shift ->> 'breakMinutes', '0') !~ '^[0-9]{1,3}$' then
    return dps_ops.err('validation_failed', 'These hours have settings that cannot be carried forward here. Use HR Attendance.');
  end if;
  if shift ->> 'start' = t_start and shift ->> 'end' = t_end then return dps_ops.err('validation_failed', 'Those are already the working hours.'); end if;
  if t_end::time - t_start::time <= make_interval(mins => coalesce((shift ->> 'breakMinutes')::integer, 0)) then
    return dps_ops.err('validation_failed', 'Those hours are not longer than the break.');
  end if;

  -- Carry every other setting of the latest version forward; only the times and the effective period are new.
  version := jsonb_strip_nulls(jsonb_build_object('effectiveFrom', from_d, 'effectiveTo', to_d, 'weekdays', to_jsonb(cur.weekdays), 'dayKind', cur.day_kind,
    'shifts', jsonb_build_array(shift || jsonb_build_object('start', t_start, 'end', t_end)),
    'graceLateMinutes', cur.grace_late_minutes, 'earlyDepartureMinutes', cur.early_departure_minutes,
    'halfDayThresholdMinutes', cur.half_day_threshold_minutes, 'minWorkingMinutes', cur.min_working_minutes));

  imp := public.dps_attm_read(p_session, 'schedule_impact', jsonb_strip_nulls(jsonb_build_object('campusId', cid, 'departmentId', did,
    'effectiveFrom', from_d, 'effectiveTo', to_d, 'weekdays', version -> 'weekdays')));
  if imp ? 'error' then return imp; end if;
  if (imp ->> 'currentVersion')::integer is distinct from def.version then return dps_ops.err('conflict', 'The schedule changed. Ask again.'); end if;
  if (imp ->> 'reachesFinalizedMonth')::boolean then return dps_ops.err('validation_failed', 'That start date reaches into a finalized month.'); end if;
  if (imp ->> 'sameLevelConflict')::boolean then return dps_ops.err('validation_failed', 'Another department schedule already covers those dates.'); end if;
  if not (imp ->> 'startsAfterCurrent')::boolean then return dps_ops.err('validation_failed', 'Choose a later start date.'); end if;

  update dps_conv.proposals set state = 'superseded', decided_at = statement_timestamp()
   where actor = u and campus_id = cid and department_id = did and state = 'pending';
  -- Retention: this actor's unexecuted rows older than a day. Executed rows are the record of who confirmed what.
  delete from dps_conv.proposals where actor = u and state <> 'executed' and created_at < statement_timestamp() - interval '24 hours';
  insert into dps_conv.proposals(actor, session_hash, tenant_id, campus_id, department_id, action, payload, preview, request_id, request_fingerprint, expires_at)
    values (u, hash, tid, cid, did, 'att.publish_schedule_change',
      jsonb_build_object('campusId', cid, 'departmentId', did, 'expectedVersion', def.version, 'version', version),
      jsonb_build_object('before', dps_att.x_version(cur), 'impact', imp), p_request, fp, statement_timestamp() + interval '10 minutes')
    returning * into r;
  perform dps_att.audit(u, 'conv_prepare', 'ok', r.id, cid);
  return jsonb_build_object('confirmation', dps_conv.view(r));
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

-- Runs the stored payload, once. No argument of the change comes from the caller.
-- Deliberately no exception handler: any raised error aborts the whole statement, so a publication and its
-- recorded outcome commit together or not at all.
create function public.dps_conv_confirm(p_session text, p_proposal uuid, p_decision text)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  r dps_conv.proposals; version jsonb; imp jsonb; res jsonb;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if p_decision is null or p_decision not in ('approve','cancel') or p_proposal is null then return dps_ops.err('invalid_request', 'Unknown decision.'); end if;
  -- The row lock serialises decisions on one proposal.
  select * into r from dps_conv.proposals where id = p_proposal and actor = u for update;
  if not found then return dps_att.deny(u, 'conv_confirm', 'not_found', 'Confirmation not found.'); end if;
  if r.session_hash <> encode(sha256(convert_to(p_session, 'UTF8')), 'hex') then
    return dps_ops.err('conflict', 'That change was prepared in an earlier sign-in. Ask again.');
  end if;
  -- Current authority is rechecked even for a replay.
  if not dps_att.can(u, 'schedule.write', r.campus_id) or not dps_conv.live_scope(r.tenant_id, r.campus_id, r.department_id) then
    return dps_att.deny(u, 'conv_confirm', 'forbidden', 'This account can no longer change those working hours.');
  end if;
  if r.state = 'executed' then
    if p_decision = 'cancel' then return dps_ops.err('conflict', 'That change was already published and cannot be cancelled here.'); end if;
    return jsonb_build_object('result', r.result || jsonb_build_object('replayed', true), 'confirmation', dps_conv.view(r));
  end if;
  if r.state <> 'pending' then return dps_ops.err('conflict', 'That proposal is no longer open. Ask again.'); end if;
  if p_decision = 'cancel' then
    update dps_conv.proposals set state = 'cancelled', decided_at = statement_timestamp() where id = r.id returning * into r;
    perform dps_att.audit(u, 'conv_cancel', 'ok', r.id, r.campus_id);
    return jsonb_build_object('result', jsonb_build_object('cancelled', true), 'confirmation', dps_conv.view(r));
  end if;
  if r.expires_at <= statement_timestamp() then return dps_ops.err('confirmation_expired', 'That proposal expired. Ask again.'); end if;

  perform pg_advisory_xact_lock(hashtext('att:sched:' || r.campus_id));
  version := r.payload -> 'version';
  imp := public.dps_attm_read(p_session, 'schedule_impact', jsonb_strip_nulls(jsonb_build_object('campusId', r.campus_id, 'departmentId', r.department_id,
    'effectiveFrom', version -> 'effectiveFrom', 'effectiveTo', version -> 'effectiveTo', 'weekdays', version -> 'weekdays')));
  if imp ? 'error' then return imp; end if;
  -- The whole preview must still hold. Assignment changes do not take the campus lock, so the staff count stays informative.
  if imp is distinct from r.preview -> 'impact' or (version ->> 'effectiveFrom')::date < dps_ops.today() then
    update dps_conv.proposals set state = 'conflict', decided_at = statement_timestamp() where id = r.id;
    perform dps_att.audit(u, 'conv_confirm', 'conflict', r.id, r.campus_id);
    return dps_ops.err('conflict', 'The schedule changed since you reviewed it. Ask again.');
  end if;

  res := public.dps_attm_write(p_session, 'publish_schedule_change', r.payload, null);
  if res ? 'error' then
    -- Returned, not raised: dps_attm_write has already undone any partial write, and this outcome is kept.
    update dps_conv.proposals set state = case when res #>> '{error,code}' = 'conflict' then 'conflict' else 'failed' end, decided_at = statement_timestamp()
     where id = r.id;
    perform dps_att.audit(u, 'conv_confirm', 'error:' || (res #>> '{error,code}'), r.id, r.campus_id);
    return res;
  end if;
  if res #>> '{schedule,versionId}' is null then raise exception 'publication returned no schedule'; end if;
  update dps_conv.proposals set state = 'executed', result = res || jsonb_build_object('proposalId', r.id), decided_at = statement_timestamp()
   where id = r.id returning * into r;
  perform dps_att.audit(u, 'conv_confirm', 'ok', r.id, r.campus_id);
  return jsonb_build_object('result', r.result, 'confirmation', dps_conv.view(r));
end $$;

revoke all on function public.dps_conv_prepare(text, jsonb, uuid), public.dps_conv_confirm(text, uuid, text) from public, anon;
grant execute on function public.dps_conv_prepare(text, jsonb, uuid), public.dps_conv_confirm(text, uuid, text) to authenticated;

commit;
