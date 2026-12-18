create table crm.dialer_test_destinations (
  candidate_id uuid primary key references crm.candidates(id) on delete cascade,
  phone text not null check (phone ~ '^[+]91[6-9][0-9]{9}$')
);
alter table crm.dialer_test_destinations enable row level security;
revoke all on crm.dialer_test_destinations from public,anon,authenticated,service_role;

create function crm.prepare_test_dial(actor_uid text,input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  caller crm.members := crm.pilot_member(actor_uid);
  candidate crm.candidates;
  claim crm.call_claims;
  phone_number text;
begin
  if caller.role <> 'recruiter' or not crm.calling_enabled() then raise insufficient_privilege; end if;
  select c.* into candidate from crm.candidates c where c.id=(input->>'id')::uuid for update;
  if not found or not crm.visible(caller,candidate) or not crm.callable_lead(candidate)
    then raise insufficient_privilege; end if;
  select q.* into claim from crm.call_claims q
    where q.candidate_id=candidate.id and q.id=(input->>'claim_id')::uuid and q.actor_uid=caller.uid;
  if not found or claim.expires_at<=clock_timestamp() then raise insufficient_privilege; end if;
  select d.phone into phone_number from crm.dialer_test_destinations d
    join crm.contact_keys k on k.candidate_id=d.candidate_id and k.kind='phone' and k.value=d.phone
    where d.candidate_id=candidate.id;
  if not found then return 'null'::jsonb; end if;
  insert into crm.audit(actor,action,subject) values(caller.uid,'prepare staging phone app handoff',candidate.id);
  return jsonb_build_object('uri','tel:' || phone_number,
    'expires_at',least(claim.expires_at,clock_timestamp()+interval '30 seconds'));
end;
$$;
revoke all on function crm.prepare_test_dial(text,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_dialer;
alter function public.careersync_crm_before_dialer(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_dialer(text,text,jsonb) from public,anon,authenticated,service_role;

create function public.careersync_crm(actor_uid text,operation text,input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation='phase3_prepare_dialer' then return crm.prepare_test_dial(actor_uid,input); end if;
  return crm.careersync_crm_before_dialer(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
