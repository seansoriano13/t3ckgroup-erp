-- ==============================================================================
-- #1857 (spec #782): skip an area for the day, and log an extra job.
--
-- A skip is a facility_area_days row with status 'skipped', so the list can
-- finish, and a later tick turns it clean (facilities_tick, #1854). An extra job
-- is work that is not an area. It counts in the person's daily task, and its own
-- person may rename or remove it until that task is graded.
--
-- Redefines from #1855: _facilities_task_description (extra jobs, and only the
-- areas that were on the list of that day) and _facilities_sync_task (a day with
-- only extra jobs makes a task; one with only skips makes none).
--
-- Lock order: the area (skips), then the day, then the task.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.facility_jobs (
  id uuid primary key default gen_random_uuid(),
  work_date date not null,
  employee_id uuid not null,
  name text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz,
  removed_at timestamptz
);

create index if not exists facility_jobs_day_idx on public.facility_jobs (work_date, employee_id) where removed_at is null;

-- Functions

-- Any active employee reads; only the functions below write.
alter table public.facility_jobs enable row level security;
revoke all on public.facility_jobs from public, anon, authenticated;
grant select on public.facility_jobs to authenticated;
grant all on public.facility_jobs to service_role;
drop policy if exists facility_jobs_read on public.facility_jobs;
create policy facility_jobs_read on public.facility_jobs for select to authenticated
  using (exists (select 1 from public.employees e
                  where e.id = (select public.get_employee_id()) and e.is_deleted is not true));

-- Skipping --------------------------------------------------------------------

create or replace function public.facilities_skip(p_area uuid, p_date date, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_tick(p_date); -- the caller check
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_active boolean;
  v_before text;
begin
  if length(v_reason) > 200 then
    raise exception 'Keep the reason to 200 characters.' using errcode = '22023';
  end if;
  -- A tick and a skip of one area wait here.
  select active into v_active from public.facility_areas where id = p_area for no key update;
  if not found then
    raise exception 'That area does not exist.' using errcode = 'P0002';
  end if;
  if not v_active then
    raise exception 'That area has been retired.' using errcode = '22023';
  end if;

  select status into v_before from public.facility_area_days where area_id = p_area and work_date = p_date;
  if v_before = 'clean' then
    raise exception 'That area is already clean. Refresh the page.' using errcode = '22023';
  end if;
  -- Already skipped: the first person keeps it.
  if v_before = 'skipped' then
    return;
  end if;

  insert into public.facility_area_days (area_id, work_date, status, done_by, done_at, skip_reason)
  values (p_area, p_date, 'skipped', v_actor, clock_timestamp(), v_reason);

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (p_area, p_date, 'skipped', v_actor,
          jsonb_build_object('from', 'not_yet', 'to', 'skipped', 'reason', v_reason));
end;
$function$;

create or replace function public.facilities_unskip(p_area uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_tick(p_date); -- the caller check
  v_row public.facility_area_days;
begin
  perform 1 from public.facility_areas where id = p_area for no key update;

  delete from public.facility_area_days
   where area_id = p_area and work_date = p_date and status = 'skipped'
  returning * into v_row;
  if v_row.area_id is null then
    return;
  end if;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (p_area, p_date, 'unskipped', v_actor,
          jsonb_build_object('from', 'skipped', 'to', 'not_yet', 'done_by', v_row.done_by, 'reason', v_row.skip_reason));
end;
$function$;

-- Extra jobs ------------------------------------------------------------------

-- Refuses a change to a day whose task is graded, or was made a group task. The
-- task stays locked, so it cannot be graded between this and the change.
create or replace function public._facilities_assert_day_open(p_employee uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
declare
  v_task public.tasks;
begin
  perform public._facilities_lock_day(p_date);
  select * into v_task from public.tasks where logged_by = p_employee and facility_date = p_date for update;
  if v_task.status in ('COMPLETED', 'NOT APPROVED') or v_task.evaluated_by is not null
     or v_task.converted_to_group_task_id is not null then
    raise exception 'The cleaning task of that day has been graded, so its extra jobs can no longer change.'
      using errcode = '22023';
  end if;
end;
$function$;

create or replace function public._facilities_job_name(p_name text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $function$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if v_name = '' then
    raise exception 'Give the job a name.' using errcode = '22023';
  end if;
  if length(v_name) > 120 then
    raise exception 'Keep the name to 120 characters.' using errcode = '22023';
  end if;
  return v_name;
end;
$function$;

create or replace function public.facility_job_add(p_date date, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_tick(p_date); -- the caller check
  v_name text := public._facilities_job_name(p_name);
  v_id uuid;
begin
  perform public._facilities_assert_day_open(v_actor, p_date);
  insert into public.facility_jobs (work_date, employee_id, name) values (p_date, v_actor, v_name) returning id into v_id;
  insert into public.facility_events (work_date, kind, actor_id, detail)
  values (p_date, 'job_added', v_actor, jsonb_build_object('job_id', v_id, 'name', v_name));
  return v_id;
end;
$function$;

-- The caller's own job, still there, on a day not graded yet. Returns it locked.
create or replace function public._facilities_own_job(p_job uuid)
returns public.facility_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- The caller check of rename and remove: only one's own job.
declare
  v_actor uuid := public.get_employee_id();
  v_job public.facility_jobs;
begin
  select * into v_job from public.facility_jobs where id = p_job;
  if v_job.id is null then
    raise exception 'That job does not exist.' using errcode = 'P0002';
  end if;
  if v_actor is null or v_job.employee_id <> v_actor or not public._employee_has_access(v_actor, 'facilities') then
    raise exception 'Only the person who logged a job can change it.' using errcode = '42501';
  end if;
  perform public._facilities_assert_day_open(v_actor, v_job.work_date);
  select * into v_job from public.facility_jobs where id = p_job for update;
  if v_job.removed_at is not null then
    raise exception 'That job was removed. Refresh the page.' using errcode = '22023';
  end if;
  return v_job;
end;
$function$;

create or replace function public.facility_job_rename(p_job uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_job public.facility_jobs := public._facilities_own_job(p_job); -- the caller check
  v_name text := public._facilities_job_name(p_name);
begin
  if v_job.name = v_name then
    return;
  end if;
  update public.facility_jobs set name = v_name, updated_at = clock_timestamp() where id = p_job;
  insert into public.facility_events (work_date, kind, actor_id, detail)
  values (v_job.work_date, 'job_changed', v_job.employee_id,
          jsonb_build_object('job_id', p_job, 'name', jsonb_build_object('from', v_job.name, 'to', v_name)));
end;
$function$;

create or replace function public.facility_job_remove(p_job uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_job public.facility_jobs := public._facilities_own_job(p_job); -- the caller check
begin
  update public.facility_jobs set removed_at = clock_timestamp() where id = p_job;
  insert into public.facility_events (work_date, kind, actor_id, detail)
  values (v_job.work_date, 'job_removed', v_job.employee_id, jsonb_build_object('job_id', p_job, 'name', v_job.name));
end;
$function$;

-- The daily task ---------------------------------------------------------------

-- What the day's task says: the person's areas and jobs, then what nobody has
-- handled of the areas that were on the list that day.
create or replace function public._facilities_task_description(p_employee uuid, p_date date)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
  select concat_ws(E'\n',
    'Cleaned: ' || (
      select string_agg(a.name, ', ' order by a.floor nulls last, a.sort_order, a.name)
        from public.facility_area_days d join public.facility_areas a on a.id = d.area_id
       where d.work_date = p_date and d.done_by = p_employee and d.status = 'clean') || '.',
    'Extra jobs: ' || (
      select string_agg(j.name, ', ' order by j.created_at, j.id)
        from public.facility_jobs j
       where j.work_date = p_date and j.employee_id = p_employee and j.removed_at is null) || '.',
    'Skipped: ' || (
      select string_agg(a.name || coalesce(' (' || nullif(btrim(d.skip_reason), '') || ')', ''), ', '
                        order by a.floor nulls last, a.sort_order, a.name)
        from public.facility_area_days d join public.facility_areas a on a.id = d.area_id
       where d.work_date = p_date and d.done_by = p_employee and d.status = 'skipped') || '.',
    'Not done: ' || (
      select string_agg(a.name, ', ' order by a.floor nulls last, a.sort_order, a.name)
        from public.facility_areas a
       where (a.created_at at time zone 'Asia/Manila')::date <= p_date
         and (a.active or (a.retired_at at time zone 'Asia/Manila')::date > p_date)
         and (a.weekdays is null or extract(isodow from p_date)::smallint = any (a.weekdays))
         and not exists (select 1 from public.facility_area_days d where d.area_id = a.id and d.work_date = p_date)) || '.');
$function$;

-- Brings one person's task for one day in line with facility_area_days and facility_jobs.
create or replace function public._facilities_sync_task(p_employee uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
declare
  v_task public.tasks;
  v_name text;
  v_head uuid;
  v_head_name text;
  v_work int;
  v_first timestamptz;
  v_last timestamptz;
  v_description text;
  v_approval uuid;
  v_submitted boolean;
  v_engine text := coalesce(current_setting('approval.engine', true), '');
begin
  -- Every task write for one day waits here, and then reads what the other committed.
  perform public._facilities_lock_day(p_date);

  select * into v_task from public.tasks where logged_by = p_employee and facility_date = p_date for update;
  if v_task.status in ('COMPLETED', 'NOT APPROVED') or v_task.evaluated_by is not null
     or v_task.converted_to_group_task_id is not null then
    return;
  end if;

  -- A skip alone is not work.
  select count(*), min(w.at), max(w.at) into v_work, v_first, v_last
    from (select done_at from public.facility_area_days
           where work_date = p_date and done_by = p_employee and status = 'clean'
          union all
          select created_at from public.facility_jobs
           where work_date = p_date and employee_id = p_employee and removed_at is null) as w(at);
  select a.id into v_approval from public.approvals a
   where a.type_key = 'task' and a.record_id = v_task.id order by a.round desc limit 1;

  if v_work = 0 then
    if v_task.id is null or v_task.status = 'DELETED' then
      return;
    end if;
    -- The observer cancels an open Approval; with none, it must not make one.
    perform set_config('approval.engine', case when v_approval is null then 'on' else '' end, true);
    update public.tasks set status = 'DELETED' where id = v_task.id;
    perform set_config('approval.engine', v_engine, true);
    perform public._facilities_task_line(v_task.id, 'Task removed: all of its work was undone.',
      jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', v_task.status, 'new_status', 'DELETED'));
    return;
  end if;

  v_description := public._facilities_task_description(p_employee, p_date);

  if v_task.id is null then
    select name into v_name from public.employees where id = p_employee and is_deleted is not true;
    if not found then
      return;
    end if;
    perform public._facilities_ensure_category();
    v_head := public._facilities_task_head(p_employee);
    select name into v_head_name from public.employees where id = v_head;

    perform set_config('approval.engine', 'on', true);
    insert into public.tasks (task_description, category_id, logged_by, reported_to, priority, status, remarks,
                              start_at, end_at, facility_date)
    values (v_description, 'CLEAN UP', p_employee, v_head, 'LOW', 'INCOMPLETE', '', v_first, v_last, p_date)
    returning * into v_task;
    perform set_config('approval.engine', v_engine, true);

    perform public._facilities_task_line(v_task.id,
      'Task submitted by ' || coalesce(v_name, 'an employee') || '.' || coalesce(' Reported to: ' || v_head_name || '.', ''),
      jsonb_build_object('event', 'TASK_CREATED', 'submittedById', p_employee, 'submittedByName', v_name,
                         'reportedToId', v_head));
  else
    -- Read off the timeline: deleting a task by hand opens a cancelled Approval even if it never reached grading.
    v_submitted := exists (select 1 from public.task_activity l
                            where l.task_id = v_task.id and l.metadata->>'new_status' = 'AWAITING APPROVAL');
    perform set_config('approval.engine', 'on', true);
    update public.tasks
       set task_description = v_description, start_at = v_first, end_at = v_last,
           -- A task that had reached grading comes back to it.
           status = case when status <> 'DELETED' then status
                         when v_submitted then 'AWAITING APPROVAL'
                         else 'INCOMPLETE' end
     where id = v_task.id;
    perform set_config('approval.engine', v_engine, true);

    if v_task.status = 'DELETED' then
      -- Reopens the same round, so the head is not told again.
      if v_approval is not null then
        perform public._approval_reconcile(v_approval, 'task', v_task.id);
      end if;
      perform public._facilities_task_line(v_task.id, 'Task brought back by new work.',
        jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', 'DELETED',
                           'new_status', case when v_submitted then 'AWAITING APPROVAL' else 'INCOMPLETE' end));
    end if;
  end if;

  if public._facilities_day_finished(p_date) then
    perform public._facilities_submit_task(v_task.id);
  end if;
end;
$function$;

-- A new job counts at once. Renaming or removing one leaves alone a task its person deleted.
create or replace function public._facilities_job_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check: a trigger function.
begin
  perform public._facilities_lock_day(new.work_date);
  if tg_op = 'UPDATE' and exists (select 1 from public.tasks t
                                   where t.logged_by = new.employee_id and t.facility_date = new.work_date
                                     and t.status = 'DELETED') then
    return null;
  end if;
  perform public._facilities_sync_task(new.employee_id, new.work_date);
  return null;
end;
$function$;

drop trigger if exists facility_jobs_task on public.facility_jobs;
create trigger facility_jobs_task after insert or update on public.facility_jobs
  for each row execute function public._facilities_job_changed();

do $$
declare f text;
begin
  foreach f in array array[
    '_facilities_assert_day_open(uuid, date)', '_facilities_job_name(text)', '_facilities_own_job(uuid)',
    '_facilities_job_changed()', '_facilities_task_description(uuid, date)', '_facilities_sync_task(uuid, date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'facilities_skip(uuid, date, text)', 'facilities_unskip(uuid, date)', 'facility_job_add(date, text)',
    'facility_job_rename(uuid, text)', 'facility_job_remove(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- The app reads the new shape at once.
notify pgrst, 'reload schema';
