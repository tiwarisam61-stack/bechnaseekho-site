-- After a recruiter creates a candidate's website profile, the candidate gets a link to confirm it themselves and to
-- choose whether job offers may be sent by email and by WhatsApp. Every answer is kept, with the words that were shown.
-- Opening the link records nothing: only a button on the page does. The same link changes the choices later.
create table crm.profile_links(
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9a-f]{32}$'),
  created_at timestamptz not null default clock_timestamp()
);
create table crm.profile_answers(
  id bigint generated always as identity primary key,
  candidate_id uuid not null references crm.candidates(id) on delete cascade,
  answer text not null check (answer in ('confirmed','denied')),
  email text not null,
  email_offers boolean not null,
  whatsapp_offers boolean not null,
  wording text not null check (length(wording) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  check (answer='confirmed' or not (email_offers or whatsapp_offers))
);
create index profile_answers_latest on crm.profile_answers(candidate_id,id desc);
alter table crm.profile_links enable row level security;
alter table crm.profile_answers enable row level security;
revoke all on crm.profile_links,crm.profile_answers from public,anon,authenticated,service_role;

create function crm.profile_link_create() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into crm.profile_links(candidate_id,code) values(new.candidate_id,replace(gen_random_uuid()::text,'-','')) on conflict do nothing;
  return null;
end;
$$;
create trigger profile_link_create after insert or update of state on crm.website_profiles
  for each row when (new.state='created') execute function crm.profile_link_create();
insert into crm.profile_links(candidate_id,code)
  select w.candidate_id,replace(gen_random_uuid()::text,'-','') from crm.website_profiles w where w.state='created';

-- A candidate who confirmed without WhatsApp offers, or did not ask for the profile, gets no job-opening template.
-- Messages about their own interview or joining are not offers and still work.
alter function crm.whatsapp_choices(uuid) rename to whatsapp_every_choice;
create function crm.whatsapp_choices(target uuid) returns table(key text,language text,meta_name text,label text,subject_id uuid,params text[],body text,place integer,at timestamptz)
language sql stable set search_path='' as $$
  select c.* from crm.whatsapp_every_choice(target) c where c.key<>'job_opening'
    or coalesce((select a.whatsapp_offers from crm.profile_answers a where a.candidate_id=target order by a.id desc limit 1),true);
$$;

alter function crm.website_profile_view(crm.members,jsonb) rename to website_profile_view_before_answers;
create function crm.website_profile_view(caller crm.members, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  -- Checks that the caller may see this candidate.
  shown jsonb := crm.website_profile_view_before_answers(caller,input);
  target uuid := (input->>'id')::uuid;
begin
  if shown->>'state'<>'created' then return shown; end if;
  return shown||jsonb_build_object(
    'confirm_code',(select l.code from crm.profile_links l where l.candidate_id=target),
    'answer',(select jsonb_build_object('answer',a.answer,'email_offers',a.email_offers,'whatsapp_offers',a.whatsapp_offers,'at',a.created_at)
      from crm.profile_answers a where a.candidate_id=target order by a.id desc limit 1));
end;
$$;

-- The public page. The server calls this. The page shows a first name and a partly hidden email, nothing else.
create function public.careersync_profile_answer(action text, input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  link crm.profile_links;
  c crm.candidates;
  address text;
  last crm.profile_answers;
  confirmed boolean := input->>'answer'='confirmed';
  by_email boolean := confirmed and input->'email_offers'='true'::jsonb;
  by_whatsapp boolean := confirmed and input->'whatsapp_offers'='true'::jsonb;
begin
  select l.* into link from crm.profile_links l where l.code=input->>'code' for update;
  if not found then return '{"state":"closed"}'; end if;
  select w.email into address from crm.website_profiles w where w.candidate_id=link.candidate_id and w.state='created';
  if not found then return '{"state":"closed"}'; end if;
  select * into c from crm.candidates x where x.id=link.candidate_id;
  if action='answer' then
    if input->>'answer' is null or input->>'answer' not in ('confirmed','denied') or nullif(btrim(input->>'wording'),'') is null then
      return '{"state":"invalid"}'; end if;
    if (select count(*) from crm.profile_answers a where a.candidate_id=c.id and a.created_at>now()-interval '24 hours')>=20 then
      return '{"state":"busy"}'; end if;
    insert into crm.profile_answers(candidate_id,answer,email,email_offers,whatsapp_offers,wording)
      values(c.id,input->>'answer',address,coalesce(by_email,false),coalesce(by_whatsapp,false),left(input->>'wording',1000));
    -- A STOP sent from the candidate's own WhatsApp is never undone from a web page; they can send START.
    if by_whatsapp then
      insert into crm.whatsapp_consents as k(candidate_id,state) values(c.id,'agreed')
        on conflict (candidate_id) do update set recorded_by=null,recorded_at=clock_timestamp() where k.state='agreed';
    end if;
    insert into crm.audit(actor,action,subject) values('system:profile-link','website profile: '||(input->>'answer')||' from the candidate link',c.id);
  elsif action<>'check' then
    raise invalid_parameter_value;
  end if;
  select * into last from crm.profile_answers a where a.candidate_id=c.id order by a.id desc limit 1;
  return jsonb_build_object('state','open','name',left(split_part(btrim(c.name),' ',1),40),
    'email',left(address,2)||'•••'||substring(address from '@.*$'),
    'answer',last.answer,'email_offers',coalesce(last.email_offers,false),'whatsapp_offers',coalesce(last.whatsapp_offers,false),
    'whatsapp_stopped',exists(select 1 from crm.whatsapp_consents k where k.candidate_id=c.id and k.state='stopped'));
end;
$$;

revoke all on function crm.profile_link_create(),crm.whatsapp_choices(uuid),crm.whatsapp_every_choice(uuid),
  crm.website_profile_view(crm.members,jsonb),crm.website_profile_view_before_answers(crm.members,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.careersync_profile_answer(text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_profile_answer(text,jsonb) to service_role;

notify pgrst, 'reload schema';
