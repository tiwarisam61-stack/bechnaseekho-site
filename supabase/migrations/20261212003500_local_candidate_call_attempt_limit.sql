-- A recorded call disposition consumes one candidate-wide attempt.
-- Reservations and unconfirmed dial requests do not count.
create function crm.call_attempts_used(target uuid) returns integer
language sql stable set search_path='' as $$
  select count(*)::integer
  from (select 1 from crm.call_interactions where candidate_id=target limit 4) recorded;
$$;
revoke all on function crm.call_attempts_used(uuid) from public,anon,authenticated,service_role;

create or replace function crm.callable_lead(c crm.candidates) returns boolean language sql stable set search_path='' as $$
  select crm.active_lead(c.id) and c.restriction in ('Available','Follow-up Only')
    and c.ownership <> 'On Hold'
    and crm.call_attempts_used(c.id) < 4
    and exists(select 1 from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone')
    and not exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
    and not exists(select 1 from crm.application_status s where s.candidate_id=c.id and s.status in ('Selected','Joining Pending','Joined'))
    and not exists(select 1 from crm.conflicts f where f.resolution is null and c.id=any(f.candidate_ids))
    and not exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at>now())
    and not exists(select 1 from crm.call_interactions e where e.candidate_id=c.id and e.created_at>now()-interval '30 minutes')
    and (
      (c.restriction='Available' and c.contact_status in ('Not Called','Status Unknown','Not Answered','Busy','Answered'))
      or exists(select 1 from crm.candidate_callbacks b where b.candidate_id=c.id and b.replaced_at is null and b.scheduled_at<=now())
    );
$$;

alter function crm.phase2_profile(crm.members,text,jsonb) rename to phase2_profile_before_call_limit;

create function crm.phase2_profile(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb := crm.phase2_profile_before_call_limit(caller,operation,input);
begin
  if operation = 'phase2_call_status' then
    return result || jsonb_build_object(
      'attempts_used',crm.call_attempts_used((input->>'id')::uuid),'attempt_limit',4
    );
  end if;
  return result;
end;
$$;
revoke all on function crm.phase2_profile(crm.members,text,jsonb) from public,anon,authenticated,service_role;
