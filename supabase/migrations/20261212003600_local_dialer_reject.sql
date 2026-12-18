alter table crm.dialer_commands drop constraint dialer_commands_state_check;
alter table crm.dialer_commands add constraint dialer_commands_state_check
  check (state in ('queued','redeemed','dialer_opened','launch_failed','rejected'));

alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_reject;

create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  command crm.dialer_commands;
begin
  if operation <> 'phase3_android_reject' then
    return crm.android_companion_before_reject(actor_uid, operation, input);
  end if;

  -- Reuse the pilot, recruiter and paired-device checks and take the device lock.
  perform crm.android_companion_before_reject(actor_uid, 'phase3_android_poll', input);
  select * into command from crm.dialer_commands q
    where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid for update;
  if not found then raise insufficient_privilege; end if;
  if command.state='rejected' then return '{"state":"rejected"}'::jsonb; end if;
  if command.state <> 'queued' or command.expires_at <= clock_timestamp() then
    return '{"state":"unavailable"}'::jsonb;
  end if;
  update crm.dialer_commands set state='rejected',updated_at=clock_timestamp() where id=command.id;
  insert into crm.audit(actor,action,subject) values(actor_uid,'reject Android dial request',command.candidate_id);
  return '{"state":"rejected"}'::jsonb;
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;
