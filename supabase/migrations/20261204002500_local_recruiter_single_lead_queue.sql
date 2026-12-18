-- Isolated staging only. Queue actions are idempotent and use the same candidate access rules.
create table crm.recruiter_queue_actions (
  actor_uid text not null references crm.members(uid),
  request_id uuid not null,
  queue_id uuid not null,
  candidate_id uuid not null references crm.candidates(id),
  action text not null check(action in ('next','skip','call')),
  created_at timestamptz not null default clock_timestamp(),
  primary key(actor_uid,request_id)
);
create index crm_queue_skips on crm.recruiter_queue_actions(actor_uid,candidate_id,created_at) where action='skip';
create index crm_queue_next on crm.recruiter_queue_actions(actor_uid,queue_id,candidate_id) where action='next';
alter table crm.recruiter_queue_actions enable row level security;
revoke all on crm.recruiter_queue_actions from public, anon, authenticated, service_role;

create function crm.recruiter_queue(caller crm.members, operation text, input jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  selected uuid;
  request_key uuid;
  queue_key uuid := (input->>'queue_id')::uuid;
  action_name text := input->>'action';
  event crm.recruiter_queue_actions;
  day_start timestamptz := date_trunc('day',now(),'Asia/Kolkata');
begin
  if caller.role<>'recruiter' then raise insufficient_privilege; end if;
  if queue_key is null then raise invalid_parameter_value; end if;
  if operation='recruiter_queue' then
    return (
      select jsonb_build_object('id',lead.id) from (
        select c.id,a.started_at as assigned_at,
          case when c.contact_status in ('Not Called','Status Unknown') then 0 else 1 end as priority
        from crm.assignments a join crm.candidates c on c.id=a.candidate_id
        where a.recruiter=caller.uid and a.ended_at is null and crm.active_lead(c.id)
          and c.restriction='Available' and c.ownership<>'On Hold'
          and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy')
          and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))
          and not exists(select 1 from crm.candidate_callbacks t where t.candidate_id=c.id and t.replaced_at is null and t.scheduled_at>now())
          and not exists(
            select 1 from crm.recruiter_queue_actions q where q.actor_uid=caller.uid and q.candidate_id=c.id
              and q.action='skip' and q.created_at>=day_start and q.created_at<day_start+interval '24 hours'
          )
          and not exists(
            select 1 from crm.recruiter_queue_actions q where q.actor_uid=caller.uid and q.candidate_id=c.id
              and q.action='next' and q.queue_id=queue_key
          )
      ) lead
      order by lead.priority,lead.assigned_at,lead.id limit 1
    );
  end if;

  selected := (input->>'id')::uuid;
  request_key := (input->>'request_id')::uuid;
  if action_name is null or action_name not in ('next','skip','call') or request_key is null
  then raise invalid_parameter_value; end if;
  perform 1 from crm.candidates c where c.id=selected for share;
  if not exists(select 1 from crm.candidates c where c.id=selected and crm.visible(caller,c)
    and (action_name<>'call' or (c.restriction='Available' and c.ownership<>'On Hold'
      and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone'))))
  then raise insufficient_privilege; end if;
  insert into crm.recruiter_queue_actions(actor_uid,request_id,queue_id,candidate_id,action)
    values(caller.uid,request_key,queue_key,selected,action_name)
    on conflict(actor_uid,request_id) do nothing returning * into event;
  if found then
    insert into crm.audit(actor,action,subject) values(caller.uid,
      case action_name when 'next' then 'next lead selected' when 'skip' then 'lead skipped'
        else 'call option opened' end,selected);
  else
    select * into strict event from crm.recruiter_queue_actions where actor_uid=caller.uid and request_id=request_key;
    if event.candidate_id is distinct from selected or event.action is distinct from action_name or event.queue_id is distinct from queue_key
       then raise invalid_parameter_value; end if;
  end if;
  return '"saved"'::jsonb;
end;
$$;
revoke all on function crm.recruiter_queue(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_recruiter_queue;
alter function public.careersync_crm_before_recruiter_queue(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_recruiter_queue(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  previous_status text;
  current_status text;
  target uuid;
  result jsonb;
begin
  if operation in ('recruiter_queue','recruiter_queue_action') then
    return crm.recruiter_queue(crm.pilot_member(actor_uid),operation,input);
  end if;
  if operation='status' then
    caller := crm.pilot_member(actor_uid);
    target := (input->>'id')::uuid;
    select c.contact_status into previous_status from crm.candidates c
      where c.id=target and crm.visible(caller,c) for update;
    result := crm.careersync_crm_before_recruiter_queue(actor_uid,operation,input);
    select c.contact_status into current_status from crm.candidates c where c.id=target;
    if result='"saved"'::jsonb and previous_status is distinct from current_status then
      perform crm.manage_candidate_comments(caller,'add_candidate_comment',jsonb_build_object(
        'id',target,'body','Disposition: '||current_status,'request_id',gen_random_uuid()
      ));
    end if;
    return result;
  end if;
  return crm.careersync_crm_before_recruiter_queue(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
