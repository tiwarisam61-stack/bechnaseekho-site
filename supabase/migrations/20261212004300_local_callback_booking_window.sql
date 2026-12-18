create function crm.enforce_callback_booking_window() returns trigger
language plpgsql set search_path='' as $$
begin
  if (new.scheduled_at at time zone 'Asia/Kolkata')::date >
    ((clock_timestamp() at time zone 'Asia/Kolkata')::date + interval '1 year')::date
  then
    raise invalid_parameter_value using message='Callback date must be within one calendar year.';
  end if;
  return new;
end;
$$;
revoke all on function crm.enforce_callback_booking_window() from public,anon,authenticated,service_role;
create trigger crm_callback_booking_window
  before insert or update of scheduled_at on crm.candidate_callbacks
  for each row execute function crm.enforce_callback_booking_window();
