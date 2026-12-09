-- ============================================================================
-- #1522 (spec #1508, ADR 0057): Group Task rating and HR verification in the approval engine.
--   Type    group_task. The record id is the Group Task's id (committee_tasks.id). Two steps: the Evaluator's
--           Rating, then HR's verification.
--   Steps   rate    asks the Evaluator (the creator when none is named) while the task is AWAITING_EVALUATION.
--                   One answer rates every member (detail.ratings = [{member_id, grade, grade_remarks}]) and sends
--                   the task to HR. Rating again while it waits for HR is allowed, as today. The Evaluator, or
--                   anyone who may manage Group Tasks (a head, HR, a Super Admin), may answer.
--           verify  asks HR (a Super Admin may answer). Verify, or Return with a reason: the task goes back to
--                   ACTIVE, every member back to PENDING with no grade, the reason on the task (as today).
--   Apply   writes the same columns, in the same way, as group_task_rate_members, verifyGroupTask and
--           rejectGroupTask do, with the same history lines, so every screen reads the same values.
--   Rounds  A Return closes the round. When the task is back at the Evaluator (AWAITING_EVALUATION again), or comes
--           back from hold or from a verified state, a new round opens; earlier rounds and answers stay as history.
--   Observe committee_tasks (status, verification, HR remarks) and, because the old path writes its history line
--           after the task, the HR_REJECTED line, so the Return is attributed to the person who gave it.
--   Core    TYPE BRANCH: group_task in every shared function (see 20270101160000 for how a type is added), and in
--           _approval_answer_as: the Evaluator may rate again while HR has not verified, and a manager may rate.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base, anyone_takes_back)
values ('group_task', 'group_tasks', 'Group Task', 'off', true, false, 'GROUP_TASK_APPROVAL', false)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values
  ('group_task', 'rate', 1, 'Rating', 'record_person', 'group_task', array['approved'], 1, true, true),
  ('group_task', 'verify', 2, 'HR verification', 'hr', 'group_task', array['approved', 'returned'], 1, true, true)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- Who is asked
-- ---------------------------------------------------------------------------
-- The rating step, as the Group Tasks page reads it today: the Evaluator, while the task waits for evaluation.
-- HR's step: every HR person, while the task waits for verification (a Super Admin may answer, but is not told).
create or replace function public._approval_group_task_step_people(p_step text, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_step = 'rate' then
    return query
      select e.id
        from public.committee_tasks t
        join public.employees e on e.id = coalesce(t.evaluator_id, t.created_by) and not coalesce(e.is_deleted, false)
       where t.id = p_record and t.status = 'AWAITING_EVALUATION';
  else
    return query
      select e.id
        from public.committee_tasks t
        join public.employees e on not coalesce(e.is_deleted, false) and coalesce(e.is_hr, false)
       where t.id = p_record and t.status = 'HR_PENDING';
  end if;
end;
$$;
revoke all on function public._approval_group_task_step_people(text, uuid) from public, anon, authenticated;

-- May this person answer at the step? One row, one lookup. Rating: the Evaluator, or a Super Admin.
-- Verifying: HR, or a Super Admin. (The other people who may manage Group Tasks are admitted to rate by
-- _approval_group_task_can_rate in _approval_answer_as; they are not shown the task as waiting for them.)
create or replace function public._approval_group_task_person_on_step(p_step text, p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select case
      when coalesce(e.is_super_admin, false) then true
      when p_step = 'verify' then coalesce(e.is_hr, false)
      else coalesce(t.evaluator_id, t.created_by) = e.id
    end
      from public.committee_tasks t
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_group_task_person_on_step(text, uuid, uuid) from public, anon, authenticated;

-- Who may rate, as group_task_rate_members lets them: the Evaluator, or whoever may manage Group Tasks.
create or replace function public._approval_group_task_can_rate(p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select coalesce(t.evaluator_id, t.created_by) = e.id
           or coalesce(e.is_head, false) or coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false)
      from public.committee_tasks t
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_group_task_can_rate(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Describe, Card, can read, records, who the old page asks
-- ---------------------------------------------------------------------------
create or replace function public._approval_group_task_describe(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  t public.committee_tasks;
  v_state text;
  v_current text;
  v_answers jsonb := '[]'::jsonb;
  v_by uuid;
  v_at timestamptz;
  v_reason text;
  v_rater uuid;
  v_rated_at timestamptz;
  v_rated integer;
  v_rate jsonb := '[]'::jsonb;
begin
  select * into t from public.committee_tasks where id = p_record;
  if t.id is null then
    return null;
  end if;
  -- The Evaluator's one answer: the last member rated, and by whom.
  select m.rated_by, m.rated_at into v_rater, v_rated_at
    from public.committee_task_members m
   where m.committee_task_id = p_record and m.rated_at is not null
   order by m.rated_at desc, m.id desc limit 1;
  if v_rated_at is not null then
    select count(*) into v_rated from public.committee_task_members m where m.committee_task_id = p_record and m.rated_at is not null;
    v_rate := jsonb_build_array(jsonb_build_object(
      'step', 'rate', 'answer', 'approved', 'by', v_rater, 'reason', null, 'at', v_rated_at,
      'detail', jsonb_build_object('rated', v_rated)));
  end if;

  if t.status = 'AWAITING_EVALUATION' then
    v_state := 'waiting';
    v_current := 'rate';
  elsif t.status = 'HR_PENDING' then
    v_state := 'waiting';
    v_current := 'verify';
    v_answers := v_rate;
  elsif t.status = 'HR_VERIFIED' then
    v_state := 'approved';
    v_by := t.hr_verified_by;
    v_at := t.hr_verified_at;
    v_reason := nullif(t.hr_remarks, '');
    v_answers := v_rate || jsonb_build_array(jsonb_build_object(
      'step', 'verify', 'answer', 'approved', 'by', t.hr_verified_by, 'reason', v_reason,
      'at', coalesce(t.hr_verified_at, now())));
  elsif t.status = 'ACTIVE' then
    if nullif(btrim(coalesce(t.hr_remarks, '')), '') is not null then
      -- HR returned it: back to ACTIVE with the reason on the task (the old screens read it as a return).
      v_state := 'returned';
      v_reason := nullif(btrim(t.hr_remarks), '');
      select l.actor_id, l.created_at into v_by, v_at from public.committee_task_logs l
       where l.committee_task_id = p_record and l.action = 'HR_REJECTED'
       order by l.created_at desc limit 1;
      v_at := coalesce(v_at, now());
      v_answers := jsonb_build_array(jsonb_build_object(
        'step', 'verify', 'answer', 'returned', 'by', v_by, 'reason', v_reason, 'at', v_at));
    elsif exists (select 1 from public.approvals a where a.type_key = 'group_task' and a.record_id = p_record and a.state = 'waiting') then
      -- Sent back to its members (one of them undid their part): no longer waiting for anyone.
      v_state := 'cancelled';
    else
      return null;
    end if;
  elsif t.status in ('ON_HOLD', 'CANCELLED') then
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
    'opener', public.get_employee_id(),
    'notify', (select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb)
                 from (select t.created_by as x union all select t.evaluator_id) s where x is not null),
    'current', v_current,
    'answers', case when v_state = 'cancelled' then null else v_answers end
  );
end;
$$;
revoke all on function public._approval_group_task_describe(uuid) from public, anon, authenticated;

create or replace function public._approval_group_task_card(p_record uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select jsonb_build_object(
    'noun', 'Group Task',
    'ref', 'GRP-' || upper(right(regexp_replace(t.id::text, '[^a-zA-Z0-9]', '', 'g'), 5)),
    'title', left(coalesce(nullif(t.title, ''), 'Group Task'), 120),
    'person_id', t.created_by,
    'person_name', e.name,
    'summary', left(coalesce(e.name, 'A head') || ': ' || coalesce(nullif(t.title, ''), 'a Group Task'), 280),
    -- HR's clock starts when the Evaluator's ratings land; the Evaluator's, when the task went to them.
    'opened_at', case when t.status = 'HR_PENDING'
                      then coalesce((select max(m.rated_at) from public.committee_task_members m where m.committee_task_id = t.id), t.created_at)
                      else coalesce(t.awaiting_evaluation_at, t.created_at) end,
    'listable', t.status in ('AWAITING_EVALUATION', 'HR_PENDING')
  )
  from public.committee_tasks t
  left join public.employees e on e.id = t.created_by
  where t.id = p_record;
$$;
revoke all on function public._approval_group_task_card(uuid) from public, anon, authenticated;

-- The creator, the Evaluator, a member, HR and Super Admins.
create or replace function public._approval_group_task_can_read(p_record uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select t.created_by = me.id or t.evaluator_id = me.id
           or coalesce(me.is_hr, false) or coalesce(me.is_super_admin, false)
           or exists (select 1 from public.committee_task_members m where m.committee_task_id = t.id and m.employee_id = me.id)
      from public.committee_tasks t
      join public.employees me on me.id = public.get_employee_id()
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_group_task_can_read(uuid) from public, anon, authenticated;

-- Fill-in: every task that waits or was returned, and the ones verified in the last 120 days.
create or replace function public._approval_group_task_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select t.id from public.committee_tasks t
   where t.status in ('AWAITING_EVALUATION', 'HR_PENDING')
      or (t.status = 'ACTIVE' and nullif(btrim(coalesce(t.hr_remarks, '')), '') is not null)
      or (t.status = 'HR_VERIFIED' and coalesce(t.hr_verified_at, t.created_at) >= now() - interval '120 days')
      or exists (select 1 from public.approvals a where a.type_key = 'group_task' and a.record_id = t.id and a.state = 'waiting');
$$;
revoke all on function public._approval_group_task_records() from public, anon, authenticated;

-- What the old pages show each person: the Evaluator's tasks to rate, and HR's to verify.
create or replace function public._approval_group_task_old_waiting()
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select p.p, t.id
    from public.committee_tasks t
    cross join lateral public._approval_group_task_step_people('rate', t.id) p(p)
   where t.status = 'AWAITING_EVALUATION'
  union all
  select p.p, t.id
    from public.committee_tasks t
    cross join lateral public._approval_group_task_step_people('verify', t.id) p(p)
   where t.status = 'HR_PENDING';
$$;
revoke all on function public._approval_group_task_old_waiting() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Apply: the module's work, with the same writes as the old paths
-- ---------------------------------------------------------------------------
create or replace function public._approval_group_task_log(
  p_task uuid, p_actor uuid, p_action text, p_details jsonb, p_type text, p_content text, p_meta jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = Apply).
begin
  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (p_task, p_action, coalesce(p_details, '{}'::jsonb), p_actor);
  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  values (p_task, case when p_type = 'SYSTEM' then null else p_actor end, p_type, coalesce(p_content, ''), p_meta);
end;
$$;
revoke all on function public._approval_group_task_log(uuid, uuid, text, jsonb, text, text, jsonb) from public, anon, authenticated;

create or replace function public._approval_group_task_apply(
  p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  t public.committee_tasks;
  v_rating jsonb;
  v_changed integer;
  v_done jsonb := '[]'::jsonb;
begin
  select * into t from public.committee_tasks where id = p_record for update;
  if t.id is null then
    raise exception 'Group Task not found' using errcode = 'P0002';
  end if;

  if p_step = 'rate' then
    if p_answer <> 'approved' then
      raise exception 'A Group Task''s rating step takes a rating.' using errcode = '22023';
    end if;
    -- The engine's own check: the old function relies on the caller's identity, which does not apply here.
    if not public._approval_group_task_can_rate(p_record, p_actor) then
      raise exception 'Only the evaluator can rate this Group Task' using errcode = '42501';
    end if;
    if t.status in ('HR_VERIFIED', 'CANCELLED') then
      raise exception 'This Group Task can no longer be rated' using errcode = 'P0001';
    end if;
    if jsonb_typeof(p_detail->'ratings') is distinct from 'array' or jsonb_array_length(p_detail->'ratings') = 0 then
      raise exception 'Give at least one rating' using errcode = '22023';
    end if;
    for v_rating in select r from jsonb_array_elements(p_detail->'ratings') r loop
      update public.committee_task_members
         set grade = (v_rating->>'grade')::integer,
             grade_remarks = v_rating->>'grade_remarks',
             rated_at = now(),
             rated_by = p_actor
       where id = (v_rating->>'member_id')::uuid
         and committee_task_id = p_record;
      get diagnostics v_changed = row_count;
      if v_changed <> 1 then
        raise exception 'Member % is not on this Group Task', v_rating->>'member_id' using errcode = '22023';
      end if;
      v_done := v_done || jsonb_build_array(jsonb_build_object('memberId', v_rating->>'member_id', 'grade', (v_rating->>'grade')::integer));
    end loop;
    update public.committee_tasks set status = 'HR_PENDING', hr_remarks = null where id = p_record;
    perform public._approval_group_task_log(p_record, p_actor, 'RATED', jsonb_build_object('ratings', v_done),
      'APPROVAL', 'Members graded. Submitted to HR for verification.', jsonb_build_object('event', 'RATED', 'ratings', v_done));
    return;
  end if;

  -- HR's step
  if p_step <> 'verify' then
    raise exception 'A Group Task has no step %.', p_step using errcode = '22023';
  end if;
  if p_answer not in ('approved', 'returned') then
    raise exception 'A Group Task''s HR step takes verify or return.' using errcode = '22023';
  end if;
  -- The engine's own check: the old guard relies on the caller's identity, which does not apply here.
  if not exists (select 1 from public.employees e where e.id = p_actor and not coalesce(e.is_deleted, false)
                  and (coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false))) then
    raise exception 'Only HR can verify a Group Task' using errcode = '42501';
  end if;
  if t.status = 'HR_VERIFIED' then
    raise exception 'HR already answered this Group Task: it is verified.' using errcode = '22023';
  end if;
  if t.status <> 'HR_PENDING' then
    raise exception 'Invalid pipeline transition: HR verification requires status=HR_PENDING' using errcode = '22023';
  end if;

  if p_answer = 'approved' then
    update public.committee_tasks
       set status = 'HR_VERIFIED', hr_verified = true, hr_verified_at = now(), hr_verified_by = p_actor,
           hr_remarks = coalesce(p_reason, '')
     where id = p_record;
    perform public._approval_group_task_log(p_record, p_actor, 'HR_VERIFIED', jsonb_build_object('remarks', coalesce(p_reason, '')),
      'HR_NOTE',
      case when p_reason is not null then 'HR verified. Remarks: ' || p_reason else 'HR verified the group task.' end,
      jsonb_build_object('event', 'HR_VERIFIED', 'remarks', coalesce(p_reason, '')));
  else
    -- Back to ACTIVE so the members can send it again: every member to PENDING with no grade.
    update public.committee_task_members
       set status = 'PENDING', grade = null, grade_remarks = null, rated_at = null, rated_by = null
     where committee_task_id = p_record;
    update public.committee_tasks set status = 'ACTIVE', hr_remarks = p_reason where id = p_record;
    perform public._approval_group_task_log(p_record, p_actor, 'HR_REJECTED', jsonb_build_object('remarks', p_reason),
      'SYSTEM', 'HR rejected — task returned for revision. Remarks: ' || p_reason,
      jsonb_build_object('event', 'HR_REJECTED', 'remarks', p_reason));
  end if;
end;
$$;
revoke all on function public._approval_group_task_apply(uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Observe: a Group Task sent to its evaluator, rated, verified, returned, put on hold or brought back
-- ---------------------------------------------------------------------------
-- An error is logged and never stops the real change. Skipped while the engine itself writes.
create or replace function public._approval_observe_group_task()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('group_task');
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
      if new.status in ('AWAITING_EVALUATION', 'HR_PENDING', 'HR_VERIFIED') then
        perform public._approval_ensure('group_task', new.id, v_mode = 'live');
      end if;
      return null;
    end if;

    select * into v_a from public.approvals a
     where a.type_key = 'group_task' and a.record_id = new.id
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- The first time it waits: opened here, and the Evaluator told when it has just gone to them.
      perform public._approval_ensure('group_task', new.id, v_mode = 'live' and old.status is distinct from new.status);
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
      if v_mode = 'live' then
        perform public._approval_notify_needed(v_id);
      end if;
    else
      perform public._approval_reconcile(v_a.id, 'group_task', new.id);
    end if;
  exception when others then
    perform public._approval_log_error('group_task', coalesce(new.id, null), 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_group_task() from public, anon, authenticated;

-- The old path writes HR's return in two steps: the task, then its history line, which names who returned it.
-- Follow the second step too, so the Return is attributed to that person.
create or replace function public._approval_observe_group_task_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('group_task');
  v_a public.approvals;
begin
  if v_mode = 'off' or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'group_task' and a.record_id = new.committee_task_id
     order by a.round desc limit 1 for update;
    if v_a.id is not null then
      perform public._approval_reconcile(v_a.id, 'group_task', new.committee_task_id);
    end if;
  exception when others then
    perform public._approval_log_error('group_task', new.committee_task_id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_group_task_log() from public, anon, authenticated;

drop trigger if exists committee_tasks_approval_ask on public.committee_tasks;
create trigger committee_tasks_approval_ask after insert on public.committee_tasks
  for each row execute function public._approval_observe_group_task();
drop trigger if exists committee_tasks_approval_observe on public.committee_tasks;
create trigger committee_tasks_approval_observe after update on public.committee_tasks
  for each row when (old.status is distinct from new.status
                     or old.hr_verified is distinct from new.hr_verified
                     or old.hr_remarks is distinct from new.hr_remarks)
  execute function public._approval_observe_group_task();
drop trigger if exists committee_task_logs_approval_observe on public.committee_task_logs;
create trigger committee_task_logs_approval_observe after insert on public.committee_task_logs
  for each row when (new.action = 'HR_REJECTED')
  execute function public._approval_observe_group_task_log();

-- ---------------------------------------------------------------------------
-- The shared part functions: the latest definitions (20270101172000), plus one TYPE BRANCH: group_task each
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
