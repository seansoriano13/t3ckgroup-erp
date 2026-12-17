-- ============================================================================
-- #1529 (spec #1508, ADR 0057): the engine is the only way to answer an Approval.
--
-- Every type has been Live on prod since 2026-12-10. This removes what the engine replaced:
--   1. A guard. Observe used to copy an answer made the old way (a direct write to the module's fields) into the
--      engine. It now refuses it: a signed-in person answers only through approval_answer and approval_take_back
--      (or a record page's call that passes the answer to them). The engine marks its own writes (approval.engine),
--      so they pass. Module rules that clear an answer, open a new round or cancel still follow, as before.
--      "Approved by rule" writes (HR recording an LWOP as approved) mark themselves with approval.by_rule.
--      Writes with no signed-in person (operators, cron) are not refused.
--   2. Off and Silent go: the switch (approval_set_mode, approval_go_live, approval_go_silent), the fill-in
--      (approval_backfill), the agreement check and its daily job, and approval_types.mode.
--   3. Every function that read the mode is rewritten as if Live, which it has been. The record pages' calls
--      (ipas_sign, costing_decide_bid, transmittal_complete_stage, ...) always pass an answer to the engine.
--   4. The old answer functions and old queues go (Activity decide, Purchase Request answer and queue, Group Task
--      rating, the Bid Decisions list). The
--      time-off decide and undo functions stay as the engine's Apply for those types, but nobody may call them.
--   5. Repeating Activities (#1592, #1602) came in while this waited. Observe for an Activity keeps their rule that
--      only the series' anchor stands for it, and _activity_sync_approval is rewritten as if Live: the new anchor's
--      Approval opens and HR is told.
--
-- Nothing in the module tables is deleted. approval_known_differences is dropped: empty on prod and staging.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The guard
-- ---------------------------------------------------------------------------
create or replace function public._approval_refuse_old_path(p_type text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = Observe).
begin
  if auth.uid() is not null and coalesce(current_setting('approval.by_rule', true), '') <> 'on' then
    raise exception 'This has to be answered through its Approval. Reload the page and answer it again.'
      using errcode = 'AP403', detail = 'approval type ' || coalesce(p_type, 'unknown');
  end if;
end;
$$;
revoke all on function public._approval_refuse_old_path(text) from public, anon, authenticated;

-- A record that first reaches the engine already answered by a person (its Approval made from the module's fields)
-- is refused the same way: a person cannot skip the engine by writing the answer in the same change that opens it.
-- Answers by rule (no person, or detail.by_rule) still fill in.
create or replace function public._approval_ensure(p_type text, p_record uuid, p_notify boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_id uuid;
  v_desc jsonb;
  v_steps jsonb;
  v_state text;
  v_cur integer;
  v_skip text[];
begin
  select a.id into v_id from public.approvals a
   where a.type_key = p_type and a.record_id = p_record
   order by a.round desc limit 1;
  if v_id is not null then
    return v_id;
  end if;

  v_desc := public._approval_describe(p_type, p_record);
  if v_desc is null then
    return null;
  end if;

  v_skip := coalesce(array(select jsonb_array_elements_text(v_desc->'skip')), '{}'::text[]);
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
           'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
           'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
    into v_steps
    from (select t.*, row_number() over (order by t.position) as rn
            from public.approval_steps t
           where t.type_key = p_type and t.enabled and not (t.key = any (v_skip))) s;

  v_state := v_desc->>'state';

  -- #1529: an answer by a person here was not given through the engine.
  if coalesce(current_setting('approval.engine', true), '') <> 'on'
     and ((jsonb_typeof(v_desc->'answers') = 'array'
           and exists (select 1 from jsonb_array_elements(v_desc->'answers') a
                        where nullif(a->>'by', '') is not null
                          and not coalesce((a->'detail'->>'by_rule')::boolean, false)
                          and exists (select 1 from jsonb_array_elements(v_steps) s where s->>'key' = a->>'step')))
       or (jsonb_typeof(v_desc->'answers') is distinct from 'array'
           and v_state not in ('waiting', 'cancelled')
           and nullif(v_desc->>'by', '') is not null)) then
    perform public._approval_refuse_old_path(p_type);
  end if;

  select (s->>'position')::integer into v_cur from jsonb_array_elements(v_steps) s where s->>'key' = v_desc->>'current';
  v_cur := coalesce(v_cur, 1);

  insert into public.approvals (type_key, record_id, state, steps, current_step, opened_by, opened_at, closed_at)
  values (p_type, p_record, v_state, v_steps, v_cur, nullif(v_desc->>'opener', '')::uuid, now(),
          case when v_state = 'waiting' then null else coalesce(nullif(v_desc->>'at', '')::timestamptz, now()) end)
  returning id into v_id;

  if jsonb_typeof(v_desc->'answers') = 'array' then
    -- The module says each step's answer.
    insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
    select v_id, a->>'step', nullif(a->>'by', '')::uuid, a->>'answer', nullif(a->>'reason', ''),
           coalesce(a->'detail', '{}'::jsonb) || jsonb_build_object('filled_in', true),
           coalesce(nullif(a->>'at', '')::timestamptz, now())
      from jsonb_array_elements(v_desc->'answers') a
     where exists (select 1 from jsonb_array_elements(v_steps) s where s->>'key' = a->>'step');
  elsif v_state not in ('waiting', 'cancelled') then
    -- Already answered through the module's fields (by rule, or by an operator): keep that as the answer.
    insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
    values (v_id, v_steps->0->>'key', nullif(v_desc->>'by', '')::uuid, v_state, nullif(v_desc->>'reason', ''),
            jsonb_build_object('filled_in', true), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
  end if;
  if v_state = 'waiting' and p_notify then
    perform public._approval_notify_needed(v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public._approval_ensure(text, uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Off and Silent go
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from cron.job where jobname = 'approval-agreement-check') then
    perform cron.unschedule('approval-agreement-check');
  end if;
end $$;

drop function if exists public.approval_go_live();
drop function if exists public.approval_go_silent();
drop function if exists public.approval_set_mode(text, text);
drop function if exists public.approval_backfill(text);
drop function if exists public.approval_modes();
drop function if exists public.approval_mode(text);
drop function if exists public.approval_agreement_log();
drop function if exists public.approval_agreement_check(text);
drop function if exists public._approval_engine_waiting(text);
drop function if exists public._approval_old_waiting(text);
drop function if exists public._approval_activity_old_waiting();
drop function if exists public._approval_bid_old_waiting();
drop function if exists public._approval_eval_old_waiting();
drop function if exists public._approval_group_task_old_waiting();
drop function if exists public._approval_task_old_waiting();
drop function if exists public._approval_ipas_old_waiting(text);
drop function if exists public._approval_ipas_filing_old_waiting();
drop function if exists public._approval_timeoff_row_old_waiting(text);
drop function if exists public._approval_transmittal_old_waiting();
drop table if exists public.approval_known_differences;

-- ---------------------------------------------------------------------------
-- 3. Functions that read the mode, as Live. Each is its latest definition without the mode; Observe now refuses
--    an answer made the old way (the AP403 is re-raised past the error log, so the write is undone).
-- ---------------------------------------------------------------------------

-- ---- _approval_answer_as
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
$function$
;

-- ---- _approval_take_back_as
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
$function$
;

-- ---- _approval_bid_observe
CREATE OR REPLACE FUNCTION public._approval_bid_observe()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
declare
  v_row jsonb;
  v_matrix uuid;
begin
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
$function$
;

-- ---- _approval_bid_sync
CREATE OR REPLACE FUNCTION public._approval_bid_sync(p_matrix uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_record uuid;
  v_desc jsonb;
  v_state text;
  v_a public.approvals;
  v_ans public.approval_answers;
  v_steps jsonb;
  v_why text;
  v_new boolean := false;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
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
        perform public._approval_ensure('bid_decision', v_record, true);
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
      if v_new then
        perform public._approval_notify_needed(v_a.id);
      end if;
    else
      if v_ans.id is not null and v_ans.answer is distinct from v_state then
        update public.approval_answers set cleared_at = now(), cleared_reason = 'Decided again' where id = v_ans.id;
        v_ans := null;
      end if;
      if v_ans.id is null then
        perform public._approval_refuse_old_path('bid_decision');
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (v_a.id, 'decide', nullif(v_desc->>'by', '')::uuid, v_state, nullif(v_desc->>'reason', ''),
                jsonb_build_object('via', 'old path'), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
      end if;
      if v_a.state is distinct from v_state then
        update public.approvals set state = v_state, closed_at = coalesce(nullif(v_desc->>'at', '')::timestamptz, now()) where id = v_a.id;
      end if;
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('bid_decision', v_record, 'observe', sqlerrm, sqlstate);
  end;
end;
$function$
;

-- ---- _approval_eval_signoff_observe
CREATE OR REPLACE FUNCTION public._approval_eval_signoff_observe()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
begin
  if new.role = 'evaluation_approved' then
    perform public._approval_eval_sync(new.matrix_id);
  end if;
  return null;
end;
$function$
;

-- ---- _approval_eval_sync
CREATE OR REPLACE FUNCTION public._approval_eval_sync(p_matrix uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the triggers).
declare
  v_record uuid;
  v_desc jsonb;
  v_state text;
  v_a public.approvals;
  v_steps jsonb;
  v_id uuid;
  v_why text;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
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
        perform public._approval_ensure('eval_approval', v_record, true);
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
        perform public._approval_notify_needed(v_a.id);
      elsif v_a.state = 'cancelled' then
        select coalesce(jsonb_agg(jsonb_build_object(
                 'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
                 'answers', to_jsonb(s.answers), 'people_needed', s.people_needed) order by s.position), '[]'::jsonb)
          into v_steps from public.approval_steps s where s.type_key = 'eval_approval' and s.enabled;
        insert into public.approvals (type_key, record_id, round, state, steps, opened_by, opened_at)
        values ('eval_approval', v_record, v_a.round + 1, 'waiting', v_steps, nullif(v_desc->>'opener', '')::uuid, now())
        returning id into v_id;
        perform public._approval_notify_needed(v_id);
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
        perform public._approval_refuse_old_path('eval_approval');
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (v_id, 'approve', nullif(v_desc->>'by', '')::uuid, 'approved', null,
                jsonb_build_object('via', 'old path'), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
        update public.approvals set state = 'approved', closed_at = now() where id = v_id;
      end if;
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('eval_approval', v_record, 'observe', sqlerrm, sqlstate);
  end;
end;
$function$
;

-- ---- _approval_eval_verdict_observe
CREATE OR REPLACE FUNCTION public._approval_eval_verdict_observe()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
begin
  perform public._approval_eval_sync(new.id);
  return null;
end;
$function$
;

-- ---- _approval_ipas_apply
CREATE OR REPLACE FUNCTION public._approval_ipas_apply(p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_section integer := public._approval_ipas_section(p_type);
  v_decline boolean := coalesce((p_detail->>'decline_signature')::boolean, false);
  v_res jsonb;
begin
  -- Lock the IPAS first, as today's functions do (the answer already holds it).
  perform public._approval_ipas_lock(p_record);
  if p_type = 'ipas_filing' and p_step = 'check' and p_answer = 'approved' then
    v_res := public._ipas_sign_check_core(p_actor, p_record, v_decline);
  elsif p_answer = 'approved' then
    v_res := public._ipas_sign_core(p_actor, p_record, v_section, 'approved', v_decline);
  elsif p_answer = 'returned' and v_section <> 8 then
    v_res := public._ipas_send_back_core(p_actor, p_record, v_section, p_reason);
  elsif p_answer = 'taken_back' and v_section not in (7, 8) then
    v_res := public._ipas_undo_approval_core(p_actor, p_record, v_section, p_reason);
  else
    raise exception 'This IPAS step cannot be answered with %.', p_answer using errcode = '22023';
  end if;
  -- The last of sections 1, 2, 3 and Logistics approved opens Filing: the engine tells its Check list.
  if p_answer = 'approved' and v_section in (1, 3, 6, 8) then
    perform public._approval_ipas_filing_opened(p_record);
    if v_res->>'stage' = 'received_ready' then
      v_res := v_res || jsonb_build_object('notify_ids', '[]'::jsonb);
    end if;
  end if;
  perform set_config('approval.ipas_result', v_res::text, true);
end;
$function$
;

-- ---- _approval_ipas_ask
CREATE OR REPLACE FUNCTION public._approval_ipas_ask()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text;
begin
  foreach v_type in array array['ipas_delivery', 'ipas_filing'] loop
    begin
      perform public._approval_ensure(v_type, new.id, false);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, new.id, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$function$
;

-- ---- _approval_ipas_observe
CREATE OR REPLACE FUNCTION public._approval_ipas_observe(p_type text, p_ipas uuid, p_submit boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the Observe triggers).
declare
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  select * into v_a from public.approvals a
   where a.type_key = p_type and a.record_id = p_ipas
   order by a.round desc limit 1 for update;
  if v_a.id is null then
    -- Submitting opens the Approval and tells the section's approvers.
    perform public._approval_ensure(p_type, p_ipas, p_submit);
    return;
  end if;
  v_desc := public._approval_ipas_describe(p_type, p_ipas);
  if v_desc is null then
    return;
  end if;
  if v_desc->>'state' = 'waiting' and v_a.state in ('returned', 'declined', 'cancelled') then
    -- Submitted again after a return: a new round. Earlier rounds stay as history.
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
             'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
             'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
      into v_steps
      from (select t.*, row_number() over (order by t.position) as rn
              from public.approval_steps t where t.type_key = p_type and t.enabled) s;
    insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
    values (p_type, p_ipas, v_a.round + 1, 'waiting', v_steps, 1, nullif(v_desc->>'opener', '')::uuid, now())
    returning id into v_id;
    if p_submit then
      perform public._approval_notify_needed(v_id);
    end if;
  else
    perform public._approval_reconcile(v_a.id, p_type, p_ipas);
  end if;
end;
$function$
;

-- ---- _approval_ipas_observe_signoff
CREATE OR REPLACE FUNCTION public._approval_ipas_observe_signoff()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := public._approval_ipas_type(new.section::integer);
  v_by_rule text := coalesce(current_setting('approval.by_rule', true), '');
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  if v_type is not null then
    begin
      -- A sign-off cleared by a change (Odoo, Landed Cost, costs) is the module's rule, not a person's answer: the
      -- section reads as returned, and the engine takes that. Only a Return ("Returned: ...") is a person's, and it
      -- goes through the engine.
      if tg_op = 'UPDATE' and old.cleared_at is null and new.cleared_at is not null
         and coalesce(new.cleared_reason, '') not like 'Returned: %' then
        perform set_config('approval.by_rule', 'on', true);
      end if;
      perform public._approval_ipas_observe(v_type, new.ipas_id, tg_op = 'INSERT' and new.role = 'prepared');
      perform set_config('approval.by_rule', v_by_rule, true);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, new.ipas_id, 'observe', sqlerrm, sqlstate);
    end;
  end if;
  -- The last of sections 1, 2, 3 and Logistics approved: Filing opens, and its Check list is told.
  if tg_op = 'INSERT' and new.role = 'approved' and new.section in (1, 3, 6, 8) then
    begin
      perform public._approval_ipas_filing_opened(new.ipas_id);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error('ipas_filing', new.ipas_id, 'observe', sqlerrm, sqlstate);
    end;
  end if;
  return null;
end;
$function$
;

-- ---- _approval_ipas_observe_state
CREATE OR REPLACE FUNCTION public._approval_ipas_observe_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  foreach v_type in array array['ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing'] loop
    -- Filing's own sign-off already told Observe when the IPAS was filed; only a cancel or a reopen is news to it.
    if v_type = 'ipas_filing' and new.state = 'filed' then
      continue;
    end if;
    begin
      perform public._approval_ipas_observe(v_type, new.id, false);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, new.id, 'observe', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$function$
;

-- ---- _approval_leave_ask
CREATE OR REPLACE FUNCTION public._approval_leave_ask()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := tg_argv[0];
  v_group uuid;
begin
  for v_group in select distinct n.leave_group_id from newrows n loop
    begin
      perform public._approval_ensure(v_type, v_group, true);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, v_group, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$function$
;

-- ---- _approval_observe_activity
CREATE OR REPLACE FUNCTION public._approval_observe_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  -- #1592: only the anchor stands for its series.
  if new.series_id is not null and not new.series_anchor then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      -- Filed: the Approval opens (approved at once when it was approved by rule), and HR is told.
      perform public._approval_ensure('activity', new.id, true);
      return null;
    end if;

    select * into v_a from public.approvals a
     where a.type_key = 'activity' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- Not an Approval yet: filling it in from Describe holds this.
      perform public._approval_ensure('activity', new.id);
      return null;
    end if;
    v_desc := public._approval_activity_describe(new.id);
    if v_desc is null then
      return null;
    end if;
    if v_desc->>'state' = 'waiting' and v_a.state <> 'waiting' then
      -- Sent again after a Return, or an approved Activity edited back to HR: a new round. Earlier rounds stay as history.
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
               'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
        into v_steps
        from (select t.*, row_number() over (order by t.position) as rn
                from public.approval_steps t where t.type_key = 'activity' and t.enabled) s;
      insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
      values ('activity', new.id, v_a.round + 1, 'waiting', v_steps, 1, new.applicant_id, now())
      returning id into v_id;
      perform public._approval_notify_needed(v_id);
    else
      perform public._approval_reconcile(v_a.id, 'activity', new.id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('activity', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _activity_sync_approval (#1602's body, as if Live: the new anchor's Approval opens and HR is told)
CREATE OR REPLACE FUNCTION public._activity_sync_approval(p_record uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the series functions).
declare
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
  v_by_rule text := coalesce(current_setting('approval.by_rule', true), '');
begin
  -- Moving the anchor is the series' own rule: the new anchor carries the answers HR already gave through the engine.
  perform set_config('approval.by_rule', 'on', true);
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'activity' and a.record_id = p_record
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- HR is told (the one new item). Only the series' ONE anchor comes here, and an anchor that already waits
      -- is never moved again, so several dates going back never ring twice.
      perform public._approval_ensure('activity', p_record, true);
      perform set_config('approval.by_rule', v_by_rule, true);
      return;
    end if;
    v_desc := public._approval_activity_describe(p_record);
    if v_desc is null then
      perform set_config('approval.by_rule', v_by_rule, true);
      return;
    end if;
    if v_desc->>'state' = 'waiting' and v_a.state <> 'waiting' then
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
               'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
        into v_steps
        from (select t.*, row_number() over (order by t.position) as rn
                from public.approval_steps t where t.type_key = 'activity' and t.enabled) s;
      insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
      select 'activity', m.id, v_a.round + 1, 'waiting', v_steps, 1, m.applicant_id, now()
        from public.meeting_requests m where m.id = p_record
      returning id into v_id;
      perform public._approval_notify_needed(v_id);
    else
      perform public._approval_reconcile(v_a.id, 'activity', p_record);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('activity', p_record, 'repoint', sqlerrm, sqlstate);
  end;
  perform set_config('approval.by_rule', v_by_rule, true);
end;
$function$
;

-- ---- _approval_observe_group_task
CREATE OR REPLACE FUNCTION public._approval_observe_group_task()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      if new.status in ('AWAITING_EVALUATION', 'HR_PENDING', 'HR_VERIFIED') then
        perform public._approval_ensure('group_task', new.id, true);
      end if;
      return null;
    end if;

    select * into v_a from public.approvals a
     where a.type_key = 'group_task' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- The first time it waits: opened here, and the Evaluator told when it has just gone to them.
      perform public._approval_ensure('group_task', new.id, old.status is distinct from new.status);
      return null;
    end if;
    v_desc := public._approval_group_task_describe(new.id);
    if v_desc is null then
      return null;
    end if;
    if v_desc->>'state' = 'waiting' and v_a.state <> 'waiting' then
      -- Back at the Evaluator or HR after a Return, a verification or a hold: a new round. Earlier rounds stay as history.
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
               'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
        into v_steps
        from (select t.*, row_number() over (order by t.position) as rn
                from public.approval_steps t where t.type_key = 'group_task' and t.enabled) s;
      insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
      values ('group_task', new.id, v_a.round + 1, 'waiting', v_steps, 1, nullif(v_desc->>'opener', '')::uuid, now())
      returning id into v_id;
      -- The step it is at, and the Evaluator's answer when it is already with HR.
      perform public._approval_reconcile(v_id, 'group_task', new.id);
      perform public._approval_notify_needed(v_id);
    else
      perform public._approval_reconcile(v_a.id, 'group_task', new.id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('group_task', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_observe_group_task_log
CREATE OR REPLACE FUNCTION public._approval_observe_group_task_log()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'group_task' and a.record_id = new.committee_task_id
     order by a.round desc limit 1 for update;
    if v_a.id is not null then
      perform public._approval_reconcile(v_a.id, 'group_task', new.committee_task_id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('group_task', new.committee_task_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_observe_leave
CREATE OR REPLACE FUNCTION public._approval_observe_leave()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := tg_argv[0];
  v_id uuid;
  v_had boolean;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    v_had := exists (select 1 from public.approvals a where a.type_key = v_type and a.record_id = new.leave_group_id);
    v_id := public._approval_ensure(v_type, new.leave_group_id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this.
      return null;
    end if;
    perform public._approval_reconcile(v_id, v_type, new.leave_group_id);
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error(v_type, new.leave_group_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_observe_request
CREATE OR REPLACE FUNCTION public._approval_observe_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_answer text;
  v_had boolean;
begin
  if new.approval_state is null
     or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    v_had := exists (select 1 from public.approvals a where a.type_key = 'request_approval' and a.record_id = new.id);
    v_id := public._approval_ensure('request_approval', new.id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this answer.
      return null;
    end if;
    v_answer := new.approval_state;
    perform public._approval_refuse_old_path('request_approval');
    update public.approval_answers
       set cleared_at = now(), cleared_by = new.approval_by, cleared_reason = 'changed'
     where approval_id = v_id and step_key = 'approve' and cleared_at is null;
    if v_answer in ('approved', 'declined') then
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
      values (v_id, 'approve', new.approval_by, v_answer, new.approval_reason, jsonb_build_object('via', 'old path'), coalesce(new.approval_at, now()));
    end if;
    update public.approvals
       set state = v_answer, closed_at = case when v_answer = 'waiting' then null else now() end
     where id = v_id;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('request_approval', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_observe_task
CREATE OR REPLACE FUNCTION public._approval_observe_task()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      if new.status in ('INCOMPLETE', 'AWAITING APPROVAL', 'COMPLETED') then
        perform public._approval_ensure('task', new.id, true);
      end if;
      return null;
    end if;

    select * into v_a from public.approvals a
     where a.type_key = 'task' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      perform public._approval_ensure('task', new.id);
      return null;
    end if;
    v_desc := public._approval_task_describe(new.id);
    if v_desc is null then
      return null;
    end if;
    if v_desc->>'state' = 'waiting' and v_desc->>'current' = 'grade' and v_a.state <> 'waiting' then
      -- Sent again after a Return, or back from hold: a new round. Earlier rounds stay as history.
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
               'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
        into v_steps
        from (select t.*, row_number() over (order by t.position) as rn
                from public.approval_steps t where t.type_key = 'task' and t.enabled) s;
      insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
      values ('task', new.id, v_a.round + 1, 'waiting', v_steps, 1, new.logged_by, now())
      returning id into v_id;
      perform public._approval_notify_needed(v_id);
    else
      perform public._approval_reconcile(v_a.id, 'task', new.id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('task', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_read
CREATE OR REPLACE FUNCTION public._approval_read(p_approval uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
  select jsonb_build_object(
    'approval_id', a.id,
    'type', a.type_key,
    'round', a.round,
    'state', a.state,
    'current_step', a.current_step,
    'steps', a.steps,
    'opened_at', a.opened_at,
    'closed_at', a.closed_at,
    'progress', jsonb_build_object(
      'have', case when a.state = 'waiting' then public._approval_step_yeses(a.id, a.steps -> (a.current_step - 1) ->> 'key') else 0 end,
      'needed', coalesce((a.steps -> (a.current_step - 1) ->> 'people_needed')::integer, 1)),
    'can_answer', (
      select coalesce(public._approval_person_on_step(a.steps -> (a.current_step - 1), a.record_id, p_actor), false)
        and (a.state = 'waiting' or (select t.can_change from public.approval_types t where t.key = a.type_key))
        and not (a.state = 'waiting' and coalesce((a.steps -> (a.current_step - 1) ->> 'people_needed')::integer, 1) > 1
                 and exists (select 1 from public.approval_answers n
                              where n.approval_id = a.id and n.step_key = a.steps -> (a.current_step - 1) ->> 'key'
                                and n.answered_by = p_actor and n.answer = 'approved' and n.cleared_at is null))
    ),
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'step', n.step_key, 'answer', n.answer, 'reason', n.reason, 'detail', n.detail,
               'by_id', n.answered_by, 'by_name', e.name, 'at', n.answered_at,
               'cleared_at', n.cleared_at, 'cleared_by', n.cleared_by, 'cleared_reason', n.cleared_reason)
             order by n.answered_at, n.id)
        from public.approval_answers n
        left join public.employees e on e.id = n.answered_by
       where n.approval_id = a.id
    ), '[]'::jsonb)
  )
  from public.approvals a
  where a.id = p_approval;
$function$
;

-- ---- _approval_reconcile
CREATE OR REPLACE FUNCTION public._approval_reconcile(p_approval uuid, p_type text, p_record uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = Observe).
-- An answer the module's fields show but the engine did not take is refused (#1529); clearing one (a module rule such
-- as an Odoo change clearing approvals) and a new round are not answers and still follow.
declare
  v_desc jsonb;
  v_a public.approvals;
  v_step jsonb;
  v_want jsonb;
  v_have public.approval_answers;
  v_cur integer;
begin
  v_desc := public._approval_describe(p_type, p_record);
  if v_desc is null then
    return;
  end if;
  select * into v_a from public.approvals where id = p_approval for update;
  if jsonb_typeof(v_desc->'answers') = 'array' then
    for v_step in select s from jsonb_array_elements(v_a.steps) s loop
      select a into v_want from jsonb_array_elements(v_desc->'answers') a where a->>'step' = v_step->>'key' limit 1;
      select * into v_have from public.approval_answers n
       where n.approval_id = p_approval and n.step_key = v_step->>'key' and n.cleared_at is null
       order by n.answered_at desc, n.id desc limit 1;
      if v_want is null then
        if v_have.id is not null then
          update public.approval_answers set cleared_at = now(), cleared_reason = 'changed on the old path'
           where approval_id = p_approval and step_key = v_step->>'key' and cleared_at is null;
        end if;
      elsif v_have.id is null
         or v_have.answer is distinct from v_want->>'answer'
         or v_have.answered_by is distinct from nullif(v_want->>'by', '')::uuid
         or nullif(v_have.reason, '') is distinct from nullif(v_want->>'reason', '') then
        -- #1529: the module's fields hold an answer the engine did not take. A person may not answer this way.
        -- An answer by rule (no person, or detail.by_rule: an edit that runs a filing rule again) still follows,
        -- as it does when a record first reaches the engine (_approval_ensure).
        if (v_have.id is null
            or v_have.answer is distinct from v_want->>'answer'
            or v_have.answered_by is distinct from nullif(v_want->>'by', '')::uuid)
           and nullif(v_want->>'by', '') is not null
           and not coalesce((v_want->'detail'->>'by_rule')::boolean, false) then
          perform public._approval_refuse_old_path(p_type);
        end if;
        update public.approval_answers set cleared_at = now(), cleared_reason = 'changed on the old path'
         where approval_id = p_approval and step_key = v_step->>'key' and cleared_at is null;
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (p_approval, v_step->>'key', nullif(v_want->>'by', '')::uuid, v_want->>'answer',
                nullif(v_want->>'reason', ''), coalesce(v_want->'detail', '{}'::jsonb)
                  || jsonb_build_object('via', case when coalesce(current_setting('approval.by_rule', true), '') = 'on' then 'by rule' else 'old path' end),
                coalesce(nullif(v_want->>'at', '')::timestamptz, now()));
      end if;
    end loop;
  end if;
  select (s->>'position')::integer into v_cur from jsonb_array_elements(v_a.steps) s where s->>'key' = v_desc->>'current';
  update public.approvals
     set state = v_desc->>'state',
         current_step = coalesce(v_cur, current_step),
         closed_at = case when v_desc->>'state' = 'waiting' then null
                          else coalesce(closed_at, nullif(v_desc->>'at', '')::timestamptz, now()) end
   where id = p_approval;
end;
$function$
;

-- ---- _approval_timeoff_row_ask
CREATE OR REPLACE FUNCTION public._approval_timeoff_row_ask()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := tg_argv[0];
  v_id uuid;
begin
  for v_id in select n.id from newrows n loop
    begin
      perform public._approval_ensure(v_type, v_id, true);
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, v_id, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$function$
;

-- ---- _approval_timeoff_row_observe
CREATE OR REPLACE FUNCTION public._approval_timeoff_row_observe()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := tg_argv[0];
  v_id uuid;
  v_had boolean;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    v_had := exists (select 1 from public.approvals a where a.type_key = v_type and a.record_id = new.id);
    v_id := public._approval_ensure(v_type, new.id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this.
      return null;
    end if;
    perform public._approval_reconcile(v_id, v_type, new.id);
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error(v_type, new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_transmittal_observe
CREATE OR REPLACE FUNCTION public._approval_transmittal_observe()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_a public.approvals;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'transmittal' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- Submitting opens the Approval and tells the first step's list.
      perform public._approval_ensure('transmittal', new.id, old.state = 'draft');
      return null;
    end if;
    perform public._approval_reconcile(v_a.id, 'transmittal', new.id);
    -- A co-signer's answer belongs to a signature: gone with it.
    update public.approval_answers n
       set cleared_at = now(), cleared_reason = 'stage undone on the old path'
     where n.approval_id = v_a.id and n.step_key like 'cosign:%' and n.cleared_at is null
       and not exists (select 1 from public.transmittal_stages s
                        where s.transmittal_id = new.id and 'cosign:' || s.stage = n.step_key and s.completed_at is not null);
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('transmittal', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _approval_transmittal_observe_cosign
CREATE OR REPLACE FUNCTION public._approval_transmittal_observe_cosign()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_id uuid;
  v_declined boolean;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on'
     or new.completed_at is null or old.completed_at is distinct from new.completed_at or v_actor is null then
    return null;
  end if;
  begin
    select a.id into v_id from public.approvals a
     where a.type_key = 'transmittal' and a.record_id = new.transmittal_id
     order by a.round desc limit 1;
    if v_id is null then
      return null;
    end if;
    v_declined := (new.first_signature_declined and not old.first_signature_declined)
               or (new.second_signature_declined and not old.second_signature_declined);
    perform public._approval_refuse_old_path('transmittal');
    update public.approval_answers
       set cleared_at = now(), cleared_by = v_actor, cleared_reason = 'changed on the old path'
     where approval_id = v_id and step_key = 'cosign:' || new.stage and answered_by = v_actor and cleared_at is null;
    insert into public.approval_answers (approval_id, step_key, answered_by, answer, detail)
    values (v_id, 'cosign:' || new.stage, v_actor, case when v_declined then 'declined' else 'approved' end,
            jsonb_build_object('cosign', true, 'via', 'old path'));
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('transmittal', new.transmittal_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- _costing_decide_bid_core
CREATE OR REPLACE FUNCTION public._costing_decide_bid_core(p_actor uuid, p_matrix_id uuid, p_verdict text, p_reason text, p_go_without_approval boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    -- #1514: when a Super Admin has set the S0 Evaluation approval to warn, a Go without the approval asks first (22023,
    -- the caller confirms and sends p_go_without_approval) and goes through once the caller confirms; the Go records that
    -- it went without. Otherwise it blocks.
    if not coalesce((select t.no_blocks from public.approval_types t where t.key = 'eval_approval'), true) then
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
$function$
;

-- ---- _purchase_request_approval_ask
CREATE OR REPLACE FUNCTION public._purchase_request_approval_ask()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_by_rule text := coalesce(current_setting('approval.by_rule', true), '');
begin
  -- A new request waits for approval: the engine opens it and tells the approver list.
  -- The answer it starts with is always the rule's (_purchase_request_approval_start sets it on every insert, whatever
  -- the caller sent): an approver who opens a request approves it by rule, so the engine takes that answer.
  begin
    perform set_config('approval.by_rule', 'on', true);
    perform public._approval_ensure('request_approval', new.id, true);
    perform set_config('approval.by_rule', v_by_rule, true);
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('request_approval', new.id, 'ask', sqlerrm, sqlstate);
  end;
  return null;
end;
$function$
;

-- ---- approval_for_record
CREATE OR REPLACE FUNCTION public.approval_for_record(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_id uuid;
begin
  if v_actor is null or not public._approval_can_read(p_type, p_record) then
    return null;
  end if;
  select a.id into v_id from public.approvals a
   where a.type_key = p_type and a.record_id = p_record
   order by a.round desc limit 1;
  if v_id is null then
    return null;
  end if;
  return public._approval_read(v_id, v_actor);
end;
$function$
;

-- ---- approval_set_blocks
CREATE OR REPLACE FUNCTION public.approval_set_blocks(p_type text, p_no_blocks boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type public.approval_types;
begin
  if public.get_employee_id() is null or not coalesce(public.is_super_admin(), false) then
    raise exception 'approval_set_blocks: only a Super Admin changes this' using errcode = '42501';
  end if;
  if p_no_blocks is null then
    raise exception 'approval_set_blocks: block or warn' using errcode = '22023';
  end if;
  select * into v_type from public.approval_types where key = p_type for update;
  if v_type.key is null then
    raise exception 'approval_set_blocks: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if not v_type.blocks_editable then
    raise exception 'approval_set_blocks: % has its own rule for a no', v_type.label using errcode = '42501';
  end if;
  update public.approval_types set no_blocks = p_no_blocks where key = p_type;
end;
$function$
;

-- ---- approval_waiting_for_me
CREATE OR REPLACE FUNCTION public.approval_waiting_for_me(p_type text DEFAULT NULL::text)
 RETURNS TABLE(approval_id uuid, type_key text, type_label text, record_id uuid, step_key text, step_word text, ref text, title text, person_id uuid, person_name text, opened_at timestamp with time zone, asked boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_super boolean := coalesce(public.is_super_admin(), false);
begin
  if v_actor is null then
    return;
  end if;
  return query
    select a.id, a.type_key, t.label, a.record_id,
           cs.s->>'key', cs.s->>'word',
           c.card->>'ref', c.card->>'title',
           nullif(c.card->>'person_id', '')::uuid, c.card->>'person_name',
           coalesce(nullif(c.card->>'opened_at', '')::timestamptz, a.opened_at),
           -- A Super Admin may answer anyone's, but is asked only when the step names them.
           not v_super or v_actor in (select public._approval_step_people(cs.s, a.record_id))
      from public.approvals a
      join public.approval_types t on t.key = a.type_key
      cross join lateral (select a.steps -> (a.current_step - 1) as s) cs
      cross join lateral (select public._approval_card(a.type_key, a.record_id) as card) c
     where a.state = 'waiting'
       and (p_type is null or a.type_key = p_type)
       and coalesce((c.card->>'listable')::boolean, false)
       and public._approval_person_on_step(cs.s, a.record_id, v_actor)
       and not exists (select 1 from public.approval_answers n
                        where n.approval_id = a.id and n.step_key = cs.s->>'key'
                          and n.answered_by = v_actor and n.answer = 'approved' and n.cleared_at is null
                          and coalesce((cs.s->>'people_needed')::integer, 1) > 1)
     order by 11 desc;
end;
$function$
;

-- ---- costing_decide_bid
CREATE OR REPLACE FUNCTION public.costing_decide_bid(p_matrix_id uuid, p_verdict text, p_reason text, p_go_without_approval boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_opp uuid := public.costing_matrix_opp(p_matrix_id);
begin
  if v_actor is not null and v_opp is not null
     and p_verdict in ('go', 'no_go', 'revise')
     and nullif(btrim(coalesce(p_reason, '')), '') is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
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
$function$
;

-- ---- costing_sign
CREATE OR REPLACE FUNCTION public.costing_sign(p_matrix_id uuid, p_role text, p_decline_signature boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor     uuid := public.get_employee_id();
  v_opp       uuid;
  v_row       public.costing_signoffs;
begin
  if v_actor is null then
    raise exception 'costing_sign: sign in first' using errcode = '42501';
  end if;
  if p_role is null or p_role <> 'evaluation_approved' then
    raise exception 'costing_sign: % is not a sign-off', coalesce(p_role, 'that') using errcode = '22023';
  end if;

  v_opp := public.costing_matrix_opp(p_matrix_id);
  if v_opp is null then
    raise exception 'costing_sign: not found' using errcode = '22023';
  end if;
  if not public.costing_can_read(v_opp) then
    raise exception 'costing_sign: not allowed' using errcode = '42501';
  end if;

  if not public.costing_on_list('evaluation') then
    raise exception 'costing_sign: only someone on the evaluation list can approve the evaluation' using errcode = '42501';
  end if;

  -- #1514, #1529: the answer goes through the engine. Today's refusals first, in the same words.
  if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.technical_incharge_id = v_actor) then
    raise exception 'costing_sign: the Technical in-charge cannot approve the evaluation, so someone else has to' using errcode = '42501';
  end if;
  if not exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance is not null) then
    raise exception 'costing_sign: the Technical verdict is not given yet' using errcode = '22023';
  end if;
  if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance = 'deviates' and nullif(btrim(m.compliance_note), '') is null) then
    raise exception 'costing_sign: a deviation needs the Technical note first' using errcode = '22023';
  end if;
  if exists (select 1 from public.costing_signoffs s where s.matrix_id = p_matrix_id and s.role = p_role and s.cleared_at is null) then
    raise exception 'costing_sign: the evaluation is already approved' using errcode = '22023';
  end if;
  perform public._approval_answer_as(v_actor, 'eval_approval', v_opp, 'approve', 'approved', null,
                                     jsonb_build_object('decline_signature', coalesce(p_decline_signature, false)));
  select * into v_row from public.costing_signoffs s
   where s.matrix_id = p_matrix_id and s.role = p_role and s.cleared_at is null;
  return jsonb_build_object('signoff', to_jsonb(v_row));
end;
$function$
;

-- ---- costing_unlock_bid
CREATE OR REPLACE FUNCTION public.costing_unlock_bid(p_matrix_id uuid, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_opp uuid := public.costing_matrix_opp(p_matrix_id);
begin
  if v_actor is not null and v_opp is not null
     and nullif(btrim(coalesce(p_reason, '')), '') is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and (coalesce(public.is_super_admin(), false) or public.costing_on_list('final_acquire'))
     and exists (select 1 from public.costing_bid_decisions d where d.matrix_id = p_matrix_id and d.cleared_at is null and d.verdict = 'go')
     and public._approval_describe('bid_decision', v_opp) is not null then
    perform public.approval_take_back('bid_decision', v_opp, 'decide', btrim(p_reason));
    return nullif(current_setting('approval.bid_result', true), '')::uuid;
  end if;
  return public._costing_unlock_bid_core(v_actor, p_matrix_id, p_reason);
end;
$function$
;

-- ---- ipas_send_back
CREATE OR REPLACE FUNCTION public.ipas_send_back(p_ipas_id uuid, p_section integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := case when p_section in (1, 3, 6, 7) then public._approval_ipas_type(p_section) end;
  v_reason text := nullif(btrim(p_reason), '');
  v_res jsonb;
  v_ipas public.ipas;
begin
  if v_type is not null and v_actor is not null and v_reason is not null and length(v_reason) <= 500
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    -- Today's refusals first, in the same words the IPAS page shows; then the engine answers.
    v_ipas := public._ipas_lock_open('ipas_send_back', p_ipas_id);
    if not public._ipas_can_sign_section(p_section, v_actor) then
      raise exception 'ipas_send_back: only a signer of section % returns it', public._ipas_section_no(p_section) using errcode = '42501';
    end if;
    if not exists (select 1 from public.ipas_signoffs s
                    where s.ipas_id = v_ipas.id and s.section = p_section and s.cleared_at is null
                      and s.role in ('prepared', 'approved', 'received', 'noted', 'checked'))
       or (p_section = 7 and not public._ipas_filing_open(v_ipas.id)) then
      -- Nothing to return, or section 4 not open: the old function refuses in its own words, and writes nothing.
      return public._ipas_send_back_core(v_actor, p_ipas_id, p_section, p_reason);
    end if;
    perform public._approval_answer_as(v_actor, v_type, p_ipas_id, public._approval_ipas_return_step(v_type, p_ipas_id), 'returned', v_reason);
    v_res := nullif(current_setting('approval.ipas_result', true), '')::jsonb;
    if v_type = 'ipas_filing' then
      -- The engine tells the people whose Check was cleared, with the reason.
      return v_res || jsonb_build_object('preparer_ids', '[]'::jsonb, 'notify_ids', '[]'::jsonb);
    end if;
    -- The engine tells the person who submitted it, with the reason; whoever else the old function names still hears.
    return v_res || jsonb_build_object(
      'preparer_ids', '[]'::jsonb,
      'notify_ids', coalesce((
        select jsonb_agg(x) from jsonb_array_elements(coalesce(v_res->'notify_ids', '[]'::jsonb)) x
         where not coalesce(v_res->'preparer_ids', '[]'::jsonb) @> jsonb_build_array(x)), '[]'::jsonb));
  end if;
  return public._ipas_send_back_core(v_actor, p_ipas_id, p_section, p_reason);
end;
$function$
;

-- ---- ipas_sign
CREATE OR REPLACE FUNCTION public.ipas_sign(p_ipas_id uuid, p_section integer, p_role text, p_decline_signature boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := public._approval_ipas_type(p_section);
  v_res jsonb;
  v_ipas public.ipas;
  v_prepared public.ipas_signoffs;
begin
  if v_type is not null and v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    if p_role = 'approved' then
      -- Today's refusals first, in the same words the IPAS page shows (as costing_sign does); then the engine answers.
      -- Filing (7) has its own refusals in the engine (_approval_ipas_filing_refusal).
      if p_section in (1, 3, 6, 8) then
        v_ipas := public._ipas_lock_open('ipas_sign', p_ipas_id);
        if not public._ipas_on_list(public._ipas_signoff_list_key(p_section, p_role), v_actor) then
          raise exception 'ipas_sign: you are not on the list that may give this sign-off' using errcode = '42501';
        end if;
        if exists (select 1 from public.ipas_signoffs s
                    where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'approved' and s.cleared_at is null) then
          raise exception 'ipas_sign: section % is already % on %', public._ipas_section_no(p_section), p_role, v_ipas.number
            using errcode = '22023';
        end if;
        if p_section <> 8 then
          select * into v_prepared from public.ipas_signoffs s
           where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'prepared' and s.cleared_at is null;
          if v_prepared.id is null then
            raise exception 'ipas_sign: section % hasn''t been prepared yet', public._ipas_section_no(p_section) using errcode = '22023';
          end if;
          if v_prepared.signed_by = v_actor then
            raise exception 'ipas_sign: you prepared section %, so someone else approves it', public._ipas_section_no(p_section)
              using errcode = '42501';
          end if;
        end if;
      end if;
      perform public._approval_answer_as(
        v_actor, v_type, p_ipas_id, public._approval_ipas_step(v_type), 'approved', null,
        jsonb_build_object('decline_signature', coalesce(p_decline_signature, false)));
      -- What the old function returns; the engine told the people it asks.
      return nullif(current_setting('approval.ipas_result', true), '')::jsonb;
    end if;
    v_res := public._ipas_sign_core(v_actor, p_ipas_id, p_section, p_role, p_decline_signature);
    if p_role = 'prepared' then
      -- Submit opened the Approval and the engine told the section's approvers.
      v_res := v_res || jsonb_build_object('notify_ids', '[]'::jsonb);
    end if;
    return v_res;
  end if;
  v_res := public._ipas_sign_core(v_actor, p_ipas_id, p_section, p_role, p_decline_signature);
  -- Filing is open: the engine told its Check list (Observe), so the old notice "Filing is ready for Received" is left out.
  if v_res->>'stage' = 'received_ready'
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    v_res := v_res || jsonb_build_object('notify_ids', '[]'::jsonb);
  end if;
  return v_res;
end;
$function$
;

-- ---- ipas_sign_check
CREATE OR REPLACE FUNCTION public.ipas_sign_check(p_ipas_id uuid, p_decline_signature boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    perform public._approval_answer_as(
      v_actor, 'ipas_filing', p_ipas_id, 'check', 'approved', null,
      jsonb_build_object('decline_signature', coalesce(p_decline_signature, false)));
    -- The engine told the Filing approvers.
    return nullif(current_setting('approval.ipas_result', true), '')::jsonb || jsonb_build_object('notify_ids', '[]'::jsonb);
  end if;
  return public._ipas_sign_check_core(v_actor, p_ipas_id, p_decline_signature);
end;
$function$
;

-- ---- ipas_undo_approval
CREATE OR REPLACE FUNCTION public.ipas_undo_approval(p_ipas_id uuid, p_section integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := case when p_section in (1, 3, 6) then public._approval_ipas_type(p_section) end;
  v_reason text := nullif(btrim(p_reason), '');
  v_ipas public.ipas;
begin
  if v_type is not null and v_actor is not null and v_reason is not null and length(v_reason) <= 500
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    -- Today's refusals first, in the same words the IPAS page shows; then the engine takes the approval back.
    v_ipas := public._ipas_lock_open('ipas_undo_approval', p_ipas_id);
    if not public._ipas_can_sign_section(p_section, v_actor) then
      raise exception 'ipas_undo_approval: only a signer of section % undoes its approval', public._ipas_section_no(p_section)
        using errcode = '42501';
    end if;
    if not exists (select 1 from public.ipas_signoffs s
                    where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'approved' and s.cleared_at is null) then
      -- No approval to undo: the old function refuses in its own words, and writes nothing.
      return public._ipas_undo_approval_core(v_actor, p_ipas_id, p_section, p_reason);
    end if;
    perform public.approval_take_back(v_type, p_ipas_id, 'approve', v_reason);
    return nullif(current_setting('approval.ipas_result', true), '')::jsonb;
  end if;
  return public._ipas_undo_approval_core(v_actor, p_ipas_id, p_section, p_reason);
end;
$function$
;

-- ---- record_lwop_leave_as_approved
CREATE OR REPLACE FUNCTION public.record_lwop_leave_as_approved(p_group_id uuid, p_hr_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_employee_id uuid;
  v_application_hash text;
  v_row_count integer;
  v_pending_count integer;
  v_total_hours numeric;
  v_dates date[];
  v_approval_hash text;
  v_hr_signature_version text;
  v_hr_signature_timestamp timestamptz;
  v_now timestamptz := now();
begin
  if not (coalesce(public.is_hr(), false) or coalesce(public.is_super_admin(), false)) then
    raise exception 'Only HR or a Super Admin can record an LWOP.';
  end if;

  perform 1 from lwop_leaves where leave_group_id = p_group_id order by id for update;

  select count(*), count(*) filter (where status = 'PENDING'), coalesce(sum(hours), 0), array_agg(date order by date)
    into v_row_count, v_pending_count, v_total_hours, v_dates
    from lwop_leaves where leave_group_id = p_group_id;

  if v_row_count = 0 then
    raise exception 'Leave application not found.';
  end if;

  if v_pending_count <> v_row_count then
    raise exception 'This leave application has already been decided.';
  end if;

  select employee_id, application_hash
    into v_employee_id, v_application_hash
    from lwop_leaves where leave_group_id = p_group_id order by id limit 1;

  select signature_path into v_hr_signature_version from employees where id = p_hr_id;
  if v_hr_signature_version is not null then
    v_hr_signature_timestamp := v_now;
  end if;

  v_approval_hash := encode(digest(
    format('%s|%s|%s|%s', v_application_hash, 'APPROVED', coalesce(p_hr_id::text, ''), ''),
    'sha256'), 'hex');

  -- #1529: recorded as approved by HR is approved by rule, not an answer; the engine follows it (Observe).
  perform set_config('approval.by_rule', 'on', true);
  update lwop_leaves set
    status = 'APPROVED',
    head_status = 'APPROVED',
    recorded_by_hr = true,
    hr_processed_by = p_hr_id,
    hr_processed_at = v_now,
    approval_hash = v_approval_hash,
    hr_signature_version = v_hr_signature_version,
    hr_signature_timestamp = v_hr_signature_timestamp
  where leave_group_id = p_group_id;
  perform set_config('approval.by_rule', 'off', true);

  return jsonb_build_object(
    'rows', (select jsonb_agg(to_jsonb(l) order by l.date) from lwop_leaves l where l.leave_group_id = p_group_id),
    'employee_id', v_employee_id,
    'total_hours', v_total_hours,
    'dates', to_jsonb(v_dates)
  );
end;
$function$
;

-- ---- transmittal_check
CREATE OR REPLACE FUNCTION public.transmittal_check(p_transmittal_id uuid, p_slot integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_t public.transmittals;
begin
  if v_actor is not null and p_slot in (1, 2)
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    select * into v_t from public.transmittals t where t.id = p_transmittal_id;
    if v_t.id is not null and v_t.submitted_at is not null and v_t.state = 'awaiting_check' then
      perform public._approval_answer_as(
        v_actor, 'transmittal', p_transmittal_id,
        case when v_t.check_by_first_id is null and v_t.check_by_second_id is null then 'check_by_first' else 'check_by_second' end,
        'approved', null, jsonb_build_object('slot', p_slot));
      -- The engine tells the preparer.
      return (nullif(current_setting('approval.transmittal_result', true), '')::jsonb) || jsonb_build_object('notify_id', null);
    end if;
  end if;
  return public._transmittal_check_core(v_actor, p_transmittal_id, p_slot);
end;
$function$
;

-- ---- transmittal_complete_stage
CREATE OR REPLACE FUNCTION public.transmittal_complete_stage(p_transmittal_id uuid, p_stage text, p_other_signer_id uuid, p_other_signer_name text, p_remarks text, p_no_pictures_reason text, p_sign_as_second boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_res jsonb;
begin
  if v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_transmittal_handles(p_transmittal_id, p_stage) then
    perform public._approval_answer_as(
      v_actor, 'transmittal', p_transmittal_id, p_stage, 'approved', null,
      jsonb_build_object('other_signer_id', p_other_signer_id, 'other_signer_name', p_other_signer_name,
                         'remarks', p_remarks, 'no_pictures_reason', p_no_pictures_reason,
                         'sign_as_second', coalesce(p_sign_as_second, false)));
    v_res := nullif(current_setting('approval.transmittal_result', true), '')::jsonb;
    -- The engine holds the next step's, the co-signer's and the NA notices for the quick-undo window.
    return v_res || jsonb_build_object('notify_next_ids', '[]'::jsonb, 'notify_confirm_id', null, 'notify_na_ids', '[]'::jsonb);
  end if;
  return public._transmittal_complete_stage_core(v_actor, p_transmittal_id, p_stage, p_other_signer_id, p_other_signer_name, p_remarks, p_no_pictures_reason, p_sign_as_second);
end;
$function$
;

-- ---- transmittal_confirm_signature
CREATE OR REPLACE FUNCTION public.transmittal_confirm_signature(p_stage_id uuid, p_confirm boolean, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_stage public.transmittal_stages;
begin
  if v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on' then
    select * into v_stage from public.transmittal_stages s where s.id = p_stage_id;
    if v_stage.id is not null and v_stage.completed_at is not null
       and v_stage.stage in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection')
       and exists (select 1 from public.transmittals t where t.id = v_stage.transmittal_id and t.submitted_at is not null) then
      -- Today's refusal first, in the same words: the co-signer is the slot the completer did not sign (or, when one
      -- person holds both, the one still open). Then the engine answers.
      if not ((v_stage.first_signer_id = v_actor and v_stage.second_signer_id = v_actor)
              or (v_stage.second_signer_id = v_actor and v_actor is distinct from v_stage.completed_by)
              or (v_stage.first_signer_id = v_actor and v_actor is distinct from v_stage.completed_by)) then
        raise exception 'transmittal_confirm_signature: only the co-signer confirms this signature' using errcode = '42501';
      end if;
      perform public._approval_answer_as(
        v_actor, 'transmittal', v_stage.transmittal_id, v_stage.stage,
        case when coalesce(p_confirm, false) then 'approved' else 'declined' end, p_reason, jsonb_build_object('cosign', true));
      return nullif(current_setting('approval.transmittal_result', true), '')::jsonb;
    end if;
  end if;
  return public._transmittal_confirm_signature_core(v_actor, p_stage_id, p_confirm);
end;
$function$
;

-- ---- transmittal_hold_notices
CREATE OR REPLACE FUNCTION public.transmittal_hold_notices(p_transmittal_id uuid, p_stage text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_stage public.transmittal_stages;
  v_row public.transmittals;
  v_number text;
  v_next_list text;
  v_next_label text;
  v_other uuid;
  v_na int := 0;
  v_notices jsonb := '[]'::jsonb;
  v_due timestamptz;
begin
  if v_actor is null then
    raise exception 'transmittal_hold_notices: not signed in' using errcode = '42501';
  end if;
  select * into v_stage from public.transmittal_stages s
   where s.transmittal_id = p_transmittal_id and s.stage = p_stage for update;
  if not found or v_stage.completed_at is null or v_stage.completed_by is distinct from v_actor then
    raise exception 'transmittal_hold_notices: only the signer of a signed stage holds its notices' using errcode = '42501';
  end if;
  v_due := v_stage.completed_at + public.transmittal_quick_undo_window();
  if clock_timestamp() > v_due then
    raise exception 'transmittal_hold_notices: the quick-undo window has passed' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id;
  v_number := v_row.number;
  -- The engine held this signature's notices when it was signed (a stage the engine does not take is held here as before).
  if public._approval_transmittal_stage_taken(v_row.id, p_stage) then
    return jsonb_build_object('due_at', v_due);
  end if;

  -- Who is next, as transmittal_complete_stage decided it.
  if p_stage = 'warehouse_checking' then
    if v_row.check_technical then
      v_next_list := 'transmittal_warehouse'; v_next_label := 'waiting on release';
    else
      v_next_list := 'transmittal_check_by'; v_next_label := 'awaiting Check by';
    end if;
  elsif p_stage = 'warehouse_releasing' then
    if v_row.check_technical then
      v_next_list := 'transmittal_technical'; v_next_label := 'waiting on Technical';
    end if;
  elsif p_stage = 'technical_inspection' then
    v_next_list := 'transmittal_check_by'; v_next_label := 'awaiting Check by';
  end if;

  if v_next_list is not null then
    v_notices := v_notices || coalesce((
      select jsonb_agg(jsonb_build_object(
        'recipient_id', l.employee_id,
        'type', 'TRANSMITTAL_STAGE_READY',
        'title', v_number || ' is waiting on you',
        'message', v_number || ' is ' || v_next_label || '.',
        'reference_id', p_transmittal_id::text))
        from public.ipas_signer_lists l
        join public.employees e on e.id = l.employee_id
       where l.list_key = v_next_list and not coalesce(e.is_deleted, false)
    ), '[]'::jsonb);
  end if;

  -- The registered co-signer who still has to confirm.
  v_other := case
    when v_stage.first_confirmed is false then v_stage.first_signer_id
    when v_stage.second_confirmed is false then v_stage.second_signer_id
  end;
  if v_other is not null and v_other <> v_actor then
    v_notices := v_notices || jsonb_build_array(jsonb_build_object(
      'recipient_id', v_other,
      'type', 'TRANSMITTAL_CONFIRM_SIGNATURE',
      'title', 'Confirm your signature on ' || v_number,
      'message', 'You are the second signatory on ' || v_number || '. Confirm or decline it.',
      'reference_id', p_transmittal_id::text));
  end if;

  -- NA lines: the preparer and the Check by list hear of them.
  if p_stage = 'warehouse_checking' then
    select count(*) into v_na from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and l.wh_rating = 'na';
  elsif p_stage = 'technical_inspection' then
    select count(*) into v_na from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and l.tech_rating = 'na';
  end if;
  if v_na > 0 then
    v_notices := v_notices || coalesce((
      select jsonb_agg(jsonb_build_object(
        'recipient_id', r.u,
        'type', 'TRANSMITTAL_NA_RAISED',
        'title', v_number || ' has NA lines',
        'message', v_number || ' was checked with ' || v_na || ' line' || case when v_na = 1 then '' else 's' end || ' rated NA.',
        'reference_id', p_transmittal_id::text))
        from (
          select v_row.prepared_by as u
          union
          select l.employee_id from public.ipas_signer_lists l
            join public.employees e on e.id = l.employee_id
           where l.list_key = 'transmittal_check_by' and not coalesce(e.is_deleted, false)
        ) r
       where r.u is not null
    ), '[]'::jsonb);
  end if;

  insert into public.transmittal_pending_notices (transmittal_id, stage_id, signer_id, signed_at, notices, due_at)
  values (v_stage.transmittal_id, v_stage.id, v_actor, v_stage.completed_at, v_notices, v_due)
  on conflict (stage_id, signed_at) do nothing;

  return jsonb_build_object('due_at', v_due);
end;
$function$
;

-- ---- transmittal_submit
CREATE OR REPLACE FUNCTION public.transmittal_submit(p_transmittal_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_first text;
  v_notify text;
begin
  if v_actor is null then
    raise exception 'transmittal_submit: not signed in' using errcode = '42501';
  end if;
  if not public.transmittal_can_prepare() then
    raise exception 'transmittal_submit: only a Transmittal preparer submits a slip' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_submit: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not (v_row.prepared_by = v_actor or coalesce(public.has_purchasing_access(), false)) then
    raise exception 'transmittal_submit: only the preparer or Purchasing submits a slip' using errcode = '42501';
  end if;
  if v_row.state <> 'draft' then
    raise exception 'transmittal_submit: % is already %', v_row.number, v_row.state using errcode = '22023';
  end if;
  if not exists (select 1 from public.transmittal_lines l where l.transmittal_id = p_transmittal_id) then
    raise exception 'transmittal_submit: % needs at least one line', v_row.number using errcode = '22023';
  end if;

  v_first := case when v_row.check_warehouse then 'warehouse_checking' else 'technical_inspection' end;
  v_notify := case when v_row.check_warehouse then 'transmittal_warehouse' else 'transmittal_technical' end;

  if v_row.check_warehouse then
    insert into public.transmittal_stages (transmittal_id, stage) values (p_transmittal_id, 'warehouse_checking');
  end if;
  if v_row.check_warehouse and v_row.check_technical then
    insert into public.transmittal_stages (transmittal_id, stage) values (p_transmittal_id, 'warehouse_releasing');
  end if;
  if v_row.check_technical then
    insert into public.transmittal_stages (transmittal_id, stage) values (p_transmittal_id, 'technical_inspection');
  end if;

  update public.transmittals
     set state = v_first, submitted_at = now()
   where id = p_transmittal_id;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'submitted', jsonb_build_object(
    'number', v_row.number,
    'first_stage', v_first
  ));

  -- The list's members are read here, not by the caller: the staff lists are
  -- not readable to a preparer under row level security.
  return jsonb_build_object(
    'id', p_transmittal_id,
    'number', v_row.number,
    'state', v_first,
    'notify_list', v_notify,
    'warnings', public._transmittal_over_claims(p_transmittal_id),
    -- The engine tells the first step's list when the slip opens.
    'notify_ids', '[]'::jsonb
  );
end;
$function$
;

-- ---------------------------------------------------------------------------
-- 4. Old answer functions
-- ---------------------------------------------------------------------------
-- Only answered, and the app now answers through the engine.
drop function if exists public.decide_meeting_request(uuid, text, text);
drop function if exists public.purchase_request_answer_approval(uuid, text, text);
drop function if exists public.purchase_request_approval_queue();
-- The Evaluator's rating now goes through the engine (the rate step), and the Bid Decisions page is the engine's list.
drop function if exists public.group_task_rate_members(uuid, jsonb);
drop function if exists public.costing_pending_bid_decisions();

-- The engine's Apply for time off still runs these; nobody calls them directly any more.
revoke all on function public.decide_sil_leave_decision(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.undo_sil_leave_decision(uuid, uuid) from public, anon, authenticated;
revoke all on function public.decide_lwop_leave_decision(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.undo_lwop_leave_decision(uuid, uuid) from public, anon, authenticated;
revoke all on function public.decide_offset_leave_decision(uuid, text, text, uuid, numeric) from public, anon, authenticated;
revoke all on function public.undo_offset_leave_decision(uuid, uuid) from public, anon, authenticated;
revoke all on function public.decide_overtime_request(uuid, text, numeric, text, uuid) from public, anon, authenticated;
revoke all on function public.undo_overtime_decision(uuid, uuid) from public, anon, authenticated;
revoke all on function public.decide_undertime_request(uuid, text, numeric, text, uuid) from public, anon, authenticated;
revoke all on function public.undo_undertime_decision(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The mode itself
-- ---------------------------------------------------------------------------
drop function if exists public._approval_mode(text);
alter table public.approval_types drop column if exists mode;
