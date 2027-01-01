-- Refer a friend: each candidate can get a link to a short public form. A friend who fills it in becomes a new lead,
-- assigned to the recruiter who works with the candidate now, and the CRM shows who referred them.
-- The form never tells its visitor whether a number is already in the CRM. Do Not Call numbers and existing leads are
-- left as they are. Limits: 10 forms a day for each link and 200 a day in all.
create table crm.referral_links(
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9a-f]{16}$'),
  active boolean not null default true,
  created_by text not null references crm.members(uid),
  created_at timestamptz not null default clock_timestamp()
);
create table crm.referrals(
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references crm.candidates(id) on delete cascade,
  -- The new lead. Empty when nothing was added, so no details of that person are kept here.
  friend_id uuid unique references crm.candidates(id) on delete cascade,
  outcome text not null check (outcome in ('created','exists','do_not_call')),
  created_at timestamptz not null default clock_timestamp(),
  check ((outcome='created') = (friend_id is not null))
);
create index referrals_referrer on crm.referrals(referrer_id,created_at desc);
create index referrals_recent on crm.referrals(created_at desc);
alter table crm.referral_links enable row level security;
alter table crm.referrals enable row level security;
revoke all on crm.referral_links,crm.referrals from public,anon,authenticated,service_role;

-- Where a referred friend has got to.
create function crm.referral_stage(target uuid) returns text
language sql stable set search_path='' as $$
  select case when exists(select 1 from crm.placements() p where p.candidate_id=target) then 'Joined'
    when not crm.active_lead(target) then 'Rejected'
    when exists(select 1 from crm.recruitment_interviews i join crm.interview_outcomes o on o.interview_id=i.id where i.candidate_id=target and o.outcome='Selected') then 'Selected'
    when exists(select 1 from crm.recruitment_interviews i where i.candidate_id=target) then 'Interview'
    else (select c.contact_status from crm.candidates c where c.id=target) end;
$$;

create function crm.referral_ops(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  c crm.candidates;
  action text := input->>'action';
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  if operation='phase2_referrals' then
    -- A row shows when the caller may see the referring candidate or the friend; the other one is then only a lead number.
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
      select r.id,r.created_at,r.outcome,crm.candidate_code(f.candidate_number) as friend_code,crm.candidate_code(g.candidate_number) as referrer_code,
        case when crm.visible(caller,f) then f.name end as friend_name,case when crm.visible(caller,f) then f.id end as friend_id,
        case when crm.visible(caller,g) then g.name end as referrer_name,case when crm.visible(caller,g) then g.id end as referrer_id,
        m.label as recruiter,case when f.id is not null then crm.referral_stage(f.id) end as stage
      from crm.referrals r join crm.candidates g on g.id=r.referrer_id left join crm.candidates f on f.id=r.friend_id
        left join crm.assignments a on a.candidate_id=f.id and a.ended_at is null left join crm.members m on m.uid=a.recruiter
      where crm.visible(caller,g) or crm.visible(caller,f) order by r.created_at desc limit 300) x),'[]'::jsonb);
  end if;

  begin target := (input->>'id')::uuid; exception when invalid_text_representation then raise invalid_parameter_value; end;
  select * into c from crm.candidates x where x.id=target;
  if not found or not coalesce(crm.visible(caller,c),false) then raise insufficient_privilege; end if;
  if action is not null then
    if action not in ('start','stop') then raise invalid_parameter_value; end if;
    if action='start' then
      if not crm.active_lead(target) or c.restriction='Do Not Call' or c.contact_status in ('Do Not Call','Wrong Number') then
        raise insufficient_privilege; end if;
      insert into crm.referral_links(candidate_id,code,created_by) values(target,
        -- 64 random bits: the fixed parts of a version 4 UUID are left out.
        left(replace(gen_random_uuid()::text,'-',''),8)||right(replace(gen_random_uuid()::text,'-',''),8),caller.uid)
        on conflict (candidate_id) do update set active=true;
    else
      update crm.referral_links l set active=false where l.candidate_id=target;
    end if;
    insert into crm.audit(actor,action,subject) values(caller.uid,'referral link: '||action,target);
  end if;
  return jsonb_build_object(
    'code',(select l.code from crm.referral_links l where l.candidate_id=target and l.active),
    'friends',(select count(*) from crm.referrals r where r.referrer_id=target and r.outcome='created'),
    'joined',(select count(*) from crm.referrals r where r.referrer_id=target and r.outcome='created' and crm.referral_stage(r.friend_id)='Joined'),
    'referred_by',(select jsonb_build_object('code',crm.candidate_code(g.candidate_number),'name',case when crm.visible(caller,g) then g.name end,
        'id',case when crm.visible(caller,g) then g.id end)
      from crm.referrals r join crm.candidates g on g.id=r.referrer_id where r.friend_id=target));
end;
$$;

-- The public form. The server calls this; it answers only whether the form is open and whether it was accepted.
create function public.careersync_referral(action text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  link crm.referral_links;
  details jsonb;
  key record;
  staff crm.members;
  helper crm.members;
  result jsonb;
  target uuid;
  done text;
  source_key text := gen_random_uuid()::text;
begin
  select l.* into link from crm.referral_links l where l.code=input->>'code' and l.active and crm.active_lead(l.candidate_id);
  if not found or not coalesce(crm.calling_enabled(),false) then return '{"state":"closed"}'; end if;
  if action='check' then return '{"state":"open"}'; end if;
  if action<>'submit' then raise invalid_parameter_value; end if;

  details := jsonb_strip_nulls(jsonb_build_object('name',btrim(coalesce(input->>'name','')),'phone',input->>'phone','city',input->>'city',
    'preferred_role',input->>'preferred_role','experience',input->>'experience'));
  if not crm.valid_candidate(details) or crm.phone(details->>'phone') is null then return '{"state":"invalid"}'; end if;
  -- One form at a time, so the limits hold.
  perform pg_advisory_xact_lock(hashtextextended('referral form',1));
  if (select count(*) from crm.referrals r where r.referrer_id=link.candidate_id and r.created_at>now()-interval '24 hours')>=10
    or (select count(*) from crm.referrals r where r.created_at>now()-interval '24 hours')>=200 then return '{"state":"busy"}'; end if;

  for key in select * from crm.keys(details) order by kind,value loop
    perform pg_advisory_xact_lock(hashtextextended(key.kind||':'||key.value,1));
  end loop;
  if exists(select 1 from crm.opt_out o join crm.keys(details) k using(kind,value)) then done := 'do_not_call';
  elsif exists(select 1 from crm.contact_keys o join crm.keys(details) k using(kind,value)) then done := 'exists';
  else
    done := 'created';
    -- The recruiter who works with the referring candidate now.
    select m.* into staff from crm.assignments a join crm.members m on m.uid=a.recruiter and m.active and m.role='recruiter'
      where a.candidate_id=link.candidate_id and a.ended_at is null;
    if found then
      begin helper := crm.pilot_member(staff.uid); exception when insufficient_privilege then helper := null; end;
    end if;
    if helper.uid is not null then
      result := crm.recruiter_add_lead(helper,details);
      if result->>'outcome'<>'created' then raise invalid_parameter_value; end if;
      target := (result->>'candidate_id')::uuid;
      update crm.assignments a set reason='Referred by a friend' where a.candidate_id=target and a.ended_at is null;
    else
      -- Nobody has the referring candidate: the friend waits unassigned, like any other new lead.
      select m.* into staff from crm.members m where m.role='management' and m.active order by (m.uid=link.created_by) desc,m.uid limit 1;
      if not found or crm.ingest(staff,details,'manual',source_key)<>'created' then raise invalid_parameter_value; end if;
      select s.candidate_id into strict target from crm.sources s where s.kind='manual' and s.source_id=source_key;
    end if;
    -- Listed first, so Lead sources counts the lead as a referral.
    insert into crm.sources(kind,source_id,candidate_id,created_at) values('referral',source_key,target,now()-interval '1 second');
    insert into crm.audit(actor,action,subject) values('system:referral','lead added from a referral form',target);
  end if;
  insert into crm.referrals(referrer_id,friend_id,outcome) values(link.candidate_id,target,done);
  return '{"state":"ok"}';
end;
$$;

revoke all on function crm.referral_stage(uuid),crm.referral_ops(crm.members,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.careersync_referral(text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_referral(text,jsonb) to service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_referrals;
alter function public.careersync_crm_before_referrals(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_referrals(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase2_referral','phase2_referrals') then
    return crm.referral_ops(crm.pilot_member(actor_uid),operation,coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_referrals(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
