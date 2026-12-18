-- Isolated staging only. Preserve the existing scoped queries and audit trail.
create function crm.matches_candidate_name_or_id(c crm.candidates, query text) returns boolean
language sql immutable set search_path='' as $$
  select strpos(lower(c.name),lower(trim(query)))>0
    or strpos(lower(c.id::text),lower(trim(query)))=1
    or strpos(lower(coalesce(c.fields->>'external_candidate_id','')),lower(trim(query)))>0;
$$;
revoke all on function crm.matches_candidate_name_or_id(crm.candidates,text) from public, anon, authenticated, service_role;

-- Both queries already match normalized mobile/email and enforce their own candidate scope.
do $migration$
declare
  signature regprocedure;
  definition text;
  original text := $search$strpos(lower(c.name),lower(input->>'q'))>0$search$;
  replacement text := $search$crm.matches_candidate_name_or_id(c,input->>'q')$search$;
begin
  foreach signature in array array[
    'crm.careersync_crm(text,text,jsonb)'::regprocedure,
    'crm.incoming_leads(jsonb)'::regprocedure
  ] loop
    definition := pg_get_functiondef(signature);
    if (length(definition)-length(replace(definition,original,'')))/length(original) <> 1 then
      raise exception 'Unexpected candidate search definition for %', signature;
    end if;
    execute replace(definition,original,replacement);
  end loop;
end;
$migration$;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_reasonless_assignment;
alter function public.careersync_crm_before_reasonless_assignment(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_reasonless_assignment(text,text,jsonb)
  from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('assign','team_handoff','bulk_assign') then
    input := input || jsonb_build_object('reason','Assigned through CRM');
  end if;
  return crm.careersync_crm_before_reasonless_assignment(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
