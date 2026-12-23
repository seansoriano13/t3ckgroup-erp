-- ==============================================================================
-- 20270126120000_1551_accreditation_emails.sql
--
-- Supplier Accreditation emails (#1551, spec #1547): the ERP's first outbound
-- email.
--
--   accreditation_emails   the outbox, one row per email
--
-- WHO WRITES A ROW
-- A trigger on the history table, so the email is queued by the same transaction
-- that makes the change and no status function needs to know about email: the
-- 'invited' line queues the invite, and a status line into submitted, returned,
-- approved or rejected queues that email. One line, one row.
--
-- WHO SENDS IT
-- The send-accreditation-email edge function, every 5 minutes. It claims rows
-- (accreditation_email_claim), writes the words and the link, and settles each one
-- (accreditation_email_done). A row holds no token: the claim joins it, so the
-- outbox is not a second copy of the links. No client can read or call any of this.
--
-- DEPLOY ORDER
-- Safe before the function exists: the job answers 404 and rows stay queued. The
-- function sends nothing until its secrets are set (docs/accreditation-email-setup.md).
-- Idempotent: safe to run twice.
-- ==============================================================================

-- 1. The outbox ----------------------------------------------------------------

create table if not exists public.accreditation_emails (
  id uuid primary key default gen_random_uuid(),
  accreditation_id uuid not null references public.accreditations (id) on delete cascade,
  -- 'expiry_reminder' is for #1553.
  kind text not null check (kind in ('invite', 'submitted', 'returned', 'approved', 'rejected', 'expiry_reminder')),
  -- What this email is about, so it is queued once. A resend (#1555) uses a new one.
  dedupe_key text not null unique,
  to_email text not null,
  -- What to fix, or why it was rejected.
  detail text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  -- Where it really went: in test mode, not the supplier.
  sent_to text,
  last_error text,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists accreditation_emails_due_idx
  on public.accreditation_emails (next_attempt_at) where (status in ('queued', 'sending'));
create index if not exists accreditation_emails_accreditation_idx on public.accreditation_emails (accreditation_id);

-- 2. Queueing ------------------------------------------------------------------

-- The one way a row is added. #1555 (resend) and #1553 (reminder) call it too.
CREATE OR REPLACE FUNCTION public._accreditation_queue_email(p_accreditation_id uuid, p_kind text, p_dedupe_key text, p_detail text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  insert into accreditation_emails (accreditation_id, kind, dedupe_key, to_email, detail)
  select a.id, p_kind, p_dedupe_key, i.email, p_detail
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where a.id = p_accreditation_id
  on conflict (dedupe_key) do nothing;
$function$
;

-- What a Returned email says to fix. Today it is the note of the move; the paper
-- verdicts (#1549) replace the body of this function.
CREATE OR REPLACE FUNCTION public._accreditation_email_fix_text(p_accreditation_id uuid, p_note text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select nullif(btrim(p_note), '');
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_email_on_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.action = 'invited' then
    perform public._accreditation_queue_email(new.accreditation_id, 'invite', 'event:' || new.id);
  elsif new.action = 'status' and new.to_status in ('submitted', 'returned', 'approved', 'rejected') then
    perform public._accreditation_queue_email(new.accreditation_id, new.to_status, 'event:' || new.id,
      case new.to_status
        when 'returned' then public._accreditation_email_fix_text(new.accreditation_id, new.note)
        when 'rejected' then nullif(btrim(new.note), '')
      end);
  end if;
  return null;
end;
$function$
;

drop trigger if exists accreditation_events_queue_email on public.accreditation_events;
create trigger accreditation_events_queue_email
  after insert on public.accreditation_events
  for each row execute function public._accreditation_email_on_event();

-- 3. Sending (service role only) -----------------------------------------------

-- Takes due rows for one run. Locked rows are skipped, so two runs never take the
-- same one. A row left 'sending' for 15 minutes is taken up again under the same
-- id (the email service's repeat guard); after a day its outcome is unknown and it
-- is given up.
CREATE OR REPLACE FUNCTION public.accreditation_email_claim(p_limit integer)
 RETURNS TABLE(id uuid, kind text, to_email text, company_name text, token text, detail text, attempts integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The caller is the sender function (service role).
  update accreditation_emails e set status = 'cancelled'
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where a.id = e.accreditation_id and i.cancelled_at is not null
     and (e.status = 'queued' or (e.status = 'sending' and e.claimed_at < now() - interval '15 minutes'));

  update accreditation_emails e set status = 'failed', last_error = coalesce(e.last_error, 'Gave up: the last try was never answered')
   where e.status = 'sending' and e.claimed_at < now() - interval '15 minutes'
     and (e.attempts >= 5 or e.claimed_at < now() - interval '23 hours');

  return query
  with due as (
    select e.id
      from accreditation_emails e
      join accreditations a on a.id = e.accreditation_id
      join accreditation_invites i on i.id = a.invite_id and i.cancelled_at is null
     where (e.status = 'queued' and e.next_attempt_at <= now())
        or (e.status = 'sending' and e.claimed_at < now() - interval '15 minutes')
     order by e.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of e skip locked
  ), taken as (
    update accreditation_emails e
       set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
      from due
     where e.id = due.id
    returning e.*
  )
  select t.id, t.kind, t.to_email, i.company_name, k.token, t.detail, t.attempts
    from taken t
    join accreditations a on a.id = t.accreditation_id
    join accreditation_invites i on i.id = a.invite_id
    join accreditation_invite_tokens k on k.invite_id = i.id
   order by t.created_at;
end;
$function$
;

-- Records a try. p_error null means sent. A failure waits longer each time and
-- stops after five tries. An answer for an earlier try is ignored.
CREATE OR REPLACE FUNCTION public.accreditation_email_done(p_id uuid, p_attempt integer, p_sent_to text, p_error text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The caller is the sender function (service role).
  update accreditation_emails
     set status = case when p_error is null then 'sent' when attempts >= 5 then 'failed' else 'queued' end,
         sent_at = case when p_error is null then now() end,
         sent_to = case when p_error is null then p_sent_to end,
         last_error = left(p_error, 500),
         next_attempt_at = now() + case attempts
           when 1 then interval '5 minutes'
           when 2 then interval '15 minutes'
           when 3 then interval '1 hour'
           else interval '4 hours'
         end
   where id = p_id and attempts = p_attempt and status = 'sending';
$function$
;

-- 4. Access --------------------------------------------------------------------

-- No policy: no client reads or writes the outbox.
alter table public.accreditation_emails enable row level security;
revoke all on table public.accreditation_emails from public, anon, authenticated;
grant select, insert, update, delete on table public.accreditation_emails to service_role;

do $$
declare
  f text;
begin
  foreach f in array array[
    '_accreditation_queue_email(uuid, text, text, text)',
    '_accreditation_email_fix_text(uuid, text)',
    '_accreditation_email_on_event()',
    'accreditation_email_claim(integer)',
    'accreditation_email_done(uuid, integer, text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

grant execute on function public.accreditation_email_claim(integer) to service_role;
grant execute on function public.accreditation_email_done(uuid, integer, text, text) to service_role;

-- 5. The sender's schedule -----------------------------------------------------

create extension if not exists pg_cron with schema extensions;

select cron.unschedule(jobname) from cron.job where jobname = 'send-accreditation-email';

select cron.schedule(
  'send-accreditation-email',
  '*/5 * * * *',
  $$select public.invoke_cron_edge_function('send-accreditation-email');$$
);
