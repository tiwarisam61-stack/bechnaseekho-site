-- Requirements board, joining follow-ups and hiring funnel.
-- Requirements: Management records client openings; an interview can be linked to one when it is
--   booked, and each opening shows interviews, selections, joinings and positions still open.
-- Joining follow-ups: check-ins 7, 30 and 90 days after a candidate joins (still working / left /
--   not reachable). A recruiter sees their own placements, a Team Leader their team's, Management all.
-- Hiring funnel: leads assigned to each recruiter in a date range and how far they got with them.

create table crm.requirements (
  id uuid primary key default gen_random_uuid(),
  company text not null check (length(btrim(company)) between 1 and 120),
  role_title text not null check (length(btrim(role_title)) between 1 and 120),
  city text check (city is null or length(btrim(city)) between 1 and 80),
  salary text check (salary is null or length(btrim(salary)) between 1 and 80),
  openings integer not null check (openings between 1 and 1000),
  status text not null default 'Open' check (status in ('Open','On hold','Filled','Closed')),
  notes text check (notes is null or length(btrim(notes)) between 1 and 500),
  created_by text not null references crm.members(uid),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table crm.requirements enable row level security;
revoke all on crm.requirements from public,anon,authenticated,service_role;
create unique index requirements_one_open_per_role on crm.requirements(lower(company),lower(role_title),lower(coalesce(city,'')))
  where status in ('Open','On hold');

alter table crm.recruitment_interviews add column requirement_id uuid references crm.requirements(id);
create index recruitment_interviews_requirement on crm.recruitment_interviews(requirement_id) where requirement_id is not null;

create table crm.joining_checks (
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  joined_on date not null,
  checkpoint integer not null check (checkpoint in (7,30,90)),
  result text not null check (result in ('Still working','Left','Not reachable')),
  note text check (note is null or length(btrim(note)) between 1 and 300),
  recorded_by text not null references crm.members(uid),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (candidate_id,joined_on,checkpoint)
);
alter table crm.joining_checks enable row level security;
revoke all on crm.joining_checks from public,anon,authenticated,service_role;

-- Every placement: interviews marked joined, plus Management's joined entries (not removed) for
-- candidates with no joined interview. One row per candidate and joining date.
create function crm.placements() returns table(candidate_id uuid, joined_on date, recruiter_uid text, company text, role_title text)
language sql stable set search_path='' as $$
  select distinct on (p.candidate_id,p.joined_on) p.candidate_id,p.joined_on,p.recruiter_uid,p.company,p.role_title
  from (
    select i.candidate_id,i.joined_on,i.recruiter_uid,i.company,i.role_title,0 as rank
      from crm.recruitment_interviews i where i.joined_on is not null
    union all
    select e.candidate_id,e.joined_on,e.recruiter_uid,e.company,null,1
      from crm.joined_candidate_entries e where e.removed_at is null
        and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=e.candidate_id and i.joined_on is not null)
  ) p
  order by p.candidate_id,p.joined_on,p.rank;
$$;

create function crm.in_scope(caller crm.members, recruiter text) returns boolean
language sql stable set search_path='' as $$
  select case caller.role
    when 'management' then true
    when 'leader' then exists(select 1 from crm.members m where m.uid=recruiter and m.team=caller.team)
    when 'recruiter' then recruiter=caller.uid
    else false end;
$$;

create function crm.requirements_ops(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  saved crm.requirements;
  clean jsonb;
begin
  if operation='phase2_requirements' then
    return coalesce((select jsonb_agg(to_jsonb(r) order by r.status_order,r.created_at desc) from (
      select q.id,q.company,q.role_title,q.city,q.salary,q.openings,q.status,q.notes,q.created_at,
        case q.status when 'Open' then 0 when 'On hold' then 1 when 'Filled' then 2 else 3 end as status_order,
        count(i.id) as interviews,
        count(o.interview_id) filter (where o.outcome='Selected') as selected,
        count(i.id) filter (where i.joined_on is not null) as joined,
        greatest(q.openings-count(i.id) filter (where i.joined_on is not null),0) as remaining
      from crm.requirements q
      left join crm.recruitment_interviews i on i.requirement_id=q.id and crm.in_scope(caller,i.recruiter_uid)
      left join crm.interview_outcomes o on o.interview_id=i.id
      where caller.role<>'recruiter' or q.status='Open' or input->>'all'='true'
      group by q.id) r),'[]'::jsonb);
  end if;

  if operation='phase2_requirement_candidates' then
    if caller.role not in ('management','leader') then raise insufficient_privilege; end if;
    begin target := (input->>'id')::uuid;
    exception when invalid_text_representation then raise invalid_parameter_value; end;
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.interview_at desc) from (
      select i.id,i.candidate_id,c.name as candidate_name,crm.candidate_code(c.candidate_number) as candidate_code,
        m.label as recruiter,i.interview_at,o.outcome,i.joined_on
      from crm.recruitment_interviews i
      join crm.candidates c on c.id=i.candidate_id
      join crm.members m on m.uid=i.recruiter_uid
      left join crm.interview_outcomes o on o.interview_id=i.id
      where i.requirement_id=target and crm.in_scope(caller,i.recruiter_uid)
      order by i.interview_at desc limit 300) x),'[]'::jsonb);
  end if;

  -- phase2_requirement_save
  if caller.role<>'management' then raise insufficient_privilege; end if;
  clean := jsonb_build_object(
    'company',nullif(btrim(coalesce(input->>'company','')),''),
    'role_title',nullif(btrim(coalesce(input->>'role_title','')),''),
    'city',nullif(btrim(coalesce(input->>'city','')),''),
    'salary',nullif(btrim(coalesce(input->>'salary','')),''),
    'notes',nullif(btrim(coalesce(input->>'notes','')),''),
    'status',coalesce(nullif(input->>'status',''),'Open'));
  begin
    target := nullif(input->>'id','')::uuid;
    if target is null then
      insert into crm.requirements(company,role_title,city,salary,openings,status,notes,created_by)
        values(clean->>'company',clean->>'role_title',clean->>'city',clean->>'salary',(input->>'openings')::integer,
          clean->>'status',clean->>'notes',caller.uid) returning * into saved;
    else
      update crm.requirements set company=clean->>'company',role_title=clean->>'role_title',city=clean->>'city',
        salary=clean->>'salary',openings=(input->>'openings')::integer,status=clean->>'status',notes=clean->>'notes',
        updated_at=clock_timestamp()
        where id=target returning * into saved;
      if not found then raise invalid_parameter_value; end if;
    end if;
  exception
    when unique_violation then raise exception using errcode='23505', message='This opening is already on the board.';
    when not_null_violation or check_violation or invalid_text_representation or numeric_value_out_of_range
      then raise invalid_parameter_value;
  end;
  insert into crm.audit(actor,action,subject) values(caller.uid,
    case when target is null then 'add client requirement' else 'update client requirement' end,null);
  return jsonb_build_object('id',saved.id);
end;
$$;

create function crm.joining_followups(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  target uuid;
  joined date;
  mark integer;
  outcome text := input->>'result';
  remark text := nullif(btrim(coalesce(input->>'note','')),'');
  place record;
begin
  if operation='phase2_joining_followups' then
    return (
      with scoped as materialized (
        select p.*,c.name as candidate_name,crm.candidate_code(c.candidate_number) as candidate_code,
          m.label as recruiter_label,
          (select k.checkpoint from crm.joining_checks k where k.candidate_id=p.candidate_id and k.joined_on=p.joined_on
            and k.result='Left' order by k.checkpoint limit 1) as left_at,
          (select jsonb_agg(jsonb_build_object('checkpoint',k.checkpoint,'result',k.result,'note',k.note,
              'recorded_at',k.recorded_at,'by',rm.label) order by k.checkpoint)
            from crm.joining_checks k left join crm.members rm on rm.uid=k.recorded_by
            where k.candidate_id=p.candidate_id and k.joined_on=p.joined_on) as checks
        from crm.placements() p
        join crm.candidates c on c.id=p.candidate_id
        left join crm.members m on m.uid=p.recruiter_uid
        where p.recruiter_uid is not null and crm.in_scope(caller,p.recruiter_uid) and p.joined_on>=today-400
      ), next_step as (
        select s.*,(select x.mark from unnest(array[7,30,90]) as x(mark)
            where not exists(select 1 from crm.joining_checks k where k.candidate_id=s.candidate_id
              and k.joined_on=s.joined_on and k.checkpoint=x.mark and k.result='Still working')
            order by x.mark limit 1) as next_checkpoint
        from scoped s
      ), listed as (
        select n.*,case when n.left_at is not null or n.next_checkpoint is null then null
          else n.joined_on+n.next_checkpoint end as due_on
        from next_step n
      )
      select jsonb_build_object(
        'today',today,
        'counts',jsonb_build_object(
          'overdue',(select count(*) from listed where due_on<today),
          'due_today',(select count(*) from listed where due_on=today),
          'upcoming',(select count(*) from listed where due_on>today and due_on<=today+7),
          'left',(select count(*) from listed where left_at is not null),
          'placements',(select count(*) from listed)),
        'rows',coalesce((select jsonb_agg(jsonb_build_object(
            'candidate_id',l.candidate_id,'candidate_name',l.candidate_name,'candidate_code',l.candidate_code,
            'recruiter',l.recruiter_label,'company',l.company,'role_title',l.role_title,'joined_on',l.joined_on,
            'days',today-l.joined_on,'next_checkpoint',case when l.left_at is null then l.next_checkpoint end,
            'due_on',l.due_on,'left_at',l.left_at,'checks',coalesce(l.checks,'[]'::jsonb))
            order by l.due_on nulls last,l.joined_on desc)
          from listed l),'[]'::jsonb))
    );
  end if;

  -- phase2_joining_check
  begin
    target := (input->>'candidate_id')::uuid;
    joined := (input->>'joined_on')::date;
    mark := (input->>'checkpoint')::integer;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    then raise invalid_parameter_value;
  end;
  if mark not in (7,30,90) or outcome is null or outcome not in ('Still working','Left','Not reachable')
    or length(coalesce(remark,'')) > 300 then raise invalid_parameter_value; end if;
  select * into place from crm.placements() p where p.candidate_id=target and p.joined_on=joined;
  if not found or place.recruiter_uid is null or not crm.in_scope(caller,place.recruiter_uid)
    then raise insufficient_privilege; end if;
  if joined+mark>today then raise invalid_parameter_value; end if;
  if exists(select 1 from crm.joining_checks k where k.candidate_id=target and k.joined_on=joined
      and k.result='Left' and k.checkpoint<>mark) then raise invalid_parameter_value; end if;
  insert into crm.joining_checks(candidate_id,joined_on,checkpoint,result,note,recorded_by)
    values(target,joined,mark,outcome,remark,caller.uid)
    on conflict(candidate_id,joined_on,checkpoint) do update set result=excluded.result,note=excluded.note,
      recorded_by=excluded.recorded_by,recorded_at=clock_timestamp();
  insert into crm.audit(actor,action,subject) values(caller.uid,'joining follow-up: day '||mark||' '||lower(outcome),target);
  return '"saved"'::jsonb;
end;
$$;

create function crm.hiring_funnel(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  from_day date;
  to_day date;
  from_at timestamptz;
  to_at timestamptz;
begin
  begin
    from_day := coalesce(nullif(input->>'from','')::date,today-29);
    to_day := coalesce(nullif(input->>'to','')::date,today);
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value;
  end;
  if to_day<from_day or to_day>today or to_day-from_day>365 then raise invalid_parameter_value; end if;
  from_at := from_day::timestamp at time zone 'Asia/Kolkata';
  to_at := (to_day+1)::timestamp at time zone 'Asia/Kolkata';
  return (
    with roster as materialized (
      select m.uid,m.label,m.team from crm.members m
      where m.role='recruiter' and m.active and crm.in_scope(caller,m.uid)
    ), cohort as materialized (
      select distinct a.recruiter,a.candidate_id from roster r join crm.assignments a on a.recruiter=r.uid
      where a.started_at>=from_at and a.started_at<to_at
    ), progress as (
      select h.recruiter,
        exists(select 1 from crm.call_interactions i where i.candidate_id=h.candidate_id and i.recruiter_uid=h.recruiter)
          or exists(select 1 from crm.dialer_commands d where d.candidate_id=h.candidate_id and d.recruiter=h.recruiter
            and d.sim_dialed_at is not null) as contacted,
        exists(select 1 from crm.call_interactions i where i.candidate_id=h.candidate_id and i.recruiter_uid=h.recruiter
          and i.outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested')) as connected,
        exists(select 1 from crm.call_interactions i where i.candidate_id=h.candidate_id and i.recruiter_uid=h.recruiter
          and i.outcome='Interested') as interested,
        exists(select 1 from crm.recruitment_interviews v where v.candidate_id=h.candidate_id and v.recruiter_uid=h.recruiter) as interview,
        exists(select 1 from crm.recruitment_interviews v join crm.interview_outcomes o on o.interview_id=v.id
          where v.candidate_id=h.candidate_id and v.recruiter_uid=h.recruiter and o.outcome='Selected') as selected,
        exists(select 1 from crm.placements() p where p.candidate_id=h.candidate_id and p.recruiter_uid=h.recruiter) as joined
      from cohort h
    ), per_recruiter as (
      select r.uid,r.label,r.team,
        count(p.recruiter) as leads,
        count(*) filter (where p.contacted) as contacted,
        count(*) filter (where p.connected) as connected,
        count(*) filter (where p.interested) as interested,
        count(*) filter (where p.interview) as interviews,
        count(*) filter (where p.selected) as selected,
        count(*) filter (where p.joined) as joined
      from roster r left join progress p on p.recruiter=r.uid
      group by r.uid,r.label,r.team
    )
    select jsonb_build_object('from',from_day,'to',to_day,
      'totals',(select jsonb_build_object('leads',coalesce(sum(leads),0),'contacted',coalesce(sum(contacted),0),
        'connected',coalesce(sum(connected),0),'interested',coalesce(sum(interested),0),'interviews',coalesce(sum(interviews),0),
        'selected',coalesce(sum(selected),0),'joined',coalesce(sum(joined),0)) from per_recruiter),
      'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.leads desc,x.label) from per_recruiter x),'[]'::jsonb))
  );
end;
$$;

revoke all on function crm.placements() from public,anon,authenticated,service_role;
revoke all on function crm.in_scope(crm.members,text) from public,anon,authenticated,service_role;
revoke all on function crm.requirements_ops(crm.members,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function crm.joining_followups(crm.members,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function crm.hiring_funnel(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_requirements;
alter function public.careersync_crm_before_requirements(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_requirements(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  opening crm.requirements;
  result jsonb;
begin
  if operation in ('phase2_requirements','phase2_requirement_candidates','phase2_requirement_save',
      'phase2_joining_followups','phase2_joining_check','phase2_hiring_funnel') then
    caller := crm.pilot_member(actor_uid);
    if caller.role is null or caller.role not in ('management','leader','recruiter') or not coalesce(crm.calling_enabled(),false)
      then raise insufficient_privilege; end if;
    if operation like 'phase2_requirement%' then return crm.requirements_ops(caller,operation,coalesce(input,'{}'::jsonb)); end if;
    if operation like 'phase2_joining_%' then return crm.joining_followups(caller,operation,coalesce(input,'{}'::jsonb)); end if;
    if caller.role='recruiter' then raise insufficient_privilege; end if;
    return crm.hiring_funnel(caller,coalesce(input,'{}'::jsonb));
  end if;

  -- Booking an interview for an opening: the company and role come from the opening, and the
  -- interview is linked to it once the existing booking checks have passed.
  if operation='phase2_interview_schedule' and nullif(input->>'requirement_id','') is not null then
    begin
      select * into opening from crm.requirements q where q.id=(input->>'requirement_id')::uuid and q.status='Open';
    exception when invalid_text_representation then raise invalid_parameter_value;
    end;
    if opening.id is null then raise invalid_parameter_value; end if;
    input := input || jsonb_build_object('company',opening.company,'role_title',opening.role_title);
    result := crm.careersync_crm_before_requirements(actor_uid,operation,input);
    update crm.recruitment_interviews i set requirement_id=opening.id
      where i.candidate_id=(input->>'id')::uuid and i.joined_on is null
        and case when nullif(input->>'interview_id','') is not null then i.id=(input->>'interview_id')::uuid
          else lower(i.company)=lower(opening.company) and lower(i.role_title)=lower(opening.role_title)
            and i.interview_at=(input->>'interview_at')::timestamp at time zone 'Asia/Kolkata' end;
    return result;
  end if;
  return crm.careersync_crm_before_requirements(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
