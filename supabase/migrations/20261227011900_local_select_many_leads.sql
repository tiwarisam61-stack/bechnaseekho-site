-- Management and leaders can select 50 to 500 leads, or every lead, from the Candidates list at once.
-- The IDs come from the list itself with its filters applied, so nobody can select a lead they could not already see.
do $migration$
declare
  definition text := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  page constant text := 'order by c.created_at desc,c.id desc limit 25';
begin
  if (length(definition)-length(replace(definition,page,'')))/length(page)<>1 then
    raise exception 'Unexpected candidate list page size'; end if;
  execute replace(definition,page,
    $p$order by c.created_at desc,c.id desc limit case when input->>'selection'='true' and caller.role in ('management','leader') then 10000 else 25 end$p$);
end;
$migration$;

-- "count" is how many to select, newest first; without it every matching lead is selected.
create function crm.select_leads(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  wanted integer := nullif(input->>'count','')::integer;
begin
  if caller.role is null or caller.role not in ('management','leader') or not coalesce(crm.calling_enabled(),false) then
    raise insufficient_privilege; end if;
  if wanted not between 1 and 10000 then raise invalid_parameter_value; end if;
  return (select jsonb_build_object('total',count(*),
      'ids',coalesce(jsonb_agg(m.id order by m.place) filter(where wanted is null or m.place<=wanted),'[]'::jsonb))
    from (select x.value->>'id' as id,row_number() over(order by x.ordinality) as place
      from jsonb_array_elements(crm.careersync_crm(caller.uid,'list',(input-'count'-'after'-'after_id'-'summary')||'{"selection":"true"}')) with ordinality x
      -- Management may select any lead that is not already rejected; leaders only those they can assign.
      where x.value->>'lead_status' is distinct from 'Rejected'
        and (caller.role='management' or (x.value->>'restriction'='Available' and x.value->>'ownership'<>'On Hold'))) m);
end;
$$;
revoke all on function crm.select_leads(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_select_leads;
alter function public.careersync_crm_before_select_leads(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_select_leads(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_select_leads' then
    return crm.select_leads(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_select_leads(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
