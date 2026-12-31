-- The alert at the top of every CRM page adds up the unread messages, so the list says how many each candidate sent.
do $migration$
declare
  part constant text := 'm.template_key as answers,';
  definition text := pg_get_functiondef('crm.whatsapp_inbox(crm.members)'::regprocedure);
begin
  if (length(definition)-length(replace(definition,part,'')))/length(part) <> 1 then
    raise exception 'Unexpected definition near: %',part; end if;
  execute replace(definition,part,part||'
      (select count(*) from crm.whatsapp_messages n where n.candidate_id=c.id and n.direction=''in'' and n.seen_at is null) as unread,');
end;
$migration$;

notify pgrst, 'reload schema';
