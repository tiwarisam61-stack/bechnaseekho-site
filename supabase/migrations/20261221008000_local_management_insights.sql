-- Management insights: untouched lead alerts, recruiter scorecard, lead source performance,
-- the candidate export log, and the end-of-day summary. All read-only except the export log entry.
-- Management sees every active recruiter; a Team Leader sees untouched leads and the scorecard for
-- their own team only. Source performance and exports are Management only.

-- Leads assigned for at least `hours` (default 24, 1–720) that their recruiter has not dialled or
-- logged a call for since the assignment started. Do Not Call and inactive (archived, rejected,
-- joined) leads are left out. At most 500 rows, oldest first, plus a count per recruiter.
create function crm.untouched_leads(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  hours integer;
  cutoff timestamptz;
begin
  begin
    hours := coalesce(nullif(input->>'hours','')::integer,24);
  exception when invalid_text_representation or numeric_value_out_of_range then raise invalid_parameter_value;
  end;
  if hours not between 1 and 720 then raise invalid_parameter_value; end if;
  cutoff := now() - make_interval(hours => hours);
  return (
    with waiting as materialized (
      select c.id,c.name,c.fields->>'city' as city,crm.candidate_code(c.candidate_number) as candidate_code,
        a.recruiter,m.label as recruiter_label,a.started_at as assigned_at,
        floor(extract(epoch from now()-a.started_at)/3600)::integer as hours_waiting
      from crm.assignments a
      join crm.candidates c on c.id=a.candidate_id
      join crm.members m on m.uid=a.recruiter
      where a.ended_at is null and a.started_at<=cutoff and m.active and m.role='recruiter'
        and (caller.role='management' or m.team=caller.team)
        and c.restriction<>'Do Not Call' and crm.active_lead(c.id)
        and not exists(select 1 from crm.call_interactions i
          where i.candidate_id=c.id and i.recruiter_uid=a.recruiter and i.created_at>=a.started_at)
        and not exists(select 1 from crm.dialer_commands d
          where d.candidate_id=c.id and d.recruiter=a.recruiter and d.sim_dialed_at>=a.started_at)
    )
    select jsonb_build_object(
      'hours',hours,
      'total',(select count(*) from waiting),
      'recruiters',coalesce((select jsonb_agg(jsonb_build_object('uid',w.recruiter,'label',w.label,'count',w.n)
          order by w.n desc,w.label)
        from (select recruiter,min(recruiter_label) as label,count(*) as n from waiting group by recruiter) w),'[]'::jsonb),
      'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.assigned_at,x.id)
        from (select * from waiting order by assigned_at,id limit 500) x),'[]'::jsonb))
  );
end;
$$;

-- The calling report for a date range plus each recruiter's target for that range (the daily target
-- times the number of days, a recruiter's own target if set, else the default) and their joinings.
create function crm.scorecard(actor_uid text, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  report jsonb := crm.calling_report(actor_uid,input);
  from_day date := (report->>'from')::date;
  to_day date := (report->>'to')::date;
  days integer := (report->>'to')::date-(report->>'from')::date+1;
  base crm.calling_targets;
begin
  select * into base from crm.calling_targets t where t.scope='default';
  return report || jsonb_build_object('days',days,'rows',coalesce((
    select jsonb_agg(r.value || jsonb_build_object(
      'joined',(select count(*) from crm.recruitment_interviews i
        where i.recruiter_uid=r.value->>'uid' and i.joined_on between from_day and to_day),
      'custom_target',t.scope is not null,
      'target',jsonb_build_object(
        'dials',coalesce(t.dials,base.dials,0)*days,
        'connected',coalesce(t.connected,base.connected,0)*days,
        'talk_minutes',coalesce(t.talk_minutes,base.talk_minutes,0)*days))
      order by r.ordinality)
    from jsonb_array_elements(report->'rows') with ordinality r
    left join crm.calling_targets t on t.scope=r.value->>'uid'),'[]'::jsonb));
end;
$$;

-- Leads created in a date range (default the last 30 days, at most 366), grouped by where each lead
-- first came from, with how far they got: contacted, connected, interested, interview, joined.
create function crm.source_performance(input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  from_day date;
  to_day date;
  from_at timestamptz;
  to_at timestamptz;
begin
  begin
    from_day := coalesce(nullif(input->>'from','')::date,today-29);
    to_day := coalesce(nullif(input->>'to','')::date,today);
  exception when invalid_datetime_format or datetime_field_overflow then raise invalid_parameter_value;
  end;
  if to_day<from_day or to_day>today or to_day-from_day>365 then raise invalid_parameter_value; end if;
  from_at := from_day::timestamp at time zone 'Asia/Kolkata';
  to_at := (to_day+1)::timestamp at time zone 'Asia/Kolkata';
  return (
    with leads as materialized (
      select c.id,coalesce((select s.kind from crm.sources s where s.candidate_id=c.id
        order by s.created_at,s.kind limit 1),'unknown') as source
      from crm.candidates c where c.created_at>=from_at and c.created_at<to_at
    ), progress as (
      select l.source,
        exists(select 1 from crm.call_interactions i where i.candidate_id=l.id)
          or exists(select 1 from crm.dialer_commands d where d.candidate_id=l.id and d.sim_dialed_at is not null) as contacted,
        exists(select 1 from crm.call_interactions i where i.candidate_id=l.id
          and i.outcome in ('Answered','Interested','Not Interested','Not Looking for Job','Callback Requested')) as connected,
        exists(select 1 from crm.call_interactions i where i.candidate_id=l.id and i.outcome='Interested') as interested,
        exists(select 1 from crm.recruitment_interviews r where r.candidate_id=l.id) as interview,
        exists(select 1 from crm.recruitment_interviews r where r.candidate_id=l.id and r.joined_on is not null)
          or exists(select 1 from crm.joined_candidate_entries j where j.candidate_id=l.id) as joined
      from leads l
    )
    select jsonb_build_object('from',from_day,'to',to_day,'rows',coalesce((
      select jsonb_agg(to_jsonb(g) order by g.leads desc,g.source) from (
        select source,count(*) as leads,count(*) filter (where contacted) as contacted,
          count(*) filter (where connected) as connected,count(*) filter (where interested) as interested,
          count(*) filter (where interview) as interviews,count(*) filter (where joined) as joined
        from progress group by source) g),'[]'::jsonb))
  );
end;
$$;

revoke all on function crm.untouched_leads(crm.members,jsonb) from public,anon,authenticated,service_role;
revoke all on function crm.scorecard(text,jsonb) from public,anon,authenticated,service_role;
revoke all on function crm.source_performance(jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_management_insights;
alter function public.careersync_crm_before_management_insights(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_management_insights(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  exported integer;
begin
  if operation in ('phase2_untouched_leads','phase2_scorecard','phase2_source_performance','phase2_export_log') then
    caller := crm.pilot_member(actor_uid);
    if caller.role is null or caller.role not in ('management','leader') or not coalesce(crm.calling_enabled(),false)
      then raise insufficient_privilege; end if;
    if operation='phase2_untouched_leads' then return crm.untouched_leads(caller,coalesce(input,'{}'::jsonb)); end if;
    if operation='phase2_scorecard' then return crm.scorecard(actor_uid,coalesce(input,'{}'::jsonb)); end if;
    if caller.role<>'management' then raise insufficient_privilege; end if;
    if operation='phase2_source_performance' then return crm.source_performance(coalesce(input,'{}'::jsonb)); end if;
    begin
      exported := (input->>'rows')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then raise invalid_parameter_value;
    end;
    if exported is null or exported not between 0 and 100000 then raise invalid_parameter_value; end if;
    insert into crm.audit(actor,action,subject) values(caller.uid,'exported candidate list to Excel ('||exported||' rows)',null);
    return '"logged"'::jsonb;
  end if;
  return crm.careersync_crm_before_management_insights(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

-- End-of-day summary for the Management email, read with the scope of an active Management member.
-- Called only by the CRM server's scheduled job (service_role).
create function public.careersync_crm_daily_summary() returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  manager crm.members;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  report jsonb;
  waiting jsonb;
begin
  select p.* into manager from crm.members m cross join lateral crm.pilot_member(m.uid) p
    where m.role='management' and m.active and p.role='management' order by m.uid limit 1;
  if manager.uid is null then raise exception 'No active Management member for the daily summary'; end if;
  report := crm.calling_report(manager.uid,'{}'::jsonb);
  waiting := crm.untouched_leads(manager,'{"hours":24}'::jsonb);
  return jsonb_build_object(
    'day',today,
    'totals',report->'totals',
    'recruiters',report->'rows',
    'new_leads',(select count(*) from crm.candidates c where c.created_at>=today::timestamp at time zone 'Asia/Kolkata'),
    'interviews_tomorrow',(select count(*) from crm.recruitment_interviews i
      where (i.interview_at at time zone 'Asia/Kolkata')::date=today+1),
    'joined_today',(select count(*) from (
      select i.candidate_id from crm.recruitment_interviews i where i.joined_on=today
      union select j.candidate_id from crm.joined_candidate_entries j where j.joined_on=today) joined),
    'untouched_total',waiting->'total',
    'untouched_by_recruiter',waiting->'recruiters');
end;
$$;
revoke all on function public.careersync_crm_daily_summary() from public,anon,authenticated;
grant execute on function public.careersync_crm_daily_summary() to service_role;
