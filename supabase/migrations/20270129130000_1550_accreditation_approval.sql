-- ==============================================================================
-- 20270129130000_1550_accreditation_approval.sql
--
-- Supplier Accreditation, approval and certificate (#1550, spec #1547, ADR 0057):
--   * the last OK verdict moves an application to For Approval;
--   * Accreditation is an Approval type, asked of the accreditation_approvers list,
--     which gives no IPAS right;
--   * approving issues the Certificate of Accreditation (SA-YYYY-NNNN, numbered
--     per Manila year without gaps); a renewal keeps its number and gets a new
--     valid-until date, the earlier one staying in the history;
--   * a cancelled invite freezes its application.
-- Idempotent: safe to run twice. Never raises errcode 40001.
-- ==============================================================================

-- 1. The certificate and the decision ------------------------------------------

alter table public.accreditations
  add column if not exists certificate_number text,
  add column if not exists approved_on date,
  add column if not exists valid_until date,
  -- The approver's answer on the current round.
  add column if not exists decided_by uuid,
  add column if not exists decided_at timestamptz,
  add column if not exists decision_reason text;

alter table public.accreditations drop constraint if exists accreditations_decided_by_fkey;
alter table public.accreditations add constraint accreditations_decided_by_fkey
  foreign key (decided_by) references public.employees (id) on delete set null;
create unique index if not exists accreditations_certificate_number_key on public.accreditations (certificate_number);

-- The last number given in each series and year. The row is locked by the
-- approval that takes a number, and rolls back with it, so none is skipped.
create table if not exists public.accreditation_certificate_counters (
  series text not null,
  year integer not null,
  last_no integer not null,
  primary key (series, year)
);
alter table public.accreditation_certificate_counters enable row level security;
revoke all on table public.accreditation_certificate_counters from public, anon, authenticated;

-- 2. The approver list ---------------------------------------------------------
alter table public.ipas_signer_lists drop constraint if exists ipas_signer_lists_key_chk;
alter table public.ipas_signer_lists add constraint ipas_signer_lists_key_chk CHECK ((list_key = ANY (ARRAY['s1_approved'::text, 's3_approved'::text, 's6_approved'::text, 's7_received'::text, 's7_noted'::text, 's7_checked'::text, 's7_approved'::text, 'logistics_signed'::text, 'payers'::text, 'request_approvers'::text, 'transmittal_warehouse'::text, 'transmittal_technical'::text, 'transmittal_logistics'::text, 'transmittal_check_by'::text, 'commission_management'::text, 'accreditation_approvers'::text])));
alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_key_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_key_chk CHECK ((list_key = ANY (ARRAY['s1_approved'::text, 's3_approved'::text, 's6_approved'::text, 's7_received'::text, 's7_noted'::text, 's7_checked'::text, 's7_approved'::text, 'logistics_signed'::text, 'payers'::text, 'request_approvers'::text, 'transmittal_warehouse'::text, 'transmittal_technical'::text, 'transmittal_logistics'::text, 'transmittal_check_by'::text, 'final_acquire'::text, 'evaluation'::text, 'markup'::text, 'commission_management'::text, 'accreditation_approvers'::text])));

CREATE OR REPLACE FUNCTION public.ipas_set_signer_list(p_list_key text, p_employee_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_wanted uuid[];
  v_have uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_missing uuid;
begin
  if v_actor is null then
    raise exception 'ipas_set_signer_list: not signed in' using errcode = '42501';
  end if;
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'ipas_set_signer_list: only a Super Admin changes who is on a sign-off list' using errcode = '42501';
  end if;
  if p_list_key is null or p_list_key not in (
    's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed', 'payers', 'request_approvers',
    'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
    'commission_management', 'accreditation_approvers'
  ) then
    raise exception 'ipas_set_signer_list: % isn''t a sign-off list', coalesce(p_list_key, 'null') using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}'::uuid[])
    into v_wanted
    from unnest(coalesce(p_employee_ids, '{}'::uuid[])) as x
   where x is not null;

  -- One change to a list at a time.
  perform pg_advisory_xact_lock(hashtext('ipas_signer_list:' || p_list_key));

  select coalesce(array_agg(l.employee_id), '{}'::uuid[])
    into v_have
    from public.ipas_signer_lists l
   where l.list_key = p_list_key;

  select x into v_missing
    from unnest(v_wanted) as x
   where x <> all (v_have)
     and not exists (
       select 1 from public.employees e where e.id = x and not coalesce(e.is_deleted, false)
     )
   limit 1;
  if v_missing is not null then
    raise exception 'ipas_set_signer_list: employee % isn''t an active employee', v_missing using errcode = '22023';
  end if;

  select coalesce(array_agg(x), '{}'::uuid[]) into v_added from unnest(v_wanted) as x where x <> all (v_have);
  select coalesce(array_agg(x), '{}'::uuid[]) into v_removed from unnest(v_have) as x where x <> all (v_wanted);

  if cardinality(v_removed) > 0 then
    delete from public.ipas_signer_lists
     where list_key = p_list_key and employee_id = any (v_removed);
  end if;
  if cardinality(v_added) > 0 then
    insert into public.ipas_signer_lists (list_key, employee_id)
    select p_list_key, x from unnest(v_added) as x;
  end if;

  insert into public.ipas_signer_list_log (list_key, employee_id, action, actor_id)
  select p_list_key, x, 'removed', v_actor from unnest(v_removed) as x
  union all
  select p_list_key, x, 'added', v_actor from unnest(v_added) as x;

  return jsonb_build_object(
    'list_key', p_list_key,
    'added', to_jsonb(v_added),
    'removed', to_jsonb(v_removed)
  );
end;
$function$
;

-- Being on the list gives no IPAS right.
create or replace function public.ipas_can_read()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and (h.right_key in ('purchasing', 'finance')
                          or (h.level = 'full' and h.right_key in ('logistics', 'super_admin'))))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public.ipas_can_post()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public._ipas_employee_can_read(p_employee_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$

  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  return (select exists (
      select 1 from employees e
      where e.id = p_employee_id
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

-- 3. The approver's reading ----------------------------------------------------

-- On the accreditation approver list.
CREATE OR REPLACE FUNCTION public._accreditation_on_approver_list()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- About the caller only.
  select exists (
    select 1 from ipas_signer_lists l
    join employees e on e.id = l.employee_id
    where l.list_key = 'accreditation_approvers' and l.employee_id = get_employee_id()
      and not coalesce(e.is_deleted, false)
  );
$function$
;

-- An approver reads an application that is For Approval, and afterwards one they
-- answered. Nothing else.
CREATE OR REPLACE FUNCTION public.accreditation_approver_reads(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- About the caller only.
  select (public._accreditation_on_approver_list()
          and exists (select 1 from accreditations a where a.id = p_id and a.status = 'for_approval'))
      or exists (select 1 from approvals v
                  join approval_answers n on n.approval_id = v.id
                 where v.type_key = 'accreditation' and v.record_id = p_id and n.answered_by = get_employee_id());
$function$
;

-- The papers themselves (every group, and the bank details): only while the
-- application waits for this approver.
CREATE OR REPLACE FUNCTION public.accreditation_approver_opens(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- About the caller only.
  select public._accreditation_on_approver_list()
     and exists (select 1 from accreditations a
                  join accreditation_invites i on i.id = a.invite_id and i.cancelled_at is null
                 where a.id = p_id and a.status = 'for_approval');
$function$
;

-- Whether anyone is set to approve, so a record can say when nobody is.
CREATE OR REPLACE FUNCTION public.accreditation_has_approver()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Only for a signed-in employee; a yes or no, never who.
  select get_employee_id() is not null and exists (
    select 1 from ipas_signer_lists l
    join employees e on e.id = l.employee_id
    where l.list_key = 'accreditation_approvers' and not coalesce(e.is_deleted, false)
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_can_open_file(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The caller opens a stored file only through the paper that records it.
  select exists (
    select 1 from accreditation_paper_files f
    join accreditation_papers p on p.id = f.paper_id
    where f.path = p_path and f.removed_at is null
      and (public.accreditation_can_open_group(p.group_no) or public.accreditation_approver_opens(p.accreditation_id))
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_review_summary(p_id uuid)
 RETURNS TABLE(paper_id uuid, has_file boolean, verdict text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Only for a caller who reads this application.
  select p.id, f.id is not null, f.verdict
    from accreditation_papers p
    left join accreditation_paper_files f
      on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
   where p.accreditation_id = p_id
     and (public.accreditation_can_read() or public.accreditation_approver_reads(p_id));
$function$
;

drop policy if exists accreditation_invites_read on public.accreditation_invites;
create policy accreditation_invites_read on public.accreditation_invites
  for select to authenticated using (
    public.accreditation_can_read()
    or exists (select 1 from public.accreditations a
                where a.invite_id = accreditation_invites.id and public.accreditation_approver_reads(a.id)));
drop policy if exists accreditations_read on public.accreditations;
create policy accreditations_read on public.accreditations
  for select to authenticated using (public.accreditation_can_read() or public.accreditation_approver_reads(id));
drop policy if exists accreditation_bank_details_read on public.accreditation_bank_details;
create policy accreditation_bank_details_read on public.accreditation_bank_details
  for select to authenticated using (
    public.accreditation_can_open_group(2::smallint) or public.accreditation_approver_opens(accreditation_id));
drop policy if exists accreditation_papers_read on public.accreditation_papers;
create policy accreditation_papers_read on public.accreditation_papers
  for select to authenticated using (public.accreditation_can_read() or public.accreditation_approver_reads(accreditation_id));
drop policy if exists accreditation_paper_files_read on public.accreditation_paper_files;
create policy accreditation_paper_files_read on public.accreditation_paper_files
  for select to authenticated using (
    exists (select 1 from public.accreditation_papers p
             where p.id = paper_id
               and (public.accreditation_can_open_group(p.group_no) or public.accreditation_approver_opens(p.accreditation_id))));
drop policy if exists accreditation_events_read on public.accreditation_events;
create policy accreditation_events_read on public.accreditation_events
  for select to authenticated using (public.accreditation_can_read() or public.accreditation_approver_reads(accreditation_id));

-- 4. For Approval --------------------------------------------------------------

-- Under Review goes to For Approval when every required paper is OK. It stays
-- while any paper is still Declined (an optional one too: the reviewer
-- asked for it, so they send it back or answer it OK), or while a required paper
-- is past its expiry date (no certificate could be issued).
CREATE OR REPLACE FUNCTION public._accreditation_try_for_approval(p_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Internal: no client can call this; the caller function checks the actor.
  if not exists (select 1 from accreditations where id = p_id and status = 'under_review')
     or not public._accreditation_all_required_ok(p_id)
     or exists (select 1 from accreditation_papers p
                 join accreditation_paper_files f on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                where p.accreditation_id = p_id and not p.staff_only
                  and (f.verdict = 'needs_fix'
                       or (p.required and p.expires and f.expiry_date < (now() at time zone 'Asia/Manila')::date))) then
    return;
  end if;
  perform public._accreditation_move(p_id, 'for_approval', p_actor);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_set_verdict(p_file_id uuid, p_verdict text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_id uuid;
  v_status text;
  v_paper accreditation_papers;
  v_file accreditation_paper_files;
begin
  select p.accreditation_id into v_id
    from accreditation_paper_files f join accreditation_papers p on p.id = f.paper_id
   where f.id = p_file_id;
  select status into v_status from accreditations where id = v_id for update;
  select * into v_file from accreditation_paper_files where id = p_file_id;
  select * into v_paper from accreditation_papers where id = v_file.paper_id;
  if v_paper.id is null or v_paper.staff_only or not public.accreditation_can_review_group(v_paper.group_no) then
    raise exception 'accreditation: you do not review this paper' using errcode = '42501';
  end if;
  if v_status not in ('submitted', 'under_review') then
    raise exception 'accreditation: this application is not open for review' using errcode = 'AC409';
  end if;
  if v_file.replaced_at is not null or v_file.removed_at is not null then
    raise exception 'accreditation: a newer file was sent for this paper; reload and check that one' using errcode = 'AC409';
  end if;
  if p_verdict is null or p_verdict not in ('ok', 'needs_fix') then
    raise exception 'accreditation: pick Approve or Decline' using errcode = '22023';
  end if;
  if p_verdict = 'needs_fix' and v_note is null then
    raise exception 'accreditation: write your remarks' using errcode = '22023';
  end if;
  if p_verdict = 'ok' then
    v_note := null;
  end if;
  if v_file.verdict is not distinct from p_verdict and v_file.verdict_note is not distinct from v_note then
    return;
  end if;

  if v_status = 'submitted' then
    perform public._accreditation_move(v_id, 'under_review', v_actor);
  end if;
  update accreditation_paper_files
     set verdict = p_verdict, verdict_note = v_note, verdict_by = v_actor, verdict_at = now()
   where id = p_file_id;
  -- The note is written for the applicant; it never carries a file name.
  perform public._accreditation_event(v_id, 'verdict', v_actor, 'staff',
    v_paper.label || ': '
    || case v_file.verdict when 'ok' then 'Approved' when 'needs_fix' then 'Declined' else 'not checked' end
    || ' to '
    || case p_verdict when 'ok' then 'Approved' else 'Declined: ' || v_note end);
  perform public._accreditation_try_for_approval(v_id, v_actor);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_set_expiry(p_file_id uuid, p_expiry_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_id uuid;
  v_status text;
  v_paper accreditation_papers;
  v_file accreditation_paper_files;
begin
  select p.accreditation_id into v_id
    from accreditation_paper_files f join accreditation_papers p on p.id = f.paper_id
   where f.id = p_file_id;
  select status into v_status from accreditations where id = v_id for update;
  select * into v_file from accreditation_paper_files where id = p_file_id;
  select * into v_paper from accreditation_papers where id = v_file.paper_id;
  if v_paper.id is null or v_paper.staff_only or not public.accreditation_can_review_group(v_paper.group_no) then
    raise exception 'accreditation: you do not review this paper' using errcode = '42501';
  end if;
  if v_status not in ('submitted', 'under_review', 'returned') then
    raise exception 'accreditation: this application is not open for review' using errcode = 'AC409';
  end if;
  if not v_paper.expires or v_file.replaced_at is not null or v_file.removed_at is not null then
    raise exception 'accreditation: this file takes no expiry date' using errcode = 'AC409';
  end if;
  if v_file.expiry_date is not distinct from p_expiry_date then
    return;
  end if;

  update accreditation_paper_files set expiry_date = p_expiry_date where id = p_file_id;
  perform public._accreditation_event(v_id, 'expiry', v_actor, 'staff',
    v_paper.label || ': expiry date ' || coalesce(v_file.expiry_date::text, 'none') || ' to ' || coalesce(p_expiry_date::text, 'none'));
  perform public._accreditation_try_for_approval(v_id, v_actor);
end;
$function$
;

-- 5. The status writer, the certificate and the freeze -------------------------

-- Gives the certificate its number (kept on a renewal), approval date and
-- valid-until date: the earliest expiry among the required papers, never more
-- than one year. Returns the history line.
CREATE OR REPLACE FUNCTION public._accreditation_issue_certificate(p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_year integer := extract(year from (now() at time zone 'Asia/Manila'))::integer;
  v_app accreditations;
  v_series text;
  v_no integer;
  v_number text;
  v_until date;
  v_dead record;
begin
  -- Internal: no client can call this; the caller function checks the actor.
  select * into v_app from accreditations where id = p_id;

  select p.label, f.expiry_date into v_dead
    from accreditation_papers p
    join accreditation_paper_files f on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
   where p.accreditation_id = p_id and p.required and p.expires and not p.staff_only and f.expiry_date < v_today
   order by f.expiry_date
   limit 1;
  if found then
    raise exception 'accreditation: % expired on %, so no certificate can be issued. Decline, and the supplier applies again with a current paper.',
      v_dead.label, to_char(v_dead.expiry_date, 'FMMon FMDD, YYYY') using errcode = 'AC409';
  end if;

  select least((v_today + interval '1 year')::date, min(f.expiry_date)) into v_until
    from accreditation_papers p
    join accreditation_paper_files f on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
   where p.accreditation_id = p_id and p.required and p.expires and not p.staff_only;

  v_number := v_app.certificate_number;
  if v_number is null then
    v_series := case v_app.kind when 'dealer' then 'DA' else 'SA' end;
    insert into accreditation_certificate_counters as c (series, year, last_no) values (v_series, v_year, 1)
    on conflict (series, year) do update set last_no = c.last_no + 1
    returning c.last_no into v_no;
    v_number := v_series || '-' || v_year || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  end if;

  update accreditations set certificate_number = v_number, approved_on = v_today, valid_until = v_until where id = p_id;
  return 'Certificate ' || v_number || ', valid until ' || to_char(v_until, 'FMMon FMDD, YYYY');
end;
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

  -- Before the history line, so the approved email goes out with the certificate made.
  if p_to = 'approved' then
    v_note := concat_ws('. ', public._accreditation_issue_certificate(p_id), p_note);
  end if;

  update accreditations
     set status = p_to,
         updated_at = now(),
         submitted_at = case when p_to = 'submitted' then now() else submitted_at end,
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

-- No verdict, date, result or file is written on a cancelled invite's application.
CREATE OR REPLACE FUNCTION public._accreditation_refuse_cancelled()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
begin
  if tg_table_name = 'accreditation_papers' then
    v_id := new.accreditation_id;
  else
    select accreditation_id into v_id from accreditation_papers where id = new.paper_id;
  end if;
  if exists (select 1 from accreditations a
              join accreditation_invites i on i.id = a.invite_id
             where a.id = v_id and i.cancelled_at is not null) then
    raise exception 'accreditation: this invite was cancelled, so its application can no longer change' using errcode = 'AC409';
  end if;
  return new;
end;
$function$
;

drop trigger if exists accreditation_paper_files_cancelled on public.accreditation_paper_files;
create trigger accreditation_paper_files_cancelled
  before insert or update of verdict, verdict_note, expiry_date on public.accreditation_paper_files
  for each row execute function public._accreditation_refuse_cancelled();
drop trigger if exists accreditation_papers_cancelled on public.accreditation_papers;
create trigger accreditation_papers_cancelled
  before update of flagged, result, result_note on public.accreditation_papers
  for each row execute function public._accreditation_refuse_cancelled();

-- The applicant's certificate, while Approved.
CREATE OR REPLACE FUNCTION public.accreditation_supplier_certificate(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_out jsonb;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  select jsonb_build_object(
           'ok', true,
           'company_name', coalesce(nullif(a.details ->> 'registered_name', ''), i.company_name),
           'kind', a.kind,
           'certificate_number', a.certificate_number,
           'approved_on', a.approved_on,
           'valid_until', a.valid_until)
    into v_out
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where a.id = (v_gate ->> 'accreditation_id')::uuid and a.status = 'approved' and a.certificate_number is not null;
  return coalesce(v_out, jsonb_build_object('ok', false, 'reason', 'not_approved'));
end;
$function$
;

-- 6. The Approval type ---------------------------------------------------------

insert into public.approval_types (key, module, label, no_blocks, can_change, notify_base)
values ('accreditation', 'purchasing', 'Supplier Accreditation', false, false, 'ACCREDITATION_APPROVAL')
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('accreditation', 'approve', 1, 'Approve', 'list', 'accreditation_approvers', array['approved', 'declined'], 1, true, true)
on conflict (type_key, key) do nothing;

-- Null unless the application is, or was answered while, For Approval.
CREATE OR REPLACE FUNCTION public._approval_accreditation_describe(p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_app accreditations;
  v_invite accreditation_invites;
  v_state text;
begin
  select * into v_app from accreditations where id = p_record;
  select * into v_invite from accreditation_invites where id = v_app.invite_id;
  v_state := case
    when v_app.status = 'for_approval' then case when v_invite.cancelled_at is null then 'waiting' else 'cancelled' end
    when v_app.status = 'approved' and v_app.decided_at is not null then 'approved'
    when v_app.status = 'rejected' and v_app.decided_at is not null then 'declined'
  end;
  if v_state is null then
    return null;
  end if;
  return jsonb_build_object(
    'state', v_state,
    'by', case when v_state in ('approved', 'declined') then v_app.decided_by end,
    'at', case when v_state in ('approved', 'declined') then v_app.decided_at end,
    'reason', case when v_state = 'declined' then v_app.decision_reason end,
    'opener', null,
    -- Who hears the answer: the invite's sender and whoever checked a paper.
    'notify', (
      select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb) from (
        select v_invite.created_by as x
        union all
        select f.verdict_by from accreditation_paper_files f
          join accreditation_papers p on p.id = f.paper_id
         where p.accreditation_id = p_record
      ) s where x is not null),
    'current', 'approve',
    'answers', case
      when v_state = 'cancelled' then null
      when v_state = 'waiting' then '[]'::jsonb
      else jsonb_build_array(jsonb_build_object('step', 'approve', 'answer', v_state, 'by', v_app.decided_by,
                                                'reason', v_app.decision_reason, 'at', v_app.decided_at))
    end
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_accreditation_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_status text;
begin
  select status into v_status from accreditations where id = p_record for update;
  if v_status is distinct from 'for_approval' then
    raise exception 'This application is not waiting for approval.' using errcode = '22023';
  end if;
  if p_answer not in ('approved', 'declined') then
    raise exception 'Accreditation answers cannot be taken back.' using errcode = '22023';
  end if;
  update accreditations
     set decided_by = p_actor, decided_at = now(),
         decision_reason = case when p_answer = 'declined' then p_reason end
   where id = p_record;
  -- The move refuses a cancelled invite, and an approval issues the certificate.
  perform public._accreditation_move(p_record, case p_answer when 'approved' then 'approved' else 'rejected' end, p_actor,
    case when p_answer = 'declined' then p_reason end);
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_accreditation_card(p_record uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', 'Supplier Accreditation',
    'ref', case a.kind when 'construction_supplier' then 'Construction Supplier' when 'dealer' then 'Dealer' else 'Supplier' end,
    'title', i.company_name,
    'person_id', null,
    'person_name', i.company_name,
    'summary', left(i.company_name || ': every required paper is checked', 280),
    'opened_at', a.updated_at,
    'listable', a.status = 'for_approval' and i.cancelled_at is null
  )
  from accreditations a
  join accreditation_invites i on i.id = a.invite_id
  where a.id = p_record;
$function$
;

-- Follows the status: For Approval asks (a new round after an earlier one, such
-- as a renewal); any other change made outside the engine is carried over.
CREATE OR REPLACE FUNCTION public._approval_observe_accreditation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
  v_steps jsonb;
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' or new.status is not distinct from old.status then
    return null;
  end if;
  begin
    select * into v_a from approvals a
     where a.type_key = 'accreditation' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if new.status = 'for_approval' then
      if v_a.id is null then
        perform public._approval_ensure('accreditation', new.id, true);
      elsif v_a.state <> 'waiting' then
        select coalesce(jsonb_agg(jsonb_build_object(
                 'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
                 'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
                 'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
          into v_steps
          from (select t.*, row_number() over (order by t.position) as rn
                  from approval_steps t where t.type_key = 'accreditation' and t.enabled) s;
        insert into approvals (type_key, record_id, round, state, steps, current_step, opened_at)
        values ('accreditation', new.id, v_a.round + 1, 'waiting', v_steps, 1, now())
        returning id into v_id;
        perform public._approval_notify_needed(v_id);
      end if;
    elsif v_a.id is not null then
      perform public._approval_reconcile(v_a.id, 'accreditation', new.id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('accreditation', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

drop trigger if exists approval_observe_accreditation on public.accreditations;
create trigger approval_observe_accreditation
  after update of status on public.accreditations
  for each row execute function public._approval_observe_accreditation();

-- A cancelled invite stops its Approval waiting.
CREATE OR REPLACE FUNCTION public._approval_observe_accreditation_cancel()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row record;
begin
  begin
    for v_row in
      select v.id, v.record_id from approvals v
        join accreditations a on a.id = v.record_id
       where v.type_key = 'accreditation' and v.state = 'waiting' and a.invite_id = new.id
    loop
      perform public._approval_reconcile(v_row.id, 'accreditation', v_row.record_id);
    end loop;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('accreditation', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

drop trigger if exists approval_observe_accreditation_cancel on public.accreditation_invites;
create trigger approval_observe_accreditation_cancel
  after update of cancelled_at on public.accreditation_invites
  for each row execute function public._approval_observe_accreditation_cancel();


-- 7. The engine's shared functions, plus one TYPE BRANCH: accreditation each ---

CREATE OR REPLACE FUNCTION public._approval_describe(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_req public.purchase_requests;
  g record;
  v_has_head boolean;
  v_state text;
  v_answers jsonb := '[]'::jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record;
      if v_req.id is null or v_req.deleted_at is not null or v_req.approval_state is null then
        return null;
      end if;
      return jsonb_build_object(
        'state', v_req.approval_state,
        'by', v_req.approval_by,
        'at', v_req.approval_at,
        'reason', v_req.approval_reason,
        'opener', v_req.created_by,
        'notify', (
          select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb) from (
            select v_req.created_by as x
            union all select v_req.buyer_id
            union all select i.requested_by from public.purchase_request_items i where i.request_id = p_record
          ) s where x is not null
        )
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      v_state := case g.status when 'PENDING' then 'waiting' when 'APPROVED' then 'approved'
                               when 'REJECTED' then 'declined' when 'CANCELLED' then 'cancelled' end;
      if v_state is null then
        return null;
      end if;
      -- A request filed without a routed head has no head step.
      v_has_head := g.head_id is not null or g.head_status <> 'APPROVED';
      if v_has_head and g.head_status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'head', 'answer', case g.head_status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.head_id, 'reason', g.head_note, 'at', g.head_decided_at));
      end if;
      if g.status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'hr', 'answer', case g.status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.hr_processed_by, 'reason', g.hr_notes, 'at', g.hr_processed_at,
          'detail', case when g.approved_hours is not null then jsonb_build_object('approved_hours', g.approved_hours) else '{}'::jsonb end
                    || case when g.hr_override then jsonb_build_object('override', true) else '{}'::jsonb end));
      end if;
      return jsonb_build_object(
        'state', v_state,
        'by', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_by end,
        'at', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_at end,
        'reason', case when g.status in ('APPROVED', 'REJECTED') then g.hr_notes end,
        'opener', g.employee_id,
        'notify', jsonb_build_array(g.employee_id),
        'current', case when v_has_head and g.head_status = 'PENDING' then 'head' else 'hr' end,
        'skip', case when v_has_head then '[]'::jsonb else jsonb_build_array('head') end,
        -- A withdrawn request keeps the answers it had; they are not re-read.
        'answers', case when v_state = 'cancelled' then null else v_answers end
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_describe(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_describe(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_describe(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_describe(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_describe(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_describe(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_describe(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_describe(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_describe(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_describe(p_record);
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_apply(p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_req public.purchase_requests;
  v_name text;
  v_table text;
  g record;
  v_status text;
  v_sig text;
  v_res jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record for update;
      if v_req.id is null or v_req.deleted_at is not null then
        raise exception 'purchase_request_answer_approval: request not found' using errcode = 'P0002';
      end if;
      if v_req.approval_state is null then
        raise exception 'purchase_request_answer_approval: this request was opened before approval and never waits' using errcode = '22023';
      end if;
      select name into v_name from public.employees where id = p_actor;

      if p_answer = 'taken_back' then
        update public.purchase_requests
           set approval_state = 'waiting', approval_by = null, approval_at = null, approval_reason = null
         where id = p_record;
        insert into public.purchase_request_messages (request_id, author_id, content, metadata)
        values (p_record, p_actor,
                'Approval taken back by ' || coalesce(v_name, 'an approver') || ': ' || p_reason,
                jsonb_build_object('event', 'approval_taken_back', 'reason', p_reason));
        return;
      end if;

      update public.purchase_requests
         set approval_state = p_answer,
             approval_by = p_actor,
             approval_at = now(),
             approval_reason = case when p_answer = 'declined' then p_reason else null end
       where id = p_record;

      insert into public.purchase_request_messages (request_id, author_id, content, metadata)
      values (
        p_record, p_actor,
        case when p_answer = 'approved' then 'Approved by ' || coalesce(v_name, 'an approver')
             else 'Declined by ' || coalesce(v_name, 'an approver') || ': ' || p_reason end,
        jsonb_build_object('event', 'approval_answered', 'answer', p_answer, 'reason', case when p_answer = 'declined' then p_reason end)
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      v_table := public._approval_leave_table(p_type);
      -- Lock the whole group first, as today's decision functions do.
      execute format('select 1 from public.%I where leave_group_id = $1 order by id for update', v_table) using p_record;
      select * into g from public._approval_leave_group(v_table, p_record);
      if g.employee_id is null then
        raise exception 'Leave application not found.' using errcode = 'P0002';
      end if;
      -- The engine's own check: today some of these rely on the caller's row access, which does not apply here.
      if g.employee_id = p_actor then
        raise exception 'You cannot answer your own request.' using errcode = '42501';
      end if;

      if p_step = 'head' then
        if p_answer = 'taken_back' then
          raise exception 'The department head''s answer stands. HR can override it.' using errcode = '22023';
        end if;
        if g.status = 'CANCELLED' then
          raise exception 'This request was withdrawn.' using errcode = '22023';
        end if;
        if g.status <> 'PENDING' or g.head_status <> 'PENDING' then
          raise exception 'The department head has already answered.' using errcode = '22023';
        end if;
        select signature_path into v_sig from public.employees where id = p_actor;
        -- As the head decision is written today: the decider becomes the routed head on the record.
        execute format('update public.%I set head_status = $1, head_note = $2, head_decided_at = now(), '
                       'head_signature_version = $3, head_id = $4 where leave_group_id = $5', v_table)
          using case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end, p_reason, v_sig, p_actor, p_record;
        return;
      end if;

      -- The HR step.
      if g.status = 'CANCELLED' then
        raise exception 'This request was withdrawn.' using errcode = '22023';
      end if;
      if p_answer = 'taken_back' or g.status in ('APPROVED', 'REJECTED') then
        -- Undo, as HR does today (a change of mind is an undo, then the new decision).
        v_res := case v_table
                   when 'sil_leaves' then public.undo_sil_leave_decision(p_record, p_actor)
                   when 'lwop_leaves' then public.undo_lwop_leave_decision(p_record, p_actor)
                   else public.undo_offset_leave_decision(p_record, p_actor)
                 end;
        if coalesce((v_res->>'refund_withheld')::boolean, false) then
          insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
          values (p_actor, 'SYSTEM', 'SIL_LEAVE', p_record::text,
                  'SIL refund withheld: ' || (v_res->>'total_hours') || ' hrs were NOT credited back to '
                  || coalesce(v_res->>'employee_name', 'the employee') || ' because their current employment status ("'
                  || coalesce(v_res->>'employment_status', '—') || '") is not SIL-eligible. Review manually if this balance needs correcting.',
                  jsonb_build_object('event', 'SIL_REFUND_ANOMALY', 'employeeId', v_res->>'employee_id'));
        end if;
        if p_answer = 'taken_back' then
          return;
        end if;
      end if;

      v_status := case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end;
      -- Approving before the head said yes, or over the head's no, is HR's override, and it needs a reason.
      -- LWOP's decision function gates a no on the head stage too, so a no there is an override as well.
      if g.head_status <> 'APPROVED' and not g.hr_override and (p_answer = 'approved' or v_table = 'lwop_leaves') then
        if p_reason is null then
          raise exception 'Approving over the department head needs a reason.' using errcode = '22023';
        end if;
        execute format('update public.%I set hr_override = true where leave_group_id = $1', v_table) using p_record;
      end if;

      if v_table = 'sil_leaves' then
        perform public.decide_sil_leave_decision(p_record, v_status, p_reason, p_actor);
      elsif v_table = 'lwop_leaves' then
        perform public.decide_lwop_leave_decision(p_record, v_status, p_reason, p_actor);
      else
        perform public.decide_offset_leave_decision(
          p_record, v_status, p_reason, p_actor,
          case when p_answer = 'approved' then nullif(p_detail->>'approved_hours', '')::numeric end);
      end if;
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      perform public._approval_eval_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      perform public._approval_activity_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      perform public._approval_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      perform public._approval_group_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      perform public._approval_timeoff_row_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      perform public._approval_ipas_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      perform public._approval_transmittal_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      perform public._approval_bid_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      perform public._approval_commission_line_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      perform public._approval_accreditation_apply(p_record, p_answer, p_reason, p_actor);
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_card(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  g record;
  v_name text;
  v_label text;
  v_range text;
begin
  case p_type
    when 'request_approval' then
      return (
        select jsonb_build_object(
          'noun', 'Purchase Request',
          'ref', r.pr_number,
          'title', r.title,
          'person_id', r.created_by,
          'person_name', e.name,
          'summary', left(public._purchase_request_label(r.id), 280),
          'opened_at', r.created_at,
          'listable', r.deleted_at is null
                      and r.approval_state is not null
                      and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost')
        )
        from public.purchase_requests r
        left join public.sales_opportunities o on o.id = r.opportunity_id
        left join public.employees e on e.id = r.created_by
        where r.id = p_record
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      select e.name into v_name from public.employees e where e.id = g.employee_id;
      select t.label into v_label from public.approval_types t where t.key = p_type;
      v_range := case when g.dates[1] = g.dates[array_length(g.dates, 1)]
                      then to_char(g.dates[1], 'FMDD Mon YYYY')
                      else to_char(g.dates[1], 'FMDD Mon') || ' to ' || to_char(g.dates[array_length(g.dates, 1)], 'FMDD Mon YYYY') end;
      return jsonb_build_object(
        'noun', v_label,
        'ref', v_range,
        'title', trim_scale(g.total_hours)::text || ' hrs ' || v_label,
        'person_id', g.employee_id,
        'person_name', v_name,
        'summary', left(coalesce(v_name, 'An employee') || ': ' || trim_scale(g.total_hours)::text || ' hrs ' || v_label || ' (' || v_range || ')', 280),
        'opened_at', g.created_at,
        'listable', g.status = 'PENDING'
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_card(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_card(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_card(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_card(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_card(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_card(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_card(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_card(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_card(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_card(p_record);
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_can_read(p_type text, p_record uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_me uuid;
begin
  case p_type
    when 'request_approval' then
      return public.can_read_purchase_request(p_record);
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      -- The person who filed it, the routed head, and the people who run Time off.
      v_me := public.get_employee_id();
      if v_me is null then
        return false;
      end if;
      return exists (
        select 1 from public._approval_leave_group(public._approval_leave_table(p_type), p_record) g
         where g.employee_id = v_me or g.head_id = v_me
            or exists (select 1 from public._approval_time_off_staff() s where s = v_me)
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public.costing_can_read(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_can_read(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_can_read(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_can_read(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_can_read(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public.ipas_can_read();
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public.transmittal_can_read(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      -- Who may read the Bid Decision on the sheet: not a purchaser with no part in the deal (#1107).
      return coalesce(public.costing_tier(p_record) = 'closed_book' and public.costing_sees_bid(p_record), false);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_can_read();
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public.accreditation_can_read() or public.accreditation_approver_reads(p_record);
    else
      return false;
  end case;
end;
$function$
;

-- 8. Access --------------------------------------------------------------------

do $$
declare
  f text;
begin
  -- Internal: no client at all.
  foreach f in array array[
    '_accreditation_on_approver_list()',
    '_accreditation_try_for_approval(uuid, uuid)',
    '_accreditation_issue_certificate(uuid)',
    '_accreditation_move(uuid, text, uuid, text, text)',
    '_accreditation_refuse_cancelled()',
    '_approval_accreditation_describe(uuid)',
    '_approval_accreditation_apply(uuid, text, text, uuid)',
    '_approval_accreditation_card(uuid)',
    '_approval_observe_accreditation()',
    '_approval_observe_accreditation_cancel()',
    '_approval_describe(text, uuid)',
    '_approval_apply(text, uuid, text, text, text, jsonb, uuid)',
    '_approval_card(text, uuid)',
    '_approval_can_read(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  -- Signed-in staff (the reading rules are used by RLS).
  foreach f in array array[
    'accreditation_approver_reads(uuid)',
    'accreditation_approver_opens(uuid)',
    'accreditation_has_approver()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

revoke all on function public.accreditation_supplier_certificate(text) from public;
grant execute on function public.accreditation_supplier_certificate(text) to anon, authenticated;
