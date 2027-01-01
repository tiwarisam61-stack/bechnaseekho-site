-- Add Joined Candidate must not make a new lead to call.
-- 1. A person who is already in the CRM is added to Joined Candidates with their own record. Before, this opened a
--    duplicate review, which also stopped calls to that lead, and they never reached the joined list.
-- 2. Joined people have the lead status Joined, and automatic calling, hiring groups and Untouched leads leave them out.
--    A recruiter can still call them by hand, for joining follow-ups.

create function crm.is_joined(target uuid) returns boolean
language plpgsql stable set search_path='' as $$
begin
  return exists(select 1 from crm.joined_candidate_entries e where e.candidate_id=target and e.removed_at is null)
    or exists(select 1 from crm.recruitment_interviews i where i.candidate_id=target and i.joined_on is not null);
end;
$$;

alter function crm.lead_stage(uuid) rename to lead_stage_from_calls;
create function crm.lead_stage(target uuid) returns text
language plpgsql stable cost 1000 set search_path='' as $$
begin
  if crm.is_joined(target) then return 'Joined'; end if;
  return crm.lead_stage_from_calls(target);
end;
$$;
revoke all on function crm.is_joined(uuid),crm.lead_stage(uuid),crm.lead_stage_from_calls(uuid) from public,anon,authenticated,service_role;

do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    ['crm.callable_lead(crm.candidates,boolean)','select crm.active_lead(c.id)','select crm.active_lead(c.id) and (allow_early_callback or not crm.is_joined(c.id))'],
    ['crm.hiring_allocate(uuid)','or not crm.active_lead(c.id)','or not crm.active_lead(c.id) or crm.is_joined(c.id)'],
    ['crm.untouched_leads(crm.members,jsonb)',$p$and c.restriction<>'Do Not Call' and crm.active_lead(c.id)$p$,$p$and c.restriction<>'Do Not Call' and crm.active_lead(c.id) and not crm.is_joined(c.id)$p$]
  ] loop
    definition := pg_get_functiondef(change[1]::regprocedure);
    if (length(definition)-length(replace(definition,change[2],'')))/length(change[2]) <> 1 then
      raise exception 'Unexpected definition of %',change[1]; end if;
    execute replace(definition,change[2],change[3]);
  end loop;
end;
$migration$;

create or replace function crm.management_joined_entry_create(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  interviewed date := crm.joined_entry_date(input->>'interview_date', false);
  joined date := crm.joined_entry_date(input->>'joined_on', true);
  joining date := crm.joined_entry_date(input->>'joining_date', false);
  placed_by text := nullif(btrim(coalesce(input->>'recruiter_uid','')),'');
  employer text := nullif(btrim(coalesce(input->>'company','')),'');
  details jsonb := jsonb_strip_nulls(jsonb_build_object(
    'name', input->>'name', 'phone', input->>'phone', 'email', input->>'email',
    'city', input->>'city', 'current_salary', input->>'current_salary', 'joining_status', 'Joined'));
  source_key text := gen_random_uuid()::text;
  outcome text := 'existing';
  matches uuid[];
  candidate uuid;
  key record;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if joined > today or interviewed > joined then raise invalid_parameter_value; end if;
  if employer is not null and length(employer) > 120 then raise invalid_parameter_value; end if;
  if placed_by is null or not exists (
    select 1 from crm.members m where m.uid=placed_by and m.role='recruiter' and m.active
  ) then raise invalid_parameter_value; end if;
  if not crm.valid_candidate(details) then return jsonb_build_object('outcome','invalid'); end if;

  -- The same locks crm.ingest takes, so a lead added at this moment is seen.
  for key in select * from crm.keys(details) order by kind,value loop
    perform pg_advisory_xact_lock(hashtextextended(key.kind || ':' || key.value,1));
  end loop;
  select array_agg(distinct c.candidate_id) into matches from crm.contact_keys c join crm.keys(details) k using(kind,value);
  if cardinality(matches) > 1 then return jsonb_build_object('outcome','several'); end if;
  if matches is null then
    outcome := crm.ingest(caller, details, 'manual', source_key);
    if outcome <> 'created' then return jsonb_build_object('outcome', outcome); end if;
    select s.candidate_id into strict candidate from crm.sources s where s.kind='manual' and s.source_id=source_key;
  else
    candidate := matches[1];
    perform 1 from crm.candidates c where c.id=candidate for update;
    if crm.is_joined(candidate) then outcome := 'already_joined';
    else
      -- Their saved details stay as they are.
      update crm.candidates c set fields=c.fields||'{"joining_status":"Joined"}'::jsonb,updated_at=clock_timestamp() where c.id=candidate;
    end if;
  end if;
  if outcome <> 'already_joined' then
    insert into crm.joined_candidate_entries(candidate_id,interview_date,joined_on,joining_date,created_by,recruiter_uid,company)
      values(candidate,interviewed,joined,joining,caller.uid,placed_by,employer)
      -- Removed from Joined Candidates earlier; the removal record keeps the old entry.
      on conflict (candidate_id) do update set interview_date=excluded.interview_date,joined_on=excluded.joined_on,joining_date=excluded.joining_date,
        created_by=excluded.created_by,created_at=now(),recruiter_uid=excluded.recruiter_uid,company=excluded.company,removed_at=null,removed_by=null;
    insert into crm.audit(actor,action,subject) values(caller.uid,'add joined candidate',candidate);
  end if;
  return jsonb_build_object('outcome', outcome, 'candidate_id', candidate,
    'customer_id', (select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=candidate),
    'candidate_name', (select c.name from crm.candidates c where c.id=candidate));
end;
$$;
revoke all on function crm.management_joined_entry_create(crm.members,jsonb) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
