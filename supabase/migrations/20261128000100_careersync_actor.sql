-- The trusted application server resolves a verified Firebase subject to a legacy account.
-- The binding lives in app metadata, which only trusted provisioning can update.
create function public.careersync_actor(firebase_uid text)
returns table (profile_id uuid, actor_role text)
language sql stable security definer set search_path = ''
as $$
  select u.id, coalesce((select r.role::text from public.user_roles r
    where r.user_id = u.id
      and r.role::text = u.raw_app_meta_data ->> 'careersync_authorized_role'
    order by case r.role::text when 'admin' then 1 when 'company' then 2 when 'employee' then 3 else 4 end limit 1), 'candidate')
  from auth.users u
  where u.raw_app_meta_data ->> 'careersync_firebase_uid' = firebase_uid;
$$;
create unique index careersync_firebase_account_uid
  on auth.users ((raw_app_meta_data ->> 'careersync_firebase_uid'))
  where raw_app_meta_data ? 'careersync_firebase_uid';
revoke all on function public.careersync_actor(text) from public, anon, authenticated;
grant execute on function public.careersync_actor(text) to service_role;
create table public.careersync_resume_access (
  application_id uuid primary key references public.applications(id) on delete cascade,
  approved boolean not null,
  reviewed_by text not null,
  reviewed_at timestamptz not null default now()
);
alter table public.careersync_resume_access enable row level security;
revoke all on public.careersync_resume_access from public, anon, authenticated;
grant select, insert, update on public.careersync_resume_access to service_role;


create function public.careersync_review_resume(
  actor_uid text, target_application uuid, next_approval boolean, review_note text
)
returns setof public.applications
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.careersync_actor(actor_uid) where actor_role = 'admin'
  ) then
    raise insufficient_privilege;
  end if;
  return query update public.applications a
    set status = case when next_approval then 'under_review' else coalesce(a.status, 'submitted') end,
        cover_letter = review_note,
        updated_at = now()
    where a.id = target_application returning a.*;
  if not found then
    raise no_data_found;
  end if;
  insert into public.careersync_resume_access(application_id, approved, reviewed_by)
    values (target_application, next_approval, actor_uid)
    on conflict (application_id) do update set
      approved = excluded.approved, reviewed_by = excluded.reviewed_by, reviewed_at = now();
end;
$$;
revoke all on function public.careersync_review_resume(text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.careersync_review_resume(text, uuid, boolean, text) to service_role;
