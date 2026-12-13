-- Synthetic authorization/transaction tests for dps_ops. Needs migrations + scripts/seed_synthetic.sql.
-- Run as the cluster superuser with ON_ERROR_STOP=1. Entire test rolls back.
begin;

-- Act as a fixture user (a0…0N) with an optional provider session_id claim.
create function pg_temp.act(n int, claim text default null) returns void language sql as $$
  select set_config('request.jwt.claim.sub', case when n is null then '' else 'a0000000-0000-4000-8000-00000000000'||n end, true),
         set_config('request.jwt.claims', case when claim is null then '' else json_build_object('session_id', claim)::text end, true);
$$;
create function pg_temp.expect(got jsonb, code text, label text) returns void language plpgsql as $$
begin
  if (got #>> '{error,code}') is distinct from code then raise exception '%: expected %, got %', label, coalesce(code,'success'), got; end if;
end $$;
create function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAILED: %', label; end if; end $$;

do $$
declare
  maint constant text := 'd0000000-0000-4000-8000-000000000001';
  acad constant text := 'd0000000-0000-4000-8000-000000000002';
  office constant text := 'd0000000-0000-4000-8000-000000000003';
  s1 constant text := repeat('1',40); s1b constant text := repeat('b',40); s2 constant text := repeat('2',40);
  s3 constant text := repeat('3',40); s4 constant text := repeat('4',40); s5 constant text := repeat('5',40);
  rq constant uuid := '0f000000-0000-4000-8000-000000000001';
  draft jsonb; r jsonb; again jsonb; c1 uuid; c2 uuid; saved uuid; rid text; tid text; n int;
begin
  -- Sessions
  perform pg_temp.act(null);
  perform pg_temp.expect(public.dps_ops_session('open', s1), 'unauthenticated', 'no identity');
  perform pg_temp.act(6);
  perform pg_temp.expect(public.dps_ops_session('open', repeat('6',40)), 'forbidden', 'account without membership');
  perform pg_temp.act(1); perform pg_temp.expect(public.dps_ops_session('open', s1), null, 'staff opens');
  perform pg_temp.expect(public.dps_ops_session('open', 'short'), 'invalid_request', 'weak secret');
  perform pg_temp.act(2); perform public.dps_ops_session('open', s2);
  perform pg_temp.expect(public.dps_ops_read(s1, 'list_pending_tasks'), 'unauthenticated', 'another user''s session secret');
  perform pg_temp.act(3); perform public.dps_ops_session('open', s3);
  perform pg_temp.act(4); perform public.dps_ops_session('open', s4);
  perform pg_temp.act(5); perform public.dps_ops_session('open', s5);

  -- Draft and confirm
  perform pg_temp.act(1);
  draft := jsonb_build_object('departmentId', maint, 'completed', jsonb_build_array('Fixed lab tap','चेक किया जनरेटर'),
    'pending', jsonb_build_array('Order bulbs'), 'followUps', jsonb_build_array(jsonb_build_object('title','Order bulbs')),
    'actorId', 'a0000000-0000-4000-8000-000000000005', 'role', 'principal');
  r := public.dps_ops_prepare(s1, 'submit_daily_report', draft, rq);
  perform pg_temp.expect(r, null, 'prepare');
  c1 := (r #>> '{confirmation,confirmationId}')::uuid;
  perform pg_temp.ok(not (r #> '{confirmation,payload}') ?| array['actorId','role'], 'forged keys never stored');
  perform pg_temp.ok((select count(*) from dps_ops.daily_reports) = 0, 'prepare writes no report');
  again := public.dps_ops_prepare(s1, 'submit_daily_report', draft, rq);
  perform pg_temp.ok(again #>> '{confirmation,confirmationId}' = c1::text, 'same request id replays');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'submit_daily_report', draft || '{"notes":"changed"}', rq), 'conflict', 'request id reuse');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'submit_daily_report', draft || jsonb_build_object('departmentId', acad)), 'forbidden', 'cross-department draft');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'submit_daily_report', draft || jsonb_build_object('reportDate', dps_ops.today()+1)), 'validation_failed', 'future date');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'submit_daily_report', draft || '{"completed":[],"pending":[]}'), 'validation_failed', 'empty report');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'drop_tables', draft), 'invalid_request', 'unsupported action');
  perform pg_temp.act(2);
  perform pg_temp.expect(public.dps_ops_confirm(s2, c1), 'not_found', 'someone else''s confirmation');

  -- An edit supersedes the old review card
  perform pg_temp.act(1);
  r := public.dps_ops_prepare(s1, 'submit_daily_report', draft || '{"notes":"edited"}', gen_random_uuid());
  c2 := (r #>> '{confirmation,confirmationId}')::uuid;
  perform pg_temp.expect(public.dps_ops_confirm(s1, c1), 'conflict', 'superseded draft');
  perform pg_temp.ok(jsonb_array_length(public.dps_ops_read(s1,'list_confirmations') -> 'pending') = 1, 'reload recovery lists the open draft');

  -- Expiry, then a failure part-way through execution leaves nothing behind
  update dps_ops.confirmations set expires_at = now() - interval '1 second' where id = c2;
  perform pg_temp.expect(public.dps_ops_confirm(s1, c2), 'confirmation_expired', 'expired');
  update dps_ops.confirmations set expires_at = now() + interval '5 minutes' where id = c2;
  execute $f$create function pg_temp.boom() returns trigger language plpgsql as 'begin raise exception ''boom''; end'$f$;
  execute 'create trigger boom before insert on dps_ops.tasks for each row execute function pg_temp.boom()';
  begin
    perform public.dps_ops_confirm(s1, c2);
    raise exception 'FAILED: injected fault did not surface';
  exception when raise_exception then
    if sqlerrm <> 'boom' then raise; end if;
  end;
  execute 'drop trigger boom on dps_ops.tasks';
  perform pg_temp.ok((select count(*) from dps_ops.daily_reports) = 0 and (select count(*) from dps_ops.report_items) = 0, 'atomic rollback');
  perform pg_temp.ok((select state from dps_ops.confirmations where id = c2) = 'pending', 'still approvable after failure');

  r := public.dps_ops_confirm(s1, c2);
  saved := c2;
  perform pg_temp.expect(r, null, 'approve');
  rid := r #>> '{result,reportId}'; tid := r #>> '{result,taskIds,0}';
  perform pg_temp.ok((select count(*) from dps_ops.report_items where report_id = rid::uuid) = 3
    and (select count(*) from dps_ops.tasks where report_id = rid::uuid and assignee::text like '%01') = 1, 'report, items, task saved');
  perform pg_temp.ok((select author::text like '%01' from dps_ops.daily_reports), 'author from identity, not payload');
  again := public.dps_ops_confirm(s1, c2);
  perform pg_temp.ok(again #>> '{result,reportId}' = rid and (again #>> '{result,replayed}')::boolean, 'replay returns same result');
  perform pg_temp.ok((select count(*) from dps_ops.daily_reports) = 1 and (select count(*) from dps_ops.tasks) = 1
    and (select count(*) from dps_ops.events where action='submit_daily_report' and outcome='executed') = 1, 'no duplicates, one audit event');
  perform pg_temp.expect(public.dps_ops_confirm(s1, c2, 'cancel'), 'conflict', 'cancel after save');
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'submit_daily_report', draft, gen_random_uuid()), 'conflict', 'second report same day');

  -- Isolation
  perform pg_temp.act(2);
  perform pg_temp.expect(public.dps_ops_read(s2, 'get_daily_report', jsonb_build_object('reportId', rid)), 'not_found', 'teacher reads maintenance report');
  perform pg_temp.expect(public.dps_ops_read(s2, 'list_daily_reports', jsonb_build_object('departmentId', maint)), 'forbidden', 'teacher lists maintenance');
  perform pg_temp.ok(jsonb_array_length(public.dps_ops_read(s2,'list_daily_reports') -> 'reports') = 0
    and (public.dps_ops_read(s2,'list_pending_tasks') ->> 'totalCount')::int = 0, 'other department sees nothing');
  perform pg_temp.expect(public.dps_ops_read(s2, 'get_operations_summary'), 'forbidden', 'teacher summary');
  perform pg_temp.expect(public.dps_ops_prepare(s2, 'update_task_status', jsonb_build_object('taskId',tid,'status','completed','expectedVersion',1)), 'not_found', 'teacher updates maintenance task');
  perform pg_temp.act(1);
  perform pg_temp.expect(public.dps_ops_read(s1, 'get_department_submission_status'), 'forbidden', 'staff status');

  -- Leadership: scope and counts equal the stored rows
  perform pg_temp.act(4);
  r := public.dps_ops_read(s4, 'get_operations_summary');
  perform pg_temp.ok((r #>> '{counts,reports}')::int = 1 and (r #>> '{counts,departments}')::int = 2, 'vp scope');
  perform pg_temp.ok((r #>> '{counts,completedItems}')::int = (select count(*) from dps_ops.report_items where state='completed')
    and (r #>> '{counts,pendingItems}')::int = (select count(*) from dps_ops.report_items where state='pending')
    and (r #>> '{counts,openTasks}')::int = (select count(*) from dps_ops.tasks where status <> 'completed'), 'totals match tables');
  perform pg_temp.ok(r #>> '{missing,0,departmentId}' = acad and (r #>> '{counts,missingReports}')::int = 1, 'missing department');
  perform pg_temp.expect(public.dps_ops_read(s4, 'get_operations_summary', jsonb_build_object('departmentId', office)), 'forbidden', 'vp outside scope');
  perform pg_temp.expect(public.dps_ops_read(s4, 'get_operations_summary', '{"from":"2026-01-01","to":"2026-03-01"}'), 'validation_failed', 'range bound');
  perform pg_temp.act(3);
  r := public.dps_ops_read(s3, 'get_department_submission_status');
  perform pg_temp.ok(jsonb_array_length(r -> 'departments') = 2 and r::text not like '%Academics%', 'administrator explicit scope only');

  -- Tasks: version and assignee
  perform pg_temp.act(1);
  perform pg_temp.expect(public.dps_ops_prepare(s1, 'update_task_status', jsonb_build_object('taskId',tid,'status','completed','expectedVersion',9)), 'conflict', 'stale version');
  r := public.dps_ops_prepare(s1, 'update_task_status', jsonb_build_object('taskId',tid,'status','completed','expectedVersion',1));
  c1 := (r #>> '{confirmation,confirmationId}')::uuid;
  perform pg_temp.act(5);
  perform public.dps_ops_confirm(s5, (public.dps_ops_prepare(s5, 'update_task_status',
    jsonb_build_object('taskId',tid,'status','blocked','expectedVersion',1)) #>> '{confirmation,confirmationId}')::uuid);
  perform pg_temp.act(1);
  perform pg_temp.expect(public.dps_ops_confirm(s1, c1), 'conflict', 'changed since review');
  r := public.dps_ops_confirm(s1, (public.dps_ops_prepare(s1, 'update_task_status',
    jsonb_build_object('taskId',tid,'status','completed','expectedVersion',2)) #>> '{confirmation,confirmationId}')::uuid);
  perform pg_temp.ok((r #>> '{result,version}')::int = 3, 'task completed');
  r := public.dps_ops_prepare(s1, 'create_task', jsonb_build_object('departmentId',maint,'title','Check fire extinguishers'));
  c1 := (r #>> '{confirmation,confirmationId}')::uuid;
  perform pg_temp.expect(public.dps_ops_confirm(s1, c1, 'cancel'), null, 'cancel');
  perform pg_temp.expect(public.dps_ops_confirm(s1, c1), 'conflict', 'approve after cancel');

  -- Retention scrubs old draft text but a late retry still returns the saved result
  update dps_ops.confirmations set executed_at = now() - interval '25 hours' where state = 'executed';
  update dps_ops.confirmations set expires_at = now() - interval '25 hours' where state <> 'executed';
  perform public.dps_ops_prepare(s1, 'create_task', jsonb_build_object('departmentId',maint,'title','Retention probe'));
  perform pg_temp.ok((select count(*) from dps_ops.confirmations where actor::text like '%01' and payload::text like '%lab tap%') = 0, 'report text purged');
  perform pg_temp.ok((public.dps_ops_confirm(s1, saved) #>> '{result,reportId}') = rid, 'late replay still answers');
  perform pg_temp.ok(public.dps_ops_read(s1,'get_daily_report',jsonb_build_object('reportId',rid)) #>> '{report,submittedAt}' like '%+00:00', 'UTC timestamps');

  -- Role removal applies to the next call, including a pending confirmation
  r := public.dps_ops_prepare(s1, 'create_task', jsonb_build_object('departmentId',maint,'title','After removal'));
  c1 := (r #>> '{confirmation,confirmationId}')::uuid;
  update dps_ops.memberships set active = false where uid::text like '%01';
  perform pg_temp.expect(public.dps_ops_confirm(s1, c1), 'unauthenticated', 'removed member cannot confirm');
  perform pg_temp.expect(public.dps_ops_read(s1, 'list_pending_tasks'), 'unauthenticated', 'removed member cannot read');
  update dps_ops.memberships set active = true where uid::text like '%01';

  -- Logout, replayed token, expiry, idle (F0D-07)
  perform pg_temp.act(1, 'provider-session-A'); perform public.dps_ops_session('open', repeat('A',40));
  perform public.dps_ops_session('open', repeat('a',40));
  perform pg_temp.act(1, 'provider-session-B'); perform public.dps_ops_session('open', s1b);
  perform pg_temp.act(1, 'provider-session-A'); perform public.dps_ops_session('close', repeat('A',40));
  perform pg_temp.expect(public.dps_ops_read(repeat('A',40), 'list_pending_tasks'), 'unauthenticated', 'logged out');
  perform pg_temp.expect(public.dps_ops_read(repeat('a',40), 'list_pending_tasks'), 'unauthenticated', 'sibling of same sign-in');
  perform pg_temp.expect(public.dps_ops_session('open', repeat('c',40)), 'unauthenticated', 'replayed token cannot reopen');
  perform pg_temp.act(1, 'provider-session-B');
  perform pg_temp.expect(public.dps_ops_read(s1b, 'list_pending_tasks'), null, 'other session unaffected');
  update dps_ops.sessions set last_seen_at = now() - interval '21 minutes' where token_hash = encode(sha256(convert_to(s1b,'UTF8')),'hex');
  perform pg_temp.expect(public.dps_ops_read(s1b, 'list_pending_tasks'), 'unauthenticated', 'idle timeout');
  update dps_ops.sessions set last_seen_at = now(), expires_at = now() - interval '1 second' where token_hash = encode(sha256(convert_to(s1b,'UTF8')),'hex');
  perform pg_temp.expect(public.dps_ops_read(s1b, 'list_pending_tasks'), 'unauthenticated', 'absolute expiry');
  perform pg_temp.ok((select count(*) from dps_ops.events where outcome like 'denied:%') >= 5, 'denials audited');
end $$;

-- Grants: no direct table access, and anonymous callers cannot execute anything.
set local role authenticated;
do $$ begin
  begin perform * from dps_ops.daily_reports; raise exception 'FAILED: direct table read'; exception when insufficient_privilege then null; end;
  begin perform dps_ops.today(); raise exception 'FAILED: private function'; exception when insufficient_privilege then null; end;
end $$;
set local role anon;
do $$ begin
  begin perform public.dps_ops_read('x','list_pending_tasks'); raise exception 'FAILED: anon read'; exception when insufficient_privilege then null; end;
  begin perform public.dps_ops_session('open','x'); raise exception 'FAILED: anon session'; exception when insufficient_privilege then null; end;
  begin perform public.dps_ops_confirm('x', gen_random_uuid()); raise exception 'FAILED: anon confirm'; exception when insufficient_privilege then null; end;
  begin perform public.dps_ops_prepare('x','create_task','{}'); raise exception 'FAILED: anon prepare'; exception when insufficient_privilege then null; end;
end $$;
rollback;
