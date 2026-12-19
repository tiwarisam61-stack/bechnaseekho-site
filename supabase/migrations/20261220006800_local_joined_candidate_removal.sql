-- Management can remove a candidate from Joined Candidates without deleting anything.
-- The joined entry is kept and marked removed, so the list hides it and it can be restored later.
-- The candidate, profile, assignments, team-leader handoffs, calls, comments, interviews and resumes are not touched.
-- Each removal writes a detail record (company, recruiter, team leader, previous status, reason) and a crm.audit row.
-- Also stores the company Management picks on Add Joined Candidate, which was not saved before.

alter table crm.joined_candidate_entries
  add column if not exists company text check (company is null or length(btrim(company)) between 1 and 120),
  add column removed_at timestamptz,
  add column removed_by text references crm.members(uid),
  add check ((removed_at is null) = (removed_by is null));

create table crm.joined_candidate_removals (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references crm.joined_candidate_entries(id) on delete cascade,
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  removed_by text not null references crm.members(uid),
  removed_at timestamptz not null default clock_timestamp(),
  previous_joined_status text,
  company text,
  recruiter_uid text,
  recruiter_label text,
  team_leader_uid text,
  team_leader_label text,
  reason text check (reason is null or length(reason) between 1 and 300),
  entry_snapshot jsonb not null
);
alter table crm.joined_candidate_removals enable row level security;
revoke all on crm.joined_candidate_removals from public,anon,authenticated,service_role;
create index joined_candidate_removals_candidate on crm.joined_candidate_removals(candidate_id,removed_at desc);

create or replace function crm.management_joined_entry_create(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  interviewed date := crm.joined_entry_date(input->>'interview_date', false);
  joined date := crm.joined_entry_date(input->>'joined_on', true);
  joining date := crm.joined_entry_date(input->>'joining_date', false);
  placed_by text := nullif(btrim(coalesce(input->>'recruiter_uid','')),'');
  employer text := nullif(btrim(coalesce(input->>'company','')),'');
  source_key text := gen_random_uuid()::text;
  outcome text;
  candidate uuid;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if joined > today or interviewed > joined then raise invalid_parameter_value; end if;
  if employer is not null and length(employer) > 120 then raise invalid_parameter_value; end if;
  if placed_by is null or not exists (
    select 1 from crm.members m where m.uid=placed_by and m.role='recruiter' and m.active
  ) then raise invalid_parameter_value; end if;
  outcome := crm.ingest(caller, jsonb_strip_nulls(jsonb_build_object(
    'name', input->>'name', 'phone', input->>'phone', 'email', input->>'email',
    'city', input->>'city', 'current_salary', input->>'current_salary', 'joining_status', 'Joined'
  )), 'manual', source_key);
  if outcome <> 'created' then return jsonb_build_object('outcome', outcome); end if;
  select s.candidate_id into strict candidate from crm.sources s where s.kind='manual' and s.source_id=source_key;
  insert into crm.joined_candidate_entries(candidate_id,interview_date,joined_on,joining_date,created_by,recruiter_uid,company)
    values(candidate,interviewed,joined,joining,caller.uid,placed_by,employer);
  insert into crm.audit(actor,action,subject) values(caller.uid,'add joined candidate',candidate);
  return jsonb_build_object('outcome', outcome, 'candidate_id', candidate,
    'customer_id', (select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=candidate));
end;
$$;
revoke all on function crm.management_joined_entry_create(crm.members,jsonb) from public,anon,authenticated,service_role;

create or replace function crm.management_joined_entries(caller crm.members, input jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sort_day desc,entry.id desc),'[]'::jsonb) from (
    select e.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,
      e.company,null::text as role_title,e.joined_on,e.joined_on as sort_day,false as credited,true as can_open,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1) as mobile,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='email' order by k.value limit 1) as email,
      c.fields->>'city' as city,c.fields->>'current_salary' as salary,e.interview_date,e.joining_date,
      r.label as recruiter,
      true as management_entry
    from crm.joined_candidate_entries e join crm.candidates c on c.id=e.candidate_id
      left join crm.members r on r.uid=e.recruiter_uid
    where caller.role in ('management','recruiter') and crm.visible(caller,c) and e.removed_at is null
      and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
      and (input->>'cursor_date' is null or (e.joined_on,e.id) < ((input->>'cursor_date')::date,(input->>'cursor_id')::uuid))
    order by e.joined_on desc,e.id desc limit 25
  ) entry;
$$;
revoke all on function crm.management_joined_entries(crm.members,jsonb) from public,anon,authenticated,service_role;

create function crm.phase2_joined_candidate_remove(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  raw_id text := btrim(coalesce(input->>'candidate_id',''));
  why text := nullif(btrim(coalesce(input->>'reason','')),'');
  target crm.candidates;
  entry crm.joined_candidate_entries;
  leader_uid text;
  leader_label text;
  removal uuid;
begin
  if caller.role <> 'management' or not caller.active then raise insufficient_privilege; end if;
  if raw_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or (why is not null and length(why) > 300) then raise invalid_parameter_value; end if;
  select * into target from crm.candidates c where c.id=raw_id::uuid;
  if not found then raise invalid_parameter_value; end if;
  select * into entry from crm.joined_candidate_entries e
    where e.candidate_id=target.id and e.removed_at is null for update;
  if not found then return jsonb_build_object('outcome','not_joined'); end if;
  select h.leader_uid,m.label into leader_uid,leader_label
    from crm.team_handoffs h join crm.members m on m.uid=h.leader_uid
    where h.candidate_id=target.id and h.ended_at is null;
  update crm.joined_candidate_entries set removed_at=clock_timestamp(),removed_by=caller.uid where id=entry.id;
  insert into crm.joined_candidate_removals(entry_id,candidate_id,removed_by,previous_joined_status,company,
      recruiter_uid,recruiter_label,team_leader_uid,team_leader_label,reason,entry_snapshot)
    values(entry.id,target.id,caller.uid,coalesce(target.fields->>'joining_status','Joined'),entry.company,
      entry.recruiter_uid,(select m.label from crm.members m where m.uid=entry.recruiter_uid),
      leader_uid,leader_label,why,to_jsonb(entry))
    returning id into removal;
  insert into crm.audit(actor,action,subject) values(caller.uid,'remove joined candidate',target.id);
  return jsonb_build_object('outcome','removed','candidate_id',target.id,'removal_id',removal);
end;
$$;
revoke all on function crm.phase2_joined_candidate_remove(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_joined_removal;
alter function public.careersync_crm_before_joined_removal(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_joined_removal(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
begin
  if operation <> 'phase2_joined_candidate_remove' then
    return crm.careersync_crm_before_joined_removal(actor_uid,operation,input);
  end if;
  select * into caller from crm.members m where m.uid=actor_uid and m.active;
  if not found then raise insufficient_privilege; end if;
  return crm.phase2_joined_candidate_remove(caller,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
