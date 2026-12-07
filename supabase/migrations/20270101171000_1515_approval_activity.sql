-- ============================================================================
-- #1515 (spec #1508, ADR 0057): Activities move into the approval engine.
--   Type    activity. The record id is the Activity's own id (meeting_requests.id).
--   Steps   One step, HR. HR or a Super Admin answers (Approve, Decline, Return), never the person who
--           filed it. An Activity approved by rule today (its filer is HR or a Super Admin, or its type needs
--           no HR) is already approved when it is filed, so the engine opens it approved and asks no one.
--   Parts   Describe, Apply, Card, Observe in _approval_activity_*. Apply writes the module's own fields and
--           history line exactly as decide_meeting_request does today (the Calendar reads them), and tells the
--           Lead and Participants it is on, as the app did.
--   Rounds  A Return closes the round; sending it again (or an approved Activity going back to HR after an
--           edit) opens a new round. A cancel stops it waiting. Observe follows all of these made on the old path.
--   Old     decide_meeting_request hands the answer to the engine once the type is Live, with the same refusals.
--   Reads   The Approval is shown to the person who filed it, the Lead, the Participants, HR and Super Admins
--           (the Calendar shows everyone the Activity itself; its HR note stays with these people).
-- Shared part functions carry one clearly marked "TYPE BRANCH: activity" each, on top of the latest definitions
-- (20270101160000), so no earlier type's branch is dropped.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base)
values ('activity', 'hr', 'Activity', 'off', true, false, 'ACTIVITY_APPROVAL')
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('activity', 'hr', 1, 'HR', 'hr', 'activity', array['approved', 'declined', 'returned'], 1, true, true)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- The Activity's own parts
-- ---------------------------------------------------------------------------
-- HR and Super Admins: the only people who decide an Activity.
create or replace function public._approval_activity_staff()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id from public.employees e
   where not coalesce(e.is_deleted, false)
     and (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false));
$$;
revoke all on function public._approval_activity_staff() from public, anon, authenticated;

-- Who is asked: HR and Super Admins, never the person who filed it.
create or replace function public._approval_activity_step_people(p_record uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select s from public._approval_activity_staff() s
   where exists (select 1 from public.meeting_requests m where m.id = p_record and m.applicant_id <> s);
$$;
revoke all on function public._approval_activity_step_people(uuid) from public, anon, authenticated;

create or replace function public._approval_activity_person_on_step(p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select p_actor is not null
     and exists (select 1 from public.meeting_requests m where m.id = p_record and m.applicant_id <> p_actor)
     and exists (select 1 from public._approval_activity_staff() s where s = p_actor);
$$;
revoke all on function public._approval_activity_person_on_step(uuid, uuid) from public, anon, authenticated;

-- What the Activity's own fields say. PENDING_HEAD is a retired state nothing writes any more: no Approval.
create or replace function public._approval_activity_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  m public.meeting_requests;
  v_state text;
  v_answers jsonb;
begin
  select * into m from public.meeting_requests where id = p_record;
  if m.id is null then
    return null;
  end if;
  v_state := case m.status when 'PENDING_HR' then 'waiting' when 'APPROVED' then 'approved'
                           when 'DECLINED' then 'declined' when 'RETURNED' then 'returned'
                           when 'CANCELLED' then 'cancelled' end;
  if v_state is null then
    return null;
  end if;
  v_answers := case
    when v_state = 'waiting' then '[]'::jsonb
    when v_state = 'cancelled' then null
    -- No HR answer on an approved one: it was approved by rule when it was filed.
    when m.hr_decided_by is null and v_state = 'approved' then
      jsonb_build_array(jsonb_build_object('step', 'hr', 'answer', 'approved', 'by', null, 'reason', null,
                                           'at', m.created_at, 'detail', jsonb_build_object('by_rule', true)))
    else jsonb_build_array(jsonb_build_object('step', 'hr', 'answer', v_state, 'by', m.hr_decided_by,
                                              'reason', m.hr_note, 'at', m.hr_decided_at))
  end;
  return jsonb_build_object(
    'state', v_state,
    'by', case when v_state in ('approved', 'declined', 'returned') then m.hr_decided_by end,
    'at', case when v_state in ('approved', 'declined', 'returned') then coalesce(m.hr_decided_at, m.created_at) end,
    'reason', case when v_state in ('approved', 'declined', 'returned') then m.hr_note end,
    'opener', m.applicant_id,
    'notify', jsonb_build_array(m.applicant_id),
    'current', 'hr',
    'answers', v_answers
  );
end;
$$;
revoke all on function public._approval_activity_describe(uuid) from public, anon, authenticated;

-- The module's work for an answer: today's decide_meeting_request, as the engine's Apply.
create or replace function public._approval_activity_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_req public.meeting_requests;
  v_to text;
  v_action text;
  v_decision text;
  v_label text;
  v_name text;
  v_when text;
  v_actor_name text;
begin
  if p_answer not in ('approved', 'declined', 'returned') then
    raise exception 'Activity answers cannot be taken back.' using errcode = '22023';
  end if;
  select * into v_req from public.meeting_requests where id = p_record for update;
  if v_req.id is null then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;
  if v_req.status <> 'PENDING_HR' then
    raise exception 'This Activity is not waiting for a decision.' using errcode = '22023';
  end if;
  -- The engine's own check: today this relies on the caller's row access, which does not apply here.
  if v_req.applicant_id = p_actor then
    raise exception 'You cannot decide your own Activity.' using errcode = '42501';
  end if;
  if not exists (select 1 from public._approval_activity_staff() s where s = p_actor) then
    raise exception 'Only HR can decide an Activity.' using errcode = '42501';
  end if;

  v_to := case p_answer when 'approved' then 'APPROVED' when 'declined' then 'DECLINED' else 'RETURNED' end;
  v_action := case p_answer when 'approved' then 'HR_APPROVED' when 'declined' then 'HR_DECLINED' else 'HR_RETURNED' end;

  update public.meeting_requests set
    status = v_to,
    hr_decided_by = p_actor,
    hr_decided_at = now(),
    hr_note = p_reason,
    return_note = case when p_answer = 'returned' then p_reason else return_note end,
    returned_by = case when p_answer = 'returned' then p_actor else returned_by end
  where id = p_record;

  perform public.log_meeting_request_event(p_record, p_actor, v_action, v_req.status, v_to, null, p_reason);

  select coalesce(t.name, 'Activity') into v_label
    from (select 1) x left join public.activity_type_settings t on t.activity_type = v_req.activity_type;
  select name into v_actor_name from public.employees where id = p_actor;
  v_when := to_char(v_req.starts_at at time zone 'Asia/Manila', 'FMMon FMDD, YYYY FMHH12:MI AM');
  -- The same line the HR's Activity Log shows today.
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (p_actor, 'SYSTEM', 'MEETING_REQUEST', p_record::text,
          coalesce(v_actor_name, 'Someone') || ' ' || p_answer || ' the Activity for ' || v_when
            || case when p_reason is not null then '. Note: ' || p_reason else '.' end,
          jsonb_build_object('action', v_action, 'event', 'MEETING_REQUEST_' || v_action,
                             'from', v_req.status, 'to', v_to, 'note', p_reason));

  -- On the Calendar now: the Lead and Participants hear they are on it, as the app tells them today.
  if p_answer = 'approved' then
    select name into v_name from public.employees where id = v_req.applicant_id;
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, p_actor, 'MEETING_APPROVED', 'You''re on an Activity',
           left(v_label || ': ' || v_when || ': ' || v_req.purpose || '. Scheduled by ' || coalesce(v_name, 'Someone') || '.', 500),
           p_record::text
      from (select v_req.facilitator_id as id
            union select mp.employee_id from public.meeting_request_participants mp where mp.request_id = p_record) r
      join public.employees e on e.id = r.id
     where r.id is not null and r.id <> v_req.applicant_id and not coalesce(e.is_deleted, false);
  end if;
end;
$$;
revoke all on function public._approval_activity_apply(uuid, text, text, uuid) from public, anon, authenticated;

create or replace function public._approval_activity_card(p_record uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', coalesce(t.name, 'Activity'),
    'ref', to_char(m.starts_at at time zone 'Asia/Manila', 'FMDD Mon YYYY'),
    'title', left(m.purpose, 120),
    'person_id', m.applicant_id,
    'person_name', e.name,
    'summary', left(coalesce(e.name, 'An employee') || ': ' || coalesce(t.name, 'Activity') || ', '
                    || to_char(m.starts_at at time zone 'Asia/Manila', 'FMDD Mon YYYY FMHH12:MI AM') || ': ' || m.purpose, 280),
    'opened_at', m.created_at,
    'listable', m.status = 'PENDING_HR'
  )
  from public.meeting_requests m
  left join public.employees e on e.id = m.applicant_id
  left join public.activity_type_settings t on t.activity_type = m.activity_type
  where m.id = p_record;
$$;
revoke all on function public._approval_activity_card(uuid) from public, anon, authenticated;

-- Who may read the Approval: the filer, the Lead, the Participants, HR and Super Admins.
create or replace function public._approval_activity_can_read(p_record uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_me uuid := public.get_employee_id();
begin
  if v_me is null then
    return false;
  end if;
  return exists (
    select 1 from public.meeting_requests m
     where m.id = p_record
       and (m.applicant_id = v_me or m.facilitator_id = v_me
            or exists (select 1 from public.meeting_request_participants mp where mp.request_id = m.id and mp.employee_id = v_me)
            or exists (select 1 from public._approval_activity_staff() s where s = v_me))
  );
end;
$$;
revoke all on function public._approval_activity_can_read(uuid) from public, anon, authenticated;

create or replace function public._approval_activity_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select m.id from public.meeting_requests m where m.status in ('PENDING_HR', 'APPROVED', 'DECLINED', 'RETURNED', 'CANCELLED');
$$;
revoke all on function public._approval_activity_records() from public, anon, authenticated;

-- What the old page shows each person: HR and Super Admins see every Activity waiting for HR.
create or replace function public._approval_activity_old_waiting()
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select s, m.id from public.meeting_requests m
   cross join lateral public._approval_activity_staff() s
   where m.status = 'PENDING_HR' and m.applicant_id <> s;
$$;
revoke all on function public._approval_activity_old_waiting() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270101160000), plus one TYPE BRANCH: activity each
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
    else
      raise exception '_approval_old_waiting: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_old_waiting(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Observe: filing, an answer on the old path, sending it again, a cancel
-- ---------------------------------------------------------------------------
-- An error is logged and never stops the real change. Skipped while the engine itself writes.
create or replace function public._approval_observe_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('activity');
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  if v_mode = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    if tg_op = 'INSERT' then
      -- Filed: the Approval opens (approved at once when it was approved by rule). Live tells HR; Silent opens it with no bell.
      perform public._approval_ensure('activity', new.id, v_mode = 'live');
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
      if v_mode = 'live' then
        perform public._approval_notify_needed(v_id);
      end if;
    else
      perform public._approval_reconcile(v_a.id, 'activity', new.id);
    end if;
  exception when others then
    perform public._approval_log_error('activity', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_activity() from public, anon, authenticated;

drop trigger if exists meeting_requests_approval_ask on public.meeting_requests;
create trigger meeting_requests_approval_ask after insert on public.meeting_requests
  for each row execute function public._approval_observe_activity();
drop trigger if exists meeting_requests_approval_observe on public.meeting_requests;
create trigger meeting_requests_approval_observe after update on public.meeting_requests
  for each row when (old.status is distinct from new.status)
  execute function public._approval_observe_activity();

-- ---------------------------------------------------------------------------
-- decide_meeting_request: once Live the answer goes through the engine (an old copy of the app reaches it here).
-- The same refusals, in the same words; otherwise the 20261218180000 body, unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.decide_meeting_request(p_request_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_is_hr boolean := false;
  v_req public.meeting_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_to text;
  v_action text;
begin
  if v_actor is null then
    raise exception 'Sign in to decide an Activity.' using errcode = '42501';
  end if;

  if p_decision not in ('APPROVE', 'DECLINE', 'RETURN') then
    raise exception 'Unsupported decision: %.', p_decision using errcode = '22023';
  end if;

  select coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false)
    into v_is_hr from public.employees e where e.id = v_actor;
  v_is_hr := coalesce(v_is_hr, false);

  -- Live: no row lock here. The engine locks its Approval first, then the Activity, as every answer does.
  if public._approval_mode('activity') = 'live' then
    select * into v_req from public.meeting_requests where id = p_request_id;
    if not found then
      raise exception 'Activity not found.' using errcode = 'P0002';
    end if;
    if v_req.status <> 'PENDING_HR' then
      raise exception 'This Activity is not waiting for a decision.' using errcode = '22023';
    end if;
    if v_req.applicant_id = v_actor then
      raise exception 'You cannot decide your own Activity.' using errcode = '42501';
    end if;
    if not v_is_hr then
      raise exception 'Only HR can decide an Activity.' using errcode = '42501';
    end if;
    if p_decision in ('DECLINE', 'RETURN') and v_note is null then
      raise exception 'Write a note to % an Activity.', lower(p_decision) using errcode = '22023';
    end if;
    perform public._approval_answer_as(
      v_actor, 'activity', p_request_id, 'hr',
      case p_decision when 'APPROVE' then 'approved' when 'DECLINE' then 'declined' else 'returned' end, v_note);
    select * into v_req from public.meeting_requests where id = p_request_id;
    return jsonb_build_object(
      'id', p_request_id,
      'action', case p_decision when 'APPROVE' then 'HR_APPROVED' when 'DECLINE' then 'HR_DECLINED' else 'HR_RETURNED' end,
      'from_status', 'PENDING_HR',
      'to_status', v_req.status,
      'applicant_id', v_req.applicant_id,
      'facilitator_id', v_req.facilitator_id,
      'participant_ids', coalesce((
        select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
      ), '[]'::jsonb)
    );
  end if;

  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;

  if v_req.status <> 'PENDING_HR' then
    raise exception 'This Activity is not waiting for a decision.' using errcode = '22023';
  end if;

  if v_req.applicant_id = v_actor then
    raise exception 'You cannot decide your own Activity.' using errcode = '42501';
  end if;

  if not v_is_hr then
    raise exception 'Only HR can decide an Activity.' using errcode = '42501';
  end if;

  if p_decision in ('DECLINE', 'RETURN') and v_note is null then
    raise exception 'Write a note to % an Activity.', lower(p_decision) using errcode = '22023';
  end if;

  v_to := case p_decision when 'APPROVE' then 'APPROVED' when 'DECLINE' then 'DECLINED' else 'RETURNED' end;
  v_action := case p_decision when 'APPROVE' then 'HR_APPROVED' when 'DECLINE' then 'HR_DECLINED' else 'HR_RETURNED' end;

  update public.meeting_requests set
    status = v_to,
    hr_decided_by = v_actor,
    hr_decided_at = now(),
    hr_note = v_note,
    return_note = case when p_decision = 'RETURN' then v_note else return_note end,
    returned_by = case when p_decision = 'RETURN' then v_actor else returned_by end
  where id = p_request_id;

  perform public.log_meeting_request_event(p_request_id, v_actor, v_action, v_req.status, v_to, null, v_note);

  return jsonb_build_object(
    'id', p_request_id,
    'action', v_action,
    'from_status', v_req.status,
    'to_status', v_to,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', v_req.facilitator_id,
    'participant_ids', coalesce((
      select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.decide_meeting_request(uuid, text, text) from public, anon;
grant execute on function public.decide_meeting_request(uuid, text, text) to authenticated;
