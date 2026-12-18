alter table crm.dialer_commands add column received_at timestamptz;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_dialer_reliability;
alter function public.careersync_crm_before_dialer_reliability(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_dialer_reliability(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  command crm.dialer_commands;
  device crm.dialer_devices;
  telemetry crm.dialer_call_telemetry;
  caller crm.members;
begin
  if operation='phase3_android_queue' then
    caller := crm.pilot_member(actor_uid);
    if caller.role<>'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
    -- Use the existing queue's lock order. A retry can wake the same command, never create a second one.
    select * into device from crm.dialer_devices d where d.recruiter=actor_uid for update;
    select * into command from crm.dialer_commands q
      where q.recruiter=actor_uid and q.claim_id=(input->>'claim_id')::uuid
        and q.candidate_id=(input->>'id')::uuid;
    if found then
      if command.state='queued' and command.expires_at>clock_timestamp() and device.device_key is not null
        and crm.prepare_test_dial(actor_uid,input) <> 'null'::jsonb then
        return jsonb_build_object('state','queued','push_token',device.fcm_token,'expires_at',command.expires_at);
      end if;
      return '{"state":"already_requested"}'::jsonb;
    end if;
    -- Changing reservations cannot bypass an unresolved handoff for the same candidate.
    if exists(select 1 from crm.dialer_commands q where q.recruiter=actor_uid
      and q.candidate_id=(input->>'id')::uuid and (
        (q.state='queued' and q.expires_at>clock_timestamp()) or
        (q.state in ('redeemed','dialer_opened') and q.sim_disconnected_at is null
          and q.updated_at>clock_timestamp()-interval '2 hours'
          and not exists(select 1 from crm.call_interactions i where i.id=q.claim_id))
      )) then return '{"state":"handoff_unresolved"}'::jsonb; end if;
  end if;
  result := crm.careersync_crm_before_dialer_reliability(actor_uid,operation,input);
  if operation='phase3_android_poll' and nullif(result->>'id','') is not null then
    update crm.dialer_commands set received_at=clock_timestamp() where id=(result->>'id')::uuid
      and recruiter=actor_uid and state='queued' and received_at is null;
  elsif operation='phase3_android_status' then
    select * into command from crm.dialer_commands q
      where q.recruiter=actor_uid and q.claim_id=(input->>'claim_id')::uuid;
    if found then
      select * into telemetry from crm.dialer_call_telemetry t where t.command_id=command.id;
      result := result || jsonb_build_object('call_status',case
        when command.sim_disconnected_at is not null then 'ended'
        when telemetry.state in ('active','dialing','held')
          and telemetry.observed_at<clock_timestamp()-interval '25 seconds' then 'telemetry_stale'
        when telemetry.state='active' then 'on_call'
        when telemetry.state in ('dialing','held') then telemetry.state
        when command.state='dialer_opened' then 'dialing'
        when command.state='queued' and command.received_at is not null and command.expires_at>clock_timestamp() then 'received'
        else result->>'state' end, 'active_since',telemetry.active_since);
    end if;
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
