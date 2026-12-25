-- ============================================================================
-- A head reads a task on an SOR they cannot open while it waits for their grade.
--
-- The approval engine asks the author's department head to grade a task that names no head
-- (_approval_task_grade_people), and lists it under All approvals. The tasks read rule hides every
-- task on an SOR the head has no part in (ADR 0021), so Task Approvals, the Dashboard and the sidebar
-- count never showed those tasks: a head saw 23 waiting on one screen and 1 on the others, and
-- graded the 22 without being able to read them.
--
-- Decided by the owner on 2026-12-25: the head grades them, so the head may read them. Only the task
-- and its activity, only while it waits for that head's grade; the SOR itself stays closed. The list
-- comes from the engine's own rule, so who is asked and who may read cannot drift apart.
--
-- One list per query, not a check per row: `id in (select ...)` is worked out once.
-- SAFE TO RUN more than once.
-- ============================================================================

create or replace function public.sor_task_ids_waiting_for_my_grade()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with me as materialized (select public.get_employee_id() as id)
  select t.id
    from me
    join public.tasks t
      on t.opportunity_id is not null
     and t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
   where coalesce((select public.is_head()), false)
     and me.id in (select p from public._approval_task_grade_people(t.id) p);
$$;

comment on function public.sor_task_ids_waiting_for_my_grade() is
  'The tasks on SORs that wait for the signed-in head''s grade, by the approval engine''s own rule. Used by the tasks read rule.';

revoke all on function public.sor_task_ids_waiting_for_my_grade() from public, anon;
grant execute on function public.sor_task_ids_waiting_for_my_grade() to authenticated, service_role;

drop policy if exists "Heads read SOR tasks waiting for their grade" on public.tasks;
create policy "Heads read SOR tasks waiting for their grade" on public.tasks
  as permissive
  for select
  to authenticated
  using (id in (select public.sor_task_ids_waiting_for_my_grade()));
