-- ============================================================================
-- #1523, #1514, #1516 (spec #1508, ADR 0057): review fixes to the Time off, S0 Evaluation and Bid Decision types.
--   Leave   (a) a leave answer from a stale page is refused (the pages send what they saw waiting; the engine refuses a
--               changed Approval) instead of undoing the newer decision and deciding again: see the app services;
--           (b) HR cannot answer over a department head who has not answered at all (approve, or any answer for LWOP,
--               as the decision functions refuse it today); a head's no is overridden with a reason, as before;
--           (c) the answer and the take-back lock the leave rows before the Approval, the order the old decision
--               functions (and Observe after them) take.
--   Locks   S0 Evaluation: the answer and the take-back lock the Costing Matrix before the Approval, and so does Observe
--           (here and for the Bid Decision), so a Technical verdict or price change and an answer cannot wait on each other.
--   Reads   approval_take_back reads the signed-in employee once, however many answers a bulk undo takes back.
-- Shared functions are the latest definitions (20270102117000) plus the branches above.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

create or replace function public._approval_leave_lock(p_type text, p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  execute format('select 1 from public.%I where leave_group_id = $1 order by id for update', public._approval_leave_table(p_type)) using p_record;
end;
$$;
revoke all on function public._approval_leave_lock(text, uuid) from public, anon, authenticated;

create or replace function public._approval_eval_lock(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  perform 1 from public.costing_matrices where id = public.costing_subject_matrix(p_record) for update;
end;
$$;
revoke all on function public._approval_eval_lock(uuid) from public, anon, authenticated;

-- HR's answer over a department head who has not answered at all. Today's decision functions refuse it unless HR set the
-- override first; here the override is a head's no, answered with a reason in the same step. A request filed with no
-- routed head reads as the head approved.
create or replace function public._approval_leave_head_gate(p_type text, p_record uuid, p_answer text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_table text := public._approval_leave_table(p_type);
  g record;
begin
  select * into g from public._approval_leave_group(v_table, p_record);
  if g.employee_id is not null and g.head_status = 'PENDING' and not coalesce(g.hr_override, false)
     and (p_answer = 'approved' or v_table = 'lwop_leaves') then
    raise exception 'The department head has not answered yet. Answer for the head, or wait for them.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public._approval_leave_head_gate(text, uuid, text) from public, anon, authenticated;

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

  -- >>> TYPE BRANCH: sil_leave, lwop_leave, offset_leave (#1523). HR cannot answer over a department head who has not answered.
  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') and p_step = 'hr' then
    perform public._approval_leave_head_gate(p_type, p_record, p_answer);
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

create or replace function public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  if v_answerer is distinct from v_actor and not coalesce((select e.is_super_admin from public.employees e where e.id = v_actor), false)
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
revoke all on function public._approval_take_back_as(uuid, text, uuid, text, text) from public, anon, authenticated;

create or replace function public.approval_take_back(p_type text, p_record uuid, p_step text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._approval_take_back_as(public.get_employee_id(), p_type, p_record, p_step, p_reason);
end;
$$;
revoke all on function public.approval_take_back(text, uuid, text, text) from public, anon;

create or replace function public.approval_take_back_many(p_type text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if v_actor is null then
    raise exception 'approval_take_back_many: not signed in' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'approval_take_back_many: items must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'approval_take_back_many: at most 500 at a time' using errcode = '22023';
  end if;
  for v_item in select x from jsonb_array_elements(p_items) x loop
    begin
      perform public._approval_take_back_as(v_actor, p_type, (v_item->>'record')::uuid, v_item->>'step', v_item->>'reason');
      v_out := v_out || jsonb_build_array(jsonb_build_object('record', v_item->>'record', 'ok', true));
    exception when others then
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'record', v_item->>'record', 'ok', false, 'error', sqlerrm, 'code', sqlstate));
    end;
  end loop;
  return v_out;
end;
$$;
revoke all on function public.approval_take_back_many(text, jsonb) from public, anon;
grant execute on function public.approval_take_back_many(text, jsonb) to authenticated;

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
    -- The Costing Matrix first, then the Approval: the order the answer takes, so a price change and an answer cannot wait on each other.
    perform 1 from public.costing_matrices m where m.id = p_matrix for update;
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

create or replace function public._approval_eval_sync(p_matrix uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_mode text := public._approval_mode('eval_approval');
  v_record uuid;
  v_desc jsonb;
  v_state text;
  v_a public.approvals;
  v_steps jsonb;
  v_id uuid;
  v_why text;
begin
  if v_mode = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return;
  end if;
  begin
    v_record := public.costing_matrix_opp(p_matrix);
    if v_record is null then
      return;
    end if;
    v_desc := public._approval_eval_describe(v_record);
    v_state := v_desc->>'state';
    -- The Costing Matrix first, then the Approval: the order the answer takes, so a verdict change and an answer cannot wait on each other.
    perform 1 from public.costing_matrices m where m.id = p_matrix for update;
    select * into v_a from public.approvals a
     where a.type_key = 'eval_approval' and a.record_id = v_record
     order by a.round desc limit 1 for update;

    if v_a.id is null then
      if v_desc is not null then
        perform public._approval_ensure('eval_approval', v_record, v_mode = 'live');
      end if;
      return;
    end if;

    select s.cleared_reason into v_why from public.costing_signoffs s
     where s.matrix_id = p_matrix and s.role = 'evaluation_approved' and s.cleared_at is not null
     order by s.cleared_at desc, s.id limit 1;

    if v_desc is null then
      -- No verdict any more: nothing to approve.
      update public.approval_answers set cleared_at = now(), cleared_reason = coalesce(v_why, 'The verdict was removed')
       where approval_id = v_a.id and cleared_at is null;
      if v_a.state <> 'cancelled' then
        update public.approvals set state = 'cancelled', closed_at = now() where id = v_a.id;
      end if;
    elsif v_state = 'waiting' then
      if v_a.state = 'approved' then
        -- Cleared by a change: the answer stays as history with its reason, and it waits again.
        update public.approval_answers set cleared_at = now(), cleared_reason = coalesce(v_why, 'The approval was cleared')
         where approval_id = v_a.id and cleared_at is null;
        update public.approvals set state = 'waiting', current_step = 1, closed_at = null where id = v_a.id;
        if v_mode = 'live' then
          perform public._approval_notify_needed(v_a.id);
        end if;
      elsif v_a.state = 'cancelled' then
        select coalesce(jsonb_agg(jsonb_build_object(
                 'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
                 'answers', to_jsonb(s.answers), 'people_needed', s.people_needed) order by s.position), '[]'::jsonb)
          into v_steps from public.approval_steps s where s.type_key = 'eval_approval' and s.enabled;
        insert into public.approvals (type_key, record_id, round, state, steps, opened_by, opened_at)
        values ('eval_approval', v_record, v_a.round + 1, 'waiting', v_steps, nullif(v_desc->>'opener', '')::uuid, now())
        returning id into v_id;
        if v_mode = 'live' then
          perform public._approval_notify_needed(v_id);
        end if;
      end if;
    elsif v_state = 'approved' then
      if v_a.state in ('waiting', 'cancelled') then
        if v_a.state = 'cancelled' then
          select coalesce(jsonb_agg(jsonb_build_object(
                   'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
                   'answers', to_jsonb(s.answers), 'people_needed', s.people_needed) order by s.position), '[]'::jsonb)
            into v_steps from public.approval_steps s where s.type_key = 'eval_approval' and s.enabled;
          insert into public.approvals (type_key, record_id, round, state, steps, opened_by, opened_at)
          values ('eval_approval', v_record, v_a.round + 1, 'waiting', v_steps, nullif(v_desc->>'opener', '')::uuid, now())
          returning id into v_id;
        else
          v_id := v_a.id;
        end if;
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (v_id, 'approve', nullif(v_desc->>'by', '')::uuid, 'approved', null,
                jsonb_build_object('via', 'old path'), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
        update public.approvals set state = 'approved', closed_at = now() where id = v_id;
      end if;
    end if;
  exception when others then
    perform public._approval_log_error('eval_approval', v_record, 'observe', sqlerrm, sqlstate);
  end;
end;
$$;
revoke all on function public._approval_eval_sync(uuid) from public, anon, authenticated;
