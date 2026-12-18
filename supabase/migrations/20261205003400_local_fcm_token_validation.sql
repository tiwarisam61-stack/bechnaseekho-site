create or replace function crm.dialer_push(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members;
  device crm.dialer_devices;
  candidate uuid;
  claim uuid;
  handoff jsonb;
  token text := input->>'fcm_token';
begin
  if operation='phase3_android_status' then
    handoff := crm.android_device_panel(actor_uid,operation,input);
    return handoff || jsonb_build_object('push_registered',exists(
      select 1 from crm.dialer_devices where recruiter=actor_uid and fcm_token is not null));
  end if;
  caller := crm.pilot_member(actor_uid);
  if caller.role<>'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  select * into device from crm.dialer_devices where recruiter=actor_uid for update;
  if operation='phase3_android_register_push' then
    if device.device_key is null or device.device_key is distinct from (input->>'device_key')::uuid
      then raise insufficient_privilege; end if;
    if token is null or length(token) not between 16 and 4096 or token !~ '^[A-Za-z0-9_:.~-]+$' then raise invalid_parameter_value; end if;
    if device.fcm_token is distinct from token then
      update crm.dialer_devices set fcm_token=token where recruiter=actor_uid;
      insert into crm.audit(actor,action) values(actor_uid,'register staging dialer notifications');
    end if;
    return 'null'::jsonb;
  end if;
  if device.device_key is null or ((device.fcm_token is null or input->'push_enabled' is distinct from 'true'::jsonb) and
    not coalesce(device.last_seen>clock_timestamp()-interval '15 seconds',false)) then
    return jsonb_build_object('state','offline');
  end if;
  candidate := (input->>'id')::uuid;
  claim := (input->>'claim_id')::uuid;
  if exists(select 1 from crm.dialer_commands q where q.claim_id=claim and q.recruiter=actor_uid) then
    return jsonb_build_object('state','already_requested');
  end if;
  handoff := crm.prepare_test_dial(actor_uid,input);
  if handoff='null'::jsonb then return jsonb_build_object('state','test_number_required'); end if;
  insert into crm.dialer_commands(recruiter,candidate_id,claim_id,expires_at)
    values(actor_uid,candidate,claim,(handoff->>'expires_at')::timestamptz);
  insert into crm.audit(actor,action,subject) values(actor_uid,'queue Android dial request',candidate);
  return jsonb_build_object('state','queued','push_token',device.fcm_token,'expires_at',handoff->>'expires_at');
end;
$$;
