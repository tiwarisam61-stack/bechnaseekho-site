-- Interview outcomes and the recruiter's Today panel.
--
-- phase2_interview_outcome: after an interview's time has passed, the assigned recruiter, a Team Leader who can see the
--   candidate, or Management records Selected, Rejected or No-show (optional note, up to 300 characters). It can be
--   corrected later; every save is audited. Joined interviews are left alone.
-- Rescheduling an interview (phase2_interview_schedule with interview_id) clears its outcome, since it is upcoming again.
-- phase2_candidate_interviews rows gain outcome, outcome_note and outcome_by.
-- phase2_all_interviews (Management) shows the outcome, or Awaiting outcome, for past interviews.
-- phase2_recruiter_today: for a recruiter, today's callbacks, today's interviews and past interviews still waiting for an
--   outcome, for candidates currently assigned to them. Read-only.

create table crm.interview_outcomes (
  interview_id uuid primary key references crm.recruitment_interviews(id) on delete cascade,
  outcome text not null check (outcome in ('Selected','Rejected','No-show')),
  note text check (note is null or length(note) between 1 and 300),
  recorded_by text not null references crm.members(uid),
  recorded_at timestamptz not null default now()
);
alter table crm.interview_outcomes enable row level security;
revoke all on crm.interview_outcomes from public,anon,authenticated,service_role;

create function crm.interview_outcome_record(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  meeting crm.recruitment_interviews;
  candidate crm.candidates;
  chosen text := input->>'outcome';
  remark text := nullif(btrim(coalesce(input->>'note','')),'');
begin
  if caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  select * into meeting from crm.recruitment_interviews i where i.id=(input->>'interview_id')::uuid for update;
  if not found then raise insufficient_privilege; end if;
  select * into candidate from crm.candidates c where c.id=meeting.candidate_id and crm.visible(caller,c) and crm.active_lead(c.id);
  if not found then raise insufficient_privilege; end if;
  if caller.role='recruiter' and not exists(select 1 from crm.assignments a
      where a.candidate_id=candidate.id and a.recruiter=caller.uid and a.ended_at is null)
    then raise insufficient_privilege; end if;
  if chosen is null or chosen not in ('Selected','Rejected','No-show') or length(coalesce(remark,'')) > 300
    or meeting.interview_at>clock_timestamp() or meeting.joined_on is not null
    then raise invalid_parameter_value; end if;
  insert into crm.interview_outcomes(interview_id,outcome,note,recorded_by)
    values(meeting.id,chosen,remark,caller.uid)
    on conflict (interview_id) do update set outcome=excluded.outcome,note=excluded.note,
      recorded_by=excluded.recorded_by,recorded_at=now();
  insert into crm.audit(actor,action,subject) values(caller.uid,'record interview outcome: '||chosen,candidate.id);
  return '"saved"'::jsonb;
end;
$$;
revoke all on function crm.interview_outcome_record(crm.members,jsonb) from public,anon,authenticated,service_role;

create function crm.recruiter_today(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  with bounds as (
    select ((clock_timestamp() at time zone 'Asia/Kolkata')::date) as day
  ), span as (
    select day, day::timestamp at time zone 'Asia/Kolkata' as day_start,
      (day+1)::timestamp at time zone 'Asia/Kolkata' as day_end from bounds
  ), mine as (
    select c.* from crm.candidates c
    where exists(select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null)
      and crm.active_lead(c.id) and crm.visible(caller,c)
  )
  select jsonb_build_object(
    'day',(select day from span),
    'callbacks',coalesce((select jsonb_agg(entry order by entry->>'scheduled_at') from (
      select jsonb_build_object('candidate_id',m.id,'candidate_code',crm.candidate_code(m.candidate_number),
        'candidate_name',m.name,'scheduled_at',b.scheduled_at) as entry
      from crm.candidate_callbacks b join mine m on m.id=b.candidate_id, span
      where b.replaced_at is null and b.scheduled_at>=span.day_start and b.scheduled_at<span.day_end
      order by b.scheduled_at limit 50) x),'[]'::jsonb),
    'interviews',coalesce((select jsonb_agg(entry order by entry->>'interview_at') from (
      select jsonb_build_object('id',i.id,'candidate_id',m.id,'candidate_code',crm.candidate_code(m.candidate_number),
        'candidate_name',m.name,'company',i.company,'role_title',i.role_title,'interview_at',i.interview_at) as entry
      from crm.recruitment_interviews i join mine m on m.id=i.candidate_id, span
      where i.joined_on is null and i.interview_at>=span.day_start and i.interview_at<span.day_end
      order by i.interview_at limit 50) x),'[]'::jsonb),
    'outcomes_due',coalesce((select jsonb_agg(entry order by entry->>'interview_at') from (
      select jsonb_build_object('id',i.id,'candidate_id',m.id,'candidate_code',crm.candidate_code(m.candidate_number),
        'candidate_name',m.name,'company',i.company,'role_title',i.role_title,'interview_at',i.interview_at) as entry
      from crm.recruitment_interviews i join mine m on m.id=i.candidate_id
      where i.joined_on is null and i.interview_at<=clock_timestamp()
        and not exists(select 1 from crm.interview_outcomes o where o.interview_id=i.id)
      order by i.interview_at limit 50) x),'[]'::jsonb)
  );
$$;
revoke all on function crm.recruiter_today(crm.members) from public,anon,authenticated,service_role;

create or replace function crm.management_all_interviews(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  past boolean := coalesce(input->>'scope','upcoming')='past';
  first_day date := nullif(input->>'from','')::date;
  last_day date := nullif(input->>'to','')::date;
  recruiter text := nullif(input->>'recruiter_uid','');
  cursor_at timestamptz := (input->>'cursor_date')::timestamptz;
  cursor_id uuid := (input->>'cursor_id')::uuid;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if coalesce(input->>'scope','upcoming') not in ('upcoming','past') or first_day>last_day
    then raise invalid_parameter_value; end if;
  return coalesce((select jsonb_agg(to_jsonb(entry) order by
      case when past then null else entry.interview_at end, case when past then null else entry.id end,
      case when past then entry.interview_at end desc, case when past then entry.id end desc) from (
    select i.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,
      c.name as candidate_name,i.company,i.role_title,i.interview_at,
      m.label as recruiter,m.uid as recruiter_uid,
      case when i.joined_on is not null then 'Joined' when i.interview_at>=clock_timestamp() then 'Upcoming'
        else coalesce(o.outcome,'Awaiting outcome') end as interview_status,
      o.note as outcome_note
    from crm.recruitment_interviews i
      join crm.candidates c on c.id=i.candidate_id
      join crm.members m on m.uid=i.recruiter_uid
      left join crm.interview_outcomes o on o.interview_id=i.id
    where (case when past then i.interview_at<clock_timestamp() else i.interview_at>=clock_timestamp() and i.joined_on is null end)
      and (recruiter is null or i.recruiter_uid=recruiter)
      and (first_day is null or i.interview_at>=first_day::timestamp at time zone 'Asia/Kolkata')
      and (last_day is null or i.interview_at<(last_day+1)::timestamp at time zone 'Asia/Kolkata')
      and (cursor_at is null or (case when past then (i.interview_at,i.id)<(cursor_at,cursor_id)
                                       else (i.interview_at,i.id)>(cursor_at,cursor_id) end))
    order by case when past then null else i.interview_at end, case when past then null else i.id end,
      case when past then i.interview_at end desc, case when past then i.id end desc
    limit 25
  ) entry),'[]'::jsonb);
end;
$$;
revoke all on function crm.management_all_interviews(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_interview_outcomes;
alter function public.careersync_crm_before_interview_outcomes(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_interview_outcomes(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation not in ('phase2_interview_outcome','phase2_recruiter_today','phase2_candidate_interviews','phase2_interview_schedule') then
    return crm.careersync_crm_before_interview_outcomes(actor_uid,operation,input);
  end if;
  if operation in ('phase2_candidate_interviews','phase2_interview_schedule') then
    result := crm.careersync_crm_before_interview_outcomes(actor_uid,operation,input);
    if operation='phase2_interview_schedule' then
      if nullif(input->>'interview_id','') is not null then
        delete from crm.interview_outcomes o using crm.recruitment_interviews i
          where o.interview_id=i.id and i.id=(input->>'interview_id')::uuid and i.interview_at>clock_timestamp();
      end if;
      return result;
    end if;
    return coalesce((select jsonb_agg(item || jsonb_build_object('outcome',o.outcome,'outcome_note',o.note,'outcome_by',m.label)
        order by ordinality)
      from jsonb_array_elements(result) with ordinality as rows(item,ordinality)
      left join crm.interview_outcomes o on o.interview_id=(item->>'id')::uuid
      left join crm.members m on m.uid=o.recorded_by),'[]'::jsonb);
  end if;
  select * into caller from crm.members m where m.uid=actor_uid and m.active;
  if not found or not crm.calling_enabled() then raise insufficient_privilege; end if;
  if operation='phase2_interview_outcome' then
    return crm.interview_outcome_record(caller,coalesce(input,'{}'::jsonb));
  end if;
  if caller.role <> 'recruiter' then raise insufficient_privilege; end if;
  return crm.recruiter_today(caller);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
