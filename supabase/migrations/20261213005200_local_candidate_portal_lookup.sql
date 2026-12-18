create function public.careersync_portal_lookup_contacts(actor_uid text, candidate_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  verdict jsonb;
begin
  verdict := public.careersync_crm(actor_uid, 'phase4_portal_lookup', jsonb_build_object('id', candidate_id));
  if verdict->>'status' is distinct from 'Lookup Unavailable' then
    return jsonb_build_object('verdict', verdict);
  end if;
  return (
    select jsonb_build_object(
      'emails', coalesce(jsonb_agg(k.value) filter (where k.kind = 'email'), '[]'::jsonb),
      'phones', coalesce(jsonb_agg(k.value) filter (where k.kind = 'phone'), '[]'::jsonb)
    )
    from crm.contact_keys k
    where k.candidate_id = careersync_portal_lookup_contacts.candidate_id
  );
end;
$$;

revoke all on function public.careersync_portal_lookup_contacts(text, uuid) from public, anon, authenticated;
grant execute on function public.careersync_portal_lookup_contacts(text, uuid) to service_role;
