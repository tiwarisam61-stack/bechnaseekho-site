-- 1. A corrected or second mobile number on a lead (phase2_lead_number). Every number stays on the lead for
--    duplicate checks, Do Not Call and caller ID; crm.call_numbers says which one to call and message.
--    A lead marked Wrong Number can be called again once a different number is chosen.
-- 2. One pinned note per lead (phase2_pinned_note), also on the phone's lead card.
-- 3. Job details as a WhatsApp draft (phase3_android_queue_message with requirement_id). The text comes from the
--    open requirement, never from the browser, and the recruiter still presses Send in WhatsApp.
-- 4. City and job role among the phone's quick details.
-- Assignment, Do Not Call, restrictions, dial limits and pairing are still checked by the operations reused here.

create table crm.call_numbers (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  phone text not null,
  chosen_by text not null references crm.members(uid),
  chosen_at timestamptz not null default clock_timestamp()
);
create table crm.pinned_notes (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 200),
  author_uid text not null references crm.members(uid),
  author_name text not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table crm.call_numbers enable row level security;
alter table crm.pinned_notes enable row level security;
revoke all on crm.call_numbers,crm.pinned_notes from public,anon,authenticated,service_role;

-- The chosen number while it is still on the lead, otherwise the lead's only valid number, otherwise null.
create function crm.call_number(target uuid) returns text
language sql stable set search_path='' as $$
  select coalesce(
    (select n.phone from crm.call_numbers n join crm.contact_keys k
      on k.candidate_id=n.candidate_id and k.kind='phone' and k.value=n.phone where n.candidate_id=target),
    (select min(k.value) from crm.contact_keys k
      where k.candidate_id=target and k.kind='phone' and k.value=crm.phone(k.value) having count(*)=1));
$$;

create or replace function crm.test_channel_approved(target uuid, requested_channel text) returns boolean
language sql stable set search_path='' as $$
  select (requested_channel in ('call','sms','whatsapp') and crm.live_voice_calls_enabled()
    and crm.call_number(target) is not null) or exists(
    select 1 from crm.dialer_test_destinations d
      join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
      where d.candidate_id=target and requested_channel=any(d.channels)
  );
$$;

-- Unchanged except for the number it returns.
create or replace function crm.prepare_test_dial(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  candidate crm.candidates;
  claim crm.call_claims;
  phone_number text;
  used_test_number boolean;
begin
  if caller.role is distinct from 'recruiter' or not coalesce(crm.calling_enabled(),false)
    then raise insufficient_privilege; end if;
  select c.* into candidate from crm.candidates c where c.id=(input->>'id')::uuid for update;
  if not found or not coalesce(crm.visible(caller,candidate),false)
    or not coalesce(crm.callable_lead(candidate,true),false)
    or not exists (
      select 1 from crm.assignments a where a.candidate_id=candidate.id
        and a.recruiter=caller.uid and a.ended_at is null
    ) then raise insufficient_privilege; end if;
  select q.* into claim from crm.call_claims q
    where q.candidate_id=candidate.id and q.id=(input->>'claim_id')::uuid and q.actor_uid=caller.uid;
  if not found or claim.expires_at<=clock_timestamp() then raise insufficient_privilege; end if;

  select d.phone into phone_number from crm.dialer_test_destinations d
    join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
    where d.candidate_id=candidate.id;
  used_test_number := found;
  if not used_test_number and crm.live_voice_calls_enabled() then
    phone_number := crm.call_number(candidate.id);
  end if;
  if phone_number is null then return 'null'::jsonb; end if;

  insert into crm.audit(actor,action,subject) values(caller.uid,
    case when used_test_number then 'prepare staging phone app handoff' else 'prepare live phone app handoff' end,
    candidate.id);
  return jsonb_build_object('uri','tel:' || phone_number,
    'expires_at',least(claim.expires_at,clock_timestamp()+interval '30 seconds'));
end;
$$;

do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    ['crm.contact_block_reason(uuid,text)',$p$and k.value=crm.phone(k.value))>1 then$p$,
     $p$and k.value=crm.phone(k.value))>1 and crm.call_number(target) is null then$p$],
    ['crm.dialer_lead_card(uuid)',$p$'calls',(select count(*)$p$,
     $p$'preferred_role',left(c.fields->>'preferred_role',80),
    'pinned_note',(select p.body from crm.pinned_notes p where p.candidate_id=target),
    'calls',(select count(*)$p$],
    ['crm.dialer_save_details(crm.members,jsonb)',$p$not in ('experience',$p$,$p$not in ('city','preferred_role','experience',$p$],
    ['public.careersync_website_resume_claim(integer)',$p$'phone', (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1)$p$,
     $p$'phone', coalesce(crm.call_number(c.id),(select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1))$p$]
  ] loop
    definition := replace(pg_get_functiondef(change[1]::regprocedure),E'\r','');
    if (length(definition)-length(replace(definition,replace(change[2],E'\r',''),'')))/length(replace(change[2],E'\r','')) <> 1 then
      raise exception 'Unexpected definition of %',change[1]; end if;
    execute replace(definition,replace(change[2],E'\r',''),change[3]);
  end loop;
end;
$migration$;

-- state: saved | invalid | in_use | do_not_call | limit
create function crm.lead_number_save(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  number text := crm.phone(input->>'phone');
  candidate crm.candidates;
  holder uuid;
  previous text;
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  -- The same lock as crm.ingest, so one number cannot reach two leads at the same moment.
  if number is not null then perform pg_advisory_xact_lock(hashtextextended('phone:'||number,1)); end if;
  select * into candidate from crm.candidates c where c.id=target for update;
  if not found or not coalesce(crm.visible(caller,candidate),false) or not crm.active_lead(target)
    then raise insufficient_privilege; end if;
  if number is null then return '{"state":"invalid"}'; end if;
  if candidate.restriction='Do Not Call' or exists(select 1 from crm.opt_out o where o.kind='phone' and o.value=number)
    then return '{"state":"do_not_call"}'; end if;
  previous := crm.call_number(target);
  select k.candidate_id into holder from crm.contact_keys k where k.kind='phone' and k.value=number;
  if holder is null then
    if (select count(*) from crm.contact_keys k where k.candidate_id=target and k.kind='phone')>=4 then return '{"state":"limit"}'; end if;
    insert into crm.contact_keys(kind,value,candidate_id) values('phone',number,target);
  elsif holder<>target then
    -- Nothing about the other lead is shown.
    return '{"state":"in_use"}';
  end if;
  if previous is distinct from number then
    insert into crm.call_numbers(candidate_id,phone,chosen_by) values(target,number,caller.uid)
      on conflict(candidate_id) do update set phone=excluded.phone,chosen_by=excluded.chosen_by,chosen_at=clock_timestamp();
    update crm.candidates set contact_status=case when contact_status='Wrong Number' then 'Status Unknown' else contact_status end,
      updated_at=now() where id=target;
  end if;
  if holder is null or previous is distinct from number then
    insert into crm.audit(actor,action,subject) values(caller.uid,
      case when holder is null then 'add lead mobile number' else 'choose lead mobile number' end,target);
  end if;
  return '{"state":"saved"}';
end;
$$;

-- An empty note removes it.
create function crm.pinned_note_save(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  note text := btrim(regexp_replace(coalesce(input->>'body',''),'\s+',' ','g'));
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  perform 1 from crm.candidates c where c.id=target for update;
  if not exists(select 1 from crm.candidates c where c.id=target and crm.visible(caller,c)) or not crm.active_lead(target)
    then raise insufficient_privilege; end if;
  if length(note)>200 then raise invalid_parameter_value; end if;
  if note='' then
    delete from crm.pinned_notes where candidate_id=target;
    if not found then return '"saved"'; end if;
  else
    insert into crm.pinned_notes(candidate_id,body,author_uid,author_name) values(target,note,caller.uid,caller.label)
      on conflict(candidate_id) do update set body=excluded.body,author_uid=excluded.author_uid,
        author_name=excluded.author_name,updated_at=clock_timestamp();
  end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,case when note='' then 'remove pinned note' else 'pin note' end,target);
  return '"saved"';
end;
$$;

create function crm.job_message(requirement text) returns text
language plpgsql stable set search_path='' as $$
declare
  job crm.requirements;
begin
  select * into job from crm.requirements q where q.id::text=requirement and q.status='Open';
  if not found then raise invalid_parameter_value; end if;
  return left(format('Hi, this is the CareerSync recruitment team. We have a job opening that may suit you: %s at %s',
      btrim(job.role_title),btrim(job.company))||coalesce(', '||nullif(btrim(job.city),''),'')||'.'
    ||coalesce(' Salary: '||nullif(btrim(job.salary),'')||'.','')
    ||' If you are interested, please reply YES and share your updated résumé.',500);
end;
$$;

revoke all on function crm.call_number(uuid),crm.lead_number_save(crm.members,jsonb),crm.pinned_note_save(crm.members,jsonb),
  crm.job_message(text) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_lead_numbers;
alter function public.careersync_crm_before_lead_numbers(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_lead_numbers(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  extra jsonb;
begin
  if operation='phase2_lead_number' then
    return crm.lead_number_save(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_pinned_note' then
    return crm.pinned_note_save(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase3_android_queue_message' and input ? 'requirement_id' then
    if (crm.pilot_member(actor_uid)).role is distinct from 'recruiter' then raise insufficient_privilege; end if;
    input := (input-'requirement_id')||jsonb_build_object('message_text',crm.job_message(input->>'requirement_id'));
  end if;
  result := crm.careersync_crm_before_lead_numbers(actor_uid,operation,input);
  if operation='detail' and jsonb_typeof(result)='object' and exists(select 1 from crm.members m
      where m.uid=actor_uid and m.role in ('management','leader','recruiter')) then
    -- The caller was already allowed to open this lead.
    return result||jsonb_build_object('call_number',crm.call_number((input->>'id')::uuid),
      'pinned_note',(select jsonb_build_object('body',p.body,'author_name',p.author_name,'updated_at',p.updated_at)
        from crm.pinned_notes p where p.candidate_id=(input->>'id')::uuid));
  elsif operation='phase3_android_poll' and jsonb_typeof(result->'outcome_request'->'details')='object' then
    select jsonb_strip_nulls(jsonb_build_object('city',left(c.fields->>'city',80),'preferred_role',left(c.fields->>'preferred_role',80)))
      into extra from crm.dialer_commands d join crm.candidates c on c.id=d.candidate_id
      where d.id::text=result->'outcome_request'->>'id' and d.recruiter=actor_uid;
    return jsonb_set(result,'{outcome_request,details}',(result->'outcome_request'->'details')||coalesce(extra,'{}'::jsonb));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
