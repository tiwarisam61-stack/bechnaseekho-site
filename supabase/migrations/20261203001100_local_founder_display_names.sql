-- Isolated staging only. A display name never changes the role or team.
create function crm.founder_rename_account(actor_uid text, input jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  caller crm.members;
  profile uuid;
  member_uid text;
  display_name text := trim(input->>'name');
begin
  caller := crm.pilot_member(actor_uid);
  if caller.role <> 'management' or not exists (
    select 1 from crm.audit a join auth.users u on u.id = a.subject
    where a.action = 'founder-authorized staging management bootstrap'
      and u.raw_app_meta_data ->> 'careersync_firebase_uid' = actor_uid
  ) then raise insufficient_privilege; end if;
  if display_name is null or length(display_name) not between 1 and 120 then
    raise invalid_parameter_value;
  end if;
  if input ? 'id' and not (input ? 'uid') then
    select r.profile_id, r.firebase_uid into profile, member_uid
      from crm.founder_access_requests r where r.profile_id = (input->>'id')::uuid
      for update;
  elsif input ? 'uid' and not (input ? 'id') then
    select u.id, m.uid into profile, member_uid
      from crm.members m join auth.users u
        on u.raw_app_meta_data->>'careersync_firebase_uid' = m.uid
      where m.uid = input->>'uid';
  end if;
  if profile is null then raise invalid_parameter_value; end if;
  update crm.founder_access_requests set label = display_name where profile_id = profile;
  update crm.members set label = display_name where uid = member_uid;
  insert into crm.audit(actor,action,subject) values(actor_uid,'founder staging account name updated',profile);
  return to_jsonb(display_name);
end;
$$;
revoke all on function crm.founder_rename_account(text,jsonb) from public, anon, authenticated, service_role;

create or replace function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller crm.members;
begin
  if operation in ('access_requests', 'access_decide') then
    return crm.founder_access_request(actor_uid, operation, input);
  end if;
  if operation = 'access_rename' then
    return crm.founder_rename_account(actor_uid, input);
  end if;
  caller := crm.pilot_member(actor_uid);
  if operation = 'dashboard' then return crm.dashboard_metrics(caller); end if;
  return crm.careersync_crm(actor_uid, operation, input);
end;
$$;
