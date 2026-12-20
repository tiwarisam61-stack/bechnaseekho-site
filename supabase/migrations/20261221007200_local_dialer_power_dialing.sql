-- Power dialing: the paired phone asks for the recruiter's next queued lead and receives one dial
-- request for it. Every check of the desktop path still applies, because this reuses the same
-- operations: recruiter_queue (assignment, Do Not Call, restrictions, callbacks, interviews),
-- phase2_call_start (reservation and attempt limits) and phase3_android_queue (one handoff per
-- candidate, staging test-number allowlist). The phone redeems the request as before.

create function crm.power_dial_next(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members;
  queue_key uuid;
  lead jsonb;
  target uuid;
  claim jsonb;
  queued jsonb;
  command crm.dialer_commands;
  skipped jsonb := '[]'::jsonb;
  tries int := 0;
  handed_off boolean;
begin
  caller := crm.pilot_member(actor_uid);
  if caller.role<>'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  begin
    queue_key := (input->>'queue_id')::uuid;
  exception when invalid_text_representation then raise invalid_parameter_value;
  end;
  if queue_key is null then raise invalid_parameter_value; end if;
  perform 1 from crm.dialer_devices d where d.recruiter=caller.uid
    and d.device_key is not null and d.device_key::text=input->>'device_key' for update;
  if not found then raise insufficient_privilege; end if;
  update crm.dialer_devices set last_seen=clock_timestamp() where recruiter=caller.uid;

  -- One call at a time: a request already waiting, a call still open, or an outcome still owed.
  select * into command from crm.dialer_commands q
    where q.recruiter=caller.uid and q.state='queued' and q.expires_at>clock_timestamp()
    order by q.updated_at limit 1;
  if found then
    return jsonb_build_object('state','queued','id',command.id,'expires_at',command.expires_at,
      'candidate_code',(select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=command.candidate_id),
      'candidate_name',(select c.name from crm.candidates c where c.id=command.candidate_id),'skipped',skipped);
  end if;
  select q.* into command from crm.dialer_commands q
    join crm.call_claims a on a.id=q.claim_id and a.actor_uid=caller.uid and a.expires_at>clock_timestamp()
    where q.recruiter=caller.uid and q.state in ('redeemed','dialer_opened')
      and q.updated_at>clock_timestamp()-interval '2 hours'
      and not exists(select 1 from crm.call_interactions i where i.id=q.claim_id)
    order by q.updated_at desc limit 1;
  if found then
    return jsonb_build_object('state',case when command.sim_disconnected_at is null then 'call_in_progress'
      else 'outcome_needed' end,'id',command.id,
      'candidate_code',(select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=command.candidate_id));
  end if;

  loop
    tries := tries+1;
    if tries>10 then return jsonb_build_object('state','paused','skipped',skipped); end if;
    lead := public.careersync_crm(caller.uid,'recruiter_queue',jsonb_build_object('queue_id',queue_key));
    if lead is null or jsonb_typeof(lead)<>'object' or nullif(lead->>'id','') is null then
      return jsonb_build_object('state','empty','skipped',skipped);
    end if;
    target := (lead->>'id')::uuid;
    handed_off := false;
    begin
      claim := public.careersync_crm(caller.uid,'phase2_call_start',jsonb_build_object('id',target));
      queued := public.careersync_crm(caller.uid,'phase3_android_queue',
        jsonb_build_object('id',target,'claim_id',claim->>'claim_id'));
      if queued->>'state' is distinct from 'queued' then
        raise exception using errcode='P0001', message='power dial handoff refused';
      end if;
      handed_off := true;
    exception when others then
      -- The reservation and any request made above roll back; move on to the next lead.
      handed_off := false;
    end;
    if handed_off then
      select * into strict command from crm.dialer_commands q
        where q.recruiter=caller.uid and q.claim_id=(claim->>'claim_id')::uuid;
      insert into crm.audit(actor,action,subject) values(caller.uid,'power dial next lead',target);
      return jsonb_build_object('state','queued','id',command.id,'expires_at',command.expires_at,
        'candidate_code',(select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=target),
        'candidate_name',(select c.name from crm.candidates c where c.id=target),'skipped',skipped);
    end if;
    skipped := skipped || jsonb_build_array((select crm.candidate_code(c.candidate_number) from crm.candidates c where c.id=target));
    perform public.careersync_crm(caller.uid,'recruiter_queue_action',jsonb_build_object(
      'id',target,'action','next','queue_id',queue_key,'request_id',gen_random_uuid()));
  end loop;
end;
$$;
revoke all on function crm.power_dial_next(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_power_dialing;
alter function public.careersync_crm_before_power_dialing(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_power_dialing(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase3_android_next' then
    return crm.power_dial_next(actor_uid,coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_power_dialing(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
