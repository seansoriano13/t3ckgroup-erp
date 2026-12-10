-- 20270103110100_group_task_history_read_rule.sql
-- Group Task history (committee_task_logs) follows the Group Task's own read rule, like its chat (#1002).
--
-- "Allow read on committee_task_logs" was `to authenticated using (true)`: any signed-in employee could
-- read the history (actions and details) of every Group Task, including ones they cannot open. The app
-- only reads history inside a Group Task the person can see, and the insert rule already requires
-- committee_task_visible(), so nothing anyone sees in the app changes.
-- Safe to run twice.

drop policy if exists "Allow read on committee_task_logs" on public.committee_task_logs;
drop policy if exists "Group Task history follows the Group Task read rule" on public.committee_task_logs;
create policy "Group Task history follows the Group Task read rule" on public.committee_task_logs
  as permissive
  for select
  to authenticated
  using (public.committee_task_visible(committee_task_id));
