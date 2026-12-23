-- ==============================================================================
-- 20270120192000_1547_accreditation_expiry_emails_alerts.sql
--
-- Supplier Accreditation, review fixes (spec #1547):
--   * one reminder 30 days before a certificate's valid-until date when no paper
--     reminder names that date, and one email when the status becomes Expired;
--   * reviewers are alerted when the daily job takes an application back from the
--     approver because a paper expired;
--   * a Rejected application's files are due one year after the rejection even when
--     its invite was cancelled later.
-- Idempotent.
-- ==============================================================================

alter table public.accreditation_emails drop constraint if exists accreditation_emails_kind_check;
alter table public.accreditation_emails add constraint accreditation_emails_kind_check
  check (kind in ('invite', 'submitted', 'returned', 'approved', 'rejected', 'expiry_reminder',
                  'certificate_reminder', 'expired'));

CREATE OR REPLACE FUNCTION public._accreditation_email_on_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.action = 'invited' then
    perform public._accreditation_queue_email(new.accreditation_id, 'invite', 'event:' || new.id);
  elsif new.action = 'status' and new.to_status in ('submitted', 'returned', 'approved', 'rejected', 'expired') then
    perform public._accreditation_queue_email(new.accreditation_id, new.to_status, 'event:' || new.id,
      case new.to_status
        when 'returned' then public._accreditation_email_fix_text(new.accreditation_id, new.note)
        when 'rejected' then nullif(btrim(new.note), '')
        -- What to send: the job flags the papers before it makes the move.
        when 'expired' then coalesce(
          (select string_agg(p.label, E'\n' order by p.group_no, p.sort) from accreditation_papers p
            where p.accreditation_id = new.accreditation_id and p.flagged),
          'No paper. Open your link and press Send for renewal.')
      end);
  end if;
  return null;
end;
$function$
;

-- Keeps accreditations true, on Manila dates. Safe to run twice: each step checks the status or
-- the outbox key first. One record that fails is rolled back alone and warned about.
CREATE OR REPLACE FUNCTION public.accreditation_daily(p_today date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := coalesce(p_today, (now() at time zone 'Asia/Manila')::date);
  v_id uuid;
  v_app accreditations;
  v_past text;
  v_file record;
  v_key text;
  v_expired integer := 0;
  v_reopened integer := 0;
  v_reminded integer := 0;
  v_failed integer := 0;
begin
  -- The caller is the scheduled job (or the service role): no client has EXECUTE.
  for v_id in
    select a.id from accreditations a
      join accreditation_invites i on i.id = a.invite_id and i.cancelled_at is null
     where a.status in ('approved', 'for_approval', 'expired')
     order by a.created_at
  loop
    begin
      -- The order an approver's answer locks in: the approval, then the application.
      perform 1 from approvals where type_key = 'accreditation' and record_id = v_id and state = 'waiting' for update;
      select a.* into v_app from accreditations a
        join accreditation_invites i on i.id = a.invite_id and i.cancelled_at is null
       where a.id = v_id
         for update of a;
      select string_agg(d.label || ' (' || to_char(d.expiry_date, 'FMMon FMDD, YYYY') || ')', ', ')
        into v_past from public._accreditation_past_papers(v_id, v_today) d;

      if v_app.status = 'approved' and (v_past is not null or v_app.valid_until < v_today) then
        perform public._accreditation_flag_renewal(v_id, v_today, true);
        perform public._accreditation_move(v_id, 'expired', null,
          coalesce('Past its date: ' || v_past,
                   'The certificate was valid until ' || to_char(v_app.valid_until, 'FMMon FMDD, YYYY')), 'system');
        v_expired := v_expired + 1;

      elsif v_app.status = 'approved' then
        for v_file in
          select f.id, f.expiry_date, p.label
            from accreditation_papers p
            join accreditation_paper_files f on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
           where p.accreditation_id = v_id and p.required and p.expires and not p.staff_only
             and f.expiry_date between v_today and v_today + 30
           order by p.group_no, p.sort
        loop
          -- Once per file and date: a renewed paper is a new file.
          v_key := 'reminder:' || v_file.id || ':' || v_file.expiry_date;
          if not exists (select 1 from accreditation_emails where dedupe_key = v_key) then
            perform public._accreditation_queue_email(v_id, 'expiry_reminder', v_key,
              v_file.label || ': ' || to_char(v_file.expiry_date, 'FMMon FMDD, YYYY'));
            v_reminded := v_reminded + 1;
          end if;
        end loop;

        -- The certificate's own end (its one-year cap), when no paper's reminder names that date.
        if v_app.valid_until between v_today and v_today + 30
           and not exists (select 1 from accreditation_papers p
                             join accreditation_paper_files f
                               on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                            where p.accreditation_id = v_id and p.required and p.expires and not p.staff_only
                              and f.expiry_date <= v_app.valid_until) then
          v_key := 'certificate:' || v_id || ':' || v_app.valid_until;
          if not exists (select 1 from accreditation_emails where dedupe_key = v_key) then
            perform public._accreditation_queue_email(v_id, 'certificate_reminder', v_key,
              to_char(v_app.valid_until, 'FMMon FMDD, YYYY'));
            v_reminded := v_reminded + 1;
          end if;
        end if;

      elsif v_app.status = 'expired' then
        perform public._accreditation_flag_renewal(v_id, v_today, false);

      elsif v_app.status = 'for_approval' and v_past is not null then
        perform public._accreditation_move(v_id, 'under_review', null,
          'A paper ran out while waiting for approval: ' || v_past, 'system');
        update approvals set state = 'cancelled', closed_at = now()
         where type_key = 'accreditation' and record_id = v_id and state = 'waiting';
        for v_file in select * from public._accreditation_past_papers(v_id, v_today) loop
          v_key := 'Expired on ' || to_char(v_file.expiry_date, 'FMMon FMDD, YYYY') || '. Send a current one.';
          update accreditation_paper_files
             set verdict = 'needs_fix', verdict_note = v_key, verdict_by = null, verdict_at = now()
           where id = v_file.file_id;
          perform public._accreditation_event(v_id, 'verdict', null, 'system', v_file.label || ': Needs fix: ' || v_key);
        end loop;
        -- Tell the people who review the groups of the papers that ran out.
        insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
        select e.id, null, 'ACCREDITATION_SUBMITTED', 'Accreditation back under review',
               i.company_name || ': a paper expired while it waited for approval', v_id
          from employees e
          cross join (accreditations a join accreditation_invites i on i.id = a.invite_id)
         where a.id = v_id and not coalesce(e.is_deleted, false)
           and exists (select 1 from public._accreditation_past_papers(v_id, v_today) d
                         join accreditation_papers p on p.id = d.paper_id
                         join accreditation_group_access g on g.group_no = p.group_no and g.can_review
                        where (g.role = 'purchasing' and coalesce(e.has_purchasing_flow, false))
                           or (g.role = 'finance' and coalesce(e.has_finance_flow, false)));
        v_reopened := v_reopened + 1;
      end if;
    exception when others then
      v_failed := v_failed + 1;
      raise warning 'accreditation_daily: application % failed: % (%)', v_id, sqlerrm, sqlstate;
    end;
  end loop;

  return jsonb_build_object('expired', v_expired, 'reopened', v_reopened, 'reminded', v_reminded, 'failed', v_failed);
end;
$function$
;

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
           case when f.replaced_at is not null and i.cancelled_at is null then
             (select min(e.created_at) from accreditation_events e
               where e.accreditation_id = a.id and e.action = 'status' and e.to_status = 'approved'
                 and e.created_at > f.replaced_at) + interval '30 days'
           end)
    from accreditation_paper_files f
    join accreditation_papers p on p.id = f.paper_id
    join accreditations a on a.id = p.accreditation_id
    join accreditation_invites i on i.id = a.invite_id
   -- A cancelled invite keeps its files, unless its application was Rejected.
   where f.removed_at is null and (i.cancelled_at is null or a.status = 'rejected');
$function$
;
