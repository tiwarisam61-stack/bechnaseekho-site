-- Isolated staging only. Candidate comments are append-only and retain author details.
create table crm.candidate_comments (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references crm.candidates(id),
  author_uid text not null references crm.members(uid),
  author_name text not null,
  author_role text not null check (author_role in ('management','leader','recruiter')),
  body text not null check (length(trim(body)) between 1 and 2000),
  request_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(candidate_id,author_uid,request_id)
);
create index crm_candidate_comments_page on crm.candidate_comments(candidate_id,created_at desc,id desc);
alter table crm.candidate_comments enable row level security;
revoke all on crm.candidate_comments from public, anon, authenticated, service_role;

create function crm.manage_candidate_comments(caller crm.members, operation text, input jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  target uuid := (input->>'id')::uuid;
  sent_request uuid;
  comment_body text;
  entry crm.candidate_comments;
begin
  if caller.role not in ('management','leader','recruiter') or not exists(
    select 1 from crm.candidates c where c.id=target and crm.visible(caller,c)
  ) then raise insufficient_privilege; end if;

  if operation='candidate_comments' then
    return coalesce((
      select jsonb_agg(to_jsonb(page) order by page.created_at desc,page.id desc)
      from (
        select id,author_name,author_role,body,created_at from crm.candidate_comments
        where candidate_id=target and (
          input->>'before' is null or (created_at,id) < ((input->>'before')::timestamptz,(input->>'before_id')::uuid)
        )
        order by created_at desc,id desc limit 25
      ) page
    ),'[]'::jsonb);
  end if;

  sent_request := (input->>'request_id')::uuid;
  comment_body := btrim(input->>'body', E' \t\r\n');
  if sent_request is null or coalesce(length(comment_body),0) not between 1 and 2000
    then raise invalid_parameter_value; end if;
  -- Serialize writes with assignment and archive updates before checking visibility again.
  perform 1 from crm.candidates where id=target for update;
  if not exists (select 1 from crm.candidates c where c.id=target and crm.visible(caller,c))
    then raise insufficient_privilege; end if;
  insert into crm.candidate_comments(candidate_id,author_uid,author_name,author_role,body,request_id)
    values(target,caller.uid,caller.label,caller.role,comment_body,sent_request)
    on conflict(candidate_id,author_uid,request_id) do nothing returning * into entry;
  if found then
    insert into crm.audit(actor,action,subject) values(caller.uid,'add candidate comment',target);
  else
    select * into strict entry from crm.candidate_comments
      where candidate_id=target and author_uid=caller.uid and request_id=sent_request;
    if entry.body is distinct from comment_body then raise invalid_parameter_value; end if;
  end if;
  return to_jsonb(entry) - 'author_uid' - 'request_id' - 'candidate_id';
end;
$$;
revoke all on function crm.manage_candidate_comments(crm.members,text,jsonb) from public, anon, authenticated, service_role;

alter function public.careersync_crm(text,text,jsonb) rename to careersync_crm_before_comments;
alter function public.careersync_crm_before_comments(text,text,jsonb) set schema crm;
revoke all on function crm.careersync_crm_before_comments(text,text,jsonb) from public, anon, authenticated, service_role;
create function public.careersync_crm(actor_uid text, operation text, input jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if operation in ('candidate_comments','add_candidate_comment') then
    return crm.manage_candidate_comments(crm.pilot_member(actor_uid),operation,input);
  end if;
  return crm.careersync_crm_before_comments(actor_uid,operation,input);
end;
$$;
revoke all on function public.careersync_crm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.careersync_crm(text,text,jsonb) to service_role;
