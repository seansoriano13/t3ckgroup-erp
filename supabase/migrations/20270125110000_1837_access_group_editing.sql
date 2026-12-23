-- ==============================================================================
-- #1837 (spec #1830, ADR 0064): a Super Admin makes, renames, changes and removes
-- Access Groups on screen.
--
-- 1. A short description on a group; names unique whatever the case or spaces.
-- 2. History lines for a group made, renamed, redescribed, changed and removed.
-- 3. Somebody signed in can never leave the company with no Super Admin, by any route.
-- 4. A starting group that was removed, or no longer gives its right, is never
--    filled from an old switch in silence.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

alter table public.access_groups add column if not exists description text;

create unique index if not exists access_groups_name_key
  on public.access_groups (lower(btrim(name)));

-- History: a line about a group itself has no person.
alter table public.access_log add column if not exists detail text;
alter table public.access_log alter column employee_id drop not null;
alter table public.access_log drop constraint if exists access_log_action_check;
alter table public.access_log add constraint access_log_action_check check (
  action in ('added', 'removed', 'group_made', 'group_renamed', 'group_described',
             'group_rights_changed', 'group_removed')
  and (employee_id is not null or action like 'group\_%'));

-- Functions

-- The last Super Admin ---------------------------------------------------------

-- Raises when nobody would be left holding Super Admin. Migrations, scripts and
-- the service role are not held to it: they are how one is put back.
create or replace function public._access_assert_super_admin_left()
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
begin
  if auth.jwt() ->> 'email' is null then
    return;
  end if;
  -- Held to the end of the transaction, so of two people removing each other the
  -- second looks only after the first has committed, and is refused.
  perform pg_advisory_xact_lock(hashtext('access.super_admin'));
  if not exists (select 1 from public._access_held h
                  where h.right_key = 'super_admin' and h.level = 'full') then
    raise exception 'Someone must stay a Super Admin. Put another person in the Super Admin group first.'
      using errcode = '23514';
  end if;
end;
$function$;

create or replace function public._access_super_admin_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_touches boolean;
begin
  if tg_table_name = 'access_group_members' then
    v_touches := exists (select 1 from public.access_group_rights r
                          where r.group_id = old.group_id and r.right_key = 'super_admin');
  elsif tg_table_name = 'access_group_rights' then
    v_touches := old.right_key = 'super_admin';
  else
    v_touches := exists (select 1 from public.access_group_members m
                           join public.access_group_rights r on r.group_id = m.group_id
                          where m.employee_id = new.id and r.right_key = 'super_admin');
  end if;
  if v_touches then
    perform public._access_assert_super_admin_left();
  end if;
  return null;
end;
$function$;

drop trigger if exists access_group_members_super_admin_left on public.access_group_members;
create trigger access_group_members_super_admin_left
  after delete on public.access_group_members
  for each row execute function public._access_super_admin_guard();

drop trigger if exists access_group_rights_super_admin_left on public.access_group_rights;
create trigger access_group_rights_super_admin_left
  after update or delete on public.access_group_rights
  for each row execute function public._access_super_admin_guard();

drop trigger if exists access_employee_deleted_super_admin_left on public.employees;
create trigger access_employee_deleted_super_admin_left
  after update on public.employees
  for each row
  when (new.is_deleted is true and old.is_deleted is not true)
  execute function public._access_super_admin_guard();

-- The old switches and a changed starting group --------------------------------

-- Latest before this: 20270125090000_1831_access_engine. Two additions: a switch
-- turned on raises when its starting group is gone or no longer gives the right,
-- and a signed-in INSERT is checked against everything the joined groups give.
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
  v_missing text;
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

  -- has_task_flow is true by default, so a new row asks for it without anyone
  -- choosing to: with no group to give it, it is just left off.
  if tg_op = 'INSERT' and not exists (
    select 1 from public.access_groups g
      join public.access_group_rights r on r.group_id = g.id
     where g.key = 'task_flow' and r.right_key = 'task_flow' and r.level = 'full'
  ) then
    v_on := array_remove(v_on, 'task_flow');
  end if;

  select a.label into v_missing
    from unnest(v_on) k
    join public.access_rights a on a.key = k
   where not exists (
     select 1 from public.access_groups g
       join public.access_group_rights r on r.group_id = g.id
      where g.key = k and r.right_key = k and r.level = 'full')
   limit 1;
  if v_missing is not null then
    raise exception 'The starting % group was removed or no longer gives %. Put the person in an Access Group that does.',
      v_missing, v_missing using errcode = '23514';
  end if;

  if tg_op = 'INSERT' and v_on <> '{}' then
    v_actor := public.get_employee_id();
    if v_actor is not null and not exists (
      select 1 from public.employees where id = v_actor and is_role_simulator
    ) then
      perform public._access_assert_may_change(v_actor, new.id, v_on || array(
        select r.right_key from public.access_groups g
          join public.access_group_rights r on r.group_id = g.id
         where g.key = any(v_on)));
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

-- Latest before this: 20270125090000_1831_access_engine. One addition: the groups
-- are held still while who may give them is decided, so a right put into a group
-- at the same moment is not handed out unchecked.
create or replace function public.access_change_person_groups(
  p_employee uuid, p_add uuid[], p_remove uuid[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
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
  perform 1 from public.access_groups g
    where g.id = any(p_add || p_remove)
       or g.id in (select m.group_id from public.access_group_members m where m.employee_id = p_employee)
    order by g.id
    for key share;
  if exists (select 1 from unnest(p_add) w
              where not exists (select 1 from public.access_groups g where g.id = w)) then
    raise exception 'That Access Group does not exist.' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(distinct w), '{}') into v_add
    from unnest(p_add) w
   where w <> all(coalesce(p_remove, '{}'))
     and not exists (select 1 from public.access_group_members m
                      where m.employee_id = p_employee and m.group_id = w);
  select coalesce(array_agg(m.group_id), '{}') into v_remove
    from public.access_group_members m
   where m.employee_id = p_employee and m.group_id = any(p_remove);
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

-- Making, changing and removing a group ----------------------------------------

-- What a group gives, in words: "Finance (View only), Retail", or "nothing".
create or replace function public._access_rights_text(p_group uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce(string_agg(a.label || case when r.level = 'view' then ' (View only)' else '' end,
                             ', ' order by a.label), 'nothing')
    from public.access_group_rights r
    join public.access_rights a on a.key = r.right_key
   where r.group_id = p_group;
$function$;

-- One change to a group, in its history and in the Activity Log (ADR 0061).
create or replace function public._access_group_log(
  p_actor uuid, p_group uuid, p_name text, p_action text, p_detail text, p_sentence text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  insert into public.access_log (group_id, group_name, action, actor_id, detail, created_at)
  values (p_group, p_name, p_action, p_actor, p_detail, clock_timestamp());

  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  select p_actor, 'SYSTEM', 'HR_SETTINGS', p_group::text,
         coalesce((select a.name from public.employees a where a.id = p_actor), 'Someone') || ' ' || p_sentence,
         jsonb_build_object('event', 'ACCESS_' || upper(p_action), 'groupId', p_group);
$function$;

create or replace function public._access_assert_may_edit_groups()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: it is the check. EXECUTE is revoked from anon and authenticated below.
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null or not public._employee_has_access(v_actor, 'super_admin') then
    raise exception 'Only a Super Admin makes, changes or removes an Access Group.'
      using errcode = '42501';
  end if;
  return v_actor;
end;
$function$;

-- Holds a group and everyone in it until the change is written. People first:
-- the same order as access_change_person_groups.
create or replace function public._access_lock_group(p_group uuid)
returns public.access_groups
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_group public.access_groups;
begin
  perform 1 from public.employees e
    where e.id in (select m.employee_id from public.access_group_members m where m.group_id = p_group)
    order by e.id
    for no key update;
  select * into v_group from public.access_groups where id = p_group for update;
  if not found then
    raise exception 'That Access Group does not exist.' using errcode = 'P0002';
  end if;
  return v_group;
end;
$function$;

-- Makes a group (p_group null) or changes one: its name, description and what it
-- gives, all or nothing. p_rights is {"finance": "view", "retail": "full"}; null
-- leaves what it gives as it is. Returns the group's id.
create or replace function public.access_save_group(
  p_group uuid, p_name text, p_description text default null, p_rights jsonb default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._access_assert_may_edit_groups();
  v_name text := btrim(coalesce(p_name, ''), E' \t\r\n');
  v_description text := nullif(btrim(coalesce(p_description, ''), E' \t\r\n'), '');
  v_old public.access_groups;
  v_id uuid := p_group;
  v_before text;
  v_after text;
  v_bad text;
begin
  if v_name = '' then
    raise exception 'Give the Access Group a name.' using errcode = '23514';
  end if;
  if p_rights is not null then
    if jsonb_typeof(p_rights) <> 'object' then
      raise exception 'Send what the group gives as right and level pairs.' using errcode = '22023';
    end if;
    select w.key into v_bad from jsonb_each_text(p_rights) w
     where not exists (select 1 from public.access_rights a where a.key = w.key) limit 1;
    if v_bad is not null then
      raise exception 'Unknown right: %', v_bad using errcode = '22023';
    end if;
    select w.value into v_bad from jsonb_each_text(p_rights) w
     where coalesce(w.value, '') not in ('view', 'full') limit 1;
    if found then
      raise exception 'Unknown access level: %', v_bad using errcode = '22023';
    end if;
  end if;

  if p_group is not null then
    v_old := public._access_lock_group(p_group);
    if p_rights is not null and v_old.key in ('super_admin', 'hr')
       and p_rights ->> v_old.key is distinct from 'full' then
      raise exception 'The % group always gives %.',
        v_old.name, (select label from public.access_rights where key = v_old.key)
        using errcode = '23514';
    end if;
    v_before := public._access_rights_text(p_group);
  end if;

  begin
    if p_group is null then
      insert into public.access_groups (name, description) values (v_name, v_description)
      returning id into v_id;
    else
      update public.access_groups set name = v_name, description = v_description where id = p_group;
    end if;
  exception when unique_violation then
    raise exception 'There is already an Access Group called %.', v_name using errcode = '23505';
  end;

  if p_rights is not null then
    delete from public.access_group_rights where group_id = v_id and not p_rights ? right_key;
    insert into public.access_group_rights (group_id, right_key, level)
    select v_id, w.key, w.value from jsonb_each_text(p_rights) w
    on conflict (group_id, right_key) do update set level = excluded.level
      where access_group_rights.level is distinct from excluded.level;
  end if;
  v_after := public._access_rights_text(v_id);

  if p_group is null then
    perform public._access_group_log(v_actor, v_id, v_name, 'group_made', v_after,
      format('made the %s Access Group, giving %s.', v_name, v_after));
    return v_id;
  end if;
  if v_old.name <> v_name then
    perform public._access_group_log(v_actor, v_id, v_name, 'group_renamed', v_old.name || ' → ' || v_name,
      format('renamed the %s Access Group to %s.', v_old.name, v_name));
  end if;
  if v_old.description is distinct from v_description then
    perform public._access_group_log(v_actor, v_id, v_name, 'group_described',
      coalesce(v_old.description, 'none') || ' → ' || coalesce(v_description, 'none'),
      format('changed the description of the %s Access Group from %s to %s.', v_name,
             coalesce('"' || v_old.description || '"', 'none'), coalesce('"' || v_description || '"', 'none')));
  end if;
  if v_before <> v_after then
    perform public._access_group_log(v_actor, v_id, v_name, 'group_rights_changed', v_before || ' → ' || v_after,
      format('changed what the %s Access Group gives: %s → %s.', v_name, v_before, v_after));
  end if;
  return v_id;
end;
$function$;

-- Takes everyone out (each with their own history line, switches and signal),
-- then removes the group.
create or replace function public.access_remove_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._access_assert_may_edit_groups();
  v_group public.access_groups := public._access_lock_group(p_group);
  v_gave text;
begin
  if v_group.key in ('super_admin', 'hr') then
    raise exception 'The % group cannot be removed.', v_group.name using errcode = '23514';
  end if;
  v_gave := public._access_rights_text(p_group);
  delete from public.access_group_members where group_id = p_group;
  perform public._access_group_log(v_actor, p_group, v_group.name, 'group_removed', v_gave,
    format('removed the %s Access Group, which gave %s.', v_group.name, v_gave));
  delete from public.access_groups where id = p_group;
end;
$function$;

-- Who may call what ------------------------------------------------------------

revoke all on function public._access_assert_super_admin_left() from public, anon, authenticated;
revoke all on function public._access_super_admin_guard() from public, anon, authenticated;
revoke all on function public._access_copy_switches() from public, anon, authenticated;
revoke all on function public._access_rights_text(uuid) from public, anon, authenticated;
revoke all on function public._access_group_log(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public._access_assert_may_edit_groups() from public, anon, authenticated;
revoke all on function public._access_lock_group(uuid) from public, anon, authenticated;

revoke all on function public.access_change_person_groups(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.access_change_person_groups(uuid, uuid[], uuid[]) to authenticated, service_role;
revoke all on function public.access_save_group(uuid, text, text, jsonb) from public, anon;
grant execute on function public.access_save_group(uuid, text, text, jsonb) to authenticated, service_role;
revoke all on function public.access_remove_group(uuid) from public, anon;
grant execute on function public.access_remove_group(uuid) to authenticated, service_role;
