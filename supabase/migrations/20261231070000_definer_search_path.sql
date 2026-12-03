-- Fix the search_path on the SECURITY DEFINER functions that had none.
-- ALTER FUNCTION ... SET changes only that setting; the bodies are untouched.

alter function public.can_edit_sales_flows() set search_path = public, pg_temp;
alter function public.can_manage_leaves() set search_path = public, pg_temp;
alter function public.is_head() set search_path = public, pg_temp;
alter function public.is_hr() set search_path = public, pg_temp;
alter function public.is_role_simulator() set search_path = public, pg_temp;
alter function public.is_super_admin() set search_path = public, pg_temp;
alter function public.protect_task_verification() set search_path = public, pg_temp;
