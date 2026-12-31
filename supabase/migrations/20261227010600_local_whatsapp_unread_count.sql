-- The CRM WhatsApp button shows how many of the candidate's messages are unread. The candidate's page now
-- looks without marking them read ("peek"); opening the WhatsApp box or replying marks them read.
do $migration$
declare
  change text[];
  definition text;
begin
  foreach change slice 1 in array array[
    [$p$if caller.role='recruiter' then$p$,$p$if caller.role='recruiter' and input->'peek' is distinct from 'true'::jsonb then$p$],
    [$p$'window_open',crm.whatsapp_window_open(target),$p$,$p$'window_open',crm.whatsapp_window_open(target),
    'unread',(select count(*) from crm.whatsapp_messages n where n.candidate_id=target and n.direction='in' and n.seen_at is null),$p$]
  ] loop
    definition := pg_get_functiondef('crm.whatsapp_view(crm.members,jsonb)'::regprocedure);
    if (length(definition)-length(replace(definition,change[1],'')))/length(change[1]) <> 1 then
      raise exception 'Unexpected definition near: %',change[1]; end if;
    execute replace(definition,change[1],change[2]);
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
