-- 20270125200000_1847_yearly_record.sql
-- #1847 (spec #1845): a Super Admin makes a year's records into Excel files and downloads them.
--
--   * yearly_record_runs: one try at a year. 'running' -> 'current' -> 'replaced', or 'failed'. At most one
--     running and one current per year.
--   * yearly_record_files: one Excel file per module of a run, with the rows of each sheet.
--   * yearly_record_events: the history (who made it, who downloaded it), written by the functions below.
--   * Private bucket `yearly-records`, with NO policy for signed-in people: nobody reads or signs a file from the
--     browser. The yearly-record edge function makes the links (10 minutes), only after yearly_record_download
--     has checked the caller and written the history line.
--   * Reading the tables: Super Admins. Writing: only these functions. The worker's functions are service role only.
-- A running run with no sign of life for 5 minutes has stopped; making the year again replaces it.
-- Safe to run twice.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('yearly-records', 'yearly-records', false, 104857600, null)
on conflict (id) do update set public = false, file_size_limit = 104857600, allowed_mime_types = null;

create table if not exists public.yearly_record_runs (
  id uuid primary key default gen_random_uuid(),
  year integer not null,
  status text not null default 'running' check (status in ('running', 'current', 'replaced', 'failed')),
  started_by uuid references public.employees(id) on delete set null,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz,
  failed_file text,
  error text
);
create unique index if not exists yearly_record_runs_one_running on public.yearly_record_runs (year) where status = 'running';
create unique index if not exists yearly_record_runs_one_current on public.yearly_record_runs (year) where status = 'current';

create table if not exists public.yearly_record_files (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.yearly_record_runs(id) on delete cascade,
  module text not null,
  name text not null,
  position integer not null,
  status text not null default 'pending' check (status in ('pending', 'working', 'done')),
  path text,
  row_counts jsonb,
  bytes bigint,
  done_at timestamptz,
  removed_at timestamptz,
  unique (run_id, module)
);

create table if not exists public.yearly_record_events (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.yearly_record_runs(id) on delete cascade,
  year integer not null,
  actor_id uuid references public.employees(id) on delete set null,
  action text not null check (action in ('started', 'downloaded', 'finished', 'failed')),
  detail text not null,
  created_at timestamptz not null default now()
);

alter table public.yearly_record_runs enable row level security;
alter table public.yearly_record_files enable row level security;
alter table public.yearly_record_events enable row level security;

drop policy if exists "yearly_record_runs_super_admin_read" on public.yearly_record_runs;
create policy "yearly_record_runs_super_admin_read" on public.yearly_record_runs
  for select to authenticated using (public.is_super_admin() is true);
drop policy if exists "yearly_record_files_super_admin_read" on public.yearly_record_files;
create policy "yearly_record_files_super_admin_read" on public.yearly_record_files
  for select to authenticated using (public.is_super_admin() is true);
drop policy if exists "yearly_record_events_super_admin_read" on public.yearly_record_events;
create policy "yearly_record_events_super_admin_read" on public.yearly_record_events
  for select to authenticated using (public.is_super_admin() is true);

revoke all on public.yearly_record_runs, public.yearly_record_files, public.yearly_record_events from anon;
grant select on public.yearly_record_runs, public.yearly_record_files, public.yearly_record_events to authenticated;
grant all on public.yearly_record_runs, public.yearly_record_files, public.yearly_record_events to service_role;

-- Internal: a run has failed. Its history line carries the name of whoever started it.
create or replace function public._yearly_record_failed(p_run_id uuid, p_file text, p_error text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run public.yearly_record_runs;
begin
  update public.yearly_record_runs
     set status = 'failed', finished_at = now(), failed_file = p_file, error = left(p_error, 500)
   where id = p_run_id and status = 'running'
  returning * into v_run;
  if v_run.id is null then return; end if;
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_run.id, v_run.year, v_run.started_by, 'failed',
          'Making the ' || v_run.year || ' record failed' || coalesce(' at the ' || p_file || ' file', '') || '.');
end $$;

create or replace function public.yearly_record_start(p_year integer)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.yearly_record_runs;
  v_id uuid;
  v_me uuid := public.get_employee_id();
begin
  if public.is_super_admin() is not true then
    raise exception 'Only Super Admins can make a yearly record.' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > extract(year from now() at time zone 'Asia/Manila') then
    raise exception 'Pick a year from 2000 to this year.';
  end if;
  perform pg_advisory_xact_lock(hashtext('yearly_record'), p_year);

  select * into v_run from public.yearly_record_runs where year = p_year and status = 'running' for update;
  if v_run.id is not null then
    if v_run.heartbeat_at > now() - interval '5 minutes' then
      raise exception 'The % record is already being made.', p_year;
    end if;
    perform public._yearly_record_failed(
      v_run.id,
      (select name from public.yearly_record_files where run_id = v_run.id and status <> 'done' order by position limit 1),
      'Stopped part way.');
  end if;

  insert into public.yearly_record_runs (year, started_by) values (p_year, v_me) returning id into v_id;
  insert into public.yearly_record_files (run_id, module, name, position)
  select v_id, m.module, m.name, m.position
    from (values
      (1, 'sors', 'SORs'),
      (2, 's0_evaluations', 'S0 Evaluations'),
      (3, 'purchase_requests', 'Purchase Requests'),
      (4, 'canvasses', 'Canvasses'),
      (5, 'ipas', 'IPAS'),
      (6, 'transmittals', 'Transmittals'),
      (7, 'tasks', 'Tasks'),
      (8, 'group_tasks', 'Group Tasks'),
      (9, 'time_off_overtime', 'Time off and overtime'),
      (10, 'activities', 'Activities')
    ) as m(position, module, name);
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_id, p_year, v_me, 'started', 'Started making the ' || p_year || ' record.');
  return v_id;
end $$;

-- The files a Super Admin is about to download: one, or all of a current record. Writes the history line.
create or replace function public.yearly_record_download(p_run_id uuid, p_file_id uuid default null)
returns table (file_id uuid, year integer, name text, path text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_run public.yearly_record_runs;
  v_name text;
begin
  if public.is_super_admin() is not true then
    raise exception 'Only Super Admins can download a yearly record.' using errcode = '42501';
  end if;
  select * into v_run from public.yearly_record_runs r where r.id = p_run_id and r.status = 'current';
  if v_run.id is null then
    raise exception 'These files were replaced. Reload the page.';
  end if;
  if p_file_id is not null then
    select f.name into v_name from public.yearly_record_files f
     where f.id = p_file_id and f.run_id = p_run_id and f.path is not null and f.removed_at is null;
    if v_name is null then raise exception 'That file is not there. Reload the page.'; end if;
  end if;
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_run.id, v_run.year, public.get_employee_id(), 'downloaded',
          'Downloaded ' || coalesce('the ' || v_name || ' file', 'all files') || ' of the ' || v_run.year || ' record.');
  return query
    select f.id, v_run.year, f.name, f.path from public.yearly_record_files f
     where f.run_id = p_run_id and f.path is not null and f.removed_at is null
       and (p_file_id is null or f.id = p_file_id)
     order by f.position;
end $$;

-- What the Settings section shows: every record that is current, being made or failed, and the latest history.
create or replace function public.yearly_record_overview()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.is_super_admin() is not true then
    raise exception 'Only Super Admins can see yearly records.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'runs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', r.id, 'year', r.year, 'status', r.status,
          'started_at', r.started_at, 'finished_at', r.finished_at,
          'made_by', e.name,
          'stalled', r.status = 'running' and r.heartbeat_at <= now() - interval '5 minutes',
          'failed_file', r.failed_file, 'error', r.error,
          'files', (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', f.id, 'name', f.name, 'status', f.status, 'row_counts', f.row_counts, 'bytes', f.bytes)
                      order by f.position), '[]'::jsonb)
                      from public.yearly_record_files f where f.run_id = r.id))
        order by r.year desc, r.started_at desc)
        from public.yearly_record_runs r
        left join public.employees e on e.id = r.started_by
       where r.status <> 'replaced'), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.created_at desc)
        from (select ev.id, ev.year, ev.action, ev.detail, ev.created_at, e.name as actor
                from public.yearly_record_events ev
                left join public.employees e on e.id = ev.actor_id
               order by ev.created_at desc limit 100) h), '[]'::jsonb));
end $$;

-- ── The worker (yearly-record edge function, service role) ──────────────────

-- The next file to make; no row when the run is over, or a file is already being made.
create or replace function public.yearly_record_claim(p_run_id uuid)
returns table (file_id uuid, module text, year integer)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_run public.yearly_record_runs;
  v_file public.yearly_record_files;
begin
  select * into v_run from public.yearly_record_runs r where r.id = p_run_id and r.status = 'running' for update;
  if v_run.id is null then return; end if;
  if exists (select 1 from public.yearly_record_files f where f.run_id = p_run_id and f.status = 'working') then return; end if;
  select * into v_file from public.yearly_record_files f
   where f.run_id = p_run_id and f.status = 'pending' order by f.position limit 1;
  if v_file.id is null then return; end if;
  -- The path is recorded before the upload, so a run that stops meanwhile leaves no unlisted file.
  update public.yearly_record_files f set status = 'working', path = p_run_id || '/' || v_file.module || '.xlsx'
   where f.id = v_file.id;
  update public.yearly_record_runs r set heartbeat_at = now() where r.id = p_run_id;
  return query select v_file.id, v_file.module, v_run.year;
end $$;

-- A file is uploaded. True when more files are to be made, false when it was the last, null when the run is over.
create or replace function public.yearly_record_file_done(p_file_id uuid, p_path text, p_row_counts jsonb, p_bytes bigint)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run_id uuid;
begin
  select r.id into v_run_id from public.yearly_record_runs r
    join public.yearly_record_files f on f.run_id = r.id
   where f.id = p_file_id and r.status = 'running' for update of r;
  if v_run_id is null then return null; end if;
  update public.yearly_record_files
     set status = 'done', path = p_path, row_counts = p_row_counts, bytes = p_bytes, done_at = now()
   where id = p_file_id;
  update public.yearly_record_runs set heartbeat_at = now() where id = v_run_id;
  return exists (select 1 from public.yearly_record_files where run_id = v_run_id and status <> 'done');
end $$;

-- Making failed. The current record is left as it is. Returns this run's uploaded paths, to be removed.
create or replace function public.yearly_record_fail(p_run_id uuid, p_file_id uuid, p_error text)
returns setof text language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._yearly_record_failed(
    p_run_id, (select name from public.yearly_record_files where id = p_file_id and run_id = p_run_id), p_error);
  return query
    select f.path from public.yearly_record_files f
      join public.yearly_record_runs r on r.id = f.run_id
     where r.id = p_run_id and r.status = 'failed' and f.path is not null and f.removed_at is null;
end $$;

-- Every file is made: this run becomes the year's current record. Returns the paths of the year's other finished
-- or failed runs, to be removed.
create or replace function public.yearly_record_publish(p_run_id uuid)
returns setof text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run public.yearly_record_runs;
begin
  select * into v_run from public.yearly_record_runs where id = p_run_id and status = 'running' for update;
  if v_run.id is null then return; end if;
  if exists (select 1 from public.yearly_record_files where run_id = p_run_id and status <> 'done') then
    raise exception 'The record is not finished.';
  end if;
  perform pg_advisory_xact_lock(hashtext('yearly_record'), v_run.year);
  update public.yearly_record_runs set status = 'replaced' where year = v_run.year and status = 'current';
  update public.yearly_record_runs set status = 'current', finished_at = now() where id = p_run_id;
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_run.id, v_run.year, v_run.started_by, 'finished', 'The ' || v_run.year || ' record is ready.');
  return query
    select f.path from public.yearly_record_files f
      join public.yearly_record_runs r on r.id = f.run_id
     where r.year = v_run.year and r.status in ('replaced', 'failed') and f.path is not null and f.removed_at is null;
end $$;

create or replace function public.yearly_record_files_removed(p_paths text[])
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.yearly_record_files set removed_at = now() where path = any(p_paths);
$$;

revoke all on function public._yearly_record_failed(uuid, text, text) from public, anon, authenticated;
revoke all on function public.yearly_record_start(integer) from public, anon;
revoke all on function public.yearly_record_download(uuid, uuid) from public, anon;
revoke all on function public.yearly_record_overview() from public, anon;
revoke all on function public.yearly_record_claim(uuid) from public, anon, authenticated;
revoke all on function public.yearly_record_file_done(uuid, text, jsonb, bigint) from public, anon, authenticated;
revoke all on function public.yearly_record_fail(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.yearly_record_publish(uuid) from public, anon, authenticated;
revoke all on function public.yearly_record_files_removed(text[]) from public, anon, authenticated;
grant execute on function public.yearly_record_start(integer) to authenticated;
grant execute on function public.yearly_record_download(uuid, uuid) to authenticated;
grant execute on function public.yearly_record_overview() to authenticated;
grant execute on function public.yearly_record_claim(uuid) to service_role;
grant execute on function public.yearly_record_file_done(uuid, text, jsonb, bigint) to service_role;
grant execute on function public.yearly_record_fail(uuid, uuid, text) to service_role;
grant execute on function public.yearly_record_publish(uuid) to service_role;
grant execute on function public.yearly_record_files_removed(text[]) to service_role;
