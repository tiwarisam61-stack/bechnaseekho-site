-- Status counts on the Candidates page cover every lead.
-- Rejected leads were left out, so Not Interested, Not Looking for Job, Wrong Number and Do Not Call always showed 0.
-- Management now sees them in the counts and, after choosing a call status or the lead status Rejected, in the list.
-- The list without a status filter, leaders and recruiters stay as before. A rejected lead still cannot be opened,
-- assigned or called until it is reopened: crm.visible and crm.active_lead are unchanged.
-- Each row of counts also ignores the other row, because choosing in one row now clears the other.
create function crm.is_rejected(target uuid) returns boolean
language plpgsql stable set search_path='' as $$
begin
  return exists(select 1 from crm.lead_rejections r where r.candidate_id=target) and crm.active_lead_before_rejection(target);
end;
$$;
create function crm.listed_stage(target uuid) returns text
language plpgsql stable cost 1000 set search_path='' as $$
begin
  if crm.is_rejected(target) then return 'Rejected'; end if;
  return crm.lead_stage(target);
end;
$$;
revoke all on function crm.is_rejected(uuid),crm.listed_stage(uuid) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text := pg_get_functiondef('crm.careersync_crm(text,text,jsonb)'::regprocedure);
  scope constant text := $p$where crm\.visible\(caller,c\)(\s+and \(input->>'mine')$p$;
  change text[];
begin
  if regexp_count(definition,scope)<>2 then raise exception 'Unexpected candidate list scope'; end if;
  definition := regexp_replace(definition,scope,$p$where (crm.visible(caller,c) or (caller.role='management' and crm.is_rejected(c.id)
          and (input->>'summary'='true' or nullif(input->>'status','') is not null or input->>'lead_status'='Rejected')))\1$p$,'g');
  if (length(definition)-length(replace(definition,'crm.lead_stage(c.id)','')))/length('crm.lead_stage(c.id)')<>3 then
    raise exception 'Unexpected candidate list lead status'; end if;
  definition := replace(definition,'crm.lead_stage(c.id)','crm.listed_stage(c.id)');
  foreach change slice 1 in array array[
    [$p$'total',(select count(*) from flagged where call_ok and stage_ok),$p$,
     $p$'total',(select count(*) from flagged where call_ok and stage_ok and (stage<>'Rejected'
          or nullif(input->>'status','') is not null or input->>'lead_status'='Rejected')),
        'rejected',(select count(*) from flagged where call_ok and stage_ok and stage='Rejected'),
        'active',(select count(*) from flagged where stage<>'Rejected'),$p$],
    ['from flagged f where f.call_ok group by f.stage','from flagged f group by f.stage'],
    ['from flagged f where f.stage_ok group by f.contact_status','from flagged f group by f.contact_status'],
    ['from flagged f where f.stage_ok and f.interview having','from flagged f where f.interview having']
  ] loop
    if (length(definition)-length(replace(definition,change[1],'')))/length(change[1])<>1 then
      raise exception 'Unexpected lead counts near: %',change[1]; end if;
    definition := replace(definition,change[1],change[2]);
  end loop;
  execute definition;
end;
$migration$;

notify pgrst, 'reload schema';
