alter table crm.recruiter_availability
  drop constraint recruiter_availability_status_check,
  add constraint recruiter_availability_status_check
    check (status in ('available','lunch','tea','bio','team','meeting','day_end'));

-- Keep the existing role checks, writes, audit log, and live panel query.
do $migration$
declare
  definition text := pg_get_functiondef('crm.recruiter_live_panel(text,text,jsonb)'::regprocedure);
  original constant text := $old$selected_status not in ('available','lunch','tea','bio')$old$;
  expanded constant text := $new$selected_status not in ('available','lunch','tea','bio','team','meeting','day_end')$new$;
begin
  if strpos(definition,original) = 0 then
    raise exception 'Unexpected recruiter availability validation';
  end if;
  execute replace(definition,original,expanded);
end;
$migration$;
