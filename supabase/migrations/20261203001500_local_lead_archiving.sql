-- Isolated staging only. Archiving keeps lead identity, intake and assignment history.
create table crm.lead_archive (
  candidate_id uuid primary key references crm.candidates(id),
  batch_id uuid references crm.imports(id),
  archived_at timestamptz not null default now(),
  archived_by text not null references crm.members(uid),
  restored_at timestamptz
);
create index crm_archived_lead_page on crm.lead_archive(archived_at desc,candidate_id desc) where restored_at is null;
alter table crm.lead_archive enable row level security;
revoke all on crm.lead_archive from public, anon, authenticated, service_role;

create function crm.active_lead(target uuid) returns boolean
language sql stable set search_path='' as $$
  select not exists(select 1 from crm.lead_archive a where a.candidate_id=target and a.restored_at is null);
$$;
revoke all on function crm.active_lead(uuid) from public, anon, authenticated, service_role;

create function crm.manage_lead_archive(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  batch uuid;
  changed integer;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if operation='archived_leads' then
    return coalesce((
      select jsonb_agg(to_jsonb(rows) order by rows.archived_at desc,rows.id desc) from (
        select c.id,c.name,c.fields->>'city' as city,a.archived_at,i.filename
        from crm.lead_archive a
        join crm.candidates c on c.id=a.candidate_id
        left join crm.imports i on i.id=a.batch_id
        where a.restored_at is null
          and (nullif(input->>'q','') is null or strpos(lower(c.name),lower(input->>'q')) > 0)
          and (nullif(input->>'after','') is null or (a.archived_at,c.id) < ((input->>'after')::timestamptz,(input->>'after_id')::uuid))
        order by a.archived_at desc,c.id desc limit 25
      ) rows
    ),'[]'::jsonb);
  end if;
  target := (input->>'id')::uuid;
  if operation in ('archive_import','restore_import') then
    batch := target;
    perform 1 from crm.imports where id=batch for update;
  else
    perform 1 from crm.candidates where id=target for update;
  end if;
  if not found then raise invalid_parameter_value; end if;
  if batch is not null then
    perform 1 from crm.candidates c where exists (
      select 1 from crm.sources s where s.candidate_id=c.id and s.kind in ('import','google-sheet')
        and s.source_id like batch::text||':%'
    ) order by c.id for update;
  end if;
  if operation in ('archive_lead','archive_import') then
    with changed_leads as (
      insert into crm.lead_archive(candidate_id,batch_id,archived_by)
        select distinct c.id,batch,caller.uid
        from crm.candidates c
        where (batch is null and c.id=target) or (batch is not null and exists (
          select 1 from crm.sources s where s.candidate_id=c.id and s.kind in ('import','google-sheet')
            and s.source_id like batch::text||':%'
        ))
      on conflict(candidate_id) do update set batch_id=excluded.batch_id,archived_at=now(),
        archived_by=excluded.archived_by,restored_at=null
      where crm.lead_archive.restored_at is not null
      returning candidate_id
    )
    insert into crm.audit(actor,action,subject) select caller.uid,'archive lead',candidate_id from changed_leads;
  else
    with changed_leads as (
      update crm.lead_archive a set restored_at=now()
      where a.restored_at is null and ((batch is null and a.candidate_id=target) or a.batch_id=batch)
      returning candidate_id
    )
    insert into crm.audit(actor,action,subject) select caller.uid,'restore lead',candidate_id from changed_leads;
  end if;
  get diagnostics changed = row_count;
  return jsonb_build_object('changed',changed);
end;
$$;
revoke all on function crm.manage_lead_archive(crm.members,text,jsonb) from public, anon, authenticated, service_role;

create function crm.archive_import_counts(batch uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'archivable',count(distinct s.candidate_id) filter(where a.candidate_id is null),
    'archived_from_batch',count(distinct s.candidate_id) filter(where a.batch_id=batch)
  )
  from crm.sources s left join crm.lead_archive a on a.candidate_id=s.candidate_id and a.restored_at is null
  where s.kind in ('import','google-sheet') and s.source_id like batch::text||':%';
$$;
revoke all on function crm.archive_import_counts(uuid) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_archive;
alter function public.careersync_crm_before_archive(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_archive(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation in ('archived_leads','archive_lead','restore_lead','archive_import','restore_import') then
    caller := crm.pilot_member(actor_uid);
    return crm.manage_lead_archive(caller,operation,input);
  end if;
  if operation='team_handoff' and not crm.active_lead((input->>'id')::uuid) then raise insufficient_privilege; end if;
  result := crm.careersync_crm_before_archive(actor_uid,operation,input);
  if operation='imports' and (crm.pilot_member(actor_uid)).role='management' then
    return coalesce((
      select jsonb_agg(entry || crm.archive_import_counts((entry->>'id')::uuid) order by ordinality)
      from jsonb_array_elements(result) with ordinality as import_rows(entry,ordinality)
    ),'[]'::jsonb);
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;


create or replace function crm.visible(actor crm.members, c crm.candidates) returns boolean
language sql stable as $$
  select crm.active_lead(c.id) and (actor.role = 'management'
    or (actor.role = 'leader' and exists (
      select 1 from crm.team_handoffs h where h.candidate_id=c.id and h.leader_uid=actor.uid and h.ended_at is null
    ))
    or (actor.role = 'marketing' and c.submitted_by = actor.uid)
    or (actor.role = 'recruiter' and exists (
      select 1 from crm.assignments a where a.candidate_id=c.id and a.recruiter=actor.uid and a.ended_at is null
    )));
$$;

create or replace function crm.incoming_leads(input jsonb) returns jsonb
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
    where crm.active_lead(c.id) and (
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

create or replace function crm.founder_teams() returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'uid',leader.uid, 'label',leader.label, 'team',leader.team,
    'total', (select count(*) from crm.team_handoffs h where h.leader_uid=leader.uid and h.ended_at is null and crm.active_lead(h.candidate_id)),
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
      where a.recruiter=r.uid and a.ended_at is null and h.leader_uid=leader.uid and crm.active_lead(c.id)
    ) stats
    where r.role='recruiter' and r.active and r.team=leader.team
  ) recruiters
  where leader.role='leader' and leader.active;
$$;

create or replace function crm.dashboard_metrics(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  with excluded as materialized (
    select distinct candidate_id from crm.application_status
    where status in ('Selected','Joining Pending','Joined')
  ), grouped as materialized (
    select grouping(a.recruiter) as grand, a.recruiter,
      count(*) as total, count(a.recruiter) as assigned,
      count(*) filter (where c.contact_status='Not Called' and c.restriction='Available'
        and c.ownership<>'On Hold' and e.candidate_id is null) as fresh,
      count(*) filter (where c.contact_status not in ('Not Called','Status Unknown')) as contacted,
      count(*) filter (where c.contact_status='Status Unknown') as unknown,
      count(*) filter (where c.restriction<>'Available') as restricted
    from crm.candidates c
    left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
    left join excluded e on e.candidate_id=c.id
    where crm.active_lead(c.id) and (caller.role='management'
      or (caller.role='leader' and c.team=caller.team)
      or (caller.role='marketing' and c.submitted_by=caller.uid)
      or (caller.role='recruiter' and a.recruiter=caller.uid))
    group by grouping sets ((),(a.recruiter))
  )
  select jsonb_build_object('total',g.total,'fresh',g.fresh,'contacted',g.contacted,
    'unknown',g.unknown,'assigned',g.assigned,'unassigned',g.total-g.assigned,'restricted',g.restricted,
    'conflicts',case when caller.role in ('management','leader') then
      (select count(*) from crm.conflicts f where f.resolution is null and
          (caller.role='management' or f.team=caller.team)) else 0 end,
    'allocation',coalesce((select jsonb_agg(jsonb_build_object('label',m.label,'count',x.total) order by m.label,m.uid)
      from grouped x join crm.members m on m.uid=x.recruiter where x.grand=0),'[]'::jsonb))
  from grouped g where g.grand=1;
$$;
