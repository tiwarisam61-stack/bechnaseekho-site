-- 1. Callbacks on time: a due callback is dialed before new leads (interview reminders stay first), and the
--    paired phone can list its recruiter's coming callbacks to alert five minutes before each one.
-- 2. Retry at a different time: a lead that did not answer today waits for the next part of the day
--    (before 11:30, 11:30-2:00, 2:00-4:30, after 4:30 IST). Unanswered leads of earlier days are tried
--    first when they were last called in another part of the day. This is only for automatic dialing.
-- 3. Calling script: a short pitch and the open requirements, shown during the call.
-- 4. WhatsApp after a good call: job or interview details as a draft the recruiter sends.
-- Assignment, Do Not Call, restrictions, dial limits and the 30-minute gap are unchanged.

create function crm.call_slot(at timestamptz) returns integer
language plpgsql stable set search_path='' as $$
declare
  clock time := (at at time zone 'Asia/Kolkata')::time;
begin
  return case when at is null then null when clock<time '11:30' then 1 when clock<time '14:00' then 2
    when clock<time '16:30' then 3 else 4 end;
end;
$$;

do $migration$
declare
  definition text := pg_get_functiondef('crm.phase2_queue(crm.members,jsonb)'::regprocedure);
  change text[];
begin
  foreach change slice 1 in array array[
    -- The priority numbers stay as they are (the CRM names the reason from them); only the order changes.
    ['order by r.priority,','order by case r.priority when 1 then 2 when 2 then 1 else r.priority end,'],
    ['else 4 end as priority',$p$when l.contact_status='Not Answered' and l.last_call>=l.day_start
        and crm.call_slot(l.last_call)=crm.call_slot(now()) then null
      else 4 end as priority$p$],
    ['case when r.priority=4 and r.last_call>=r.day_start then 1 else 0 end,',$p$case when r.priority=4 and r.last_call>=r.day_start then 2
      when r.priority=4 and r.contact_status='Not Answered' and crm.call_slot(r.last_call)=crm.call_slot(now()) then 1 else 0 end,$p$]
  ] loop
    if (length(definition)-length(replace(definition,change[1],'')))/length(change[1]) <> 1 then
      raise exception 'Unexpected recruiter queue definition near: %',change[1]; end if;
    definition := replace(definition,change[1],change[2]);
  end loop;
  execute definition;
end;
$migration$;

-- The recruiter behind a paired phone, or an error.
create function crm.dialer_caller(actor_uid text, input jsonb) returns crm.members
language plpgsql stable set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
begin
  if caller.role is distinct from 'recruiter' or not coalesce(crm.calling_enabled(),false)
    or not exists(select 1 from crm.dialer_devices d where d.recruiter=caller.uid
      and d.device_key is not null and d.device_key::text=input->>'device_key') then raise insufficient_privilege; end if;
  return caller;
end;
$$;

create function crm.dialer_script(caller crm.members, target uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  c crm.candidates;
begin
  select * into c from crm.candidates x where x.id=target;
  return jsonb_build_object(
    'opening',format('Hello %s, this is %s from the CareerSync recruitment team. Is this a good time to talk for two minutes?',
      split_part(btrim(c.name),' ',1),caller.label),
    'questions',jsonb_build_array('Are you looking for a job right now?','What work do you do now, and how much experience do you have?',
      'What salary do you expect, and when can you join?'),
    'closing','This job suits your profile. Shall I book your interview?',
    'jobs',coalesce((select jsonb_agg(to_jsonb(j)-'near'-'created_at' order by j.near desc,j.created_at desc) from (
      select q.id,q.company,q.role_title,q.city,q.salary,q.notes,q.created_at,
        coalesce(lower(btrim(q.city)) in (lower(btrim(c.fields->>'city')),lower(btrim(c.fields->>'preferred_location'))),false) as near
      from crm.requirements q where q.status='Open'
        and q.openings>(select count(*) from crm.recruitment_interviews i where i.requirement_id=q.id and i.joined_on is not null)
      order by near desc,q.created_at desc limit 8) j),'[]'::jsonb));
end;
$$;

create function crm.dialer_callbacks(caller crm.members) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.scheduled_at),'[]'::jsonb) from (
    select b.id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,b.scheduled_at
    from crm.candidate_callbacks b join crm.candidates c on c.id=b.candidate_id
    join crm.assignments a on a.candidate_id=c.id and a.ended_at is null and a.recruiter=caller.uid
    where b.replaced_at is null and b.scheduled_at>now() and b.scheduled_at<now()+interval '36 hours'
      and crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only') and c.ownership<>'On Hold'
    order by b.scheduled_at limit 50) x;
$$;

-- The server writes the message: the phone only names the opening, or the interview it is booking.
-- crm.dialer_followup_message then checks the phone, the open call, assignment and Do Not Call as before.
create function crm.dialer_good_call_message(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  job crm.requirements;
  company_name text;
  job_title text;
  meeting timestamp;
  body text;
begin
  if nullif(input->>'requirement_id','') is not null then
    begin select * into job from crm.requirements q where q.id=(input->>'requirement_id')::uuid and q.status='Open';
    exception when invalid_text_representation then raise invalid_parameter_value; end;
    if job.id is null then raise invalid_parameter_value; end if;
  end if;
  if input->>'kind'='interview' then
    company_name := coalesce(job.company,btrim(regexp_replace(input->>'company','\s+',' ','g')));
    job_title := coalesce(job.role_title,btrim(regexp_replace(input->>'role_title','\s+',' ','g')));
    if coalesce(length(company_name),0) not between 1 and 120 or coalesce(length(job_title),0) not between 1 and 120
      or coalesce(input->>'interview_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then raise invalid_parameter_value; end if;
    meeting := (input->>'interview_at')::timestamp;
    body := format('Hi, this is the CareerSync recruitment team. Your interview is booked: %s at %s, on %s at %s. Please reply YES to confirm, or tell us if you need another time.',
      job_title,company_name,to_char(meeting,'FMDy, FMDD Mon YYYY'),to_char(meeting,'FMHH12:MI AM'));
  elsif input->>'kind'='job' then
    body := 'Hi, this is the CareerSync recruitment team. Thank you for speaking with us'||case when job.id is null
      then ' about a job opportunity.' else format('. Here are the job details: %s at %s',job.role_title,job.company)
        ||coalesce(', '||btrim(job.city),'')||'.'||coalesce(' Salary: '||btrim(job.salary)||'.','') end
      ||' Please share your updated résumé so we can take this forward.';
  else
    raise invalid_parameter_value;
  end if;
  return crm.dialer_followup_message(actor_uid,jsonb_build_object('device_key',input->>'device_key',
    'command_id',input->>'command_id','message_text',left(body,500)));
end;
$$;

revoke all on function crm.call_slot(timestamptz),crm.dialer_caller(text,jsonb),crm.dialer_script(crm.members,uuid),
  crm.dialer_callbacks(crm.members),crm.dialer_good_call_message(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_call_script;
alter function public.careersync_crm_before_call_script(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_call_script(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
  target uuid;
begin
  if operation='phase3_android_callbacks' then
    return jsonb_build_object('rows',crm.dialer_callbacks(crm.dialer_caller(actor_uid,input)));
  elsif operation='phase3_android_good_call' then
    return crm.dialer_good_call_message(actor_uid,coalesce(input,'{}'::jsonb));
  elsif operation='phase3_android_script' then
    -- For a call requested from the desktop: the same details power dialing gets with each lead.
    caller := crm.dialer_caller(actor_uid,input);
    select d.candidate_id into target from crm.dialer_commands d where d.id::text=input->>'command_id'
      and d.recruiter=caller.uid and d.state='queued' and d.expires_at>clock_timestamp();
    if not found then raise insufficient_privilege; end if;
    return (select jsonb_build_object('candidate_code',crm.candidate_code(c.candidate_number),'candidate_name',c.name,
      'lead',crm.dialer_lead_card(target),'script',crm.dialer_script(caller,target)) from crm.candidates c where c.id=target);
  end if;
  result := crm.careersync_crm_before_call_script(actor_uid,operation,input);
  if operation='phase3_android_next' then
    caller := crm.dialer_caller(actor_uid,input);
    if result->>'state'='queued' then
      select d.candidate_id into target from crm.dialer_commands d
        where d.id=(result->>'id')::uuid and d.recruiter=caller.uid;
      return result||jsonb_build_object('script',crm.dialer_script(caller,target));
    elsif result->>'state'='empty' and crm.call_slot(now())<4 then
      -- Leads resting until the next part of the day, so "no more leads" is not misread.
      return result||jsonb_build_object('later',(select count(*) from crm.assignments a join crm.candidates c on c.id=a.candidate_id
        cross join lateral (select max(i.created_at) as at from crm.call_interactions i where i.candidate_id=c.id) last_call
        where a.recruiter=caller.uid and a.ended_at is null and c.contact_status='Not Answered'
          and last_call.at>=date_trunc('day',now(),'Asia/Kolkata') and crm.call_slot(last_call.at)=crm.call_slot(now())
          and crm.within_dial_limit(c.id,true)));
    end if;
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
