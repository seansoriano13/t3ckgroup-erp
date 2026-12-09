-- ============================================================================
-- #1514 (spec #1508, ADR 0057): the S0 Evaluation approval moves into the engine.
--   Type    eval_approval: one step, Approve, opened by the Technical verdict. The Evaluation list answers,
--           never the Technical in-charge. It stays on the Costing Matrix and is cleared by the same changes
--           as today (the clearing triggers are untouched). It blocks a Go; a Super Admin may set it to warn.
--   Record  the evaluation's subject id (the SOR's id, or a standalone evaluation's own id).
--   Parts   Describe, Apply, Card, Observe; each shared part function only hands over to _approval_eval_*.
--           Apply writes the live "evaluation_approved" sign-off, so the stage condition, the Go check and the
--           printed sheet keep reading it.
--   Observe an old-path sign-off, a clearing, a first verdict, are reported to the engine (an error is
--           logged, never raised). A clearing keeps its reason and the Approval waits again.
--   Warn    costing_decide_bid asks first (22023, the caller confirms and sends p_go_without_approval) instead of refusing, and the Go records that it went without.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, blocks_editable)
values ('eval_approval', 'costing', 'S0 Evaluation approval', 'off', true, false, 'EVALUATION_APPROVAL', true)
on conflict (key) do update set blocks_editable = true;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('eval_approval', 'approve', 1, 'Approve', 'list', 'evaluation', array['approved'], 1, true, true)
on conflict (type_key, key) do nothing;

-- A Go that went ahead without the approval (only when a Super Admin set the type to warn).
alter table public.costing_bid_decisions add column if not exists evaluation_waived boolean not null default false;
insert into public.costing_column_tiers (table_name, column_name, tiers) values
  ('costing_bid_decisions', 'evaluation_waived', '{price,closed_book}')
on conflict (table_name, column_name) do update set tiers = excluded.tiers;

-- ---------------------------------------------------------------------------
-- The shared part functions: each hands the new type to its own function below
-- (the 1509 bodies, plus one branch)
-- ---------------------------------------------------------------------------
create or replace function public._approval_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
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
  if p_step->>'who_kind' = 'list' then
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
  raise exception '_approval_person_on_step: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;

create or replace function public._approval_step_people(p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_step->>'who_kind' = 'list' then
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
  raise exception '_approval_step_people: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;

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
    when 'eval_approval' then
      return public._approval_eval_describe(p_record);
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;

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
    when 'eval_approval' then
      perform public._approval_eval_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;

create or replace function public._approval_card(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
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
    when 'eval_approval' then
      return public._approval_eval_card(p_record);
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;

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
    when 'eval_approval' then
      return query select r from public._approval_eval_records() r;
    else
      raise exception '_approval_records: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;

create or replace function public._approval_can_read(p_type text, p_record uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  case p_type
    when 'request_approval' then
      return public.can_read_purchase_request(p_record);
    when 'eval_approval' then
      return public.costing_can_read(p_record);
    else
      return false;
  end case;
end;
$$;

create or replace function public._approval_old_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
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
    when 'eval_approval' then
      return query select * from public._approval_eval_old_waiting();
    else
      raise exception '_approval_old_waiting: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;

-- ---------------------------------------------------------------------------
-- The four parts for the S0 Evaluation approval. The record is the evaluation's subject id: the SOR's id,
-- or a standalone evaluation's own id (costing_subject_matrix). Kept as functions of their own so the
-- shared part functions below only hand over to them.
-- ---------------------------------------------------------------------------
-- Who is asked: the Evaluation list, never the Technical in-charge named on the evaluation.
create or replace function public._approval_eval_person_on_step(p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (
           select 1 from public.costing_signer_lists l
           join public.employees e on e.id = l.employee_id
           where l.list_key = 'evaluation' and l.employee_id = p_actor and not coalesce(e.is_deleted, false))
     and not exists (
           select 1 from public.costing_matrices m
           where m.id = public.costing_subject_matrix(p_record) and m.technical_incharge_id = p_actor);
$$;
revoke all on function public._approval_eval_person_on_step(uuid, uuid) from public, anon, authenticated;

create or replace function public._approval_eval_step_people(p_record uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select l.employee_id from public.costing_signer_lists l
  join public.employees e on e.id = l.employee_id
  where l.list_key = 'evaluation'
    and not coalesce(e.is_deleted, false)
    and not exists (
      select 1 from public.costing_matrices m
      where m.id = public.costing_subject_matrix(p_record) and m.technical_incharge_id = l.employee_id);
$$;
revoke all on function public._approval_eval_step_people(uuid) from public, anon, authenticated;

-- 1. Describe. Null: no evaluation, or no Technical verdict yet (nothing to approve).
create or replace function public._approval_eval_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  m public.costing_matrices;
  s public.costing_signoffs;
begin
  select * into m from public.costing_matrices x where x.id = public.costing_subject_matrix(p_record);
  if m.id is null then
    return null;
  end if;
  select * into s from public.costing_signoffs g
   where g.matrix_id = m.id and g.role = 'evaluation_approved' and g.cleared_at is null;
  if s.id is null and m.compliance is null then
    return null;
  end if;
  return jsonb_build_object(
    'state', case when s.id is not null then 'approved' else 'waiting' end,
    'by', s.signed_by,
    'at', s.signed_at,
    'reason', null,
    'opener', coalesce(m.compliance_by, m.technical_incharge_id),
    'notify', (
      select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb)
        from (select m.technical_incharge_id as x union all select m.compliance_by) q where x is not null)
  );
end;
$$;
revoke all on function public._approval_eval_describe(uuid) from public, anon, authenticated;

-- 2. Apply: writes the live "Evaluation approved" sign-off, with the checks costing_sign makes today.
create or replace function public._approval_eval_apply(p_record uuid, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  m public.costing_matrices;
  v_signature text;
  v_decline boolean := coalesce((p_detail->>'decline_signature')::boolean, false);
begin
  if p_answer = 'taken_back' then
    raise exception 'costing_sign: the evaluation approval is cleared by a change, not taken back' using errcode = '22023';
  end if;
  select * into m from public.costing_matrices x where x.id = public.costing_subject_matrix(p_record);
  if m.id is null then
    raise exception 'costing_sign: not found' using errcode = '22023';
  end if;
  -- The caller's own read access, which costing_sign checked itself and the engine cannot see.
  if not public.costing_can_read(p_record) then
    raise exception 'costing_sign: not allowed' using errcode = '42501';
  end if;
  if m.technical_incharge_id = p_actor then
    raise exception 'costing_sign: the Technical in-charge cannot approve the evaluation, so someone else has to' using errcode = '42501';
  end if;
  if m.compliance is null then
    raise exception 'costing_sign: the Technical verdict is not given yet' using errcode = '22023';
  end if;
  if m.compliance = 'deviates' and nullif(btrim(m.compliance_note), '') is null then
    raise exception 'costing_sign: a deviation needs the Technical note first' using errcode = '22023';
  end if;
  if exists (select 1 from public.costing_signoffs s where s.matrix_id = m.id and s.role = 'evaluation_approved' and s.cleared_at is null) then
    raise exception 'costing_sign: the evaluation is already approved' using errcode = '22023';
  end if;

  if not v_decline then
    select nullif(btrim(e.signature_path), '') into v_signature from public.employees e where e.id = p_actor;
  end if;
  insert into public.costing_signoffs (matrix_id, role, signed_by, signature_declined, signature_version)
  values (m.id, 'evaluation_approved', p_actor, v_decline, v_signature);
end;
$$;
revoke all on function public._approval_eval_apply(uuid, text, text, jsonb, uuid) from public, anon, authenticated;

-- 3. Card
create or replace function public._approval_eval_card(p_record uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', 'S0 Evaluation',
    'ref', coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no, m.s0_number),
    'title', coalesce(o.project_title, m.s0_number, 'S0 Evaluation'),
    'person_id', coalesce(m.compliance_by, m.technical_incharge_id),
    'person_name', e.name,
    'summary', left('Technical verdict: ' || coalesce(initcap(m.compliance), 'not given')
                    || ' - ' || coalesce(o.project_title, m.s0_number, 'S0 Evaluation'), 280),
    'opened_at', coalesce(m.compliance_at, m.created_at),
    'listable', m.compliance is not null and not coalesce(o.is_deleted, false) and not coalesce(o.is_scratch, false)
  )
  from public.costing_matrices m
  left join public.sales_opportunities o on o.id = m.opportunity_id
  left join public.employees e on e.id = coalesce(m.compliance_by, m.technical_incharge_id)
  where m.id = public.costing_subject_matrix(p_record);
$$;
revoke all on function public._approval_eval_card(uuid) from public, anon, authenticated;

-- The records that have an Approval to fill in.
create or replace function public._approval_eval_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select coalesce(m.opportunity_id, m.id) from public.costing_matrices m
   where m.compliance is not null
      or exists (select 1 from public.costing_signoffs s where s.matrix_id = m.id and s.role = 'evaluation_approved' and s.cleared_at is null);
$$;
revoke all on function public._approval_eval_records() from public, anon, authenticated;

-- What the old way offers each person: everyone on the Evaluation list, bar the in-charge, for each evaluation
-- with a verdict and no live approval.
create or replace function public._approval_eval_old_waiting()
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select l.employee_id, coalesce(m.opportunity_id, m.id)
    from public.costing_matrices m
    left join public.sales_opportunities o on o.id = m.opportunity_id
    cross join public.costing_signer_lists l
    join public.employees e on e.id = l.employee_id
   where l.list_key = 'evaluation'
     and not coalesce(e.is_deleted, false)
     and m.compliance is not null
     and not coalesce(o.is_deleted, false) and not coalesce(o.is_scratch, false)
     and m.technical_incharge_id is distinct from l.employee_id
     and not exists (select 1 from public.costing_signoffs s where s.matrix_id = m.id and s.role = 'evaluation_approved' and s.cleared_at is null);
$$;
revoke all on function public._approval_eval_old_waiting() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Observe: a sign-off made or cleared through the old path, or a first verdict, reported to the engine.
-- Skipped while the engine itself writes. An error is logged and never stops the real change.
-- ---------------------------------------------------------------------------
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

create or replace function public._approval_eval_signoff_observe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
begin
  if new.role = 'evaluation_approved' then
    perform public._approval_eval_sync(new.matrix_id);
  end if;
  return null;
end;
$$;
revoke all on function public._approval_eval_signoff_observe() from public, anon, authenticated;

create or replace function public._approval_eval_verdict_observe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (a trigger).
begin
  perform public._approval_eval_sync(new.id);
  return null;
end;
$$;
revoke all on function public._approval_eval_verdict_observe() from public, anon, authenticated;

drop trigger if exists costing_signoffs_approval_observe on public.costing_signoffs;
create trigger costing_signoffs_approval_observe
  after insert or update of cleared_at on public.costing_signoffs
  for each row execute function public._approval_eval_signoff_observe();

drop trigger if exists costing_matrices_approval_observe on public.costing_matrices;
create trigger costing_matrices_approval_observe
  after update of compliance on public.costing_matrices
  for each row
  when (old.compliance is distinct from new.compliance)
  execute function public._approval_eval_verdict_observe();

-- ---------------------------------------------------------------------------
-- costing_sign: while Live the answer goes through the engine (the 20261127200000 body, plus that branch)
-- ---------------------------------------------------------------------------
create or replace function public.costing_sign(p_matrix_id uuid, p_role text, p_decline_signature boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor     uuid := public.get_employee_id();
  v_opp       uuid;
  v_signature text;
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

  -- #1514: once the type is Live the answer goes through the engine (an old copy of the app reaches it here).
  -- The same refusals as below, in the same words, without the advisory lock (the engine locks the Approval).
  if public._approval_mode('eval_approval') = 'live' then
    if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.technical_incharge_id = v_actor) then
      raise exception 'costing_sign: the Technical in-charge cannot approve the evaluation, so someone else has to' using errcode = '42501';
    end if;
    if not exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance is not null) then
      raise exception 'costing_sign: the Technical verdict is not given yet' using errcode = '22023';
    end if;
    if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance = 'deviates' and nullif(btrim(m.compliance_note), '') is null) then
      raise exception 'costing_sign: a deviation needs the Technical note first' using errcode = '22023';
    end if;
    perform public._approval_answer_as(v_actor, 'eval_approval', v_opp, 'approve', 'approved', null,
                                       jsonb_build_object('decline_signature', coalesce(p_decline_signature, false)));
    select * into v_row from public.costing_signoffs s
     where s.matrix_id = p_matrix_id and s.role = p_role and s.cleared_at is null;
    return jsonb_build_object('signoff', to_jsonb(v_row));
  end if;

  perform pg_advisory_xact_lock(hashtext('costing_sign:' || p_matrix_id::text));

  if exists (
    select 1 from public.costing_signoffs s
    where s.matrix_id = p_matrix_id and s.role = p_role and s.cleared_at is null
  ) then
    raise exception 'costing_sign: the evaluation is already approved' using errcode = '22023';
  end if;

  if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.technical_incharge_id = v_actor) then
    raise exception 'costing_sign: the Technical in-charge cannot approve the evaluation, so someone else has to' using errcode = '42501';
  end if;
  if not exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance is not null) then
    raise exception 'costing_sign: the Technical verdict is not given yet' using errcode = '22023';
  end if;
  if exists (select 1 from public.costing_matrices m where m.id = p_matrix_id and m.compliance = 'deviates' and nullif(btrim(m.compliance_note), '') is null) then
    raise exception 'costing_sign: a deviation needs the Technical note first' using errcode = '22023';
  end if;

  if not coalesce(p_decline_signature, false) then
    select nullif(btrim(e.signature_path), '') into v_signature from public.employees e where e.id = v_actor;
  end if;

  insert into public.costing_signoffs (matrix_id, role, signed_by, signature_declined, signature_version)
  values (p_matrix_id, p_role, v_actor, coalesce(p_decline_signature, false), v_signature)
  returning * into v_row;

  return jsonb_build_object('signoff', to_jsonb(v_row));
end;
$$;

-- ---------------------------------------------------------------------------
-- costing_decide_bid: block, or warn and ask (the 20261210120000 body, plus the warn branch). The new
-- argument has a default, so a caller that does not send it is the old caller; the old signature goes.
-- ---------------------------------------------------------------------------
create or replace function public.costing_decide_bid(p_matrix_id uuid, p_verdict text, p_reason text, p_go_without_approval boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor  uuid := public.get_employee_id();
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

drop function if exists public.costing_decide_bid(uuid, text, text);
revoke all on function public.costing_decide_bid(uuid, text, text, boolean) from public, anon;
grant execute on function public.costing_decide_bid(uuid, text, text, boolean) to authenticated;
