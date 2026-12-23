-- Review fixes for spec #1605 (Commission Releases). Each function below is its latest definition from the
-- 20270120..20270126 files with one change; none of those files is edited.

-- ---------------------------------------------------------------------------
-- A release can be approved whenever no line is waiting, even if no line is approved (all held back,
-- all paid outside, or empty). Refusing it left a Draft that could never close and blocked the next one.
-- ---------------------------------------------------------------------------
create or replace function public.commission_approve_release(p_release_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_waiting integer;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can approve a Commission Release.' using errcode = '42501';
  end if;
  -- Alone: no line is joining, leaving or being approved while this is decided.
  perform public._commission_lock_releases(true);
  select * into v_release from commission_releases where id = p_release_id for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is already Approved.' using errcode = 'AP409';
  end if;
  select count(*) filter (where approved_at is null) into v_waiting
    from commission_release_lines where release_id = p_release_id and status = 'in_release';
  if v_waiting > 0 then
    raise exception 'Lines still waiting: %. Approve, hold back or mark each one paid outside the app first.', v_waiting
      using errcode = '22023';
  end if;
  update commission_releases set status = 'approved', approved_by = v_actor, approved_at = now() where id = p_release_id;
  insert into commission_release_events (release_id, action, actor_id) values (p_release_id, 'release_approved', v_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- A held-back SOR keeps its Commission Adjustments when it joins the next Draft
-- ---------------------------------------------------------------------------
alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released', 'adjustment_carried'));

-- Copies them from the SOR's line before this one, for an SOR that was ever held back. The line before
-- is the held one, or a later one that already had them and was left (an undone tick).
create or replace function public._commission_release_adjustments_carry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from uuid;
begin
  if new.status <> 'in_release'
     or not exists (select 1 from commission_release_lines
                     where opportunity_id = new.opportunity_id and id <> new.id and status = 'held_back') then
    return null;
  end if;
  select l.id into v_from
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id
   where l.opportunity_id = new.opportunity_id and l.id <> new.id
   order by r.created_at desc, l.created_at desc
   limit 1;

  with carried as (
    insert into commission_release_adjustments (line_id, employee_id, percent, reason, set_by, set_at)
    select new.id, employee_id, percent, reason, set_by, set_at
      from commission_release_adjustments
     where line_id = v_from
    returning employee_id, percent, reason, set_by, set_at
  )
  -- The clock, not the transaction's time: it reads after the line's "joined".
  insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id, created_at)
  select new.release_id, new.opportunity_id, 'adjustment_carried',
         jsonb_build_object('employeeId', c.employee_id, 'name', e.name, 'percent', c.percent,
                            'setBy', c.set_by, 'setByName', b.name, 'setAt', c.set_at),
         c.reason, public.get_employee_id(), clock_timestamp()
    from carried c
    join employees e on e.id = c.employee_id
    left join employees b on b.id = c.set_by;
  return null;
end;
$$;

revoke all on function public._commission_release_adjustments_carry() from public, anon, authenticated;

drop trigger if exists commission_release_adjustments_carry on public.commission_release_lines;
create trigger commission_release_adjustments_carry
  after insert on public.commission_release_lines
  for each row execute function public._commission_release_adjustments_carry();

-- ---------------------------------------------------------------------------
-- Why a Management Approval was taken back or cleared shows to the full view only. Everyone else who
-- can open the SOR sees who and when. The four ticks' undo reasons stay visible.
-- ---------------------------------------------------------------------------
create or replace function public.commission_sor_conditions(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_full boolean;
  v_eligible boolean;
  v_missing text[];
  v_conditions jsonb;
begin
  if not exists (select 1 from employees where id = v_viewer and not coalesce(is_deleted, false))
     or not (public._commission_sees_releases(v_viewer)
             or public._commission_may_tick('project_completion', p_opportunity_id, v_viewer)
             or public.sor_access_level(p_opportunity_id) in ('full', 'participant')) then
    raise exception 'You cannot open this SOR.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  v_full := public._commission_full_view(v_viewer);
  v_eligible := public._commission_sor_eligible(v_sor);
  v_missing := public._commission_sor_missing(v_sor);

  with ticks as (
    select t.*,
           jsonb_build_object('id', b.id, 'name', b.name) as by_json,
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end as undone_by_json
      from commission_release_conditions t
      join employees b on b.id = t.ticked_by
      left join employees u on u.id = t.undone_by
     where t.opportunity_id = p_opportunity_id
    union all
    -- Management Approval is not a tick: it is the approval of the SOR's release line, and its clearings.
    select null, p_opportunity_id, 'management_approval', null, l.approved_by, l.approved_at,
           null, null, null,
           jsonb_build_object('id', b.id, 'name', b.name), null
      from commission_release_lines l
      join employees b on b.id = l.approved_by
     where l.opportunity_id = p_opportunity_id and l.status = 'in_release'
    union all
    select null, v.opportunity_id, 'management_approval', null, b.id, (v.detail->>'approvedAt')::timestamptz,
           v.actor_id, v.created_at, v.reason,
           jsonb_build_object('id', b.id, 'name', b.name),
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end
      from commission_release_events v
      left join employees b on b.id = (v.detail->>'approvedBy')::uuid
      left join employees u on u.id = v.actor_id
     where v.opportunity_id = p_opportunity_id and v.action = 'approval_cleared'
  )
  select jsonb_agg(
           jsonb_build_object(
             'key', c.key,
             'done', t.ticked_at is not null and t.undone_at is null,
             'by', t.by_json,
             'at', t.ticked_at,
             'collectedOn', t.collected_on,
             'canTick', v_eligible and public._commission_may_tick(c.key, p_opportunity_id, v_viewer),
             'history', coalesce(
               (select jsonb_agg(jsonb_build_object(
                         'by', h.by_json, 'at', h.ticked_at, 'collectedOn', h.collected_on,
                         'undoneBy', h.undone_by_json, 'undoneAt', h.undone_at,
                         -- What Management typed, or what cleared its approval: the full view only.
                         'reason', case when h.condition <> 'management_approval' or v_full then h.undo_reason end)
                       order by h.undone_at)
                  from ticks h where h.condition = c.key and h.undone_at is not null),
               '[]'::jsonb))
           order by c.n)
    into v_conditions
    from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance',
                      'management_approval']) with ordinality as c(key, n)
    left join ticks t on t.condition = c.key and t.undone_at is null and t.ticked_at is not null;

  return jsonb_build_object(
    'opportunityId', p_opportunity_id,
    'eligible', v_eligible,
    'ready', v_eligible and cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing),
    'conditions', v_conditions);
end;
$$;

-- ---------------------------------------------------------------------------
-- A card is only for someone with an amount on the release: anyone else gets no reference number or date.
-- ---------------------------------------------------------------------------
create or replace function public.commission_release_card(p_release_id uuid, p_employee_id uuid default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_lines jsonb;
  v_total numeric;
  v_state text;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> v_viewer and not v_full) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  select a.lines, a.total into v_lines, v_total
    from public._commission_release_amounts(p_release_id) a
   where a.employee_id = v_person and a.total > 0;
  if not found then
    raise exception 'There is no amount for % on this Commission Release.',
      case when v_person = v_viewer then 'you' else 'them' end using errcode = 'P0002';
  end if;
  v_state := public._commission_confirmation_state(p_release_id, v_person);

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year,
    'releasedOn', v_release.released_on, 'referenceNo', v_release.reference_no,
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'lines', v_lines,
    'total', v_total,
    'state', v_state,
    'canConfirm', coalesce(v_person = v_viewer and v_state = 'waiting', false),
    'history', public._commission_confirmation_history(p_release_id, v_person, true)
  ) || case when v_full then jsonb_build_object('proofUrl', v_release.proof_url) else '{}'::jsonb end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Line approval (engine): take back only while still on the list; approve only the figures seen.
-- The fingerprint is md5 of the line's live figures, served with them to the full view. It travels in
-- the answer's detail; an answer without one is accepted. No other Approval type is touched.
-- ---------------------------------------------------------------------------
create or replace function public._approval_commission_line_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_figures jsonb;
begin
  select * into v_line from commission_release_lines where id = p_record for update;
  if not found then
    raise exception 'That release line was not found.' using errcode = 'P0002';
  end if;
  select * into v_release from commission_releases where id = v_line.release_id;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is Approved, so its lines cannot change.' using errcode = 'AP409';
  end if;
  if v_line.status <> 'in_release' then
    raise exception 'This line is no longer on a Draft. Reload and try again.' using errcode = 'AP409';
  end if;

  if p_answer = 'taken_back' then
    if v_line.approved_at is null then
      raise exception 'This line is not approved.' using errcode = 'AP409';
    end if;
    update commission_release_lines
       set approved_by = null, approved_at = null, approved_figures = null
     where id = p_record;
    insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
    values (v_line.release_id, v_line.opportunity_id, 'approval_cleared',
            jsonb_build_object('approvedBy', v_line.approved_by, 'approvedAt', v_line.approved_at), p_reason, p_actor);
    return;
  end if;

  if p_answer is distinct from 'approved' then
    raise exception 'A release line is approved, or left waiting. Hold it back instead.' using errcode = '22023';
  end if;
  if v_line.approved_at is not null then
    raise exception 'This line is already approved.' using errcode = 'AP409';
  end if;
  if not public._commission_sor_ready(v_line.opportunity_id)
     or not exists (select 1 from commission_release_conditions c
                     where c.opportunity_id = v_line.opportunity_id and c.condition = 'full_collection'
                       and c.undone_at is null and c.collected_on <= v_release.coverage_end) then
    raise exception 'This SOR is no longer ready for this release, so it cannot be approved.' using errcode = 'AP409';
  end if;
  v_figures := public._commission_release_line_figures(p_record);
  if coalesce((v_figures->>'unrated')::boolean, false) then
    raise exception 'No Commission Rate covers this Contract Date, so there are no figures to approve.' using errcode = '22023';
  end if;
  if coalesce(current_setting('commission.seen_figures', true), '') not in ('', md5(v_figures::text)) then
    raise exception 'The figures changed since you looked. Check them and approve again.' using errcode = 'AP409';
  end if;
  update commission_release_lines
     set approved_by = p_actor, approved_at = now(), approved_figures = v_figures
   where id = p_record;
  insert into commission_release_events (release_id, opportunity_id, action, actor_id)
  values (v_line.release_id, v_line.opportunity_id, 'approved', p_actor);
end;
$$;

CREATE OR REPLACE FUNCTION public._approval_answer_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_answer text, p_reason text DEFAULT NULL::text, p_detail jsonb DEFAULT '{}'::jsonb, p_seen_state text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_answer
-- and the old answer function, both of which look the caller up first).
declare
  v_type public.approval_types;
  v_id uuid;
  v_a public.approvals;
  v_step jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new_state text;
  v_next integer;
  v_card jsonb;
  v_desc jsonb;
  v_needed integer;
begin
  if p_actor is null then
    raise exception 'approval_answer: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_answer: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined', 'returned') then
    raise exception 'approval_answer: answer must be approved, declined or returned' using errcode = '22023';
  end if;
  if p_answer in ('declined', 'returned') and v_reason is null then
    raise exception 'approval_answer: a % needs a reason', case when p_answer = 'declined' then 'decline' else 'return' end using errcode = '22023';
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). The co-signer's Confirm or Decline is kept beside the signature; it is not a step answer.
  if p_type = 'transmittal' and coalesce((p_detail->>'cosign')::boolean, false) then
    return public._approval_transmittal_cosign(p_actor, p_record, p_step, p_answer, v_reason, p_seen_state);
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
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

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    perform public._approval_commission_line_lock(p_record);
    -- The fingerprint of the figures the approver saw, for Apply to compare with the copy it takes.
    perform set_config('commission.seen_figures', coalesce(p_detail->>'fingerprint', ''), true);
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_answer: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;

  -- One answer at a time per Approval.
  select * into v_a from public.approvals where id = v_id for update;

  if p_seen_state is not null and v_a.state is distinct from p_seen_state then
    raise exception 'approval_answer: someone already answered this; reload to see it' using errcode = 'AP409';
  end if;
  if v_a.state <> 'waiting' and not v_type.can_change then
    raise exception 'approval_answer: this was already answered' using errcode = 'AP409';
  end if;
  if v_a.state = 'cancelled' then
    raise exception 'approval_answer: this was cancelled' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_answer: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: task (#1521). The head may change the grade while the task waits for HR.
  -- >>> TYPE BRANCH: group_task (#1522). The Evaluator may rate again while the Group Task waits for HR.
  -- >>> TYPE BRANCH: ipas_filing (#1519). Filing is not pre-judged by its step: the module's own refusal says what is missing
  -- (the gate, Received first, the pesos, LC Odoo Done, "already checked"), as today's functions do.
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step
     and not (p_type = 'task' and p_step = 'grade')
     and not (p_type = 'group_task' and p_step = 'rate')
     and p_type <> 'ipas_filing' then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Whoever may manage Group Tasks may rate, as the old function lets them.
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Return asks only for the list; Approve also refuses the submitter.
  if not (public._approval_person_on_step(v_step, p_record, p_actor)
          or (p_type = 'group_task' and p_step = 'rate' and public._approval_group_task_can_rate(p_record, p_actor))
          or (p_answer <> 'approved' and public._approval_ipas_may_answer_no(p_type, p_actor))) then
    -- >>> TYPE BRANCH: ipas_filing (#1519). Someone who gave the Check is told, in the old words, why they cannot also file.
    raise exception '%', coalesce(
      case when p_type = 'ipas_filing' then public._approval_ipas_filing_refusal(p_record, p_step, p_actor) end,
      'approval_answer: you are not asked to answer this') using errcode = '42501';
  end if;

  v_needed := coalesce((v_step->>'people_needed')::integer, 1);
  if v_needed > 1 and p_answer = 'approved' and v_a.state in ('declined', 'returned') then
    raise exception 'approval_answer: this was closed by a no; no one adds a yes to it' using errcode = 'AP409';
  end if;
  if v_needed > 1 and v_a.state = 'waiting' and p_answer = 'approved' then
    if exists (select 1 from public.approval_answers n
                where n.approval_id = v_id and n.step_key = p_step and n.answered_by = p_actor
                  and n.answer = 'approved' and n.cleared_at is null) then
      raise exception 'approval_answer: you already answered this; a different person gives the other answer' using errcode = '42501';
    end if;
    if public._approval_step_yeses(v_id, p_step) + 1 < v_needed then
      -- The first of two: recorded, nothing else happens yet.
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
      values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));
      return public._approval_read(v_id, p_actor);
    end if;
  end if;

  -- The module's work. It may refuse; then nothing below is saved.
  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb), p_actor);
  perform set_config('approval.engine', 'off', true);

  -- A one-person step keeps one standing answer; a two-person step keeps each person's own.
  update public.approval_answers
     set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'changed'
   where approval_id = v_id and step_key = p_step and cleared_at is null
     and (v_needed = 1 or answered_by = p_actor);
  insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
  values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));

  -- >>> TYPE BRANCH: ipas_filing (#1519). A Return sends Filing back to its first step: the Check it cleared is cleared here
  -- too (the answers are kept, marked cleared), and the Check list is asked again.
  if p_type = 'ipas_filing' and p_answer = 'returned' then
    update public.approval_answers
       set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'returned'
     where approval_id = v_id and cleared_at is null;
    v_next := 1;
  -- The next step, for a yes, or for a no on a step whose no moves on.
  elsif p_answer = 'approved' or coalesce((v_step->>'decline_advances')::boolean, false) then
    select min((s->>'position')::integer) into v_next
      from jsonb_array_elements(v_a.steps) s
     where (s->>'position')::integer > (v_step->>'position')::integer;
  end if;
  if v_next is not null then
    v_new_state := 'waiting';
  elsif p_answer = 'approved' then
    v_new_state := 'approved';
  else
    v_new_state := p_answer;
  end if;
  update public.approvals
     set state = v_new_state,
         current_step = case when v_new_state = 'waiting' then v_next else current_step end,
         closed_at = case when v_new_state = 'waiting' then null else now() end
   where id = v_id;

  v_card := public._approval_card(p_type, p_record);
  if v_new_state = 'waiting' then
    -- >>> TYPE BRANCH: transmittal (#1520). A stage signature's notices are held for the quick-undo window.
    if p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
      perform public._approval_transmittal_hold(v_id, p_record, p_step);
    else
      perform public._approval_notify_needed(v_id);
    end if;
  end if;
  -- The people on the record hear every answer, with its reason.
  v_desc := public._approval_describe(p_type, p_record);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, p_actor, v_type.notify_base || '_ANSWERED',
         coalesce(v_card->>'noun', v_type.label) || ' ' || p_answer,
         left(coalesce(v_card->>'summary', v_type.label) || case when v_reason is not null then ': ' || v_reason else '' end, 280),
         p_record::text
    from (select distinct (x #>> '{}')::uuid as id from jsonb_array_elements(coalesce(v_desc->'notify', '[]'::jsonb)) x) r
    join public.employees e on e.id = r.id
   where not coalesce(e.is_deleted, false) and e.id <> p_actor
     and not (p_type = 'task' and coalesce((p_detail->>'bulk')::boolean, false))
     -- >>> TYPE BRANCH: transmittal (#1520). A stage signature tells nobody until its quick-undo window has passed.
     and not (p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection'));

  return public._approval_read(v_id, p_actor);
end;
$function$;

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

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    -- Whoever answered must still be on the list: leaving it ends their say over earlier approvals.
    if not public._commission_can_override(v_actor) then
      raise exception 'approval_take_back: only the Commission Management list or a Super Admin takes this approval back' using errcode = '42501';
    end if;
    perform public._approval_commission_line_lock(p_record);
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

create or replace function public.commission_release(p_release_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  with line as (
    select l as row, l.id, l.status, l.opportunity_id, l.reason, l.acted_at, l.acted_by, l.approved_at, l.approved_by,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then f.figures
                  || case when l.approved_at is null then jsonb_build_object('fingerprint', md5(f.figures::text))
                          else '{}'::jsonb end
                  || jsonb_build_object('approved', case when l.approved_at is not null then jsonb_build_object(
                       'at', l.approved_at,
                       'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.approved_by)) end)
                else jsonb_build_object(
                  'opportunityId', l.opportunity_id, 'sorNo', l.sor_no, 'projectTitle', l.project_title,
                  'clientName', l.client_name, 'reason', l.reason, 'actedAt', l.acted_at,
                  'actedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.acted_by))
           end
           || jsonb_build_object('id', l.id, 'status', l.status, 'history', coalesce(
                (select jsonb_agg(jsonb_build_object(
                          'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                          'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
                        order by v.created_at)
                   from commission_release_events v
                  where v.release_id = p_release_id and v.opportunity_id = l.opportunity_id), '[]'::jsonb))
           order by l.client_name, l.sor_no, l.id), '[]'::jsonb)
    into v_lines
    from line l
    -- Worked out once per line (offset 0): shown, and fingerprinted.
    cross join lateral (
      select case when l.status = 'in_release' then public._commission_release_line_copy(l.row) end as figures offset 0) f;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'canRelease', public._commission_may_release(v_viewer),
    'releasedOn', v_release.released_on,
    'releasedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_release.released_by),
    'referenceNo', v_release.reference_no,
    'proofUrl', v_release.proof_url,
    'lines', v_lines);
end;
$$;

-- ---------------------------------------------------------------------------
-- "Not assigned" never shows a centavo (or minus one) that is only rounding.
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_line_figures(p_line_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_sor sales_opportunities;
  v_on date;
  v_entry jsonb;
  v_identity jsonb;
  v_people jsonb;
  v_pool numeric;
  v_total numeric;
  v_exact numeric;
  v_release numeric;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
  select * into v_sor from sales_opportunities where id = v_line.opportunity_id;
  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_identity := jsonb_build_object(
    'opportunityId', v_sor.id,
    'sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no),
    'projectTitle', v_sor.project_title,
    'clientName', v_sor.client_name,
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null));
  v_entry := public._commission_sor_entry(v_sor, v_on, null, true);
  if v_entry is null then
    return v_identity || jsonb_build_object('unrated', true, 'people', '[]'::jsonb);
  end if;
  v_pool := (v_entry->>'commissionPool')::numeric;

  with part as (
    select (s->'employee'->>'id')::uuid as employee_id, 1 as n,
           jsonb_build_object('role', s->>'role', 'percent', (s->>'percent')::numeric,
                              'amount', (s->>'amount')::numeric) as part,
           (s->>'amount')::numeric as amount
      from jsonb_array_elements(v_entry->'salesRoleShares') as s
    union all
    select h.employee_id, 2,
           jsonb_build_object('department', d.name, 'positionId', p.id, 'position', p.name,
                              'positionPercent', p.allocation_percent, 'percent', h.percent, 'amount', a.amount),
           a.amount
      from public._commission_sor_holders(v_sor.id) h
      join commission_positions p on p.id = h.position_id
      join commission_departments d on d.id = p.department_id
      join lateral (
        select v_pool * ((s->>'allocationPercent')::numeric / 100) * (p.allocation_percent / 100) * (h.percent / 100) as amount
          from jsonb_array_elements(v_entry->'departmentShares') as s
         where s->>'name' = d.name) a on true
  ), person as (
    select employee_id, jsonb_agg(part order by n, part->>'role', part->>'position') as parts, sum(amount) as amount
      from part group by employee_id
    union all
    -- Adjusted, then left the SOR: still listed, so the adjustment can be seen and removed.
    select x.employee_id, '[]'::jsonb, 0
      from commission_release_adjustments x
     where x.line_id = v_line.id and not exists (select 1 from part where part.employee_id = x.employee_id)
  ), figured as (
    select p.*, e.name, e.avatar_path,
           -- To the centavo, per person per line, as their card shows them.
           round(p.amount, 2) as shown,
           round(p.amount * (1 - coalesce(x.percent, 0) / 100), 2) as adjusted,
           case when x.line_id is not null then jsonb_build_object(
             'percent', x.percent, 'reason', x.reason, 'at', x.set_at,
             'by', (select jsonb_build_object('id', b.id, 'name', b.name) from employees b where b.id = x.set_by))
           end as adjustment
      from person p
      join employees e on e.id = p.employee_id
      left join commission_release_adjustments x on x.line_id = v_line.id and x.employee_id = p.employee_id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employee', jsonb_build_object('id', employee_id, 'name', name, 'avatar_path', avatar_path),
             'parts', parts, 'amount', shown, 'adjustment', adjustment, 'releaseAmount', adjusted)
           order by name, employee_id), '[]'::jsonb),
         coalesce(sum(shown), 0),
         coalesce(sum(adjusted), 0),
         coalesce(sum(amount), 0)
    into v_people, v_total, v_release, v_exact
    from figured;

  return v_identity || jsonb_build_object(
    'projectType', v_entry->'projectType',
    'rateAsOfDate', v_on,
    'rates', v_entry->'rates',
    'contractValue', v_entry->'contractValue',
    'commissionableRevenue', v_entry->'commissionableRevenue',
    'commissionPool', v_pool,
    'departmentShares', v_entry->'departmentShares',
    'usesOwnDepartments', v_entry->'usesOwnDepartments',
    'usesOwnHolders', v_entry->'usesOwnHolders',
    'people', v_people,
    'releaseAmount', v_release,
    'keptByCompany', v_total - v_release,
    -- Unfilled Sales roles, Positions with no holder and the Department Reserve Fund. The remainder of
    -- the pool, so that released + kept + not assigned is the pool to the centavo.
    -- Nothing, when the whole pool is assigned and only the rounding of each person differs.
    'unassignedAmount', case when abs(v_pool - v_exact) < 0.005 then 0 else round(v_pool, 2) - v_total end);
end;
$$;
