alter table crm.dialer_message_requests add column message_text text
  check (length(message_text) between 1 and 500);

alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_message_templates;
create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb := crm.android_companion_before_message_templates(actor_uid,operation,input);
  message_body text;
begin
  if operation='phase3_android_queue_message' and result->>'state'='queued' then
    update crm.dialer_message_requests set message_text=nullif(btrim(input->>'message_text'),'')
    where id=(
      select m.id from crm.dialer_message_requests m join crm.dialer_devices d
        on d.recruiter=m.recruiter and d.device_key=m.device_key
      where m.recruiter=actor_uid and m.candidate_id=(input->>'id')::uuid
        and m.channel=input->>'channel' and m.opened_at is null
        and m.expires_at=(result->>'expires_at')::timestamptz
      order by m.created_at,m.id limit 1
    );
  elsif operation='phase3_android_open_message' and result ? 'uri' then
    select m.message_text into message_body from crm.dialer_message_requests m
      where m.id=(input->>'command_id')::uuid and m.recruiter=actor_uid;
    if message_body is not null then return result || jsonb_build_object('message_text',message_body); end if;
  end if;
  return result;
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;
