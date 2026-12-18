create table crm.manual_lead_id_counter (
  singleton boolean primary key default true check (singleton),
  last_number numeric not null default 0
);
insert into crm.manual_lead_id_counter default values;
alter table crm.manual_lead_id_counter enable row level security;
revoke all on crm.manual_lead_id_counter from public,anon,authenticated,service_role;

create function crm.create_numbered_lead(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  source_key text := gen_random_uuid()::text;
  outcome text;
  next_number numeric;
  customer_id text;
  candidate uuid;
begin
  if caller.role not in ('management','leader') then raise insufficient_privilege; end if;
  outcome := crm.ingest(caller,input-'external_candidate_id','manual',source_key);
  if outcome <> 'created' then return jsonb_build_object('outcome',outcome); end if;

  -- Serialize successful creations and keep the high-water mark after deletions.
  perform 1 from crm.manual_lead_id_counter where singleton for update;
  update crm.manual_lead_id_counter
    set last_number=greatest(last_number,coalesce((
      select max(substring(c.fields->>'external_candidate_id' from '(?i)^(?:CS-)?([0-9]+)$')::numeric)
      from crm.candidates c
    ),0))+1 where singleton returning last_number into strict next_number;
  customer_id := 'CS-' || lpad(next_number::text,greatest(6,length(next_number::text)),'0');
  select s.candidate_id into strict candidate from crm.sources s where s.kind='manual' and s.source_id=source_key;
  update crm.candidates set fields=fields || jsonb_build_object('external_candidate_id',customer_id) where id=candidate;
  if caller.role='leader' then
    insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason)
      values(candidate,caller.uid,caller.uid,'Created by team leader');
    insert into crm.audit(actor,action,subject) values(caller.uid,'route new lead to creator team',candidate);
  end if;
  return jsonb_build_object('outcome',outcome,'candidate_id',candidate,'customer_id',customer_id);
end;
$$;
revoke all on function crm.create_numbered_lead(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_numbered_leads;
alter function public.careersync_crm_before_numbered_leads(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_numbered_leads(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation='create_numbered_lead' then return crm.create_numbered_lead(actor_uid,input); end if;
  return crm.careersync_crm_before_numbered_leads(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
