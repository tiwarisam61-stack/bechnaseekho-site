create function public.careersync_recruiter_resume(
  actor_uid text, target_candidate uuid, upload_path text, resume_bucket text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  staff crm.members;
  lead crm.candidates;
  received_at timestamptz;
  sheet_ids text[];
begin
  select * into staff from crm.members m where m.uid=actor_uid and m.active and m.role='recruiter';
  if not found then raise insufficient_privilege; end if;

  select * into lead from crm.candidates c where c.id=target_candidate for update;
  if not found or not crm.active_lead(target_candidate)
    or not coalesce(crm.visible(staff,lead),false)
    or not exists(select 1 from crm.assignments a where a.candidate_id=target_candidate
      and a.recruiter=actor_uid and a.ended_at is null)
  then raise insufficient_privilege; end if;

  if upload_path is not null then
    if upload_path !~ ('^crm-recruiter/' || target_candidate::text || '/[0-9a-f-]{36}[.]pdf$')
      or not exists(select 1 from storage.objects o join storage.buckets b on b.id=o.bucket_id
        where b.id=resume_bucket and not b.public and o.name=upload_path)
    then raise invalid_parameter_value; end if;

    insert into crm.resume_references(object_path,candidate_id) values(upload_path,target_candidate)
      on conflict do nothing;
    if found then
      insert into crm.audit(actor,action,subject) values(actor_uid,'uploaded candidate-authorized resume',target_candidate);
    end if;
  end if;

  select min(r.created_at) into received_at from crm.resume_references r
    where r.candidate_id=target_candidate and r.object_path like 'crm-recruiter/' || target_candidate::text || '/%';
  select array_agg(distinct identifier) into sheet_ids
  from unnest(array[crm.candidate_code(lead.candidate_number),
    upper(btrim(lead.fields->>'external_candidate_id'))]) as ids(identifier)
  where identifier ~ '^CS-[A-Z0-9]{1,32}$'
    and not exists(select 1 from crm.candidates c where c.id<>lead.id and (
      crm.candidate_code(c.candidate_number)=identifier
      or upper(btrim(c.fields->>'external_candidate_id'))=identifier));
  return jsonb_build_object('sheet_ids',coalesce(sheet_ids,'{}'::text[]),'received_at',received_at);
end;
$$;

revoke all on function public.careersync_recruiter_resume(text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.careersync_recruiter_resume(text,uuid,text,text) to service_role;
