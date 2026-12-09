-- ============================================================================
-- #1516 (spec #1508, ADR 0057): the Bid Decision in the approval engine.
--   Type    bid_decision. The record id is the SOR's id (the opportunity); one Approval per SOR, open while the sheet is
--           ready to decide: every Tender Line has a Final Offer, or a decision stands. It stays on the Costing Matrix; its
--           Approval Center entry takes people there. One step, Decide, asked of the decider list (the Final Acquire list)
--           or a Super Admin: Go (approved), No-go (declined) or Revise (returned), each with a reason.
--   Apply   Runs today's own rules: the private cores of costing_decide_bid and costing_unlock_bid (the old bodies with the
--           actor handed in), so every refusal, the Go lock, the loss check, the evaluation check (block or warn, #1514), the
--           stamped totals, "Decided again" and the Deal Team notices (No-go and Revise only) come out as today. Take back
--           is Unlock: a Go taken back with a reason, the decision kept as history.
--   Rounds  A later price change that clears a decision (and an unlock) puts the same round back to waiting, the answer kept
--           with its reason. A sheet that stops being ready (an offer removed) cancels the round; it opens again when ready.
--   Old     costing_decide_bid and costing_unlock_bid hand the answer to the engine once the type is Live (an old copy of the
--           app reaches it here), return what they return today, and fall back to the core for any refusal the engine would
--           word differently (sheet not ready, a blank reason, someone not on the list). The engine tells the deciders when
--           a bid is ready; the Deal Team's notices stay the core's, so the engine's "answered" notice names nobody.
--   Parts   Describe, Apply, Card, Observe in _approval_bid_*. Observe follows a decision made or cleared, and the sheet
--           becoming (or ceasing to be) ready (a Final Offer, a Tender Line, the offer total): an error is logged, never raised.
--   Locks   The answer and the take back lock the Costing Matrix before the Approval, the order the old functions (and
--           Observe after them) take.
-- Shared part functions carry one "TYPE BRANCH: bid_decision (#1516)" each, on top of the latest definitions (20270102116000).
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values ('bid_decision', 'costing', 'Bid Decision', 'off', true, true, 'BID_DECISION_APPROVAL', true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked, decline_advances)
values ('bid_decision', 'decide', 1, 'Decide', 'list', 'bid_deciders', array['approved', 'declined', 'returned'], 1, true, true, false)
on conflict (type_key, key) do nothing;


-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
-- Lock the Costing Matrix. The old functions lock it first and Observe then locks the Approval, so the engine takes them in
-- that order too, and the two paths cannot wait on each other.
create or replace function public._approval_bid_lock(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  perform 1 from public.costing_matrices where opportunity_id = p_record for update;
end;
$$;
revoke all on function public._approval_bid_lock(uuid) from public, anon, authenticated;

-- Who decides: a Super Admin or a member of the decider list (the Final Acquire list), asked about one person.
create or replace function public._approval_bid_person_on_step(p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select p_actor is not null and exists (
    select 1 from public.employees e
     where e.id = p_actor
       and not coalesce(e.is_deleted, false)
       and (coalesce(e.is_super_admin, false)
            or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id)));
$$;
revoke all on function public._approval_bid_person_on_step(uuid) from public, anon, authenticated;

create or replace function public._approval_bid_step_people()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id from public.employees e
   where not coalesce(e.is_deleted, false)
     and (coalesce(e.is_super_admin, false)
          or exists (select 1 from public.costing_signer_lists l where l.list_key = 'final_acquire' and l.employee_id = e.id));
$$;
revoke all on function public._approval_bid_step_people() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Describe. Null: no sheet, a deleted or scratch deal, or nothing to decide yet (no Tender Line, or one without a
-- Final Offer, and no decision standing).
-- ---------------------------------------------------------------------------
create or replace function public._approval_bid_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  m public.costing_matrices;
  o public.sales_opportunities;
  d public.costing_bid_decisions;
  t record;
begin
  select * into m from public.costing_matrices x where x.opportunity_id = p_record;
  if m.id is null then
    return null;
  end if;
  select * into o from public.sales_opportunities x where x.id = p_record;
  if o.id is null or coalesce(o.is_deleted, false) or coalesce(o.is_scratch, false) then
    return null;
  end if;
  select * into d from public.costing_bid_decisions x
   where x.matrix_id = m.id and x.cleared_at is null
   order by x.decided_at desc, x.id limit 1;
  if d.id is null then
    select * into t from public.costing_bid_totals(m.id);
    if t.line_count is null or t.line_count = 0 or t.missing_offer > 0 then
      return null;
    end if;
  end if;
  return jsonb_build_object(
    'state', case d.verdict when 'go' then 'approved' when 'no_go' then 'declined' when 'revise' then 'returned' else 'waiting' end,
    'by', d.decided_by,
    'at', d.decided_at,
    'reason', d.reason,
    'opener', o.deal_owner_id,
    -- The Deal Team's notices stay the module's own (a No-go or a Revise tells them), so the engine names nobody.
    'notify', '[]'::jsonb
  );
end;
$$;
revoke all on function public._approval_bid_describe(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Apply: today's decision and unlock, with the actor handed in
-- ---------------------------------------------------------------------------
-- What the core returned is kept for the length of the transaction, so the old function that handed the answer to the
-- engine can return what it returns today (the decision's id).
create or replace function public._approval_bid_apply(p_record uuid, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_matrix uuid;
  v_id uuid;
begin
  select m.id into v_matrix from public.costing_matrices m where m.opportunity_id = p_record;
  if v_matrix is null then
    raise exception 'costing_bid: matrix not found' using errcode = '22023';
  end if;
  if p_answer = 'taken_back' then
    v_id := public._costing_unlock_bid_core(p_actor, v_matrix, p_reason);
  else
    v_id := public._costing_decide_bid_core(
      p_actor, v_matrix,
      case p_answer when 'approved' then 'go' when 'declined' then 'no_go' when 'returned' then 'revise' end,
      p_reason,
      coalesce((p_detail->>'go_without_approval')::boolean, false));
  end if;
  perform set_config('approval.bid_result', v_id::text, true);
end;
$$;
revoke all on function public._approval_bid_apply(uuid, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Card. Money stays out of it: the card is read beyond the Closed Book.
-- ---------------------------------------------------------------------------
create or replace function public._approval_bid_card(p_record uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', 'Bid Decision',
    'ref', coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no, m.s0_number),
    'title', coalesce(o.project_title, m.s0_number, 'Bid Decision'),
    'person_id', o.deal_owner_id,
    'person_name', own.name,
    'summary', left('Bid on ' || coalesce(o.project_title, m.s0_number, 'this deal')
                    || coalesce(' for ' || nullif(o.client_name, ''), ''), 280),
    'opened_at', coalesce(
      (select max(e.created_at) from public.costing_events e
        where e.matrix_id = m.id and e.detail ->> 'table' = 'costing_tender_line_prices'),
      m.created_at),
    'listable', not coalesce(o.is_deleted, false) and not coalesce(o.is_scratch, false)
  )
  from public.costing_matrices m
  join public.sales_opportunities o on o.id = m.opportunity_id
  left join public.employees own on own.id = o.deal_owner_id
  where m.opportunity_id = p_record;
$$;
revoke all on function public._approval_bid_card(uuid) from public, anon, authenticated;

-- The records that have an Approval to fill in: a sheet ready to decide, or with a decision standing.
create or replace function public._approval_bid_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select m.opportunity_id
    from public.costing_matrices m
    join public.sales_opportunities o on o.id = m.opportunity_id
   where not coalesce(o.is_deleted, false) and not coalesce(o.is_scratch, false)
     and (exists (select 1 from public.costing_bid_decisions d where d.matrix_id = m.id and d.cleared_at is null)
          or exists (select 1 from public.costing_bid_totals(m.id) t where t.line_count > 0 and t.missing_offer = 0));
$$;
revoke all on function public._approval_bid_records() from public, anon, authenticated;

-- What the old page offers each person: the decider list and the Super Admins, for each sheet ready to decide that has no
-- decision standing (costing_pending_bid_decisions).
create or replace function public._approval_bid_old_waiting()
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select p, m.opportunity_id
    from public.costing_matrices m
    join public.sales_opportunities o on o.id = m.opportunity_id
    cross join lateral public.costing_bid_totals(m.id) t
    cross join lateral public._approval_bid_step_people() p
   where not coalesce(o.is_deleted, false)
     and not coalesce(o.is_scratch, false)
     and t.line_count > 0
     and t.missing_offer = 0
     and not exists (select 1 from public.costing_bid_decisions d where d.matrix_id = m.id and d.cleared_at is null);
$$;
revoke all on function public._approval_bid_old_waiting() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Observe: a decision made or cleared, or the sheet becoming (or ceasing to be) ready, reported to the engine.
-- Skipped while the engine itself writes. An error is logged and never stops the real change.
-- ---------------------------------------------------------------------------
create or replace function public._approval_bid_sync(p_matrix uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_mode text := public._approval_mode('bid_decision');
  v_record uuid;
  v_desc jsonb;
  v_state text;
  v_a public.approvals;
  v_ans public.approval_answers;
  v_steps jsonb;
  v_why text;
  v_new boolean := false;
begin
  if v_mode = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return;
  end if;
  begin
    select m.opportunity_id into v_record from public.costing_matrices m where m.id = p_matrix;
    if v_record is null then
      return;
    end if;
    v_desc := public._approval_bid_describe(v_record);
    v_state := v_desc->>'state';
    select * into v_a from public.approvals a
     where a.type_key = 'bid_decision' and a.record_id = v_record
     order by a.round desc limit 1 for update;

    if v_a.id is null then
      if v_desc is not null then
        perform public._approval_ensure('bid_decision', v_record, v_mode = 'live');
      end if;
      return;
    end if;

    -- Why the last decision stopped standing, for the answer it leaves behind.
    select d.cleared_reason into v_why from public.costing_bid_decisions d
     where d.matrix_id = p_matrix and d.cleared_at is not null
     order by d.cleared_at desc, d.id limit 1;

    if v_desc is null then
      -- Nothing to decide any more: the answer stays as history, and the round closes.
      update public.approval_answers set cleared_at = now(), cleared_reason = coalesce(v_why, 'The sheet is no longer ready to decide')
       where approval_id = v_a.id and cleared_at is null;
      if v_a.state <> 'cancelled' then
        update public.approvals set state = 'cancelled', closed_at = now() where id = v_a.id;
      end if;
      return;
    end if;

    if v_a.state = 'cancelled' then
      -- Ready again: a new round.
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed, 'decline_advances', s.decline_advances) order by s.position), '[]'::jsonb)
        into v_steps from public.approval_steps s where s.type_key = 'bid_decision' and s.enabled;
      insert into public.approvals (type_key, record_id, round, state, steps, opened_by, opened_at)
      values ('bid_decision', v_record, v_a.round + 1, 'waiting', v_steps, nullif(v_desc->>'opener', '')::uuid, now())
      returning * into v_a;
      v_new := true;
    end if;

    select * into v_ans from public.approval_answers n
     where n.approval_id = v_a.id and n.step_key = 'decide' and n.cleared_at is null
     order by n.answered_at desc, n.id desc limit 1;

    if v_state = 'waiting' then
      if v_ans.id is not null then
        -- Cleared by a change or an unlock: the answer stays as history with its reason, and it waits again.
        update public.approval_answers set cleared_at = now(), cleared_reason = coalesce(v_why, 'The decision was cleared')
         where id = v_ans.id;
      end if;
      if v_a.state <> 'waiting' then
        update public.approvals set state = 'waiting', current_step = 1, closed_at = null where id = v_a.id;
        v_new := true;
      end if;
      if v_new and v_mode = 'live' then
        perform public._approval_notify_needed(v_a.id);
      end if;
    else
      if v_ans.id is not null and v_ans.answer is distinct from v_state then
        update public.approval_answers set cleared_at = now(), cleared_reason = 'Decided again' where id = v_ans.id;
        v_ans := null;
      end if;
      if v_ans.id is null then
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (v_a.id, 'decide', nullif(v_desc->>'by', '')::uuid, v_state, nullif(v_desc->>'reason', ''),
                jsonb_build_object('via', 'old path'), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
      end if;
      if v_a.state is distinct from v_state then
        update public.approvals set state = v_state, closed_at = coalesce(nullif(v_desc->>'at', '')::timestamptz, now()) where id = v_a.id;
      end if;
    end if;
  exception when others then
    perform public._approval_log_error('bid_decision', v_record, 'observe', sqlerrm, sqlstate);
  end;
end;
$$;
revoke all on function public._approval_bid_sync(uuid) from public, anon, authenticated;

-- One trigger function for every table that moves a bid's decision or its readiness.
create or replace function public._approval_bid_observe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
declare
  v_row jsonb;
  v_matrix uuid;
begin
  if public._approval_mode('bid_decision') = 'off' then
    return null;
  end if;
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_matrix := case tg_table_name
    when 'costing_bid_decisions' then (v_row->>'matrix_id')::uuid
    when 'costing_matrices' then (v_row->>'id')::uuid
    when 'costing_tender_lines' then (v_row->>'matrix_id')::uuid
    else (select l.matrix_id from public.costing_tender_lines l where l.id = (v_row->>'tender_line_id')::uuid)
  end;
  if v_matrix is not null then
    perform public._approval_bid_sync(v_matrix);
  end if;
  return null;
end;
$$;
revoke all on function public._approval_bid_observe() from public, anon, authenticated;

drop trigger if exists costing_bid_decisions_approval_observe on public.costing_bid_decisions;
create trigger costing_bid_decisions_approval_observe
  after insert or update of cleared_at on public.costing_bid_decisions
  for each row execute function public._approval_bid_observe();

drop trigger if exists costing_matrices_bid_approval_observe on public.costing_matrices;
create trigger costing_matrices_bid_approval_observe
  after update of offer_mode, offer_total on public.costing_matrices
  for each row execute function public._approval_bid_observe();

drop trigger if exists costing_tender_line_prices_bid_approval_observe on public.costing_tender_line_prices;
create trigger costing_tender_line_prices_bid_approval_observe
  after insert or delete or update of final_offer_unit on public.costing_tender_line_prices
  for each row execute function public._approval_bid_observe();

drop trigger if exists costing_tender_lines_bid_approval_observe on public.costing_tender_lines;
create trigger costing_tender_lines_bid_approval_observe
  after insert or delete on public.costing_tender_lines
  for each row execute function public._approval_bid_observe();

-- ---------------------------------------------------------------------------
-- The cores: today's decision and unlock, with the actor handed in (the bodies of 20270101151400 and 20261112100000)
-- ---------------------------------------------------------------------------
create or replace function public._costing_decide_bid_core(p_actor uuid, p_matrix_id uuid, p_verdict text, p_reason text, p_go_without_approval boolean)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor  uuid := p_actor;
  v_opp    uuid := public.costing_matrix_opp(p_matrix_id);
  v_totals record;
  v_id     uuid;
  v_title  text;
  v_label  text;
  v_member record;
  v_cost     numeric;
  v_rate     numeric;
  v_allow    numeric;
  v_revenue  numeric;
  v_waived   boolean := false;
begin
  if v_actor is null then
    raise exception 'costing_bid: sign in first' using errcode = '42501';
  end if;
  if v_opp is null then
    raise exception 'costing_bid: matrix not found' using errcode = '22023';
  end if;
  if public.costing_tier(v_opp) is distinct from 'closed_book' then
    raise exception 'costing_bid: only a Super Admin or the decider list can decide a bid' using errcode = '42501';
  end if;
  -- #1033 (spec #1031): reading the Closed Book is not deciding. Every verdict is the decider list's or a Super Admin's.
  if not public.costing_can_decide_loss() then
    raise exception 'costing_bid: only a Super Admin or the decider list can decide a bid' using errcode = '42501';
  end if;
  if p_verdict is null or p_verdict not in ('go', 'no_go', 'revise') then
    raise exception 'costing_bid: the verdict must be Go, No-go or Revise' using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'costing_bid: write the reason for the decision' using errcode = '22023';
  end if;

  -- One decision at a time per matrix (ADR 0013).
  perform 1 from public.costing_matrices where id = p_matrix_id for update;

  if exists (select 1 from public.costing_bid_decisions where matrix_id = p_matrix_id and cleared_at is null and verdict = 'go') then
    raise exception 'costing_bid: the sheet is locked by a Go. Unlock it first' using errcode = '22023';
  end if;

  select * into v_totals from public.costing_bid_totals(p_matrix_id);
  if v_totals.line_count = 0 or v_totals.missing_offer > 0 then
    raise exception 'costing_bid: every Tender Line needs a Final Offer before the bid can be decided' using errcode = '22023';
  end if;

  -- #881: a Go waits for the Evaluation of Specification to be approved (No-go and Revise do not).
  if p_verdict = 'go' and not exists (
    select 1 from public.costing_signoffs s
     where s.matrix_id = p_matrix_id and s.role = 'evaluation_approved' and s.cleared_at is null) then
    -- #1514: while the S0 Evaluation approval is Live and a Super Admin has set it to warn, a Go without the approval
    -- asks first (22023, the caller confirms and sends p_go_without_approval) and goes through once the caller confirms; the Go records that it went without. Otherwise it blocks.
    if public._approval_mode('eval_approval') = 'live'
       and not coalesce((select t.no_blocks from public.approval_types t where t.key = 'eval_approval'), true) then
      if not coalesce(p_go_without_approval, false) then
        raise exception 'costing_bid: the Evaluation of Specification is not approved. Confirm to take the Go anyway' using errcode = '22023';
      end if;
      v_waived := true;
    else
      raise exception 'costing_bid: approve the Evaluation of Specification first' using errcode = '22023';
    end if;
  end if;

  -- #880: a Go on a loss (planned revenue below zero) is the Super Admin's or the decider list's to take.
  if p_verdict = 'go' then
    v_cost := public.costing_planned_cost_total(p_matrix_id);
    if v_cost is not null then
      select coalesce(s.itr_rate, 0.08), coalesce(s.itr_allowance, 250000)
        into v_rate, v_allow
        from (select 1) one
        left join public.costing_settings s on s.id = 1;
      v_revenue := (v_totals.final_offer_total - v_cost)
                   - round(greatest(v_totals.final_offer_total - v_allow, 0) * v_rate, 2);
      if v_revenue < 0 and not public.costing_can_decide_loss() then
        raise exception 'costing_bid: a Go on a loss needs a Super Admin or the decider list' using errcode = '42501';
      end if;
    end if;
  end if;

  update public.costing_bid_decisions
     set cleared_at = now(), cleared_reason = 'Decided again'
   where matrix_id = p_matrix_id and cleared_at is null;

  insert into public.costing_bid_decisions (matrix_id, verdict, reason, decided_by, final_offer_total, abc_total, planned_cost_total, evaluation_waived)
  values (p_matrix_id, p_verdict, btrim(p_reason), v_actor, v_totals.final_offer_total, v_totals.abc_total,
          public.costing_planned_cost_total(p_matrix_id), v_waived)
  returning id into v_id;

  if p_verdict in ('no_go', 'revise') then
    select o.project_title into v_title from public.sales_opportunities o where o.id = v_opp;
    v_label := case p_verdict when 'no_go' then 'No-go' else 'Revise' end;
    for v_member in
      select distinct t.employee_id
      from public.sales_opportunities o
      cross join lateral public._sor_deal_team_roles(o) t
      join public.employees e on e.id = t.employee_id
      where o.id = v_opp
        and t.employee_id <> v_actor
        and not coalesce(e.is_deleted, false)
    loop
      insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
      values (
        v_member.employee_id,
        v_actor,
        'SOR_BID_DECISION',
        format('Bid decision: %s', v_label),
        format('The bid on "%s" is %s: %s', coalesce(v_title, 'this deal'), v_label, btrim(p_reason)),
        v_opp::text
      );
    end loop;
  end if;

  return v_id;
end;
$$;
revoke all on function public._costing_decide_bid_core(uuid, uuid, text, text, boolean) from public, anon, authenticated;

create or replace function public._costing_unlock_bid_core(p_actor uuid, p_matrix_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := p_actor;
  v_opp   uuid := public.costing_matrix_opp(p_matrix_id);
  v_id    uuid;
begin
  if v_actor is null then
    raise exception 'costing_bid: sign in first' using errcode = '42501';
  end if;
  if v_opp is null then
    raise exception 'costing_bid: matrix not found' using errcode = '22023';
  end if;
  if not (coalesce(public.is_super_admin(), false) or public.costing_on_list('final_acquire')) then
    raise exception 'costing_bid: only a Super Admin or the people on the decider''s list can unlock a bid' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'costing_bid: write the reason for unlocking' using errcode = '22023';
  end if;

  perform 1 from public.costing_matrices where id = p_matrix_id for update;

  update public.costing_bid_decisions
     set cleared_at = now(), cleared_reason = 'Unlocked: ' || btrim(p_reason), unlocked_by = v_actor
   where matrix_id = p_matrix_id and cleared_at is null and verdict = 'go'
  returning id into v_id;
  if v_id is null then
    raise exception 'costing_bid: there is no Go to unlock' using errcode = '22023';
  end if;
  return v_id;
end;
$$;
revoke all on function public._costing_unlock_bid_core(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270102116000), plus one TYPE BRANCH: bid_decision each
-- ---------------------------------------------------------------------------
create or replace function public._approval_step_people(p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_applicant uuid;
  v_head uuid;
begin
  -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'bid_deciders' then
    return query select p from public._approval_bid_step_people() p;
    return;
  end if;
  -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('transmittal_warehouse', 'transmittal_technical', 'transmittal_check_by') then
    return query select p from public._approval_transmittal_step_people(p_step, p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
  if p_step->>'who_ref' = 'group_task' then
    return query select p from public._approval_group_task_step_people(p_step->>'key', p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  if p_step->>'who_ref' in ('overtime_requests', 'undertime_requests') then
    return query select p from public._approval_timeoff_row_step_people(p_step, p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed', 's7_check', 's7_approved') then
    return query select p from public._approval_ipas_step_people(p_step, p_record) p;
    return;
  end if;
  if p_step->>'who_kind' = 'list' then
    -- >>> TYPE BRANCH: eval_approval (#1514)
    if p_step->>'who_ref' = 'evaluation' then
      return query select p from public._approval_eval_step_people(p_record) p;
      return;
    end if;
    return query
      select l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref' and not coalesce(e.is_deleted, false);
    return;
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    if p_step->>'who_ref' = 'activity' then
      return query select p from public._approval_activity_step_people(p_record) p;
      return;
    end if;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    if p_step->>'who_ref' = 'task' then
      return query select p from public._approval_task_step_people(p_step->>'key', p_record) p;
      return;
    end if;
    select g.employee_id, g.head_id into v_applicant, v_head
      from public._approval_leave_group(p_step->>'who_ref', p_record) g;
    if v_applicant is null then
      return;
    end if;
    -- The routed head, then (on their behalf, as today) the people who run Time off. HR's step: those people.
    return query
      select distinct x from (
        select v_head as x where p_step->>'who_kind' = 'head'
        union all select s from public._approval_time_off_staff() s
      ) q
      where x is not null and x <> v_applicant
        and exists (select 1 from public.employees e where e.id = x and not coalesce(e.is_deleted, false));
    return;
  end if;
  raise exception '_approval_step_people: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;
revoke all on function public._approval_step_people(jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_applicant uuid;
  v_head uuid;
begin
  if p_actor is null then
    return false;
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'bid_deciders' then
    return public._approval_bid_person_on_step(p_actor);
  end if;
  -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('transmittal_warehouse', 'transmittal_technical', 'transmittal_check_by') then
    return public._approval_transmittal_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
  if p_step->>'who_ref' = 'group_task' then
    return public._approval_group_task_person_on_step(p_step->>'key', p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  if p_step->>'who_ref' in ('overtime_requests', 'undertime_requests') then
    return public._approval_timeoff_row_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed', 's7_check', 's7_approved') then
    return public._approval_ipas_person_on_step(p_step, p_record, p_actor);
  end if;
  if p_step->>'who_kind' = 'list' then
    -- >>> TYPE BRANCH: eval_approval (#1514)
    if p_step->>'who_ref' = 'evaluation' then
      return public._approval_eval_person_on_step(p_record, p_actor);
    end if;
    return exists (
      select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref'
        and l.employee_id = p_actor
        and not coalesce(e.is_deleted, false)
    );
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    if p_step->>'who_ref' = 'activity' then
      return public._approval_activity_person_on_step(p_record, p_actor);
    end if;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    if p_step->>'who_ref' = 'task' then
      return public._approval_task_person_on_step(p_step->>'key', p_record, p_actor);
    end if;
    -- The same people as _approval_step_people, asked about one person (this runs once per waiting row).
    select g.employee_id, g.head_id into v_applicant, v_head
      from public._approval_leave_group(p_step->>'who_ref', p_record) g;
    if v_applicant is null or p_actor = v_applicant then
      return false;
    end if;
    return exists (
      select 1 from public.employees e
       where e.id = p_actor and not coalesce(e.is_deleted, false)
         and ((p_step->>'who_kind' = 'head' and v_head = p_actor)
              or coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)));
  end if;
  raise exception '_approval_person_on_step: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;
revoke all on function public._approval_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;

create or replace function public._approval_describe(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_describe(text, uuid) from public, anon, authenticated;

create or replace function public._approval_apply(
  p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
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
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_apply(text, uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_card(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_card(text, uuid) from public, anon, authenticated;

create or replace function public._approval_can_read(p_type text, p_record uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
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
    else
      return false;
  end case;
end;
$$;
revoke all on function public._approval_can_read(text, uuid) from public, anon, authenticated;

create or replace function public._approval_records(p_type text)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
begin
  case p_type
    when 'request_approval' then
      return query select r.id from public.purchase_requests r where r.deleted_at is null and r.approval_state is not null;
    when 'sil_leave' then
      return query select distinct l.leave_group_id from public.sil_leaves l;
    when 'lwop_leave' then
      return query select distinct l.leave_group_id from public.lwop_leaves l;
    when 'offset_leave' then
      return query select distinct l.leave_group_id from public.offset_leaves l;
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return query select r from public._approval_eval_records() r;
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return query select r from public._approval_activity_records() r;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return query select r from public._approval_task_records() r;
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return query select r from public._approval_group_task_records() r;
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return query select r from public._approval_timeoff_row_records(p_type) r;
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return query select r from public._approval_ipas_records() r;
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return query select r from public._approval_transmittal_records() r;
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return query select r from public._approval_bid_records() r;
    else
      raise exception '_approval_records: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_records(text) from public, anon, authenticated;

create or replace function public._approval_old_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
declare
  v_table text;
begin
  case p_type
    when 'request_approval' then
      return query
        select l.employee_id, r.id
          from public.purchase_requests r
          left join public.sales_opportunities o on o.id = r.opportunity_id
          cross join public.ipas_signer_lists l
          join public.employees e on e.id = l.employee_id
         where l.list_key = 'request_approvers'
           and not coalesce(e.is_deleted, false)
           and r.approval_state = 'waiting'
           and r.deleted_at is null
           and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost');
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      v_table := public._approval_leave_table(p_type);
      return query execute format($q$
        select p.person, w.grp
          from (select distinct on (l.leave_group_id) l.leave_group_id as grp, l.employee_id as applicant,
                       case when l.head_id is not null and l.head_status = 'PENDING' then l.head_id end as head
                  from public.%I l where l.status = 'PENDING' order by l.leave_group_id, l.id) w
          cross join lateral (
            select s as person from public._approval_time_off_staff() s
            union select w.head where w.head is not null
          ) p
         where p.person <> w.applicant
           and exists (select 1 from public.employees e where e.id = p.person and not coalesce(e.is_deleted, false))
      $q$, v_table);
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return query select * from public._approval_eval_old_waiting();
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return query select * from public._approval_activity_old_waiting();
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return query select * from public._approval_task_old_waiting();
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return query select * from public._approval_group_task_old_waiting();
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return query select * from public._approval_timeoff_row_old_waiting(p_type);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return query select * from public._approval_ipas_old_waiting(p_type);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return query select * from public._approval_transmittal_old_waiting();
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return query select * from public._approval_bid_old_waiting();
    else
      raise exception '_approval_old_waiting: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_old_waiting(text) from public, anon, authenticated;

create or replace function public._approval_answer_as(
  p_actor uuid, p_type text, p_record uuid, p_step text, p_answer text,
  p_reason text default null, p_detail jsonb default '{}'::jsonb, p_seen_state text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  if v_type.mode <> 'live' then
    raise exception 'approval_answer: % is not live', v_type.label using errcode = '55000';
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

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing') then
    perform public._approval_ipas_lock(p_record);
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
$$;
revoke all on function public._approval_answer_as(uuid, text, uuid, text, text, text, jsonb, text) from public, anon, authenticated;

create or replace function public.approval_take_back(p_type text, p_record uuid, p_step text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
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
  if v_type.mode <> 'live' then
    raise exception 'approval_take_back: % is not live', v_type.label using errcode = '55000';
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
  if v_answerer is distinct from v_actor and not coalesce(public.is_super_admin(), false)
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
$$;
revoke all on function public.approval_take_back(text, uuid, text, text) from public, anon;

-- ---------------------------------------------------------------------------
-- The old functions hand a decision and an unlock to the engine once the type is Live (an old copy of the app reaches it
-- here). They return what they return today. Anything the engine would word differently (a sheet that is not ready, a
-- blank reason, someone not on the list, nothing to unlock) is left to the core, which refuses in today's words.
-- ---------------------------------------------------------------------------
create or replace function public.costing_decide_bid(p_matrix_id uuid, p_verdict text, p_reason text, p_go_without_approval boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_opp uuid := public.costing_matrix_opp(p_matrix_id);
begin
  if v_actor is not null and v_opp is not null
     and p_verdict in ('go', 'no_go', 'revise')
     and nullif(btrim(coalesce(p_reason, '')), '') is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode('bid_decision') = 'live'
     and public._approval_bid_person_on_step(v_actor)
     and public._approval_describe('bid_decision', v_opp) is not null then
    perform public._approval_answer_as(
      v_actor, 'bid_decision', v_opp, 'decide',
      case p_verdict when 'go' then 'approved' when 'no_go' then 'declined' else 'returned' end,
      btrim(p_reason),
      jsonb_build_object('go_without_approval', coalesce(p_go_without_approval, false)));
    return nullif(current_setting('approval.bid_result', true), '')::uuid;
  end if;
  return public._costing_decide_bid_core(v_actor, p_matrix_id, p_verdict, p_reason, p_go_without_approval);
end;
$$;
revoke all on function public.costing_decide_bid(uuid, text, text, boolean) from public, anon;
grant execute on function public.costing_decide_bid(uuid, text, text, boolean) to authenticated;

create or replace function public.costing_unlock_bid(p_matrix_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_opp uuid := public.costing_matrix_opp(p_matrix_id);
begin
  if v_actor is not null and v_opp is not null
     and nullif(btrim(coalesce(p_reason, '')), '') is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode('bid_decision') = 'live'
     and (coalesce(public.is_super_admin(), false) or public.costing_on_list('final_acquire'))
     and exists (select 1 from public.costing_bid_decisions d where d.matrix_id = p_matrix_id and d.cleared_at is null and d.verdict = 'go')
     and public._approval_describe('bid_decision', v_opp) is not null then
    perform public.approval_take_back('bid_decision', v_opp, 'decide', btrim(p_reason));
    return nullif(current_setting('approval.bid_result', true), '')::uuid;
  end if;
  return public._costing_unlock_bid_core(v_actor, p_matrix_id, p_reason);
end;
$$;
revoke all on function public.costing_unlock_bid(uuid, text) from public, anon;
grant execute on function public.costing_unlock_bid(uuid, text) to authenticated;
