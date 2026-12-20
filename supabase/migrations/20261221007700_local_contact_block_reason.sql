-- When the phone app refuses a call, SMS or WhatsApp request with state 'test_number_required',
-- also say why, so the CRM can show the real reason instead of "needs an approved staging test
-- number". Only for the recruiter's own assigned leads. Reasons: no_phone, invalid_phone, multiple_phones, live_off (live switch off and no
-- approved test number for this channel), channel_not_allowed. Read-only: nothing else changes.

create function crm.contact_block_reason(target uuid, requested_channel text) returns text
language sql stable set search_path='' as $$
  select case
    when requested_channel is null or requested_channel not in ('call','sms','whatsapp') then 'channel_not_allowed'
    when not exists(select 1 from crm.contact_keys k where k.candidate_id=target and k.kind='phone') then 'no_phone'
    when not exists(select 1 from crm.contact_keys k where k.candidate_id=target and k.kind='phone' and k.value=crm.phone(k.value)) then 'invalid_phone'
    when (select count(*) from crm.contact_keys k where k.candidate_id=target and k.kind='phone' and k.value=crm.phone(k.value))>1 then 'multiple_phones'
    when not crm.live_voice_calls_enabled() then 'live_off'
    else 'channel_not_allowed'
  end;
$$;
revoke all on function crm.contact_block_reason(uuid,text) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_contact_reason;
alter function public.careersync_crm_before_contact_reason(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_contact_reason(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb := crm.careersync_crm_before_contact_reason(actor_uid,operation,input);
  target uuid;
begin
  if operation in ('phase3_android_queue','phase3_android_queue_message')
    and jsonb_typeof(result)='object' and result->>'state'='test_number_required' then
    target := nullif(input->>'id','')::uuid;
    -- The refusal can come back before assignment is checked, so the reason is only added for a lead
    -- currently assigned to this recruiter. Anyone else gets the plain refusal, with nothing about the
    -- candidate's phone numbers.
    if not exists(select 1 from crm.assignments a where a.candidate_id=target
        and a.recruiter=actor_uid and a.ended_at is null) then
      return result;
    end if;
    return result || jsonb_build_object('reason', crm.contact_block_reason(target,
      case when operation='phase3_android_queue_message' then input->>'channel' else 'call' end));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
