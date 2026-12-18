-- Isolated staging only. Delete replaceable leads without destroying CRM history.
create function crm.lead_can_be_deleted(target uuid) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from crm.candidates c
    where c.id=target and c.restriction='Available' and c.ownership='Unassigned'
      and (select count(*) from crm.sources s where s.candidate_id=c.id)=1
      and exists (select 1 from crm.sources s where s.candidate_id=c.id and s.kind in ('manual','import','google-sheet'))
      and not exists (select 1 from crm.assignments a where a.candidate_id=c.id)
      and not exists (select 1 from crm.team_handoffs h where h.candidate_id=c.id)
      and not exists (select 1 from crm.application_status a where a.candidate_id=c.id)
      and not exists (select 1 from crm.resume_references r where r.candidate_id=c.id)
      and not exists (select 1 from crm.intake_receipts r where r.candidate_id=c.id)
      and not exists (select 1 from crm.history_reviews r where r.candidate_id=c.id)
      and not exists (select 1 from crm.conflicts f where c.id=any(f.candidate_ids) and
        (f.resolution is not null or f.submitted ? 'source_kind'))
      and not exists (select 1 from crm.contact_keys k join crm.opt_out o using(kind,value) where k.candidate_id=c.id)
      and not exists (select 1 from crm.audit a where a.subject=c.id and a.action not in ('create','archive lead','restore lead'))
  );
$$;
revoke all on function crm.lead_can_be_deleted(uuid) from public, anon, authenticated, service_role;

create function crm.founder_may_delete_leads(caller crm.members) returns boolean
language sql stable set search_path='' as $$
  select caller.role='management' and exists (
    select 1 from crm.audit a join auth.users u on u.id=a.subject
    where a.action='founder-authorized staging management bootstrap'
      and u.raw_app_meta_data->>'careersync_firebase_uid'=caller.uid
  );
$$;
revoke all on function crm.founder_may_delete_leads(crm.members) from public, anon, authenticated, service_role;

create function crm.delete_replaceable_leads(caller crm.members, operation text, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  selected uuid[];
  eligible uuid[];
  deleted integer;
begin
  if not crm.founder_may_delete_leads(caller) then raise insufficient_privilege; end if;
  if input->>'confirmation' is distinct from 'DELETE' then raise invalid_parameter_value; end if;
  if operation='delete_import' then
    perform 1 from crm.imports where id=target for update;
    if not found then raise invalid_parameter_value; end if;
    select array_agg(distinct s.candidate_id) into selected from crm.sources s
      where s.kind in ('import','google-sheet') and s.source_id like target::text||':%';
  else
    selected := array[target];
  end if;
  lock table crm.conflicts in share row exclusive mode;
  perform 1 from crm.candidates c where c.id=any(selected) order by c.id for update;
  select array_agg(c.id) into eligible from crm.candidates c
    where c.id=any(selected) and crm.lead_can_be_deleted(c.id);
  if operation='delete_lead' and eligible is null then raise insufficient_privilege; end if;
  if operation='delete_import' and coalesce(cardinality(eligible),0) is distinct from (input->>'expected_count')::integer
  then raise invalid_parameter_value; end if;

  -- Remove only abandoned import duplicate reviews, or remove the deleted ID from a shared review.
  delete from crm.conflicts f where f.resolution is null and not (f.submitted ? 'source_kind')
    and f.candidate_ids && eligible and f.candidate_ids <@ eligible;
  update crm.conflicts f set candidate_ids=array(
    select id from unnest(f.candidate_ids) id where not (id=any(eligible))
  ) where f.resolution is null and not (f.submitted ? 'source_kind') and f.candidate_ids && eligible;
  delete from crm.lead_archive a where a.candidate_id=any(eligible);
  delete from crm.contact_keys k where k.candidate_id=any(eligible);
  delete from crm.sources s where s.candidate_id=any(eligible);
  delete from crm.candidates c where c.id=any(eligible);
  get diagnostics deleted = row_count;
  insert into crm.audit(actor,action,subject)
    select caller.uid,'permanently delete staged lead',id from unnest(eligible) id;
  return jsonb_build_object('changed',deleted,'protected',coalesce(cardinality(selected),0)-deleted);
end;
$$;
revoke all on function crm.delete_replaceable_leads(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_permanent_delete;
alter function public.careersync_crm_before_permanent_delete(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_permanent_delete(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller crm.members;
  result jsonb;
begin
  if operation in ('delete_lead','delete_import') then
    return crm.delete_replaceable_leads(crm.pilot_member(actor_uid),operation,input);
  end if;
  result := crm.careersync_crm_before_permanent_delete(actor_uid,operation,input);
  if operation not in ('imports','detail','archived_leads') then return result; end if;
  caller := crm.pilot_member(actor_uid);
  if not crm.founder_may_delete_leads(caller) then return result; end if;
  if operation='detail' then
    return result || jsonb_build_object('deletable',crm.lead_can_be_deleted((input->>'id')::uuid));
  end if;
  if operation='archived_leads' then
    return coalesce((
      select jsonb_agg(entry || jsonb_build_object('deletable',crm.lead_can_be_deleted((entry->>'id')::uuid)) order by ordinality)
      from jsonb_array_elements(result) with ordinality as rows(entry,ordinality)
    ),'[]'::jsonb);
  end if;
  return coalesce((
    select jsonb_agg(entry || jsonb_build_object('deletable',(
      select count(distinct s.candidate_id) from crm.sources s
      where s.kind in ('import','google-sheet') and s.source_id like (entry->>'id')||':%'
        and crm.lead_can_be_deleted(s.candidate_id)
    )) order by ordinality)
    from jsonb_array_elements(result) with ordinality as rows(entry,ordinality)
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
