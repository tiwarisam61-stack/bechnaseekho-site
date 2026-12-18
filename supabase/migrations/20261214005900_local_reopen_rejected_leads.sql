create table crm.reopened_leads (
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  rejected_at timestamptz not null,
  rejected_by text not null references crm.members(uid),
  reason text not null,
  note text,
  reopened_at timestamptz not null default clock_timestamp(),
  reopened_by text not null references crm.members(uid),
  reassigned_to text references crm.members(uid),
  primary key(candidate_id,rejected_at)
);
create index reopened_leads_date on crm.reopened_leads(rejected_at desc,candidate_id desc);
alter table crm.reopened_leads enable row level security;
revoke all on crm.reopened_leads from public,anon,authenticated,service_role;

create function crm.can_reopen_lead(staff crm.members,target uuid) returns boolean
language sql stable set search_path='' as $$
  select staff.role='management' or (staff.role='leader' and (
    exists(select 1 from crm.hiring_group_leads l join crm.hiring_groups g on g.id=l.group_id
      where l.candidate_id=target and g.leader=staff.uid)
    or (not exists(select 1 from crm.hiring_group_leads l where l.candidate_id=target and l.group_id is not null)
      and exists(select 1 from crm.team_handoffs h where h.candidate_id=target
        and h.leader_uid=staff.uid and h.ended_at is null))
  ));
$$;

create function crm.reopen_rejected_lead_api(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  staff crm.members := crm.pilot_member(actor_uid);
  target uuid := nullif(input->>'id','')::uuid;
  rejected crm.lead_rejections;
  lead crm.candidates;
  route uuid;
  previous_recruiter text;
  destination text := nullif(input->>'recruiter','');
  since date := nullif(input->>'from','')::date;
  until date := nullif(input->>'to','')::date;
  callback_date date := nullif(input->>'callback_date','')::date;
  callback_time time := nullif(input->>'callback_time','')::time;
  scheduled timestamptz;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  restricted boolean;
begin
  if not crm.calling_enabled() or staff.role not in ('management','leader') then raise insufficient_privilege; end if;
  if operation='rejected_leads' then
    if until<since then raise invalid_parameter_value; end if;
    return (select coalesce(jsonb_agg(to_jsonb(item) order by item.rejected_at desc,item.id desc),'[]') from (
      select c.id,c.name,crm.candidate_code(c.candidate_number) as candidate_code,c.contact_status,c.restriction,
        r.reason,r.note,r.rejected_at,author.label as rejected_by,r.reopened_at,reopener.label as reopened_by,
        recipient.label as reassigned_to
      from (
        select a.candidate_id,a.reason,a.note,a.rejected_at,a.rejected_by,null::timestamptz as reopened_at,
          null::text as reopened_by,null::text as reassigned_to from crm.lead_rejections a
        union all
        select h.candidate_id,h.reason,h.note,h.rejected_at,h.rejected_by,h.reopened_at,h.reopened_by,h.reassigned_to from crm.reopened_leads h
      ) r join crm.candidates c on c.id=r.candidate_id join crm.members author on author.uid=r.rejected_by
      left join crm.members reopener on reopener.uid=r.reopened_by
      left join crm.members recipient on recipient.uid=r.reassigned_to
      where crm.can_reopen_lead(staff,c.id) and (input->>'status' is distinct from 'rejected' or r.reopened_at is null)
        and (since is null or r.rejected_at >= since::timestamp at time zone 'Asia/Kolkata')
        and (until is null or r.rejected_at < (until+1)::timestamp at time zone 'Asia/Kolkata')
        and (input->>'before' is null or (r.rejected_at,c.id)<((input->>'before')::timestamptz,(input->>'before_id')::uuid))
      order by r.rejected_at desc,c.id desc limit 25
    ) item);
  end if;
  if not crm.can_reopen_lead(staff,target) then raise insufficient_privilege; end if;
  if operation='rejected_lead_history' then
    if not exists(select 1 from crm.lead_rejections r where r.candidate_id=target)
      and not exists(select 1 from crm.reopened_leads r where r.candidate_id=target) then raise insufficient_privilege; end if;
    return jsonb_build_object(
      'comments',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'author',c.author_name,'body',c.body,
        'created_at',c.created_at) order by c.created_at desc,c.id desc),'[]') from crm.candidate_comments c where c.candidate_id=target),
      'dispositions',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'author',m.label,'outcome',i.outcome,
        'notes',i.notes,'created_at',i.created_at) order by i.created_at desc,i.id desc),'[]') from crm.call_interactions i
        join crm.members m on m.uid=i.recruiter_uid where i.candidate_id=target));
  end if;
  if operation='rejected_lead_reopen' then
    perform 1 from crm.candidates c where c.id=target for update;
    if not found or not crm.can_reopen_lead(staff,target) then raise insufficient_privilege; end if;
  end if;
  select * into rejected from crm.lead_rejections r where r.candidate_id=target;
  if not found then return '{"state":"stale"}'; end if;
  select * into lead from crm.candidates c where c.id=target;
  if not crm.active_lead_before_rejection(target) then raise insufficient_privilege; end if;
  select l.group_id into route from crm.hiring_group_leads l where l.candidate_id=target;
  select a.recruiter into previous_recruiter from crm.assignments a
    where a.candidate_id=target order by a.started_at desc,a.id desc limit 1;
  restricted := lead.restriction not in ('Available','Follow-up Only')
    or exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=target);
  if operation='rejected_lead_reopen_options' then
    return jsonb_build_object('state','ready','can_schedule',not restricted,'recruiters',coalesce((
      select jsonb_agg(jsonb_build_object('uid',m.uid,'name',m.label,'previous',m.uid is not distinct from previous_recruiter)
        order by (m.uid is not distinct from previous_recruiter) desc,m.label,m.uid)
      from crm.members m where staff.role='management' and not restricted and m.role='recruiter' and m.active
        and (route is not null or not exists(select 1 from crm.hiring_group_leads l where l.candidate_id=target))
        and exists(select 1 from crm.pilot_control p where p.mode='full' or (p.mode='selected' and exists(
          select 1 from crm.pilot_allowlist permitted where permitted.uid=m.uid and permitted.role=m.role)))
        and crm.hiring_available(m.uid) and (route is null or exists(
          select 1 from crm.hiring_group_members hm join crm.hiring_groups g on g.id=hm.group_id
          where hm.recruiter=m.uid and hm.group_id=route and g.status='active'))
    ),'[]'));
  end if;
  if operation<>'rejected_lead_reopen' then raise invalid_parameter_value; end if;
  if (input->>'rejected_at')::timestamptz is distinct from rejected.rejected_at then return '{"state":"stale"}'; end if;
  perform pg_advisory_xact_lock(753210,1);
  if not crm.can_reopen_lead(staff,target) then raise insufficient_privilege; end if;
  if destination is not null then
    if staff.role<>'management' or restricted then raise insufficient_privilege; end if;
    if (crm.pilot_member(destination)).role<>'recruiter' or not crm.hiring_available(destination)
      or (route is not null and not exists(select 1 from crm.hiring_group_members hm
        join crm.hiring_groups g on g.id=hm.group_id where hm.recruiter=destination and hm.group_id=route and g.status='active'))
      or (route is null and exists(select 1 from crm.hiring_group_leads l where l.candidate_id=target))
      then raise insufficient_privilege; end if;
  end if;
  if callback_date is not null or callback_time is not null then
    if restricted then raise insufficient_privilege; end if;
    if callback_date is null or callback_time is null or callback_time not between time '09:30' and time '19:00'
      or extract(second from callback_time)<>0 or callback_date>(today+interval '1 year')::date
      then raise invalid_parameter_value; end if;
    scheduled := (callback_date+callback_time) at time zone 'Asia/Kolkata';
    if scheduled<=clock_timestamp() then raise invalid_parameter_value; end if;
  end if;
  insert into crm.reopened_leads(candidate_id,rejected_at,rejected_by,reason,note,reopened_by,reassigned_to)
    values(target,rejected.rejected_at,rejected.rejected_by,rejected.reason,rejected.note,staff.uid,destination);
  delete from crm.lead_rejections where candidate_id=target;
  if destination is not null then
    insert into crm.assignments(candidate_id,recruiter,actor,reason) values(target,destination,staff.uid,'Reopened rejected lead');
  end if;
  update crm.candidates set ownership=case when destination is null then 'Unassigned' else 'Assigned' end,
    updated_at=clock_timestamp() where id=target;
  if scheduled is not null then
    update crm.candidate_callbacks set replaced_at=clock_timestamp() where candidate_id=target and replaced_at is null;
    insert into crm.candidate_callbacks(candidate_id,scheduled_at,booked_by,booked_by_name)
      values(target,scheduled,staff.uid,staff.label);
    insert into crm.audit(actor,action,subject) values(staff.uid,'schedule callback on reopened lead',target);
  end if;
  insert into crm.audit(actor,action,subject) values(staff.uid,'reopened rejected lead',target);
  return '{"state":"reopened"}';
end;
$$;
revoke all on function crm.can_reopen_lead(crm.members,uuid),crm.reopen_rejected_lead_api(text,text,jsonb)
  from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_reopen;
alter function public.careersync_crm_before_reopen(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_reopen(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('rejected_leads','rejected_lead_history','rejected_lead_reopen_options','rejected_lead_reopen') then
    return crm.reopen_rejected_lead_api(actor_uid,operation,input);
  end if;
  return crm.careersync_crm_before_reopen(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
