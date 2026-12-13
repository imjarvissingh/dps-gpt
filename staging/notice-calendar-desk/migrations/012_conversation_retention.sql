-- F7-E2 A6 synthetic retention. Upgrade-safe: migration 011 remains unchanged.
-- Tombstones retain only a one-way digest of actor/request UUIDs, never proposal payloads or results.
-- A tombstone has no time-based deletion: old consequential request IDs fail closed after proposal cleanup.
begin;
create table dps_conv.request_ids (
  request_key text primary key check (request_key ~ '^[0-9a-f]{64}$')
);
alter table dps_conv.request_ids enable row level security;
revoke all on table dps_conv.request_ids from public, anon, authenticated;

create function dps_conv.request_key(p_actor uuid, p_request uuid) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_actor::text || ':' || p_request::text, 'UTF8')), 'hex')
$$;
revoke all on function dps_conv.request_key(uuid, uuid) from public, anon, authenticated;
insert into dps_conv.request_ids(request_key)
  select distinct dps_conv.request_key(actor, request_id) from dps_conv.proposals;

-- Expired pending proposals use expires_at as the transition reference. Other terminal
-- proposals use decided_at. A locked confirmation row is skipped. This is opportunistic:
-- eligible rows are removed in batches on later successful prepare calls, not at an exact wall-clock deadline.
create function dps_conv.cleanup_proposals(p_actor uuid, p_limit integer default 100) returns integer
language plpgsql volatile set search_path = '' as $$
declare removed integer;
begin
  with victims as (
    select id from dps_conv.proposals
    where actor = p_actor and (
      (state = 'executed' and decided_at < statement_timestamp() - interval '30 days')
       or (state in ('cancelled','superseded','conflict','failed') and decided_at < statement_timestamp() - interval '7 days')
       or (state = 'pending' and expires_at < statement_timestamp() - interval '7 days'))
    order by id limit least(greatest(p_limit, 1), 100) for update skip locked
  )
  delete from dps_conv.proposals p using victims v where p.id = v.id;
  get diagnostics removed = row_count;
  return removed;
end $$;
revoke all on function dps_conv.cleanup_proposals(uuid, integer) from public, anon, authenticated;

-- The existing prepare path gains bounded cleanup and a permanent minimal dedup marker.
-- Authorization, validation, preview, and all publication semantics are unchanged.
create or replace function public.dps_conv_prepare(p_session text, p jsonb, p_request uuid)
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
  perform dps_conv.cleanup_proposals(u, 100);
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
  if exists (select 1 from dps_conv.request_ids where request_key = dps_conv.request_key(u, p_request)) then
    return dps_ops.err('conflict', 'That request id is no longer available. Ask again with a new request.');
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
  insert into dps_conv.request_ids(request_key) values (dps_conv.request_key(u, p_request)) on conflict do nothing;
  get diagnostics n = row_count;
  if n <> 1 then return dps_ops.err('conflict', 'That request id is no longer available. Ask again with a new request.'); end if;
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

commit;
