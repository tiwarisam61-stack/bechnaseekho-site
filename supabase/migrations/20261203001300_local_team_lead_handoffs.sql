-- Isolated staging only. Persist the team-leader handoff separately from recruiter assignment.
create table crm.team_handoffs (
  id bigint generated always as identity primary key,
  candidate_id uuid not null references crm.candidates(id),
  leader_uid text not null references crm.members(uid),
  actor_uid text not null references crm.members(uid),
  reason text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create unique index crm_one_active_team_handoff on crm.team_handoffs(candidate_id) where ended_at is null;
create index crm_active_leader_candidates on crm.team_handoffs(leader_uid,candidate_id) where ended_at is null;
alter table crm.team_handoffs enable row level security;
revoke all on crm.team_handoffs from public, anon, authenticated, service_role;

create table crm.google_sheet_imports (
  id uuid primary key,
  actor_uid text not null references crm.members(uid)
);
alter table crm.google_sheet_imports enable row level security;
revoke all on crm.google_sheet_imports from public, anon, authenticated, service_role;

create or replace function crm.visible(actor crm.members, c crm.candidates) returns boolean
language sql stable as $$
  select actor.role = 'management'
    or (actor.role = 'leader' and exists (
      select 1 from crm.team_handoffs h where h.candidate_id=c.id and h.leader_uid=actor.uid and h.ended_at is null
    ))
    or (actor.role = 'marketing' and c.submitted_by = actor.uid)
    or (actor.role = 'recruiter' and exists (
      select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=actor.uid and a.ended_at is null
    ));
$$;

create function crm.incoming_leads(input jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(row_data) order by row_data.created_at desc,row_data.id desc),'[]')
  from (
    select c.id,c.name,c.contact_status,c.restriction,c.ownership,c.created_at,c.fields->>'city' as city,
      leader.label as team_leader, recruiter.label as assigned_recruiter
    from crm.candidates c
    left join crm.team_handoffs h on h.candidate_id=c.id and h.ended_at is null
    left join crm.members leader on leader.uid=h.leader_uid
    left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
    left join crm.members recruiter on recruiter.uid=a.recruiter
    where (
      (input->>'leader' is null and exists(
        select 1 from crm.sources s where s.candidate_id=c.id and s.kind in ('registration','resume','application','google-sheet')
      ))
      or (h.leader_uid=input->>'leader' and a.recruiter=input->>'recruiter')
    )
      and (nullif(input->>'q','') is null or strpos(lower(c.name),lower(input->>'q'))>0 or exists (
        select 1 from crm.contact_keys k where k.candidate_id=c.id and
          ((k.kind='phone' and k.value=crm.phone(input->>'q')) or (k.kind='email' and k.value=crm.email(input->>'q')))
      ))
      and (nullif(input->>'status','') is null or c.contact_status=input->>'status')
      and (nullif(input->>'city','') is null or lower(c.fields->>'city')=lower(input->>'city'))
      and (nullif(input->>'qualification','') is null or lower(c.fields->>'qualification')=lower(input->>'qualification'))
      and (nullif(input->>'experience','') is null or lower(c.fields->>'experience')=lower(input->>'experience'))
      and (nullif(input->>'source','') is null or exists (select 1 from crm.sources s where s.candidate_id=c.id and s.kind=input->>'source'))
      and (nullif(input->>'application_status','') is null or exists (
        select 1 from crm.application_status s where s.candidate_id=c.id and s.status=input->>'application_status'
      ))
      and (nullif(input->>'added_from','') is null or c.created_at >= (input->>'added_from')::date)
      and (nullif(input->>'after','') is null or (c.created_at,c.id) < ((input->>'after')::timestamptz,(input->>'after_id')::uuid))
    order by c.created_at desc,c.id desc limit 25
  ) row_data;
$$;

create function crm.founder_teams() returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'uid',leader.uid, 'label',leader.label, 'team',leader.team,
    'total', (select count(*) from crm.team_handoffs h where h.leader_uid=leader.uid and h.ended_at is null),
    'recruiters', coalesce(recruiters.items,'[]'::jsonb)
  ) order by leader.label,leader.uid),'[]'::jsonb)
  from crm.members leader
  cross join lateral (
    select jsonb_agg(jsonb_build_object('uid',r.uid,'label',r.label,'team',r.team,
      'assigned', stats.assigned, 'contacted', stats.contacted) order by r.label,r.uid) as items
    from crm.members r
    cross join lateral (
      select count(*) as assigned,
        count(*) filter (where c.contact_status not in ('Not Called','Status Unknown')) as contacted
      from crm.assignments a
      join crm.candidates c on c.id=a.candidate_id
      join crm.team_handoffs h on h.candidate_id=c.id and h.ended_at is null
      where a.recruiter=r.uid and a.ended_at is null and h.leader_uid=leader.uid
    ) stats
    where r.role='recruiter' and r.active and r.team=leader.team
  ) recruiters
  where leader.role='leader' and leader.active;
$$;

create function crm.route_to_leader(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  candidate crm.candidates;
  leader crm.members;
  rationale text := trim(input->>'reason');
begin
  leader := crm.pilot_member(input->>'leader');
  if leader.role <> 'leader' or coalesce(length(rationale),0) not between 1 and 300
  then raise insufficient_privilege; end if;
  select * into candidate from crm.candidates where id=(input->>'id')::uuid for update;
  if not found or candidate.restriction <> 'Available' or candidate.ownership = 'On Hold'
  then raise insufficient_privilege; end if;
  if exists(select 1 from crm.team_handoffs h where h.candidate_id=candidate.id
        and h.leader_uid=leader.uid and h.ended_at is null)
  then return '"saved"'::jsonb; end if;
  if input->>'reassign' is distinct from 'true' and (
    exists(select 1 from crm.team_handoffs h where h.candidate_id=candidate.id and h.ended_at is null)
    or exists(select 1 from crm.assignments a where a.candidate_id=candidate.id and a.ended_at is null)
  ) then return '"already assigned"'::jsonb; end if;
  update crm.team_handoffs set ended_at=now() where candidate_id=candidate.id and ended_at is null;
  update crm.assignments set ended_at=now(), ended_reason=rationale where candidate_id=candidate.id and ended_at is null;
  insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason) values(candidate.id,leader.uid,caller.uid,rationale);
  update crm.candidates set team=leader.team, ownership='Unassigned', updated_at=now() where id=candidate.id;
  insert into crm.audit(actor,action,subject) values(caller.uid,'assign lead to team leader',candidate.id);
  return '"saved"'::jsonb;
end;
$$;

create function crm.google_sheet_import(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  batch_id uuid := (input->>'batch')::uuid;
  result jsonb;
begin
  if batch_id is null then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(hashtextextended(batch_id::text,32));
  if exists(select 1 from crm.imports i where i.id=batch_id)
     and not exists(select 1 from crm.google_sheet_imports g where g.id=batch_id and g.actor_uid=caller.uid)
  then raise invalid_parameter_value; end if;
  insert into crm.google_sheet_imports(id,actor_uid) values(batch_id,caller.uid) on conflict do nothing;
  if not exists(select 1 from crm.google_sheet_imports g where g.id=batch_id and g.actor_uid=caller.uid)
  then raise insufficient_privilege; end if;
  result := crm.careersync_crm(caller.uid,'import',input);
  update crm.sources s set kind='google-sheet'
    from generate_series((input->>'offset')::integer+1,(input->>'offset')::integer+jsonb_array_length(input->'rows')) as row_number
    where s.kind='import' and s.source_id=batch_id::text||':'||row_number::text;
  return result;
end;
$$;

revoke all on function crm.incoming_leads(jsonb), crm.founder_teams(),
  crm.route_to_leader(crm.members,jsonb), crm.google_sheet_import(crm.members,jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation in ('access_requests','access_decide') then
    return crm.founder_access_request(actor_uid,operation,input);
  end if;
  if operation='access_rename' then return crm.founder_rename_account(actor_uid,input); end if;
  if operation in ('access_employee_options','access_provision_apply') then
    return crm.founder_create_employee(actor_uid,operation,input);
  end if;
  caller := crm.pilot_member(actor_uid);
  if operation in ('incoming_leads','founder_teams','team_handoff','google_sheet_import','team_leaders','leader_recruiter_leads') then
    if caller.role <> 'management' then raise insufficient_privilege; end if;
    case operation
      when 'incoming_leads' then return crm.incoming_leads(input - 'leader' - 'recruiter');
      when 'founder_teams' then return crm.founder_teams();
      when 'team_handoff' then return crm.route_to_leader(caller,input);
      when 'google_sheet_import' then return crm.google_sheet_import(caller,input);
      when 'leader_recruiter_leads' then
        if not exists (
          select 1 from crm.members l join crm.members r on r.team=l.team
          where l.uid=input->>'leader' and l.role='leader' and l.active
            and r.uid=input->>'recruiter' and r.role='recruiter' and r.active
        ) then raise insufficient_privilege; end if;
        return crm.incoming_leads(input);
      else return coalesce((
        select jsonb_agg(jsonb_build_object('uid',m.uid,'label',m.label,'team',m.team) order by m.label,m.uid)
        from crm.members m join crm.pilot_allowlist p on p.uid=m.uid and p.role=m.role where m.role='leader' and m.active
      ),'[]'::jsonb);
    end case;
  end if;
  if operation='assign' and caller.role='management' then raise insufficient_privilege; end if;
  if operation='dashboard' and caller.role <> 'leader' then return crm.dashboard_metrics(caller); end if;
  result := crm.careersync_crm(actor_uid,operation,input);
  if operation='detail' and caller.role in ('management','leader') then
    return result || jsonb_build_object('team_leader',(
      select m.label from crm.team_handoffs h join crm.members m on m.uid=h.leader_uid
      where h.candidate_id=(input->>'id')::uuid and h.ended_at is null
    ));
  end if;
  return result;
end;
$$;

update crm.intake_config set enabled=true where singleton;
