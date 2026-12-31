-- WhatsApp messages from numbers that are not in the CRM. They used to be dropped; now they wait here until
-- Management adds the person as a lead for a recruiter, or marks the number as not a candidate.
-- When a waiting number gets into the CRM in any way (added here, by a recruiter or by an upload), its messages
-- move to that candidate, where the recruiter sees them as new.
create table crm.whatsapp_unknown(
  id uuid primary key default gen_random_uuid(),
  phone text not null check(phone ~ '^\+[0-9]{8,15}$'),
  name text check(length(name)<=100),
  body text not null check(length(body)<=4096),
  wa_id text unique,
  created_at timestamptz not null default clock_timestamp(),
  ignored_by text,
  ignored_at timestamptz
);
create index whatsapp_unknown_phone on crm.whatsapp_unknown(phone,created_at desc);
alter table crm.whatsapp_unknown enable row level security;
revoke all on crm.whatsapp_unknown from public,anon,authenticated,service_role;

create function crm.whatsapp_keep_unknown(input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  -- One number can't fill the list.
  if (select count(*) from crm.whatsapp_unknown u where u.phone=input->>'phone' and u.created_at>now()-interval '24 hours')>=30 then return 'false'; end if;
  insert into crm.whatsapp_unknown(phone,name,body,wa_id,created_at)
    values(input->>'phone',nullif(left(btrim(regexp_replace(coalesce(input->>'name',''),'\s+',' ','g')),100),''),
      left(coalesce(nullif(btrim(input->>'text'),''),'(no text)'),4096),input->>'wa_id',
      least(clock_timestamp(),coalesce((input->>'at')::timestamptz,clock_timestamp())))
    on conflict (wa_id) do nothing;
  return 'true';
end;
$$;

create function crm.whatsapp_claim(number text, target uuid) returns void
language plpgsql set search_path='' as $$
declare
  last_word text;
begin
  if not exists(select 1 from crm.whatsapp_unknown u where u.phone=number) then return; end if;
  -- STOP and START count, although they came before the lead.
  select w.word into last_word from (select u.created_at,lower(btrim(u.body,' .!')) as word from crm.whatsapp_unknown u where u.phone=number) w
    where w.word in ('stop','unsubscribe','stop messages','बंद','बंद करो','बंद करें','start') order by w.created_at desc limit 1;
  if last_word is not null then
    insert into crm.whatsapp_consents(candidate_id,state) values(target,case when last_word='start' then 'agreed' else 'stopped' end)
      on conflict (candidate_id) do nothing;
  end if;
  with moved as (delete from crm.whatsapp_unknown u where u.phone=number returning u.*)
  insert into crm.whatsapp_messages(candidate_id,direction,body,phone,status,wa_id,created_at)
    select target,'in',m.body,m.phone,'received',m.wa_id,m.created_at from moved m on conflict (wa_id) do nothing;
end;
$$;

create function crm.whatsapp_claim_new_key() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform crm.whatsapp_claim(new.value,new.candidate_id);
  return null;
end;
$$;
create trigger whatsapp_claim_new_key after insert or update of value on crm.contact_keys
  for each row when (new.kind='phone') execute function crm.whatsapp_claim_new_key();

create function crm.whatsapp_unknown_list(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('phone',x.phone,'name',x.name,'total',x.total,'last_at',x.last_at,
      'messages',(select jsonb_agg(jsonb_build_object('id',r.id,'body',r.body,'created_at',r.created_at) order by r.created_at)
        from (select * from crm.whatsapp_unknown u where u.phone=x.phone order by u.created_at desc limit 5) r)) order by x.last_at desc)
    from (select u.phone,(array_agg(u.name order by u.created_at desc) filter(where u.name is not null))[1] as name,count(*) as total,max(u.created_at) as last_at
      from crm.whatsapp_unknown u group by u.phone having bool_or(u.ignored_at is null) order by max(u.created_at) desc limit 200) x),'[]'::jsonb);
end;
$$;

create function crm.whatsapp_unknown_decide(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  number text := input->>'phone';
  recruiter crm.members;
  result jsonb;
  target uuid;
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if coalesce(input->>'action','') not in ('add','ignore') then raise invalid_parameter_value; end if;
  perform 1 from crm.whatsapp_unknown u where u.phone=number for update;
  if not found then return jsonb_build_object('state','gone'); end if;

  if input->>'action'='ignore' then
    -- Hidden, not deleted. A new message from the number brings it back.
    update crm.whatsapp_unknown u set ignored_by=caller.uid,ignored_at=clock_timestamp() where u.phone=number and u.ignored_at is null;
    insert into crm.audit(actor,action,subject) values(caller.uid,'WhatsApp number marked not a candidate',null);
    return jsonb_build_object('state','ignored');
  end if;

  recruiter := crm.pilot_member(input->>'recruiter_uid');
  if recruiter.role is distinct from 'recruiter' then raise invalid_parameter_value; end if;
  -- The same checks as when that recruiter adds the candidate: valid details, Do Not Call and existing leads.
  result := crm.recruiter_add_lead(recruiter,jsonb_build_object('name',btrim(coalesce(input->>'name','')),'phone',number));
  if result->>'outcome'='created' then
    target := (result->>'candidate_id')::uuid;
    update crm.assignments a set actor=caller.uid,reason='From a WhatsApp message' where a.candidate_id=target and a.ended_at is null;
    insert into crm.audit(actor,action,subject) values(caller.uid,'lead added from a WhatsApp message',target);
  elsif result->>'outcome' in ('yours','exists') then
    select k.candidate_id into target from crm.contact_keys k where k.kind='phone' and k.value=number;
    if target is not null then perform crm.whatsapp_claim(number,target); end if;
    result := jsonb_build_object('outcome','exists','candidate_id',target);
  end if;
  return (result-'outcome')||jsonb_build_object('state',result->>'outcome');
end;
$$;

do $migration$
declare
  part constant text := $p$if target is null then return 'false'; end if;$p$;
  definition text := pg_get_functiondef('public.careersync_whatsapp(text,jsonb)'::regprocedure);
begin
  if (length(definition)-length(replace(definition,part,'')))/length(part) <> 1 then raise exception 'Unexpected definition near: %',part; end if;
  execute replace(definition,part,'if target is null then return crm.whatsapp_keep_unknown(input); end if;');
end;
$migration$;

revoke all on function crm.whatsapp_keep_unknown(jsonb),crm.whatsapp_claim(text,uuid),crm.whatsapp_claim_new_key(),
  crm.whatsapp_unknown_list(crm.members),crm.whatsapp_unknown_decide(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_whatsapp_unknown;
alter function public.careersync_crm_before_whatsapp_unknown(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_whatsapp_unknown(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_whatsapp_unknown' then
    return crm.whatsapp_unknown_list(crm.pilot_member(actor_uid));
  elsif operation='phase2_whatsapp_unknown_decide' then
    return crm.whatsapp_unknown_decide(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_whatsapp_unknown(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
