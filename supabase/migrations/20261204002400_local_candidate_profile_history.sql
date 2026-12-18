-- Isolated staging only. The candidate sidebar exposes scoped, read-only history.
create index crm_candidate_audit_activity on crm.audit(subject,created_at desc,id desc);

create function crm.candidate_profile_history(caller crm.members, operation text, input jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
begin
  if caller.role not in ('management','leader','recruiter') or not exists(
    select 1 from crm.candidates c where c.id=target and crm.visible(caller,c)
  ) then raise insufficient_privilege; end if;

  return coalesce((
    select jsonb_agg(to_jsonb(page) order by page.created_at desc,page.id desc)
    from (
      select history.id,history.label,history.person,history.created_at,history.ended_at
      from (
        select 'audit:'||a.id as id, a.action as label,
          coalesce(m.label,'System') as person, a.created_at, null::timestamptz as ended_at
        from crm.audit a left join crm.members m on m.uid=a.actor
        where operation='candidate_activity' and a.subject=target
        union all
        select 'leader:'||h.id,'Team Leader',m.label,h.started_at,h.ended_at
        from crm.team_handoffs h join crm.members m on m.uid=h.leader_uid
        where operation='candidate_assignment_history' and h.candidate_id=target
        union all
        select 'recruiter:'||a.id,'Recruiter',m.label,a.started_at,a.ended_at
        from crm.assignments a join crm.members m on m.uid=a.recruiter
        where operation='candidate_assignment_history' and a.candidate_id=target
      ) history where input->>'before' is null or
        (history.created_at,history.id) < ((input->>'before')::timestamptz,input->>'before_id')
      order by history.created_at desc,history.id desc limit 25
    ) page
  ),'[]'::jsonb);
end;
$$;
revoke all on function crm.candidate_profile_history(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_profile_history;
alter function public.careersync_crm_before_profile_history(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_profile_history(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
begin
  if operation in ('candidate_activity','candidate_assignment_history','detail','list') then
    caller := crm.pilot_member(actor_uid);
    if operation in ('candidate_activity','candidate_assignment_history') then
      return crm.candidate_profile_history(caller,operation,input);
    end if;
    if caller.role='recruiter' then
      if operation='list' then return crm.careersync_crm_before_profile_history(actor_uid,operation,input - 'source'); end if;
      return crm.careersync_crm_before_profile_history(actor_uid,operation,input) - 'sources';
    end if;
  end if;
  return crm.careersync_crm_before_profile_history(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
