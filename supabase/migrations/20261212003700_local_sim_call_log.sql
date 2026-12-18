alter table crm.dialer_commands
  add column sim_dialed_at timestamptz,
  add column sim_disconnected_at timestamptz,
  add constraint dialer_sim_timeline check (
    sim_disconnected_at is null or
    (sim_dialed_at is not null and sim_disconnected_at between sim_dialed_at and sim_dialed_at + interval '2 hours')
  );

alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_sim_log;
create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  command crm.dialer_commands;
  dialed timestamptz;
  disconnected timestamptz;
begin
  if operation <> 'phase3_android_call_report' then
    return crm.android_companion_before_sim_log(actor_uid,operation,input);
  end if;
  perform crm.android_companion_before_sim_log(actor_uid,'phase3_android_poll',input);
  select * into command from crm.dialer_commands q
    where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid for update;
  if not found then raise insufficient_privilege; end if;
  if command.state not in ('redeemed','dialer_opened')
    or command.expires_at < clock_timestamp()-interval '24 hours' then
    return '{"state":"unavailable"}'::jsonb;
  end if;
  dialed := (input->>'dialed_at')::timestamptz;
  disconnected := (input->>'disconnected_at')::timestamptz;
  if dialed is null or dialed not between command.expires_at-interval '2 minutes'
      and least(command.expires_at+interval '2 minutes',clock_timestamp()+interval '2 minutes')
    or (disconnected is not null and disconnected not between dialed
      and least(dialed+interval '2 hours',clock_timestamp()+interval '2 minutes')) then
    raise invalid_parameter_value;
  end if;
  if command.sim_dialed_at is not null and command.sim_dialed_at <> dialed then
    raise invalid_parameter_value;
  end if;
  update crm.dialer_commands set sim_dialed_at=dialed,
    sim_disconnected_at=coalesce(sim_disconnected_at,disconnected),state='dialer_opened',
    updated_at=clock_timestamp()
    where id=command.id and
      (sim_dialed_at is null or (sim_disconnected_at is null and disconnected is not null));
  if found then
    insert into crm.audit(actor,action,subject) values(actor_uid,
      case when disconnected is null then 'request SIM call' else 'observe SIM call disconnection' end,command.candidate_id);
  end if;
  return '{"state":"recorded"}'::jsonb;
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;

create function crm.careersync_call_log(actor_uid text, candidate uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
begin
  if not crm.calling_enabled() or caller.role not in ('management','leader','recruiter') or not exists(
    select 1 from crm.candidates c where c.id=candidate and crm.visible(caller,c)
  ) then raise insufficient_privilege; end if;
  return jsonb_build_object(
    'calls', coalesce((select jsonb_agg(to_jsonb(recent) order by recent.event_at desc,recent.id desc) from (
      select q.id,m.label as recruiter,
        case when q.state='queued' and q.expires_at<=now() then 'expired' else q.state end as state,
        coalesce(q.sim_dialed_at,q.updated_at) as event_at,q.sim_dialed_at,q.sim_disconnected_at,
        floor(extract(epoch from q.sim_disconnected_at-q.sim_dialed_at))::integer as elapsed_seconds
      from crm.dialer_commands q join crm.members m on m.uid=q.recruiter
      where q.candidate_id=candidate order by event_at desc,q.id desc limit 25
    ) recent),'[]'::jsonb),
    'assignments', coalesce((select jsonb_agg(to_jsonb(recent) order by recent.started_at desc,recent.id desc) from (
      select * from (
        select 'lead:'||h.id as id,'Team Leader' as role,assigned.label as assignee,
          coalesce(actor.label,'System') as assigned_by,h.started_at,h.ended_at
        from crm.team_handoffs h join crm.members assigned on assigned.uid=h.leader_uid
        left join crm.members actor on actor.uid=h.actor_uid where h.candidate_id=candidate
        union all
        select 'recruiter:'||a.id,'Recruiter',assigned.label,coalesce(actor.label,'System'),a.started_at,a.ended_at
        from crm.assignments a join crm.members assigned on assigned.uid=a.recruiter
        left join crm.members actor on actor.uid=a.actor where a.candidate_id=candidate
      ) history order by started_at desc,id desc limit 25
    ) recent),'[]'::jsonb)
  );
end;
$$;
revoke all on function crm.careersync_call_log(text,uuid) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_sim_log;
alter function public.careersync_crm_before_sim_log(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_sim_log(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_device_log' then
    return crm.careersync_call_log(actor_uid,(input->>'id')::uuid);
  end if;
  return crm.careersync_crm_before_sim_log(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
