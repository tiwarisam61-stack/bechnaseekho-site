alter function crm.careersync_call_log(text,uuid) rename to careersync_call_log_before_group_history;

create function crm.careersync_call_log(actor_uid text,candidate uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  -- The existing call log verifies role and candidate visibility first.
  report jsonb := crm.careersync_call_log_before_group_history(actor_uid,candidate);
  enriched jsonb;
begin
  select coalesce(jsonb_agg(entry.value || jsonb_build_object(
    'hiring_group',g.name,
    'assigned_by',case when a.hiring_fresh then 'Automatic allocation' else entry.value->>'assigned_by' end
  ) order by entry.ordinality),'[]'::jsonb) into enriched
  from jsonb_array_elements(report->'assignments') with ordinality entry
  left join crm.assignments a on a.candidate_id=candidate and 'recruiter:'||a.id=entry.value->>'id'
  left join crm.hiring_groups g on g.id=a.hiring_group_id;
  return report || jsonb_build_object('assignments',enriched);
end;
$$;
revoke all on function crm.careersync_call_log(text,uuid) from public,anon,authenticated,service_role;
