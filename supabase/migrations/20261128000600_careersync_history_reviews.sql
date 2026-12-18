-- Payload comes from an approved reconciliation, never from a browser or import row.
create table crm.history_reviews (
  plan_row text primary key check (length(plan_row) between 1 and 200),
  candidate_id uuid not null references crm.candidates,
  account_id uuid references auth.users(id),
  application_states jsonb not null default '{}' check (jsonb_typeof(application_states)='object'),
  resume_paths text[] not null default '{}',
  resume_bucket text not null default 'careersync-resumes',
  contact_status text check (contact_status in
    ('Status Unknown','Not Answered','Busy','Callback Requested','Interested','Not Interested','Not Looking for Job','Wrong Number','Do Not Call')),
  recruiter text references crm.members(uid),
  reviewer text not null check (length(trim(reviewer))>0),
  approver text not null check (length(trim(approver))>0 and lower(trim(approver))<>lower(trim(reviewer))),
  evidence_ref text not null check (length(trim(evidence_ref)) between 1 and 200),
  applied_at timestamptz
);
alter table crm.history_reviews enable row level security;
revoke all on crm.history_reviews from public,anon,authenticated,service_role;

create function crm.apply_reviewed_history(review_key text) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  item crm.history_reviews;
  c crm.candidates;
  uid text;
  ident record;
  application record;
  item_path text;
begin
  select * into item from crm.history_reviews where plan_row=review_key for update;
  if not found then raise no_data_found; end if;
  if item.applied_at is not null then return; end if;
  if item.account_id is not null then
    select raw_app_meta_data->>'careersync_firebase_uid' into uid from auth.users where id=item.account_id;
    for ident in select key,value from jsonb_each_text(jsonb_strip_nulls(
      jsonb_build_object('firebase',uid,'supabase-account',item.account_id::text)
    )) order by key,value loop
      perform pg_advisory_xact_lock(hashtextextended(ident.key||':'||ident.value,13));
      if exists(select 1 from crm.sources s where s.kind=ident.key and s.source_id=ident.value and s.candidate_id<>item.candidate_id)
      then raise unique_violation using message='Account already linked to a different candidate.'; end if;
      insert into crm.sources(kind,source_id,candidate_id) values(ident.key,ident.value,item.candidate_id) on conflict do nothing;
    end loop;
  end if;
  select * into c from crm.candidates where id=item.candidate_id for update;

  for application in select key,value from jsonb_each_text(item.application_states) order by key loop
    if not exists(select 1 from public.applications a where a.id=application.key::uuid and a.user_id=item.account_id)
    then raise foreign_key_violation using message='Application must belong to the reviewed account.'; end if;
    if exists(select 1 from crm.application_status a where a.application_id=application.key::uuid and a.candidate_id<>c.id)
    then raise unique_violation using message='Application already linked to a different candidate.'; end if;
    insert into crm.application_status(candidate_id,application_id,status)
      values(c.id,application.key::uuid,application.value) on conflict do nothing;
  end loop;
  foreach item_path in array item.resume_paths loop
    if not exists(select 1 from storage.objects o where o.bucket_id=item.resume_bucket and o.name=item_path)
    then raise foreign_key_violation using message='Reviewed storage object does not exist.'; end if;
    if exists(select 1 from crm.resume_references r where r.object_path=item_path and r.candidate_id<>c.id)
    then raise unique_violation using message='Storage object already linked to a different candidate.'; end if;
    insert into crm.resume_references(object_path,candidate_id) values(item_path,c.id) on conflict do nothing;
  end loop;

  if item.contact_status='Do Not Call' then
    insert into crm.opt_out select k.kind,k.value from crm.contact_keys k where k.candidate_id=c.id on conflict do nothing;
    update crm.candidates set contact_status='Do Not Call',restriction='Do Not Call',
      restriction_reason='Reviewed historical opt-out',updated_at=now() where id=c.id;
  elsif c.contact_status='Status Unknown' and c.restriction<>'Do Not Call' and item.contact_status is not null then
    update crm.candidates set contact_status=item.contact_status,updated_at=now() where id=c.id;
  end if;
  if item.recruiter is not null and c.restriction='Available' and item.contact_status is distinct from 'Do Not Call'
    and not exists(select 1 from crm.assignments where candidate_id=c.id and ended_at is null) then
    if not exists(select 1 from crm.members m where m.uid=item.recruiter and m.active and m.role='recruiter' and m.team=c.team)
    then raise insufficient_privilege; end if;
    insert into crm.assignments(candidate_id,recruiter,actor,reason)
      values(c.id,item.recruiter,'system:careersync-intake','Reviewed historical ownership');
    update crm.candidates set ownership='Assigned',updated_at=now() where id=c.id;
  end if;
  insert into crm.sources(kind,source_id,candidate_id) values('legacy-reviewed',review_key,c.id);
  insert into crm.audit(actor,action,subject) values('system:careersync-intake','apply reviewed history',c.id);
  update crm.history_reviews set applied_at=now() where plan_row=review_key;
end;
$$;
revoke all on function crm.apply_reviewed_history(text) from public,anon,authenticated,service_role;
