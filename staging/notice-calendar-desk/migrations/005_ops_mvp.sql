begin;

-- DPS GPT operations MVP. Synthetic data only. Separate from dps_notice.
-- All access goes through the four public.dps_ops_* functions: tables are never granted, and every
-- function re-checks session, membership and scope because PostgREST exposes them to any token holder.
create schema dps_ops;
revoke all on schema dps_ops from public, anon, authenticated;

create table dps_ops.departments (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  active boolean not null default true,
  expects_daily_report boolean not null default true
);
-- Product administration is deliberately not a role here: it grants no record access.
create table dps_ops.memberships (
  uid uuid not null,
  department_id uuid not null references dps_ops.departments(id),
  role text not null check (role in ('non_teaching','teacher','administrator','vice_principal','principal')),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  active boolean not null default true,
  primary key (uid, department_id)
);
create table dps_ops.sessions (
  token_hash text primary key,
  uid uuid not null,
  auth_session_id text,
  created_at timestamptz not null default statement_timestamp(),
  last_seen_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index sessions_auth on dps_ops.sessions (uid, auth_session_id);
-- A confirmation is also the idempotency ledger: it stores the exact payload and, once run, the result.
create table dps_ops.confirmations (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  department_id uuid not null references dps_ops.departments(id),
  action text not null check (action in ('submit_daily_report','create_task','update_task_status')),
  payload jsonb not null,
  request_id uuid,
  request_fingerprint text,
  inference text,
  state text not null default 'pending' check (state in ('pending','executed','cancelled','superseded')),
  created_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null,
  executed_at timestamptz,
  result jsonb,
  unique (actor, request_id)
);
create index confirmations_actor on dps_ops.confirmations (actor, state, expires_at);
create table dps_ops.daily_reports (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references dps_ops.departments(id),
  author uuid not null,
  report_date date not null,
  notes text not null default '' check (length(notes) <= 1000),
  status text not null default 'submitted' check (status = 'submitted'),
  version integer not null default 1,
  submitted_at timestamptz not null default statement_timestamp(),
  unique (department_id, report_date, author)
);
create index reports_date on dps_ops.daily_reports (report_date desc, department_id);
create table dps_ops.report_items (
  report_id uuid not null references dps_ops.daily_reports(id) on delete cascade,
  position integer not null,
  state text not null check (state in ('completed','pending')),
  body text not null check (length(btrim(body)) between 1 and 500),
  primary key (report_id, position)
);
create table dps_ops.tasks (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references dps_ops.departments(id),
  report_id uuid references dps_ops.daily_reports(id) on delete set null,
  assignee uuid,
  created_by uuid not null,
  title text not null check (length(btrim(title)) between 1 and 200),
  due_date date,
  status text not null default 'pending' check (status in ('pending','in_progress','blocked','completed')),
  version integer not null default 1,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);
create index tasks_scope on dps_ops.tasks (department_id, status, due_date);
-- Append-only: ids and outcomes, never report text, tokens or chat.
create table dps_ops.events (
  id bigint generated always as identity primary key,
  actor uuid not null,
  action text not null,
  outcome text not null,
  target_id uuid,
  confirmation_id uuid,
  inference text,
  at timestamptz not null default statement_timestamp()
);

alter table dps_ops.departments enable row level security;
alter table dps_ops.memberships enable row level security;
alter table dps_ops.sessions enable row level security;
alter table dps_ops.confirmations enable row level security;
alter table dps_ops.daily_reports enable row level security;
alter table dps_ops.report_items enable row level security;
alter table dps_ops.tasks enable row level security;
alter table dps_ops.events enable row level security;
revoke all on all tables in schema dps_ops from public, anon, authenticated;

create function dps_ops.today() returns date language sql stable set search_path = '' as $$
  select (statement_timestamp() at time zone 'Asia/Kolkata')::date
$$;
create function dps_ops.err(p_code text, p_message text) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('error', jsonb_build_object('code', p_code, 'message', p_message))
$$;
create function dps_ops.deny(p_actor uuid, p_action text, p_code text, p_message text) returns jsonb
language plpgsql volatile set search_path = '' as $$
begin
  insert into dps_ops.events(actor, action, outcome) values (p_actor, left(p_action, 60), 'denied:' || p_code);
  return dps_ops.err(p_code, p_message);
end $$;
create function dps_ops.is_member(u uuid, d uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from dps_ops.memberships m join dps_ops.departments dp on dp.id = m.department_id
    where m.uid = u and m.department_id = d and m.active and dp.active)
$$;
create function dps_ops.is_leader(u uuid, d uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from dps_ops.memberships m join dps_ops.departments dp on dp.id = m.department_id
    where m.uid = u and m.department_id = d and m.active and dp.active
      and m.role in ('administrator','vice_principal','principal'))
$$;
create function dps_ops.can_update_task(u uuid, t dps_ops.tasks) returns boolean
language sql stable set search_path = '' as $$
  select dps_ops.is_leader(u, t.department_id)
      or (dps_ops.is_member(u, t.department_id) and (t.assignee is null or t.assignee = u))
$$;

-- Current server-held session for the caller, or null. Revocation, expiry, idle time and role
-- removal all take effect on the next call.
create function dps_ops.actor(p_session text) returns uuid language plpgsql volatile set search_path = '' as $$
declare u uuid := (select auth.uid()); found_uid uuid;
begin
  if u is null or p_session is null then return null; end if;
  update dps_ops.sessions set last_seen_at = statement_timestamp()
    where token_hash = encode(sha256(convert_to(p_session, 'UTF8')), 'hex') and uid = u and revoked_at is null
      and expires_at > statement_timestamp() and last_seen_at > statement_timestamp() - interval '20 minutes'
    returning uid into found_uid;
  if found_uid is null or not exists (select 1 from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id
      where m.uid = u and m.active and d.active) then
    return null;
  end if;
  return u;
end $$;

create function dps_ops.me(u uuid, p_session text) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'userId', u,
    'displayName', min(m.display_name),
    'departments', jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'slug', d.slug, 'role', m.role) order by d.name),
    'expiresAt', (select s.expires_at from dps_ops.sessions s
                  where s.token_hash = encode(sha256(convert_to(p_session, 'UTF8')), 'hex')))
  from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id
  where m.uid = u and m.active and d.active
$$;

create function public.dps_ops_session(p_op text, p_session text, p_ttl integer default 3600)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := (select auth.uid());
  claim text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id';
  hash text := encode(sha256(convert_to(coalesce(p_session, ''), 'UTF8')), 'hex');
begin
  if u is null then return dps_ops.err('unauthenticated', 'Sign in to continue.'); end if;
  if p_op = 'open' then
    if p_session is null or length(p_session) < 32 then return dps_ops.err('invalid_request', 'Invalid session.'); end if;
    if not exists (select 1 from dps_ops.memberships m join dps_ops.departments d on d.id = m.department_id
        where m.uid = u and m.active and d.active) then
      return dps_ops.deny(u, 'session_open', 'forbidden', 'This account has no operations role.');
    end if;
    -- A signed-out provider session cannot be reopened with its still-unexpired access token.
    if claim is not null and exists (select 1 from dps_ops.sessions s
        where s.uid = u and s.auth_session_id = claim and s.revoked_at is not null) then
      return dps_ops.deny(u, 'session_open', 'unauthenticated', 'This sign-in has ended. Sign in again.');
    end if;
    delete from dps_ops.sessions where uid = u and expires_at < statement_timestamp() - interval '7 days';
    insert into dps_ops.sessions(token_hash, uid, auth_session_id, expires_at)
      values (hash, u, claim, statement_timestamp() + make_interval(secs => least(greatest(coalesce(p_ttl, 3600), 60), 3600)));
    insert into dps_ops.events(actor, action, outcome) values (u, 'session_open', 'ok');
    return dps_ops.me(u, p_session);
  elsif p_op = 'me' then
    if dps_ops.actor(p_session) is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
    return dps_ops.me(u, p_session);
  elsif p_op = 'close' then
    update dps_ops.sessions set revoked_at = statement_timestamp()
      where uid = u and revoked_at is null and (token_hash = hash or (claim is not null and auth_session_id = claim));
    insert into dps_ops.events(actor, action, outcome) values (u, 'session_close', 'ok');
    return jsonb_build_object('ok', true);
  end if;
  return dps_ops.err('invalid_request', 'Unknown session operation.');
end $$;

create function public.dps_ops_read(p_session text, p_action text, p jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_ops.actor(p_session);
  dept uuid := (p ->> 'departmentId')::uuid;
  d_from date := coalesce((p ->> 'from')::date, dps_ops.today());
  d_to date := coalesce((p ->> 'to')::date, dps_ops.today());
  d_one date := coalesce((p ->> 'reportDate')::date, dps_ops.today());
  due date := (p ->> 'dueBefore')::date;
  lim integer := least(greatest(coalesce((p ->> 'limit')::integer, 20), 1), 50);
  scope uuid[];
  rows jsonb;
  total integer;
  r dps_ops.daily_reports%rowtype;
  n_reports integer; n_done integer; n_pending integer; n_open integer; n_missing integer;
  missing jsonb; done jsonb; open_tasks jsonb;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if d_to < d_from or d_to - d_from > 30 then return dps_ops.err('validation_failed', 'Choose a date range of 31 days or less.'); end if;

  if p_action = 'list_daily_reports' then
    if dept is not null and not dps_ops.is_member(u, dept) then
      return dps_ops.deny(u, p_action, 'forbidden', 'That department is outside your scope.');
    end if;
    select coalesce(jsonb_agg(x.item order by x.report_date desc, x.submitted_at desc, x.id) filter (where x.n <= lim), '[]'::jsonb), count(*)
      into rows, total
    from (
      select rp.id, rp.report_date, rp.submitted_at,
        row_number() over (order by rp.report_date desc, rp.submitted_at desc, rp.id) as n,
        jsonb_build_object('id', rp.id, 'reportDate', rp.report_date, 'departmentId', d.id, 'department', d.name,
          'author', m.display_name, 'status', rp.status, 'submittedAt', rp.submitted_at) as item
      from dps_ops.daily_reports rp
      join dps_ops.departments d on d.id = rp.department_id
      left join dps_ops.memberships m on m.uid = rp.author and m.department_id = rp.department_id
      where rp.report_date between d_from and d_to and (dept is null or rp.department_id = dept)
        and (dps_ops.is_leader(u, rp.department_id) or (rp.author = u and dps_ops.is_member(u, rp.department_id)))
      order by n limit lim + 1
    ) x;
    return jsonb_build_object('from', d_from, 'to', d_to, 'reports', rows, 'hasMore', total > lim);

  elsif p_action = 'get_daily_report' then
    select * into r from dps_ops.daily_reports where id = (p ->> 'reportId')::uuid;
    if not found or not (dps_ops.is_leader(u, r.department_id) or (r.author = u and dps_ops.is_member(u, r.department_id))) then
      return dps_ops.deny(u, p_action, 'not_found', 'Report not found.');
    end if;
    return jsonb_build_object('report', jsonb_build_object('id', r.id, 'reportDate', r.report_date,
      'departmentId', r.department_id, 'department', (select name from dps_ops.departments where id = r.department_id),
      'status', r.status, 'version', r.version, 'submittedAt', r.submitted_at, 'notes', r.notes,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('position', position, 'state', state, 'text', body) order by position), '[]'::jsonb)
                from dps_ops.report_items where report_id = r.id)));

  elsif p_action = 'list_pending_tasks' then
    if dept is not null and not dps_ops.is_member(u, dept) then
      return dps_ops.deny(u, p_action, 'forbidden', 'That department is outside your scope.');
    end if;
    select count(*) into total from dps_ops.tasks t
      where t.status <> 'completed' and dps_ops.is_member(u, t.department_id)
        and (dept is null or t.department_id = dept) and (due is null or t.due_date <= due);
    select coalesce(jsonb_agg(x.item order by x.n), '[]'::jsonb) into rows from (
      select row_number() over (order by t.due_date nulls last, t.created_at, t.id) as n,
        jsonb_build_object('id', t.id, 'title', t.title, 'departmentId', t.department_id, 'department', d.name,
          'status', t.status, 'version', t.version, 'dueDate', t.due_date, 'reportId', t.report_id,
          'assigneeId', t.assignee, 'canUpdate', dps_ops.can_update_task(u, t), 'updatedAt', t.updated_at) as item
      from dps_ops.tasks t join dps_ops.departments d on d.id = t.department_id
      where t.status <> 'completed' and dps_ops.is_member(u, t.department_id)
        and (dept is null or t.department_id = dept) and (due is null or t.due_date <= due)
      order by n limit lim
    ) x;
    return jsonb_build_object('tasks', rows, 'totalCount', total, 'hasMore', total > lim);

  elsif p_action in ('get_department_submission_status', 'get_operations_summary') then
    select coalesce(array_agg(d.id), '{}') into scope from dps_ops.departments d
      where d.active and dps_ops.is_leader(u, d.id) and (dept is null or d.id = dept);
    if cardinality(scope) = 0 then
      return dps_ops.deny(u, p_action, 'forbidden', 'Only leadership can see department-wide status.');
    end if;

    if p_action = 'get_department_submission_status' then
      select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name,
          'submitted', exists (select 1 from dps_ops.daily_reports rp where rp.department_id = d.id and rp.report_date = d_one),
          'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', rp.id, 'submittedAt', rp.submitted_at) order by rp.submitted_at), '[]'::jsonb)
                      from dps_ops.daily_reports rp where rp.department_id = d.id and rp.report_date = d_one)
        ) order by d.name), '[]'::jsonb) into rows
      from dps_ops.departments d where d.id = any(scope) and d.expects_daily_report;
      return jsonb_build_object('reportDate', d_one, 'departments', rows, 'generatedAt', statement_timestamp());
    end if;

    select count(*) into n_reports from dps_ops.daily_reports
      where department_id = any(scope) and report_date between d_from and d_to;
    select count(*) filter (where i.state = 'completed'), count(*) filter (where i.state = 'pending') into n_done, n_pending
      from dps_ops.report_items i join dps_ops.daily_reports rp on rp.id = i.report_id
      where rp.department_id = any(scope) and rp.report_date between d_from and d_to;
    -- Future dates are not "missing" yet.
    select count(*), coalesce(jsonb_agg(jsonb_build_object('departmentId', d.id, 'name', d.name, 'date', g.day::date) order by g.day, d.name), '[]'::jsonb)
      into n_missing, missing
    from dps_ops.departments d
    cross join generate_series(d_from::timestamp, least(d_to, dps_ops.today())::timestamp, interval '1 day') as g(day)
    where d.id = any(scope) and d.expects_daily_report
      and not exists (select 1 from dps_ops.daily_reports rp where rp.department_id = d.id and rp.report_date = g.day::date);
    select coalesce(jsonb_agg(x.item order by x.submitted_at, x.id, x.position), '[]'::jsonb) into done from (
      select rp.submitted_at, rp.id, i.position, jsonb_build_object('reportId', rp.id, 'departmentId', rp.department_id,
        'department', d.name, 'reportDate', rp.report_date, 'text', i.body, 'submittedAt', rp.submitted_at) as item
      from dps_ops.report_items i
      join dps_ops.daily_reports rp on rp.id = i.report_id
      join dps_ops.departments d on d.id = rp.department_id
      where i.state = 'completed' and rp.department_id = any(scope) and rp.report_date between d_from and d_to
      order by rp.submitted_at, rp.id, i.position limit 100
    ) x;
    -- Open tasks are the current state, not limited to the date range.
    select count(*) into n_open from dps_ops.tasks where department_id = any(scope) and status <> 'completed';
    select coalesce(jsonb_agg(x.item order by x.due_date nulls last, x.created_at, x.id), '[]'::jsonb) into open_tasks from (
      select t.due_date, t.created_at, t.id, jsonb_build_object('taskId', t.id, 'departmentId', t.department_id,
        'department', d.name, 'title', t.title, 'status', t.status, 'dueDate', t.due_date, 'updatedAt', t.updated_at) as item
      from dps_ops.tasks t join dps_ops.departments d on d.id = t.department_id
      where t.department_id = any(scope) and t.status <> 'completed'
      order by t.due_date nulls last, t.created_at, t.id limit 100
    ) x;
    return jsonb_build_object('from', d_from, 'to', d_to,
      'counts', jsonb_build_object('reports', n_reports, 'completedItems', n_done, 'pendingItems', n_pending,
        'openTasks', n_open, 'missingReports', n_missing, 'departments', cardinality(scope)),
      'missing', missing, 'completed', done, 'openTasks', open_tasks,
      'truncated', n_done > 100 or n_open > 100, 'generatedAt', statement_timestamp());

  elsif p_action = 'list_confirmations' then
    return jsonb_build_object(
      'pending', (select coalesce(jsonb_agg(dps_ops.view(c) order by c.created_at desc), '[]'::jsonb) from
        (select * from dps_ops.confirmations where actor = u and state = 'pending' and expires_at > statement_timestamp()
          and dps_ops.is_member(u, department_id) order by created_at desc limit 10) c),
      'recent', (select coalesce(jsonb_agg(dps_ops.view(c) order by c.executed_at desc), '[]'::jsonb) from
        (select * from dps_ops.confirmations where actor = u and state = 'executed'
          and executed_at > statement_timestamp() - interval '24 hours' and dps_ops.is_member(u, department_id)
          order by executed_at desc limit 10) c));
  end if;
  return dps_ops.err('invalid_request', 'Unknown action.');
end $$;

create function dps_ops.view(c dps_ops.confirmations) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('confirmationId', c.id, 'action', c.action, 'state', c.state,
    'department', (select jsonb_build_object('id', id, 'name', name) from dps_ops.departments where id = c.department_id),
    'payload', c.payload, 'expiresAt', c.expires_at, 'executedAt', c.executed_at, 'result', c.result)
$$;

create function dps_ops.lines(v jsonb, max_length integer) returns jsonb language plpgsql immutable set search_path = '' as $$
declare item jsonb; out jsonb := '[]'::jsonb;
begin
  if v is null then return out; end if;
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 30 then raise exception 'Invalid list' using errcode = '22023'; end if;
  for item in select value from jsonb_array_elements(v) loop
    if jsonb_typeof(item) <> 'string' or length(btrim(item #>> '{}')) not between 1 and max_length then
      raise exception 'Invalid list entry' using errcode = '22023';
    end if;
    out := out || to_jsonb(btrim(item #>> '{}'));
  end loop;
  return out;
end $$;

-- Validates a proposed write and stores exactly what will run. Writes nothing operational.
create function public.dps_ops_prepare(p_session text, p_action text, p jsonb, p_request uuid default null,
  p_source jsonb default null, p_inference text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_ops.actor(p_session);
  dept uuid := (p ->> 'departmentId')::uuid;
  report_day date := coalesce((p ->> 'reportDate')::date, dps_ops.today());
  canonical jsonb;
  follow jsonb := '[]'::jsonb;
  item jsonb;
  t dps_ops.tasks%rowtype;
  c dps_ops.confirmations%rowtype;
  fp text := encode(sha256(convert_to(p_action || coalesce(p_source, p)::text, 'UTF8')), 'hex');
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if p_request is not null then
    select * into c from dps_ops.confirmations where actor = u and request_id = p_request;
    if found then
      if c.request_fingerprint is distinct from fp then
        return dps_ops.err('conflict', 'This request ID was already used for different content.');
      end if;
      if not dps_ops.is_member(u, c.department_id) then
        return dps_ops.deny(u, p_action, 'forbidden', 'That department is outside your scope.');
      end if;
      return jsonb_build_object('confirmation', dps_ops.view(c), 'replayed', true);
    end if;
  end if;

  if p_action = 'update_task_status' then
    select * into t from dps_ops.tasks where id = (p ->> 'taskId')::uuid;
    if not found or not dps_ops.is_member(u, t.department_id) then
      return dps_ops.deny(u, p_action, 'not_found', 'Task not found.');
    end if;
    if not dps_ops.can_update_task(u, t) then
      return dps_ops.deny(u, p_action, 'forbidden', 'Only the assignee or leadership can update this task.');
    end if;
    if t.version is distinct from (p ->> 'expectedVersion')::integer then
      return dps_ops.err('conflict', 'The task changed. Reload and review it again.');
    end if;
    if p ->> 'status' is null or p ->> 'status' not in ('pending','in_progress','blocked','completed') or p ->> 'status' = t.status then
      return dps_ops.err('validation_failed', 'Choose a different task status.');
    end if;
    dept := t.department_id;
    canonical := jsonb_build_object('taskId', t.id, 'title', t.title, 'fromStatus', t.status,
      'status', p ->> 'status', 'expectedVersion', t.version);
  else
    if dept is null or not dps_ops.is_member(u, dept) then
      return dps_ops.deny(u, p_action, 'forbidden', 'That department is outside your scope.');
    end if;
    if p_action = 'submit_daily_report' then
      if report_day > dps_ops.today() or report_day < dps_ops.today() - 7 then
        return dps_ops.err('validation_failed', 'Report date must be today or within the last 7 days.');
      end if;
      canonical := jsonb_build_object('departmentId', dept, 'reportDate', report_day,
        'completed', dps_ops.lines(p -> 'completed', 500), 'pending', dps_ops.lines(p -> 'pending', 500),
        'notes', btrim(coalesce(p ->> 'notes', '')));
      if jsonb_array_length(canonical -> 'completed') + jsonb_array_length(canonical -> 'pending') not between 1 and 30
          or length(canonical ->> 'notes') > 1000 then
        return dps_ops.err('validation_failed', 'A report needs 1 to 30 activities and notes of up to 1000 characters.');
      end if;
      if jsonb_typeof(coalesce(p -> 'followUps', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p -> 'followUps', '[]'::jsonb)) > 20 then
        return dps_ops.err('validation_failed', 'Up to 20 follow-up tasks are allowed.');
      end if;
      for item in select value from jsonb_array_elements(coalesce(p -> 'followUps', '[]'::jsonb)) loop
        if length(btrim(coalesce(item ->> 'title', ''))) not between 1 and 200 or (item ->> 'dueDate')::date < report_day then
          return dps_ops.err('validation_failed', 'Each follow-up needs a title and a due date on or after the report date.');
        end if;
        follow := follow || jsonb_strip_nulls(jsonb_build_object('title', btrim(item ->> 'title'), 'dueDate', (item ->> 'dueDate')::date));
      end loop;
      canonical := canonical || jsonb_build_object('followUps', follow);
      if exists (select 1 from dps_ops.daily_reports where department_id = dept and report_date = report_day and author = u) then
        return dps_ops.err('conflict', 'You already submitted a report for this department and date.');
      end if;
    elsif p_action = 'create_task' then
      if length(btrim(coalesce(p ->> 'title', ''))) not between 1 and 200 then
        return dps_ops.err('validation_failed', 'A task needs a title of up to 200 characters.');
      end if;
      if p ->> 'reportId' is not null and not exists (select 1 from dps_ops.daily_reports rp
          where rp.id = (p ->> 'reportId')::uuid and rp.department_id = dept and (rp.author = u or dps_ops.is_leader(u, dept))) then
        return dps_ops.deny(u, p_action, 'not_found', 'Report not found.');
      end if;
      canonical := jsonb_strip_nulls(jsonb_build_object('departmentId', dept, 'title', btrim(p ->> 'title'),
        'dueDate', (p ->> 'dueDate')::date, 'reportId', (p ->> 'reportId')::uuid));
    else
      return dps_ops.err('invalid_request', 'Unsupported action.');
    end if;
  end if;

  -- Retention: abandoned drafts are dropped after a day, and saved ones keep only what a replay needs
  -- (the report itself is the record; this copy of its text is not).
  delete from dps_ops.confirmations where actor = u and state <> 'executed' and expires_at < statement_timestamp() - interval '24 hours';
  update dps_ops.confirmations set payload = jsonb_strip_nulls(jsonb_build_object('taskId', payload -> 'taskId'))
    where actor = u and state = 'executed' and executed_at < statement_timestamp() - interval '24 hours';
  insert into dps_ops.confirmations(actor, department_id, action, payload, request_id, request_fingerprint, inference, expires_at)
    values (u, dept, p_action, canonical, p_request, fp, left(p_inference, 120), statement_timestamp() + interval '10 minutes')
    on conflict (actor, request_id) do nothing
    returning * into c;
  if c.id is null then return dps_ops.err('conflict', 'This request is already being processed. Retry.'); end if;
  -- An edited draft replaces older ones, so a stale review card can never be approved.
  if p_action = 'submit_daily_report' then
    update dps_ops.confirmations set state = 'superseded'
      where actor = u and action = p_action and department_id = dept and state = 'pending' and id <> c.id
        and payload ->> 'reportDate' = canonical ->> 'reportDate';
  end if;
  insert into dps_ops.events(actor, action, outcome, confirmation_id, inference)
    values (u, p_action, 'prepared', c.id, c.inference);
  return jsonb_build_object('confirmation', dps_ops.view(c));
end $$;

create function public.dps_ops_confirm(p_session text, p_confirmation uuid, p_decision text default 'approve')
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  u uuid := dps_ops.actor(p_session);
  c dps_ops.confirmations%rowtype;
  t dps_ops.tasks%rowtype;
  report dps_ops.daily_reports%rowtype;
  v jsonb;
  item record;
  new_id uuid;
  task_ids jsonb := '[]'::jsonb;
  outcome jsonb;
begin
  if u is null then return dps_ops.err('unauthenticated', 'Your session ended. Sign in again.'); end if;
  if p_decision is null or p_decision not in ('approve','cancel') then return dps_ops.err('invalid_request', 'Unknown decision.'); end if;
  -- The row lock serialises concurrent approvals of the same confirmation.
  select * into c from dps_ops.confirmations where id = p_confirmation and actor = u for update;
  if not found then return dps_ops.deny(u, 'confirm', 'not_found', 'Confirmation not found.'); end if;
  v := c.payload;
  -- Current authorization is rechecked even for a replay.
  if not dps_ops.is_member(u, c.department_id) then
    return dps_ops.deny(u, c.action, 'forbidden', 'That department is outside your scope.');
  end if;
  if c.action = 'update_task_status' then
    select * into t from dps_ops.tasks where id = (v ->> 'taskId')::uuid for update;
    if not found or not dps_ops.can_update_task(u, t) then
      return dps_ops.deny(u, c.action, 'forbidden', 'You can no longer update this task.');
    end if;
  end if;
  if c.state = 'executed' then
    if p_decision = 'cancel' then return dps_ops.err('conflict', 'This was already saved.'); end if;
    return jsonb_build_object('result', c.result || '{"replayed":true}'::jsonb, 'confirmation', dps_ops.view(c));
  end if;
  if c.state <> 'pending' then return dps_ops.err('conflict', 'This draft was replaced or discarded. Review the latest one.'); end if;
  if p_decision = 'cancel' then
    update dps_ops.confirmations set state = 'cancelled' where id = c.id returning * into c;
    insert into dps_ops.events(actor, action, outcome, confirmation_id) values (u, c.action, 'cancelled', c.id);
    return jsonb_build_object('result', jsonb_build_object('cancelled', true), 'confirmation', dps_ops.view(c));
  end if;
  if c.expires_at <= statement_timestamp() then return dps_ops.err('confirmation_expired', 'This review expired. Draft it again.'); end if;

  if c.action = 'submit_daily_report' then
    insert into dps_ops.daily_reports(department_id, author, report_date, notes)
      values (c.department_id, u, (v ->> 'reportDate')::date, v ->> 'notes')
      on conflict (department_id, report_date, author) do nothing
      returning * into report;
    if report.id is null then return dps_ops.err('conflict', 'You already submitted a report for this department and date.'); end if;
    insert into dps_ops.report_items(report_id, position, state, body)
      select report.id, row_number() over (order by s.state, s.n), s.state, s.body from (
        select 'completed' as state, e.value as body, e.ordinality as n from jsonb_array_elements_text(v -> 'completed') with ordinality e
        union all
        select 'pending', e.value, e.ordinality from jsonb_array_elements_text(v -> 'pending') with ordinality e
      ) s;
    for item in select e.value ->> 'title' as title, (e.value ->> 'dueDate')::date as due
        from jsonb_array_elements(v -> 'followUps') with ordinality e order by e.ordinality loop
      insert into dps_ops.tasks(department_id, report_id, assignee, created_by, title, due_date)
        values (c.department_id, report.id, u, u, item.title, item.due) returning id into new_id;
      task_ids := task_ids || to_jsonb(new_id);
    end loop;
    new_id := report.id;
    outcome := jsonb_build_object('reportId', report.id, 'version', report.version, 'status', report.status,
      'savedAt', report.submitted_at, 'taskIds', task_ids);
  elsif c.action = 'create_task' then
    insert into dps_ops.tasks(department_id, report_id, assignee, created_by, title, due_date)
      values (c.department_id, (v ->> 'reportId')::uuid, u, u, v ->> 'title', (v ->> 'dueDate')::date)
      returning * into t;
    new_id := t.id;
    outcome := jsonb_build_object('taskId', t.id, 'status', t.status, 'version', t.version);
  else
    if t.version <> (v ->> 'expectedVersion')::integer then
      return dps_ops.err('conflict', 'The task changed. Reload and review it again.');
    end if;
    update dps_ops.tasks set status = v ->> 'status', version = version + 1, updated_at = statement_timestamp()
      where id = t.id returning * into t;
    new_id := t.id;
    outcome := jsonb_build_object('taskId', t.id, 'status', t.status, 'version', t.version, 'updatedAt', t.updated_at);
  end if;

  update dps_ops.confirmations set state = 'executed', executed_at = statement_timestamp(), result = outcome
    where id = c.id returning * into c;
  insert into dps_ops.events(actor, action, outcome, target_id, confirmation_id, inference)
    values (u, c.action, 'executed', new_id, c.id, c.inference);
  return jsonb_build_object('result', outcome, 'confirmation', dps_ops.view(c));
end $$;

revoke all on all functions in schema dps_ops from public, anon, authenticated;
revoke all on function public.dps_ops_session(text, text, integer) from public, anon, authenticated;
revoke all on function public.dps_ops_read(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.dps_ops_prepare(text, text, jsonb, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.dps_ops_confirm(text, uuid, text) from public, anon, authenticated;
grant execute on function public.dps_ops_session(text, text, integer) to authenticated;
grant execute on function public.dps_ops_read(text, text, jsonb) to authenticated;
grant execute on function public.dps_ops_prepare(text, text, jsonb, uuid, jsonb, text) to authenticated;
grant execute on function public.dps_ops_confirm(text, uuid, text) to authenticated;

commit;
