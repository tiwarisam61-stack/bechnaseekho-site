-- Caller ID for candidates: when a call rings on the recruiter's paired phone, the Dialer asks who it
-- is. Only a candidate actively assigned to that recruiter is named; any other number gets nothing
-- back. When the call ends the phone logs it, which adds a note to the candidate's comments.

create table crm.dialer_incoming_calls (
  id uuid primary key default gen_random_uuid(),
  call_ref uuid not null unique,
  recruiter text not null references crm.members(uid),
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  rang_at timestamptz not null,
  answered boolean not null,
  talk_seconds integer not null check (talk_seconds between 0 and 14400),
  created_at timestamptz not null default clock_timestamp()
);
alter table crm.dialer_incoming_calls enable row level security;
revoke all on crm.dialer_incoming_calls from public,anon,authenticated,service_role;

-- The recruiter's own assigned candidate for this number, or null.
create function crm.dialer_caller(caller crm.members, raw_phone text) returns crm.candidates
language sql stable set search_path='' as $$
  select c.* from crm.contact_keys k
    join crm.candidates c on c.id=k.candidate_id
    join crm.assignments a on a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null
  where k.kind='phone' and k.value=crm.phone(raw_phone) and crm.visible(caller,c)
  order by a.started_at desc, c.id limit 1;
$$;
revoke all on function crm.dialer_caller(crm.members,text) from public,anon,authenticated,service_role;

create function crm.dialer_caller_id(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members;
  match crm.candidates;
  ref uuid;
  rang timestamptz;
  answered boolean;
  talk integer;
  inserted uuid;
begin
  caller := crm.pilot_member(actor_uid);
  if caller.role<>'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  if not exists(select 1 from crm.dialer_devices d where d.recruiter=caller.uid
    and d.device_key is not null and d.device_key::text=input->>'device_key') then raise insufficient_privilege; end if;
  if length(coalesce(input->>'phone','')) not between 1 and 32 then raise invalid_parameter_value; end if;
  match := crm.dialer_caller(caller,input->>'phone');

  if operation='phase3_android_caller_id' then
    if match.id is null then return 'null'::jsonb; end if;
    insert into crm.audit(actor,action,subject) values(caller.uid,'incoming caller identified',match.id);
    return jsonb_build_object('candidate_id',match.id,'candidate_code',crm.candidate_code(match.candidate_number),
      'name',match.name,'contact_status',match.contact_status,
      'callback_at',(select b.scheduled_at from crm.candidate_callbacks b
        where b.candidate_id=match.id and b.replaced_at is null order by b.scheduled_at desc limit 1));
  end if;

  -- phase3_android_incoming_log
  begin
    ref := (input->>'call_ref')::uuid;
    rang := (input->>'rang_at')::timestamptz;
    answered := (input->>'answered')::boolean;
    talk := coalesce((input->>'talk_seconds')::integer,0);
  exception when others then raise invalid_parameter_value;
  end;
  if ref is null or rang is null or answered is null or talk not between 0 and 14400
    or rang>clock_timestamp()+interval '5 minutes' or rang<clock_timestamp()-interval '7 days'
    or (not answered and talk<>0) then raise invalid_parameter_value; end if;
  if match.id is null then return '{"state":"ignored"}'::jsonb; end if;
  insert into crm.dialer_incoming_calls(call_ref,recruiter,candidate_id,rang_at,answered,talk_seconds)
    values(ref,caller.uid,match.id,rang,answered,talk)
    on conflict(call_ref) do nothing returning id into inserted;
  if inserted is not null then
    insert into crm.audit(actor,action,subject) values(caller.uid,
      case when answered then 'incoming candidate call answered' else 'incoming candidate call missed' end,match.id);
    perform crm.manage_candidate_comments(caller,'add_candidate_comment',jsonb_build_object(
      'id',match.id,'request_id',ref,
      'body',case when answered then 'Incoming call from candidate, answered on CareerSync Dialer · talk time '
          ||(talk/60)::text||' min '||lpad((talk%60)::text,2,'0')||' s'
        else 'Missed incoming call from candidate on CareerSync Dialer' end
        ||' · '||to_char(rang at time zone 'Asia/Kolkata','DD Mon YYYY, HH12:MI AM')||' IST'));
  end if;
  return '{"state":"recorded"}'::jsonb;
end;
$$;
revoke all on function crm.dialer_caller_id(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_caller_id;
alter function public.careersync_crm_before_caller_id(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_caller_id(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase3_android_caller_id','phase3_android_incoming_log') then
    return crm.dialer_caller_id(actor_uid,operation,coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_caller_id(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
