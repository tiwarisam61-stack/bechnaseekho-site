-- Copy recruiter-uploaded resumes to the BechNaSeekho website.
-- Every new recruiter resume (crm-recruiter/...) is queued here. The CRM server
-- claims queued resumes, sends each one to the website, and records the result.
-- Failed sends are retried with growing gaps; after 8 tries the row is marked failed.
-- Only resumes uploaded after this migration are queued.

create table crm.website_resume_sync (
  object_path text primary key references crm.resume_references(object_path),
  candidate_id uuid not null references crm.candidates,
  recruiter text references crm.members(uid),
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index on crm.website_resume_sync(status,next_attempt_at);
alter table crm.website_resume_sync enable row level security;

create function crm.queue_website_resume() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.object_path like 'crm-recruiter/%' then
    insert into crm.website_resume_sync(object_path,candidate_id,recruiter)
    values (new.object_path, new.candidate_id,
      (select a.recruiter from crm.assignments a where a.candidate_id=new.candidate_id and a.ended_at is null limit 1))
    on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger website_resume_sync after insert on crm.resume_references
  for each row execute function crm.queue_website_resume();

-- Claims up to max_items due resumes (leased for 2 minutes) with the details the website stores.
create function public.careersync_website_resume_claim(max_items integer default 3) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  with picked as (
    select s.object_path from crm.website_resume_sync s
    where s.status='pending' and s.next_attempt_at<=now()
    order by s.created_at
    limit least(greatest(coalesce(max_items,3),1),10)
    for update skip locked
  ), leased as (
    update crm.website_resume_sync s
    set attempts=s.attempts+1, next_attempt_at=now()+interval '2 minutes'
    from picked p where s.object_path=p.object_path
    returning s.object_path, s.candidate_id, s.recruiter
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'object_path', l.object_path,
    'file_id', substring(l.object_path from '([0-9a-f-]{36})[.]pdf$'),
    'candidate_code', crm.candidate_code(c.candidate_number),
    'name', c.name,
    'email', (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='email' order by k.value limit 1),
    'phone', (select k.value from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone' order by k.value limit 1),
    'city', c.fields->>'city',
    'recruiter', (select m.label from crm.members m where m.uid=l.recruiter)
  ) order by l.object_path), '[]'::jsonb)
  into result
  from leased l join crm.candidates c on c.id=l.candidate_id;
  return result;
end;
$$;

-- Records one send: sent, or back to pending with a growing gap (5, 10, 20 … minutes, at most 6 hours).
create function public.careersync_website_resume_result(target_path text, delivered boolean, error_code text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  queued crm.website_resume_sync;
begin
  update crm.website_resume_sync s set
    status = case when delivered then 'sent' when s.attempts>=8 then 'failed' else 'pending' end,
    sent_at = case when delivered then now() else null end,
    last_error = case when delivered then null else left(coalesce(error_code,'unknown'),200) end,
    next_attempt_at = case when delivered then s.next_attempt_at
      else now() + least(interval '6 hours', interval '5 minutes' * power(2, greatest(s.attempts-1,0))) end
  where s.object_path=target_path and s.status='pending'
  returning * into queued;
  if not found then return null; end if;
  if delivered then
    insert into crm.audit(actor,action,subject) values('website sync','copied resume to BechNaSeekho website',queued.candidate_id);
  end if;
  return queued.status;
end;
$$;

revoke all on function crm.queue_website_resume() from public,anon,authenticated;
revoke all on function public.careersync_website_resume_claim(integer) from public,anon,authenticated;
revoke all on function public.careersync_website_resume_result(text,boolean,text) from public,anon,authenticated;
grant execute on function public.careersync_website_resume_claim(integer) to service_role;
grant execute on function public.careersync_website_resume_result(text,boolean,text) to service_role;
