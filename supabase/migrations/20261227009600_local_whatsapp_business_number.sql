-- One official WhatsApp Business number for everyone, used from the CRM (Meta's WhatsApp Cloud API, charged by Meta
-- per message). Off until Management turns it on, and it stays unusable until the server has Meta's credentials.
--   * Recruiters choose an approved template; the text and every value in it come from this database.
--   * Free text only as a reply, within 24 hours of the candidate's last message (Meta's rule).
--   * The candidate must have agreed to WhatsApp messages; a STOP reply blocks every later message.
--   * A monthly message limit, set by Management, caps what Meta can charge.
-- public.careersync_whatsapp is only for the CRM server (sending, and Meta's signed status and reply notices). It
-- returns a phone number, so the browser API never exposes it. Messages go out one at a time; there is no bulk send.

create table crm.whatsapp_settings (
  only_row boolean primary key default true check (only_row),
  enabled boolean not null default false,
  monthly_limit integer not null default 500 check (monthly_limit between 0 and 20000),
  updated_by text references crm.members(uid),
  updated_at timestamptz not null default clock_timestamp()
);
insert into crm.whatsapp_settings default values;

-- meta_name, language and body must match the template approved by Meta exactly.
create table crm.whatsapp_templates (
  key text not null,
  language text not null check (language in ('en','hi')),
  meta_name text not null,
  label text not null,
  body text not null,
  place integer not null,
  active boolean not null default true,
  primary key (key,language)
);
insert into crm.whatsapp_templates(key,language,meta_name,label,body,place) values
('interview_details','en','careersync_interview_details','Interview details',E'Hello {{1}}, your interview is booked.\n\nRole: {{2}}\nCompany: {{3}}\nDate and time: {{4}}\nAddress: {{5}}\nContact person: {{6}}\nPlease bring: {{7}}\n\nReply YES to confirm, or tell us if you need another time. Reply STOP to stop these messages.',1),
('interview_details','hi','careersync_interview_details','Interview details',E'नमस्ते {{1}}, आपका इंटरव्यू तय हो गया है।\n\nपद: {{2}}\nकंपनी: {{3}}\nतारीख और समय: {{4}}\nपता: {{5}}\nसंपर्क व्यक्ति: {{6}}\nसाथ लाएँ: {{7}}\n\nपक्का करने के लिए YES लिखें, या दूसरा समय चाहिए तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।',1),
('interview_reminder','en','careersync_interview_reminder','Interview reminder',E'Hello {{1}}, this is a reminder of your interview for {{2}} at {{3}} on {{4}}.\nAddress: {{5}}\n\nReply YES if you are coming, or tell us if you need another time. Reply STOP to stop these messages.',2),
('interview_reminder','hi','careersync_interview_reminder','Interview reminder',E'नमस्ते {{1}}, {{3}} में {{2}} के लिए आपका इंटरव्यू {{4}} को है।\nपता: {{5}}\n\nआ रहे हैं तो YES लिखें, या दूसरा समय चाहिए तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।',2),
('interview_missed','en','careersync_interview_missed','Missed interview',E'Hello {{1}}, you could not attend your interview for {{2}} at {{3}} on {{4}}. Reply with a day and time that suits you and we will try to arrange it again. Reply STOP to stop these messages.',3),
('interview_missed','hi','careersync_interview_missed','Missed interview',E'नमस्ते {{1}}, आप {{4}} को {{3}} में {{2}} के इंटरव्यू में नहीं आ पाए। जो दिन और समय ठीक हो वह लिखें, हम दोबारा इंटरव्यू रखने की कोशिश करेंगे। मैसेज बंद करने के लिए STOP लिखें।',3),
('joining_reminder','en','careersync_joining_reminder','Joining reminder',E'Hello {{1}}, your joining at {{2}} as {{3}} is on {{4}}. Reply YES if you are joining, or tell us if anything has changed. Reply STOP to stop these messages.',4),
('joining_reminder','hi','careersync_joining_reminder','Joining reminder',E'नमस्ते {{1}}, {{2}} में {{3}} के पद पर आपकी जॉइनिंग {{4}} को है। जॉइन कर रहे हैं तो YES लिखें, या कुछ बदला हो तो बताएँ। मैसेज बंद करने के लिए STOP लिखें।',4);

create table crm.whatsapp_consents (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  state text not null check (state in ('agreed','stopped')),
  recorded_by text references crm.members(uid),
  recorded_at timestamptz not null default clock_timestamp()
);
create table crm.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  direction text not null check (direction in ('out','in')),
  template_key text,
  language text,
  subject_id uuid,
  body text not null check (length(body) between 1 and 4096),
  sent_by text references crm.members(uid),
  phone text not null,
  status text not null check (status in ('sending','sent','delivered','read','failed','received')),
  error text,
  wa_id text unique,
  seen_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
create index whatsapp_messages_candidate on crm.whatsapp_messages(candidate_id,created_at desc);
create index whatsapp_messages_month on crm.whatsapp_messages(created_at) where direction='out';
create index whatsapp_messages_phone on crm.whatsapp_messages(phone,created_at desc);
create index whatsapp_messages_unseen on crm.whatsapp_messages(candidate_id) where direction='in' and seen_at is null;
alter table crm.whatsapp_settings enable row level security;
alter table crm.whatsapp_templates enable row level security;
alter table crm.whatsapp_consents enable row level security;
alter table crm.whatsapp_messages enable row level security;
revoke all on crm.whatsapp_settings,crm.whatsapp_templates,crm.whatsapp_consents,crm.whatsapp_messages from public,anon,authenticated,service_role;

create function crm.whatsapp_used() returns integer
language sql stable set search_path='' as $$
  select count(*)::integer from crm.whatsapp_messages m where m.direction='out' and m.status<>'failed'
    and m.created_at>=date_trunc('month',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
$$;

create function crm.whatsapp_window_open(target uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from crm.whatsapp_messages m where m.candidate_id=target and m.direction='in' and m.created_at>now()-interval '24 hours');
$$;

-- Meta refuses empty values, line breaks and long runs of spaces inside a value.
create function crm.whatsapp_value(raw text, fallback text) returns text
language sql immutable set search_path='' as $$
  select coalesce(nullif(left(btrim(regexp_replace(translate(coalesce(raw,''),'{}',''),'\s+',' ','g')),250),''),fallback);
$$;

-- The templates that make sense for this candidate now, with their values and the final text.
create function crm.whatsapp_choices(target uuid) returns table(key text,language text,meta_name text,label text,subject_id uuid,params text[],body text,place integer,at timestamptz)
language sql stable set search_path='' as $$
  with latest as (
    select i.*,o.outcome from crm.recruitment_interviews i left join crm.interview_outcomes o on o.interview_id=i.id
      where i.candidate_id=target order by i.interview_at desc limit 1
  ), facts as (
    select unnest(array['interview_details','interview_reminder']) as key,i.id,i.company,i.role_title,i.requirement_id,i.interview_at,null::date as joining
      from crm.recruitment_interviews i where i.candidate_id=target and i.joined_on is null and i.interview_at>now()
    union all
    select 'interview_missed',l.id,l.company,l.role_title,l.requirement_id,l.interview_at,null from latest l where l.outcome='No-show'
    union all
    select 'joining_reminder',i.id,i.company,i.role_title,i.requirement_id,i.interview_at,p.expected_on
      from crm.recruitment_interviews i join crm.joining_plans p on p.interview_id=i.id
      where i.candidate_id=target and i.joined_on is null and p.status='Expected' and p.expected_on>=(now() at time zone 'Asia/Kolkata')::date
  ), valued as (
    select t.*,f.id as subject,f.interview_at,(
      case f.key when 'joining_reminder' then array[
        crm.whatsapp_value(c.name,'-'),crm.whatsapp_value(f.company,'-'),crm.whatsapp_value(f.role_title,'-'),to_char(f.joining,'FMDD Mon YYYY')]
      else (array[crm.whatsapp_value(c.name,'-'),crm.whatsapp_value(f.role_title,'-'),crm.whatsapp_value(f.company,'-'),
        to_char(f.interview_at at time zone 'Asia/Kolkata','FMDD Mon YYYY, FMHH12:MI AM'),
        crm.whatsapp_value(q.interview_address,case t.language when 'hi' then 'हम आपको बताएँगे' else 'We will share it with you' end),
        crm.whatsapp_value(q.contact_person,case t.language when 'hi' then 'रिसेप्शन पर पूछें' else 'Ask at the reception' end),
        crm.whatsapp_value(q.documents,case t.language when 'hi' then 'रिज़्यूमे और एक फोटो पहचान पत्र' else 'Résumé and a photo ID' end)
        ])[1:case f.key when 'interview_details' then 7 when 'interview_reminder' then 5 else 4 end] end) as params
    from facts f join crm.whatsapp_templates t on t.key=f.key and t.active
    join crm.candidates c on c.id=target
    left join crm.requirements q on q.id=f.requirement_id
  )
  select v.key,v.language,v.meta_name,v.label,v.subject,v.params,
    replace(replace(replace(replace(replace(replace(replace(v.body,'{{1}}',v.params[1]),'{{2}}',v.params[2]),'{{3}}',v.params[3]),'{{4}}',v.params[4]),
      '{{5}}',coalesce(v.params[5],'')),'{{6}}',coalesce(v.params[6],'')),'{{7}}',coalesce(v.params[7],'')),v.place,v.interview_at
  from valued v;
$$;

-- Why this caller may not message this candidate now, or null. Raises when they may not see the candidate at all.
create function crm.whatsapp_block(caller crm.members, target uuid) returns text
language plpgsql stable set search_path='' as $$
declare
  c crm.candidates;
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') or not coalesce(crm.calling_enabled(),false)
    then raise insufficient_privilege; end if;
  select * into c from crm.candidates x where x.id=target;
  if not found or not coalesce(crm.visible(caller,c),false) or (caller.role='recruiter' and not exists(select 1 from crm.assignments a
      where a.candidate_id=target and a.recruiter=caller.uid and a.ended_at is null)) then raise insufficient_privilege; end if;
  return case
    when not (select s.enabled from crm.whatsapp_settings s) then 'off'
    when not crm.active_lead(target) or c.restriction not in ('Available','Follow-up Only') or c.ownership='On Hold'
      or c.contact_status in ('Do Not Call','Wrong Number') then 'restricted'
    when exists(select 1 from crm.whatsapp_consents k where k.candidate_id=target and k.state='stopped') then 'stopped'
    when crm.call_number(target) is null or not crm.test_channel_approved(target,'whatsapp') then 'no_number'
    when crm.whatsapp_used()>=(select s.monthly_limit from crm.whatsapp_settings s) then 'limit' end;
end;
$$;

create function crm.whatsapp_view(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  blocked text;
begin
  begin target := (input->>'id')::uuid; exception when invalid_text_representation then raise invalid_parameter_value; end;
  blocked := crm.whatsapp_block(caller,target);
  if caller.role='recruiter' then
    update crm.whatsapp_messages m set seen_at=clock_timestamp() where m.candidate_id=target and m.direction='in' and m.seen_at is null;
  end if;
  return jsonb_build_object('enabled',blocked is distinct from 'off','blocked',blocked,'window_open',crm.whatsapp_window_open(target),
    'agreed',exists(select 1 from crm.whatsapp_consents k where k.candidate_id=target and k.state='agreed'),
    'choices',coalesce((select jsonb_agg(jsonb_build_object('key',c.key,'language',c.language,'label',c.label,'subject_id',c.subject_id,'preview',c.body)
      order by c.place,c.at,c.language) from crm.whatsapp_choices(target) c),'[]'::jsonb),
    'messages',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'direction',m.direction,'body',m.body,'status',m.status,'error',m.error,
        'sent_by',m.label,'created_at',m.created_at) order by m.created_at)
      from (select w.*,p.label from crm.whatsapp_messages w left join crm.members p on p.uid=w.sent_by where w.candidate_id=target
        order by w.created_at desc limit 50) m),'[]'::jsonb));
end;
$$;

create function crm.whatsapp_inbox(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
    select distinct on (c.id) c.id as candidate_id,c.name as candidate_name,crm.candidate_code(c.candidate_number) as candidate_code,
      left(m.body,160) as body,m.created_at
    from crm.whatsapp_messages m join crm.candidates c on c.id=m.candidate_id
    join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
    where m.direction='in' and m.seen_at is null and crm.in_scope(caller,a.recruiter) and crm.visible(caller,c)
    order by c.id,m.created_at desc limit 200) x),'[]'::jsonb);
end;
$$;

create function crm.whatsapp_settings_ops(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if input ? 'enabled' or input ? 'monthly_limit' then
    if input ? 'enabled' and jsonb_typeof(input->'enabled')<>'boolean' then raise invalid_parameter_value; end if;
    if input ? 'monthly_limit' and coalesce(input->>'monthly_limit','') !~ '^[0-9]{1,5}$' then raise invalid_parameter_value; end if;
    update crm.whatsapp_settings s set enabled=coalesce((input->>'enabled')::boolean,s.enabled),
      monthly_limit=coalesce((input->>'monthly_limit')::integer,s.monthly_limit),updated_by=caller.uid,updated_at=clock_timestamp();
    insert into crm.audit(actor,action,subject) values(caller.uid,'change WhatsApp settings',null);
  end if;
  return (select jsonb_build_object('enabled',s.enabled,'monthly_limit',s.monthly_limit,'used',crm.whatsapp_used()) from crm.whatsapp_settings s);
end;
$$;

create function crm.whatsapp_prepare(input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(input->>'actor_uid');
  target uuid;
  choice record;
  words text := nullif(btrim(coalesce(input->>'text','')),'');
  blocked text;
  saved crm.whatsapp_messages;
begin
  begin target := (input->>'id')::uuid; exception when invalid_text_representation then raise invalid_parameter_value; end;
  -- One send at a time, so two recruiters cannot pass the monthly limit together.
  perform 1 from crm.whatsapp_settings for update;
  blocked := crm.whatsapp_block(caller,target);
  if blocked is not null then return jsonb_build_object('state','blocked','reason',blocked); end if;
  if not exists(select 1 from crm.whatsapp_consents k where k.candidate_id=target) and input->'agreed' is distinct from 'true'::jsonb
    then return '{"state":"blocked","reason":"consent"}'; end if;
  if words is not null then
    if length(words)>1000 then raise invalid_parameter_value; end if;
    if not crm.whatsapp_window_open(target) then return '{"state":"blocked","reason":"window"}'; end if;
    select null::text as key,null::text as language,null::text as meta_name,null::uuid as subject_id,null::text[] as params,words as body into choice;
  else
    select * into choice from crm.whatsapp_choices(target) c
      where c.key=input->>'key' and c.language=input->>'language' and c.subject_id::text=input->>'subject_id';
    if not found then raise invalid_parameter_value; end if;
    if exists(select 1 from crm.whatsapp_messages m where m.candidate_id=target and m.direction='out' and m.status<>'failed'
        and m.template_key=choice.key and m.body=choice.body and m.created_at>now()-interval '12 hours')
      then return '{"state":"blocked","reason":"duplicate"}'; end if;
  end if;
  if (select count(*) from crm.whatsapp_messages m where m.candidate_id=target and m.direction='out' and m.template_key is not null
      and m.status<>'failed' and m.created_at>now()-interval '24 hours')>=4 and words is null
    then return '{"state":"blocked","reason":"daily"}'; end if;
  insert into crm.whatsapp_consents(candidate_id,state,recorded_by) values(target,'agreed',caller.uid) on conflict do nothing;
  insert into crm.whatsapp_messages(candidate_id,direction,template_key,language,subject_id,body,sent_by,phone,status)
    values(target,'out',choice.key,choice.language,choice.subject_id,choice.body,caller.uid,crm.call_number(target),'sending') returning * into saved;
  insert into crm.audit(actor,action,subject) values(caller.uid,'send WhatsApp message',target);
  return jsonb_build_object('state','ready','message_id',saved.id,'phone',saved.phone,'text',words,
    'meta_name',choice.meta_name,'language',choice.language,'params',to_jsonb(choice.params));
end;
$$;

create function public.careersync_whatsapp(action text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  target uuid;
  words text;
begin
  if action='prepare' then return crm.whatsapp_prepare(input);
  elsif action='status' then
    -- Notices can arrive late, twice or out of order: a message only moves forward.
    update crm.whatsapp_messages m set wa_id=coalesce(m.wa_id,input->>'wa_id'),error=case when input->>'status'='failed' then left(input->>'error',300) else m.error end,
        status=case when input->>'status'='failed' then case when m.status in ('delivered','read') then m.status else 'failed' end
          when array_position(array['sending','sent','delivered','read'],input->>'status')>coalesce(array_position(array['sending','sent','delivered','read'],m.status),0)
            and m.status<>'failed' then input->>'status' else m.status end
      where m.direction='out' and (m.id::text=input->>'message_id' or m.wa_id=input->>'wa_id')
        and input->>'status' in ('sent','delivered','read','failed');
    return to_jsonb(found);
  elsif action='inbound' then
    -- Whoever this number was last messaged as, otherwise a lead with that number. Unknown numbers are not kept.
    select m.candidate_id into target from crm.whatsapp_messages m where m.phone=input->>'phone' order by m.created_at desc limit 1;
    if target is null then
      select k.candidate_id into target from crm.contact_keys k where k.kind='phone' and k.value=input->>'phone' limit 1;
    end if;
    if target is null then return 'false'; end if;
    words := left(coalesce(nullif(btrim(input->>'text'),''),'(no text)'),4096);
    insert into crm.whatsapp_messages(candidate_id,direction,body,phone,status,wa_id,created_at)
      values(target,'in',words,input->>'phone','received',input->>'wa_id',least(clock_timestamp(),coalesce((input->>'at')::timestamptz,clock_timestamp())))
      on conflict (wa_id) do nothing;
    if not found then return 'true'; end if;
    if lower(btrim(words,' .!')) in ('stop','unsubscribe','stop messages','बंद','बंद करो','बंद करें') then
      insert into crm.whatsapp_consents(candidate_id,state) values(target,'stopped')
        on conflict (candidate_id) do update set state='stopped',recorded_by=null,recorded_at=clock_timestamp();
    elsif lower(btrim(words,' .!'))='start' then
      insert into crm.whatsapp_consents(candidate_id,state) values(target,'agreed')
        on conflict (candidate_id) do update set state='agreed',recorded_by=null,recorded_at=clock_timestamp();
    end if;
    return 'true';
  end if;
  raise invalid_parameter_value;
end;
$$;
revoke all on function public.careersync_whatsapp(text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_whatsapp(text,jsonb) to service_role;

revoke all on function crm.whatsapp_used(),crm.whatsapp_window_open(uuid),crm.whatsapp_value(text,text),crm.whatsapp_choices(uuid),
  crm.whatsapp_block(crm.members,uuid),crm.whatsapp_view(crm.members,jsonb),crm.whatsapp_inbox(crm.members),
  crm.whatsapp_settings_ops(crm.members,jsonb),crm.whatsapp_prepare(jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_whatsapp;
alter function public.careersync_crm_before_whatsapp(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_whatsapp(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_whatsapp' then
    return crm.whatsapp_view(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_whatsapp_inbox' then
    return crm.whatsapp_inbox(crm.pilot_member(actor_uid));
  elsif operation='phase2_whatsapp_settings' then
    return crm.whatsapp_settings_ops(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_whatsapp(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
