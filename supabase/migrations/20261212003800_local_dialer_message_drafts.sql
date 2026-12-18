alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_drafts;
create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  command crm.dialer_commands;
  target jsonb;
  channel text := input->>'channel';
begin
  if operation <> 'phase3_android_message_target' then
    return crm.android_companion_before_drafts(actor_uid,operation,input);
  end if;
  if channel is null or channel not in ('sms','whatsapp') then raise invalid_parameter_value; end if;
  perform crm.android_companion_before_drafts(actor_uid,'phase3_android_poll',input);
  select * into command from crm.dialer_commands q
    where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid for update;
  if not found or command.state <> 'queued' or command.expires_at <= clock_timestamp()
    then raise insufficient_privilege; end if;
  target := crm.prepare_test_dial(actor_uid,jsonb_build_object('id',command.candidate_id,'claim_id',command.claim_id));
  if target is null or target='null'::jsonb then raise insufficient_privilege; end if;
  insert into crm.audit(actor,action,subject)
    values(actor_uid,'request '||channel||' draft destination',command.candidate_id);
  return target || jsonb_build_object('expires_at',least(command.expires_at,(target->>'expires_at')::timestamptz));
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;
