-- A number that is uploaded again no longer stops calls to the lead that already has it.
--   Same contact and same name: the review closes by itself as 'same person'. The lead stays as it is.
--   Same contact, another name: the review stays open for a leader or Management, but calls go on.
--   Still stops calls until it is reviewed: a contact that matches several leads, a website account review,
--   or an upload that says Do Not Call.
-- Nothing is deleted or merged, and Do Not Call, restrictions and assignments are unchanged.
-- To undo the closing: update crm.conflicts set resolution=null,resolved_at=null where resolution='same person'.

create function crm.same_name(a text, b text) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(regexp_replace(lower(a),'[[:space:][:punct:]]+','','g')=regexp_replace(lower(b),'[[:space:][:punct:]]+','','g'),false);
$$;

create function crm.conflict_blocks(f crm.conflicts) returns boolean
language sql immutable set search_path='' as $$
  select cardinality(f.candidate_ids)<>1 or f.submitted ? 'source_kind' or coalesce(f.submitted->>'contact_status','')='Do Not Call';
$$;

create function crm.close_repeat_upload() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.resolution is null and not crm.conflict_blocks(new)
    and exists(select 1 from crm.candidates c where c.id=new.candidate_ids[1] and crm.same_name(c.name,new.submitted->>'name')) then
    new.resolution := 'same person';
    new.resolved_at := now();
  end if;
  return new;
end;
$$;
revoke all on function crm.same_name(text,text),crm.conflict_blocks(crm.conflicts),crm.close_repeat_upload() from public,anon,authenticated,service_role;
create trigger close_repeat_upload before insert on crm.conflicts for each row execute function crm.close_repeat_upload();

do $migration$
declare
  change text[];
  definition text;
  closed integer;
begin
  update crm.conflicts f set resolution='same person',resolved_at=now()
    from crm.candidates c where f.resolution is null and not crm.conflict_blocks(f) and c.id=f.candidate_ids[1] and crm.same_name(c.name,f.submitted->>'name');
  get diagnostics closed = row_count;
  insert into crm.audit(actor,action) values('system:repeat-uploads','closed '||closed||' duplicate reviews with the same contact and name');

  foreach change slice 1 in array array[
    ['crm.callable_lead(crm.candidates,boolean)','f.resolution is null and c.id=any(f.candidate_ids)','f.resolution is null and c.id=any(f.candidate_ids) and crm.conflict_blocks(f)'],
    ['crm.phase2_profile_before_call_limit(crm.members,text,jsonb)','f.resolution is null and target=any(f.candidate_ids)','f.resolution is null and target=any(f.candidate_ids) and crm.conflict_blocks(f)'],
    ['crm.hiring_group_api(text,text,jsonb)','f.resolution is null and target=any(f.candidate_ids)','f.resolution is null and target=any(f.candidate_ids) and crm.conflict_blocks(f)'],
    -- Open reviews come first, with the names to compare.
    ['crm.careersync_crm(text,text,jsonb)','f.resolution) order by f.created_at desc)','f.resolution) order by (f.resolution is null) desc,f.created_at desc)'],
    ['crm.careersync_crm(text,text,jsonb)','order by created_at desc limit 100) f);','order by (resolution is null) desc,created_at desc limit 100) f);'],
    ['crm.careersync_crm(text,text,jsonb)',$p$'proposed_name',left(f.submitted->>'name',160),$p$,$p$'proposed_name',left(f.submitted->>'name',160),
      'names',coalesce((select jsonb_object_agg(c.id,c.name) from crm.candidates c where c.id=any(f.candidate_ids) and crm.visible(caller,c)),'{}'::jsonb),$p$]
  ] loop
    definition := pg_get_functiondef(change[1]::regprocedure);
    if (length(definition)-length(replace(definition,change[2],'')))/length(change[2]) <> 1 then
      raise exception 'Unexpected definition of % near: %',change[1],change[2]; end if;
    execute replace(definition,change[2],change[3]);
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
