create table crm.dialer_voice_config (
  singleton boolean primary key check (singleton),
  live_calls boolean not null default false
);
insert into crm.dialer_voice_config(singleton) values (true);
alter table crm.dialer_voice_config enable row level security;
revoke all on crm.dialer_voice_config from public,anon,authenticated,service_role;

create function crm.live_voice_calls_enabled() returns boolean
language sql stable set search_path='' as $$
  select coalesce((select live_calls from crm.dialer_voice_config where singleton),false);
$$;
revoke all on function crm.live_voice_calls_enabled() from public,anon,authenticated,service_role;

create or replace function crm.prepare_test_dial(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  candidate crm.candidates;
  claim crm.call_claims;
  phone_number text;
  used_test_number boolean;
begin
  if caller.role is distinct from 'recruiter' or not coalesce(crm.calling_enabled(),false)
    then raise insufficient_privilege; end if;
  select c.* into candidate from crm.candidates c where c.id=(input->>'id')::uuid for update;
  if not found or not coalesce(crm.visible(caller,candidate),false)
    or not coalesce(crm.callable_lead(candidate,true),false)
    or not exists (
      select 1 from crm.assignments a where a.candidate_id=candidate.id
        and a.recruiter=caller.uid and a.ended_at is null
    ) then raise insufficient_privilege; end if;
  select q.* into claim from crm.call_claims q
    where q.candidate_id=candidate.id and q.id=(input->>'claim_id')::uuid and q.actor_uid=caller.uid;
  if not found or claim.expires_at<=clock_timestamp() then raise insufficient_privilege; end if;

  select d.phone into phone_number from crm.dialer_test_destinations d
    join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
    where d.candidate_id=candidate.id;
  used_test_number := found;
  if not used_test_number and crm.live_voice_calls_enabled() then
    select min(k.value) into phone_number from crm.contact_keys k
      where k.candidate_id=candidate.id and k.kind='phone' and k.value=crm.phone(k.value)
      having count(*)=1;
  end if;
  if phone_number is null then return 'null'::jsonb; end if;

  insert into crm.audit(actor,action,subject) values(caller.uid,
    case when used_test_number then 'prepare staging phone app handoff' else 'prepare live phone app handoff' end,
    candidate.id);
  return jsonb_build_object('uri','tel:' || phone_number,
    'expires_at',least(claim.expires_at,clock_timestamp()+interval '30 seconds'));
end;
$$;

create or replace function crm.test_channel_approved(target uuid, requested_channel text) returns boolean
language sql stable set search_path='' as $$
  select (requested_channel is not distinct from 'call' and crm.live_voice_calls_enabled() and (
    select count(*)=1 from crm.contact_keys k where k.candidate_id=target
      and k.kind='phone' and k.value=crm.phone(k.value)
  )) or exists(
    select 1 from crm.dialer_test_destinations d
      join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
      where d.candidate_id=target and requested_channel=any(d.channels)
  );
$$;
