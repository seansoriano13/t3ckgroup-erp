-- ============================================================================
-- #1523 (spec #1508, ADR 0057): Time off in the approval engine: SIL leave, LWOP and Offset.
--   Types   sil_leave, lwop_leave, offset_leave. The record id is the leave group (leave_group_id).
--   Steps   Department head, then HR. A head's no does not close it: it moves on to HR (decline_advances),
--           who may override it with a reason (the module's hr_override) or decline. HR's no ends it.
--   Parts   the four parts for the three types, in the same fixed list as every type. Apply reuses today's
--           decision functions (decide_*, undo_*) and today's head-stage writes, so balances, hashes and
--           signatures come out as they do today. It never re-does their maths.
--   Observe an answer, an undo or a withdrawal made through the old path is reported to the engine
--           (reconciled from Describe), so an old copy of the app still reaches it.
--   Core    (a) a step can say its no moves on (approval_steps.decline_advances);
--           (b) every answer tells the person asking (the people on the record), not only the last one;
--           (c) a type can let anyone asked at a step take an answer back (approval_types.anyone_takes_back),
--               as every HR officer can undo a decision today;
--           (d) a step the record never needs (no department head routed) is left out when it opens.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

alter table public.approval_steps add column if not exists decline_advances boolean not null default false;
alter table public.approval_types add column if not exists anyone_takes_back boolean not null default false;

-- ---------------------------------------------------------------------------
-- Seed: three types, two steps each. Never touches a mode already set.
-- ---------------------------------------------------------------------------
insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values
  ('sil_leave', 'hr', 'SIL leave', 'off', false, true, 'SIL_LEAVE_APPROVAL', true),
  ('lwop_leave', 'hr', 'LWOP', 'off', false, true, 'LWOP_LEAVE_APPROVAL', true),
  ('offset_leave', 'hr', 'Offset', 'off', false, true, 'OFFSET_LEAVE_APPROVAL', true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked, decline_advances)
values
  ('sil_leave', 'head', 1, 'Department head', 'head', 'sil_leaves', array['approved', 'declined'], 1, true, false, true),
  ('sil_leave', 'hr', 2, 'HR', 'hr', 'sil_leaves', array['approved', 'declined'], 1, true, true, false),
  ('lwop_leave', 'head', 1, 'Department head', 'head', 'lwop_leaves', array['approved', 'declined'], 1, true, false, true),
  ('lwop_leave', 'hr', 2, 'HR', 'hr', 'lwop_leaves', array['approved', 'declined'], 1, true, true, false),
  ('offset_leave', 'head', 1, 'Department head', 'head', 'offset_leaves', array['approved', 'declined'], 1, true, false, true),
  ('offset_leave', 'hr', 2, 'HR', 'hr', 'offset_leaves', array['approved', 'declined'], 1, true, true, false)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- Small helpers (leave)
-- ---------------------------------------------------------------------------
-- The people who run Time off: HR, a Super Admin, or someone who may manage leaves.
create or replace function public._approval_time_off_staff()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id from public.employees e
   where not coalesce(e.is_deleted, false)
     and (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false));
$$;
revoke all on function public._approval_time_off_staff() from public, anon, authenticated;

-- The leave table a type lives in. A fixed list in code.
create or replace function public._approval_leave_table(p_type text)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_type
    when 'sil_leave' then 'sil_leaves'
    when 'lwop_leave' then 'lwop_leaves'
    when 'offset_leave' then 'offset_leaves'
  end;
$$;
revoke all on function public._approval_leave_table(text) from public, anon, authenticated;

-- One leave group as one row: the first day speaks for the head stage, the days are summed.
create or replace function public._approval_leave_group(p_table text, p_record uuid)
returns table (
  employee_id uuid, head_id uuid, head_status text, head_note text, head_decided_at timestamptz,
  hr_override boolean, status text, hr_notes text, hr_processed_by uuid, hr_processed_at timestamptz,
  total_hours numeric, approved_hours numeric, dates date[], created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_table = 'sil_leaves' then
    return query
      select f.employee_id, f.head_id, f.head_status, f.head_note, f.head_decided_at, f.hr_override, f.status,
             f.hr_notes, f.hr_processed_by, f.hr_processed_at,
             (select coalesce(sum(x.hours), 0) from public.sil_leaves x where x.leave_group_id = p_record),
             null::numeric,
             (select array_agg(x.date order by x.date) from public.sil_leaves x where x.leave_group_id = p_record),
             f.created_at
        from public.sil_leaves f where f.leave_group_id = p_record order by f.id limit 1;
  elsif p_table = 'lwop_leaves' then
    return query
      select f.employee_id, f.head_id, f.head_status, f.head_note, f.head_decided_at, f.hr_override, f.status,
             f.hr_notes, f.hr_processed_by, f.hr_processed_at,
             (select coalesce(sum(x.hours), 0) from public.lwop_leaves x where x.leave_group_id = p_record),
             null::numeric,
             (select array_agg(x.date order by x.date) from public.lwop_leaves x where x.leave_group_id = p_record),
             f.created_at
        from public.lwop_leaves f where f.leave_group_id = p_record order by f.id limit 1;
  elsif p_table = 'offset_leaves' then
    return query
      select f.employee_id, f.head_id, f.head_status, f.head_note, f.head_decided_at, f.hr_override, f.status,
             f.hr_notes, f.hr_processed_by, f.hr_processed_at,
             (select coalesce(sum(x.hours), 0) from public.offset_leaves x where x.leave_group_id = p_record),
             (select sum(x.approved_hours) from public.offset_leaves x where x.leave_group_id = p_record),
             (select array_agg(x.date order by x.date) from public.offset_leaves x where x.leave_group_id = p_record),
             f.created_at
        from public.offset_leaves f where f.leave_group_id = p_record order by f.id limit 1;
  end if;
end;
$$;
revoke all on function public._approval_leave_group(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who is asked (head and HR steps of Time off). Never the applicant, even when they are the head or HR.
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
  if p_step->>'who_kind' = 'list' then
    return query
      select l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref' and not coalesce(e.is_deleted, false);
    return;
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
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
  if p_step->>'who_kind' = 'list' then
    return exists (
      select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref'
        and l.employee_id = p_actor
        and not coalesce(e.is_deleted, false)
    );
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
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

-- ---------------------------------------------------------------------------
-- Describe, Apply, Card, can-read, records: Request approval as before, plus the three leave types
-- ---------------------------------------------------------------------------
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
    else
      raise exception '_approval_records: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_records(text) from public, anon, authenticated;

-- What the old pages show each person, for the agreement check: the head's own queue, and HR's list.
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
    else
      raise exception '_approval_old_waiting: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_old_waiting(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Opening: a step the record never needs is left out; a record already part-way opens at its step
-- ---------------------------------------------------------------------------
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
    -- Already answered through the module's fields: keep that as the answer.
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
-- Answering: (as #1512) plus a no that moves on, and every answer is told to the person asking
-- ---------------------------------------------------------------------------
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
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  if not public._approval_person_on_step(v_step, p_record, p_actor) then
    raise exception 'approval_answer: you are not asked to answer this' using errcode = '42501';
  end if;

  v_needed := coalesce((v_step->>'people_needed')::integer, 1);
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
   where not coalesce(e.is_deleted, false) and e.id <> p_actor;

  return public._approval_read(v_id, p_actor);
end;
$$;
revoke all on function public._approval_answer_as(uuid, text, uuid, text, text, text, jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Take an answer back: (as #1509) plus, for Time off, any HR officer, as undo works today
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

-- ---------------------------------------------------------------------------
-- Ask (a request is filed) and Observe (an answer, undo or withdrawal on the old path)
-- ---------------------------------------------------------------------------
-- A request is filed: the Approval opens. Live tells the people asked; Silent opens it with no bell.
create or replace function public._approval_leave_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := tg_argv[0];
  v_mode text := public._approval_mode(tg_argv[0]);
  v_group uuid;
begin
  if v_mode = 'off' then
    return null;
  end if;
  for v_group in select distinct n.leave_group_id from newrows n loop
    begin
      perform public._approval_ensure(v_type, v_group, v_mode = 'live');
    exception when others then
      perform public._approval_log_error(v_type, v_group, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$$;
revoke all on function public._approval_leave_ask() from public, anon, authenticated;

-- Bring the engine's Approval in line with what the module's fields say. Idempotent.
create or replace function public._approval_reconcile(p_approval uuid, p_type text, p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = Observe).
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
        update public.approval_answers set cleared_at = now(), cleared_reason = 'changed on the old path'
         where approval_id = p_approval and step_key = v_step->>'key' and cleared_at is null;
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (p_approval, v_step->>'key', nullif(v_want->>'by', '')::uuid, v_want->>'answer',
                nullif(v_want->>'reason', ''), coalesce(v_want->'detail', '{}'::jsonb) || jsonb_build_object('via', 'old path'),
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
$$;
revoke all on function public._approval_reconcile(uuid, text, uuid) from public, anon, authenticated;

create or replace function public._approval_observe_leave()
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
    v_had := exists (select 1 from public.approvals a where a.type_key = v_type and a.record_id = new.leave_group_id);
    v_id := public._approval_ensure(v_type, new.leave_group_id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this.
      return null;
    end if;
    perform public._approval_reconcile(v_id, v_type, new.leave_group_id);
  exception when others then
    perform public._approval_log_error(v_type, new.leave_group_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_leave() from public, anon, authenticated;

drop trigger if exists sil_leaves_approval_ask on public.sil_leaves;
create trigger sil_leaves_approval_ask after insert on public.sil_leaves
  referencing new table as newrows for each statement execute function public._approval_leave_ask('sil_leave');
drop trigger if exists lwop_leaves_approval_ask on public.lwop_leaves;
create trigger lwop_leaves_approval_ask after insert on public.lwop_leaves
  referencing new table as newrows for each statement execute function public._approval_leave_ask('lwop_leave');
drop trigger if exists offset_leaves_approval_ask on public.offset_leaves;
create trigger offset_leaves_approval_ask after insert on public.offset_leaves
  referencing new table as newrows for each statement execute function public._approval_leave_ask('offset_leave');

drop trigger if exists sil_leaves_approval_observe on public.sil_leaves;
create trigger sil_leaves_approval_observe after update on public.sil_leaves for each row
  when (old.status is distinct from new.status or old.head_status is distinct from new.head_status
        or old.hr_override is distinct from new.hr_override)
  execute function public._approval_observe_leave('sil_leave');
drop trigger if exists lwop_leaves_approval_observe on public.lwop_leaves;
create trigger lwop_leaves_approval_observe after update on public.lwop_leaves for each row
  when (old.status is distinct from new.status or old.head_status is distinct from new.head_status
        or old.hr_override is distinct from new.hr_override)
  execute function public._approval_observe_leave('lwop_leave');
drop trigger if exists offset_leaves_approval_observe on public.offset_leaves;
create trigger offset_leaves_approval_observe after update on public.offset_leaves for each row
  when (old.status is distinct from new.status or old.head_status is distinct from new.head_status
        or old.hr_override is distinct from new.hr_override)
  execute function public._approval_observe_leave('offset_leave');
