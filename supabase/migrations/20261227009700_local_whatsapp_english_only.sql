-- Only the English WhatsApp templates are registered with Meta, so the CRM offers only those.
-- To bring Hindi back: get the same templates approved in Hindi, then set active=true.
update crm.whatsapp_templates set active=false where language='hi';
