-- Extends the existing portal account. No second candidate identity table.
create table crm.portal_profile_details (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  fields jsonb not null default '{}'::jsonb,
  revision integer not null default 1 check (revision>0),
  updated_at timestamptz not null default clock_timestamp()
);
create table crm.portal_profile_changes (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles(id),
  actor_uid text not null,
  candidate_id uuid references crm.candidates(id) on delete set null,
  revision integer not null,
  field text not null,
  previous_value text,
  next_value text,
  changed_at timestamptz not null default clock_timestamp(),
  assisted boolean not null,
  unique(profile_id,revision,field)
);
alter table crm.portal_profile_details enable row level security;
alter table crm.portal_profile_changes enable row level security;
revoke all on crm.portal_profile_details,crm.portal_profile_changes from public,anon,authenticated,service_role;

create function crm.portal_profile_write(
  profile_key uuid, actor text, lead_key uuid, expected integer, patch jsonb
) returns jsonb language plpgsql set search_path='' as $$
declare
  current_row crm.portal_profile_details;
  merged jsonb;
  prior jsonb;
  revision_now integer;
  item record;
  base_name text;
  timestamp_now timestamptz := clock_timestamp();
begin
  if expected is null or expected<0 or jsonb_typeof(patch) is distinct from 'object' then raise invalid_parameter_value; end if;
  select p.full_name into base_name from public.profiles p where p.id=profile_key for update;
  if not found then raise insufficient_privilege; end if;
  select * into current_row from crm.portal_profile_details p where p.profile_id=profile_key;
  revision_now := coalesce(current_row.revision,0);
  if revision_now<>expected then return jsonb_build_object('state','stale'); end if;
  prior := jsonb_strip_nulls(jsonb_build_object('fullName',base_name)) || coalesce(current_row.fields,'{}'::jsonb);
  for item in select key,value from jsonb_each(patch) loop
    if item.key not in ('fullName','headline','city','qualification','experience','currentlyWorking','currentCompany',
      'workingSince','previousCompany','noticePeriod','preferredCities','languages','skills',
      'currentSalary','expectedSalary','preferredRole','workMode','summary')
      or jsonb_typeof(item.value)<>'string' or length(item.value #>> '{}')>3000
      then raise invalid_parameter_value; end if;
  end loop;
  merged := prior||patch;
  if merged is distinct from prior then
    revision_now := revision_now+1;
    insert into crm.portal_profile_details(profile_id,fields,revision,updated_at)
      values(profile_key,merged,revision_now,timestamp_now)
      on conflict(profile_id) do update set fields=excluded.fields,revision=excluded.revision,updated_at=excluded.updated_at;
    insert into crm.portal_profile_changes(profile_id,actor_uid,candidate_id,revision,field,previous_value,next_value,assisted)
      select profile_key,actor,lead_key,revision_now,p.key,prior->>p.key,p.value,lead_key is not null
      from jsonb_each_text(patch) p where (prior->>p.key) is distinct from p.value;
  end if;
  return jsonb_build_object('fields',merged,'revision',revision_now,'updated_at',coalesce(
    (select d.updated_at from crm.portal_profile_details d where d.profile_id=profile_key),timestamp_now));
end;
$$;
revoke all on function crm.portal_profile_write(uuid,text,uuid,integer,jsonb) from public,anon,authenticated,service_role;

create function crm.portal_linked_account(lead_key uuid) returns table(account_id uuid, firebase_uid text)
language sql stable set search_path='' as $$
  select u.id,u.raw_app_meta_data->>'careersync_firebase_uid' from auth.users u
  join public.profiles p on p.id=u.id
  cross join lateral public.careersync_actor(u.raw_app_meta_data->>'careersync_firebase_uid') a
  where a.profile_id=u.id and a.actor_role='candidate'
  and exists(select 1 from crm.sources s where s.candidate_id=lead_key
    and ((s.kind='firebase' and s.source_id=u.raw_app_meta_data->>'careersync_firebase_uid')
      or (s.kind='supabase-account' and s.source_id=u.id::text)));
$$;
revoke all on function crm.portal_linked_account(uuid) from public,anon,authenticated,service_role;

create function crm.portal_profile_staff(actor_uid text, operation text, input jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  lead_key uuid := (input->>'id')::uuid;
  lead crm.candidates;
  linked uuid[];
  matched uuid[];
  source_count integer;
  account auth.users;
  base_profile public.profiles;
  details crm.portal_profile_details;
  verdict text;
  resume_uploaded boolean;
  applications integer;
  registered_via text;
  has_email boolean;
  has_phone boolean;
begin
  if caller.role is null or caller.role not in ('management','leader','recruiter') then raise insufficient_privilege; end if;
  if operation='phase4_portal_edit' then
    perform 1 from crm.candidates c where c.id=lead_key for update;
  end if;
  select * into lead from crm.candidates c where c.id=lead_key and crm.visible(caller,c);
  if not found then raise insufficient_privilege; end if;
  select array_agg(account_id) into linked from crm.portal_linked_account(lead_key);
  select count(distinct source_id) into source_count from crm.sources s
    where s.candidate_id=lead_key and s.kind='firebase';
  select array_agg(distinct u.id) into matched from crm.contact_keys k
    join auth.users u on (k.kind='email' and k.value=crm.email(u.email))
      or (k.kind='phone' and (k.value=crm.phone(u.phone) or exists(
        select 1 from public.profiles p where p.id=u.id and k.value=crm.phone(p.phone))))
    where k.candidate_id=lead_key and u.deleted_at is null;
  select exists(select 1 from crm.contact_keys k where k.candidate_id=lead_key and k.kind='email'),
    exists(select 1 from crm.contact_keys k where k.candidate_id=lead_key and k.kind='phone')
    into has_email,has_phone;
  if source_count>1 or coalesce(cardinality(linked),0)>1 or coalesce(cardinality(matched),0)>1
    or (linked is not null and matched is not null and not matched <@ linked)
    or exists(select 1 from crm.conflicts c where c.resolution is null and lead_key=any(c.candidate_ids))
    then verdict := 'Identity Conflict';
  elsif coalesce(cardinality(linked),0)=1 then
    select * into account from auth.users u where u.id=linked[1] and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now());
    if not found then return jsonb_build_object('status','Verification Pending'); end if;
    select * into base_profile from public.profiles p where p.id=account.id;
    select * into details from crm.portal_profile_details d where d.profile_id=account.id;
    verdict := 'Registered';
  elsif matched is not null or source_count>0
    or exists(select 1 from crm.sources s where s.candidate_id=lead_key and s.kind='supabase-account')
    then verdict := 'Verification Pending';
  elsif not has_email and not has_phone then verdict := 'Not Registered';
  else
    -- Firebase accounts can exist before a Supabase account or CRM source is created.
    verdict := 'Lookup Unavailable';
  end if;

  if operation='phase4_portal_edit' then
    if verdict<>'Registered' or caller.role<>'recruiter'
      or input->'consent' is distinct from 'true'::jsonb
      or not exists(select 1 from crm.assignments a where a.candidate_id=lead_key and a.recruiter=caller.uid and a.ended_at is null)
      then raise insufficient_privilege; end if;
    return crm.portal_profile_write(account.id,caller.uid,lead_key,(input->>'revision')::integer,input->'fields');
  end if;
  if verdict<>'Registered' then
    return jsonb_build_object('status',verdict,'has_email',has_email,'candidate_code',crm.candidate_code(lead.candidate_number));
  end if;
  select exists(select 1 from crm.resume_references r where r.candidate_id=lead_key)
    into resume_uploaded;
  select count(*) into applications from public.applications a where a.user_id=account.id;
  select s.kind into registered_via from crm.sources s where s.candidate_id=lead_key and s.kind='registration' limit 1;
  return jsonb_build_object('status',verdict,'candidate_code',crm.candidate_code(lead.candidate_number),
    'registered_at',account.created_at,'registration_source',coalesce(registered_via,'Existing account binding'),
    'verification_status','Account binding confirmed; current Firebase contact verification unavailable',
    'updated_at',coalesce(details.updated_at,base_profile.updated_at),'revision',coalesce(details.revision,0),
    'can_edit',caller.role='recruiter','has_resume',resume_uploaded,'applications',applications,
    'fields', jsonb_strip_nulls(jsonb_build_object('fullName',base_profile.full_name,'phone',base_profile.phone,
      'email',case when account.email not like '%@careersync.invalid' then account.email end))
      || coalesce(details.fields,'{}'::jsonb));
end;
$$;
revoke all on function crm.portal_profile_staff(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_portal_self(actor_uid text, operation text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  account uuid;
  details crm.portal_profile_details;
begin
  select a.profile_id into account from public.careersync_actor(actor_uid) a where a.actor_role='candidate';
  if account is null or exists(select 1 from crm.members m where m.uid=actor_uid) then raise insufficient_privilege; end if;
  if operation='save' then
    return crm.portal_profile_write(account,actor_uid,null,(input->>'revision')::integer,input->'fields');
  end if;
  if operation<>'read' then raise invalid_parameter_value; end if;
  select * into details from crm.portal_profile_details d where d.profile_id=account;
  return jsonb_build_object('fields',coalesce(details.fields,'{}'::jsonb),'revision',coalesce(details.revision,0),'updated_at',details.updated_at);
end;
$$;
revoke all on function public.careersync_portal_self(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.careersync_portal_self(text,text,jsonb) to service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_portal_profile;
alter function public.careersync_crm_before_portal_profile(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_portal_profile(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation in ('phase4_portal_lookup','phase4_portal_edit') then
    perform crm.careersync_crm_before_portal_profile(actor_uid,'detail',jsonb_build_object('id',input->>'id'));
    return crm.portal_profile_staff(actor_uid,operation,input);
  end if;
  return crm.careersync_crm_before_portal_profile(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
