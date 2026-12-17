-- An Activity's Status (grilled 2026-12-17): how it went, in the team's own words ("Delivered", "Done",
-- "Shipped (Supplier to Forwarder)"). Not its Approval: an Activity that happened is never cancelled to say so.
-- Set by anyone named on it, HR or a Super Admin; one at a time, with its history; the words used before are
-- offered to everyone, most used first, and HR hides a typo. The Calendar feed carries it for the pill.
-- Safe to run twice.

alter table public.meeting_requests add column if not exists activity_status text;
alter table public.meeting_requests add column if not exists activity_status_note text;
alter table public.meeting_requests add column if not exists activity_status_by uuid references public.employees(id);
alter table public.meeting_requests add column if not exists activity_status_at timestamptz;

alter table public.meeting_requests drop constraint if exists meeting_requests_activity_status_shape;
alter table public.meeting_requests add constraint meeting_requests_activity_status_shape
  check (activity_status is null or (activity_status = btrim(activity_status) and activity_status <> '' and char_length(activity_status) <= 60));

-- The shared list of words. Read by everyone; written only through set_activity_status and HR's hide.
create table if not exists public.activity_status_words (
  id uuid not null default gen_random_uuid(),
  word text not null,
  uses integer not null default 0,
  hidden boolean not null default false,
  hidden_by uuid,
  hidden_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  constraint activity_status_words_pkey primary key (id),
  constraint activity_status_words_shape check (word = btrim(word) and word <> '' and char_length(word) <= 60),
  constraint activity_status_words_hidden_by_fkey foreign key (hidden_by) references public.employees(id),
  constraint activity_status_words_created_by_fkey foreign key (created_by) references public.employees(id)
);
create unique index if not exists activity_status_words_lower_word on public.activity_status_words (lower(word));

alter table public.activity_status_words enable row level security;
drop policy if exists "activity_status_words_read" on public.activity_status_words;
create policy "activity_status_words_read" on public.activity_status_words
  for select to authenticated using (true);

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
          or coalesce(v_me.is_hr, false) or coalesce(v_me.is_super_admin, false)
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
grant execute on function public.set_activity_status(uuid, text, text) to authenticated;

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
  if v_actor is null or not (coalesce(v_me.is_hr, false) or coalesce(v_me.is_super_admin, false)) then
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
grant execute on function public.set_activity_status_word_hidden(uuid, boolean) to authenticated;

-- The Calendar feed: the same function as 20270110100000_offset_approved_hours_over_request.sql, with the
-- Activity's Status in an Activity day's details.
CREATE OR REPLACE FUNCTION public.calendar_entries(p_from date, p_to date, p_include_pending boolean DEFAULT false)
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

revoke all on function public.calendar_entries(date, date, boolean) from public, anon;
grant execute on function public.calendar_entries(date, date, boolean) to authenticated;

-- The Activities cancelled only to say they were done ("Delivered", "Done", "Collected already") go back to
-- Approved, with that reason as their Status. Only those that were approved when they were cancelled, stand
-- alone (not a date of a series) and would not clash with a Venue booked since. Their Approval goes back to
-- approved with the answer it had, so the approval engine agrees; Observe is held off while this runs, because
-- it would read the change as an answer given by hand.
do $$
declare
  r record;
  v_word text;
  v_approval uuid;
begin
  perform set_config('approval.engine', 'on', true);
  for r in
    select m.*
      from public.meeting_requests m
     where m.status = 'CANCELLED'
       and m.activity_status is null
       and m.series_id is null
       and lower(btrim(m.cancel_reason)) in ('delivered', 'done', 'collected already')
       and (select e.from_status from public.meeting_request_events e
             where e.request_id = m.id and e.to_status = 'CANCELLED'
             order by e.created_at desc limit 1) = 'APPROVED'
       and exists (select 1 from public.meeting_request_days d where d.request_id = m.id)
     order by m.starts_at, m.id
  loop
    -- Checked one at a time, so two put back at the same Venue and hour cannot both pass.
    if r.venue_id is not null and exists (
         select 1
           from public.meeting_request_days d
           join public.meeting_requests o on o.venue_id = r.venue_id and o.id <> r.id
                and o.status in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED')
           join public.meeting_request_days od on od.request_id = o.id
          where d.request_id = r.id
            and tstzrange(d.starts_at, d.ends_at, '[)') && tstzrange(od.starts_at, od.ends_at, '[)')) then
      continue;
    end if;
    v_word := case lower(btrim(r.cancel_reason)) when 'delivered' then 'Delivered' when 'done' then 'Done'
                                                 else 'Collected already' end;
    insert into public.activity_status_words as w (word, uses, created_by, created_at, last_used_at)
    values (v_word, 1, r.cancelled_by, now(), now())
    on conflict ((lower(word))) do update set uses = w.uses + 1;

    update public.meeting_requests set
      status = 'APPROVED',
      cancel_reason = null,
      cancelled_by = null,
      cancelled_at = null,
      activity_status = v_word,
      activity_status_by = r.cancelled_by,
      activity_status_at = now()
    where id = r.id;

    perform public.log_meeting_request_event(
      r.id, null, 'STATUS_SET', 'CANCELLED', 'APPROVED',
      jsonb_build_object('status', jsonb_build_object('from', 'CANCELLED', 'to', 'APPROVED'),
                         'activity_status', jsonb_build_object('from', null, 'to', v_word),
                         'cancel_reason', jsonb_build_object('from', r.cancel_reason, 'to', null)),
      'Put back to Approved: it was cancelled only to say it was done. Its Status says so now.');
    insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
    values (null, 'SYSTEM', 'MEETING_REQUEST', r.id::text,
            'The Activity for ' || to_char(r.starts_at at time zone 'Asia/Manila', 'FMMon FMDD, YYYY FMHH12:MI AM')
              || ' is back to Approved, with the Status “' || v_word || '”: it was cancelled only to say it was done.',
            jsonb_build_object('action', 'STATUS_SET', 'event', 'MEETING_REQUEST_STATUS_SET',
                               'from', 'CANCELLED', 'to', 'APPROVED', 'activity_status', v_word));

    select a.id into v_approval from public.approvals a
     where a.type_key = 'activity' and a.record_id = r.id
     order by a.round desc limit 1;
    if v_approval is not null then
      update public.approvals set state = 'approved', closed_at = coalesce(r.hr_decided_at, r.created_at)
       where id = v_approval;
      if not exists (select 1 from public.approval_answers n
                      where n.approval_id = v_approval and n.step_key = 'hr' and n.cleared_at is null) then
        insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
        values (v_approval, 'hr', r.hr_decided_by, 'approved', r.hr_note,
                case when r.hr_decided_by is null then jsonb_build_object('by_rule', true) else '{}'::jsonb end
                  || jsonb_build_object('via', 'status fix'),
                coalesce(r.hr_decided_at, r.created_at));
      end if;
    end if;
    v_approval := null;
  end loop;
  perform set_config('approval.engine', 'off', true);
end;
$$;
