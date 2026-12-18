create function crm.recruiter_daily_calling(actor_uid text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  today date := (now() at time zone 'Asia/Kolkata')::date;
  day_start timestamptz := today::timestamp at time zone 'Asia/Kolkata';
  day_end timestamptz := (today+1)::timestamp at time zone 'Asia/Kolkata';
begin
  if caller.role is distinct from 'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  return (
    with attempts as (
      select d.candidate_id,i.outcome,d.sim_dialed_at,d.sim_disconnected_at
        from crm.dialer_commands d
        left join crm.call_interactions i on i.id=d.claim_id and i.recruiter_uid=d.recruiter
        where d.recruiter=caller.uid and d.sim_dialed_at>=day_start and d.sim_dialed_at<day_end
      union all
      select i.candidate_id,i.outcome,null::timestamptz,null::timestamptz
        from crm.call_interactions i
        where i.recruiter_uid=caller.uid and i.created_at>=day_start and i.created_at<day_end
          and not exists(select 1 from crm.dialer_commands d
            where d.claim_id=i.id and d.recruiter=i.recruiter_uid and d.sim_dialed_at is not null)
    ), classified as (
      select *,outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested') as connected
      from attempts
    )
    select jsonb_build_object(
      'day',today,
      'total_dials',count(*),
      'unique_dials',count(distinct candidate_id),
      'connected_calls',count(*) filter(where connected),
      'unique_connected',count(distinct candidate_id) filter(where connected),
      'unanswered',count(*) filter(where outcome='Not Answered'),
      'busy',count(*) filter(where outcome='Busy'),
      'awaiting_outcome',count(*) filter(where outcome is null),
      'recorded_outcomes',count(outcome),
      'elapsed_seconds',coalesce(floor(sum(extract(epoch from sim_disconnected_at-sim_dialed_at))),0),
      'observed_ended_calls',count(sim_disconnected_at),
      'failed_launches',(select count(*) from crm.dialer_commands d where d.recruiter=caller.uid
        and d.state='launch_failed' and d.updated_at>=day_start and d.updated_at<day_end),
      'callbacks_today',(select count(*) from crm.candidate_callbacks b
        join crm.candidates c on c.id=b.candidate_id
        join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
        where a.recruiter=caller.uid and b.replaced_at is null and b.scheduled_at>=day_start and b.scheduled_at<day_end
          and crm.active_lead(c.id) and crm.visible(caller,c))
    ) from classified
  );
end;
$$;
revoke all on function crm.recruiter_daily_calling(text) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_daily_calling;
alter function public.careersync_crm_before_daily_calling(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_daily_calling(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_today_calling' then return crm.recruiter_daily_calling(actor_uid); end if;
  return crm.careersync_crm_before_daily_calling(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
