-- 1. Selected, not joined yet: the expected joining date and salary offered for a Selected interview, with reminder
--    calls 3 days before, the day before and on the joining day (phase2_selected, phase2_joining_plan). Management
--    and Team Leaders see the same list for their scope, with the candidates at risk marked.
-- 2. No-show recovery: every no-show is kept in a history, because rebooking an interview clears its outcome. The
--    count is returned with a candidate's interviews and with the missed interviews on Pending work.
-- Joining itself is still confirmed only by Management or a Team Leader (phase2_interview_joined).

create table crm.joining_plans (
  -- Goes away with the outcome: rebooking the interview, or correcting Selected, starts again.
  interview_id uuid primary key references crm.interview_outcomes(interview_id) on delete cascade,
  expected_on date,
  salary text check (length(btrim(salary)) between 1 and 80),
  status text not null default 'Expected' check (status in ('Expected','Backed out')),
  reason text check (reason in ('Got another job','Salary too low','Too far','Family or personal','Not answering','Company delayed or cancelled','Other')),
  note text check (length(note) between 1 and 300),
  date_changes integer not null default 0,
  checked_on date not null,
  updated_by text not null references crm.members(uid),
  updated_at timestamptz not null default clock_timestamp(),
  check ((status='Backed out') = (reason is not null)),
  check (status='Backed out' or expected_on is not null)
);
create table crm.no_shows (
  interview_id uuid not null references crm.recruitment_interviews(id) on delete cascade,
  interview_at timestamptz not null,
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (interview_id,interview_at)
);
create index no_shows_candidate on crm.no_shows(candidate_id);
alter table crm.joining_plans enable row level security;
alter table crm.no_shows enable row level security;
revoke all on crm.joining_plans,crm.no_shows from public,anon,authenticated,service_role;

insert into crm.no_shows(interview_id,interview_at,candidate_id,recorded_at)
  select i.id,i.interview_at,i.candidate_id,o.recorded_at from crm.interview_outcomes o
    join crm.recruitment_interviews i on i.id=o.interview_id where o.outcome='No-show';

create function crm.interview_outcome_saved() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.outcome='No-show' then
    insert into crm.no_shows(interview_id,interview_at,candidate_id)
      select i.id,i.interview_at,i.candidate_id from crm.recruitment_interviews i where i.id=new.interview_id
      on conflict do nothing;
  else
    -- A corrected mistake is not a no-show; earlier ones for this interview have another time and stay.
    delete from crm.no_shows n using crm.recruitment_interviews i
      where i.id=new.interview_id and n.interview_id=i.id and n.interview_at=i.interview_at;
  end if;
  if new.outcome<>'Selected' then delete from crm.joining_plans p where p.interview_id=new.interview_id; end if;
  return new;
end;
$$;
create trigger interview_outcome_saved after insert or update on crm.interview_outcomes
  for each row execute function crm.interview_outcome_saved();

create function crm.no_show_count(target uuid) returns integer
language sql stable set search_path='' as $$ select count(*)::integer from crm.no_shows n where n.candidate_id=target $$;

-- The next reminder call: the first of 3 days before, the day before and the joining day since the last contact.
create function crm.joining_call_due(plan crm.joining_plans) returns date
language sql immutable set search_path='' as $$
  select min(d) from unnest(array[plan.expected_on-3,plan.expected_on-1,plan.expected_on]) d
    where plan.status='Expected' and d>plan.checked_on;
$$;

create function crm.selected_rows(caller crm.members) returns table(
  interview_id uuid,candidate_id uuid,candidate_name text,candidate_code text,recruiter_uid text,recruiter text,company text,role_title text,
  selected_at timestamptz,expected_on date,salary text,reason text,note text,date_changes integer,updated_at timestamptz,
  call_due date,stage text,risks text[])
language sql stable set search_path='' as $$
  with listed as (
    select i.id,i.candidate_id,c.name,crm.candidate_code(c.candidate_number) as code,m.uid,m.label,i.company,i.role_title,o.recorded_at,
      p.expected_on,p.salary,p.reason,p.note,p.date_changes,p.updated_at,crm.joining_call_due(p) as call_due,p.status,
      (now() at time zone 'Asia/Kolkata')::date as today
    from crm.interview_outcomes o
    join crm.recruitment_interviews i on i.id=o.interview_id and i.joined_on is null
    join crm.candidates c on c.id=i.candidate_id
    left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
    join crm.members m on m.uid=coalesce(a.recruiter,i.recruiter_uid)
    left join crm.joining_plans p on p.interview_id=i.id
    where o.outcome='Selected' and crm.in_scope(caller,m.uid) and (caller.role<>'recruiter' or a.recruiter=caller.uid)
      and crm.visible(caller,c) and crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only')
      and not exists(select 1 from crm.placements() j where j.candidate_id=c.id
        and j.joined_on>=(i.interview_at at time zone 'Asia/Kolkata')::date)
  ), staged as (
    select l.*,case when l.status='Backed out' then 'backed_out' when l.expected_on is null then 'no_date'
      when l.call_due is null then 'waiting' when l.call_due<=l.today then 'due' else 'upcoming' end as stage from listed l
  )
  select s.id,s.candidate_id,s.name,s.code,s.uid,s.label,s.company,s.role_title,s.recorded_at,s.expected_on,s.salary,s.reason,s.note,
    s.date_changes,s.updated_at,s.call_due,s.stage,
    case when s.stage='backed_out' then '{}'::text[] else array_remove(array[
      case when s.stage='no_date' and s.recorded_at<now()-interval '2 days' then 'No joining date yet' end,
      case when s.stage='due' and s.call_due<s.today then 'Reminder call missed' end,
      case when s.date_changes>=2 then 'Date changed '||s.date_changes||' times' end,
      case when s.stage='waiting' and s.expected_on<s.today-3 then 'Joining not confirmed' end],null) end
  from staged s where s.stage<>'backed_out' or s.updated_at>now()-interval '60 days';
$$;

create function crm.selected_list(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  return jsonb_build_object('today',(now() at time zone 'Asia/Kolkata')::date,'rows',coalesce((select jsonb_agg(to_jsonb(r)
    order by cardinality(r.risks)=0,coalesce(r.call_due,r.expected_on),r.selected_at) from crm.selected_rows(caller) r),'[]'::jsonb));
end;
$$;

create function crm.joining_plan_save(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  meeting crm.recruitment_interviews;
  plan crm.joining_plans;
  action text := input->>'action';
  today date := (now() at time zone 'Asia/Kolkata')::date;
  day date;
  offered text := nullif(btrim(coalesce(input->>'salary','')),'');
  remark text := nullif(btrim(coalesce(input->>'note','')),'');
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  begin select i.* into meeting from crm.recruitment_interviews i join crm.interview_outcomes o on o.interview_id=i.id
      where i.id=(input->>'interview_id')::uuid and o.outcome='Selected' and i.joined_on is null for update of i;
  exception when invalid_text_representation then raise invalid_parameter_value; end;
  if not found then raise insufficient_privilege; end if;
  if not exists(select 1 from crm.selected_rows(caller) r where r.interview_id=meeting.id)
    -- An older backed-out candidate has left the list, but may still change their mind.
    and not exists(select 1 from crm.joining_plans p join crm.candidates c on c.id=meeting.candidate_id where p.interview_id=meeting.id
      and p.status='Backed out' and crm.visible(caller,c) and crm.active_lead(c.id) and (caller.role<>'recruiter' or exists(
        select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null)))
    then raise insufficient_privilege; end if;
  if length(offered)>80 or length(remark)>300 then raise invalid_parameter_value; end if;
  select * into plan from crm.joining_plans p where p.interview_id=meeting.id;

  if action='date' then
    if coalesce(input->>'expected_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise invalid_parameter_value; end if;
    begin day := (input->>'expected_on')::date;
    exception when datetime_field_overflow or invalid_datetime_format then raise invalid_parameter_value; end;
    if day<today or day>today+180 then raise invalid_parameter_value; end if;
    insert into crm.joining_plans(interview_id,expected_on,salary,note,checked_on,updated_by)
      values(meeting.id,day,offered,remark,least(today,day-1),caller.uid)
      on conflict (interview_id) do update set expected_on=excluded.expected_on,salary=excluded.salary,note=excluded.note,
        status='Expected',reason=null,checked_on=excluded.checked_on,updated_by=excluded.updated_by,updated_at=clock_timestamp(),
        date_changes=crm.joining_plans.date_changes+(crm.joining_plans.expected_on is distinct from excluded.expected_on
          and crm.joining_plans.expected_on is not null)::integer;
  elsif action='confirmed' then
    if plan.interview_id is null or plan.status<>'Expected' then raise invalid_parameter_value; end if;
    update crm.joining_plans set checked_on=today,note=coalesce(remark,note),updated_by=caller.uid,updated_at=clock_timestamp()
      where interview_id=meeting.id;
  elsif action='backed_out' then
    if coalesce(input->>'reason','') not in ('Got another job','Salary too low','Too far','Family or personal','Not answering',
      'Company delayed or cancelled','Other') then raise invalid_parameter_value; end if;
    insert into crm.joining_plans(interview_id,status,reason,note,checked_on,updated_by)
      values(meeting.id,'Backed out',input->>'reason',remark,today,caller.uid)
      on conflict (interview_id) do update set status='Backed out',reason=excluded.reason,note=excluded.note,
        checked_on=excluded.checked_on,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  else
    raise invalid_parameter_value;
  end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,'joining plan: '||action,meeting.candidate_id);
  return '"saved"';
end;
$$;

-- For the recruiter's Today panel.
create function crm.after_interview_today(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'joinings_due',coalesce((select jsonb_agg(jsonb_build_object('id',r.interview_id,'candidate_id',r.candidate_id,'candidate_code',r.candidate_code,
        'candidate_name',r.candidate_name,'company',r.company,'role_title',r.role_title,'expected_on',r.expected_on) order by r.call_due nulls last,r.selected_at)
      from (select * from crm.selected_rows(caller) s where s.stage in ('due','no_date') order by s.call_due nulls last,s.selected_at limit 50) r),'[]'::jsonb),
    'no_shows_due',coalesce((select jsonb_agg(to_jsonb(n) order by n.interview_at desc) from (
      select i.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,i.company,i.role_title,
        i.interview_at,crm.no_show_count(c.id) as no_shows
      from crm.assignments a join crm.candidates c on c.id=a.candidate_id
      join lateral (select v.* from crm.recruitment_interviews v where v.candidate_id=c.id order by v.interview_at desc limit 1) i on true
      join crm.interview_outcomes o on o.interview_id=i.id and o.outcome='No-show'
      where a.recruiter=caller.uid and a.ended_at is null and crm.visible(caller,c) and crm.active_lead(c.id)
        and c.restriction in ('Available','Follow-up Only') and c.ownership<>'On Hold'
        and c.contact_status not in ('Not Interested','Not Looking for Job','Wrong Number','Do Not Call')
        and o.recorded_at>now()-interval '7 days'
        and not exists(select 1 from crm.call_interactions k where k.candidate_id=c.id and k.recruiter_uid=caller.uid and k.created_at>o.recorded_at)
      order by i.interview_at desc limit 50) n),'[]'::jsonb));
$$;

revoke all on function crm.interview_outcome_saved(),crm.no_show_count(uuid),crm.joining_call_due(crm.joining_plans),crm.selected_rows(crm.members),
  crm.selected_list(crm.members),crm.joining_plan_save(crm.members,jsonb),crm.after_interview_today(crm.members)
  from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_joining_plans;
alter function public.careersync_crm_before_joining_plans(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_joining_plans(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
begin
  if operation='phase2_selected' then
    return crm.selected_list(crm.pilot_member(actor_uid));
  elsif operation='phase2_joining_plan' then
    return crm.joining_plan_save(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  result := crm.careersync_crm_before_joining_plans(actor_uid,operation,input);
  -- Reached only when the caller was allowed to see the rows below.
  if operation='phase2_recruiter_today' and jsonb_typeof(result)='object' then
    return result||crm.after_interview_today(crm.pilot_member(actor_uid));
  elsif operation='phase2_candidate_interviews' and jsonb_typeof(result)='array' then
    return coalesce((select jsonb_agg(x.item||jsonb_build_object('no_shows',crm.no_show_count((input->>'id')::uuid),
        'joining',case when p.interview_id is not null then jsonb_build_object('expected_on',p.expected_on,'salary',p.salary,'status',p.status,
          'reason',p.reason,'note',p.note,'date_changes',p.date_changes,'call_due',crm.joining_call_due(p)) end) order by x.position)
      from jsonb_array_elements(result) with ordinality x(item,position)
      left join crm.joining_plans p on p.interview_id=(x.item->>'id')::uuid),'[]'::jsonb);
  elsif operation='phase2_pending_work' and jsonb_typeof(result#>'{missed,rows}')='array' then
    return jsonb_set(result,'{missed,rows}',coalesce((select jsonb_agg(x.item||jsonb_build_object('interview_id',i.id,
        'no_shows',crm.no_show_count((x.item->>'candidate_id')::uuid)) order by x.position)
      from jsonb_array_elements(result#>'{missed,rows}') with ordinality x(item,position)
      left join lateral (select v.id from crm.recruitment_interviews v where v.candidate_id=(x.item->>'candidate_id')::uuid
        order by v.interview_at desc limit 1) i on true),'[]'::jsonb));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
