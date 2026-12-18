-- Isolated staging only. Existing candidates, assignments, callbacks, and Firebase membership remain authoritative.
create table crm.calling_control (
  singleton boolean primary key check(singleton),
  enabled boolean not null default false
);
insert into crm.calling_control(singleton) values(true);
create table crm.call_claims (
  candidate_id uuid primary key references crm.candidates(id),
  id uuid not null unique default gen_random_uuid(),
  actor_uid text not null references crm.members(uid),
  expires_at timestamptz not null
);
create table crm.call_interactions (
  id uuid primary key,
  candidate_id uuid not null references crm.candidates(id),
  recruiter_uid text not null references crm.members(uid),
  leader_uid text references crm.members(uid),
  team text not null,
  outcome text not null check(outcome in ('Answered','Not Answered','Busy','Callback Requested','Interested','Not Interested','Not Looking for Job','Wrong Number','Do Not Call')),
  notes text,
  created_at timestamptz not null default clock_timestamp()
);
create index crm_calls_candidate_history on crm.call_interactions(candidate_id,created_at desc,id desc);
create index crm_calls_report_date on crm.call_interactions(created_at,leader_uid,recruiter_uid);
create table crm.resume_collection (
  candidate_id uuid primary key references crm.candidates(id),
  requester_uid text not null references crm.members(uid),
  leader_uid text references crm.members(uid),
  team text not null,
  requested_at timestamptz not null default clock_timestamp(),
  next_action text not null check(length(next_action) between 1 and 500)
);
alter table crm.calling_control enable row level security;
alter table crm.call_claims enable row level security;
alter table crm.call_interactions enable row level security;
alter table crm.resume_collection enable row level security;
revoke all on crm.calling_control,crm.call_claims,crm.call_interactions,crm.resume_collection
  from public,anon,authenticated,service_role;

alter table crm.candidates drop constraint candidates_contact_status_check;
alter table crm.candidates add check (contact_status in
  ('Status Unknown','Not Called','Answered','Not Answered','Busy','Callback Requested','Interested',
   'Not Interested','Not Looking for Job','Wrong Number','Do Not Call'));

create function crm.calling_enabled() returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from crm.calling_control where singleton and enabled);
$$;

create function crm.callable_lead(c crm.candidates) returns boolean language sql stable set search_path='' as $$
  select crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only')
    and c.ownership <> 'On Hold'
    and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone')
    and not exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
    and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))
    and not exists(select 1 from crm.conflicts f where f.resolution is null and c.id=any(f.candidate_ids))
    and not exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at>now())
    and not exists(select 1 from crm.call_interactions e where e.candidate_id=c.id and e.created_at>now()-interval '30 minutes')
    and (
      (c.restriction='Available' and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy'))
      or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at<=now())
    );
$$;

create function crm.guard_claimed_assignment() returns trigger language plpgsql set search_path='' as $$
begin
  if old.ended_at is null and new.ended_at is not null and crm.calling_enabled()
     and exists(select 1 from crm.call_claims q where q.candidate_id=old.candidate_id and q.expires_at>now())
  then raise insufficient_privilege using message='A recruiter has an active call claim.'; end if;
  return new;
end;
$$;
create trigger protect_calling_claim before update of ended_at on crm.assignments
  for each row execute function crm.guard_claimed_assignment();

create function crm.phase2_queue(caller crm.members, input jsonb) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',c.id,'due_callback',b.scheduled_at)
  from crm.assignments a join crm.candidates c on c.id=a.candidate_id
  left join crm.candidate_callbacks b on b.candidate_id=c.id and b.replaced_at is null
  where caller.role='recruiter' and a.recruiter=caller.uid and a.ended_at is null and crm.callable_lead(c)
    and not exists(select 1 from crm.call_claims x where x.candidate_id=c.id and x.actor_uid<>caller.uid and x.expires_at>now())
    and not exists(select 1 from crm.recruiter_queue_actions q where q.actor_uid=caller.uid and q.candidate_id=c.id
      and ((q.action='skip' and q.created_at>=date_trunc('day',now(),'Asia/Kolkata'))
        or (q.action='next' and q.queue_id=(input->>'queue_id')::uuid)))
  order by case when b.scheduled_at<=now() then 0 when c.contact_status in ('Not Called','Status Unknown') then 1 else 2 end,
    b.scheduled_at nulls last,a.started_at,c.id
  limit 1;
$$;

create function crm.phase2_profile(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  claim_id uuid;
  c crm.candidates;
  claim crm.call_claims;
  followup crm.candidate_callbacks;
  prior crm.call_interactions;
  outcome text := input->>'outcome';
  notes text := nullif(btrim(input->>'notes',E' \t\r\n'),'');
  step text := nullif(btrim(input->>'next_action',E' \t\r\n'),'');
  supervisor text;
  result jsonb;
begin
  if caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  if operation not in ('phase2_history','phase2_resume_status','phase2_call_status') then
    perform 1 from crm.candidates where id=target for update;
  end if;
  select * into c from crm.candidates c1 where c1.id=target and crm.visible(caller,c1);
  if not found then raise insufficient_privilege; end if;
  select h.leader_uid into supervisor from crm.team_handoffs h where h.candidate_id=target and h.ended_at is null;

  if operation='phase2_history' then
    return coalesce((
      select jsonb_agg(to_jsonb(rows) order by rows.created_at desc,rows.id desc) from (
        select e.id,e.outcome,e.notes,e.created_at,m.label as recruiter
        from crm.call_interactions e join crm.members m on m.uid=e.recruiter_uid
        where e.candidate_id=target and (input->>'before' is null or
          (e.created_at,e.id) < ((input->>'before')::timestamptz,(input->>'before_id')::uuid))
        order by e.created_at desc,e.id desc limit 25
      ) rows
    ),'[]'::jsonb);
  end if;
  if operation in ('phase2_resume_status','phase2_resume_request') then
    if operation='phase2_resume_request' then
      if c.restriction not in ('Available','Follow-up Only') or c.ownership='On Hold'
         or coalesce(length(step),0) not between 1 and 500 then raise invalid_parameter_value; end if;
      insert into crm.resume_collection(candidate_id,requester_uid,leader_uid,team,next_action)
        values(target,caller.uid,supervisor,c.team,step)
      on conflict(candidate_id) do update set next_action=excluded.next_action
      where crm.resume_collection.next_action is distinct from excluded.next_action;
      if found then insert into crm.audit(actor,action,subject) values(caller.uid,'update resume collection',target); end if;
    end if;
    return (select jsonb_build_object('status',case when exists(select 1 from crm.resume_references r where r.candidate_id=target)
      then 'Received' when t.candidate_id is not null then 'Requested' else 'Not requested' end,
      'requested_at',t.requested_at,'next_action',t.next_action)
      from (select target as candidate_id) seed left join crm.resume_collection t using(candidate_id));
  end if;

  select * into claim from crm.call_claims q where q.candidate_id=target;
  if operation='phase2_recycle' then
    if caller.role not in ('leader','management')
      or (claim.expires_at>now()) is true
      or c.restriction <> 'Available' or c.ownership='On Hold'
      or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=target and b.replaced_at is null)
      or exists(select 1 from crm.application_status a where a.candidate_id=target and a.status in ('Selected','Joining Pending','Joined'))
      or exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=target)
      or exists(select 1 from crm.conflicts f where f.resolution is null and target=any(f.candidate_ids))
      or exists(select 1 from crm.call_interactions e where e.candidate_id=target and e.created_at>now()-interval '30 minutes')
    then raise insufficient_privilege; end if;
    update crm.assignments set ended_at=now(),ended_reason='Recycled for allocation'
      where candidate_id=target and ended_at is null;
    if not found then raise invalid_parameter_value; end if;
    update crm.candidates set ownership='Unassigned',updated_at=now() where id=target;
    insert into crm.audit(actor,action,subject) values(caller.uid,'recycle lead for allocation',target);
    return '"saved"'::jsonb;
  end if;

  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  if operation='phase2_call_status' then
    return jsonb_build_object('claim_id',case when claim.actor_uid=caller.uid and claim.expires_at>now() then claim.id end,
      'can_start',crm.callable_lead(c) and not (coalesce(claim.expires_at>now(),false) and claim.actor_uid<>caller.uid));
  end if;
  if operation='phase2_call_start' then
    if not crm.callable_lead(c) then raise insufficient_privilege; end if;
    if claim.expires_at>now() and claim.actor_uid<>caller.uid then raise insufficient_privilege; end if;
    if claim.expires_at is null or claim.expires_at<=now() then
      insert into crm.call_claims(candidate_id,actor_uid,expires_at) values(target,caller.uid,now()+interval '10 minutes')
      on conflict(candidate_id) do update set id=gen_random_uuid(),actor_uid=excluded.actor_uid,expires_at=excluded.expires_at
      returning * into claim;
      insert into crm.audit(actor,action,subject) values(caller.uid,'reserve lead for manual call',target);
    end if;
    return jsonb_build_object('claim_id',claim.id,'expires_at',claim.expires_at);
  end if;

  claim_id := (input->>'claim_id')::uuid;
  if operation='phase2_call_release' then
    update crm.call_claims q set expires_at=now() where q.candidate_id=target and q.id=claim_id
      and q.actor_uid=caller.uid and q.expires_at>now();
    if found then insert into crm.audit(actor,action,subject) values(caller.uid,'release manual call claim',target); end if;
    return '"saved"'::jsonb;
  end if;
  select * into prior from crm.call_interactions e where e.id=claim_id and e.recruiter_uid=caller.uid and e.candidate_id=target;
  if found then return jsonb_build_object('id',prior.id,'outcome',prior.outcome); end if;
  if claim_id is null or claim.id is distinct from claim_id or claim.actor_uid is distinct from caller.uid
     or claim.expires_at<=clock_timestamp() or not crm.callable_lead(c)
  then raise insufficient_privilege; end if;
  if outcome is null or outcome not in ('Answered','Not Answered','Busy','Callback Requested','Interested','Not Interested','Not Looking for Job','Wrong Number','Do Not Call')
    or length(notes)>1000 then raise invalid_parameter_value; end if;

  result := public.careersync_crm(caller.uid,'status',jsonb_build_object('id',target,'status',outcome));
  if result is distinct from '"saved"'::jsonb then raise invalid_parameter_value; end if;
  if outcome='Callback Requested' then
    perform crm.manage_candidate_callback(caller,'candidate_callback_set',jsonb_build_object(
      'id',target,'date',input->>'date','time',input->>'time'));
  else
    update crm.candidate_callbacks set replaced_at=now()
      where candidate_id=target and replaced_at is null and (scheduled_at<=now() or outcome='Do Not Call');
  end if;
  if notes is not null then
    perform crm.manage_candidate_comments(caller,'add_candidate_comment',jsonb_build_object(
      'id',target,'body',notes,'request_id',claim_id));
  end if;
  insert into crm.call_interactions(id,candidate_id,recruiter_uid,leader_uid,team,outcome,notes)
    values(claim_id,target,caller.uid,supervisor,c.team,outcome,notes);
  update crm.call_claims q set expires_at=now() where q.candidate_id=target and q.id=claim_id;
  insert into crm.audit(actor,action,subject) values(caller.uid,'record manual call outcome',target);
  return jsonb_build_object('id',claim_id,'outcome',outcome);
end;
$$;

create function crm.phase2_report(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  first_day date := coalesce(nullif(input->>'from','')::date,today);
  last_day date := coalesce(nullif(input->>'to','')::date,today);
  lower_bound timestamptz;
  upper_bound timestamptz;
begin
  if caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  if first_day>last_day or last_day-first_day>30 then raise invalid_parameter_value; end if;
  lower_bound := first_day::timestamp at time zone 'Asia/Kolkata';
  upper_bound := (last_day+1)::timestamp at time zone 'Asia/Kolkata';
  return (
    with roster as materialized (
      select m.uid,m.label,m.team from crm.members m where m.role='recruiter' and m.active
        and (caller.role='management' or (caller.role='leader' and m.team=caller.team) or m.uid=caller.uid)
        and (nullif(input->>'team','') is null or m.team=input->>'team')
        and (nullif(input->>'recruiter','') is null or m.uid=input->>'recruiter')
    ), calls as materialized (
      select i.* from crm.call_interactions i
      where i.created_at>=lower_bound and i.created_at<upper_bound
        and (caller.role='management' or i.leader_uid=caller.uid or i.recruiter_uid=caller.uid)
        and (nullif(input->>'team','') is null or i.team=input->>'team')
        and (nullif(input->>'recruiter','') is null or i.recruiter_uid=input->>'recruiter')
    ), followups as materialized (
      select c.id,c.name,b.scheduled_at,r.uid as recruiter_uid,r.label as recruiter,r.team
      from crm.candidate_callbacks b join crm.candidates c on c.id=b.candidate_id
      left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
      left join crm.members r on r.uid=a.recruiter
      where b.replaced_at is null and crm.visible(caller,c)
        and c.restriction in ('Available','Follow-up Only') and c.ownership<>'On Hold'
        and (nullif(input->>'team','') is null or c.team=input->>'team')
        and (nullif(input->>'recruiter','') is null or r.uid=input->>'recruiter')
    ), resume_received as materialized (
      select s.requester_uid,count(*) received from crm.resume_collection s
      join lateral (select min(r.created_at) as received_at from crm.resume_references r
        where r.candidate_id=s.candidate_id and r.created_at>=s.requested_at) received on true
      where received.received_at>=lower_bound and received.received_at<upper_bound
        and (caller.role='management' or s.leader_uid=caller.uid or s.requester_uid=caller.uid)
        and (nullif(input->>'team','') is null or s.team=input->>'team')
        and (nullif(input->>'recruiter','') is null or s.requester_uid=input->>'recruiter')
      group by s.requester_uid
    ), counts as (
      select r.uid,r.label,r.team,
        (select count(*) from calls e where e.recruiter_uid=r.uid) as calls,
        (select count(*) from calls e where e.recruiter_uid=r.uid and e.outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested','Do Not Call')) as connected,
        (select count(*) from calls e where e.recruiter_uid=r.uid and e.outcome in ('Not Answered','Busy')) as unanswered,
        (select count(*) from followups f where f.recruiter_uid=r.uid and f.scheduled_at<now()) as overdue,
        (select count(*) from crm.assignments a join crm.candidates c on c.id=a.candidate_id
          where a.recruiter=r.uid and a.ended_at is null and crm.visible(caller,c) and crm.callable_lead(c)) as ready,
        coalesce((select received from resume_received s where s.requester_uid=r.uid),0) as resumes
      from roster r
    )
    select jsonb_build_object(
      'rows',coalesce((select jsonb_agg(to_jsonb(counts) order by label,uid) from counts),'[]'::jsonb),
      'teams',coalesce((select jsonb_agg(team order by team) from (
        select distinct m.team from crm.members m where m.role='recruiter' and m.active
          and (caller.role='management' or m.team=caller.team)
      ) teams),'[]'::jsonb),
      'recruiters',coalesce((select jsonb_agg(jsonb_build_object('uid',m.uid,'label',m.label) order by m.label,m.uid) from crm.members m
        where m.role='recruiter' and m.active and (caller.role='management' or (caller.role='leader' and m.team=caller.team) or m.uid=caller.uid)
          and (nullif(input->>'team','') is null or m.team=input->>'team')),'[]'::jsonb),
      'outcomes',coalesce((select jsonb_object_agg(outcome,total) from (select outcome,count(*) as total from calls group by outcome) outcomes),'{}'::jsonb),
      'trend',coalesce((select jsonb_agg(to_jsonb(days) order by day) from (
        select (created_at at time zone 'Asia/Kolkata')::date as day,count(*) as calls from calls group by 1
      ) days),'[]'::jsonb),
      'followups',coalesce((select jsonb_agg(to_jsonb(f) order by f.scheduled_at,f.id) from (
        select * from followups order by scheduled_at,id limit 50
      ) f),'[]'::jsonb)
    )
  );
end;
$$;

revoke all on function crm.calling_enabled(),crm.callable_lead(crm.candidates),crm.guard_claimed_assignment(),
  crm.phase2_queue(crm.members,jsonb),crm.phase2_profile(crm.members,text,jsonb),crm.phase2_report(crm.members,jsonb)
  from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_phase2;
alter function public.careersync_crm_before_phase2(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_phase2(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation like 'phase2_%' then
    caller := crm.pilot_member(actor_uid);
    if not crm.calling_enabled() then raise insufficient_privilege; end if;
    if operation='phase2_report' then return crm.phase2_report(caller,input); end if;
    if operation in ('phase2_history','phase2_resume_status','phase2_resume_request','phase2_recycle',
      'phase2_call_status','phase2_call_start','phase2_call_release','phase2_call_finish')
    then return crm.phase2_profile(caller,operation,input); end if;
    raise invalid_parameter_value;
  end if;
  if operation='recruiter_queue' and crm.calling_enabled() then
    caller := crm.pilot_member(actor_uid);
    if caller.role<>'recruiter' or (input->>'queue_id')::uuid is null then raise insufficient_privilege; end if;
    return crm.phase2_queue(caller,input);
  end if;
  result := crm.careersync_crm_before_phase2(actor_uid,operation,input);
  if operation='recruiter_queue_action' and input->>'action' in ('next','skip') and crm.calling_enabled() then
    update crm.call_claims q set expires_at=now()
      where q.candidate_id=(input->>'id')::uuid and q.actor_uid=$1 and q.expires_at>now();
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
