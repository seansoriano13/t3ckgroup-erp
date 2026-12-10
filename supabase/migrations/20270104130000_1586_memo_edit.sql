-- ==============================================================================
-- 20270104130000_1586_memo_edit.sql
--
-- Issue #1586 (spec #1580): edit a Memo, as a Small fix or a New version, and change its audience.
--
--   memos.edited_at               when the last Small fix was made (the Memo shows "Edited" with the date).
--   memo_version_edits            the edit record of a Small fix: who, when, and what it said before. HR and Super
--                                 Admin read it. Nobody writes it except edit_memo_small().
--   edit_memo_small()             changes the current Version in place. Every acknowledgement stays.
--   post_memo_version()           makes the next Version: "to sign" rows for the audience now (not the poster, not
--                                 deleted employees), pinned again from now, and the new-Memo notification.
--   set_memo_audience()           adds or removes departments. Added people get "to sign" rows on the current Version
--                                 and a notification. Removed people lose only their unsigned rows.
--
-- All three are HR and Super Admin only. Nothing deletes a Memo or a Version. Safe to run twice.
-- ==============================================================================

alter table public.memos add column if not exists edited_at timestamptz;

create table if not exists public.memo_version_edits (
  id uuid primary key default gen_random_uuid(),
  memo_id uuid not null references public.memos(id),
  version_id uuid not null references public.memo_versions(id),
  edited_by uuid not null references public.employees(id),
  edited_at timestamptz not null default now(),
  old_subject text not null,
  old_body text not null,
  old_pdf_path text,
  old_pdf_name text,
  old_pinned_hours integer not null
);
create index if not exists memo_version_edits_memo_idx on public.memo_version_edits (memo_id);

alter table public.memo_version_edits enable row level security;
revoke all on public.memo_version_edits from anon, authenticated;
grant select on public.memo_version_edits to authenticated;
drop policy if exists memo_version_edits_read on public.memo_version_edits;
create policy memo_version_edits_read on public.memo_version_edits
  for select to authenticated using (public.memo_is_poster());

-- Small fix: subject, text, PDF or pinned hours of the current Version, in place.
create or replace function public.edit_memo_small(
  p_memo_id uuid,
  p_subject text,
  p_body text,
  p_pdf_path text default null,
  p_pdf_name text default null,
  p_pinned_hours integer default null
) returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_memo public.memos;
  v_version public.memo_versions;
  v_hours integer;
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can edit a Memo.' using errcode = '42501';
  end if;
  select * into v_memo from public.memos where id = p_memo_id for update;
  if not found then
    raise exception 'Memo not found.' using errcode = '42501';
  end if;
  select * into v_version from public.memo_versions where memo_id = p_memo_id and version = v_memo.current_version;
  if btrim(coalesce(p_subject, '')) = '' then
    raise exception 'A Memo needs a subject.' using errcode = '22023';
  end if;
  if btrim(coalesce(p_body, '')) = '' then
    raise exception 'A Memo needs its text.' using errcode = '22023';
  end if;
  v_hours := coalesce(p_pinned_hours, v_memo.pinned_hours);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  insert into public.memo_version_edits
    (memo_id, version_id, edited_by, old_subject, old_body, old_pdf_path, old_pdf_name, old_pinned_hours)
  values
    (p_memo_id, v_version.id, v_actor, v_version.subject, v_version.body, v_version.pdf_path, v_version.pdf_name, v_memo.pinned_hours);

  update public.memo_versions
     set subject = btrim(p_subject), body = btrim(p_body),
         pdf_path = nullif(btrim(coalesce(p_pdf_path, '')), ''), pdf_name = nullif(btrim(coalesce(p_pdf_name, '')), '')
   where id = v_version.id;

  -- The pin runs from when this Version was posted; only changed hours move it.
  update public.memos
     set edited_at = now(),
         pinned_hours = v_hours,
         pinned_until = case when v_hours <> v_memo.pinned_hours
                             then v_version.created_at + make_interval(hours => v_hours) else pinned_until end
   where id = p_memo_id;
end;
$function$;

-- New version: the next Version, signed again by everyone in the audience now.
create or replace function public.post_memo_version(
  p_memo_id uuid,
  p_subject text,
  p_body text,
  p_pdf_path text default null,
  p_pdf_name text default null,
  p_pinned_hours integer default null
) returns integer
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_memo public.memos;
  v_hours integer;
  v_next integer;
  v_version_id uuid;
  v_now timestamptz := now();
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can edit a Memo.' using errcode = '42501';
  end if;
  select * into v_memo from public.memos where id = p_memo_id for update;
  if not found then
    raise exception 'Memo not found.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_subject, '')) = '' then
    raise exception 'A Memo needs a subject.' using errcode = '22023';
  end if;
  if btrim(coalesce(p_body, '')) = '' then
    raise exception 'A Memo needs its text.' using errcode = '22023';
  end if;
  v_hours := coalesce(p_pinned_hours, v_memo.pinned_hours);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  v_next := v_memo.current_version + 1;
  insert into public.memo_versions (memo_id, version, subject, body, pdf_path, pdf_name, created_by, created_at)
  values (p_memo_id, v_next, btrim(p_subject), btrim(p_body),
          nullif(btrim(coalesce(p_pdf_path, '')), ''), nullif(btrim(coalesce(p_pdf_name, '')), ''), v_actor, v_now)
  returning id into v_version_id;

  update public.memos
     set current_version = v_next, pinned_hours = v_hours, pinned_until = v_now + make_interval(hours => v_hours)
   where id = p_memo_id;

  insert into public.memo_acknowledgements (memo_id, version_id, employee_id)
  select p_memo_id, v_version_id, e.id
    from public.employees e
   where not coalesce(e.is_deleted, false)
     and e.id <> v_memo.posted_by
     and public.memo_audience_covers(v_memo.audience_all, v_memo.audience_departments, e.id);

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select a.employee_id, v_actor, 'MEMO_POSTED', 'New Memo ' || v_memo.number, btrim(p_subject), p_memo_id::text
    from public.memo_acknowledgements a
   where a.version_id = v_version_id;

  return v_next;
end;
$function$;

-- Audience change: everyone, or a new list of departments. Newly covered people get "to sign" rows on the current
-- Version and a notification; people in a removed department lose only their unsigned rows.
create or replace function public.set_memo_audience(
  p_memo_id uuid,
  p_audience_all boolean,
  p_departments text[]
) returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_memo public.memos;
  v_departments text[];
  v_version_id uuid;
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can change who a Memo is for.' using errcode = '42501';
  end if;
  select * into v_memo from public.memos where id = p_memo_id for update;
  if not found then
    raise exception 'Memo not found.' using errcode = '42501';
  end if;

  select coalesce(array_agg(x.name order by x.name), '{}'::text[])
    into v_departments
    from (
      select distinct on (lower(btrim(d))) btrim(d) as name
        from unnest(coalesce(p_departments, '{}'::text[])) as d
       where btrim(d) <> ''
       order by lower(btrim(d)), btrim(d)
    ) x;
  if coalesce(p_audience_all, false) then
    v_departments := '{}';
  elsif cardinality(v_departments) = 0 then
    raise exception 'Pick who the Memo is for.' using errcode = '22023';
  end if;

  update public.memos
     set audience_all = coalesce(p_audience_all, false), audience_departments = v_departments
   where id = p_memo_id;

  select id into v_version_id from public.memo_versions where memo_id = p_memo_id and version = v_memo.current_version;

  -- Added: "to sign" rows on the current Version, and the notification, for people who have no row yet.
  with added as (
    insert into public.memo_acknowledgements (memo_id, version_id, employee_id)
    select p_memo_id, v_version_id, e.id
      from public.employees e
     where not coalesce(e.is_deleted, false)
       and e.id <> v_memo.posted_by
       and public.memo_audience_covers(coalesce(p_audience_all, false), v_departments, e.id)
       and not exists (
         select 1 from public.memo_acknowledgements a where a.version_id = v_version_id and a.employee_id = e.id
       )
    returning employee_id
  )
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select a.employee_id, v_actor, 'MEMO_POSTED', 'New Memo ' || v_memo.number,
         (select subject from public.memo_versions where id = v_version_id), p_memo_id::text
    from added a;

  -- Removed: only the unsigned rows of people in a department that was taken off the audience (or, when the
  -- Memo goes from everyone to named departments, of people outside them). Anyone else keeps their row, even if
  -- they changed department since the Memo was posted.
  if not coalesce(p_audience_all, false) then
    delete from public.memo_acknowledgements a
     using public.employees e
     where e.id = a.employee_id
       and a.memo_id = p_memo_id
       and a.signed_at is null
       and lower(btrim(coalesce(e.department, ''))) not in (select lower(btrim(d)) from unnest(v_departments) as d)
       and (
         v_memo.audience_all
         or lower(btrim(coalesce(e.department, ''))) in (
              select lower(btrim(d)) from unnest(coalesce(v_memo.audience_departments, '{}'::text[])) as d
            )
       );
  end if;
end;
$function$;

revoke all on function public.edit_memo_small(uuid, text, text, text, text, integer) from public, anon;
grant execute on function public.edit_memo_small(uuid, text, text, text, text, integer) to authenticated;
revoke all on function public.post_memo_version(uuid, text, text, text, text, integer) from public, anon;
grant execute on function public.post_memo_version(uuid, text, text, text, text, integer) to authenticated;
revoke all on function public.set_memo_audience(uuid, boolean, text[]) from public, anon;
grant execute on function public.set_memo_audience(uuid, boolean, text[]) to authenticated;
