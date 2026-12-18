-- Apply only to the isolated CareerSync hosted staging database.
begin;
do $migration$
declare
  access_def text := pg_get_functiondef('crm.founder_access_request(text,text,jsonb)'::regprocedure);
  rename_def text := pg_get_functiondef('crm.founder_rename_account(text,jsonb)'::regprocedure);
  create_def text := pg_get_functiondef('crm.founder_create_employee(text,text,jsonb)'::regprocedure);
  guard_pattern constant text := 'select 1 from crm[.]audit a[[:space:]]+join auth[.]users u on u[.]id = a[.]subject[[:space:]]+where a[.]action = ''founder-authorized staging management bootstrap''[[:space:]]+and u[.]raw_app_meta_data ->> ''careersync_firebase_uid'' = actor_uid';
  hosted_guard constant text := 'select 1 from crm.audit a where a.actor = actor_uid and a.action = ''founder-authorized hosted staging management bootstrap | approved by Shyam Tiwari | ytufgeicwqakhqnsbzhz''';
  decision_marker constant text := 'if action = ''approved'' then';
  options_marker constant text := 'if operation = ''access_employee_options'' then';
begin
  if to_regclass('careersync_security.firebase_bindings') is null
    or not exists (
      select 1 from crm.audit a join crm.members m on m.uid = a.actor
      where m.role = 'management' and m.active
        and a.action = 'founder-authorized hosted staging management bootstrap | approved by Shyam Tiwari | ytufgeicwqakhqnsbzhz'
    )
  then raise exception 'Expected a bootstrapped hosted staging founder'; end if;

  if access_def !~ guard_pattern or rename_def !~ guard_pattern or
    strpos(access_def, decision_marker) = 0 or strpos(create_def, options_marker) = 0
  then raise exception 'Unexpected founder function definitions'; end if;

  execute replace(regexp_replace(access_def, guard_pattern, hosted_guard), decision_marker,
    decision_marker || $guard$
    -- Serialize approvals so concurrent requests cannot both use the single recruiter slot.
    perform 1 from crm.pilot_control where singleton and mode = 'management' for update;
    if not found or item.role <> 'recruiter' or item.email !~ '^[^[:space:]@]+@example[.]invalid$'
      or exists (select 1 from crm.pilot_allowlist)
    then raise insufficient_privilege; end if;
$guard$);
  execute regexp_replace(rename_def, guard_pattern, hosted_guard);
  execute replace(create_def, options_marker, options_marker || $options$
    if not exists (select 1 from crm.pilot_control where singleton and mode = 'management')
      or exists (select 1 from crm.pilot_allowlist) then return '[]'::jsonb; end if;
$options$);
end;
$migration$;
commit;
