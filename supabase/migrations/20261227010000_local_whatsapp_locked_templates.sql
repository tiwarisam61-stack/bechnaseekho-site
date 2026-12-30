-- The candidate's WhatsApp box also lists the templates that can't be sent now, so recruiters see why they are missing.
-- "approved" is crm.whatsapp_templates.active: set once Meta has approved the template.
create or replace function crm.whatsapp_view(caller crm.members, input jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  target uuid;
  blocked text;
begin
  begin target := (input->>'id')::uuid; exception when invalid_text_representation then raise invalid_parameter_value; end;
  blocked := crm.whatsapp_block(caller,target);
  if caller.role='recruiter' then
    update crm.whatsapp_messages m set seen_at=clock_timestamp() where m.candidate_id=target and m.direction='in' and m.seen_at is null;
  end if;
  return jsonb_build_object('enabled',blocked is distinct from 'off','blocked',blocked,'window_open',crm.whatsapp_window_open(target),
    'agreed',exists(select 1 from crm.whatsapp_consents k where k.candidate_id=target and k.state='agreed'),
    'choices',coalesce((select jsonb_agg(jsonb_build_object('key',c.key,'language',c.language,'label',c.label,'subject_id',c.subject_id,'preview',c.body)
      order by c.place,c.at,c.language) from crm.whatsapp_choices(target) c),'[]'::jsonb),
    'templates',coalesce((select jsonb_agg(jsonb_build_object('key',t.key,'label',t.label,'approved',t.approved) order by t.place)
      from (select w.key,min(w.label) as label,min(w.place) as place,bool_or(w.active) as approved from crm.whatsapp_templates w group by w.key) t),'[]'::jsonb),
    'messages',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'direction',m.direction,'body',m.body,'status',m.status,'error',m.error,
        'sent_by',m.label,'created_at',m.created_at) order by m.created_at)
      from (select w.*,p.label from crm.whatsapp_messages w left join crm.members p on p.uid=w.sent_by where w.candidate_id=target
        order by w.created_at desc limit 50) m),'[]'::jsonb));
end;
$$;
