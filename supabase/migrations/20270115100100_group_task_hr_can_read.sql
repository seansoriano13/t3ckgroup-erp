-- ============================================================================
-- HR verifies Group Tasks (the engine's verify step at HR_PENDING), but the read rules only let the creator,
-- the evaluator, members, Super Admins and (for held tasks) heads see a Group Task. HR who were none of these
-- saw an empty Group Tasks tab on Task Approvals and could not open the task, its members or its history.
-- HR now reads a Group Task, its members and its history while it is at HR's step or verified.
-- Reading only: committee_task_visible(), which the update rules use, is left as it is.
-- SAFE TO RUN more than once.
-- ============================================================================

create or replace function public.visible_committee_task_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as (
    select public.get_employee_id() as id,
           coalesce(public.is_super_admin(), false) as super_admin,
           coalesce(public.is_hr(), false) as hr
  )
  select ct.id
    from public.committee_tasks ct, me
   where me.super_admin
      or ct.created_by = me.id
      or ct.evaluator_id = me.id
      or exists (
        select 1 from public.committee_task_members ctm
         where ctm.committee_task_id = ct.id
           and ctm.employee_id = me.id
      )
      or (
        ct.status = 'ON_HOLD'
        and exists (
          select 1
            from public.employees h
            join public.employees c on c.id = ct.created_by
           where h.id = me.id
             and h.is_head
             and not coalesce(h.is_deleted, false)
             and h.department is not null
             and h.department = c.department
        )
      )
      or (me.hr and ct.status in ('HR_PENDING', 'HR_VERIFIED'))
$function$;
revoke all on function public.visible_committee_task_ids() from public, anon;
grant execute on function public.visible_committee_task_ids() to authenticated, service_role;

drop policy if exists committee_tasks_read_hr_step on public.committee_tasks;
create policy committee_tasks_read_hr_step on public.committee_tasks
  for select to authenticated
  using ((select public.is_hr()) and status in ('HR_PENDING', 'HR_VERIFIED'));

drop policy if exists committee_task_logs_read_hr_step on public.committee_task_logs;
create policy committee_task_logs_read_hr_step on public.committee_task_logs
  for select to authenticated
  using (
    (select public.is_hr())
    and exists (select 1 from public.committee_tasks ct
                 where ct.id = committee_task_logs.committee_task_id
                   and ct.status in ('HR_PENDING', 'HR_VERIFIED'))
  );
