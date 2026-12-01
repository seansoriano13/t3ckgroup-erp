-- ==============================================================================
-- 20261229191500_1304_bug_report_file_cleanup_cron.sql
--
-- Bug Reports: a daily cleanup of files no report lists (spec #1302, ticket #1304,
-- tracker B1).
--
-- WHY
-- Anyone may upload to their own folder of the `bug-reports` bucket without sending
-- a report, and nobody can delete a file under a year old: the sender is refused,
-- readers only after a year, and the one-year purge (run from the Bug Reports page)
-- only touches files a report lists. So a file uploaded without a report, or left by
-- a send that failed after the upload, stayed for good.
--
-- WHAT
-- Schedules the `bug-report-file-cleanup` edge function once a day, at 19:00 UTC
-- (03:00 Manila). It deletes files that are over a day old and that no report lists,
-- through the Storage API with the service role (deleting storage.objects rows in
-- SQL would leave the stored files behind), and logs how many it deleted. A file
-- under a day old is left, so a send in progress is safe; a listed file is never
-- touched. The function, not this migration, decides which files; see
-- supabase/functions/_shared/bugReportFileCleanup.ts.
--
-- No new function, table or policy: the job calls invoke_cron_edge_function
-- (20261005120000), like currency-rates-daily, so supabase/schema/staging.sql does
-- not change.
--
-- DEPLOY ORDER
-- Deploy the function first ("Deploy edge functions" workflow, functions =
-- bug-report-file-cleanup; staging deploys itself on a push). It needs no new secret:
-- the job reads project_url and cron_secret from Vault like the other jobs. A run
-- before the function exists answers 404 and is tried again the next day; it deletes
-- nothing. A cron "succeeded" row only means the request was queued: the answer
-- (with the deleted count) is in net._http_response.
--
-- SAFE TO RUN AT ANY TIME, against a live frontend of any version: only a schedule.
-- Idempotent: the job is unscheduled before it is scheduled.
-- ==============================================================================

create extension if not exists pg_cron with schema extensions;

select cron.unschedule(jobname) from cron.job where jobname = 'bug-report-file-cleanup';

select cron.schedule(
  'bug-report-file-cleanup',
  '0 19 * * *', -- 19:00 UTC = 03:00 Manila
  $$select public.invoke_cron_edge_function('bug-report-file-cleanup');$$
);
