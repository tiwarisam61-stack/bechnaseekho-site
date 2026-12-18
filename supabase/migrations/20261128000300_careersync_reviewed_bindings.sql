-- Operator-run after a separately approved reconciliation. No account is changed
-- by creating this schema, table or function.
alter type public.app_role add value if not exists 'employee';

create table crm.legacy_binding_reviews (
  profile_id uuid primary key references auth.users(id),
  firebase_uid text not null unique check (length(firebase_uid) between 1 and 128),
  approved_role text not null check (approved_role in ('candidate','company','employee','admin')),
  reviewer text not null check (length(trim(reviewer)) > 0),
  approver text not null check (length(trim(approver)) > 0 and lower(trim(approver)) <> lower(trim(reviewer))),
  evidence_ref text not null check (length(trim(evidence_ref)) between 1 and 200),
  applied_at timestamptz,
  role_added boolean not null default false
);
alter table crm.legacy_binding_reviews enable row level security;
revoke all on crm.legacy_binding_reviews from public, anon, authenticated, service_role;

create function crm.apply_reviewed_binding(target_profile uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  reviewed crm.legacy_binding_reviews;
  current_meta jsonb;
  inserted_role_count integer;
begin
  select * into reviewed from crm.legacy_binding_reviews
    where profile_id=target_profile for update;
  if not found then raise no_data_found; end if;
  if reviewed.applied_at is not null then return; end if;
  select raw_app_meta_data into current_meta from auth.users where id=reviewed.profile_id for update;
  if not found then raise no_data_found; end if;
  if current_meta ? 'careersync_firebase_uid' or current_meta ? 'careersync_authorized_role'
    then raise unique_violation using message='Review the existing account binding before applying a new one.'; end if;
  insert into public.user_roles(user_id,role)
    values (reviewed.profile_id,reviewed.approved_role::public.app_role) on conflict do nothing;
  get diagnostics inserted_role_count = row_count;
  update auth.users set raw_app_meta_data=coalesce(current_meta,'{}') ||
    jsonb_build_object('careersync_firebase_uid',reviewed.firebase_uid,'careersync_authorized_role',reviewed.approved_role)
    where id=reviewed.profile_id;
  update crm.legacy_binding_reviews set applied_at=now(),role_added=inserted_role_count=1
    where profile_id=reviewed.profile_id;
end;
$$;
revoke all on function crm.apply_reviewed_binding(uuid) from public, anon, authenticated, service_role;
