-- Chat and log entries follow record access: an entry is written as yourself,
-- on a record you can see.

-- Task chat
drop policy if exists "Enable insert for authenticated users" on public.task_activity;
drop policy if exists "task_activity_insert" on public.task_activity;
create policy "task_activity_insert" on public.task_activity
  for insert to authenticated
  with check (
    (author_id = public.get_employee_id() or (author_id is null and type = 'SYSTEM'))
    and (type <> 'HR_NOTE' or public.is_hr() or public.is_super_admin())
    and exists (
      select 1 from public.tasks t
      where t.id = task_activity.task_id
        and (
          t.opportunity_id is not null
          or t.logged_by = public.get_employee_id()
          or t.reported_to = public.get_employee_id()
          or t.evaluated_by = public.get_employee_id()
          or public.is_head() or public.is_hr() or public.is_super_admin()
        )
    )
  );
drop policy if exists "Authenticated users can update task activity" on public.task_activity;
drop policy if exists "task_activity_update" on public.task_activity;
create policy "task_activity_update" on public.task_activity
  for update to authenticated
  using (
    public.is_super_admin()
    or author_id = public.get_employee_id()
    or (author_id is null and type = 'SYSTEM' and exists (
      select 1 from public.tasks t
      where t.id = task_activity.task_id
        and (
          t.opportunity_id is not null
          or t.logged_by = public.get_employee_id()
          or t.reported_to = public.get_employee_id()
          or t.evaluated_by = public.get_employee_id()
          or public.is_head() or public.is_hr() or public.is_super_admin()
        )
    ))
  )
  with check (
    public.is_super_admin()
    or author_id = public.get_employee_id()
    or (author_id is null and type = 'SYSTEM' and exists (
      select 1 from public.tasks t
      where t.id = task_activity.task_id
        and (
          t.opportunity_id is not null
          or t.logged_by = public.get_employee_id()
          or t.reported_to = public.get_employee_id()
          or t.evaluated_by = public.get_employee_id()
          or public.is_head() or public.is_hr() or public.is_super_admin()
        )
    ))
  );

-- Group Task chat
drop policy if exists "Enable insert for authenticated users" on public.committee_task_activity;
drop policy if exists "committee_task_activity_insert" on public.committee_task_activity;
create policy "committee_task_activity_insert" on public.committee_task_activity
  for insert to authenticated
  with check (
    (author_id = public.get_employee_id() or (author_id is null and type = 'SYSTEM'))
    and (type <> 'HR_NOTE' or public.is_hr() or public.is_super_admin())
    and public.committee_task_visible(task_id)
  );
drop policy if exists "Authenticated users can update committee task activity" on public.committee_task_activity;
drop policy if exists "committee_task_activity_update" on public.committee_task_activity;
create policy "committee_task_activity_update" on public.committee_task_activity
  for update to authenticated
  using (
    public.is_super_admin()
    or author_id = public.get_employee_id()
    or (author_id is null and type = 'SYSTEM' and public.committee_task_visible(task_id))
  )
  with check (
    public.is_super_admin()
    or author_id = public.get_employee_id()
    or (author_id is null and type = 'SYSTEM' and public.committee_task_visible(task_id))
  );

-- Group Task audit log: stamp the caller, then require it.
create or replace function public.committee_task_logs_stamp_actor()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') or auth.uid() is null then
    return new;
  end if;
  new.actor_id := coalesce(new.actor_id, public.get_employee_id());
  return new;
end $$;
drop trigger if exists trg_committee_task_logs_stamp_actor on public.committee_task_logs;
create trigger trg_committee_task_logs_stamp_actor before insert on public.committee_task_logs
  for each row execute function public.committee_task_logs_stamp_actor();
drop policy if exists "Allow insert on committee_task_logs" on public.committee_task_logs;
drop policy if exists "committee_task_logs_insert" on public.committee_task_logs;
create policy "committee_task_logs_insert" on public.committee_task_logs
  for insert to authenticated
  with check (actor_id = public.get_employee_id() and public.committee_task_visible(committee_task_id));

-- SOR timeline: the writer must be able to see the SOR.
drop policy if exists "sor_log_insert" on public.sales_opportunity_logs;
create policy "sor_log_insert" on public.sales_opportunity_logs
  for insert to authenticated
  with check (
    (author_id = public.get_employee_id() or author_id is null)
    and coalesce(public.sor_access_level(opportunity_id), 'none') in ('full', 'participant')
  );
