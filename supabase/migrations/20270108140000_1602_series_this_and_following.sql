-- ============================================================================
-- #1602 (spec #1584): change or cancel ONE date of a repeating series, or "this and the following".
--   This meeting only   edit_meeting_request / cancel_meeting_request now work on a date of a series (the app used to
--                       block them while the series waited for HR). The date stays in its series and is marked
--                       (meeting_requests.series_changed) so the later "this and the following" can warn before it
--                       overwrites it.
--   The anchor          One date stands for the series with HR (series_anchor, and in the engine its ONE Approval).
--                       The rule held here: while any date waits for HR, the anchor is a date that waits (else a
--                       returned one). _activity_series_repoint keeps it so after every edit or cancel: when the
--                       anchor leaves the waiting state while another date waits (cancelled, edited so it needs no
--                       HR, or an approved date edited back to HR), the earliest waiting date becomes the anchor and
--                       gets its Approval (_activity_sync_approval), on the current path and with the engine Live.
--   This and following  change_activity_series_from ends the old series before the chosen date (earlier dates are
--                       never touched), cancels the chosen date and every later live date of it (each keeps its
--                       history, with an event and a reason; the Venues are freed), and files the new dates as a new
--                       series (or as one single Activity when only one date is left). One transaction: a clash on any
--                       new date names that date and undoes all of it. cancel_activity_series_from cancels the same
--                       set. Both never touch a date that has started: those offer "this meeting only".
--                       Dates are compared as Manila dates (ADR 0039).
--   Send again          resend_activity_series fixes every returned date still ahead (each keeps its own day, takes the
--                       form's times, and the form's Venue only when the Venue was changed) and sends the series again,
--                       in one call: any refusal names the date and undoes it all.
-- Re-created from their latest bodies with only the series parts added:
--   edit_meeting_request   (latest: 20261228110000)    cancel_meeting_request (latest: 20261224120300)
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

alter table public.meeting_requests add column if not exists series_changed boolean not null default false;
comment on column public.meeting_requests.series_changed is
  '#1602: this date of a series was changed or cancelled on its own ("this meeting only").';

-- The engine's Approval for a date that has just become the anchor of its series. It does what the engine's observer
-- does on a status change (open the Approval, or a new round when the last one is closed, or reconcile it); moving the
-- anchor changes no status, so the observer does not run by itself.
create or replace function public._activity_sync_approval(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the series functions).
declare
  v_mode text := public._approval_mode('activity');
  v_a public.approvals;
  v_desc jsonb;
  v_steps jsonb;
  v_id uuid;
begin
  if v_mode = 'off' then
    return;
  end if;
  begin
    select * into v_a from public.approvals a
     where a.type_key = 'activity' and a.record_id = p_record
     order by a.round desc limit 1 for update;
    if v_a.id is null then
      -- Live tells HR (the one new item); Silent opens it with no bell. Only the series' ONE anchor comes here, and
      -- an anchor that already waits is never moved again, so several dates going back never ring twice.
      perform public._approval_ensure('activity', p_record, v_mode = 'live');
      return;
    end if;
    v_desc := public._approval_activity_describe(p_record);
    if v_desc is null then
      return;
    end if;
    if v_desc->>'state' = 'waiting' and v_a.state <> 'waiting' then
      select coalesce(jsonb_agg(jsonb_build_object(
               'key', s.key, 'position', s.rn, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
               'answers', to_jsonb(s.answers), 'people_needed', s.people_needed,
               'decline_advances', s.decline_advances) order by s.rn), '[]'::jsonb)
        into v_steps
        from (select t.*, row_number() over (order by t.position) as rn
                from public.approval_steps t where t.type_key = 'activity' and t.enabled) s;
      insert into public.approvals (type_key, record_id, round, state, steps, current_step, opened_by, opened_at)
      select 'activity', m.id, v_a.round + 1, 'waiting', v_steps, 1, m.applicant_id, now()
        from public.meeting_requests m where m.id = p_record
      returning id into v_id;
      if v_mode = 'live' then
        perform public._approval_notify_needed(v_id);
      end if;
    else
      perform public._approval_reconcile(v_a.id, 'activity', p_record);
    end if;
  exception when others then
    perform public._approval_log_error('activity', p_record, 'repoint', sqlerrm, sqlstate);
  end;
end;
$$;
revoke all on function public._activity_sync_approval(uuid) from public, anon, authenticated;

-- Keeps the anchor on a date that waits: while any date of the series waits for HR the anchor waits too; else, while
-- any date is returned, the anchor is returned (so Send again finds it). A tie keeps the current anchor. Dates are
-- ranked waiting, returned, then the rest; the earliest date of the best rank wins.
create or replace function public._activity_series_repoint(p_series uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the series functions).
declare
  v_old uuid;
  v_old_rank integer;
  v_new uuid;
  v_new_rank integer;
begin
  if p_series is null then
    return;
  end if;
  -- A returned date that has started can no longer be sent again (rank 4): the anchor moves off it to a date that can.
  select m.id, case when m.status in ('PENDING_HR', 'PENDING_HEAD') then 1
                    when m.status = 'RETURNED' and m.starts_at > now() then 2
                    when m.status = 'RETURNED' then 4 else 3 end
    into v_old, v_old_rank
    from public.meeting_requests m where m.series_id = p_series and m.series_anchor for update;
  select q.id, q.rnk into v_new, v_new_rank
    from (select m.id, m.starts_at,
                 case when m.status in ('PENDING_HR', 'PENDING_HEAD') then 1
                      when m.status = 'RETURNED' and m.starts_at > now() then 2
                      when m.status = 'RETURNED' then 4 else 3 end as rnk
            from public.meeting_requests m where m.series_id = p_series) q
   order by q.rnk, q.starts_at
   limit 1;
  if v_new is null or v_new = v_old then
    return;
  end if;
  -- Only a date that waits or can be sent again takes the anchor over; a plain approved or cancelled one never does.
  if v_old is not null and (v_new_rank >= v_old_rank or v_new_rank > 2) then
    return;
  end if;
  if v_old is not null then
    update public.meeting_requests set series_anchor = false where id = v_old;
  end if;
  update public.meeting_requests set series_anchor = true where id = v_new;
  perform public._activity_sync_approval(v_new);
end;
$$;
revoke all on function public._activity_series_repoint(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- edit_meeting_request: the 20261228110000 body, plus the series (one day per date, marked as changed, anchor kept).
-- ---------------------------------------------------------------------------
create or replace function public.edit_meeting_request(
  p_request_id uuid,
  p_venue_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_facilitator_id uuid,
  p_purpose text,
  p_guests text[] default '{}',
  p_participant_ids uuid[] default '{}',
  p_head_id uuid default null,
  p_meeting_type text default null,
  p_meeting_link text default null,
  p_guest_emails text[] default '{}',
  p_activity_type text default null,
  p_days jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.meeting_requests%rowtype;
  v_atype text;
  v_to text;
  v_head uuid;
  v_guests text[];
  v_emails text[];
  v_link text := nullif(btrim(coalesce(p_meeting_link, '')), '');
  v_type text := nullif(upper(btrim(coalesce(p_meeting_type, ''))), '');
  v_old_people uuid[];
  v_new_people uuid[];
  v_changed jsonb := '{}'::jsonb;
  v_restart boolean;
  v_purpose text := btrim(coalesce(p_purpose, ''));
  v_days jsonb;
  v_old_days jsonb;
  v_new_start timestamptz;
  v_new_end timestamptz;
  v_after boolean;
begin
  if v_actor is null then
    raise exception 'Sign in to edit an Activity.' using errcode = '42501';
  end if;

  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;

  if v_req.applicant_id <> v_actor then
    raise exception 'Only the person who filed this Activity can edit it.' using errcode = '42501';
  end if;

  if v_req.status not in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED') then
    raise exception 'A % Activity cannot be edited.', lower(v_req.status) using errcode = '22023';
  end if;

  -- #1194: once its first day has started the Activity is history. Its filer may still change all of it: the
  -- status stays, nobody is sent back to HR, and the change shows in the Activity's history.
  v_after := exists (select 1 from public.meeting_request_days where request_id = p_request_id and starts_at <= now());

  v_atype := upper(coalesce(p_activity_type, v_req.activity_type));
  -- #1250: a Group Task Activity keeps its type and its Group Task, and its title is the Group Task's.
  if (v_atype = 'GROUP_TASK') <> (v_req.activity_type = 'GROUP_TASK') then
    raise exception 'The type of a Group Task Activity cannot be changed.' using errcode = '22023';
  end if;
  if v_req.activity_type = 'GROUP_TASK' and btrim(coalesce(p_purpose, '')) <> v_req.purpose then
    raise exception 'The title of a Group Task Activity is the Group Task''s title and cannot be changed here.' using errcode = '22023';
  end if;
  if v_atype = 'MEETING' and v_type is null then
    v_type := 'ONSITE';
  end if;
  perform public.activity_fields_check(v_atype, v_type, p_venue_id, v_link);
  -- #1087: a meeting link is a web link.
  if v_link is not null and v_link !~* '^https?://\S+$' then
    raise exception 'The meeting link must start with http:// or https://' using errcode = '22023';
  end if;
  v_days := public.activity_days_normalize(p_days, v_atype, p_starts_at, p_ends_at);
  -- #1602: a date of a repeating series is one day, whatever the type allows.
  if v_req.series_id is not null and jsonb_array_length(v_days) > 1 then
    raise exception 'A date of a repeating series is one day.' using errcode = '22023';
  end if;

  -- #1087: a day that is not already saved is at most one year ahead (Manila dates, the same as the form).
  if exists (
    select 1 from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz)
    where (x.starts_at at time zone 'Asia/Manila')::date > (now() at time zone 'Asia/Manila')::date + interval '1 year'
      and not exists (
        select 1 from public.meeting_request_days d
        where d.request_id = p_request_id and d.starts_at = x.starts_at and d.ends_at = x.ends_at
      )
  ) then
    raise exception 'An Activity cannot be more than one year ahead.' using errcode = '22023';
  end if;
  -- Before its first day starts, a day that is not already saved must still be in the future.
  if not v_after and exists (
    select 1 from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz)
    where x.starts_at < now()
      and not exists (
        select 1 from public.meeting_request_days d
        where d.request_id = p_request_id and d.starts_at = x.starts_at and d.ends_at = x.ends_at
      )
  ) then
    raise exception 'An Activity cannot start in the past.' using errcode = '22023';
  end if;

  if p_venue_id is not null and not exists (
    select 1 from public.calendar_venues
    where id = p_venue_id and (active or id = v_req.venue_id)
  ) then
    raise exception 'Choose a Venue that is open for booking.' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.employees
    where id = p_facilitator_id and coalesce(is_deleted, false) = false
  ) then
    raise exception 'Choose a Lead.' using errcode = '22023';
  end if;

  if v_purpose = '' then
    raise exception 'Write the purpose of the Activity.' using errcode = '22023';
  end if;
  if char_length(v_purpose) > 500 then
    raise exception 'The purpose can be at most 500 characters.' using errcode = '22023';
  end if;

  -- An edit may keep the Activity's own type, even one its filer could not file today (an Admin Task a
  -- non-head filed before #1063). It may not switch to a type the filer cannot file.
  if v_atype <> v_req.activity_type and not public.activity_can_file(v_actor, v_atype) then
    raise exception 'Only a department head can file the % type.', public.activity_type_phrase(v_atype) using errcode = '42501';
  end if;

  v_head := null;

  -- The same rule as filing, run again on every edit: an approver's own Activity stays approved.
  v_to := case
    when v_after then v_req.status
    when not public.activity_needs_hr(v_atype, p_venue_id, v_req.applicant_id) then 'APPROVED'
    when v_req.status = 'RETURNED' then 'RETURNED'
    else 'PENDING_HR'
  end;
  v_restart := v_to <> v_req.status and v_to in ('PENDING_HEAD', 'PENDING_HR');

  select coalesce(array_agg(btrim(g.name) order by g.i), '{}'),
         coalesce(array_agg(coalesce(btrim(p_guest_emails[g.i]), '') order by g.i), '{}')
    into v_guests, v_emails
    from unnest(coalesce(p_guests, '{}')) with ordinality as g(name, i)
    where btrim(g.name) <> '';
  perform public.guest_emails_check(v_emails);
  perform public.activity_settings_check(v_atype, v_type, v_guests, v_req.activity_type, v_req.meeting_type, v_req.guests);

  select coalesce(array_agg(employee_id order by employee_id), '{}') into v_old_people
    from public.meeting_request_participants where request_id = p_request_id;
  select coalesce(array_agg(e.id order by e.id), '{}') into v_new_people
    from public.employees e where e.id = any(coalesce(p_participant_ids, '{}'));

  select coalesce(jsonb_agg(jsonb_build_object('starts_at', d.starts_at, 'ends_at', d.ends_at) order by d.starts_at), '[]'::jsonb)
    into v_old_days from public.meeting_request_days d where d.request_id = p_request_id;
  select min(x.starts_at), max(x.ends_at) into v_new_start, v_new_end
    from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz);

  if v_req.activity_type <> v_atype then
    v_changed := v_changed || jsonb_build_object('activity_type', jsonb_build_object('from', v_req.activity_type, 'to', v_atype));
  end if;
  if v_req.meeting_type is distinct from v_type then
    v_changed := v_changed || jsonb_build_object('meeting_type', jsonb_build_object('from', v_req.meeting_type, 'to', v_type));
  end if;
  if v_req.venue_id is distinct from p_venue_id then
    v_changed := v_changed || jsonb_build_object('venue_id', jsonb_build_object('from', v_req.venue_id, 'to', p_venue_id));
  end if;
  if v_req.meeting_link is distinct from v_link then
    v_changed := v_changed || jsonb_build_object('meeting_link', jsonb_build_object('from', v_req.meeting_link, 'to', v_link));
  end if;
  if v_req.starts_at <> v_new_start then
    v_changed := v_changed || jsonb_build_object('starts_at', jsonb_build_object('from', v_req.starts_at, 'to', v_new_start));
  end if;
  if v_req.ends_at <> v_new_end then
    v_changed := v_changed || jsonb_build_object('ends_at', jsonb_build_object('from', v_req.ends_at, 'to', v_new_end));
  end if;
  if jsonb_array_length(v_old_days) <> jsonb_array_length(v_days) or exists (
    select 1 from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz)
    where not exists (
      select 1 from public.meeting_request_days d
      where d.request_id = p_request_id and d.starts_at = x.starts_at and d.ends_at = x.ends_at
    )
  ) then
    v_changed := v_changed || jsonb_build_object('days', jsonb_build_object('from', v_old_days, 'to', v_days));
  end if;
  if v_req.facilitator_id <> p_facilitator_id then
    v_changed := v_changed || jsonb_build_object('facilitator_id', jsonb_build_object('from', v_req.facilitator_id, 'to', p_facilitator_id));
  end if;
  if v_req.purpose <> v_purpose then
    v_changed := v_changed || jsonb_build_object('purpose', jsonb_build_object('from', v_req.purpose, 'to', v_purpose));
  end if;
  if v_req.guests is distinct from v_guests or v_req.guest_emails is distinct from v_emails then
    v_changed := v_changed || jsonb_build_object('guests', jsonb_build_object('from', to_jsonb(v_req.guests), 'to', to_jsonb(v_guests)));
  end if;
  if v_old_people is distinct from v_new_people then
    v_changed := v_changed || jsonb_build_object('participant_ids', jsonb_build_object('from', to_jsonb(v_old_people), 'to', to_jsonb(v_new_people)));
  end if;

  -- #1084: an edit that changes no field is not an edit. The status stays (an approved Activity stays approved),
  -- no event row is written, and the caller is told so (the service then sends no notice and no audit line).
  -- Everything above ran first, so a bad value is still refused.
  if v_changed = '{}'::jsonb then
    return jsonb_build_object(
      'id', p_request_id,
      'action', 'NO_CHANGE',
      'no_change', true,
      'from_status', v_req.status,
      'to_status', v_req.status,
      'changed_fields', '{}'::jsonb,
      'head_id', v_req.head_id,
      'applicant_id', v_req.applicant_id,
      'facilitator_id', v_req.facilitator_id,
      'old_facilitator_id', v_req.facilitator_id,
      'participant_ids', to_jsonb(v_old_people),
      'old_participant_ids', to_jsonb(v_old_people)
    );
  end if;
  -- head_id is not part of the no-change test: an edit never keeps a head (v_head is always null here), so an
  -- Activity saved with a head_id would otherwise never match. It is still written to the log of a real edit.
  if v_req.head_id is distinct from v_head then
    v_changed := v_changed || jsonb_build_object('head_id', jsonb_build_object('from', v_req.head_id, 'to', v_head));
  end if;

  -- Days: drop the ones not started that are no longer listed, add the ones not saved yet.
  delete from public.meeting_request_days d
  where d.request_id = p_request_id
    and not exists (
      select 1 from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz)
      where x.starts_at = d.starts_at and x.ends_at = d.ends_at
    );
  -- A day in the past may be saved by this function only (the day guard refuses it otherwise).
  perform set_config('app.activity_edit_after_day', case when v_after then 'on' else 'off' end, true);
  insert into public.meeting_request_days (request_id, starts_at, ends_at)
  select p_request_id, x.starts_at, x.ends_at
  from jsonb_to_recordset(v_days) as x(starts_at timestamptz, ends_at timestamptz)
  where not exists (
    select 1 from public.meeting_request_days d
    where d.request_id = p_request_id and d.starts_at = x.starts_at and d.ends_at = x.ends_at
  );

  update public.meeting_requests set
    activity_type = v_atype,
    meeting_type = v_type,
    venue_id = p_venue_id,
    meeting_link = v_link,
    starts_at = v_new_start,
    ends_at = v_new_end,
    facilitator_id = p_facilitator_id,
    purpose = v_purpose,
    guests = v_guests,
    guest_emails = v_emails,
    head_id = v_head,
    series_changed = case
      when v_req.series_id is not null and coalesce(current_setting('activity.series_bulk', true), '') <> 'on' then true
      else series_changed end,
    status = v_to,
    head_decided_at = case when v_restart then null else head_decided_at end,
    head_note = case when v_restart then null else head_note end,
    hr_override = case when v_restart then false else hr_override end,
    hr_decided_by = case when v_restart then null else hr_decided_by end,
    hr_decided_at = case when v_restart then null else hr_decided_at end,
    hr_note = case when v_restart then null else hr_note end
  where id = p_request_id;

  delete from public.meeting_request_participants where request_id = p_request_id;
  insert into public.meeting_request_participants (request_id, employee_id)
  select p_request_id, unnest(v_new_people);

  perform public.log_meeting_request_event(p_request_id, v_actor, 'EDITED', v_req.status, v_to, v_changed, null);

  -- #1602: a date sent back to HR while the anchor is not waiting becomes the anchor, so it is never stranded.
  -- (A bulk change repoints once, when it is done.)
  if v_req.series_id is not null and coalesce(current_setting('activity.series_bulk', true), '') <> 'on' then
    perform public._activity_series_repoint(v_req.series_id);
  end if;

  return jsonb_build_object(
    'id', p_request_id,
    'action', 'EDITED',
    'after_day', v_after,
    'from_status', v_req.status,
    'to_status', v_to,
    'changed_fields', v_changed,
    'head_id', v_head,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', p_facilitator_id,
    'old_facilitator_id', v_req.facilitator_id,
    'participant_ids', to_jsonb(v_new_people),
    'old_participant_ids', to_jsonb(v_old_people)
  );
end;
$function$;

-- cancel_meeting_request: the 20261224120300 body, plus the series (marked as changed, anchor kept).
create or replace function public.cancel_meeting_request(
  p_request_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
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

  select coalesce(e.is_hr, false) or coalesce(e.is_super_admin, false)
    into v_is_hr from public.employees e where e.id = v_actor;
  v_is_hr := coalesce(v_is_hr, false);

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

revoke all on function public.edit_meeting_request(uuid, uuid, timestamptz, timestamptz, uuid, text, text[], uuid[], uuid, text, text, text[], text, jsonb) from public, anon;
grant execute on function public.edit_meeting_request(uuid, uuid, timestamptz, timestamptz, uuid, text, text[], uuid[], uuid, text, text, text[], text, jsonb) to authenticated;
revoke all on function public.cancel_meeting_request(uuid, text) from public, anon;
grant execute on function public.cancel_meeting_request(uuid, text) to authenticated;

-- The Lead and Participants of the approved dates among these (each person once), as a json array of ids.
create or replace function public._activity_series_people(p_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $function$
  select coalesce(jsonb_agg(t.p), '[]'::jsonb)
    from (select m.facilitator_id as p from public.meeting_requests m where m.id = any(p_ids) and m.status = 'APPROVED'
          union
          select mp.employee_id from public.meeting_request_participants mp
            join public.meeting_requests m on m.id = mp.request_id
           where m.id = any(p_ids) and m.status = 'APPROVED') t
   where t.p is not null;
$function$;
revoke all on function public._activity_series_people(uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- cancel_activity_series_from: cancel this date and every later live date of its series, in one call.
-- The filer, or HR with a reason (the same rule as cancelling one date, applied by cancel_meeting_request to each).
-- A date that has started is never cancelled here. The series now ends the day before the chosen date.
-- Returns the chosen date's own result, plus series_dates (how many were cancelled).
-- ---------------------------------------------------------------------------
create or replace function public.cancel_activity_series_from(p_request_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.meeting_requests%rowtype;
  v_day date;
  v_ids uuid[];
  v_id uuid;
  v_first jsonb;
  v_res jsonb;
  v_approved integer;
  v_people jsonb;
begin
  if v_actor is null then
    raise exception 'Sign in to cancel an Activity.' using errcode = '42501';
  end if;
  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;
  if v_req.series_id is null then
    raise exception 'This Activity is not part of a repeating series.' using errcode = '22023';
  end if;
  if v_req.starts_at <= now() then
    raise exception 'This date has already started, so only this meeting can be cancelled.' using errcode = '22023';
  end if;
  v_day := (v_req.starts_at at time zone 'Asia/Manila')::date;

  select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_ids
    from (select m.id, m.starts_at from public.meeting_requests m
           where m.series_id = v_req.series_id
             and m.status in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED')
             and (m.starts_at at time zone 'Asia/Manila')::date >= v_day
             and m.starts_at > now()
           order by m.starts_at for update) q;

  -- Who held an approved date among these: they are told once, even when the chosen date itself was not approved.
  select count(*) into v_approved from public.meeting_requests m where m.id = any(v_ids) and m.status = 'APPROVED';
  v_people := public._activity_series_people(v_ids);

  perform set_config('activity.series_bulk', 'on', true);
  foreach v_id in array v_ids loop
    v_res := public.cancel_meeting_request(v_id, p_reason);
    if v_id = p_request_id then
      v_first := v_res;
    end if;
  end loop;
  perform set_config('activity.series_bulk', '', true);
  if v_first is null then
    raise exception 'A % Activity is final and cannot be cancelled.', lower(v_req.status) using errcode = '22023';
  end if;

  -- The series now ends before the chosen date. A count no longer fits, so it ends on a date.
  update public.activity_series
     set ends_on = greatest(starts_on, v_day - 1), ends_after = null
   where id = v_req.series_id;
  perform public._activity_series_repoint(v_req.series_id);

  return v_first || jsonb_build_object(
    'series_id', v_req.series_id, 'series_dates', coalesce(array_length(v_ids, 1), 0),
    'approved_dates', v_approved, 'approved_people', v_people);
end;
$function$;
revoke all on function public.cancel_activity_series_from(uuid, text) from public, anon;
grant execute on function public.cancel_activity_series_from(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- change_activity_series_from: "this and the following". Only the filer. The chosen date must not have started.
--   p_dates   [{ starts_at, ends_at, venue_id? }] the new dates, from the chosen day on (the form worked them out from
--             the rule). Two or more become a new series with the rule; one becomes a single Activity.
-- Returns { id (the new anchor), action 'EDITED', from_status, to_status, changed_fields, old_* , series_id,
--           series_dates, ids, replaced } for the app's one notice per person.
-- ---------------------------------------------------------------------------
create or replace function public.change_activity_series_from(
  p_request_id uuid,
  p_dates jsonb,
  p_unit text,
  p_every integer,
  p_weekdays integer[],
  p_ends_on date,
  p_ends_after integer,
  p_facilitator_id uuid,
  p_purpose text,
  p_venue_id uuid default null,
  p_guests text[] default '{}',
  p_participant_ids uuid[] default '{}',
  p_meeting_type text default null,
  p_meeting_link text default null,
  p_guest_emails text[] default '{}',
  p_activity_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.meeting_requests%rowtype;
  v_old_series public.activity_series%rowtype;
  v_day date;
  v_atype text;
  v_type text;
  v_link text := nullif(btrim(coalesce(p_meeting_link, '')), '');
  v_purpose text := btrim(coalesce(p_purpose, ''));
  v_n integer;
  v_min_day date;
  v_first record;
  v_follow uuid[];
  v_id uuid;
  v_old_people uuid[];
  v_new_people uuid[];
  v_res jsonb;
  v_new_series uuid;
  v_anchor uuid;
  v_ids jsonb;
  v_to text;
  v_venue uuid;
  v_changed jsonb := '{}'::jsonb;
  v_approved integer;
  v_people jsonb;
begin
  if v_actor is null then
    raise exception 'Sign in to change an Activity.' using errcode = '42501';
  end if;
  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;
  if v_req.series_id is null then
    raise exception 'This Activity is not part of a repeating series.' using errcode = '22023';
  end if;
  if v_req.applicant_id <> v_actor then
    raise exception 'Only the person who filed this Activity can change it.' using errcode = '42501';
  end if;
  if v_req.status not in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED') then
    raise exception 'A % Activity cannot be changed.', lower(v_req.status) using errcode = '22023';
  end if;
  if v_req.starts_at <= now() then
    raise exception 'This date has already started, so only this meeting can be changed.' using errcode = '22023';
  end if;
  v_day := (v_req.starts_at at time zone 'Asia/Manila')::date;
  v_atype := upper(coalesce(p_activity_type, v_req.activity_type));
  if v_atype = 'GROUP_TASK' then
    raise exception 'A Group Task Activity cannot repeat.' using errcode = '22023';
  end if;
  v_type := nullif(upper(btrim(coalesce(p_meeting_type, ''))), '');
  if v_atype = 'MEETING' and v_type is null then
    v_type := 'ONSITE';
  end if;
  if v_atype <> 'MEETING' then
    v_type := null;
  end if;

  if jsonb_typeof(p_dates) <> 'array' then
    raise exception 'Send the dates the series will have.' using errcode = '22023';
  end if;
  select count(*), min((x.starts_at at time zone 'Asia/Manila')::date)
    into v_n, v_min_day
    from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid);
  if v_n < 1 then
    raise exception 'Keep at least one date.' using errcode = '22023';
  end if;
  if v_min_day is null then
    raise exception 'Every date needs a start and an end.' using errcode = '22023';
  end if;
  if v_min_day < v_day then
    raise exception 'The new dates start from the day you changed. Earlier dates are never touched.' using errcode = '22023';
  end if;
  select x.starts_at, x.ends_at, x.venue_id into v_first
    from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
   order by x.starts_at limit 1;
  v_venue := case when v_atype = 'MEETING' then coalesce(v_first.venue_id, p_venue_id) end;

  select * into v_old_series from public.activity_series where id = v_req.series_id for update;

  -- The dates being replaced: this one and every later live date that has not started.
  select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_follow
    from (select m.id, m.starts_at from public.meeting_requests m
           where m.series_id = v_req.series_id
             and m.status in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED')
             and (m.starts_at at time zone 'Asia/Manila')::date >= v_day
             and m.starts_at > now()
           order by m.starts_at for update) q;

  select coalesce(array_agg(employee_id order by employee_id), '{}') into v_old_people
    from public.meeting_request_participants where request_id = p_request_id;
  select coalesce(array_agg(e.id order by e.id), '{}') into v_new_people
    from public.employees e where e.id = any(coalesce(p_participant_ids, '{}'));

  -- Who held an approved date among those replaced: they are told once, even when the chosen date was not approved.
  select count(*) into v_approved from public.meeting_requests m where m.id = any(v_follow) and m.status = 'APPROVED';
  v_people := public._activity_series_people(v_follow);

  -- Each replaced date is cancelled the way one date is (its history stays, its Venue is freed). They are not
  -- "changed on their own": they were replaced.
  perform set_config('activity.series_bulk', 'on', true);
  foreach v_id in array v_follow loop
    perform public.cancel_meeting_request(
      v_id, 'Replaced when the series was changed from ' || to_char(v_req.starts_at at time zone 'Asia/Manila', 'FMMon FMDD, YYYY'));
  end loop;
  perform set_config('activity.series_bulk', '', true);

  -- The old series ends before the chosen date (a count no longer fits, so it ends on a date).
  update public.activity_series
     set ends_on = greatest(starts_on, v_day - 1), ends_after = null
   where id = v_req.series_id;
  perform public._activity_series_repoint(v_req.series_id);

  -- The new dates, filed by the same rules as any filing. A clash names the date and undoes everything above.
  if v_n >= 2 then
    v_res := public.file_activity_series(
      p_dates, p_unit, p_every, p_weekdays, p_ends_on, p_ends_after, p_facilitator_id, p_purpose,
      p_venue_id, p_guests, p_participant_ids, v_type, p_meeting_link, p_guest_emails, v_atype);
    v_new_series := (v_res->>'series_id')::uuid;
    v_anchor := (v_res->>'anchor_id')::uuid;
    v_ids := v_res->'ids';
  else
    begin
      v_anchor := public.file_meeting_request(
        p_venue_id := v_venue,
        p_starts_at := v_first.starts_at,
        p_ends_at := v_first.ends_at,
        p_facilitator_id := p_facilitator_id,
        p_purpose := p_purpose,
        p_guests := p_guests,
        p_participant_ids := p_participant_ids,
        p_meeting_type := v_type,
        p_meeting_link := p_meeting_link,
        p_guest_emails := p_guest_emails,
        p_activity_type := v_atype);
    exception when others then
      raise exception '%: %', to_char(v_first.starts_at at time zone 'Asia/Manila', 'FMDay, FMMon FMDD, YYYY'), sqlerrm
        using errcode = sqlstate;
    end;
    v_ids := jsonb_build_array(v_anchor);
  end if;
  select m.status into v_to from public.meeting_requests m where m.id = v_anchor;

  if v_req.activity_type <> v_atype then
    v_changed := v_changed || jsonb_build_object('activity_type', jsonb_build_object('from', v_req.activity_type, 'to', v_atype));
  end if;
  if v_req.meeting_type is distinct from v_type then
    v_changed := v_changed || jsonb_build_object('meeting_type', jsonb_build_object('from', v_req.meeting_type, 'to', v_type));
  end if;
  if v_req.venue_id is distinct from v_venue then
    v_changed := v_changed || jsonb_build_object('venue_id', jsonb_build_object('from', v_req.venue_id, 'to', v_venue));
  end if;
  if v_req.meeting_link is distinct from v_link then
    v_changed := v_changed || jsonb_build_object('meeting_link', jsonb_build_object('from', v_req.meeting_link, 'to', v_link));
  end if;
  if (v_req.starts_at at time zone 'Asia/Manila')::time <> (v_first.starts_at at time zone 'Asia/Manila')::time then
    v_changed := v_changed || jsonb_build_object('starts_at', jsonb_build_object('from', v_req.starts_at, 'to', v_first.starts_at));
  end if;
  if (v_req.ends_at at time zone 'Asia/Manila')::time <> (v_first.ends_at at time zone 'Asia/Manila')::time then
    v_changed := v_changed || jsonb_build_object('ends_at', jsonb_build_object('from', v_req.ends_at, 'to', v_first.ends_at));
  end if;
  if v_req.facilitator_id <> p_facilitator_id then
    v_changed := v_changed || jsonb_build_object('facilitator_id', jsonb_build_object('from', v_req.facilitator_id, 'to', p_facilitator_id));
  end if;
  if v_req.purpose <> v_purpose then
    v_changed := v_changed || jsonb_build_object('purpose', jsonb_build_object('from', v_req.purpose, 'to', v_purpose));
  end if;
  if v_old_people is distinct from v_new_people then
    v_changed := v_changed || jsonb_build_object('participant_ids', jsonb_build_object('from', to_jsonb(v_old_people), 'to', to_jsonb(v_new_people)));
  end if;
  if v_n < 2 or (v_old_series.unit, v_old_series.every_n, v_old_series.weekdays)
       is distinct from (lower(coalesce(p_unit, '')), p_every, coalesce(p_weekdays, '{}')::smallint[]) then
    v_changed := v_changed || jsonb_build_object('repeat', true);
  end if;

  return jsonb_build_object(
    'id', v_anchor,
    'action', 'EDITED',
    'from_status', v_req.status,
    'to_status', v_to,
    'changed_fields', v_changed,
    'head_id', null,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', p_facilitator_id,
    'old_facilitator_id', v_req.facilitator_id,
    'participant_ids', to_jsonb(v_new_people),
    'old_participant_ids', to_jsonb(v_old_people),
    'series_id', v_new_series,
    'series_dates', v_n,
    'ids', v_ids,
    'replaced', coalesce(array_length(v_follow, 1), 0),
    'approved_dates', v_approved,
    'approved_people', v_people
  );
end;
$function$;
revoke all on function public.change_activity_series_from(uuid, jsonb, text, integer, integer[], date, integer, uuid, text, uuid, text[], uuid[], text, text, text[], text) from public, anon;
grant execute on function public.change_activity_series_from(uuid, jsonb, text, integer, integer[], date, integer, uuid, text, uuid, text[], uuid[], text, text, text[], text) to authenticated;

-- ---------------------------------------------------------------------------
-- resend_activity_series: fix every returned date still ahead and send the series again, in ONE call.
--   p_request_id          the date the form was opened on; p_starts_at / p_ends_at are that date's new time.
--   The other returned dates keep their own day and take the form's times. They take the form's Venue only when the
--   form changed the Venue; otherwise each keeps the Venue it has. A refusal names the date and undoes everything.
-- Returns what resend_meeting_request returns (one result for the whole series), plus edited_dates. When the fix means
-- the series no longer needs HR, the dates are approved on the spot and the result is the edit's.
-- ---------------------------------------------------------------------------
create or replace function public.resend_activity_series(
  p_request_id uuid,
  p_venue_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_facilitator_id uuid,
  p_purpose text,
  p_guests text[] default '{}',
  p_participant_ids uuid[] default '{}',
  p_meeting_type text default null,
  p_meeting_link text default null,
  p_guest_emails text[] default '{}',
  p_activity_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.meeting_requests%rowtype;
  v_old_venue uuid;
  v_t0 time := (p_starts_at at time zone 'Asia/Manila')::time;
  v_t1 time := (p_ends_at at time zone 'Asia/Manila')::time;
  v_edit jsonb;
  v_res jsonb;
  v_n integer := 1;
  v_anchor_status text;
  v_left uuid[];
  v_id uuid;
  v_anchor uuid;
  d record;
begin
  if v_actor is null then
    raise exception 'Sign in to send an Activity again.' using errcode = '42501';
  end if;
  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;
  if v_req.applicant_id <> v_actor then
    raise exception 'Only the person who filed this Activity can send it again.' using errcode = '42501';
  end if;
  if v_req.series_id is null then
    raise exception 'This Activity is not part of a repeating series.' using errcode = '22023';
  end if;
  if v_req.status <> 'RETURNED' then
    raise exception 'Only a returned Activity can be sent again.' using errcode = '22023';
  end if;
  if v_req.starts_at <= now() then
    raise exception 'This Activity has already started, so it can no longer be sent again.' using errcode = '22023';
  end if;
  v_old_venue := v_req.venue_id;

  perform set_config('activity.series_bulk', 'on', true);
  v_edit := public.edit_meeting_request(
    p_request_id := p_request_id, p_venue_id := p_venue_id, p_starts_at := p_starts_at, p_ends_at := p_ends_at,
    p_facilitator_id := p_facilitator_id, p_purpose := p_purpose, p_guests := p_guests,
    p_participant_ids := p_participant_ids, p_meeting_type := p_meeting_type, p_meeting_link := p_meeting_link,
    p_guest_emails := p_guest_emails, p_activity_type := p_activity_type);

  for d in
    select m.id, m.starts_at, m.venue_id from public.meeting_requests m
     where m.series_id = v_req.series_id and m.id <> p_request_id and m.status = 'RETURNED' and m.starts_at > now()
     order by m.starts_at for update
  loop
    begin
      perform public.edit_meeting_request(
        p_request_id := d.id,
        p_venue_id := case when p_venue_id is not distinct from v_old_venue then d.venue_id else p_venue_id end,
        p_starts_at := (((d.starts_at at time zone 'Asia/Manila')::date + v_t0) at time zone 'Asia/Manila'),
        p_ends_at := (((d.starts_at at time zone 'Asia/Manila')::date + v_t1) at time zone 'Asia/Manila'),
        p_facilitator_id := p_facilitator_id, p_purpose := p_purpose, p_guests := p_guests,
        p_participant_ids := p_participant_ids, p_meeting_type := p_meeting_type, p_meeting_link := p_meeting_link,
        p_guest_emails := p_guest_emails, p_activity_type := p_activity_type);
    exception when others then
      raise exception '%: %', to_char(d.starts_at at time zone 'Asia/Manila', 'FMDay, FMMon FMDD, YYYY'), sqlerrm
        using errcode = sqlstate;
    end;
    v_n := v_n + 1;
  end loop;
  perform set_config('activity.series_bulk', '', true);
  perform public._activity_series_repoint(v_req.series_id);

  select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_left
    from (select m.id, m.starts_at from public.meeting_requests m
           where m.series_id = v_req.series_id and m.status = 'RETURNED' and m.starts_at > now()
           order by m.starts_at for update) q;
  -- The fix means no HR is needed: the dates were approved by the edit itself.
  if coalesce(array_length(v_left, 1), 0) = 0 then
    return v_edit || jsonb_build_object('edited_dates', v_n, 'series_dates', v_n);
  end if;

  select m.status into v_anchor_status from public.meeting_requests m where m.series_id = v_req.series_id and m.series_anchor;
  if v_anchor_status = 'RETURNED' then
    v_res := public.resend_meeting_request(p_request_id);
    return v_res || jsonb_build_object('edited_dates', v_n);
  end if;
  if v_anchor_status not in ('PENDING_HR', 'PENDING_HEAD') then
    raise exception 'This series could not be sent again. Reload and try again.' using errcode = '22023';
  end if;

  -- Another date already waits for HR (it is the anchor): the fixed dates join that ONE item and follow its answer.
  update public.meeting_requests set
    status = 'PENDING_HR',
    head_decided_at = null, head_note = null,
    hr_override = false, hr_decided_by = null, hr_decided_at = null, hr_note = null
  where id = any(v_left);
  foreach v_id in array v_left loop
    perform public.log_meeting_request_event(v_id, v_actor, 'RESENT', 'RETURNED', 'PENDING_HR', null, null);
  end loop;
  select m.id into v_anchor from public.meeting_requests m where m.series_id = v_req.series_id and m.series_anchor;
  return jsonb_build_object(
    'id', v_anchor,
    'action', 'RESENT',
    'from_status', 'RETURNED',
    'to_status', 'PENDING_HR',
    'head_id', v_req.head_id,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', v_req.facilitator_id,
    'series_dates', array_length(v_left, 1),
    'edited_dates', v_n,
    'participant_ids', coalesce((
      select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
    ), '[]'::jsonb)
  );
end;
$function$;
revoke all on function public.resend_activity_series(uuid, uuid, timestamptz, timestamptz, uuid, text, text[], uuid[], text, text, text[], text) from public, anon;
grant execute on function public.resend_activity_series(uuid, uuid, timestamptz, timestamptz, uuid, text, text[], uuid[], text, text, text[], text) to authenticated;
