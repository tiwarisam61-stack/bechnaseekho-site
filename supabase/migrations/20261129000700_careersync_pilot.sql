create table crm.pilot_control (
  singleton boolean primary key check(singleton),
  mode text not null check(mode in ('disabled','management','selected','full'))
);
insert into crm.pilot_control values(true,'disabled');
create table crm.pilot_allowlist (
  uid text primary key references crm.members(uid),
  role text not null check(role in ('leader','recruiter'))
);
alter table crm.pilot_control enable row level security;
alter table crm.pilot_allowlist enable row level security;
revoke all on crm.pilot_control,crm.pilot_allowlist from public,anon,authenticated,service_role;

create function crm.pilot_member(actor_uid text) returns crm.members
language plpgsql stable set search_path='' as $$
declare
  caller crm.members;
  rollout text;
begin
  select * into caller from crm.members m where m.uid=actor_uid and m.active;
  if not found then raise insufficient_privilege; end if;
  select mode into rollout from crm.pilot_control where singleton;
  if rollout='full' or (rollout in ('management','selected') and caller.role='management') then
    return caller;
  end if;
  if rollout='selected' and exists(
    select 1 from crm.pilot_allowlist p where p.uid=caller.uid and p.role=caller.role
  ) then return caller; end if;
  raise insufficient_privilege;
end;
$$;
revoke all on function crm.pilot_member(text) from public,anon,authenticated,service_role;

create index crm_application_fresh_exclusions on crm.application_status(candidate_id)
  where status in ('Selected','Joining Pending','Joined');
create index crm_unresolved_conflicts_team on crm.conflicts(team) where resolution is null;

create function crm.dashboard_metrics(caller crm.members) returns jsonb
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
    where caller.role='management'
      or (caller.role='leader' and c.team=caller.team)
      or (caller.role='marketing' and c.submitted_by=caller.uid)
      or (caller.role='recruiter' and a.recruiter=caller.uid)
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
revoke all on function crm.dashboard_metrics(crm.members) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller crm.members;
begin
  caller := crm.pilot_member(actor_uid);
  if operation='dashboard' then return crm.dashboard_metrics(caller); end if;
  return crm.careersync_crm(actor_uid,operation,input);
end;
$$;

revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
