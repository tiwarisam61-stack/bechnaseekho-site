-- A first WhatsApp message for a new lead: the recruiter picks one of the open jobs, and a YES starts the conversation.
-- Consent, STOP, the monthly limit and the 4-a-day limit apply as before. Locked until Meta approves the template;
-- then set active=true for key 'job_opening'.
insert into crm.whatsapp_templates(key,language,meta_name,label,body,place,active) values
('job_opening','en','careersync_job_opening','New job',E'Hello {{1}}, this is Team Bechnaseekho. We have a job opening that may suit you.\n\nRole: {{2}}\nCompany: {{3}}\nCity: {{4}}\nSalary: {{5}}\n\nReply YES if you are interested and our recruiter will call you. Reply STOP to stop these messages.',5,false);

create or replace function crm.whatsapp_choices(target uuid) returns table(key text,language text,meta_name text,label text,subject_id uuid,params text[],body text,place integer,at timestamptz)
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
    union all
    -- One per open job, for a lead without a coming interview or joining; one job message a day at most.
    select 'job_opening',q.id,q.company,q.role_title,q.id,null,null from crm.requirements q
      where q.status='Open'
        and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=target and (i.joined_on is not null or i.interview_at>now()))
        and not exists(select 1 from crm.recruitment_interviews i join crm.joining_plans p on p.interview_id=i.id where i.candidate_id=target and p.status='Expected')
        and not exists(select 1 from crm.whatsapp_messages w where w.candidate_id=target and w.direction='out' and w.template_key='job_opening'
          and w.status<>'failed' and w.created_at>now()-interval '24 hours')
  ), valued as (
    select t.*,f.id as subject,f.interview_at,(
      case f.key when 'job_opening' then array[
        crm.whatsapp_value(c.name,'-'),crm.whatsapp_value(f.role_title,'-'),crm.whatsapp_value(f.company,'-'),
        crm.whatsapp_value(q.city,'We will share it with you'),crm.whatsapp_value(q.salary,'We will discuss it with you')]
      when 'joining_reminder' then array[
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
  select v.key,v.language,v.meta_name,v.label||case v.key when 'job_opening' then ': '||v.params[2]||', '||v.params[3] else '' end,v.subject,v.params,
    replace(replace(replace(replace(replace(replace(replace(v.body,'{{1}}',v.params[1]),'{{2}}',v.params[2]),'{{3}}',v.params[3]),'{{4}}',v.params[4]),
      '{{5}}',coalesce(v.params[5],'')),'{{6}}',coalesce(v.params[6],'')),'{{7}}',coalesce(v.params[7],'')),v.place,v.interview_at
  from valued v;
$$;
