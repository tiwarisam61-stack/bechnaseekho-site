-- These three were first registered with Meta as Marketing, which costs more. They were registered again as Utility
-- under new names; the text is the same.
update crm.whatsapp_templates set meta_name=meta_name||'_v2'
where language='en' and meta_name in ('careersync_interview_reminder','careersync_interview_missed','careersync_joining_reminder');
