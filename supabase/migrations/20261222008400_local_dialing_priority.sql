-- Dialing priority for the recruiter queue (CRM "Next lead" and the phone's power dialing).
--   P0 interview promised: an interview today or tomorrow (IST), called once a day as a reminder.
--      A later interview stays out of the queue until the day before, as it did already.
--   P1 newly assigned leads that were never called.
--   P2 callbacks whose booked time has arrived.
--   P3 leads marked Interested, from the day after their last call, once a day.
--   P4 ringing / not answered / busy (and answered without a decision): the most recent previous day
--      first, then the rest of the bucket, and today's own unanswered calls last.
-- Every contact protection is unchanged: Do Not Call, restrictions, conflicts, assignment, the
-- 4-call limit and the 30-minute gap. The only widening is that an Interested lead may be called again.

create or replace function crm.callable_lead(c crm.candidates, allow_early_callback boolean)
returns boolean language sql stable set search_path='' as $$
  select crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only')
    and c.ownership <> 'On Hold'
    and crm.call_attempts_used(c.id) < 4
    and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone')
    and not exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
    and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))
    and not exists(select 1 from crm.conflicts f where f.resolution is null and c.id=any(f.candidate_ids))
    and (allow_early_callback or not exists(select 1 from crm.candidate_callbacks b
      where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at>now()))
    and not exists(select 1 from crm.call_interactions e where e.candidate_id=c.id and e.created_at>now()-interval '30 minutes')
    and (
      (c.restriction='Available' and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy','Answered','Interested'))
      or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null
        and (allow_early_callback or b.scheduled_at<=now()))
    );
$$;
revoke all on function crm.callable_lead(crm.candidates,boolean) from public,anon,authenticated,service_role;

create or replace function crm.phase2_queue(caller crm.members, input jsonb) returns jsonb
language sql stable set search_path='' as $$
  with bounds as (
    select date_trunc('day',now(),'Asia/Kolkata') as day_start
  ), leads as (
    select c.id,c.contact_status,a.started_at,b.scheduled_at as callback_at,d.day_start,
      (select min(i.interview_at) from crm.recruitment_interviews i
        where i.candidate_id=c.id and i.joined_on is null and i.interview_at>now()) as interview_at,
      (select max(e.created_at) from crm.call_interactions e where e.candidate_id=c.id) as last_call
    from crm.assignments a join crm.candidates c on c.id=a.candidate_id cross join bounds d
    left join crm.candidate_callbacks b on b.candidate_id=c.id and b.replaced_at is null
    where caller.role='recruiter' and a.recruiter=caller.uid and a.ended_at is null and crm.callable_lead(c)
      and not exists(select 1 from crm.call_claims x where x.candidate_id=c.id and x.actor_uid<>caller.uid and x.expires_at>now())
      and not exists(select 1 from crm.recruiter_queue_actions q where q.actor_uid=caller.uid and q.candidate_id=c.id
        and ((q.action='skip' and q.created_at>=d.day_start)
          -- "Next" passes a lead over for this session, but not a callback that fell due afterwards.
          or (q.action='next' and q.queue_id=(input->>'queue_id')::uuid
            and (b.scheduled_at is null or q.created_at>=b.scheduled_at))))
  ), ranked as (
    select l.*,case
      when l.interview_at is not null then
        case when l.interview_at<l.day_start+interval '2 days' and (l.last_call is null or l.last_call<l.day_start) then 0 end
      when l.callback_at<=now() then 2
      when l.contact_status in ('Not Called','Status Unknown') then 1
      when l.contact_status='Interested' then
        case when (l.last_call is null or l.last_call<l.day_start)
          and not exists(select 1 from crm.recruitment_interviews i left join crm.interview_outcomes o on o.interview_id=i.id
            where i.candidate_id=l.id and (i.joined_on is not null or o.outcome='Selected')) then 3 end
      else 4 end as priority
    from leads l
  )
  select jsonb_build_object('id',r.id,'due_callback',r.callback_at,'priority',r.priority,
    'interview_at',case when r.priority=0 then r.interview_at end)
  from ranked r where r.priority is not null
  order by r.priority,
    case when r.priority=4 and r.last_call>=r.day_start then 1 else 0 end,
    case r.priority
      when 0 then extract(epoch from r.interview_at)
      when 2 then extract(epoch from r.callback_at)
      when 3 then extract(epoch from r.last_call)
      when 4 then case when r.last_call>=r.day_start then extract(epoch from r.last_call) else -extract(epoch from r.last_call) end
    end nulls last,
    r.started_at,r.id
  limit 1;
$$;
revoke all on function crm.phase2_queue(crm.members,jsonb) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
