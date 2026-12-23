-- ==============================================================================
-- #1846 (spec #1830): SORs, the S0 Evaluation, commission, Sales Flows, Retail,
-- Bug Reports and what was left over ask the access engine (#1831, ADR 0064)
-- instead of reading an old switch. Nobody's access changes; is_head stays a fact
-- on the employee. The one difference: a deleted employee, who could still pass
-- some of these, now has nothing.
--
-- Sales Flows, Retail and the SOR list rules already ask helpers #1831 moved.
-- Definer functions read _access_held themselves (a function calling a function is
-- re-planned on every call). Policies ask a helper as (select ...), once per query.
--
-- SAFE TO RUN more than once.
-- ==============================================================================

-- The revenue_activity_logs rules match the employee whose id is the sign-in id,
-- not the one with the sign-in email, so they need their own questions.
-- auth_uid_is_hr() is also defined, the same way, by #1844.
create or replace function public.auth_uid_is_hr()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = auth.uid() and h.level = 'full'
                    and h.right_key = 'hr');
$function$;

revoke all on function public.auth_uid_is_hr() from public;
grant execute on function public.auth_uid_is_hr() to anon, authenticated, service_role;

create or replace function public.auth_uid_is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = auth.uid() and h.level = 'full'
                    and h.right_key = 'super_admin');
$function$;

revoke all on function public.auth_uid_is_super_admin() from public;
grant execute on function public.auth_uid_is_super_admin() to anon, authenticated, service_role;

-- Functions -------------------------------------------------------------------
-- Each is its latest definition with only the switch reads changed.

-- Latest before this: 20270102117000_1516_approval_bid_decision.
CREATE OR REPLACE FUNCTION public._approval_bid_person_on_step(p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select p_actor is not null and exists (
    select 1 from public.employees e
     where e.id = p_actor
       and not coalesce(e.is_deleted, false)
       and (exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin')
            or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id)));
$function$;
revoke all on function public._approval_bid_person_on_step(p_actor uuid) from public, anon, authenticated;
grant execute on function public._approval_bid_person_on_step(p_actor uuid) to service_role;

-- Latest before this: 20270102117000_1516_approval_bid_decision.
CREATE OR REPLACE FUNCTION public._approval_bid_step_people()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id from public.employees e
   where not coalesce(e.is_deleted, false)
     and (exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin')
          or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id));
$function$;
revoke all on function public._approval_bid_step_people() from public, anon, authenticated;
grant execute on function public._approval_bid_step_people() to service_role;

-- Latest before this: 20270112090000_1529_approval_remove_old_paths.
CREATE OR REPLACE FUNCTION public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_take_back and approval_take_back_many,
-- which look the caller up once).
declare
  v_actor uuid := p_actor;
  v_type public.approval_types;
  v_a public.approvals;
  v_id uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_step jsonb;
  v_answerer uuid;
begin
  if v_actor is null then
    raise exception 'approval_take_back: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_take_back: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if not v_type.can_change then
    raise exception 'approval_take_back: % answers cannot be taken back', v_type.label using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'approval_take_back: taking back an answer needs a reason' using errcode = '22023';
  end if;

  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  -- Lock the request before the Approval, the order today's decision functions (and Observe after them) take.
  if p_type in ('overtime', 'undertime') then
    perform public._approval_timeoff_row_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: sil_leave, lwop_leave, offset_leave (#1523). Lock the leave rows before the Approval, the order today's decision
  -- functions (and Observe after them) take, so the two paths cannot wait on each other.
  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') then
    perform public._approval_leave_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: eval_approval (#1514). Lock the Costing Matrix before the Approval, the order a Technical verdict change (and Observe after it) takes.
  if p_type = 'eval_approval' then
    perform public._approval_eval_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing') then
    perform public._approval_ipas_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_take_back: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;
  select * into v_a from public.approvals where id = v_id for update;
  if v_a.state = 'waiting' and not exists (select 1 from public.approval_answers n where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null) then
    raise exception 'approval_take_back: nothing has been answered' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_take_back: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  select n.answered_by into v_answerer from public.approval_answers n
   where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null
   order by n.answered_at desc, n.id desc limit 1;
  if v_answerer is distinct from v_actor and not exists (select 1 from public._access_held h
                    where h.employee_id = v_actor and h.level = 'full' and h.right_key = 'super_admin')
     -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Undo approval asks only for the list, not "never the submitter".
     and not (v_type.anyone_takes_back and (public._approval_person_on_step(v_step, p_record, v_actor)
                                            or public._approval_ipas_may_answer_no(p_type, v_actor)
                                            -- >>> TYPE BRANCH: transmittal (#1520). Whoever may sign the step may undo it, as the old undo asks.
                                            or public._approval_transmittal_may_undo(p_type, v_step, p_record, v_actor))) then
    raise exception 'approval_take_back: only the person who answered, or a Super Admin, takes an answer back' using errcode = '42501';
  end if;

  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, 'taken_back', v_reason, '{}'::jsonb, v_actor);
  perform set_config('approval.engine', 'off', true);

  update public.approval_answers
     set cleared_at = now(), cleared_by = v_actor, cleared_reason = v_reason
   where approval_id = v_id and step_key = p_step and cleared_at is null;
  update public.approvals
     set state = 'waiting', current_step = (v_step->>'position')::integer, closed_at = null
   where id = v_id;

  return public._approval_read(v_id, v_actor);
end;
$function$;
revoke all on function public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text) from public, anon, authenticated;
grant execute on function public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text) to service_role;

-- Latest before this: 20261229190000_bug_reports_server_checks.
CREATE OR REPLACE FUNCTION public.add_bug_report_note(p_report_id uuid, p_body text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := get_employee_id();
  v_reporter uuid;
  v_body text := public.bug_report_trim(coalesce(p_body, ''));
  v_id uuid;
begin
  if v_me is null then
    raise exception 'Not signed in as a recognized employee.';
  end if;

  select reporter_id into v_reporter from bug_reports where id = p_report_id;
  if not found then
    raise exception 'Bug report not found.';
  end if;
  if v_reporter <> v_me and not can_read_bug_reports() then
    raise exception 'You cannot write on this bug report.';
  end if;

  if length(v_body) = 0 then
    raise exception 'Write something before sending.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'Keep a note under 4000 characters.';
  end if;

  insert into bug_report_notes (report_id, author_id, kind, body)
  values (p_report_id, v_me, 'note', v_body)
  returning id into v_id;

  if v_me = v_reporter then
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'BUG_REPORT_NOTE', 'Reply on a bug report',
           left(split_part(v_body, E'\n', 1), 140), p_report_id::text
    from employees e
    where exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'bug_reports'))
      and not coalesce(e.is_deleted, false)
      and e.id <> v_me;
  else
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'BUG_REPORT_NOTE', 'Note on your bug report',
           left(split_part(v_body, E'\n', 1), 140), p_report_id::text
    from employees e
    where e.id = v_reporter
      and not coalesce(e.is_deleted, false);
  end if;

  return v_id;
end;
$function$;

-- Latest before this: 20261203100000_966_standalone_evaluation.
CREATE OR REPLACE FUNCTION public.costing_actor_can_fill(p_opportunity_id uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when public.costing_is_standalone(p_opportunity_id) then exists (
      select 1
      from public.employees e
      join public.costing_matrices m on m.id = p_opportunity_id
      where e.id = p_actor
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin')
          or public._employee_has_purchasing_access(e.id)
          or m.created_by = e.id
          or m.sales_incharge_id = e.id
          or m.purchasing_incharge_id = e.id
          or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id)
        )
    )
    else exists (
      select 1
      from public.employees e
      join public.sales_opportunities o on o.id = p_opportunity_id
      where e.id = p_actor
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin')
          or public._employee_has_purchasing_access(e.id)
          or public.sor_is_deal_team(o, e.id)
          or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id)
        )
    )
  end
$function$;
revoke all on function public.costing_actor_can_fill(p_opportunity_id uuid, p_actor uuid) from public, anon, authenticated;
grant execute on function public.costing_actor_can_fill(p_opportunity_id uuid, p_actor uuid) to service_role;

-- Latest before this: 20260930070000_flow_always_edits. Now plpgsql: it runs per
-- row in the write rules, and a cached plan pays for the extra lookup.
CREATE OR REPLACE FUNCTION public.sor_can_edit_opportunity(p_opportunity_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return (
  select exists (
    select 1 from public.sales_opportunities o
    where o.id = p_opportunity_id
      and (
        o.registered_by = public.get_employee_id()
        or o.deal_owner_id = public.get_employee_id()
        or o.support_sales_1_id = public.get_employee_id()
        or o.support_sales_2_id = public.get_employee_id()
        or o.sales_director_id = public.get_employee_id()
        or exists (
          select 1 from public.employees e
          where e.id = public.get_employee_id()
            and (e.is_head or exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin'))
        )
        or (
          public.sor_always_edits(o, public.get_employee_id())
          and (
            public.sor_is_deal_team(o, public.get_employee_id())
            or public.sor_always_sees(o, public.get_employee_id())
          )
        )
      )
  )
  );
end;
$function$;

-- Latest before this: 20261005131300_mention_window.
CREATE OR REPLACE FUNCTION public.sor_mention_window_candidates(p_opportunity_id uuid, p_employee_ids uuid[])
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with cur as (
    select v.id, v.sequence, v.flow_stage_id
    from public.sor_stage_visits v
    where v.opportunity_id = p_opportunity_id
      and v.left_at is null
      and v.undone_at is null
    order by v.sequence desc
    limit 1
  )
  select e.id
  from public.employees e
  join public.sales_opportunities o on o.id = p_opportunity_id
  left join cur on true
  where e.id = any (p_employee_ids)
    -- Only someone who could post here may ask who a Mention would open for.
    and public.sor_access_level(p_opportunity_id) in ('full', 'participant')
    and coalesce(e.is_deleted, false) = false
    and not exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin')
    -- Already reaches this Stage as Deal Team / Always sees. Someone on the
    -- Deal Team shut out of a Restricted Stage does not, so a Mention opens it.
    -- sor_is_deal_team is NULL, not false, when some Deal Team columns are empty.
    and not (
      (coalesce(public.sor_is_deal_team(o, e.id), false) or coalesce(public.sor_always_sees(o, e.id), false))
      and (cur.id is null or not public.sor_is_stage_shut_out(o, e.id, cur.flow_stage_id))
    )
    -- TIGHTEN(mention): a Restricted Stage stays shut to a Mention. Uncomment:
    -- and (cur.id is null or not public.sor_is_stage_shut_out(o, e.id, cur.flow_stage_id))
    -- Already inside an open Stage Participant window that reaches this visit.
    and not exists (
      select 1
      from public.sor_stage_participants p
      join public.sor_stage_visits opened on opened.id = p.opened_visit_id
      where p.opportunity_id = p_opportunity_id
        and p.employee_id = e.id
        and p.closed_at is null
        and opened.undone_at is null
        and cur.id is not null
        and opened.sequence <= cur.sequence
    )
    -- Already holds a window on this visit (or the header grant on a visitless SOR).
    and not exists (
      select 1 from public.sor_mention_viewers m
      where m.opportunity_id = p_opportunity_id
        and m.employee_id = e.id
        and m.stage_visit_id is not distinct from cur.id
    )
$function$;
revoke all on function public.sor_mention_window_candidates(p_opportunity_id uuid, p_employee_ids uuid[]) from public, anon;
grant execute on function public.sor_mention_window_candidates(p_opportunity_id uuid, p_employee_ids uuid[]) to authenticated, service_role;

-- Latest before this: 20260904000000_baseline_schema.
CREATE OR REPLACE FUNCTION public.sor_procurement_requests_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor      uuid := public.get_employee_id();
  is_manager boolean;
begin
  -- Nothing purchasing owns was touched: this is the requester amending their
  -- own ask, which is exactly what 0017 intends to allow.
  if new.outcome          is not distinct from old.outcome
 and new.outcome_note     is not distinct from old.outcome_note
 and new.po_number        is not distinct from old.po_number
 and new.odoo_product_ref is not distinct from old.odoo_product_ref
 and new.odoo_vendor      is not distinct from old.odoo_vendor
 and new.eta              is not distinct from old.eta
 and new.verification     is not distinct from old.verification
 and new.resolved_by      is not distinct from old.resolved_by
 and new.resolved_at      is not distinct from old.resolved_at
  then
    return new;
  end if;

  select (e.is_head or exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key = 'super_admin'))
    into is_manager
    from public.employees e
   where e.id = actor;

  if old.assigned_to is not distinct from actor
     or coalesce(is_manager, false)
  then
    return new;
  end if;

  raise exception
    'Only the assigned purchaser can record the outcome, PO number or Odoo verification for a procurement request.'
    using errcode = 'check_violation';
end $function$;

-- Latest before this: 20261005131300_mention_window.
CREATE OR REPLACE FUNCTION public.sor_visit_audience(p_opportunity_id uuid, p_visit_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with allowed as (
    select public.sor_access_level(p_opportunity_id) in ('full', 'participant') as ok
  )
  select h.employee_id from public._access_held h, allowed
  where allowed.ok and h.level = 'full' and h.right_key = 'super_admin'

  union

  select e.id
  from public.employees e
  join public.sales_opportunities o on o.id = p_opportunity_id
  join public.sor_stage_visits v on v.id = p_visit_id and v.opportunity_id = p_opportunity_id
  , allowed
  where allowed.ok
    and v.undone_at is null
    and (
      public.sor_is_deal_team(o, e.id)
      or public.sor_always_sees(o, e.id)
    )
    and not public.sor_is_stage_shut_out(o, e.id, v.flow_stage_id)

  union

  select p.employee_id
  from public.sor_stage_participants p
  join public.sor_stage_visits opened on opened.id = p.opened_visit_id
  join public.sor_stage_visits v on v.id = p_visit_id and v.opportunity_id = p.opportunity_id
  , allowed
  where allowed.ok
    and p.opportunity_id = p_opportunity_id
    and p.closed_at is null
    and opened.undone_at is null
    and v.undone_at is null
    and v.sequence >= opened.sequence

  union

  select m.employee_id
  from public.sor_mention_viewers m
  join public.sor_stage_visits v on v.id = m.stage_visit_id
  , allowed
  where allowed.ok
    and m.opportunity_id = p_opportunity_id
    and m.stage_visit_id = p_visit_id
    and v.left_at is null
    and v.undone_at is null
$function$;

-- Latest before this: 20261229190000_bug_reports_server_checks.
CREATE OR REPLACE FUNCTION public.submit_bug_report(p_description text, p_attachments jsonb DEFAULT '[]'::jsonb, p_page_url text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_app_version text DEFAULT NULL::text, p_environment text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reporter uuid;
  v_description text := public.bug_report_trim(coalesce(p_description, ''));
  v_attachments jsonb := coalesce(p_attachments, '[]'::jsonb);
  v_id uuid;
begin
  v_reporter := get_employee_id();
  if v_reporter is null then
    raise exception 'Not signed in as a recognized employee.';
  end if;

  if length(v_description) = 0 then
    raise exception 'Describe the bug before sending.';
  end if;
  if length(v_description) > 10000 then
    raise exception 'Keep a report under 10000 characters.';
  end if;
  if length(coalesce(p_page_url, '')) > 2000 then
    raise exception 'The page address is too long (2000 characters at most).';
  end if;
  if length(coalesce(p_user_agent, '')) > 500 then
    raise exception 'The browser text is too long (500 characters at most).';
  end if;
  if length(coalesce(p_app_version, '')) > 500 then
    raise exception 'The version text is too long (500 characters at most).';
  end if;
  if length(coalesce(p_environment, '')) > 500 then
    raise exception 'The environment text is too long (500 characters at most).';
  end if;

  if jsonb_typeof(v_attachments) <> 'array' then
    raise exception 'Attachments must be a list.';
  end if;
  if jsonb_array_length(v_attachments) > 5 then
    raise exception 'At most 5 attachments.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where coalesce(a->>'path', '') not like v_reporter::text || '/%'
  ) then
    raise exception 'Attachment is not one of your uploads.';
  end if;
  -- <employee id>/<uuid>.<ext>; the extension may be missing or empty, as the
  -- button builds it from the file's name.
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where a->>'path' like '%..%'
       or a->>'path' !~ ('^' || v_reporter::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]*)?$')
  ) then
    raise exception 'Attachment path is not valid.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_attachments) a
    where not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'bug-reports'
        and o.name = a->>'path'
    )
  ) then
    raise exception 'An attached file could not be found. Attach it again and resend.';
  end if;

  insert into bug_reports (reporter_id, description, attachments, page_url, user_agent, app_version, environment)
  values (v_reporter, v_description, v_attachments, p_page_url, p_user_agent, p_app_version, p_environment)
  returning id into v_id;

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, v_reporter, 'BUG_REPORT_SUBMITTED', 'New bug report',
         left(split_part(v_description, E'\n', 1), 140), v_id::text
  from employees e
  where exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'bug_reports'))
    and not coalesce(e.is_deleted, false)
    and e.id <> v_reporter;

  return v_id;
end;
$function$;

-- Latest before this: 20261116008000_743_update_sor_versions.
CREATE OR REPLACE FUNCTION public.update_sor_versions(p_opportunity_ids uuid[], p_target_snapshot_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_actor_row employees%rowtype;
  v_is_super boolean := false;
  v_ids uuid[] := coalesce(p_opportunity_ids, '{}'::uuid[]);
  v_target flow_snapshots%rowtype;
  v_target_label text;
  v_id uuid;
  v_opp sales_opportunities%rowtype;
  v_source flow_snapshots%rowtype;
  v_source_label text;
  v_label text;
  v_event jsonb;
  v_opp_department text;
  v_allowed boolean;
  v_moved jsonb := '[]'::jsonb;
  v_failed jsonb := '[]'::jsonb;
begin
  if v_actor is null then
    raise exception 'Not signed in.';
  end if;
  select * into v_actor_row from employees where id = v_actor;
  v_is_super := exists (select 1 from public._access_held h
                    where h.employee_id = v_actor and h.level = 'full' and h.right_key = 'super_admin');

  select * into v_target from flow_snapshots where id = p_target_snapshot_id;
  if not found then
    raise exception 'Flow Snapshot not found.';
  end if;
  v_target_label := 'v' || v_target.version || '.' || coalesce(v_target.version_minor, 0);

  foreach v_id in array v_ids loop
    begin
      select * into v_opp from sales_opportunities where id = v_id;
      if not found or v_opp.is_deleted is true then
        v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', 'This deal no longer exists or you cannot see it.');
        continue;
      end if;

      -- Permission first, so a refusal never leaks anything about the deal.
      v_allowed := v_is_super;
      if not v_allowed and coalesce(v_actor_row.is_head, false) then
        select e.department into v_opp_department
          from employees e
         where e.id = coalesce(v_opp.deal_owner_id, v_opp.registered_by);
        v_allowed := v_opp_department is not null
          and v_opp_department is not distinct from v_actor_row.department;
      end if;
      if not v_allowed
         and array_length(v_ids, 1) = 1
         and public.sor_is_deal_team(v_opp, v_actor) then
        v_allowed := true;
      end if;
      if not v_allowed then
        v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', 'You are not allowed to update this deal''s version.');
        continue;
      end if;

      if v_opp.sale_type_id is null then
        v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', 'This deal does not run a Sales Flow, so it has no version to update.');
        continue;
      end if;

      if not exists (
        select 1 from sales_flows
         where sale_type_id = v_opp.sale_type_id and id = v_target.flow_id
      ) then
        v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', 'That version belongs to a different flow.');
        continue;
      end if;

      if v_opp.flow_snapshot_id = v_target.id then
        v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', 'This deal is already on ' || v_target_label || '.');
        continue;
      end if;

      if not exists (
        select 1
          from jsonb_array_elements(coalesce(v_target.snapshot_data -> 'stages', '[]'::jsonb)) st
         where st ->> 'id' = v_opp.flow_stage_id::text
      ) then
        v_failed := v_failed || jsonb_build_object(
          'id', v_id,
          'reason', 'This deal''s current Stage does not exist in ' || v_target_label
            || ', so it cannot be put on that version. Move it to a different Stage first, or choose a different version.'
        );
        continue;
      end if;

      v_source_label := 'no version';
      if v_opp.flow_snapshot_id is not null then
        select * into v_source from flow_snapshots where id = v_opp.flow_snapshot_id;
        v_source_label := case
          when found then 'v' || v_source.version || '.' || coalesce(v_source.version_minor, 0)
          else 'an unknown version'
        end;
      end if;

      update sales_opportunities
         set flow_snapshot_id = v_target.id
       where id = v_id;

      v_event := jsonb_build_object(
        'event', 'FLOW_SNAPSHOT_MOVED',
        'from', v_opp.flow_snapshot_id,
        'to', v_target.id,
        'employeeId', v_actor
      );
      v_label := case
        when coalesce(v_opp.sales_reference, '') <> '' then 'Sales opportunity ' || v_opp.sales_reference
        else 'Sales opportunity for ' || v_opp.client_name
      end;

      insert into sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
      values (
        v_id, v_actor, 'SYSTEM',
        'Updated from ' || v_source_label || ' to ' || v_target_label || '.',
        v_event
      );
      insert into system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
      values (
        v_actor, 'SYSTEM', 'OPPORTUNITY', v_id,
        v_label || ': updated from ' || v_source_label || ' to ' || v_target_label || '.',
        v_event
      );

      v_moved := v_moved || jsonb_build_object('id', v_id);
    exception when others then
      v_failed := v_failed || jsonb_build_object('id', v_id, 'reason', sqlerrm);
    end;
  end loop;

  return jsonb_build_object('moved', v_moved, 'failed', v_failed);
end;
$function$;
revoke all on function public.update_sor_versions(p_opportunity_ids uuid[], p_target_snapshot_id uuid) from public;
grant execute on function public.update_sor_versions(p_opportunity_ids uuid[], p_target_snapshot_id uuid) to anon, authenticated, service_role;

-- Policies --------------------------------------------------------------------
-- alter policy keeps each one's command and roles.

alter policy commission_departments_write on public.commission_departments
  using ((select public.is_super_admin())) with check ((select public.is_super_admin()));

alter policy commission_positions_write on public.commission_positions
  using ((select public.is_super_admin())) with check ((select public.is_super_admin()));

alter policy commission_rates_write on public.commission_rates
  using ((select public.is_super_admin())) with check ((select public.is_super_admin()));

alter policy commission_splits_write on public.commission_splits
  using ((select public.is_super_admin())
    or exists (select 1 from public.sales_opportunities so where so.sales_director_id = public.get_employee_id()))
  with check ((select public.is_super_admin())
    or exists (select 1 from public.sales_opportunities so where so.sales_director_id = public.get_employee_id()));

alter policy crm_pipeline_stages_write on public.crm_pipeline_stages
  using ((select public.is_super_admin())) with check ((select public.is_super_admin()));

alter policy super_admin_all_revenue_activity_logs on public.revenue_activity_logs
  using ((select public.auth_uid_is_super_admin()))
  with check ((select public.auth_uid_is_super_admin()));

alter policy hr_read_revenue_activity_logs on public.revenue_activity_logs
  using ((select public.auth_uid_is_hr()));
