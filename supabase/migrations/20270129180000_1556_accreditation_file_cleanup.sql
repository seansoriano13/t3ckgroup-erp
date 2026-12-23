-- ==============================================================================
-- 20270129180000_1556_accreditation_file_cleanup.sql
--
-- Supplier Accreditation (#1556, spec #1547): delete old paper files, keep every
-- record.
--
-- WHAT IS DUE (decided here, never by the edge function):
--   * a replaced file, 30 days after the first approval of its application that
--     came after the replacement (not after the reviewer's OK);
--   * every file of a Rejected application, one year after the rejection.
--   A current file of an application that is not Rejected is never due. Nothing
--   of a cancelled invite is due: the spec gives it no deletion rule.
--
-- The `accreditation-file-cleanup` edge function runs daily, deletes the listed
-- paths through the Storage API (deleting storage.objects rows would leave the
-- stored files behind) and records each removal: removed_at on the row and a
-- history line with the paper's label, never a file name. Uploads never recorded
-- as a paper have no row and are not touched.
--
-- DEPLOY ORDER: a run before the function exists answers 404 and deletes
-- nothing. No new secret (Vault project_url and cron_secret, as the other jobs).
-- Idempotent.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public._accreditation_files_due()
 RETURNS TABLE(file_id uuid, path text, due_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No client caller. The one place that says when a stored file may be deleted; due_at
  -- null means never, as things stand; least() skips the rule that does not apply.
  select f.id, f.path,
         least(
           case when a.status = 'rejected' then
             (select max(e.created_at) from accreditation_events e
               where e.accreditation_id = a.id and e.action = 'status' and e.to_status = 'rejected') + interval '1 year'
           end,
           case when f.replaced_at is not null then
             (select min(e.created_at) from accreditation_events e
               where e.accreditation_id = a.id and e.action = 'status' and e.to_status = 'approved'
                 and e.created_at > f.replaced_at) + interval '30 days'
           end)
    from accreditation_paper_files f
    join accreditation_papers p on p.id = f.paper_id
    join accreditations a on a.id = p.accreditation_id
    join accreditation_invites i on i.id = a.invite_id
   where f.removed_at is null and i.cancelled_at is null;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_due(p_limit integer DEFAULT 100)
 RETURNS TABLE(file_id uuid, path text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The only caller is the service role (the cleanup job). Longest overdue first.
  select d.file_id, d.path from public._accreditation_files_due() d
   where d.due_at <= now()
   order by d.due_at, d.file_id
   limit greatest(0, least(coalesce(p_limit, 100), 500));
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_is_due(p_file_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The only caller is the service role, asking again just before it deletes a file.
  select exists (select 1 from public._accreditation_files_due() d where d.file_id = p_file_id and d.due_at <= now());
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_removed(p_file_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_paper_id uuid;
  v_replaced timestamptz;
begin
  -- The only caller is the service role. The stored object is already gone, so this records it
  -- without asking again whether it was due. A second call writes nothing.
  update accreditation_paper_files set removed_at = now()
   where id = p_file_id and removed_at is null
  returning paper_id, replaced_at into v_paper_id, v_replaced;
  if not found then
    return false;
  end if;
  perform public._accreditation_event(p.accreditation_id, 'file', null, 'system',
            p.label || case when v_replaced is null then ': file removed' else ': old file removed' end)
     from accreditation_papers p
    where p.id = v_paper_id;
  return true;
end;
$function$
;

revoke all on function public._accreditation_files_due() from public, anon, authenticated;
revoke all on function public.accreditation_cleanup_due(integer) from public, anon, authenticated;
revoke all on function public.accreditation_cleanup_is_due(uuid) from public, anon, authenticated;
revoke all on function public.accreditation_cleanup_removed(uuid) from public, anon, authenticated;
grant execute on function public.accreditation_cleanup_due(integer) to service_role;
grant execute on function public.accreditation_cleanup_is_due(uuid) to service_role;
grant execute on function public.accreditation_cleanup_removed(uuid) to service_role;

create extension if not exists pg_cron with schema extensions;

select cron.unschedule(jobname) from cron.job where jobname = 'accreditation-file-cleanup';

select cron.schedule(
  'accreditation-file-cleanup',
  '30 19 * * *', -- 19:30 UTC = 03:30 Manila
  $$select public.invoke_cron_edge_function('accreditation-file-cleanup');$$
);
