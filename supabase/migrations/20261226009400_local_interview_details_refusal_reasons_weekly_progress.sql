-- 1. Interview address, contact person and documents on each opening (saved by Management), written into the
--    interview WhatsApp draft: when booking, on a reminder call, and from the lead's page.
-- 2. Why a candidate said "Not Interested" (refusal_reason, optionally with the opening), saved with the call
--    outcome; totals per opening for Management and Team Leaders; and, for a recruiter, their own leads who
--    refused only because of salary or distance when another opening solves that.
-- 3. A recruiter's own week against last week (phase2_weekly_progress).
-- Calls, statuses and drafts still go through the existing operations with all their checks.

alter table crm.requirements
  add column interview_address text check (length(btrim(interview_address)) between 1 and 200),
  add column contact_person text check (length(btrim(contact_person)) between 1 and 100),
  add column documents text check (length(btrim(documents)) between 1 and 200);

create table crm.refusal_reasons (
  id uuid primary key default gen_random_uuid(),
  call_id uuid unique,
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  recruiter_uid text not null references crm.members(uid),
  requirement_id uuid references crm.requirements(id),
  reason text not null check (reason in ('Salary too low','Too far','Shift timing','Already got a job','Not the right role','Other')),
  created_at timestamptz not null default clock_timestamp()
);
alter table crm.refusal_reasons enable row level security;
revoke all on crm.refusal_reasons from public,anon,authenticated,service_role;
create index refusal_reasons_candidate on crm.refusal_reasons(candidate_id,created_at desc);
create index refusal_reasons_date on crm.refusal_reasons(created_at);

-- ---------- Interview details ----------

-- An address makes the draft longer than the old 500 characters.
alter table crm.dialer_message_requests drop constraint if exists dialer_message_requests_message_text_check;
alter table crm.dialer_message_requests add constraint dialer_message_requests_message_text_check
  check (length(message_text) between 1 and 1000);

do $migration$
declare
  definition text := pg_get_functiondef('crm.dialer_followup_message(text,jsonb)'::regprocedure);
  marker text := 'length(body)>500';
begin
  if (length(definition)-length(replace(definition,marker,'')))/length(marker) <> 1 then
    raise exception 'Unexpected definition of crm.dialer_followup_message'; end if;
  execute replace(definition,marker,'length(body)>1000');
end;
$migration$;

create function crm.interview_text(company text, job_title text, meeting timestamp, opening uuid) returns text
language sql stable set search_path='' as $$
  select left(format('Hi, this is the CareerSync recruitment team. Your interview is booked: %s at %s, on %s at %s.',
      job_title,company,to_char(meeting,'FMDy, FMDD Mon YYYY'),to_char(meeting,'FMHH12:MI AM'))
    ||coalesce((select coalesce(E'\nAddress: '||btrim(q.interview_address),'')||coalesce(E'\nAsk for: '||btrim(q.contact_person),'')
        ||coalesce(E'\nPlease bring: '||btrim(q.documents),'') from crm.requirements q where q.id=opening),'')
    ||case when exists(select 1 from crm.requirements q where q.id=opening
        and coalesce(q.interview_address,q.contact_person,q.documents) is not null) then E'\n' else ' ' end
    ||'Please reply YES to confirm, or tell us if you need another time.',1000);
$$;

create or replace function crm.dialer_good_call_message(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  job crm.requirements;
  booked crm.recruitment_interviews;
  company_name text;
  job_title text;
  meeting timestamp;
  body text;
begin
  if nullif(input->>'requirement_id','') is not null then
    begin select * into job from crm.requirements q where q.id=(input->>'requirement_id')::uuid and q.status='Open';
    exception when invalid_text_representation then raise invalid_parameter_value; end;
    if job.id is null then raise invalid_parameter_value; end if;
  end if;
  if input->>'kind'='interview' then
    if nullif(input->>'interview_id','') is not null then
      -- An interview already booked for the candidate of this recruiter's call.
      select i.* into booked from crm.recruitment_interviews i join crm.dialer_commands d on d.candidate_id=i.candidate_id
        where i.id::text=input->>'interview_id' and d.id::text=input->>'command_id' and d.recruiter=actor_uid and i.joined_on is null;
      if not found then raise insufficient_privilege; end if;
    end if;
    company_name := coalesce(booked.company,job.company,btrim(regexp_replace(input->>'company','\s+',' ','g')));
    job_title := coalesce(booked.role_title,job.role_title,btrim(regexp_replace(input->>'role_title','\s+',' ','g')));
    if nullif(input->>'interview_at','') is null and booked.id is not null then
      meeting := booked.interview_at at time zone 'Asia/Kolkata';
    elsif coalesce(input->>'interview_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then raise invalid_parameter_value;
    else meeting := (input->>'interview_at')::timestamp;
    end if;
    if coalesce(length(company_name),0) not between 1 and 120 or coalesce(length(job_title),0) not between 1 and 120
      then raise invalid_parameter_value; end if;
    body := crm.interview_text(company_name,job_title,meeting,coalesce(booked.requirement_id,job.id));
  elsif input->>'kind'='job' then
    body := 'Hi, this is the CareerSync recruitment team. Thank you for speaking with us'||case when job.id is null
      then ' about a job opportunity.' else format('. Here are the job details: %s at %s',job.role_title,job.company)
        ||coalesce(', '||btrim(job.city),'')||'.'||coalesce(' Salary: '||btrim(job.salary)||'.','') end
      ||' Please share your updated résumé so we can take this forward.';
  else
    raise invalid_parameter_value;
  end if;
  return crm.dialer_followup_message(actor_uid,jsonb_build_object('device_key',input->>'device_key',
    'command_id',input->>'command_id','message_text',left(body,1000)));
end;
$$;

create function crm.requirement_extras(input jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  extras jsonb := jsonb_build_object(
    'interview_address',nullif(btrim(regexp_replace(coalesce(input->>'interview_address',''),'\s+',' ','g')),''),
    'contact_person',nullif(btrim(regexp_replace(coalesce(input->>'contact_person',''),'\s+',' ','g')),''),
    'documents',nullif(btrim(regexp_replace(coalesce(input->>'documents',''),'\s+',' ','g')),''));
begin
  if length(extras->>'interview_address')>200 or length(extras->>'contact_person')>100 or length(extras->>'documents')>200
    then raise invalid_parameter_value; end if;
  return extras;
end;
$$;

-- ---------- Not Interested reasons ----------

create function crm.refusal_input(input jsonb) returns uuid
language plpgsql stable set search_path='' as $$
declare
  opening uuid;
begin
  if coalesce(input->>'refusal_reason','') not in ('Salary too low','Too far','Shift timing','Already got a job','Not the right role','Other')
    then raise invalid_parameter_value; end if;
  if nullif(input->>'requirement_id','') is null then return null; end if;
  select q.id into opening from crm.requirements q where q.id::text=input->>'requirement_id';
  if not found then raise invalid_parameter_value; end if;
  return opening;
end;
$$;

create function crm.refusal_report(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  from_day date;
  to_day date;
begin
  if caller.role is null or caller.role not in ('management','leader') then raise insufficient_privilege; end if;
  begin
    from_day := coalesce(nullif(input->>'from','')::date,today-29);
    to_day := coalesce(nullif(input->>'to','')::date,today);
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value;
  end;
  if to_day<from_day or to_day>today or to_day-from_day>365 then raise invalid_parameter_value; end if;
  return (
    with said as materialized (
      select r.requirement_id,r.reason from crm.refusal_reasons r
      where r.created_at>=from_day::timestamp at time zone 'Asia/Kolkata'
        and r.created_at<(to_day+1)::timestamp at time zone 'Asia/Kolkata' and crm.in_scope(caller,r.recruiter_uid)
    ), counted as (
      select s.requirement_id,s.reason,count(*) as n from said s group by s.requirement_id,s.reason
    )
    select jsonb_build_object('from',from_day,'to',to_day,'total',(select count(*) from said),
      'rows',coalesce((select jsonb_agg(jsonb_build_object('requirement_id',g.requirement_id,'company',q.company,'role_title',q.role_title,
          'city',q.city,'salary',q.salary,'total',g.total,'reasons',g.reasons) order by g.total desc,q.company,q.role_title)
        from (select k.requirement_id,sum(k.n) as total,jsonb_object_agg(k.reason,k.n) as reasons from counted k group by k.requirement_id) g
        left join crm.requirements q on q.id=g.requirement_id),'[]'::jsonb)));
end;
$$;

-- The caller's own leads whose latest answer was "salary too low" or "too far", when this opening pays more or is
-- closer than the one they refused.
create function crm.refusal_matches(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  opening crm.requirements;
  places text[];
  areas text[];
  anywhere boolean;
  budget numeric;
begin
  if caller.role is distinct from 'recruiter' then raise insufficient_privilege; end if;
  select * into opening from crm.requirements q where q.id::text=input->>'id' and q.status='Open';
  if not found then raise invalid_parameter_value; end if;
  places := crm.place_names(opening.city);
  areas := crm.place_areas(places);
  anywhere := coalesce(opening.city ~* '(remote|work from home|wfh|anywhere|pan india)',false);
  budget := crm.monthly_salary(opening.salary,true);
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.refused_at desc) from (
    select c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,
      c.fields->>'city' as city,c.fields->>'expected_salary' as expected_salary,l.reason,l.created_at as refused_at,
      old.company as refused_company,old.role_title as refused_role
    from (select distinct on (r.candidate_id) r.* from crm.refusal_reasons r join crm.assignments a on a.candidate_id=r.candidate_id
        and a.ended_at is null and a.recruiter=caller.uid order by r.candidate_id,r.created_at desc) l
    join crm.candidates c on c.id=l.candidate_id
    left join crm.requirements old on old.id=l.requirement_id
    cross join lateral (select crm.place_names(concat_ws(',',c.fields->>'city',c.fields->>'preferred_location')) as home,
      crm.monthly_salary(c.fields->>'expected_salary',false) as wanted,crm.monthly_salary(old.salary,true) as refused_pay) p
    where c.contact_status='Not Interested' and c.restriction='Available' and c.ownership<>'On Hold'
      and crm.visible(caller,c) and crm.active_lead(c.id) and l.requirement_id is distinct from opening.id
      and case l.reason
        when 'Salary too low' then budget is not null and (p.refused_pay is null or budget>p.refused_pay)
          and (budget>=p.wanted or (p.wanted is null and p.refused_pay is not null))
        when 'Too far' then (anywhere or p.home && places or (old.id is not null and crm.place_areas(p.home) && areas))
          and not coalesce(crm.place_names(old.city) && places,false)
        else false end
    order by l.created_at desc limit 50) x),'[]'::jsonb);
end;
$$;

-- Puts such a lead back in the recruiter's calling list; every call still passes the usual checks.
create function crm.refusal_reopen(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
begin
  if caller.role is distinct from 'recruiter' then raise insufficient_privilege; end if;
  select (e->>'candidate_id')::uuid into target from jsonb_array_elements(crm.refusal_matches(caller,
    jsonb_build_object('id',input->>'requirement_id'))) e where e->>'candidate_id'=input->>'id';
  if target is null then raise insufficient_privilege; end if;
  update crm.candidates set contact_status='Answered',updated_at=now() where id=target and contact_status='Not Interested';
  insert into crm.audit(actor,action,subject) values(caller.uid,'call again about another opening',target);
  return '"saved"';
end;
$$;

-- ---------- Weekly progress ----------

create function crm.week_counts(caller crm.members, from_day date, to_day date) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'connected',coalesce((r.report->'rows'->0->>'connected_calls')::integer,0),
    'interviews',coalesce((r.report->'rows'->0->>'interviews')::integer,0),
    'joined',(select count(*) from crm.placements() p where p.recruiter_uid=caller.uid and p.joined_on between from_day and to_day))
  from (select crm.calling_report(caller.uid,jsonb_build_object('from',from_day,'to',to_day)) as report) r;
$$;

create function crm.weekly_progress(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  monday date := date_trunc('week',now() at time zone 'Asia/Kolkata')::date;
begin
  if caller.role is distinct from 'recruiter' then raise insufficient_privilege; end if;
  return jsonb_build_object('from',monday,'to',today,
    'this_week',crm.week_counts(caller,monday,today),
    'last_week_so_far',crm.week_counts(caller,monday-7,today-7),
    'last_week',crm.week_counts(caller,monday-7,monday-1));
end;
$$;

revoke all on function crm.interview_text(text,text,timestamp,uuid),crm.dialer_good_call_message(text,jsonb),crm.requirement_extras(jsonb),
  crm.refusal_input(jsonb),crm.refusal_report(crm.members,jsonb),crm.refusal_matches(crm.members,jsonb),crm.refusal_reopen(crm.members,jsonb),
  crm.week_counts(crm.members,date,date),crm.weekly_progress(crm.members) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_refusal_reasons;
alter function public.careersync_crm_before_refusal_reasons(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_refusal_reasons(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  extras jsonb;
  opening uuid;
  target uuid;
begin
  if operation='phase2_weekly_progress' then
    return crm.weekly_progress(crm.pilot_member(actor_uid));
  elsif operation='phase2_refusal_report' then
    return crm.refusal_report(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_refusal_matches' then
    return crm.refusal_matches(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_refusal_reopen' then
    return crm.refusal_reopen(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation in ('phase2_call_finish','phase3_android_save_outcome','status') and nullif(input->>'refusal_reason','') is not null then
    if coalesce(input->>'outcome',input->>'status') is distinct from 'Not Interested' then raise invalid_parameter_value; end if;
    opening := crm.refusal_input(input);
    result := crm.careersync_crm_before_refusal_reasons(actor_uid,operation,input-'refusal_reason'-'requirement_id');
    -- Reached only when the outcome was accepted. The phone may repeat a save; the call keeps its first reason.
    if operation='status' then
      if result is distinct from '"saved"'::jsonb then return result; end if;
      target := (input->>'id')::uuid;
    else
      select i.candidate_id into target from crm.call_interactions i
        where i.id=(result->>'id')::uuid and i.recruiter_uid=actor_uid and i.outcome='Not Interested';
      if not found then return result; end if;
    end if;
    insert into crm.refusal_reasons(call_id,candidate_id,recruiter_uid,requirement_id,reason)
      values(case when operation<>'status' then (result->>'id')::uuid end,target,actor_uid,opening,input->>'refusal_reason')
      on conflict(call_id) do nothing;
    return result;
  elsif operation='phase3_android_queue_message' and input ? 'interview_id' then
    if (crm.pilot_member(actor_uid)).role is distinct from 'recruiter' then raise insufficient_privilege; end if;
    select jsonb_build_object('message_text',crm.interview_text(i.company,i.role_title,i.interview_at at time zone 'Asia/Kolkata',i.requirement_id))
      into extras from crm.recruitment_interviews i where i.id::text=input->>'interview_id' and i.candidate_id::text=input->>'id'
        and i.joined_on is null and i.interview_at>now();
    if not found then raise invalid_parameter_value; end if;
    return crm.careersync_crm_before_refusal_reasons(actor_uid,operation,(input-'interview_id')||extras);
  elsif operation='phase2_requirement_save' and input ?| array['interview_address','contact_person','documents'] then
    extras := crm.requirement_extras(input);
    result := crm.careersync_crm_before_refusal_reasons(actor_uid,operation,input);
    update crm.requirements set interview_address=extras->>'interview_address',contact_person=extras->>'contact_person',
      documents=extras->>'documents' where id=(result->>'id')::uuid;
    return result;
  end if;
  result := crm.careersync_crm_before_refusal_reasons(actor_uid,operation,input);
  if operation='phase2_requirements' and jsonb_typeof(result)='array' then
    -- Only for openings the caller was already shown.
    return coalesce((select jsonb_agg(x.item||jsonb_build_object('interview_address',q.interview_address,
        'contact_person',q.contact_person,'documents',q.documents) order by x.position)
      from jsonb_array_elements(result) with ordinality x(item,position)
      join crm.requirements q on q.id=(x.item->>'id')::uuid),'[]'::jsonb);
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
