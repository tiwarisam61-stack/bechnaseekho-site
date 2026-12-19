-- A candidate with an upcoming interview moves to Interviews: they leave the recruiter's calling queue
-- (Candidates) and My Candidates until the interview time has passed, then return for follow-up.
-- Interviews are still booked through phase2_interview_schedule, which already checks access and audits.
-- Calling permission (crm.callable_lead) is unchanged, so a recruiter can still phone the candidate.
-- Follows the validated patch pattern of 20261204002100 and 20261213005000: each target line must appear exactly once.

create function crm.interview_upcoming(target uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from crm.recruitment_interviews i
    where i.candidate_id=target and i.joined_on is null and i.interview_at>clock_timestamp());
$$;
revoke all on function crm.interview_upcoming(uuid) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text;
  list_marker constant text := $m$and (input->>'mine' is distinct from 'true' or a.recruiter=caller.uid)$m$;
  queue_marker constant text := 'a.ended_at is null and crm.callable_lead(c)';
begin
  definition := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  if (length(definition)-length(replace(definition,list_marker,'')))/length(list_marker) <> 1 then
    raise exception 'Unexpected candidate list definition. Interview queue migration aborted.';
  end if;
  execute replace(definition,list_marker,list_marker||$p$
        and (input->>'mine' is distinct from 'true' or not crm.interview_upcoming(c.id))$p$);

  definition := pg_get_functiondef('crm.phase2_queue(crm.members,jsonb)'::regprocedure);
  if (length(definition)-length(replace(definition,queue_marker,'')))/length(queue_marker) <> 1 then
    raise exception 'Unexpected recruiter queue definition. Interview queue migration aborted.';
  end if;
  execute replace(definition,queue_marker,queue_marker||' and not crm.interview_upcoming(c.id)');
end;
$migration$;

notify pgrst, 'reload schema';
