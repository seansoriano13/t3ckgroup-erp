-- #1581 (spec #1580): HR Memos. Post a Memo, and read the Memos meant for you.
--
-- New tables, functions and policies only; nothing that exists changes. Safe to run twice.
--
--   memo_settings          one row: the default pinned hours (starts at 24). HR and Super Admin change it.
--   memo_number_counters   the last number used per year (Manila time). Nobody reads or writes it directly;
--                          a number is taken once and never given back, so numbers are never reused.
--   memos                  the Memo: number, audience, pinned hours, pinned until, who posted it and when.
--   memo_versions          its words: subject, text and an optional PDF, numbered. Posting makes Version 1.
--   memo_acknowledgements  one row per Memo Version and employee asked to sign. Created unsigned here;
--                          signing comes in #1583 through its own function. No update or delete policy.
--
--   post_memo()            the only way to post. HR and Super Admin only (is_hr / is_super_admin).
--   memo_audience_covers() whether an audience covers an employee now (departments matched with spaces
--                          trimmed and capitals ignored, like the flow canvas Department selector).

create table if not exists public.memo_settings (
  id integer primary key check (id = 1),
  default_pinned_hours integer not null default 24 check (default_pinned_hours between 1 and 720),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

insert into public.memo_settings (id, default_pinned_hours)
values (1, 24)
on conflict (id) do nothing;

create table if not exists public.memo_number_counters (
  year integer primary key,
  last_number integer not null default 0
);

create table if not exists public.memos (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  audience_all boolean not null default false,
  audience_departments text[] not null default '{}',
  pinned_hours integer not null check (pinned_hours between 1 and 720),
  pinned_until timestamptz not null,
  current_version integer not null default 1,
  posted_by uuid not null references public.employees(id),
  posted_at timestamptz not null default now(),
  constraint memos_audience_named check (audience_all or cardinality(audience_departments) > 0)
);

create table if not exists public.memo_versions (
  id uuid primary key default gen_random_uuid(),
  memo_id uuid not null references public.memos(id),
  version integer not null,
  subject text not null check (btrim(subject) <> ''),
  body text not null check (btrim(body) <> ''),
  pdf_path text,
  pdf_name text,
  created_by uuid not null references public.employees(id),
  created_at timestamptz not null default now(),
  unique (memo_id, version)
);

create table if not exists public.memo_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  memo_id uuid not null references public.memos(id),
  version_id uuid not null references public.memo_versions(id),
  employee_id uuid not null references public.employees(id),
  signed_at timestamptz,
  signature_path text,
  created_at timestamptz not null default now(),
  unique (version_id, employee_id)
);

create index if not exists memo_acknowledgements_employee_idx on public.memo_acknowledgements (employee_id);
create index if not exists memo_acknowledgements_memo_idx on public.memo_acknowledgements (memo_id);
create index if not exists memos_posted_at_idx on public.memos (posted_at desc);

comment on table public.memos is
  'HR Memos (#1580). Never deleted. The words live in memo_versions; who must sign lives in memo_acknowledgements.';
comment on column public.memos.audience_departments is
  'Department names as HR picked them. Matched to employees.department with spaces trimmed and capitals ignored.';

-- Whether an audience covers an employee right now: not deleted, and the audience is everyone or names their department.
create or replace function public.memo_audience_covers(p_all boolean, p_departments text[], p_employee uuid)
returns boolean
language sql
stable
security definer
set search_path to public, pg_temp
as $function$
  select exists (
    select 1
      from public.employees e
     where e.id = p_employee
       and not coalesce(e.is_deleted, false)
       and (
         coalesce(p_all, false)
         or lower(btrim(coalesce(e.department, ''))) in (
              select lower(btrim(d)) from unnest(coalesce(p_departments, '{}'::text[])) as d
            )
       )
  );
$function$;

create or replace function public.memo_is_poster()
returns boolean
language sql
stable
security definer
set search_path to public, pg_temp
as $function$
  select coalesce(public.is_hr(), false) or coalesce(public.is_super_admin(), false);
$function$;

-- Posts a Memo: number, Version 1, the "to sign" rows and the new-Memo notifications, in one step.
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
  if btrim(coalesce(p_body, '')) = '' then
    raise exception 'A Memo needs its text.' using errcode = '22023';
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
  values (v_memo_id, 1, btrim(p_subject), btrim(p_body), nullif(btrim(p_pdf_path), ''), nullif(btrim(p_pdf_name), ''), v_actor, v_posted)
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

revoke all on function public.post_memo(text, text, boolean, text[], integer, text, text) from public, anon;
grant execute on function public.post_memo(text, text, boolean, text[], integer, text, text) to authenticated;
revoke all on function public.memo_audience_covers(boolean, text[], uuid) from public, anon;
grant execute on function public.memo_audience_covers(boolean, text[], uuid) to authenticated;
revoke all on function public.memo_is_poster() from public, anon;
grant execute on function public.memo_is_poster() to authenticated;

-- Row level security. Reads only; every write goes through a function (or, for the settings row, HR and Super Admin).
alter table public.memo_settings enable row level security;
alter table public.memo_number_counters enable row level security;
alter table public.memos enable row level security;
alter table public.memo_versions enable row level security;
alter table public.memo_acknowledgements enable row level security;

revoke all on public.memo_number_counters from anon, authenticated;
revoke all on public.memos from anon, authenticated;
revoke all on public.memo_versions from anon, authenticated;
revoke all on public.memo_acknowledgements from anon, authenticated;
revoke all on public.memo_settings from anon, authenticated;
grant select on public.memos, public.memo_versions, public.memo_acknowledgements, public.memo_settings to authenticated;
grant update on public.memo_settings to authenticated;

drop policy if exists memo_settings_read on public.memo_settings;
create policy memo_settings_read on public.memo_settings
  for select to authenticated using (true);

drop policy if exists memo_settings_update on public.memo_settings;
create policy memo_settings_update on public.memo_settings
  for update to authenticated
  using (public.memo_is_poster())
  with check (public.memo_is_poster());

drop policy if exists memos_read on public.memos;
create policy memos_read on public.memos
  for select to authenticated
  using (
    public.memo_is_poster()
    or exists (
      select 1 from public.memo_acknowledgements a
       where a.memo_id = memos.id and a.employee_id = public.get_employee_id()
    )
    or public.memo_audience_covers(memos.audience_all, memos.audience_departments, public.get_employee_id())
  );

drop policy if exists memo_versions_read on public.memo_versions;
create policy memo_versions_read on public.memo_versions
  for select to authenticated
  using (exists (select 1 from public.memos m where m.id = memo_versions.memo_id));

drop policy if exists memo_acknowledgements_read on public.memo_acknowledgements;
create policy memo_acknowledgements_read on public.memo_acknowledgements
  for select to authenticated
  using (employee_id = public.get_employee_id() or public.memo_is_poster());

-- The Memo PDF sits in a private bucket (#1620 pattern), not on Cloudinary. The row keeps only the path
-- (`<poster id>/<uuid>-<file name>`); the app opens it through a short-lived signed link.
--   Read: whoever may read a Memo Version that lists the file (memo_versions_read is the record's own rule,
--         so this runs as the caller and lets that policy decide).
--   Add:  HR and Super Admin. No update or delete policy: a file is never changed or removed from the browser.
create index if not exists memo_versions_pdf_path_idx on public.memo_versions (pdf_path) where pdf_path is not null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('memo-pdfs', 'memo-pdfs', false, 104857600, array['application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = 104857600, allowed_mime_types = array['application/pdf'];

create or replace function public.memo_pdf_readable(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, storage
as $$
  select public.get_employee_id() is not null
    and exists (select 1 from public.memo_versions v where v.pdf_path = p_name);
$$;

revoke all on function public.memo_pdf_readable(text) from public, anon;
grant execute on function public.memo_pdf_readable(text) to authenticated;

drop policy if exists "memo_pdfs_insert" on storage.objects;
create policy "memo_pdfs_insert"
on storage.objects for insert
to authenticated
with check (bucket_id = 'memo-pdfs' and public.memo_is_poster());

drop policy if exists "memo_pdfs_select" on storage.objects;
create policy "memo_pdfs_select"
on storage.objects for select
to authenticated
using (bucket_id = 'memo-pdfs' and public.memo_pdf_readable(name));
