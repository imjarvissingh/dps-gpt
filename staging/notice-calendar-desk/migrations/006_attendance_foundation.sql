begin;

-- scripts/seed_synthetic_f6.sql). FROZEN after F6-B: later modules add 007_/008_ migrations and new
-- public functions; they never edit this file or replace the functions it defines.
--
-- ENFORCEMENT MECHANISM (the real one, not RLS alone): every table is owned by the migration role, has
-- RLS enabled with no policy, and has ALL privileges revoked from public/anon/authenticated. The only
-- server-held session (hash, uid, revocation, expiry, 20-minute idle) and then checks a module grant,
-- campus/department scope and the target relationship. RLS is defence in depth only.
-- Immutability is enforced by triggers because SECURITY DEFINER code runs as the table owner.
--
-- This migration deliberately changes ONE qualified function, public.dps_ops_session, so that accounts
-- ops RPC are untouched, so ops authorization is unchanged; a session proves identity, never capability.

create schema dps_core;   -- shared session/identity helpers
create schema dps_att;
revoke all on schema dps_core, dps_att from public, anon, authenticated;

-- ---------------------------------------------------------------- attendance tables
create table dps_att.settings (key text primary key, value text not null);
-- 'unconfigured' until a deployment states otherwise; the synthetic seed sets 'synthetic'.
insert into dps_att.settings values ('data_mode', 'unconfigured');

create table dps_att.campuses (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9-]{2,12}$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  timezone text not null default 'Asia/Kolkata' check (timezone = 'Asia/Kolkata'),
  active boolean not null default true
);
create table dps_att.employees (
  id uuid primary key default gen_random_uuid(),
  uid uuid unique,  -- null: employee without a login (assisted entry)
  employee_code text not null unique check (employee_code ~ '^[A-Z0-9-]{2,24}$'),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  category text not null check (category in ('teaching','administration','support','transport')),
  active boolean not null default true
);
create table dps_att.employee_assignments (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references dps_att.employees(id),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid not null references dps_ops.departments(id),
  effective_from date not null,
  effective_to date,
  check (effective_to is null or effective_to >= effective_from)
);
create index assignments_employee on dps_att.employee_assignments (employee_id, effective_from);
-- Module grants. Not ops roles: ops memberships grant nothing here and these grant nothing in ops.
create table dps_att.role_grants (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null,
  role text not null check (role in ('dept_reviewer','hr_reviewer','schedule_admin','leadership_reviewer','product_admin')),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid references dps_ops.departments(id),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  active boolean not null default true,
  expires_on date,
  check ((role = 'dept_reviewer') = (department_id is not null)),
  unique nulls not distinct (uid, role, campus_id, department_id)
);
create index att_grants_uid on dps_att.role_grants (uid) where active;

-- Unknown institutional values are NULL, never a silent default. The engine reports them as
-- configuration_required.
create table dps_att.policy_versions (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references dps_att.campuses(id),
  version_no integer not null check (version_no > 0),
  effective_from date not null,
  grace_late_minutes integer check (grace_late_minutes between 0 and 240),
  early_departure_minutes integer check (early_departure_minutes between 0 and 240),
  half_day_threshold_minutes integer check (half_day_threshold_minutes between 0 and 1440),
  min_working_minutes integer check (min_working_minutes between 0 and 1440),
  correction_deadline_days integer check (correction_deadline_days between 0 and 90),
  absence_evaluation_minutes integer check (absence_evaluation_minutes between 0 and 1440),
  missing_clockout_review_minutes integer check (missing_clockout_review_minutes between 0 and 2880),
  synthetic boolean not null,
  created_by uuid, created_at timestamptz not null default statement_timestamp(),
  unique (campus_id, version_no), unique (campus_id, effective_from)
);
create function dps_att.valid_shifts(s jsonb) returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(s) = 'array' and jsonb_array_length(s) <= 3 and not exists (
    select 1 from jsonb_array_elements(s) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(e ->> 'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or coalesce(e ->> 'end', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or e ->> 'start' = e ->> 'end'
       or (e ? 'breakMinutes' and (jsonb_typeof(e -> 'breakMinutes') <> 'number' or (e ->> 'breakMinutes')::numeric not between 0 and 240)))
$$;
create table dps_att.schedule_definitions (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null references dps_att.campuses(id),
  kind text not null check (kind in ('default','department','employee','event','override')),
  department_id uuid references dps_ops.departments(id),
  employee_id uuid references dps_att.employees(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  active boolean not null default true,
  version integer not null default 1,  -- optimistic lock for concurrent edits
  created_by uuid, created_at timestamptz not null default statement_timestamp(),
  check ((kind = 'department') = (department_id is not null)),
  check ((kind in ('employee','override')) = (employee_id is not null))
);
create table dps_att.schedule_event_assignees (
  definition_id uuid not null references dps_att.schedule_definitions(id),
  employee_id uuid not null references dps_att.employees(id),
  primary key (definition_id, employee_id)
);
-- Append-only. A new version applies from effective_from until a later version of the same definition.
create table dps_att.schedule_versions (
  id uuid primary key default gen_random_uuid(),
  definition_id uuid not null references dps_att.schedule_definitions(id),
  version_no integer not null check (version_no > 0),
  effective_from date not null,
  effective_to date,
  weekdays smallint[] check (weekdays <@ array[1,2,3,4,5,6,7]::smallint[] and cardinality(weekdays) > 0),  -- ISO; null = every date in range
  day_kind text not null check (day_kind in ('work','off')),
  shifts jsonb not null default '[]' check (dps_att.valid_shifts(shifts)),
  grace_late_minutes integer check (grace_late_minutes between 0 and 240),
  early_departure_minutes integer check (early_departure_minutes between 0 and 240),
  half_day_threshold_minutes integer check (half_day_threshold_minutes between 0 and 1440),
  min_working_minutes integer check (min_working_minutes between 0 and 1440),
  created_by uuid, created_at timestamptz not null default statement_timestamp(),
  check (effective_to is null or effective_to >= effective_from),
  check ((day_kind = 'work') = (jsonb_array_length(shifts) > 0)),
  unique (definition_id, version_no), unique (definition_id, effective_from)
);
create table dps_att.working_day_calendar (
  campus_id uuid not null references dps_att.campuses(id),
  day date not null,
  kind text not null check (kind = 'holiday'),
  name text not null check (length(btrim(name)) between 1 and 80),
  primary key (campus_id, day)
);

create table dps_att.attendance_events (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references dps_att.employees(id),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid not null references dps_ops.departments(id),
  event_type text not null check (event_type in ('clock_in','clock_out')),
  occurred_at timestamptz not null default statement_timestamp(),
  ist_date date not null,
  work_date date,  -- pairing hint set at punch time; the engine's association is authoritative
  source text not null check (source in ('self','assisted','system')),
  entered_by uuid not null,
  client_request_id uuid not null,
  request_fingerprint text not null,
  created_at timestamptz not null default statement_timestamp(),
  unique (employee_id, client_request_id)
);
create index events_employee_time on dps_att.attendance_events (employee_id, occurred_at desc);
-- Evidence is segregated and synthetic: a status only. No coordinates, no image, no template.
create table dps_att.presence_evidence_refs (
  event_id uuid primary key references dps_att.attendance_events(id),
  status text not null check (status in ('simulated_available','simulated_location_unavailable','simulated_photo_unavailable','simulated_needs_review')),
  created_at timestamptz not null default statement_timestamp()
);

create table dps_att.requests (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references dps_att.employees(id),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid not null references dps_ops.departments(id),
  kind text not null check (kind in ('leave','on_duty','correction')),
  from_date date not null,
  to_date date not null,
  leave_type text check (leave_type in ('casual','sick','earned','maternity','emergency','other')),
  part text check (part in ('full','first_half','second_half')),
  part_minutes integer check (part_minutes between 1 and 720),
  duty_type text check (duty_type in ('training','competition','coe_visit','bus_trip','inter_campus','other')),
  correction_event_type text check (correction_event_type in ('clock_in','clock_out')),
  proposed_at timestamptz,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  state text not null default 'pending' check (state in ('pending','approved','rejected','cancelled','revoked')),
  version integer not null default 1,
  client_request_id uuid not null,
  request_fingerprint text not null,
  created_by uuid not null,
  created_at timestamptz not null default statement_timestamp(),
  decided_by uuid, decided_at timestamptz,
  check (to_date >= from_date and to_date - from_date <= 92),
  check (kind <> 'leave' or (leave_type is not null and part is not null and duty_type is null and correction_event_type is null and proposed_at is null
         and ((part = 'full' and part_minutes is null) or (part <> 'full' and part_minutes is not null and from_date = to_date)))),
  check (kind <> 'on_duty' or (duty_type is not null and leave_type is null and part is null and part_minutes is null and correction_event_type is null and proposed_at is null)),
  check (kind <> 'correction' or (from_date = to_date and correction_event_type is not null and proposed_at is not null
         and leave_type is null and part is null and part_minutes is null and duty_type is null)),
  unique (employee_id, client_request_id)
);
create index requests_scope on dps_att.requests (campus_id, department_id, state, from_date);
create table dps_att.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references dps_att.requests(id),
  decision text not null check (decision in ('approve','reject','revoke')),
  decided_by uuid not null,
  decider_role text not null,
  reason text check (length(reason) <= 500),
  client_request_id uuid not null,
  at timestamptz not null default statement_timestamp(),
  unique (request_id, client_request_id)
);

create table dps_att.daily_calculations (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references dps_att.employees(id),
  campus_id uuid not null references dps_att.campuses(id),
  department_id uuid not null references dps_ops.departments(id),
  work_date date not null,
  calc_no integer not null check (calc_no > 0),
  kind text not null check (kind in ('calculated','amended')),
  amend_reason text check (length(btrim(amend_reason)) between 10 and 500),
  presence_state text not null check (presence_state in ('present','absent','on_leave','on_duty','scheduled_off','pending','unresolved')),
  review_required boolean not null,
  flags text[] not null check (cardinality(flags) <= 40),
  result jsonb not null check (jsonb_typeof(result) = 'object' and pg_column_size(result) < 20000),
  schedule_version_id uuid references dps_att.schedule_versions(id),
  policy_version_id uuid references dps_att.policy_versions(id),
  engine_version text not null check (length(engine_version) between 1 and 40),
  input_digest text not null check (input_digest ~ '^[0-9a-f]{64}$'),
  reference_time timestamptz not null,
  recorded_by uuid not null,
  recorded_at timestamptz not null default statement_timestamp(),
  unique (employee_id, work_date, calc_no),
  check ((kind = 'amended') = (amend_reason is not null))
);
create index calcs_scope on dps_att.daily_calculations (campus_id, work_date, department_id);
-- A finalized period exists only as a row here; reopening is never done, amendments are new revisions.
create table dps_att.monthly_periods (
  campus_id uuid not null references dps_att.campuses(id),
  month date not null check (month = date_trunc('month', month)::date),
  finalized_at timestamptz not null default statement_timestamp(),
  finalized_by uuid not null,
  unresolved_acknowledged integer not null default 0,
  primary key (campus_id, month)
);
create table dps_att.monthly_summary_versions (
  id uuid primary key default gen_random_uuid(),
  campus_id uuid not null,
  month date not null,
  employee_id uuid not null references dps_att.employees(id),
  revision integer not null check (revision > 0),
  kind text not null check (kind in ('finalized','amended')),
  counts jsonb not null,
  unresolved_count integer not null,
  policy_version_ids uuid[] not null default '{}',
  schedule_version_ids uuid[] not null default '{}',
  reason text check (length(btrim(reason)) between 10 and 500),
  supersedes_id uuid references dps_att.monthly_summary_versions(id),
  created_by uuid not null,
  created_at timestamptz not null default statement_timestamp(),
  foreign key (campus_id, month) references dps_att.monthly_periods(campus_id, month),
  unique (employee_id, month, revision),
  check ((kind = 'amended') = (reason is not null))
);
-- Ids and outcomes only: never request reasons, names or evidence.
create table dps_att.audit_events (
  id bigint generated always as identity primary key,
  actor uuid, action text not null, outcome text not null, target_id uuid, campus_id uuid,
  at timestamptz not null default statement_timestamp()
);

-- ---------------------------------------------------------------- RLS and privileges (defence in depth)
do $$ declare t record; begin
  for t in select schemaname, tablename from pg_tables where schemaname in ('dps_att') loop
    execute format('alter table %I.%I enable row level security', t.schemaname, t.tablename);
  end loop;
end $$;
revoke all on all tables in schema dps_att from public, anon, authenticated;

-- ---------------------------------------------------------------- immutability and state machines
create function dps_core.append_only() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'append-only record' using errcode = '23001'; end $$;
do $$ declare t text; begin
  foreach t in array array['dps_att.attendance_events','dps_att.presence_evidence_refs','dps_att.schedule_versions','dps_att.policy_versions',
    'dps_att.approval_decisions','dps_att.audit_events','dps_att.daily_calculations','dps_att.monthly_periods','dps_att.monthly_summary_versions'] loop
    execute format('create trigger append_only before update or delete on %s for each row execute function dps_core.append_only()', t);
    execute format('create trigger no_truncate before truncate on %s for each statement execute function dps_core.append_only()', t);
  end loop;
end $$;

-- Every check below first takes the campus month lock in SHARED mode (held to the end of the transaction).
-- finalize_month holds it EXCLUSIVELY, so a writer either commits before a finalization starts or sees the
-- finalized month afterwards; there is no window between the check and the write.
create function dps_att.month_locked(p_campus uuid, p_day date) returns boolean language plpgsql volatile set search_path = '' as $$
begin
  perform pg_advisory_xact_lock_shared(hashtext('att:month:' || p_campus));
  return exists (select 1 from dps_att.monthly_periods where campus_id = p_campus and month = date_trunc('month', p_day)::date);
end $$;
create function dps_att.range_locked(p_campus uuid, p_from date, p_to date) returns boolean language plpgsql volatile set search_path = '' as $$
begin
  perform pg_advisory_xact_lock_shared(hashtext('att:month:' || p_campus));
  return exists (select 1 from dps_att.monthly_periods where campus_id = p_campus
    and month <= date_trunc('month', p_to)::date and (month + interval '1 month')::date > p_from);
end $$;
-- True when an effective date would take effect inside, or before the end of, the latest finalized month.
create function dps_att.reaches_finalized(p_campus uuid, p_from date) returns boolean language plpgsql volatile set search_path = '' as $$
begin
  perform pg_advisory_xact_lock_shared(hashtext('att:month:' || p_campus));
  return exists (select 1 from dps_att.monthly_periods where campus_id = p_campus and (month + interval '1 month')::date > p_from);
end $$;
create function dps_att.events_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  new.ist_date := (new.occurred_at at time zone 'Asia/Kolkata')::date;
  if dps_att.month_locked(new.campus_id, new.ist_date) then raise exception 'finalized month' using errcode = '23001'; end if;
  return new;
end $$;
create trigger events_guard before insert on dps_att.attendance_events for each row execute function dps_att.events_guard();

create function dps_att.calcs_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.kind = 'amended') <> dps_att.month_locked(new.campus_id, new.work_date) then
    raise exception 'calculation kind does not match the month state' using errcode = '23001';
  end if;
  return new;
end $$;
create trigger calcs_guard before insert on dps_att.daily_calculations for each row execute function dps_att.calcs_guard();

-- Overlapping assignments for one employee are refused (serialised per employee).
create function dps_att.assignment_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('att:assign:' || new.employee_id));
  if exists (select 1 from dps_att.employee_assignments a where a.employee_id = new.employee_id and a.id <> new.id
      and a.effective_from <= coalesce(new.effective_to, 'infinity'::date) and coalesce(a.effective_to, 'infinity'::date) >= new.effective_from) then
    raise exception 'overlapping assignment' using errcode = '23P01';
  end if;
  return new;
end $$;
create trigger assignment_guard before insert or update on dps_att.employee_assignments for each row execute function dps_att.assignment_guard();

create function dps_att.requests_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'requests are never deleted' using errcode = '23001'; end if;
  if dps_att.range_locked(new.campus_id, new.from_date, new.to_date) then raise exception 'finalized month' using errcode = '23001'; end if;
  if tg_op = 'UPDATE' then
    if (old.id, old.employee_id, old.campus_id, old.department_id, old.kind, old.from_date, old.to_date, old.leave_type, old.part, old.part_minutes,
        old.duty_type, old.correction_event_type, old.proposed_at, old.reason, old.client_request_id, old.created_by, old.created_at)
       is distinct from (new.id, new.employee_id, new.campus_id, new.department_id, new.kind, new.from_date, new.to_date, new.leave_type, new.part, new.part_minutes,
        new.duty_type, new.correction_event_type, new.proposed_at, new.reason, new.client_request_id, new.created_by, new.created_at) then
      raise exception 'request content is immutable' using errcode = '23001';
    end if;
    if not ((old.state = 'pending' and new.state in ('approved','rejected','cancelled')) or (old.state = 'approved' and new.state = 'revoked')) then
      raise exception 'invalid request transition % -> %', old.state, new.state using errcode = '23001';
    end if;
    if new.version <> old.version + 1 then raise exception 'version must advance by one' using errcode = '23001'; end if;
  end if;
  return new;
end $$;
create trigger requests_guard before insert or update or delete on dps_att.requests for each row execute function dps_att.requests_guard();

-- ---------------------------------------------------------------- shared session and identity
create function dps_att.my_roles(u uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(distinct r order by r), '[]'::jsonb) from (
    select 'employee' as r from dps_att.employees e where e.uid = u and e.active
    union all select g.role from dps_att.role_grants g where g.uid = u and g.active and (g.expires_on is null or g.expires_on >= dps_ops.today())) x
$$;
create function dps_core.has_access(u uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id where m.uid = u and m.active and d.active)
      or dps_att.my_roles(u) <> '[]'::jsonb
$$;
-- Same session checks as dps_ops.actor, but eligibility is "any module access". Bumps last_seen_at.
create function dps_core.actor(p_session text) returns uuid language plpgsql volatile set search_path = '' as $$
declare u uuid := (select auth.uid()); found_uid uuid;
begin
  if u is null or p_session is null then return null; end if;
  update dps_ops.sessions set last_seen_at = statement_timestamp()
    where token_hash = encode(sha256(convert_to(p_session, 'UTF8')), 'hex') and uid = u and revoked_at is null
      and expires_at > statement_timestamp() and last_seen_at > statement_timestamp() - interval '20 minutes'
    returning uid into found_uid;
  if found_uid is null or not dps_core.has_access(u) then return null; end if;
  return u;
end $$;
create function dps_core.me(u uuid, p_session text) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'userId', u,
    'displayName', coalesce(
      (select min(m.display_name) from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id where m.uid = u and m.active and d.active),
      (select min(e.display_name) from dps_att.employees e where e.uid = u and e.active),
      (select min(g.display_name) from dps_att.role_grants g where g.uid = u and g.active),
      'Signed-in user'),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'slug', d.slug, 'role', m.role) order by d.name)
        from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id where m.uid = u and m.active and d.active), '[]'::jsonb),
    'modules', jsonb_build_object('attendance', dps_att.my_roles(u)),
    'expiresAt', (select s.expires_at from dps_ops.sessions s where s.token_hash = encode(sha256(convert_to(p_session, 'UTF8')), 'hex')))
$$;

-- The one qualified function this migration replaces: identical to 005 except 'open' and 'me' accept any
-- module access (via dps_core) instead of requiring an ops membership.
create or replace function public.dps_ops_session(p_op text, p_session text, p_ttl integer default 3600)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := (select auth.uid());
  claim text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id';
  hash text := encode(sha256(convert_to(coalesce(p_session, ''), 'UTF8')), 'hex');
begin
  if u is null then return dps_ops.err('unauthenticated', 'Sign in to continue.'); end if;
  if p_op = 'open' then
    if p_session is null or length(p_session) < 32 then return dps_ops.err('invalid_request', 'Invalid session.'); end if;
    if not dps_core.has_access(u) then
      return dps_ops.deny(u, 'session_open', 'forbidden', 'This account has no operations role.');
    end if;
    if claim is not null and exists (select 1 from dps_ops.sessions s
        where s.uid = u and s.auth_session_id = claim and s.revoked_at is not null) then
      return dps_ops.deny(u, 'session_open', 'unauthenticated', 'This sign-in has ended. Sign in again.');
    end if;
    delete from dps_ops.sessions where uid = u and expires_at < statement_timestamp() - interval '7 days';
    insert into dps_ops.sessions(token_hash, uid, auth_session_id, expires_at)
      values (hash, u, claim, statement_timestamp() + make_interval(secs => least(greatest(coalesce(p_ttl, 3600), 60), 3600)));
    insert into dps_ops.events(actor, action, outcome) values (u, 'session_open', 'ok');
    return dps_core.me(u, p_session);
  elsif p_op = 'me' then
    if dps_core.actor(p_session) is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
    return dps_core.me(u, p_session);
  elsif p_op = 'close' then
    update dps_ops.sessions set revoked_at = statement_timestamp()
      where uid = u and revoked_at is null and (token_hash = hash or (claim is not null and auth_session_id = claim));
    insert into dps_ops.events(actor, action, outcome) values (u, 'session_close', 'ok');
    return jsonb_build_object('ok', true);
  end if;
  return dps_ops.err('invalid_request', 'Unknown session operation.');
end $$;

-- ---------------------------------------------------------------- attendance authorization
create function dps_att.has_grant(u uuid, p_roles text[], p_campus uuid, p_dept uuid default null) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from dps_att.role_grants g where g.uid = u and g.active and g.role = any(p_roles)
    and (g.expires_on is null or g.expires_on >= dps_ops.today())
    and g.campus_id = p_campus and (g.department_id is null or g.department_id = p_dept))
$$;
-- The capability matrix. product_admin, guards and reception appear nowhere: no implicit data access.
create function dps_att.can(u uuid, cap text, p_campus uuid, p_dept uuid default null) returns boolean
language sql stable set search_path = '' as $$
  select case cap
    when 'dept.read' then dps_att.has_grant(u, array['dept_reviewer','hr_reviewer','leadership_reviewer'], p_campus, p_dept)
    when 'campus.read' then dps_att.has_grant(u, array['hr_reviewer','leadership_reviewer'], p_campus)
    when 'request.decide' then dps_att.has_grant(u, array['dept_reviewer','hr_reviewer'], p_campus, p_dept)
    when 'assisted.punch' then dps_att.has_grant(u, array['dept_reviewer','hr_reviewer'], p_campus, p_dept)
    when 'evidence.read' then dps_att.has_grant(u, array['dept_reviewer','hr_reviewer'], p_campus, p_dept)
    when 'schedule.read' then dps_att.has_grant(u, array['schedule_admin','hr_reviewer','leadership_reviewer'], p_campus)
    when 'schedule.write' then dps_att.has_grant(u, array['schedule_admin'], p_campus)
    when 'policy.write' then dps_att.has_grant(u, array['hr_reviewer'], p_campus)
    when 'calc.record' then dps_att.has_grant(u, array['hr_reviewer'], p_campus)
    when 'month.read' then dps_att.has_grant(u, array['hr_reviewer','leadership_reviewer'], p_campus)
    when 'month.finalize' then dps_att.has_grant(u, array['hr_reviewer'], p_campus)
    else false end
$$;
create function dps_att.employee_of(u uuid) returns uuid language sql stable set search_path = '' as $$
  select e.id from dps_att.employees e where e.uid = u and e.active
$$;
create function dps_att.assignment_on(emp uuid, d date) returns dps_att.employee_assignments language sql stable set search_path = '' as $$
  select a.* from dps_att.employee_assignments a join dps_att.employees e on e.id = a.employee_id join dps_att.campuses c on c.id = a.campus_id
   where a.employee_id = emp and e.active and c.active and a.effective_from <= d and (a.effective_to is null or a.effective_to >= d) limit 1
$$;
create function dps_att.audit(u uuid, p_action text, p_outcome text, p_target uuid, p_campus uuid default null) returns void
language sql volatile set search_path = '' as $$
  insert into dps_att.audit_events(actor, action, outcome, target_id, campus_id) values (u, left(p_action, 60), left(p_outcome, 60), p_target, p_campus)
$$;
create function dps_att.deny(u uuid, p_action text, p_code text, p_message text) returns jsonb language plpgsql volatile set search_path = '' as $$
begin perform dps_att.audit(u, p_action, 'denied:' || p_code, null); return dps_ops.err(p_code, p_message); end $$;
create function dps_att.fingerprint(p jsonb) returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p::text, 'UTF8')), 'hex')
$$;

-- The deterministic engine's input contract (lib/att/policy.mjs consumes exactly this shape).
create function dps_att.engine_inputs(emp uuid, d_from date, d_to date, with_evidence boolean) returns jsonb
language sql stable set search_path = '' as $$
  with asg as (
    select a.* from dps_att.employee_assignments a
     where a.employee_id = emp and a.effective_from <= d_to + 1 and (a.effective_to is null or a.effective_to >= d_from - 1)),
  defs as (
    select sd.* from dps_att.schedule_definitions sd
     where sd.active and sd.campus_id in (select campus_id from asg)
       and (sd.kind = 'default'
         or (sd.kind = 'department' and sd.department_id in (select department_id from asg))
         or (sd.kind in ('employee','override') and sd.employee_id = emp)
         or (sd.kind = 'event' and exists (select 1 from dps_att.schedule_event_assignees ea where ea.definition_id = sd.id and ea.employee_id = emp))))
  select jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'code', e.employee_code, 'name', e.display_name, 'category', e.category) from dps_att.employees e where e.id = emp),
    'range', jsonb_build_object('from', d_from, 'to', d_to),
    'assignments', (select coalesce(jsonb_agg(jsonb_build_object('campusId', campus_id, 'departmentId', department_id,
        'effectiveFrom', effective_from, 'effectiveTo', effective_to) order by effective_from), '[]'::jsonb) from asg),
    'schedules', (select coalesce(jsonb_agg(jsonb_build_object('definitionId', sd.id, 'definitionVersion', sd.version, 'level', sd.kind,
        'campusId', sd.campus_id, 'departmentId', sd.department_id, 'employeeId', sd.employee_id,
        'versionId', sv.id, 'versionNo', sv.version_no, 'effectiveFrom', sv.effective_from, 'effectiveTo', sv.effective_to,
        'weekdays', sv.weekdays, 'dayKind', sv.day_kind, 'shifts', sv.shifts,
        'params', jsonb_build_object('graceLateMinutes', sv.grace_late_minutes, 'earlyDepartureMinutes', sv.early_departure_minutes,
          'halfDayThresholdMinutes', sv.half_day_threshold_minutes, 'minWorkingMinutes', sv.min_working_minutes))
        order by sd.id, sv.version_no), '[]'::jsonb)
      from defs sd join dps_att.schedule_versions sv on sv.definition_id = sd.id where sv.effective_from <= d_to + 1),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('campusId', campus_id, 'date', day, 'name', name) order by day), '[]'::jsonb)
      from dps_att.working_day_calendar where campus_id in (select campus_id from asg) and day between d_from - 1 and d_to + 1),
    'policies', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'campusId', p.campus_id, 'versionNo', p.version_no,
        'effectiveFrom', p.effective_from, 'synthetic', p.synthetic,
        'params', jsonb_build_object('graceLateMinutes', p.grace_late_minutes, 'earlyDepartureMinutes', p.early_departure_minutes,
          'halfDayThresholdMinutes', p.half_day_threshold_minutes, 'minWorkingMinutes', p.min_working_minutes,
          'correctionDeadlineDays', p.correction_deadline_days, 'absenceEvaluationMinutes', p.absence_evaluation_minutes,
          'missingClockoutReviewMinutes', p.missing_clockout_review_minutes)) order by p.campus_id, p.version_no), '[]'::jsonb)
      from dps_att.policy_versions p where p.campus_id in (select campus_id from asg) and p.effective_from <= d_to + 1),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('id', ev.id, 'type', ev.event_type, 'at', ev.occurred_at, 'istDate', ev.ist_date,
        'workDate', ev.work_date, 'source', ev.source,
        'evidence', case when with_evidence then (select r.status from dps_att.presence_evidence_refs r where r.event_id = ev.id) end) order by ev.occurred_at, ev.id), '[]'::jsonb)
      from dps_att.attendance_events ev where ev.employee_id = emp and ev.ist_date between d_from - 1 and d_to + 1),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'state', r.state, 'fromDate', r.from_date, 'toDate', r.to_date,
        'leaveType', r.leave_type, 'part', r.part, 'partMinutes', r.part_minutes, 'dutyType', r.duty_type,
        'correctionEventType', r.correction_event_type, 'proposedAt', r.proposed_at, 'decidedAt', r.decided_at) order by r.created_at, r.id), '[]'::jsonb)
      from dps_att.requests r where r.employee_id = emp and r.state in ('approved','pending') and r.from_date <= d_to + 1 and r.to_date >= d_from - 1),
    'finalizedMonths', (select coalesce(jsonb_agg(m.month order by m.month), '[]'::jsonb) from dps_att.monthly_periods m
      where m.campus_id in (select campus_id from asg) and m.month <= date_trunc('month', d_to)::date and (m.month + interval '1 month')::date > d_from))
$$;

-- Same-level schedule overlap check used at save time (the engine detects it again at read time).
create function dps_att.schedule_conflicts(p_campus uuid, p_kind text, p_dept uuid, p_emp uuid, p_assignees uuid[],
  p_from date, p_to date, p_weekdays smallint[], p_exclude uuid) returns integer language sql stable set search_path = '' as $$
  select count(distinct s.definition_id)::int from (
    select sv.definition_id, sv.effective_from, sv.weekdays,
      least(coalesce(sv.effective_to, 'infinity'::date), coalesce(lead(sv.effective_from) over (partition by sv.definition_id order by sv.effective_from) - 1, 'infinity'::date)) as span_to
    from dps_att.schedule_versions sv) s
  join dps_att.schedule_definitions sd on sd.id = s.definition_id
  where sd.active and sd.campus_id = p_campus and sd.kind = p_kind and sd.id is distinct from p_exclude
    and (p_kind = 'default'
      or (p_kind = 'department' and sd.department_id = p_dept)
      or (p_kind in ('employee','override') and sd.employee_id = p_emp)
      or (p_kind = 'event' and exists (select 1 from dps_att.schedule_event_assignees ea where ea.definition_id = sd.id and ea.employee_id = any(p_assignees))))
    and s.effective_from <= coalesce(p_to, 'infinity'::date) and s.span_to >= p_from
    and (s.weekdays is null or p_weekdays is null or s.weekdays && p_weekdays)
$$;

-- Monthly aggregate over the CURRENT calculation of each day (highest calc_no).
create function dps_att.summarize(emp uuid, p_campus uuid, p_month date) returns jsonb language sql stable set search_path = '' as $$
  with cur as (
    select distinct on (c.work_date) c.* from dps_att.daily_calculations c
     where c.employee_id = emp and c.campus_id = p_campus and c.work_date >= p_month and c.work_date < (p_month + interval '1 month')::date
     order by c.work_date, c.calc_no desc),
  asg_days as (
    select count(*) as n from generate_series(p_month::timestamp, (p_month + interval '1 month' - interval '1 day')::timestamp, interval '1 day') g(day)
     where exists (select 1 from dps_att.employee_assignments a where a.employee_id = emp and a.campus_id = p_campus
       and a.effective_from <= g.day::date and (a.effective_to is null or a.effective_to >= g.day::date))),
  req as (
    select count(*) as n from dps_att.requests r where r.employee_id = emp and r.campus_id = p_campus and r.state = 'pending'
       and r.from_date <= (p_month + interval '1 month' - interval '1 day')::date and r.to_date >= p_month)
  select jsonb_build_object(
    'daysCalculated', (select count(*) from cur), 'daysAssigned', (select n from asg_days),
    'uncalculatedDays', greatest((select n from asg_days) - (select count(*) from cur), 0),
    'present', (select count(*) from cur where presence_state = 'present'),
    'absent', (select count(*) from cur where presence_state = 'absent'),
    'onLeave', (select count(*) from cur where presence_state = 'on_leave'),
    'onDuty', (select count(*) from cur where presence_state = 'on_duty'),
    'scheduledOff', (select count(*) from cur where presence_state = 'scheduled_off'),
    'pending', (select count(*) from cur where presence_state in ('pending','unresolved')),
    'lateArrivals', (select count(*) from cur where 'late_arrival' = any(flags)),
    'earlyDepartures', (select count(*) from cur where 'early_departure' = any(flags)),
    'halfDays', (select count(*) from cur where 'half_day' = any(flags)),
    'missingClockIn', (select count(*) from cur where 'missing_clock_in' = any(flags)),
    'missingClockOut', (select count(*) from cur where 'missing_clock_out' = any(flags)),
    'reviewRequired', (select count(*) from cur where review_required),
    'pendingRequests', (select n from req),
    'recordedMinutes', (select coalesce(sum((result #>> '{durations,recordedMinutes}')::int), 0) from cur),
    'scheduledMinutes', (select coalesce(sum((result #>> '{durations,scheduledMinutes}')::int), 0) from cur),
    'additionalMinutes', (select coalesce(sum((result #>> '{durations,additionalMinutes}')::int), 0) from cur))
$$;
create function dps_att.unresolved(c jsonb) returns integer language sql immutable set search_path = '' as $$
  select (c ->> 'reviewRequired')::int + (c ->> 'pending')::int + (c ->> 'uncalculatedDays')::int + (c ->> 'pendingRequests')::int
$$;

-- ---------------------------------------------------------------- public.dps_att_read
create function public.dps_att_read(p_session text, p_action text, p jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  today date := dps_ops.today();
  d_from date; d_to date;
  lim integer; emp uuid; t dps_att.employees; a dps_att.employee_assignments; campus uuid;
  rows jsonb; evid boolean;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if dps_att.my_roles(u) = '[]'::jsonb then return dps_att.deny(u, p_action, 'forbidden', 'This account has no attendance access.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
  d_from := coalesce((p ->> 'from')::date, today); d_to := coalesce((p ->> 'to')::date, d_from);
  lim := least(greatest(coalesce((p ->> 'limit')::integer, 50), 1), 200);
  if d_to < d_from or d_to - d_from > 61 then return dps_ops.err('validation_failed', 'Choose a date range of 62 days or less.'); end if;

  if p_action in ('my_today', 'my_history') then
    emp := dps_att.employee_of(u);
    if emp is null then return dps_att.deny(u, p_action, 'forbidden', 'This account has no attendance record.'); end if;
    a := dps_att.assignment_on(emp, today);
    if a.id is null then return dps_att.deny(u, p_action, 'forbidden', 'This account has no current attendance assignment.'); end if;
    if p_action = 'my_today' then
      return jsonb_build_object('workDate', today, 'now', statement_timestamp(), 'inputs', dps_att.engine_inputs(emp, today - 1, today + 1, true));
    end if;
    return jsonb_build_object('inputs', dps_att.engine_inputs(emp, d_from, d_to, true));

  elsif p_action = 'calc_inputs' then
    select * into t from dps_att.employees where id = (p ->> 'employeeId')::uuid;
    if t.id is null or not (
        coalesce(t.uid = u, false)
        or (exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= d_to and (x.effective_to is null or x.effective_to >= d_from))
            and not exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= d_to and (x.effective_to is null or x.effective_to >= d_from)
              and not dps_att.can(u, 'dept.read', x.campus_id, x.department_id)))) then
      return dps_att.deny(u, p_action, 'not_found', 'Employee not found.');
    end if;
    evid := coalesce(t.uid = u, false) or not exists (select 1 from dps_att.employee_assignments x where x.employee_id = t.id and x.effective_from <= d_to and (x.effective_to is null or x.effective_to >= d_from)
              and not dps_att.can(u, 'evidence.read', x.campus_id, x.department_id));
    return jsonb_build_object('inputs', dps_att.engine_inputs(t.id, d_from, d_to, evid));

  elsif p_action = 'list_requests' then
    select coalesce(jsonb_agg(x.item order by x.created_at desc, x.id), '[]'::jsonb) into rows from (
      select r.id, r.created_at, jsonb_build_object('id', r.id, 'kind', r.kind, 'state', r.state, 'version', r.version,
        'employeeId', r.employee_id, 'employee', e.display_name, 'departmentId', r.department_id,
        'fromDate', r.from_date, 'toDate', r.to_date, 'leaveType', r.leave_type, 'part', r.part, 'partMinutes', r.part_minutes,
        'dutyType', r.duty_type, 'correctionEventType', r.correction_event_type, 'proposedAt', r.proposed_at,
        'reason', r.reason, 'createdAt', r.created_at, 'decidedAt', r.decided_at) as item
      from dps_att.requests r join dps_att.employees e on e.id = r.employee_id
      where r.from_date <= d_to and r.to_date >= d_from
        and (p ->> 'state' is null or r.state = p ->> 'state')
        and (p ->> 'departmentId' is null or r.department_id = (p ->> 'departmentId')::uuid)
        and (e.uid = u or dps_att.can(u, 'dept.read', r.campus_id, r.department_id))
      order by r.created_at desc, r.id limit lim) x;
    return jsonb_build_object('requests', rows);

  elsif p_action = 'list_calculations' then
    select coalesce(jsonb_agg(x.item order by x.work_date desc, x.name), '[]'::jsonb) into rows from (
      select distinct on (c.employee_id, c.work_date) c.work_date, e.display_name as name, jsonb_build_object('id', c.id, 'employeeId', c.employee_id,
        'employee', e.display_name, 'departmentId', c.department_id, 'workDate', c.work_date, 'calcNo', c.calc_no, 'kind', c.kind,
        'presenceState', c.presence_state, 'reviewRequired', c.review_required,
        'flags', case when e.uid = u or dps_att.can(u, 'evidence.read', c.campus_id, c.department_id) then c.flags
                      else (select coalesce(array_agg(f), '{}') from unnest(c.flags) f where f not like 'evidence\_%') end,
        'scheduleVersionId', c.schedule_version_id, 'policyVersionId', c.policy_version_id, 'engineVersion', c.engine_version) as item
      from dps_att.daily_calculations c join dps_att.employees e on e.id = c.employee_id
      where c.work_date between d_from and d_to
        and (p ->> 'departmentId' is null or c.department_id = (p ->> 'departmentId')::uuid)
        and (coalesce((p ->> 'reviewOnly')::boolean, false) is false or c.review_required)
        and (e.uid = u or dps_att.can(u, 'dept.read', c.campus_id, c.department_id))
      order by c.employee_id, c.work_date, c.calc_no desc) x;
    return jsonb_build_object('calculations', rows);

  elsif p_action = 'list_schedules' then
    campus := (p ->> 'campusId')::uuid;
    if campus is null or not dps_att.can(u, 'schedule.read', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot view schedules.'); end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', sd.id, 'kind', sd.kind, 'name', sd.name, 'version', sd.version, 'departmentId', sd.department_id,
        'employeeId', sd.employee_id, 'active', sd.active,
        'versions', (select jsonb_agg(jsonb_build_object('id', sv.id, 'versionNo', sv.version_no, 'effectiveFrom', sv.effective_from, 'effectiveTo', sv.effective_to,
            'weekdays', sv.weekdays, 'dayKind', sv.day_kind, 'shifts', sv.shifts) order by sv.version_no) from dps_att.schedule_versions sv where sv.definition_id = sd.id))
      order by sd.kind, sd.name), '[]'::jsonb) into rows from dps_att.schedule_definitions sd where sd.campus_id = campus;
    return jsonb_build_object('schedules', rows,
      'policies', (select coalesce(jsonb_agg(jsonb_build_object('id', pv.id, 'versionNo', pv.version_no, 'effectiveFrom', pv.effective_from, 'synthetic', pv.synthetic) order by pv.version_no), '[]'::jsonb)
                   from dps_att.policy_versions pv where pv.campus_id = campus));

  elsif p_action = 'get_month' then
    campus := (p ->> 'campusId')::uuid;
    d_from := date_trunc('month', (p ->> 'month')::date)::date;
    if campus is null or not dps_att.can(u, 'month.read', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot view monthly summaries.'); end if;
    return jsonb_build_object('month', d_from,
      'finalized', (select jsonb_build_object('finalizedAt', mp.finalized_at, 'unresolvedAcknowledged', mp.unresolved_acknowledged) from dps_att.monthly_periods mp where mp.campus_id = campus and mp.month = d_from),
      'summaries', (select coalesce(jsonb_agg(jsonb_build_object('employeeId', s.employee_id, 'employee', e.display_name, 'revision', s.revision, 'kind', s.kind,
          'counts', s.counts, 'unresolvedCount', s.unresolved_count, 'policyVersionIds', s.policy_version_ids, 'scheduleVersionIds', s.schedule_version_ids,
          'reason', s.reason, 'supersedesId', s.supersedes_id, 'createdAt', s.created_at) order by e.display_name, s.revision), '[]'::jsonb)
        from dps_att.monthly_summary_versions s join dps_att.employees e on e.id = s.employee_id where s.campus_id = campus and s.month = d_from),
      'live', case when not exists (select 1 from dps_att.monthly_periods mp where mp.campus_id = campus and mp.month = d_from) then
        (select coalesce(jsonb_agg(jsonb_build_object('employeeId', e.id, 'employee', e.display_name, 'counts', dps_att.summarize(e.id, campus, d_from)) order by e.display_name), '[]'::jsonb)
         from dps_att.employees e where exists (select 1 from dps_att.employee_assignments x where x.employee_id = e.id and x.campus_id = campus
           and x.effective_from < (d_from + interval '1 month')::date and (x.effective_to is null or x.effective_to >= d_from))) end);
  end if;
  return dps_ops.err('invalid_request', 'Unknown attendance operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

-- ---------------------------------------------------------------- public.dps_att_write
create function public.dps_att_write(p_session text, p_action text, p jsonb, p_request uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_core.actor(p_session);
  today date := dps_ops.today();
  fp text; emp uuid; t dps_att.employees; a dps_att.employee_assignments; ev dps_att.attendance_events; last dps_att.attendance_events;
  r dps_att.requests; def dps_att.schedule_definitions; sv dps_att.schedule_versions; pv dps_att.policy_versions; calc dps_att.daily_calculations;
  v jsonb; knd text; campus uuid; dept uuid; typ text; evidence text; src text; wd date; n integer; decision text; drole text;
  from_d date; to_d date; mth date; prev dps_att.monthly_summary_versions; counts jsonb; unresolved integer; ids uuid[]; assignees uuid[]; weekdays smallint[];
  new_id uuid; sums jsonb; pol dps_att.policy_versions;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if dps_att.my_roles(u) = '[]'::jsonb then return dps_att.deny(u, p_action, 'forbidden', 'This account has no attendance access.'); end if;
  if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p) > 16000 then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
  fp := dps_att.fingerprint(p);

  -- ------------------------------------------------ punch: server-authoritative timestamp, idempotent, never rewritten
  if p_action = 'punch' then
    if p_request is null then return dps_ops.err('invalid_request', 'A request id is required.'); end if;
    typ := p ->> 'type'; evidence := coalesce(p ->> 'evidenceStatus', 'simulated_available');
    if typ not in ('clock_in','clock_out') or evidence not in ('simulated_available','simulated_location_unavailable','simulated_photo_unavailable','simulated_needs_review') then
      return dps_ops.err('validation_failed', 'Check the submitted values.');
    end if;
    if p ->> 'employeeId' is not null and (p ->> 'employeeId')::uuid is distinct from dps_att.employee_of(u) then
      select * into t from dps_att.employees where id = (p ->> 'employeeId')::uuid and active;
      a := dps_att.assignment_on(t.id, today);
      if t.id is null or a.id is null or not dps_att.can(u, 'assisted.punch', a.campus_id, a.department_id) then
        return dps_att.deny(u, p_action, 'forbidden', 'This account cannot record attendance for that employee.');
      end if;
      src := 'assisted'; emp := t.id;
    else
      emp := dps_att.employee_of(u); a := dps_att.assignment_on(emp, today);
      if emp is null or a.id is null then return dps_att.deny(u, p_action, 'forbidden', 'This account has no current attendance assignment.'); end if;
      src := 'self';
    end if;
    perform pg_advisory_xact_lock(hashtext('att:punch:' || emp));
    select * into ev from dps_att.attendance_events where employee_id = emp and client_request_id = p_request;
    if found then
      if ev.request_fingerprint <> fp then return dps_ops.err('conflict', 'This request id was already used for a different punch.'); end if;
      return jsonb_build_object('event', jsonb_build_object('id', ev.id, 'type', ev.event_type, 'at', ev.occurred_at, 'istDate', ev.ist_date, 'workDate', ev.work_date, 'source', ev.source), 'replayed', true);
    end if;
    select * into last from dps_att.attendance_events where employee_id = emp order by occurred_at desc, id desc limit 1;
    -- 20 hours is a technical pairing horizon, not an institutional rule.
    if last.id is not null and last.occurred_at > statement_timestamp() - interval '20 hours' then
      if typ = 'clock_in' and last.event_type = 'clock_in' then return dps_ops.err('conflict', 'Already clocked in.'); end if;
      if typ = 'clock_out' and last.event_type = 'clock_out' then return dps_ops.err('conflict', 'Already clocked out.'); end if;
    end if;
    wd := case when typ = 'clock_out' and last.event_type = 'clock_in' and last.occurred_at > statement_timestamp() - interval '20 hours' then last.work_date else today end;
    insert into dps_att.attendance_events(employee_id, campus_id, department_id, event_type, ist_date, work_date, source, entered_by, client_request_id, request_fingerprint)
      values (emp, a.campus_id, a.department_id, typ, today, wd, src, u, p_request, fp) returning * into ev;
    insert into dps_att.presence_evidence_refs(event_id, status) values (ev.id, evidence);
    perform dps_att.audit(u, case when src = 'assisted' then 'punch_assisted' else 'punch' end, 'ok', ev.id, a.campus_id);
    return jsonb_build_object('event', jsonb_build_object('id', ev.id, 'type', ev.event_type, 'at', ev.occurred_at, 'istDate', ev.ist_date, 'workDate', ev.work_date, 'source', ev.source), 'replayed', false);

  -- ------------------------------------------------ leave / on-duty / correction requests
  elsif p_action = 'create_request' then
    if p_request is null then return dps_ops.err('invalid_request', 'A request id is required.'); end if;
    emp := dps_att.employee_of(u); a := dps_att.assignment_on(emp, today);
    if emp is null or a.id is null then return dps_att.deny(u, p_action, 'forbidden', 'This account has no current attendance assignment.'); end if;
    knd := p ->> 'kind'; from_d := (p ->> 'fromDate')::date; to_d := coalesce((p ->> 'toDate')::date, from_d);
    if knd not in ('leave','on_duty','correction') or from_d is null or to_d < from_d then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
    perform pg_advisory_xact_lock(hashtext('att:req:' || emp));
    select * into r from dps_att.requests where employee_id = emp and client_request_id = p_request;
    if found then
      if r.request_fingerprint <> fp then return dps_ops.err('conflict', 'This request id was already used for a different request.'); end if;
      return jsonb_build_object('request', jsonb_build_object('id', r.id, 'kind', r.kind, 'state', r.state, 'version', r.version), 'replayed', true);
    end if;
    if dps_att.range_locked(a.campus_id, from_d, to_d) then return dps_ops.err('conflict', 'That month is finalized. Ask HR for an amendment.'); end if;
    if knd = 'correction' then
      if from_d > today then return dps_ops.err('validation_failed', 'A correction must be for today or an earlier day.'); end if;
      select * into pol from dps_att.policy_versions where campus_id = a.campus_id and effective_from <= today order by effective_from desc limit 1;
      if pol.correction_deadline_days is not null and today - from_d > pol.correction_deadline_days then
        return dps_ops.err('validation_failed', 'The correction deadline has passed.');
      end if;
      if (p ->> 'proposedAt')::timestamptz > statement_timestamp()
         or ((p ->> 'proposedAt')::timestamptz at time zone 'Asia/Kolkata')::date not between from_d and from_d + 1 then
        return dps_ops.err('validation_failed', 'The proposed time must fall on that work date or the next morning.');
      end if;
    end if;
    if exists (select 1 from dps_att.requests x where x.employee_id = emp and x.kind = knd and x.state in ('pending','approved')
        and x.from_date <= to_d and x.to_date >= from_d and (knd <> 'correction' or x.correction_event_type = p ->> 'correctionEventType')) then
      return dps_ops.err('conflict', 'An open request already covers those dates.');
    end if;
    insert into dps_att.requests(employee_id, campus_id, department_id, kind, from_date, to_date, leave_type, part, part_minutes, duty_type,
        correction_event_type, proposed_at, reason, client_request_id, request_fingerprint, created_by)
      values (emp, a.campus_id, a.department_id, knd, from_d, to_d, p ->> 'leaveType',
        case when knd = 'leave' then coalesce(p ->> 'part', 'full') end, (p ->> 'partMinutes')::integer, p ->> 'dutyType',
        p ->> 'correctionEventType', (p ->> 'proposedAt')::timestamptz, p ->> 'reason', p_request, fp, u) returning * into r;
    perform dps_att.audit(u, 'request_create', 'ok', r.id, a.campus_id);
    return jsonb_build_object('request', jsonb_build_object('id', r.id, 'kind', r.kind, 'state', r.state, 'version', r.version), 'replayed', false);

  elsif p_action = 'cancel_request' then
    select * into r from dps_att.requests where id = (p ->> 'requestId')::uuid for update;
    if r.id is null or r.employee_id is distinct from dps_att.employee_of(u) then return dps_att.deny(u, p_action, 'not_found', 'Request not found.'); end if;
    if r.state = 'cancelled' and r.version = (p ->> 'expectedVersion')::integer + 1 then return jsonb_build_object('request', jsonb_build_object('id', r.id, 'state', r.state, 'version', r.version), 'replayed', true); end if;
    if r.version <> (p ->> 'expectedVersion')::integer or r.state <> 'pending' then return dps_ops.err('conflict', 'The request changed. Reload and try again.'); end if;
    update dps_att.requests set state = 'cancelled', version = version + 1, decided_by = u, decided_at = statement_timestamp() where id = r.id returning * into r;
    perform dps_att.audit(u, 'request_cancel', 'ok', r.id, r.campus_id);
    return jsonb_build_object('request', jsonb_build_object('id', r.id, 'state', r.state, 'version', r.version), 'replayed', false);

  elsif p_action = 'decide_request' then
    if p_request is null then return dps_ops.err('invalid_request', 'A request id is required.'); end if;
    decision := p ->> 'decision';
    if decision not in ('approve','reject','revoke') then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
    select * into r from dps_att.requests where id = (p ->> 'requestId')::uuid for update;
    if r.id is null then return dps_att.deny(u, p_action, 'not_found', 'Request not found.'); end if;
    if not dps_att.can(u, 'request.decide', r.campus_id, r.department_id) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot decide that request.'); end if;
    if r.employee_id is not distinct from dps_att.employee_of(u) then return dps_att.deny(u, p_action, 'forbidden', 'You cannot decide your own request.'); end if;
    if exists (select 1 from dps_att.approval_decisions d where d.request_id = r.id and d.client_request_id = p_request) then
      return jsonb_build_object('request', jsonb_build_object('id', r.id, 'state', r.state, 'version', r.version), 'replayed', true);
    end if;
    if (decision in ('reject','revoke') and length(btrim(coalesce(p ->> 'reason', ''))) < 3) then return dps_ops.err('validation_failed', 'A reason is required.'); end if;
    if r.version <> (p ->> 'expectedVersion')::integer or r.state <> (case when decision = 'revoke' then 'approved' else 'pending' end) then
      return dps_ops.err('conflict', 'The request changed. Reload and review it again.');
    end if;
    if dps_att.range_locked(r.campus_id, r.from_date, r.to_date) then return dps_ops.err('conflict', 'That month is finalized. Use an amendment.'); end if;
    select g.role into drole from dps_att.role_grants g where g.uid = u and g.active and g.role in ('dept_reviewer','hr_reviewer') and g.campus_id = r.campus_id
      and (g.department_id is null or g.department_id = r.department_id) order by g.role limit 1;
    update dps_att.requests set state = case decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'revoked' end,
        version = version + 1, decided_by = u, decided_at = statement_timestamp() where id = r.id returning * into r;
    insert into dps_att.approval_decisions(request_id, decision, decided_by, decider_role, reason, client_request_id) values (r.id, decision, u, drole, p ->> 'reason', p_request);
    perform dps_att.audit(u, 'request_' || decision, 'ok', r.id, r.campus_id);
    return jsonb_build_object('request', jsonb_build_object('id', r.id, 'state', r.state, 'version', r.version, 'recalculateFrom', r.from_date), 'replayed', false);

  -- ------------------------------------------------ schedules and policy (optimistic version, serialised per campus)
  elsif p_action in ('create_schedule', 'save_schedule_version') then
    v := p -> 'version';
    if jsonb_typeof(v) is distinct from 'object' then return dps_ops.err('invalid_request', 'Invalid request.'); end if;
    if p_action = 'create_schedule' then
      campus := (p ->> 'campusId')::uuid; knd := p ->> 'kind';
    else
      select * into def from dps_att.schedule_definitions where id = (p ->> 'definitionId')::uuid;
      campus := def.campus_id; knd := def.kind;
    end if;
    if campus is null or not dps_att.can(u, 'schedule.write', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot edit schedules.'); end if;
    perform pg_advisory_xact_lock(hashtext('att:sched:' || campus));
    from_d := (v ->> 'effectiveFrom')::date; to_d := (v ->> 'effectiveTo')::date;
    weekdays := case when v -> 'weekdays' is null or jsonb_typeof(v -> 'weekdays') = 'null' then null
                else (select array_agg(x::smallint) from jsonb_array_elements_text(v -> 'weekdays') x) end;
    if from_d is null or (to_d is not null and to_d < from_d) or coalesce(v ->> 'dayKind', '') not in ('work','off')
       or not dps_att.valid_shifts(coalesce(v -> 'shifts', '[]'::jsonb))
       or (weekdays is not null and exists (select 1 from unnest(weekdays) w where w not between 1 and 7)) then
      return dps_ops.err('validation_failed', 'Check the submitted values.');
    end if;
    if p_action = 'create_schedule' then
      if knd not in ('default','department','employee','event','override') or (knd = 'department') <> (p ->> 'departmentId' is not null)
         or (knd in ('employee','override')) <> (p ->> 'employeeId' is not null) then return dps_ops.err('validation_failed', 'Check the submitted values.'); end if;
      if knd = 'event' then
        select array_agg(x::uuid) into assignees from jsonb_array_elements_text(coalesce(p -> 'employeeIds', '[]'::jsonb)) x;
        if assignees is null or cardinality(assignees) > 100 then return dps_ops.err('validation_failed', 'Choose between 1 and 100 employees.'); end if;
      end if;
      if (knd in ('override','event') and (from_d is null or to_d is null)) then return dps_ops.err('validation_failed', 'Overrides and event schedules need an end date.'); end if;
      -- Scope must belong to this campus (never schedule another campus's people or departments).
      if (p ->> 'employeeId' is not null and not exists (select 1 from dps_att.employee_assignments x where x.employee_id = (p ->> 'employeeId')::uuid and x.campus_id = campus))
         or (knd = 'department' and not exists (select 1 from dps_att.employee_assignments x where x.department_id = (p ->> 'departmentId')::uuid and x.campus_id = campus))
         or (knd = 'event' and exists (select 1 from unnest(assignees) e where not exists (select 1 from dps_att.employee_assignments x where x.employee_id = e and x.campus_id = campus))) then
        return dps_ops.err('validation_failed', 'That scope does not belong to this campus.');
      end if;
      if dps_att.reaches_finalized(campus, from_d) then return dps_ops.err('conflict', 'That month is finalized. Schedule changes cannot reach back into it.'); end if;
      if dps_att.schedule_conflicts(campus, knd, (p ->> 'departmentId')::uuid, (p ->> 'employeeId')::uuid, assignees, from_d, to_d, weekdays, null) > 0 then
        return dps_ops.err('conflict', 'Another schedule at the same level already covers those dates.');
      end if;
      insert into dps_att.schedule_definitions(campus_id, kind, department_id, employee_id, name, created_by)
        values (campus, knd, (p ->> 'departmentId')::uuid, (p ->> 'employeeId')::uuid, p ->> 'name', u) returning * into def;
      if knd = 'event' then insert into dps_att.schedule_event_assignees select def.id, unnest(assignees); end if;
      n := 1;
    else
      if def.id is null or not def.active then return dps_att.deny(u, p_action, 'not_found', 'Schedule not found.'); end if;
      select * into sv from dps_att.schedule_versions where definition_id = def.id order by version_no desc limit 1;
      if def.version <> (p ->> 'expectedVersion')::integer then return dps_ops.err('conflict', 'The schedule changed. Reload and try again.'); end if;
      if from_d <= sv.effective_from then return dps_ops.err('conflict', 'A new version must start after the current one.'); end if;
      if dps_att.reaches_finalized(campus, from_d) then return dps_ops.err('conflict', 'That month is finalized. Schedule changes cannot reach back into it.'); end if;
      select array_agg(employee_id) into assignees from dps_att.schedule_event_assignees where definition_id = def.id;
      if dps_att.schedule_conflicts(campus, knd, def.department_id, def.employee_id, assignees, from_d, to_d, weekdays, def.id) > 0 then
        return dps_ops.err('conflict', 'Another schedule at the same level already covers those dates.');
      end if;
      update dps_att.schedule_definitions set version = version + 1 where id = def.id returning * into def;
      n := sv.version_no + 1;
    end if;
    insert into dps_att.schedule_versions(definition_id, version_no, effective_from, effective_to, weekdays, day_kind, shifts,
        grace_late_minutes, early_departure_minutes, half_day_threshold_minutes, min_working_minutes, created_by)
      values (def.id, n, from_d, to_d, weekdays, v ->> 'dayKind', coalesce(v -> 'shifts', '[]'::jsonb),
        (v ->> 'graceLateMinutes')::integer, (v ->> 'earlyDepartureMinutes')::integer, (v ->> 'halfDayThresholdMinutes')::integer, (v ->> 'minWorkingMinutes')::integer, u) returning * into sv;
    perform dps_att.audit(u, p_action, 'ok', def.id, campus);
    return jsonb_build_object('schedule', jsonb_build_object('id', def.id, 'version', def.version, 'versionId', sv.id, 'versionNo', sv.version_no), 'recalculateFrom', from_d);

  elsif p_action = 'save_policy_version' then
    campus := (p ->> 'campusId')::uuid; from_d := (p ->> 'effectiveFrom')::date;
    if campus is null or not dps_att.can(u, 'policy.write', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot edit policy.'); end if;
    perform pg_advisory_xact_lock(hashtext('att:policy:' || campus));
    select * into pol from dps_att.policy_versions where campus_id = campus order by version_no desc limit 1;
    if coalesce((p ->> 'expectedVersionNo')::integer, 0) <> coalesce(pol.version_no, 0) then return dps_ops.err('conflict', 'The policy changed. Reload and try again.'); end if;
    if pol.id is not null and from_d <= pol.effective_from then return dps_ops.err('conflict', 'A new policy version must start after the current one.'); end if;
    if dps_att.reaches_finalized(campus, from_d) then
      return dps_ops.err('conflict', 'That month is finalized. Policy changes cannot reach back into it.');
    end if;
    insert into dps_att.policy_versions(campus_id, version_no, effective_from, grace_late_minutes, early_departure_minutes, half_day_threshold_minutes,
        min_working_minutes, correction_deadline_days, absence_evaluation_minutes, missing_clockout_review_minutes, synthetic, created_by)
      values (campus, coalesce(pol.version_no, 0) + 1, from_d, (p ->> 'graceLateMinutes')::integer, (p ->> 'earlyDepartureMinutes')::integer,
        (p ->> 'halfDayThresholdMinutes')::integer, (p ->> 'minWorkingMinutes')::integer, (p ->> 'correctionDeadlineDays')::integer,
        (p ->> 'absenceEvaluationMinutes')::integer, (p ->> 'missingClockoutReviewMinutes')::integer,
        coalesce((select value from dps_att.settings where key = 'data_mode'), '') = 'synthetic', u) returning * into pv;
    perform dps_att.audit(u, p_action, 'ok', pv.id, campus);
    return jsonb_build_object('policy', jsonb_build_object('id', pv.id, 'versionNo', pv.version_no, 'synthetic', pv.synthetic), 'recalculateFrom', from_d);

  elsif p_action = 'save_holiday' then
    campus := (p ->> 'campusId')::uuid; from_d := (p ->> 'date')::date;
    if campus is null or not dps_att.can(u, 'schedule.write', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot edit the calendar.'); end if;
    if dps_att.month_locked(campus, from_d) then return dps_ops.err('conflict', 'That month is finalized.'); end if;
    insert into dps_att.working_day_calendar(campus_id, day, kind, name) values (campus, from_d, 'holiday', p ->> 'name')
      on conflict (campus_id, day) do update set name = excluded.name;
    perform dps_att.audit(u, p_action, 'ok', null, campus);
    return jsonb_build_object('holiday', jsonb_build_object('date', from_d), 'recalculateFrom', from_d);

  -- ------------------------------------------------ calculations, monthly finalization and amendment
  elsif p_action in ('record_calculation', 'amend_calculation') then
    select * into t from dps_att.employees where id = (p ->> 'employeeId')::uuid;
    from_d := (p ->> 'workDate')::date;
    a := case when t.id is null then null else dps_att.assignment_on(t.id, from_d) end;
    if t.id is null or a.id is null or not dps_att.can(u, 'calc.record', a.campus_id) then
      return dps_att.deny(u, p_action, 'forbidden', 'This account cannot record calculations.');
    end if;
    -- Separation of duties: nobody records or amends a calculation about themselves.
    if coalesce(t.uid = u, false) then return dps_att.deny(u, p_action, 'forbidden', 'You cannot record or amend your own attendance calculation.'); end if;
    perform pg_advisory_xact_lock(hashtext('att:calc:' || t.id));
    select coalesce(max(calc_no), 0) + 1 into n from dps_att.daily_calculations where employee_id = t.id and work_date = from_d;
    if (p_action = 'amend_calculation') <> dps_att.month_locked(a.campus_id, from_d) then
      return dps_ops.err('conflict', case when p_action = 'amend_calculation' then 'That month is not finalized; record a normal calculation.' else 'That month is finalized. Use an amendment.' end);
    end if;
    if p_action = 'record_calculation' and statement_timestamp() + interval '1 minute' < (p ->> 'referenceTime')::timestamptz then
      return dps_ops.err('validation_failed', 'The reference time is in the future.');
    end if;
    insert into dps_att.daily_calculations(employee_id, campus_id, department_id, work_date, calc_no, kind, amend_reason, presence_state, review_required, flags,
        result, schedule_version_id, policy_version_id, engine_version, input_digest, reference_time, recorded_by)
      values (t.id, a.campus_id, a.department_id, from_d, n, case p_action when 'amend_calculation' then 'amended' else 'calculated' end, p ->> 'reason',
        p ->> 'presenceState', (p ->> 'reviewRequired')::boolean, (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(coalesce(p -> 'flags', '[]'::jsonb)) x),
        p -> 'result', (p ->> 'scheduleVersionId')::uuid, (p ->> 'policyVersionId')::uuid, p ->> 'engineVersion', p ->> 'inputDigest',
        coalesce((p ->> 'referenceTime')::timestamptz, statement_timestamp()), u) returning * into calc;
    if p_action = 'amend_calculation' then
      mth := date_trunc('month', from_d)::date;
      select * into prev from dps_att.monthly_summary_versions where employee_id = t.id and month = mth order by revision desc limit 1;
      counts := dps_att.summarize(t.id, a.campus_id, mth);
      insert into dps_att.monthly_summary_versions(campus_id, month, employee_id, revision, kind, counts, unresolved_count, policy_version_ids, schedule_version_ids, reason, supersedes_id, created_by)
        values (a.campus_id, mth, t.id, coalesce(prev.revision, 0) + 1, 'amended', counts, dps_att.unresolved(counts),
          (select coalesce(array_agg(distinct c.policy_version_id) filter (where c.policy_version_id is not null), '{}') from dps_att.daily_calculations c where c.employee_id = t.id and c.work_date >= mth and c.work_date < (mth + interval '1 month')::date),
          (select coalesce(array_agg(distinct c.schedule_version_id) filter (where c.schedule_version_id is not null), '{}') from dps_att.daily_calculations c where c.employee_id = t.id and c.work_date >= mth and c.work_date < (mth + interval '1 month')::date),
          p ->> 'reason', prev.id, u);
    end if;
    perform dps_att.audit(u, p_action, 'ok', calc.id, a.campus_id);
    return jsonb_build_object('calculation', jsonb_build_object('id', calc.id, 'calcNo', calc.calc_no, 'kind', calc.kind));

  elsif p_action = 'finalize_month' then
    campus := (p ->> 'campusId')::uuid; mth := (p ->> 'month')::date;
    if campus is null or not dps_att.can(u, 'month.finalize', campus) then return dps_att.deny(u, p_action, 'forbidden', 'This account cannot finalize months.'); end if;
    if mth <> date_trunc('month', mth)::date or (mth + interval '1 month')::date > today then return dps_ops.err('validation_failed', 'Only a completed month can be finalized.'); end if;
    perform pg_advisory_xact_lock(hashtext('att:month:' || campus));
    if dps_att.month_locked(campus, mth) then return dps_ops.err('conflict', 'That month is already finalized.'); end if;
    unresolved := 0; sums := '[]'::jsonb;
    for t in select e.* from dps_att.employees e where exists (select 1 from dps_att.employee_assignments x where x.employee_id = e.id and x.campus_id = campus
        and x.effective_from < (mth + interval '1 month')::date and (x.effective_to is null or x.effective_to >= mth)) loop
      counts := dps_att.summarize(t.id, campus, mth);
      unresolved := unresolved + dps_att.unresolved(counts);
    end loop;
    if unresolved > 0 and coalesce((p ->> 'acknowledgeUnresolved')::boolean, false) is false then
      return dps_ops.err('conflict', 'Unresolved items remain: ' || unresolved || '. Resolve them or acknowledge them explicitly.');
    end if;
    insert into dps_att.monthly_periods(campus_id, month, finalized_by, unresolved_acknowledged) values (campus, mth, u, unresolved);
    for t in select e.* from dps_att.employees e where exists (select 1 from dps_att.employee_assignments x where x.employee_id = e.id and x.campus_id = campus
        and x.effective_from < (mth + interval '1 month')::date and (x.effective_to is null or x.effective_to >= mth)) loop
      counts := dps_att.summarize(t.id, campus, mth);
      insert into dps_att.monthly_summary_versions(campus_id, month, employee_id, revision, kind, counts, unresolved_count, policy_version_ids, schedule_version_ids, created_by)
        values (campus, mth, t.id, 1, 'finalized', counts, dps_att.unresolved(counts),
          (select coalesce(array_agg(distinct c.policy_version_id) filter (where c.policy_version_id is not null), '{}') from dps_att.daily_calculations c where c.employee_id = t.id and c.work_date >= mth and c.work_date < (mth + interval '1 month')::date),
          (select coalesce(array_agg(distinct c.schedule_version_id) filter (where c.schedule_version_id is not null), '{}') from dps_att.daily_calculations c where c.employee_id = t.id and c.work_date >= mth and c.work_date < (mth + interval '1 month')::date), u);
    end loop;
    perform dps_att.audit(u, p_action, 'ok', null, campus);
    return jsonb_build_object('month', mth, 'finalized', true, 'unresolvedAcknowledged', unresolved);
  end if;
  return dps_ops.err('invalid_request', 'Unknown attendance operation.');
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range or string_data_right_truncation or invalid_parameter_value or invalid_json_text or foreign_key_violation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

-- ---------------------------------------------------------------- grants
revoke all on all functions in schema dps_core, dps_att from public, anon, authenticated;
revoke all on function public.dps_att_read(text, text, jsonb),
  public.dps_att_write(text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.dps_att_read(text, text, jsonb), public.dps_att_write(text, text, jsonb, uuid) to authenticated;

commit;
