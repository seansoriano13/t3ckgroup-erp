-- ==============================================================================
-- 20270106090000_memo_documents.sql
--
-- A Memo is a document HR uploads (Word or PDF). Safe to run twice, and safe beside the old app.
--
--   memo_versions.body        may be blank when the Version has a file; older Memos keep their typed text.
--   memo_versions.pdf_path / pdf_name   now hold the Memo's document, Word (.docx) or PDF. The names stay.
--   memo-pdfs bucket          also takes Word (.docx) files.
--   post_memo(), edit_memo_small(), post_memo_version()   same arguments; a file can stand in for the text.
--   memo_signing_list(memo)   who was asked to sign the current Version and who did, for anyone who may read
--                             the Memo. The signature itself is sent to HR and Super Admin only: the table's
--                             own read rule is unchanged.
-- ==============================================================================

alter table public.memo_versions drop constraint if exists memo_versions_body_check;
alter table public.memo_versions add constraint memo_versions_body_check
  check (btrim(body) <> '' or pdf_path is not null);

comment on column public.memo_versions.pdf_path is
  'The Memo''s document in the memo-pdfs bucket: Word (.docx) or PDF.';

update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
   ]
 where id = 'memo-pdfs';

create or replace function public.post_memo(
  p_subject text,
  p_body text,
  p_audience_all boolean,
  p_departments text[],
  p_pinned_hours integer default null,
  p_pdf_path text default null,
  p_pdf_name text default null
) returns uuid
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_year integer := extract(year from (now() at time zone 'Asia/Manila'))::integer;
  v_count integer;
  v_hours integer;
  v_departments text[];
  v_memo_id uuid;
  v_version_id uuid;
  v_number text;
  v_posted timestamptz := now();
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can post a Memo.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_subject, '')) = '' then
    raise exception 'A Memo needs a subject.' using errcode = '22023';
  end if;
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' then
    raise exception 'A Memo needs its document.' using errcode = '22023';
  end if;

  -- Department names, trimmed and without repeats (capitals ignored).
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

  v_hours := coalesce(p_pinned_hours, (select s.default_pinned_hours from public.memo_settings s where s.id = 1), 24);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  insert into public.memo_number_counters as c (year, last_number)
  values (v_year, 1)
  on conflict (year) do update set last_number = c.last_number + 1
  returning c.last_number into v_count;
  v_number := format('HR-%s-%s', v_year, lpad(v_count::text, 3, '0'));

  insert into public.memos (number, audience_all, audience_departments, pinned_hours, pinned_until, posted_by, posted_at)
  values (v_number, coalesce(p_audience_all, false), v_departments, v_hours,
          v_posted + make_interval(hours => v_hours), v_actor, v_posted)
  returning id into v_memo_id;

  insert into public.memo_versions (memo_id, version, subject, body, pdf_path, pdf_name, created_by, created_at)
  values (v_memo_id, 1, btrim(p_subject), btrim(coalesce(p_body, '')), nullif(btrim(p_pdf_path), ''), nullif(btrim(p_pdf_name), ''), v_actor, v_posted)
  returning id into v_version_id;

  -- Who must sign is fixed now: active employees in the audience, never the poster.
  insert into public.memo_acknowledgements (memo_id, version_id, employee_id)
  select v_memo_id, v_version_id, e.id
    from public.employees e
   where not coalesce(e.is_deleted, false)
     and e.id <> v_actor
     and (
       coalesce(p_audience_all, false)
       or lower(btrim(coalesce(e.department, ''))) in (select lower(btrim(d)) from unnest(v_departments) as d)
     );

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select a.employee_id, v_actor, 'MEMO_POSTED', 'New Memo ' || v_number, btrim(p_subject), v_memo_id::text
    from public.memo_acknowledgements a
   where a.version_id = v_version_id;

  return v_memo_id;
end;
$function$;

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
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' then
    raise exception 'A Memo needs its document.' using errcode = '22023';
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
     set subject = btrim(p_subject), body = btrim(coalesce(p_body, '')),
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
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' then
    raise exception 'A Memo needs its document.' using errcode = '22023';
  end if;
  v_hours := coalesce(p_pinned_hours, v_memo.pinned_hours);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  v_next := v_memo.current_version + 1;
  insert into public.memo_versions (memo_id, version, subject, body, pdf_path, pdf_name, created_by, created_at)
  values (p_memo_id, v_next, btrim(p_subject), btrim(coalesce(p_body, '')),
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

create or replace function public.memo_signing_list(p_memo_id uuid)
returns table (id uuid, employee_id uuid, name text, department text, signed_at timestamptz, signature_path text)
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_poster boolean := public.memo_is_poster();
begin
  -- The same people who may read the Memo (memos_read).
  if v_actor is null or not (
    v_poster
    or exists (select 1 from public.memo_acknowledgements a where a.memo_id = p_memo_id and a.employee_id = v_actor)
    or exists (
      select 1 from public.memos m
       where m.id = p_memo_id and public.memo_audience_covers(m.audience_all, m.audience_departments, v_actor)
    )
  ) then
    raise exception 'You cannot open this Memo.' using errcode = '42501';
  end if;

  return query
    select a.id, a.employee_id, e.name::text, e.department::text, a.signed_at,
           case when v_poster then a.signature_path end
      from public.memos m
      join public.memo_versions v on v.memo_id = m.id and v.version = m.current_version
      join public.memo_acknowledgements a on a.version_id = v.id
      join public.employees e on e.id = a.employee_id
     where m.id = p_memo_id
       and (a.signed_at is not null or not coalesce(e.is_deleted, false))
     order by (a.signed_at is not null), e.name;
end;
$function$;

revoke all on function public.memo_signing_list(uuid) from public, anon;
grant execute on function public.memo_signing_list(uuid) to authenticated;
