-- Synthetic fixture. Apply migrations 001-003, then run with ON_ERROR_STOP. Entire test rolls back.
-- Concurrency across separate sessions is covered by tests/idempotency_concurrency.sh.
begin;
insert into dps_notice.members (uid,role) values
('04000000-0000-4000-8000-000000000001','editor'),
('04000000-0000-4000-8000-000000000002','publisher'),
('04000000-0000-4000-8000-000000000003','viewer'),
('04000000-0000-4000-8000-000000000004','editor');
set local role authenticated;
do $$
declare
  editor constant text := '04000000-0000-4000-8000-000000000001';
  key1 constant text := '0a000000-0000-4000-8000-000000000001';
  base constant jsonb := jsonb_build_object('action','draft','title','Idempotent sample','body','Synthetic',
    'category','general','audience','public','start','2070-03-01','end','2070-03-02');
  first jsonb; again jsonb; other jsonb; n int;
  counts constant text := 'select (select count(*) from dps_notice.entries)||''/''||(select count(*) from dps_notice.versions)||''/''||(select count(*) from dps_notice.events)';
  before text;
begin
  perform set_config('request.jwt.claim.sub',editor,true);

  -- First successful creation.
  first := public.dps_notice_write(base || jsonb_build_object('requestKey',key1));
  if first->>'revision' <> '1' or first ? 'replayed' then raise exception 'First create result wrong: %', first; end if;
  set local role postgres; -- counts need the owner; SET ROLE is checked against the session user
  execute counts into before;
  if before <> '1/1/1' then raise exception 'Expected one entry/version/event after create, got %', before; end if;

  -- Identical retry (also models a lost response: the first call committed, the client retries).
  set local role authenticated;
  again := public.dps_notice_write(base || jsonb_build_object('requestKey',key1));
  if again->>'id' <> first->>'id' or again->>'revision' <> '1' or (again->>'replayed')::boolean is not true then
    raise exception 'Retry did not replay the original result: %', again;
  end if;
  -- Whitespace-only differences normalise to the stored values and still replay.
  again := public.dps_notice_write(base || jsonb_build_object('requestKey',key1,'title','  Idempotent sample '));
  if again->>'id' <> first->>'id' then raise exception 'Normalised retry did not replay'; end if;
  set local role postgres;
  execute counts into before;
  if before <> '1/1/1' then raise exception 'Retry created rows, audit or revisions: %', before; end if;

  -- Same key, changed payload: explicit conflict and no new rows.
  set local role authenticated;
  begin
    perform public.dps_notice_write(base || jsonb_build_object('requestKey',key1,'title','Changed title'));
    raise exception 'Changed payload with reused key unexpectedly passed';
  exception when unique_violation then null;
  end;

  -- Different keys, identical payload: two independent notices.
  other := public.dps_notice_write(base || jsonb_build_object('requestKey','0a000000-0000-4000-8000-000000000002'));
  if other->>'id' = first->>'id' then raise exception 'Different key replayed another notice'; end if;

  -- Missing and malformed keys are rejected before anything is written.
  begin perform public.dps_notice_write(base); raise exception 'Missing key passed';
  exception when invalid_parameter_value then null; end;
  begin perform public.dps_notice_write(base || '{"requestKey":""}'); raise exception 'Empty key passed';
  exception when invalid_parameter_value then null; end;
  begin perform public.dps_notice_write(base || '{"requestKey":"not-a-uuid"}'); raise exception 'Malformed key passed';
  exception when invalid_text_representation then null; end;

  -- Failure inside the transaction (invalid category) leaves no claim: the key stays usable.
  begin
    perform public.dps_notice_write(base || jsonb_build_object('requestKey','0a000000-0000-4000-8000-000000000003','category','bogus'));
    raise exception 'Invalid category passed';
  exception when check_violation then null;
  end;
  -- Failure injected after a successful call but before commit (subtransaction abort).
  begin
    perform public.dps_notice_write(base || jsonb_build_object('requestKey','0a000000-0000-4000-8000-000000000004'));
    raise exception using errcode='P0099', message='injected failure before commit';
  exception when sqlstate 'P0099' then null;
  end;
  set local role postgres;
  select count(*) into n from dps_notice.create_requests
    where request_key in ('0a000000-0000-4000-8000-000000000003','0a000000-0000-4000-8000-000000000004');
  if n <> 0 then raise exception 'Rolled-back creates left % idempotency claims', n; end if;
  set local role authenticated;
  again := public.dps_notice_write(base || jsonb_build_object('requestKey','0a000000-0000-4000-8000-000000000004'));
  if again ? 'replayed' then raise exception 'Key from rolled-back attempt replayed a phantom result'; end if;

  -- Keys are scoped per actor: another editor's identical key creates their own notice, never a replay.
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000004',true);
  other := public.dps_notice_write(base || jsonb_build_object('requestKey',key1));
  if other->>'id' = first->>'id' or other ? 'replayed' then raise exception 'Key collided across actors'; end if;

  -- Viewer write is denied before the key is considered.
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000003',true);
  begin perform public.dps_notice_write(base || jsonb_build_object('requestKey',key1)); raise exception 'Viewer wrote';
  exception when insufficient_privilege then null; end;

  -- Unknown (no membership) account is denied.
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000099',true);
  begin perform public.dps_notice_write(base || jsonb_build_object('requestKey',key1)); raise exception 'Non-member wrote';
  exception when insufficient_privilege then null; end;

  -- Ledger is private.
  begin perform 1 from dps_notice.create_requests; raise exception 'Ledger readable by authenticated';
  exception when insufficient_privilege then null; end;
end $$;

-- Revoked editor: a previously used key must not replay.
reset role;
delete from dps_notice.members where uid='04000000-0000-4000-8000-000000000001';
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000001',true);
  begin
    perform public.dps_notice_write(jsonb_build_object('action','draft','title','Idempotent sample','body','Synthetic',
      'category','general','audience','public','start','2070-03-01','end','2070-03-02',
      'requestKey','0a000000-0000-4000-8000-000000000001'));
    raise exception 'Revoked editor replayed a stored key';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Retention contract: keys do not expire. An aged key still replays and never re-creates.
reset role;
insert into dps_notice.members (uid,role) values ('04000000-0000-4000-8000-000000000001','editor');
update dps_notice.create_requests set created_at = created_at - interval '400 days';
set local role authenticated;
do $$
declare r jsonb; c int;
begin
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000001',true);
  r := public.dps_notice_write(jsonb_build_object('action','draft','title','Idempotent sample','body','Synthetic',
    'category','general','audience','public','start','2070-03-01','end','2070-03-02',
    'requestKey','0a000000-0000-4000-8000-000000000001'));
  if (r->>'replayed')::boolean is not true then raise exception 'Aged key did not replay: %', r; end if;
  -- Existing workflows on the created notice are unaffected: correction then publish.
  r := public.dps_notice_write(jsonb_build_object('action','draft','id',r->>'id','revision',1,'title','Idempotent corrected',
    'body','Synthetic','category','general','audience','public','start','2070-03-01','end','2070-03-02'));
  if r->>'revision' <> '2' then raise exception 'Correction revision wrong: %', r; end if;
  perform set_config('request.jwt.claim.sub','04000000-0000-4000-8000-000000000002',true);
  perform public.dps_notice_write(jsonb_build_object('action','publish','id',r->>'id','revision',2));
  if public.dps_notice_list('public')::text not like '%Idempotent corrected%' then raise exception 'Publish after create failed'; end if;
end $$;

-- Anonymous callers cannot reach the write function at all.
reset role;
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r,'dps_notice.create_requests','SELECT,INSERT,UPDATE,DELETE') then raise exception '% can touch the ledger', r; end if;
  end loop;
  if has_function_privilege('anon','public.dps_notice_write(jsonb)','EXECUTE') then raise exception 'Anonymous mutation available'; end if;
  if not (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.dps_notice_write(jsonb)'::regprocedure) then
    raise exception 'Write function lost security definer or pinned search_path';
  end if;
end $$;
rollback;
