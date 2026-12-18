create table crm.dialer_message_requests (
  id uuid primary key default gen_random_uuid(),
  recruiter text not null references crm.dialer_devices(recruiter),
  device_key uuid not null,
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  claim_id uuid not null,
  channel text not null check (channel in ('sms','whatsapp')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  opened_at timestamptz
);
alter table crm.dialer_message_requests enable row level security;
revoke all on crm.dialer_message_requests from public,anon,authenticated,service_role;
create index dialer_message_pending on crm.dialer_message_requests(recruiter,device_key,created_at)
  where opened_at is null;

alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_message_handoff;
create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  device crm.dialer_devices;
  message crm.dialer_message_requests;
  requested_channel text := input->>'channel';
  candidate uuid := case when operation='phase3_android_queue_message' then (input->>'id')::uuid end;
  call_status jsonb;
  target jsonb;
begin
  if operation='phase3_android_queue_message' then
    if (crm.pilot_member(actor_uid)).role<>'recruiter' or not crm.calling_enabled()
      then raise insufficient_privilege; end if;
    if requested_channel is null or requested_channel not in ('sms','whatsapp') then raise invalid_parameter_value; end if;
    select * into device from crm.dialer_devices where recruiter=actor_uid for update;
    if device.device_key is null or
      ((device.fcm_token is null or input->'push_enabled' is distinct from 'true'::jsonb) and
        not coalesce(device.last_seen>clock_timestamp()-interval '15 seconds',false)) then
      return '{"state":"offline"}'::jsonb;
    end if;
    call_status := public.careersync_crm(actor_uid,'phase2_call_start',jsonb_build_object('id',candidate));
    target := crm.prepare_test_dial(actor_uid,jsonb_build_object('id',candidate,'claim_id',call_status->>'claim_id'));
    if target is null or target='null'::jsonb then return '{"state":"test_number_required"}'::jsonb; end if;
    select * into message from crm.dialer_message_requests m
      where m.recruiter=actor_uid and m.device_key=device.device_key and m.candidate_id=candidate
        and m.channel=requested_channel and m.opened_at is null and m.expires_at>clock_timestamp()
      order by m.created_at limit 1;
    if not found then
      insert into crm.dialer_message_requests(recruiter,device_key,candidate_id,claim_id,channel,expires_at)
        values(actor_uid,device.device_key,candidate,(call_status->>'claim_id')::uuid,requested_channel,
          least((call_status->>'expires_at')::timestamptz,clock_timestamp()+interval '2 minutes'))
        returning * into message;
      insert into crm.audit(actor,action,subject) values(actor_uid,'queue Android '||requested_channel||' draft request',candidate);
    end if;
    return jsonb_build_object('state','queued','push_token',device.fcm_token,'expires_at',message.expires_at);
  end if;

  if operation not in ('phase3_android_poll','phase3_android_open_message') then
    return crm.android_companion_before_message_handoff(actor_uid,operation,input);
  end if;
  call_status := crm.android_companion_before_message_handoff(actor_uid,'phase3_android_poll',input);
  if operation='phase3_android_poll' then
    select * into message from crm.dialer_message_requests m
      where m.recruiter=actor_uid and m.device_key=(input->>'device_key')::uuid
        and m.opened_at is null and m.expires_at>clock_timestamp()
      order by m.created_at,m.id limit 1;
    if not found then return call_status; end if;
    return case when call_status='null'::jsonb then '{}'::jsonb else call_status end ||
      jsonb_build_object('message_id',message.id,'message_channel',message.channel);
  end if;
  select * into message from crm.dialer_message_requests m
    where m.id=(input->>'command_id')::uuid and m.recruiter=actor_uid and m.device_key=(input->>'device_key')::uuid
    for update;
  if not found or message.opened_at is not null or message.expires_at<=clock_timestamp()
    then raise insufficient_privilege; end if;
  target := crm.prepare_test_dial(actor_uid,jsonb_build_object('id',message.candidate_id,'claim_id',message.claim_id));
  if target is null or target='null'::jsonb then raise insufficient_privilege; end if;
  update crm.dialer_message_requests set opened_at=clock_timestamp() where id=message.id;
  insert into crm.audit(actor,action,subject)
    values(actor_uid,'handoff Android '||message.channel||' draft',message.candidate_id);
  return target || jsonb_build_object('channel',message.channel,
    'expires_at',least(message.expires_at,(target->>'expires_at')::timestamptz));
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;
