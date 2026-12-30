-- A YES on WhatsApp does the work it asked for, when the last message sent to the candidate was the template:
--   New job                        the lead becomes Interested and is called next, after due callbacks
--   Interview details or reminder  the interview is Confirmed, if its time is still the one in the message
--   Joining reminder               the reply is shown as a joining confirmation, if the date is unchanged
-- Any other reply, and a YES to a message the recruiter typed, is only shown, as before.
-- An answered inbound message keeps the template it answers in template_key and subject_id.

create function crm.whatsapp_is_yes(words text) returns boolean
language sql immutable set search_path='' as $$
  select regexp_replace(lower(btrim(words,E' .,!\n\r\t')),'[\s,]+',' ','g') in ('yes','y','yes sir','yes mam','yes maam','yes ma''am','yes madam',
    'yes please','ok yes','yes ok','yes interested','yes i am interested','yes i''m interested','i am interested','i''m interested','interested',
    'yes i am coming','yes i will come','yes confirm','yes confirmed','confirm','confirmed','haan','han','haa','haan ji','han ji','ji haan','ji han',
    'हाँ','हां','हाँ जी','हां जी','जी हाँ','जी हां');
$$;

-- When a lead said YES to a job and has not been called since. It lapses after 3 days.
create function crm.whatsapp_yes_at(target uuid) returns timestamptz
language plpgsql stable set search_path='' as $$
begin
  return (select max(m.created_at) from crm.whatsapp_messages m where m.candidate_id=target and m.direction='in' and m.template_key='job_opening'
    and m.created_at>now()-interval '3 days'
    and not exists(select 1 from crm.call_interactions i where i.candidate_id=target and i.created_at>=m.created_at));
end;
$$;

create function crm.whatsapp_yes_reply(reply_id text) returns void
language plpgsql set search_path='' as $$
declare
  reply crm.whatsapp_messages;
  asked crm.whatsapp_messages;
  meeting crm.recruitment_interviews;
  done text;
begin
  select * into reply from crm.whatsapp_messages m where m.wa_id=reply_id and m.direction='in';
  if not found or not crm.whatsapp_is_yes(reply.body) then return; end if;
  -- WhatsApp gives reply times in whole seconds.
  select * into asked from crm.whatsapp_messages m where m.candidate_id=reply.candidate_id and m.direction='out' and m.status<>'failed'
    and m.created_at<=reply.created_at+interval '1 second' order by m.created_at desc limit 1;
  if not found or asked.template_key is null or asked.created_at<reply.created_at-interval '7 days' or not crm.active_lead(reply.candidate_id)
    then return; end if;

  if asked.template_key='job_opening' then
    update crm.candidates c set contact_status=case when c.contact_status in ('Do Not Call','Wrong Number','Callback Requested') then c.contact_status else 'Interested' end,
      updated_at=now() where c.id=reply.candidate_id and c.contact_status not in ('Do Not Call','Wrong Number');
    if not found then return; end if;
    done := 'interested in the job';
  elsif asked.template_key in ('interview_details','interview_reminder') then
    select * into meeting from crm.recruitment_interviews i where i.id=asked.subject_id and i.candidate_id=reply.candidate_id
      and i.joined_on is null and i.interview_at>now()
      and strpos(asked.body,to_char(i.interview_at at time zone 'Asia/Kolkata','FMDD Mon YYYY, FMHH12:MI AM'))>0;
    if not found then return; end if;
    insert into crm.interview_confirmations(interview_id,interview_at,response,recorded_by)
      values(meeting.id,meeting.interview_at,'Confirmed',asked.sent_by)
      on conflict(interview_id) do update set interview_at=excluded.interview_at,response=excluded.response,
        recorded_by=excluded.recorded_by,recorded_at=clock_timestamp();
    done := 'interview confirmed';
  elsif asked.template_key='joining_reminder' then
    if not exists(select 1 from crm.joining_plans p join crm.recruitment_interviews i on i.id=p.interview_id where p.interview_id=asked.subject_id
        and i.joined_on is null and p.status='Expected' and strpos(asked.body,to_char(p.expected_on,'FMDD Mon YYYY'))>0) then return; end if;
    done := 'joining confirmed';
  else
    return;
  end if;
  update crm.whatsapp_messages m set template_key=asked.template_key,subject_id=asked.subject_id where m.id=reply.id;
  insert into crm.audit(actor,action,subject) values(asked.sent_by,'candidate said YES on WhatsApp: '||done,reply.candidate_id);
end;
$$;

revoke all on function crm.whatsapp_is_yes(text),crm.whatsapp_yes_at(uuid),crm.whatsapp_yes_reply(text) from public,anon,authenticated,service_role;

do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    -- The reply itself is always kept, even if acting on it fails.
    ['public.careersync_whatsapp(text,jsonb)',$p$on conflict (candidate_id) do update set state='agreed',recorded_by=null,recorded_at=clock_timestamp();
    end if;$p$,$p$on conflict (candidate_id) do update set state='agreed',recorded_by=null,recorded_at=clock_timestamp();
    else
      begin perform crm.whatsapp_yes_reply(input->>'wa_id');
      exception when others then raise warning 'WhatsApp YES not applied: %',sqlstate; end;
    end if;$p$],
    ['crm.whatsapp_view(crm.members,jsonb)',$p$'sent_by',m.label,$p$,
     $p$'sent_by',m.label,'answers',case when m.direction='in' then m.template_key end,$p$],
    ['crm.whatsapp_inbox(crm.members)',$p$left(m.body,160) as body,$p$,$p$left(m.body,160) as body,m.template_key as answers,$p$],
    -- A YES counts like a due callback: up to 4 calls a day.
    ['crm.dial_allowance(uuid,boolean)','promised := exists(','promised := crm.whatsapp_yes_at(target) is not null or exists('],
    -- An Interested lead that was never dialed still shows as not called.
    ['crm.lead_stage(uuid)',$p$c.contact_status not in ('Not Called','Status Unknown'))$p$,
     $p$c.contact_status not in ('Not Called','Status Unknown')
      and not (c.contact_status='Interested' and crm.whatsapp_yes_at(target) is not null))$p$],
    ['crm.phase2_queue(crm.members,jsonb)','as last_call','as last_call,crm.whatsapp_yes_at(c.id) as yes_at'],
    ['crm.phase2_queue(crm.members,jsonb)',$p$q.action='skip' and q.created_at>=d.day_start$p$,
     $p$q.action='skip' and q.created_at>=d.day_start and q.created_at>=coalesce(crm.whatsapp_yes_at(c.id),'-infinity')$p$],
    ['crm.phase2_queue(crm.members,jsonb)','(b.scheduled_at is null or q.created_at>=b.scheduled_at)',
     $p$(b.scheduled_at is null or q.created_at>=b.scheduled_at) and q.created_at>=coalesce(crm.whatsapp_yes_at(c.id),'-infinity')$p$],
    ['crm.phase2_queue(crm.members,jsonb)','when l.callback_at<=now() then 2','when l.callback_at<=now() then 2
      when l.yes_at is not null then 5'],
    ['crm.phase2_queue(crm.members,jsonb)','when 1 then 2 when 2 then 1 else','when 1 then 2 when 2 then 1 when 5 then 1.5 else'],
    ['crm.phase2_queue(crm.members,jsonb)','when 3 then extract(epoch from r.last_call)','when 3 then extract(epoch from r.last_call)
      when 5 then extract(epoch from r.yes_at)']
  ] loop
    definition := pg_get_functiondef(change[1]::regprocedure);
    if (length(definition)-length(replace(definition,change[2],'')))/length(change[2]) <> 1 then
      raise exception 'Unexpected definition of % near: %',change[1],change[2]; end if;
    execute replace(definition,change[2],change[3]);
  end loop;
end;
$migration$;
