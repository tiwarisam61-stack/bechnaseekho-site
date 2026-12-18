-- Apply calendar dates before pagination, using the CRM's India time zone.
do $migration$
declare
  target regprocedure;
  definition text;
  original constant text := $old$and (nullif(input->>'added_from','') is null or c.created_at >= (input->>'added_from')::date)$old$;
  replacement constant text := $new$
      and (nullif(input->>'added_from','') is null or
        c.created_at >= ((input->>'added_from')::date::timestamp at time zone 'Asia/Kolkata'))
      and (nullif(input->>'added_through','') is null or
        c.created_at < (((input->>'added_through')::date + 1)::timestamp at time zone 'Asia/Kolkata'))$new$;
begin
  foreach target in array array[
    'crm.careersync_crm(text,text,jsonb)'::regprocedure,
    'crm.incoming_leads(jsonb)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if (length(definition)-length(replace(definition,original,'')))/length(original) <> 1 then
      raise exception 'Unexpected lead list definition for %',target;
    end if;
    execute replace(definition,original,replacement);
  end loop;
end;
$migration$;
