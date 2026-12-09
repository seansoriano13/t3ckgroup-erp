-- ============================================================================
-- #1521 (spec #1508, ADR 0057): task grades and HR verification in the approval engine.
--   Type    task. The record id is the task's id. Two steps: the head's Grade, then HR's verification.
--   Steps   grade   asks the person reported to, or (with nobody named) the heads of the author's sub-department
--                   (department when the head has none); a Super Admin may answer any. Approve needs a grade 1-5;
--                   Return needs a reason and sends the task back (status NOT APPROVED, grade 0).
--           verify  asks HR (a Super Admin may answer). Verify, or Return with a reason (status NOT APPROVED, the
--                   head's grade kept, as today). Never the person who logged the task, at either step.
--   Apply   writes the same columns, in the same way, as the old paths do (updateTask, bulkApproveTasks,
--           bulkDeclineTasks, bulkVerifyTasks, bulkUnverifyTasks, undoBulkApproval), so payroll, reports and
--           the old screens read the same values. A refusal by the module saves nothing.
--   Rounds  a Return closes the round. When the task goes back to INCOMPLETE (resubmitted) or comes back from
--           hold, a new round opens; earlier rounds stay as history.
--   Bulk    approval_answer_many answers a batch, one task at a time. A task the engine refuses does not stop
--           the others; the result says which and why. The notices of a batch are grouped per person.
--   Core    TYPE BRANCH: task in every shared function (see 20270101160000 for how a type is added), and in
--           _approval_answer_as: the head may change the grade while the task waits for HR.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values ('task', 'tasks', 'Task', 'off', true, true, 'TASK_APPROVAL', true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values
  ('task', 'grade', 1, 'Grade', 'head', 'task', array['approved', 'returned'], 1, true, true),
  ('task', 'verify', 2, 'HR verification', 'hr', 'task', array['approved', 'returned'], 1, true, true)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- Who is asked
-- ---------------------------------------------------------------------------
-- The grade step, as the Approval Center's "My team" queue reads it today: the person reported to (when a
-- head or Super Admin), or, with nobody named, the heads of the author's sub-department (their department when the
-- head has no sub-department). An awaiting-approval Marketing task with nobody named reaches no department head.
create or replace function public._approval_task_grade_people(p_record uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id
    from public.tasks t
    join public.employees c on c.id = t.logged_by
    join public.employees e on not coalesce(e.is_deleted, false) and e.id is distinct from t.logged_by
   where t.id = p_record
     and t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
     and (
       (t.reported_to is not null and e.id = t.reported_to and (coalesce(e.is_head, false) or coalesce(e.is_super_admin, false)))
       or (t.reported_to is null and coalesce(e.is_head, false)
           and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                or (nullif(e.sub_department, '') is null and c.department = e.department))
           and (t.status = 'INCOMPLETE'
                or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
     );
$$;
revoke all on function public._approval_task_grade_people(uuid) from public, anon, authenticated;

-- HR's step: HR, never the author. (A Super Admin may answer, but is not told.)
create or replace function public._approval_task_verify_people(p_record uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id
    from public.tasks t
    join public.employees e on not coalesce(e.is_deleted, false) and coalesce(e.is_hr, false) and e.id is distinct from t.logged_by
   where t.id = p_record
     and t.status = 'COMPLETED' and not coalesce(t.hr_verified, false) and t.evaluated_by is not null;
$$;
revoke all on function public._approval_task_verify_people(uuid) from public, anon, authenticated;

create or replace function public._approval_task_step_people(p_step text, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_step = 'grade' then
    return query select p from public._approval_task_grade_people(p_record) p;
  else
    return query select p from public._approval_task_verify_people(p_record) p;
  end if;
end;
$$;
revoke all on function public._approval_task_step_people(text, uuid) from public, anon, authenticated;

-- May this person answer at the step? One row, one lookup. Never the author. A Super Admin may answer either
-- step for any task. The grade step also admits the person who graded it (to change their own grade).
create or replace function public._approval_task_person_on_step(p_step text, p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select case
      when t.logged_by = e.id then false
      when coalesce(e.is_super_admin, false) then true
      when p_step = 'verify' then coalesce(e.is_hr, false)
      else
        (t.reported_to is not null and t.reported_to = e.id and coalesce(e.is_head, false))
        or (t.evaluated_by = e.id and coalesce(e.is_head, false))
        or (t.reported_to is null and coalesce(e.is_head, false)
            and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                 or (nullif(e.sub_department, '') is null and c.department = e.department))
            and (t.status <> 'AWAITING APPROVAL'
                 or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
    end
      from public.tasks t
      join public.employees c on c.id = t.logged_by
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_task_person_on_step(text, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Describe, Card, can read, records, who the old page asks
-- ---------------------------------------------------------------------------
create or replace function public._approval_task_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  t public.tasks;
  v_state text;
  v_current text;
  v_answers jsonb := '[]'::jsonb;
  v_by uuid;
  v_at timestamptz;
  v_reason text;
  v_grade jsonb;
begin
  select * into t from public.tasks where id = p_record;
  if t.id is null then
    return null;
  end if;
  v_grade := case when t.evaluated_by is not null and t.status in ('COMPLETED', 'NOT APPROVED') and coalesce(t.grade, 0) > 0
                  then jsonb_build_array(jsonb_build_object(
                         'step', 'grade', 'answer', 'approved', 'by', t.evaluated_by, 'reason', nullif(t.remarks, ''),
                         'at', t.evaluated_at, 'detail', jsonb_build_object('grade', t.grade)))
                  else '[]'::jsonb end;
  if t.status in ('INCOMPLETE', 'AWAITING APPROVAL') then
    v_state := 'waiting';
    v_current := 'grade';
  elsif t.status = 'COMPLETED' then
    if t.evaluated_by is null and not coalesce(t.hr_verified, false) then
      -- Graded by nobody and not verified: in neither queue today.
      return null;
    end if;
    v_answers := v_grade;
    if coalesce(t.hr_verified, false) then
      v_state := 'approved';
      v_by := t.edited_by;
      v_at := t.hr_verified_at;
      v_reason := nullif(t.hr_remarks, '');
      v_answers := v_answers || jsonb_build_array(jsonb_build_object(
        'step', 'verify', 'answer', 'approved', 'by', t.edited_by, 'reason', v_reason,
        'at', coalesce(t.hr_verified_at, t.edited_at)));
    else
      v_state := 'waiting';
      v_current := 'verify';
    end if;
  elsif t.status = 'NOT APPROVED' then
    v_state := 'returned';
    if coalesce(t.grade, 0) > 0 then
      -- HR returned it: the head's grade stays on the task.
      v_by := t.edited_by;
      v_at := coalesce(t.edited_at, now());
      v_reason := nullif(t.hr_remarks, '');
      v_answers := v_grade || jsonb_build_array(jsonb_build_object(
        'step', 'verify', 'answer', 'returned', 'by', t.edited_by, 'reason', v_reason,
        'at', greatest(v_at, coalesce(t.evaluated_at, v_at) + interval '1 millisecond')));
    else
      v_by := t.evaluated_by;
      v_at := t.evaluated_at;
      v_reason := nullif(t.remarks, '');
      v_answers := jsonb_build_array(jsonb_build_object(
        'step', 'grade', 'answer', 'returned', 'by', t.evaluated_by, 'reason', v_reason, 'at', t.evaluated_at));
    end if;
  elsif t.status in ('DELETED', 'ON_HOLD', 'CANCELLED') then
    -- Off every list. A task that comes back from hold opens a new round.
    v_state := 'cancelled';
  else
    return null;
  end if;
  return jsonb_build_object(
    'state', v_state,
    'by', v_by,
    'at', v_at,
    'reason', v_reason,
    'opener', t.logged_by,
    'notify', (select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb)
                 from (select t.logged_by as x union all select t.reported_to) s where x is not null),
    'current', v_current,
    'answers', case when v_state = 'cancelled' then null else v_answers end
  );
end;
$$;
revoke all on function public._approval_task_describe(uuid) from public, anon, authenticated;

create or replace function public._approval_task_card(p_record uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', 'Task',
    'ref', to_char(t.created_at at time zone 'Asia/Manila', 'FMDD Mon YYYY'),
    'title', left(coalesce(nullif(t.project_title, ''),
                           case when t.task_description ~ '^\s*[\[{]' then 'Checklist task' else nullif(t.task_description, '') end,
                           'Task'), 120),
    'person_id', t.logged_by,
    'person_name', e.name,
    'summary', left(coalesce(e.name, 'An employee') || ': '
                    || coalesce(nullif(t.project_title, ''),
                                case when t.task_description ~ '^\s*[\[{]' then 'Checklist task' else nullif(t.task_description, '') end,
                                'a task'), 280),
    -- HR's clock starts when the head's grade lands.
    'opened_at', case when t.status = 'COMPLETED' then coalesce(t.evaluated_at, t.created_at) else t.created_at end,
    'listable', t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
                or (t.status = 'COMPLETED' and not coalesce(t.hr_verified, false) and t.evaluated_by is not null)
  )
  from public.tasks t
  left join public.employees e on e.id = t.logged_by
  where t.id = p_record;
$$;
revoke all on function public._approval_task_card(uuid) from public, anon, authenticated;

-- The author, the person reported to, the grader, HR, a Super Admin, and the heads of the author's department
-- (the same people the task's own review guard lets review it).
create or replace function public._approval_task_can_read(p_record uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select t.logged_by = me.id or t.reported_to = me.id or t.evaluated_by = me.id
           or coalesce(me.is_hr, false) or coalesce(me.is_super_admin, false)
           or (coalesce(me.is_head, false) and not (me.department is distinct from c.department))
      from public.tasks t
      join public.employees c on c.id = t.logged_by
      join public.employees me on me.id = public.get_employee_id()
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_task_can_read(uuid) from public, anon, authenticated;

-- Fill-in: every task that waits, and the ones finished in the last 120 days (older ones open when touched).
create or replace function public._approval_task_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select t.id from public.tasks t
   where t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
      or (t.status = 'COMPLETED' and t.evaluated_by is not null and not coalesce(t.hr_verified, false))
      or (t.status = 'COMPLETED' and coalesce(t.hr_verified, false)
          and coalesce(t.hr_verified_at, t.evaluated_at, t.created_at) >= now() - interval '120 days')
      or (t.status = 'NOT APPROVED' and coalesce(t.edited_at, t.evaluated_at, t.created_at) >= now() - interval '120 days')
      or exists (select 1 from public.approvals a where a.type_key = 'task' and a.record_id = t.id and a.state = 'waiting');
$$;
revoke all on function public._approval_task_records() from public, anon, authenticated;

-- What the old pages show each person: the grade queue ("My team") and HR's verification queue.
create or replace function public._approval_task_old_waiting()
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select g.p, t.id
    from public.tasks t
    cross join lateral public._approval_task_grade_people(t.id) g(p)
   where t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
  union all
  select v.p, t.id
    from public.tasks t
    cross join lateral public._approval_task_verify_people(t.id) v(p)
   where t.status = 'COMPLETED' and not coalesce(t.hr_verified, false) and t.evaluated_by is not null;
$$;
revoke all on function public._approval_task_old_waiting() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Apply: the module's work, with the same writes as the old paths
-- ---------------------------------------------------------------------------
create or replace function public._approval_task_log(
  p_task uuid, p_author uuid, p_type text, p_content text, p_meta jsonb
) returns void
language sql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = Apply).
  insert into public.task_activity (task_id, author_id, type, content, metadata) values (p_task, p_author, p_type, p_content, p_meta);
$$;
revoke all on function public._approval_task_log(uuid, uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function public._approval_task_apply(
  p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  t public.tasks;
  v_name text;
  v_grade integer;
  v_bulk boolean := coalesce((p_detail->>'bulk')::boolean, false);
  v_now timestamptz := now();
begin
  select * into t from public.tasks where id = p_record for update;
  if t.id is null then
    raise exception 'Task not found.' using errcode = 'P0002';
  end if;
  -- The engine's own check: the old paths rely on the caller's row access, which does not apply here.
  if t.logged_by = p_actor then
    raise exception 'You cannot answer your own task.' using errcode = '42501';
  end if;
  select name into v_name from public.employees where id = p_actor;

  if p_step = 'grade' then
    if p_answer = 'approved' then
      -- A grade is 1 to 5.
      begin
        v_grade := (p_detail->>'grade')::integer;
      exception when others then
        v_grade := null;
      end;
      if v_grade is null or v_grade < 1 or v_grade > 5 then
        raise exception 'Pick a grade (1-5) before approving.' using errcode = '22023';
      end if;
      if coalesce(t.hr_verified, false) then
        raise exception 'Cannot edit core details of a task that has already been verified by HR.' using errcode = '22023';
      end if;
      if t.status in ('INCOMPLETE', 'AWAITING APPROVAL') then
        if v_bulk then
          update public.tasks set status = 'COMPLETED', grade = v_grade, remarks = coalesce(p_reason, ''),
                 evaluated_by = p_actor, evaluated_at = v_now, edited_by = p_actor, edited_at = v_now
           where id = p_record;
        else
          update public.tasks set status = 'COMPLETED', grade = v_grade, remarks = coalesce(p_reason, ''),
                 end_at = coalesce(end_at, v_now), evaluated_by = p_actor, evaluated_at = v_now,
                 hr_verified = false, hr_verified_at = null, hr_remarks = coalesce(hr_remarks, ''),
                 edited_by = p_actor, edited_at = v_now
           where id = p_record;
        end if;
        perform public._approval_task_log(p_record, p_actor, 'APPROVAL',
          case when v_bulk then coalesce(p_reason, '') else coalesce(p_reason, 'Task approved by ' || coalesce(v_name, 'a head')) end,
          jsonb_build_object('event', 'APPROVED', 'grade', v_grade) || case when v_bulk then jsonb_build_object('bulk', true) else '{}'::jsonb end);
        if v_bulk then
          perform public._approval_task_log(p_record, null, 'SYSTEM',
            'Task bulk-approved by ' || coalesce(v_name, 'Admin') || ' — Grade: ' || v_grade,
            jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', 'BULK', 'new_status', 'COMPLETED', 'grade', v_grade));
        end if;
      elsif t.status = 'COMPLETED' and t.evaluated_by is not null then
        -- A head changes the grade while HR has not verified it (only a grade a head gave).
        update public.tasks set grade = v_grade, remarks = coalesce(p_reason, ''), end_at = coalesce(end_at, v_now),
               evaluated_by = p_actor, evaluated_at = v_now,
               hr_verified = false, hr_verified_at = null, hr_remarks = coalesce(hr_remarks, ''),
               edited_by = p_actor, edited_at = v_now
         where id = p_record;
        perform public._approval_task_log(p_record, p_actor, 'APPROVAL',
          coalesce(p_reason, coalesce(v_name, 'A head') || ' updated the grade to ' || v_grade || '.'),
          jsonb_build_object('event', 'GRADE_UPDATED', 'grade', v_grade));
      else
        raise exception 'Invalid pipeline transition: can only approve tasks from INCOMPLETE or AWAITING APPROVAL' using errcode = '22023';
      end if;

    elsif p_answer = 'returned' then
      if t.status not in ('INCOMPLETE', 'AWAITING APPROVAL') then
        raise exception 'Invalid pipeline transition: can only reject tasks from INCOMPLETE or AWAITING APPROVAL' using errcode = '22023';
      end if;
      if v_bulk then
        update public.tasks set status = 'NOT APPROVED', grade = 0, remarks = p_reason,
               evaluated_by = p_actor, evaluated_at = v_now, edited_by = p_actor, edited_at = v_now
         where id = p_record;
      else
        update public.tasks set status = 'NOT APPROVED', grade = 0, remarks = p_reason,
               evaluated_by = p_actor, evaluated_at = v_now,
               hr_verified = false, hr_verified_at = null, hr_remarks = '',
               edited_by = p_actor, edited_at = v_now
         where id = p_record;
      end if;
      perform public._approval_task_log(p_record, p_actor, 'APPROVAL', p_reason,
        jsonb_build_object('event', 'REJECTED', 'grade', 0) || case when v_bulk then jsonb_build_object('bulk', true) else '{}'::jsonb end);
      if v_bulk then
        perform public._approval_task_log(p_record, null, 'SYSTEM', 'Task bulk-rejected by ' || coalesce(v_name, 'Admin') || '.',
          jsonb_build_object('event', 'STATUS_CHANGE', 'old_status', 'BULK', 'new_status', 'NOT APPROVED', 'grade', 0));
      end if;

    elsif p_answer = 'taken_back' then
      -- The head's undo (the old "undo bulk approval"): back to awaiting approval, nothing graded.
      if t.status not in ('COMPLETED', 'NOT APPROVED') then
        raise exception 'Nothing to undo: this task has not been graded or returned.' using errcode = '22023';
      end if;
      if coalesce(t.hr_verified, false) then
        raise exception 'Undo the HR verification first.' using errcode = '22023';
      end if;
      update public.tasks set status = 'AWAITING APPROVAL', grade = 0, remarks = '', hr_verified = false, hr_verified_at = null,
             evaluated_by = null, evaluated_at = null, edited_by = p_actor, edited_at = v_now
       where id = p_record;
      perform public._approval_task_log(p_record, null, 'SYSTEM', 'Bulk approval reverted by Manager.',
        jsonb_build_object('event', 'STATUS_CHANGE', 'new_status', 'AWAITING APPROVAL'));
      -- The task is back at the start: HR's step has no standing answer any more.
      update public.approval_answers n set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'grade taken back'
        from public.approvals a
       where a.type_key = 'task' and a.record_id = p_record and n.approval_id = a.id
         and n.step_key = 'verify' and n.cleared_at is null;
    else
      raise exception 'A task''s grade step takes approve or return.' using errcode = '22023';
    end if;
    return;
  end if;

  -- HR's step
  if p_answer = 'approved' then
    if t.status = 'NOT APPROVED' then
      raise exception 'HR already answered this task: it was returned, and the employee resubmits it first.' using errcode = '22023';
    end if;
    if coalesce(t.hr_verified, false) then
      raise exception 'HR already answered this task: it is verified.' using errcode = '22023';
    end if;
    if t.status <> 'COMPLETED' then
      raise exception 'Invalid pipeline transition: HR verify requires status=COMPLETE and hrVerified=false' using errcode = '22023';
    end if;
    if t.evaluated_by is null then
      raise exception 'Invalid pipeline state: HR verification requires evaluatedBy' using errcode = '22023';
    end if;
    update public.tasks set hr_verified = true, hr_verified_at = v_now, hr_remarks = coalesce(p_reason, ''),
           edited_by = p_actor, edited_at = v_now
     where id = p_record;
    perform public._approval_task_log(p_record, p_actor, 'HR_NOTE',
      coalesce(p_reason, case when v_bulk then 'Bulk verified by HR' else 'Task verified by HR (' || coalesce(v_name, 'HR') || ')' end),
      jsonb_build_object('event', 'HR_VERIFIED') || case when v_bulk then jsonb_build_object('bulk', true) else '{}'::jsonb end);
    if v_bulk then
      perform public._approval_task_log(p_record, null, 'SYSTEM', 'Task bulk-verified by HR (' || coalesce(v_name, 'HR') || ').',
        jsonb_build_object('event', 'HR_VERIFIED', 'bulk', true));
    end if;

  elsif p_answer = 'returned' then
    if t.status <> 'COMPLETED' or coalesce(t.hr_verified, false) then
      raise exception 'Invalid pipeline transition: HR reject requires status=COMPLETE and hrVerified=false' using errcode = '22023';
    end if;
    update public.tasks set status = 'NOT APPROVED', hr_verified = false, hr_verified_at = null, hr_remarks = p_reason,
           edited_by = p_actor, edited_at = v_now
     where id = p_record;
    perform public._approval_task_log(p_record, p_actor, 'HR_NOTE', p_reason, jsonb_build_object('event', 'HR_REJECTED'));

  elsif p_answer = 'taken_back' then
    -- HR's undo of a verification.
    if t.status <> 'COMPLETED' or not coalesce(t.hr_verified, false) then
      raise exception 'Invalid pipeline transition: HR undo requires status=COMPLETE and hrVerified=true' using errcode = '22023';
    end if;
    update public.tasks set hr_verified = false, hr_verified_at = null, hr_remarks = '', edited_by = p_actor, edited_at = v_now
     where id = p_record;
    perform public._approval_task_log(p_record, null, 'SYSTEM', 'HR verification undone by ' || coalesce(v_name, 'HR') || '.',
      jsonb_build_object('event', 'HR_UNDO'));
  else
    raise exception 'A task''s HR step takes verify or return.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public._approval_task_apply(uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Observe: a task filed, graded, verified or returned on the old path, sent again, put on hold
-- ---------------------------------------------------------------------------
-- An error is logged and never stops the real change. Skipped while the engine itself writes.
create or replace function public._approval_observe_task()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('task');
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
      if new.status in ('INCOMPLETE', 'AWAITING APPROVAL', 'COMPLETED') then
        perform public._approval_ensure('task', new.id, v_mode = 'live');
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
      if v_mode = 'live' then
        perform public._approval_notify_needed(v_id);
      end if;
    else
      perform public._approval_reconcile(v_a.id, 'task', new.id);
    end if;
  exception when others then
    perform public._approval_log_error('task', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_task() from public, anon, authenticated;

drop trigger if exists tasks_approval_ask on public.tasks;
create trigger tasks_approval_ask after insert on public.tasks
  for each row execute function public._approval_observe_task();
drop trigger if exists tasks_approval_observe on public.tasks;
create trigger tasks_approval_observe after update on public.tasks
  for each row when (old.status is distinct from new.status
                     or old.hr_verified is distinct from new.hr_verified
                     or old.evaluated_by is distinct from new.evaluated_by
                     or old.grade is distinct from new.grade)
  execute function public._approval_observe_task();

-- ---------------------------------------------------------------------------
-- Bulk: one task at a time; a task the engine refuses does not stop the others.
-- ---------------------------------------------------------------------------
create or replace function public.approval_answer_many(p_type text, p_items jsonb)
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
    raise exception 'approval_answer_many: not signed in' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'approval_answer_many: items must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'approval_answer_many: at most 500 at a time' using errcode = '22023';
  end if;
  for v_item in select x from jsonb_array_elements(p_items) x loop
    begin
      perform public._approval_answer_as(
        v_actor, p_type, (v_item->>'record')::uuid, v_item->>'step', v_item->>'answer', v_item->>'reason',
        coalesce(v_item->'detail', '{}'::jsonb) || jsonb_build_object('bulk', true), v_item->>'seen_state');
      v_out := v_out || jsonb_build_array(jsonb_build_object('record', v_item->>'record', 'ok', true));
    exception when others then
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'record', v_item->>'record', 'ok', false, 'error', sqlerrm, 'code', sqlstate));
    end;
  end loop;
  return v_out;
end;
$$;
revoke all on function public.approval_answer_many(text, jsonb) from public, anon;
grant execute on function public.approval_answer_many(text, jsonb) to authenticated;

-- Bulk undo (the old "undo bulk approval", and HR's undo): the same, through approval_take_back.
create or replace function public.approval_take_back_many(p_type text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if public.get_employee_id() is null then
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
      perform public.approval_take_back(p_type, (v_item->>'record')::uuid, v_item->>'step', v_item->>'reason');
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

-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270101171000), plus one TYPE BRANCH: task each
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
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step
     and not (p_type = 'task' and p_step = 'grade') then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  if not public._approval_person_on_step(v_step, p_record, p_actor) then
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
