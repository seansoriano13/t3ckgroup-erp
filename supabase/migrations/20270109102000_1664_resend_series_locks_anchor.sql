-- #1664: sending a returned series again locks the series' anchor before it changes anything.
--
-- resend_activity_series read the anchor's status without a lock and then joined the fixed dates to it. If HR answered
-- the anchor at that moment, the fixed dates could join an item that had just been decided and wait for an answer that
-- would never come. The function now locks the anchor first (the order HR's answer takes: anchor, then the other
-- dates), so the two run one after the other. Everything else is as in 20270108140000.
-- Safe to run twice: create or replace.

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
  -- #1664: lock the series' anchor first, the order HR's answer takes too. HR answering the anchor while this runs
  -- would otherwise let the fixed dates join an item that was just decided, and they would wait with nothing to follow.
  perform 1 from public.meeting_requests a
   where a.series_anchor
     and a.series_id = (select m.series_id from public.meeting_requests m where m.id = p_request_id)
     for update;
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

  select m.status into v_anchor_status from public.meeting_requests m where m.series_id = v_req.series_id and m.series_anchor for update;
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
