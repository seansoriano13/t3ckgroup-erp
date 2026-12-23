-- #1853 (spec #1830, ADR 0064): the database stops filling the old access switches on `employees`.
--
-- The Access Groups are the only record of access. The switches stay where they are, unread and
-- unchanged, for people with an older copy of the app open; 20270130110000 removes them.
-- Safe to run twice.

-- ---------------------------------------------------------------------------------------------
-- Other people's access, for the app: the answer the switches used to give on a person's row.
-- ---------------------------------------------------------------------------------------------

-- A computed column: `employees?select=name,accessRights:full_access` gives {"hr": "full"}.
create or replace function public.full_access(e public.employees)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $function$
  -- No caller check by design: every signed-in person could read the switches on every employee, and
  -- this says no more than they did. View only is left out, and a deleted person holds nothing.
  -- plpgsql keeps its plan between rows (20270125170000).
begin
  return (select coalesce(jsonb_object_agg(distinct h.right_key, 'full'), '{}'::jsonb)
            from public._access_held h
           where h.employee_id = e.id and h.level = 'full');
end;
$function$;
revoke all on function public.full_access(public.employees) from public, anon;
grant execute on function public.full_access(public.employees) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Purchase Requests hear of a change in Purchasing access from the engine, not from a switch.
-- ---------------------------------------------------------------------------------------------

create or replace function public._purchase_request_purchasing_sync(p_employee uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_actor uuid := public.get_employee_id();
  v_name text;
  v_req public.purchase_requests;
begin
  select name into v_name from public.employees where id = p_employee;
  if not found then
    return;
  end if;

  if public._employee_has_purchasing_access(p_employee) then
    for v_req in
      select r.* from public.purchase_requests r where public._purchase_request_is_live(r)
    loop
      if not public._purchase_request_add_member(v_req.id, p_employee, v_actor) then
        update public.purchase_request_members
        set side = 'purchasing'
        where request_id = v_req.id and employee_id = p_employee and side <> 'purchasing';
        if found then
          perform public._purchase_request_open_window(v_req, p_employee);
        end if;
      end if;
    end loop;
  else
    -- A Buyer must hold Purchasing access (pr_set_buyer): their live requests go
    -- back to the queue, the way clearing the Buyer does, and Purchasing hears.
    for v_req in
      select r.* from public.purchase_requests r
      where r.buyer_id = p_employee and public._purchase_request_is_live(r)
    loop
      update public.purchase_requests set buyer_id = null where id = v_req.id;
      perform public._purchase_request_post_event(
        v_req.id, v_actor,
        format('%s no longer has Purchasing access; the request is back in the queue.', v_name),
        jsonb_build_object('event', 'buyer_set', 'buyer_id', null, 'previous_buyer_id', p_employee)
      );
      perform public._purchase_request_notify(
        v_req.id,
        array(select e.id from public.employees e where public._employee_has_purchasing_access(e.id)),
        v_actor, 'PURCHASE_REQUEST_REQUEUED',
        'Back in the queue',
        public._purchase_request_label(v_req.id) || ' needs a Buyer. Take it from Purchase Requests.',
        false
      );
    end loop;

    -- Where they'd now be on the other side and nobody chose them, they were
    -- only there to buy: they leave (the queue that shows those requests needs
    -- the access). The Deal Team, a Buyer of a closed request, and anyone added
    -- by hand or as an action's extra stay, on the side they'd otherwise have.
    delete from public.purchase_request_members m
    using public.purchase_requests r
    where r.id = m.request_id and m.employee_id = p_employee and m.side = 'purchasing'
      and r.buyer_id is distinct from p_employee
      and public._purchase_request_side_on(r, p_employee) = 'other'
      and not public._purchase_request_member_was_chosen(r, p_employee);

    update public.purchase_request_members m
    set side = public._purchase_request_side_on(r, p_employee)
    from public.purchase_requests r
    where r.id = m.request_id and m.employee_id = p_employee and m.side = 'purchasing';

    update public.sor_stage_participants
    set closed_at = now(), closed_reason = 'access_revoked', removed_by = v_actor
    where source = 'purchase_request' and employee_id = p_employee and closed_at is null;
  end if;
end;
$function$;
revoke all on function public._purchase_request_purchasing_sync(uuid) from public, anon, authenticated;

-- What is left for the trigger: a person deleted or brought back. A new employee joins no group on
-- the way in, so the insert trigger has nothing to say.
create or replace function public._purchase_request_purchasing_access_changed()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $function$
begin
  perform public._purchase_request_purchasing_sync(new.id);
  return null;
end;
$function$;
revoke all on function public._purchase_request_purchasing_access_changed() from public, anon, authenticated;

drop trigger if exists purchase_request_access_granted_on_insert on public.employees;
drop trigger if exists purchase_request_access_changed on public.employees;
create trigger purchase_request_access_changed
  after update of is_deleted on public.employees
  for each row when (old.is_deleted is distinct from new.is_deleted)
  execute function public._purchase_request_purchasing_access_changed();

-- ---------------------------------------------------------------------------------------------
-- The engine's own memory of what it last acted on, where it used to compare with the switches.
-- ---------------------------------------------------------------------------------------------

create table if not exists public.access_last_synced (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  full_rights text[] not null default '{}'
);
comment on table public.access_last_synced is
  'What each person held in full when _access_sync last ran, so a change is acted on once. Written and read by the engine only.';
alter table public.access_last_synced enable row level security;
revoke all on public.access_last_synced from public, anon, authenticated;

insert into public.access_last_synced (employee_id, full_rights)
select m.employee_id, array_agg(distinct r.right_key order by r.right_key)
  from public.access_group_members m
  join public.access_group_rights r on r.group_id = m.group_id
 where r.level = 'full'
 group by m.employee_id
on conflict (employee_id) do nothing;

create or replace function public._access_sync(p_employee uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_full text[];
  v_was text[];
begin
  -- Two changes for one person wait here; the next statement then sees the other's.
  perform 1 from public.employees where id = p_employee for no key update;
  if not found then
    return;
  end if;

  select coalesce(array_agg(distinct r.right_key order by r.right_key), '{}')
    into v_full
    from public.access_group_members m
    join public.access_group_rights r on r.group_id = m.group_id
   where m.employee_id = p_employee and r.level = 'full';

  select full_rights into v_was from public.access_last_synced where employee_id = p_employee;
  v_was := coalesce(v_was, '{}');
  if v_full = v_was then
    return;
  end if;
  insert into public.access_last_synced (employee_id, full_rights) values (p_employee, v_full)
  on conflict (employee_id) do update set full_rights = excluded.full_rights;

  if ('purchasing' = any(v_full)) <> ('purchasing' = any(v_was)) then
    perform public._purchase_request_purchasing_sync(p_employee);
  end if;
end;
$function$;
revoke all on function public._access_sync(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Nothing copies the switches into the groups any more, and nobody signed in may set one.
-- ---------------------------------------------------------------------------------------------

drop trigger if exists access_copy_switches_on_insert on public.employees;
drop trigger if exists access_copy_switches_on_update on public.employees;
drop function if exists public._access_copy_switches();
drop function if exists public._access_fill_from_switches();

-- An older copy of the app still offers the switches. Saying nothing would look like it worked.
-- Goes with the switches, in 20270130110000.
do $do$
begin
  if exists (select 1 from pg_attribute
              where attrelid = 'public.employees'::regclass and attname = 'is_super_admin' and not attisdropped) then
    execute $create$
      create or replace function public._access_switches_frozen()
      returns trigger
      language plpgsql security definer set search_path = public, pg_temp
      as $function$
      declare
        v_new jsonb := public._access_switches(new);
      begin
        -- No employee row: the service role or a migration. Trusted.
        if public.get_employee_id() is null then
          return new;
        end if;
        -- Task Flow and Bug Reports are on by default, so a new row carries them without anyone choosing to.
        if (tg_op = 'UPDATE' and v_new is distinct from public._access_switches(old))
           or (tg_op = 'INSERT' and exists (
                 select 1 from jsonb_each(v_new - array['task_flow', 'bug_reports']) s where s.value = 'true'::jsonb)) then
          raise exception 'Access is given through Access Groups now. Reload the app and try again.'
            using errcode = '42501';
        end if;
        return new;
      end;
      $function$;
    $create$;
    revoke all on function public._access_switches_frozen() from public, anon, authenticated;
    drop trigger if exists access_switches_frozen on public.employees;
    create trigger access_switches_frozen before insert or update on public.employees
      for each row execute function public._access_switches_frozen();
  end if;
end;
$do$;

create or replace function public.prevent_privileged_flags_on_insert()
returns trigger
language plpgsql security definer set search_path = public
as $function$
DECLARE
  v_caller_id UUID;
BEGIN
  IF NEW.is_role_simulator IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  v_caller_id := public.get_employee_id();

  -- No employee row: the service role or a migration. Trusted.
  -- Role simulator access skips the update checks, so only a Super Admin may create it.
  IF v_caller_id IS NOT NULL AND NOT public._employee_has_access(v_caller_id, 'super_admin') THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can give role simulator access.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- As 20270125140000 left it, without the switches: the engine no longer writes this table, and a
-- Super Admin is read from the groups.
create or replace function public.prevent_role_escalation()
returns trigger
language plpgsql security definer set search_path = public
as $function$
DECLARE
  v_caller_id                UUID;
  v_caller_is_super_admin    BOOLEAN;
  v_caller_is_hr             BOOLEAN;
  v_caller_can_manage_leaves BOOLEAN;
  v_caller_is_role_simulator BOOLEAN;
  v_is_privileged            BOOLEAN;
BEGIN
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
  -- Asked of the groups, not of _employee_has_access: a deleted Super Admin holds nothing until they
  -- are brought back, and then the new address would be the Super Admin's.
  IF v_caller_id IS NOT NULL
     AND NOT (v_caller_is_super_admin IS TRUE)
     AND OLD.id IS DISTINCT FROM v_caller_id
     AND NEW.email IS DISTINCT FROM OLD.email
     AND (OLD.is_role_simulator IS TRUE OR EXISTS (
           SELECT 1 FROM public.access_group_members m
             JOIN public.access_group_rights r ON r.group_id = m.group_id
            WHERE m.employee_id = OLD.id AND r.right_key = 'super_admin' AND r.level = 'full'))
  THEN
    RAISE EXCEPTION
      'Insufficient privileges: only a super-admin can change a super-admin''s email.'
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

-- The groups are given right after, so the row itself carries no access.
create or replace function public.access_create_employee(p_employee jsonb, p_groups uuid[])
returns uuid
language plpgsql set search_path = public, pg_temp
as $function$
declare
  v_row jsonb := coalesce(p_employee, '{}'::jsonb);
  v_columns text;
  v_id uuid;
begin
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

-- ---------------------------------------------------------------------------------------------
-- The staging role switcher used to flip its own switches. It joins and leaves the groups instead.
-- ---------------------------------------------------------------------------------------------

create or replace function public.access_simulate(p_hr boolean, p_super_admin boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_on text[] := array_remove(array[case when p_hr then 'hr' end, case when p_super_admin then 'super_admin' end], null);
begin
  if not exists (select 1 from public.employees where id = v_me and is_role_simulator and is_deleted is not true) then
    raise exception 'Only a role simulator can switch their own access.' using errcode = '42501';
  end if;

  perform set_config('access.copying', 'on', true);
  insert into public.access_group_members (group_id, employee_id)
  select g.id, v_me from public.access_groups g where g.key = any(v_on)
  on conflict do nothing;
  delete from public.access_group_members m
   using public.access_groups g
   where g.id = m.group_id and m.employee_id = v_me
     and g.key in ('hr', 'super_admin') and g.key <> all(v_on);
  perform set_config('access.copying', '', true);
  perform public._access_sync(v_me);
end;
$function$;
revoke all on function public.access_simulate(boolean, boolean) from public, anon;
grant execute on function public.access_simulate(boolean, boolean) to authenticated, service_role;
