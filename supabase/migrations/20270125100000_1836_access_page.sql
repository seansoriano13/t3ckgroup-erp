-- ==============================================================================
-- #1836 (spec #1830, ADR 0064): the Access page.
--
-- 1. Why a group is locked, for the screen (access_group_choices).
-- 2. A new employee and their Access Groups, saved together (access_create_employee).
-- 3. A signal that a person's access changed, so their open app reads it again
--    (access_stamps, in the realtime publication; docs/realtime-policy.md).
-- 4. HR reads who is on the IPAS sign-off lists. Changing them does not change.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.access_stamps (
  employee_id uuid primary key references public.employees (id) on delete cascade,
  changed_at timestamptz not null default now()
);

-- Functions

alter table public.access_stamps enable row level security;
revoke all on public.access_stamps from public, anon, authenticated;
grant select on public.access_stamps to authenticated;
grant all on public.access_stamps to service_role;

drop policy if exists access_stamps_own_read on public.access_stamps;
create policy access_stamps_own_read on public.access_stamps
  for select to authenticated
  using (employee_id = (select public.get_employee_id()));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'access_stamps'
  ) then
    alter publication supabase_realtime add table public.access_stamps;
  end if;
end $$;

create or replace function public._access_stamp(p_employee uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
  -- Nothing for an employee on the way out: the select finds no row.
  insert into public.access_stamps (employee_id, changed_at)
  select e.id, clock_timestamp() from public.employees e where e.id = p_employee
  on conflict (employee_id) do update set changed_at = excluded.changed_at;
$function$;

create or replace function public._access_member_stamp()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public._access_stamp(case when tg_op = 'DELETE' then old.employee_id else new.employee_id end);
  return null;
end;
$function$;

drop trigger if exists access_group_members_stamp on public.access_group_members;
create trigger access_group_members_stamp
  after insert or delete on public.access_group_members
  for each row execute function public._access_member_stamp();

-- A group's rights or levels changed: everyone in it, also when no switch moves
-- (View only).
create or replace function public._access_group_rights_stamp()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_groups uuid[];
begin
  v_groups := case tg_op
    when 'INSERT' then array[new.group_id]
    when 'DELETE' then array[old.group_id]
    else array[old.group_id, new.group_id] end;
  perform public._access_stamp(m.employee_id)
     from (select distinct employee_id from public.access_group_members
            where group_id = any(v_groups) order by employee_id) m;
  return null;
end;
$function$;

drop trigger if exists access_group_rights_stamp on public.access_group_rights;
create trigger access_group_rights_stamp
  after insert or update or delete on public.access_group_rights
  for each row execute function public._access_group_rights_stamp();

revoke all on function public._access_stamp(uuid) from public, anon, authenticated;
revoke all on function public._access_member_stamp() from public, anon, authenticated;
revoke all on function public._access_group_rights_stamp() from public, anon, authenticated;

-- Who may give what -----------------------------------------------------------

-- The one statement of the rules: why p_actor may not give or take these rights
-- for p_employee, or null when they may. p_employee is null for a new employee.
create or replace function public._access_refusal(
  p_actor uuid, p_employee uuid, p_rights text[])
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if public._employee_has_access(p_actor, 'super_admin') then
    return null;
  end if;
  if not public._employee_has_access(p_actor, 'hr') then
    return 'Only HR and Super Admins change who is in an Access Group.';
  end if;
  if p_rights && array['super_admin', 'leave_management', 'flow_editor'] then
    return 'Only a Super Admin gives or takes Super Admin, leave management or Flow editor access.';
  end if;
  if p_actor = p_employee and p_rights && array['purchasing', 'finance', 'logistics'] then
    return 'You cannot change your own Purchasing, Finance or Logistics access.';
  end if;
  return null;
end;
$function$;

-- Latest before this: 20270125090000_1831_access_engine. Same answers; the
-- rules now live in _access_refusal so the screen can read them.
create or replace function public._access_assert_may_change(
  p_actor uuid, p_employee uuid, p_rights text[])
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_refusal text := public._access_refusal(p_actor, p_employee, p_rights);
begin
  if v_refusal is not null then
    raise exception '%', v_refusal using errcode = '42501';
  end if;
end;
$function$;

revoke all on function public._access_refusal(uuid, uuid, text[]) from public, anon, authenticated;
revoke all on function public._access_assert_may_change(uuid, uuid, text[]) from public, anon, authenticated;

-- For every Access Group: why the caller may not put this person in it or take
-- them out, or null. HR and Super Admins only.
create or replace function public.access_group_choices(p_employee uuid default null)
returns table (group_id uuid, refusal text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
begin
  if not (public._employee_has_access(v_actor, 'hr') or public._employee_has_access(v_actor, 'super_admin')) then
    raise exception 'Only HR and Super Admins change who is in an Access Group.'
      using errcode = '42501';
  end if;
  return query
    select g.id,
           public._access_refusal(v_actor, p_employee, array(
             select r.right_key from public.access_group_rights r where r.group_id = g.id))
      from public.access_groups g;
end;
$function$;

revoke all on function public.access_group_choices(uuid) from public, anon;
grant execute on function public.access_group_choices(uuid) to authenticated;

-- A new employee and their groups, or neither. ----------------------------------

-- Runs as the caller, so who may create an employee (the policy and the insert
-- guards) is as before. The switches start off and are filled from the groups,
-- which access_change_person_groups checks.
create or replace function public.access_create_employee(p_employee jsonb, p_groups uuid[])
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  v_row jsonb;
  v_columns text;
  v_id uuid;
begin
  v_row := coalesce(p_employee, '{}'::jsonb) || jsonb_build_object(
    'has_sales_flow', false, 'has_retail_access', false, 'has_bug_report_access', false,
    'has_purchasing_flow', false, 'has_finance_flow', false, 'has_logistics_flow', false,
    'has_task_flow', false, 'can_manage_leaves', false, 'can_edit_sales_flows', false,
    'is_hr', false, 'is_super_admin', false);

  -- Only the columns sent, so the rest keep their defaults.
  select string_agg(quote_ident(a.attname), ', ') into v_columns
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.employees'::regclass
     and a.attnum > 0 and not a.attisdropped
     and v_row ? a.attname::text;

  execute format(
    'insert into public.employees (%1$s)
     select %1$s from jsonb_populate_record(null::public.employees, $1)
     returning id', v_columns)
    into v_id using v_row;

  perform public.access_change_person_groups(v_id, p_groups, '{}');
  return v_id;
end;
$function$;

revoke all on function public.access_create_employee(jsonb, uuid[]) from public, anon;
grant execute on function public.access_create_employee(jsonb, uuid[]) to authenticated;

-- Sign-off lists: HR sees who is on them. Changing them stays with Super Admins.
drop policy if exists ipas_signer_lists_hr_read on public.ipas_signer_lists;
create policy ipas_signer_lists_hr_read on public.ipas_signer_lists
  for select to authenticated
  using ((select public.is_hr()));
