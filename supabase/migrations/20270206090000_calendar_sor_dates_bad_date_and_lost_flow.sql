-- The Calendar's SOR dates (SOR_DATE): an impossible date and a lost Sales Flow SOR.
--
-- 1. A date Stage Field was checked with a pattern, then cast. 2027-02-31 passes the pattern and the cast throws,
--    so one bad value broke the Calendar for everyone. _safe_date reads an impossible date as no date.
-- 2. Lost was read from sales_opportunities.status alone. A Sales Flow SOR keeps its status when it is marked
--    Lost (only flow_stage_id moves), so its dates still showed. _commission_is_lost knows both kinds.
--
-- Safe to run twice.

-- The same helper, word for word, that the retention collector (#1986) creates, so either may run first.
-- A stored "YYYY-MM-DD" as a date; null for anything else, an impossible day such as 2027-02-31 included, so one
-- bad value does not break the lists and the reminders for every SOR.
create or replace function public._safe_date(p_text text)
returns date
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_text is null or p_text !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return make_date(substr(p_text, 1, 4)::int, substr(p_text, 6, 2)::int, substr(p_text, 9, 2)::int);
exception when others then
  return null;
end;
$$;
revoke all on function public._safe_date(text) from public, anon, authenticated;

-- The body from 20270125130000_1844_hr_task_rules_ask_engine.sql. Only the two SOR_DATE parts change.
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
    -- scratch and Lost SORs, archived fields, and a cleared, impossible or non-date value give none.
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
             public._safe_date(val.value #>> '{}') as d
        from public.sor_stage_field_values val
        join public.flow_stage_fields f on f.id = val.field_id and f.show_on_calendar and f.archived_at is null
        join public.sor_stage_visits vis on vis.id = val.stage_visit_id and vis.undone_at is null
       order by val.opportunity_id, val.field_id, val.updated_at desc, val.id
    ) sv
    join public.sales_opportunities o on o.id = sv.opportunity_id
    where sv.d between p_from and p_to
      and not coalesce(o.is_deleted, false)
      and not coalesce(o.is_scratch, false)
      and not public._commission_is_lost(o)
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
      and not public._commission_is_lost(o)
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
