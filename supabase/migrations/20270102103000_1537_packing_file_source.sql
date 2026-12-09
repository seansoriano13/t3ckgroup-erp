-- #1537 (spec #1534): remember which IPAS file a Packing List file was copied from.
--
-- "Use this file" copies an IPAS file into the slip. The suggestion used to read "Added" by file name,
-- so a hand-uploaded file with the same name hid it. A nullable source column fixes that: the suggestion
-- is "Added" only when a slip file names it as its source. No foreign key on purpose: the guard trigger
-- refuses any update, and a set-null cascade would be one.
--
-- The attach RPC takes an optional p_source_file_id. The old 5-argument version is dropped so a named-
-- argument call stays unambiguous. Safe to run twice.

alter table public.transmittal_packing_files
  add column if not exists source_ipas_document_file_id uuid;

comment on column public.transmittal_packing_files.source_ipas_document_file_id is
  '#1537: the ipas_document_files row this file was copied from by Use this file; null for a hand-uploaded file.';

create index if not exists transmittal_packing_files_source_idx
  on public.transmittal_packing_files (source_ipas_document_file_id)
  where source_ipas_document_file_id is not null;

drop function if exists public.transmittal_attach_packing_file(uuid, text, text, text, bigint);

create or replace function public.transmittal_attach_packing_file(
  p_transmittal_id uuid,
  p_path text,
  p_file_name text,
  p_mime text,
  p_size bigint,
  p_source_file_id uuid default null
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

  insert into public.transmittal_packing_files
    (transmittal_id, storage_path, file_name, mime_type, size_bytes, added_by, source_ipas_document_file_id)
  values (p_transmittal_id, p_path, coalesce(nullif(btrim(p_file_name), ''), 'file'), p_mime, p_size, v_actor, p_source_file_id)
  returning id into v_id;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'packing_file_added',
    jsonb_build_object('file_name', p_file_name));

  return jsonb_build_object('id', v_id, 'transmittal_id', p_transmittal_id);
end;
$$;

comment on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint, uuid) is
  '#1535/#1537: records a Packing List file (PDF/JPG/PNG, 50 MB or less) uploaded for a Transmittal, with the IPAS file it was copied from when there is one. Preparer, Purchasing access or Warehouse list; refused on a closed or cancelled slip.';

revoke all on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint, uuid) from public, anon;
grant execute on function public.transmittal_attach_packing_file(uuid, text, text, text, bigint, uuid) to authenticated;
