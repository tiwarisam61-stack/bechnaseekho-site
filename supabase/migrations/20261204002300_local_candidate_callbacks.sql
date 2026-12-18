-- Isolated staging only. Store one current callback and retain every reschedule.
create table crm.candidate_callbacks (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references crm.candidates(id),
  scheduled_at timestamptz not null,
  booked_by text not null references crm.members(uid),
  booked_by_name text not null,
  created_at timestamptz not null default now(),
  replaced_at timestamptz,
  check ((scheduled_at at time zone 'Asia/Kolkata')::time between time '09:30' and time '19:00'),
  check (extract(second from scheduled_at at time zone 'Asia/Kolkata')=0)
);
create unique index crm_candidate_current_callback on crm.candidate_callbacks(candidate_id) where replaced_at is null;
alter table crm.candidate_callbacks enable row level security;
revoke all on crm.candidate_callbacks from public, anon, authenticated, service_role;

create function crm.manage_candidate_callback(caller crm.members, operation text, input jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  chosen_date text := input->>'date';
  chosen_time text := input->>'time';
  scheduled timestamptz;
  candidate crm.candidates;
  current_entry crm.candidate_callbacks;
  may_schedule boolean;
begin
  if caller.role not in ('leader','recruiter') then raise insufficient_privilege; end if;
  if operation='candidate_callback_set' then
    perform 1 from crm.candidates where id=target for update;
  end if;
  select * into candidate from crm.candidates c where c.id=target and crm.visible(caller,c);
  if not found then raise insufficient_privilege; end if;
  may_schedule := candidate.restriction in ('Available','Follow-up Only') and candidate.ownership <> 'On Hold';
  select * into current_entry from crm.candidate_callbacks where candidate_id=target and replaced_at is null;

  if operation='candidate_callback_set' then
    if not may_schedule then raise insufficient_privilege; end if;
    if chosen_date is null or chosen_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or chosen_time is null or chosen_time !~ '^[0-9]{2}:[0-9]{2}$'
    then raise invalid_parameter_value; end if;
    if chosen_time::time not between time '09:30' and time '19:00' then raise invalid_parameter_value; end if;
    scheduled := (chosen_date::date + chosen_time::time) at time zone 'Asia/Kolkata';
    if scheduled <= clock_timestamp() then raise invalid_parameter_value; end if;

    if current_entry.scheduled_at is distinct from scheduled then
      update crm.candidate_callbacks set replaced_at=now() where id=current_entry.id;
      insert into crm.candidate_callbacks(candidate_id,scheduled_at,booked_by,booked_by_name)
        values(target,scheduled,caller.uid,caller.label) returning * into current_entry;
      insert into crm.audit(actor,action,subject) values(caller.uid,'schedule candidate callback',target);
    end if;
  end if;
  return jsonb_build_object('may_schedule',may_schedule,'scheduled_at',current_entry.scheduled_at,
    'booked_by',current_entry.booked_by_name);
end;
$$;
revoke all on function crm.manage_candidate_callback(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_callbacks;
alter function public.careersync_crm_before_callbacks(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_callbacks(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('candidate_callback','candidate_callback_set') then
    return crm.manage_candidate_callback(crm.pilot_member(actor_uid),operation,input);
  end if;
  return crm.careersync_crm_before_callbacks(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
