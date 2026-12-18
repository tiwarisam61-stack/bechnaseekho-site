-- CareerSync hosted staging only. Expiring transfers contain encrypted sessions.
begin;
do $$ begin
  if to_regclass('careersync_security.firebase_bindings') is null then
    raise exception 'Expected isolated CareerSync hosted staging';
  end if;
end $$;
create table crm.dialer_sign_in_transfers (
  code text primary key check (code ~ '^[0-9a-f]{16}$'),
  recruiter text not null unique references crm.members(uid),
  sealed text not null check (length(sealed) between 64 and 12000),
  expires_at timestamptz not null
);
alter table crm.dialer_sign_in_transfers enable row level security;
revoke all on crm.dialer_sign_in_transfers from public, anon, authenticated, service_role;

create function public.careersync_approve_dialer_sign_in(actor_uid text, transfer_code text, encrypted_session text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if public.careersync_crm(actor_uid,'session','{}'::jsonb)->>'role' is distinct from 'recruiter'
    or not crm.calling_enabled() then raise insufficient_privilege; end if;
  delete from crm.dialer_sign_in_transfers where expires_at <= now();
  insert into crm.dialer_sign_in_transfers(code,recruiter,sealed,expires_at)
    values(transfer_code,actor_uid,encrypted_session,now()+interval '2 minutes')
    on conflict(recruiter) do update
      set code=excluded.code, sealed=excluded.sealed, expires_at=excluded.expires_at;
  return true;
exception when unique_violation then
  raise invalid_parameter_value;
end $$;

create function public.careersync_claim_dialer_sign_in(transfer_code text)
returns text language sql security definer set search_path='' as $$
  delete from crm.dialer_sign_in_transfers t using crm.members m
  where t.code=transfer_code and t.expires_at>now() and m.uid=t.recruiter and m.active and m.role='recruiter'
  returning t.sealed;
$$;

revoke all on function public.careersync_approve_dialer_sign_in(text,text,text), public.careersync_claim_dialer_sign_in(text) from public, anon, authenticated;
grant execute on function public.careersync_approve_dialer_sign_in(text,text,text), public.careersync_claim_dialer_sign_in(text) to service_role;
commit;
