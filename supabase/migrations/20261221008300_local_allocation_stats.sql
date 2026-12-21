-- Recruiter allocation on the dashboard: for each recruiter in the caller's view, the leads they hold now,
-- leads assigned to them today (IST), leads they rejected (in total and today) and interviews they
-- scheduled (in total and still upcoming). Management sees every recruiter, a Team Leader their team,
-- a recruiter themselves.

create function crm.allocation_stats(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  with bounds as (
    select ((now() at time zone 'Asia/Kolkata')::date)::timestamp at time zone 'Asia/Kolkata' as day_start
  ), roster as (
    select m.uid,m.label,m.team from crm.members m
    where m.role='recruiter' and m.active and crm.in_scope(caller,m.uid)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'uid',r.uid,'label',r.label,'team',r.team,
      'total',(select count(*) from crm.assignments a where a.recruiter=r.uid and a.ended_at is null
        and crm.active_lead(a.candidate_id)),
      'assigned_today',(select count(distinct a.candidate_id) from crm.assignments a, bounds b
        where a.recruiter=r.uid and a.started_at>=b.day_start),
      'rejected',(select count(*) from crm.lead_rejections j where j.rejected_by=r.uid),
      'rejected_today',(select count(*) from crm.lead_rejections j, bounds b where j.rejected_by=r.uid and j.rejected_at>=b.day_start),
      'interviews',(select count(*) from crm.recruitment_interviews i where i.recruiter_uid=r.uid),
      'interviews_upcoming',(select count(*) from crm.recruitment_interviews i where i.recruiter_uid=r.uid
        and i.interview_at>=now() and i.joined_on is null))
    order by r.label,r.uid),'[]'::jsonb)
  from roster r;
$$;
revoke all on function crm.allocation_stats(crm.members) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_allocation_stats;
alter function public.careersync_crm_before_allocation_stats(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_allocation_stats(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
begin
  if operation='phase2_allocation_stats' then
    caller := crm.pilot_member(actor_uid);
    if caller.role is null or caller.role not in ('management','leader','recruiter') or not coalesce(crm.calling_enabled(),false)
      then raise insufficient_privilege; end if;
    return crm.allocation_stats(caller);
  end if;
  return crm.careersync_crm_before_allocation_stats(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
