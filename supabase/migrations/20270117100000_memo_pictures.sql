-- allow-out-of-order: a hotfix for production, which does not have staging's 20270118 migrations yet; nothing in them touches Memos.
-- ==============================================================================
-- 20270117100000_memo_pictures.sql
--
-- A Memo can hold pictures, beside its Word or PDF document or in place of it. Safe to run twice, and safe
-- beside the old app: its calls leave p_pictures out, which keeps the pictures a Memo already has.
--
--   memo_versions.pictures            the Version's pictures in reading order: [{"path", "name"}], at most 20.
--   memo_version_edits.old_pictures   what they were before a Small fix (the edit record HR reads).
--   memo_clean_pictures()             checks a list of pictures and keeps only path and name.
--   post_memo(), edit_memo_small(), post_memo_version()   take p_pictures. Left out (null) means none on a new
--                                     Memo, and "as they are now" on an edit; an empty list removes them all.
--   memo-pdfs bucket                  also takes JPG, PNG and WebP.
--   memo_pdf_readable()               whoever may read a Memo Version may open its pictures too.
--
-- Who may add, change or remove them is unchanged: HR and Super Admin, through the three functions.
-- ==============================================================================

alter table public.memo_versions add column if not exists pictures jsonb not null default '[]'::jsonb;
alter table public.memo_version_edits add column if not exists old_pictures jsonb not null default '[]'::jsonb;

comment on column public.memo_versions.pictures is
  'The Memo''s pictures in reading order, in the memo-pdfs bucket: [{"path", "name"}].';

alter table public.memo_versions drop constraint if exists memo_versions_pictures_check;
alter table public.memo_versions add constraint memo_versions_pictures_check
  check (jsonb_typeof(pictures) = 'array');

alter table public.memo_versions drop constraint if exists memo_versions_body_check;
alter table public.memo_versions add constraint memo_versions_body_check
  check (btrim(body) <> '' or pdf_path is not null or pictures <> '[]'::jsonb);

create index if not exists memo_versions_pictures_idx on public.memo_versions using gin (pictures jsonb_path_ops);

update storage.buckets
   set allowed_mime_types = array[
     'application/pdf',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'image/jpeg',
     'image/png',
     'image/webp'
   ]
 where id = 'memo-pdfs';

create or replace function public.memo_pdf_readable(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, storage
as $$
  select public.get_employee_id() is not null
    and exists (
      select 1 from public.memo_versions v
       where v.pdf_path = p_name
          or v.pictures @> jsonb_build_array(jsonb_build_object('path', p_name))
    );
$$;

create or replace function public.memo_clean_pictures(p_pictures jsonb)
returns jsonb
language plpgsql
immutable
set search_path to public, pg_temp
as $function$
declare
  v_clean jsonb;
begin
  if p_pictures is null then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_pictures) <> 'array' then
    raise exception 'The pictures must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_pictures) > 20 then
    raise exception 'A Memo can have at most 20 pictures.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_pictures) as x(picture)
     where jsonb_typeof(x.picture) <> 'object' or btrim(coalesce(x.picture ->> 'path', '')) = ''
  ) then
    raise exception 'A picture is missing its file.' using errcode = '22023';
  end if;
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'path', x.picture ->> 'path',
               'name', coalesce(nullif(btrim(x.picture ->> 'name'), ''), 'Picture')
             ) order by x.place
           ), '[]'::jsonb)
    into v_clean
    from jsonb_array_elements(p_pictures) with ordinality as x(picture, place);
  return v_clean;
end;
$function$;

revoke all on function public.memo_clean_pictures(jsonb) from public, anon, authenticated;

-- The argument list grows, so the old forms go first: two forms side by side would make the app's calls ambiguous.
drop function if exists public.post_memo(text, text, boolean, text[], integer, text, text);
drop function if exists public.edit_memo_small(uuid, text, text, text, text, integer);
drop function if exists public.post_memo_version(uuid, text, text, text, text, integer);

create or replace function public.post_memo(
  p_subject text,
  p_body text,
  p_audience_all boolean,
  p_departments text[],
  p_pinned_hours integer default null,
  p_pdf_path text default null,
  p_pdf_name text default null,
  p_pictures jsonb default null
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
  v_pictures jsonb;
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can post a Memo.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_subject, '')) = '' then
    raise exception 'A Memo needs a subject.' using errcode = '22023';
  end if;
  v_pictures := public.memo_clean_pictures(p_pictures);
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' and jsonb_array_length(v_pictures) = 0 then
    raise exception 'A Memo needs its document or a picture.' using errcode = '22023';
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

  insert into public.memo_versions (memo_id, version, subject, body, pdf_path, pdf_name, pictures, created_by, created_at)
  values (v_memo_id, 1, btrim(p_subject), btrim(coalesce(p_body, '')), nullif(btrim(p_pdf_path), ''), nullif(btrim(p_pdf_name), ''), v_pictures, v_actor, v_posted)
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
  p_pinned_hours integer default null,
  p_pictures jsonb default null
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
  v_pictures jsonb;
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
  v_pictures := case when p_pictures is null then v_version.pictures else public.memo_clean_pictures(p_pictures) end;
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' and jsonb_array_length(v_pictures) = 0 then
    raise exception 'A Memo needs its document or a picture.' using errcode = '22023';
  end if;
  v_hours := coalesce(p_pinned_hours, v_memo.pinned_hours);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  insert into public.memo_version_edits
    (memo_id, version_id, edited_by, old_subject, old_body, old_pdf_path, old_pdf_name, old_pinned_hours, old_pictures)
  values
    (p_memo_id, v_version.id, v_actor, v_version.subject, v_version.body, v_version.pdf_path, v_version.pdf_name, v_memo.pinned_hours, v_version.pictures);

  update public.memo_versions
     set subject = btrim(p_subject), body = btrim(coalesce(p_body, '')),
         pdf_path = nullif(btrim(coalesce(p_pdf_path, '')), ''), pdf_name = nullif(btrim(coalesce(p_pdf_name, '')), ''),
         pictures = v_pictures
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
  p_pinned_hours integer default null,
  p_pictures jsonb default null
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
  v_pictures jsonb;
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
  if p_pictures is null then
    select mv.pictures into v_pictures
      from public.memo_versions mv where mv.memo_id = p_memo_id and mv.version = v_memo.current_version;
    v_pictures := coalesce(v_pictures, '[]'::jsonb);
  else
    v_pictures := public.memo_clean_pictures(p_pictures);
  end if;
  if btrim(coalesce(p_body, '')) = '' and btrim(coalesce(p_pdf_path, '')) = '' and jsonb_array_length(v_pictures) = 0 then
    raise exception 'A Memo needs its document or a picture.' using errcode = '22023';
  end if;
  v_hours := coalesce(p_pinned_hours, v_memo.pinned_hours);
  if v_hours < 1 or v_hours > 720 then
    raise exception 'Pinned hours are whole hours from 1 to 720.' using errcode = '22023';
  end if;

  v_next := v_memo.current_version + 1;
  insert into public.memo_versions (memo_id, version, subject, body, pdf_path, pdf_name, pictures, created_by, created_at)
  values (p_memo_id, v_next, btrim(p_subject), btrim(coalesce(p_body, '')),
          nullif(btrim(coalesce(p_pdf_path, '')), ''), nullif(btrim(coalesce(p_pdf_name, '')), ''), v_pictures, v_actor, v_now)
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

revoke all on function public.post_memo(text, text, boolean, text[], integer, text, text, jsonb) from public, anon;
grant execute on function public.post_memo(text, text, boolean, text[], integer, text, text, jsonb) to authenticated;
revoke all on function public.edit_memo_small(uuid, text, text, text, text, integer, jsonb) from public, anon;
grant execute on function public.edit_memo_small(uuid, text, text, text, text, integer, jsonb) to authenticated;
revoke all on function public.post_memo_version(uuid, text, text, text, text, integer, jsonb) from public, anon;
grant execute on function public.post_memo_version(uuid, text, text, text, text, integer, jsonb) to authenticated;

-- The app reads the new shape at once.
notify pgrst, 'reload schema';
