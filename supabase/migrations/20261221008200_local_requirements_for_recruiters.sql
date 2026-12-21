-- Requirements board for recruiters too. Positions still open are counted against joinings by every
-- recruiter (filled), so a recruiter or Team Leader sees how many positions are really left; interviews,
-- selected and joined stay limited to what the caller may see (own, team, or everyone for Management).
-- Recruiters see Open openings only; candidate lists stay Management and Team Leader only.

create or replace function crm.requirements_ops(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  saved crm.requirements;
  clean jsonb;
begin
  if operation='phase2_requirements' then
    return coalesce((select jsonb_agg(to_jsonb(r) order by r.status_order,r.created_at desc) from (
      select q.id,q.company,q.role_title,q.city,q.salary,q.openings,q.status,q.notes,q.created_at,
        case q.status when 'Open' then 0 when 'On hold' then 1 when 'Filled' then 2 else 3 end as status_order,
        count(i.id) as interviews,
        count(o.interview_id) filter (where o.outcome='Selected') as selected,
        count(i.id) filter (where i.joined_on is not null) as joined,
        f.filled,
        greatest(q.openings-f.filled,0) as remaining
      from crm.requirements q
      left join crm.recruitment_interviews i on i.requirement_id=q.id and crm.in_scope(caller,i.recruiter_uid)
      left join crm.interview_outcomes o on o.interview_id=i.id
      cross join lateral (select count(*) as filled from crm.recruitment_interviews a
        where a.requirement_id=q.id and a.joined_on is not null) f
      where caller.role<>'recruiter' or q.status='Open' or input->>'all'='true'
      group by q.id,f.filled) r),'[]'::jsonb);
  end if;

  if operation='phase2_requirement_candidates' then
    if caller.role not in ('management','leader') then raise insufficient_privilege; end if;
    begin target := (input->>'id')::uuid;
    exception when invalid_text_representation then raise invalid_parameter_value; end;
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.interview_at desc) from (
      select i.id,i.candidate_id,c.name as candidate_name,crm.candidate_code(c.candidate_number) as candidate_code,
        m.label as recruiter,i.interview_at,o.outcome,i.joined_on
      from crm.recruitment_interviews i
      join crm.candidates c on c.id=i.candidate_id
      join crm.members m on m.uid=i.recruiter_uid
      left join crm.interview_outcomes o on o.interview_id=i.id
      where i.requirement_id=target and crm.in_scope(caller,i.recruiter_uid)
      order by i.interview_at desc limit 300) x),'[]'::jsonb);
  end if;

  -- phase2_requirement_save
  if caller.role<>'management' then raise insufficient_privilege; end if;
  clean := jsonb_build_object(
    'company',nullif(btrim(coalesce(input->>'company','')),''),
    'role_title',nullif(btrim(coalesce(input->>'role_title','')),''),
    'city',nullif(btrim(coalesce(input->>'city','')),''),
    'salary',nullif(btrim(coalesce(input->>'salary','')),''),
    'notes',nullif(btrim(coalesce(input->>'notes','')),''),
    'status',coalesce(nullif(input->>'status',''),'Open'));
  begin
    target := nullif(input->>'id','')::uuid;
    if target is null then
      insert into crm.requirements(company,role_title,city,salary,openings,status,notes,created_by)
        values(clean->>'company',clean->>'role_title',clean->>'city',clean->>'salary',(input->>'openings')::integer,
          clean->>'status',clean->>'notes',caller.uid) returning * into saved;
    else
      update crm.requirements set company=clean->>'company',role_title=clean->>'role_title',city=clean->>'city',
        salary=clean->>'salary',openings=(input->>'openings')::integer,status=clean->>'status',notes=clean->>'notes',
        updated_at=clock_timestamp()
        where id=target returning * into saved;
      if not found then raise invalid_parameter_value; end if;
    end if;
  exception
    when unique_violation then raise exception using errcode='23505', message='This opening is already on the board.';
    when not_null_violation or check_violation or invalid_text_representation or numeric_value_out_of_range
      then raise invalid_parameter_value;
  end;
  insert into crm.audit(actor,action,subject) values(caller.uid,
    case when target is null then 'add client requirement' else 'update client requirement' end,null);
  return jsonb_build_object('id',saved.id);
end;
$$;
revoke all on function crm.requirements_ops(crm.members,text,jsonb) from public,anon,authenticated,service_role;
