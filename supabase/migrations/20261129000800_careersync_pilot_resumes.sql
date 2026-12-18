alter function public.careersync_crm_resumes(text,uuid) set schema crm;
revoke all on function crm.careersync_crm_resumes(text,uuid) from public,anon,authenticated,service_role;
create function public.careersync_crm_resumes(actor_uid text,target_candidate uuid)
returns table(object_path text,created_at timestamptz)
language plpgsql security definer set search_path='' as $$
begin
  perform crm.pilot_member(actor_uid);
  return query select * from crm.careersync_crm_resumes(actor_uid,target_candidate);
end;
$$;
revoke all on function public.careersync_crm_resumes(text,uuid) from public,anon,authenticated;
grant execute on function public.careersync_crm_resumes(text,uuid) to service_role;

