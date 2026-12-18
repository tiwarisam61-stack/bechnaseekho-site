alter table crm.dialer_devices
  add column device_name text,
  add column pending_device_name text;

create function crm.android_device_panel(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb;
  device crm.dialer_devices;
begin
  result := crm.android_companion(actor_uid,operation,input);
  if operation='phase3_android_pair' then
    update crm.dialer_devices set pending_device_name=nullif(left(btrim(input->>'device_name'),80),'')
      where recruiter=actor_uid returning * into device;
    return result || jsonb_build_object('expires_at',device.pair_until);
  elsif operation='phase3_android_bind' then
    update crm.dialer_devices set device_name=coalesce(pending_device_name,'Android phone'),pending_device_name=null
      where recruiter=actor_uid;
  elsif operation='phase3_android_revoke' then
    update crm.dialer_devices set device_name=null,pending_device_name=null where recruiter=actor_uid;
  elsif operation='phase3_android_status' then
    select * into device from crm.dialer_devices where recruiter=actor_uid;
    return result || jsonb_build_object(
      'device_name',case when device.device_key is not null then coalesce(device.device_name,'Android phone') end,
      'last_seen',device.last_seen,
      'pair_expires_at',device.pair_until);
  end if;
  return result;
end;
$$;
revoke all on function crm.android_device_panel(text,text,jsonb) from public,anon,authenticated,service_role;

create or replace function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase3_android_pair','phase3_android_bind','phase3_android_revoke','phase3_android_status') then
    return crm.android_device_panel(actor_uid,operation,input);
  end if;
  if left(operation,15)='phase3_android_' then return crm.android_companion(actor_uid,operation,input); end if;
  return crm.careersync_crm_before_dialer(actor_uid,operation,input);
end;
$$;
