-- A6 retention boundary checks on synthetic rows; all state rolls back.
begin;
create function pg_temp.ok(test boolean, label text) returns void language plpgsql as $$
begin if test is not true then raise exception 'FAILED: %', label; end if; end $$;
create function pg_temp.day() returns date language sql as $$
  select (d + ((8 - extract(isodow from d)::int) % 7))::date
  from (select dps_ops.today() + 14 as d) x $$;
create function pg_temp.args(d date, dept text default '11') returns jsonb language sql as $$
  select jsonb_build_object('campusId','c0000000-0000-4000-8000-000000000001',
    'departmentId','d0000000-0000-4000-8000-0000000000' || dept,
    'start','08:00','end','15:00','effectiveFrom',d) $$;
select set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000013',true);
select public.dps_ops_session('open',rpad('13-1',40,'k'));
create temp table trial(label text primary key, id uuid, request_id uuid);
do $$ declare
  p jsonb := pg_temp.args(pg_temp.day());
  q uuid; j jsonb; kind_label text;
begin
  foreach kind_label in array array['superseded','cancelled','executed'] loop
    q := gen_random_uuid();
    j := public.dps_conv_prepare(rpad('13-1',40,'k'), p, q);
    perform pg_temp.ok(j ? 'confirmation', 'prepare ' || kind_label);
    insert into trial values(kind_label,(j #>> '{confirmation,confirmationId}')::uuid,q);
  end loop;
  perform pg_temp.ok((select state from dps_conv.proposals where id=(select id from trial where label='superseded'))='superseded','superseded');
  perform public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='cancelled'),'cancel');
  j := public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='executed'),'approve');
  perform pg_temp.ok(j #>> '{result,schedule,versionId}' is not null,'executed with persisted result');
  q := gen_random_uuid();
  j := public.dps_conv_prepare(rpad('13-1',40,'k'), pg_temp.args(pg_temp.day()+7,'13'), q);
  perform pg_temp.ok(j ? 'confirmation','fresh pending after publication');
  insert into trial values('pending',(j #>> '{confirmation,confirmationId}')::uuid,q);
end $$;

select pg_temp.ok((select count(*) from dps_conv.request_ids)=4,'four dedup markers');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000013',100)=0,'fresh proposals survive cleanup');
create temp table baseline as select
  (select count(*) from dps_att.schedule_versions) versions,
  (select count(*) from dps_att.audit_events) audits;
update dps_conv.proposals set decided_at=statement_timestamp()-interval '8 days'
  where id=(select id from trial where label='superseded');
update dps_conv.proposals set decided_at=statement_timestamp()-interval '6 days'
  where id=(select id from trial where label='cancelled');
update dps_conv.proposals set decided_at=statement_timestamp()-interval '29 days'
  where id=(select id from trial where label='executed');
update dps_conv.proposals set expires_at=statement_timestamp()-interval '9 minutes'
  where id=(select id from trial where label='pending');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000015',100)=0,'other actor scope cannot clean these rows');
select pg_temp.ok((public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='pending'),'approve') #>> '{error,code}')='confirmation_expired','ten-minute expiry');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000013',1)=1,'bounded cleanup');
select pg_temp.ok((select count(*) from dps_conv.proposals)=3,'young records retained');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000013',100)=0,'cleanup idempotent');
select pg_temp.ok((public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='superseded'),'approve') #>> '{error,code}')='not_found','deleted confirmation fails');
select pg_temp.ok((public.dps_conv_prepare(rpad('13-1',40,'k'),pg_temp.args(pg_temp.day()),(select request_id from trial where label='superseded')) #>> '{error,code}')='conflict','old request id fails closed');
select pg_temp.ok((public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='executed'),'approve') #>> '{result,replayed}')='true','29-day replay retained');

update dps_conv.proposals set decided_at=statement_timestamp()-interval '8 days'
  where id=(select id from trial where label='cancelled');
update dps_conv.proposals set decided_at=statement_timestamp()-interval '31 days'
  where id=(select id from trial where label='executed');
update dps_conv.proposals set expires_at=statement_timestamp()-interval '8 days'
  where id=(select id from trial where label='pending');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000013',100)=3,'seven and thirty-day cleanup');
select pg_temp.ok(dps_conv.cleanup_proposals('a0000000-0000-4000-8000-000000000013',100)=0,'repeat cleanup idempotent');
select pg_temp.ok((select count(*) from dps_conv.request_ids)=4,'dedup markers preserved');
select pg_temp.ok((public.dps_conv_confirm(rpad('13-1',40,'k'),(select id from trial where label='executed'),'approve') #>> '{error,code}')='not_found','old replay expires safely');
select pg_temp.ok((public.dps_conv_prepare(rpad('13-1',40,'k'),pg_temp.args(pg_temp.day()),(select request_id from trial where label='executed')) #>> '{error,code}')='conflict','executed request id cannot republish');
select pg_temp.ok((select count(*) from dps_att.schedule_versions)=(select versions from baseline),'versions unchanged by cleanup');
select pg_temp.ok((select count(*) from dps_att.audit_events)>=(select audits from baseline),'audit history preserved');
select pg_temp.ok(not has_table_privilege('authenticated','dps_conv.request_ids','select,insert,update,delete'),'tombstones private');
select 'conv_retention: PASS';
rollback;
