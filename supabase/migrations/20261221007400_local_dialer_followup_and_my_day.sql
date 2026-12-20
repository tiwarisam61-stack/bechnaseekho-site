-- 1. WhatsApp follow-up after an unanswered call. While the call's reservation is still open
--    (outcome not yet saved), the paired phone can queue one WhatsApp draft for that candidate.
--    The API maps template_id to the approved template text. crm.prepare_test_dial re-checks
--    assignment, the reservation, Do Not Call and the staging test-number rules, exactly as for a
--    desktop draft. The phone then opens it with phase3_android_open_message.
-- 2. My day: the recruiter's daily calling numbers (phase2_today_calling), plus talk time,
--    callbacks done and still due, against daily targets that Management can set.

create table crm.calling_targets (
  scope text primary key check (scope='default' or length(scope) between 1 and 128),
  dials integer not null check (dials between 0 and 1000),
  connected integer not null check (connected between 0 and 1000),
  talk_minutes integer not null check (talk_minutes between 0 and 1440),
  updated_by text,
  updated_at timestamptz not null default clock_timestamp()
);
alter table crm.calling_targets enable row level security;
revoke all on crm.calling_targets from public,anon,authenticated,service_role;
insert into crm.calling_targets(scope,dials,connected,talk_minutes) values('default',80,25,60);

create function crm.dialer_followup_message(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  command crm.dialer_commands;
  device crm.dialer_devices;
  message crm.dialer_message_requests;
  body text := nullif(btrim(input->>'message_text'),'');
  target jsonb;
begin
  if caller.role<>'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  select * into device from crm.dialer_devices d where d.recruiter=caller.uid
    and d.device_key is not null and d.device_key::text=input->>'device_key' for update;
  if not found then raise insufficient_privilege; end if;
  if body is null or length(body)>500 then raise invalid_parameter_value; end if;
  select q.* into command from crm.dialer_commands q
    where q.id::text=input->>'command_id' and q.recruiter=caller.uid and q.sim_dialed_at is not null
      and not exists(select 1 from crm.call_interactions i where i.id=q.claim_id);
  if not found then raise insufficient_privilege; end if;
  begin
    target := crm.prepare_test_dial(caller.uid,jsonb_build_object('id',command.candidate_id,'claim_id',command.claim_id));
  exception when insufficient_privilege then target := null;
  end;
  if target is null or target='null'::jsonb then return '{"state":"unavailable"}'::jsonb; end if;
  select * into message from crm.dialer_message_requests m
    where m.recruiter=caller.uid and m.device_key=device.device_key and m.candidate_id=command.candidate_id
      and m.channel='whatsapp' and m.opened_at is null and m.expires_at>clock_timestamp()
    order by m.created_at limit 1;
  if found then
    update crm.dialer_message_requests set message_text=body where id=message.id;
  else
    insert into crm.dialer_message_requests(recruiter,device_key,candidate_id,claim_id,channel,expires_at,message_text)
      values(caller.uid,device.device_key,command.candidate_id,command.claim_id,'whatsapp',
        least((target->>'expires_at')::timestamptz,clock_timestamp()+interval '2 minutes'),body)
      returning * into message;
  end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,'queue Android whatsapp follow-up after call',command.candidate_id);
  return jsonb_build_object('state','queued','id',message.id);
end;
$$;
revoke all on function crm.dialer_followup_message(text,jsonb) from public,anon,authenticated,service_role;

create function crm.recruiter_my_day(actor_uid text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  today date := (now() at time zone 'Asia/Kolkata')::date;
  day_start timestamptz := today::timestamp at time zone 'Asia/Kolkata';
  day_end timestamptz := (today+1)::timestamp at time zone 'Asia/Kolkata';
  base jsonb := crm.recruiter_daily_calling(actor_uid);
  goal crm.calling_targets;
begin
  select * into goal from crm.calling_targets t where t.scope in (caller.uid,'default')
    order by (t.scope='default') limit 1;
  return base || jsonb_build_object(
    'talk_seconds',(select coalesce(floor(sum(extract(epoch from (s->>1)::timestamptz-(s->>0)::timestamptz))),0)
      from crm.dialer_commands d join crm.dialer_call_telemetry t on t.command_id=d.id
      cross join lateral jsonb_array_elements(t.segments) s
      where d.recruiter=caller.uid and d.sim_dialed_at>=day_start and d.sim_dialed_at<day_end and t.state='ended'),
    'callbacks_done',(select count(distinct b.candidate_id) from crm.candidate_callbacks b
      join crm.assignments a on a.candidate_id=b.candidate_id and a.recruiter=caller.uid and a.ended_at is null
      where b.scheduled_at>=day_start and b.scheduled_at<day_end
        and exists(select 1 from crm.call_interactions i where i.candidate_id=b.candidate_id
          and i.recruiter_uid=caller.uid and i.created_at>=b.scheduled_at-interval '15 minutes' and i.created_at<day_end)),
    'callbacks_pending',(select count(*) from crm.candidate_callbacks b
      join crm.assignments a on a.candidate_id=b.candidate_id and a.recruiter=caller.uid and a.ended_at is null
      where b.replaced_at is null and b.scheduled_at>=day_start and b.scheduled_at<day_end
        and not exists(select 1 from crm.call_interactions i where i.candidate_id=b.candidate_id
          and i.recruiter_uid=caller.uid and i.created_at>=b.scheduled_at-interval '15 minutes')),
    'target_dials',goal.dials,'target_connected',goal.connected,'target_talk_minutes',goal.talk_minutes);
end;
$$;
revoke all on function crm.recruiter_my_day(text) from public,anon,authenticated,service_role;

-- Management sets the default target (recruiter omitted) or one recruiter's target.
create function crm.calling_targets_admin(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  scope_key text := coalesce(nullif(input->>'recruiter',''),'default');
begin
  if caller.role<>'management' then raise insufficient_privilege; end if;
  if operation='phase2_calling_targets' then
    return coalesce((select jsonb_agg(jsonb_build_object('recruiter',nullif(t.scope,'default'),
      'label',m.label,'dials',t.dials,'connected',t.connected,'talk_minutes',t.talk_minutes)
      order by t.scope<>'default',m.label)
      from crm.calling_targets t left join crm.members m on m.uid=t.scope),'[]'::jsonb);
  end if;
  if scope_key<>'default' and not exists(select 1 from crm.members m where m.uid=scope_key and m.role='recruiter')
    then raise invalid_parameter_value; end if;
  if input->>'clear'='true' then
    if scope_key='default' then raise invalid_parameter_value; end if;
    delete from crm.calling_targets where scope=scope_key;
  else
    begin
      insert into crm.calling_targets(scope,dials,connected,talk_minutes,updated_by)
        values(scope_key,(input->>'dials')::int,(input->>'connected')::int,(input->>'talk_minutes')::int,caller.uid)
        on conflict(scope) do update set dials=excluded.dials,connected=excluded.connected,
          talk_minutes=excluded.talk_minutes,updated_by=caller.uid,updated_at=clock_timestamp();
    exception when not_null_violation or check_violation or invalid_text_representation then raise invalid_parameter_value;
    end;
  end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,'set daily calling target',null);
  return '"saved"'::jsonb;
end;
$$;
revoke all on function crm.calling_targets_admin(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_followup_my_day;
alter function public.careersync_crm_before_followup_my_day(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_followup_my_day(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase3_android_followup_message' then
    return crm.dialer_followup_message(actor_uid,coalesce(input,'{}'::jsonb));
  elsif operation='phase2_my_day' then
    return crm.recruiter_my_day(actor_uid);
  elsif operation in ('phase2_calling_targets','phase2_calling_targets_set') then
    return crm.calling_targets_admin(actor_uid,operation,coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_followup_my_day(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
