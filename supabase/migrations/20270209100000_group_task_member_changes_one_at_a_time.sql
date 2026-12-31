-- Group Task members: one change at a time.
--
-- Adding a member, marking a part done (or taking it back) and removing a member were each several calls from the
-- browser: read the task, write the member, read the members, write the task's status. Two people doing them at
-- the same moment could:
--   * add the same person twice;
--   * send a task that HR had just verified, the Evaluator had just rated or someone had just cancelled back to
--     ACTIVE, because the status was read before that answer and written after it;
--   * leave a task Active with everyone done, or with its Evaluator while a member had just taken their part back.
--
-- 1. group_task_add_member(), group_task_set_member_status() and group_task_remove_member() do each change in one
--    transaction, with the Group Task's row locked first, so the second change waits and reads what the first left.
--    They are SECURITY INVOKER on purpose: the read, insert, update and delete rules and the guard triggers decide
--    who may do it, as they did for the browser's own calls. Nobody gains or loses a right here.
-- 2. _approval_answer_as() locks the Group Task before its Approval, the order those changes take (a status change
--    locks the task, then Observe locks the Approval). Taken the other way round, a rating or an HR answer and a
--    member change could each wait on the other, and Postgres would end one of them.
--
-- No unique rule on (committee_task_id, employee_id): a task may already name a person twice, and the KPI score
-- counts that as one (20270203170000).
--
-- Re-runnable: every function is CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.group_task_add_member(p_group_task_id uuid, p_employee_id uuid, p_task_description text DEFAULT ''::text, p_checklist jsonb DEFAULT NULL::jsonb, p_role text DEFAULT NULL::text, p_custom_role text DEFAULT NULL::text, p_seen_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_task public.committee_tasks;
  v_member uuid;
  v_reopened boolean := false;
begin
  select * into v_task from public.committee_tasks where id = p_group_task_id for update;
  if v_task.id is null then
    raise exception 'This Group Task no longer exists, or you can no longer open it.' using errcode = 'P0002';
  end if;
  if v_task.status in ('CANCELLED', 'ON_HOLD') then
    raise exception 'This Group Task is cancelled or on hold, so its members can''t be changed.' using errcode = 'P0001';
  end if;
  -- Adding someone reopens a rated or verified task. Only for a person who could see that it was.
  if v_task.status in ('HR_PENDING', 'HR_VERIFIED') and p_seen_status is not null and p_seen_status <> v_task.status then
    raise exception 'This Group Task was rated or verified while you had it open. Look at it again before you add someone.'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.committee_task_members
              where committee_task_id = p_group_task_id and employee_id = p_employee_id) then
    raise exception 'This person is already on the Group Task.' using errcode = 'P0001';
  end if;

  insert into public.committee_task_members (committee_task_id, employee_id, task_description, checklist, role, custom_role, status)
  values (p_group_task_id, p_employee_id, coalesce(p_task_description, ''), nullif(p_checklist, 'null'::jsonb),
          p_role, p_custom_role, 'PENDING')
  returning id into v_member;

  -- The new member has work to do, and a part can only be marked done on an open task.
  if v_task.status in ('AWAITING_EVALUATION', 'HR_PENDING', 'HR_VERIFIED') then
    update public.committee_tasks
       set status = 'ACTIVE', hr_remarks = null, awaiting_evaluation_at = null, evaluation_reminders_sent = 0
     where id = p_group_task_id;
    v_reopened := found;
  end if;

  return jsonb_build_object('member_id', v_member, 'reopened', v_reopened);
end;
$function$;

revoke all on function public.group_task_add_member(uuid, uuid, text, jsonb, text, text, text) from public, anon;
grant execute on function public.group_task_add_member(uuid, uuid, text, jsonb, text, text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.group_task_set_member_status(p_member_id uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := public.get_employee_id();
  v_member public.committee_task_members;
  v_task public.committee_tasks;
  v_all_done boolean;
  v_moved_to text;
begin
  if p_status is null or p_status not in ('PENDING', 'DONE') then
    raise exception 'A part is either pending or done.' using errcode = '22023';
  end if;
  select t.* into v_task
    from public.committee_tasks t
   where t.id = (select m.committee_task_id from public.committee_task_members m where m.id = p_member_id)
     for update;
  -- Read after the lock, so a member taken off a moment ago is not marked.
  select * into v_member from public.committee_task_members where id = p_member_id;
  if v_task.id is null or v_member.id is null then
    raise exception 'This part is no longer on the Group Task.' using errcode = 'P0002';
  end if;
  if v_me is null or (v_member.employee_id <> v_me and v_task.created_by <> v_me) then
    raise exception 'Unauthorized to update this task' using errcode = '42501';
  end if;
  if v_task.status not in ('ACTIVE', 'AWAITING_EVALUATION') then
    raise exception 'This Group Task is no longer open for work, so this part can''t be changed.' using errcode = 'P0001';
  end if;
  if v_member.status = p_status then
    return jsonb_build_object('changed', false, 'moved_to', null);
  end if;

  update public.committee_task_members set status = p_status where id = p_member_id;

  -- A task from before this flow is only ever moved by hand. One sent by hand has members who are not done, so
  -- another one finishing must not pull it back; only taking a finished part back does.
  if v_task.auto_evaluation then
    select bool_and(m.status = 'DONE') into v_all_done
      from public.committee_task_members m where m.committee_task_id = v_task.id;
    if v_all_done and v_task.status = 'ACTIVE' then
      update public.committee_tasks
         set status = 'AWAITING_EVALUATION', awaiting_evaluation_at = now(), evaluation_reminders_sent = 0
       where id = v_task.id;
      v_moved_to := 'AWAITING_EVALUATION';
    elsif not v_all_done and v_task.status = 'AWAITING_EVALUATION' and p_status = 'PENDING' then
      update public.committee_tasks
         set status = 'ACTIVE', awaiting_evaluation_at = null, evaluation_reminders_sent = 0
       where id = v_task.id;
      v_moved_to := 'ACTIVE';
    end if;
  end if;

  return jsonb_build_object('changed', true, 'moved_to', v_moved_to);
end;
$function$;

revoke all on function public.group_task_set_member_status(uuid, text) from public, anon;
grant execute on function public.group_task_set_member_status(uuid, text) to authenticated;

CREATE OR REPLACE FUNCTION public.group_task_remove_member(p_group_task_id uuid, p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_task public.committee_tasks;
  v_gone uuid;
  v_moved_to text;
begin
  -- Empty for someone who may remove members but not change the task itself (HR, on a task waiting for them): the
  -- delete rule below still decides, and such a task has no status to move.
  select * into v_task from public.committee_tasks where id = p_group_task_id for update;
  if v_task.status in ('CANCELLED', 'ON_HOLD') then
    raise exception 'This Group Task is cancelled or on hold, so its members can''t be changed.' using errcode = 'P0001';
  end if;

  delete from public.committee_task_members
   where id = p_member_id and committee_task_id = p_group_task_id
  returning id into v_gone;
  if v_gone is null then
    raise exception 'This member wasn''t removed. They may already be off the task, or you don''t have permission to remove them.'
      using errcode = 'P0001';
  end if;

  -- The people left may all be done already.
  if v_task.auto_evaluation and v_task.status = 'ACTIVE'
     and (select count(*) > 0 and bool_and(m.status = 'DONE')
            from public.committee_task_members m where m.committee_task_id = p_group_task_id) then
    update public.committee_tasks
       set status = 'AWAITING_EVALUATION', awaiting_evaluation_at = now(), evaluation_reminders_sent = 0
     where id = p_group_task_id;
    -- Someone who took themselves off may no longer reach the task, and then it did not move.
    if found then v_moved_to := 'AWAITING_EVALUATION'; end if;
  end if;

  return jsonb_build_object('moved_to', v_moved_to);
end;
$function$;

revoke all on function public.group_task_remove_member(uuid, uuid) from public, anon;
grant execute on function public.group_task_remove_member(uuid, uuid) to authenticated;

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
  -- >>> TYPE BRANCH: group_task (#1522). Lock the Group Task before the Approval, the order a member change (and Observe after it) takes.
  if p_type = 'group_task' then
    perform 1 from public.committee_tasks where id = p_record for update;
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
  -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
  if p_type = 'commission_release' then
    perform public._approval_commission_release_before_answer(p_record, p_actor, p_detail->>'fingerprint');
  end if;

  -- >>> TYPE BRANCH: negligence_case (#1909). Logic lives in _approval_negligence_case_*.
  if p_type = 'negligence_case' then
    perform public._approval_negligence_case_before_answer(p_record, p_actor, p_step);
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
      -- >>> TYPE BRANCH: commission_release (#1901). The first yes is on the release's history too (ADR 0061).
      if p_type = 'commission_release' then
        perform public._approval_commission_release_log_yes(p_record, p_actor);
      end if;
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
  -- >>> TYPE BRANCH: negligence_case (#1909). The second Final Approver sends a decision back to the first the same way.
  if p_type in ('ipas_filing', 'negligence_case') and p_answer = 'returned' then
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
  -- >>> TYPE BRANCH: negligence_case (#1909). What was decided says what follows: the second Final Approver, back to the first, or closed.
  if p_type = 'negligence_case' then
    v_desc := public._approval_describe(p_type, p_record);
    v_new_state := v_desc->>'state';
    v_next := (select (s->>'position')::integer from public.approvals a cross join lateral jsonb_array_elements(a.steps) s
                where a.id = v_id and v_new_state = 'waiting' and s->>'key' = v_desc->>'current');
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
