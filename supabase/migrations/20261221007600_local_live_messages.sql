-- While live voice calls are switched on (crm.dialer_voice_config.live_calls), SMS and WhatsApp
-- drafts are allowed to the lead's own number too, not only to approved staging test numbers.
-- Everything else is unchanged: crm.prepare_test_dial still requires the lead to be visible,
-- callable (not Do Not Call, no future callback, etc.), assigned to this recruiter, under an open
-- call reservation, and to have exactly one valid phone number. The recruiter still presses Send in
-- the SMS or WhatsApp app themselves. With live calls off, only approved test numbers can be used.

create or replace function crm.test_channel_approved(target uuid, requested_channel text) returns boolean
language sql stable set search_path='' as $$
  select (requested_channel in ('call','sms','whatsapp') and crm.live_voice_calls_enabled() and (
    select count(*)=1 from crm.contact_keys k where k.candidate_id=target
      and k.kind='phone' and k.value=crm.phone(k.value)
  )) or exists(
    select 1 from crm.dialer_test_destinations d
      join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
      where d.candidate_id=target and requested_channel=any(d.channels)
  );
$$;
revoke all on function crm.test_channel_approved(uuid,text) from public,anon,authenticated,service_role;
