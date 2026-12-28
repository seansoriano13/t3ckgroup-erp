-- ==============================================================================
-- #1854 (spec #782): the Facilities page. Areas that get cleaned, what was done to
-- each on each Manila day, and a history line for every action (ADR 0061). Adds
-- the `facilities` right and its Access Group to the engine (ADR 0064).
--
-- A day is kept per area and Manila date, so a new day is empty by itself. Later
-- tickets hook into facility_area_days with triggers of their own.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.facility_areas (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  floor smallint check (floor between 1 and 50),
  -- null is every day; otherwise ISO weekdays, Monday = 1.
  weekdays smallint[] check (weekdays is null or (cardinality(weekdays) > 0 and weekdays <@ '{1,2,3,4,5,6,7}'::smallint[])),
  sort_order int not null default 0,
  active boolean not null default true,
  retired_at timestamptz,
  map_room text,
  created_at timestamptz not null default now()
);

create unique index if not exists facility_areas_name_floor_key
  on public.facility_areas (lower(name), coalesce(floor, 0)) where active;

-- One row: the area was handled that day. No row: not yet.
create table if not exists public.facility_area_days (
  area_id uuid not null references public.facility_areas (id) on delete cascade,
  work_date date not null,
  status text not null check (status in ('clean', 'skipped')),
  done_by uuid,
  done_at timestamptz not null default now(),
  skip_reason text,
  primary key (area_id, work_date)
);

create index if not exists facility_area_days_date_idx on public.facility_area_days (work_date);

-- History. No foreign keys, so a line outlives what it is about. `kind` has no
-- check: later tickets add kinds.
create table if not exists public.facility_events (
  id uuid primary key default gen_random_uuid(),
  area_id uuid,
  work_date date,
  kind text not null,
  actor_id uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists facility_events_area_idx on public.facility_events (area_id, created_at desc);

-- Functions

-- Any active employee reads; only the functions below write.
do $$
declare t text;
begin
  foreach t in array array['facility_areas', 'facility_area_days', 'facility_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (exists (select 1 from public.employees e
                         where e.id = (select public.get_employee_id()) and e.is_deleted is not true))',
      t || '_read', t);
  end loop;
end $$;

-- The right and its Access Group ----------------------------------------------

insert into public.access_rights (key, label, has_view)
values ('facilities', 'Facilities', false)
on conflict (key) do nothing;

-- People are put in only when the group is first made, so a later run never puts
-- back someone who was taken out.
do $$
declare v_group uuid;
begin
  insert into public.access_groups (key, name)
  values ('facilities', 'Facilities')
  on conflict (key) do nothing
  returning id into v_group;

  if v_group is not null then
    insert into public.access_group_rights (group_id, right_key, level)
    values (v_group, 'facilities', 'full');
    insert into public.access_group_members (group_id, employee_id)
    select v_group, e.id from public.employees e
     where e.sub_department = 'FACILITIES MGMT' and e.is_deleted is not true;
  end if;
end $$;

-- The starting areas (spec #782). HR sets the floors.
insert into public.facility_areas (name, sort_order)
select v.name, v.ord
  from unnest(array[
    'Admin office', 'Sales office', 'Reception', 'Conference Room', 'TCA office', 'Studio', 'Stock room',
    'Comfort rooms', 'Elevator', 'Railings', 'Floors and stairs to the ground floor'
  ]) with ordinality as v(name, ord)
 where not exists (select 1 from public.facility_areas);

-- The day ---------------------------------------------------------------------

create or replace function public.facilities_today()
returns date
language sql
stable
set search_path = public, pg_temp
as $function$
  select (now() at time zone 'Asia/Manila')::date;
$function$;

-- Refuses anyone without the Facilities right, and a date that is not today: a
-- page left open overnight must not tick the new day. Returns the caller.
create or replace function public._facilities_assert_may_tick(p_date date)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design beyond this one: EXECUTE is revoked from anon and authenticated.
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null or not public._employee_has_access(v_actor, 'facilities') then
    raise exception 'Only Facilities staff can do this.' using errcode = '42501';
  end if;
  if p_date is distinct from public.facilities_today() then
    raise exception 'The day has changed. Refresh the page.' using errcode = '22023';
  end if;
  return v_actor;
end;
$function$;

create or replace function public.facilities_tick(p_area uuid, p_date date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_tick(p_date); -- the caller check
  v_active boolean;
  v_before text;
begin
  -- Two ticks of one area wait here.
  select active into v_active from public.facility_areas where id = p_area for no key update;
  if not found then
    raise exception 'That area does not exist.' using errcode = 'P0002';
  end if;
  if not v_active then
    raise exception 'That area has been retired.' using errcode = '22023';
  end if;

  select status into v_before from public.facility_area_days where area_id = p_area and work_date = p_date;
  -- Already clean: the first person keeps it.
  if v_before = 'clean' then
    return;
  end if;

  insert into public.facility_area_days (area_id, work_date, status, done_by, done_at, skip_reason)
  values (p_area, p_date, 'clean', v_actor, clock_timestamp(), null)
  on conflict (area_id, work_date) do update
    set status = excluded.status, done_by = excluded.done_by, done_at = excluded.done_at, skip_reason = null;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (p_area, p_date, 'ticked', v_actor,
          jsonb_build_object('from', coalesce(v_before, 'not_yet'), 'to', 'clean'));
end;
$function$;

create or replace function public.facilities_untick(p_area uuid, p_date date)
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
   where area_id = p_area and work_date = p_date and status = 'clean'
  returning * into v_row;
  if v_row.area_id is null then
    return;
  end if;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (p_area, p_date, 'unticked', v_actor,
          jsonb_build_object('from', 'clean', 'to', 'not_yet', 'done_by', v_row.done_by, 'done_at', v_row.done_at));
end;
$function$;

-- Setting up areas: HR and Super Admins ---------------------------------------

create or replace function public._facilities_assert_may_set_up()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design beyond this one: EXECUTE is revoked from anon and authenticated.
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null
     or not (public._employee_has_access(v_actor, 'hr') or public._employee_has_access(v_actor, 'super_admin')) then
    raise exception 'Only HR and Super Admins set up Facilities areas.' using errcode = '42501';
  end if;
  return v_actor;
end;
$function$;

-- p_id null makes a new area, at the end of the list. p_weekdays null is every day.
create or replace function public.facility_area_save(
  p_id uuid, p_name text, p_floor int, p_weekdays int[], p_map_room text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_set_up(); -- the caller check
  v_name text := btrim(coalesce(p_name, ''));
  v_room text := nullif(btrim(coalesce(p_map_room, '')), '');
  v_days smallint[];
  v_old public.facility_areas;
  v_id uuid := p_id;
  v_detail jsonb := '{}';
begin
  if v_name = '' then
    raise exception 'Give the area a name.' using errcode = '22023';
  end if;
  if p_floor is not null and p_floor not between 1 and 50 then
    raise exception 'The floor is a number from 1 to 50.' using errcode = '22023';
  end if;
  if p_weekdays is not null then
    select array_agg(distinct d order by d) into v_days from unnest(p_weekdays) d;
    if v_days is null then
      raise exception 'Choose at least one weekday.' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(v_days) d where d is null or d not between 1 and 7) then
      raise exception 'A weekday is a number from 1 (Monday) to 7 (Sunday).' using errcode = '22023';
    end if;
  end if;

  begin
    if p_id is null then
      insert into public.facility_areas (name, floor, weekdays, map_room, sort_order)
      select v_name, p_floor, v_days, v_room, coalesce(max(a.sort_order), 0) + 1 from public.facility_areas a
      returning id into v_id;
      insert into public.facility_events (area_id, kind, actor_id, detail)
      values (v_id, 'area_added', v_actor,
              jsonb_build_object('name', v_name, 'floor', p_floor, 'weekdays', v_days));
    else
      select * into v_old from public.facility_areas where id = p_id for no key update;
      if not found then
        raise exception 'That area does not exist.' using errcode = 'P0002';
      end if;
      if v_old.name is distinct from v_name then
        v_detail := v_detail || jsonb_build_object('name', jsonb_build_object('from', v_old.name, 'to', v_name));
      end if;
      if v_old.floor is distinct from p_floor then
        v_detail := v_detail || jsonb_build_object('floor', jsonb_build_object('from', v_old.floor, 'to', p_floor));
      end if;
      if v_old.weekdays is distinct from v_days then
        v_detail := v_detail || jsonb_build_object('weekdays', jsonb_build_object('from', v_old.weekdays, 'to', v_days));
      end if;
      if v_old.map_room is distinct from v_room then
        v_detail := v_detail || jsonb_build_object('map_room', jsonb_build_object('from', v_old.map_room, 'to', v_room));
      end if;
      if v_detail <> '{}' then
        update public.facility_areas
           set name = v_name, floor = p_floor, weekdays = v_days, map_room = v_room
         where id = p_id;
        insert into public.facility_events (area_id, kind, actor_id, detail)
        values (p_id, 'area_changed', v_actor, v_detail);
      end if;
    end if;
  exception when unique_violation then
    raise exception 'There is already an area with that name on that floor.' using errcode = '23505';
  end;
  return v_id;
end;
$function$;

-- Off retires an area (its history stays); On restores it.
create or replace function public.facility_area_set_active(p_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_set_up(); -- the caller check
  v_active boolean;
begin
  select active into v_active from public.facility_areas where id = p_id for no key update;
  if not found then
    raise exception 'That area does not exist.' using errcode = 'P0002';
  end if;
  if p_active is null or v_active = p_active then
    return;
  end if;

  begin
    update public.facility_areas
       set active = p_active, retired_at = case when p_active then null else clock_timestamp() end
     where id = p_id;
  exception when unique_violation then
    raise exception 'There is already an area with that name on that floor.' using errcode = '23505';
  end;

  insert into public.facility_events (area_id, kind, actor_id, detail)
  values (p_id, case when p_active then 'area_restored' else 'area_retired' end, v_actor,
          jsonb_build_object('from', case when v_active then 'on' else 'off' end,
                             'to', case when p_active then 'on' else 'off' end));
end;
$function$;

create or replace function public.facility_areas_reorder(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_set_up(); -- the caller check
  v_before jsonb;
  v_after jsonb;
  v_changed int;
begin
  select jsonb_agg(name order by sort_order, name) into v_before from public.facility_areas;

  update public.facility_areas a set sort_order = w.ord
    from unnest(p_ids) with ordinality as w(id, ord)
   where a.id = w.id and a.sort_order is distinct from w.ord;
  get diagnostics v_changed = row_count;
  if v_changed = 0 then
    return;
  end if;

  select jsonb_agg(name order by sort_order, name) into v_after from public.facility_areas;
  insert into public.facility_events (kind, actor_id, detail)
  values ('areas_reordered', v_actor, jsonb_build_object('from', v_before, 'to', v_after));
end;
$function$;

revoke all on function public._facilities_assert_may_tick(date) from public, anon, authenticated;
revoke all on function public._facilities_assert_may_set_up() from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'facilities_today()', 'facilities_tick(uuid, date)', 'facilities_untick(uuid, date)',
    'facility_area_save(uuid, text, int, int[], text)', 'facility_area_set_active(uuid, boolean)',
    'facility_areas_reorder(uuid[])'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
