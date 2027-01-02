-- Up to 500 rejected leads can be selected and permanently deleted at once; it was one page of 25.
-- "matching" returns the newest deletable leads for the page's dates, so they can be selected across pages.
do $migration$
declare
  definition text := pg_get_functiondef('crm.rejected_leads_delete(crm.members,jsonb)'::regprocedure);
  change text[];
begin
  foreach change slice 1 in array array[
    ['not between 1 and 25 then','not between 1 and 500 then'],
    [$p$if caller.role is distinct from 'management' then raise insufficient_privilege; end if;$p$,
     $p$if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if input ? 'matching' and not (input ? 'confirmation') then return crm.rejected_leads_matching(allowed,input); end if;$p$]
  ] loop
    if (length(definition)-length(replace(definition,change[1],'')))/length(change[1])<>1 then
      raise exception 'Unexpected delete definition near: %',change[1]; end if;
    definition := replace(definition,change[1],change[2]);
  end loop;
  execute definition;
end;
$migration$;

create function crm.rejected_leads_matching(allowed boolean, input jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  since date := nullif(input->>'from','')::date;
  until date := nullif(input->>'to','')::date;
begin
  if until<since then raise invalid_parameter_value; end if;
  if not allowed then return '{"allowed":false,"ids":[],"total":0}'::jsonb; end if;
  return (select jsonb_build_object('allowed',true,'total',count(*),
      'ids',coalesce(jsonb_agg(m.candidate_id order by m.place) filter(where m.place<=500),'[]'::jsonb))
    from (select r.candidate_id,row_number() over(order by r.rejected_at desc,r.candidate_id desc) as place from crm.lead_rejections r
      where (since is null or r.rejected_at >= since::timestamp at time zone 'Asia/Kolkata')
        and (until is null or r.rejected_at < (until+1)::timestamp at time zone 'Asia/Kolkata')
        and crm.rejected_lead_deletable(r.candidate_id)) m);
end;
$$;
revoke all on function crm.rejected_leads_matching(boolean,jsonb) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
