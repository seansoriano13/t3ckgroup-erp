-- Open bug reports, oldest first, with the reporter and the latest thread entry.
-- Run: pnpm -s db:query prod .claude/skills/fix-bug-reports/scan.sql --wide
select
  r.id,
  r.created_at,
  e.name                                   as reporter,
  e.department,
  r.environment,
  r.app_version,
  r.page_url,
  r.description,
  jsonb_array_length(coalesce(r.attachments, '[]'::jsonb)) as files,
  r.attachments_purged_at is not null      as files_purged,
  (select count(*) from bug_report_notes n where n.report_id = r.id)                 as notes,
  (select n.kind || ': ' || left(n.body, 200) from bug_report_notes n
     where n.report_id = r.id order by n.created_at desc limit 1)                    as last_note,
  exists (select 1 from bug_report_notes n where n.report_id = r.id and n.kind = 'reopened') as reopened
from bug_reports r
left join employees e on e.id = r.reporter_id
where r.resolved_at is null
order by r.created_at;
