create table crm.hiring_groups (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9-]{2,30}$'),
  name text not null check (length(trim(name)) between 1 and 100),
  leader text references crm.members(uid),
  cities text[] not null default '{}',
  states text[] not null default '{}',
  rules jsonb not null default '{}',
  daily_limit integer not null default 30 check (daily_limit between 1 and 500),
  priority integer not null default 0 check (priority between 0 and 100),
  status text not null default 'paused' check (status in ('active','paused','archived'))
);
create table crm.hiring_group_members (
  group_id uuid references crm.hiring_groups on delete cascade,
  recruiter text references crm.members(uid),
  primary key(group_id,recruiter)
);
create table crm.hiring_group_attendance (
  recruiter text references crm.members(uid),
  day date not null,
  available boolean not null,
  primary key(recruiter,day)
);
create table crm.hiring_group_leads (
  candidate_id uuid primary key references crm.candidates on delete cascade,
  group_id uuid references crm.hiring_groups,
  review_reason text not null,
  updated_at timestamptz not null default clock_timestamp()
);
create table crm.hiring_group_history (
  id bigint generated always as identity primary key,
  group_id uuid references crm.hiring_groups,
  actor text not null,
  action text not null,
  details jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table crm.assignments add column hiring_group_id uuid references crm.hiring_groups,
  add column hiring_fresh boolean not null default false;
create index hiring_group_leads_group on crm.hiring_group_leads(group_id,candidate_id);
create index hiring_group_fresh_load on crm.assignments(recruiter,started_at) where hiring_fresh;
alter table crm.hiring_groups enable row level security;
alter table crm.hiring_group_members enable row level security;
alter table crm.hiring_group_attendance enable row level security;
alter table crm.hiring_group_leads enable row level security;
alter table crm.hiring_group_history enable row level security;
revoke all on crm.hiring_groups,crm.hiring_group_members,crm.hiring_group_attendance,
  crm.hiring_group_leads,crm.hiring_group_history from public,anon,authenticated,service_role;

create function crm.hiring_location(raw text) returns text
language sql immutable set search_path='' as $$
  select case token
    when 'bombay' then 'mumbai' when 'greater mumbai' then 'mumbai'
    when 'new delhi' then 'delhi' when 'nct of delhi' then 'delhi'
    when 'delhi ncr' then 'delhi' when 'ncr' then 'delhi'
    when 'gurgaon' then 'gurugram' when 'punjab state' then 'punjab'
    else token end
  from (select trim(regexp_replace(lower(coalesce(raw,'')),'[^a-z0-9]+',' ','g')) token) normalized;
$$;

insert into crm.hiring_groups(code,name,cities,states) values
  ('PUNJAB','Punjab Hiring','{ludhiana,amritsar,jalandhar,patiala,mohali,bathinda,pathankot}','{punjab}'),
  ('MUMBAI','Mumbai Hiring','{mumbai,navi mumbai,thane}','{}'),
  ('DELHI-NCR','Delhi NCR Hiring','{delhi,noida,greater noida,gurugram,faridabad,ghaziabad}','{delhi}');

with leader as (
  select min(uid) as uid from crm.members where active and role='leader' and lower(trim(label))='nandini pal'
  having count(*)=1
)
update crm.hiring_groups set leader=leader.uid from leader;
with requested(code,label) as (values
  ('PUNJAB','paras'),('PUNJAB','rudra'),('MUMBAI','rishi'),('DELHI-NCR','rani'),('DELHI-NCR','kumkum')
), matched as (
  select x.code,x.label,min(m.uid) as uid from requested x
  join crm.members m on lower(trim(m.label))=x.label and m.role='recruiter' and m.active
  group by x.code,x.label having count(*)=1
)
insert into crm.hiring_group_members select g.id,m.uid from matched m join crm.hiring_groups g on g.code=m.code;
insert into crm.hiring_group_history(group_id,actor,action,details)
  select g.id,'system:hiring-groups','created',to_jsonb(g) from crm.hiring_groups g;

-- Keep legacy assignments visible. Every grouped lead requires group membership in addition to ownership.
alter function crm.visible(crm.members,crm.candidates) rename to visible_before_hiring_groups;
create function crm.visible(actor crm.members,c crm.candidates) returns boolean
language sql stable set search_path='' as $$
  select case when l.group_id is null then crm.visible_before_hiring_groups(actor,c)
    when actor.role='leader' then crm.active_lead(c.id) and g.leader=actor.uid
    when actor.role='recruiter' then crm.visible_before_hiring_groups(actor,c) and exists(
      select 1 from crm.hiring_group_members m where m.group_id=l.group_id and m.recruiter=actor.uid)
    when actor.role='management' then crm.visible_before_hiring_groups(actor,c)
    else false end
  from (select c.id candidate_id) seed left join crm.hiring_group_leads l using(candidate_id)
    left join crm.hiring_groups g on g.id=l.group_id;
$$;

create function crm.hiring_assignment_guard() returns trigger
language plpgsql set search_path='' as $$
declare
  route crm.hiring_group_leads;
begin
  if new.ended_at is not null then return new; end if;
  select * into route from crm.hiring_group_leads where candidate_id=new.candidate_id;
  if not found then return new; end if;
  if route.group_id is null or not exists (
    select 1 from crm.hiring_group_members m join crm.hiring_groups g on g.id=m.group_id
    join crm.members r on r.uid=m.recruiter
    where m.group_id=route.group_id and m.recruiter=new.recruiter and r.active and r.role='recruiter'
    and (new.actor=r.uid or exists(select 1 from crm.members a where a.uid=new.actor and a.active
      and (a.role='management' or (a.role='leader' and g.leader=a.uid))))
  ) then raise insufficient_privilege using message='Use Hiring Groups to allocate this lead.'; end if;
  new.hiring_group_id := route.group_id;
  return new;
end;
$$;
create trigger hiring_assignment_guard before insert or update of recruiter,candidate_id,hiring_group_id
  on crm.assignments for each row execute function crm.hiring_assignment_guard();

create function crm.hiring_matches(c crm.candidates,g crm.hiring_groups) returns boolean
language sql stable set search_path='' as $$
  with binding as (
    select min(l.account_id::text)::uuid as id from crm.portal_linked_account(c.id) l having count(*)=1
  ), profile as (
    select coalesce(nullif(trim(d.fields->>'preferredCities'),''),nullif(trim(c.fields->>'preferred_location'),'')) as preferred,
      coalesce(nullif(trim(d.fields->>'city'),''),c.fields->>'city') as city,d.fields as portal
    from (select 1) seed left join binding b on true left join crm.portal_profile_details d on d.profile_id=b.id
  )
  select (
    case when p.preferred is not null then exists (
      select 1 from regexp_split_to_table(p.preferred,'[,;/|]+') item
      where crm.hiring_location(item)=any(g.cities || g.states)
    ) else crm.hiring_location(p.city)=any(g.cities)
      or crm.hiring_location(c.fields->>'state')=any(g.states) end
  ) and not exists (
    select 1 from jsonb_each(g.rules) rule
    where not exists(select 1 from jsonb_array_elements_text(rule.value) required
      where crm.hiring_location(case rule.key
        when 'hiring_process' then c.team
        when 'preferred_role' then coalesce(nullif(p.portal->>'preferredRole',''),c.fields->>'preferred_role')
        else coalesce(nullif(p.portal->>rule.key,''),c.fields->>rule.key)
      end)=crm.hiring_location(required))
  ) from profile p;
$$;

create function crm.hiring_available(recruiter_uid text) returns boolean
language sql stable set search_path='' as $$
  select coalesce((select a.available from crm.hiring_group_attendance a where a.recruiter=recruiter_uid
    and a.day=(now() at time zone 'Asia/Kolkata')::date),true)
    and not exists(select 1 from crm.recruiter_availability a where a.recruiter=recruiter_uid
      and (a.changed_at at time zone 'Asia/Kolkata')::date=(now() at time zone 'Asia/Kolkata')::date
      and a.status<>'available');
$$;

create function crm.hiring_allocate(target uuid) returns text
language plpgsql set search_path='' as $$
declare
  c crm.candidates;
  matched uuid[];
  g crm.hiring_groups;
  r text;
  reason text := 'no_match';
  day_start timestamptz := ((now() at time zone 'Asia/Kolkata')::date::timestamp at time zone 'Asia/Kolkata');
begin
  select * into c from crm.candidates where id=target for update;
  if not found or not crm.calling_enabled() or not crm.active_lead(c.id)
    or c.restriction<>'Available' or c.contact_status not in ('Not Called','Status Unknown')
    or c.ownership not in ('Unassigned','Released')
    or exists(select 1 from crm.assignments a where a.candidate_id=target)
    or exists(select 1 from crm.team_handoffs h where h.candidate_id=target and h.ended_at is null)
    or exists(select 1 from crm.call_interactions i where i.candidate_id=target)
    or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=target and b.replaced_at is null)
    or exists(select 1 from crm.call_claims q where q.candidate_id=target and q.expires_at>now())
    then return 'preserved'; end if;
  -- Serialize capacity decisions across groups because a recruiter can belong to more than one.
  perform pg_advisory_xact_lock(753210,1);
  if not exists(select 1 from crm.hiring_groups where status='active') then return 'inactive'; end if;
  if not crm.callable_lead(c) then
    insert into crm.hiring_group_leads(candidate_id,review_reason) values(target,'not_callable')
      on conflict(candidate_id) do update set group_id=null,review_reason='not_callable',updated_at=clock_timestamp();
    return 'not_callable';
  end if;
  select array_agg(h.id) into matched from crm.hiring_groups h where h.status='active' and crm.hiring_matches(c,h);
  if cardinality(matched)>1 then reason := 'ambiguous';
  elsif cardinality(matched)=1 then
    select * into g from crm.hiring_groups where id=matched[1];
    select m.recruiter into r from crm.hiring_group_members m join crm.members staff on staff.uid=m.recruiter
    cross join lateral (
      select count(*) as load,max(a.started_at) as last_assignment from crm.assignments a
      where a.recruiter=m.recruiter and a.hiring_fresh and a.started_at>=day_start
    ) stats
    where m.group_id=g.id and staff.active and staff.role='recruiter' and crm.hiring_available(m.recruiter)
      and stats.load<g.daily_limit
    order by stats.load,stats.last_assignment nulls first,m.recruiter limit 1;
    reason := case when r is null then 'capacity_or_absence' else 'allocated' end;
  end if;
  insert into crm.hiring_group_leads(candidate_id,group_id,review_reason) values(target,g.id,reason)
    on conflict(candidate_id) do update set group_id=excluded.group_id,review_reason=excluded.review_reason,
      updated_at=clock_timestamp();
  if r is not null then
    insert into crm.assignments(candidate_id,recruiter,actor,reason,hiring_fresh)
      values(target,r,r,'Automatic hiring group allocation',true);
    update crm.candidates set ownership='Assigned',updated_at=clock_timestamp() where id=target;
    insert into crm.audit(actor,action,subject) values('system:hiring-groups','allocate hiring group lead',target);
  end if;
  return reason;
end;
$$;
create function crm.hiring_intake() returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform crm.hiring_allocate(new.id);
  return null;
end;
$$;
-- Run after the source, contact keys, and intake restrictions have been written.
create constraint trigger hiring_intake after insert on crm.candidates deferrable initially deferred
  for each row execute function crm.hiring_intake();

revoke all on function crm.visible(crm.members,crm.candidates),crm.hiring_location(text),crm.hiring_assignment_guard(),
  crm.hiring_matches(crm.candidates,crm.hiring_groups),crm.hiring_available(text),
  crm.hiring_allocate(uuid),crm.hiring_intake() from public,anon,authenticated,service_role;

create function crm.hiring_group_api(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  actor crm.members := crm.pilot_member(actor_uid);
  g crm.hiring_groups;
  old_group uuid;
  target uuid;
  recruiter_uid text := input->>'recruiter';
  transfer_reason text := trim(input->>'reason');
  rules jsonb := coalesce(input->'rules','{}');
  group_key uuid := nullif(input->>'group_id','')::uuid;
  roster text[];
  lead_row crm.candidates;
  available boolean;
  since date := coalesce(nullif(input->>'from','')::date,(now() at time zone 'Asia/Kolkata')::date);
  until date := coalesce(nullif(input->>'to','')::date,(now() at time zone 'Asia/Kolkata')::date);
begin
  if not crm.calling_enabled() or actor.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  if operation='hiring_groups_list' then
    return jsonb_build_object(
      'groups',coalesce((select jsonb_agg(to_jsonb(item) order by item.priority desc,item.name) from (
        select h.*,l.label as leader_name,coalesce((select jsonb_agg(jsonb_build_object(
          'uid',r.uid,'name',r.label,'available',crm.hiring_available(r.uid)) order by r.label)
          from crm.hiring_group_members m join crm.members r on r.uid=m.recruiter where m.group_id=h.id and r.active
            and (actor.role<>'recruiter' or r.uid=actor.uid)),'[]') as recruiters,
          case when actor.role<>'recruiter' then coalesce((select jsonb_agg(to_jsonb(e) order by e.id desc)
            from (select history.id,history.action,history.created_at,history.details,coalesce(staff.label,history.actor) as actor
              from crm.hiring_group_history history left join crm.members staff on staff.uid=history.actor
              where history.group_id=h.id order by history.id desc limit 20) e),'[]') else '[]'::jsonb end as history
        from crm.hiring_groups h left join crm.members l on l.uid=h.leader
        where actor.role='management' or (actor.role='leader' and h.leader=actor.uid)
          or (actor.role='recruiter' and exists(select 1 from crm.hiring_group_members z where z.group_id=h.id and z.recruiter=actor.uid))
      ) item),'[]'),
      'staff',case when actor.role='management' then coalesce((select jsonb_agg(
        jsonb_build_object('uid',m.uid,'name',m.label,'role',m.role) order by m.label,m.uid)
        from crm.members m where m.active and m.role in ('leader','recruiter')),'[]') else '[]'::jsonb end
    );
  end if;
  if actor.role='recruiter' then raise insufficient_privilege; end if;
  if operation='hiring_groups_review' then
    return (select coalesce(jsonb_agg(to_jsonb(item) order by item.updated_at desc,item.id),'[]') from (
      select c.id,c.name,c.fields->>'city' as city,c.fields->>'state' as state,
        c.fields->>'preferred_location' as preferred_location,l.group_id,l.review_reason,l.updated_at
      from crm.hiring_group_leads l join crm.candidates c on c.id=l.candidate_id
      left join crm.hiring_groups h on h.id=l.group_id
      where (actor.role='management' or h.leader=actor.uid) and crm.active_lead(c.id)
        and (group_key is null or l.group_id=group_key)
        and not exists(select 1 from crm.assignments a where a.candidate_id=c.id and a.ended_at is null)
      order by l.updated_at desc,c.id limit 100
    ) item);
  end if;
  if operation='hiring_groups_report' then
    if until<since or until-since>366 then raise invalid_parameter_value; end if;
    return (
      with scoped as (
        select h.id as group_id,h.name,c.id as candidate,a.recruiter,c.contact_status,c.restriction,
          c.fields,a.id as assignment_id
        from crm.hiring_groups h join crm.hiring_group_leads l on l.group_id=h.id
        join crm.candidates c on c.id=l.candidate_id
        left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
        where (actor.role='management' or h.leader=actor.uid) and crm.active_lead(c.id)
          and (group_key is null or h.id=group_key)
          and (recruiter_uid is null or a.recruiter=recruiter_uid)
          and (nullif(input->>'location','') is null or crm.hiring_location(input->>'location') in (
            crm.hiring_location(c.fields->>'city'),crm.hiring_location(c.fields->>'state')))
          and (nullif(input->>'company','') is null
            or crm.hiring_location(input->>'company')=crm.hiring_location(c.fields->>'preferred_company')
            or exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id
              and crm.hiring_location(i.company)=crm.hiring_location(input->>'company')))
          and (nullif(input->>'process','') is null or crm.hiring_location(input->>'process')=crm.hiring_location(c.team))
      ), totals as (
        select s.group_id,s.name,s.recruiter,coalesce(m.label,'Unassigned') as recruiter_name,
          count(*) as leads,count(*) filter(where s.restriction='Available') as available,
          count(s.assignment_id) as assigned,count(*) filter(where s.assignment_id is null) as unassigned,
          count(*) filter(where s.contact_status in ('Status Unknown','Not Called')) as fresh,
          (select count(*) from crm.call_interactions i join scoped t on t.candidate=i.candidate_id
            where t.group_id=s.group_id and t.recruiter is not distinct from s.recruiter and i.recruiter_uid=t.recruiter
            and (i.created_at at time zone 'Asia/Kolkata')::date between since and until) as calls,
          (select count(*) from crm.call_interactions i join scoped t on t.candidate=i.candidate_id
            where t.group_id=s.group_id and t.recruiter is not distinct from s.recruiter and i.recruiter_uid=t.recruiter
            and i.outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested')
            and (i.created_at at time zone 'Asia/Kolkata')::date between since and until) as connected,
          count(*) filter(where exists(select 1 from crm.candidate_callbacks b where b.candidate_id=s.candidate
            and b.replaced_at is null and (b.scheduled_at at time zone 'Asia/Kolkata')::date between since and until)) as followups,
          count(*) filter(where exists(select 1 from crm.resume_references r where r.candidate_id=s.candidate
            and (r.created_at at time zone 'Asia/Kolkata')::date between since and until)) as resumes,
          (select count(*) from crm.recruitment_interviews i join scoped t on t.candidate=i.candidate_id
            where t.group_id=s.group_id and t.recruiter is not distinct from s.recruiter and i.recruiter_uid=t.recruiter
            and (i.interview_at at time zone 'Asia/Kolkata')::date between since and until) as interviews,
          (select count(*) from crm.recruitment_interviews i join scoped t on t.candidate=i.candidate_id
            where t.group_id=s.group_id and t.recruiter is not distinct from s.recruiter and i.recruiter_uid=t.recruiter
            and i.joined_on between since and until) as joinings,
          count(*) filter(where exists(select 1 from crm.application_status p where p.candidate_id=s.candidate
            and p.status in ('Selected','Joining Pending','Joined'))) as selected_current,
          count(*) filter(where exists(select 1 from crm.sources source
            where source.candidate_id=s.candidate and source.kind='registration'
            and (source.created_at at time zone 'Asia/Kolkata')::date between since and until)
            and exists(select 1 from crm.portal_linked_account(s.candidate))) as linked_registrations,
          (select floor(sum(greatest(0,extract(epoch from
            least((until+1)::timestamp at time zone 'Asia/Kolkata',(segment.value->>1)::timestamptz) -
            greatest(since::timestamp at time zone 'Asia/Kolkata',(segment.value->>0)::timestamptz)))))
            from crm.dialer_commands d join crm.dialer_call_telemetry tel on tel.command_id=d.id
            join scoped t on t.candidate=d.candidate_id
            cross join lateral jsonb_array_elements(tel.segments) segment
            where t.group_id=s.group_id and t.recruiter is not distinct from s.recruiter
              and d.recruiter=t.recruiter and (segment.value->>1)::timestamptz>=(since::timestamp at time zone 'Asia/Kolkata')
              and (segment.value->>0)::timestamptz<((until+1)::timestamp at time zone 'Asia/Kolkata')
          ) as talk_seconds
        from scoped s left join crm.members m on m.uid=s.recruiter group by s.group_id,s.name,s.recruiter,m.label
      )
      select coalesce(jsonb_agg(to_jsonb(totals) order by name,recruiter_name),'[]') from totals
    );
  end if;
  if operation='hiring_groups_save' then
    if actor.role<>'management' then raise insufficient_privilege; end if;
    if jsonb_typeof(rules) is distinct from 'object' or exists(
      select 1 from jsonb_each(rules) j where j.key not in ('qualification','experience','preferred_company','preferred_role','hiring_process')
        or jsonb_typeof(j.value) is distinct from 'array' or j.value='[]'::jsonb
    ) then raise invalid_parameter_value; end if;
    if nullif(input->>'leader','') is not null then
      perform crm.pilot_member(input->>'leader');
      if not exists(select 1 from crm.members where uid=input->>'leader' and role='leader' and active) then
        raise invalid_parameter_value; end if;
    end if;
    select array(select distinct value from jsonb_array_elements_text(coalesce(input->'recruiters','[]'))) into roster;
    if exists(select 1 from unnest(roster) uid where not exists(
      select 1 from crm.members m where m.uid=uid and m.role='recruiter' and m.active))
      or (input->>'status'='active' and (cardinality(roster)=0 or nullif(input->>'leader','') is null))
      then raise invalid_parameter_value; end if;
    perform pg_advisory_xact_lock(753210,1);
    if group_key is not null and not exists(select 1 from crm.hiring_groups where id=group_key) then raise invalid_parameter_value; end if;
    if exists(select 1 from crm.assignments a where a.hiring_group_id=group_key and a.ended_at is null
      and not a.recruiter=any(roster)) then raise insufficient_privilege using message='Transfer active leads before removing a recruiter.'; end if;
    insert into crm.hiring_groups(id,code,name,leader,cities,states,rules,daily_limit,priority,status)
      values(coalesce(group_key,gen_random_uuid()),upper(trim(input->>'code')),trim(input->>'name'),nullif(input->>'leader',''),
        array(select distinct crm.hiring_location(value) from jsonb_array_elements_text(coalesce(input->'cities','[]')) where crm.hiring_location(value)<>''),
        array(select distinct crm.hiring_location(value) from jsonb_array_elements_text(coalesce(input->'states','[]')) where crm.hiring_location(value)<>''),
        rules,coalesce((input->>'daily_limit')::int,30),coalesce((input->>'priority')::int,0),coalesce(input->>'status','paused'))
      on conflict(id) do update set code=excluded.code,name=excluded.name,leader=excluded.leader,cities=excluded.cities,
        states=excluded.states,rules=excluded.rules,daily_limit=excluded.daily_limit,priority=excluded.priority,status=excluded.status
      returning * into g;
    delete from crm.hiring_group_members where group_id=g.id and not recruiter=any(roster);
    insert into crm.hiring_group_members select g.id,uid from unnest(roster) uid on conflict do nothing;
    insert into crm.hiring_group_history(group_id,actor,action,details)
      values(g.id,actor.uid,case when group_key is null then 'created' else 'updated' end,to_jsonb(g)||jsonb_build_object('recruiters',roster));
    return jsonb_build_object('id',g.id);
  end if;
  select * into g from crm.hiring_groups h where h.id=group_key;
  if operation='hiring_groups_retry' then
    target := (input->>'id')::uuid;
    if actor.role<>'management' or not exists(select 1 from crm.hiring_group_leads l
      where l.candidate_id=target) then raise insufficient_privilege; end if;
    return jsonb_build_object('state',crm.hiring_allocate(target));
  end if;
  if not found or (actor.role='leader' and g.leader is distinct from actor.uid) then raise insufficient_privilege; end if;
  if operation='hiring_groups_attendance' then
    if jsonb_typeof(input->'available') is distinct from 'boolean' or not exists(
      select 1 from crm.hiring_group_members m where m.group_id=g.id and m.recruiter=recruiter_uid)
      then raise insufficient_privilege; end if;
    available := (input->>'available')::boolean;
    perform pg_advisory_xact_lock(753210,1);
    insert into crm.hiring_group_attendance values(recruiter_uid,(now() at time zone 'Asia/Kolkata')::date,available)
      on conflict(recruiter,day) do update set available=excluded.available;
    insert into crm.hiring_group_history(group_id,actor,action,details) values(g.id,actor.uid,'attendance',
      jsonb_build_object('recruiter',recruiter_uid,'available',available));
    return jsonb_build_object('available',available);
  end if;
  if operation='hiring_groups_transfer' then
    select candidate.id into target from crm.candidates candidate
    where case when input->>'id' ~* '^[0-9a-f-]{36}$' then candidate.id::text=lower(input->>'id')
          else crm.candidate_code(candidate.candidate_number)=upper(trim(input->>'id')) end;
    if coalesce(length(transfer_reason),0) not between 3 and 500 then raise invalid_parameter_value; end if;
    select * into lead_row from crm.candidates where id=target for update;
    if not found or not crm.visible(actor,lead_row) or lead_row.restriction not in ('Available','Follow-up Only')
      or lead_row.ownership='On Hold' or g.status<>'active' or not crm.hiring_matches(lead_row,g)
      or exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=target)
      or exists(select 1 from crm.conflicts f where f.resolution is null and target=any(f.candidate_ids))
      or exists(select 1 from crm.call_claims q where q.candidate_id=target and q.expires_at>clock_timestamp())
      then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(753210,1);
    select * into g from crm.hiring_groups h where h.id=group_key;
    if not found or g.status<>'active' or not crm.hiring_matches(lead_row,g)
      or (actor.role='leader' and g.leader is distinct from actor.uid) then raise insufficient_privilege; end if;
    if not crm.hiring_available(recruiter_uid) or not exists(select 1 from crm.hiring_group_members m
      join crm.members r on r.uid=m.recruiter where m.group_id=g.id and r.uid=recruiter_uid and r.active and r.role='recruiter')
      then raise insufficient_privilege; end if;
    select group_id into old_group from crm.hiring_group_leads where candidate_id=target;
    if old_group=g.id and exists(select 1 from crm.assignments a
      where a.candidate_id=target and a.recruiter=recruiter_uid and a.ended_at is null) then return '{"state":"unchanged"}'; end if;
    update crm.assignments set ended_at=clock_timestamp(),ended_reason=transfer_reason where candidate_id=target and ended_at is null;
    insert into crm.hiring_group_leads(candidate_id,group_id,review_reason) values(target,g.id,'allocated')
      on conflict(candidate_id) do update set group_id=excluded.group_id,review_reason=excluded.review_reason,updated_at=clock_timestamp();
    insert into crm.assignments(candidate_id,recruiter,actor,reason) values(target,recruiter_uid,actor.uid,transfer_reason);
    update crm.candidates set ownership='Assigned',updated_at=clock_timestamp() where id=target;
    insert into crm.hiring_group_history(group_id,actor,action,details) values(g.id,actor.uid,'transfer',
      jsonb_build_object('candidate',target,'from_group',old_group,'recruiter',recruiter_uid,'reason',transfer_reason));
    return '{"state":"allocated"}';
  end if;
  raise invalid_parameter_value;
end;
$$;
revoke all on function crm.hiring_group_api(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_hiring_groups;
alter function public.careersync_crm_before_hiring_groups(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_hiring_groups(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation like 'hiring_groups_%' then return crm.hiring_group_api(actor_uid,operation,input); end if;
  return crm.careersync_crm_before_hiring_groups(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
