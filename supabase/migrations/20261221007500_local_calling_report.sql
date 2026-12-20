-- Calling records for any IST date range (up to 93 days, ending today at the latest).
-- Totals, one row per recruiter, and one row per day. Counting matches the Real Time Panel:
-- a dial is a SIM dial from the dialer, or a saved outcome with no SIM dial; connected means a
-- connected outcome. Talk time is the Android active-call time from call telemetry, clipped to the range.
-- Scope is decided here, not by the caller: a recruiter sees only their own records, a Team Leader
-- their team's recruiters, and Management every active recruiter.
-- input: {from?: 'YYYY-MM-DD', to?: 'YYYY-MM-DD', recruiter?: uid}. Both dates default to today.

create function crm.calling_report(actor_uid text, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  today date := (now() at time zone 'Asia/Kolkata')::date;
  from_day date;
  to_day date;
  from_at timestamptz;
  to_at timestamptz;
  only_uid text := nullif(input->>'recruiter','');
begin
  if caller.role is null or caller.role not in ('recruiter','leader','management')
    or not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
  begin
    from_day := coalesce(nullif(input->>'from','')::date, today);
    to_day := coalesce(nullif(input->>'to','')::date, today);
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value;
  end;
  if to_day<from_day or to_day>today or to_day-from_day>92 then raise invalid_parameter_value; end if;
  from_at := from_day::timestamp at time zone 'Asia/Kolkata';
  to_at := (to_day+1)::timestamp at time zone 'Asia/Kolkata';
  if caller.role='recruiter' then only_uid := caller.uid; end if;
  if only_uid is not null and not exists(select 1 from crm.members m where m.uid=only_uid and m.role='recruiter'
      and (caller.role='management' or (caller.role='leader' and m.team=caller.team) or m.uid=caller.uid))
    then raise insufficient_privilege; end if;

  return (
    with roster as materialized (
      select m.uid,m.label,m.team from crm.members m
      where m.role='recruiter' and (only_uid is null or m.uid=only_uid)
        and case caller.role when 'recruiter' then m.uid=caller.uid
          when 'leader' then m.active and m.team=caller.team
          else m.active end
    ), attempts as (
      select d.recruiter,d.candidate_id,i.outcome,(d.sim_dialed_at at time zone 'Asia/Kolkata')::date as day
        from roster r join crm.dialer_commands d on d.recruiter=r.uid
        left join crm.call_interactions i on i.id=d.claim_id and i.recruiter_uid=d.recruiter
        where d.sim_dialed_at>=from_at and d.sim_dialed_at<to_at
      union all
      select i.recruiter_uid,i.candidate_id,i.outcome,(i.created_at at time zone 'Asia/Kolkata')::date
        from roster r join crm.call_interactions i on i.recruiter_uid=r.uid
        where i.created_at>=from_at and i.created_at<to_at and not exists (
          select 1 from crm.dialer_commands d where d.claim_id=i.id and d.recruiter=i.recruiter_uid and d.sim_dialed_at is not null)
    ), classified as (
      select *,coalesce(outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested'),false) as connected
        from attempts
    ), talk as (
      select d.recruiter,(greatest(from_at,s.started) at time zone 'Asia/Kolkata')::date as day,
        greatest(0,extract(epoch from least(to_at,s.ended)-greatest(from_at,s.started))) as seconds
      from roster r join crm.dialer_commands d on d.recruiter=r.uid
      join crm.dialer_call_telemetry t on t.command_id=d.id
      cross join lateral (
        select (p->>0)::timestamptz as started,(p->>1)::timestamptz as ended from jsonb_array_elements(t.segments) p
        union all
        select t.active_since,t.observed_at where t.active_since is not null
      ) s
      where d.sim_dialed_at<to_at and t.observed_at>=from_at and s.ended>from_at and s.started<to_at
    ), interviews as (
      select i.recruiter_uid as recruiter,(i.arranged_at at time zone 'Asia/Kolkata')::date as day
        from roster r join crm.recruitment_interviews i on i.recruiter_uid=r.uid
        where i.arranged_at>=from_at and i.arranged_at<to_at
    ), per_recruiter as (
      select r.uid,r.label,r.team,
        (select count(*) from classified c where c.recruiter=r.uid) as total_dials,
        (select count(distinct c.candidate_id) from classified c where c.recruiter=r.uid) as unique_dials,
        (select count(*) from classified c where c.recruiter=r.uid and c.connected) as connected_calls,
        (select count(distinct c.candidate_id) from classified c where c.recruiter=r.uid and c.connected) as unique_connected,
        (select count(*) from classified c where c.recruiter=r.uid and c.outcome='Not Answered') as unanswered,
        (select count(*) from classified c where c.recruiter=r.uid and c.outcome='Busy') as busy,
        (select coalesce(floor(sum(t.seconds)),0) from talk t where t.recruiter=r.uid) as talk_seconds,
        (select count(*) from interviews i where i.recruiter=r.uid) as interviews
      from roster r
    ), per_day as (
      select g.day,
        (select count(*) from classified c where c.day=g.day) as total_dials,
        (select count(*) from classified c where c.day=g.day and c.connected) as connected_calls,
        (select coalesce(floor(sum(t.seconds)),0) from talk t where t.day=g.day) as talk_seconds,
        (select count(*) from interviews i where i.day=g.day) as interviews
      from (select d::date as day from generate_series(from_day::timestamp,to_day::timestamp,interval '1 day') d) g
    )
    select jsonb_build_object(
      'from',from_day,'to',to_day,
      'totals',(select jsonb_build_object(
        'total_dials',coalesce(sum(total_dials),0),'unique_dials',coalesce(sum(unique_dials),0),
        'connected_calls',coalesce(sum(connected_calls),0),'unique_connected',coalesce(sum(unique_connected),0),
        'unanswered',coalesce(sum(unanswered),0),'busy',coalesce(sum(busy),0),
        'talk_seconds',coalesce(sum(talk_seconds),0),'interviews',coalesce(sum(interviews),0),
        'recruiters',count(*)) from per_recruiter),
      'rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.connected_calls desc,p.total_dials desc,p.label) from per_recruiter p),'[]'),
      'days',coalesce((select jsonb_agg(to_jsonb(d) order by d.day desc) from per_day d),'[]'))
  );
end;
$$;
revoke all on function crm.calling_report(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_calling_report;
alter function public.careersync_crm_before_calling_report(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_calling_report(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_calling_report' then
    return crm.calling_report(actor_uid,coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_calling_report(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
