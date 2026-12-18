create table crm.dialer_devices (
  recruiter text primary key references crm.members(uid),
  pair_code uuid,
  pair_until timestamptz,
  device_key uuid unique,
  last_seen timestamptz
);
create table crm.dialer_commands (
  id uuid primary key default gen_random_uuid(),
  recruiter text not null references crm.dialer_devices(recruiter),
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  claim_id uuid not null unique,
  expires_at timestamptz not null,
  state text not null default 'queued' check (state in ('queued','redeemed','dialer_opened','launch_failed')),
  updated_at timestamptz not null default clock_timestamp()
);
alter table crm.dialer_devices enable row level security;
alter table crm.dialer_commands enable row level security;
revoke all on crm.dialer_devices,crm.dialer_commands from public,anon,authenticated,service_role;

create function crm.android_companion(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  device crm.dialer_devices;
  command crm.dialer_commands;
  handoff jsonb;
  candidate uuid;
  claim uuid;
begin
  if caller.role <> 'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  if operation='phase3_android_pair' then
    insert into crm.dialer_devices(recruiter,pair_code,pair_until)
    values (caller.uid,gen_random_uuid(),clock_timestamp()+interval '3 minutes')
    on conflict (recruiter) do update set pair_code=excluded.pair_code,pair_until=excluded.pair_until
    returning * into device;
    return jsonb_build_object('code',device.pair_code);
  end if;
  select * into device from crm.dialer_devices where recruiter=caller.uid for update;
  if operation='phase3_android_status' then
    select * into command from crm.dialer_commands q
      where q.recruiter=caller.uid and q.claim_id=(input->>'claim_id')::uuid;
    return jsonb_build_object('paired',device.device_key is not null,
      'online',coalesce(device.last_seen>clock_timestamp()-interval '15 seconds',false),
      'state',case when command.state='queued' and command.expires_at<=clock_timestamp() then 'expired' else command.state end);
  end if;
  if operation='phase3_android_revoke' then
    update crm.dialer_devices set device_key=null,last_seen=null,pair_code=null,pair_until=null where recruiter=caller.uid;
    update crm.dialer_commands set expires_at=clock_timestamp() where recruiter=caller.uid and state='queued';
    insert into crm.audit(actor,action) values(caller.uid,'revoke Android dialer pairing');
    return 'null'::jsonb;
  end if;
  if operation='phase3_android_bind' then
    if device.pair_code is null or device.pair_code is distinct from (input->>'code')::uuid
      or device.pair_until<=clock_timestamp() then raise insufficient_privilege; end if;
    update crm.dialer_commands set expires_at=clock_timestamp() where recruiter=caller.uid and state='queued';
    update crm.dialer_devices set device_key=gen_random_uuid(),pair_code=null,pair_until=null,last_seen=clock_timestamp()
      where recruiter=caller.uid returning * into device;
    insert into crm.audit(actor,action) values(caller.uid,'pair Android dialer');
    return jsonb_build_object('device_key',device.device_key);
  end if;
  if operation='phase3_android_queue' then
    if device.device_key is null or device.last_seen<=clock_timestamp()-interval '15 seconds' then
      return jsonb_build_object('state','offline');
    end if;
    candidate := (input->>'id')::uuid;
    claim := (input->>'claim_id')::uuid;
    if exists(select 1 from crm.dialer_commands q where q.claim_id=claim and q.recruiter=caller.uid) then
      return jsonb_build_object('state','already_requested');
    end if;
    handoff := crm.prepare_test_dial(caller.uid,input);
    if handoff='null'::jsonb then return jsonb_build_object('state','test_number_required'); end if;
    insert into crm.dialer_commands(recruiter,candidate_id,claim_id,expires_at)
    values(caller.uid,candidate,claim,(handoff->>'expires_at')::timestamptz);
    insert into crm.audit(actor,action,subject) values(caller.uid,'queue Android dial request',candidate);
    return jsonb_build_object('state','queued');
  end if;
  if device.device_key is null or device.device_key is distinct from (input->>'device_key')::uuid then
    raise insufficient_privilege;
  end if;
  update crm.dialer_devices set last_seen=clock_timestamp() where recruiter=caller.uid;
  if operation='phase3_android_poll' then
    return (select coalesce((select jsonb_build_object('id',q.id) from crm.dialer_commands q
      where q.recruiter=caller.uid and q.state='queued' and q.expires_at>clock_timestamp()
      order by q.updated_at limit 1),'null'::jsonb));
  end if;
  select * into command from crm.dialer_commands q where q.id=(input->>'command_id')::uuid
    and q.recruiter=caller.uid for update;
  if not found or command.expires_at<=clock_timestamp() then raise insufficient_privilege; end if;
  if operation='phase3_android_redeem' and command.state='queued' then
    handoff := crm.prepare_test_dial(caller.uid,jsonb_build_object('id',command.candidate_id,'claim_id',command.claim_id));
    if handoff='null'::jsonb then raise insufficient_privilege; end if;
    update crm.dialer_commands set state='redeemed',updated_at=clock_timestamp() where id=command.id;
    insert into crm.audit(actor,action,subject) values(caller.uid,'redeem Android dial request',command.candidate_id);
    return handoff || jsonb_build_object('expires_at',command.expires_at);
  end if;
  if operation in ('phase3_android_opened','phase3_android_failed') and command.state='redeemed' then
    update crm.dialer_commands set state=case when operation='phase3_android_opened' then 'dialer_opened' else 'launch_failed' end,
      updated_at=clock_timestamp() where id=command.id;
    insert into crm.audit(actor,action,subject) values(caller.uid,operation,command.candidate_id);
    return 'null'::jsonb;
  end if;
  raise insufficient_privilege;
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;

create or replace function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if left(operation,15)='phase3_android_' then return crm.android_companion(actor_uid,operation,input); end if;
  return crm.careersync_crm_before_dialer(actor_uid,operation,input);
end;
$$;
