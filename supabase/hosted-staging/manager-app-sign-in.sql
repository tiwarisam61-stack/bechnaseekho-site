-- CareerSync hosted staging only. Lets Management approve a sign-in code for the
-- CareerSync Manager app, the same way Recruiters approve CareerSync Dialer.
-- Only recruiter and management accounts can approve or claim; each app then checks the
-- role it needs (Dialer: recruiter, Manager: management), and every CRM operation still
-- authorises the account on the server.
begin;
do $$ begin
  if to_regclass('careersync_security.firebase_bindings') is null
    or to_regclass('crm.dialer_sign_in_transfers') is null then
    raise exception 'Expected isolated CareerSync hosted staging with desktop sign-in';
  end if;
end $$;

create or replace function public.careersync_approve_dialer_sign_in(actor_uid text, transfer_code text, encrypted_session text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(public.careersync_crm(actor_uid,'session','{}'::jsonb)->>'role','') not in ('recruiter','management')
    or not crm.calling_enabled() then raise insufficient_privilege; end if;
  delete from crm.dialer_sign_in_transfers where expires_at <= now();
  insert into crm.dialer_sign_in_transfers(code,recruiter,sealed,expires_at)
    values(transfer_code,actor_uid,encrypted_session,now()+interval '2 minutes')
    on conflict(recruiter) do update
      set code=excluded.code, sealed=excluded.sealed, expires_at=excluded.expires_at;
  insert into crm.audit(actor,action) values(actor_uid,'approve phone app sign-in');
  return true;
exception when unique_violation then
  raise invalid_parameter_value;
end $$;

create or replace function public.careersync_claim_dialer_sign_in(transfer_code text)
returns text language sql security definer set search_path='' as $$
  delete from crm.dialer_sign_in_transfers t using crm.members m
  where t.code=transfer_code and t.expires_at>now() and m.uid=t.recruiter and m.active
    and m.role in ('recruiter','management')
  returning t.sealed;
$$;

revoke all on function public.careersync_approve_dialer_sign_in(text,text,text), public.careersync_claim_dialer_sign_in(text) from public, anon, authenticated;
grant execute on function public.careersync_approve_dialer_sign_in(text,text,text), public.careersync_claim_dialer_sign_in(text) to service_role;
commit;
