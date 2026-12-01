-- ==============================================================================
-- 20261229190000_bug_reports_server_checks.sql
--
-- Bug Reports: the server refuses what the "Report a bug" button already
-- refuses (spec #1302, ticket #1303; tracker
-- docs/release-notes-bug-reports-e2e-tracker-2026-12-01.md, items A1-A5).
-- The button blocked these, so only the API (or an older client) could get them
-- through.
--
-- WHAT CHANGES
-- - A1 / A2: a report or a note made only of spaces, tabs and newlines is empty.
--   `btrim()` strips spaces only, so "\n\t" used to pass. One helper,
--   `bug_report_trim`, strips the same characters JavaScript's `trim()` does
--   (the button's own test), and is used by `submit_bug_report`,
--   `add_bug_report_note` and the table's check.
-- - A3: `submit_bug_report` caps the report at 10000 characters, the Page at
--   2000 and Browser / Version / Environment at 500 each, with a plain message.
--   The button's box gets the same `maxLength`.
-- - A4: `set_bug_report_resolved` refuses a null value. It used to reopen the
--   report without writing a "reopened" line, so the status and the thread
--   disagreed.
-- - A5: `submit_bug_report` requires each attachment path to be
--   `<employee id>/<uuid>.<ext>`, with no "..", and the file to exist in the
--   `bug-reports` bucket. The extension is optional (the button uploads a file
--   such as "Makefile" as `<employee id>/<uuid>`), so no live client breaks.
--
-- ONE DATA REPAIR
-- A report whose text is only whitespace (staging has one, from the E2E sweep)
-- would fail the new check on its next update (ticking it Resolved, say), so
-- its text becomes "(no text)" first. Nothing else is rewritten, and the update
-- matches no row where no such report exists.
--
-- SAFE TO RUN AT ANY TIME, against a live frontend of any version: same
-- function signatures and grants (create or replace), one new pure text helper,
-- the old check swapped for the new one in the same transaction. Stricter on
-- what it accepts; the button never sends what it now refuses (the one
-- exception, a Page over 2000 characters, is cut to 2000 by the button in the
-- same change). Idempotent.
-- ==============================================================================

-- What counts as whitespace: the characters JavaScript's trim() strips, written
-- out so it does not depend on the database locale.
create or replace function public.bug_report_trim(p_text text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select pg_catalog.btrim(
    p_text,
    E' \t\n\r\f\u000b                 　﻿'
  );
$$;

-- A report that is only whitespace would fail the new check on its next update.
update public.bug_reports
   set description = '(no text)'
 where length(public.bug_report_trim(description)) = 0;

alter table public.bug_reports drop constraint if exists bug_reports_description_check;
alter table public.bug_reports drop constraint if exists bug_reports_description_not_blank;
alter table public.bug_reports
  add constraint bug_reports_description_not_blank
  check (length(public.bug_report_trim(description)) > 0);

create or replace function public.submit_bug_report(
  p_description text,
  p_attachments jsonb default '[]'::jsonb,
  p_page_url text default null,
  p_user_agent text default null,
  p_app_version text default null,
  p_environment text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reporter uuid;
  v_description text := public.bug_report_trim(coalesce(p_description, ''));
  v_attachments jsonb := coalesce(p_attachments, '[]'::jsonb);
  v_id uuid;
begin
  v_reporter := get_employee_id();
  if v_reporter is null then
    raise exception 'Not signed in as a recognized employee.';
  end if;

  if length(v_description) = 0 then
    raise exception 'Describe the bug before sending.';
  end if;
  if length(v_description) > 10000 then
    raise exception 'Keep a report under 10000 characters.';
  end if;
  if length(coalesce(p_page_url, '')) > 2000 then
    raise exception 'The page address is too long (2000 characters at most).';
  end if;
  if length(coalesce(p_user_agent, '')) > 500 then
    raise exception 'The browser text is too long (500 characters at most).';
  end if;
  if length(coalesce(p_app_version, '')) > 500 then
    raise exception 'The version text is too long (500 characters at most).';
  end if;
  if length(coalesce(p_environment, '')) > 500 then
    raise exception 'The environment text is too long (500 characters at most).';
  end if;

  if jsonb_typeof(v_attachments) <> 'array' then
    raise exception 'Attachments must be a list.';
  end if;
  if jsonb_array_length(v_attachments) > 5 then
    raise exception 'At most 5 attachments.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where coalesce(a->>'path', '') not like v_reporter::text || '/%'
  ) then
    raise exception 'Attachment is not one of your uploads.';
  end if;
  -- <employee id>/<uuid>.<ext>; the extension may be missing or empty, as the
  -- button builds it from the file's name.
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where a->>'path' like '%..%'
       or a->>'path' !~ ('^' || v_reporter::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]*)?$')
  ) then
    raise exception 'Attachment path is not valid.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'bug-reports'
        and o.name = a->>'path'
    )
  ) then
    raise exception 'An attached file could not be found. Attach it again and resend.';
  end if;

  insert into bug_reports (reporter_id, description, attachments, page_url, user_agent, app_version, environment)
  values (v_reporter, v_description, v_attachments, p_page_url, p_user_agent, p_app_version, p_environment)
  returning id into v_id;

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, v_reporter, 'BUG_REPORT_SUBMITTED', 'New bug report',
         left(split_part(v_description, E'\n', 1), 140), v_id::text
  from employees e
  where (e.is_super_admin or e.has_bug_report_access)
    and not coalesce(e.is_deleted, false)
    and e.id <> v_reporter;

  return v_id;
end;
$$;

grant execute on function public.submit_bug_report(text, jsonb, text, text, text, text) to authenticated;

create or replace function public.add_bug_report_note(p_report_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := get_employee_id();
  v_reporter uuid;
  v_body text := public.bug_report_trim(coalesce(p_body, ''));
  v_id uuid;
begin
  if v_me is null then
    raise exception 'Not signed in as a recognized employee.';
  end if;

  select reporter_id into v_reporter from bug_reports where id = p_report_id;
  if not found then
    raise exception 'Bug report not found.';
  end if;
  if v_reporter <> v_me and not can_read_bug_reports() then
    raise exception 'You cannot write on this bug report.';
  end if;

  if length(v_body) = 0 then
    raise exception 'Write something before sending.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'Keep a note under 4000 characters.';
  end if;

  insert into bug_report_notes (report_id, author_id, kind, body)
  values (p_report_id, v_me, 'note', v_body)
  returning id into v_id;

  if v_me = v_reporter then
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'BUG_REPORT_NOTE', 'Reply on a bug report',
           left(split_part(v_body, E'\n', 1), 140), p_report_id::text
    from employees e
    where (e.is_super_admin or e.has_bug_report_access)
      and not coalesce(e.is_deleted, false)
      and e.id <> v_me;
  else
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'BUG_REPORT_NOTE', 'Note on your bug report',
           left(split_part(v_body, E'\n', 1), 140), p_report_id::text
    from employees e
    where e.id = v_reporter
      and not coalesce(e.is_deleted, false);
  end if;

  return v_id;
end;
$$;

grant execute on function public.add_bug_report_note(uuid, text) to authenticated;

create or replace function public.set_bug_report_resolved(p_id uuid, p_resolved boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_resolved boolean;
begin
  if not can_read_bug_reports() then
    raise exception 'You do not have Bug Reports access.';
  end if;

  if p_resolved is null then
    raise exception 'Say resolved or not.';
  end if;

  select resolved_at is not null into v_was_resolved from bug_reports where id = p_id for update;
  if not found then
    raise exception 'Bug report not found.';
  end if;

  update bug_reports set
    resolved_at = case when p_resolved then coalesce(resolved_at, now()) end,
    resolved_by = case when p_resolved then coalesce(resolved_by, get_employee_id()) end
  where id = p_id;

  if p_resolved <> v_was_resolved then
    insert into bug_report_notes (report_id, author_id, kind)
    values (p_id, get_employee_id(), case when p_resolved then 'resolved' else 'reopened' end);
  end if;
end;
$$;

grant execute on function public.set_bug_report_resolved(uuid, boolean) to authenticated;
