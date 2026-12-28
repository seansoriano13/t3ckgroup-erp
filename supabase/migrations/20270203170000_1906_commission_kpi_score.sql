-- #1906 (spec #1898, ADR 0067): a KPI Score per person and Commission Cycle, shown only. It moves no amount.
--   Half is the average of what the person's grades are worth (tasks by their end day, Group Tasks by their
--   Due Date), half is how often they marked their OWN part of a Group Task done by its Due Date, 0 to 100.
--   Under 3 dated Group Tasks the grades count alone; under 5 grades there is no score yet.
-- What a grade is worth is typed on the Formula tab. It is policy data, so this file has none of it:
-- until a Super Admin types it there is no score.
-- Two facts were not kept before and are from now on, by triggers, whoever writes:
--   committee_task_members.done_at   when that person's part was last marked done
--   committee_task_due_moves         every move of a Group Task's Due Date, with who and when
-- The one seam for what comes next (#1907 fixes a score, #1908 reads it): _commission_kpi_facts(person, day).
-- The _commission_kpi_* and _commission_due_* helpers check no caller, so they are granted to nobody.

-- When a person's own part was marked done. ---------------------------------------------------------------
alter table public.committee_task_members add column if not exists done_at timestamptz;
comment on column public.committee_task_members.done_at is
  'When this person''s part was last marked done (#1906). Set and cleared by the database; empty on an older row with no record of it.';

-- Security invoker: current_user tells a person at a client from the app's own functions, as in
-- committee_task_members_guard_grade. A person can't write the time themselves; a restore or a copy keeps it.
create or replace function public.committee_task_members_stamp_done()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_person boolean := current_user in ('authenticated', 'anon');
begin
  if new.status is distinct from 'DONE' then
    new.done_at := null;
  elsif tg_op = 'INSERT' or old.status is distinct from 'DONE' then
    if v_person or new.done_at is null then new.done_at := now(); end if;
  elsif v_person then
    new.done_at := old.done_at;
  end if;
  return new;
end;
$$;
revoke all on function public.committee_task_members_stamp_done() from public, anon, authenticated;
drop trigger if exists trg_committee_task_members_stamp_done on public.committee_task_members;
create trigger trg_committee_task_members_stamp_done before insert or update on public.committee_task_members
  for each row execute function public.committee_task_members_stamp_done();

-- Older rows: the last "marked done" line in the task's own history. With no such line, the day the whole
-- task went to its evaluator is the latest day the part can have been done, so it proves on time but never
-- late: it is used only when it is on or before the Due Date. Anything else stays empty and is not counted.
update public.committee_task_members m
   set done_at = e.done_at
  from (select m2.id,
               coalesce(
                 (select max(l.created_at) from public.committee_task_logs l
                   where l.committee_task_id = m2.committee_task_id and l.action = 'MEMBER_DONE'
                     and l.details->>'memberId' = m2.id::text),
                 case when (c.awaiting_evaluation_at at time zone 'Asia/Manila')::date <= (c.due_date at time zone 'Asia/Manila')::date
                      then c.awaiting_evaluation_at end) as done_at
          from public.committee_task_members m2
          join public.committee_tasks c on c.id = m2.committee_task_id
         where m2.status = 'DONE' and m2.done_at is null) e
 where e.id = m.id and e.done_at is not null;

-- Every move of a Due Date. ---------------------------------------------------------------------------------
create table if not exists public.committee_task_due_moves (
  id bigint generated always as identity primary key,
  committee_task_id uuid not null references public.committee_tasks(id) on delete cascade,
  old_due timestamptz,
  new_due timestamptz,
  -- Empty when the app itself moved it.
  moved_by uuid references public.employees(id) on delete set null,
  moved_at timestamptz not null default now(),
  -- The task was on hold and this move is what taking it off hold did: the day the hold began.
  held_since timestamptz
);
create index if not exists committee_task_due_moves_task_idx on public.committee_task_due_moves (committee_task_id, moved_at, id);
comment on table public.committee_task_due_moves is
  'Every move of a Group Task''s Due Date since #1906, written by a trigger. Read through the KPI Score functions only.';
alter table public.committee_task_due_moves enable row level security;
revoke all on public.committee_task_due_moves from public, anon, authenticated;

create or replace function public.committee_tasks_log_due_move()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into committee_task_due_moves (committee_task_id, old_due, new_due, moved_by, held_since)
  values (new.id, old.due_date, new.due_date, public.get_employee_id(),
          case when old.status = 'ON_HOLD' and new.status is distinct from 'ON_HOLD' then old.held_at end);
  return null;
end;
$$;
revoke all on function public.committee_tasks_log_due_move() from public, anon, authenticated;
drop trigger if exists committee_tasks_log_due_move on public.committee_tasks;
create trigger committee_tasks_log_due_move after update on public.committee_tasks
  for each row when (old.due_date is distinct from new.due_date) execute function public.committee_tasks_log_due_move();

-- A Group Task's moves in order, in Manila days: whether each counts, and the Due Date that counts after it.
-- A move counts when it was made on or before the Due Date that counted until then, or when there was none.
-- So an extension agreed in time helps, one made after the date passed doesn't, and neither does clearing it.
-- Work stops while a task is on hold, so the date moved by taking it off hold counts as moved the day the hold began.
create or replace function public._commission_due_moves(p_task_id uuid)
returns table (n integer, old_due date, new_due date, moved_on date, moved_by uuid, counts boolean, due date)
language plpgsql
stable
set search_path = public
as $$
#variable_conflict use_column
declare
  m record;
  v_n integer := 0;
  v_due date;
begin
  for m in
    select (x.old_due at time zone 'Asia/Manila')::date as was, (x.new_due at time zone 'Asia/Manila')::date as is_now,
           (x.moved_at at time zone 'Asia/Manila')::date as made,
           (least(x.moved_at, x.held_since) at time zone 'Asia/Manila')::date as made_as_of, x.moved_by as who
      from committee_task_due_moves x
     where x.committee_task_id = p_task_id
     order by x.moved_at, x.id
  loop
    if v_n = 0 then v_due := m.was; end if;
    v_n := v_n + 1;
    n := v_n; old_due := m.was; new_due := m.is_now; moved_on := m.made; moved_by := m.who;
    counts := v_due is null or m.made_as_of <= v_due;
    if counts then v_due := m.is_now; end if;
    due := v_due;
    return next;
  end loop;
end;
$$;
revoke all on function public._commission_due_moves(uuid) from public, anon, authenticated;

-- What each grade is worth. ---------------------------------------------------------------------------------
create table if not exists public.commission_grade_points (
  grade smallint primary key check (grade between 1 and 5),
  points numeric(5, 2) not null check (points between 0 and 100),
  updated_at timestamptz not null default now()
);
comment on table public.commission_grade_points is
  'What each grade is worth in a KPI Score, 0 to 100 (#1906). Typed on the Formula tab; empty until then.';
alter table public.commission_grade_points enable row level security;
revoke all on public.commission_grade_points from public, anon, authenticated;
grant select on public.commission_grade_points to authenticated;
drop policy if exists commission_grade_points_read on public.commission_grade_points;
create policy commission_grade_points_read on public.commission_grade_points for select to authenticated using (true);

alter table public.commission_change_log drop constraint if exists commission_change_log_subject_check;
-- Every subject of #1898, in each file that sets this list: running one file again never takes a later one's away.
alter table public.commission_change_log add constraint commission_change_log_subject_check
  check (subject in ('position_holders', 'sor_departments', 'manager_position', 'grade_points', 'kpi_bands', 'cut_start',
                     'negligence_rates', 'sales_target', 'sales_target_bands'));

-- Sets what all five grades are worth at once: a list of five, each with grade and points. Super Admin only.
create or replace function public.commission_set_grade_points(p_points jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old jsonb;
  v_new jsonb;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set what a grade is worth.' using errcode = '42501';
  end if;
  if p_points is null or jsonb_typeof(p_points) <> 'array'
     or exists (select 1 from jsonb_array_elements(p_points) x
                 where jsonb_typeof(x->'grade') is distinct from 'number' or jsonb_typeof(x->'points') is distinct from 'number')
     or (select array_agg((x->>'grade')::numeric order by (x->>'grade')::numeric) from jsonb_array_elements(p_points) x)
        is distinct from array[1, 2, 3, 4, 5]::numeric[] then
    raise exception 'Type what each grade from 1 to 5 is worth.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_points) x where (x->>'points')::numeric not between 0 and 100) then
    raise exception 'A grade is worth 0 to 100.' using errcode = '22023';
  end if;

  perform public._commission_lock_releases(false);
  -- One change at a time, so the history shows the true old values.
  lock table commission_grade_points in share row exclusive mode;
  select coalesce(jsonb_agg(jsonb_build_object('grade', grade, 'points', points) order by grade desc), '[]'::jsonb)
    into v_old from commission_grade_points;
  insert into commission_grade_points as g (grade, points)
  select (x->>'grade')::smallint, (x->>'points')::numeric from jsonb_array_elements(p_points) x
  on conflict (grade) do update set points = excluded.points, updated_at = now() where g.points <> excluded.points;
  select jsonb_agg(jsonb_build_object('grade', grade, 'points', points) order by grade desc)
    into v_new from commission_grade_points;

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, label, old_value, new_value, actor_id)
    values ('grade_points', 'What each grade is worth', v_old, v_new, v_actor);
    -- It can be the last thing a Draft waits for (#1908).
    perform public._commission_release_ask();
  end if;
end;
$$;
revoke all on function public.commission_set_grade_points(jsonb) from public, anon;
grant execute on function public.commission_set_grade_points(jsonb) to authenticated;

-- The score. ------------------------------------------------------------------------------------------------

-- The two limits: how many grades a score needs, and how many dated Group Tasks before on time counts.
create or replace function public._commission_kpi_limits()
returns table (min_grades integer, min_dated integer)
language sql
immutable
set search_path = public
as $$ select 5, 3 $$;
revoke all on function public._commission_kpi_limits() from public, anon, authenticated;

-- Every task and Group Task of these people (null = everyone) in the cycle a day falls in.
-- Grades are read as commission_task_summary reads them. `timing` is about their own part, dated tasks only:
--   on_time, late       these two are counted
--   not_yet             not done, and not past the Due Date
--   on_hold             past the Due Date, but the task is on hold
--   no_record           an older one, marked done with no record of the day
create or replace function public._commission_kpi_items(p_people uuid[], p_day date)
returns table (employee_id uuid, kind text, task_id uuid, title text, day date, grade integer,
               due date, current_due date, moved boolean, done_on date, timing text)
language sql
stable
set search_path = public
as $$
  with cycle as (
    select c.cycle_start, c.cycle_end, (now() at time zone 'Asia/Manila')::date as today from public._commission_cycle(p_day) c
  ), moved as materialized (
    select distinct m.committee_task_id as id from committee_task_due_moves m
  ), dated as materialized (
    select c.id, c.title, c.status, moved.id is not null as moved,
           (c.created_at at time zone 'Asia/Manila')::date as made,
           (c.due_date at time zone 'Asia/Manila')::date as current_due,
           case when moved.id is null then (c.due_date at time zone 'Asia/Manila')::date
                else (select m.due from public._commission_due_moves(c.id) m order by m.n desc limit 1) end as due
      from committee_tasks c left join moved on moved.id = c.id
     where c.status <> 'CANCELLED'
  ), part as (
    -- One line per person, also when a task names them twice: done when every part of theirs is.
    select m.committee_task_id, m.employee_id, max(m.grade) filter (where m.grade > 0) as grade,
           bool_and(m.status = 'DONE') as done, bool_or(m.status = 'DONE' and m.done_at is null) as no_record,
           (max(m.done_at) at time zone 'Asia/Manila')::date as done_on
      from committee_task_members m
     where p_people is null or m.employee_id = any (p_people)
     group by m.committee_task_id, m.employee_id
  )
  select p.employee_id, 'group_task', d.id, d.title, coalesce(d.due, d.made), p.grade, d.due, d.current_due, d.moved,
         case when p.done and not p.no_record then p.done_on end,
         case when d.due is null then null
              when p.done and p.no_record then 'no_record'
              when p.done then case when p.done_on <= d.due then 'on_time' else 'late' end
              when d.due >= cycle.today then 'not_yet'
              when d.status = 'ON_HOLD' then 'on_hold'
              else 'late' end
    from part p join dated d on d.id = p.committee_task_id
    join cycle on coalesce(d.due, d.made) between cycle.cycle_start and cycle.cycle_end
  union all
  select t.logged_by, 'task', t.id,
         -- An Individual Task has no title of its own (CONTEXT.md).
         coalesce(nullif(btrim(t.project_title), ''), (select nullif(btrim(k.description), '') from categories k where k.category_id = t.category_id), 'Task'),
         x.day, nullif(greatest(t.grade::integer, 0), 0), null, null, false, null, null
    from tasks t
    cross join lateral (select (coalesce(t.end_at, t.created_at) at time zone 'Asia/Manila')::date as day) x
    join cycle on x.day between cycle.cycle_start and cycle.cycle_end
   where t.logged_by is not null and (p_people is null or t.logged_by = any (p_people))
     and t.converted_to_group_task_id is null
     -- A cancelled task is kept as CANCELLED, or as DELETED with its reason.
     and coalesce(t.status, '') not in ('CANCELLED', 'DELETED');
$$;
revoke all on function public._commission_kpi_items(uuid[], date) from public, anon, authenticated;

-- The score of these people (null = every employee who is not deleted), one row each, in one query.
--   score          the nearest whole number; null while there is none, and `reason` says why:
--                  no_grade_points (nobody typed what the grades are worth) or few_grades
--   scoreExact     before that rounding, to 6 decimals so that a true half is never seen as just under it
--   gradesHalf     the average of what their grades are worth; onTimeHalf the share on time. Both 0 to 100
--   grades         count, needed, ungraded (tasks with no grade yet)
--   groupTasks     onTime of dated, needed, used (enough of them to count), and what is not counted yet
create or replace function public._commission_kpi_scores(p_people uuid[], p_day date)
returns table (employee_id uuid, facts jsonb)
language sql
stable
set search_path = public
as $$
  with item as materialized (
    select i.*, g.points from public._commission_kpi_items(p_people, p_day) i left join commission_grade_points g on g.grade = i.grade
  ), counted as (
    select e.id,
           count(i.grade)::integer as graded, count(*) filter (where i.task_id is not null and i.grade is null)::integer as ungraded,
           avg(i.points) as grades_half,
           (count(*) filter (where i.timing in ('on_time', 'late')))::integer as dated,
           (count(*) filter (where i.timing = 'on_time'))::integer as on_time,
           (count(*) filter (where i.timing = 'not_yet'))::integer as not_yet,
           (count(*) filter (where i.timing = 'on_hold'))::integer as on_hold,
           (count(*) filter (where i.timing = 'no_record'))::integer as no_record
      from employees e left join item i on i.employee_id = e.id
     where case when p_people is null then not coalesce(e.is_deleted, false) else e.id = any (p_people) end
     group by e.id
  ), half as (
    select c.*, l.min_grades, l.min_dated, 100.0 * c.on_time / nullif(c.dated, 0) as on_time_half,
           case when (select count(*) from commission_grade_points) < 5 then 'no_grade_points'
                when c.graded < l.min_grades then 'few_grades' end as reason
      from counted c cross join public._commission_kpi_limits() l
  ), scored as (
    select h.*, case when h.reason is null
                     then round(case when h.dated >= h.min_dated then (h.grades_half + h.on_time_half) / 2 else h.grades_half end, 6) end as score
      from half h
  )
  select s.id, jsonb_build_object(
           'cycleStart', c.cycle_start, 'cycleEnd', c.cycle_end,
           'score', round(s.score), 'scoreExact', s.score, 'reason', s.reason,
           'gradesHalf', case when s.reason is distinct from 'no_grade_points' then round(s.grades_half, 6) end,
           'onTimeHalf', round(s.on_time_half, 6),
           'grades', jsonb_build_object('count', s.graded, 'needed', s.min_grades, 'ungraded', s.ungraded),
           'groupTasks', jsonb_build_object('onTime', s.on_time, 'dated', s.dated, 'needed', s.min_dated, 'used', s.dated >= s.min_dated,
                                            'notYet', s.not_yet, 'onHold', s.on_hold, 'noRecord', s.no_record))
    from scored s cross join public._commission_cycle(p_day) c;
$$;
revoke all on function public._commission_kpi_scores(uuid[], date) from public, anon, authenticated;

-- The full facts of one person's score for the cycle a day falls in (a cycle's first day, usually): the above
-- and `tasks`, everything behind it, newest first: kind (task | group_task), title, day (what puts it in this
-- cycle), grade and what it is worth, and for a dated Group Task due (the Due Date that counts), doneOn and
-- timing. A Due Date that was moved carries currentDue and `moves` (from, to, on, by, counts).
-- #1907 keeps this as the fixed copy; #1908 reads score and scoreExact from it.
create or replace function public._commission_kpi_facts(p_employee_id uuid, p_day date)
returns jsonb
language sql
stable
set search_path = public
as $$
  select s.facts || jsonb_build_object('tasks', coalesce((
           select jsonb_agg(
                    jsonb_build_object('kind', i.kind, 'id', i.task_id, 'title', i.title, 'day', i.day)
                    || case when i.grade is null then '{}'::jsonb else jsonb_build_object('grade', i.grade, 'points', g.points) end
                    || case when i.timing is null then '{}'::jsonb
                            else jsonb_build_object('due', i.due, 'doneOn', i.done_on, 'timing', i.timing) end
                    || case when not i.moved then '{}'::jsonb
                            else jsonb_build_object('currentDue', i.current_due, 'moves', (
                              select jsonb_agg(jsonb_build_object('from', m.old_due, 'to', m.new_due, 'on', m.moved_on,
                                                                  'by', (select e.name from employees e where e.id = m.moved_by),
                                                                  'counts', m.counts) order by m.n)
                                from public._commission_due_moves(i.task_id) m)) end
                    order by i.day desc, i.kind, i.title, i.task_id)
             from public._commission_kpi_items(array[p_employee_id], p_day) i
             left join commission_grade_points g on g.grade = i.grade), '[]'::jsonb))
    from public._commission_kpi_scores(array[p_employee_id], p_day) s;
$$;
revoke all on function public._commission_kpi_facts(uuid, date) from public, anon, authenticated;

-- Who may see whose score. ----------------------------------------------------------------------------------

-- The people a head has, for the cycle a day falls in. Outside Sales: who holds a company position today in a
-- Commission Department they head today. Sales has no positions to go by, so: who has a Sales share on an SOR
-- won in that cycle (its Contract Date) that names them as Sales Director. Never themselves, never a deleted employee.
create or replace function public._commission_kpi_people(p_head_id uuid, p_day date)
returns table (employee_id uuid)
language sql
stable
set search_path = public
as $$
  with person as (
    select h.employee_id as id
      from public._commission_headed_departments(p_head_id) d
      join commission_departments x on x.id = d.department_id and not coalesce(x.key = 'sales' or lower(x.name) = 'sales', false)
      join commission_positions p on p.department_id = d.department_id
      join commission_position_holders h on h.position_id = p.id and h.opportunity_id is null
       and public._commission_holds_on(h.starts_on, h.ends_on, (now() at time zone 'Asia/Manila')::date)
    union
    select s.employee_id
      from public._commission_cycle(p_day) c
      join sales_opportunities o on o.sales_director_id = p_head_id and o.contract_date between c.cycle_start and c.cycle_end
       and public._commission_sor_eligible(o)
     cross join lateral public._commission_sor_shares(o) s
  )
  select e.id from person join employees e on e.id = person.id and not coalesce(e.is_deleted, false)
   where e.id <> p_head_id;
$$;
revoke all on function public._commission_kpi_people(uuid, date) from public, anon, authenticated;

-- What the caller may open: 'all' (the full view and HR), 'people' (a head) or null (their own score only).
-- _commission_sees_releases is that same pair: the full view and HR.
create or replace function public._commission_kpi_level(p_viewer uuid)
returns text
language sql
stable
set search_path = public
as $$
  select case when not exists (select 1 from employees e where e.id = p_viewer and not coalesce(e.is_deleted, false)) then null
              when public._commission_sees_releases(p_viewer) then 'all'
              when exists (select 1 from public._commission_headed_departments(p_viewer)) then 'people' end;
$$;
revoke all on function public._commission_kpi_level(uuid) from public, anon, authenticated;

create or replace function public.commission_kpi_access()
returns text
language sql
stable
security definer
set search_path = public
as $$ select public._commission_kpi_level(public.get_employee_id()) $$;
comment on function public.commission_kpi_access() is 'Which KPI Scores the caller may list: all, people (a head''s own) or null.';
revoke all on function public.commission_kpi_access() from public, anon;
grant execute on function public.commission_kpi_access() to authenticated;

-- The cycles to pick from: this one, back to the first one with a task, newest first (at most 12, six years).
create or replace function public._commission_kpi_cycles()
returns jsonb
language sql
stable
set search_path = public
as $$
  with this as (select c.cycle_start as day from public._commission_cycle((now() at time zone 'Asia/Manila')::date) c),
  first as (
    select (least((select min(created_at) from tasks), (select min(created_at) from committee_tasks)) at time zone 'Asia/Manila')::date as day
  )
  select jsonb_agg(jsonb_build_object('start', c.cycle_start, 'end', c.cycle_end) order by c.cycle_start desc)
    from this cross join first cross join generate_series(0, 11) as back(n)
   cross join lateral public._commission_cycle((this.day - make_interval(months => 6 * back.n))::date) c
   where back.n = 0 or c.cycle_end >= first.day;
$$;
revoke all on function public._commission_kpi_cycles() from public, anon, authenticated;

create or replace function public._commission_kpi_day(p_cycle date)
returns date
language plpgsql
stable
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_start date := (select c.cycle_start from public._commission_cycle(coalesce(p_cycle, v_today)) c);
begin
  if v_start > v_today then
    raise exception 'That cycle has not started yet.' using errcode = '22023';
  end if;
  return v_start;
end;
$$;
revoke all on function public._commission_kpi_day(date) from public, anon, authenticated;

-- One person's score and what is behind it: their own, or anyone's the caller may open. `p_cycle` is any day
-- of the cycle; without it, the cycle that is running.
create or replace function public.commission_kpi_score(p_employee_id uuid default null, p_cycle date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_day date;
  v_level text;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false)) then
    raise exception 'You can see only your own score.' using errcode = '42501';
  end if;
  v_day := public._commission_kpi_day(p_cycle);
  if v_person <> v_viewer then
    v_level := public._commission_kpi_level(v_viewer);
    if v_level is null then
      raise exception 'You can see only your own score.' using errcode = '42501';
    elsif v_level = 'people' and not exists (select 1 from public._commission_kpi_people(v_viewer, v_day) p where p.employee_id = v_person) then
      raise exception 'You can see only your own score and the scores of your people.' using errcode = '42501';
    elsif not exists (select 1 from employees e where e.id = v_person) then
      raise exception 'That person was not found.' using errcode = 'P0002';
    end if;
  end if;
  return public._commission_kpi_facts(v_person, v_day)
      || jsonb_build_object('employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
                            'isMine', v_person = v_viewer, 'cycles', public._commission_kpi_cycles());
end;
$$;
revoke all on function public.commission_kpi_score(uuid, date) from public, anon;
grant execute on function public.commission_kpi_score(uuid, date) to authenticated;

-- The Scores list of one cycle: everyone who is not deleted for the full view and HR, a head's own people for a head.
create or replace function public.commission_kpi_scores(p_cycle date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_level text := public._commission_kpi_level(v_viewer);
  v_day date;
  v_people uuid[];
begin
  if v_level is null then
    raise exception 'Only heads, HR and Management can open the scores. Your own is on My commission.' using errcode = '42501';
  end if;
  v_day := public._commission_kpi_day(p_cycle);
  if v_level = 'people' then
    v_people := array(select p.employee_id from public._commission_kpi_people(v_viewer, v_day) p);
  end if;
  return (
    select jsonb_build_object(
             'cycleStart', c.cycle_start, 'cycleEnd', c.cycle_end, 'cycles', public._commission_kpi_cycles(), 'level', v_level,
             'people', coalesce((
               select jsonb_agg(s.facts - 'cycleStart' - 'cycleEnd'
                                || jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatarPath', e.avatar_path),
                                                      'department', e.department) order by e.name, e.id)
                 from public._commission_kpi_scores(v_people, v_day) s join employees e on e.id = s.employee_id), '[]'::jsonb))
      from public._commission_cycle(v_day) c);
end;
$$;
revoke all on function public.commission_kpi_scores(date) from public, anon;
grant execute on function public.commission_kpi_scores(date) to authenticated;

notify pgrst, 'reload schema';
