-- Synthetic fixture. Apply migrations in numeric order, then run with ON_ERROR_STOP.
begin;
insert into dps_notice.members (uid,role) values ('02000000-0000-4000-8000-000000000001','editor');
insert into dps_notice.entries (id,head,draft,published)
select ('02000000-0000-4000-8001-' || lpad(n::text,12,'0'))::uuid, 1, null, 1
from generate_series(1,100) as n;
insert into dps_notice.versions (id,revision,title,body,category,audience,starts,ends)
select id,1,'Earlier sample','Synthetic','general','public','2070-01-01','2070-01-01'
from dps_notice.entries where id::text like '02000000-0000-4000-8001-%';
insert into dps_notice.entries (id,head,draft,published) values
('02000000-0000-4000-8000-000000000002',2,2,1),
('02000000-0000-4000-8000-000000000003',1,null,1),
('02000000-0000-4000-8000-000000000004',1,null,1),
('02000000-0000-4000-8000-000000000005',1,null,null);
insert into dps_notice.versions (id,revision,title,body,category,audience,starts,ends) values
('02000000-0000-4000-8000-000000000002',1,'Eligible sample','Synthetic','timing','public','2070-02-01','2070-02-02'),
('02000000-0000-4000-8000-000000000002',2,'Pending correction','Synthetic','timing','public','2070-02-01','2070-02-02'),
('02000000-0000-4000-8000-000000000003',1,'Staff sample','Synthetic','timing','staff','2070-02-01','2070-02-02'),
('02000000-0000-4000-8000-000000000004',1,'Expired sample','Synthetic','timing','public','2000-02-01','2000-02-02'),
('02000000-0000-4000-8000-000000000005',1,'Retired sample','Synthetic','timing','public','2070-02-01','2070-02-02');
set local role anon;
do $$
declare
  result jsonb;
  target constant uuid := '02000000-0000-4000-8000-000000000002';
begin
  if jsonb_array_length(public.dps_notice_list()->'notices') <> 100
    or public.dps_notice_list()::text like '%Eligible sample%' then
    raise exception 'Fixture should place the timing notice outside the dashboard limit';
  end if;
  result := public.dps_notice_find('public','2070-02-02',array['timing'],null,null)->'notices';
  if jsonb_array_length(result) <> 1 or result->0->>'title' is distinct from 'Eligible sample' then
    raise exception 'Public lookup did not return just the published, eligible revision';
  end if;
  result := public.dps_notice_find('desk',null,null,target,1)->'notices';
  if result->0->>'title' is distinct from 'Eligible sample' then
    raise exception 'Citation did not resolve outside the dashboard limit';
  end if;
  if jsonb_array_length(public.dps_notice_find('desk',null,null,target,2)->'notices') <> 0 then
    raise exception 'Citation resolved to a pending revision';
  end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','02000000-0000-4000-8000-000000000001',true);
do $$
begin
  if jsonb_array_length(public.dps_notice_find('desk','2070-02-01',array['timing'],null,null)->'notices') <> 2
    or jsonb_array_length(public.dps_notice_find('public','2070-02-01',array['timing'],null,null)->'notices') <> 1
    or jsonb_array_length(public.dps_notice_find('desk','2000-02-01',null,null,null)->'notices') <> 0 then
    raise exception 'Search visibility or expiration differs from policy';
  end if;
end $$;
reset role;
delete from dps_notice.members where uid='02000000-0000-4000-8000-000000000001';
set local role authenticated;
do $$
begin
  if jsonb_array_length(public.dps_notice_find('desk','2070-02-01',array['timing'],null,null)->'notices') <> 1 then
    raise exception 'Revoked member kept staff search results';
  end if;
end $$;
reset role;
insert into dps_notice.entries (id,head,published)
select ('02000000-0000-4000-8002-' || lpad(n::text,12,'0'))::uuid,1,1
from generate_series(1,6) as n;
insert into dps_notice.versions (id,revision,title,body,category,audience,starts,ends)
select id,1,'Sample ' || right(id::text,1),'Synthetic','timing',
  case when right(id::text,1)='6' then 'staff' else 'public' end,
  date '2070-04-01',date '2070-04-01'
from dps_notice.entries where id::text like '02000000-0000-4000-8002-%';
set local role anon;
do $$
declare r jsonb;
begin
  r := public.dps_notice_find('public','2070-04-01',array['timing'],null,null);
  if jsonb_array_length(r->'notices') <> 4 or r->'hasMore' is distinct from 'true'::jsonb then
    raise exception 'Expected four eligible notices and a truncation flag';
  end if;
  r := public.dps_notice_find('public','2070-02-01',array['timing'],null,null);
  if r->'hasMore' is distinct from 'false'::jsonb then
    raise exception 'A complete result must not flag truncation';
  end if;
end $$;
reset role;
update dps_notice.versions set audience='staff' where id='02000000-0000-4000-8002-000000000005';
set local role anon;
do $$
declare r jsonb;
begin
  r := public.dps_notice_find('public','2070-04-01',array['timing'],null,null);
  if jsonb_array_length(r->'notices') <> 4 or r->'hasMore' is distinct from 'false'::jsonb then
    raise exception 'Staff-only results must not influence public truncation';
  end if;
end $$;
rollback;
