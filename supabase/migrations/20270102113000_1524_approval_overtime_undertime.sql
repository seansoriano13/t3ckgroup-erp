-- ============================================================================
-- #1524 (spec #1508, ADR 0057): Overtime and Undertime in the approval engine.
--   Types   overtime, undertime. The record id is the request's own id (overtime_requests.id, undertime_requests.id).
--   Steps   Department head, then HR, as Time off (#1523). A head's no does not close it: it moves on to HR, who may
--           override it with a reason (the module's hr_override) or decline. HR's no ends it.
--   Parts   Apply reuses today's decision functions (decide_overtime_request, decide_undertime_request,
--           undo_overtime_decision, undo_undertime_decision) and today's head-stage writes, so hours, credits,
--           hashes and signatures come out as they do today. It never re-does their maths. An undo of overtime whose
--           credited hours were already spent is refused by undo_overtime_decision, and nothing is saved.
--           Overtime's yes says how the hours are credited (detail.credit = offset or paid) and may carry fewer hours
--           (detail.approved_hours); undertime's yes may carry fewer hours.
--   Observe an answer, an undo or a withdrawal made through the old path is reported to the engine
--           (reconciled from Describe), so an old copy of the app still reaches it.
--   Core    TYPE BRANCH: overtime, undertime in every shared function (see 20270101160000 for how a type is added).
--           Two fixes the leave migration (#1523) does not have, kept out of that code on purpose:
--           (a) lock order: the answer and the take-back lock the request first, then the Approval, the order the old
--               decision functions and Observe take, so the two paths cannot wait on each other;
--           (b) HR cannot approve over a department head who has not answered at all: it needs the head's yes or no
--               first (today's decision function refuses it the same way). The override is for a head's no.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Seed: two types, two steps each. Never touches a mode already set.
-- ---------------------------------------------------------------------------
insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values
  ('overtime', 'hr', 'Overtime', 'off', false, true, 'OVERTIME_APPROVAL', true),
  ('undertime', 'hr', 'Undertime', 'off', false, true, 'UNDERTIME_APPROVAL', true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked, decline_advances)
values
  ('overtime', 'head', 1, 'Department head', 'head', 'overtime_requests', array['approved', 'declined'], 1, true, false, true),
  ('overtime', 'hr', 2, 'HR', 'hr', 'overtime_requests', array['approved', 'declined'], 1, true, true, false),
  ('undertime', 'head', 1, 'Department head', 'head', 'undertime_requests', array['approved', 'declined'], 1, true, false, true),
  ('undertime', 'hr', 2, 'HR', 'hr', 'undertime_requests', array['approved', 'declined'], 1, true, true, false)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- Small helpers (overtime, undertime)
-- ---------------------------------------------------------------------------
-- The table a type lives in. A fixed list in code.
create or replace function public._approval_timeoff_row_table(p_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_type
    when 'overtime' then 'overtime_requests'
    when 'undertime' then 'undertime_requests'
  end;
$$;
revoke all on function public._approval_timeoff_row_table(text) from public, anon, authenticated;

-- One request as one row. Undertime has no credited hours of its own; its approved hours are read as they are.
create or replace function public._approval_timeoff_row(p_table text, p_record uuid)
returns table (
  employee_id uuid, head_id uuid, head_status text, head_note text, head_decided_at timestamptz,
  hr_override boolean, status text, hr_notes text, hr_processed_by uuid, hr_processed_at timestamptz,
  hours numeric, approved_hours numeric, work_date date, created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_table = 'overtime_requests' then
    return query
      select f.employee_id, f.head_id, f.head_status, f.head_note, f.head_decided_at, f.hr_override, f.status,
             f.hr_notes, f.hr_processed_by, f.hr_processed_at, f.hours, f.approved_hours, f.date, f.created_at
        from public.overtime_requests f where f.id = p_record;
  elsif p_table = 'undertime_requests' then
    return query
      select f.employee_id, f.head_id, f.head_status, f.head_note, f.head_decided_at, f.hr_override, f.status,
             f.hr_notes, f.hr_processed_by, f.hr_processed_at, f.hours, f.approved_hours, f.date, f.created_at
        from public.undertime_requests f where f.id = p_record;
  end if;
end;
$$;
revoke all on function public._approval_timeoff_row(text, uuid) from public, anon, authenticated;

-- Lock the request. The old decision functions lock the request first and Observe then locks the Approval, so
-- the engine takes them in that order too, and the two paths cannot wait on each other.
create or replace function public._approval_timeoff_row_lock(p_type text, p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  execute format('select 1 from public.%I where id = $1 for update', public._approval_timeoff_row_table(p_type)) using p_record;
end;
$$;
revoke all on function public._approval_timeoff_row_lock(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who is asked (head and HR steps). Never the applicant, even when they are the head or HR.
-- ---------------------------------------------------------------------------
create or replace function public._approval_timeoff_row_step_people(p_step jsonb, p_record uuid)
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
  select g.employee_id, g.head_id into v_applicant, v_head
    from public._approval_timeoff_row(p_step->>'who_ref', p_record) g;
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
end;
$$;
revoke all on function public._approval_timeoff_row_step_people(jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_timeoff_row_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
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
  select g.employee_id, g.head_id into v_applicant, v_head
    from public._approval_timeoff_row(p_step->>'who_ref', p_record) g;
  if v_applicant is null or p_actor = v_applicant then
    return false;
  end if;
  return exists (
    select 1 from public.employees e
     where e.id = p_actor and not coalesce(e.is_deleted, false)
       and ((p_step->>'who_kind' = 'head' and v_head = p_actor)
            or coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false)));
end;
$$;
revoke all on function public._approval_timeoff_row_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Describe, Card, can-read, records, old waiting
-- ---------------------------------------------------------------------------
create or replace function public._approval_timeoff_row_describe(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  g record;
  v_has_head boolean;
  v_state text;
  v_closed boolean;
  v_answers jsonb := '[]'::jsonb;
begin
  select * into g from public._approval_timeoff_row(public._approval_timeoff_row_table(p_type), p_record);
  if g.employee_id is null then
    return null;
  end if;
  v_state := case when g.status = 'PENDING' then 'waiting'
                  when g.status like 'APPROVED%' then 'approved'
                  when g.status = 'REJECTED' then 'declined'
                  when g.status = 'CANCELLED' then 'cancelled' end;
  if v_state is null then
    return null;
  end if;
  v_closed := v_state in ('approved', 'declined');
  -- A request filed without a routed head has no head step.
  v_has_head := g.head_id is not null or g.head_status <> 'APPROVED';
  if v_has_head and g.head_status in ('APPROVED', 'REJECTED') then
    v_answers := v_answers || jsonb_build_array(jsonb_build_object(
      'step', 'head', 'answer', case g.head_status when 'APPROVED' then 'approved' else 'declined' end,
      'by', g.head_id, 'reason', g.head_note, 'at', g.head_decided_at));
  end if;
  if v_closed then
    v_answers := v_answers || jsonb_build_array(jsonb_build_object(
      'step', 'hr', 'answer', case v_state when 'approved' then 'approved' else 'declined' end,
      'by', g.hr_processed_by, 'reason', g.hr_notes, 'at', g.hr_processed_at,
      'detail', (case when g.approved_hours is not null then jsonb_build_object('approved_hours', g.approved_hours) else '{}'::jsonb end)
                || (case when p_type = 'overtime' and g.status = 'APPROVED_OFFSET' then jsonb_build_object('credit', 'offset')
                         when p_type = 'overtime' and g.status = 'APPROVED_PAID' then jsonb_build_object('credit', 'paid')
                         else '{}'::jsonb end)
                || (case when g.hr_override then jsonb_build_object('override', true) else '{}'::jsonb end)));
  end if;
  return jsonb_build_object(
    'state', v_state,
    'by', case when v_closed then g.hr_processed_by end,
    'at', case when v_closed then g.hr_processed_at end,
    'reason', case when v_closed then g.hr_notes end,
    'opener', g.employee_id,
    'notify', jsonb_build_array(g.employee_id),
    'current', case when v_has_head and g.head_status = 'PENDING' then 'head' else 'hr' end,
    'skip', case when v_has_head then '[]'::jsonb else jsonb_build_array('head') end,
    -- A withdrawn request keeps the answers it had; they are not re-read.
    'answers', case when v_state = 'cancelled' then null else v_answers end
  );
end;
$$;
revoke all on function public._approval_timeoff_row_describe(text, uuid) from public, anon, authenticated;

create or replace function public._approval_timeoff_row_card(p_type text, p_record uuid)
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
  v_day text;
begin
  select * into g from public._approval_timeoff_row(public._approval_timeoff_row_table(p_type), p_record);
  if g.employee_id is null then
    return null;
  end if;
  select e.name into v_name from public.employees e where e.id = g.employee_id;
  select t.label into v_label from public.approval_types t where t.key = p_type;
  v_day := to_char(g.work_date, 'FMDD Mon YYYY');
  return jsonb_build_object(
    'noun', v_label,
    'ref', v_day,
    'title', trim_scale(g.hours)::text || ' hrs ' || v_label,
    'person_id', g.employee_id,
    'person_name', v_name,
    'summary', left(coalesce(v_name, 'An employee') || ': ' || trim_scale(g.hours)::text || ' hrs ' || v_label || ' (' || v_day || ')', 280),
    'opened_at', g.created_at,
    'listable', g.status = 'PENDING'
  );
end;
$$;
revoke all on function public._approval_timeoff_row_card(text, uuid) from public, anon, authenticated;

create or replace function public._approval_timeoff_row_can_read(p_type text, p_record uuid)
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
  -- The person who filed it, the routed head, and the people who run Time off.
  v_me := public.get_employee_id();
  if v_me is null then
    return false;
  end if;
  return exists (
    select 1 from public._approval_timeoff_row(public._approval_timeoff_row_table(p_type), p_record) g
     where g.employee_id = v_me or g.head_id = v_me
        or exists (select 1 from public._approval_time_off_staff() s where s = v_me)
  );
end;
$$;
revoke all on function public._approval_timeoff_row_can_read(text, uuid) from public, anon, authenticated;

create or replace function public._approval_timeoff_row_records(p_type text)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
begin
  return query execute format('select r.id from public.%I r', public._approval_timeoff_row_table(p_type));
end;
$$;
revoke all on function public._approval_timeoff_row_records(text) from public, anon, authenticated;

-- What the old pages show each person, for the agreement check: the head's own queue, and HR's list.
create or replace function public._approval_timeoff_row_old_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
begin
  return query execute format($q$
    select p.person, w.id
      from (select l.id, l.employee_id as applicant,
                   case when l.head_id is not null and l.head_status = 'PENDING' then l.head_id end as head
              from public.%I l where l.status = 'PENDING') w
      cross join lateral (
        select s as person from public._approval_time_off_staff() s
        union select w.head where w.head is not null
      ) p
     where p.person <> w.applicant
       and exists (select 1 from public.employees e where e.id = p.person and not coalesce(e.is_deleted, false))
  $q$, public._approval_timeoff_row_table(p_type));
end;
$$;
revoke all on function public._approval_timeoff_row_old_waiting(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Apply: today's decision and undo functions, and today's head-stage write
-- ---------------------------------------------------------------------------
create or replace function public._approval_timeoff_row_apply(
  p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_table text := public._approval_timeoff_row_table(p_type);
  g record;
  v_status text;
  v_sig text;
  v_hours numeric;
begin
  -- Lock the request first, as today's decision functions do.
  perform public._approval_timeoff_row_lock(p_type, p_record);
  select * into g from public._approval_timeoff_row(v_table, p_record);
  if g.employee_id is null then
    raise exception 'Request not found.' using errcode = 'P0002';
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
                   'head_signature_version = $3, head_id = $4 where id = $5', v_table)
      using case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end, p_reason, v_sig, p_actor, p_record;
    return;
  end if;

  -- The HR step.
  if g.status = 'CANCELLED' then
    raise exception 'This request was withdrawn.' using errcode = '22023';
  end if;
  if p_answer = 'taken_back' or g.status <> 'PENDING' then
    -- Undo, as HR does today (a change of mind is an undo, then the new decision). Overtime whose credited hours
    -- were already spent is refused here, and nothing is saved.
    if p_type = 'overtime' then
      perform public.undo_overtime_decision(p_record, p_actor);
    else
      perform public.undo_undertime_decision(p_record, p_actor);
    end if;
    if p_answer = 'taken_back' then
      return;
    end if;
    select * into g from public._approval_timeoff_row(v_table, p_record);
  end if;

  -- Approving before the head said yes, or over the head's no, is HR's override, and it needs a reason.
  -- A head who has not answered at all is not a no: today's decision function refuses that, and so does this.
  if p_answer = 'approved' and g.head_status <> 'APPROVED' and not g.hr_override then
    if g.head_status = 'PENDING' then
      raise exception 'The department head has not answered yet. Answer for the head, or wait for them.' using errcode = '22023';
    end if;
    if p_reason is null then
      raise exception 'Approving over the department head needs a reason.' using errcode = '22023';
    end if;
    execute format('update public.%I set hr_override = true where id = $1', v_table) using p_record;
  end if;

  v_hours := case when p_answer = 'approved' then nullif(p_detail->>'approved_hours', '')::numeric end;
  if p_type = 'overtime' then
    v_status := case when p_answer <> 'approved' then 'REJECTED'
                     when p_detail->>'credit' = 'offset' then 'APPROVED_OFFSET'
                     when p_detail->>'credit' = 'paid' then 'APPROVED_PAID' end;
    if v_status is null then
      raise exception 'Say whether the approved hours are credited as Offset or paid.' using errcode = '22023';
    end if;
    perform public.decide_overtime_request(p_record, v_status, v_hours, p_reason, p_actor);
  else
    perform public.decide_undertime_request(p_record, case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end,
                                            v_hours, p_reason, p_actor);
  end if;
end;
$$;
revoke all on function public._approval_timeoff_row_apply(text, uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ask (a request is filed) and Observe (an answer, undo or withdrawal on the old path)
-- ---------------------------------------------------------------------------
-- A request is filed: the Approval opens. Live tells the people asked; Silent opens it with no bell.
create or replace function public._approval_timeoff_row_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := tg_argv[0];
  v_mode text := public._approval_mode(tg_argv[0]);
  v_id uuid;
begin
  if v_mode = 'off' then
    return null;
  end if;
  for v_id in select n.id from newrows n loop
    begin
      perform public._approval_ensure(v_type, v_id, v_mode = 'live');
    exception when others then
      perform public._approval_log_error(v_type, v_id, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$$;
revoke all on function public._approval_timeoff_row_ask() from public, anon, authenticated;

create or replace function public._approval_timeoff_row_observe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := tg_argv[0];
  v_id uuid;
  v_had boolean;
begin
  if public._approval_mode(tg_argv[0]) = 'off'
     or coalesce(current_setting('approval.engine', true), '') = 'on' then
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
  exception when others then
    perform public._approval_log_error(v_type, new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_timeoff_row_observe() from public, anon, authenticated;

drop trigger if exists overtime_requests_approval_ask on public.overtime_requests;
create trigger overtime_requests_approval_ask after insert on public.overtime_requests
  referencing new table as newrows for each statement execute function public._approval_timeoff_row_ask('overtime');
drop trigger if exists undertime_requests_approval_ask on public.undertime_requests;
create trigger undertime_requests_approval_ask after insert on public.undertime_requests
  referencing new table as newrows for each statement execute function public._approval_timeoff_row_ask('undertime');

drop trigger if exists overtime_requests_approval_observe on public.overtime_requests;
create trigger overtime_requests_approval_observe after update on public.overtime_requests for each row
  when (old.status is distinct from new.status or old.head_status is distinct from new.head_status
        or old.hr_override is distinct from new.hr_override)
  execute function public._approval_timeoff_row_observe('overtime');
drop trigger if exists undertime_requests_approval_observe on public.undertime_requests;
create trigger undertime_requests_approval_observe after update on public.undertime_requests for each row
  when (old.status is distinct from new.status or old.head_status is distinct from new.head_status
        or old.hr_override is distinct from new.hr_override)
  execute function public._approval_timeoff_row_observe('undertime');

-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270102112000), plus one TYPE BRANCH: overtime and undertime each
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
  if not (public._approval_person_on_step(v_step, p_record, p_actor)
          or (p_type = 'group_task' and p_step = 'rate' and public._approval_group_task_can_rate(p_record, p_actor))) then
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

-- ---------------------------------------------------------------------------
-- Take an answer back: (as #1523) plus the request is locked before the Approval for overtime and undertime
-- ---------------------------------------------------------------------------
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
     and not (v_type.anyone_takes_back and public._approval_person_on_step(v_step, p_record, v_actor)) then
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
