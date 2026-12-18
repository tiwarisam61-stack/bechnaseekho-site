alter function crm.android_companion(text,text,jsonb) rename to android_companion_before_follow_through;
create function crm.android_companion(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  result jsonb;
  pending jsonb;
  followup jsonb;
  command crm.dialer_commands;
begin
  if operation not in ('phase3_android_poll','phase3_android_save_outcome') then
    return crm.android_companion_before_follow_through(actor_uid,operation,input);
  end if;
  -- The existing poll validates the recruiter and paired device and locks that device.
  result := crm.android_companion_before_follow_through(actor_uid,'phase3_android_poll',input);
  if operation='phase3_android_save_outcome' then
    select * into command from crm.dialer_commands q
      where q.id=(input->>'command_id')::uuid and q.recruiter=actor_uid and q.sim_dialed_at is not null;
    if not found then raise insufficient_privilege; end if;
    return public.careersync_crm(actor_uid,'phase2_call_finish',
      jsonb_build_object('id',command.candidate_id,'claim_id',command.claim_id,'outcome',input->>'outcome',
        'notes',input->>'notes','date',input->>'date','time',input->>'time'));
  end if;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.expires_at,q.id),'[]'::jsonb) into pending from (
    select * from (
      select d.id,'call'::text as kind,crm.candidate_code(c.candidate_number) as candidate_code,d.expires_at
        from crm.dialer_commands d join crm.candidates c on c.id=d.candidate_id
        where d.recruiter=actor_uid and d.state='queued' and d.expires_at>clock_timestamp()
      union all
      select m.id,m.channel,crm.candidate_code(c.candidate_number),m.expires_at
        from crm.dialer_message_requests m join crm.candidates c on c.id=m.candidate_id
        where m.recruiter=actor_uid and m.device_key=(input->>'device_key')::uuid
          and m.opened_at is null and m.expires_at>clock_timestamp()
    ) items order by expires_at,id limit 25
  ) q;
  select jsonb_build_object('id',d.id,'candidate_code',crm.candidate_code(c.candidate_number))
    into followup from crm.dialer_commands d
    join crm.candidates c on c.id=d.candidate_id
    join crm.call_claims a on a.id=d.claim_id and a.actor_uid=$1 and a.expires_at>clock_timestamp()
    where d.recruiter=$1 and d.sim_dialed_at is not null
      and not exists(select 1 from crm.call_interactions i where i.id=d.claim_id)
    order by d.sim_dialed_at desc,d.id limit 1;
  return (case when result='null'::jsonb then '{}'::jsonb else result end) ||
    jsonb_build_object('pending',pending,'outcome_request',followup,'checked_at',clock_timestamp());
end;
$$;
revoke all on function crm.android_companion(text,text,jsonb) from public,anon,authenticated,service_role;
