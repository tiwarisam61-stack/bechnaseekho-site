-- A recruiter creates the candidate's CareerSync and BechNaSeekho profile from the CRM, with the
-- candidate's permission. The website creates the account; the CRM keeps who asked, when and the result.
-- No password is ever created, shown or stored here: the website emails the candidate a link to set one.

create table crm.website_profiles (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  state text not null default 'creating' check (state in ('creating','created','email_exists','phone_exists','failed')),
  email text not null,
  password_email boolean,
  requested_by text not null references crm.members(uid),
  requested_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
create index on crm.website_profiles(requested_by,requested_at);
alter table crm.website_profiles enable row level security;
revoke all on crm.website_profiles from public,anon,authenticated,service_role;

create function crm.website_phone(target uuid) returns text
language sql stable set search_path='' as $$
  select coalesce(crm.call_number(target),(select min(k.value) from crm.contact_keys k where k.candidate_id=target and k.kind='phone'));
$$;

-- Why this person cannot create a profile for the lead, or null when they can.
create function crm.website_profile_block(caller crm.members, target uuid) returns text
language sql stable set search_path='' as $$
  select case
    when c.restriction='Do Not Call' or c.contact_status='Do Not Call'
      or exists(select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id) then 'do_not_call'
    when not crm.active_lead(c.id) then 'inactive'
    when caller.role='recruiter' and not exists(select 1 from crm.assignments a
      where a.candidate_id=c.id and a.recruiter=caller.uid and a.ended_at is null) then 'not_assigned'
    when crm.website_phone(c.id) is null then 'no_phone'
  end from crm.candidates c where c.id=target;
$$;

create function crm.website_profile_view(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  c crm.candidates;
  saved crm.website_profiles;
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  select * into c from crm.candidates x where x.id=(input->>'id')::uuid;
  if not found or not coalesce(crm.visible(caller,c),false) then raise insufficient_privilege; end if;
  select * into saved from crm.website_profiles w where w.candidate_id=c.id;
  return jsonb_build_object(
    'state',coalesce(saved.state,'none'),'email',saved.email,'password_email',saved.password_email,
    'by',(select m.label from crm.members m where m.uid=saved.requested_by),'at',coalesce(saved.finished_at,saved.requested_at),
    'blocked',crm.website_profile_block(caller,c.id),
    'start',jsonb_build_object('fullName',c.name,'phone',crm.website_phone(c.id),
      'email',(select min(k.value) from crm.contact_keys k where k.candidate_id=c.id and k.kind='email'),
      'city',c.fields->>'city','experience',c.fields->>'experience','currentCompany',c.fields->>'current_company',
      'preferredRole',c.fields->>'preferred_role','preferredCities',c.fields->>'preferred_location',
      'expectedSalary',c.fields->>'expected_salary','skills',c.fields->>'skills'));
end;
$$;

-- For the CRM's server only. start: ready (with the saved phone) | invalid | blocked | exists | busy | email_in_use | limit
create function public.careersync_website_profile(action text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  c crm.candidates;
  address text := crm.email(input->>'email');
  target uuid := (input->>'id')::uuid;
  reason text;
  outcome text := input->>'state';
begin
  if action='finish' then
    if outcome is null or outcome not in ('created','email_exists','phone_exists','failed') then raise invalid_parameter_value; end if;
    update crm.website_profiles w set state=outcome,password_email=(input->>'password_email')::boolean,finished_at=clock_timestamp()
      where w.candidate_id=target and w.state='creating';
    if found then
      insert into crm.audit(actor,action,subject) select w.requested_by,'website profile: '||outcome,target
        from crm.website_profiles w where w.candidate_id=target;
    end if;
    return jsonb_build_object('state',outcome);
  elsif action<>'start' then
    raise invalid_parameter_value;
  end if;

  caller := crm.pilot_member(input->>'actor_uid');
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  select * into c from crm.candidates x where x.id=target for update;
  if not found or not coalesce(crm.visible(caller,c),false) then raise insufficient_privilege; end if;
  if address is null or input->'consent' is distinct from 'true'::jsonb then return jsonb_build_object('state','invalid'); end if;
  reason := crm.website_profile_block(caller,target);
  if reason is not null then return jsonb_build_object('state','blocked','reason',reason); end if;
  if exists(select 1 from crm.website_profiles w where w.candidate_id=target and w.state='created') then
    return jsonb_build_object('state','exists'); end if;
  if exists(select 1 from crm.website_profiles w where w.candidate_id=target and w.state='creating'
    and w.requested_at>clock_timestamp()-interval '1 minute') then return jsonb_build_object('state','busy'); end if;
  -- An email that belongs to another lead is almost always a typing mistake.
  if exists(select 1 from crm.contact_keys k where k.kind='email' and k.value=address and k.candidate_id<>target)
    or exists(select 1 from crm.website_profiles w where w.email=address and w.state='created' and w.candidate_id<>target) then
    return jsonb_build_object('state','email_in_use'); end if;
  perform pg_advisory_xact_lock(hashtextextended('website-profile:'||caller.uid,1));
  if (select count(*) from crm.website_profiles w where w.requested_by=caller.uid
    and w.requested_at>clock_timestamp()-interval '24 hours')>=60 then return jsonb_build_object('state','limit'); end if;

  insert into crm.website_profiles as w(candidate_id,email,requested_by) values(target,address,caller.uid)
    on conflict(candidate_id) do update set state='creating',email=excluded.email,password_email=null,
      requested_by=excluded.requested_by,requested_at=clock_timestamp(),finished_at=null;
  insert into crm.audit(actor,action,subject) values(caller.uid,'website profile: requested with candidate permission',target);
  return jsonb_build_object('state','ready','phone',crm.website_phone(target),'email',address);
end;
$$;
revoke all on function crm.website_phone(uuid),crm.website_profile_block(crm.members,uuid),crm.website_profile_view(crm.members,jsonb)
  from public,anon,authenticated,service_role;
revoke all on function public.careersync_website_profile(text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_website_profile(text,jsonb) to service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_website_profiles;
alter function public.careersync_crm_before_website_profiles(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_website_profiles(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_website_profile' then
    return crm.website_profile_view(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_website_profiles(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
