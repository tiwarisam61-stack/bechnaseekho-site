-- A joined candidate added by Management shows in the Joined Candidates of the recruiter chosen on the form, also when the
-- candidate is assigned to nobody or to someone else. As with joinings from interviews, that recruiter can then see the
-- row but not open the profile; mobile and email stay hidden until the candidate is assigned to them.
create or replace function crm.management_joined_entries(caller crm.members, input jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sort_day desc,entry.id desc),'[]'::jsonb) from (
    select e.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,c.name as candidate_name,
      e.company,null::text as role_title,e.joined_on,e.joined_on as sort_day,false as credited,v.open as can_open,
      case when v.open then (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1) end as mobile,
      case when v.open then (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='email' order by k.value limit 1) end as email,
      c.fields->>'city' as city,c.fields->>'current_salary' as salary,e.interview_date,e.joining_date,
      r.label as recruiter,
      true as management_entry
    from crm.joined_candidate_entries e join crm.candidates c on c.id=e.candidate_id
      left join crm.members r on r.uid=e.recruiter_uid
      cross join lateral (select coalesce(crm.visible(caller,c),false) as open) v
    where caller.role in ('management','recruiter') and (v.open or e.recruiter_uid=caller.uid) and e.removed_at is null
      and not exists(select 1 from crm.recruitment_interviews i where i.candidate_id=c.id and i.joined_on is not null)
      and (input->>'cursor_date' is null or (e.joined_on,e.id) < ((input->>'cursor_date')::date,(input->>'cursor_id')::uuid))
    order by e.joined_on desc,e.id desc limit 25
  ) entry;
$$;
revoke all on function crm.management_joined_entries(crm.members,jsonb) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
