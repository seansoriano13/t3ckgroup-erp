-- ==============================================================================
-- #1816 (spec #782): the office map on the Facilities page. One layout per floor,
-- kept only here: the layout of the office is private and never in the repo.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.facility_maps (
  floor smallint primary key check (floor between 1 and 50),
  layout jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- Functions

-- Any active employee reads; only facility_map_save writes.
alter table public.facility_maps enable row level security;
revoke all on public.facility_maps from public, anon, authenticated;
grant select on public.facility_maps to authenticated;
grant all on public.facility_maps to service_role;
drop policy if exists facility_maps_read on public.facility_maps;
create policy facility_maps_read on public.facility_maps for select to authenticated
  using (exists (select 1 from public.employees e
                  where e.id = (select public.get_employee_id()) and e.is_deleted is not true));

-- The shape of a layout -------------------------------------------------------

-- A list of p_min to p_max numbers, none past 10000.
create or replace function public._facilities_is_numbers(p_value jsonb, p_min int, p_max int)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $function$
  select case
    when jsonb_typeof(p_value) is distinct from 'array' then false
    when jsonb_array_length(p_value) not between p_min and p_max then false
    else not exists (
      select 1 from jsonb_array_elements(p_value) e
       where case when jsonb_typeof(e) = 'number' then abs((e #>> '{}')::numeric) > 10000 else true end)
  end;
$function$;

-- A list of at most 2000 entries. Not a list: one entry that is null, which every check refuses.
create or replace function public._facilities_entries(p_value jsonb)
returns setof jsonb
language sql
immutable
set search_path = public, pg_temp
as $function$
  select e from jsonb_array_elements(
    case when jsonb_typeof(p_value) = 'array' and jsonb_array_length(p_value) <= 2000 then p_value
         else '[null]'::jsonb end) e;
$function$;

create or replace function public._facilities_layout_ok(p_layout jsonb)
returns boolean
language plpgsql
immutable
set search_path = public, pg_temp
as $function$
declare
  c_needed constant text[] := array['version', 'size', 'ground', 'walls', 'columns', 'doors', 'dashed',
                                    'rails', 'voids', 'stairs', 'items', 'rooms'];
  v_key text;
  e jsonb;
begin
  if jsonb_typeof(p_layout) is distinct from 'object'
     or not p_layout ?& c_needed
     or exists (select 1 from jsonb_object_keys(p_layout) k where k <> all (c_needed || 'ladder'::text))
     or p_layout -> 'version' <> '1'::jsonb
     or not public._facilities_is_numbers(p_layout -> 'size', 2, 2)
     or (p_layout ? 'ladder' and not public._facilities_is_numbers(p_layout -> 'ladder', 4, 4)) then
    return false;
  end if;

  -- Rectangles [x, y, w, h].
  foreach v_key in array array['ground', 'columns', 'voids', 'stairs'] loop
    for e in select * from public._facilities_entries(p_layout -> v_key) loop
      if not public._facilities_is_numbers(e, 4, 4) then return false; end if;
    end loop;
  end loop;

  -- Lines [x1, y1, x2, y2]; anything after them must be null.
  foreach v_key in array array['dashed', 'rails'] loop
    for e in select * from public._facilities_entries(p_layout -> v_key) loop
      if jsonb_typeof(e) is distinct from 'array' then return false; end if;
      if not public._facilities_is_numbers(jsonb_path_query_array(e, '$[0 to 3]'), 4, 4)
         or exists (select 1 from jsonb_array_elements(e) with ordinality x(v, n) where n > 4 and v <> 'null'::jsonb) then
        return false;
      end if;
    end loop;
  end loop;

  -- Walls [x1, y1, x2, y2, thickness, gaps?].
  for e in select * from public._facilities_entries(p_layout -> 'walls') loop
    if jsonb_typeof(e) is distinct from 'array' then return false; end if;
    if jsonb_array_length(e) not between 5 and 6
       or not public._facilities_is_numbers(jsonb_path_query_array(e, '$[0 to 4]'), 5, 5) then
      return false;
    end if;
    if coalesce(e -> 5, 'null'::jsonb) <> 'null'::jsonb
       and exists (select 1 from public._facilities_entries(e -> 5) g where not public._facilities_is_numbers(g, 2, 2)) then
      return false;
    end if;
  end loop;

  -- Doors [hinge, leaf, jamb].
  for e in select * from public._facilities_entries(p_layout -> 'doors') loop
    if jsonb_typeof(e) is distinct from 'array' then return false; end if;
    if jsonb_array_length(e) <> 3
       or exists (select 1 from jsonb_array_elements(e) p where not public._facilities_is_numbers(p, 2, 2)) then
      return false;
    end if;
  end loop;

  -- Furniture [type, x, y] or [type, x, y, w, h].
  for e in select * from public._facilities_entries(p_layout -> 'items') loop
    if jsonb_typeof(e) is distinct from 'array' then return false; end if;
    if jsonb_array_length(e) not in (3, 5)
       or jsonb_typeof(e -> 0) <> 'string'
       or not public._facilities_is_numbers(e - 0, 2, 4) then
      return false;
    end if;
  end loop;

  for e in select * from public._facilities_entries(p_layout -> 'rooms') loop
    if jsonb_typeof(e) is distinct from 'object' then return false; end if;
    if not e ?& array['key', 'name', 'x', 'y', 'w', 'h', 'label']
       or exists (select 1 from jsonb_object_keys(e) k where k <> all (array['key', 'name', 'x', 'y', 'w', 'h', 'label', 'icon']))
       or jsonb_typeof(e -> 'key') <> 'string'
       or jsonb_typeof(e -> 'name') <> 'string'
       or length(btrim(e ->> 'key')) not between 1 and 40
       or length(btrim(e ->> 'name')) not between 1 and 60
       or (e ? 'icon' and jsonb_typeof(e -> 'icon') <> 'string')
       or not public._facilities_is_numbers(jsonb_build_array(e -> 'x', e -> 'y', e -> 'w', e -> 'h'), 4, 4)
       or not public._facilities_is_numbers(e -> 'label', 2, 2) then
      return false;
    end if;
  end loop;

  -- One room per key.
  return (select count(*) = count(distinct r ->> 'key') from jsonb_array_elements(p_layout -> 'rooms') r);
end;
$function$;

-- Saving ----------------------------------------------------------------------

create or replace function public.facility_map_save(p_floor int, p_layout jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id(); -- the caller check
  v_old jsonb;
begin
  if v_actor is null or not public._employee_has_access(v_actor, 'super_admin') then
    raise exception 'Only Super Admins set up the office map.' using errcode = '42501';
  end if;
  if p_floor is null or p_floor not between 1 and 50 then
    raise exception 'The floor is a number from 1 to 50.' using errcode = '22023';
  end if;
  if octet_length(p_layout::text) > 100000 then
    raise exception 'That office map is too big.' using errcode = '22023';
  end if;
  if not public._facilities_layout_ok(p_layout) then
    raise exception 'That is not an office map layout.' using errcode = '22023';
  end if;

  -- Two saves of one floor wait here.
  perform pg_advisory_xact_lock(hashtext('facility_maps'), p_floor);
  select layout into v_old from public.facility_maps where floor = p_floor;
  if v_old = p_layout then
    return;
  end if;

  insert into public.facility_maps (floor, layout, updated_at, updated_by)
  values (p_floor, p_layout, clock_timestamp(), v_actor)
  on conflict (floor) do update
    set layout = excluded.layout, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  -- The history names the rooms; the layout itself stays out of it.
  insert into public.facility_events (kind, actor_id, detail)
  values ('map_saved', v_actor, jsonb_build_object(
    'floor', p_floor,
    'from', case when v_old is null then null else
      jsonb_build_object('rooms', jsonb_path_query_array(v_old, '$.rooms[*].name')) end,
    'to', jsonb_build_object('rooms', jsonb_path_query_array(p_layout, '$.rooms[*].name'))));
end;
$function$;

revoke all on function public._facilities_is_numbers(jsonb, int, int) from public, anon, authenticated;
revoke all on function public._facilities_entries(jsonb) from public, anon, authenticated;
revoke all on function public._facilities_layout_ok(jsonb) from public, anon, authenticated;
revoke all on function public.facility_map_save(int, jsonb) from public, anon;
grant execute on function public.facility_map_save(int, jsonb) to authenticated, service_role;
