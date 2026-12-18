-- Isolated staging only. This migration is outside the application checkout.
create table crm.founder_access_requests (
  profile_id uuid primary key references auth.users(id),
  firebase_uid text not null unique,
  email text not null,
  role text not null check (role in ('management', 'leader', 'recruiter', 'marketing')),
  team text not null check (length(trim(team)) between 1 and 80),
  label text not null check (length(trim(label)) between 1 and 120),
  decision text check (decision in ('approved', 'rejected')),
  decided_by text,
  decided_at timestamptz
);
alter table crm.founder_access_requests enable row level security;
revoke all on crm.founder_access_requests from public, anon, authenticated, service_role;

alter table crm.pilot_allowlist drop constraint pilot_allowlist_role_check;
alter table crm.pilot_allowlist add check (role in ('leader', 'recruiter', 'marketing'));

create function crm.founder_access_request(actor_uid text, operation text, input jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  caller crm.members;
  item crm.founder_access_requests;
  account_metadata jsonb;
  action text;
begin
  caller := crm.pilot_member(actor_uid);
  if caller.role <> 'management' or not exists (
    select 1 from crm.audit a
    join auth.users u on u.id = a.subject
    where a.action = 'founder-authorized staging management bootstrap'
      and u.raw_app_meta_data ->> 'careersync_firebase_uid' = actor_uid
  ) then raise insufficient_privilege; end if;

  if operation = 'access_requests' then
    return coalesce((
      select jsonb_agg(to_jsonb(r) - 'firebase_uid' - 'decided_by' order by (r.decision is not null), r.label)
      from crm.founder_access_requests r
    ), '[]'::jsonb);
  end if;

  action := input ->> 'decision';
  if action is null or action not in ('approved', 'rejected') then raise invalid_parameter_value; end if;
  select * into item from crm.founder_access_requests
    where profile_id = (input ->> 'id')::uuid for update;
  if not found then raise invalid_parameter_value; end if;
  if item.decision = action then return to_jsonb(action); end if;
  if item.decision is not null then raise invalid_parameter_value; end if;

  if action = 'approved' then
    select raw_app_meta_data into account_metadata from auth.users
      where id = item.profile_id and email = item.email for update;
    if not found or item.firebase_uid = actor_uid
       or coalesce(account_metadata, '{}'::jsonb) ?| array['careersync_firebase_uid','careersync_authorized_role']
       or exists (select 1 from crm.legacy_binding_reviews b where b.profile_id = item.profile_id or b.firebase_uid = item.firebase_uid)
       or exists (select 1 from crm.membership_reviews m where m.profile_id = item.profile_id or m.firebase_uid = item.firebase_uid)
    then raise insufficient_privilege; end if;

    insert into public.user_roles(user_id,role) values (item.profile_id,'employee') on conflict do nothing;
    update auth.users set raw_app_meta_data = coalesce(account_metadata, '{}'::jsonb) ||
      jsonb_build_object('careersync_firebase_uid',item.firebase_uid,'careersync_authorized_role','employee')
      where id = item.profile_id;
    insert into crm.members(uid,role,team,label) values (item.firebase_uid,item.role,item.team,item.label);
    if item.role <> 'management' then
      insert into crm.pilot_allowlist(uid,role) values (item.firebase_uid,item.role);
      update crm.pilot_control set mode = 'selected' where singleton and mode = 'management';
    end if;
  end if;

  update crm.founder_access_requests set decision = action, decided_at = now(), decided_by = actor_uid
    where profile_id = item.profile_id;
  insert into crm.audit(actor,action,subject) values(actor_uid,'founder staging access ' || action,item.profile_id);
  return to_jsonb(action);
end;
$$;
revoke all on function crm.founder_access_request(text,text,jsonb) from public, anon, authenticated, service_role;

create or replace function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller crm.members;
begin
  if operation in ('access_requests', 'access_decide') then
    return crm.founder_access_request(actor_uid, operation, input);
  end if;
  caller := crm.pilot_member(actor_uid);
  if operation='dashboard' then return crm.dashboard_metrics(caller); end if;
  return crm.careersync_crm(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
