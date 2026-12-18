alter table crm.dialer_test_destinations
  add column channels text[] not null default array['call']::text[],
  add constraint dialer_test_channels check (
    cardinality(channels) between 1 and 3 and
    channels <@ array['call','sms','whatsapp']::text[]
  );

create function crm.manage_dialer_test_approval(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  lookup text := upper(btrim(coalesce(input->>'candidate_id','')));
  target uuid;
  matches integer;
  phone_number text;
  phone_version text;
  selected_channels text[];
  approved_channels text[];
begin
  if caller.role is distinct from 'management' or not crm.calling_enabled() then
    raise insufficient_privilege;
  end if;
  if length(lookup) not between 1 and 80 then raise invalid_parameter_value; end if;
  select count(*),min(c.id::text)::uuid into matches,target from crm.candidates c
    where upper(c.id::text)=lookup or upper(c.fields->>'external_candidate_id')=lookup;
  if matches <> 1 then return '{"state":"candidate_not_found"}'::jsonb; end if;
  if not crm.active_lead(target) or not exists(
    select 1 from crm.sources s where s.candidate_id=target and s.kind='manual'
  ) then return '{"state":"test_candidate_required"}'::jsonb; end if;
  if operation='phase3_test_approval_save' then
    perform 1 from crm.candidates where id=target for update;
  end if;
  select min(k.value),min(k.xmin::text) into phone_number,phone_version from crm.contact_keys k
    where k.candidate_id=target and k.kind='phone' having count(*)=1;
  if phone_number is null or phone_number !~ '^[+]91[6-9][0-9]{9}$' then
    return '{"state":"one_test_number_required"}'::jsonb;
  end if;
  if operation='phase3_test_approval_save' then
    if right(phone_number,4) is distinct from input->>'last_four' or
      phone_version is distinct from input->>'phone_version' then
      return '{"state":"number_changed"}'::jsonb;
    end if;
    if jsonb_typeof(input->'channels') is distinct from 'array' then raise invalid_parameter_value; end if;
    select coalesce(array_agg(distinct value order by value),'{}') into selected_channels
      from jsonb_array_elements_text(input->'channels') as entry(value);
    if not selected_channels <@ array['call','sms','whatsapp']::text[] or
      (cardinality(selected_channels)>0 and input->'consent_confirmed' is distinct from 'true'::jsonb)
      then raise invalid_parameter_value; end if;
    if cardinality(selected_channels)=0 then
      delete from crm.dialer_test_destinations where candidate_id=target;
      if found then insert into crm.audit(actor,action,subject)
        values(actor_uid,'revoke staging test number approval',target); end if;
    else
      insert into crm.dialer_test_destinations(candidate_id,phone,channels)
        values(target,phone_number,selected_channels)
        on conflict(candidate_id) do update set phone=excluded.phone,channels=excluded.channels
          where (crm.dialer_test_destinations.phone,crm.dialer_test_destinations.channels)
            is distinct from (excluded.phone,excluded.channels);
      if found then insert into crm.audit(actor,action,subject)
        values(actor_uid,'approve staging test channels: '||array_to_string(selected_channels,', '),target); end if;
    end if;
  end if;
  select channels into approved_channels from crm.dialer_test_destinations
    where candidate_id=target and phone=phone_number;
  return jsonb_build_object('state','ready','last_four',right(phone_number,4),'phone_version',phone_version,
    'channels',coalesce(approved_channels,'{}'));
end;
$$;
revoke all on function crm.manage_dialer_test_approval(text,text,jsonb) from public,anon,authenticated,service_role;

create function crm.test_channel_approved(target uuid, requested_channel text) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from crm.dialer_test_destinations d
    join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
    where d.candidate_id=target and requested_channel=any(d.channels));
$$;
revoke all on function crm.test_channel_approved(uuid,text) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_test_approval;
alter function public.careersync_crm_before_test_approval(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_test_approval(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  target uuid;
  requested_channel text;
  result jsonb;
begin
  if operation in ('phase3_test_approval_lookup','phase3_test_approval_save') then
    return crm.manage_dialer_test_approval(actor_uid,operation,input);
  end if;
  if operation in ('phase3_prepare_dialer','phase3_android_queue','phase3_android_queue_message') then
    target := (input->>'id')::uuid;
    requested_channel := case when operation='phase3_android_queue_message' then input->>'channel' else 'call' end;
  elsif operation in ('phase3_android_redeem','phase3_android_message_target') then
    select q.candidate_id into target from crm.dialer_commands q
      where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid;
    requested_channel := case when operation='phase3_android_message_target' then input->>'channel' else 'call' end;
  elsif operation='phase3_android_open_message' then
    select q.candidate_id,q.channel into target,requested_channel from crm.dialer_message_requests q
      where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid;
  else
    return crm.careersync_crm_before_test_approval(actor_uid,operation,input);
  end if;
  if operation in ('phase3_android_queue','phase3_android_queue_message')
    and (crm.pilot_member(actor_uid)).role='recruiter' and not crm.test_channel_approved(target,requested_channel)
    then return '{"state":"test_number_required"}'::jsonb; end if;
  result := crm.careersync_crm_before_test_approval(actor_uid,operation,input);
  if (result ? 'uri' or result->>'state'='queued') and not crm.test_channel_approved(target,requested_channel)
    then raise insufficient_privilege; end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
