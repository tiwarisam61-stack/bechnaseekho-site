create table crm.lead_rejections (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  rejected_by text not null references crm.members(uid),
  rejected_at timestamptz not null default clock_timestamp(),
  reason text not null check (reason in (
    'Not interested','Not looking for a job','Future prospect','Wrong number',
    'Not eligible for any job','Student','Do not call','DND number','Other'
  )),
  note text check (length(note) <= 2000)
);
create index lead_rejections_date on crm.lead_rejections(rejected_at desc,candidate_id desc);
alter table crm.lead_rejections enable row level security;
revoke all on crm.lead_rejections from public,anon,authenticated,service_role;

alter function crm.active_lead(uuid) rename to active_lead_before_rejection;
create function crm.active_lead(target uuid) returns boolean
language sql stable set search_path='' as $$
  select crm.active_lead_before_rejection(target)
    and not exists(select 1 from crm.lead_rejections r where r.candidate_id=target);
$$;
revoke all on function crm.active_lead(uuid) from public,anon,authenticated,service_role;

create function crm.candidate_rejection_api(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  staff crm.members := crm.pilot_member(actor_uid);
  target uuid := nullif(input->>'id','')::uuid;
  lead crm.candidates;
  rejection_reason text := input->>'reason';
  rejection_note text := nullif(trim(input->>'note'),'');
  saved_name text := trim(input->>'name');
  next_disposition text;
  since date := nullif(input->>'from','')::date;
  until date := nullif(input->>'to','')::date;
begin
  if not crm.calling_enabled() then raise insufficient_privilege; end if;
  if operation in ('rejected_leads','rejected_lead_history') then
    if staff.role<>'management' then raise insufficient_privilege; end if;
    if operation='rejected_leads' then
      if until<since then raise invalid_parameter_value; end if;
      return (select coalesce(jsonb_agg(to_jsonb(item) order by item.rejected_at desc,item.id desc),'[]') from (
        select c.id,c.name,crm.candidate_code(c.candidate_number) as candidate_code,c.contact_status,c.restriction,
          r.reason,r.note,r.rejected_at,m.label as rejected_by
        from crm.lead_rejections r join crm.candidates c on c.id=r.candidate_id join crm.members m on m.uid=r.rejected_by
        where (since is null or r.rejected_at >= since::timestamp at time zone 'Asia/Kolkata')
          and (until is null or r.rejected_at < (until+1)::timestamp at time zone 'Asia/Kolkata')
          and (input->>'before' is null or (r.rejected_at,r.candidate_id)<
            ((input->>'before')::timestamptz,(input->>'before_id')::uuid))
        order by r.rejected_at desc,c.id desc limit 25
      ) item);
    end if;
    if not exists(select 1 from crm.lead_rejections r where r.candidate_id=target) then raise insufficient_privilege; end if;
    return jsonb_build_object(
      'comments',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'author',c.author_name,'body',c.body,
        'created_at',c.created_at) order by c.created_at desc,c.id desc),'[]') from crm.candidate_comments c where c.candidate_id=target),
      'dispositions',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'author',m.label,'outcome',i.outcome,
        'notes',i.notes,'created_at',i.created_at) order by i.created_at desc,i.id desc),'[]') from crm.call_interactions i
        join crm.members m on m.uid=i.recruiter_uid where i.candidate_id=target));
  end if;
  select * into lead from crm.candidates c where c.id=target for update;
  if not found then raise insufficient_privilege; end if;
  if operation='candidate_reject' and exists(select 1 from crm.lead_rejections r
    where r.candidate_id=target and r.rejected_by=staff.uid) then return '{"state":"rejected"}'; end if;
  if not crm.active_lead(target) or not crm.visible(staff,lead) then raise insufficient_privilege; end if;
  if operation='candidate_rename' then
    if coalesce(length(saved_name),0) not between 1 and 160 then raise invalid_parameter_value; end if;
    if saved_name is distinct from lead.name then
      update crm.candidates set name=saved_name,updated_at=clock_timestamp() where id=target;
      insert into crm.audit(actor,action,subject) values(staff.uid,'candidate name updated',target);
    end if;
    return jsonb_build_object('name',saved_name);
  end if;
  if operation<>'candidate_reject' then raise invalid_parameter_value; end if;
  if rejection_reason is null or rejection_reason not in ('Not interested','Not looking for a job','Future prospect','Wrong number',
    'Not eligible for any job','Student','Do not call','DND number','Other') or length(rejection_note)>2000
    then raise invalid_parameter_value; end if;
  if exists(select 1 from crm.dialer_commands d left join crm.dialer_call_telemetry t on t.command_id=d.id
    where d.candidate_id=target and d.sim_disconnected_at is null
      and (t.state in ('active','held','dialing') and t.observed_at>clock_timestamp()-interval '25 seconds'
        or d.state='redeemed' and d.expires_at>clock_timestamp()))
    or exists(select 1 from crm.call_claims q where q.candidate_id=target
      and q.actor_uid<>staff.uid and q.expires_at>clock_timestamp())
    then return '{"state":"busy"}'; end if;
  next_disposition := case rejection_reason
    when 'Not interested' then 'Not Interested' when 'Not looking for a job' then 'Not Looking for Job'
    when 'Wrong number' then 'Wrong Number' when 'Do not call' then 'Do Not Call' when 'DND number' then 'Do Not Call'
    else lead.contact_status end;
  if lead.restriction='Do Not Call' or rejection_reason in ('Do not call','DND number') then
    next_disposition := 'Do Not Call';
    insert into crm.opt_out(kind,value) select k.kind,k.value from crm.contact_keys k where k.candidate_id=target on conflict do nothing;
  end if;
  update crm.call_claims set expires_at=now() where candidate_id=target and expires_at>now();
  update crm.dialer_commands set expires_at=least(expires_at,clock_timestamp()) where candidate_id=target and state='queued';
  update crm.dialer_message_requests set expires_at=least(expires_at,clock_timestamp()) where candidate_id=target and opened_at is null;
  update crm.assignments set ended_at=clock_timestamp(),ended_reason='Lead rejected' where candidate_id=target and ended_at is null;
  insert into crm.lead_rejections(candidate_id,rejected_by,reason,note) values(target,staff.uid,rejection_reason,rejection_note);
  update crm.candidates set ownership='Released',contact_status=next_disposition,
    restriction=case when next_disposition='Do Not Call' then 'Do Not Call' else restriction end,updated_at=clock_timestamp()
    where id=target;
  insert into crm.audit(actor,action,subject) values(staff.uid,'lead rejected: '||rejection_reason,target);
  return '{"state":"rejected"}';
end;
$$;
revoke all on function crm.candidate_rejection_api(text,text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_rejection;
alter function public.careersync_crm_before_rejection(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_rejection(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('candidate_rename','candidate_reject','rejected_leads','rejected_lead_history') then
    return crm.candidate_rejection_api(actor_uid,operation,input);
  end if;
  return crm.careersync_crm_before_rejection(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
