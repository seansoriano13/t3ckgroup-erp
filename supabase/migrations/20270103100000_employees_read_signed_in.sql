-- 20270103100000_employees_read_signed_in.sql
-- Security hotfix (GHSA-ch89-2q74-xcwc, A1): only signed-in people can read the employee list.
--
-- "Allow public read of employees" was `to public using (true)`, so the public key that ships inside the
-- login page could read every employee row without signing in. Nothing reads this table signed out:
--   * sign-in goes through Supabase Auth; the app reads the person's row only after sign-in;
--   * the sign-up hook (hook_before_user_created) and the Verify page (verify_form_token) are
--     security definer, so they do not go through this rule;
--   * the cron edge functions read with the service role.
-- Signed-in reads do not change: every signed-in person still reads every row, as before.
-- Safe to run twice.

drop policy if exists "Allow public read of employees" on public.employees;
drop policy if exists "Allow signed-in read of employees" on public.employees;
create policy "Allow signed-in read of employees" on public.employees
  as permissive
  for select
  to authenticated
  using (true);
