-- ============================================================================
-- Close four permission holes found in an edge-case review (staging).
--
-- 1. HR could make themselves Super Admin. prevent_role_escalation skips every check for a role
--    simulator, and nothing stopped HR from setting is_role_simulator on their own row. HR could
--    also change a Super Admin's sign-in email to one they control, then issue a password for it.
--    Now only a Super Admin changes is_role_simulator (on update and on insert) or a Super Admin's
--    / role simulator's email.
-- 2. canvass_fill_from_winner (SECURITY DEFINER) could be called by anyone, the public anon key
--    included, and rewrote a request line's price from any supplier's quote. Only the winner
--    trigger calls it, so execute is revoked from callers.
-- 3. Any department head could edit, reassign or delete any task in any department. Heads now
--    manage tasks of their own department, or tasks reported to them, as the review guard
--    (tasks_guard_review) already assumes.
-- 4. An employee could cancel an approved SIL, Offset or LWOP whose first day has passed with a
--    direct update (the cancel functions refuse this, the table did not). The unpaid LWOP then
--    dropped out of the month. The table now applies the same first-day rule to the employee.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_role_escalation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id                UUID;
  v_caller_is_super_admin    BOOLEAN;
  v_caller_is_hr             BOOLEAN;
  v_caller_can_manage_leaves BOOLEAN;
  v_caller_is_role_simulator BOOLEAN;
  v_is_privileged            BOOLEAN;
BEGIN
  v_caller_id := public.get_employee_id();

  SELECT is_super_admin, is_hr, can_manage_leaves, is_role_simulator
  INTO   v_caller_is_super_admin, v_caller_is_hr, v_caller_can_manage_leaves, v_caller_is_role_simulator
  FROM   public.employees
  WHERE  id = v_caller_id;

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

  IF v_caller_is_role_simulator IS TRUE THEN
    RETURN NEW;
  END IF;

  -- The self-update allowlist lives in employees_self_update_allowlist() below.

  IF NOT v_is_privileged THEN
    IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin THEN
      NEW.is_super_admin := OLD.is_super_admin;
    END IF;
    IF NEW.is_hr IS DISTINCT FROM OLD.is_hr THEN
      NEW.is_hr := OLD.is_hr;
    END IF;
    IF NEW.is_head IS DISTINCT FROM OLD.is_head THEN
      NEW.is_head := OLD.is_head;
    END IF;
  END IF;

  IF NEW.is_super_admin = TRUE
     AND OLD.is_super_admin = FALSE
     AND NOT (v_caller_is_super_admin IS TRUE)
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can grant super-admin status.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.can_manage_leaves IS DISTINCT FROM OLD.can_manage_leaves
     AND NOT (v_caller_is_super_admin IS TRUE)
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can change leave-management access.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.can_edit_sales_flows IS DISTINCT FROM OLD.can_edit_sales_flows
     AND NOT (v_caller_is_super_admin IS TRUE)
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can change Flow editor access.'
      USING ERRCODE = '42501';
  END IF;

  -- Purchasing and Finance access (#242). Only a Super Admin or HR grants
  -- them, and HR cannot grant themselves (a Super Admin may). A caller with no
  -- employee row is the service role or a migration, and is trusted.
  IF v_caller_id IS NOT NULL
     AND (
       NOT v_is_privileged
       OR (OLD.id = v_caller_id AND NOT (v_caller_is_super_admin IS TRUE))
     )
  THEN
    IF NEW.has_purchasing_flow IS DISTINCT FROM OLD.has_purchasing_flow THEN
      NEW.has_purchasing_flow := OLD.has_purchasing_flow;
    END IF;
    IF NEW.has_finance_flow IS DISTINCT FROM OLD.has_finance_flow THEN
      NEW.has_finance_flow := OLD.has_finance_flow;
    END IF;
    IF NEW.has_logistics_flow IS DISTINCT FROM OLD.has_logistics_flow THEN
      NEW.has_logistics_flow := OLD.has_logistics_flow;
    END IF;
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
$function$

;

CREATE OR REPLACE FUNCTION public.prevent_privileged_flags_on_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id                UUID;
  v_caller_is_super_admin    BOOLEAN;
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

  SELECT is_super_admin, is_role_simulator
  INTO   v_caller_is_super_admin, v_caller_is_role_simulator
  FROM   public.employees
  WHERE  id = v_caller_id;

  IF v_caller_is_super_admin IS TRUE THEN
    RETURN NEW;
  END IF;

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
$function$

;

-- 2 -------------------------------------------------------------------------
revoke execute on function public.canvass_fill_from_winner(uuid, uuid) from public, anon, authenticated;

-- 3 -------------------------------------------------------------------------
-- A head manages a task when its owner is in the head's department (the same test as
-- tasks_guard_review) or when the task is reported to them.
create or replace function public.task_head_can_manage(p_owner uuid, p_reported_to uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(
    public.is_head() and (
      p_reported_to = public.get_employee_id()
      or exists (
        select 1
        from public.employees me
        join public.employees owner on owner.id = p_owner
        where me.id = public.get_employee_id()
          and not (me.department is distinct from owner.department)
      )
    ),
    false)
$function$;

revoke execute on function public.task_head_can_manage(uuid, uuid) from public, anon;
grant execute on function public.task_head_can_manage(uuid, uuid) to authenticated;

drop policy if exists "Users and Managers can insert tasks" on public.tasks;
create policy "Users and Managers can insert tasks"
on public.tasks
for insert
with check (
  logged_by = public.get_employee_id()
  or public.is_hr()
  or public.is_super_admin()
  or public.task_head_can_manage(logged_by, reported_to)
);

drop policy if exists "Users and Managers can update tasks" on public.tasks;
create policy "Users and Managers can update tasks"
on public.tasks
for update
using (
  logged_by = public.get_employee_id()
  or public.is_hr()
  or public.is_super_admin()
  or public.task_head_can_manage(logged_by, reported_to)
);

-- 4 -------------------------------------------------------------------------
create or replace function public.time_off_taken_cancel_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_first date;
begin
  if not (old.status = 'APPROVED' and new.status = 'CANCELLED') then
    return new;
  end if;
  -- Only the employee cancelling their own leave is held to the rule; HR, leave managers and
  -- Super Admins (and the service role, with no employee row) keep their own paths.
  if v_me is null or old.employee_id is distinct from v_me then
    return new;
  end if;
  if exists (select 1 from public.employees e
             where e.id = v_me and (e.is_hr or e.is_super_admin or e.can_manage_leaves)) then
    return new;
  end if;
  if old.leave_group_id is null then
    v_first := old.date;
  else
    execute format('select min(date) from public.%I where leave_group_id = $1', tg_table_name)
      into v_first using old.leave_group_id;
  end if;
  if v_first < public.manila_today() then
    raise exception 'This leave started on % and has already been taken, so it cannot be withdrawn. Ask HR to undo the approval if the leave was not actually taken.', v_first
      using errcode = '42501';
  end if;
  return new;
end
$function$;

drop trigger if exists sil_leaves_taken_cancel_guard on public.sil_leaves;
create trigger sil_leaves_taken_cancel_guard before update of status on public.sil_leaves
  for each row execute function public.time_off_taken_cancel_guard();
drop trigger if exists offset_leaves_taken_cancel_guard on public.offset_leaves;
create trigger offset_leaves_taken_cancel_guard before update of status on public.offset_leaves
  for each row execute function public.time_off_taken_cancel_guard();
drop trigger if exists lwop_leaves_taken_cancel_guard on public.lwop_leaves;
create trigger lwop_leaves_taken_cancel_guard before update of status on public.lwop_leaves
  for each row execute function public.time_off_taken_cancel_guard();
