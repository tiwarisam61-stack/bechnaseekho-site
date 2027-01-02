-- Permanent deletion of rejected leads, asked for by the owner on 2 January 2027.
-- Only the Management accounts that exist today may use it; a Management account added later may not until it is listed here.
-- Leads with an interview, a joining, a resume, a website record, WhatsApp messages or a referral are never deleted.
-- Do Not Call numbers stay in crm.opt_out, so a number that is imported again is still blocked.
create table crm.permanent_delete_managers (
  uid text primary key references crm.members(uid),
  added_at timestamptz not null default now()
);
alter table crm.permanent_delete_managers enable row level security;
revoke all on crm.permanent_delete_managers from public,anon,authenticated,service_role;
insert into crm.permanent_delete_managers(uid) select m.uid from crm.members m where m.role='management' and m.active;

create function crm.rejected_lead_deletable(target uuid) returns boolean
language plpgsql stable set search_path='' as $$
begin
  return exists(select 1 from crm.lead_rejections r where r.candidate_id=target)
    and not exists(select 1 from crm.recruitment_interviews x where x.candidate_id=target)
    and not exists(select 1 from crm.joined_candidate_entries x where x.candidate_id=target)
    and not exists(select 1 from crm.resume_references x where x.candidate_id=target)
    and not exists(select 1 from crm.website_resume_sync x where x.candidate_id=target)
    and not exists(select 1 from crm.application_status x where x.candidate_id=target)
    and not exists(select 1 from crm.intake_receipts x where x.candidate_id=target)
    and not exists(select 1 from crm.history_reviews x where x.candidate_id=target)
    and not exists(select 1 from crm.website_profiles x where x.candidate_id=target)
    and not exists(select 1 from crm.sources x where x.candidate_id=target and x.kind='supabase-account')
    and not exists(select 1 from crm.whatsapp_messages x where x.candidate_id=target)
    and not exists(select 1 from crm.referrals x where target in (x.referrer_id,x.friend_id))
    and not exists(select 1 from crm.conflicts f where target=any(f.candidate_ids) and f.submitted ? 'source_kind')
    and not exists(select 1 from crm.call_claims q where q.candidate_id=target and q.expires_at>now());
end;
$$;

-- Without "confirmation" it only says which of the given leads can be deleted.
create function crm.rejected_leads_delete(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  allowed boolean := coalesce(caller.role='management' and crm.calling_enabled()
    and exists(select 1 from crm.permanent_delete_managers p where p.uid=caller.uid),false);
  selected uuid[];
  eligible uuid[];
  deleted integer;
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if jsonb_typeof(input->'ids') is distinct from 'array' or jsonb_array_length(input->'ids') not between 1 and 25 then
    raise invalid_parameter_value; end if;
  select array_agg(distinct value::uuid) into selected from jsonb_array_elements_text(input->'ids');
  if not (input ? 'confirmation') then
    return jsonb_build_object('allowed',allowed,'ids',case when allowed then (
      select coalesce(jsonb_agg(id),'[]'::jsonb) from unnest(selected) id where crm.rejected_lead_deletable(id)) else '[]'::jsonb end);
  end if;
  if not allowed then raise insufficient_privilege; end if;
  if input->>'confirmation' is distinct from 'DELETE' then raise invalid_parameter_value; end if;

  lock table crm.conflicts in share row exclusive mode;
  perform 1 from crm.candidates c where c.id=any(selected) order by c.id for update;
  select array_agg(id) into eligible from unnest(selected) id where crm.rejected_lead_deletable(id);
  -- All or nothing: if anything changed since the page was loaded, nothing is deleted.
  if coalesce(cardinality(eligible),0) <> cardinality(selected) then return '{"state":"changed","deleted":0}'::jsonb; end if;

  insert into crm.opt_out(kind,value) select k.kind,k.value from crm.contact_keys k join crm.candidates c on c.id=k.candidate_id
    where c.id=any(eligible) and (c.restriction='Do Not Call' or c.contact_status='Do Not Call') on conflict do nothing;
  delete from crm.conflicts f where f.candidate_ids && eligible and f.candidate_ids <@ eligible;
  update crm.conflicts f set candidate_ids=array(select id from unnest(f.candidate_ids) id where id<>all(eligible))
    where f.candidate_ids && eligible;
  delete from crm.assignments x where x.candidate_id=any(eligible);
  delete from crm.team_handoffs x where x.candidate_id=any(eligible);
  delete from crm.call_claims x where x.candidate_id=any(eligible);
  delete from crm.call_interactions x where x.candidate_id=any(eligible);
  delete from crm.candidate_callbacks x where x.candidate_id=any(eligible);
  delete from crm.candidate_comments x where x.candidate_id=any(eligible);
  delete from crm.recruiter_queue_actions x where x.candidate_id=any(eligible);
  delete from crm.resume_collection x where x.candidate_id=any(eligible);
  delete from crm.lead_archive x where x.candidate_id=any(eligible);
  delete from crm.contact_keys x where x.candidate_id=any(eligible);
  delete from crm.sources x where x.candidate_id=any(eligible);
  delete from crm.candidates c where c.id=any(eligible);
  get diagnostics deleted = row_count;
  insert into crm.audit(actor,action,subject) select caller.uid,'permanently deleted rejected lead',id from unnest(eligible) id;
  return jsonb_build_object('state','deleted','deleted',deleted);
end;
$$;
revoke all on function crm.rejected_lead_deletable(uuid),crm.rejected_leads_delete(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_rejected_delete;
alter function public.careersync_crm_before_rejected_delete(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_rejected_delete(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_rejected_delete' then
    return crm.rejected_leads_delete(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_rejected_delete(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
