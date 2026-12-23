-- ==============================================================================
-- 20270120170000_1553_accreditation_expiry.sql
--
-- Supplier Accreditation, expiry, renewal and reminders (#1553, spec #1547):
--   * accreditation_daily: Approved past a date becomes Expired; a reminder email
--     30 days before a required paper expires; a paper that runs out while For
--     Approval takes the application back to Under Review;
--   * an Expired applicant re-sends only the flagged papers through the same link,
--     which goes back through Under Review, For Approval and a new certificate date;
--   * accreditations.returned_at, for the "No reply for 60 days" flag (a flag
--     only, worked out on screen).
-- Idempotent: safe to run twice. Never raises errcode 40001.
-- ==============================================================================

-- 1. When it was Returned ------------------------------------------------------

alter table public.accreditations add column if not exists returned_at timestamptz;

update public.accreditations a
   set returned_at = (select max(e.created_at) from public.accreditation_events e
                       where e.accreditation_id = a.id and e.to_status = 'returned')
 where a.status = 'returned' and a.returned_at is null;

-- 2. Status moves --------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._accreditation_move_allowed(p_from text, p_to text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select (p_from, p_to) in (
    values
      ('draft', 'submitted'),
      ('submitted', 'under_review'),
      ('under_review', 'returned'),
      ('returned', 'submitted'),
      ('under_review', 'for_approval'),
      ('for_approval', 'approved'),
      ('for_approval', 'rejected'),
      ('for_approval', 'under_review'),
      ('under_review', 'rejected'),
      ('returned', 'rejected'),
      ('approved', 'expired'),
      ('expired', 'under_review')
  );
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_move(p_id uuid, p_to text, p_actor uuid, p_note text DEFAULT NULL::text, p_by text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from text;
  v_cancelled timestamptz;
  v_note text := p_note;
begin
  -- Internal: no client can call this; the caller function checks the actor.
  select a.status, i.cancelled_at into v_from, v_cancelled
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where a.id = p_id
     for update of a;
  if not found then
    raise exception 'accreditation: no such application' using errcode = 'AC404';
  end if;
  -- A cancelled invite freezes its application for people; a job may still move it.
  if v_cancelled is not null and coalesce(p_by, '') <> 'system' then
    raise exception 'accreditation: this invite was cancelled, so its application can no longer change' using errcode = 'AC409';
  end if;
  if not public._accreditation_move_allowed(v_from, p_to) then
    raise exception 'accreditation: cannot move from % to %', v_from, p_to using errcode = 'AC409';
  end if;
  -- Only the daily job takes an application back from the approver (a paper ran out).
  if v_from = 'for_approval' and p_to = 'under_review' and coalesce(p_by, '') <> 'system' then
    raise exception 'accreditation: cannot move from % to %', v_from, p_to using errcode = 'AC409';
  end if;

  -- Before the history line, so the approved email goes out with the certificate made.
  if p_to = 'approved' then
    v_note := concat_ws('. ', public._accreditation_issue_certificate(p_id), p_note);
  end if;

  update accreditations
     set status = p_to,
         updated_at = now(),
         submitted_at = case when p_to = 'submitted' then now() else submitted_at end,
         returned_at = case when p_to = 'returned' then now() else returned_at end,
         -- The approver's answer stands while it describes the status; a new round starts empty.
         decided_by = case when v_from = 'for_approval' or p_to = 'expired' then decided_by end,
         decided_at = case when v_from = 'for_approval' or p_to = 'expired' then decided_at end,
         decision_reason = case when v_from = 'for_approval' or p_to = 'expired' then decision_reason end
   where id = p_id;

  perform public._accreditation_event(p_id, 'status', p_actor, p_by, v_note, v_from, p_to);
  -- Status emails hang off the history line (accreditation_events_queue_email).
end;
$function$
;

-- 3. Renewing ------------------------------------------------------------------

-- The required papers whose current file is past its date.
CREATE OR REPLACE FUNCTION public._accreditation_past_papers(p_id uuid, p_today date)
 RETURNS TABLE(paper_id uuid, file_id uuid, label text, expiry_date date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select p.id, f.id, p.label, f.expiry_date
    from accreditation_papers p
    join accreditation_paper_files f on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
   where p.accreditation_id = p_id and p.required and p.expires and not p.staff_only and f.expiry_date < p_today
   order by p.group_no, p.sort;
$function$
;

-- Flags what an Expired applicant must send again: the papers past their date.
-- With p_fallback (the certificate ran out but no paper did), every required
-- paper that expires, dated or not; if there is none, nothing is flagged and the
-- renewal goes to the approver as it is.
CREATE OR REPLACE FUNCTION public._accreditation_flag_renewal(p_id uuid, p_today date, p_fallback boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Internal: no client can call this; the caller function checks the actor.
  if p_fallback and not exists (select 1 from public._accreditation_past_papers(p_id, p_today)) then
    update accreditation_papers set flagged = true
     where accreditation_id = p_id and required and expires and not staff_only and not flagged;
  else
    update accreditation_papers set flagged = true
     where id in (select d.paper_id from public._accreditation_past_papers(p_id, p_today) d) and not flagged;
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_paper_editable(p_id uuid, p_paper_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from accreditations a
    join accreditation_papers p on p.accreditation_id = a.id
    where a.id = p_id and p.id = p_paper_id and not p.staff_only
      and (a.status = 'draft' or (a.status in ('returned', 'expired') and p.flagged))
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_submit(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_status text;
  v_missing jsonb;
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  select status into v_status from accreditations where id = v_id for update;
  if v_status not in ('draft', 'returned', 'expired') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- A Draft only; a submitted application keeps its paper list.
  perform public._accreditation_sync_papers(v_id);

  -- A paper that ran out since the job last looked is asked for too.
  if v_status = 'expired' then
    perform public._accreditation_flag_renewal(v_id, v_today, false);
  end if;

  -- Draft: every required paper attached. Returned or Expired: every flagged paper re-sent.
  select jsonb_agg(p.label order by p.group_no, p.sort) into v_missing
    from accreditation_papers p
   where p.accreditation_id = v_id and not p.staff_only
     and case when v_status = 'draft' then p.required else p.flagged end
     and not exists (select 1 from accreditation_paper_files f
                      where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                        and case when v_status = 'expired'
                                 -- A new file (not yet answered) that has not itself run out.
                                 then f.verdict is null and coalesce(f.expiry_date >= v_today, true)
                                 else f.verdict is distinct from 'needs_fix' end);
  if v_missing is not null then
    return jsonb_build_object('ok', false, 'reason', 'missing', 'missing', v_missing);
  end if;

  update accreditation_papers set flagged = false where accreditation_id = v_id and flagged;
  perform public._accreditation_move(v_id, case when v_status = 'expired' then 'under_review' else 'submitted' end, null);

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, null, 'ACCREDITATION_SUBMITTED', 'Accreditation submitted',
         i.company_name || case v_status when 'draft' then ' submitted its application'
                                         when 'expired' then ' asked to renew its accreditation'
                                         else ' re-sent its papers' end,
         v_id
    from employees e
    cross join (accreditations a join accreditation_invites i on i.id = a.invite_id)
   where a.id = v_id and coalesce(e.has_purchasing_flow, false) and not coalesce(e.is_deleted, false);

  -- A renewal with no paper to check goes straight on to the approver; otherwise this does nothing.
  if v_status = 'expired' then
    perform public._accreditation_try_for_approval(v_id, null);
  end if;

  return jsonb_build_object('ok', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_set_expiry(p_token text, p_paper_id uuid, p_expiry_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_paper accreditation_papers;
  v_old date;
  v_file uuid;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  perform 1 from accreditations where id = v_id for update;
  if not public._accreditation_paper_editable(v_id, p_paper_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  select * into v_paper from accreditation_papers where id = p_paper_id;
  select id, expiry_date into v_file, v_old from accreditation_paper_files where paper_id = p_paper_id and replaced_at is null;
  -- An Expired paper's answered file keeps its date: renewing means sending a new one.
  if v_file is null or not v_paper.expires
     or exists (select 1 from accreditation_paper_files f
                  join accreditations a on a.id = v_id and a.status = 'expired'
                 where f.id = v_file and f.verdict is not null) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  if v_old is distinct from p_expiry_date then
    update accreditation_paper_files set expiry_date = p_expiry_date where id = v_file;
    perform public._accreditation_event(v_id, 'expiry', null, 'supplier',
      v_paper.label || ': expiry date ' || coalesce(v_old::text, 'none') || ' to ' || coalesce(p_expiry_date::text, 'none'));
  end if;
  return jsonb_build_object('ok', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_review(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_status text;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  select status into v_status from accreditations where id = v_id;

  return jsonb_build_object(
    'ok', true,
    'flagged', coalesce((
      select jsonb_agg(jsonb_build_object(
        'paper_id', p.id,
        'note', (select f.verdict_note from accreditation_paper_files f
                  where f.paper_id = p.id and f.verdict = 'needs_fix' and v_status = 'returned'
                  order by f.verdict_at desc limit 1),
        -- Whether a new file is in: an answered one is the old one.
        'sent', exists (select 1 from accreditation_paper_files f
                         where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                           and f.verdict is null)))
        from accreditation_papers p
       where p.accreditation_id = v_id and p.flagged and not p.staff_only and v_status in ('returned', 'expired')
    ), '[]'::jsonb),
    'rejected_reason', (
      select e.note from accreditation_events e
       where e.accreditation_id = v_id and e.to_status = 'rejected' and v_status = 'rejected'
       order by e.created_at desc limit 1)
  );
end;
$function$
;

-- 4. The daily job -------------------------------------------------------------

-- Keeps accreditations true, on Manila dates. Safe to run twice: each step
-- checks the status or the outbox key first. One record that fails is rolled back
-- alone, warned about, and tried again the next day. Cancelled invites are left.
--   Approved, a required paper or the certificate past its date -> Expired
--   Approved, a required paper ending within 30 days             -> one reminder email
--   For Approval, a required paper past its date                 -> Under Review, Needs fix
--   Expired, another required paper now past its date            -> asked for too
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

-- 5. Access --------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    '_accreditation_move_allowed(text, text)',
    '_accreditation_move(uuid, text, uuid, text, text)',
    '_accreditation_past_papers(uuid, date)',
    '_accreditation_flag_renewal(uuid, date, boolean)',
    '_accreditation_paper_editable(uuid, uuid)',
    'accreditation_daily(date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

grant execute on function public.accreditation_daily(date) to service_role;

-- 6. The schedule --------------------------------------------------------------

create extension if not exists pg_cron with schema extensions;

select cron.unschedule(jobname) from cron.job where jobname = 'accreditation-daily';

-- 16:05 UTC is 00:05 in Manila.
select cron.schedule('accreditation-daily', '5 16 * * *', $$select public.accreditation_daily();$$);
