-- Serialize direct schedule-version saves before the 006 function reads their definition.
-- The original function retains every validation, grant check, history write and error response.
alter function public.dps_att_write(text, text, jsonb, uuid) rename to dps_att_write_unlocked;
revoke all on function public.dps_att_write_unlocked(text, text, jsonb, uuid) from public, anon, authenticated;

create function public.dps_att_write(p_session text, p_action text, p jsonb, p_request uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  campus uuid;
  actor uuid;
begin
  if p_action = 'save_schedule_version' then
    actor := dps_core.actor(p_session);
    select campus_id into campus from dps_att.schedule_definitions where id = (p ->> 'definitionId')::uuid;
    if campus is not null and dps_att.can(actor, 'schedule.write', campus) then
      if p ->> 'expectedVersion' is null then
        return dps_ops.err('conflict', 'The schedule changed. Reload and try again.');
      end if;
      perform pg_advisory_xact_lock(hashtext('att:sched:' || campus));
    end if;
  end if;
  return public.dps_att_write_unlocked(p_session, p_action, p, p_request);
exception when invalid_text_representation then
  return dps_ops.err('validation_failed', 'Check the submitted values.');
end $$;

revoke all on function public.dps_att_write(text, text, jsonb, uuid) from public, anon;
grant execute on function public.dps_att_write(text, text, jsonb, uuid) to authenticated;
