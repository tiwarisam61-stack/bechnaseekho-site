-- Nightly backup. A scheduled function (scripts/crm-backup/nightly.mjs) reads one consistent copy of the CRM
-- through careersync_backup_copy, locks it with a public key and stores it outside Supabase.
-- The copy holds the data, and the statements that build the tables, functions and permissions again.
-- Sign-in passwords and stored secrets are not copied. Management sees when the last backup was made.

create table crm.backups (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  state text not null default 'running' check (state in ('running','done','failed')),
  bytes bigint,
  files integer,
  copies integer,
  candidates integer,
  error text check (length(error)<=200)
);
create index backups_started on crm.backups(started_at desc);
alter table crm.backups enable row level security;
revoke all on crm.backups from public,anon,authenticated,service_role;

-- 'begin' answers whether tonight's backup (due from 2:00 AM IST) is still to be made; 'finish' records the result.
create function public.careersync_backup(action text, input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  slot timestamptz := (date_trunc('day',(now() at time zone 'Asia/Kolkata')-interval '2 hours')+interval '2 hours') at time zone 'Asia/Kolkata';
  made uuid;
begin
  perform pg_advisory_xact_lock(hashtext('crm.backups'));
  if action='begin' then
    update crm.backups b set state='failed',finished_at=clock_timestamp(),error='Stopped before it finished'
      where b.state='running' and b.started_at<now()-interval '10 minutes';
    delete from crm.backups b where b.started_at<now()-interval '90 days';
    if exists(select 1 from crm.backups b where b.state='running' or (b.state='done' and b.started_at>=slot)) then
      return '{"due":false}'::jsonb; end if;
    insert into crm.backups default values returning id into made;
    return jsonb_build_object('due',true,'id',made,'day',to_char(slot at time zone 'Asia/Kolkata','YYYY-MM-DD'));
  elsif action='finish' and input->>'state' in ('done','failed') then
    update crm.backups b set state=input->>'state',finished_at=clock_timestamp(),bytes=(input->>'bytes')::bigint,files=(input->>'files')::integer,
      copies=(input->>'copies')::integer,candidates=(input->>'candidates')::integer,error=left(input->>'error',200)
      where b.id=(input->>'id')::uuid and b.state='running';
    if not found then raise invalid_parameter_value; end if;
    return '{"saved":true}'::jsonb;
  end if;
  raise invalid_parameter_value;
end;
$$;

-- Stable, so every table is read at the same moment.
create function public.careersync_backup_copy() returns json
language plpgsql stable security definer set search_path='' set timezone='UTC' set datestyle='ISO, MDY' set extra_float_digits='1' as $$
declare
  spaces constant text[] := array['crm','careersync_security','public','private'];
  outside constant text[] := array['anon','authenticated','service_role'];
  t record;
  rows_text text;
  row_count bigint;
  row_hash text;
  columns text;
  data json[] := '{}';
  build jsonb;
begin
  for t in select c.oid,n.nspname as space,c.relname as name from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname=any(spaces) and c.relkind='r' order by 1 loop
    select string_agg(format('%I',a.attname),',' order by a.attnum) into columns from pg_catalog.pg_attribute a
      where a.attrelid=t.oid and a.attnum>0 and not a.attisdropped and a.attgenerated='';
    execute format('select coalesce(json_agg(row_to_json(x)),''[]'')::text,count(*),coalesce(md5(string_agg(md5(x::text),'''' order by md5(x::text))),'''') from (select %s from %I.%I) x',
      columns,t.space,t.name) into rows_text,row_count,row_hash;
    data := data||json_build_object('space',t.space,'name',t.name,'columns',columns,'count',row_count,'hash',row_hash,'rows',rows_text);
  end loop;

  select jsonb_build_object(
    'types',(select coalesce(jsonb_agg(format('create type %I.%I as enum (%s)',n.nspname,y.typname,
        (select string_agg(quote_literal(e.enumlabel),',' order by e.enumsortorder) from pg_catalog.pg_enum e where e.enumtypid=y.oid)) order by y.oid),'[]')
      from pg_catalog.pg_type y join pg_catalog.pg_namespace n on n.oid=y.typnamespace where n.nspname=any(spaces) and y.typtype='e'),
    'sequences',(select coalesce(jsonb_agg(jsonb_build_object('create',format('create sequence %I.%I',n.nspname,c.relname),
        'set',format('select setval(%L,%s,%L)',format('%I.%I',n.nspname,c.relname),coalesce(s.last_value,s.start_value),s.last_value is not null)) order by c.oid),'[]')
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace join pg_catalog.pg_sequences s on s.schemaname=n.nspname and s.sequencename=c.relname
      where n.nspname=any(spaces) and c.relkind='S' and not exists(select 1 from pg_catalog.pg_depend d where d.objid=c.oid and d.deptype='i' and d.refobjsubid>0)),
    'tables',(select coalesce(jsonb_agg(format('create table %I.%I (%s)',n.nspname,c.relname,(
        select string_agg(format('%I %s',a.attname,format_type(a.atttypid,a.atttypmod))
          ||case when a.attidentity='a' then ' generated always as identity' when a.attidentity='d' then ' generated by default as identity'
            when a.attgenerated='s' then ' generated always as ('||pg_get_expr(d.adbin,d.adrelid)||') stored'
            when d.oid is not null then ' default '||pg_get_expr(d.adbin,d.adrelid) else '' end
          ||case when a.attnotnull then ' not null' else '' end,', ' order by a.attnum)
        from pg_catalog.pg_attribute a left join pg_catalog.pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
        where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)) order by c.oid),'[]')
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=any(spaces) and c.relkind='r'),
    'functions',(select coalesce(jsonb_agg(pg_get_functiondef(p.oid) order by p.oid),'[]') from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname=any(spaces) and p.prokind in ('f','p')
        and not exists(select 1 from pg_catalog.pg_depend d where d.objid=p.oid and d.deptype='e')),
    'constraints',(select coalesce(jsonb_agg(format('alter table %s add constraint %I %s',k.conrelid::regclass,k.conname,pg_get_constraintdef(k.oid))
        order by position(k.contype::text in 'puxcf'),k.oid),'[]') from pg_catalog.pg_constraint k join pg_catalog.pg_namespace n on n.oid=k.connamespace
      where n.nspname=any(spaces) and k.conrelid<>0 and k.contype in ('p','u','x','c','f')),
    'indexes',(select coalesce(jsonb_agg(pg_get_indexdef(i.indexrelid) order by i.indexrelid),'[]') from pg_catalog.pg_index i
      join pg_catalog.pg_class c on c.oid=i.indrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname=any(spaces) and c.relkind='r' and not exists(select 1 from pg_catalog.pg_constraint k where k.conindid=i.indexrelid and k.contype in ('p','u','x'))),
    'identities',(select coalesce(jsonb_agg(format('select setval(pg_get_serial_sequence(%L,%L),%s)',format('%I.%I',n.nspname,c.relname),a.attname,s.last_value)),'[]')
      from pg_catalog.pg_attribute a join pg_catalog.pg_class c on c.oid=a.attrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_sequences s on format('%I.%I',s.schemaname,s.sequencename)=pg_get_serial_sequence(format('%I.%I',n.nspname,c.relname),a.attname)
      where n.nspname=any(spaces) and c.relkind='r' and a.attidentity<>'' and s.last_value is not null),
    -- Includes the triggers this CRM keeps on Supabase's own sign-in table.
    'triggers',(select coalesce(jsonb_agg(pg_get_triggerdef(g.oid) order by g.oid),'[]') from pg_catalog.pg_trigger g
      join pg_catalog.pg_proc p on p.oid=g.tgfoid join pg_catalog.pg_namespace n on n.oid=p.pronamespace where not g.tgisinternal and n.nspname=any(spaces)),
    'policies',(select coalesce(jsonb_agg(format('create policy %I on %I.%I as %s for %s to %s',o.policyname,o.schemaname,o.tablename,o.permissive,o.cmd,
          (select string_agg(case r when 'public' then 'public' else format('%I',r) end,',') from unnest(o.roles) r))
        ||coalesce(' using ('||o.qual||')','')||coalesce(' with check ('||o.with_check||')','') order by o.schemaname,o.tablename,o.policyname),'[]')
      from pg_catalog.pg_policies o where o.schemaname=any(spaces||'storage'::text)),
    'permissions',(select coalesce(jsonb_agg(x.line order by x.step,x.line),'[]') from (
        select 1 as step,format('revoke all on schema %I from public,anon,authenticated,service_role',n.nspname) as line from pg_catalog.pg_namespace n where n.nspname=any(spaces)
        union all
        select 1,format('revoke all on table %I.%I from public,anon,authenticated,service_role',n.nspname,c.relname)
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=any(spaces) and c.relkind='r'
        union all
        select 1,format('revoke all on %s %s from public,anon,authenticated,service_role',case p.prokind when 'p' then 'procedure' else 'function' end,p.oid::regprocedure)
          from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname=any(spaces) and p.prokind in ('f','p')
        union all
        select 2,format('grant %s on schema %I to %s',a.privilege_type,n.nspname,case a.grantee when 0 then 'public' else pg_get_userbyid(a.grantee)::text end)
          from pg_catalog.pg_namespace n cross join lateral aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
          where n.nspname=any(spaces) and (a.grantee=0 or pg_get_userbyid(a.grantee)=any(outside))
        union all
        select 2,format('grant %s on table %I.%I to %s',a.privilege_type,n.nspname,c.relname,case a.grantee when 0 then 'public' else pg_get_userbyid(a.grantee)::text end)
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
          where n.nspname=any(spaces) and c.relkind='r' and (a.grantee=0 or pg_get_userbyid(a.grantee)=any(outside))
        union all
        select 2,format('grant %s (%I) on table %I.%I to %s',a.privilege_type,u.attname,n.nspname,c.relname,case a.grantee when 0 then 'public' else pg_get_userbyid(a.grantee)::text end)
          from pg_catalog.pg_attribute u join pg_catalog.pg_class c on c.oid=u.attrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(u.attacl) a
          where n.nspname=any(spaces) and c.relkind='r' and u.attacl is not null and (a.grantee=0 or pg_get_userbyid(a.grantee)=any(outside))
        union all
        select 2,format('grant execute on %s %s to %s',case p.prokind when 'p' then 'procedure' else 'function' end,p.oid::regprocedure,
            case a.grantee when 0 then 'public' else pg_get_userbyid(a.grantee)::text end)
          from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where n.nspname=any(spaces) and p.prokind in ('f','p') and (a.grantee=0 or pg_get_userbyid(a.grantee)=any(outside))
        union all
        select 3,format('alter table %I.%I enable row level security',n.nspname,c.relname) from pg_catalog.pg_class c
          join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=any(spaces) and c.relkind='r' and c.relrowsecurity
        union all
        select 4,format('alter table %I.%I force row level security',n.nspname,c.relname) from pg_catalog.pg_class c
          join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=any(spaces) and c.relkind='r' and c.relforcerowsecurity) x),
    'spaces',(select jsonb_agg(n.nspname) from pg_catalog.pg_namespace n where n.nspname=any(spaces)),
    -- Kinds of objects this backup does not know how to build again. Empty unless one is added later.
    'not_included',(select coalesce(jsonb_agg(x.name),'[]') from (
        select format('%I.%I',n.nspname,c.relname) as name from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
          where n.nspname=any(spaces) and c.relkind in ('v','m','p','f')
        union all
        select format('%I.%I',n.nspname,y.typname) from pg_catalog.pg_type y join pg_catalog.pg_namespace n on n.oid=y.typnamespace
          where n.nspname=any(spaces) and y.typtype in ('d','r')) x)
  ) into build;

  return json_build_object('version',1,'made_at',now(),'schema',build,'tables',array_to_json(data),
    'users',(select coalesce(json_agg(json_build_object('id',u.id,'email',u.email,'raw_app_meta_data',u.raw_app_meta_data,
      'raw_user_meta_data',u.raw_user_meta_data,'created_at',u.created_at)),'[]') from auth.users u)::text,
    'buckets',(select coalesce(json_agg(json_build_object('id',b.id,'name',b.name,'public',b.public,'file_size_limit',b.file_size_limit,
      'allowed_mime_types',b.allowed_mime_types)),'[]') from storage.buckets b)::text,
    'files',(select coalesce(json_agg(json_build_object('bucket',o.bucket_id,'name',o.name,'type',o.metadata->>'mimetype','size',(o.metadata->>'size')::bigint,
      'changed',coalesce(o.updated_at,o.created_at))),'[]') from storage.objects o));
end;
$$;
revoke all on function public.careersync_backup(text,jsonb),public.careersync_backup_copy() from public,anon,authenticated;
grant execute on function public.careersync_backup(text,jsonb),public.careersync_backup_copy() to service_role;

create function crm.backup_status(caller crm.members) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  good crm.backups;
  latest crm.backups;
begin
  if caller.role is distinct from 'management' then raise insufficient_privilege; end if;
  select * into good from crm.backups b where b.state='done' order by b.started_at desc limit 1;
  select * into latest from crm.backups b where b.state<>'running' order by b.started_at desc limit 1;
  return jsonb_build_object('last_at',good.finished_at,'bytes',good.bytes,'files',good.files,'copies',good.copies,'candidates',good.candidates,
    'late',good.finished_at is null or good.finished_at<now()-interval '30 hours',
    'error',case when latest.state='failed' then latest.error end);
end;
$$;
revoke all on function crm.backup_status(crm.members) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text := pg_get_functiondef('public.careersync_crm(text,text,jsonb)'::regprocedure);
  anchor constant text := $p$elsif operation='phase2_whatsapp_inbox' then$p$;
begin
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then raise exception 'Unexpected CRM operation definition'; end if;
  execute replace(definition,anchor,$p$elsif operation='phase2_backup_status' then
    return crm.backup_status(crm.pilot_member(actor_uid));
  $p$||anchor);
end;
$migration$;

notify pgrst, 'reload schema';
