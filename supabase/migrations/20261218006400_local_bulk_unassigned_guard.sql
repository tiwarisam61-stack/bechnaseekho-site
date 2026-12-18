-- Check current ownership under the candidate lock before dispatching any assignment.
do $migration$
declare
  target regprocedure;
  definition text;
  lock_check constant text :=
    '(for[[:space:]]+update[[:space:]]*;)([[:space:]]*if[[:space:]]+not[[:space:]]+found[[:space:]]+then)';
  guard constant text := $guard$
    if found and input->'unassigned_only' = 'true'::jsonb then
      if caller.role <> 'management' then raise insufficient_privilege; end if;
      if exists(select 1 from crm.assignments a where a.candidate_id=lead_id and a.ended_at is null)
         or exists(select 1 from crm.team_handoffs h where h.candidate_id=lead_id and h.ended_at is null)
      then
        unchanged := unchanged+1;
        continue;
      end if;
    end if;
$guard$;
  matches integer;
begin
  foreach target in array array[
    'crm.bulk_assign_leads(crm.members,jsonb)'::regprocedure,
    'crm.management_direct_assignment(crm.members,text,jsonb)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    select count(*) into matches from regexp_matches(definition,lock_check,'gi');
    if matches <> 1 then
      raise exception 'Expected one candidate lock followed by a missing-row check in %, found %',target,matches;
    end if;
    execute regexp_replace(definition,lock_check,chr(92)||'1'||guard||chr(92)||'2','i');
  end loop;
end;
$migration$;
