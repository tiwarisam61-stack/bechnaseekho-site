create table crm.recruitment_interviews (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  recruiter_uid text not null references crm.members(uid),
  company text not null check (length(btrim(company)) between 1 and 120),
  role_title text not null check (length(btrim(role_title)) between 1 and 120),
  interview_at timestamptz not null,
  joined_on date,
  joined_confirmed_by text references crm.members(uid),
  check ((joined_on is null) = (joined_confirmed_by is null))
);
alter table crm.recruitment_interviews enable row level security;
revoke all on crm.recruitment_interviews from public,anon,authenticated,service_role;
create index recruiter_interview_candidate on crm.recruitment_interviews(candidate_id,interview_at);
create index recruiter_joined_history on crm.recruitment_interviews(recruiter_uid,joined_on) where joined_on is not null;
create unique index recruiter_interview_no_duplicate on crm.recruitment_interviews
  (candidate_id,lower(company),lower(role_title),interview_at);
create unique index recruiter_single_join_per_company on crm.recruitment_interviews
  (candidate_id,lower(company)) where joined_on is not null;

create function crm.recruitment_pipeline(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  target uuid := (input->>'id')::uuid;
  interview_id uuid := (input->>'interview_id')::uuid;
  candidate crm.candidates;
  meeting crm.recruitment_interviews;
  assigned_recruiter text;
  first_day date := (input->>'from')::date;
  last_day date := (input->>'to')::date;
  today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  meeting_time timestamptz;
  joining_day date;
  company_name text := btrim(input->>'company');
  job_title text := btrim(input->>'role_title');
begin
  if caller.role not in ('management','leader','recruiter') or not crm.calling_enabled()
    then raise insufficient_privilege; end if;

  if operation='phase2_interviews' then
    if caller.role <> 'recruiter' then raise insufficient_privilege; end if;
    if first_day>last_day then raise invalid_parameter_value; end if;
    return coalesce((select jsonb_agg(to_jsonb(entry) order by entry.interview_at,entry.id) from (
      select i.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,
        c.name as candidate_name,i.company,i.role_title,i.interview_at
      from crm.recruitment_interviews i join crm.candidates c on c.id=i.candidate_id
      where i.joined_on is null and i.interview_at>=clock_timestamp() and crm.active_lead(c.id)
        and exists(select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null)
        and crm.visible(caller,c)
        and (first_day is null or i.interview_at>=first_day::timestamp at time zone 'Asia/Kolkata')
        and (last_day is null or i.interview_at<(last_day+1)::timestamp at time zone 'Asia/Kolkata')
        and (input->>'cursor_date' is null or (i.interview_at,i.id) >
          ((input->>'cursor_date')::timestamptz,(input->>'cursor_id')::uuid))
      order by i.interview_at,i.id limit 25
    ) entry),'[]'::jsonb);
  end if;

  if operation='phase2_joined_candidates' then
    if caller.role <> 'recruiter' then raise insufficient_privilege; end if;
    return coalesce((select jsonb_agg(to_jsonb(entry) order by entry.sort_day desc,entry.id desc) from (
      select * from (
        select i.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,
          i.company,i.role_title,i.joined_on,i.joined_on as sort_day,true as credited,crm.visible(caller,c) as can_open
        from crm.recruitment_interviews i join crm.candidates c on c.id=i.candidate_id
        where i.recruiter_uid=caller.uid and i.joined_on is not null
        union all
        select s.application_id,c.id,crm.candidate_code(c.candidate_number),c.name,
          null::text,null::text,null::date,date '-infinity',false,true
        from crm.application_status s join crm.candidates c on c.id=s.candidate_id
        where s.status='Joined' and crm.visible(caller,c)
          and exists(select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null)
          and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
      ) entries
      where input->>'cursor_date' is null or (entries.sort_day,entries.id) <
        ((input->>'cursor_date')::date,(input->>'cursor_id')::uuid)
      order by sort_day desc,id desc limit 25
    ) entry),'[]'::jsonb);
  end if;

  if operation='phase2_candidate_interviews' then
    if not exists(select 1 from crm.candidates c where c.id=target and crm.visible(caller,c))
      then raise insufficient_privilege; end if;
    return coalesce((select jsonb_agg(to_jsonb(entry) order by entry.interview_at desc,entry.id desc) from (
      select i.id,i.company,i.role_title,i.interview_at,i.joined_on,m.label as recruiter
      from crm.recruitment_interviews i join crm.members m on m.uid=i.recruiter_uid
      where i.candidate_id=target order by i.interview_at desc,i.id desc limit 25
    ) entry),'[]'::jsonb);
  end if;

  select * into candidate from crm.candidates c where c.id=target and crm.visible(caller,c)
    and crm.active_lead(c.id) for update;
  if not found then raise insufficient_privilege; end if;
  if interview_id is not null then
    select * into meeting from crm.recruitment_interviews i where i.id=interview_id and i.candidate_id=target for update;
    if not found then raise insufficient_privilege; end if;
  end if;
  if operation='phase2_interview_schedule' then
    if candidate.restriction not in ('Available','Follow-up Only') or candidate.ownership='On Hold'
      or meeting.joined_on is not null then raise insufficient_privilege; end if;
    select a.recruiter into assigned_recruiter from crm.assignments a where a.candidate_id=target and a.ended_at is null;
    if assigned_recruiter is null or (caller.role='recruiter' and assigned_recruiter<>caller.uid)
      then raise insufficient_privilege; end if;
    if coalesce(length(company_name),0) not between 1 and 120 or coalesce(length(job_title),0) not between 1 and 120
      or coalesce(input->>'interview_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
      then raise invalid_parameter_value; end if;
    meeting_time := (input->>'interview_at')::timestamp at time zone 'Asia/Kolkata';
    if meeting_time<=clock_timestamp() then raise invalid_parameter_value; end if;
    if interview_id is null then
      insert into crm.recruitment_interviews(candidate_id,recruiter_uid,company,role_title,interview_at)
        values(target,assigned_recruiter,company_name,job_title,meeting_time) on conflict do nothing;
    else
      update crm.recruitment_interviews set company=company_name,role_title=job_title,interview_at=meeting_time
        where id=meeting.id;
    end if;
    if found then insert into crm.audit(actor,action,subject) values(actor_uid,'schedule candidate interview',target); end if;
  elsif operation='phase2_interview_joined' then
    if caller.role not in ('management','leader') or meeting.id is null then raise insufficient_privilege; end if;
    joining_day := (input->>'joined_on')::date;
    if joining_day is null or joining_day>today or joining_day<(meeting.interview_at at time zone 'Asia/Kolkata')::date
      or meeting.interview_at>clock_timestamp() then raise invalid_parameter_value; end if;
    if meeting.joined_on is null then
      update crm.recruitment_interviews set joined_on=joining_day,joined_confirmed_by=caller.uid where id=meeting.id;
      insert into crm.audit(actor,action,subject) values(actor_uid,'confirm candidate joined and credit recruiter',target);
    end if;
  else
    raise invalid_parameter_value;
  end if;
  return '"saved"'::jsonb;
end;
$$;
revoke all on function crm.recruitment_pipeline(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_recruitment_pipeline;
alter function public.careersync_crm_before_recruitment_pipeline(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_recruitment_pipeline(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase2_interviews','phase2_joined_candidates','phase2_candidate_interviews','phase2_interview_schedule','phase2_interview_joined') then
    return crm.recruitment_pipeline(actor_uid,operation,input);
  end if;
  return crm.careersync_crm_before_recruitment_pipeline(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
