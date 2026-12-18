-- Apply only to CareerSync cloud staging project ytufgeicwqakhqnsbzhz.
begin;
do $pilot$
declare
  approve text := pg_get_functiondef('crm.founder_access_request(text,text,jsonb)'::regprocedure);
  options text := pg_get_functiondef('crm.founder_create_employee(text,text,jsonb)'::regprocedure);
  pattern constant text := $rx$exists[[:space:]]*[(]select 1 from crm[.]pilot_allowlist where role[[:space:]]*=[[:space:]]*'recruiter'[)]$rx$;
  quota constant text := $cap$(select count(*) from crm.pilot_allowlist where role='recruiter') >= 6$cap$;
begin
  if to_regclass('careersync_security.firebase_bindings') is null
     or to_regclass('crm.process_managers') is null
     or not exists (select 1 from crm.audit where action =
       'founder-authorized hosted staging management bootstrap | approved by Shyam Tiwari | ytufgeicwqakhqnsbzhz')
     or strpos(approve,'for update;') = 0
     or approve !~ pattern or options !~ pattern
  then raise exception 'Expected the isolated hosted founder pilot and its existing quota'; end if;
  execute regexp_replace(approve,pattern,quota);
  execute regexp_replace(options,pattern,quota);
end;
$pilot$;
commit;
