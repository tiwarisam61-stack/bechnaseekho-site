alter table crm.candidates add column candidate_number numeric;

-- Retain the earliest occurrence of existing numeric CareerSync IDs.
with existing as (
  select id,created_at,
    substring(upper(btrim(fields->>'external_candidate_id')) from '^CS-([0-9]{1,12})$')::numeric as serial
  from crm.candidates
), unique_ids as (
  select distinct on (serial) id,serial from existing where serial>0
  order by serial,created_at,id
)
update crm.candidates c set candidate_number=x.serial from unique_ids x where c.id=x.id;

with pending as (
  select id,row_number() over (order by created_at,id) as ordinal
  from crm.candidates where candidate_number is null
), watermark as (
  select greatest((select last_number from crm.manual_lead_id_counter where singleton),
    coalesce(max(candidate_number),0)) as highest from crm.candidates
)
update crm.candidates c set candidate_number=watermark.highest+pending.ordinal
from pending cross join watermark where c.id=pending.id;

update crm.manual_lead_id_counter set last_number=greatest(last_number,
  coalesce((select max(candidate_number) from crm.candidates),0)) where singleton;
alter table crm.candidates alter column candidate_number set not null,
  add constraint crm_candidate_number_unique unique(candidate_number),
  add constraint crm_candidate_number_valid check(candidate_number>0 and candidate_number=trunc(candidate_number));

create function crm.candidate_code(number numeric) returns text
language sql immutable strict set search_path='' as $$
  select 'CS-'||lpad(number::text,greatest(6,length(number::text)),'0');
$$;
create function crm.assign_candidate_number() returns trigger
language plpgsql set search_path='' as $$
begin
  update crm.manual_lead_id_counter set last_number=last_number+1 where singleton
    returning last_number into strict new.candidate_number;
  return new;
end;
$$;
create trigger crm_candidate_number_on_insert before insert on crm.candidates
  for each row execute function crm.assign_candidate_number();
revoke all on function crm.candidate_code(numeric),crm.assign_candidate_number()
  from public,anon,authenticated,service_role;

create or replace function crm.matches_candidate_name_or_id(c crm.candidates, query text) returns boolean
language sql immutable set search_path='' as $$
  select strpos(lower(c.name),lower(trim(query)))>0
    or strpos(lower(c.id::text),lower(trim(query)))=1
    or strpos(lower(coalesce(c.fields->>'external_candidate_id','')),lower(trim(query)))>0
    or strpos(lower(crm.candidate_code(c.candidate_number)),lower(trim(query)))>0;
$$;

create or replace function crm.create_numbered_lead(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  source_key text := gen_random_uuid()::text;
  outcome text;
  candidate uuid;
  customer_id text;
begin
  if caller.role not in ('management','leader') then raise insufficient_privilege; end if;
  outcome := crm.ingest(caller,input-'external_candidate_id','manual',source_key);
  if outcome <> 'created' then return jsonb_build_object('outcome',outcome); end if;
  select c.id,crm.candidate_code(c.candidate_number) into strict candidate,customer_id
    from crm.sources s join crm.candidates c on c.id=s.candidate_id
    where s.kind='manual' and s.source_id=source_key;
  if caller.role='leader' then
    insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason)
      values(candidate,caller.uid,caller.uid,'Created by team leader');
    insert into crm.audit(actor,action,subject) values(caller.uid,'route new lead to creator team',candidate);
  end if;
  return jsonb_build_object('outcome',outcome,'candidate_id',candidate,'customer_id',customer_id);
end;
$$;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_candidate_numbers;
alter function public.careersync_crm_before_candidate_numbers(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_candidate_numbers(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  lookup text := upper(btrim(input->>'candidate_id'));
  target uuid;
begin
  if operation in ('phase3_test_approval_lookup','phase3_test_approval_save')
    and lookup ~ '^CS-[0-9]{1,24}$' then
    select id into target from crm.candidates where candidate_number=substring(lookup from 4)::numeric;
    if found then input := jsonb_set(input,'{candidate_id}',to_jsonb(target)); end if;
  end if;
  result := crm.careersync_crm_before_candidate_numbers(actor_uid,operation,input);
  if operation in ('detail','recruiter_queue') and result->>'id' is not null then
    return result || jsonb_build_object('candidate_code',(
      select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=(result->>'id')::uuid
    ));
  end if;
  if operation in ('list','incoming_leads','leader_recruiter_leads','archived_leads') and jsonb_typeof(result)='array' then
    return coalesce((
      select jsonb_agg(entry.row || jsonb_build_object('candidate_code',crm.candidate_code(c.candidate_number))
        order by entry.position)
      from jsonb_array_elements(result) with ordinality as entry(row,position)
      left join crm.candidates c on c.id=(entry.row->>'id')::uuid
    ),'[]'::jsonb);
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
