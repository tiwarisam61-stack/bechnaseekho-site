-- Isolated staging only. Preserve the imported reference and structured lead information.
create or replace function crm.profile_fields(input jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_object_agg(item.key,left(trim(item.value),
    case when item.key='source_resume_url' then 2048 else 500 end)),'{}')
  from jsonb_each_text(input) item
  where jsonb_typeof(input->item.key)='string' and nullif(trim(item.value),'') is not null
    and (
      item.key in ('city','state','qualification','experience','preferred_location','current_company',
       'current_salary','expected_salary','preferred_role','preferred_industry','historical_recruiter',
       'remarks','callback_date','interview_status','selection_status','joining_status',
       'external_candidate_id','skills')
      or (item.key='source_resume_url' and length(trim(item.value)) <= 2048
        and trim(item.value) ~* '^https://([a-z0-9-]+[.])+[a-z]{2,}([/?#][^[:space:][:cntrl:]]*)?$')
    );
$$;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_spreadsheet_columns;
alter function public.careersync_crm_before_spreadsheet_columns(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_spreadsheet_columns(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
  caller crm.members;
begin
  result := crm.careersync_crm_before_spreadsheet_columns(actor_uid,operation,input);
  if operation='detail' then
    return jsonb_set(result,'{fields}',coalesce(result->'fields','{}'::jsonb) - 'source_resume_url');
  end if;
  if operation not in ('list','incoming_leads','leader_recruiter_leads') then return result; end if;
  caller := crm.pilot_member(actor_uid);
  return coalesce((
    select jsonb_agg(page_rows.item || jsonb_build_object(
      'external_candidate_id',c.fields->>'external_candidate_id',
      'state',c.fields->>'state',
      'experience',c.fields->>'experience',
      'skills',c.fields->>'skills'
    ) || case when caller.role='marketing' then '{}'::jsonb else jsonb_build_object(
      'mail_ids',coalesce((
        select jsonb_agg(k.value order by k.value) from crm.contact_keys k
        where k.candidate_id=c.id and k.kind='email'
      ),'[]'::jsonb),
      'has_private_resume',exists(select 1 from crm.resume_references r where r.candidate_id=c.id),
      'source_resume_url',c.fields->>'source_resume_url'
    ) end order by page_rows.ordinality)
    from jsonb_array_elements(result) with ordinality as page_rows(item,ordinality)
    join crm.candidates c on c.id=(page_rows.item->>'id')::uuid
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
