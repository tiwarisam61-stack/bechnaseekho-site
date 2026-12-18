create table crm.membership_reviews (
  profile_id uuid primary key references auth.users(id),
  firebase_uid text not null unique,
  permission text not null check (permission in ('management','leader','recruiter','marketing')),
  team text not null check (length(trim(team)) between 1 and 80),
  label text not null check (length(trim(label)) between 1 and 120),
  reviewer text not null check (length(trim(reviewer))>0),
  approver text not null check (length(trim(approver))>0 and lower(trim(approver))<>lower(trim(reviewer))),
  evidence_ref text not null check (length(trim(evidence_ref)) between 1 and 200),
  applied_at timestamptz
);
alter table crm.membership_reviews enable row level security;
revoke all on crm.membership_reviews from public,anon,authenticated,service_role;

create function crm.apply_reviewed_membership(target_profile uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  reviewed crm.membership_reviews;
begin
  select * into reviewed from crm.membership_reviews where profile_id=target_profile for update;
  if not found then raise no_data_found; end if;
  if reviewed.applied_at is not null then return; end if;
  if not exists(
    select 1 from public.careersync_actor(reviewed.firebase_uid) a
    where a.profile_id=target_profile and a.actor_role in ('employee','admin')
  ) then raise insufficient_privilege; end if;
  insert into crm.members(uid,role,team,label) values(reviewed.firebase_uid,reviewed.permission,reviewed.team,reviewed.label);
  update crm.membership_reviews set applied_at=now() where profile_id=target_profile;
  insert into crm.audit(actor,action,subject) values('system:operator','apply reviewed membership',target_profile);
end;
$$;
revoke all on function crm.apply_reviewed_membership(uuid) from public,anon,authenticated,service_role;
