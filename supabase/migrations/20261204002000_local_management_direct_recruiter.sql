-- Isolated staging only. Management can route a lead or assign it directly.
create function crm.management_direct_assignment(caller crm.members, operation text, input jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  active_mode text;
  recruiter crm.members;
  candidate crm.candidates;
  handoff_team text;
  handoff_id bigint;
  lead_ids jsonb;
  lead_id uuid;
  leader_uid text;
  leader_count bigint;
  outcome jsonb;
  assigned integer := 0;
  unchanged integer := 0;
  blocked integer := 0;
  rationale constant text := 'Assigned directly by management';
  replace_assignment boolean := coalesce(input->>'reassign'='true',false);
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  select mode into active_mode from crm.pilot_control where singleton;
  if operation='direct_recruiters' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('uid',m.uid,'label',m.label,'team',m.team) order by m.label,m.uid)
      from crm.members m where m.role='recruiter' and m.active and (
        active_mode='full' or (active_mode='selected' and exists (
          select 1 from crm.pilot_allowlist p where p.uid=m.uid and p.role=m.role
        ))
      )
    ),'[]'::jsonb);
  end if;
  recruiter := crm.pilot_member(input->>'destination');
  if recruiter.role <> 'recruiter' then raise insufficient_privilege; end if;
  lead_ids := case when operation='bulk_assign_direct' then input->'ids' else jsonb_build_array(input->>'id') end;
  if jsonb_typeof(lead_ids) is distinct from 'array' then raise invalid_parameter_value; end if;
  if jsonb_array_length(lead_ids) not between 1 and 25 then raise invalid_parameter_value; end if;

  for lead_id in (select distinct value::uuid from jsonb_array_elements_text(lead_ids) order by 1)
  loop
    select * into candidate from crm.candidates c
      where c.id=lead_id and crm.visible(caller,c) and c.restriction='Available' and c.ownership<>'On Hold'
      for update;
    if not found then
      if operation='assign_direct' then raise insufficient_privilege; end if;
      blocked := blocked+1;
      continue;
    end if;
    if exists(select 1 from crm.assignments a where a.candidate_id=lead_id and a.recruiter=recruiter.uid and a.ended_at is null) then
      unchanged := unchanged+1;
      continue;
    end if;
    select h.id,m.team into handoff_id,handoff_team from crm.team_handoffs h
      join crm.members m on m.uid=h.leader_uid where h.candidate_id=lead_id and h.ended_at is null;
    if not replace_assignment and (
      (handoff_id is not null and handoff_team <> recruiter.team)
      or exists(select 1 from crm.assignments a where a.candidate_id=lead_id and a.ended_at is null)
    ) then
      unchanged := unchanged+1;
      continue;
    end if;
    if handoff_id is not null and handoff_team <> recruiter.team then
      update crm.team_handoffs set ended_at=now() where id=handoff_id;
      handoff_id := null;
    end if;
    if handoff_id is null then
      select count(*),min(m.uid) into leader_count,leader_uid from crm.members m
        where m.role='leader' and m.active and m.team=recruiter.team and (
          active_mode='full' or (active_mode='selected' and exists(
            select 1 from crm.pilot_allowlist p where p.uid=m.uid and p.role=m.role
          ))
        );
      if leader_count=1 then
        insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason)
          values(lead_id,leader_uid,caller.uid,rationale);
        insert into crm.audit(actor,action,subject) values(caller.uid,'link direct assignment to team leader',lead_id);
      end if;
    end if;
    update crm.candidates set team=recruiter.team where id=lead_id;
    outcome := crm.careersync_crm(caller.uid,'assign',jsonb_build_object(
      'id',lead_id,'recruiter',recruiter.uid,'reason',rationale,'reassign',replace_assignment));
    if outcome is distinct from '"saved"'::jsonb then raise invalid_parameter_value; end if;
    assigned := assigned+1;
  end loop;
  if operation='assign_direct' then
    return to_jsonb(case when assigned=1 then 'saved' else 'already assigned' end);
  end if;
  return jsonb_build_object('assigned',assigned,'unchanged',unchanged,'blocked',blocked);
end;
$$;
revoke all on function crm.management_direct_assignment(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_direct_assignment;
alter function public.careersync_crm_before_direct_assignment(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_direct_assignment(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('direct_recruiters','assign_direct','bulk_assign_direct') then
    return crm.management_direct_assignment(crm.pilot_member(actor_uid),operation,input);
  end if;
  return crm.careersync_crm_before_direct_assignment(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
