-- CareerSync cloud staging only. Keep the Dialer limited to its existing recruiter.
begin;
do $migration$
declare
  approve text := replace(pg_get_functiondef('crm.founder_access_request(text,text,jsonb)'::regprocedure),chr(13),'');
  provision text := replace(pg_get_functiondef('crm.founder_create_employee(text,text,jsonb)'::regprocedure),chr(13),'');
  approval_gate text := substring(approve from $rx$perform 1 from crm[.]pilot_control where singleton and mode = 'management' for update;[[:space:][:print:]]+?then raise insufficient_privilege; end if;$rx$);
  options_gate text := substring(provision from $rx$if operation = 'access_employee_options' then[[:space:][:print:]]+?(?=target :=)$rx$);
  existing_team_gate constant text := $old$not exists (select 1 from crm.members where team=employee_team and active and uid not like 'system:%')$old$;
begin
  if to_regclass('careersync_security.firebase_bindings') is null or
     approval_gate is null or strpos(approval_gate, 'item.role <> ''recruiter''') = 0 or
     options_gate is null or strpos(options_gate, 'crm.pilot_allowlist') = 0 or
     strpos(provision, existing_team_gate) = 0 then
    raise exception 'Expected the hosted founder pilot definitions';
  end if;

  execute replace(approve, approval_gate, $new$perform 1 from crm.pilot_control where singleton and mode in ('management','selected') for update;
    if not found or item.role not in ('leader','recruiter','marketing')
      or item.email !~ '^[^[:space:]@]+@example[.]invalid$'
      or item.team not in ('Social Media','Recruitment','HR','Marketing','Staging UAT')
      or (item.role = 'recruiter' and exists (select 1 from crm.pilot_allowlist where role = 'recruiter'))
    then raise insufficient_privilege; end if;$new$);

  provision := replace(provision, existing_team_gate,
    'employee_team not in (''Social Media'',''Recruitment'',''HR'',''Marketing'')');
  execute replace(provision, options_gate, $new$if operation = 'access_employee_options' then
    if not exists (select 1 from crm.pilot_control where singleton and mode in ('management','selected'))
      or (input->>'role'='recruiter' and exists (select 1 from crm.pilot_allowlist where role='recruiter'))
      then return '[]'::jsonb; end if;
    return to_jsonb(array['Social Media','Recruitment','HR','Marketing']);
  end if;

  $new$);
end;
$migration$;

create table crm.process_managers (
  uid text primary key references crm.members(uid)
);
alter table crm.process_managers enable row level security;
revoke all on crm.process_managers from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_process_management;
alter function public.careersync_crm_before_process_management(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_process_management(text,text,jsonb) from public, anon, authenticated, service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller crm.members;
  page integer;
  result jsonb;
begin
  if exists (select 1 from crm.process_managers m where m.uid=actor_uid) then
    caller := crm.pilot_member(actor_uid);
    if caller.role <> 'leader' then raise insufficient_privilege; end if;
    if operation='session' then
      return jsonb_build_object('role','leader','designation','manager','label',caller.label);
    end if;
    if operation <> 'manager_process' then raise insufficient_privilege; end if;
    page := coalesce((input->>'page')::integer,0);
    if page not between 0 and 10000 then raise invalid_parameter_value; end if;
    return (
      with lead_page as materialized (
        select c.id, c.name, c.contact_status as status, c.created_at
        from crm.candidates c
        where c.team=caller.team and crm.active_lead(c.id)
        order by c.created_at desc,c.id desc offset page::bigint*50 limit 51
      )
      select jsonb_build_object('process',caller.team,
        'employees',(select coalesce(jsonb_agg(jsonb_build_object('uid',m.uid,'label',m.label,
          'designation',case when p.uid is null then m.role else 'manager' end) order by m.label,m.uid),'[]')
          from crm.members m left join crm.process_managers p on p.uid=m.uid
          where m.active and m.team=caller.team and m.role <> 'management' and m.uid not like 'system:%'),
        'leads',(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'status',l.status)
          order by l.created_at desc,l.id desc),'[]')
          from (select * from lead_page order by created_at desc,id desc limit 50) l),
        'more',(select count(*) > 50 from lead_page))
    );
  end if;

  if operation='manager_process' then raise insufficient_privilege; end if;
  result := crm.careersync_crm_before_process_management(actor_uid,operation,input);
  if operation='access_provision_apply' and input->>'designation'='manager' then
    if input->>'role' is distinct from 'leader' then raise invalid_parameter_value; end if;
    insert into crm.process_managers(uid) values(input->>'uid');
    return result || jsonb_build_object('designation','manager');
  end if;
  if operation in ('members','access_requests') then
    return (select coalesce(jsonb_agg(case when p.uid is null then elem else elem || '{"designation":"manager"}'::jsonb end order by ord),'[]')
      from jsonb_array_elements(result) with ordinality as entries(elem,ord)
      left join crm.founder_access_requests a on a.profile_id::text=elem->>'profile_id'
      left join crm.process_managers p on p.uid=coalesce(elem->>'uid',a.firebase_uid));
  end if;
  return result;
end;
$$;

revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

create or replace function public.careersync_crm_resumes(actor_uid text,target_candidate uuid)
returns table(object_path text,created_at timestamptz)
language plpgsql security definer set search_path='' as $$
begin
  perform crm.pilot_member(actor_uid);
  if exists (select 1 from crm.process_managers m where m.uid=actor_uid)
    then raise insufficient_privilege; end if;
  return query select * from crm.careersync_crm_resumes(actor_uid,target_candidate);
end;
$$;
commit;


