-- Isolated staging only.
-- 1. A recruiter who enters a number that is already in the CRM can ask Management for that lead.
-- 2. Pending work: a recruiter's own leads that can slip away.
-- 3. A recruiter's own leads that fit an open requirement.

create table crm.lead_requests (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  recruiter text not null references crm.members(uid),
  entered_name text not null check (length(entered_name) between 1 and 160),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  created_at timestamptz not null default clock_timestamp(),
  decision text check (decision in ('approved','refused')),
  decided_by text references crm.members(uid),
  decided_at timestamptz,
  check ((decision is null)=(decided_at is null) and (decision is null)=(decided_by is null))
);
create unique index lead_requests_one_open on crm.lead_requests(candidate_id,recruiter) where decision is null;
create index lead_requests_recruiter on crm.lead_requests(recruiter,created_at desc);
alter table crm.lead_requests enable row level security;
revoke all on crm.lead_requests from public,anon,authenticated,service_role;

-- The recruiter sends the contact they typed, never a candidate id, and learns nothing about the lead or its owner.
create function crm.lead_request_save(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  note text := btrim(coalesce(input->>'reason',''));
  entered text := left(btrim(coalesce(input->>'name','')),160);
  target uuid;
  own uuid;
begin
  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  if length(note) not between 5 and 300 or entered='' then raise invalid_parameter_value; end if;
  if exists(select 1 from crm.opt_out o join crm.keys(input) k using(kind,value)) then return '{"state":"do_not_call"}'; end if;
  select c.id into own from crm.contact_keys e join crm.keys(input) k using(kind,value)
    join crm.candidates c on c.id=e.candidate_id where crm.visible(caller,c) limit 1;
  if own is not null then return jsonb_build_object('state','yours','candidate_id',own); end if;
  select e.candidate_id into target from crm.contact_keys e join crm.keys(input) k using(kind,value)
    order by (e.kind='phone') desc,e.value limit 1;
  if target is null then return '{"state":"not_found"}'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lead-request:'||caller.uid,1));
  if exists(select 1 from crm.lead_requests r where r.candidate_id=target and r.recruiter=caller.uid and r.decision is null)
    then return '{"state":"sent"}'; end if;
  if (select count(*) from crm.lead_requests r where r.recruiter=caller.uid and r.created_at>now()-interval '24 hours')>=20
    then return '{"state":"limit"}'; end if;
  insert into crm.lead_requests(candidate_id,recruiter,entered_name,reason) values(target,caller.uid,entered,note);
  insert into crm.audit(actor,action,subject) values(caller.uid,'request lead',target);
  return '{"state":"sent"}';
end;
$$;

-- Why Management cannot hand the lead over right now, or null.
create function crm.lead_request_block(c crm.candidates) returns text
language sql stable set search_path='' as $$
  select case when not crm.active_lead(c.id) then 'inactive'
    when c.restriction<>'Available' or c.ownership='On Hold' then 'restricted'
    when exists(select 1 from crm.call_claims q where q.candidate_id=c.id and q.expires_at>now()) then 'in_call' end;
$$;

create function crm.lead_requests_list(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role='recruiter' then
    -- The lead is linked only once it really is this recruiter's.
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
      select r.id,r.entered_name,r.reason,r.created_at,r.decision,r.decided_at,
        case when r.decision='approved' and crm.visible(caller,c) then c.id end as candidate_id
      from crm.lead_requests r join crm.candidates c on c.id=r.candidate_id
      where r.recruiter=caller.uid order by r.created_at desc limit 30) x),'[]'::jsonb);
  end if;
  if caller.role<>'management' then raise insufficient_privilege; end if;
  return jsonb_build_object(
    'open',(select count(*) from crm.lead_requests r where r.decision is null),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.decision nulls first,x.created_at desc) from (
      select r.id,r.entered_name,r.reason,r.created_at,r.decision,r.decided_at,m.label as recruiter,
        c.id as candidate_id,c.name as candidate_name,crm.candidate_code(c.candidate_number) as candidate_code,
        c.contact_status,crm.lead_request_block(c) as blocked,holder.label as current_recruiter,a.started_at as assigned_at,
        (select max(i.created_at) from crm.call_interactions i where i.candidate_id=c.id) as last_call
      from crm.lead_requests r join crm.members m on m.uid=r.recruiter join crm.candidates c on c.id=r.candidate_id
      left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
      left join crm.members holder on holder.uid=a.recruiter
      order by (r.decision is null) desc,r.created_at desc limit 100) x),'[]'::jsonb));
end;
$$;

create function crm.lead_request_decide(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  asked crm.lead_requests;
  lead crm.candidates;
  choice text := input->>'decision';
  blocked text;
begin
  if caller.role<>'management' then raise insufficient_privilege; end if;
  if choice is null or choice not in ('approved','refused') then raise invalid_parameter_value; end if;
  select * into asked from crm.lead_requests r where r.id::text=input->>'id' for update;
  if not found then raise invalid_parameter_value; end if;
  if asked.decision is not null then return jsonb_build_object('state','decided','decision',asked.decision); end if;
  if choice='approved' then
    select * into lead from crm.candidates c where c.id=asked.candidate_id for update;
    blocked := crm.lead_request_block(lead);
    if blocked is not null then return jsonb_build_object('state',blocked); end if;
    begin
      -- The same checks and team link as Management's own direct assignment.
      perform crm.management_direct_assignment(caller,'assign_direct',
        jsonb_build_object('id',asked.candidate_id,'destination',asked.recruiter,'reassign','true'));
    exception when insufficient_privilege then return '{"state":"not_allowed"}';
    end;
    if not exists(select 1 from crm.assignments a where a.candidate_id=asked.candidate_id and a.recruiter=asked.recruiter
      and a.ended_at is null) then raise invalid_parameter_value; end if;
  end if;
  update crm.lead_requests set decision=choice,decided_by=caller.uid,decided_at=clock_timestamp() where id=asked.id;
  insert into crm.audit(actor,action,subject) values(caller.uid,
    case choice when 'approved' then 'approve lead request' else 'refuse lead request' end,asked.candidate_id);
  return jsonb_build_object('state','saved','decision',choice);
end;
$$;

create function crm.pending_work(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  return (
    with mine as materialized (
      select c.id,c.name,c.contact_status,crm.candidate_code(c.candidate_number) as code,c.fields->>'city' as city,
        (select max(i.created_at) from crm.call_interactions i where i.candidate_id=c.id) as last_call,
        meeting.company,meeting.role_title,meeting.interview_at,meeting.outcome,
        exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null) as has_callback,
        exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null
          and b.scheduled_at>now()) as callback_ahead
      from crm.assignments a join crm.candidates c on c.id=a.candidate_id
      left join lateral (select i.company,i.role_title,i.interview_at,o.outcome from crm.recruitment_interviews i
        left join crm.interview_outcomes o on o.interview_id=i.id where i.candidate_id=c.id
        order by i.interview_at desc limit 1) meeting on true
      where a.recruiter=caller.uid and a.ended_at is null and crm.visible(caller,c) and crm.active_lead(c.id)
        and c.restriction in ('Available','Follow-up Only') and c.ownership<>'On Hold'
        and c.contact_status not in ('Not Interested','Not Looking for Job','Wrong Number','Do Not Call')
        and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
        and not exists(select 1 from crm.application_status s where s.candidate_id=c.id
          and s.status in ('Selected','Joining Pending','Joined'))
    ), sorted as (
      -- Each lead is listed once, under the most useful reason.
      select m.*,case
        when m.outcome='No-show' then 'missed'
        when m.contact_status='Callback Requested' and not m.has_callback and m.interview_at is null then 'callback'
        when m.contact_status='Interested' and not m.callback_ahead and (m.interview_at is null or m.outcome='Rejected') then 'interested'
        end as kind
      from mine m
    ), numbered as (
      select s.*,count(*) over (partition by s.kind) as total,
        row_number() over (partition by s.kind order by coalesce(s.interview_at,s.last_call) desc nulls last,s.id) as place
      from sorted s where s.kind is not null
    )
    select jsonb_object_agg(k.kind,jsonb_build_object(
      'total',coalesce((select max(n.total) from numbered n where n.kind=k.kind),0),
      'rows',coalesce((select jsonb_agg(jsonb_build_object('candidate_id',n.id,'candidate_code',n.code,'candidate_name',n.name,
        'city',n.city,'last_call',n.last_call,'company',n.company,'role_title',n.role_title,'interview_at',n.interview_at)
        order by n.place) from numbered n where n.kind=k.kind and n.place<=100),'[]'::jsonb)))
    from (values ('interested'),('callback'),('missed')) k(kind));
end;
$$;

-- Places in a free-text location: "Thane & Andheri east" -> {thane,andheri east}, "Noida sector 63" -> {noida}.
create function crm.place_names(raw text) returns text[]
language sql immutable set search_path='' as $$
  select coalesce(array_agg(distinct p.place) filter (where p.place<>''),'{}') from (
    select case when t.word ~ '^greater noida' then 'greater noida' when t.word ~ '^noida' then 'noida'
      when t.word ~ '^gurga?on|^gurugram' then 'gurugram' else crm.hiring_location(t.word) end as place
    from (select btrim(lower(x)) as word from regexp_split_to_table(coalesce(raw,''),'[,;/|&()]+|[[:space:]]+(and|or)[[:space:]]+','i') x) t
  ) p where p.place not in ('na','n a','none','nil');
$$;
-- Commuting areas, so a Delhi candidate is offered a Noida opening.
create function crm.place_areas(places text[]) returns text[]
language sql immutable set search_path='' as $$
  select coalesce(array_agg(distinct case
    when p ~ '(delhi|(^| )ncr|noida|gurugram|gurgaon|faridabad|ghaziabad)' then 'delhi ncr'
    when p ~ '(mumbai|bombay|thane|andheri|borivali|kalyan|dombivli|mira road|vashi|panvel)' then 'mumbai'
    when p ~ '(mohali|chandigarh|panchkula|zirakpur|kharar)' then 'chandigarh'
    else p end),'{}') from unnest(places) p;
$$;

-- Monthly rupees from text such as "15000-18000", "25k", "18" or "3 LPA". `top` picks the highest number.
create function crm.monthly_salary(raw text, top boolean) returns numeric
language sql immutable set search_path='' as $$
  select case when top then max(v.amount) else min(v.amount) end from (
    select case when lower(raw) ~ '(lpa|lakh|lac|annum|yearly|per year|\mp\.?a\M)' then
        case when n.number<100 then n.number*100000 else n.number end/12
      when n.number<200 then n.number*1000 else n.number end as amount
    from (select left(m[1],12)::numeric as number from regexp_matches(replace(coalesce(raw,''),',',''),'([0-9]+(?:\.[0-9]+)?)','g') m) n
    where n.number>0
  ) v where v.amount between 3000 and 1000000;
$$;

create function crm.role_words(raw text) returns text[]
language sql immutable set search_path='' as $$
  select coalesce(array_agg(distinct w),'{}') from regexp_split_to_table(lower(coalesce(raw,'')),'[^a-z]+') w
  where length(w)>=3 and w not in ('and','for','the','non','any','job','work','cum','associate','executive','excutive','officer','manager','senior','junior','trainee','staff');
$$;

create function crm.requirement_matches(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  opening crm.requirements;
  places text[];
  areas text[];
  anywhere boolean;
  words text[];
  budget numeric;
begin
  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  select * into opening from crm.requirements q where q.id::text=input->>'id' and q.status='Open';
  if not found then raise invalid_parameter_value; end if;
  places := crm.place_names(opening.city);
  areas := crm.place_areas(places);
  anywhere := cardinality(places)=0 or opening.city ~* '(remote|work from home|wfh|anywhere|pan india)';
  words := crm.role_words(opening.role_title);
  budget := crm.monthly_salary(opening.salary,true);
  return (
    with mine as materialized (
      select c.id,c.name,crm.candidate_code(c.candidate_number) as code,c.contact_status,c.fields,
        crm.place_names(concat_ws(',',c.fields->>'city',c.fields->>'preferred_location')) as home
      from crm.assignments a join crm.candidates c on c.id=a.candidate_id
      where a.recruiter=caller.uid and a.ended_at is null and crm.visible(caller,c) and crm.active_lead(c.id)
        and c.restriction in ('Available','Follow-up Only') and c.ownership<>'On Hold'
        and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy','Answered','Interested','Callback Requested')
        and not crm.interview_upcoming(c.id)
        and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id
          and (i.joined_on is not null or i.requirement_id=opening.id))
        and not exists(select 1 from crm.application_status s where s.candidate_id=c.id
          and s.status in ('Selected','Joining Pending','Joined'))
    ), judged as (
      select m.*,case when anywhere then 'any' when m.home && places then 'same'
          when crm.place_areas(m.home) && areas then 'nearby' when cardinality(m.home)=0 then 'unknown' else 'far' end as place,
        crm.role_words(concat_ws(' ',m.fields->>'preferred_role',m.fields->>'skills')) && words as role_fits,
        case when wanted.amount is null or budget is null then null else wanted.amount<=budget end as salary_fits
      from mine m cross join lateral (select crm.monthly_salary(m.fields->>'expected_salary',false) as amount) wanted
    ), fitting as (
      select j.*,row_number() over (order by (j.contact_status='Interested') desc,(j.contact_status='Callback Requested') desc,
          j.role_fits desc,(j.place='same') desc,(j.salary_fits is false),(j.contact_status='Answered') desc,j.name,j.id) as rank
      from judged j where j.place in ('any','same','nearby') or (j.place='unknown' and j.role_fits)
    )
    select jsonb_build_object('total',(select count(*) from fitting),
      'no_city',case when anywhere then 0 else (select count(*) from judged j where j.place='unknown' and not j.role_fits) end,
      'rows',coalesce((select jsonb_agg(jsonb_build_object('candidate_id',f.id,'candidate_code',f.code,'candidate_name',f.name,
        'contact_status',f.contact_status,'city',f.fields->>'city','place',f.place,'role_fits',f.role_fits,'salary_fits',f.salary_fits,
        'expected_salary',f.fields->>'expected_salary','experience',f.fields->>'experience') order by f.rank)
        from fitting f where f.rank<=100),'[]'::jsonb)));
end;
$$;

revoke all on function crm.lead_request_save(crm.members,jsonb),crm.lead_request_block(crm.candidates),
  crm.lead_requests_list(crm.members),crm.lead_request_decide(crm.members,jsonb),crm.pending_work(crm.members),
  crm.place_names(text),crm.place_areas(text[]),crm.monthly_salary(text,boolean),crm.role_words(text),
  crm.requirement_matches(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_lead_requests;
alter function public.careersync_crm_before_lead_requests(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_lead_requests(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_lead_request' then
    return crm.lead_request_save(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_lead_requests' then
    return crm.lead_requests_list(crm.pilot_member(actor_uid));
  elsif operation='phase2_lead_request_decide' then
    return crm.lead_request_decide(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_pending_work' then
    return crm.pending_work(crm.pilot_member(actor_uid));
  elsif operation='phase2_requirement_matches' then
    return crm.requirement_matches(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_lead_requests(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
