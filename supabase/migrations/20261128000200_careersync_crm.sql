create schema crm;
revoke all on schema crm from public, anon, authenticated;

create table crm.members (
  uid text primary key,
  role text not null check (role in ('management','leader','recruiter','marketing')),
  team text not null,
  label text not null,
  active boolean not null default true
);
create table crm.candidates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  team text not null,
  submitted_by text not null references crm.members(uid),
  fields jsonb not null default '{}',
  contact_status text not null default 'Status Unknown' check (contact_status in
    ('Status Unknown','Not Called','Not Answered','Busy','Callback Requested','Interested','Not Interested','Not Looking for Job','Wrong Number','Do Not Call')),
  restriction text not null default 'Available' check (restriction in
    ('Available','Temporarily Restricted','Follow-up Only','Do Not Call')),
  restriction_reason text,
  ownership text not null default 'Unassigned' check (ownership in ('Unassigned','Assigned','On Hold','Released')),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table crm.sources (
  kind text not null,
  source_id text not null,
  candidate_id uuid not null references crm.candidates,
  created_at timestamptz not null default now(),
  primary key(kind, source_id)
);
create table crm.contact_keys (
  kind text not null check (kind in ('phone','email')),
  value text not null,
  candidate_id uuid not null references crm.candidates,
  primary key(kind,value)
);
create index on crm.contact_keys(candidate_id);
create table crm.opt_out (
  kind text not null,
  value text not null,
  primary key(kind,value)
);
create table crm.assignments (
  id bigint generated always as identity primary key,
  candidate_id uuid not null references crm.candidates,
  recruiter text not null references crm.members(uid),
  actor text not null references crm.members(uid),
  reason text not null,
  started_at timestamptz not null default now(),
  ended_reason text,
  ended_at timestamptz
);
create unique index crm_one_active_assignment on crm.assignments(candidate_id) where ended_at is null;
create index crm_recruiter_assignments on crm.assignments(recruiter,candidate_id) where ended_at is null;
create table crm.application_status (
  candidate_id uuid not null references crm.candidates,
  application_id uuid not null references public.applications(id),
  status text not null check (status in
    ('Screening Pending','Eligible','Not Eligible','Interview Scheduled','Interview Not Attended','Interview Attended',
     'Feedback Pending','Rejected','Selected','Joining Pending','Joined','Offer Declined','Candidate Dropped')),
  primary key(application_id)
);
create index on crm.application_status(candidate_id,status);
create table crm.conflicts (
  id uuid primary key default gen_random_uuid(),
  team text not null,
  actor text not null,
  candidate_ids uuid[] not null,
  submitted jsonb not null,
  created_at timestamptz not null default now(),
  resolution text,
  resolved_at timestamptz
);
create table crm.imports (
  id uuid primary key,
  actor text not null references crm.members(uid),
  team text not null,
  filename text not null,
  total integer not null check (total between 1 and 5000),
  created_at timestamptz not null default now()
);
create table crm.import_rows (
  batch uuid not null references crm.imports,
  row_number integer not null,
  outcome text not null,
  fingerprint text not null,
  primary key(batch,row_number)
);
create table crm.audit (
  id bigint generated always as identity primary key,
  actor text not null,
  action text not null,
  subject uuid,
  created_at timestamptz not null default now()
);
create index on crm.candidates(team,created_at desc,id desc);
create index on crm.candidates(created_at desc,id desc);
create index on crm.sources(candidate_id);

alter table crm.members enable row level security;
alter table crm.candidates enable row level security;
alter table crm.sources enable row level security;
alter table crm.contact_keys enable row level security;
alter table crm.opt_out enable row level security;
alter table crm.assignments enable row level security;
alter table crm.application_status enable row level security;
alter table crm.conflicts enable row level security;
alter table crm.imports enable row level security;
alter table crm.import_rows enable row level security;
alter table crm.audit enable row level security;
revoke all on all tables in schema crm from public, anon, authenticated;

create function crm.phone(raw text) returns text
language sql immutable set search_path = '' as $$
  select case when raw ~ '^\+?[0-9 ()-]+$' and digits ~ '^(91|0)?[6-9][0-9]{9}$'
    then '+91' || right(digits,10) end
  from (select regexp_replace(raw,'[^0-9]','','g') digits) n;
$$;
create function crm.email(raw text) returns text
language sql immutable set search_path = '' as $$
  select case when length(trim(raw)) <= 254 and trim(raw) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    then lower(trim(raw)) end;
$$;
create function crm.keys(input jsonb) returns table(kind text,value text)
language sql immutable set search_path = '' as $$
  select distinct k.kind,k.value from (values
    ('phone',crm.phone(input->>'phone')),('phone',crm.phone(input->>'alternate_phone')),
    ('email',crm.email(input->>'email'))) k(kind,value) where k.value is not null;
$$;

create function crm.profile_fields(input jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(item.key,left(trim(item.value),500)),'{}'::jsonb)
  from jsonb_each_text(input) item
  where jsonb_typeof(input->item.key)='string' and nullif(trim(item.value),'') is not null
    and item.key in ('city','state','qualification','experience','preferred_location','current_company',
      'current_salary','expected_salary','preferred_role','preferred_industry','historical_recruiter',
      'remarks','callback_date','interview_status','selection_status','joining_status');
$$;

create function crm.valid_candidate(input jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_typeof(input)='object' and length(trim(input->>'name')) between 2 and 160
    and (nullif(trim(input->>'phone'),'') is null or crm.phone(input->>'phone') is not null)
    and (nullif(trim(input->>'alternate_phone'),'') is null or crm.phone(input->>'alternate_phone') is not null)
    and (nullif(trim(input->>'email'),'') is null or crm.email(input->>'email') is not null)
    and exists(select 1 from crm.keys(input)),false);
$$;

create function crm.ingest(actor crm.members, input jsonb, source_kind text, source_key text) returns text
language plpgsql set search_path = '' as $$
declare
  target uuid;
  matches uuid[];
  key record;
  name text := trim(input->>'name');
  restricted boolean;
begin
  if not crm.valid_candidate(input) then return 'invalid'; end if;
  for key in select * from crm.keys(input) order by kind,value loop
    perform pg_advisory_xact_lock(hashtextextended(key.kind || ':' || key.value,1));
  end loop;
  select array_agg(distinct c.candidate_id) into matches
    from crm.contact_keys c join crm.keys(input) k using(kind,value);
  if matches is not null then
    if actor.role = 'marketing' then return 'submitted'; end if;
    insert into crm.conflicts(team,actor,candidate_ids,submitted)
      values(actor.team,actor.uid,matches,input);
    return 'review';
  end if;
  select exists(select 1 from crm.opt_out o join crm.keys(input) k using(kind,value)) into restricted;
  insert into crm.candidates(name,team,submitted_by,fields,contact_status,restriction)
    values (name,actor.team,actor.uid,crm.profile_fields(input),
      case when restricted then 'Do Not Call' when source_kind = 'manual' then 'Not Called'
      when input->>'contact_status' in ('Not Answered','Busy','Callback Requested','Interested','Not Interested','Not Looking for Job','Wrong Number','Do Not Call')
      then input->>'contact_status' else 'Status Unknown' end,
      case when restricted or input->>'contact_status' = 'Do Not Call' then 'Do Not Call' else 'Available' end) returning id into target;
  insert into crm.contact_keys select k.kind,k.value,target from crm.keys(input) k;
  if input->>'contact_status' = 'Do Not Call' then
    insert into crm.opt_out select * from crm.keys(input) on conflict do nothing;
  end if;
  insert into crm.sources(kind,source_id,candidate_id) values(source_kind,source_key,target);
  insert into crm.audit(actor,action,subject) values(actor.uid,'create',target);
  return case when actor.role = 'marketing' then 'submitted' else 'created' end;
end;
$$;

create function crm.visible(actor crm.members, c crm.candidates) returns boolean
language sql stable as $$
  select actor.role = 'management'
    or (actor.role = 'leader' and c.team = actor.team)
    or (actor.role = 'marketing' and c.submitted_by = actor.uid)
    or (actor.role = 'recruiter' and exists (
      select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=actor.uid and a.ended_at is null
    ));
$$;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller crm.members;
  candidate crm.candidates;
  lead boolean;
  result jsonb;
  target uuid;
  query_phone_match uuid;
  query_email_match uuid;
  requested text;
  batch crm.imports;
  line jsonb;
  line_no integer;
  outcome text;
  stored_fingerprint text;
  match crm.conflicts;
begin
  select * into caller from crm.members where uid=actor_uid and active;
  if not found then raise insufficient_privilege; end if;
  lead := caller.role in ('management','leader');
  if operation = 'session' then return jsonb_build_object('role',caller.role,'label',caller.label); end if;
  if operation = 'create' and (lead or caller.role='marketing') then
    return to_jsonb(crm.ingest(caller,input,'manual',gen_random_uuid()::text));
  end if;

  if operation in ('list','dashboard') then
    if operation = 'dashboard' then
      select jsonb_build_object(
        'total',count(*),'fresh',count(*) filter(where c.contact_status='Not Called' and c.restriction='Available' and c.ownership <> 'On Hold'
          and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))),
        'contacted',count(*) filter(where c.contact_status not in ('Not Called','Status Unknown')),
        'unknown',count(*) filter(where c.contact_status='Status Unknown'),
        'assigned',count(a.id),'unassigned',count(*)-count(a.id),
        'restricted',count(*) filter(where c.restriction <> 'Available'),
        'conflicts',case when lead then (select count(*) from crm.conflicts f where f.resolution is null and (caller.role='management' or f.team=caller.team)) else 0 end,
        'allocation',coalesce((select jsonb_agg(x) from (
          select m.label,count(*) from crm.assignments a2 join crm.members m on m.uid=a2.recruiter
          join crm.candidates c2 on c2.id=a2.candidate_id
          where a2.ended_at is null and crm.visible(caller,c2) group by m.uid,m.label order by m.label
        ) x),'[]'::jsonb)
      ) into result from crm.candidates c left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
      where crm.visible(caller,c);
      return result;
    end if;
    select k.candidate_id into query_phone_match from crm.contact_keys k where k.kind='phone' and k.value=crm.phone(input->>'q');
    select k.candidate_id into query_email_match from crm.contact_keys k where k.kind='email' and k.value=crm.email(input->>'q');
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]') into result from (
      select c.id,c.name,c.contact_status,c.restriction,c.ownership,c.created_at,c.fields->>'city' city,a.recruiter
      from crm.candidates c left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
      where crm.visible(caller,c)
        and (input->>'mine' is distinct from 'true' or a.recruiter=caller.uid)
        and (nullif(input->>'q','') is null or c.id=query_phone_match or c.id=query_email_match
          or strpos(lower(c.name),lower(input->>'q'))>0)
        and (nullif(input->>'status','') is null or c.contact_status=input->>'status')
        and (nullif(input->>'city','') is null or lower(c.fields->>'city')=lower(input->>'city'))
        and (nullif(input->>'qualification','') is null or lower(c.fields->>'qualification')=lower(input->>'qualification'))
        and (nullif(input->>'experience','') is null or lower(c.fields->>'experience')=lower(input->>'experience'))
        and (nullif(input->>'recruiter','') is null or a.recruiter=input->>'recruiter')
        and (nullif(input->>'source','') is null or exists(select 1 from crm.sources s where s.candidate_id=c.id and s.kind=input->>'source'))
        and (nullif(input->>'application_status','') is null or exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status=input->>'application_status'))
        and (nullif(input->>'added_from','') is null or c.created_at >= (input->>'added_from')::date)
        and (nullif(input->>'after','') is null or (c.created_at,c.id) < ((input->>'after')::timestamptz,(input->>'after_id')::uuid))
      order by c.created_at desc,c.id desc limit 25
    ) x;
    return result;
  end if;

  if operation in ('detail','status','assign','update','application_status','restriction','ownership') then
    select * into candidate from crm.candidates c where c.id=(input->>'id')::uuid and crm.visible(caller,c) for update;
    if not found then raise insufficient_privilege; end if;
    target := candidate.id;
    if operation='detail' then
      return to_jsonb(candidate) || jsonb_build_object(
        'contacts',case when caller.role='marketing' then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('kind',k.kind,'value',k.value)) from crm.contact_keys k where k.candidate_id=target),'[]') end,
        'sources',coalesce((select jsonb_agg(jsonb_build_object('kind',s.kind,'created_at',s.created_at)) from crm.sources s where s.candidate_id=target),'[]'),
        'assignments',case when caller.role='marketing' then '[]'::jsonb else coalesce((select jsonb_agg(to_jsonb(a) order by a.started_at desc) from crm.assignments a where a.candidate_id=target),'[]') end,
        'applications',case when caller.role='marketing' then '[]'::jsonb else coalesce((select jsonb_agg(to_jsonb(s)) from crm.application_status s where s.candidate_id=target),'[]') end);
    end if;
    if caller.role='marketing' then raise insufficient_privilege; end if;
    if operation='assign' then
      if not lead or candidate.restriction <> 'Available' or length(trim(coalesce(input->>'reason',''))) not between 1 and 300
      or not exists(select 1 from crm.members m where m.uid=input->>'recruiter' and m.active and m.role='recruiter' and m.team=candidate.team)
      then raise insufficient_privilege; end if;
      if exists(select 1 from crm.assignments a where a.candidate_id=target and a.ended_at is null)
        and input->>'reassign' is distinct from 'true' then return '"already assigned"'; end if;
      update crm.assignments set ended_at=now(),ended_reason=input->>'reason' where candidate_id=target and ended_at is null;
      insert into crm.assignments(candidate_id,recruiter,actor,reason) values(target,input->>'recruiter',caller.uid,input->>'reason');
      update crm.candidates set ownership='Assigned' where id=target;
    elsif operation='ownership' then
      requested := input->>'ownership';
      if not lead or requested not in ('On Hold','Released') or length(trim(coalesce(input->>'reason',''))) not between 1 and 300
      then raise insufficient_privilege; end if;
      update crm.assignments set ended_at=now(),ended_reason=input->>'reason' where candidate_id=target and ended_at is null;
      update crm.candidates set ownership=requested where id=target;
    elsif operation='restriction' then
      requested := input->>'restriction';
      if not lead or candidate.restriction='Do Not Call'
        or requested not in ('Available','Temporarily Restricted','Follow-up Only')
        or (requested <> 'Available' and length(trim(coalesce(input->>'reason',''))) not between 1 and 300)
      then raise insufficient_privilege; end if;
      update crm.candidates set restriction=requested,restriction_reason=nullif(left(trim(input->>'reason'),300),'') where id=target;
    elsif operation='status' then
      requested := input->>'status';
      if (candidate.restriction='Do Not Call' and requested is distinct from 'Do Not Call')
        or (candidate.restriction='Temporarily Restricted' and not lead)
        or (requested='Not Called' and candidate.contact_status <> 'Not Called') then raise insufficient_privilege; end if;
      if requested='Do Not Call' then
        insert into crm.opt_out select k.kind,k.value from crm.contact_keys k where k.candidate_id=target on conflict do nothing;
      end if;
      update crm.candidates set contact_status=requested,
        restriction=case when requested='Do Not Call' then requested else restriction end,
        restriction_reason=case when requested='Do Not Call' then 'Candidate opted out' else restriction_reason end
      where id=target;
    elsif operation='update' then
      update crm.candidates set fields=fields || crm.profile_fields(input) where id=target;
    else
      update crm.application_status set status=input->>'status' where candidate_id=target and application_id=(input->>'application')::uuid;
      if not found then raise insufficient_privilege; end if;
    end if;
    update crm.candidates set updated_at=now() where id=target;
    insert into crm.audit(actor,action,subject) values(caller.uid,operation,target);
    return '"saved"';
  end if;

  if operation='recruiters' and lead then
    select coalesce(jsonb_agg(jsonb_build_object('uid',uid,'label',label,'team',team) order by label),'[]')
      into result from crm.members m where m.role='recruiter' and m.active and (caller.role='management' or m.team=caller.team);
    return result;
  end if;
  if operation='members' and caller.role='management' then
    return (select coalesce(jsonb_agg(to_jsonb(m) order by m.label),'[]') from crm.members m);
  end if;
  if operation='member_state' and caller.role='management' then
    if input->>'uid'=caller.uid or jsonb_typeof(input->'active') is distinct from 'boolean'
    then raise insufficient_privilege; end if;
    update crm.members set active=(input->>'active')::boolean where uid=input->>'uid' and role <> 'management';
    if not found then raise insufficient_privilege; end if;
    insert into crm.audit(actor,action) values(caller.uid,case when (input->>'active')::boolean then 'enable membership' else 'disable membership' end);
    return '"saved"';
  end if;
  if operation='audit' and caller.role='management' then
    return (select coalesce(jsonb_agg(to_jsonb(a) order by id desc),'[]') from (select * from crm.audit order by id desc limit 100) a);
  end if;

  if operation='conflicts' and lead then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'created_at',f.created_at,
      'matches',cardinality(f.candidate_ids),
      'proposed_name',left(f.submitted->>'name',160),
      'candidate_ids',coalesce((select jsonb_agg(c.id order by c.id) from crm.candidates c
        where c.id=any(f.candidate_ids) and crm.visible(caller,c)),'[]'::jsonb),
      'resolution',f.resolution) order by f.created_at desc),'[]')
      from (select * from crm.conflicts where caller.role='management' or team=caller.team order by created_at desc limit 100) f);
  end if;
  if operation='resolve' and lead then
    select * into match from crm.conflicts f where f.id=(input->>'id')::uuid
      and f.resolution is null and (caller.role='management' or f.team=caller.team) for update;
    if not found then raise insufficient_privilege; end if;
    if input->>'resolution'='source link' then
      target := (input->>'candidate')::uuid;
      if not target=any(match.candidate_ids) or not exists(select 1 from crm.candidates c where c.id=target and crm.visible(caller,c))
      then raise insufficient_privilege; end if;
      insert into crm.sources(kind,source_id,candidate_id) values('reviewed',match.id::text,target);
    elsif input->>'resolution' is distinct from 'dismissed' then raise insufficient_privilege; end if;
    update crm.conflicts set resolution=input->>'resolution',resolved_at=now() where id=match.id;
    insert into crm.audit(actor,action,subject) values(caller.uid,'resolve conflict',match.id);
    return '"saved"';
  end if;

  if operation='preview' and lead then
    if jsonb_typeof(input->'rows') is distinct from 'array' or jsonb_array_length(input->'rows')>50 then raise insufficient_privilege; end if;
    return (select coalesce(jsonb_agg(case
      when not crm.valid_candidate(x) then 'invalid'
      when exists(select 1 from crm.keys(x) k join crm.contact_keys c using(kind,value)) then 'review'
      else 'valid' end),'[]') from jsonb_array_elements(input->'rows') x);
  end if;
  if operation='import' and lead then
    target := (input->>'batch')::uuid;
    if jsonb_typeof(input->'rows') is distinct from 'array' or jsonb_array_length(input->'rows') not between 1 and 50
      or nullif(input->>'offset','') is null or (input->>'offset')::integer < 0 then raise insufficient_privilege; end if;
    insert into crm.imports(id,actor,team,filename,total)
      values(target,caller.uid,caller.team,left(input->>'filename',180),(input->>'total')::integer) on conflict do nothing;
    select * into batch from crm.imports where id=target and crm.imports.actor=actor_uid for update;
    if not found or batch.total <> (input->>'total')::integer
      or (input->>'offset')::integer+jsonb_array_length(input->'rows')>batch.total then raise insufficient_privilege; end if;
    -- Serialize import batches before contact locks to avoid cross-batch lock cycles.
    perform pg_advisory_xact_lock(921713651);
    line_no := (input->>'offset')::integer;
    result := '[]';
    for line in select * from jsonb_array_elements(input->'rows') loop
      line_no := line_no+1;
      select r.outcome,r.fingerprint into outcome,stored_fingerprint from crm.import_rows r where r.batch=target and r.row_number=line_no;
      if not found then
        outcome := crm.ingest(caller,line,'import',target::text||':'||line_no);
        insert into crm.import_rows values(target,line_no,outcome,md5(line::text));
      elsif stored_fingerprint <> md5(line::text) then
        raise invalid_parameter_value;
      end if;
      result := result || jsonb_build_array(outcome);
    end loop;
    return result;
  end if;
  if operation='imports' and lead then
    return (select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('outcomes',
      (select coalesce(jsonb_agg(jsonb_build_object('row',r.row_number,'outcome',r.outcome) order by r.row_number),'[]')
       from crm.import_rows r where r.batch=i.id)) order by i.created_at desc),'[]')
      from (select * from crm.imports where caller.role='management' or team=caller.team order by created_at desc limit 20) i);
  end if;
  raise insufficient_privilege;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
