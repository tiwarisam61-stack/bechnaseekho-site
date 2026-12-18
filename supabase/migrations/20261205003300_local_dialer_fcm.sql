alter table crm.dialer_devices add column fcm_token text unique;

create function crm.clear_old_dialer_push_token() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.device_key is distinct from old.device_key then new.fcm_token := null; end if;
  return new;
end;
$$;
create trigger clear_old_dialer_push_token before update of device_key on crm.dialer_devices
for each row execute function crm.clear_old_dialer_push_token();
revoke all on function crm.clear_old_dialer_push_token() from public,anon,authenticated,service_role;

create function crm.dialer_push(actor_uid text,operation text,input jsonb) returns jsonb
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
    if token is null or token !~ '^[A-Za-z0-9_:.~-]{16,4096}$' then raise invalid_parameter_value; end if;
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
revoke all on function crm.dialer_push(text,text,jsonb) from public,anon,authenticated,service_role;

create or replace function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase3_android_queue','phase3_android_status','phase3_android_register_push') then
    return crm.dialer_push(actor_uid,operation,input);
  end if;
  if operation='create_numbered_lead' then return crm.create_numbered_lead(actor_uid,input); end if;
  return crm.careersync_crm_before_numbered_leads(actor_uid,operation,input);
end;
$$;
