-- Power dialer controls on the phone (Dialer 0.26):
--   1. phase3_android_next also returns the candidate's details and why the lead was picked, so the
--      recruiter can read them before the call starts.
--   2. phase3_android_skip hands a waiting request back: "skip" leaves the lead out for the rest of the
--      day (the queue's existing skip), "release" returns it to the queue (Pause and Stop).
--   3. phase3_android_save_outcome accepts "Interview Scheduled": the call is recorded as Interested and
--      the interview is booked through phase2_interview_schedule, both or neither.
--   4. A call's reservation lasts while the phone reports the call, so the outcome of a call longer than
--      ten minutes can still be saved.
-- Assignment, Do Not Call, restrictions, dial limits and pairing are still checked by the operations reused here.

create function crm.dialer_lead_card(target uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  c crm.candidates;
  stage text := crm.lead_stage(target);
  meeting crm.recruitment_interviews;
  callback_at timestamptz;
  last_call crm.call_interactions;
begin
  select * into c from crm.candidates x where x.id=target;
  if not found then return null; end if;
  select * into meeting from crm.recruitment_interviews i where i.candidate_id=target and i.joined_on is null
    and i.interview_at>now() order by i.interview_at limit 1;
  select b.scheduled_at into callback_at from crm.candidate_callbacks b
    where b.candidate_id=target and b.replaced_at is null and b.scheduled_at<=now() order by b.scheduled_at desc limit 1;
  select * into last_call from crm.call_interactions i where i.candidate_id=target order by i.created_at desc,i.id desc limit 1;
  return jsonb_build_object(
    -- The same order as crm.phase2_queue.
    'reason',case when meeting.id is not null then 'interview' when callback_at is not null then 'callback'
      when c.contact_status in ('Not Called','Status Unknown') then 'new'
      when c.contact_status='Interested' or stage in ('Interested','Prospect') then 'interested' else 'retry' end,
    'interview_at',meeting.interview_at,'interview_company',meeting.company,'interview_role',meeting.role_title,
    'callback_at',callback_at,'lead_status',stage,
    'city',left(c.fields->>'city',80),'experience',left(c.fields->>'experience',80),
    'qualification',left(c.fields->>'qualification',80),'current_company',left(c.fields->>'current_company',80),
    'calls',(select count(*) from crm.call_interactions i where i.candidate_id=target),
    'last_outcome',last_call.outcome,'last_call_at',last_call.created_at,
    'last_note',(select left(n.body,300) from crm.candidate_comments n where n.candidate_id=target
      and n.body not like 'Disposition: %' order by n.created_at desc,n.id desc limit 1));
end;
$$;

create function crm.dialer_hand_back(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  command crm.dialer_commands;
  wanted text := input->>'action';
begin
  if caller.role is distinct from 'recruiter' or not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
  perform 1 from crm.dialer_devices d where d.recruiter=caller.uid
    and d.device_key is not null and d.device_key::text=input->>'device_key' for update;
  if not found then raise insufficient_privilege; end if;
  if wanted is null or wanted not in ('skip','release') then raise invalid_parameter_value; end if;
  select * into command from crm.dialer_commands q
    where q.id::text=input->>'command_id' and q.recruiter=caller.uid for update;
  if not found then raise insufficient_privilege; end if;
  -- Once the phone has redeemed the request the call is under way and needs an outcome.
  if command.state<>'queued' then return '{"state":"unavailable"}'::jsonb; end if;
  update crm.dialer_commands set state='rejected',updated_at=clock_timestamp() where id=command.id;
  if wanted='skip' then
    perform public.careersync_crm(caller.uid,'recruiter_queue_action',jsonb_build_object('id',command.candidate_id,
      'action','skip','queue_id',input->>'queue_id','request_id',command.id));
  end if;
  update crm.call_claims q set expires_at=now()
    where q.id=command.claim_id and q.actor_uid=caller.uid and q.expires_at>now();
  insert into crm.audit(actor,action,subject) values(caller.uid,
    case wanted when 'skip' then 'power dial lead skipped' else 'power dial lead returned to queue' end,command.candidate_id);
  return jsonb_build_object('state',case wanted when 'skip' then 'skipped' else 'released' end);
end;
$$;
revoke all on function crm.dialer_lead_card(uuid),crm.dialer_hand_back(text,jsonb)
  from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_power_controls;
alter function public.careersync_crm_before_power_controls(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_power_controls(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  target uuid;
begin
  if operation='phase3_android_skip' then
    return crm.dialer_hand_back(actor_uid,coalesce(input,'{}'::jsonb));
  elsif operation='phase3_android_next' then
    -- A request that ran out before the phone used it no longer holds its lead, so the lead is offered again.
    if exists(select 1 from crm.dialer_devices d where d.recruiter=actor_uid
      and d.device_key is not null and d.device_key::text=input->>'device_key') then
      update crm.call_claims q set expires_at=now() from crm.dialer_commands d
        where d.recruiter=$1 and d.claim_id=q.id and q.actor_uid=$1 and q.expires_at>now()
          and d.state='queued' and d.expires_at<=clock_timestamp();
    end if;
    result := crm.careersync_crm_before_power_controls(actor_uid,operation,input);
    if result->>'state'='queued' then
      select d.candidate_id into target from crm.dialer_commands d
        where d.id=(result->>'id')::uuid and d.recruiter=actor_uid;
      result := result||jsonb_build_object('lead',crm.dialer_lead_card(target));
    end if;
    return result;
  elsif operation='phase3_android_save_outcome' and input->>'outcome'='Interview Scheduled' then
    result := crm.careersync_crm_before_power_controls(actor_uid,operation,input||'{"outcome":"Interested"}'::jsonb);
    select d.candidate_id into strict target from crm.dialer_commands d
      where d.id=(input->>'command_id')::uuid and d.recruiter=actor_uid;
    perform public.careersync_crm(actor_uid,'phase2_interview_schedule',jsonb_strip_nulls(jsonb_build_object(
      'id',target,'company',input->>'company','role_title',input->>'role_title',
      'interview_at',input->>'interview_at','requirement_id',input->>'requirement_id')));
    return result;
  end if;
  result := crm.careersync_crm_before_power_controls(actor_uid,operation,input);
  if operation='phase3_android_call_telemetry' and result->>'state'='recorded' then
    -- Only a reservation that is still open is extended; saving the outcome closes it as before.
    update crm.call_claims q set expires_at=clock_timestamp()+interval '10 minutes' from crm.dialer_commands d
      where d.id=(input->>'command_id')::uuid and d.recruiter=$1 and q.id=d.claim_id and q.actor_uid=$1
        and q.expires_at>clock_timestamp() and q.expires_at<clock_timestamp()+interval '5 minutes';
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
