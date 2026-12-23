-- 1. Lead status from dials and talk time (TT), shown next to the call status the recruiter records:
--      Valid (Not called)  never dialed
--      Valid               dialed, no talk time
--      Contacted           talked for less than 1 minute
--      Interested          talked for 1 to 3 minutes
--      Prospect            talked for more than 3 minutes
--    TT is the longest single call recorded by the dialer for the candidate.
-- 2. Daily dial limits by the day the lead was assigned (IST), replacing the lifetime limit of 4 calls.
-- 3. Filter and count leads by lead status and call status.
-- 4. Management can reject several selected leads at once.
-- Do Not Call, restrictions, conflicts, assignment scope and the 30-minute gap are unchanged.

create index if not exists crm_dialer_commands_candidate on crm.dialer_commands(candidate_id);

create function crm.longest_talk_seconds(target uuid) returns integer
language plpgsql stable set search_path='' as $$
begin
  return (select coalesce(max(call.seconds),0)::integer
  from crm.dialer_commands d join crm.dialer_call_telemetry t on t.command_id=d.id
  cross join lateral (
    select floor(sum(greatest(0,extract(epoch from s.ended-s.started)))) as seconds from (
      select (p->>0)::timestamptz as started,(p->>1)::timestamptz as ended from jsonb_array_elements(t.segments) p
      union all
      select t.active_since,t.observed_at where t.active_since is not null
    ) s
  ) call
  where d.candidate_id=target);
end;
$$;

-- These run for every lead in a list, so they are plpgsql (cached plans) and stop at the first answer.
create function crm.lead_stage(target uuid) returns text
language plpgsql stable cost 1000 set search_path='' as $$
declare
  seconds integer;
begin
  if exists(select 1 from crm.dialer_commands d where d.candidate_id=target) then
    seconds := crm.longest_talk_seconds(target);
    if seconds>180 then return 'Prospect'; end if;
    if seconds>=60 then return 'Interested'; end if;
    if seconds>0 then return 'Contacted'; end if;
    if exists(select 1 from crm.dialer_commands d where d.candidate_id=target and d.sim_dialed_at is not null)
      then return 'Valid'; end if;
  end if;
  if exists(select 1 from crm.candidates c where c.id=target and c.contact_status not in ('Not Called','Status Unknown'))
    or exists(select 1 from crm.call_interactions i where i.candidate_id=target)
    then return 'Valid'; end if;
  return 'Valid (Not called)';
end;
$$;

create function crm.matches_call_status(c crm.candidates, wanted text) returns boolean
language plpgsql stable set search_path='' as $$
begin
  if wanted is null or wanted='' then return true; end if;
  if wanted='Interview Scheduled' then return crm.interview_upcoming(c.id); end if;
  return c.contact_status=wanted;
end;
$$;

-- How many recorded calls count against the limit, and the limit. "automatic" is Next lead and power dialing;
-- otherwise it is the limit for a recruiter pressing Call on the lead.
--   assigned today:      4 a day; once Contacted, 2 a day automatically (4 by hand)
--   assigned yesterday:  2 a day
--   2 to 7 days ago:     1 a day
--   older than 7 days:   1 a day and, as before, 4 calls in total
--   a booked callback that is due, or an upcoming interview: up to 4 a day
--   Interested or Prospect: 1 a day automatically (4 by hand)
create function crm.dial_allowance(target uuid, automatic boolean) returns jsonb
language plpgsql stable cost 1000 set search_path='' as $$
declare
  call_status text;
  stage text;
  age integer;
  promised boolean;
  interested boolean;
  total integer;
  today integer;
begin
  select c.contact_status,(now() at time zone 'Asia/Kolkata')::date-(a.started_at at time zone 'Asia/Kolkata')::date
    into call_status,age
    from crm.candidates c left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null where c.id=target;
  if not found then return null; end if;
  stage := crm.lead_stage(target);
  promised := exists(select 1 from crm.candidate_callbacks b where b.candidate_id=target and b.replaced_at is null
      and (not automatic or b.scheduled_at<=now()))
    or exists(select 1 from crm.recruitment_interviews i where i.candidate_id=target and i.joined_on is null and i.interview_at>now());
  select count(*),count(*) filter(where i.created_at>=date_trunc('day',now(),'Asia/Kolkata')) into total,today
    from crm.call_interactions i where i.candidate_id=target;
  interested := stage in ('Interested','Prospect') or call_status='Interested';
  if not promised and not interested and age>7 and total>=4 then
    return jsonb_build_object('used',total,'limit',4,'scope','total');
  end if;
  return jsonb_build_object('used',today,'scope','day','limit',case
    when promised then 4
    when interested then case when automatic then 1 else 4 end
    when age is null then 4
    when age<=0 then case when automatic and stage='Contacted' then 2 else 4 end
    when age=1 then 2
    else 1 end);
end;
$$;

create function crm.within_dial_limit(target uuid, automatic boolean) returns boolean
language plpgsql stable cost 1000 set search_path='' as $$
declare
  allowance jsonb := crm.dial_allowance(target,automatic);
begin
  return coalesce((allowance->>'used')::integer<(allowance->>'limit')::integer,false);
end;
$$;
revoke all on function crm.longest_talk_seconds(uuid),crm.lead_stage(uuid),crm.matches_call_status(crm.candidates,text),
  crm.dial_allowance(uuid,boolean),crm.within_dial_limit(uuid,boolean) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text;
  old_text text;
  new_text text;
  predicates text;
  list_start constant text := $m$select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]') into result from ($m$;
  status_filter constant text := $m$and (nullif(input->>'status','') is null or c.contact_status=input->>'status')$m$;
  first_filter constant text := $m$and (input->>'mine' is distinct from 'true' or a.recruiter=caller.uid)$m$;
  cursor_filter constant text := $m$and (nullif(input->>'after','') is null$m$;
  list_columns constant text := 'select c.id,c.name,c.contact_status,c.restriction,c.ownership,c.created_at,';
begin
  -- A reserved call can always be finished, even if the lead's limit changes while the call is on.
  definition := pg_get_functiondef('crm.callable_lead(crm.candidates,boolean)'::regprocedure);
  old_text := 'and crm.call_attempts_used(c.id) < 4';
  if (length(definition)-length(replace(definition,old_text,'')))/length(old_text) <> 1 then
    raise exception 'Unexpected callable lead definition'; end if;
  execute replace(definition,old_text,$p$and (crm.within_dial_limit(c.id,false) or (allow_early_callback
      and exists(select 1 from crm.call_claims q where q.candidate_id=c.id and q.expires_at>now())))$p$);

  definition := pg_get_functiondef('crm.phase2_queue(crm.members,jsonb)'::regprocedure);
  old_text := 'and a.ended_at is null and crm.callable_lead(c)';
  new_text := $m$when l.contact_status='Interested' then$m$;
  if (length(definition)-length(replace(definition,old_text,'')))/length(old_text) <> 1
    or (length(definition)-length(replace(definition,new_text,'')))/length(new_text) <> 1 then
    raise exception 'Unexpected recruiter queue definition'; end if;
  definition := replace(definition,old_text,old_text||' and crm.within_dial_limit(c.id,true)');
  execute replace(definition,new_text,$p$when l.contact_status='Interested' or crm.lead_stage(l.id) in ('Interested','Prospect') then$p$);

  -- Candidate list: the lead status column and filter, and counts that use exactly the same filters.
  definition := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  foreach old_text in array array[list_start,status_filter,first_filter,cursor_filter,list_columns] loop
    if (length(definition)-length(replace(definition,old_text,'')))/length(old_text) <> 1 then
      raise exception 'Unexpected candidate list definition near: %',old_text; end if;
  end loop;
  if not (strpos(definition,list_start)<strpos(definition,first_filter)
    and strpos(definition,first_filter)<strpos(definition,status_filter)
    and strpos(definition,status_filter)<strpos(definition,cursor_filter)) then
    raise exception 'Unexpected candidate list filter order'; end if;
  predicates := substr(definition,strpos(definition,first_filter),
    strpos(definition,cursor_filter)-strpos(definition,first_filter));
  predicates := replace(predicates,status_filter,'');
  definition := replace(definition,status_filter,$p$and crm.matches_call_status(c,input->>'status')
        and (nullif(input->>'lead_status','') is null or crm.lead_stage(c.id)=input->>'lead_status')$p$);
  definition := replace(definition,list_columns,list_columns||'crm.lead_stage(c.id) as lead_status,');
  execute replace(definition,list_start,$p$if input->>'summary'='true' then
      with matched as materialized (
        select c.contact_status,crm.lead_stage(c.id) as stage,exists(select 1 from crm.recruitment_interviews i
            where i.candidate_id=c.id and i.joined_on is null and i.interview_at>now()) as interview,
          crm.matches_call_status(c,input->>'status') as call_ok,a.recruiter
        from crm.candidates c left join crm.assignments a on a.candidate_id=c.id and a.ended_at is null
        where crm.visible(caller,c)
        $p$||predicates||$p$
      ), flagged as (
        select m.*,(nullif(input->>'lead_status','') is null or m.stage=input->>'lead_status') as stage_ok from matched m
      )
      select jsonb_build_object(
        'total',(select count(*) from flagged where call_ok and stage_ok),
        'lead_statuses',coalesce((select jsonb_object_agg(s.stage,s.n) from (
          select f.stage,count(*) as n from flagged f where f.call_ok group by f.stage) s),'{}'::jsonb),
        'call_statuses',coalesce((select jsonb_object_agg(s.contact_status,s.n) from (
          select f.contact_status,count(*) as n from flagged f where f.stage_ok group by f.contact_status
          union all
          select 'Interview Scheduled',count(*) from flagged f where f.stage_ok and f.interview having count(*)>0) s),'{}'::jsonb)
      ) into result;
      return result;
    end if;
    $p$||list_start);
end;
$migration$;

create or replace function crm.phase2_profile(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb := crm.phase2_profile_before_call_limit(caller,operation,input);
  target_candidate uuid := (input->>'id')::uuid;
  scheduled boolean;
  allowance jsonb;
begin
  if operation = 'phase2_call_status' then
    select exists(select 1 from crm.candidate_callbacks b where b.candidate_id=target_candidate
      and b.replaced_at is null and b.scheduled_at>now()) into scheduled;
    allowance := crm.dial_allowance(target_candidate,false);
    return result || jsonb_build_object('attempts_used',allowance->'used','attempt_limit',allowance->'limit',
      'limit_scope',allowance->'scope','future_callback',scheduled);
  end if;
  return result;
end;
$$;
revoke all on function crm.phase2_profile(crm.members,text,jsonb) from public,anon,authenticated,service_role;

-- Uses the existing single-lead rejection for each lead, so the reason rules, Do Not Call, audit entry,
-- ended assignment and Reopen lead all work the same way. Nothing is permanently deleted.
create function crm.bulk_reject_leads(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  lead_id uuid;
  outcome jsonb;
  rejected integer := 0;
  busy integer := 0;
  blocked integer := 0;
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if jsonb_typeof(input->'ids') is distinct from 'array' then raise invalid_parameter_value; end if;
  if jsonb_array_length(input->'ids') not between 1 and 25 then raise invalid_parameter_value; end if;
  for lead_id in (select distinct value::uuid from jsonb_array_elements_text(input->'ids') order by 1) loop
    begin
      outcome := crm.candidate_rejection_api(actor_uid,'candidate_reject',
        jsonb_build_object('id',lead_id,'reason',input->>'reason','note',input->>'note'));
      if outcome->>'state'='rejected' then rejected := rejected+1; else busy := busy+1; end if;
    exception when insufficient_privilege then
      blocked := blocked+1;
    end;
  end loop;
  return jsonb_build_object('rejected',rejected,'busy',busy,'blocked',blocked);
end;
$$;
revoke all on function crm.bulk_reject_leads(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_lead_status;
alter function public.careersync_crm_before_lead_status(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_lead_status(text,text,jsonb) from public,anon,authenticated,service_role;

-- Counts a paged list by reading its pages through the list itself, so scope and filters always match.
create function crm.paged_list_total(actor_uid text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  list text := input->>'list';
  filters jsonb := input-'list'-'before'-'before_id'-'cursor_date'-'cursor_id';
  page jsonb;
  last_row jsonb;
  total integer := 0;
begin
  if list is null or list not in ('rejected_leads','phase2_all_interviews','phase2_interviews','phase2_joined_candidates')
    then raise invalid_parameter_value; end if;
  for page_number in 1..400 loop
    page := crm.careersync_crm_before_lead_status(actor_uid,list,filters);
    total := total+jsonb_array_length(page);
    exit when jsonb_array_length(page)<25;
    last_row := page->-1;
    filters := filters||case when list='rejected_leads'
      then jsonb_build_object('before',last_row->'rejected_at','before_id',last_row->'id')
      else jsonb_build_object('cursor_date',last_row->(case when list='phase2_joined_candidates' then 'sort_day' else 'interview_at' end),
        'cursor_id',last_row->'id') end;
    exit when coalesce(filters->>'before',filters->>'cursor_date') is null;
  end loop;
  return jsonb_build_object('total',total);
end;
$$;
revoke all on function crm.paged_list_total(text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation in ('phase2_lead_counts','phase2_bulk_reject','phase2_list_total') then
    caller := crm.pilot_member(actor_uid);
    if caller.role is null or not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
    if operation='phase2_bulk_reject' then return crm.bulk_reject_leads(actor_uid,input); end if;
    if operation='phase2_list_total' then return crm.paged_list_total(actor_uid,input); end if;
    -- Recruiters cannot filter by source in the list, so they cannot in the counts either.
    if caller.role='recruiter' then input := input-'source'; end if;
    return crm.careersync_crm(actor_uid,'list',input||'{"summary":"true"}'::jsonb);
  end if;
  if operation='list' then input := input-'summary'; end if;
  result := crm.careersync_crm_before_lead_status(actor_uid,operation,input);
  if operation='detail' and jsonb_typeof(result)='object' and result->>'id' is not null then
    return result||jsonb_build_object('lead_status',crm.lead_stage((result->>'id')::uuid));
  end if;
  return result;
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
