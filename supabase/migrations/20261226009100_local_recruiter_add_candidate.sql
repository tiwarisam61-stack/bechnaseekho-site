-- Isolated staging only. A recruiter adds a candidate, who is assigned to that recruiter straight away.
create function crm.recruiter_add_lead(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  details jsonb := input-'external_candidate_id'-'contact_status';
  source_key text := gen_random_uuid()::text;
  rationale constant text := 'Added by recruiter';
  key record;
  matches uuid[];
  own uuid;
  target uuid;
  active_mode text;
  leader_count bigint;
  leader_uid text;
begin
  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  -- The dialer needs a mobile number, so an email alone is not enough here.
  if not crm.valid_candidate(details) or crm.phone(details->>'phone') is null then
    return jsonb_build_object('outcome','invalid');
  end if;
  -- The same locks as crm.ingest, so two people cannot add one number at the same moment.
  for key in select * from crm.keys(details) order by kind,value loop
    perform pg_advisory_xact_lock(hashtextextended(key.kind || ':' || key.value,1));
  end loop;
  if exists(select 1 from crm.opt_out o join crm.keys(details) k using(kind,value)) then
    return jsonb_build_object('outcome','do_not_call');
  end if;
  select array_agg(distinct c.candidate_id) into matches
    from crm.contact_keys c join crm.keys(details) k using(kind,value);
  if matches is not null then
    -- No duplicate review is opened: an open review stops calls to the existing lead, which may be a colleague's.
    -- Only the recruiter's own lead is identified; anyone else's stays private.
    select c.id into own from crm.candidates c where c.id=any(matches) and crm.visible(caller,c)
      order by c.created_at limit 1;
    if own is not null then return jsonb_build_object('outcome','yours','candidate_id',own); end if;
    insert into crm.audit(actor,action,subject) values(caller.uid,'recruiter tried to add existing lead',matches[1]);
    return jsonb_build_object('outcome','exists');
  end if;

  if crm.ingest(caller,details,'manual',source_key)<>'created' then raise invalid_parameter_value; end if;
  select s.candidate_id into strict target from crm.sources s where s.kind='manual' and s.source_id=source_key;
  -- Assigned in this transaction, so hiring groups leave the lead with the recruiter who added it.
  insert into crm.assignments(candidate_id,recruiter,actor,reason) values(target,caller.uid,caller.uid,rationale);
  update crm.candidates set ownership='Assigned' where id=target;
  -- The recruiter's Team Leader sees it too, as with leads assigned by Management.
  select mode into active_mode from crm.pilot_control where singleton;
  select count(*),min(m.uid) into leader_count,leader_uid from crm.members m
    where m.role='leader' and m.active and m.team=caller.team and (active_mode='full' or (active_mode='selected'
      and exists(select 1 from crm.pilot_allowlist p where p.uid=m.uid and p.role=m.role)));
  if leader_count=1 then
    insert into crm.team_handoffs(candidate_id,leader_uid,actor_uid,reason) values(target,leader_uid,caller.uid,rationale);
  end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,'recruiter added lead',target);
  return (select jsonb_build_object('outcome','created','candidate_id',c.id,'customer_id',crm.candidate_code(c.candidate_number))
    from crm.candidates c where c.id=target);
end;
$$;
revoke all on function crm.recruiter_add_lead(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_recruiter_add;
alter function public.careersync_crm_before_recruiter_add(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_recruiter_add(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_recruiter_add_lead' then
    return crm.recruiter_add_lead(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_recruiter_add(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
