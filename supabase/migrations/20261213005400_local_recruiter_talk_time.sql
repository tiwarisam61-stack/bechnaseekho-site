alter function crm.recruiter_daily_calling(text) rename to recruiter_daily_calling_before_talk_time;

create function crm.recruiter_daily_calling(actor_uid text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  report jsonb := crm.recruiter_daily_calling_before_talk_time(actor_uid);
  timing jsonb;
begin
  -- The daily report above checks the caller's active recruiter role before timing is read.
  timing := crm.live_panel_call_timing(jsonb_build_object(
    'day',report->>'day',
    'rows',jsonb_build_array(jsonb_build_object('uid',actor_uid))
  ));
  return report || jsonb_build_object('talk_seconds',timing#>'{rows,0,talk_seconds}');
end;
$$;
revoke all on function crm.recruiter_daily_calling(text) from public,anon,authenticated,service_role;
