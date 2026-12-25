-- ==============================================================================
-- #1855 (spec #782): the app makes the day's cleaning task from the ticks. One
-- Individual Task per person per Manila day, kept up to date by ticks and undos.
-- It goes to grading when the day's list is finished, or just after Manila
-- midnight. Once graded it is never touched again.
--
-- While the day runs the task is written with the approval engine's observer off,
-- so no head is told at the first tick. Submitting lets the observer open the
-- Approval, then sends the notice the app sends when a person submits a task.
--
-- A tick locks its area, then _facilities_sync_task takes one lock per day. Keep
-- that order.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

alter table public.tasks add column if not exists facility_date date;

create unique index if not exists tasks_facility_day_key
  on public.tasks (logged_by, facility_date) where facility_date is not null;

-- Functions

-- Only the functions below set the day of a task. SECURITY INVOKER on purpose:
-- current_user is the signed-in role for a direct write, and the owner inside
-- a security definer function.
create or replace function public.tasks_guard_facility_date()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and new.facility_date is distinct from (case when tg_op = 'UPDATE' then old.facility_date end) then
    raise exception 'The app sets the Facilities day of a task.' using errcode = '42501';
  end if;
  return new;
end;
$function$;

drop trigger if exists tasks_guard_facility_date on public.tasks;
create trigger tasks_guard_facility_date before insert or update on public.tasks
  for each row execute function public.tasks_guard_facility_date();

create or replace function public._facilities_ensure_category()
returns void
language sql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
  insert into public.categories (category_id, description, department, sub_department)
  values ('CLEAN UP', 'CLEAN', 'OPERATIONS', 'FACILITIES MGMT')
  on conflict (category_id) do nothing;
$function$;

select public._facilities_ensure_category();

-- The head a new cleaning task is reported to: the one unique head, as
-- headResolver.resolveHead picks (sub-department before department); else the one
-- on the person's latest cleaning task, while still here; else nobody.
create or replace function public._facilities_task_head(p_employee uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
declare
  v_me public.employees;
  v_heads uuid[];
begin
  select * into v_me from public.employees where id = p_employee;

  select array_agg(h.id) into v_heads from public.employees h
   where h.is_head and h.is_deleted is not true and h.id <> p_employee
     and lower(btrim(h.sub_department)) = lower(btrim(nullif(v_me.sub_department, '')));
  if v_heads is null then
    select array_agg(h.id) into v_heads from public.employees h
     where h.is_head and h.is_deleted is not true and h.id <> p_employee
       and coalesce(h.sub_department, '') = ''
       and lower(btrim(h.department)) = lower(btrim(nullif(v_me.department, '')));
  end if;
  if cardinality(v_heads) = 1 then
    return v_heads[1];
  end if;

  return (
    select e.id
      from (select t.reported_to from public.tasks t
             where t.logged_by = p_employee and t.category_id = 'CLEAN UP'
             order by t.created_at desc limit 1) last
      join public.employees e on e.id = last.reported_to and e.is_deleted is not true);
end;
$function$;

-- What the day's task says: the person's areas, then what nobody has handled.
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
    'Skipped: ' || (
      select string_agg(a.name || coalesce(' (' || nullif(btrim(d.skip_reason), '') || ')', ''), ', '
                        order by a.floor nulls last, a.sort_order, a.name)
        from public.facility_area_days d join public.facility_areas a on a.id = d.area_id
       where d.work_date = p_date and d.done_by = p_employee and d.status = 'skipped') || '.',
    'Not done: ' || (
      select string_agg(a.name, ', ' order by a.floor nulls last, a.sort_order, a.name)
        from public.facility_areas a
       where a.active and (a.weekdays is null or extract(isodow from p_date)::smallint = any (a.weekdays))
         and not exists (select 1 from public.facility_area_days d where d.area_id = a.id and d.work_date = p_date)) || '.');
$function$;

-- The day's list is finished: something was due and nothing due is left.
create or replace function public._facilities_day_finished(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
  select coalesce(bool_and(exists (select 1 from public.facility_area_days d where d.area_id = a.id and d.work_date = p_date)), false)
    from public.facility_areas a
   where a.active and (a.weekdays is null or extract(isodow from p_date)::smallint = any (a.weekdays));
$function$;

create or replace function public._facilities_lock_day(p_date date)
returns void
language sql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
  select pg_advisory_xact_lock(hashtext('facilities_day'), p_date - date '2000-01-01');
$function$;

-- A line on the task's timeline, as taskActivityService.addSystemEvent writes it.
create or replace function public._facilities_task_line(p_task uuid, p_content text, p_metadata jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
  insert into public.task_activity (task_id, author_id, type, content, metadata)
  values (p_task, null, 'SYSTEM', p_content, p_metadata);
$function$;

-- Sends a running task to grading, and tells its head once.
create or replace function public._facilities_submit_task(p_task uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated.
declare
  v_task public.tasks;
  v_name text;
  v_engine text := coalesce(current_setting('approval.engine', true), '');
begin
  select * into v_task from public.tasks where id = p_task for update;
  if v_task.status is distinct from 'INCOMPLETE' or v_task.evaluated_by is not null then
    return;
  end if;
  select name into v_name from public.employees where id = v_task.logged_by;

  -- Off, so the observer opens the Approval (it sends no notice on this path).
  perform set_config('approval.engine', '', true);
  update public.tasks set status = 'AWAITING APPROVAL' where id = p_task;
  perform set_config('approval.engine', v_engine, true);

  perform public._facilities_task_line(p_task, coalesce(v_name, 'Employee') || ' submitted task for review.',
    jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', 'INCOMPLETE', 'new_status', 'AWAITING APPROVAL'));

  -- The words of taskMutationService.updateTask. Skipped for a head already told about this task.
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select p.id, v_task.logged_by, 'TASK_AWAITING_APPROVAL', 'Task Awaiting Approval',
         coalesce(v_name, 'An employee') || ' has submitted a task for your approval: "'
           || case when length(v_task.task_description) > 30 then left(v_task.task_description, 30) || '...'
                   else coalesce(v_task.task_description, '(no description)') end || '".',
         p_task::text
    from public._approval_task_grade_people(p_task) as p(id)
   where not exists (select 1 from public.notifications n
                      where n.reference_id = p_task::text and n.recipient_id = p.id
                        and n.type in ('TASK_AWAITING_APPROVAL', 'TASK_APPROVAL_NEEDED'));
end;
$function$;

-- Brings one person's task for one day in line with facility_area_days.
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
  v_ticks int;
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

  select count(*), min(done_at), max(done_at) into v_ticks, v_first, v_last
    from public.facility_area_days
   where work_date = p_date and done_by = p_employee and status = 'clean';
  select a.id into v_approval from public.approvals a
   where a.type_key = 'task' and a.record_id = v_task.id order by a.round desc limit 1;

  if v_ticks = 0 then
    if v_task.id is null or v_task.status = 'DELETED' then
      return;
    end if;
    -- The observer cancels an open Approval; with none, it must not make one.
    perform set_config('approval.engine', case when v_approval is null then 'on' else '' end, true);
    update public.tasks set status = 'DELETED' where id = v_task.id;
    perform set_config('approval.engine', v_engine, true);
    perform public._facilities_task_line(v_task.id, 'Task removed: every tick was undone.',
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
      perform public._facilities_task_line(v_task.id, 'Task brought back by a new tick.',
        jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', 'DELETED',
                           'new_status', case when v_submitted then 'AWAITING APPROVAL' else 'INCOMPLETE' end));
    end if;
  end if;

  if public._facilities_day_finished(p_date) then
    perform public._facilities_submit_task(v_task.id);
  end if;
end;
$function$;

-- One person's tick changes what every task of that day lists as left, and may
-- finish the day for all of them. A removed task is left alone unless its own
-- person ticks again.
create or replace function public._facilities_day_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check: a trigger function.
declare
  v_date date := case when tg_op = 'DELETE' then old.work_date else new.work_date end;
  v_old uuid := case when tg_op <> 'INSERT' then old.done_by end;
  v_new uuid := case when tg_op <> 'DELETE' then new.done_by end;
  v_person uuid;
begin
  perform public._facilities_lock_day(v_date);
  for v_person in
    select t.logged_by from public.tasks t where t.facility_date = v_date and t.status <> 'DELETED'
    union
    select v_new where v_new is not null
    union
    select v_old where v_old is not null
       and not exists (select 1 from public.tasks t where t.logged_by = v_old and t.facility_date = v_date)
    order by 1
  loop
    perform public._facilities_sync_task(v_person, v_date);
  end loop;
  return null;
end;
$function$;

drop trigger if exists facility_area_days_task on public.facility_area_days;
create trigger facility_area_days_task after insert or update or delete on public.facility_area_days
  for each row execute function public._facilities_day_changed();

-- Submits every unfinished cleaning task of a day that is over, so a missed run
-- catches up. Returns how many it looked at.
create or replace function public.facilities_close_day()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = pg_cron).
declare
  v_task record;
  v_count int := 0;
begin
  for v_task in
    select id, facility_date from public.tasks
     where facility_date < public.facilities_today() and status = 'INCOMPLETE'
     order by facility_date, logged_by
  loop
    perform public._facilities_lock_day(v_task.facility_date);
    perform public._facilities_submit_task(v_task.id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;

do $$
declare f text;
begin
  foreach f in array array[
    'tasks_guard_facility_date()', '_facilities_ensure_category()', '_facilities_task_head(uuid)',
    '_facilities_task_description(uuid, date)', '_facilities_day_finished(date)', '_facilities_lock_day(date)',
    '_facilities_task_line(uuid, text, jsonb)', '_facilities_submit_task(uuid)', '_facilities_sync_task(uuid, date)',
    '_facilities_day_changed()', 'facilities_close_day()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 00:01 Manila (16:01 UTC). Skipped where pg_cron is not installed.
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname = 'facilities-close-day';
    perform cron.schedule('facilities-close-day', '1 16 * * *', $job$select public.facilities_close_day();$job$);
  end if;
end;
$cron$;
