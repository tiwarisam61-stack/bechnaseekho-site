-- Management can record a candidate who has already joined, with interview, joined and joining dates.
-- The lead is created through crm.ingest, so duplicate review, Do Not Call and contact validation still apply.
-- The joined-candidates list keeps whatever the previous careersync_crm returns and adds these entries,
-- so this migration does not depend on the exact body of earlier joined-candidate migrations.

create table crm.joined_candidate_entries (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null unique references crm.candidates(id) on delete cascade,
  interview_date date,
  joined_on date not null,
  joining_date date,
  created_by text not null references crm.members(uid),
  created_at timestamptz not null default now(),
  check (interview_date is null or interview_date <= joined_on)
);
alter table crm.joined_candidate_entries enable row level security;
revoke all on crm.joined_candidate_entries from public,anon,authenticated,service_role;
create index joined_candidate_entries_recent on crm.joined_candidate_entries(joined_on desc,id desc);

create function crm.joined_entry_date(raw text, required boolean) returns date
language plpgsql immutable set search_path='' as $$
begin
  if nullif(btrim(coalesce(raw,'')),'') is null then
    if required then raise invalid_parameter_value; end if;
    return null;
  end if;
  if btrim(raw) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise invalid_parameter_value; end if;
  return btrim(raw)::date;
exception when datetime_field_overflow or invalid_datetime_format then
  raise invalid_parameter_value;
end;
$$;
revoke all on function crm.joined_entry_date(text,boolean) from public,anon,authenticated,service_role;

create function crm.management_joined_entry_create(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  interviewed date := crm.joined_entry_date(input->>'interview_date', false);
  joined date := crm.joined_entry_date(input->>'joined_on', true);
  joining date := crm.joined_entry_date(input->>'joining_date', false);
  source_key text := gen_random_uuid()::text;
  outcome text;
  candidate uuid;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if joined > today or interviewed > joined then raise invalid_parameter_value; end if;
  outcome := crm.ingest(caller, jsonb_strip_nulls(jsonb_build_object(
    'name', input->>'name', 'phone', input->>'phone', 'email', input->>'email',
    'city', input->>'city', 'current_salary', input->>'current_salary', 'joining_status', 'Joined'
  )), 'manual', source_key);
  if outcome <> 'created' then return jsonb_build_object('outcome', outcome); end if;
  select s.candidate_id into strict candidate from crm.sources s where s.kind='manual' and s.source_id=source_key;
  insert into crm.joined_candidate_entries(candidate_id,interview_date,joined_on,joining_date,created_by)
    values(candidate,interviewed,joined,joining,caller.uid);
  insert into crm.audit(actor,action,subject) values(caller.uid,'add joined candidate',candidate);
  return jsonb_build_object('outcome', outcome, 'candidate_id', candidate,
    'customer_id', (select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=candidate));
end;
$$;
revoke all on function crm.management_joined_entry_create(crm.members,jsonb) from public,anon,authenticated,service_role;

create function crm.management_joined_entries(caller crm.members, input jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sort_day desc,entry.id desc),'[]'::jsonb) from (
    select e.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,
      null::text as company,null::text as role_title,e.joined_on,e.joined_on as sort_day,false as credited,true as can_open,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1) as mobile,
      (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='email' order by k.value limit 1) as email,
      c.fields->>'city' as city,c.fields->>'current_salary' as salary,e.interview_date,e.joining_date,
      true as management_entry
    from crm.joined_candidate_entries e join crm.candidates c on c.id=e.candidate_id
    where caller.role in ('management','recruiter') and crm.visible(caller,c)
      and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
      and (input->>'cursor_date' is null or (e.joined_on,e.id) < ((input->>'cursor_date')::date,(input->>'cursor_id')::uuid))
    order by e.joined_on desc,e.id desc limit 25
  ) entry;
$$;
revoke all on function crm.management_joined_entries(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_joined_entries;
alter function public.careersync_crm_before_joined_entries(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_joined_entries(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  earlier jsonb;
begin
  if operation not in ('phase2_joined_candidate_create','phase2_joined_candidates') then
    return crm.careersync_crm_before_joined_entries(actor_uid,operation,input);
  end if;
  select * into caller from crm.members m where m.uid=actor_uid and m.active;
  if not found then raise insufficient_privilege; end if;
  if operation='phase2_joined_candidate_create' then
    return crm.management_joined_entry_create(caller,input);
  end if;
  begin
    earlier := crm.careersync_crm_before_joined_entries(actor_uid,operation,input);
  exception when insufficient_privilege then
    if caller.role <> 'management' then raise; end if;
    earlier := '[]'::jsonb;
  end;
  return coalesce((select jsonb_agg(merged.item order by (merged.item->>'sort_day')::date desc,(merged.item->>'id')::uuid desc) from (
    select entries.item from jsonb_array_elements(coalesce(earlier,'[]'::jsonb) || crm.management_joined_entries(caller,input)) as entries(item)
    order by (entries.item->>'sort_day')::date desc,(entries.item->>'id')::uuid desc limit 25
  ) merged),'[]'::jsonb);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
