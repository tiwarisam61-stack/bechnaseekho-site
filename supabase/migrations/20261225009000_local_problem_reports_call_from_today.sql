-- 1. Problem reports: a recruiter sends a short note from the phone with the app version and phone model
--    (phase3_android_report_problem). Management reads and closes them (phase2_problem_reports,
--    phase2_problem_report_close). The phone does not have to be paired, since pairing can be the problem.
-- 2. Call from today's list: the paired phone asks for one chosen lead (phase3_android_call_lead) and gets the same
--    kind of dial request as power dialing. phase2_call_start and phase3_android_queue make every check as before.

create table crm.problem_reports (
  id uuid primary key default gen_random_uuid(),
  reported_by text not null references crm.members(uid),
  message text not null check (length(message) between 5 and 500),
  app_version text not null check (length(app_version) between 1 and 40),
  phone_model text not null check (length(phone_model) between 1 and 120),
  default_phone_app boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  closed_by text references crm.members(uid),
  check ((closed_at is null)=(closed_by is null))
);
alter table crm.problem_reports enable row level security;
revoke all on crm.problem_reports from public,anon,authenticated,service_role;
create index problem_reports_recent on crm.problem_reports(created_at desc);
create index problem_reports_reporter on crm.problem_reports(reported_by,created_at);

create function crm.problem_report_save(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  note text := btrim(input->>'message');
  app text := btrim(input->>'app_version');
  phone text := btrim(input->>'phone_model');
begin
  if caller.role is distinct from 'recruiter' then raise insufficient_privilege; end if;
  if coalesce(length(note),0) not between 5 and 500 or coalesce(length(app),0) not between 1 and 40
    or coalesce(length(phone),0) not between 1 and 120 or jsonb_typeof(input->'default_phone_app') is distinct from 'boolean'
    then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(hashtext('problem report '||caller.uid));
  -- The same note sent twice, for example after a lost reply, is kept once.
  if exists(select 1 from crm.problem_reports r where r.reported_by=caller.uid and r.message=note
    and r.created_at>clock_timestamp()-interval '10 minutes') then return '{"state":"sent"}'::jsonb; end if;
  if (select count(*) from crm.problem_reports r where r.reported_by=caller.uid
    and r.created_at>clock_timestamp()-interval '1 day')>=20 then return '{"state":"limit"}'::jsonb; end if;
  insert into crm.problem_reports(reported_by,message,app_version,phone_model,default_phone_app)
    values(caller.uid,note,app,phone,(input->>'default_phone_app')::boolean);
  return '{"state":"sent"}'::jsonb;
end;
$$;

create function crm.problem_reports_list(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  return jsonb_build_object('open',(select count(*) from crm.problem_reports r where r.closed_at is null),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.closed_at is not null,x.created_at desc) from (
      select r.id,m.label as recruiter,m.team,r.message,r.app_version,r.phone_model,r.default_phone_app,r.created_at,r.closed_at
      from crm.problem_reports r join crm.members m on m.uid=r.reported_by
      where r.closed_at is null or r.closed_at>clock_timestamp()-interval '30 days'
      order by r.closed_at is not null,r.created_at desc limit 100) x),'[]'::jsonb));
end;
$$;

create function crm.problem_report_close(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  update crm.problem_reports r set closed_at=clock_timestamp(),closed_by=caller.uid
    where r.id::text=input->>'id' and r.closed_at is null;
  if not found and not exists(select 1 from crm.problem_reports r where r.id::text=input->>'id')
    then raise invalid_parameter_value; end if;
  return '"saved"'::jsonb;
end;
$$;

create function crm.dialer_call_lead(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  claim jsonb;
  queued jsonb;
  command crm.dialer_commands;
  handed_off boolean := false;
begin
  -- This request comes from the phone itself, so it is online (phase3_android_queue refuses an offline phone).
  update crm.dialer_devices set last_seen=clock_timestamp() where recruiter=caller.uid;
  select a.candidate_id into target from crm.assignments a
    where a.candidate_id::text=input->>'candidate_id' and a.recruiter=caller.uid and a.ended_at is null;
  if not found then raise insufficient_privilege; end if;

  -- One call at a time, as in crm.power_dial_next: a request waiting, a call still open, or an outcome owed.
  if exists(select 1 from crm.dialer_commands q where q.recruiter=caller.uid and q.state='queued'
    and q.expires_at>clock_timestamp()) then return '{"state":"call_waiting"}'::jsonb; end if;
  select q.* into command from crm.dialer_commands q
    join crm.call_claims a on a.id=q.claim_id and a.actor_uid=caller.uid and a.expires_at>clock_timestamp()
    where q.recruiter=caller.uid and q.state in ('redeemed','dialer_opened')
      and q.updated_at>clock_timestamp()-interval '2 hours'
      and not exists(select 1 from crm.call_interactions i where i.id=q.claim_id)
    order by q.updated_at desc limit 1;
  if found then return jsonb_build_object('state',case when command.sim_disconnected_at is null
    then 'call_in_progress' else 'outcome_needed' end); end if;

  begin
    claim := public.careersync_crm(caller.uid,'phase2_call_start',jsonb_build_object('id',target));
    queued := public.careersync_crm(caller.uid,'phase3_android_queue',jsonb_build_object('id',target,'claim_id',claim->>'claim_id'));
    if queued->>'state' is distinct from 'queued' then
      raise exception using errcode='P0001', message='call handoff refused';
    end if;
    handed_off := true;
  exception when others then
    -- The reservation and any request made above roll back.
    handed_off := false;
  end;
  if not handed_off then
    return jsonb_build_object('state','unavailable','reason',case
      when exists(select 1 from crm.call_interactions i where i.candidate_id=target
        and i.created_at>now()-interval '30 minutes') then 'called_recently'
      when not crm.within_dial_limit(target,false) then 'limit_reached'
      else 'not_allowed' end);
  end if;
  select * into strict command from crm.dialer_commands q
    where q.recruiter=caller.uid and q.claim_id=(claim->>'claim_id')::uuid;
  insert into crm.audit(actor,action,subject) values(caller.uid,'call lead from today list',target);
  return (select jsonb_build_object('state','queued','id',command.id,'expires_at',command.expires_at,
    'candidate_code',crm.candidate_code(c.candidate_number),'candidate_name',c.name,
    'lead',crm.dialer_lead_card(target),'script',crm.dialer_script(caller,target)) from crm.candidates c where c.id=target);
end;
$$;

revoke all on function crm.problem_report_save(crm.members,jsonb),crm.problem_reports_list(crm.members),
  crm.problem_report_close(crm.members,jsonb),crm.dialer_call_lead(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_problem_reports;
alter function public.careersync_crm_before_problem_reports(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_problem_reports(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase3_android_call_lead' then
    return crm.dialer_call_lead(crm.dialer_caller(actor_uid,input),input);
  elsif operation='phase3_android_report_problem' then
    return crm.problem_report_save(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  elsif operation='phase2_problem_reports' then
    return crm.problem_reports_list(crm.pilot_member(actor_uid));
  elsif operation='phase2_problem_report_close' then
    return crm.problem_report_close(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_problem_reports(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
