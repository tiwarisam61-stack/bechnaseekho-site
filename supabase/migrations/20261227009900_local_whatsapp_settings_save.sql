-- Supabase refuses an API update without a WHERE clause (its safeupdate guard), so Management could not switch WhatsApp
-- on or change its limit. The settings table has one row; naming it satisfies the guard.
create or replace function crm.whatsapp_settings_ops(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  if input ? 'enabled' or input ? 'monthly_limit' then
    if input ? 'enabled' and jsonb_typeof(input->'enabled')<>'boolean' then raise invalid_parameter_value; end if;
    if input ? 'monthly_limit' and coalesce(input->>'monthly_limit','') !~ '^[0-9]{1,5}$' then raise invalid_parameter_value; end if;
    update crm.whatsapp_settings s set enabled=coalesce((input->>'enabled')::boolean,s.enabled),
      monthly_limit=coalesce((input->>'monthly_limit')::integer,s.monthly_limit),updated_by=caller.uid,updated_at=clock_timestamp()
      where s.only_row;
    insert into crm.audit(actor,action,subject) values(caller.uid,'change WhatsApp settings',null);
  end if;
  return (select jsonb_build_object('enabled',s.enabled,'monthly_limit',s.monthly_limit,'used',crm.whatsapp_used()) from crm.whatsapp_settings s);
end;
$$;
