-- Isolated staging only. Add phones to an already authorized page of leads.
alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_lead_mobile;
alter function public.careersync_crm_before_lead_mobile(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_lead_mobile(text,text,jsonb)
  from public, anon, authenticated, service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  page jsonb;
  caller crm.members;
begin
  page := crm.careersync_crm_before_lead_mobile(actor_uid,operation,input);
  if operation not in ('list','incoming_leads','leader_recruiter_leads') then return page; end if;
  caller := crm.pilot_member(actor_uid);
  if caller.role='marketing' then return page; end if;
  return coalesce((
    select jsonb_agg(item || jsonb_build_object('mobile_numbers', coalesce((
      select jsonb_agg(k.value order by k.value) from crm.contact_keys k
      where k.candidate_id=(item->>'id')::uuid and k.kind='phone'
    ),'[]'::jsonb)) order by ordinality)
    from jsonb_array_elements(page) with ordinality as page_rows(item,ordinality)
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
