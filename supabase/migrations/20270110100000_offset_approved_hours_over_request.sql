-- ============================================================================
-- HR decides how many Offset hours to approve, and the Calendar shows them.
--
--   * decide_offset_leave_decision no longer refuses approved hours above the
--     requested hours. HR is the decider. The balance check stays: approving
--     more hours spends more of the employee's Offset balance, and the
--     function still refuses more than the employee has. The per-day split
--     (proportional, last day absorbs rounding) already sums to the approved
--     total when it is larger than the request.
--     Body copied from 20261230160000_time_off_decide_checks; only the cap is
--     removed. The approvals engine (answer_approval for offset_leave) calls
--     this function, so it follows.
--   * calendar_entries shows an Offset's approved hours, as it already does for
--     Overtime and Undertime: coalesce(o.approved_hours, o.hours). Body copied
--     from 20270108102000_1592_activity_series_calendar; only that column
--     changes.
--
-- Safe to run twice (create or replace).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.decide_offset_leave_decision(p_group_id uuid, p_status text, p_hr_notes text, p_hr_id uuid, p_approved_hours numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_employee_id uuid;
  v_application_hash text;
  v_row_count integer;
  v_pending_count integer;
  v_total_hours numeric;
  v_approved_hours numeric := NULL;
  v_head_status text;
  v_hr_override boolean;
  v_dates date[];
  v_balance numeric;
  v_new_balance numeric := NULL;
  v_credits_snapshot numeric := NULL;
  v_canon_credits text;
  v_approval_hash text;
  v_hr_signature_version text;
  v_hr_signature_timestamp timestamptz;
  v_emp_rows integer;
  v_now timestamptz := now();
BEGIN
  PERFORM set_config('app.leave_balance_write', 'on', true);
  IF p_status NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Unsupported offset leave decision: %.', p_status;
  END IF;

  -- Lock the whole group first, in a stable order, so everything read below
  -- describes a group no concurrent decision can be halfway through changing.
  PERFORM 1 FROM offset_leaves WHERE leave_group_id = p_group_id ORDER BY id FOR UPDATE;

  SELECT count(*), count(*) FILTER (WHERE status = 'PENDING'), COALESCE(sum(hours), 0), array_agg(date ORDER BY date)
    INTO v_row_count, v_pending_count, v_total_hours, v_dates
    FROM offset_leaves WHERE leave_group_id = p_group_id;

  IF v_row_count = 0 THEN
    RAISE EXCEPTION 'Leave application not found.';
  END IF;

  -- Every row in the group must still be pending. A decided group is not
  -- re-decidable: without this, two officers approving the same leave at once
  -- would each deduct its hours.
  IF v_pending_count <> v_row_count THEN
    RAISE EXCEPTION 'This leave application has already been decided.';
  END IF;

  SELECT employee_id, application_hash, head_status, hr_override
    INTO v_employee_id, v_application_hash, v_head_status, v_hr_override
    FROM offset_leaves WHERE leave_group_id = p_group_id ORDER BY id LIMIT 1;

  -- #328: the head-status gate, under the group lock (overtime's shape,
  -- 20260908130000). Head decisions stamp every day-row alike, so the first
  -- row speaks for the group.
  IF p_status = 'APPROVED' AND v_head_status <> 'APPROVED' AND NOT v_hr_override THEN
    RAISE EXCEPTION 'Cannot approve this offset leave: the department head has not approved this request yet (head_status=%). Use the HR override if this needs to proceed anyway.', v_head_status;
  END IF;

  IF p_status = 'APPROVED' THEN
    v_approved_hours := COALESCE(p_approved_hours, v_total_hours);
    IF NOT (v_approved_hours > 0) THEN
      RAISE EXCEPTION 'Approved hours must be greater than zero.';
    END IF;
  END IF;

  IF p_status = 'APPROVED' THEN
    SELECT offset_hours_balance INTO v_balance FROM employees WHERE id = v_employee_id FOR UPDATE;
    v_balance := COALESCE(v_balance, 0);

    IF v_balance < v_approved_hours THEN
      RAISE EXCEPTION 'Cannot approve leave. Employee currently only has % hrs balance.', trim_scale(round(v_balance, 2));
    END IF;

    -- The snapshot is the balance the employee will have AFTER this
    -- deduction, not the balance at the moment of approval.
    v_new_balance := v_balance - v_approved_hours;
    v_credits_snapshot := v_new_balance;
  END IF;

  SELECT signature_path INTO v_hr_signature_version FROM employees WHERE id = p_hr_id;
  IF v_hr_signature_version IS NOT NULL THEN
    v_hr_signature_timestamp := v_now;
  END IF;

  v_canon_credits := CASE WHEN v_credits_snapshot IS NULL THEN '' ELSE trim_scale(round(v_credits_snapshot, 2))::text END;
  v_approval_hash := encode(digest(
    format('%s|%s|%s|%s', v_application_hash, p_status, COALESCE(p_hr_id::text, ''), v_canon_credits),
    'sha256'), 'hex');

  UPDATE offset_leaves SET
    status = p_status,
    hr_notes = p_hr_notes,
    updated_at = v_now,
    approval_hash = v_approval_hash,
    hr_signature_version = v_hr_signature_version,
    hr_signature_timestamp = v_hr_signature_timestamp,
    hr_processed_at = CASE WHEN p_status = 'REJECTED' OR p_status LIKE 'APPROVED%' THEN v_now ELSE NULL END,
    approval_credits_snapshot = v_credits_snapshot,
    hr_processed_by = p_hr_id,
    -- The group total is split across its day-rows in proportion to each
    -- day's requested hours; approved = requested leaves every row as asked,
    -- and a larger approved total scales every row up the same way.
    approved_hours = CASE
      WHEN v_approved_hours IS NULL THEN NULL
      WHEN v_total_hours = 0 THEN 0
      ELSE round(hours * v_approved_hours / v_total_hours, 2)
    END
  WHERE leave_group_id = p_group_id;

  -- Rounding each day can leave the rows a cent off the total that was
  -- debited; the last day absorbs it, so undo/withdraw refund exactly that.
  IF v_approved_hours IS NOT NULL THEN
    UPDATE offset_leaves SET approved_hours = approved_hours + (
      v_approved_hours - (SELECT sum(approved_hours) FROM offset_leaves WHERE leave_group_id = p_group_id)
    )
    WHERE id = (SELECT id FROM offset_leaves WHERE leave_group_id = p_group_id ORDER BY date DESC, id DESC LIMIT 1);
  END IF;

  IF v_new_balance IS NOT NULL THEN
    UPDATE employees SET offset_hours_balance = v_new_balance, updated_at = v_now WHERE id = v_employee_id;
    GET DIAGNOSTICS v_emp_rows = ROW_COUNT;
    IF v_emp_rows <> 1 THEN
      RAISE EXCEPTION 'The leave balance could not be updated, so nothing was saved.';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'rows', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.date) FROM offset_leaves l WHERE l.leave_group_id = p_group_id),
    'employee_id', v_employee_id,
    'total_hours', v_total_hours,
    'approved_hours', v_approved_hours,
    'dates', to_jsonb(v_dates)
  );
END;
$function$;

create or replace function public.calendar_entries(
  p_from date,
  p_to date,
  p_include_pending boolean default false
)
returns table (
  kind text,
  id uuid,
  group_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  all_day boolean,
  manila_date date,
  employee jsonb,
  status text,
  hours numeric,
  venue text,
  title text,
  details jsonb
)
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_hr boolean := false;
  v_super boolean := false;
  v_pending boolean;
begin
  if v_viewer is null then
    return;
  end if;

  select coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false) or coalesce(e.can_manage_leaves, false),
         coalesce(e.is_super_admin, false)
    into v_hr, v_super
    from public.employees e
    where e.id = v_viewer;
  v_hr := coalesce(v_hr, false);
  v_super := coalesce(v_super, false);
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
        'guest_emails', to_jsonb(m.guest_emails)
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

revoke all on function public.calendar_entries(date, date, boolean) from public, anon;
grant execute on function public.calendar_entries(date, date, boolean) to authenticated;
