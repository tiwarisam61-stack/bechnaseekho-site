-- Local staging only. This migration lives outside the application checkout.
begin;
insert into storage.buckets (id, name, public)
values ('careersync-staging-resumes', 'careersync-staging-resumes', false)
on conflict (id) do nothing;

do $$
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'careersync-staging-resumes' and public is false
  ) then
    raise exception 'The staging resume bucket must be private';
  end if;
end
$$;
commit;
