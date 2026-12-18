-- Manual starts honor the same contact protections as the queue, with one
-- exception: the recruiter may explicitly call before a scheduled callback.
create function crm.callable_lead(c crm.candidates, allow_early_callback boolean)
returns boolean language sql stable set search_path='' as $$
  select crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only')
    and c.ownership <> 'On Hold'
    and crm.call_attempts_used(c.id) < 4
    and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone')
    and not exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
    and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))
    and not exists(select 1 from crm.conflicts f where f.resolution is null and c.id=any(f.candidate_ids))
    and (allow_early_callback or not exists(select 1 from crm.candidate_callbacks b
      where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at>now()))
    and not exists(select 1 from crm.call_interactions e where e.candidate_id=c.id and e.created_at>now()-interval '30 minutes')
    and (
      (c.restriction='Available' and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy','Answered'))
      or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null
        and (allow_early_callback or b.scheduled_at<=now()))
    );
$$;
revoke all on function crm.callable_lead(crm.candidates,boolean) from public,anon,authenticated,service_role;

create or replace function crm.callable_lead(c crm.candidates) returns boolean
language sql stable set search_path='' as $$
  select crm.callable_lead(c,false);
$$;

-- Keep the existing reservation, disposition, and channel approval routines.
-- Validate the expected installed bodies before changing the three narrow call sites.
do $migration$
declare
  profile text := pg_get_functiondef('crm.phase2_profile_before_call_limit(crm.members,text,jsonb)'::regprocedure);
  handoff text := pg_get_functiondef('crm.prepare_test_dial(text,jsonb)'::regprocedure);
  messages text := pg_get_functiondef('crm.android_companion_before_message_templates(text,text,jsonb)'::regprocedure);
  queue_target text := 'call_status := public.careersync_crm(actor_uid,''phase2_call_start'',jsonb_build_object(''id'',candidate));';
  open_target text := 'target := crm.prepare_test_dial(actor_uid,jsonb_build_object(''id'',message.candidate_id,''claim_id'',message.claim_id));';
begin
  if (length(profile)-length(replace(profile,'crm.callable_lead(c)','')))/length('crm.callable_lead(c)') <> 3
    or strpos(handoff,'crm.callable_lead(candidate)')=0 or strpos(messages,queue_target)=0 or strpos(messages,open_target)=0
    then raise exception 'Unexpected calling function definitions. Manual callback migration aborted.'; end if;
  execute replace(profile,'crm.callable_lead(c)','crm.callable_lead(c,true)');
  execute replace(handoff,'crm.callable_lead(candidate)','crm.callable_lead(candidate,true)');
  messages := replace(messages,queue_target,$queue$
    perform 1 from crm.candidates c where c.id=candidate for update;
    if not exists(select 1 from crm.candidates c where c.id=candidate and crm.callable_lead(c))
      then raise insufficient_privilege; end if;
    call_status := public.careersync_crm(actor_uid,'phase2_call_start',jsonb_build_object('id',candidate));
  $queue$);
  execute replace(messages,open_target,$open$
    perform 1 from crm.candidates c where c.id=message.candidate_id for update;
    if not exists(select 1 from crm.candidates c where c.id=message.candidate_id and crm.callable_lead(c))
      then raise insufficient_privilege; end if;
    target := crm.prepare_test_dial(actor_uid,jsonb_build_object('id',message.candidate_id,'claim_id',message.claim_id));
  $open$);
end;
$migration$;

create or replace function crm.phase2_profile(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb := crm.phase2_profile_before_call_limit(caller,operation,input);
  target_candidate uuid := (input->>'id')::uuid;
  scheduled boolean;
begin
  if operation = 'phase2_call_status' then
    select exists(select 1 from crm.candidate_callbacks b where b.candidate_id=target_candidate
      and b.replaced_at is null and b.scheduled_at>now()) into scheduled;
    return result || jsonb_build_object('attempts_used',crm.call_attempts_used(target_candidate),
      'attempt_limit',4,'future_callback',scheduled);
  end if;
  return result;
end;
$$;
revoke all on function crm.phase2_profile(crm.members,text,jsonb) from public,anon,authenticated,service_role;
