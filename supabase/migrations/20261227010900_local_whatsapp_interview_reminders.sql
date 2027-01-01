-- Automatic WhatsApp reminder on the evening before an interview (6:00 to 8:30 PM IST), off until Management turns it on.
-- It uses the approved "Interview reminder" template through crm.whatsapp_prepare, so consent, STOP, Do Not Call, the
-- daily limit for each candidate and the monthly limit all apply. Each interview time is tried once, so nobody is
-- charged for or reminded twice. A YES confirms the interview as before; the rest show on the recruiter's Today card.
alter table crm.whatsapp_settings add column auto_reminder boolean not null default false;
alter table crm.whatsapp_messages add column automatic boolean not null default false;

create table crm.whatsapp_reminders(
  interview_id uuid not null references crm.recruitment_interviews(id) on delete cascade,
  interview_at timestamptz not null,
  message_id uuid,
  result text not null default 'started',
  tried_at timestamptz not null default clock_timestamp(),
  primary key(interview_id,interview_at)
);
alter table crm.whatsapp_reminders enable row level security;
revoke all on crm.whatsapp_reminders from public,anon,authenticated,service_role;

-- Takes the next reminder that is due and returns the message for the server to send, or null when none is left.
create function crm.whatsapp_next_reminder(moment timestamptz) returns jsonb
language plpgsql set search_path='' as $$
declare
  local_time timestamp := moment at time zone 'Asia/Kolkata';
  tomorrow timestamptz := (date_trunc('day',local_time)+interval '1 day') at time zone 'Asia/Kolkata';
  meeting record;
  ready jsonb;
begin
  if local_time::time not between '18:00' and '20:30' then return null; end if;
  -- Also keeps two runs from taking the same interview.
  perform 1 from crm.whatsapp_settings s where s.enabled and s.auto_reminder for update;
  if not found or not exists(select 1 from crm.whatsapp_templates t where t.key='interview_reminder' and t.language='en' and t.active)
    or crm.whatsapp_used()>=(select s.monthly_limit from crm.whatsapp_settings s) then return null; end if;
  for meeting in
    select i.id,i.candidate_id,i.interview_at,a.recruiter from crm.recruitment_interviews i
      join crm.assignments a on a.candidate_id=i.candidate_id and a.ended_at is null
      where i.interview_at>=tomorrow and i.interview_at<tomorrow+interval '1 day' and i.joined_on is null and crm.active_lead(i.candidate_id)
        and crm.interview_response(i.id) is distinct from 'Not coming'
        and not exists(select 1 from crm.whatsapp_reminders r where r.interview_id=i.id and r.interview_at=i.interview_at)
        -- The recruiter has just sent the same time by hand.
        and not exists(select 1 from crm.whatsapp_messages m where m.candidate_id=i.candidate_id and m.subject_id=i.id and m.direction='out'
          and m.status<>'failed' and m.template_key in ('interview_details','interview_reminder') and m.created_at>moment-interval '12 hours'
          and strpos(m.body,to_char(i.interview_at at time zone 'Asia/Kolkata','FMDD Mon YYYY, FMHH12:MI AM'))>0)
      order by i.interview_at,i.id limit 50
  loop
    insert into crm.whatsapp_reminders(interview_id,interview_at) values(meeting.id,meeting.interview_at);
    begin
      ready := crm.whatsapp_prepare(jsonb_build_object('actor_uid',meeting.recruiter,'id',meeting.candidate_id,
        'key','interview_reminder','language','en','subject_id',meeting.id));
    exception when others then
      ready := jsonb_build_object('state','blocked','reason','error');
    end;
    update crm.whatsapp_reminders r set result=case when ready->>'state'='ready' then 'sent' else coalesce(ready->>'reason','error') end,
      message_id=(ready->>'message_id')::uuid where r.interview_id=meeting.id and r.interview_at=meeting.interview_at;
    if ready->>'state'='ready' then
      update crm.whatsapp_messages m set automatic=true where m.id=(ready->>'message_id')::uuid;
      insert into crm.audit(actor,action,subject) values('system:whatsapp','automatic interview reminder',meeting.candidate_id);
      return ready;
    end if;
  end loop;
  return null;
end;
$$;

-- What happened to the reminder, for interview rows the caller was already allowed to read.
create function crm.with_reminder_states(list jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(x.item||case when r.state is null then '{}'::jsonb else jsonb_build_object('reminder',r.state) end order by x.position),'[]'::jsonb)
  from jsonb_array_elements(list) with ordinality x(item,position)
  left join lateral (
    select case when m.id is null then case when w.result in ('consent','stopped') then w.result else 'not_sent' end
      when exists(select 1 from crm.whatsapp_messages n where n.candidate_id=m.candidate_id and n.direction='in' and n.created_at>=m.created_at) then 'replied'
      else m.status end as state
    from crm.whatsapp_reminders w join crm.recruitment_interviews i on i.id=w.interview_id and i.interview_at=w.interview_at
    left join crm.whatsapp_messages m on m.id=w.message_id where w.interview_id=(x.item->>'id')::uuid
  ) r on true;
$$;

create or replace function crm.whatsapp_settings_ops(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if input ?| array['enabled','monthly_limit','auto_reminder'] then
    if input ? 'enabled' and jsonb_typeof(input->'enabled')<>'boolean' then raise invalid_parameter_value; end if;
    if input ? 'auto_reminder' and jsonb_typeof(input->'auto_reminder')<>'boolean' then raise invalid_parameter_value; end if;
    if input ? 'monthly_limit' and coalesce(input->>'monthly_limit','') !~ '^[0-9]{1,5}$' then raise invalid_parameter_value; end if;
    update crm.whatsapp_settings s set enabled=coalesce((input->>'enabled')::boolean,s.enabled),
      auto_reminder=coalesce((input->>'auto_reminder')::boolean,s.auto_reminder),
      monthly_limit=coalesce((input->>'monthly_limit')::integer,s.monthly_limit),updated_by=caller.uid,updated_at=clock_timestamp()
      where s.only_row;
    insert into crm.audit(actor,action,subject) values(caller.uid,'change WhatsApp settings',null);
  end if;
  return (select jsonb_build_object('enabled',s.enabled,'monthly_limit',s.monthly_limit,'used',crm.whatsapp_used(),'auto_reminder',s.auto_reminder,
      'reminders',(select jsonb_build_object('sent',count(*) filter(where r.result='sent' and m.status is distinct from 'failed'),
        'not_sent',count(*) filter(where r.result<>'sent' or m.status='failed'))
        from crm.whatsapp_reminders r left join crm.whatsapp_messages m on m.id=r.message_id where r.tried_at>now()-interval '24 hours'))
    from crm.whatsapp_settings s);
end;
$$;

do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    ['public.careersync_whatsapp(text,jsonb)',$p$if action='prepare' then return crm.whatsapp_prepare(input);$p$,
     $p$if action='prepare' then return crm.whatsapp_prepare(input);
  elsif action='reminder' then return crm.whatsapp_next_reminder(now());$p$],
    ['crm.whatsapp_view(crm.members,jsonb)',$p$'sent_by',m.label,$p$,$p$'sent_by',case when m.automatic then 'Automatic' else m.label end,$p$]
  ] loop
    definition := pg_get_functiondef(change[1]::regprocedure);
    if (length(definition)-length(replace(definition,change[2],'')))/length(change[2]) <> 1 then
      raise exception 'Unexpected definition of % near: %',change[1],change[2]; end if;
    execute replace(definition,change[2],change[3]);
  end loop;
end;
$migration$;

revoke all on function crm.whatsapp_next_reminder(timestamptz),crm.with_reminder_states(jsonb),
  crm.whatsapp_settings_ops(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_whatsapp_reminders;
alter function public.careersync_crm_before_whatsapp_reminders(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_whatsapp_reminders(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb := crm.careersync_crm_before_whatsapp_reminders(actor_uid,operation,input);
begin
  if operation='phase2_recruiter_today' and jsonb_typeof(result->'interviews')='array' then
    return jsonb_set(result,'{interviews}',crm.with_reminder_states(result->'interviews'));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
