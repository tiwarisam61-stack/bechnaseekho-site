-- Count historical calls from the scoped events, even after a recruiter is disabled.
do $migration$
declare
  definition text := pg_get_functiondef('crm.phase2_report(crm.members,jsonb)'::regprocedure);
  marker text := $marker$'rows',coalesce((select jsonb_agg(to_jsonb(counts) order by label,uid) from counts),'[]'::jsonb),$marker$;
  addition text := $addition$
      'totals',jsonb_build_object(
        'calls',(select count(*) from calls),
        'ready',coalesce((select sum(ready) from counts),0),
        'overdue',(select count(*) from followups where scheduled_at<now()),
        'resumes',coalesce((select sum(received) from resume_received),0)
      ),
      'followup_count',(select count(*) from followups),$addition$;
begin
  if (length(definition)-length(replace(definition,marker,'')))/length(marker)<>1
    then raise exception 'Unexpected calling report projection'; end if;
  execute replace(definition,marker,marker||addition);
end;
$migration$;
