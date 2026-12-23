-- #1853 (spec #1830, ADR 0064): the old access switches leave `employees`.
--
-- On its own on purpose. A copy of the app opened before 1.101.0 reads these columns, so on prod this
-- waits until everyone has reloaded: a release that carries the access engine leaves this file out,
-- and the next one brings it. Once it has run, the app cannot be put back to a version before 1.101.0.
-- Safe to run twice.

drop trigger if exists access_switches_frozen on public.employees;
drop function if exists public._access_switches_frozen();
drop function if exists public._access_switches(public.employees);

alter table public.employees
  drop column if exists has_sales_flow,
  drop column if exists has_retail_access,
  drop column if exists has_bug_report_access,
  drop column if exists has_purchasing_flow,
  drop column if exists has_finance_flow,
  drop column if exists has_logistics_flow,
  drop column if exists has_task_flow,
  drop column if exists can_manage_leaves,
  drop column if exists can_edit_sales_flows,
  drop column if exists is_hr,
  drop column if exists is_super_admin;

notify pgrst, 'reload schema';
