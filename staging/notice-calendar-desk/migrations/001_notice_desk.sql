-- Synthetic staging only. No personal data, vendor credentials or live school records.
create schema if not exists dps_notice;
revoke all on schema dps_notice from public, anon, authenticated;
create table dps_notice.members (
  uid uuid primary key,
  role text not null check(role in ('viewer','editor','publisher'))
);
create table dps_notice.entries (
  id uuid primary key default gen_random_uuid(),
  head integer not null default 0,
  draft integer,
  published integer
);
create table dps_notice.versions (
  id uuid not null references dps_notice.entries(id),
  revision integer not null,
  title text not null check(length(btrim(title)) between 1 and 160),
  body text not null check(length(btrim(body)) between 1 and 2500),
  category text not null check(category in ('holiday','timing','admissions','general')),
  audience text not null check(audience in ('public','staff')),
  starts date not null,
  ends date not null check(ends >= starts),
  source_url text check(length(source_url) <= 500 and source_url ~ '^https://(www[.])?example[.]org(/[^[:space:]]*)?$'),
  primary key (id, revision)
);
create index notice_version_category_dates on dps_notice.versions(category, starts, ends);
create table dps_notice.events (
  event_id bigint generated always as identity primary key,
  id uuid not null references dps_notice.entries(id),
  revision integer not null,
  action text not null check(action in ('draft','publish','retire')),
  actor uuid not null,
  at timestamptz not null default statement_timestamp()
);
alter table dps_notice.members enable row level security;
alter table dps_notice.entries enable row level security;
alter table dps_notice.versions enable row level security;
alter table dps_notice.events enable row level security;
revoke all on all tables in schema dps_notice from public, anon, authenticated;

create function public.dps_notice_list(p_mode text default 'desk')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  m text;
  pub jsonb;
  draft_rows jsonb := '[]'::jsonb;
  events jsonb := '[]'::jsonb;
begin
  select role into m from dps_notice.members where uid = (select auth.uid());
  if p_mode not in ('desk','public') then raise exception 'Invalid view' using errcode='22023'; end if;
  if p_mode = 'public' then m := null; end if;
  select coalesce(jsonb_agg(x.item order by x.starts, x.title, x.id), '[]'::jsonb) into pub
  from (
    select v.id, v.title, v.starts,
      jsonb_build_object('id',v.id,'revision',v.revision,'title',v.title,'body',v.body,
        'category',v.category,'audience',v.audience,'start',v.starts,'end',v.ends,
        'sourceUrl',v.source_url,'status','published') as item
    from dps_notice.versions v join dps_notice.entries e on e.id=v.id and e.published=v.revision
    where (v.audience='public' or m is not null)
      and (m in ('editor','publisher') or v.ends >= (statement_timestamp() at time zone 'Asia/Kolkata')::date)
    order by v.starts,v.title,v.id limit 100
  ) x;
  if m in ('editor','publisher') then
    select coalesce(jsonb_agg(x.item order by x.starts, x.title, x.id), '[]'::jsonb) into draft_rows
    from (
      select v.id,v.title,v.starts, jsonb_build_object('id',v.id,'revision',v.revision,
        'title',v.title,'body',v.body,'category',v.category,'audience',v.audience,
        'start',v.starts,'end',v.ends,'sourceUrl',v.source_url,'status','draft') as item
      from dps_notice.versions v join dps_notice.entries e on e.id=v.id and e.draft=v.revision
      order by v.starts,v.title,v.id limit 100
    ) x;
    select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'revision',x.revision,'action',x.action,'at',x.at) order by x.event_id desc), '[]'::jsonb) into events
    from (select h.*,v.title from dps_notice.events h join dps_notice.versions v using(id,revision) order by event_id desc limit 25) x;
  end if;
  return jsonb_build_object('role',coalesce(m,'public'),'notices',pub,'drafts',draft_rows,'history',events);
end;
$$;

create function public.dps_notice_write(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  u uuid := (select auth.uid());
  m text;
  op text := p->>'action';
  k uuid;
  r integer;
  current_entry dps_notice.entries%rowtype;
begin
  select role into m from dps_notice.members where uid=u;
  if m is null or m not in ('editor','publisher') or (op is distinct from 'draft' and m <> 'publisher') then
    raise exception 'Permission denied' using errcode='42501';
  end if;
  if op not in ('draft','publish','retire') or op is null then raise exception 'Invalid operation' using errcode='22023'; end if;
  k := nullif(p->>'id','')::uuid;
  if k is null then
    if op <> 'draft' then raise exception 'Missing notice' using errcode='22023'; end if;
    insert into dps_notice.entries default values returning id into k;
  end if;
  select * into current_entry from dps_notice.entries where id=k for update;
  if not found then raise exception 'Notice not found' using errcode='22023'; end if;
  if op = 'draft' then
    if current_entry.head > 0 and coalesce(current_entry.draft,current_entry.published) is null then
      raise exception 'Retired notice' using errcode='40001';
    end if;
    if current_entry.head > 0 and coalesce(current_entry.draft,current_entry.published) is distinct from (p->>'revision')::integer then
      raise exception 'Notice changed. Reload and review it again.' using errcode='40001';
    end if;
    r := current_entry.head+1;
    insert into dps_notice.versions(id,revision,title,body,category,audience,starts,ends,source_url)
      values(k,r,btrim(p->>'title'),btrim(p->>'body'),p->>'category',p->>'audience',
        (p->>'start')::date,(p->>'end')::date,nullif(btrim(p->>'sourceUrl'),''));
    update dps_notice.entries set head=r,draft=r where id=k;
  elsif op = 'publish' then
    r := current_entry.draft;
    if r is null or r is distinct from (p->>'revision')::integer then
      raise exception 'Draft changed. Reload and review it again.' using errcode='40001';
    end if;
    update dps_notice.entries set published=r,draft=null where id=k;
  else
    r := coalesce(current_entry.published,current_entry.draft);
    if r is null or r is distinct from (p->>'revision')::integer then
      raise exception 'Notice changed. Reload and review it again.' using errcode='40001';
    end if;
    update dps_notice.entries set published=null,draft=null where id=k;
  end if;
  insert into dps_notice.events(id,revision,action,actor) values(k,r,op,u);
  return jsonb_build_object('id',k,'revision',r,'action',op);
end;
$$;

revoke all on function public.dps_notice_list(text) from public, anon, authenticated;
revoke all on function public.dps_notice_write(jsonb) from public, anon, authenticated;
grant execute on function public.dps_notice_list(text) to anon, authenticated;
grant execute on function public.dps_notice_write(jsonb) to authenticated;
