-- ==============================================================================
-- 20270120110000_1549_accreditation_review.sql
--
-- Supplier Accreditation, review (#1549, spec #1547): reviewers answer each paper
-- OK or Needs fix, send the application back (Returned) or reject it; the
-- applicant re-sends only the flagged papers; the CRIF check is uploaded and
-- answered by staff; Purchasing is alerted on a submission.
--
-- A verdict sits on the file version, so a re-sent paper starts as not checked.
-- The move to For Approval is #1550: it asks _accreditation_all_required_ok().
-- ==============================================================================

-- 1. Columns -------------------------------------------------------------------

alter table public.accreditation_paper_files
  add column if not exists verdict text,
  add column if not exists verdict_note text,
  add column if not exists verdict_by uuid,
  add column if not exists verdict_at timestamptz;

alter table public.accreditation_papers
  -- Set on send back: the applicant may, and must, re-send this paper.
  add column if not exists flagged boolean not null default false,
  -- A staff-only paper with a result (CRIF). Empty means not recorded.
  add column if not exists result text,
  add column if not exists result_note text,
  add column if not exists result_by uuid,
  add column if not exists result_at timestamptz;

alter table public.accreditation_paper_files drop constraint if exists accreditation_paper_files_verdict_check;
alter table public.accreditation_paper_files add constraint accreditation_paper_files_verdict_check
  check (verdict in ('ok', 'needs_fix'));
alter table public.accreditation_paper_files drop constraint if exists accreditation_paper_files_verdict_by_fkey;
alter table public.accreditation_paper_files add constraint accreditation_paper_files_verdict_by_fkey
  foreign key (verdict_by) references public.employees (id) on delete set null;
alter table public.accreditation_papers drop constraint if exists accreditation_papers_result_check;
alter table public.accreditation_papers add constraint accreditation_papers_result_check
  check (result in ('pass', 'flag', 'not_done'));
alter table public.accreditation_papers drop constraint if exists accreditation_papers_result_by_fkey;
alter table public.accreditation_papers add constraint accreditation_papers_result_by_fkey
  foreign key (result_by) references public.employees (id) on delete set null;

-- 2. Helpers -------------------------------------------------------------------

-- Whether every required paper has a current file answered OK (for #1550).
CREATE OR REPLACE FUNCTION public._accreditation_all_required_ok(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select not exists (
    select 1 from accreditation_papers p
     where p.accreditation_id = p_id and p.required and not p.staff_only
       and not exists (select 1 from accreditation_paper_files f
                        where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null and f.verdict = 'ok')
  );
$function$
;

-- What the applicant may change: everything in a Draft, only the flagged papers
-- when Returned. #1553 (Expired) widens it again.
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
      and (a.status = 'draft' or (a.status = 'returned' and p.flagged))
  );
$function$
;

-- A staff upload goes into the folder of an application that has a staff-only
-- paper in a group the caller reviews.
CREATE OR REPLACE FUNCTION public.accreditation_can_upload_file(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Only for a caller who reviews that group.
  select p_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png)$' and exists (
    select 1 from accreditations a
    join accreditation_papers p on p.accreditation_id = a.id
    where a.id::text = split_part(p_path, '/', 1) and a.status <> 'rejected'
      and p.staff_only and public.accreditation_can_review_group(p.group_no)
  );
$function$
;

-- 3. Reviewing -----------------------------------------------------------------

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
    raise exception 'accreditation: pick OK or Needs fix' using errcode = '22023';
  end if;
  if p_verdict = 'needs_fix' and v_note is null then
    raise exception 'accreditation: say what needs fixing' using errcode = '22023';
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
    || case v_file.verdict when 'ok' then 'OK' when 'needs_fix' then 'Needs fix' else 'not checked' end
    || ' to '
    || case p_verdict when 'ok' then 'OK' else 'Needs fix: ' || v_note end);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_send_back(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_status text;
  v_labels text;
begin
  if not (public.accreditation_can_review_group(1::smallint) or public.accreditation_can_review_group(2::smallint)
          or public.accreditation_can_review_group(3::smallint)) then
    raise exception 'accreditation: only a reviewer can send an application back' using errcode = '42501';
  end if;
  select status into v_status from accreditations where id = p_id for update;
  if v_status is distinct from 'under_review' then
    raise exception 'accreditation: only an application Under Review can be sent back' using errcode = 'AC409';
  end if;

  update accreditation_papers p
     set flagged = exists (select 1 from accreditation_paper_files f
                            where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                              and f.verdict = 'needs_fix')
   where p.accreditation_id = p_id and not p.staff_only;
  select string_agg(p.label, ', ' order by p.group_no, p.sort) into v_labels
    from accreditation_papers p where p.accreditation_id = p_id and p.flagged;
  if v_labels is null then
    raise exception 'accreditation: mark a paper Needs fix first' using errcode = '22023';
  end if;

  perform public._accreditation_move(p_id, 'returned', v_actor, 'To re-send: ' || v_labels);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_reject(p_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_status text;
begin
  if not (public.accreditation_can_review_group(1::smallint) or public.accreditation_can_review_group(2::smallint)
          or public.accreditation_can_review_group(3::smallint)) then
    raise exception 'accreditation: only a reviewer can reject an application' using errcode = '42501';
  end if;
  select status into v_status from accreditations where id = p_id for update;
  -- For Approval is answered by the approval engine, not here.
  if v_status is null or v_status not in ('under_review', 'returned') then
    raise exception 'accreditation: only an application Under Review or Returned can be rejected' using errcode = 'AC409';
  end if;
  if v_reason = '' then
    raise exception 'accreditation: give a reason' using errcode = '22023';
  end if;

  update accreditation_papers set flagged = false where accreditation_id = p_id and flagged;
  perform public._accreditation_move(p_id, 'rejected', v_actor, v_reason);
end;
$function$
;

-- A reviewer enters or corrects a paper's expiry date.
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
end;
$function$
;

-- Each paper's answer, for every reader: whether a file is there and its verdict,
-- never the file. A group the caller cannot open hides its file rows from them.
CREATE OR REPLACE FUNCTION public.accreditation_review_summary(p_id uuid)
 RETURNS TABLE(paper_id uuid, has_file boolean, verdict text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Only for a caller who reads applications.
  select p.id, f.id is not null, f.verdict
    from accreditation_papers p
    left join accreditation_paper_files f
      on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
   where p.accreditation_id = p_id and public.accreditation_can_read();
$function$
;

-- 4. Staff-only papers (CRIF) --------------------------------------------------

CREATE OR REPLACE FUNCTION public.accreditation_staff_add_file(p_paper_id uuid, p_path text, p_file_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_paper accreditation_papers;
  v_size bigint;
  v_mime text;
  v_replaced uuid;
begin
  select * into v_paper from accreditation_papers where id = p_paper_id;
  if v_paper.id is null or not v_paper.staff_only or not public.accreditation_can_review_group(v_paper.group_no) then
    raise exception 'accreditation: you cannot add a file to this paper' using errcode = '42501';
  end if;
  perform 1 from accreditations where id = v_paper.accreditation_id for update;
  if split_part(coalesce(p_path, ''), '/', 1) <> v_paper.accreditation_id::text
     or not public.accreditation_can_upload_file(p_path) then
    raise exception 'accreditation: that file was not accepted' using errcode = '22023';
  end if;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'accreditation-papers' and o.name = p_path;
  if v_size is null or v_size < 1 or v_size > 10485760
     or v_mime is null or v_mime not in ('application/pdf', 'image/jpeg', 'image/png')
     or exists (select 1 from accreditation_paper_files where path = p_path) then
    raise exception 'accreditation: that file was not accepted' using errcode = '22023';
  end if;

  update accreditation_paper_files set replaced_at = now()
   where paper_id = p_paper_id and replaced_at is null
  returning id into v_replaced;
  insert into accreditation_paper_files (paper_id, path, file_name, mime_type, size_bytes)
  values (p_paper_id, p_path, coalesce(nullif(left(btrim(coalesce(p_file_name, '')), 200), ''), 'file'), v_mime, v_size);
  perform public._accreditation_event(v_paper.accreditation_id, 'file', v_actor, 'staff',
    v_paper.label || case when v_replaced is null then ': file added' else ': file replaced' end);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_set_result(p_paper_id uuid, p_result text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_status text;
  v_paper accreditation_papers;
begin
  select * into v_paper from accreditation_papers where id = p_paper_id;
  if v_paper.id is null or not v_paper.has_result or not public.accreditation_can_review_group(v_paper.group_no) then
    raise exception 'accreditation: you cannot record this result' using errcode = '42501';
  end if;
  select status into v_status from accreditations where id = v_paper.accreditation_id for update;
  if v_status = 'rejected' then
    raise exception 'accreditation: this application is closed' using errcode = 'AC409';
  end if;
  if p_result is null or p_result not in ('pass', 'flag', 'not_done') then
    raise exception 'accreditation: pick Pass, Flag or Not done' using errcode = '22023';
  end if;
  if v_paper.result is not distinct from p_result and v_paper.result_note is not distinct from v_note then
    return;
  end if;

  update accreditation_papers
     set result = p_result, result_note = v_note, result_by = v_actor, result_at = now()
   where id = p_paper_id;
  perform public._accreditation_event(v_paper.accreditation_id, 'result', v_actor, 'staff',
    v_paper.label || ': '
    || case v_paper.result when 'pass' then 'Pass' when 'flag' then 'Flag' when 'not_done' then 'Not done' else 'not recorded' end
    || ' to '
    || case p_result when 'pass' then 'Pass' when 'flag' then 'Flag' else 'Not done' end
    || coalesce(' (' || v_note || ')', ''));
end;
$function$
;

-- 5. The applicant -------------------------------------------------------------

-- What a Returned or Rejected applicant is told: which papers to re-send and
-- why, or why it was rejected. No file names or values.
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
                  where f.paper_id = p.id and f.verdict = 'needs_fix'
                  order by f.verdict_at desc limit 1)))
        from accreditation_papers p
       where p.accreditation_id = v_id and p.flagged and not p.staff_only and v_status = 'returned'
    ), '[]'::jsonb),
    'rejected_reason', (
      select e.note from accreditation_events e
       where e.accreditation_id = v_id and e.to_status = 'rejected' and v_status = 'rejected'
       order by e.created_at desc limit 1)
  );
end;
$function$
;

-- Submit, now also the re-send of a Returned application.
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
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  select status into v_status from accreditations where id = v_id for update;
  if v_status not in ('draft', 'returned') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- A Draft only; a submitted application keeps its paper list.
  perform public._accreditation_sync_papers(v_id);

  -- Draft: every required paper attached. Returned: every flagged paper re-sent.
  select jsonb_agg(p.label order by p.group_no, p.sort) into v_missing
    from accreditation_papers p
   where p.accreditation_id = v_id and not p.staff_only
     and case when v_status = 'draft' then p.required else p.flagged end
     and not exists (select 1 from accreditation_paper_files f
                      where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                        and f.verdict is distinct from 'needs_fix');
  if v_missing is not null then
    return jsonb_build_object('ok', false, 'reason', 'missing', 'missing', v_missing);
  end if;

  update accreditation_papers set flagged = false where accreditation_id = v_id and flagged;
  perform public._accreditation_move(v_id, 'submitted', null);

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, null, 'ACCREDITATION_SUBMITTED', 'Accreditation submitted',
         i.company_name || case when v_status = 'draft' then ' submitted its application' else ' re-sent its papers' end,
         v_id
    from employees e
    cross join (accreditations a join accreditation_invites i on i.id = a.invite_id)
   where a.id = v_id and coalesce(e.has_purchasing_flow, false) and not coalesce(e.is_deleted, false);

  return jsonb_build_object('ok', true);
end;
$function$
;

-- 6. Access --------------------------------------------------------------------

revoke all on function public._accreditation_all_required_ok(uuid) from public, anon, authenticated;

revoke all on function public.accreditation_can_upload_file(text) from public, anon;
revoke all on function public.accreditation_set_verdict(uuid, text, text) from public, anon;
revoke all on function public.accreditation_send_back(uuid) from public, anon;
revoke all on function public.accreditation_reject(uuid, text) from public, anon;
revoke all on function public.accreditation_set_expiry(uuid, date) from public, anon;
revoke all on function public.accreditation_review_summary(uuid) from public, anon;
revoke all on function public.accreditation_staff_add_file(uuid, text, text) from public, anon;
revoke all on function public.accreditation_set_result(uuid, text, text) from public, anon;
grant execute on function public.accreditation_can_upload_file(text) to authenticated;
grant execute on function public.accreditation_set_verdict(uuid, text, text) to authenticated;
grant execute on function public.accreditation_send_back(uuid) to authenticated;
grant execute on function public.accreditation_reject(uuid, text) to authenticated;
grant execute on function public.accreditation_set_expiry(uuid, date) to authenticated;
grant execute on function public.accreditation_review_summary(uuid) to authenticated;
grant execute on function public.accreditation_staff_add_file(uuid, text, text) to authenticated;
grant execute on function public.accreditation_set_result(uuid, text, text) to authenticated;

revoke all on function public.accreditation_supplier_review(text) from public;
grant execute on function public.accreditation_supplier_review(text) to anon, authenticated;

drop policy if exists accreditation_papers_staff_upload on storage.objects;
create policy accreditation_papers_staff_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'accreditation-papers' and public.accreditation_can_upload_file(name));
