-- 20270102100000_1535_transmittal_packing_files.sql
-- #1535 (spec #1534): a Transmittal holds the supplier's Packing List as files.
--
--   * Private bucket `transmittal-packing-lists` (PDF, JPG, PNG; 50 MB a file) and table
--     `transmittal_packing_files`. Not stage evidence (pms_evidence): these belong to the slip, any state
--     but closed or cancelled.
--   * Read: whoever reads the slip (transmittal_can_read). Add or remove any file: the preparer, Purchasing
--     access, or the Warehouse list, while the slip is not closed or cancelled.
--   * Writes only through transmittal_attach_packing_file / transmittal_remove_packing_file; a trigger
--     refuses any change on a closed or cancelled slip, whoever asks.
-- Safe to run twice.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('transmittal-packing-lists', 'transmittal-packing-lists', false, 52428800,
        array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false, file_size_limit = 52428800,
      allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png'];

create table if not exists public.transmittal_packing_files (
  id uuid primary key default gen_random_uuid(),
  transmittal_id uuid not null references public.transmittals(id),
  storage_path text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null,
  added_by uuid references public.employees(id),
  created_at timestamptz not null default now(),
  constraint transmittal_packing_files_path_key unique (storage_path),
  constraint transmittal_packing_files_mime_chk check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  constraint transmittal_packing_files_size_chk check (size_bytes > 0 and size_bytes <= 52428800),
  constraint transmittal_packing_files_name_chk check (length(btrim(file_name)) > 0)
);

comment on table public.transmittal_packing_files is
  '#1535 (spec #1534): the supplier''s Packing List on a Transmittal, as PDF/JPG/PNG files in the private transmittal-packing-lists bucket. Added or removed until the slip is closed or cancelled; never updated.';

create index if not exists transmittal_packing_files_slip_idx
  on public.transmittal_packing_files (transmittal_id, created_at);
create index if not exists transmittal_packing_files_added_by_idx
  on public.transmittal_packing_files (added_by);

-- Whether the caller may add or remove files on this slip (role only; the state is checked apart).
create or replace function public._transmittal_packing_editor(p_transmittal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.has_purchasing_access(), false)
    or public.transmittal_on_list('transmittal_warehouse')
    or exists (
      select 1 from public.transmittals t
       where t.id = p_transmittal_id
         and t.prepared_by = public.get_employee_id()
    );
$$;

-- Role and state together: the storage policies' question.
create or replace function public._transmittal_packing_open_editor(p_transmittal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.get_employee_id() is not null
     and public._transmittal_packing_editor(p_transmittal_id)
     and exists (
       select 1 from public.transmittals t
        where t.id = p_transmittal_id and t.state not in ('closed', 'cancelled')
     );
$$;

create or replace function public._transmittal_packing_slip_id(p_name text)
returns uuid
language plpgsql
stable
set search_path = public, storage
as $$
begin
  return (storage.foldername(p_name))[1]::uuid;
exception when others then
  return null;
end;
$$;

revoke all on function public._transmittal_packing_editor(uuid) from public, anon;
revoke all on function public._transmittal_packing_open_editor(uuid) from public, anon;
revoke all on function public._transmittal_packing_slip_id(text) from public, anon;
grant execute on function public._transmittal_packing_editor(uuid) to authenticated;
grant execute on function public._transmittal_packing_open_editor(uuid) to authenticated;
grant execute on function public._transmittal_packing_slip_id(text) to authenticated;

-- A file is added or removed, never changed; not on a closed or cancelled slip.
create or replace function public.transmittal_packing_files_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_state text;
  v_number text;
begin
  if tg_op = 'UPDATE' then
    raise exception 'transmittal_packing_files: a file is added or removed, never changed' using errcode = '42501';
  end if;

  select t.state, t.number into v_state, v_number
    from public.transmittals t
   where t.id = coalesce(new.transmittal_id, old.transmittal_id);

  if v_state in ('closed', 'cancelled') then
    raise exception 'transmittal: % is closed or cancelled; its Packing List files can''t change', v_number
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists transmittal_packing_files_guard on public.transmittal_packing_files;
create trigger transmittal_packing_files_guard
  before insert or update or delete on public.transmittal_packing_files
  for each row execute function public.transmittal_packing_files_guard();

alter table public.transmittal_packing_files enable row level security;

drop policy if exists transmittal_packing_files_read on public.transmittal_packing_files;
create policy transmittal_packing_files_read on public.transmittal_packing_files
  for select to authenticated
  using (public.transmittal_can_read(transmittal_id));

revoke insert, update, delete, truncate on public.transmittal_packing_files from anon, authenticated;

-- Storage: readers of the slip read; editors add and remove while the slip is open.
drop policy if exists "transmittal_packing_insert_editors" on storage.objects;
create policy "transmittal_packing_insert_editors"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'transmittal-packing-lists'
  and public._transmittal_packing_slip_id(name) is not null
  and public._transmittal_packing_open_editor(public._transmittal_packing_slip_id(name))
);

drop policy if exists "transmittal_packing_select_readers" on storage.objects;
create policy "transmittal_packing_select_readers"
on storage.objects for select
to authenticated
using (
  bucket_id = 'transmittal-packing-lists'
  and public._transmittal_packing_slip_id(name) is not null
  and public.transmittal_can_read(public._transmittal_packing_slip_id(name))
);

drop policy if exists "transmittal_packing_delete_editors" on storage.objects;
create policy "transmittal_packing_delete_editors"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'transmittal-packing-lists'
  and public._transmittal_packing_slip_id(name) is not null
  and public._transmittal_packing_open_editor(public._transmittal_packing_slip_id(name))
);

-- RPCs
create or replace function public.transmittal_attach_packing_file(
  p_transmittal_id uuid,
  p_path text,
  p_file_name text,
  p_mime text,
  p_size bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_id uuid;
begin
  if v_actor is null then
    raise exception 'transmittal_attach_packing_file: not signed in' using errcode = '42501';
  end if;
  select * into v_row from public.transmittals t where t.id = p_transmittal_id;
  if not found then
    raise exception 'transmittal_attach_packing_file: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not public._transmittal_packing_editor(p_transmittal_id) then
    raise exception 'transmittal_attach_packing_file: only the preparer, Purchasing or the Warehouse add Packing List files'
      using errcode = '42501';
  end if;
  if v_row.state in ('closed', 'cancelled') then
    raise exception 'transmittal_attach_packing_file: % is closed or cancelled; its Packing List files can''t change', v_row.number
      using errcode = '42501';
  end if;
  if p_mime is null or p_mime not in ('application/pdf', 'image/jpeg', 'image/png') then
    raise exception 'transmittal_attach_packing_file: a Packing List file is a PDF, JPG or PNG' using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 or p_size > 52428800 then
    raise exception 'transmittal_attach_packing_file: a file is 50 MB or less' using errcode = '22023';
  end if;
  if p_path is null or public._transmittal_packing_slip_id(p_path) is distinct from p_transmittal_id then
    raise exception 'transmittal_attach_packing_file: that file isn''t stored for this Transmittal' using errcode = '22023';
  end if;

  insert into public.transmittal_packing_files (transmittal_id, storage_path, file_name, mime_type, size_bytes, added_by)
  values (p_transmittal_id, p_path, coalesce(nullif(btrim(p_file_name), ''), 'file'), p_mime, p_size, v_actor)
  returning id into v_id;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'packing_file_added',
    jsonb_build_object('file_name', p_file_name));

  return jsonb_build_object('id', v_id, 'transmittal_id', p_transmittal_id);
end;
$$;

comment on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint) is
  '#1535: records a Packing List file (PDF/JPG/PNG, 50 MB or less) uploaded for a Transmittal. Preparer, Purchasing access or Warehouse list; refused on a closed or cancelled slip.';

revoke all on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint) from public, anon;
grant execute on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint) to authenticated;

-- The client removes the stored file first (the storage policy needs no row), then calls this.
create or replace function public.transmittal_remove_packing_file(p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_file public.transmittal_packing_files;
  v_state text;
  v_number text;
begin
  if v_actor is null then
    raise exception 'transmittal_remove_packing_file: not signed in' using errcode = '42501';
  end if;
  select * into v_file from public.transmittal_packing_files f where f.id = p_file_id for update;
  if not found then
    raise exception 'transmittal_remove_packing_file: that file doesn''t exist' using errcode = '22023';
  end if;
  if not public._transmittal_packing_editor(v_file.transmittal_id) then
    raise exception 'transmittal_remove_packing_file: only the preparer, Purchasing or the Warehouse remove Packing List files'
      using errcode = '42501';
  end if;
  select t.state, t.number into v_state, v_number from public.transmittals t where t.id = v_file.transmittal_id;
  if v_state in ('closed', 'cancelled') then
    raise exception 'transmittal_remove_packing_file: % is closed or cancelled; its Packing List files can''t change', v_number
      using errcode = '42501';
  end if;

  delete from public.transmittal_packing_files where id = p_file_id;

  perform public._transmittal_event(v_file.transmittal_id, v_actor, 'packing_file_removed',
    jsonb_build_object('file_name', v_file.file_name));

  return jsonb_build_object('id', p_file_id, 'storage_path', v_file.storage_path);
end;
$$;

comment on function public.transmittal_remove_packing_file(uuid) is
  '#1535: removes a Packing List file, whoever added it. Preparer, Purchasing access or Warehouse list; refused on a closed or cancelled slip.';

revoke all on function public.transmittal_remove_packing_file(uuid) from public, anon;
grant execute on function public.transmittal_remove_packing_file(uuid) to authenticated;
