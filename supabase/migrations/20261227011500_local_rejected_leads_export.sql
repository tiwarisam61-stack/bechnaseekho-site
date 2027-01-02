-- Management can download the rejected leads matching the page's dates and status, with mobile and email.
-- The rows and the audit record come from the same call, so no export goes unrecorded.
create function crm.rejected_leads_export(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  since date := nullif(input->>'from','')::date;
  until date := nullif(input->>'to','')::date;
  most constant integer := 5000;
  total integer;
  lines jsonb;
begin
  if caller.role is distinct from 'management' or not coalesce(crm.calling_enabled(),false) then raise insufficient_privilege; end if;
  if until<since then raise invalid_parameter_value; end if;
  with matching as (
    select r.*,count(*) over () as found from (
      select a.candidate_id,a.reason,a.note,a.rejected_at,a.rejected_by,null::timestamptz as reopened_at,
        null::text as reopened_by,null::text as reassigned_to from crm.lead_rejections a
      union all
      select h.candidate_id,h.reason,h.note,h.rejected_at,h.rejected_by,h.reopened_at,h.reopened_by,h.reassigned_to from crm.reopened_leads h
    ) r
    where (input->>'status' is distinct from 'rejected' or r.reopened_at is null)
      and (since is null or r.rejected_at >= since::timestamp at time zone 'Asia/Kolkata')
      and (until is null or r.rejected_at < (until+1)::timestamp at time zone 'Asia/Kolkata')
    order by r.rejected_at desc,r.candidate_id desc limit most
  )
  select coalesce(max(m.found),0),coalesce(jsonb_agg(jsonb_build_object(
      'candidate_code',crm.candidate_code(c.candidate_number),'name',c.name,
      'mobile',(select string_agg(k.value,' / ' order by k.value) from crm.contact_keys k where k.candidate_id=c.id and k.kind='phone'),
      'email',(select string_agg(k.value,' / ' order by k.value) from crm.contact_keys k where k.candidate_id=c.id and k.kind='email'),
      'city',c.fields->>'city','reason',m.reason,'note',m.note,'contact_status',c.contact_status,'restriction',c.restriction,
      'recruiter',(select who.label from crm.assignments a join crm.members who on who.uid=a.recruiter
        where a.candidate_id=c.id and a.started_at<=m.rejected_at order by a.started_at desc,a.id desc limit 1),
      'rejected_by',author.label,'rejected_at',m.rejected_at,'reopened_by',reopener.label,'reopened_at',m.reopened_at,
      'reassigned_to',recipient.label) order by m.rejected_at desc,c.id desc),'[]'::jsonb)
    into total,lines
  from matching m join crm.candidates c on c.id=m.candidate_id join crm.members author on author.uid=m.rejected_by
    left join crm.members reopener on reopener.uid=m.reopened_by
    left join crm.members recipient on recipient.uid=m.reassigned_to;
  insert into crm.audit(actor,action,subject)
    values(caller.uid,'exported rejected leads to Excel ('||jsonb_array_length(lines)||' rows)',null);
  return jsonb_build_object('total',total,'rows',lines);
end;
$$;
revoke all on function crm.rejected_leads_export(crm.members,jsonb) from public,anon,authenticated,service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_rejected_export;
alter function public.careersync_crm_before_rejected_export(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_rejected_export(text,text,jsonb) from public,anon,authenticated,service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation='phase2_rejected_export' then
    return crm.rejected_leads_export(crm.pilot_member(actor_uid),coalesce(input,'{}'::jsonb));
  end if;
  return crm.careersync_crm_before_rejected_export(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;

notify pgrst, 'reload schema';
