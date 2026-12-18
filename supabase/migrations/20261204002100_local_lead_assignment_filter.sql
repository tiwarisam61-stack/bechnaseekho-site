-- Isolated staging only. Apply the assignment filter before sorting and pagination.
do $migration$
declare
  definition text;
  marker text;
  predicate text;
begin
  definition := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  marker := $marker$and (input->>'mine' is distinct from 'true' or a.recruiter=caller.uid)$marker$;
  predicate := $predicate$
        and (nullif(input->>'assignment','') is null or
          (
            input->>'assignment' in ('assigned','unassigned')
            and (input->>'assignment' = 'assigned') = (
              a.recruiter is not null or (caller.role='management' and exists(
                select 1 from crm.team_handoffs h where h.candidate_id=c.id and h.ended_at is null
              ))
            )
          )
        )$predicate$;
  if (length(definition)-length(replace(definition,marker,'')))/length(marker) <> 1 then
    raise exception 'Unexpected scoped candidate list definition';
  end if;
  execute replace(definition,marker,marker||predicate);

  definition := pg_get_functiondef('crm.incoming_leads(jsonb)'::regprocedure);
  marker := $marker$and (nullif(input->>'q','') is null$marker$;
  predicate := $predicate$and (nullif(input->>'assignment','') is null or
        (
          input->>'assignment' in ('assigned','unassigned')
          and (input->>'assignment' = 'assigned') = (h.leader_uid is not null or a.recruiter is not null)
        )
      )
      $predicate$;
  if (length(definition)-length(replace(definition,marker,'')))/length(marker) <> 1 then
    raise exception 'Unexpected incoming leads definition';
  end if;
  execute replace(definition,marker,predicate||marker);
end;
$migration$;
