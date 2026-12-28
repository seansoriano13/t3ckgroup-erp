-- HR reads the undertime lines of HR Logs.
--
-- The database writes a line for each undertime answer and each one taken back (20270204120000), and the filing writes
-- its own, but the HR read rule left UNDERTIME out, so only Super Admins saw them. HR already reads the undertime
-- requests themselves. Only the select policy changes. hrAuditPolicyMatchesTypes.test.js keeps this list and
-- HR_ENTITY_TYPES the same.
--
-- Re-runnable: the policy is dropped by name first.

drop policy if exists "hr_read_system_audit_logs" on public.system_audit_logs;
create policy "hr_read_system_audit_logs" on public.system_audit_logs
  as permissive
  for select
  to authenticated
  using (
    coalesce(public.is_hr(), false)
    and entity_type in ('EMPLOYEE','CATEGORY','OVERTIME','OFFSET_LEAVE','SIL_LEAVE','LWOP_LEAVE','UNDERTIME','MEETING_REQUEST','HR_SETTINGS')
  );
