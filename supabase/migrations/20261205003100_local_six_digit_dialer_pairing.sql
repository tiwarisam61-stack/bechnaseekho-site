alter table crm.dialer_devices
  add column pairing_pin text check (pairing_pin ~ '^[0-9]{6}$'),
  add column pairing_failures int not null default 0 check (pairing_failures between 0 and 5);

create or replace function crm.android_device_panel(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
  device crm.dialer_devices;
  pin text;
begin
  if operation='phase3_android_bind' then
    caller := crm.pilot_member(actor_uid);
    if caller.role <> 'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
    select * into device from crm.dialer_devices where recruiter=actor_uid for update;
    if not found or device.pairing_pin is null or device.pair_until<=clock_timestamp()
      then raise insufficient_privilege; end if;
    if device.pairing_pin is distinct from btrim(input->>'code') then
      update crm.dialer_devices set pairing_failures=pairing_failures+1,
        pairing_pin=case when pairing_failures=4 then null else pairing_pin end,
        pair_code=case when pairing_failures=4 then null else pair_code end,
        pair_until=case when pairing_failures=4 then null else pair_until end,
        pending_device_name=case when pairing_failures=4 then null else pending_device_name end
        where recruiter=actor_uid;
      return jsonb_build_object('pairing_rejected',true);
    end if;
    input := jsonb_set(input,'{code}',to_jsonb(device.pair_code));
  end if;

  result := crm.android_companion(actor_uid,operation,input);
  if operation='phase3_android_pair' then
    pin := lpad(((('x' || left(gen_random_uuid()::text,8))::bit(32)::bigint) % 1000000)::text,6,'0');
    update crm.dialer_devices set pending_device_name=nullif(left(btrim(input->>'device_name'),80),''),
      pairing_pin=pin,pairing_failures=0 where recruiter=actor_uid returning * into device;
    return jsonb_build_object('code',pin,'expires_at',device.pair_until);
  elsif operation='phase3_android_bind' then
    update crm.dialer_devices set device_name=coalesce(pending_device_name,'Android phone'),pending_device_name=null,
      pairing_pin=null,pairing_failures=0 where recruiter=actor_uid;
  elsif operation='phase3_android_revoke' then
    update crm.dialer_devices set device_name=null,pending_device_name=null,pairing_pin=null,pairing_failures=0
      where recruiter=actor_uid;
  elsif operation='phase3_android_status' then
    select * into device from crm.dialer_devices where recruiter=actor_uid;
    return result || jsonb_build_object(
      'device_name',case when device.device_key is not null then coalesce(device.device_name,'Android phone') end,
      'last_seen',device.last_seen,
      'pair_expires_at',case when device.pairing_pin is not null then device.pair_until end);
  end if;
  return result;
end;
$$;
