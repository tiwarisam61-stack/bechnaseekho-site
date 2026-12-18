-- Isolated staging only. Reuse the individual handoff and assignment rules for each selected lead.
create function crm.bulk_assign_leads(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target crm.members;
  candidate crm.candidates;
  lead_id uuid;
  destination text := input->>'destination';
  rationale text := trim(input->>'reason');
  fields jsonb;
  outcome jsonb;
  assigned integer := 0;
  unchanged integer := 0;
  blocked integer := 0;
begin
  if caller.role not in ('management','leader') then raise insufficient_privilege; end if;
  if jsonb_typeof(input->'ids') is distinct from 'array'
     or coalesce(length(rationale),0) not between 1 and 300
  then raise invalid_parameter_value; end if;
  if jsonb_array_length(input->'ids') not between 1 and 25 then raise invalid_parameter_value; end if;

  if caller.role='management' then
    target := crm.pilot_member(destination);
    if target.role <> 'leader' then raise insufficient_privilege; end if;
  else
    select * into target from crm.members
      where uid=destination and role='recruiter' and active and team=caller.team;
    if not found then raise insufficient_privilege; end if;
  end if;

  for lead_id in (select distinct value::uuid from jsonb_array_elements_text(input->'ids') order by 1)
  loop
    select * into candidate from crm.candidates c
      where c.id=lead_id and crm.visible(caller,c) and c.restriction='Available' and c.ownership<>'On Hold'
      for update;
    if not found then
      blocked := blocked+1;
      continue;
    end if;

    fields := jsonb_build_object('id',lead_id,'reason',rationale,'reassign',input->>'reassign'='true');
    if caller.role='management' then
      if exists(select 1 from crm.team_handoffs h where h.candidate_id=lead_id and h.leader_uid=destination and h.ended_at is null) then
        unchanged := unchanged+1;
        continue;
      end if;
      outcome := crm.route_to_leader(caller,fields || jsonb_build_object('leader',destination));
    else
      if exists(select 1 from crm.assignments a where a.candidate_id=lead_id and a.recruiter=destination and a.ended_at is null) then
        unchanged := unchanged+1;
        continue;
      end if;
      outcome := crm.careersync_crm(caller.uid,'assign',fields || jsonb_build_object('recruiter',destination));
    end if;
    if outcome='"saved"'::jsonb then assigned := assigned+1;
    elsif outcome='"already assigned"'::jsonb then unchanged := unchanged+1;
    else raise invalid_parameter_value;
    end if;
  end loop;
  return jsonb_build_object('assigned',assigned,'unchanged',unchanged,'blocked',blocked);
end;
$$;
revoke all on function crm.bulk_assign_leads(crm.members,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_bulk_assign;
alter function public.careersync_crm_before_bulk_assign(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_bulk_assign(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='bulk_assign' then return crm.bulk_assign_leads(crm.pilot_member(actor_uid),input); end if;
  return crm.careersync_crm_before_bulk_assign(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
