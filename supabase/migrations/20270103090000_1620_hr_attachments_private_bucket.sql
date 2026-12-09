-- 20270103090000_1620_hr_attachments_private_bucket.sql
-- #1620 (spec #1587): attachments on leave, offset, undertime and overtime applications (medical
-- certificates and the like) stop being public Cloudinary links.
--
--   * Private bucket `hr-attachments` (100 MB a file, any type). Files sit under the applicant's employee id:
--     `<employee id>/<uuid>-<file name>`. The row stores { path, bucket, name, type, bytes }, never a link; the
--     app mints a short-lived signed link each time a file is opened.
--   * Read: the applicant, plus whoever can read an application that lists the file. That is the record's own
--     read rule, borrowed rather than copied: hr_attachment_readable() runs as the caller (not security
--     definer), so the table policies decide (the employee, their head, HR / leave managers / Super Admin).
--   * Add: the applicant, or HR / leave managers / Super Admin filing on someone's behalf (the folder is the
--     applicant's id). No update or delete policy: a file is never changed or removed from the browser.
--   * GIN indexes so "which application lists this file" is a lookup, not a scan.
-- Existing Cloudinary files are copied by scripts/copy-hr-attachments-to-private.mjs (dry run by default).
-- Safe to run twice.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hr-attachments', 'hr-attachments', false, 104857600, null)
on conflict (id) do update
  set public = false, file_size_limit = 104857600, allowed_mime_types = null;

create index if not exists offset_leaves_attachments_gin on public.offset_leaves using gin (attachments jsonb_path_ops);
create index if not exists sil_leaves_attachments_gin on public.sil_leaves using gin (attachments jsonb_path_ops);
create index if not exists lwop_leaves_attachments_gin on public.lwop_leaves using gin (attachments jsonb_path_ops);
create index if not exists overtime_requests_attachments_gin on public.overtime_requests using gin (attachments jsonb_path_ops);
create index if not exists undertime_requests_attachments_gin on public.undertime_requests using gin (attachments jsonb_path_ops);

-- Whether the caller may open this file. Invoker rights on purpose: each exists() below is filtered by the
-- application table's own read policy for the caller.
create or replace function public.hr_attachment_readable(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, storage
as $$
  select public.get_employee_id() is not null
    and (
      (storage.foldername(p_name))[1] = public.get_employee_id()::text
      or exists (select 1 from public.offset_leaves r where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
      or exists (select 1 from public.sil_leaves r where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
      or exists (select 1 from public.lwop_leaves r where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
      or exists (select 1 from public.overtime_requests r where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
      or exists (select 1 from public.undertime_requests r where r.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)))
    );
$$;

-- Whether the caller may add a file under this folder: their own, or HR filing for someone.
create or replace function public.hr_attachment_writable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public, storage
as $$
  select public.get_employee_id() is not null
    and (
      (storage.foldername(p_name))[1] = public.get_employee_id()::text
      or exists (
        select 1 from public.employees e
         where e.id = public.get_employee_id()
           and (e.is_hr or e.is_super_admin or e.can_manage_leaves)
      )
    );
$$;

revoke all on function public.hr_attachment_readable(text) from public, anon;
revoke all on function public.hr_attachment_writable(text) from public, anon;
grant execute on function public.hr_attachment_readable(text) to authenticated;
grant execute on function public.hr_attachment_writable(text) to authenticated;

drop policy if exists "hr_attachments_insert" on storage.objects;
create policy "hr_attachments_insert"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'hr-attachments'
  and public.hr_attachment_writable(name)
);

drop policy if exists "hr_attachments_select" on storage.objects;
create policy "hr_attachments_select"
on storage.objects for select
to authenticated
using (
  bucket_id = 'hr-attachments'
  and public.hr_attachment_readable(name)
);
