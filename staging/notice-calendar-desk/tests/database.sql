-- Synthetic test identities and data. Entire test rolls back.
begin;
insert into dps_notice.members (uid,role) values
('01000000-0000-4000-8000-000000000001','editor'),
('01000000-0000-4000-8000-000000000002','publisher'),
('01000000-0000-4000-8000-000000000003','viewer');
set local role authenticated;
do $$
declare public_notice uuid; staff_notice uuid; r jsonb;
begin
  perform set_config('request.jwt.claim.sub','01000000-0000-4000-8000-000000000001',true);
  r:=public.dps_notice_write(jsonb_build_object('action','draft','title','QA timing initial','body','Synthetic first version','category','timing','audience','public','start','2070-01-10','end','2070-01-11','requestKey','01000000-0000-4000-8000-0000000000a1'));
  public_notice:=(r->>'id')::uuid;
  begin
    perform public.dps_notice_write(jsonb_build_object('action','publish','id',public_notice,'revision',1));
    raise exception 'Editor unexpectedly published';
  exception when insufficient_privilege then null;
  end;
  if public.dps_notice_list('public')::text like '%QA timing initial%' then raise exception 'Draft visible to families'; end if;
  perform set_config('request.jwt.claim.sub','01000000-0000-4000-8000-000000000002',true);
  perform public.dps_notice_write(jsonb_build_object('action','publish','id',public_notice,'revision',1));
  if public.dps_notice_list('public')::text not like '%QA timing initial%' then raise exception 'Published public notice missing'; end if;
  r:=public.dps_notice_write(jsonb_build_object('action','draft','id',public_notice,'revision',1,'title','QA timing corrected','body','Synthetic second version','category','timing','audience','public','start','2070-01-10','end','2070-01-11'));
  if public.dps_notice_list('public')::text not like '%QA timing initial%' or public.dps_notice_list('public')::text like '%QA timing corrected%' then raise exception 'Unapproved revision visibility is wrong'; end if;
  begin
    perform public.dps_notice_write(jsonb_build_object('action','publish','id',public_notice,'revision',1));
    raise exception 'Stale publish unexpectedly passed';
  exception when serialization_failure then null;
  end;
  perform public.dps_notice_write(jsonb_build_object('action','publish','id',public_notice,'revision',2));
  if public.dps_notice_list('public')::text like '%QA timing initial%' or public.dps_notice_list('public')::text not like '%QA timing corrected%' then raise exception 'Correction did not replace prior version'; end if;
  r:=public.dps_notice_write(jsonb_build_object('action','draft','title','QA internal test','body','Synthetic staff notice','category','holiday','audience','staff','start','2070-01-10','end','2070-01-11','requestKey','01000000-0000-4000-8000-0000000000a2'));
  staff_notice:=(r->>'id')::uuid;
  perform public.dps_notice_write(jsonb_build_object('action','publish','id',staff_notice,'revision',1));
  if public.dps_notice_list('public')::text like '%QA internal test%' or public.dps_notice_list('desk')::text not like '%QA internal test%' then raise exception 'Staff notice isolation failed'; end if;
  perform set_config('request.jwt.claim.sub','01000000-0000-4000-8000-000000000003',true);
  if public.dps_notice_list()::text not like '%QA internal test%' or jsonb_array_length(public.dps_notice_list()->'history')<>0 then raise exception 'Read-only staff scope failed'; end if;
  begin
    perform public.dps_notice_write(jsonb_build_object('action','draft','id',public_notice,'revision',2));
    raise exception 'Viewer unexpectedly edited a notice';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.dps_notice_write(jsonb_build_object('action','retire','id',public_notice,'revision',2));
    raise exception 'Viewer unexpectedly retired a notice';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub','01000000-0000-4000-8000-000000000004',true);
  if public.dps_notice_list()::text like '%QA internal test%' then raise exception 'Unknown account saw staff notices'; end if;
  perform set_config('request.jwt.claim.sub','01000000-0000-4000-8000-000000000002',true);
  perform public.dps_notice_write(jsonb_build_object('action','retire','id',public_notice,'revision',2));
  if public.dps_notice_list('public')::text like '%QA timing corrected%' then raise exception 'Retired notice remained visible'; end if;
  if jsonb_array_length(public.dps_notice_list()->'history') < 7 then raise exception 'Missing revision history'; end if;
end
$$;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $$
begin
  if has_schema_privilege(current_user,'dps_notice','USAGE') then raise exception 'Anonymous private schema access'; end if;
  if has_function_privilege(current_user,'public.dps_notice_write(jsonb)','EXECUTE') then raise exception 'Anonymous mutation available'; end if;
  if public.dps_notice_list()::text like '%QA internal test%' then raise exception 'Anonymous private notice'; end if;
end $$;
rollback;
