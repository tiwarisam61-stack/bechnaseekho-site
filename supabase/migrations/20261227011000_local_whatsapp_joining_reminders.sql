-- Automatic WhatsApp reminder on the evening before a joining date (6:00 to 8:30 PM IST), off until Management turns it on.
-- It works like the interview reminder: the approved "Joining reminder" template through crm.whatsapp_prepare, so consent,
-- STOP, Do Not Call and all limits apply, and each joining date is tried once. The same scheduled job sends both.
-- A YES is shown on the recruiter's joining calls. The joining itself is still confirmed by a Team Leader or Management.
alter table crm.whatsapp_settings add column auto_joining boolean not null default false;

create table crm.whatsapp_joining_reminders(
  interview_id uuid not null references crm.recruitment_interviews(id) on delete cascade,
  joining_on date not null,
  message_id uuid,
  result text not null default 'started',
  tried_at timestamptz not null default clock_timestamp(),
  primary key(interview_id,joining_on)
);
alter table crm.whatsapp_joining_reminders enable row level security;
revoke all on crm.whatsapp_joining_reminders from public,anon,authenticated,service_role;

-- Takes the next joining reminder that is due and returns the message for the server to send, or null when none is left.
create function crm.whatsapp_next_joining_reminder(moment timestamptz) returns jsonb
language plpgsql set search_path='' as $$
declare
  local_time timestamp := moment at time zone 'Asia/Kolkata';
  tomorrow date := local_time::date+1;
  joining record;
  ready jsonb;
begin
  if local_time::time not between '18:00' and '20:30' then return null; end if;
  -- Also keeps two runs from taking the same joining.
  perform 1 from crm.whatsapp_settings s where s.enabled and s.auto_joining for update;
  if not found or not exists(select 1 from crm.whatsapp_templates t where t.key='joining_reminder' and t.language='en' and t.active)
    or crm.whatsapp_used()>=(select s.monthly_limit from crm.whatsapp_settings s) then return null; end if;
  for joining in
    select i.id,i.candidate_id,p.expected_on,a.recruiter from crm.joining_plans p
      join crm.recruitment_interviews i on i.id=p.interview_id
      join crm.assignments a on a.candidate_id=i.candidate_id and a.ended_at is null
      where p.status='Expected' and p.expected_on=tomorrow and i.joined_on is null and crm.active_lead(i.candidate_id)
        and not exists(select 1 from crm.placements() j where j.candidate_id=i.candidate_id and j.joined_on>=(i.interview_at at time zone 'Asia/Kolkata')::date)
        and not exists(select 1 from crm.whatsapp_joining_reminders r where r.interview_id=i.id and r.joining_on=p.expected_on)
        -- The recruiter has just sent the same date by hand.
        and not exists(select 1 from crm.whatsapp_messages m where m.candidate_id=i.candidate_id and m.subject_id=i.id and m.direction='out'
          and m.status<>'failed' and m.template_key='joining_reminder' and m.created_at>moment-interval '12 hours'
          and strpos(m.body,to_char(p.expected_on,'FMDD Mon YYYY'))>0)
      order by i.id limit 50
  loop
    insert into crm.whatsapp_joining_reminders(interview_id,joining_on) values(joining.id,joining.expected_on);
    begin
      ready := crm.whatsapp_prepare(jsonb_build_object('actor_uid',joining.recruiter,'id',joining.candidate_id,
        'key','joining_reminder','language','en','subject_id',joining.id));
    exception when others then
      ready := jsonb_build_object('state','blocked','reason','error');
    end;
    update crm.whatsapp_joining_reminders r set result=case when ready->>'state'='ready' then 'sent' else coalesce(ready->>'reason','error') end,
      message_id=(ready->>'message_id')::uuid where r.interview_id=joining.id and r.joining_on=joining.expected_on;
    if ready->>'state'='ready' then
      update crm.whatsapp_messages m set automatic=true where m.id=(ready->>'message_id')::uuid;
      insert into crm.audit(actor,action,subject) values('system:whatsapp','automatic joining reminder',joining.candidate_id);
      return ready;
    end if;
  end loop;
  return null;
end;
$$;

-- Adds the candidate's YES, or what happened to the reminder, to joining rows the caller was already allowed to read.
-- Both count only for the joining date the row has now.
create function crm.with_joining_reminder_states(list jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(x.item||case when r.state is null then '{}'::jsonb else jsonb_build_object('reminder',r.state) end order by x.position),'[]'::jsonb)
  from jsonb_array_elements(list) with ordinality x(item,position)
  cross join lateral (select coalesce(x.item->>'interview_id',x.item->>'id')::uuid as id,(x.item->>'expected_on')::date as day) k
  cross join lateral (select case
    when exists(select 1 from crm.whatsapp_messages y join crm.whatsapp_messages o on o.candidate_id=y.candidate_id and o.subject_id=y.subject_id
        and o.template_key=y.template_key and o.direction='out' and o.created_at<=y.created_at+interval '1 second'
        and strpos(o.body,to_char(k.day,'FMDD Mon YYYY'))>0
      where y.direction='in' and y.template_key='joining_reminder' and y.subject_id=k.id) then 'yes'
    else (select case when m.id is null then case when w.result in ('consent','stopped') then w.result else 'not_sent' end
        when exists(select 1 from crm.whatsapp_messages n where n.candidate_id=m.candidate_id and n.direction='in' and n.created_at>=m.created_at) then 'replied'
        else m.status end
      from crm.whatsapp_joining_reminders w left join crm.whatsapp_messages m on m.id=w.message_id
      where w.interview_id=k.id and w.joining_on=k.day) end as state) r;
$$;

create or replace function crm.whatsapp_settings_ops(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if input ?| array['enabled','monthly_limit','auto_reminder','auto_joining'] then
    if exists(select 1 from unnest(array['enabled','auto_reminder','auto_joining']) k where input ? k and jsonb_typeof(input->k)<>'boolean')
      then raise invalid_parameter_value; end if;
    if input ? 'monthly_limit' and coalesce(input->>'monthly_limit','') !~ '^[0-9]{1,5}$' then raise invalid_parameter_value; end if;
    update crm.whatsapp_settings s set enabled=coalesce((input->>'enabled')::boolean,s.enabled),
      auto_reminder=coalesce((input->>'auto_reminder')::boolean,s.auto_reminder),
      auto_joining=coalesce((input->>'auto_joining')::boolean,s.auto_joining),
      monthly_limit=coalesce((input->>'monthly_limit')::integer,s.monthly_limit),updated_by=caller.uid,updated_at=clock_timestamp()
      where s.only_row;
    insert into crm.audit(actor,action,subject) values(caller.uid,'change WhatsApp settings',null);
  end if;
  return (select jsonb_build_object('enabled',s.enabled,'monthly_limit',s.monthly_limit,'used',crm.whatsapp_used(),
      'auto_reminder',s.auto_reminder,'auto_joining',s.auto_joining,
      'reminders',(select jsonb_build_object('sent',count(*) filter(where r.result='sent' and m.status is distinct from 'failed'),
        'not_sent',count(*) filter(where r.result<>'sent' or m.status='failed'))
        from crm.whatsapp_reminders r left join crm.whatsapp_messages m on m.id=r.message_id where r.tried_at>now()-interval '24 hours'),
      'joining_reminders',(select jsonb_build_object('sent',count(*) filter(where r.result='sent' and m.status is distinct from 'failed'),
        'not_sent',count(*) filter(where r.result<>'sent' or m.status='failed'))
        from crm.whatsapp_joining_reminders r left join crm.whatsapp_messages m on m.id=r.message_id where r.tried_at>now()-interval '24 hours'))
    from crm.whatsapp_settings s);
end;
$$;

do $migration$
declare
  definition text := pg_get_functiondef('public.careersync_whatsapp(text,jsonb)'::regprocedure);
  old_text text := 'return crm.whatsapp_next_reminder(now());';
begin
  if (length(definition)-length(replace(definition,old_text,'')))/length(old_text) <> 1 then
    raise exception 'Unexpected definition of public.careersync_whatsapp'; end if;
  execute replace(definition,old_text,'return coalesce(crm.whatsapp_next_reminder(now()),crm.whatsapp_next_joining_reminder(now()));');
end;
$migration$;

revoke all on function crm.whatsapp_next_joining_reminder(timestamptz),crm.with_joining_reminder_states(jsonb),
  crm.whatsapp_settings_ops(crm.members,jsonb) from public,anon,authenticated,service_role;

create or replace function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb := crm.careersync_crm_before_whatsapp_reminders(actor_uid,operation,input);
begin
  if operation='phase2_recruiter_today' then
    if jsonb_typeof(result->'interviews')='array' then
      result := jsonb_set(result,'{interviews}',crm.with_reminder_states(result->'interviews')); end if;
    if jsonb_typeof(result->'joinings_due')='array' then
      result := jsonb_set(result,'{joinings_due}',crm.with_joining_reminder_states(result->'joinings_due')); end if;
  elsif operation='phase2_selected' and jsonb_typeof(result->'rows')='array' then
    result := jsonb_set(result,'{rows}',crm.with_joining_reminder_states(result->'rows'));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
