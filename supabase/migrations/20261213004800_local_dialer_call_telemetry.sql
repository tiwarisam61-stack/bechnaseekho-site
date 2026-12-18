create table crm.dialer_call_telemetry (
  command_id uuid primary key references crm.dialer_commands(id) on delete cascade,
  state text not null check (state in ('dialing','active','held','ended')),
  sequence integer not null,
  observed_at timestamptz not null,
  active_since timestamptz,
  segments jsonb not null
);
alter table crm.dialer_call_telemetry enable row level security;
revoke all on crm.dialer_call_telemetry from public,anon,authenticated,service_role;

create function crm.save_call_telemetry(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target_command uuid := (input->>'command_id')::uuid;
  phone_state text := input->>'state';
  serial integer := (input->>'sequence')::integer;
  observed timestamptz := (input->>'observed_at')::timestamptz;
  active_start timestamptz := (input->>'active_since')::timestamptz;
  dialed timestamptz := (input->>'dialed_at')::timestamptz;
  ended timestamptz := (input->>'disconnected_at')::timestamptz;
  segments jsonb := input->'segments';
  segment jsonb;
  previous_end timestamptz := dialed;
  segment_start timestamptz;
  segment_end timestamptz;
  old_record crm.dialer_call_telemetry;
  recorded jsonb;
begin
  if phone_state is null or phone_state not in ('dialing','active','held','ended')
    or serial is null or serial not between 1 and 5000 or observed is null or dialed is null
    or observed not between dialed and least(dialed+interval '2 hours',clock_timestamp()+interval '2 minutes')
    or (phone_state='active') is distinct from (active_start is not null)
    or (phone_state='ended') is distinct from (ended is not null)
    or ended > observed or jsonb_typeof(segments) is distinct from 'array'
    or jsonb_array_length(segments)>128 then raise invalid_parameter_value; end if;
  -- The existing report validates identity, pairing, command ownership, and the dial timeline.
  recorded := crm.android_companion(actor_uid,'phase3_android_call_report',input);
  if recorded->>'state' is distinct from 'recorded' then return recorded; end if;
  select * into old_record from crm.dialer_call_telemetry t where t.command_id=target_command;
  if old_record.sequence >= serial or old_record.state='ended' then return '{"state":"recorded"}'; end if;
  if old_record.observed_at>observed then raise invalid_parameter_value; end if;
  for segment in select value from jsonb_array_elements(segments) loop
    if jsonb_typeof(segment) is distinct from 'array' or jsonb_array_length(segment)<>2 then raise invalid_parameter_value; end if;
    segment_start := (segment->>0)::timestamptz;
    segment_end := (segment->>1)::timestamptz;
    if segment_start is null or segment_end is null or segment_start<previous_end
      or segment_end not between segment_start and coalesce(ended,observed) then raise invalid_parameter_value; end if;
    previous_end := segment_end;
  end loop;
  if active_start is not null and active_start not between previous_end and observed then raise invalid_parameter_value; end if;
  insert into crm.dialer_call_telemetry values(target_command,phone_state,serial,observed,active_start,segments)
    on conflict on constraint dialer_call_telemetry_pkey do update set state=excluded.state,
      sequence=excluded.sequence,observed_at=excluded.observed_at,active_since=excluded.active_since,segments=excluded.segments;
  return '{"state":"recorded"}';
end;
$$;
revoke all on function crm.save_call_telemetry(text,jsonb) from public,anon,authenticated,service_role;

create function crm.live_panel_call_timing(panel jsonb) returns jsonb
language sql stable set search_path='' as $$
  with bounds as (
    select (panel->>'day')::date::timestamp at time zone 'Asia/Kolkata' as from_at,
      ((panel->>'day')::date+1)::timestamp at time zone 'Asia/Kolkata' as to_at
  ), updated as (
    select row.value || jsonb_build_object(
      'status',coalesce(case latest.state when 'active' then 'on_call' when 'held' then 'held' when 'dialing' then 'dialing' end,row.value->>'status'),
      'active_since',latest.active_since,
      'active_seconds',coalesce((select floor(sum(extract(epoch from (s->>1)::timestamptz-(s->>0)::timestamptz)))
        from jsonb_array_elements(latest.segments) s),0),
      'talk_seconds',daily.seconds
    ) as value, row.ordinality
    from jsonb_array_elements(panel->'rows') with ordinality row
    cross join bounds
    left join lateral (
      select t.* from crm.dialer_commands d join crm.dialer_call_telemetry t on t.command_id=d.id
      where d.recruiter=row.value->>'uid' and t.observed_at>=now()-interval '25 seconds'
        and t.state<>'ended' and d.sim_disconnected_at is null
      order by d.sim_dialed_at desc limit 1
    ) latest on true
    left join lateral (
      select case when count(*)=0 then null else coalesce(floor(sum(call.seconds)),0) end as seconds
      from crm.dialer_commands d join crm.dialer_call_telemetry t on t.command_id=d.id
      cross join lateral (
        select sum(greatest(0,extract(epoch from least(bounds.to_at,s.ended)-greatest(bounds.from_at,s.started)))) as seconds
        from (
          select (p->>0)::timestamptz as started,(p->>1)::timestamptz as ended
            from jsonb_array_elements(t.segments) p
          union all
          select t.active_since,t.observed_at where t.active_since is not null
        ) s
      ) call
      where d.recruiter=row.value->>'uid' and d.sim_dialed_at<bounds.to_at and t.observed_at>=bounds.from_at
    ) daily on true
  )
  select panel || jsonb_build_object('rows',coalesce(jsonb_agg(updated.value order by updated.ordinality),'[]')) from updated;
$$;
revoke all on function crm.live_panel_call_timing(jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_call_telemetry;
alter function public.careersync_crm_before_call_telemetry(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_call_telemetry(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation='phase3_android_call_telemetry' then return crm.save_call_telemetry(actor_uid,input); end if;
  if operation='phase2_live_panel' then return crm.live_panel_call_timing(crm.careersync_crm_before_call_telemetry(actor_uid,operation,input)); end if;
  return crm.careersync_crm_before_call_telemetry(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
