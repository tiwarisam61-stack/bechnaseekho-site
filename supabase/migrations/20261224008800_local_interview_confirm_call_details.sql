-- 1. Interview confirmation: after a reminder call the phone saves "Interview Confirmed", "Interview Not Coming"
--    or "Interview Rescheduled" (a new time) as the call outcome. The CRM's interview lists show the answer, and
--    phase2_interview_confirmations counts today's and tomorrow's. An answer belongs to one interview time, so
--    moving the interview clears it. A candidate who is not coming gets no more reminders for that interview.
-- 2. Quick details: experience, current and expected salary and notice period saved from the phone during or
--    just after a call (phase3_android_call_details), into the candidate's existing profile fields.
-- Calls are still recorded, and interviews moved, by the existing operations with all their checks.

create table crm.interview_confirmations (
  interview_id uuid primary key references crm.recruitment_interviews(id) on delete cascade,
  interview_at timestamptz not null,
  response text not null check (response in ('Confirmed','Not coming')),
  recorded_by text not null references crm.members(uid),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table crm.interview_confirmations enable row level security;
revoke all on crm.interview_confirmations from public,anon,authenticated,service_role;

create function crm.interview_response(target uuid) returns text
language plpgsql stable set search_path='' as $$
begin
  return (select n.response from crm.interview_confirmations n join crm.recruitment_interviews i on i.id=n.interview_id
    where i.id=target and i.interview_at=n.interview_at);
end;
$$;

do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    ['crm.phase2_queue(crm.members,jsonb)',$p$case when l.interview_at<l.day_start+interval '2 days' and ($p$,
     $p$case when not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=l.id and i.joined_on is null
            and i.interview_at=l.interview_at and crm.interview_response(i.id)='Not coming')
          and l.interview_at<l.day_start+interval '2 days' and ($p$],
    ['crm.dialer_lead_card(uuid)',$p$'calls',(select count(*)$p$,
     $p$'interview_response',crm.interview_response(meeting.id),'current_salary',left(c.fields->>'current_salary',80),
    'expected_salary',left(c.fields->>'expected_salary',80),'notice_period',left(c.fields->>'notice_period',80),
    'calls',(select count(*)$p$]
  ] loop
    definition := pg_get_functiondef(change[1]::regprocedure);
    if (length(definition)-length(replace(definition,change[2],'')))/length(change[2]) <> 1 then
      raise exception 'Unexpected definition of %',change[1]; end if;
    execute replace(definition,change[2],change[3]);
  end loop;
end;
$migration$;

create function crm.dialer_save_details(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  command crm.dialer_commands;
  details jsonb;
begin
  if jsonb_typeof(input->'details') is distinct from 'object' then raise invalid_parameter_value; end if;
  select jsonb_object_agg(d.key,btrim(d.value)) into details from jsonb_each_text(input->'details') d;
  if details is null or exists(select 1 from jsonb_each_text(details) d
      where d.key not in ('experience','current_salary','expected_salary','notice_period')
        or coalesce(length(d.value),0) not between 1 and 80 or d.value ~ '[[:cntrl:]]')
    then raise invalid_parameter_value; end if;
  select * into command from crm.dialer_commands d where d.id::text=input->>'command_id'
    and d.recruiter=caller.uid and d.sim_dialed_at is not null;
  if not found then raise insufficient_privilege; end if;
  -- The phone repeats a save until it is answered. One that arrives a day late, or after the lead moved
  -- to someone else, is acknowledged but changes nothing.
  update crm.candidates c set fields=c.fields||details,updated_at=now()
    where c.id=command.candidate_id and command.sim_dialed_at>clock_timestamp()-interval '24 hours'
      and crm.active_lead(c.id) and exists(select 1 from crm.assignments a
        where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null)
      and not c.fields @> details;
  if found then
    insert into crm.audit(actor,action,subject) values(caller.uid,'save candidate details from call',command.candidate_id);
  end if;
  return '{"state":"recorded"}'::jsonb;
end;
$$;

-- The call is recorded through save_outcome first, which checks the phone, the reservation and the recruiter.
create function crm.dialer_interview_answer(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  answer text := input->>'outcome';
  meeting crm.recruitment_interviews;
  result jsonb;
begin
  select i.* into meeting from crm.recruitment_interviews i join crm.dialer_commands d on d.candidate_id=i.candidate_id
    where i.id::text=input->>'interview_id' and d.id::text=input->>'command_id' and d.recruiter=actor_uid and i.joined_on is null
    for update of i;
  if not found then raise insufficient_privilege; end if;
  result := public.careersync_crm(actor_uid,'phase3_android_save_outcome',(input-'interview_id'-'interview_at')
    ||jsonb_build_object('outcome',case answer when 'Interview Not Coming' then 'Answered' else 'Interested' end));
  if answer='Interview Rescheduled' then
    perform public.careersync_crm(actor_uid,'phase2_interview_schedule',jsonb_build_object('id',meeting.candidate_id,
      'interview_id',meeting.id,'company',meeting.company,'role_title',meeting.role_title,'interview_at',input->>'interview_at'));
  else
    insert into crm.interview_confirmations(interview_id,interview_at,response,recorded_by)
      values(meeting.id,meeting.interview_at,case answer when 'Interview Confirmed' then 'Confirmed' else 'Not coming' end,actor_uid)
      on conflict(interview_id) do update set interview_at=excluded.interview_at,response=excluded.response,
        recorded_by=excluded.recorded_by,recorded_at=clock_timestamp();
    insert into crm.audit(actor,action,subject) values(actor_uid,'record interview answer: '||answer,meeting.candidate_id);
  end if;
  return result;
end;
$$;

create function crm.interview_confirmation_counts(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  with days as (
    select 'today' as name,date_trunc('day',now(),'Asia/Kolkata') as starts
    union all select 'tomorrow',date_trunc('day',now(),'Asia/Kolkata')+interval '1 day'
  ), meetings as (
    select d.name,crm.interview_response(i.id) as response
    from days d join crm.recruitment_interviews i on i.interview_at>=d.starts and i.interview_at<d.starts+interval '1 day'
      and i.joined_on is null
    left join crm.assignments a on a.candidate_id=i.candidate_id and a.ended_at is null
    where crm.active_lead(i.candidate_id) and crm.in_scope(caller,coalesce(a.recruiter,i.recruiter_uid))
  )
  select jsonb_object_agg(d.name,(select jsonb_build_object('total',count(*),'confirmed',count(*) filter(where m.response='Confirmed'),
    'not_coming',count(*) filter(where m.response='Not coming')) from meetings m where m.name=d.name)) from days d;
$$;

-- Adds the candidate's answer to interview rows the caller was already allowed to read.
create function crm.with_interview_responses(list jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(x.item||case when r.response is null then '{}'::jsonb
      when x.item->>'interview_status'='Upcoming' then jsonb_build_object('confirmation',r.response,'interview_status',r.response)
      else jsonb_build_object('confirmation',r.response) end order by x.position),'[]'::jsonb)
  from jsonb_array_elements(list) with ordinality x(item,position)
  cross join lateral (select crm.interview_response((x.item->>'id')::uuid) as response) r;
$$;

revoke all on function crm.interview_response(uuid),crm.dialer_save_details(crm.members,jsonb),crm.dialer_interview_answer(text,jsonb),
  crm.interview_confirmation_counts(crm.members),crm.with_interview_responses(jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_interview_confirm;
alter function public.careersync_crm_before_interview_confirm(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_interview_confirm(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
  extra jsonb;
begin
  if operation='phase3_android_call_details' then
    return crm.dialer_save_details(crm.dialer_caller(actor_uid,input),input);
  elsif operation='phase3_android_save_outcome'
    and input->>'outcome' in ('Interview Confirmed','Interview Rescheduled','Interview Not Coming') then
    return crm.dialer_interview_answer(actor_uid,input);
  elsif operation='phase2_interview_confirmations' then
    caller := crm.pilot_member(actor_uid);
    if caller.role is null or caller.role not in ('management','leader','recruiter') or not coalesce(crm.calling_enabled(),false)
      then raise insufficient_privilege; end if;
    return crm.interview_confirmation_counts(caller);
  end if;
  result := crm.careersync_crm_before_interview_confirm(actor_uid,operation,input);
  if operation in ('phase2_all_interviews','phase2_interviews','phase2_candidate_interviews') then
    return crm.with_interview_responses(result);
  elsif operation='phase2_recruiter_today' then
    return result||jsonb_build_object('interviews',crm.with_interview_responses(result->'interviews'));
  elsif operation='phase3_android_poll' and jsonb_typeof(result->'outcome_request')='object' then
    -- What the outcome screen needs besides the candidate code: the coming interview and the quick details.
    select jsonb_build_object(
      'details',jsonb_strip_nulls(jsonb_build_object('experience',left(c.fields->>'experience',80),
        'current_salary',left(c.fields->>'current_salary',80),'expected_salary',left(c.fields->>'expected_salary',80),
        'notice_period',left(c.fields->>'notice_period',80))),
      'interview',(select jsonb_build_object('id',i.id,'company',i.company,'role_title',i.role_title,'interview_at',i.interview_at)
        from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is null and i.interview_at>now()
        order by i.interview_at,i.id limit 1))
      into extra from crm.dialer_commands d join crm.candidates c on c.id=d.candidate_id
      where d.id::text=result->'outcome_request'->>'id' and d.recruiter=actor_uid;
    return jsonb_set(result,'{outcome_request}',(result->'outcome_request')||coalesce(extra,'{}'::jsonb));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
