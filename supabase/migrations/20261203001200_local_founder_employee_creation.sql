-- Isolated staging only. Apply the founder decision to a newly provisioned identity.
create function crm.founder_create_employee(actor_uid text, operation text, input jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  target uuid;
  account_email text;
  account_uid text;
  employee_name text;
  employee_team text;
  employee_role text;
begin
  perform crm.founder_access_request(actor_uid, 'access_requests', '{}'::jsonb);
  if operation = 'access_employee_options' then
    return coalesce((
      select jsonb_agg(p.team order by p.team)
      from (select distinct team from crm.members where active and uid not like 'system:%') p
    ), '[]'::jsonb);
  end if;

  target := (input->>'id')::uuid;
  account_email := input->>'email';
  account_uid := input->>'uid';
  employee_name := trim(input->>'name');
  employee_team := input->>'team';
  employee_role := input->>'role';
  if target is null or account_email is null or account_email !~ '^[^[:space:]@]+@example[.]invalid$'
     or account_uid is null or length(account_uid) not between 1 and 128
     or employee_name is null or length(employee_name) not between 1 and 120
     or employee_role is null or employee_role not in ('leader','recruiter','marketing')
     or not exists (select 1 from crm.members where team=employee_team and active and uid not like 'system:%')
     or not exists (select 1 from auth.users where id=target and email=account_email)
  then raise invalid_parameter_value; end if;

  insert into crm.founder_access_requests(profile_id,firebase_uid,email,role,team,label)
    values (target,account_uid,account_email,employee_role,employee_team,employee_name);
  perform crm.founder_access_request(actor_uid, 'access_decide', jsonb_build_object('id',target,'decision','approved'));
  insert into crm.audit(actor,action,subject) values(actor_uid,'founder created staging employee',target);
  return jsonb_build_object('name',employee_name,'email',account_email,'team',employee_team,'role',employee_role);
end;
$$;
revoke all on function crm.founder_create_employee(text,text,jsonb) from public, anon, authenticated, service_role;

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
  if operation in ('access_employee_options', 'access_provision_apply') then
    return crm.founder_create_employee(actor_uid, operation, input);
  end if;
  caller := crm.pilot_member(actor_uid);
  if operation = 'dashboard' then return crm.dashboard_metrics(caller); end if;
  return crm.careersync_crm(actor_uid, operation, input);
end;
$$;
