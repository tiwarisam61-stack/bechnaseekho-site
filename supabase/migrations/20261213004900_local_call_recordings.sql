insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('careersync-call-recordings','careersync-call-recordings',false,3145728,
  array['audio/mp4','audio/mpeg','audio/wav','audio/ogg']);

create policy careersync_call_recordings_server_only on storage.objects
  as restrictive for all to anon,authenticated
  using (bucket_id<>'careersync-call-recordings')
  with check (bucket_id<>'careersync-call-recordings');

create table crm.call_recording_consent (
  call_id uuid primary key references crm.call_interactions(id) on delete cascade,
  confirmed_by text not null references crm.members(uid),
  confirmed_at timestamptz not null default clock_timestamp()
);
alter table crm.call_recording_consent enable row level security;
revoke all on crm.call_recording_consent from public,anon,authenticated,service_role;

create function crm.call_recording_access(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  candidate uuid := (input->>'id')::uuid;
  call_id uuid := (input->>'call_id')::uuid;
  interaction crm.call_interactions;
  object_name text := candidate::text||'/'||call_id::text;
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter')
     or not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
  select e.* into interaction from crm.call_interactions e join crm.candidates c on c.id=e.candidate_id
    where e.id=call_id and e.candidate_id=candidate and crm.visible(caller,c) and crm.active_lead(c.id);
  if not found then raise insufficient_privilege; end if;
  if operation='phase2_recording_authorize' then
    if caller.role<>'management' and (caller.role<>'recruiter' or interaction.recruiter_uid<>caller.uid)
      then raise insufficient_privilege; end if;
    if input->'consent' is distinct from 'true'::jsonb then raise invalid_parameter_value; end if;
    if exists(select 1 from storage.objects s where s.bucket_id='careersync-call-recordings' and s.name=object_name)
      then raise unique_violation; end if;
    insert into crm.call_recording_consent(call_id,confirmed_by) values(call_id,caller.uid)
      on conflict on constraint call_recording_consent_pkey do nothing;
    if found then
      insert into crm.audit(actor,action,subject)
        values(caller.uid,'confirm consent to attach call recording '||interaction.id,candidate);
    end if;
  elsif operation='phase2_recording_play' then
    if not exists(select 1 from crm.call_recording_consent a where a.call_id=interaction.id)
      or not exists(select 1 from storage.objects s where s.bucket_id='careersync-call-recordings' and s.name=object_name)
      then return 'null'::jsonb; end if;
    insert into crm.audit(actor,action,subject) values(caller.uid,'request call recording playback '||interaction.id,candidate);
  else
    raise insufficient_privilege;
  end if;
  return jsonb_build_object('path',object_name);
end;
$$;
revoke all on function crm.call_recording_access(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_recordings;
alter function public.careersync_crm_before_recordings(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_recordings(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  history jsonb;
  caller crm.members;
begin
  if operation in ('phase2_recording_authorize','phase2_recording_play') then
    perform crm.careersync_crm_before_recordings(actor_uid,'phase2_history',jsonb_build_object('id',input->>'id'));
    return crm.call_recording_access(actor_uid,operation,input);
  end if;
  history := crm.careersync_crm_before_recordings(actor_uid,operation,input);
  if operation<>'phase2_history' then return history; end if;
  caller := crm.pilot_member(actor_uid);
  return (
    select coalesce(jsonb_agg(item.value || jsonb_build_object(
      'can_attach_recording',caller.role='management' or (caller.role='recruiter' and e.recruiter_uid=caller.uid),
      'has_recording',a.call_id is not null and s.id is not null
    ) order by item.ordinality),'[]')
    from jsonb_array_elements(history) with ordinality item
    join crm.call_interactions e on e.id=(item.value->>'id')::uuid
    left join crm.call_recording_consent a on a.call_id=e.id
    left join storage.objects s on s.bucket_id='careersync-call-recordings'
      and s.name=e.candidate_id::text||'/'||e.id::text
  );
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
