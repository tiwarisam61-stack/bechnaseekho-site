-- Management names the recruiter who placed a joined candidate.
-- The recruiter is stored on the joined entry and shown in the Joined Candidates list.
-- This records attribution only: it does not assign the lead, change who can see it, or credit an incentive.

alter table crm.joined_candidate_entries add column recruiter_uid text references crm.members(uid);
create index joined_candidate_entries_recruiter on crm.joined_candidate_entries(recruiter_uid);

create or replace function crm.management_joined_entry_create(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  interviewed date := crm.joined_entry_date(input->>'interview_date', false);
  joined date := crm.joined_entry_date(input->>'joined_on', true);
  joining date := crm.joined_entry_date(input->>'joining_date', false);
  placed_by text := nullif(btrim(coalesce(input->>'recruiter_uid','')),'');
  source_key text := gen_random_uuid()::text;
  outcome text;
  candidate uuid;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if joined > today or interviewed > joined then raise invalid_parameter_value; end if;
  if placed_by is null or not exists (
    select 1 from crm.members m where m.uid=placed_by and m.role='recruiter' and m.active
  ) then raise invalid_parameter_value; end if;
  outcome := crm.ingest(caller, jsonb_strip_nulls(jsonb_build_object(
    'name', input->>'name', 'phone', input->>'phone', 'email', input->>'email',
    'city', input->>'city', 'current_salary', input->>'current_salary', 'joining_status', 'Joined'
  )), 'manual', source_key);
  if outcome <> 'created' then return jsonb_build_object('outcome', outcome); end if;
  select s.candidate_id into strict candidate from crm.sources s where s.kind='manual' and s.source_id=source_key;
  insert into crm.joined_candidate_entries(candidate_id,interview_date,joined_on,joining_date,created_by,recruiter_uid)
    values(candidate,interviewed,joined,joining,caller.uid,placed_by);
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
      null::text as company,null::text as role_title,e.joined_on,e.joined_on as sort_day,false as credited,true as can_open,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1) as mobile,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='email' order by k.value limit 1) as email,
      c.fields->>'city' as city,c.fields->>'current_salary' as salary,e.interview_date,e.joining_date,
      r.label as recruiter,
      true as management_entry
    from crm.joined_candidate_entries e join crm.candidates c on c.id=e.candidate_id
      left join crm.members r on r.uid=e.recruiter_uid
    where caller.role in ('management','recruiter') and crm.visible(caller,c)
      and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
      and (input->>'cursor_date' is null or (e.joined_on,e.id) < ((input->>'cursor_date')::date,(input->>'cursor_id')::uuid))
    order by e.joined_on desc,e.id desc limit 25
  ) entry;
$$;
revoke all on function crm.management_joined_entries(crm.members,jsonb) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
