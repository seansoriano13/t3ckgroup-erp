-- ==============================================================================
-- #1831 (spec #1830): the access engine. See docs/adr/0064.
--
-- A right is one thing the app can give; an Access Group is a named set of rights
-- that people are put in. The old switches on employees stay, filled from the
-- groups in the same transaction, so a check that has not moved yet answers the
-- same. The helpers that answer for one kind of access keep their names and ask
-- the engine.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.access_rights (
  key text primary key,
  label text not null,
  has_view boolean not null default false
);

create table if not exists public.access_groups (
  id uuid primary key default gen_random_uuid(),
  -- Stable name for the starting groups; a person may rename them, never this.
  key text unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.access_group_rights (
  group_id uuid not null references public.access_groups (id) on delete cascade,
  right_key text not null references public.access_rights (key),
  level text not null default 'full' check (level in ('view', 'full')),
  primary key (group_id, right_key)
);

create table if not exists public.access_group_members (
  group_id uuid not null references public.access_groups (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (group_id, employee_id)
);

create index if not exists access_group_members_employee_idx
  on public.access_group_members (employee_id);

-- History. No foreign keys and the group's name kept, so a line outlives both.
create table if not exists public.access_log (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null,
  group_id uuid not null,
  group_name text,
  action text not null check (action in ('added', 'removed')),
  actor_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists access_log_employee_idx
  on public.access_log (employee_id, created_at desc);

-- Functions

-- Reading: HR and Super Admins. Writing: only the functions below. -------------

do $$
declare t text;
begin
  foreach t in array array['access_rights', 'access_groups', 'access_group_rights',
                           'access_group_members', 'access_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using ((select public.is_hr()) or (select public.is_super_admin()))',
      t || '_read', t);
  end loop;
end $$;

-- The one question ------------------------------------------------------------

-- What each person holds: the one definition of it. A deleted employee has
-- nothing. A view, not a function, so the helpers below stay one query each:
-- they run per row in policies, and a function calling a function is re-planned
-- on every call.
create or replace view public._access_held with (security_invoker = true) as
  select m.employee_id, r.right_key, r.level
    from public.access_group_members m
    join public.access_group_rights r on r.group_id = m.group_id
    join public.employees e on e.id = m.employee_id
   where e.is_deleted is not true;

revoke all on public._access_held from public, anon, authenticated;

-- Does this person have the right at this level? Full access includes View only.
-- Nobody has nothing. An unknown right or level raises (checked only when the
-- answer is no, so a yes costs one lookup).
create or replace function public._employee_has_access(
  p_employee uuid, p_right text, p_level text default 'full')
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
set plan_cache_mode = force_generic_plan
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if exists (
    select 1 from public._access_held h
     where h.employee_id = p_employee
       and h.right_key = p_right
       and (h.level = 'full' or p_level = 'view')
  ) and p_level in ('view', 'full') then
    return true;
  end if;
  if coalesce(p_level, '') not in ('view', 'full') then
    raise exception 'Unknown access level: %', p_level using errcode = '22023';
  end if;
  if not exists (select 1 from public.access_rights a where a.key = p_right) then
    raise exception 'Unknown right: %', p_right using errcode = '22023';
  end if;
  return false;
end;
$function$;

create or replace function public.has_access(p_right text, p_level text default 'full')
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select public._employee_has_access(public.get_employee_id(), p_right, p_level);
$function$;

create or replace function public._access_people(p_right text, p_level text default 'full')
returns setof uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  -- Raises on an unknown right or level, even when nobody holds it.
  perform public._employee_has_access(null, p_right, p_level);
  return query
    select distinct h.employee_id
      from public._access_held h
     where h.right_key = p_right
       and (h.level = 'full' or p_level = 'view');
end;
$function$;

-- The caller's own rights, as {"purchasing": "full", "sales": "view"}.
create or replace function public.my_access()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select coalesce(jsonb_object_agg(x.right_key, x.level), '{}'::jsonb)
    from (
      select h.right_key,
             case when bool_or(h.level = 'full') then 'full' else 'view' end as level
        from public._access_held h
       where h.employee_id = public.get_employee_id()
       group by h.right_key
    ) x;
$function$;

-- Keeping the old switches ----------------------------------------------------

-- The old switches of one employee row, by right key, null read as off.
create or replace function public._access_switches(e public.employees)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $function$
  select jsonb_build_object(
    'sales', coalesce(e.has_sales_flow, false),
    'retail', coalesce(e.has_retail_access, false),
    'bug_reports', coalesce(e.has_bug_report_access, false),
    'purchasing', coalesce(e.has_purchasing_flow, false),
    'finance', coalesce(e.has_finance_flow, false),
    'logistics', coalesce(e.has_logistics_flow, false),
    'task_flow', coalesce(e.has_task_flow, false),
    'leave_management', coalesce(e.can_manage_leaves, false),
    'flow_editor', coalesce(e.can_edit_sales_flows, false),
    'hr', coalesce(e.is_hr, false),
    'super_admin', coalesce(e.is_super_admin, false));
$function$;

-- Sets one person's switches to "has the right at Full through any group",
-- writing only when one differs. access.engine marks the write as the engine's.
create or replace function public._access_sync(p_employee uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_full text[];
  v_before text;
begin
  -- Two changes for one person wait here; the next statement then sees the other's.
  perform 1 from public.employees where id = p_employee for no key update;
  if not found then
    return;
  end if;

  select coalesce(array_agg(distinct r.right_key), '{}')
    into v_full
    from public.access_group_members m
    join public.access_group_rights r on r.group_id = m.group_id
   where m.employee_id = p_employee and r.level = 'full';

  v_before := coalesce(current_setting('access.engine', true), '');
  perform set_config('access.engine', 'on', true);

  -- A switch that is off keeps its null or false.
  update public.employees e set
    has_sales_flow = case when 'sales' = any(v_full) then true when e.has_sales_flow then false else e.has_sales_flow end,
    has_retail_access = 'retail' = any(v_full),
    has_bug_report_access = 'bug_reports' = any(v_full),
    has_purchasing_flow = 'purchasing' = any(v_full),
    has_finance_flow = 'finance' = any(v_full),
    has_logistics_flow = 'logistics' = any(v_full),
    has_task_flow = case when 'task_flow' = any(v_full) then true when e.has_task_flow then false else e.has_task_flow end,
    can_manage_leaves = 'leave_management' = any(v_full),
    can_edit_sales_flows = 'flow_editor' = any(v_full),
    is_hr = case when 'hr' = any(v_full) then true when e.is_hr then false else e.is_hr end,
    is_super_admin = case when 'super_admin' = any(v_full) then true when e.is_super_admin then false else e.is_super_admin end
   where e.id = p_employee
     and exists (
       select 1 from jsonb_each(public._access_switches(e)) s
        where (s.value = 'true'::jsonb) <> (s.key = any(v_full)));

  perform set_config('access.engine', v_before, true);
end;
$function$;

-- Who may give or take these rights. Raises; never a silent revert.
create or replace function public._access_assert_may_change(
  p_actor uuid, p_employee uuid, p_rights text[])
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
begin
  if public._employee_has_access(p_actor, 'super_admin') then
    return;
  end if;
  if not public._employee_has_access(p_actor, 'hr') then
    raise exception 'Only HR and Super Admins change who is in an Access Group.'
      using errcode = '42501';
  end if;
  if p_rights && array['super_admin', 'leave_management', 'flow_editor'] then
    raise exception 'Only a Super Admin gives or takes Super Admin, leave management or Flow editor access.'
      using errcode = '42501';
  end if;
  if p_actor = p_employee and p_rights && array['purchasing', 'finance', 'logistics'] then
    raise exception 'You cannot change your own Purchasing, Finance or Logistics access.'
      using errcode = '42501';
  end if;
end;
$function$;

-- Every membership change: a history line, then the switches.
create or replace function public._access_member_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_row public.access_group_members;
  v_actor uuid := public.get_employee_id();
  v_group text;
  v_action text := case when tg_op = 'INSERT' then 'added' else 'removed' end;
begin
  if tg_op = 'INSERT' then v_row := new; else v_row := old; end if;
  select name into v_group from public.access_groups where id = v_row.group_id;

  insert into public.access_log (employee_id, group_id, group_name, action, actor_id)
  values (v_row.employee_id, v_row.group_id, v_group, v_action, v_actor);

  -- The Activity Log too, for what a person did (the employee may be going away).
  if v_actor is not null then
    insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
    select v_actor, 'SYSTEM', 'EMPLOYEE', e.id::text,
           format('%s %s %s %s the %s Access Group.',
                  coalesce((select a.name from public.employees a where a.id = v_actor), 'Someone'),
                  v_action, e.name, case when tg_op = 'INSERT' then 'to' else 'from' end,
                  coalesce(v_group, 'deleted')),
           jsonb_build_object('event', 'ACCESS_GROUP_' || upper(v_action),
                              'employeeId', e.id, 'groupId', v_row.group_id)
      from public.employees e
     where e.id = v_row.employee_id;
  end if;

  -- A caller making several changes syncs once, at the end.
  if coalesce(current_setting('access.copying', true), '') <> 'on' then
    perform public._access_sync(v_row.employee_id);
  end if;
  return null;
end;
$function$;

drop trigger if exists access_group_members_changed on public.access_group_members;
create trigger access_group_members_changed
  after insert or delete on public.access_group_members
  for each row execute function public._access_member_changed();

-- View only is for the rights that have two levels.
create or replace function public._access_group_right_level()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if new.level = 'view' and not coalesce(
    (select has_view from public.access_rights where key = new.right_key), false)
  then
    raise exception 'The % right has one level: Full access.', new.right_key
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

drop trigger if exists access_group_right_level on public.access_group_rights;
create trigger access_group_right_level
  before insert or update on public.access_group_rights
  for each row execute function public._access_group_right_level();

-- A group that gives more or less moves the switches of everyone in it.
create or replace function public._access_group_rights_changed()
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
  perform public._access_sync(m.employee_id)
     from (select distinct employee_id from public.access_group_members
            where group_id = any(v_groups) order by employee_id) m;
  return null;
end;
$function$;

drop trigger if exists access_group_rights_changed on public.access_group_rights;
create trigger access_group_rights_changed
  after insert or update or delete on public.access_group_rights
  for each row execute function public._access_group_rights_changed();

-- Switch -> starting group, for the writes that still go to the switches: every
-- new employee, and an update with nobody signed in (or by the role simulator on
-- their own row, the only signed-in update the guard lets through).
create or replace function public._access_copy_switches()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid;
  v_new jsonb;
  v_old jsonb := '{}';
  v_on text[];
  v_off text[];
  v_before text;
begin
  if coalesce(current_setting('access.engine', true), '') = 'on' then
    return null;
  end if;

  v_new := public._access_switches(new);
  if tg_op = 'UPDATE' then
    v_old := public._access_switches(old);
  end if;

  select coalesce(array_agg(key) filter (where value = 'true'::jsonb
                    and v_old -> key is distinct from value), '{}'),
         coalesce(array_agg(key) filter (where value = 'false'::jsonb
                    and v_old -> key = 'true'::jsonb), '{}')
    into v_on, v_off
    from jsonb_each(v_new);

  if tg_op = 'INSERT' and v_on <> '{}' then
    v_actor := public.get_employee_id();
    if v_actor is not null and not exists (
      select 1 from public.employees where id = v_actor and is_role_simulator
    ) then
      perform public._access_assert_may_change(v_actor, new.id, v_on);
    end if;
  end if;

  v_before := coalesce(current_setting('access.copying', true), '');
  perform set_config('access.copying', 'on', true);
  insert into public.access_group_members (group_id, employee_id)
  select g.id, new.id from public.access_groups g where g.key = any(v_on)
  on conflict do nothing;
  delete from public.access_group_members m
   using public.access_groups g
   where g.id = m.group_id and g.key = any(v_off) and m.employee_id = new.id;
  perform set_config('access.copying', v_before, true);

  perform public._access_sync(new.id);
  return null;
end;
$function$;

-- Named to run before purchase_request_access_*, which asks the engine.
drop trigger if exists access_copy_switches_on_insert on public.employees;
create trigger access_copy_switches_on_insert
  after insert on public.employees
  for each row execute function public._access_copy_switches();

drop trigger if exists access_copy_switches_on_update on public.employees;
create trigger access_copy_switches_on_update
  after update on public.employees
  for each row
  when (
    (old.has_sales_flow, old.has_retail_access, old.has_bug_report_access, old.has_purchasing_flow,
     old.has_finance_flow, old.has_logistics_flow, old.has_task_flow, old.can_manage_leaves,
     old.can_edit_sales_flows, old.is_hr, old.is_super_admin)
    is distinct from
    (new.has_sales_flow, new.has_retail_access, new.has_bug_report_access, new.has_purchasing_flow,
     new.has_finance_flow, new.has_logistics_flow, new.has_task_flow, new.can_manage_leaves,
     new.can_edit_sales_flows, new.is_hr, new.is_super_admin)
  )
  execute function public._access_copy_switches();

-- Changing who is in a group --------------------------------------------------

create or replace function public.access_set_person_groups(p_employee uuid, p_groups uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_wanted uuid[] := coalesce(p_groups, '{}');
  v_add uuid[];
  v_remove uuid[];
  v_rights text[];
begin
  if v_actor is null then
    raise exception 'Only HR and Super Admins change who is in an Access Group.'
      using errcode = '42501';
  end if;
  perform 1 from public.employees where id = p_employee for no key update;
  if not found then
    raise exception 'That employee does not exist.' using errcode = 'P0002';
  end if;
  if exists (select 1 from unnest(v_wanted) w
              where not exists (select 1 from public.access_groups g where g.id = w)) then
    raise exception 'That Access Group does not exist.' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(distinct w), '{}') into v_add
    from unnest(v_wanted) w
   where not exists (select 1 from public.access_group_members m
                      where m.employee_id = p_employee and m.group_id = w);
  select coalesce(array_agg(m.group_id), '{}') into v_remove
    from public.access_group_members m
   where m.employee_id = p_employee and m.group_id <> all(v_wanted);
  select coalesce(array_agg(r.right_key), '{}') into v_rights
    from public.access_group_rights r
   where r.group_id = any(v_add || v_remove);

  perform public._access_assert_may_change(v_actor, p_employee, v_rights);

  perform set_config('access.copying', 'on', true);
  insert into public.access_group_members (group_id, employee_id)
  select w, p_employee from unnest(v_add) w
  on conflict do nothing;
  delete from public.access_group_members
   where employee_id = p_employee and group_id = any(v_remove);
  perform set_config('access.copying', '', true);

  perform public._access_sync(p_employee);
end;
$function$;

create or replace function public.access_add_member(p_employee uuid, p_group uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- The caller is checked by access_set_person_groups.
begin
  -- The row lock keeps the list still until it is written back.
  perform 1 from public.employees where id = p_employee for no key update;
  perform public.access_set_person_groups(p_employee, array(
    select group_id from public.access_group_members where employee_id = p_employee
  ) || p_group);
end;
$function$;

create or replace function public.access_remove_member(p_employee uuid, p_group uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- The caller is checked by access_set_person_groups.
begin
  perform 1 from public.employees where id = p_employee for no key update;
  perform public.access_set_person_groups(p_employee, array(
    select group_id from public.access_group_members
     where employee_id = p_employee and group_id is distinct from p_group
  ));
end;
$function$;

-- The guards on employees -----------------------------------------------------

-- Latest before this: 20270115090000_close_permission_holes. The per-switch
-- reverts and refusals are now one refusal; everything else is as it was.
create or replace function public.prevent_role_escalation()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_caller_id                UUID;
  v_caller_is_super_admin    BOOLEAN;
  v_caller_is_hr             BOOLEAN;
  v_caller_can_manage_leaves BOOLEAN;
  v_caller_is_role_simulator BOOLEAN;
  v_is_privileged            BOOLEAN;
BEGIN
  -- The engine filling the switches from the Access Groups (#1831).
  IF current_setting('access.engine', true) = 'on' THEN
    RETURN NEW;
  END IF;

  v_caller_id := public.get_employee_id();

  SELECT is_role_simulator INTO v_caller_is_role_simulator
  FROM   public.employees
  WHERE  id = v_caller_id;

  v_caller_is_super_admin    := public._employee_has_access(v_caller_id, 'super_admin');
  v_caller_is_hr             := public._employee_has_access(v_caller_id, 'hr');
  v_caller_can_manage_leaves := public._employee_has_access(v_caller_id, 'leave_management');

  v_is_privileged := (v_caller_is_super_admin IS TRUE OR v_caller_is_hr IS TRUE);

  -- Quote length (#1115). Only checked when the quote changes, so an older,
  -- longer quote does not block an unrelated edit of that person.
  IF NEW.dashboard_quote IS DISTINCT FROM OLD.dashboard_quote
     AND char_length(NEW.dashboard_quote) > 100
  THEN
    RAISE EXCEPTION 'The quote can be at most 100 characters.'
      USING ERRCODE = '23514';
  END IF;

  -- Banner address (#1116). Allowed: empty, an https:// address, or a storage
  -- path (no scheme before the first slash).
  IF NEW.dashboard_banner_path IS DISTINCT FROM OLD.dashboard_banner_path
     AND NEW.dashboard_banner_path IS NOT NULL
     AND NEW.dashboard_banner_path <> ''
     AND NEW.dashboard_banner_path !~* '^https://'
     AND NEW.dashboard_banner_path !~ '^[^:/]*/'
  THEN
    RAISE EXCEPTION 'The banner must be a web address that starts with https://.'
      USING ERRCODE = '23514';
  END IF;

  -- Only a Super Admin hands out role simulator access: a role simulator skips every check below,
  -- so HR granting it to themselves was a path to Super Admin. A caller with no employee row is the
  -- service role or a migration, and is trusted.
  IF v_caller_id IS NOT NULL
     AND NOT (v_caller_is_super_admin IS TRUE)
     AND NEW.is_role_simulator IS DISTINCT FROM OLD.is_role_simulator
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can change role simulator access.'
      USING ERRCODE = '42501';
  END IF;

  -- The sign-in email of a Super Admin or role simulator is theirs and a Super Admin's to change:
  -- HR moving it to an address they control, then issuing a password for it, signed HR in as them.
  IF v_caller_id IS NOT NULL
     AND NOT (v_caller_is_super_admin IS TRUE)
     AND OLD.id IS DISTINCT FROM v_caller_id
     AND (OLD.is_super_admin IS TRUE OR OLD.is_role_simulator IS TRUE)
     AND NEW.email IS DISTINCT FROM OLD.email
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can change a super-admin''s email.'
      USING ERRCODE = '42501';
  END IF;

  -- Access switches are written by the engine only (#1831). Unchanged values
  -- pass: the employee form sends them all. The staging role simulator keeps
  -- switching their own.
  IF v_caller_id IS NOT NULL
     AND NOT (v_caller_is_role_simulator IS TRUE AND OLD.id = v_caller_id)
     AND public._access_switches(NEW) IS DISTINCT FROM public._access_switches(OLD)
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: access is changed through Access Groups, not on the employee.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_is_role_simulator IS TRUE THEN
    RETURN NEW;
  END IF;

  -- The self-update allowlist lives in employees_self_update_allowlist().

  IF NOT v_is_privileged AND NEW.is_head IS DISTINCT FROM OLD.is_head THEN
    NEW.is_head := OLD.is_head;
  END IF;

  -- Call sign (#247). Only HR and Super Admins set one, their own included.
  IF v_caller_id IS NOT NULL
     AND NOT v_is_privileged
     AND NEW.call_sign IS DISTINCT FROM OLD.call_sign
  THEN
    NEW.call_sign := OLD.call_sign;
  END IF;

  -- Nobody edits their own hidden-navigation override — server-side, not by
  -- hiding the control — and only HR/Super Admin may edit anyone else's.
  IF NEW.hidden_nav_keys IS DISTINCT FROM OLD.hidden_nav_keys THEN
    IF OLD.id = v_caller_id OR NOT v_is_privileged THEN
      NEW.hidden_nav_keys := OLD.hidden_nav_keys;
    END IF;
  END IF;

  IF v_caller_can_manage_leaves IS TRUE
     AND NOT v_is_privileged
     AND OLD.id IS DISTINCT FROM v_caller_id
  THEN
    NEW := jsonb_populate_record(OLD, jsonb_build_object(
      'offset_hours_balance', NEW.offset_hours_balance,
      'sil_hours_balance', NEW.sil_hours_balance,
      'updated_at', NEW.updated_at
    ));
  END IF;

  RETURN NEW;
END;
$function$;

-- Latest before this: 20270115090000_close_permission_holes. Asks the engine
-- whether the caller is a Super Admin.
create or replace function public.prevent_privileged_flags_on_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_caller_id                UUID;
  v_caller_is_role_simulator BOOLEAN;
BEGIN
  IF NEW.is_super_admin IS NOT TRUE
     AND NEW.can_manage_leaves IS NOT TRUE
     AND NEW.can_edit_sales_flows IS NOT TRUE
     AND NEW.is_role_simulator IS NOT TRUE
  THEN
    RETURN NEW;
  END IF;

  v_caller_id := public.get_employee_id();

  -- No employee row: the service role or a migration. Trusted.
  IF v_caller_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF public._employee_has_access(v_caller_id, 'super_admin') THEN
    RETURN NEW;
  END IF;

  SELECT is_role_simulator INTO v_caller_is_role_simulator
  FROM   public.employees
  WHERE  id = v_caller_id;

  -- Role simulator access skips the update checks, so only a Super Admin may create it.
  IF NEW.is_role_simulator IS TRUE THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can give role simulator access.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_is_role_simulator IS TRUE THEN
    RETURN NEW;
  END IF;

  IF NEW.is_super_admin IS TRUE THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can create a super-admin.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.can_manage_leaves IS TRUE THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can set leave-management access.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.can_edit_sales_flows IS TRUE THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can give Flow editor access.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- Latest before this: 20261219200000_1115_self_update_allowlist. Runs as the
-- caller, so it asks has_access().
create or replace function public.employees_self_update_allowlist()
returns trigger
language plpgsql
security invoker
set search_path to 'public'
as $function$
DECLARE
  v_caller_id    UUID;
  v_privileged   BOOLEAN;
  v_simulator    BOOLEAN;
  v_self_allowed text[] := ARRAY[
    'avatar_path', 'dashboard_banner_path', 'dashboard_quote', 'signature_path',
    'updated_at', 'last_seen_changelog_version'
  ];
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  v_caller_id := public.get_employee_id();
  IF v_caller_id IS NULL OR OLD.id <> v_caller_id THEN
    RETURN NEW;
  END IF;

  v_privileged := public.has_access('super_admin') OR public.has_access('hr');
  v_simulator  := (OLD.is_role_simulator IS TRUE);

  -- A leave function moving this person's balance (see below).
  IF current_setting('app.leave_balance_write', true) = 'on' THEN
    v_self_allowed := v_self_allowed || ARRAY['offset_hours_balance', 'sil_hours_balance'];
  END IF;

  IF NOT v_privileged
     AND NOT v_simulator
     AND (to_jsonb(NEW) - v_self_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_self_allowed)
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: you can change only your avatar, banner, quote and signature.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- The helpers for one kind of access ------------------------------------------
-- Same names, signatures, volatility and answers; each now asks the engine, and
-- means Full access. The four by-email ones still answer NULL to a caller with
-- no employee row (callers and the service role depend on it).

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = e.id and h.level = 'full'
                    and h.right_key = 'super_admin')
    from public.employees e where e.email = auth.jwt() ->> 'email';
$function$;

create or replace function public.is_hr()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = e.id and h.level = 'full'
                    and h.right_key = 'hr')
    from public.employees e where e.email = auth.jwt() ->> 'email';
$function$;

create or replace function public.can_manage_leaves()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = e.id and h.level = 'full'
                    and h.right_key = 'leave_management')
    from public.employees e where e.email = auth.jwt() ->> 'email';
$function$;

create or replace function public.can_edit_sales_flows()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = e.id and h.level = 'full'
                    and h.right_key = 'flow_editor')
    from public.employees e where e.email = auth.jwt() ->> 'email';
$function$;

create or replace function public._employee_has_purchasing_access(p_employee_id uuid)
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = p_employee_id and h.level = 'full'
                    and h.right_key = 'purchasing');
$function$;

-- Asks itself rather than through the function above: nesting re-plans per call.
create or replace function public.has_purchasing_access()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key = 'purchasing');
$function$;

create or replace function public.has_finance_access()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key = 'finance');
$function$;

create or replace function public.has_logistics_access()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key = 'logistics');
$function$;

create or replace function public.can_handle_retail_queue()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key in ('super_admin', 'retail'));
$function$;

create or replace function public.can_read_bug_reports()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key in ('super_admin', 'bug_reports'));
$function$;

create or replace function public.can_manage_venues()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key in ('hr', 'super_admin'));
$function$;

create or replace function public.can_manage_activity_settings()
returns boolean language sql stable security definer set search_path = ''
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = public.get_employee_id() and h.level = 'full'
                    and h.right_key in ('hr', 'super_admin'));
$function$;

create or replace function public.can_manage_group_tasks()
returns boolean language sql stable security definer set search_path = public
as $function$
  select coalesce(
    (select e.is_head
         or exists (select 1 from public._access_held h
                  where h.employee_id = e.id and h.level = 'full'
                    and h.right_key in ('hr', 'super_admin'))
       from public.employees e
      where e.id = public.get_employee_id() and e.is_deleted is not true),
    false
  )
$function$;

-- IPAS readers: any of these rights, or a place on a sign-off list.
create or replace function public._ipas_employee_can_read(p_employee_id uuid)
returns boolean language sql stable security definer set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (
    select 1 from employees e
    where e.id = p_employee_id
      and not coalesce(e.is_deleted, false)
      and (
        exists (select 1 from _access_held h
                 where h.employee_id = e.id and h.level = 'full'
                   and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
        or exists (
          select 1 from ipas_signer_lists l
           where l.employee_id = e.id
             and l.list_key not in ('payers', 'request_approvers')
             and l.list_key not like 'transmittal\_%' escape '\'
        )
      )
  );
$function$;

create or replace function public.ipas_can_read()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (
        exists (select 1 from _access_held h
                 where h.employee_id = e.id and h.level = 'full'
                   and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
        or exists (
          select 1 from ipas_signer_lists l
           where l.employee_id = e.id
             and l.list_key not in ('payers', 'request_approvers')
             and l.list_key not like 'transmittal\_%' escape '\'
        )
      )
  );
$function$;

create or replace function public.ipas_can_read_bank_details()
returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (
        exists (select 1 from _access_held h
                 where h.employee_id = e.id and h.level = 'full'
                   and h.right_key in ('purchasing', 'finance', 'super_admin'))
        or exists (
          select 1 from ipas_signer_lists l
          where l.employee_id = e.id
            and l.list_key in ('s1_approved', 's3_approved')
        )
      )
  );
$function$;

create or replace function public._approval_time_off_staff()
returns setof uuid language sql stable security definer set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers).
  select public._access_people('hr')
  union select public._access_people('super_admin')
  union select public._access_people('leave_management');
$function$;

create or replace function public._approval_activity_staff()
returns setof uuid language sql stable security definer set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers).
  select public._access_people('hr')
  union select public._access_people('super_admin');
$function$;

-- Who may call what -----------------------------------------------------------

revoke all on function public._employee_has_access(uuid, text, text) from public, anon, authenticated;
revoke all on function public._access_people(text, text) from public, anon, authenticated;
revoke all on function public._access_switches(public.employees) from public, anon, authenticated;
revoke all on function public._access_sync(uuid) from public, anon, authenticated;
revoke all on function public._access_assert_may_change(uuid, uuid, text[]) from public, anon, authenticated;
revoke all on function public._access_member_changed() from public, anon, authenticated;
revoke all on function public._access_group_rights_changed() from public, anon, authenticated;
revoke all on function public._access_group_right_level() from public, anon, authenticated;
revoke all on function public._access_copy_switches() from public, anon, authenticated;

revoke all on function public.has_access(text, text) from public, anon;
revoke all on function public.my_access() from public, anon;
revoke all on function public.access_set_person_groups(uuid, uuid[]) from public, anon;
revoke all on function public.access_add_member(uuid, uuid) from public, anon;
revoke all on function public.access_remove_member(uuid, uuid) from public, anon;
grant execute on function public.has_access(text, text) to authenticated, service_role;
grant execute on function public.my_access() to authenticated, service_role;
grant execute on function public.access_set_person_groups(uuid, uuid[]) to authenticated, service_role;
grant execute on function public.access_add_member(uuid, uuid) to authenticated, service_role;
grant execute on function public.access_remove_member(uuid, uuid) to authenticated, service_role;

-- The rights and the starting groups ------------------------------------------

insert into public.access_rights (key, label, has_view)
values
  ('sales', 'Sales', true),
  ('retail', 'Retail', false),
  ('bug_reports', 'Bug Reports', false),
  ('purchasing', 'Purchasing', true),
  ('finance', 'Finance', true),
  ('logistics', 'Logistics', false),
  ('task_flow', 'Task Flow', false),
  ('leave_management', 'Leave management', false),
  ('flow_editor', 'Flow editor', false),
  ('hr', 'HR', false),
  ('super_admin', 'Super Admin', false)
on conflict (key) do update set label = excluded.label, has_view = excluded.has_view;

-- A group gets its right only when it is first made, so a later run never gives
-- back what someone took out of it.
with made as (
  insert into public.access_groups (key, name)
  select r.key, r.label from public.access_rights r
  on conflict (key) do nothing
  returning id, key
)
insert into public.access_group_rights (group_id, right_key, level)
select id, key, 'full' from made
on conflict do nothing;

-- Puts people in the starting group for each switch that no group of theirs
-- gives yet. The migration runs it once; a local restore that loaded employees
-- with triggers off runs it again (scripts/seed-restore.mjs).
create or replace function public._access_fill_from_switches()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  perform set_config('access.copying', 'on', true);
  insert into public.access_group_members (group_id, employee_id)
  select g.id, e.id
    from public.employees e
    cross join lateral jsonb_each(public._access_switches(e)) s
    join public.access_groups g on g.key = s.key
   where s.value = 'true'::jsonb
     and not exists (
       select 1 from public.access_group_members m
         join public.access_group_rights r on r.group_id = m.group_id
        where m.employee_id = e.id and r.right_key = s.key and r.level = 'full')
  on conflict do nothing;
  perform set_config('access.copying', '', true);
end;
$function$;

revoke all on function public._access_fill_from_switches() from public, anon, authenticated;

select public._access_fill_from_switches();
