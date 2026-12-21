-- Candidates list: filter by the assigned recruiter's hiring group (input->>'hiring_group' = group id),
-- applied before sorting and pagination. The caller's usual candidate scope (crm.visible) still applies.
do $migration$
declare
  definition text;
  anchor constant text := $old$and (nullif(input->>'recruiter','') is null or a.recruiter=input->>'recruiter')$old$;
  addition constant text := $new$
        and (nullif(input->>'hiring_group','') is null or exists(
          select 1 from crm.hiring_group_members gm
          where gm.recruiter=a.recruiter and gm.group_id::text=input->>'hiring_group'))$new$;
begin
  definition := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'Unexpected candidate list definition';
  end if;
  execute replace(definition,anchor,anchor||addition);
end;
$migration$;
