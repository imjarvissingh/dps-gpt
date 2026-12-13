begin;

-- One row per created notice: a retried create replays instead of inserting a second notice.
-- Scoped to the authenticated actor. Single-institution staging only: no campus/tenant column.
create table dps_notice.create_requests (
  actor uuid not null,
  request_key uuid not null,
  fingerprint text not null,
  notice_id uuid references dps_notice.entries(id) on delete cascade,
  created_at timestamptz not null default statement_timestamp(),
  primary key (actor, request_key)
);
alter table dps_notice.create_requests enable row level security;
revoke all on dps_notice.create_requests from public, anon, authenticated;

-- Same contract as 001, plus: a new draft (no id) must carry requestKey (uuid).
create or replace function public.dps_notice_write(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  u uuid := (select auth.uid());
  m text;
  op text := p->>'action';
  k uuid;
  r integer;
  rk uuid;
  fp text;
  prior dps_notice.create_requests%rowtype;
  current_entry dps_notice.entries%rowtype;
begin
  -- Authorization first: a stored key never bypasses the caller's current role.
  select role into m from dps_notice.members where uid=u;
  if m is null or m not in ('editor','publisher') or (op is distinct from 'draft' and m <> 'publisher') then
    raise exception 'Permission denied' using errcode='42501';
  end if;
  if op not in ('draft','publish','retire') or op is null then raise exception 'Invalid operation' using errcode='22023'; end if;
  k := nullif(p->>'id','')::uuid;
  if k is null then
    if op <> 'draft' then raise exception 'Missing notice' using errcode='22023'; end if;
    rk := nullif(p->>'requestKey','')::uuid;
    if rk is null then raise exception 'Missing request key' using errcode='22023'; end if;
    -- Fingerprint the values as stored, so whitespace-only differences still replay.
    fp := encode(sha256(convert_to(jsonb_build_object(
      'title',btrim(p->>'title'),'body',btrim(p->>'body'),'category',p->>'category',
      'audience',p->>'audience','start',(p->>'start')::date,'end',(p->>'end')::date,
      'sourceUrl',nullif(btrim(p->>'sourceUrl'),''))::text,'UTF8')),'hex');
    -- Claim the key. A concurrent claim of the same key waits here for the other transaction.
    insert into dps_notice.create_requests(actor,request_key,fingerprint) values(u,rk,fp)
      on conflict do nothing;
    if not found then
      select * into prior from dps_notice.create_requests where actor=u and request_key=rk;
      if prior.fingerprint is distinct from fp then
        raise exception 'Request key already used for a different notice' using errcode='23505';
      end if;
      return jsonb_build_object('id',prior.notice_id,'revision',1,'action','draft','replayed',true);
    end if;
    insert into dps_notice.entries default values returning id into k;
    update dps_notice.create_requests set notice_id=k where actor=u and request_key=rk;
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

-- create or replace keeps 001's grants; restate them so this file is self-describing.
revoke all on function public.dps_notice_write(jsonb) from public, anon, authenticated;
grant execute on function public.dps_notice_write(jsonb) to authenticated;

commit;
