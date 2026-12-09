-- ============================================================================
-- #1518 (spec #1508, ADR 0057): IPAS sections 1 Order, 2 Payments, 3 Costs, and Delivery in the approval engine.
--   Types   ipas_order, ipas_payments, ipas_costs (stored sections 1, 3, 6) and ipas_delivery (stored section 8).
--           The record id is the IPAS's own id (ipas.id); one Approval per section type and IPAS.
--   Steps   Order, Payments, Costs: one step, Approve, asked of that section's approver list (s1_approved, s3_approved,
--           s6_approved), never the person who submitted it. Submit is not an answer: it opens the Approval.
--           Answers: Approve, Return (with a reason), and Undo approval (taking the approval back, with a reason).
--           Delivery: one step, Sign Logistics, asked of the Logistics list; the only answer is the sign, which cannot be
--           taken back (nothing undoes it today). Every step is locked (a one-step type), and a no blocks Filing.
--   Parts   Describe, Apply, Card, Observe in _approval_ipas_*. Apply runs today's own rules: it calls the cores of
--           ipas_sign, ipas_send_back and ipas_undo_approval (the old function bodies, with the actor handed in), so every
--           refusal, history line, cleared sign-off and the Filing gate come out as today.
--   Rounds  A Return (or a change in Odoo or in costs that clears the sign-off) closes the round; Submitting again opens
--           a new round, earlier rounds stay as history. A change that clears only the approval, and Undo approval, put the
--           same round back to waiting with the answer marked cleared. The reason is kept on the cleared sign-off.
--   Old     ipas_sign (an approval), ipas_send_back and ipas_undo_approval hand the answer to the engine once the type is
--           Live, so an old copy of the app reaches it. They return what they return today; the notices the engine sends
--           (needs approval, answered) are taken out of notify_ids, so nobody is told twice.
--   Roles   Approve is asked of the list and never of the submitter. Return and Undo approval ask only for the list, as
--           today's functions do, so a submitter who is on the list may return their own section or undo its approval.
--   Locks   The answer and the take-back lock the IPAS before the Approval, the order the old functions (and Observe after
--           them) take, so the two paths cannot wait on each other. A stale answer is refused (seen state, and the core's
--           own checks: an approval already given, a section not submitted).
--   Filing  Section 7 (Filing) is not in this ticket: the old function still gives it, and the filing gate reads the same
--           sign-offs it always read.
-- Shared part functions carry one clearly marked "TYPE BRANCH: ipas" each, on top of the latest definitions (20270102113000).
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values
  ('ipas_order', 'purchasing', 'IPAS Order', 'off', true, true, 'IPAS_ORDER_APPROVAL', true),
  ('ipas_payments', 'purchasing', 'IPAS Payments', 'off', true, true, 'IPAS_PAYMENTS_APPROVAL', true),
  ('ipas_costs', 'purchasing', 'IPAS Costs', 'off', true, true, 'IPAS_COSTS_APPROVAL', true),
  ('ipas_delivery', 'purchasing', 'IPAS Delivery', 'off', true, false, 'IPAS_DELIVERY_APPROVAL', false)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked, decline_advances)
values
  ('ipas_order', 'approve', 1, 'Approve', 'list', 's1_approved', array['approved', 'returned'], 1, true, true, false),
  ('ipas_payments', 'approve', 1, 'Approve', 'list', 's3_approved', array['approved', 'returned'], 1, true, true, false),
  ('ipas_costs', 'approve', 1, 'Approve', 'list', 's6_approved', array['approved', 'returned'], 1, true, true, false),
  ('ipas_delivery', 'sign', 1, 'Sign Logistics', 'list', 'logistics_signed', array['approved'], 1, true, true, false)
on conflict (type_key, key) do nothing;


-- ---------------------------------------------------------------------------
-- Small helpers (a fixed list in code, never a name stored in a table)
-- ---------------------------------------------------------------------------
create or replace function public._approval_ipas_section(p_type text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_type when 'ipas_order' then 1 when 'ipas_payments' then 3 when 'ipas_costs' then 6 when 'ipas_delivery' then 8 end;
$$;
revoke all on function public._approval_ipas_section(text) from public, anon, authenticated;

create or replace function public._approval_ipas_type(p_section integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_section when 1 then 'ipas_order' when 3 then 'ipas_payments' when 6 then 'ipas_costs' when 8 then 'ipas_delivery' end;
$$;
revoke all on function public._approval_ipas_type(integer) from public, anon, authenticated;

create or replace function public._approval_ipas_step(p_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_type when 'ipas_delivery' then 'sign' else 'approve' end;
$$;
revoke all on function public._approval_ipas_step(text) from public, anon, authenticated;

-- Lock the IPAS. The old functions lock it first and Observe then locks the Approval, so the engine takes them in
-- that order too, and the two paths cannot wait on each other.
create or replace function public._approval_ipas_lock(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  perform 1 from public.ipas where id = p_record for update;
end;
$$;
revoke all on function public._approval_ipas_lock(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who is asked: the section's list, never the person who submitted it
-- ---------------------------------------------------------------------------
create or replace function public._approval_ipas_step_people(p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_section integer := public._approval_ipas_section(public._approval_ipas_type_of_list(p_step->>'who_ref'));
  v_prepared uuid;
begin
  select s.signed_by into v_prepared from public.ipas_signoffs s
   where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared' and s.cleared_at is null;
  return query
    select distinct l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = p_step->>'who_ref'
       and not coalesce(e.is_deleted, false)
       and l.employee_id is distinct from v_prepared;
end;
$$;
revoke all on function public._approval_ipas_step_people(jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_ipas_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_section integer := public._approval_ipas_section(public._approval_ipas_type_of_list(p_step->>'who_ref'));
begin
  if p_actor is null then
    return false;
  end if;
  return exists (
    select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = p_step->>'who_ref' and l.employee_id = p_actor
       and not coalesce(e.is_deleted, false)
       and not exists (
         select 1 from public.ipas_signoffs s
          where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared'
            and s.cleared_at is null and s.signed_by = p_actor)
  );
end;
$$;
revoke all on function public._approval_ipas_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;

-- Return and Undo approval ask only for the section's list, as today's functions do: the person who submitted a section
-- may return it or undo its approval when they are on the list. Only Approve refuses the submitter (the step above).
create or replace function public._approval_ipas_may_answer_no(p_type text, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_actor is not null
     and p_type in ('ipas_order', 'ipas_payments', 'ipas_costs')
     and public._ipas_can_sign_section(public._approval_ipas_section(p_type), p_actor);
$$;
revoke all on function public._approval_ipas_may_answer_no(text, uuid) from public, anon, authenticated;

-- The approval type a step's list belongs to.
create or replace function public._approval_ipas_type_of_list(p_list text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_list when 's1_approved' then 'ipas_order' when 's3_approved' then 'ipas_payments'
                     when 's6_approved' then 'ipas_costs' when 'logistics_signed' then 'ipas_delivery' end;
$$;
revoke all on function public._approval_ipas_type_of_list(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Describe, Card, can-read, records, old waiting
-- ---------------------------------------------------------------------------
create or replace function public._approval_ipas_describe(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_section integer := public._approval_ipas_section(p_type);
  v_step text := public._approval_ipas_step(p_type);
  v_ipas public.ipas;
  p public.ipas_signoffs;
  a public.ipas_signoffs;
  c public.ipas_signoffs;
begin
  select * into v_ipas from public.ipas where id = p_record;
  if v_ipas.id is null then
    return null;
  end if;
  select * into a from public.ipas_signoffs s
   where s.ipas_id = p_record and s.section = v_section and s.role = 'approved' and s.cleared_at is null;
  if v_section <> 8 then
    select * into p from public.ipas_signoffs s
     where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared' and s.cleared_at is null;
  end if;

  -- Approved: the sign-off stands. The submitter hears it.
  if a.id is not null then
    return jsonb_build_object(
      'state', 'approved', 'by', a.signed_by, 'at', a.signed_at, 'reason', null,
      'opener', coalesce(p.signed_by, v_ipas.created_by, a.signed_by),
      'notify', case when p.id is not null then jsonb_build_array(p.signed_by) else '[]'::jsonb end,
      'current', v_step, 'skip', '[]'::jsonb,
      'answers', jsonb_build_array(jsonb_build_object(
        'step', v_step, 'answer', 'approved', 'by', a.signed_by, 'at', a.signed_at,
        'detail', jsonb_build_object('decline_signature', a.signature_declined)))
    );
  end if;

  -- A cancelled IPAS stops waiting (a section that was never submitted has no Approval).
  if v_ipas.state = 'cancelled'
     and (v_section = 8 or exists (
            select 1 from public.ipas_signoffs s where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared')) then
    return jsonb_build_object(
      'state', 'cancelled', 'opener', coalesce(p.signed_by, v_ipas.created_by),
      'notify', '[]'::jsonb, 'current', v_step, 'skip', '[]'::jsonb, 'answers', null
    );
  end if;

  if v_section = 8 then
    -- Filed without a Logistics sign-off (before it was asked for): nothing waits.
    if v_ipas.state = 'filed' then
      return null;
    end if;
    return jsonb_build_object(
      'state', 'waiting', 'opener', v_ipas.created_by, 'notify', '[]'::jsonb,
      'current', v_step, 'skip', '[]'::jsonb, 'answers', '[]'::jsonb
    );
  end if;

  -- Submitted, not yet approved.
  if p.id is not null then
    return jsonb_build_object(
      'state', 'waiting', 'opener', p.signed_by, 'notify', jsonb_build_array(p.signed_by),
      'current', v_step, 'skip', '[]'::jsonb, 'answers', '[]'::jsonb
    );
  end if;

  -- Not submitted now. One that was, and was cleared (returned, or cleared by a change in Odoo or in costs), is a return
  -- with the reason kept on the sign-off; one that never was has no Approval.
  select * into c from public.ipas_signoffs s
   where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared' and s.cleared_at is not null
   order by s.cleared_at desc, s.signed_at desc limit 1;
  if c.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'state', 'returned', 'by', c.cleared_by, 'at', c.cleared_at,
    'reason', regexp_replace(c.cleared_reason, '^Returned: ', ''),
    'opener', c.signed_by, 'notify', jsonb_build_array(c.signed_by),
    'current', v_step, 'skip', '[]'::jsonb,
    'answers', jsonb_build_array(jsonb_build_object(
      'step', v_step, 'answer', 'returned', 'by', c.cleared_by, 'at', c.cleared_at,
      'reason', regexp_replace(c.cleared_reason, '^Returned: ', '')))
  );
end;
$$;
revoke all on function public._approval_ipas_describe(text, uuid) from public, anon, authenticated;

create or replace function public._approval_ipas_card(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_section integer := public._approval_ipas_section(p_type);
  v_ipas public.ipas;
  p public.ipas_signoffs;
  a public.ipas_signoffs;
  v_label text;
  v_person uuid;
  v_name text;
  v_listable boolean;
begin
  select * into v_ipas from public.ipas where id = p_record;
  if v_ipas.id is null then
    return null;
  end if;
  select t.label into v_label from public.approval_types t where t.key = p_type;
  select * into a from public.ipas_signoffs s
   where s.ipas_id = p_record and s.section = v_section and s.role = 'approved' and s.cleared_at is null;
  if v_section <> 8 then
    select * into p from public.ipas_signoffs s
     where s.ipas_id = p_record and s.section = v_section and s.role = 'prepared' and s.cleared_at is null;
  end if;
  v_person := coalesce(p.signed_by, v_ipas.created_by);
  select e.name into v_name from public.employees e where e.id = v_person;
  -- Waiting for someone: Submitted and not approved; Delivery once it has what the sign-off asks for first.
  v_listable := v_ipas.state = 'open' and a.id is null
                and case when v_section = 8 then coalesce(array_length(public._ipas_logistics_missing(p_record), 1), 0) = 0
                         else p.id is not null end;
  return jsonb_build_object(
    'noun', v_label,
    'ref', v_ipas.number,
    'title', v_ipas.number || ' (' || v_ipas.po_number || ')',
    'person_id', v_person,
    'person_name', v_name,
    'summary', left(v_label || ' ' || v_ipas.number || ' (' || v_ipas.po_number || ')'
                    || case when v_section = 8 then ' is ready to sign' else ' is ready for approval' end, 280),
    'opened_at', coalesce(p.signed_at, v_ipas.created_at),
    'listable', v_listable
  );
end;
$$;
revoke all on function public._approval_ipas_card(text, uuid) from public, anon, authenticated;

create or replace function public._approval_ipas_records()
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
begin
  return query select i.id from public.ipas i;
end;
$$;
revoke all on function public._approval_ipas_records() from public, anon, authenticated;

-- What the old screens ask of each person, for the agreement check: the section's approvers for what was submitted and
-- not approved (never its submitter), and the Logistics list for an open IPAS that has what Delivery asks for.
create or replace function public._approval_ipas_old_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
declare
  v_section integer := public._approval_ipas_section(p_type);
  v_list text := case v_section when 1 then 's1_approved' when 3 then 's3_approved' when 6 then 's6_approved' else 'logistics_signed' end;
begin
  if v_section = 8 then
    return query
      select l.employee_id, i.id
        from public.ipas i
        cross join public.ipas_signer_lists l
        join public.employees e on e.id = l.employee_id
       where l.list_key = v_list and not coalesce(e.is_deleted, false)
         and i.state = 'open'
         and not exists (select 1 from public.ipas_signoffs s
                          where s.ipas_id = i.id and s.section = 8 and s.role = 'approved' and s.cleared_at is null)
         and coalesce(array_length(public._ipas_logistics_missing(i.id), 1), 0) = 0;
    return;
  end if;
  return query
    select l.employee_id, i.id
      from public.ipas i
      join public.ipas_signoffs p on p.ipas_id = i.id and p.section = v_section and p.role = 'prepared' and p.cleared_at is null
      cross join public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = v_list and not coalesce(e.is_deleted, false)
       and i.state = 'open'
       and l.employee_id <> p.signed_by
       and not exists (select 1 from public.ipas_signoffs s
                        where s.ipas_id = i.id and s.section = v_section and s.role = 'approved' and s.cleared_at is null);
end;
$$;
revoke all on function public._approval_ipas_old_waiting(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Apply: today's sign, send-back and undo, with the actor handed in
-- ---------------------------------------------------------------------------
-- What the core returned is kept for the length of the transaction, so the old function that handed the answer to
-- the engine can return what it returns today (the signed row, the cleared roles, who to tell).
create or replace function public._approval_ipas_apply(
  p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_section integer := public._approval_ipas_section(p_type);
  v_res jsonb;
begin
  -- Lock the IPAS first, as today's functions do (the answer already holds it).
  perform public._approval_ipas_lock(p_record);
  if p_answer = 'approved' then
    v_res := public._ipas_sign_core(p_actor, p_record, v_section, 'approved',
                                    coalesce((p_detail->>'decline_signature')::boolean, false));
  elsif p_answer = 'returned' and v_section <> 8 then
    v_res := public._ipas_send_back_core(p_actor, p_record, v_section, p_reason);
  elsif p_answer = 'taken_back' and v_section <> 8 then
    v_res := public._ipas_undo_approval_core(p_actor, p_record, v_section, p_reason);
  else
    raise exception 'This IPAS step cannot be answered with %.', p_answer using errcode = '22023';
  end if;
  perform set_config('approval.ipas_result', v_res::text, true);
end;
$$;
revoke all on function public._approval_ipas_apply(text, uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ask and Observe (a sign-off given, cleared or returned on the old path; a cancel)
-- ---------------------------------------------------------------------------
-- Follows one IPAS's Approval of a type to what the sign-offs say now. Called from the triggers below, which skip it
-- while the engine itself writes. A section sent again after a return opens a new round.
create or replace function public._approval_ipas_observe(p_type text, p_ipas uuid, p_submit boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the Observe triggers).
declare
  v_mode text := public._approval_mode(p_type);
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  select * into v_a from public.approvals a
   where a.type_key = p_type and a.record_id = p_ipas
   order by a.round desc limit 1 for update;
  if v_a.id is null then
    -- Submitting opens the Approval. Live tells the section's approvers; Silent opens it with no bell.
    perform public._approval_ensure(p_type, p_ipas, v_mode = 'live' and p_submit);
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
    if v_mode = 'live' and p_submit then
      perform public._approval_notify_needed(v_id);
    end if;
  else
    perform public._approval_reconcile(v_a.id, p_type, p_ipas);
  end if;
end;
$$;
revoke all on function public._approval_ipas_observe(text, uuid, boolean) from public, anon, authenticated;

create or replace function public._approval_ipas_observe_signoff()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := public._approval_ipas_type(new.section::integer);
begin
  -- Filing (section 7) is not in these types.
  if v_type is null
     or public._approval_mode(v_type) = 'off'
     or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    perform public._approval_ipas_observe(v_type, new.ipas_id, tg_op = 'INSERT' and new.role = 'prepared');
  exception when others then
    perform public._approval_log_error(v_type, new.ipas_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_ipas_observe_signoff() from public, anon, authenticated;

-- An IPAS is raised: Delivery's Approval opens (it waits from the start; it is listed once the sign-off can be given).
create or replace function public._approval_ipas_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public._approval_mode('ipas_delivery') = 'off' then
    return null;
  end if;
  begin
    perform public._approval_ensure('ipas_delivery', new.id, false);
  exception when others then
    perform public._approval_log_error('ipas_delivery', new.id, 'ask', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_ipas_ask() from public, anon, authenticated;

-- An IPAS is cancelled or filed: its Approvals follow.
create or replace function public._approval_ipas_observe_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  foreach v_type in array array['ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery'] loop
    if public._approval_mode(v_type) <> 'off' then
      begin
        perform public._approval_ipas_observe(v_type, new.id, false);
      exception when others then
        perform public._approval_log_error(v_type, new.id, 'observe', sqlerrm, sqlstate);
      end;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public._approval_ipas_observe_state() from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270102113000), plus one TYPE BRANCH: the four IPAS types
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
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed') then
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
  -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
  if p_step->>'who_ref' = 'group_task' then
    return public._approval_group_task_person_on_step(p_step->>'key', p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  if p_step->>'who_ref' in ('overtime_requests', 'undertime_requests') then
    return public._approval_timeoff_row_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed') then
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      return public._approval_ipas_describe(p_type, p_record);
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      perform public._approval_ipas_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      return public._approval_ipas_card(p_type, p_record);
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      return public.ipas_can_read();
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      return query select r from public._approval_ipas_records() r;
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
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery' then
      return query select * from public._approval_ipas_old_waiting(p_type);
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

  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  -- Lock the request before the Approval, the order today's decision functions (and Observe after them) take.
  if p_type in ('overtime', 'undertime') then
    perform public._approval_timeoff_row_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery') then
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
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step
     and not (p_type = 'task' and p_step = 'grade')
     and not (p_type = 'group_task' and p_step = 'rate') then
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
    raise exception 'approval_answer: you are not asked to answer this' using errcode = '42501';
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

  -- The next step, for a yes, or for a no on a step whose no moves on.
  if p_answer = 'approved' or coalesce((v_step->>'decline_advances')::boolean, false) then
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
    perform public._approval_notify_needed(v_id);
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
     and not (p_type = 'task' and coalesce((p_detail->>'bulk')::boolean, false));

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

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery (#1518). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery') then
    perform public._approval_ipas_lock(p_record);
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
                                            or public._approval_ipas_may_answer_no(p_type, v_actor))) then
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


-- ---------------------------------------------------------------------------
-- The cores: ipas_sign, ipas_send_back and ipas_undo_approval as they are today, with the person who acts handed in
-- (the engine answers as the person asked, which a caller's own sign-in no longer says). Nothing else changes.
-- ---------------------------------------------------------------------------

create or replace function public._ipas_sign_core(p_actor uuid, p_ipas_id uuid, p_section integer, p_role text, p_decline_signature boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := p_actor;
  v_ipas public.ipas;
  v_prepared public.ipas_signoffs;
  v_row public.ipas_signoffs;
  v_list_key text;
  v_signature text;
  v_notify uuid[] := '{}';
  v_stage text;
  v_filed boolean := false;
  v_waiting text;
begin
  if v_actor is null then
    raise exception 'ipas_sign: not signed in' using errcode = '42501';
  end if;
  if p_section is null or p_role is null or not public._ipas_signoff_pair_ok(p_section, p_role) then
    raise exception 'ipas_sign: section % has no % sign-off', coalesce(public._ipas_section_no(p_section)::text, 'null'), coalesce(p_role, 'null')
      using errcode = '22023';
  end if;

  v_ipas := public._ipas_lock_open('ipas_sign', p_ipas_id);
  v_list_key := public._ipas_signoff_list_key(p_section, p_role);

  if p_role = 'prepared' then
    if not public.has_purchasing_access() then
      raise exception 'ipas_sign: only Purchasing prepares a section' using errcode = '42501';
    end if;
  elsif not public._ipas_on_list(v_list_key, v_actor) then
    -- Every other sign-off belongs to its list, and a Super Admin is no
    -- exception: they sign when they are on it.
    raise exception 'ipas_sign: you are not on the list that may give this sign-off' using errcode = '42501';
  end if;

  -- Section 3 (stored 6) is the Landed Cost check: Purchasing submits it once the
  -- Computation status is LC Odoo Done, and not before.
  if p_section = 6 and p_role = 'prepared'
     and v_ipas.computation_status is distinct from 'lc_odoo_done' then
    raise exception 'ipas_sign: section % can be submitted once the Computation status is LC Odoo Done', public._ipas_section_no(6)
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.ipas_signoffs s
     where s.ipas_id = v_ipas.id and s.section = p_section and s.role = p_role and s.cleared_at is null
  ) then
    raise exception 'ipas_sign: section % is already % on %', public._ipas_section_no(p_section), p_role, v_ipas.number using errcode = '22023';
  end if;

  if p_role = 'approved' and p_section in (1, 3, 6) then
    select * into v_prepared
      from public.ipas_signoffs s
     where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'prepared' and s.cleared_at is null;
    if v_prepared.id is null then
      raise exception 'ipas_sign: section % hasn''t been prepared yet', public._ipas_section_no(p_section) using errcode = '22023';
    end if;
    if v_prepared.signed_by = v_actor then
      raise exception 'ipas_sign: you prepared section %, so someone else approves it', public._ipas_section_no(p_section) using errcode = '42501';
    end if;
  end if;

  if p_section = 7 then
    -- Section 7 (Filing, screen section 4) opens once sections 1, 2 and 3 are
    -- approved (stored 1, 3 and 6). Checked at every step: an approval undone by an
    -- Odoo change closes it again. The gate runs for every section 7 role, so
    -- Approved waits for section 3 too, and so does a Noted or Checked not yet given
    -- (#590); the ones already given stay.
    if not public._ipas_filing_open(v_ipas.id) then
      raise exception 'ipas_sign: section % opens once sections %, %, % and Logistics are signed', public._ipas_section_no(7), public._ipas_section_no(1), public._ipas_section_no(3), public._ipas_section_no(6) using errcode = '22023';
    end if;

    -- Received first; Noted and Checked after it, in any order.
    if p_role in ('noted', 'checked') and not exists (
      select 1 from public.ipas_signoffs s
       where s.ipas_id = v_ipas.id and s.section = 7 and s.role = 'received' and s.cleared_at is null
    ) then
      raise exception 'ipas_sign: Received comes first; % can only be given after it', initcap(p_role) using errcode = '22023';
    end if;

    if p_role = 'approved' then
      if (
        select count(*) from public.ipas_signoffs s
         where s.ipas_id = v_ipas.id and s.section = 7 and s.role in ('received', 'noted', 'checked') and s.cleared_at is null
      ) < 3 then
        raise exception 'ipas_sign: Approved needs Received, Noted and Checked first' using errcode = '22023';
      end if;
      -- #921: whoever gave the Check cannot also file. One person on both lists
      -- could otherwise check and file the same IPAS alone.
      if exists (
        select 1 from public.ipas_signoffs s
         where s.ipas_id = v_ipas.id and s.section = 7 and s.role in ('received', 'noted', 'checked')
           and s.cleared_at is null and s.signed_by = v_actor
      ) then
        raise exception 'ipas_sign: you checked %, so someone else on the Filing approvers list files it', v_ipas.number
          using errcode = '42501';
      end if;
      -- #1124: Filing freezes Landed Cost as final, so no foreign payment may still be waiting for its pesos.
      v_waiting := public._ipas_payments_missing_pesos(v_ipas.id);
      if v_waiting is not null then
        raise exception 'ipas_sign: Filing waits for the pesos of %: %', v_ipas.number, v_waiting
          using errcode = '22023';
      end if;
      if v_ipas.computation_status not in ('lc_odoo_done', 'checked') then
        raise exception 'ipas_sign: % can''t be filed until LC Odoo Done: Landed Cost is still provisional, and Filing freezes it as final', v_ipas.number
          using errcode = '22023';
      end if;
    end if;
  end if;

  if p_decline_signature then
    v_signature := null;
  else
    select e.signature_path into v_signature from public.employees e where e.id = v_actor;
  end if;

  insert into public.ipas_signoffs (ipas_id, section, role, signed_by, signature_declined, signature_version)
  values (v_ipas.id, p_section, p_role, v_actor, coalesce(p_decline_signature, false), v_signature)
  returning * into v_row;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'signed', jsonb_build_object(
    'section', p_section,
    'role', p_role,
    'signoff_id', v_row.id,
    'signature_declined', v_row.signature_declined
  ));

  if p_section = 7 and p_role = 'approved' then
    -- The one point that locks the IPAS. The freeze lets this update through:
    -- the row is still open until it is made.
    update public.ipas
       set state = 'filed', filed_at = now()
     where id = v_ipas.id
    returning * into v_ipas;
    v_filed := true;
    v_stage := 'filed';

    perform public._ipas_write_event(v_ipas.id, v_actor, 'filed', jsonb_build_object(
      'computation_status', v_ipas.computation_status,
      'signoff_id', v_row.id
    ));
  elsif p_role = 'prepared' then
    -- Prepared is ready for approval: tell that section's approval list (never
    -- the person who just prepared it).
    v_stage := 'section_prepared';
    v_notify := public._ipas_list_members(array[public._ipas_signoff_list_key(p_section, 'approved')], v_actor);
  elsif p_section in (1, 3, 6, 8) then
    -- This section is approved. When it was the last of sections 1, 2 and 3 and
    -- section 7 hasn't started, section 7 is ready for Received (#590).
    if public._ipas_filing_open(v_ipas.id)
       and not exists (
         select 1 from public.ipas_signoffs s
          where s.ipas_id = v_ipas.id and s.section = 7 and s.cleared_at is null
       ) then
      v_stage := 'received_ready';
      v_notify := public._ipas_list_members(array['s7_received'], v_actor);
    end if;
  elsif p_role = 'received' then
    v_stage := 'noted_checked_ready';
    v_notify := public._ipas_list_members(array['s7_noted', 's7_checked'], v_actor);
  elsif p_role in ('noted', 'checked') then
    -- Noted and Checked both given: Approved is ready.
    if exists (
      select 1 from public.ipas_signoffs s
       where s.ipas_id = v_ipas.id and s.section = 7
         and s.role = case p_role when 'noted' then 'checked' else 'noted' end
         and s.cleared_at is null
    ) then
      v_stage := 'approve_ready';
      v_notify := public._ipas_list_members(array['s7_approved'], v_actor);
    end if;
  end if;

  return jsonb_build_object(
    'signoff', to_jsonb(v_row),
    'ipas', to_jsonb(v_ipas),
    'section', p_section,
    'role', p_role,
    'stage', v_stage,
    'filed', v_filed,
    'notify_ids', to_jsonb(v_notify)
  );
end;
$$;
revoke all on function public._ipas_sign_core(uuid, uuid, integer, text, boolean) from public, anon, authenticated;

create or replace function public._ipas_send_back_core(p_actor uuid, p_ipas_id uuid, p_section integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := p_actor;
  v_reason text := nullif(btrim(p_reason), '');
  v_ipas public.ipas;
  v_roles text[];
  v_preparers uuid[];
  v_notify uuid[];
  v_cascade text[] := '{}'::text[];
  v_cascade_ids uuid[] := '{}'::uuid[];
begin
  if v_actor is null then
    raise exception 'ipas_send_back: not signed in' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'ipas_send_back: give a reason, so the people who signed know what to fix' using errcode = '22023';
  end if;
  if length(v_reason) > 500 then
    raise exception 'ipas_send_back: the reason is 500 characters at most' using errcode = '22023';
  end if;
  if p_section is null or p_section not in (1, 3, 6, 7) then
    raise exception 'ipas_send_back: only sections 1, 2, 3 and 4 can be returned' using errcode = '22023';
  end if;

  -- Refuses a filed or cancelled IPAS (55000): a filed one is reopened, not returned.
  v_ipas := public._ipas_lock_open('ipas_send_back', p_ipas_id);

  if p_section = 7 then
    -- Anyone on a section 7 list, whichever sign-off they give.
    if not public._ipas_can_sign_section(7, v_actor) then
      raise exception 'ipas_send_back: only a signer of section % returns it', public._ipas_section_no(7) using errcode = '42501';
    end if;

    -- Section 7 is open once sections 1, 2 and 3 are approved (#590: the Filing gate
    -- now includes section 3, stored 6).
    if not public._ipas_filing_open(v_ipas.id) then
      raise exception 'ipas_send_back: section % isn''t open yet; sections %, % and % must be approved first', public._ipas_section_no(7), public._ipas_section_no(1), public._ipas_section_no(3), public._ipas_section_no(6) using errcode = '22023';
    end if;

    with cleared as (
      update public.ipas_signoffs s
         set cleared_at = now(), cleared_by = v_actor, cleared_reason = 'Returned: ' || v_reason
       where s.ipas_id = v_ipas.id
         and s.section = 7
         and s.role in ('received', 'noted', 'checked')
         and s.cleared_at is null
      returning s.role, s.signed_by
    )
    select coalesce(array_agg(role order by role), '{}'::text[]),
           coalesce(array_agg(distinct signed_by) filter (where signed_by is distinct from v_actor), '{}'::uuid[])
      into v_roles, v_notify
      from cleared;

    v_preparers := '{}'::uuid[];
  else
    if not public._ipas_can_sign_section(p_section, v_actor) then
      raise exception 'ipas_send_back: only a signer of section % returns it', public._ipas_section_no(p_section) using errcode = '42501';
    end if;

    with cleared as (
      update public.ipas_signoffs s
         set cleared_at = now(), cleared_by = v_actor, cleared_reason = 'Returned: ' || v_reason
       where s.ipas_id = v_ipas.id
         and s.section = p_section
         and s.role in ('prepared', 'approved')
         and s.cleared_at is null
      returning s.role, s.signed_by
    )
    select coalesce(array_agg(role order by role), '{}'::text[]),
           coalesce(array_agg(distinct signed_by) filter (where role = 'prepared'), '{}'::uuid[])
      into v_roles, v_preparers
      from cleared;

    v_notify := v_preparers;

    -- Section 4 no longer has two approved sections behind it: its open sign-offs go too.
    if cardinality(v_roles) > 0 then
      with cleared as (
        update public.ipas_signoffs s
           set cleared_at = now(), cleared_by = v_actor,
               cleared_reason = 'Section ' || public._ipas_section_no(p_section) || ' returned: ' || v_reason
         where s.ipas_id = v_ipas.id
           and s.section = 7
           and s.role in ('received', 'noted', 'checked')
           and s.cleared_at is null
        returning s.role, s.signed_by
      )
      select coalesce(array_agg(role order by role), '{}'::text[]),
             coalesce(array_agg(distinct signed_by) filter (where signed_by is distinct from v_actor), '{}'::uuid[])
        into v_cascade, v_cascade_ids
        from cleared;
      v_notify := (select coalesce(array_agg(distinct x), '{}'::uuid[]) from unnest(v_notify || v_cascade_ids) as x);
    end if;
  end if;

  if cardinality(v_roles) = 0 then
    raise exception 'ipas_send_back: section % has nothing to return', public._ipas_section_no(p_section) using errcode = '22023';
  end if;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'sent_back', jsonb_build_object(
    'section', p_section,
    'reason', v_reason,
    'cleared', to_jsonb(v_roles),
    'cleared_section_7', to_jsonb(v_cascade)
  ));

  return jsonb_build_object(
    'ipas', to_jsonb(v_ipas),
    'section', p_section,
    'actor_id', v_actor,
    'cleared_roles', to_jsonb(v_roles),
    'cleared_section_7', to_jsonb(v_cascade),
    'preparer_ids', to_jsonb(v_preparers),
    'notify_ids', to_jsonb(v_notify)
  );
end;
$$;
revoke all on function public._ipas_send_back_core(uuid, uuid, integer, text) from public, anon, authenticated;

create or replace function public._ipas_undo_approval_core(p_actor uuid, p_ipas_id uuid, p_section integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := p_actor;
  v_reason text := nullif(btrim(p_reason), '');
  v_ipas public.ipas;
  v_approver uuid;
  v_cascade text[] := '{}'::text[];
  v_cascade_ids uuid[] := '{}'::uuid[];
  v_notify uuid[] := '{}'::uuid[];
begin
  if v_actor is null then
    raise exception 'ipas_undo_approval: not signed in' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'ipas_undo_approval: give a reason, so the approver knows why' using errcode = '22023';
  end if;
  if length(v_reason) > 500 then
    raise exception 'ipas_undo_approval: the reason is 500 characters at most' using errcode = '22023';
  end if;
  if p_section is null or p_section not in (1, 3, 6) then
    raise exception 'ipas_undo_approval: only sections 1, 2 and 3 have an approval to undo' using errcode = '22023';
  end if;

  v_ipas := public._ipas_lock_open('ipas_undo_approval', p_ipas_id);

  if not public._ipas_can_sign_section(p_section, v_actor) then
    raise exception 'ipas_undo_approval: only a signer of section % undoes its approval', public._ipas_section_no(p_section) using errcode = '42501';
  end if;

  update public.ipas_signoffs s
     set cleared_at = now(), cleared_by = v_actor, cleared_reason = 'Approval undone: ' || v_reason
   where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'approved' and s.cleared_at is null
  returning s.signed_by into v_approver;

  if not found then
    raise exception 'ipas_undo_approval: section % has no approval to undo', public._ipas_section_no(p_section) using errcode = '22023';
  end if;

  -- Section 4 stood on both approvals: its open sign-offs go too.
  with cleared as (
    update public.ipas_signoffs s
       set cleared_at = now(), cleared_by = v_actor,
           cleared_reason = 'Section ' || public._ipas_section_no(p_section) || ' approval undone: ' || v_reason
     where s.ipas_id = v_ipas.id
       and s.section = 7
       and s.role in ('received', 'noted', 'checked')
       and s.cleared_at is null
    returning s.role, s.signed_by
  )
  select coalesce(array_agg(role order by role), '{}'::text[]),
         coalesce(array_agg(distinct signed_by) filter (where signed_by is distinct from v_actor), '{}'::uuid[])
    into v_cascade, v_cascade_ids
    from cleared;

  v_notify := v_cascade_ids;
  if v_approver is not null and v_approver is distinct from v_actor then
    v_notify := v_notify || v_approver;
  end if;
  v_notify := (select coalesce(array_agg(distinct x), '{}'::uuid[]) from unnest(v_notify) as x);

  perform public._ipas_write_event(v_ipas.id, v_actor, 'approval_undone', jsonb_build_object(
    'section', p_section,
    'reason', v_reason,
    'approver_id', v_approver,
    'cleared_section_7', to_jsonb(v_cascade)
  ));

  return jsonb_build_object(
    'ipas', to_jsonb(v_ipas),
    'section', p_section,
    'actor_id', v_actor,
    'approver_id', v_approver,
    'cleared_section_7', to_jsonb(v_cascade),
    'notify_ids', to_jsonb(v_notify)
  );
end;
$$;
revoke all on function public._ipas_undo_approval_core(uuid, uuid, integer, text) from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- The old functions hand an approval, a return and an undo to the engine once the type is Live (an old copy of the app
-- reaches it here). Submit stays here: it opens the Approval (Observe) and is not an answer. Everything else is today's
-- core. The same refusals, in the same words, come from the core when the answer is not handed over (a reason too
-- short or too long, a section that cannot be answered).
-- ---------------------------------------------------------------------------
create or replace function public.ipas_sign(p_ipas_id uuid, p_section integer, p_role text, p_decline_signature boolean DEFAULT false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := public._approval_ipas_type(p_section);
  v_res jsonb;
begin
  if v_type is not null and v_actor is not null
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode(v_type) = 'live' then
    if p_role = 'approved' then
      perform public._approval_answer_as(
        v_actor, v_type, p_ipas_id, public._approval_ipas_step(v_type), 'approved', null,
        jsonb_build_object('decline_signature', coalesce(p_decline_signature, false)));
      -- What the old function returns; the engine told the people it asks, so the notice here is only the one that
      -- is not an approval's (Filing is ready for Received).
      return nullif(current_setting('approval.ipas_result', true), '')::jsonb;
    end if;
    v_res := public._ipas_sign_core(v_actor, p_ipas_id, p_section, p_role, p_decline_signature);
    if p_role = 'prepared' then
      -- Submit opened the Approval and the engine told the section's approvers.
      v_res := v_res || jsonb_build_object('notify_ids', '[]'::jsonb);
    end if;
    return v_res;
  end if;
  return public._ipas_sign_core(v_actor, p_ipas_id, p_section, p_role, p_decline_signature);
end;
$$;

create or replace function public.ipas_send_back(p_ipas_id uuid, p_section integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := case when p_section in (1, 3, 6) then public._approval_ipas_type(p_section) end;
  v_reason text := nullif(btrim(p_reason), '');
  v_res jsonb;
begin
  if v_type is not null and v_actor is not null and v_reason is not null and length(v_reason) <= 500
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode(v_type) = 'live' then
    perform public._approval_answer_as(v_actor, v_type, p_ipas_id, 'approve', 'returned', v_reason);
    v_res := nullif(current_setting('approval.ipas_result', true), '')::jsonb;
    -- The engine tells the person who submitted it, with the reason; whoever else the old function names still hears.
    return v_res || jsonb_build_object(
      'preparer_ids', '[]'::jsonb,
      'notify_ids', coalesce((
        select jsonb_agg(x) from jsonb_array_elements(coalesce(v_res->'notify_ids', '[]'::jsonb)) x
         where not coalesce(v_res->'preparer_ids', '[]'::jsonb) @> jsonb_build_array(x)), '[]'::jsonb));
  end if;
  return public._ipas_send_back_core(v_actor, p_ipas_id, p_section, p_reason);
end;
$$;

create or replace function public.ipas_undo_approval(p_ipas_id uuid, p_section integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_type text := case when p_section in (1, 3, 6) then public._approval_ipas_type(p_section) end;
  v_reason text := nullif(btrim(p_reason), '');
begin
  if v_type is not null and v_actor is not null and v_reason is not null and length(v_reason) <= 500
     and coalesce(current_setting('approval.engine', true), '') <> 'on'
     and public._approval_mode(v_type) = 'live' then
    perform public.approval_take_back(v_type, p_ipas_id, 'approve', v_reason);
    return nullif(current_setting('approval.ipas_result', true), '')::jsonb;
  end if;
  return public._ipas_undo_approval_core(v_actor, p_ipas_id, p_section, p_reason);
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers: a sign-off given or cleared on the old path, an IPAS raised, an IPAS cancelled or filed
-- ---------------------------------------------------------------------------
drop trigger if exists ipas_signoffs_approval_observe on public.ipas_signoffs;
create trigger ipas_signoffs_approval_observe after insert or update of cleared_at on public.ipas_signoffs
  for each row execute function public._approval_ipas_observe_signoff();

drop trigger if exists ipas_approval_ask on public.ipas;
create trigger ipas_approval_ask after insert on public.ipas
  for each row execute function public._approval_ipas_ask();

drop trigger if exists ipas_approval_observe on public.ipas;
create trigger ipas_approval_observe after update of state on public.ipas
  for each row when (old.state is distinct from new.state)
  execute function public._approval_ipas_observe_state();
