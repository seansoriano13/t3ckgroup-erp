-- ==============================================================================
-- 20270119100000_1841_company_forms.sql
--
-- #1841 (spec #1838): one list of company forms, on the Forms tab of the Files page.
-- New tables, functions, a private bucket and their policies only; nothing that exists changes. Safe to run twice:
-- the seeded rows are inserted once and never written over, so HR's later edits stay.
--
--   company_forms           one row per form: name, code, revision, department, the current blank file.
--                           print_key names the printed form (TG_FORMS in src/lib/pdf/formCodes.js) that
--                           takes its code and revision from the row (#1843). Never changed by the app.
--   company_form_revisions  what a new revision replaced: code, revision, file and the dates it was used.
--   company_form_events     the history lines (ADR 0061), also written to the Activity Log.
--   company-forms bucket    the blank files. Private.
--
--   add_company_form(), edit_company_form(), new_company_form_revision(), retire_company_form()
--                           the only way to change the list. HR and Super Admin only (is_hr / is_super_admin).
--                           The tables take no direct write from the app, and nothing is hard-deleted.
--
-- Everyone signed in reads the forms that are not retired and opens their current file. Retired forms, earlier
-- revisions, their files and the history are for HR and Super Admin.
-- ==============================================================================

create table if not exists public.company_forms (
  id uuid primary key default gen_random_uuid(),
  print_key text unique,
  name text not null check (btrim(name) <> ''),
  code text,
  revision text,
  department text,
  file_path text,
  file_name text,
  revision_since timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references public.employees(id) on delete set null,
  retired_at timestamptz,
  retired_by uuid references public.employees(id) on delete set null
);

create table if not exists public.company_form_revisions (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references public.company_forms(id) on delete cascade,
  code text,
  revision text,
  file_path text,
  file_name text,
  used_from timestamptz,
  used_until timestamptz not null default now(),
  replaced_by uuid references public.employees(id) on delete set null
);

create table if not exists public.company_form_events (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references public.company_forms(id) on delete cascade,
  actor_id uuid references public.employees(id) on delete set null,
  action text not null check (action in ('ADDED', 'EDITED', 'NEW_REVISION', 'RETIRED')),
  line text not null,
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists company_form_revisions_form_idx on public.company_form_revisions (form_id, used_until desc);
create index if not exists company_form_events_form_idx on public.company_form_events (form_id, created_at desc);
create index if not exists company_forms_file_path_idx on public.company_forms (file_path) where file_path is not null;

comment on table public.company_forms is
  'Company forms (#1841). Never hard-deleted: retired_at takes a form off the list. Written only through its functions.';
comment on column public.company_forms.print_key is
  'The printed form that takes its code and revision from this row (key of TG_FORMS). Null for a form the app does not print.';

-- The forms the app prints today, with their present codes and departments.
insert into public.company_forms (print_key, name, code, department)
values
  ('ipas', 'IPAS', null, 'Purchasing'),
  ('canvass', 'Canvass', null, 'Purchasing'),
  ('s0Evaluation', 'S0 Evaluation', null, 'Purchasing'),
  ('transmittal', 'Transmittal Form', 'TG03', 'Purchasing'),
  ('tsr', 'Technical Service Report', null, 'Technical'),
  ('leave', 'Leave Request', 'TG-11', 'Human resources'),
  ('overtime', 'Overtime Request', 'TG-12', 'Human resources'),
  ('undertime', 'Undertime Request', 'TG-13', 'Human resources'),
  ('memo', 'Memo', null, 'Human resources')
on conflict (print_key) do nothing;

create or replace function public.company_form_is_keeper()
returns boolean
language sql
stable
security definer
set search_path to public, pg_temp
as $function$
  select coalesce(public.is_hr(), false) or coalesce(public.is_super_admin(), false);
$function$;

-- Writes one history line, to the form's own history and to the Activity Log. Called by the functions below only.
create or replace function public.company_form_log(p_form_id uuid, p_action text, p_line text, p_changes jsonb)
returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_name text := coalesce((select e.name from public.employees e where e.id = v_actor), 'Someone');
begin
  insert into public.company_form_events (form_id, actor_id, action, line, changes)
  values (p_form_id, v_actor, p_action, p_line, p_changes);

  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (v_actor, 'SYSTEM', 'COMPANY_FORM', p_form_id::text, v_name || ' ' || p_line,
          jsonb_build_object('action', p_action, 'changes', p_changes));
end;
$function$;

create or replace function public.add_company_form(
  p_name text,
  p_code text default null,
  p_revision text default null,
  p_department text default null,
  p_file_path text default null,
  p_file_name text default null
) returns uuid
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_name text := btrim(coalesce(p_name, ''));
  v_code text := nullif(btrim(p_code), '');
  v_revision text := nullif(btrim(p_revision), '');
  v_department text := nullif(btrim(p_department), '');
  v_path text := nullif(btrim(p_file_path), '');
  v_file text := nullif(btrim(p_file_name), '');
  v_id uuid;
begin
  if v_actor is null or not public.company_form_is_keeper() then
    raise exception 'Only HR and Super Admin can change the forms list.' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'A form needs a name.' using errcode = '22023';
  end if;
  if (v_path is null) <> (v_file is null) then
    raise exception 'The file did not upload properly. Pick it again.' using errcode = '22023';
  end if;

  insert into public.company_forms (name, code, revision, department, file_path, file_name, revision_since, created_by)
  values (v_name, v_code, v_revision, v_department, v_path, v_file, now(), v_actor)
  returning id into v_id;

  perform public.company_form_log(
    v_id, 'ADDED',
    format('added the form “%s” (code %s, revision %s, department %s, file %s).',
           v_name, coalesce(v_code, 'Not set'), coalesce(v_revision, 'Not set'),
           coalesce(v_department, 'Not set'), coalesce(v_file, 'Not set')),
    jsonb_build_object('name', v_name, 'code', v_code, 'revision', v_revision, 'department', v_department, 'file', v_file));
  return v_id;
end;
$function$;

-- Corrects a form's details. The file is changed by a new revision, never here.
create or replace function public.edit_company_form(
  p_form_id uuid,
  p_name text,
  p_code text default null,
  p_revision text default null,
  p_department text default null
) returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_form public.company_forms;
  v_name text := btrim(coalesce(p_name, ''));
  v_code text := nullif(btrim(p_code), '');
  v_revision text := nullif(btrim(p_revision), '');
  v_department text := nullif(btrim(p_department), '');
  v_parts text[] := '{}';
  v_changes jsonb := '{}'::jsonb;
  r record;
begin
  if public.get_employee_id() is null or not public.company_form_is_keeper() then
    raise exception 'Only HR and Super Admin can change the forms list.' using errcode = '42501';
  end if;
  select * into v_form from public.company_forms where id = p_form_id for update;
  if not found or v_form.retired_at is not null then
    raise exception 'This form is no longer on the list.' using errcode = '22023';
  end if;
  if v_name = '' then
    raise exception 'A form needs a name.' using errcode = '22023';
  end if;

  for r in
    select * from (values
      (1, 'name', v_form.name, v_name),
      (2, 'code', v_form.code, v_code),
      (3, 'revision', v_form.revision, v_revision),
      (4, 'department', v_form.department, v_department)
    ) as t(place, field, was, is_now)
    order by t.place
  loop
    if r.was is distinct from r.is_now then
      v_parts := v_parts || format('%s “%s” → “%s”', r.field, coalesce(r.was, 'Not set'), coalesce(r.is_now, 'Not set'));
      v_changes := v_changes || jsonb_build_object(r.field, jsonb_build_object('from', r.was, 'to', r.is_now));
    end if;
  end loop;
  -- Saved with nothing changed: nothing happened, so no history line.
  if cardinality(v_parts) = 0 then
    return;
  end if;

  update public.company_forms
     set name = v_name, code = v_code, revision = v_revision, department = v_department
   where id = p_form_id;

  perform public.company_form_log(
    p_form_id, 'EDITED',
    format('changed the form “%s”: %s.', v_form.name, array_to_string(v_parts, '; ')),
    v_changes);
end;
$function$;

-- Archives the current revision and puts the new one in its place, in one step.
create or replace function public.new_company_form_revision(
  p_form_id uuid,
  p_revision text default null,
  p_file_path text default null,
  p_file_name text default null
) returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_form public.company_forms;
  v_revision text := nullif(btrim(p_revision), '');
  v_path text := nullif(btrim(p_file_path), '');
  v_file text := nullif(btrim(p_file_name), '');
begin
  if v_actor is null or not public.company_form_is_keeper() then
    raise exception 'Only HR and Super Admin can change the forms list.' using errcode = '42501';
  end if;
  select * into v_form from public.company_forms where id = p_form_id for update;
  if not found or v_form.retired_at is not null then
    raise exception 'This form is no longer on the list.' using errcode = '22023';
  end if;
  if (v_path is null) <> (v_file is null) then
    raise exception 'The file did not upload properly. Pick it again.' using errcode = '22023';
  end if;
  if v_path is null and v_revision is null then
    raise exception 'A new revision needs its file or its revision number.' using errcode = '22023';
  end if;

  -- A form that had neither a file nor a revision has nothing to keep.
  if v_form.file_path is not null or v_form.revision is not null then
    insert into public.company_form_revisions (form_id, code, revision, file_path, file_name, used_from, used_until, replaced_by)
    values (p_form_id, v_form.code, v_form.revision, v_form.file_path, v_form.file_name, v_form.revision_since, now(), v_actor);
  end if;

  update public.company_forms
     set revision = v_revision, file_path = v_path, file_name = v_file, revision_since = now()
   where id = p_form_id;

  perform public.company_form_log(
    p_form_id, 'NEW_REVISION',
    format('put up a new revision of “%s”: revision “%s” → “%s”; file “%s” → “%s”.',
           v_form.name, coalesce(v_form.revision, 'Not set'), coalesce(v_revision, 'Not set'),
           coalesce(v_form.file_name, 'Not set'), coalesce(v_file, 'Not set')),
    jsonb_build_object(
      'revision', jsonb_build_object('from', v_form.revision, 'to', v_revision),
      'file', jsonb_build_object('from', v_form.file_name, 'to', v_file)));
end;
$function$;

create or replace function public.retire_company_form(p_form_id uuid)
returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_form public.company_forms;
begin
  if v_actor is null or not public.company_form_is_keeper() then
    raise exception 'Only HR and Super Admin can change the forms list.' using errcode = '42501';
  end if;
  select * into v_form from public.company_forms where id = p_form_id for update;
  if not found or v_form.retired_at is not null then
    raise exception 'This form is no longer on the list.' using errcode = '22023';
  end if;

  update public.company_forms set retired_at = now(), retired_by = v_actor where id = p_form_id;

  perform public.company_form_log(
    p_form_id, 'RETIRED',
    format('retired the form “%s”.', v_form.name),
    jsonb_build_object('code', v_form.code, 'revision', v_form.revision));
end;
$function$;

revoke all on function public.company_form_log(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.company_form_is_keeper() from public, anon;
grant execute on function public.company_form_is_keeper() to authenticated;
revoke all on function public.add_company_form(text, text, text, text, text, text) from public, anon;
grant execute on function public.add_company_form(text, text, text, text, text, text) to authenticated;
revoke all on function public.edit_company_form(uuid, text, text, text, text) from public, anon;
grant execute on function public.edit_company_form(uuid, text, text, text, text) to authenticated;
revoke all on function public.new_company_form_revision(uuid, text, text, text) from public, anon;
grant execute on function public.new_company_form_revision(uuid, text, text, text) to authenticated;
revoke all on function public.retire_company_form(uuid) from public, anon;
grant execute on function public.retire_company_form(uuid) to authenticated;

alter table public.company_forms enable row level security;
alter table public.company_form_revisions enable row level security;
alter table public.company_form_events enable row level security;

-- Read only. Writes go through the functions above, which own the history line.
revoke all on table public.company_forms, public.company_form_revisions, public.company_form_events from anon, authenticated;
grant select on table public.company_forms, public.company_form_revisions, public.company_form_events to authenticated;

drop policy if exists "company_forms_select" on public.company_forms;
create policy "company_forms_select"
on public.company_forms for select
to authenticated
using (
  (retired_at is null and (select public.get_employee_id()) is not null)
  or (select public.company_form_is_keeper())
);

drop policy if exists "company_form_revisions_select" on public.company_form_revisions;
create policy "company_form_revisions_select"
on public.company_form_revisions for select
to authenticated
using ((select public.company_form_is_keeper()));

drop policy if exists "company_form_events_select" on public.company_form_events;
create policy "company_form_events_select"
on public.company_form_events for select
to authenticated
using ((select public.company_form_is_keeper()));

insert into storage.buckets (id, name, public, file_size_limit)
values ('company-forms', 'company-forms', false, 104857600)
on conflict (id) do update set public = false, file_size_limit = 104857600;

-- Whether a file is the current one of a form on the list. Runs as the caller, so the table's read rule applies.
create or replace function public.company_form_file_is_current(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, storage
as $$
  select exists (
    select 1 from public.company_forms f
     where f.file_path = p_name and f.retired_at is null
  );
$$;

revoke all on function public.company_form_file_is_current(text) from public, anon;
grant execute on function public.company_form_file_is_current(text) to authenticated;

-- No update or delete policy: a file, once up, is kept as it is.
drop policy if exists "company_forms_files_insert" on storage.objects;
create policy "company_forms_files_insert"
on storage.objects for insert
to authenticated
with check (bucket_id = 'company-forms' and public.company_form_is_keeper());

drop policy if exists "company_forms_files_select" on storage.objects;
create policy "company_forms_files_select"
on storage.objects for select
to authenticated
using (
  bucket_id = 'company-forms'
  and (public.company_form_is_keeper() or public.company_form_file_is_current(name))
);

notify pgrst, 'reload schema';
