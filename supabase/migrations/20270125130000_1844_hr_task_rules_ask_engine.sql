-- ==============================================================================
-- #1844 (spec #1830): task, Group Task, time off, Activity and HR rules ask the
-- access engine (#1831) instead of reading an old switch. Nobody's access changes;
-- is_head stays a fact on the employee. The one difference: a deleted employee,
-- who could still pass some of these, now has nothing.
--
-- Definer functions read _access_held themselves (a function calling a function is
-- re-planned on every call). Policies and the two guards that run as the caller
-- ask the by-email helpers, in policies as (select ...) so it runs once per query.
--
-- SAFE TO RUN more than once.
-- ==============================================================================

-- "HR can view all overtime" matches the employee whose id is the sign-in id, not
-- the one with the sign-in email, so it needs its own question.
create or replace function public.auth_uid_is_hr()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select exists (select 1 from public._access_held h
                  where h.employee_id = auth.uid() and h.level = 'full'
                    and h.right_key = 'hr');
$function$;

revoke all on function public.auth_uid_is_hr() from public;
grant execute on function public.auth_uid_is_hr() to anon, authenticated, service_role;

-- Functions -------------------------------------------------------------------
-- Each is its latest definition with only the switch reads changed.

CREATE OR REPLACE FUNCTION public._approval_group_task_apply(p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                  and exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'))) then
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
$function$;
revoke all on function public._approval_group_task_apply(uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public._approval_group_task_apply(uuid, text, text, text, jsonb, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_group_task_can_rate(p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select coalesce(t.evaluator_id, t.created_by) = e.id
           or coalesce(e.is_head, false)
           or exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'))
      from public.committee_tasks t
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$function$;
revoke all on function public._approval_group_task_can_rate(uuid, uuid) from public, anon, authenticated;
grant execute on function public._approval_group_task_can_rate(uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_group_task_can_read(p_record uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select t.created_by = me.id or t.evaluator_id = me.id
           or exists (select 1 from public._access_held h
                   where h.employee_id = me.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'))
           or exists (select 1 from public.committee_task_members m where m.committee_task_id = t.id and m.employee_id = me.id)
      from public.committee_tasks t
      join public.employees me on me.id = public.get_employee_id()
     where t.id = p_record
  ), false);
$function$;
revoke all on function public._approval_group_task_can_read(uuid) from public, anon, authenticated;
grant execute on function public._approval_group_task_can_read(uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_group_task_person_on_step(p_step text, p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select case
      when exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'super_admin') then true
      when p_step = 'verify' then exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'hr')
      else coalesce(t.evaluator_id, t.created_by) = e.id
    end
      from public.committee_tasks t
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$function$;
revoke all on function public._approval_group_task_person_on_step(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public._approval_group_task_person_on_step(text, uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_group_task_step_people(p_step text, p_record uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
        join public.employees e on not coalesce(e.is_deleted, false) and exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'hr')
       where t.id = p_record and t.status = 'HR_PENDING';
  end if;
end;
$function$;
revoke all on function public._approval_group_task_step_people(text, uuid) from public, anon, authenticated;
grant execute on function public._approval_group_task_step_people(text, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_applicant uuid;
  v_head uuid;
begin
  if p_actor is null then
    return false;
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'bid_deciders' then
    return public._approval_bid_person_on_step(p_actor);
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
              or exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin', 'leave_management'))));
  end if;
  raise exception '_approval_person_on_step: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$function$;
revoke all on function public._approval_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;
grant execute on function public._approval_person_on_step(jsonb, uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_timeoff_row_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
            or exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin', 'leave_management'))));
end;
$function$;
revoke all on function public._approval_timeoff_row_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;
grant execute on function public._approval_timeoff_row_person_on_step(jsonb, uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_task_can_read(p_record uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select t.logged_by = me.id or t.reported_to = me.id or t.evaluated_by = me.id
           or exists (select 1 from public._access_held h
                   where h.employee_id = me.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'))
           or (coalesce(me.is_head, false) and not (me.department is distinct from c.department))
      from public.tasks t
      join public.employees c on c.id = t.logged_by
      join public.employees me on me.id = public.get_employee_id()
     where t.id = p_record
  ), false);
$function$;
revoke all on function public._approval_task_can_read(uuid) from public, anon, authenticated;
grant execute on function public._approval_task_can_read(uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_task_grade_people(p_record uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  -- r: the named head, only while they can still grade (active, and a head or a Super Admin).
  select e.id
    from public.tasks t
    join public.employees c on c.id = t.logged_by
    left join public.employees r
      on r.id = t.reported_to and not coalesce(r.is_deleted, false)
     and (coalesce(r.is_head, false)
          or exists (select 1 from public._access_held h
                   where h.employee_id = r.id and h.level = 'full'
                     and h.right_key = 'super_admin'))
    join public.employees e on not coalesce(e.is_deleted, false) and e.id is distinct from t.logged_by
   where t.id = p_record
     and t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
     and (
       (r.id is not null and e.id = r.id)
       or (r.id is null and coalesce(e.is_head, false)
           and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                or (nullif(e.sub_department, '') is null and c.department = e.department))
           and (t.status = 'INCOMPLETE'
                or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
     );
$function$;
revoke all on function public._approval_task_grade_people(uuid) from public, anon, authenticated;
grant execute on function public._approval_task_grade_people(uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_task_person_on_step(p_step text, p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select case
      when t.logged_by = e.id then false
      when exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'super_admin') then true
      when p_step = 'verify' then exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'hr')
      else
        (r.id is not null and r.id = e.id and coalesce(e.is_head, false))
        or (t.evaluated_by = e.id and coalesce(e.is_head, false))
        or (r.id is null and coalesce(e.is_head, false)
            and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                 or (nullif(e.sub_department, '') is null and c.department = e.department))
            and (t.status <> 'AWAITING APPROVAL'
                 or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
    end
      from public.tasks t
      join public.employees c on c.id = t.logged_by
      left join public.employees r
        on r.id = t.reported_to and not coalesce(r.is_deleted, false)
       and (coalesce(r.is_head, false)
            or exists (select 1 from public._access_held h
                   where h.employee_id = r.id and h.level = 'full'
                     and h.right_key = 'super_admin'))
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$function$;
revoke all on function public._approval_task_person_on_step(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public._approval_task_person_on_step(text, uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public._approval_task_verify_people(p_record uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select e.id
    from public.tasks t
    join public.employees e on not coalesce(e.is_deleted, false) and exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'hr')
      and e.id is distinct from t.logged_by
   where t.id = p_record
     and t.status = 'COMPLETED' and not coalesce(t.hr_verified, false) and t.evaluated_by is not null;
$function$;
revoke all on function public._approval_task_verify_people(uuid) from public, anon, authenticated;
grant execute on function public._approval_task_verify_people(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.activity_is_approver(p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers).
  select exists (select 1 from public._access_held h
                   where h.employee_id = p_employee_id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'));
$function$;
revoke all on function public.activity_is_approver(uuid) from public, anon, authenticated;
grant execute on function public.activity_is_approver(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.calendar_record_entries(p_from date, p_to date, p_include_pending boolean DEFAULT false)
 RETURNS TABLE(kind text, id uuid, group_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, all_day boolean, manila_date date, employee jsonb, status text, hours numeric, venue text, title text, details jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_hr boolean := false;
  v_super boolean := false;
  v_pending boolean;
begin
  if v_viewer is null then
    return;
  end if;

  select coalesce(bool_or(h.right_key in ('hr', 'super_admin', 'leave_management')), false),
         coalesce(bool_or(h.right_key = 'super_admin'), false)
    into v_hr, v_super
    from public._access_held h
    where h.employee_id = v_viewer and h.level = 'full';
  v_pending := v_hr and coalesce(p_include_pending, false);

  return query
  select q.* from (
    with src as (
      -- ---- SIL ------------------------------------------------------------
      select 'SIL'::text as kind, s.id, s.leave_group_id as group_id, s.employee_id,
             s.date, s.start_time, s.end_time,
             s.status as raw_status, s.hours, 'SIL'::text as title, s.reason
        from public.sil_leaves s
        where s.date between p_from and p_to
      union all
      -- ---- LWOP -----------------------------------------------------------
      select 'LWOP', l.id, l.leave_group_id, l.employee_id,
             l.date, l.start_time, l.end_time,
             l.status, l.hours, 'LWOP', l.reason
        from public.lwop_leaves l
        where l.date between p_from and p_to
      union all
      -- ---- OFFSET ---------------------------------------------------------
      select 'OFFSET', o.id, o.leave_group_id, o.employee_id,
             o.date, o.start_time, o.end_time,
             o.status, coalesce(o.approved_hours, o.hours), 'Offset', o.reason
        from public.offset_leaves o
        where o.date between p_from and p_to
      union all
      -- ---- OVERTIME -------------------------------------------------------
      select 'OVERTIME', ot.id, ot.id, ot.employee_id,
             ot.date, ot.start_time, ot.end_time,
             ot.status, coalesce(ot.approved_hours, ot.hours), 'Overtime', ot.reason
        from public.overtime_requests ot
        where ot.date between p_from and p_to
      union all
      -- ---- UNDERTIME ------------------------------------------------------
      select 'UNDERTIME', u.id, u.id, u.employee_id,
             u.date,
             coalesce(u.actual_start_time, u.original_start_time),
             coalesce(u.actual_end_time, u.original_end_time),
             u.status, coalesce(u.approved_hours, u.hours), 'Undertime', u.reason
        from public.undertime_requests u
        where u.date between p_from and p_to
    )
    select
      s.kind,
      s.id,
      s.group_id,
      ((s.date + coalesce(s.start_time, time '00:00')) at time zone 'Asia/Manila') as starts_at,
      ((s.date + coalesce(s.end_time, time '23:59:59')) at time zone 'Asia/Manila') as ends_at,
      (s.start_time is null) as all_day,
      s.date as manila_date,
      jsonb_build_object('id', e.id, 'name', e.name, 'department', e.department, 'avatar', e.avatar_path) as employee,
      case when s.raw_status = 'PENDING' then 'PENDING' else 'APPROVED' end as status,
      s.hours,
      null::text as venue,
      s.title,
      case when v_hr or s.employee_id = v_viewer
           then jsonb_build_object('reason', s.reason)
           else '{}'::jsonb end as details
    from src s
    join public.employees e on e.id = s.employee_id
    where (s.raw_status in ('APPROVED', 'APPROVED_PAID', 'APPROVED_OFFSET')
           or (s.raw_status = 'PENDING' and v_pending))

    union all


    -- ---- MEETING (one entry per Activity day) -----------------------------
    select
      'MEETING'::text,
      d.id,
      m.id,
      d.starts_at,
      d.ends_at,
      false,
      (d.starts_at at time zone 'Asia/Manila')::date,
      jsonb_build_object('id', a.id, 'name', a.name, 'department', a.department, 'avatar', a.avatar_path),
      case when m.status in ('APPROVED', 'CANCELLED') then 'APPROVED' else 'PENDING' end,
      round((extract(epoch from (d.ends_at - d.starts_at)) / 3600.0)::numeric, 2),
      v.name,
      m.purpose,
      jsonb_build_object(
        'stage', m.status,
        'request_id', m.id,
        'day_index', d.day_index,
        'days_total', d.days_total,
        'range_start', (d.range_start at time zone 'Asia/Manila')::date,
        'range_end', (d.range_end at time zone 'Asia/Manila')::date,
        'last_day_starts_at', d.range_end,
        'purpose', m.purpose,
        'venue', v.name,
        'activity_type', m.activity_type,
        'group_task_id', m.group_task_id,
        -- #1592: the series this date belongs to, with its rule (the screen says it in words).
        'series', case when m.series_id is null then null else (
          select jsonb_build_object(
                   'id', s.id, 'unit', s.unit, 'every', s.every_n, 'weekdays', to_jsonb(s.weekdays),
                   'starts_on', s.starts_on, 'ends_on', s.ends_on, 'ends_after', s.ends_after,
                   'dates_total', (select count(*) from public.meeting_requests o
                                    where o.series_id = s.id and o.status not in ('DECLINED', 'CANCELLED')))
            from public.activity_series s where s.id = m.series_id
        ) end,
        'meeting_type', m.meeting_type,
        'meeting_link', m.meeting_link,
        'facilitator', jsonb_build_object('id', f.id, 'name', f.name),
        'participants', coalesce((
          select jsonb_agg(jsonb_build_object('id', pe.id, 'name', pe.name) order by pe.name)
          from public.meeting_request_participants mp
          join public.employees pe on pe.id = mp.employee_id
          where mp.request_id = m.id
        ), '[]'::jsonb),
        'guests', to_jsonb(m.guests),
        'guest_emails', to_jsonb(m.guest_emails),
        -- How it went, in the team's words (not its Approval): the pill beside the badge.
        'activity_status', m.activity_status,
        'activity_status_note', m.activity_status_note,
        'activity_status_at', m.activity_status_at,
        'activity_status_by', case when m.activity_status_by is null then null else (
          select jsonb_build_object('id', sb.id, 'name', sb.name) from public.employees sb where sb.id = m.activity_status_by
        ) end
      )
    from public.meeting_requests m
    join (
      select dd.id, dd.request_id, dd.starts_at, dd.ends_at,
             row_number() over (partition by dd.request_id order by dd.starts_at) as day_index,
             count(*) over (partition by dd.request_id) as days_total,
             min(dd.starts_at) over (partition by dd.request_id) as range_start,
             max(dd.starts_at) over (partition by dd.request_id) as range_end
        from public.meeting_request_days dd
    ) d on d.request_id = m.id
    left join public.calendar_venues v on v.id = m.venue_id
    join public.employees a on a.id = m.applicant_id
    join public.employees f on f.id = m.facilitator_id
    where (
        m.status in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED')
        or (m.status = 'CANCELLED' and m.cancelled_at is not null and m.cancelled_at > m.starts_at)
      )
      and (d.starts_at at time zone 'Asia/Manila')::date between p_from and p_to

    union all

    -- ---- SOR_DATE: a date Stage Field marked "Show on Calendar" (#1197) -------
    -- The SOR's latest value for the field, all day on that date. Only a caller who can see the Stage Visit
    -- the value sits on (ADR 0021) gets a row; everyone else gets nothing, not a blank slot. Deleted,
    -- scratch and Lost SORs, archived fields, and a cleared or non-date value give none.
    select
      'SOR_DATE'::text,
      sv.id,
      sv.opportunity_id,
      (sv.d::timestamp at time zone 'Asia/Manila'),
      ((sv.d + 1)::timestamp at time zone 'Asia/Manila') - interval '1 second',
      true,
      sv.d,
      null::jsonb,
      'APPROVED'::text,
      null::numeric,
      null::text,
      coalesce(nullif(btrim(o.project_title), ''), o.client_name) || ' · ' || sv.label,
      jsonb_build_object(
        'opportunity_id', o.id,
        'field_id', sv.field_id,
        'field_label', sv.label,
        'sales_reference', o.sales_reference,
        'client_name', o.client_name
      )
    from (
      select distinct on (val.opportunity_id, val.field_id)
             val.id, val.opportunity_id, val.field_id, val.stage_visit_id, f.label,
             case when (val.value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$' then (val.value #>> '{}')::date end as d
        from public.sor_stage_field_values val
        join public.flow_stage_fields f on f.id = val.field_id and f.show_on_calendar and f.archived_at is null
        join public.sor_stage_visits vis on vis.id = val.stage_visit_id and vis.undone_at is null
       order by val.opportunity_id, val.field_id, val.updated_at desc, val.id
    ) sv
    join public.sales_opportunities o on o.id = sv.opportunity_id
    where sv.d between p_from and p_to
      and not coalesce(o.is_deleted, false)
      and not coalesce(o.is_scratch, false)
      and not exists (select 1 from public.crm_pipeline_stages ps where ps.code = o.status and ps.is_lost)
      and exists (
        select 1 from public._sor_visible_visit_ids_as(o.id, v_viewer, v_super) as vv(id)
        where vv.id = sv.stage_visit_id
      )

    union all

    -- ---- SOR_DATE: the SOR's own Date of Award / PDI / Delivery (#1400) ---------
    -- One all-day row per date that is filled and falls in the window. Only people who can see the SOR
    -- get a row: super admins, the deal team, the always-sees roles (the sor_read rule), or anyone who can
    -- see at least one of its Stage Visits (ADR 0021). Deleted, scratch and Lost SORs give none.
    -- The id is stable per SOR and date column, so a link to one entry keeps working.
    select
      'SOR_DATE'::text,
      md5(o.id::text || ':' || sd.col)::uuid,
      o.id,
      (sd.d::timestamp at time zone 'Asia/Manila'),
      ((sd.d + 1)::timestamp at time zone 'Asia/Manila') - interval '1 second',
      true,
      sd.d,
      null::jsonb,
      'APPROVED'::text,
      null::numeric,
      null::text,
      coalesce(nullif(btrim(o.project_title), ''), o.client_name) || ' · ' || sd.label,
      jsonb_build_object(
        'opportunity_id', o.id,
        'field_label', sd.label,
        'sales_reference', o.sales_reference,
        'client_name', o.client_name
      )
    from public.sales_opportunities o
    cross join lateral (
      values
        ('date_of_award'::text, 'Date of Award'::text, o.date_of_award),
        ('date_of_pdi'::text, 'Date of PDI'::text, o.date_of_pdi),
        ('date_of_delivery'::text, 'Date of Delivery'::text, o.date_of_delivery)
    ) as sd(col, label, d)
    where sd.d between p_from and p_to
      and not coalesce(o.is_deleted, false)
      and not coalesce(o.is_scratch, false)
      and not exists (select 1 from public.crm_pipeline_stages ps where ps.code = o.status and ps.is_lost)
      and (
        v_super
        or coalesce(public.sor_is_deal_team(o, v_viewer), false)
        or coalesce(public.sor_always_sees(o, v_viewer), false)
        or exists (select 1 from public._sor_visible_visit_ids_as(o.id, v_viewer, v_super))
      )
  ) q
  order by q.manila_date, q.starts_at, q.id;
end;
$function$;
revoke all on function public.calendar_record_entries(date, date, boolean) from public, anon;
grant execute on function public.calendar_record_entries(date, date, boolean) to authenticated;

CREATE OR REPLACE FUNCTION public.cancel_meeting_request(p_request_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_is_hr boolean := false;
  v_req public.meeting_requests%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_by_applicant boolean;
  v_action text;
  v_left_end timestamptz;
  v_over boolean;
begin
  if v_actor is null then
    raise exception 'Sign in to cancel an Activity.' using errcode = '42501';
  end if;

  v_is_hr := exists (select 1 from public._access_held h
                   where h.employee_id = v_actor and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'));

  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;

  v_by_applicant := v_req.applicant_id = v_actor;
  if not (v_by_applicant or v_is_hr) then
    raise exception 'Only the applicant, HR or a Super Admin can cancel this Activity.' using errcode = '42501';
  end if;

  if v_req.status not in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED') then
    raise exception 'A % Activity is final and cannot be cancelled.', lower(v_req.status) using errcode = '22023';
  end if;

  if not v_by_applicant and not exists (select 1 from public.meeting_request_days where request_id = p_request_id and starts_at > now()) then
    raise exception 'This Activity has already started, so it can no longer be cancelled.' using errcode = '22023';
  end if;

  if not v_by_applicant and v_reason is null then
    raise exception 'Write the reason for cancelling this Activity.' using errcode = '22023';
  end if;

  -- #1194: cancelled once every day is over, it did not happen: nothing stays on the Calendar as held.
  v_over := not exists (select 1 from public.meeting_request_days where request_id = p_request_id and starts_at > now());

  v_action := case when v_by_applicant then 'CANCELLED' else 'HR_CANCELLED' end;

  -- cancelled_at is set only when the Activity was approved, so held days of one cancelled while
  -- still waiting on HR are never shown as approved.
  -- Once a day has started, drop the days that have not; the held days stay.
  if exists (select 1 from public.meeting_request_days where request_id = p_request_id and starts_at <= now()) then
    delete from public.meeting_request_days where request_id = p_request_id and starts_at > now();
    select max(ends_at) into v_left_end from public.meeting_request_days where request_id = p_request_id;
  end if;

  update public.meeting_requests set
    status = 'CANCELLED',
    cancel_reason = v_reason,
    cancelled_by = v_actor,
    series_changed = case
      when v_req.series_id is not null and coalesce(current_setting('activity.series_bulk', true), '') <> 'on' then true
      else series_changed end,
    cancelled_at = case when v_req.status = 'APPROVED' and not v_over then now() else null end,
    ends_at = coalesce(v_left_end, ends_at)
  where id = p_request_id;

  perform public.log_meeting_request_event(p_request_id, v_actor, v_action, v_req.status, 'CANCELLED', null, v_reason);

  -- #1602: cancelling the anchor hands the series' anchor, with its Approval, to the next waiting date.
  -- (A bulk change repoints once, when it is done.)
  if v_req.series_id is not null and coalesce(current_setting('activity.series_bulk', true), '') <> 'on' then
    perform public._activity_series_repoint(v_req.series_id);
  end if;

  return jsonb_build_object(
    'id', p_request_id,
    'action', v_action,
    'from_status', v_req.status,
    'to_status', 'CANCELLED',
    'after_day', v_over,
    'head_id', v_req.head_id,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', v_req.facilitator_id,
    'participant_ids', coalesce((
      select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
    ), '[]'::jsonb)
  );
end;
$function$;
revoke all on function public.cancel_meeting_request(uuid, text) from public, anon;
grant execute on function public.cancel_meeting_request(uuid, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.convert_task_to_group_task(p_task_id uuid, p_member_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := public.get_employee_id();
  v_task public.tasks%rowtype;
  v_group_id uuid;
  v_title text;
  v_owner_dept text;
  v_my_dept text;
  v_member uuid;
begin
  if v_me is null or not public.can_manage_group_tasks() then
    raise exception 'Only department heads, HR and Super Admins can convert a task into a Group Task.'
      using errcode = '42501';
  end if;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'Task not found.' using errcode = 'P0002';
  end if;

  if v_task.converted_to_group_task_id is not null then
    raise exception 'This task was already converted into a Group Task.' using errcode = '22023';
  end if;
  if v_task.stage_action_id is not null then
    raise exception 'A task made by an SOR Stage Action can''t be converted.' using errcode = '22023';
  end if;
  if v_task.status in ('AWAITING APPROVAL', 'COMPLETED', 'DELETED', 'CANCELLED', 'ON_HOLD')
     or coalesce(v_task.hr_verified, false) then
    raise exception 'Only an open task can be converted; this one is submitted, approved, cancelled or on hold.'
      using errcode = '22023';
  end if;

  -- Reach: Super Admins and HR convert any task; a head only tasks they own, receive or that
  -- belong to their department.
  if not exists (select 1 from public._access_held h
                   where h.employee_id = v_me and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin')) then
    select department into v_my_dept from public.employees where id = v_me;
    select department into v_owner_dept from public.employees where id = v_task.logged_by;
    if v_task.logged_by is distinct from v_me
       and v_task.reported_to is distinct from v_me
       and v_my_dept is distinct from v_owner_dept then
      raise exception 'You can only convert tasks you own, receive or that are in your department.'
        using errcode = '42501';
    end if;
  end if;

  v_title := coalesce(nullif(btrim(v_task.project_title), ''), left(btrim(coalesce(v_task.task_description, '')), 80));
  if v_title = '' then v_title := 'Converted task'; end if;

  insert into public.committee_tasks (title, description, created_by, due_date, status, opportunity_id)
  values (v_title, v_task.task_description, v_me, v_task.end_at, 'ACTIVE', v_task.opportunity_id)
  returning id into v_group_id;

  -- Owner first (carries the checklist and attachments), then the chosen members.
  if v_task.logged_by is not null then
    insert into public.committee_task_members (committee_task_id, employee_id, task_description, checklist, attachments)
    values (v_group_id, v_task.logged_by, coalesce(v_task.task_description, ''), v_task.checklist,
            to_jsonb(coalesce(v_task.attachment_urls, '{}'::text[])));
  end if;
  foreach v_member in array coalesce(p_member_ids, '{}') loop
    if v_member is distinct from v_task.logged_by
       and not exists (select 1 from public.committee_task_members
                        where committee_task_id = v_group_id and employee_id = v_member) then
      insert into public.committee_task_members (committee_task_id, employee_id, task_description)
      values (v_group_id, v_member, '');
    end if;
  end loop;

  -- Chat/activity history: same ids, so replies and reactions that name a message still resolve.
  insert into public.committee_task_activity (id, task_id, author_id, type, content, metadata, created_at)
  select a.id, v_group_id, a.author_id, a.type, a.content, a.metadata, a.created_at
  from public.task_activity a
  where a.task_id = p_task_id;

  -- Unread state follows the thread.
  insert into public.chat_read_receipts (user_id, entity_type, entity_id, last_read_at)
  select r.user_id, 'GROUP_TASK', v_group_id::text, r.last_read_at
  from public.chat_read_receipts r
  where r.entity_type = 'TASK' and r.entity_id = p_task_id::text
  on conflict do nothing;

  -- The old task steps aside; old links read converted_to_group_task_id.
  update public.tasks
  set status = 'DELETED', converted_to_group_task_id = v_group_id
  where id = p_task_id;

  -- Chat and assignment alerts that pointed at the old task now lead to the Group Task. Approval,
  -- rejection, grading and submit alerts are left alone: conversion only takes open tasks, so those
  -- are history about the old task, and a Group Task has no matching approval flow to open.
  update public.notifications n
  set reference_id = v_group_id::text,
      type = case n.type
        when 'TASK_MENTION' then 'GROUP_TASK_MENTION'
        when 'TASK_REACTION' then 'GROUP_TASK_REACTION'
        when 'TASK_COMMENT' then 'GROUP_TASK_COMMENT'
        when 'TASK_ASSIGNED' then 'GROUP_ASSIGNED'
      end
  where n.reference_id = p_task_id::text
    and n.type in ('TASK_MENTION', 'TASK_REACTION', 'TASK_COMMENT', 'TASK_ASSIGNED');

  insert into public.committee_task_logs (committee_task_id, action, actor_id, details)
  values (v_group_id, 'CREATED', v_me, jsonb_build_object('title', v_title, 'converted_from_task_id', p_task_id));

  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_me, 'GROUP_TASK', v_group_id::text,
          'Converted task into Group Task "' || v_title || '"', 'TASK_CONVERTED',
          jsonb_build_object('task_id', p_task_id, 'group_task_id', v_group_id,
                             'owner_id', v_task.logged_by, 'member_ids', to_jsonb(coalesce(p_member_ids, '{}'))));

  -- Tell the people added (not the caller).
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select m.employee_id, v_me, 'GROUP_ASSIGNED', 'Added to a Group Task',
         'You were added to the Group Task "' || v_title || '".', v_group_id::text
  from public.committee_task_members m
  where m.committee_task_id = v_group_id and m.employee_id <> v_me;

  return v_group_id;
end;
$function$;
revoke all on function public.convert_task_to_group_task(uuid, uuid[]) from public, anon;
grant execute on function public.convert_task_to_group_task(uuid, uuid[]) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.group_task_template_can_edit(p_template_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.group_task_templates t
    where t.id = p_template_id
      and (
        t.created_by = public.get_employee_id()
        or exists (
          select 1 from public.employees e
          where e.id = public.get_employee_id()
            and (e.is_head or exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'super_admin'))
        )
      )
  )
$function$;
grant execute on function public.group_task_template_can_edit(uuid) to public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hr_attachment_writable(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage'
AS $function$
  select public.get_employee_id() is not null
    and (
      (storage.foldername(p_name))[1] = public.get_employee_id()::text
      or exists (select 1 from public._access_held h
                   where h.employee_id = public.get_employee_id() and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin', 'leave_management'))
    );
$function$;
revoke all on function public.hr_attachment_writable(text) from public, anon;
grant execute on function public.hr_attachment_writable(text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.printed_signature_readable(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p_name is not null
     and (
       -- S0 Evaluation: the signature kept on a live sign-off (not cleared) that was not declined.
       exists (
         select 1
           from public.costing_signoffs s
          where s.signature_version = p_name
            and split_part(p_name, '/', 1) = s.signed_by::text
            and s.cleared_at is null
            and not s.signature_declined
            and public.costing_can_read(public.costing_matrix_opp(s.matrix_id))
       )
       -- Canvass: the Canvasser's current signature.
       or exists (
         select 1
           from public.employees e
           join public.request_canvasses c on c.canvasser_id = e.id
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.canvass_request_can_read(c.request_id)
       )
       -- Transmittal and TSR: a stage signer's current signature, confirmed and not declined.
       or exists (
         select 1
           from public.employees e
           join public.transmittal_stages g
             on (g.first_signer_id = e.id and g.first_signed_at is not null and g.first_confirmed and not g.first_signature_declined)
             or (g.second_signer_id = e.id and g.second_signed_at is not null and g.second_confirmed and not g.second_signature_declined)
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.transmittal_can_read(g.transmittal_id)
       )
       -- Transmittal: a Check by signer's current signature, not declined.
       or exists (
         select 1
           from public.employees e
           join public.transmittals t
             on (t.check_by_first_id = e.id and t.check_by_first_at is not null and not t.check_by_first_signature_declined)
             or (t.check_by_second_id = e.id and t.check_by_second_at is not null and not t.check_by_second_signature_declined)
          where e.signature_path = p_name
            and split_part(p_name, '/', 1) = e.id::text
            and public.transmittal_can_read(t.id)
       )
       -- HR forms: the employee's, Head's and HR's kept signatures, on a form the caller can read.
       or exists (
         with me as (
           select e.id,
                  exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin', 'leave_management')) as wide
             from public.employees e
            where e.id = public.get_employee_id()
         ),
         forms as (
             select employee_id, head_id, hr_processed_by, employee_signature_version, head_signature_version, hr_signature_version from public.sil_leaves
             union all
             select employee_id, head_id, hr_processed_by, employee_signature_version, head_signature_version, hr_signature_version from public.offset_leaves
             union all
             select employee_id, head_id, hr_processed_by, employee_signature_version, head_signature_version, hr_signature_version from public.lwop_leaves
             union all
             select employee_id, head_id, hr_processed_by, employee_signature_version, head_signature_version, hr_signature_version from public.overtime_requests
             union all
             select employee_id, head_id, hr_processed_by, employee_signature_version, head_signature_version, hr_signature_version from public.undertime_requests
         )
         select 1
           from me, forms f
          where (
                  (f.employee_signature_version = p_name and split_part(p_name, '/', 1) = f.employee_id::text)
               or (f.head_signature_version = p_name and split_part(p_name, '/', 1) = f.head_id::text)
               or (f.hr_signature_version = p_name and split_part(p_name, '/', 1) = f.hr_processed_by::text)
              )
            and (me.wide or f.employee_id = me.id or f.head_id = me.id)
       )
     );
$function$;
revoke all on function public.printed_signature_readable(text) from public, anon;
grant execute on function public.printed_signature_readable(text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_task_verification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$BEGIN
  IF OLD.hr_verified IS DISTINCT FROM NEW.hr_verified THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.employees e
      JOIN public._access_held h ON h.employee_id = e.id
      WHERE e.email = (auth.jwt() ->> 'email') AND h.level = 'full' AND h.right_key IN ('hr', 'super_admin')
    ) THEN
      RAISE EXCEPTION 'UNAUTHORIZED: Only HR or Super Administrators can modify the verification status of a task.';
    END IF;
  END IF;
  RETURN NEW;
END;$function$;
grant execute on function public.protect_task_verification() to public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_activity_status(p_request_id uuid, p_status text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- An Activity's Status: how it went, in the team's own words. Anyone named on it sets it, HR and Super Admins too.
-- A blank Status clears it. The word joins the shared list, the change goes in the Activity's history and the
-- Activity Log, and the filer, the Lead and the Participants are told (minus whoever made it).
declare
  v_actor uuid := public.get_employee_id();
  v_me public.employees%rowtype;
  v_req public.meeting_requests%rowtype;
  v_status text := nullif(regexp_replace(btrim(coalesce(p_status, '')), '\s+', ' ', 'g'), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_known text;
  v_action text;
  v_changed jsonb := '{}'::jsonb;
  v_told integer := 0;
  v_label text;
  v_when text;
  v_line text;
begin
  if v_actor is null then
    raise exception 'Sign in to set an Activity''s Status.' using errcode = '42501';
  end if;
  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;
  select * into v_me from public.employees where id = v_actor;
  if not (v_req.applicant_id = v_actor or v_req.facilitator_id = v_actor
          or exists (select 1 from public._access_held h
                   where h.employee_id = v_actor and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin'))
          or exists (select 1 from public.meeting_request_participants mp
                      where mp.request_id = p_request_id and mp.employee_id = v_actor)) then
    raise exception 'Only the person who filed this Activity, its Lead, its Participants, HR or a Super Admin can set its Status.'
      using errcode = '42501';
  end if;
  if v_req.status in ('DECLINED', 'CANCELLED') then
    raise exception 'A % Activity did not happen, so it has no Status.', lower(v_req.status) using errcode = '22023';
  end if;
  if v_status is not null and lower(v_status) in ('approved', 'approve', 'pending', 'returned', 'declined', 'decline', 'cancelled', 'canceled', 'cancel') then
    raise exception '“%” is the Activity’s approval, not a Status. If it did not happen, cancel the Activity instead.', v_status
      using errcode = '22023';
  end if;
  if char_length(v_status) > 60 then
    raise exception 'Keep the Status to 60 characters; put the rest in the note.' using errcode = '22023';
  end if;
  if char_length(v_note) > 300 then
    raise exception 'Keep the note to 300 characters.' using errcode = '22023';
  end if;
  if v_status is null then
    v_note := null;
  else
    -- A word used before keeps the casing it was first written in, so the list never has "Delivered" twice.
    select w.word into v_known from public.activity_status_words w where lower(w.word) = lower(v_status);
    v_status := coalesce(v_known, v_status);
  end if;

  if v_status is not distinct from v_req.activity_status and v_note is not distinct from v_req.activity_status_note then
    return jsonb_build_object('id', p_request_id, 'activity_status', v_status, 'activity_status_note', v_note,
                              'changed', false, 'told', 0);
  end if;

  if v_status is not null and v_status is distinct from v_req.activity_status then
    insert into public.activity_status_words as w (word, uses, created_by, last_used_at)
    values (v_status, 1, v_actor, now())
    on conflict ((lower(word))) do update set uses = w.uses + 1, last_used_at = now();
  end if;

  update public.meeting_requests set
    activity_status = v_status,
    activity_status_note = v_note,
    activity_status_by = case when v_status is null then null else v_actor end,
    activity_status_at = case when v_status is null then null else now() end
  where id = p_request_id;

  -- The Activity's own history line: who, what, when, old -> new.
  v_action := case when v_status is null then 'STATUS_CLEARED' else 'STATUS_SET' end;
  if v_status is distinct from v_req.activity_status then
    v_changed := jsonb_build_object('activity_status', jsonb_build_object('from', v_req.activity_status, 'to', v_status));
  end if;
  if v_note is distinct from v_req.activity_status_note then
    v_changed := v_changed || jsonb_build_object('activity_status_note', jsonb_build_object('from', v_req.activity_status_note, 'to', v_note));
  end if;
  perform public.log_meeting_request_event(p_request_id, v_actor, v_action, v_req.status, v_req.status, v_changed, v_note);

  select coalesce(t.name, 'Activity') into v_label
    from (select 1) x left join public.activity_type_settings t on t.activity_type = v_req.activity_type;
  v_when := to_char(v_req.starts_at at time zone 'Asia/Manila', 'FMMon FMDD, YYYY FMHH12:MI AM');
  v_line := case
    when v_status is null then 'cleared the Status of the Activity for ' || v_when
                               || ' (was “' || v_req.activity_status || '”)'
    when v_req.activity_status is null then 'set the Status of the Activity for ' || v_when || ' to “' || v_status || '”'
    when v_status = v_req.activity_status then 'changed the Status note of the Activity for ' || v_when
    else 'set the Status of the Activity for ' || v_when || ' to “' || v_status || '” (was “' || v_req.activity_status || '”)'
  end || case when v_note is not null then '. Note: ' || v_note else '.' end;

  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (v_actor, 'SYSTEM', 'MEETING_REQUEST', p_request_id::text, coalesce(v_me.name, 'Someone') || ' ' || v_line,
          jsonb_build_object('action', v_action, 'event', 'MEETING_REQUEST_' || v_action,
                             'from', v_req.activity_status, 'to', v_status, 'note', v_note));

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r.id, v_actor, 'ACTIVITY_STATUS',
         case when v_status is null then 'Activity Status cleared' else 'Activity Status: ' || v_status end,
         left(v_label || ': ' || v_when || ': ' || v_req.purpose || '. ' || coalesce(v_me.name, 'Someone') || ' ' ||
              case when v_status is null then 'cleared its Status' else 'set its Status to “' || v_status || '”' end
              || case when v_note is not null then '. Note: ' || v_note else '.' end, 500),
         p_request_id::text
    from (select v_req.applicant_id as id
          union select v_req.facilitator_id
          union select mp.employee_id from public.meeting_request_participants mp where mp.request_id = p_request_id) r
   where r.id is not null and r.id <> v_actor;
  get diagnostics v_told = row_count;

  return jsonb_build_object('id', p_request_id, 'activity_status', v_status, 'activity_status_note', v_note,
                            'changed', true, 'told', v_told);
end;
$function$;
revoke all on function public.set_activity_status(uuid, text, text) from public, anon;
grant execute on function public.set_activity_status(uuid, text, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_activity_status_word_hidden(p_word_id uuid, p_hidden boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- HR keeps the shared list of Activity Statuses tidy: a typo is hidden from the suggestions (never deleted, so the
-- Activities that carry it keep it). Shown again the same way.
declare
  v_actor uuid := public.get_employee_id();
  v_me public.employees%rowtype;
  v_word public.activity_status_words%rowtype;
begin
  select * into v_me from public.employees where id = v_actor;
  if v_actor is null or not exists (select 1 from public._access_held h
                   where h.employee_id = v_actor and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin')) then
    raise exception 'Only HR or a Super Admin can tidy the list of Activity Statuses.' using errcode = '42501';
  end if;
  select * into v_word from public.activity_status_words where id = p_word_id for update;
  if not found then
    raise exception 'That Status is no longer on the list.' using errcode = 'P0002';
  end if;
  if v_word.hidden = coalesce(p_hidden, false) then
    return;
  end if;
  update public.activity_status_words set
    hidden = coalesce(p_hidden, false),
    hidden_by = case when coalesce(p_hidden, false) then v_actor end,
    hidden_at = case when coalesce(p_hidden, false) then now() end
  where id = p_word_id;
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (v_actor, 'SYSTEM', 'HR_SETTINGS', p_word_id::text,
          coalesce(v_me.name, 'Someone') || case when coalesce(p_hidden, false)
            then ' hid the Activity Status “' || v_word.word || '” from the suggestions.'
            else ' showed the Activity Status “' || v_word.word || '” in the suggestions again.' end,
          jsonb_build_object('action', case when coalesce(p_hidden, false) then 'STATUS_WORD_HIDDEN' else 'STATUS_WORD_SHOWN' end,
                             'word', v_word.word));
end;
$function$;
revoke all on function public.set_activity_status_word_hidden(uuid, boolean) from public, anon;
grant execute on function public.set_activity_status_word_hidden(uuid, boolean) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.time_off_signature_paths_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid;
  v_wide boolean;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  v_me := public.get_employee_id();
  v_wide := public.is_hr() or public.is_super_admin() or public.can_manage_leaves();

  -- The employee's copy: their own file, or (HR filing for them) the employee's file.
  if new.employee_signature_version is not null
     and (tg_op = 'INSERT' or new.employee_signature_version is distinct from old.employee_signature_version)
     and not (
       public.signature_path_is_own_folder(new.employee_signature_version, v_me)
       or (coalesce(v_wide, false) and public.signature_path_is_own_folder(new.employee_signature_version, new.employee_id))
     ) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  if new.head_signature_version is not null
     and (tg_op = 'INSERT' or new.head_signature_version is distinct from old.head_signature_version)
     and not public.signature_path_is_own_folder(new.head_signature_version, v_me) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  if new.hr_signature_version is not null
     and (tg_op = 'INSERT' or new.hr_signature_version is distinct from old.hr_signature_version)
     and not public.signature_path_is_own_folder(new.hr_signature_version, v_me) then
    raise exception 'You can only apply your own signature to this form.' using errcode = '42501';
  end if;

  return new;
end;
$function$;
grant execute on function public.time_off_signature_paths_guard() to public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.time_off_taken_cancel_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := public.get_employee_id();
  v_first date;
begin
  if not (old.status = 'APPROVED' and new.status = 'CANCELLED') then
    return new;
  end if;
  -- Only the employee cancelling their own leave is held to the rule; HR, leave managers and
  -- Super Admins (and the service role, with no employee row) keep their own paths.
  if v_me is null or old.employee_id is distinct from v_me then
    return new;
  end if;
  if public.is_hr() or public.is_super_admin() or public.can_manage_leaves() then
    return new;
  end if;
  if old.leave_group_id is null then
    v_first := old.date;
  else
    execute format('select min(date) from public.%I where leave_group_id = $1', tg_table_name)
      into v_first using old.leave_group_id;
  end if;
  if v_first < public.manila_today() then
    raise exception 'This leave started on % and has already been taken, so it cannot be withdrawn. Ask HR to undo the approval if the leave was not actually taken.', v_first
      using errcode = '42501';
  end if;
  return new;
end
$function$;
grant execute on function public.time_off_taken_cancel_guard() to public, anon, authenticated, service_role;

-- Policies --------------------------------------------------------------------

drop policy if exists "companies_write" on public.companies;
create policy "companies_write" on public.companies
  for all to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin()))
  with check ((select public.is_hr()) or (select public.is_super_admin()));

drop policy if exists "group_task_templates_insert" on public.group_task_templates;
create policy "group_task_templates_insert" on public.group_task_templates
  for insert to authenticated
  with check (created_by = public.get_employee_id()
    or (select public.is_head()) or (select public.is_super_admin()));

drop policy if exists "group_task_templates_update" on public.group_task_templates;
create policy "group_task_templates_update" on public.group_task_templates
  for update to authenticated
  using (created_by = public.get_employee_id()
    or (select public.is_head()) or (select public.is_super_admin()))
  with check (created_by = public.get_employee_id()
    or (select public.is_head()) or (select public.is_super_admin()));

drop policy if exists "group_task_templates_delete" on public.group_task_templates;
create policy "group_task_templates_delete" on public.group_task_templates
  for delete to authenticated
  using (created_by = public.get_employee_id()
    or (select public.is_head()) or (select public.is_super_admin()));

drop policy if exists "hr_day_shift_config_write" on public.hr_day_shift_config;
create policy "hr_day_shift_config_write" on public.hr_day_shift_config
  for all to authenticated
  using ((select public.is_super_admin()))
  with check ((select public.is_super_admin()));

drop policy if exists "hr_leave_categories_write" on public.hr_leave_categories;
create policy "hr_leave_categories_write" on public.hr_leave_categories
  for all to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin()))
  with check ((select public.is_hr()) or (select public.is_super_admin()));

drop policy if exists "sil_leaves_select" on public.sil_leaves;
create policy "sil_leaves_select" on public.sil_leaves
  for select to public
  using (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "sil_leaves_insert" on public.sil_leaves;
create policy "sil_leaves_insert" on public.sil_leaves
  for insert to authenticated
  with check (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "sil_leaves_update" on public.sil_leaves;
create policy "sil_leaves_update" on public.sil_leaves
  for update to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "offset_leaves_select" on public.offset_leaves;
create policy "offset_leaves_select" on public.offset_leaves
  for select to public
  using (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "offset_leaves_insert" on public.offset_leaves;
create policy "offset_leaves_insert" on public.offset_leaves
  for insert to authenticated
  with check (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "offset_leaves_update" on public.offset_leaves;
create policy "offset_leaves_update" on public.offset_leaves
  for update to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "lwop_leaves_select" on public.lwop_leaves;
create policy "lwop_leaves_select" on public.lwop_leaves
  for select to public
  using (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "lwop_leaves_insert" on public.lwop_leaves;
create policy "lwop_leaves_insert" on public.lwop_leaves
  for insert to authenticated
  with check (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "lwop_leaves_update" on public.lwop_leaves;
create policy "lwop_leaves_update" on public.lwop_leaves
  for update to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "overtime_requests_select" on public.overtime_requests;
create policy "overtime_requests_select" on public.overtime_requests
  for select to authenticated
  using (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "overtime_requests_insert" on public.overtime_requests;
create policy "overtime_requests_insert" on public.overtime_requests
  for insert to authenticated
  with check (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "overtime_requests_update" on public.overtime_requests;
create policy "overtime_requests_update" on public.overtime_requests
  for update to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "undertime_requests_select" on public.undertime_requests;
create policy "undertime_requests_select" on public.undertime_requests
  for select to authenticated
  using (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "undertime_requests_insert" on public.undertime_requests;
create policy "undertime_requests_insert" on public.undertime_requests
  for insert to authenticated
  with check (employee_id = public.get_employee_id()
    or (select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "undertime_requests_update" on public.undertime_requests;
create policy "undertime_requests_update" on public.undertime_requests
  for update to authenticated
  using ((select public.is_hr()) or (select public.is_super_admin())
    or (select public.can_manage_leaves()));

drop policy if exists "HR can view all overtime" on public.overtime_requests;
create policy "HR can view all overtime" on public.overtime_requests
  for select to public
  using ((select public.auth_uid_is_hr()));

drop policy if exists "signatures_select_own_or_hr" on storage.objects;
create policy "signatures_select_own_or_hr" on storage.objects
  for select to public
  using (bucket_id = 'signatures'
    and ((storage.foldername(name))[1] = public.get_employee_id()::text
      or (select public.is_hr()) or (select public.is_super_admin())));
