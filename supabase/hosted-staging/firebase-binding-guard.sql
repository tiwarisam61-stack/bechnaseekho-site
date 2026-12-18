-- Hosted staging substitute for the owner-only unique index on auth.users.
-- Apply in the same transaction as the actor migration, on a verified staging project.
create schema careersync_security;
revoke all on schema careersync_security from public, anon, authenticated, service_role;

create table careersync_security.firebase_bindings (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  firebase_uid text not null unique
);
alter table careersync_security.firebase_bindings enable row level security;
revoke all on careersync_security.firebase_bindings from public, anon, authenticated, service_role;

create function careersync_security.sync_firebase_binding() returns trigger
language plpgsql security definer set search_path='' as $$
declare uid text := new.raw_app_meta_data->>'careersync_firebase_uid';
begin
  if tg_op='UPDATE' and uid is not distinct from old.raw_app_meta_data->>'careersync_firebase_uid' then
    return new;
  end if;
  if uid is null then
    delete from careersync_security.firebase_bindings where auth_user_id=new.id;
  else
    insert into careersync_security.firebase_bindings(auth_user_id,firebase_uid)
      values(new.id,uid)
      on conflict(auth_user_id) do update set firebase_uid=excluded.firebase_uid;
  end if;
  return new;
end;
$$;
revoke all on function careersync_security.sync_firebase_binding() from public, anon, authenticated, service_role;

create trigger careersync_sync_firebase_binding
after insert or update of raw_app_meta_data on auth.users
for each row execute function careersync_security.sync_firebase_binding();

insert into careersync_security.firebase_bindings(auth_user_id,firebase_uid)
select id,raw_app_meta_data->>'careersync_firebase_uid' from auth.users
where raw_app_meta_data->>'careersync_firebase_uid' is not null;
