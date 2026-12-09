-- ============================================================================
-- #1520 (spec #1508, ADR 0057): Transmittal checks in the approval engine.
--   Type    transmittal. The record id is the Transmittal's own id; one Approval per slip, opened when the slip is submitted
--           (a draft is not an Approval). Nothing changes while the type is Off; Silent only follows real answers.
--   Steps   1 Warehouse checking, 2 Releasing, 3 Technical inspection, 4 Check by, 5 Check by (second signer). The steps a slip
--           does not use are left out when its Approval opens (Describe says which). Every step is locked: none can be turned
--           off. Warehouse checking and Releasing are asked of the Warehouse list, Technical inspection of the Technical list,
--           the two Check by steps of the Check by list: never the preparer, and the second never the first signer.
--           Releasing on a Warehouse-only slip is optional and stays on the old path (it is not a step there).
--   Answers Sign (stage steps: with the other signatory, remarks and the no-pictures reason as detail) and Check by (the first
--           free slot, or the slot an old copy asks for). The co-signer's Confirm or Decline is kept beside the signature as an
--           engine answer under the step key cosign:<stage>; a Decline needs a reason. It never moves the Approval. GC / NA
--           ratings stay on the lines and are not Approvals; an NA never blocks closing.
--   Apply   Runs today's own rules: private cores of transmittal_complete_stage, transmittal_check,
--           transmittal_confirm_signature and transmittal_undo_signature (the old bodies with the actor handed in), so every
--           refusal, history event, cleared signature and the print come out as today.
--   Undo    Take back goes through the core of transmittal_undo_signature (cleared signatures are kept). The old undo and quick
--           undo functions stay as they are: Observe puts the Approval back in step. Check by is taken back latest first when
--           both are signed.
--   Notices Once Live the engine sends "needs your approval" and "answered". A stage signature's notices (the next step's people,
--           the co-signer, NA) are held for the quick-undo window in transmittal_pending_notices, so a quick undo tells nobody.
--   Old     transmittal_complete_stage, transmittal_check, transmittal_confirm_signature and transmittal_submit hand over once
--           Live, return what they return today and leave out the notices the engine sends.
-- Shared part functions carry the "TYPE BRANCH: transmittal (#1520)" on top of the latest definitions (20270102115000).
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values ('transmittal', 'purchasing', 'Transmittal', 'off', false, true, 'TRANSMITTAL_APPROVAL', true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked, decline_advances)
values
  ('transmittal', 'warehouse_checking', 1, 'Warehouse checking', 'list', 'transmittal_warehouse', array['approved'], 1, true, true, false),
  ('transmittal', 'warehouse_releasing', 2, 'Releasing', 'list', 'transmittal_warehouse', array['approved'], 1, true, true, false),
  ('transmittal', 'technical_inspection', 3, 'Technical inspection', 'list', 'transmittal_technical', array['approved'], 1, true, true, false),
  ('transmittal', 'check_by_first', 4, 'Check by', 'list', 'transmittal_check_by', array['approved'], 1, true, true, false),
  ('transmittal', 'check_by_second', 5, 'Check by, second signer', 'list', 'transmittal_check_by', array['approved'], 1, true, true, false)
on conflict (type_key, key) do nothing;


-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create or replace function public._approval_transmittal_lock(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  perform 1 from public.transmittals where id = p_record for update;
end;
$$;
revoke all on function public._approval_transmittal_lock(uuid) from public, anon, authenticated;

-- The slip is submitted and is at this stage now: the answer is the engine's to take (Live).
create or replace function public._approval_transmittal_handles(p_record uuid, p_stage text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the engine).
  select p_stage in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection')
     and exists (select 1 from public.transmittals t where t.id = p_record and t.submitted_at is not null and t.state = p_stage);
$$;
revoke all on function public._approval_transmittal_handles(uuid, text) from public, anon, authenticated;

-- Whoever may sign the step may undo it (the Check by list: never the preparer), as the old undo asks.
create or replace function public._approval_transmittal_may_undo(p_type text, p_step jsonb, p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_type = 'transmittal' and p_actor is not null
     and exists (
       select 1 from public.ipas_signer_lists l
         join public.employees e on e.id = l.employee_id
        where l.list_key = p_step->>'who_ref' and l.employee_id = p_actor and not coalesce(e.is_deleted, false)
          and (p_step->>'who_ref' <> 'transmittal_check_by'
               or not exists (select 1 from public.transmittals t where t.id = p_record and t.prepared_by = p_actor)));
$$;
revoke all on function public._approval_transmittal_may_undo(text, jsonb, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who is asked: the step's list; Check by never the preparer, and never someone who already signed it
-- ---------------------------------------------------------------------------
create or replace function public._approval_transmittal_step_people(p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  return query
    select distinct l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = p_step->>'who_ref' and not coalesce(e.is_deleted, false)
       and (p_step->>'who_ref' <> 'transmittal_check_by'
            or not exists (select 1 from public.transmittals t
                            where t.id = p_record
                              and (l.employee_id = t.prepared_by
                                   or l.employee_id = t.check_by_first_id
                                   or l.employee_id = t.check_by_second_id)));
end;
$$;
revoke all on function public._approval_transmittal_step_people(jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_transmittal_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_actor is null then
    return false;
  end if;
  return exists (
    select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = p_step->>'who_ref' and l.employee_id = p_actor and not coalesce(e.is_deleted, false)
       and (p_step->>'who_ref' <> 'transmittal_check_by'
            or not exists (select 1 from public.transmittals t
                            where t.id = p_record
                              and (p_actor = t.prepared_by
                                   or p_actor = t.check_by_first_id
                                   or p_actor = t.check_by_second_id))));
end;
$$;
revoke all on function public._approval_transmittal_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Describe, Card, records, old waiting
-- ---------------------------------------------------------------------------
create or replace function public._approval_transmittal_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  t public.transmittals;
  s record;
  c record;
  v_state text;
  v_skip jsonb;
  v_cur text;
  v_answers jsonb := '[]'::jsonb;
  v_by uuid;
  v_at timestamptz;
  n integer := 0;
begin
  select * into t from public.transmittals where id = p_record;
  -- A draft is not an Approval yet.
  if t.id is null or t.submitted_at is null then
    return null;
  end if;
  v_state := case t.state when 'closed' then 'approved' when 'cancelled' then 'cancelled' else 'waiting' end;
  -- The steps this slip does not use.
  select coalesce(jsonb_agg(k), '[]'::jsonb) into v_skip
    from unnest(array[
      case when not t.check_warehouse then 'warehouse_checking' end,
      case when not (t.check_warehouse and t.check_technical) then 'warehouse_releasing' end,
      case when not t.check_technical then 'technical_inspection' end
    ]) k
   where k is not null;
  v_cur := case t.state
             when 'warehouse_checking' then 'warehouse_checking'
             when 'warehouse_releasing' then 'warehouse_releasing'
             when 'technical_inspection' then 'technical_inspection'
             when 'closed' then 'check_by_second'
             else case when t.check_by_first_id is null and t.check_by_second_id is null then 'check_by_first' else 'check_by_second' end
           end;

  for s in
    select st.stage, st.completed_by, st.completed_at from public.transmittal_stages st
     where st.transmittal_id = p_record and st.completed_at is not null and not (v_skip ? st.stage)
     order by st.completed_at
  loop
    v_answers := v_answers || jsonb_build_array(jsonb_build_object(
      'step', s.stage, 'answer', 'approved', 'by', s.completed_by, 'at', s.completed_at, 'detail', '{}'::jsonb));
  end loop;
  -- The two Check by signatures, in the order they were given.
  for c in
    select v.sig_id, v.sig_at from (values (t.check_by_first_id, t.check_by_first_at, 1), (t.check_by_second_id, t.check_by_second_at, 2)) v(sig_id, sig_at, slot_no)
     where v.sig_id is not null
     order by v.sig_at, v.slot_no
  loop
    n := n + 1;
    v_answers := v_answers || jsonb_build_array(jsonb_build_object(
      'step', case n when 1 then 'check_by_first' else 'check_by_second' end,
      'answer', 'approved', 'by', c.sig_id, 'at', c.sig_at, 'detail', '{}'::jsonb));
    v_by := c.sig_id;
    v_at := c.sig_at;
  end loop;

  return jsonb_build_object(
    'state', v_state,
    'by', case when v_state = 'approved' then v_by end,
    'at', case when v_state = 'approved' then coalesce(t.closed_at, v_at) end,
    'reason', null,
    'opener', t.prepared_by,
    'notify', jsonb_build_array(t.prepared_by),
    'current', v_cur,
    'skip', v_skip,
    'answers', case when v_state = 'cancelled' then null else v_answers end
  );
end;
$$;
revoke all on function public._approval_transmittal_describe(uuid) from public, anon, authenticated;

create or replace function public._approval_transmittal_card(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  t public.transmittals;
  v_name text;
  v_word text;
  v_at timestamptz;
begin
  select * into t from public.transmittals where id = p_record;
  if t.id is null then
    return null;
  end if;
  select e.name into v_name from public.employees e where e.id = t.prepared_by;
  v_word := case t.state
              when 'warehouse_checking' then 'Warehouse checking'
              when 'warehouse_releasing' then 'releasing'
              when 'technical_inspection' then 'Technical inspection'
              when 'awaiting_check' then 'Check by'
            end;
  -- The clock runs from when the slip last moved: its submit or its latest signature.
  v_at := greatest(t.submitted_at,
                   (select max(st.completed_at) from public.transmittal_stages st where st.transmittal_id = p_record),
                   t.check_by_first_at, t.check_by_second_at);
  return jsonb_build_object(
    'noun', 'Transmittal',
    'ref', t.number,
    'title', t.number,
    'person_id', t.prepared_by,
    'person_name', v_name,
    'summary', left(t.number || coalesce(' is ready for ' || v_word, ''), 280),
    'opened_at', coalesce(v_at, t.created_at),
    'listable', t.submitted_at is not null and t.state in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection', 'awaiting_check')
  );
end;
$$;
revoke all on function public._approval_transmittal_card(uuid) from public, anon, authenticated;

create or replace function public._approval_transmittal_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the engine).
  select t.id from public.transmittals t where t.submitted_at is not null;
$$;
revoke all on function public._approval_transmittal_records() from public, anon, authenticated;

-- What the old screens ask of each person, for the agreement check: the list of the stage the slip is at; Check by the same
-- list, never the preparer and never someone who already signed.
create or replace function public._approval_transmittal_old_waiting()
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
begin
  return query
    select distinct l.employee_id, t.id
      from public.transmittals t
      join public.ipas_signer_lists l
        on l.list_key = case t.state when 'technical_inspection' then 'transmittal_technical'
                                     when 'awaiting_check' then 'transmittal_check_by'
                                     else 'transmittal_warehouse' end
      join public.employees e on e.id = l.employee_id
     where t.submitted_at is not null
       and t.state in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection', 'awaiting_check')
       and not coalesce(e.is_deleted, false)
       and (t.state <> 'awaiting_check'
            or (l.employee_id <> t.prepared_by
                and l.employee_id is distinct from t.check_by_first_id
                and l.employee_id is distinct from t.check_by_second_id));
end;
$$;
revoke all on function public._approval_transmittal_old_waiting() from public, anon, authenticated;

create or replace function public._approval_transmittal_stage_taken(p_record uuid, p_stage text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the engine).
  select exists (
    select 1 from public.transmittals t
     where t.id = p_record and t.submitted_at is not null
       and case p_stage when 'warehouse_checking' then t.check_warehouse
                        when 'warehouse_releasing' then t.check_warehouse and t.check_technical
                        when 'technical_inspection' then t.check_technical
                        else false end);
$$;
revoke all on function public._approval_transmittal_stage_taken(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Apply: today's sign, Check by and undo, with the actor handed in. The result the old function returns is kept for it.
-- ---------------------------------------------------------------------------
create or replace function public._approval_transmittal_apply(
  p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_t public.transmittals;
  v_res jsonb;
  v_slot integer;
  v_signer uuid;
begin
  -- The slip first, as today's functions lock it (the answer already holds it).
  perform public._approval_transmittal_lock(p_record);
  select * into v_t from public.transmittals where id = p_record;

  if p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
    if p_answer = 'approved' then
      v_res := public._transmittal_complete_stage_core(
        p_actor, p_record, p_step,
        nullif(p_detail->>'other_signer_id', '')::uuid, p_detail->>'other_signer_name',
        p_detail->>'remarks', p_detail->>'no_pictures_reason',
        coalesce((p_detail->>'sign_as_second')::boolean, false));
    elsif p_answer = 'taken_back' then
      v_res := public._transmittal_undo_signature_core(p_actor, p_record, 'stage', p_reason, p_step, null);
      -- The co-signer's answer belonged to the signature that was undone.
      update public.approval_answers n
         set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'stage undone'
       where n.step_key = 'cosign:' || p_step and n.cleared_at is null
         and n.approval_id in (select a.id from public.approvals a where a.type_key = 'transmittal' and a.record_id = p_record);
    else
      raise exception 'This Transmittal step cannot be answered with %.', p_answer using errcode = '22023';
    end if;
  elsif p_step in ('check_by_first', 'check_by_second') then
    if p_answer = 'approved' then
      -- The first free slot, or the one an old copy of the app asked for.
      v_slot := coalesce(nullif(p_detail->>'slot', '')::integer, case when v_t.check_by_first_id is null then 1 else 2 end);
      v_res := public._transmittal_check_core(p_actor, p_record, v_slot);
    elsif p_answer = 'taken_back' then
      if p_step = 'check_by_first' and v_t.check_by_first_id is not null and v_t.check_by_second_id is not null then
        raise exception 'Undo the second Check by first.' using errcode = '22023';
      end if;
      select n.answered_by into v_signer
        from public.approval_answers n
        join public.approvals a on a.id = n.approval_id
       where a.type_key = 'transmittal' and a.record_id = p_record and n.step_key = p_step and n.cleared_at is null
       order by a.round desc, n.answered_at desc, n.id desc limit 1;
      v_slot := case when v_signer is not null and v_signer = v_t.check_by_first_id then 1
                     when v_signer is not null and v_signer = v_t.check_by_second_id then 2
                     when v_t.check_by_second_id is not null then 2
                     else 1 end;
      v_res := public._transmittal_undo_signature_core(p_actor, p_record, 'check_by', p_reason, null, v_slot);
    else
      raise exception 'This Transmittal step cannot be answered with %.', p_answer using errcode = '22023';
    end if;
  else
    raise exception 'This Transmittal step cannot be answered here.' using errcode = '22023';
  end if;
  perform set_config('approval.transmittal_result', coalesce(v_res::text, ''), true);
end;
$$;
revoke all on function public._approval_transmittal_apply(uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- The notices a stage signature owes, held for the quick-undo window (as transmittal_hold_notices holds them today): the
-- next step's people ("needs your approval"), the co-signer, and the NA lines' people. A quick undo cancels them.
create or replace function public._approval_transmittal_hold(p_approval uuid, p_record uuid, p_stage text)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_a public.approvals;
  v_t public.transmittals;
  v_st public.transmittal_stages;
  v_type public.approval_types;
  v_card jsonb;
  v_notices jsonb := '[]'::jsonb;
  v_other uuid;
  v_na integer := 0;
begin
  select * into v_a from public.approvals where id = p_approval;
  select * into v_t from public.transmittals where id = p_record;
  select * into v_st from public.transmittal_stages s where s.transmittal_id = p_record and s.stage = p_stage;
  if v_st.completed_at is null then
    return;
  end if;
  select * into v_type from public.approval_types where key = 'transmittal';
  v_card := public._approval_card('transmittal', p_record);

  if v_a.state = 'waiting' then
    v_notices := coalesce((
      select jsonb_agg(jsonb_build_object(
               'recipient_id', p.id,
               'type', v_type.notify_base || '_NEEDED',
               'title', 'A ' || coalesce(v_card->>'noun', v_type.label) || ' needs your approval',
               'message', left(coalesce(v_card->>'summary', v_type.label), 280),
               'reference_id', p_record::text))
        from (select distinct x as id from public._approval_step_people(v_a.steps -> (v_a.current_step - 1), p_record) x) p
       where p.id is distinct from v_a.opened_by
    ), '[]'::jsonb);
  end if;

  -- The registered co-signer who still has to confirm.
  v_other := case
    when v_st.first_confirmed is false then v_st.first_signer_id
    when v_st.second_confirmed is false then v_st.second_signer_id
  end;
  if v_other is not null and v_other <> v_st.completed_by then
    v_notices := v_notices || jsonb_build_array(jsonb_build_object(
      'recipient_id', v_other,
      'type', 'TRANSMITTAL_CONFIRM_SIGNATURE',
      'title', 'Confirm your signature on ' || v_t.number,
      'message', 'You are the second signatory on ' || v_t.number || '. Confirm or decline it.',
      'reference_id', p_record::text));
  end if;

  -- NA lines: the preparer and the Check by list hear of them.
  if p_stage = 'warehouse_checking' then
    select count(*) into v_na from public.transmittal_lines l where l.transmittal_id = p_record and l.wh_rating = 'na';
  elsif p_stage = 'technical_inspection' then
    select count(*) into v_na from public.transmittal_lines l where l.transmittal_id = p_record and l.tech_rating = 'na';
  end if;
  if v_na > 0 then
    v_notices := v_notices || coalesce((
      select jsonb_agg(jsonb_build_object(
               'recipient_id', r.u,
               'type', 'TRANSMITTAL_NA_RAISED',
               'title', v_t.number || ' has NA lines',
               'message', v_t.number || ' was checked with ' || v_na || ' line' || case when v_na = 1 then '' else 's' end || ' rated NA.',
               'reference_id', p_record::text))
        from (
          select v_t.prepared_by as u
          union
          select l.employee_id from public.ipas_signer_lists l
            join public.employees e on e.id = l.employee_id
           where l.list_key = 'transmittal_check_by' and not coalesce(e.is_deleted, false)
        ) r
       where r.u is not null
    ), '[]'::jsonb);
  end if;

  insert into public.transmittal_pending_notices (transmittal_id, stage_id, signer_id, signed_at, notices, due_at)
  values (p_record, v_st.id, v_st.completed_by, v_st.completed_at, v_notices, v_st.completed_at + public.transmittal_quick_undo_window())
  on conflict (stage_id, signed_at) do nothing;
end;
$$;
revoke all on function public._approval_transmittal_hold(uuid, uuid, text) from public, anon, authenticated;

-- The co-signer's Confirm or Decline (a Decline needs a reason, asked before this runs). It runs the stage's own rule and is kept
-- beside the signature; it never moves the Approval.
create or replace function public._approval_transmittal_cosign(
  p_actor uuid, p_record uuid, p_step text, p_answer text, p_reason text, p_seen_state text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_stage public.transmittal_stages;
  v_id uuid;
  v_a public.approvals;
  v_res jsonb;
  v_number text;
begin
  if p_step not in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
    raise exception 'approval_answer: only a signed stage is confirmed or declined' using errcode = '22023';
  end if;
  if p_answer not in ('approved', 'declined') then
    raise exception 'approval_answer: the co-signer confirms or declines' using errcode = '22023';
  end if;
  perform public._approval_transmittal_lock(p_record);
  select * into v_stage from public.transmittal_stages s where s.transmittal_id = p_record and s.stage = p_step;
  if v_stage.id is null then
    raise exception 'approval_answer: that stage doesn''t exist' using errcode = '22023';
  end if;
  v_id := public._approval_ensure('transmittal', p_record);
  if v_id is null then
    raise exception 'approval_answer: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;
  select * into v_a from public.approvals where id = v_id for update;
  if p_seen_state is not null and v_a.state is distinct from p_seen_state then
    raise exception 'approval_answer: someone already answered this; reload to see it' using errcode = 'AP409';
  end if;

  perform set_config('approval.engine', 'on', true);
  v_res := public._transmittal_confirm_signature_core(p_actor, v_stage.id, p_answer = 'approved');
  perform set_config('approval.engine', 'off', true);

  update public.approval_answers
     set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'changed'
   where approval_id = v_id and step_key = 'cosign:' || p_step and answered_by = p_actor and cleared_at is null;
  insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
  values (v_id, 'cosign:' || p_step, p_actor, p_answer, p_reason, jsonb_build_object('cosign', true));

  -- The person who signed hears a decline, with its reason.
  if p_answer = 'declined' and v_stage.completed_by is not null and v_stage.completed_by <> p_actor then
    select t.number into v_number from public.transmittals t where t.id = p_record;
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    values (v_stage.completed_by, p_actor, 'TRANSMITTAL_APPROVAL_ANSWERED',
            'Transmittal signature declined',
            left(coalesce(v_number, 'A Transmittal') || ': ' || p_reason, 280), p_record::text);
  end if;

  perform set_config('approval.transmittal_result', (v_res || jsonb_build_object('notify_id', null))::text, true);
  return public._approval_read(v_id, p_actor);
end;
$$;
revoke all on function public._approval_transmittal_cosign(uuid, uuid, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Observe: the slip submitted, signed, checked, undone or cancelled on the old path; a co-signer's answer on the old path
-- ---------------------------------------------------------------------------
create or replace function public._approval_transmittal_observe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('transmittal');
  v_a public.approvals;
begin
  if v_mode = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'transmittal' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- Submitting opens the Approval. Live tells the first step's list; Silent opens it with no bell.
      perform public._approval_ensure('transmittal', new.id, v_mode = 'live' and old.state = 'draft');
      return null;
    end if;
    perform public._approval_reconcile(v_a.id, 'transmittal', new.id);
    -- A co-signer's answer belongs to a signature: gone with it.
    update public.approval_answers n
       set cleared_at = now(), cleared_reason = 'stage undone on the old path'
     where n.approval_id = v_a.id and n.step_key like 'cosign:%' and n.cleared_at is null
       and not exists (select 1 from public.transmittal_stages s
                        where s.transmittal_id = new.id and 'cosign:' || s.stage = n.step_key and s.completed_at is not null);
  exception when others then
    perform public._approval_log_error('transmittal', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_transmittal_observe() from public, anon, authenticated;

create or replace function public._approval_transmittal_observe_cosign()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_id uuid;
  v_declined boolean;
begin
  if public._approval_mode('transmittal') = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on'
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
    update public.approval_answers
       set cleared_at = now(), cleared_by = v_actor, cleared_reason = 'changed on the old path'
     where approval_id = v_id and step_key = 'cosign:' || new.stage and answered_by = v_actor and cleared_at is null;
    insert into public.approval_answers (approval_id, step_key, answered_by, answer, detail)
    values (v_id, 'cosign:' || new.stage, v_actor, case when v_declined then 'declined' else 'approved' end,
            jsonb_build_object('cosign', true, 'via', 'old path'));
  exception when others then
    perform public._approval_log_error('transmittal', new.transmittal_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_transmittal_observe_cosign() from public, anon, authenticated;

drop trigger if exists transmittals_approval_observe on public.transmittals;
create trigger transmittals_approval_observe after update on public.transmittals
  for each row
  when (old.state is distinct from new.state
        or old.check_by_first_id is distinct from new.check_by_first_id
        or old.check_by_second_id is distinct from new.check_by_second_id)
  execute function public._approval_transmittal_observe();
drop trigger if exists transmittal_stages_approval_observe on public.transmittal_stages;
create trigger transmittal_stages_approval_observe after update on public.transmittal_stages
  for each row
  when (old.first_confirmed is distinct from new.first_confirmed
        or old.first_signature_declined is distinct from new.first_signature_declined
        or old.second_confirmed is distinct from new.second_confirmed
        or old.second_signature_declined is distinct from new.second_signature_declined)
  execute function public._approval_transmittal_observe_cosign();

-- ---------------------------------------------------------------------------
-- The cores: today's functions (20270101 and later bodies), with the person who acts handed in
-- ---------------------------------------------------------------------------
-- Is this person on the list? The old transmittal_on_list asks it of whoever is signed in, which looks the caller up
-- again; the cores already hold the actor, so they ask about that person and read nothing twice.
create or replace function public._transmittal_actor_on_list(p_actor uuid, p_list_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the cores).
  select exists (
    select 1
      from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = p_list_key
       and l.employee_id = p_actor
       and not coalesce(e.is_deleted, false)
  );
$$;
revoke all on function public._transmittal_actor_on_list(uuid, text) from public, anon, authenticated;

create or replace function public._transmittal_complete_stage_core(p_actor uuid, p_transmittal_id uuid, p_stage text, p_other_signer_id uuid, p_other_signer_name text, p_remarks text, p_no_pictures_reason text, p_sign_as_second boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine and transmittal_complete_stage).
declare
  v_actor uuid := p_actor;
  v_row public.transmittals;
  v_stage public.transmittal_stages;
  v_other_name text;
  v_reason text := nullif(btrim(coalesce(p_no_pictures_reason, '')), '');
  v_remarks text := nullif(btrim(coalesce(p_remarks, '')), '');
  v_unrated int;
  v_na int := 0;
  v_pictures int;
  v_next_state text;
  v_next_list text := null;
  v_next_ids jsonb := '[]'::jsonb;
  v_na_ids uuid[] := '{}';
  v_tech boolean := p_stage = 'technical_inspection';
  v_as_second boolean := coalesce(p_sign_as_second, false);
  v_actor_name text;
begin
  if v_actor is null then
    raise exception 'transmittal_complete_stage: not signed in' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_complete_stage: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if v_row.state in ('closed', 'cancelled') then
    raise exception 'transmittal_complete_stage: % is %', v_row.number, v_row.state using errcode = '42501';
  end if;
  if p_stage not in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
    raise exception 'transmittal_complete_stage: the stage is Warehouse checking, releasing or Technical inspection'
      using errcode = '22023';
  end if;
  if v_tech then
    if not public._transmittal_actor_on_list(v_actor, 'transmittal_technical') then
      raise exception 'transmittal_complete_stage: only the Technical list signs Technical inspection' using errcode = '42501';
    end if;
  elsif not public._transmittal_actor_on_list(v_actor, 'transmittal_warehouse') then
    raise exception 'transmittal_complete_stage: only the Warehouse list signs the Warehouse stages' using errcode = '42501';
  end if;

  select * into v_stage from public.transmittal_stages s
   where s.transmittal_id = p_transmittal_id and s.stage = p_stage
   for update;
  if not found then
    if p_stage = 'warehouse_releasing' and not v_row.check_technical then
      insert into public.transmittal_stages (transmittal_id, stage)
      values (p_transmittal_id, p_stage)
      returning * into v_stage;
    else
      raise exception 'transmittal_complete_stage: % has no % stage', v_row.number, p_stage using errcode = '22023';
    end if;
  end if;

  if v_stage.completed_at is not null then
    raise exception 'transmittal_complete_stage: the % stage of % is already signed', p_stage, v_row.number
      using errcode = '42501';
  end if;
  if p_stage = 'warehouse_checking' and v_row.state <> 'warehouse_checking' then
    raise exception 'transmittal_complete_stage: Warehouse checking is not open on %', v_row.number using errcode = '42501';
  end if;
  if p_stage = 'warehouse_releasing' and v_row.check_technical and v_row.state <> 'warehouse_releasing' then
    raise exception 'transmittal_complete_stage: releasing is not open on %', v_row.number using errcode = '42501';
  end if;
  if v_tech and v_row.state <> 'technical_inspection' then
    raise exception 'transmittal_complete_stage: Technical inspection is not open on %', v_row.number using errcode = '42501';
  end if;

  -- Releasing's caller is Released by: Received by is the receiving side.
  if v_as_second and p_stage = 'warehouse_releasing' then
    raise exception 'transmittal_complete_stage: the Warehouse signs releasing as Released by' using errcode = '22023';
  end if;

  -- The other signatory.
  if p_stage = 'warehouse_checking' then
    if p_other_signer_id is null or not exists (
         select 1 from public.ipas_signer_lists l
          where l.list_key = 'transmittal_warehouse' and l.employee_id = p_other_signer_id
       ) then
      raise exception 'transmittal_complete_stage: name the other signatory from the Warehouse list' using errcode = '22023';
    end if;
  elsif v_tech or v_row.check_technical then
    if p_other_signer_id is null or not exists (
         select 1 from public.ipas_signer_lists l
          where l.list_key = 'transmittal_technical' and l.employee_id = p_other_signer_id
       ) then
      raise exception 'transmittal_complete_stage: the other signatory is on the Technical list' using errcode = '22023';
    end if;
  end if;

  if p_other_signer_id is not null then
    select e.name into v_other_name from public.employees e where e.id = p_other_signer_id;
    if not found then
      raise exception 'transmittal_complete_stage: that signatory doesn''t exist' using errcode = '22023';
    end if;
  else
    v_other_name := nullif(btrim(coalesce(p_other_signer_name, '')), '');
  end if;
  if v_other_name is null then
    raise exception 'transmittal_complete_stage: name who signs with you' using errcode = '22023';
  end if;

  select e.name into v_actor_name from public.employees e where e.id = v_actor;

  select count(*) into v_pictures from public.pms_evidence e
   where e.record_type = 'transmittal_stage' and e.record_id = v_stage.id;

  if p_stage = 'warehouse_checking' then
    select count(*) into v_unrated from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and (l.wh_rating is null or l.wh_in_charge_id is null);
    if v_unrated > 0 then
      raise exception 'transmittal_complete_stage: % line(s) of % still need a GC or NA rating',
        v_unrated, v_row.number using errcode = '22023';
    end if;
  elsif v_tech then
    select count(*) into v_unrated from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and (l.tech_rating is null or l.tech_in_charge_id is null);
    if v_unrated > 0 then
      raise exception 'transmittal_complete_stage: % line(s) of % still need a GC or NA rating from Technical',
        v_unrated, v_row.number using errcode = '22023';
    end if;
  end if;

  -- Every stage: "Provided Pictures & Videos" is No only with a reason (spec #251).
  if v_pictures = 0 and v_reason is null then
    raise exception 'transmittal_complete_stage: attach a picture or video, or give the reason none' using errcode = '22023';
  end if;

  if p_stage = 'warehouse_checking' then
    select count(*) into v_na from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and l.wh_rating = 'na';
  elsif v_tech then
    select count(*) into v_na from public.transmittal_lines l
     where l.transmittal_id = p_transmittal_id and l.tech_rating = 'na';
  end if;

  update public.transmittal_stages
     set remarks = v_remarks,
         no_pictures_reason = case when v_pictures > 0 then null else v_reason end,
         completed_by = v_actor,
         completed_at = now(),
         first_signer_id = case when v_as_second then p_other_signer_id else v_actor end,
         first_signed_at = now(),
         first_confirmed = not v_as_second,
         second_signer_id = case when v_as_second then v_actor else p_other_signer_id end,
         second_signer_name = case when v_as_second then v_actor_name else v_other_name end,
         second_signed_at = now(),
         second_confirmed = v_as_second
   where id = v_stage.id;

  -- Advance the slip.
  if p_stage = 'warehouse_checking' then
    if v_row.check_technical then
      v_next_state := 'warehouse_releasing';
      v_next_list := 'transmittal_warehouse';
    else
      v_next_state := 'awaiting_check';
      v_next_list := 'transmittal_check_by';
    end if;
  elsif v_tech then
    v_next_state := 'awaiting_check';
    v_next_list := 'transmittal_check_by';
  elsif v_row.check_technical then
    v_next_state := 'technical_inspection';
    v_next_list := 'transmittal_technical';
  else
    v_next_state := v_row.state;
  end if;

  if v_next_state is distinct from v_row.state then
    update public.transmittals set state = v_next_state where id = p_transmittal_id;
  end if;

  if v_next_list is not null then
    v_next_ids := public._transmittal_list_ids(v_next_list);
  end if;

  if v_na > 0 then
    v_na_ids := array(
      select distinct u from unnest(
        array_cat(
          array[v_row.prepared_by],
          array(
            select l.employee_id from public.ipas_signer_lists l
              join public.employees e on e.id = l.employee_id
             where l.list_key = 'transmittal_check_by' and not coalesce(e.is_deleted, false)
          )
        )
      ) as u
    );
  end if;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'stage_signed', jsonb_build_object(
    'number', v_row.number,
    'stage', p_stage,
    'state_to', v_next_state,
    'na_count', v_na,
    'other_signer', v_other_name
  ));

  return jsonb_build_object(
    'id', p_transmittal_id,
    'number', v_row.number,
    'stage', p_stage,
    'state', v_next_state,
    'na_count', v_na,
    'notify_next_list', v_next_list,
    'notify_next_ids', v_next_ids,
    'notify_confirm_id', p_other_signer_id,
    'notify_na_ids', case when v_na > 0 then to_jsonb(v_na_ids) else '[]'::jsonb end
  );
end;
$$;
revoke all on function public._transmittal_complete_stage_core(uuid, uuid, text, uuid, text, text, text, boolean) from public, anon, authenticated;

create or replace function public._transmittal_check_core(p_actor uuid, p_transmittal_id uuid, p_slot integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine and transmittal_check).
declare
  v_actor uuid := p_actor;
  v_row public.transmittals;
  v_open_stages int;
  v_po_lines int;
  v_closed boolean := false;
begin
  if v_actor is null then
    raise exception 'transmittal_check: not signed in' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_check: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not public._transmittal_actor_on_list(v_actor, 'transmittal_check_by') then
    raise exception 'transmittal_check: only the Check by list signs a Transmittal' using errcode = '42501';
  end if;
  if p_slot is null or p_slot not in (1, 2) then
    raise exception 'transmittal_check: the slot is 1 or 2' using errcode = '22023';
  end if;
  if v_row.state <> 'awaiting_check' then
    raise exception 'transmittal_check: % is %, not awaiting Check by', v_row.number, v_row.state using errcode = '42501';
  end if;
  if v_row.prepared_by = v_actor then
    raise exception 'transmittal_check: the preparer can''t check their own slip' using errcode = '42501';
  end if;

  if p_slot = 1 and v_row.check_by_first_id is not null
     or p_slot = 2 and v_row.check_by_second_id is not null then
    raise exception 'transmittal_check: that Check by slot is signed already' using errcode = '22023';
  end if;
  if (v_row.check_by_first_id = v_actor and p_slot = 2)
     or (v_row.check_by_second_id = v_actor and p_slot = 1) then
    raise exception 'transmittal_check: the same person can''t sign both Check by slots' using errcode = '42501';
  end if;

  select count(*) into v_open_stages from public.transmittal_stages s
   where s.transmittal_id = p_transmittal_id and s.completed_at is null;
  if v_open_stages > 0 then
    raise exception 'transmittal_check: % has a stage still open', v_row.number using errcode = '22023';
  end if;

  select count(*) into v_po_lines from public.transmittal_lines l
   where l.transmittal_id = p_transmittal_id and l.kind = 'po_line';
  if v_po_lines > 0 and v_row.odoo_received_at is null then
    raise exception 'transmittal_check: % is a PO slip; record Received in Odoo first', v_row.number using errcode = '22023';
  end if;

  -- The second signature closes the slip; one write, so the engine's observer hears it once.
  v_closed := (p_slot = 1 and v_row.check_by_second_id is not null)
           or (p_slot = 2 and v_row.check_by_first_id is not null);
  if p_slot = 1 then
    update public.transmittals
       set check_by_first_id = v_actor, check_by_first_at = now(), check_by_first_signature_declined = false,
           state = case when v_closed then 'closed' else state end,
           closed_at = case when v_closed then now() else closed_at end
     where id = p_transmittal_id;
  else
    update public.transmittals
       set check_by_second_id = v_actor, check_by_second_at = now(), check_by_second_signature_declined = false,
           state = case when v_closed then 'closed' else state end,
           closed_at = case when v_closed then now() else closed_at end
     where id = p_transmittal_id;
  end if;

  perform public._transmittal_event(p_transmittal_id, v_actor,
    case when v_closed then 'closed' else 'check_signed' end,
    jsonb_build_object('number', v_row.number, 'slot', p_slot));

  return jsonb_build_object(
    'id', p_transmittal_id,
    'number', v_row.number,
    'slot', p_slot,
    'state', case when v_closed then 'closed' else 'awaiting_check' end,
    'closed', v_closed,
    'notify_id', case when v_closed then v_row.prepared_by else null end
  );
end;
$$;
revoke all on function public._transmittal_check_core(uuid, uuid, integer) from public, anon, authenticated;

create or replace function public._transmittal_confirm_signature_core(p_actor uuid, p_stage_id uuid, p_confirm boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine and transmittal_confirm_signature).
declare
  v_actor uuid := p_actor;
  v_stage public.transmittal_stages;
  v_number text;
  v_first boolean;
begin
  if v_actor is null then
    raise exception 'transmittal_confirm_signature: not signed in' using errcode = '42501';
  end if;

  select * into v_stage from public.transmittal_stages s where s.id = p_stage_id for update;
  if not found then
    raise exception 'transmittal_confirm_signature: that stage doesn''t exist' using errcode = '22023';
  end if;
  if v_stage.completed_at is null then
    raise exception 'transmittal_confirm_signature: the stage isn''t signed yet' using errcode = '22023';
  end if;
  -- The co-signer is whichever slot the completer didn't sign: the second,
  -- or the first when the completer signed as the second.
  -- When one person holds both slots, the co-signer's is the one still open.
  if v_stage.first_signer_id = v_actor and v_stage.second_signer_id = v_actor then
    if not v_stage.first_confirmed or v_stage.first_signature_declined then
      v_first := true;
    elsif not v_stage.second_confirmed or v_stage.second_signature_declined then
      v_first := false;
    else
      raise exception 'transmittal_confirm_signature: both signatures are already confirmed' using errcode = '22023';
    end if;
  elsif v_stage.second_signer_id = v_actor and v_actor is distinct from v_stage.completed_by then
    v_first := false;
  elsif v_stage.first_signer_id = v_actor and v_actor is distinct from v_stage.completed_by then
    v_first := true;
  else
    raise exception 'transmittal_confirm_signature: only the co-signer confirms this signature' using errcode = '42501';
  end if;

  if v_first then
    update public.transmittal_stages
       set first_confirmed = coalesce(p_confirm, false), first_signature_declined = not coalesce(p_confirm, false)
     where id = p_stage_id;
  else
    update public.transmittal_stages
       set second_confirmed = coalesce(p_confirm, false), second_signature_declined = not coalesce(p_confirm, false)
     where id = p_stage_id;
  end if;

  select number into v_number from public.transmittals where id = v_stage.transmittal_id;
  perform public._transmittal_event(v_stage.transmittal_id, v_actor,
    case when coalesce(p_confirm, false) then 'signature_confirmed' else 'signature_declined' end,
    jsonb_build_object('number', v_number, 'stage', v_stage.stage));

  return jsonb_build_object(
    'id', v_stage.transmittal_id,
    'stage_id', p_stage_id,
    'confirmed', coalesce(p_confirm, false),
    'notify_id', case when coalesce(p_confirm, false) then null else v_stage.completed_by end
  );
end;
$$;
revoke all on function public._transmittal_confirm_signature_core(uuid, uuid, boolean) from public, anon, authenticated;

create or replace function public._transmittal_undo_signature_core(p_actor uuid, p_transmittal_id uuid, p_kind text, p_reason text, p_stage text, p_slot integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine and transmittal_undo_signature).
declare
  v_actor uuid := p_actor;
  v_row public.transmittals;
  v_stage public.transmittal_stages;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_order int;
  v_state text;
  v_notify uuid[] := '{}';
  v_signer uuid;
  v_signer_name text;
  v_signed_at timestamptz;
  v_other uuid;
  v_other_name text;
  v_ref text;
begin
  if v_actor is null then
    raise exception 'transmittal_undo_signature: not signed in' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'transmittal_undo_signature: give the reason for undoing the signature' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('stage', 'odoo', 'check_by') then
    raise exception 'transmittal_undo_signature: undo a stage, Received in Odoo or a Check by' using errcode = '22023';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_undo_signature: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if v_row.state in ('draft', 'cancelled') then
    raise exception 'transmittal_undo_signature: % is %; nothing is signed', v_row.number, v_row.state
      using errcode = '42501';
  end if;

  if p_kind = 'stage' then
    if p_stage is null or p_stage not in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
      raise exception 'transmittal_undo_signature: name the stage' using errcode = '22023';
    end if;
    -- Whoever may sign the stage may undo it.
    if p_stage = 'technical_inspection' then
      if not public._transmittal_actor_on_list(v_actor, 'transmittal_technical') then
        raise exception 'transmittal_undo_signature: only the Technical list undoes Technical inspection'
          using errcode = '42501';
      end if;
    elsif not public._transmittal_actor_on_list(v_actor, 'transmittal_warehouse') then
      raise exception 'transmittal_undo_signature: only the Warehouse list undoes a Warehouse stage'
        using errcode = '42501';
    end if;
    if v_row.state = 'closed' or v_row.check_by_first_id is not null or v_row.check_by_second_id is not null then
      raise exception 'transmittal_undo_signature: % has a Check by signed; undo that first', v_row.number
        using errcode = '42501';
    end if;

    select * into v_stage from public.transmittal_stages s
     where s.transmittal_id = p_transmittal_id and s.stage = p_stage
     for update;
    if not found or v_stage.completed_at is null then
      raise exception 'transmittal_undo_signature: the % stage of % isn''t signed', p_stage, v_row.number
        using errcode = '22023';
    end if;

    v_order := case p_stage when 'warehouse_checking' then 1 when 'warehouse_releasing' then 2 else 3 end;
    if exists (
      select 1 from public.transmittal_stages s
       where s.transmittal_id = p_transmittal_id
         and s.completed_at is not null
         and (case s.stage when 'warehouse_checking' then 1 when 'warehouse_releasing' then 2 else 3 end) > v_order
    ) then
      raise exception 'transmittal_undo_signature: a later stage of % is signed; undo that first', v_row.number
        using errcode = '42501';
    end if;

    v_signer := v_stage.first_signer_id;
    v_signed_at := v_stage.completed_at;
    v_other := v_stage.second_signer_id;
    v_other_name := v_stage.second_signer_name;
    select e.name into v_signer_name from public.employees e where e.id = v_signer;
    v_notify := array_remove(array[v_stage.first_signer_id, v_stage.second_signer_id, v_stage.completed_by], null);

    insert into public.transmittal_cleared_signatures
      (transmittal_id, kind, stage, signer_id, signer_name, signed_at, other_signer_id, other_signer_name,
       cleared_by, cleared_reason)
    values
      (p_transmittal_id, 'stage', p_stage, v_signer, v_signer_name, v_signed_at, v_other, v_other_name,
       v_actor, v_reason);

    perform set_config('app.transmittal_undo', 'on', true);
    update public.transmittal_stages
       set completed_by = null,
           completed_at = null,
           first_signer_id = null,
           first_signed_at = null,
           first_confirmed = false,
           first_signature_declined = false,
           second_signer_id = null,
           second_signer_name = null,
           second_signed_at = null,
           second_confirmed = false,
           second_signature_declined = false
     where id = v_stage.id;

    -- The stage is the one being worked again. Warehouse releasing on a
    -- Warehouse-only slip is optional and leaves the state where it is.
    v_state := case
      when p_stage = 'warehouse_releasing' and not v_row.check_technical then v_row.state
      else p_stage
    end;
    if v_state is distinct from v_row.state then
      update public.transmittals set state = v_state where id = p_transmittal_id;
    end if;
    perform set_config('app.transmittal_undo', 'off', true);

  elsif p_kind = 'odoo' then
    if not (public._transmittal_actor_on_list(v_actor, 'transmittal_warehouse') or coalesce(public.has_purchasing_access(), false)) then
      raise exception 'transmittal_undo_signature: only the Warehouse list or Purchasing undoes the Odoo receipt'
        using errcode = '42501';
    end if;
    if v_row.odoo_received_at is null then
      raise exception 'transmittal_undo_signature: % has no Odoo receipt to undo', v_row.number using errcode = '22023';
    end if;
    if v_row.state = 'closed' or v_row.check_by_first_id is not null or v_row.check_by_second_id is not null then
      raise exception 'transmittal_undo_signature: % has a Check by signed; undo that first', v_row.number
        using errcode = '42501';
    end if;

    v_signer := v_row.odoo_received_by;
    v_signed_at := v_row.odoo_received_at;
    v_ref := v_row.odoo_receipt_ref;
    select e.name into v_signer_name from public.employees e where e.id = v_signer;
    v_notify := array_remove(array[v_signer], null);

    insert into public.transmittal_cleared_signatures
      (transmittal_id, kind, signer_id, signer_name, signed_at, receipt_ref, cleared_by, cleared_reason)
    values
      (p_transmittal_id, 'odoo', v_signer, v_signer_name, v_signed_at, v_ref, v_actor, v_reason);

    perform set_config('app.transmittal_undo', 'on', true);
    update public.transmittals
       set odoo_received_by = null, odoo_received_at = null, odoo_receipt_ref = null
     where id = p_transmittal_id;
    perform set_config('app.transmittal_undo', 'off', true);
    v_state := v_row.state;

  else
    if not public._transmittal_actor_on_list(v_actor, 'transmittal_check_by') then
      raise exception 'transmittal_undo_signature: only the Check by list undoes a Check by' using errcode = '42501';
    end if;
    if v_row.prepared_by = v_actor then
      raise exception 'transmittal_undo_signature: the preparer can''t check their own slip' using errcode = '42501';
    end if;
    if p_slot is null or p_slot not in (1, 2) then
      raise exception 'transmittal_undo_signature: the slot is 1 or 2' using errcode = '22023';
    end if;

    v_signer := case p_slot when 1 then v_row.check_by_first_id else v_row.check_by_second_id end;
    v_signed_at := case p_slot when 1 then v_row.check_by_first_at else v_row.check_by_second_at end;
    if v_signer is null then
      raise exception 'transmittal_undo_signature: Check by (%) of % isn''t signed', p_slot, v_row.number
        using errcode = '22023';
    end if;
    select e.name into v_signer_name from public.employees e where e.id = v_signer;
    v_notify := array[v_signer];

    insert into public.transmittal_cleared_signatures
      (transmittal_id, kind, slot, signer_id, signer_name, signed_at, cleared_by, cleared_reason)
    values
      (p_transmittal_id, 'check_by', p_slot, v_signer, v_signer_name, v_signed_at, v_actor, v_reason);

    -- One statement: the slot goes and, on a closed slip, the slip reopens with it (a closed slip
    -- must hold its second signature, so the two can't be separate updates).
    perform set_config('app.transmittal_undo', 'on', true);
    update public.transmittals
       set check_by_first_id = case when p_slot = 1 then null else check_by_first_id end,
           check_by_first_at = case when p_slot = 1 then null else check_by_first_at end,
           check_by_second_id = case when p_slot = 2 then null else check_by_second_id end,
           check_by_second_at = case when p_slot = 2 then null else check_by_second_at end,
           state = case when state = 'closed' then 'awaiting_check' else state end,
           closed_at = case when state = 'closed' then null else closed_at end
     where id = p_transmittal_id
     returning state into v_state;
    perform set_config('app.transmittal_undo', 'off', true);
  end if;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'signature_undone', jsonb_build_object(
    'number', v_row.number,
    'kind', p_kind,
    'stage', p_stage,
    'slot', p_slot,
    'state_to', v_state,
    'reason', v_reason
  ));

  return jsonb_build_object(
    'id', p_transmittal_id,
    'number', v_row.number,
    'kind', p_kind,
    'state', v_state,
    'notify_ids', to_jsonb(array(
      select distinct u from unnest(array_append(v_notify, v_row.prepared_by)) as u
       where u is not null and u <> v_actor
    ))
  );
end;
$$;
revoke all on function public._transmittal_undo_signature_core(uuid, uuid, text, text, text, integer) from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270102115000), plus the Transmittal branch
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
grant execute on function public.approval_take_back(text, uuid, text, text) to authenticated;

-- The agreement check (20270101161000), leaving out a co-signer's answer (cosign:<stage>): it is kept beside a signature and is not the Approval's.
create or replace function public.approval_agreement_check(p_type text default null)
returns table (type_key text, kind text, record_id uuid, person_id uuid, engine text, describe text)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_type text;
begin
  for v_type in select t.key from public.approval_types t
                 where (p_type is null and t.mode <> 'off') or t.key = p_type
                 order by t.key
  loop
    -- Per record
    return query
      with ids as (
        select r as rid from public._approval_records(v_type) r
        union
        select a.record_id from public.approvals a where a.type_key = v_type
      ), pairs as (
        select i.rid,
               public._approval_describe(v_type, i.rid) as d,
               (select a from public.approvals a where a.type_key = v_type and a.record_id = i.rid
                 order by a.round desc limit 1) as ap
          from ids i
      ), withans as (
        select p.rid, p.d, p.ap,
               (select x from public.approval_answers x
                 where x.approval_id = (p.ap).id and x.cleared_at is null
                   and x.step_key not like 'cosign:%'
                 order by x.answered_at desc, x.id desc limit 1) as ans
          from pairs p
      )
      select v_type, k.kind, w.rid, null::uuid, k.eng, k.des
        from withans w
        cross join lateral (
          select * from (values
            ('missing',     case when w.d is not null and (w.ap).id is null then 'no Approval' end,
                            case when w.d is not null and (w.ap).id is null then w.d->>'state' end),
            ('extra',       case when w.d is null and (w.ap).state = 'waiting' and not public._approval_record_soft_deleted(v_type, w.rid) then 'waiting' end,
                            case when w.d is null and (w.ap).state = 'waiting' and not public._approval_record_soft_deleted(v_type, w.rid) then 'nothing waits' end),
            ('state',       case when w.d is not null and (w.ap).id is not null and (w.ap).state is distinct from (w.d->>'state') then (w.ap).state end,
                            case when w.d is not null and (w.ap).id is not null and (w.ap).state is distinct from (w.d->>'state') then w.d->>'state' end),
            ('answered by', case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and (w.ans).answered_by is distinct from nullif(w.d->>'by', '')::uuid then (w.ans).answered_by::text end,
                            case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and (w.ans).answered_by is distinct from nullif(w.d->>'by', '')::uuid then w.d->>'by' end),
            ('reason',      case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and nullif((w.ans).reason, '') is distinct from nullif(w.d->>'reason', '') then coalesce((w.ans).reason, '') end,
                            case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and nullif((w.ans).reason, '') is distinct from nullif(w.d->>'reason', '') then coalesce(w.d->>'reason', '') end)
          ) as v(kind, eng, des)
          where v.eng is not null
        ) k;

    -- Per person
    return query
      select v_type, 'old page only'::text, o.record_id, o.person_id, 'not waiting for them'::text, 'waiting for them'::text
        from public._approval_old_waiting(v_type) o
       where not exists (select 1 from public._approval_engine_waiting(v_type) e
                          where e.person_id = o.person_id and e.record_id = o.record_id);
    return query
      select v_type, 'engine only'::text, e.record_id, e.person_id, 'waiting for them'::text, 'not waiting for them'::text
        from public._approval_engine_waiting(v_type) e
       where not exists (select 1 from public._approval_old_waiting(v_type) o
                          where e.person_id = o.person_id and e.record_id = o.record_id);
  end loop;
end;
$$;
revoke all on function public.approval_agreement_check(text) from public, anon, authenticated;
grant execute on function public.approval_agreement_check(text) to service_role;


-- ---------------------------------------------------------------------------
-- The old functions hand the answer to the engine once the type is Live. They return what they return today, without the
-- notices the engine sends. Undo and quick undo keep the old path (Observe puts the Approval back in step).
-- ---------------------------------------------------------------------------
create or replace function public.transmittal_complete_stage(p_transmittal_id uuid, p_stage text, p_other_signer_id uuid, p_other_signer_name text, p_remarks text, p_no_pictures_reason text, p_sign_as_second boolean DEFAULT false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_res jsonb;
begin
  if v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode('transmittal') = 'live'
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
$$;

create or replace function public.transmittal_check(p_transmittal_id uuid, p_slot integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_t public.transmittals;
begin
  if v_actor is not null and p_slot in (1, 2)
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode('transmittal') = 'live' then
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
$$;

drop function if exists public.transmittal_confirm_signature(uuid, boolean);
create or replace function public.transmittal_confirm_signature(p_stage_id uuid, p_confirm boolean, p_reason text DEFAULT NULL::text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_stage public.transmittal_stages;
begin
  if v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode('transmittal') = 'live' then
    select * into v_stage from public.transmittal_stages s where s.id = p_stage_id;
    if v_stage.id is not null and v_stage.completed_at is not null
       and v_stage.stage in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection')
       and exists (select 1 from public.transmittals t where t.id = v_stage.transmittal_id and t.submitted_at is not null) then
      perform public._approval_answer_as(
        v_actor, 'transmittal', v_stage.transmittal_id, v_stage.stage,
        case when coalesce(p_confirm, false) then 'approved' else 'declined' end, p_reason, jsonb_build_object('cosign', true));
      return nullif(current_setting('approval.transmittal_result', true), '')::jsonb;
    end if;
  end if;
  return public._transmittal_confirm_signature_core(v_actor, p_stage_id, p_confirm);
end;
$$;

create or replace function public.transmittal_undo_signature(p_transmittal_id uuid, p_kind text, p_reason text, p_stage text DEFAULT NULL::text, p_slot integer DEFAULT NULL::integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._transmittal_undo_signature_core(public.get_employee_id(), p_transmittal_id, p_kind, p_reason, p_stage, p_slot);
end;
$$;

create or replace function public.transmittal_submit(p_transmittal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
    -- Live: the engine tells the first step's list when the slip opens.
    'notify_ids', case when public._approval_mode('transmittal') = 'live' then '[]'::jsonb else coalesce((
      select jsonb_agg(l.employee_id)
        from public.ipas_signer_lists l
        join public.employees e on e.id = l.employee_id
       where l.list_key = v_notify
         and not coalesce(e.is_deleted, false)
    ), '[]'::jsonb) end
  );
end;
$$;

create or replace function public.transmittal_hold_notices(p_transmittal_id uuid, p_stage text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  -- Live: the engine held this signature's notices when it was signed (a stage the engine does not take is held here as before).
  if public._approval_mode('transmittal') = 'live' and public._approval_transmittal_stage_taken(v_row.id, p_stage) then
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
$$;
