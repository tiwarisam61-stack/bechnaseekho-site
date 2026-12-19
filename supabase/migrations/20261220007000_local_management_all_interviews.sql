-- Management sees every recruiter's scheduled interviews in one list (operation phase2_all_interviews).
-- Read-only. Only active Management members can call it; recruiters keep their own phase2_interviews list.
-- scope 'upcoming' (default) lists interviews still ahead, soonest first; scope 'past' lists earlier ones, latest first.
-- Optional filters: recruiter_uid, from / to (IST dates). Keyset pages of 25 via cursor_date + cursor_id.

create function crm.management_all_interviews(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  past boolean := coalesce(input->>'scope','upcoming')='past';
  first_day date := nullif(input->>'from','')::date;
  last_day date := nullif(input->>'to','')::date;
  recruiter text := nullif(input->>'recruiter_uid','');
  cursor_at timestamptz := (input->>'cursor_date')::timestamptz;
  cursor_id uuid := (input->>'cursor_id')::uuid;
begin
  if caller.role <> 'management' then raise insufficient_privilege; end if;
  if coalesce(input->>'scope','upcoming') not in ('upcoming','past') or first_day>last_day
    then raise invalid_parameter_value; end if;
  return coalesce((select jsonb_agg(to_jsonb(entry) order by
      case when past then null else entry.interview_at end, case when past then null else entry.id end,
      case when past then entry.interview_at end desc, case when past then entry.id end desc) from (
    select i.id,c.id as candidate_id,crm.candidate_code(c.candidate_number) as candidate_code,
      c.name as candidate_name,i.company,i.role_title,i.interview_at,
      m.label as recruiter,m.uid as recruiter_uid,
      case when i.joined_on is not null then 'Joined' when i.interview_at>=clock_timestamp() then 'Upcoming' else 'Interview done' end as interview_status
    from crm.recruitment_interviews i
      join crm.candidates c on c.id=i.candidate_id
      join crm.members m on m.uid=i.recruiter_uid
    where (case when past then i.interview_at<clock_timestamp() else i.interview_at>=clock_timestamp() and i.joined_on is null end)
      and (recruiter is null or i.recruiter_uid=recruiter)
      and (first_day is null or i.interview_at>=first_day::timestamp at time zone 'Asia/Kolkata')
      and (last_day is null or i.interview_at<(last_day+1)::timestamp at time zone 'Asia/Kolkata')
      and (cursor_at is null or (case when past then (i.interview_at,i.id)<(cursor_at,cursor_id)
                                       else (i.interview_at,i.id)>(cursor_at,cursor_id) end))
    order by case when past then null else i.interview_at end, case when past then null else i.id end,
      case when past then i.interview_at end desc, case when past then i.id end desc
    limit 25
  ) entry),'[]'::jsonb);
end;
$$;
revoke all on function crm.management_all_interviews(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_all_interviews;
alter function public.careersync_crm_before_all_interviews(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_all_interviews(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
begin
  if operation <> 'phase2_all_interviews' then
    return crm.careersync_crm_before_all_interviews(actor_uid,operation,input);
  end if;
  select * into caller from crm.members m where m.uid=actor_uid and m.active;
  if not found or not crm.calling_enabled() then raise insufficient_privilege; end if;
  return crm.management_all_interviews(caller,coalesce(input,'{}'::jsonb));
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
