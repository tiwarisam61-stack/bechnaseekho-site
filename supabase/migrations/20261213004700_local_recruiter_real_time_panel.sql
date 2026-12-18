alter table crm.recruitment_interviews add column arranged_at timestamptz;
alter table crm.recruitment_interviews alter column arranged_at set default now();
create index crm_interviews_arranged_today on crm.recruitment_interviews(recruiter_uid,arranged_at);
create index crm_sim_calls_by_recruiter on crm.dialer_commands(recruiter,sim_dialed_at desc);

create table crm.recruiter_availability (
  recruiter text primary key references crm.members(uid),
  status text not null check (status in ('available','lunch','tea','bio')),
  changed_at timestamptz not null
);
alter table crm.recruiter_availability enable row level security;
revoke all on crm.recruiter_availability from public,anon,authenticated,service_role;

create function crm.recruiter_live_panel(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  checked_at timestamptz := clock_timestamp();
  today date := (checked_at at time zone 'Asia/Kolkata')::date;
  day_start timestamptz := today::timestamp at time zone 'Asia/Kolkata';
  day_end timestamptz := (today+1)::timestamp at time zone 'Asia/Kolkata';
  selected_status text := input->>'status';
begin
  if not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
  if operation in ('phase2_my_availability','phase2_set_availability') then
    if caller.role is distinct from 'recruiter' then raise insufficient_privilege; end if;
    if operation='phase2_set_availability' then
      if selected_status is null or selected_status not in ('available','lunch','tea','bio')
        then raise invalid_parameter_value; end if;
      insert into crm.recruiter_availability(recruiter,status,changed_at)
        values(caller.uid,selected_status,checked_at)
        on conflict(recruiter) do update set status=excluded.status,changed_at=excluded.changed_at;
      insert into crm.audit(actor,action) values(caller.uid,'recruiter availability: '||selected_status);
    end if;
    return jsonb_build_object('status',coalesce((select a.status from crm.recruiter_availability a
      where a.recruiter=caller.uid and a.changed_at>=day_start),'available'));
  end if;

  if caller.role is null or caller.role not in ('leader','management') then raise insufficient_privilege; end if;
  return (
    with roster as materialized (
      select m.uid,m.label,m.team from crm.members m
      where m.active and m.role='recruiter' and (caller.role='management' or m.team=caller.team)
    ), attempts as (
      select d.recruiter,d.candidate_id,i.outcome,d.sim_dialed_at,d.sim_disconnected_at
        from roster r join crm.dialer_commands d on d.recruiter=r.uid
        left join crm.call_interactions i on i.id=d.claim_id and i.recruiter_uid=d.recruiter
        where d.sim_dialed_at>=day_start and d.sim_dialed_at<day_end
      union all
      select i.recruiter_uid,i.candidate_id,i.outcome,null::timestamptz,null::timestamptz
        from roster r join crm.call_interactions i on i.recruiter_uid=r.uid
        where i.created_at>=day_start and i.created_at<day_end and not exists (
          select 1 from crm.dialer_commands d where d.claim_id=i.id and d.recruiter=i.recruiter_uid and d.sim_dialed_at is not null)
    ), classified as (
      select *,outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested') as connected
        from attempts
    ), metrics as (
      select recruiter,count(*) as total_dials,count(distinct candidate_id) as unique_dials,
        count(*) filter(where connected) as connected_calls,
        count(distinct candidate_id) filter(where connected) as unique_connected,
        floor(sum(extract(epoch from least(sim_disconnected_at,day_end)-sim_dialed_at))
          filter(where sim_disconnected_at is not null)) as dial_elapsed_seconds
      from classified group by recruiter
    ), rows as (
      select r.uid,r.label,r.team,
        case when phone.online and latest.sim_dialed_at is not null and latest.sim_disconnected_at is null
               and latest.sim_dialed_at>checked_at-interval '10 minutes' then 'dial_started'
             when phone.online and latest.sim_dialed_at is null and latest.state in ('queued','redeemed')
               and latest.expires_at>checked_at then 'waiting'
             when a.status is not null and a.status<>'available' then a.status
             when phone.online then 'idle'
             else 'offline' end as status,
        latest.sim_dialed_at as dialed_at,
        coalesce(m.total_dials,0) as total_dials,coalesce(m.unique_dials,0) as unique_dials,
        coalesce(m.connected_calls,0) as connected_calls,coalesce(m.unique_connected,0) as unique_connected,
        m.dial_elapsed_seconds,
        (select count(*) from crm.recruitment_interviews i
          where i.recruiter_uid=r.uid and i.arranged_at>=day_start and i.arranged_at<day_end) as interviews
      from roster r left join metrics m on m.recruiter=r.uid
      left join crm.recruiter_availability a on a.recruiter=r.uid and a.changed_at>=day_start
      left join crm.dialer_devices d on d.recruiter=r.uid
      cross join lateral (select coalesce(d.device_key is not null
        and d.last_seen>checked_at-interval '15 seconds',false) as online) phone
      left join lateral (
        select q.state,q.expires_at,q.sim_dialed_at,q.sim_disconnected_at from crm.dialer_commands q
        where q.recruiter=r.uid and q.updated_at>checked_at-interval '10 minutes'
        order by q.updated_at desc,q.id desc limit 1
      ) latest on true
    )
    select jsonb_build_object('day',today,'rows',coalesce(jsonb_agg(to_jsonb(rows) order by label,uid),'[]'))
      from rows
  );
end;
$$;
revoke all on function crm.recruiter_live_panel(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_live_panel;
alter function public.careersync_crm_before_live_panel(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_live_panel(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase2_live_panel','phase2_my_availability','phase2_set_availability') then
    return crm.recruiter_live_panel(actor_uid,operation,input);
  end if;
  return crm.careersync_crm_before_live_panel(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
