-- Intake is enabled only by an explicit isolated-environment configuration.
create table crm.intake_config (
  singleton boolean primary key check (singleton),
  enabled boolean not null default false,
  team text not null
);
insert into crm.intake_config values (true,false,'Intake');
insert into crm.members(uid,role,team,label,active)
  values ('system:careersync-intake','marketing','Intake','CareerSync intake',false);

create table crm.intake_receipts (
  kind text not null,
  source_id text not null,
  state text not null check (state in ('linked','review','unidentified')),
  candidate_id uuid references crm.candidates,
  created_at timestamptz not null default now(),
  primary key(kind,source_id)
);
create table crm.resume_references (
  object_path text primary key,
  candidate_id uuid not null references crm.candidates,
  created_at timestamptz not null default now()
);
create index on crm.resume_references(candidate_id,created_at desc);

alter table crm.intake_config enable row level security;
alter table crm.intake_receipts enable row level security;
alter table crm.resume_references enable row level security;
revoke all on crm.intake_config,crm.intake_receipts,crm.resume_references from public,anon,authenticated,service_role;

create function crm.accept_intake(kind text, source_id text, identity_keys jsonb, payload jsonb, object_path text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  config crm.intake_config;
  existing crm.intake_receipts;
  ident record;
  contact record;
  identities uuid[];
  contacts uuid[];
  target uuid;
  review_candidates uuid[];
  has_identity boolean;
begin
  select * into config from crm.intake_config where singleton and enabled;
  if not found then return null; end if;
  if kind not in ('registration','resume','application') or length(source_id) not between 1 and 500 then
    raise invalid_parameter_value;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(kind||':'||source_id,12));
  select * into existing from crm.intake_receipts r where r.kind=accept_intake.kind and r.source_id=accept_intake.source_id;
  if found then return existing.candidate_id; end if;
  -- All paths acquire identity locks before the shared canonical contact locks.
  for ident in select key,value from jsonb_each_text(identity_keys) order by key,value loop
    if ident.key not in ('firebase','supabase-account') or length(ident.value) not between 1 and 128 then
      raise invalid_parameter_value;
    end if;
    perform pg_advisory_xact_lock(hashtextextended(ident.key||':'||ident.value,13));
  end loop;
  for contact in select * from crm.keys(payload) k order by k.kind,k.value loop
    perform pg_advisory_xact_lock(hashtextextended(contact.kind||':'||contact.value,1));
  end loop;
  select array_agg(distinct s.candidate_id) into identities
    from crm.sources s join jsonb_each_text(identity_keys) i on s.kind=i.key and s.source_id=i.value;
  select array_agg(distinct k.candidate_id) into contacts from crm.contact_keys k join crm.keys(payload) x using(kind,value);
  has_identity := identity_keys <> '{}'::jsonb;
  if cardinality(identities)=1 and (contacts is null or contacts <@ identities) then
    target := identities[1];
    if kind in ('registration','resume') and crm.email(payload->>'verified_email')=crm.email(payload->>'email') then
      insert into crm.contact_keys(kind,value,candidate_id) values('email',crm.email(payload->>'email'),target)
        on conflict do nothing;
      if exists(select 1 from crm.opt_out where crm.opt_out.kind='email' and value=crm.email(payload->>'email')) then
        update crm.candidates set restriction='Do Not Call',contact_status='Do Not Call',updated_at=now() where id=target;
      end if;
    end if;
  elsif identities is not null or contacts is not null then
    -- A claimed contact alone cannot establish account ownership.
    select array_agg(distinct id) into review_candidates
      from unnest(coalesce(identities,'{}')||coalesce(contacts,'{}')) id;
    insert into crm.conflicts(team,actor,candidate_ids,submitted)
      values(config.team,'system:careersync-intake',review_candidates,
        payload || jsonb_build_object('source_kind',kind,'source_id',source_id,'identity_keys',identity_keys,'resume_path',object_path));
    insert into crm.intake_receipts values(kind,source_id,'review',null);
    return null;
  elsif not has_identity and not exists(select 1 from crm.keys(payload)) then
    insert into crm.intake_receipts values(kind,source_id,'unidentified',null);
    return null;
  else
    insert into crm.candidates(name,team,submitted_by,fields,contact_status,restriction)
      values(coalesce(nullif(left(trim(payload->>'name'),160),''),'Candidate'),config.team,'system:careersync-intake',
        crm.profile_fields(payload),'Status Unknown',
        case when exists(select 1 from crm.opt_out o join crm.keys(payload) c using(kind,value))
          then 'Do Not Call' else 'Available' end)
      returning id into target;
    insert into crm.contact_keys select k.kind,k.value,target from crm.keys(payload) k;
  end if;
  insert into crm.sources(kind,source_id,candidate_id)
    select key,value,target from jsonb_each_text(identity_keys) on conflict do nothing;
  insert into crm.sources(kind,source_id,candidate_id) values(kind,source_id,target);
  if object_path is not null and length(object_path) between 1 and 500 then
    insert into crm.resume_references(object_path,candidate_id) values(object_path,target) on conflict do nothing;
  end if;
  insert into crm.intake_receipts values(kind,source_id,'linked',target);
  return target;
end;
$$;
revoke all on function crm.accept_intake(text,text,jsonb,jsonb,text) from public,anon,authenticated,service_role;

create function public.careersync_web_intake(event_kind text, event_id text, firebase_uid text, profile jsonb, resume_path text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid;
  keys jsonb := '{}'::jsonb;
begin
  if event_kind not in ('registration','resume') or (event_kind='registration' and firebase_uid is null)
  then raise invalid_parameter_value; end if;
  if firebase_uid is not null then
    keys := jsonb_build_object('firebase',firebase_uid);
    select profile_id into account_id from public.careersync_actor(firebase_uid);
    if account_id is not null then
      keys := keys || jsonb_build_object('supabase-account',account_id::text);
    end if;
  end if;
  return crm.accept_intake(event_kind,event_id,keys,profile,resume_path);
end;
$$;
revoke all on function public.careersync_web_intake(text,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.careersync_web_intake(text,text,text,jsonb,text) to service_role;

create function crm.capture_application() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uid text;
  keys jsonb;
  target uuid;
begin
  if not exists(select 1 from crm.intake_config where singleton and enabled) then return new; end if;
  select u.raw_app_meta_data->>'careersync_firebase_uid' into uid from auth.users u where u.id=new.user_id;
  keys := jsonb_build_object('supabase-account',new.user_id::text);
  if uid is not null then keys := keys || jsonb_build_object('firebase',uid); end if;
  -- Only the application submitter's own hashed storage folder is trusted.
  -- An arbitrary legacy resume path must go through reviewed migration.
  target := crm.accept_intake('application',new.id::text,keys,
    jsonb_build_object('name',new.full_name,'phone',new.phone,'email',new.email),
    null);
  if target is not null then
    insert into crm.application_status(candidate_id,application_id,status)
      values(target,new.id,'Screening Pending') on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function crm.capture_application() from public,anon,authenticated,service_role;
create trigger careersync_crm_capture_application after insert on public.applications
  for each row execute function crm.capture_application();

create function public.careersync_crm_resumes(actor_uid text, target_candidate uuid)
returns table(object_path text, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  caller crm.members;
begin
  select * into caller from crm.members where uid=actor_uid and active;
  if not found or caller.role='marketing' or not exists(
    select 1 from crm.candidates c where c.id=target_candidate and crm.visible(caller,c)
  ) then raise insufficient_privilege; end if;
  return query select r.object_path,r.created_at from crm.resume_references r
    where r.candidate_id=target_candidate order by r.created_at desc limit 50;
end;
$$;
revoke all on function public.careersync_crm_resumes(text,uuid) from public,anon,authenticated;
grant execute on function public.careersync_crm_resumes(text,uuid) to service_role;

create function crm.apply_intake_review() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  event_kind text;
  event_id text;
  path text;
  ident record;
begin
  if new.actor <> 'system:careersync-intake' or new.resolution is distinct from 'source link'
    or old.resolution is not null then return new; end if;
  select candidate_id into strict target from crm.sources where kind='reviewed' and source_id=new.id::text;
  event_kind := new.submitted->>'source_kind';
  event_id := new.submitted->>'source_id';
  path := new.submitted->>'resume_path';
  for ident in select key,value from jsonb_each_text(new.submitted->'identity_keys') order by key,value loop
    perform pg_advisory_xact_lock(hashtextextended(ident.key||':'||ident.value,13));
    if exists(select 1 from crm.sources s where s.kind=ident.key and s.source_id=ident.value and s.candidate_id<>target)
    then raise unique_violation using message='A verified account already belongs to a different candidate.'; end if;
    insert into crm.sources(kind,source_id,candidate_id) values(ident.key,ident.value,target) on conflict do nothing;
  end loop;
  insert into crm.sources(kind,source_id,candidate_id) values(event_kind,event_id,target);
  if event_kind='resume' and path is not null then
    insert into crm.resume_references(object_path,candidate_id) values(path,target) on conflict do nothing;
  elsif event_kind='application' then
    insert into crm.application_status(candidate_id,application_id,status)
      values(target,event_id::uuid,'Screening Pending') on conflict do nothing;
  end if;
  update crm.intake_receipts set state='linked',candidate_id=target where kind=event_kind and source_id=event_id;
  return new;
end;
$$;
revoke all on function crm.apply_intake_review() from public,anon,authenticated,service_role;
create trigger careersync_apply_intake_review after update of resolution on crm.conflicts
  for each row execute function crm.apply_intake_review();
