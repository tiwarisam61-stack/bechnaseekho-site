alter function crm.careersync_call_log(text,uuid) rename to careersync_call_log_before_talk_time;

create function crm.careersync_call_log(actor_uid text, candidate uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  report jsonb := crm.careersync_call_log_before_talk_time(actor_uid,candidate);
  calls jsonb;
begin
  select coalesce(jsonb_agg(item.value || jsonb_build_object(
    'timing_state', t.state,
    'talk_seconds', case when t.state='ended' then coalesce(
      (select floor(sum(extract(epoch from (s->>1)::timestamptz - (s->>0)::timestamptz)))
        from jsonb_array_elements(t.segments) s),0)
    end
  ) order by item.ordinality),'[]'::jsonb) into calls
  from jsonb_array_elements(report->'calls') with ordinality item
  left join crm.dialer_call_telemetry t on t.command_id=(item.value->>'id')::uuid;
  return report || jsonb_build_object('calls',calls);
end;
$$;
revoke all on function crm.careersync_call_log(text,uuid) from public,anon,authenticated,service_role;
