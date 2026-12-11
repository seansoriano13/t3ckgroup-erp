-- ============================================================================
-- #1592 (spec #1584): a series is approved ONCE, on both decision paths.
--   One item   Only the series' anchor date (meeting_requests.series_anchor) is an item for HR: the old page lists
--              it, the engine opens ONE Approval for it, and the engine's backfill and agreement check see only it.
--   One answer HR's Approve, Decline or Return on the anchor is written to every date of the series that is still
--              waiting for HR (_activity_series_follow), each with its own history line. The engine's Apply and the
--              old decide_meeting_request both do it, so the two paths leave the same rows.
--   One notice The Lead and Participants hear once for the series; the filer hears once (the engine's own answer
--              notice, or the app's). The text says how many dates.
--   Resend     A returned series is sent again as one: sending the anchor again sends every returned date still
--              ahead, and the engine opens one new round.
--   Redirect   Deciding or sending again with any date of a series acts on its anchor.
-- Re-created from their latest bodies, with only the series parts added:
--   _approval_activity_card, _approval_activity_records, _approval_activity_old_waiting,
--   _approval_activity_apply, _approval_observe_activity  (latest: 20270101171000)
--   decide_meeting_request                                  (latest: 20270101171000)
--   resend_meeting_request                                  (latest: 20261218180000)
-- The engine's shared dispatchers call these by name, so they are not touched.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

-- Moves the other dates of a series that are waiting for HR to the same answer as the anchor, with the same
-- fields and a history line each. Returns how many it moved. No row of another series is touched.
create or replace function public._activity_series_follow(
  p_anchor uuid, p_to text, p_action text, p_actor uuid, p_note text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the decision functions).
declare
  v_series uuid;
  v_ids uuid[];
  v_id uuid;
begin
  select m.series_id into v_series from public.meeting_requests m where m.id = p_anchor;
  if v_series is null then
    return 0;
  end if;
  select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_ids
    from (select m.id, m.starts_at from public.meeting_requests m
           where m.series_id = v_series and m.id <> p_anchor and m.status = 'PENDING_HR'
           order by m.starts_at for update) q;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    return 0;
  end if;
  update public.meeting_requests set
    status = p_to,
    hr_decided_by = p_actor,
    hr_decided_at = now(),
    hr_note = p_note,
    return_note = case when p_to = 'RETURNED' then p_note else return_note end,
    returned_by = case when p_to = 'RETURNED' then p_actor else returned_by end
  where id = any(v_ids);
  foreach v_id in array v_ids loop
    perform public.log_meeting_request_event(v_id, p_actor, p_action, 'PENDING_HR', p_to, null, p_note);
  end loop;
  return array_length(v_ids, 1);
end;
$$;
revoke all on function public._activity_series_follow(uuid, text, text, uuid, text) from public, anon, authenticated;

-- The card: a series says how many dates it holds, from the first to the last.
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
    'ref', case when sd.n > 1
                then to_char(sd.first_at at time zone 'Asia/Manila', 'FMDD Mon YYYY') || ' to '
                     || to_char(sd.last_at at time zone 'Asia/Manila', 'FMDD Mon YYYY')
                else to_char(m.starts_at at time zone 'Asia/Manila', 'FMDD Mon YYYY') end,
    'title', left(m.purpose, 120),
    'person_id', m.applicant_id,
    'person_name', e.name,
    'summary', left(coalesce(e.name, 'An employee') || ': ' || coalesce(t.name, 'Activity') || ', '
                    || to_char(m.starts_at at time zone 'Asia/Manila', 'FMDD Mon YYYY FMHH12:MI AM')
                    || case when sd.n > 1 then ' (repeats on ' || sd.n || ' dates)' else '' end
                    || ': ' || m.purpose, 280),
    'opened_at', m.created_at,
    'listable', m.status = 'PENDING_HR'
  )
  from public.meeting_requests m
  left join public.employees e on e.id = m.applicant_id
  left join public.activity_type_settings t on t.activity_type = m.activity_type
  left join lateral (
    select count(*) as n, min(o.starts_at) as first_at, max(o.starts_at) as last_at
      from public.meeting_requests o
     where m.series_id is not null and o.series_id = m.series_id and o.status = m.status
  ) sd on true
  where m.id = p_record;
$$;
revoke all on function public._approval_activity_card(uuid) from public, anon, authenticated;

-- Only the anchor of a series is an Approval.
create or replace function public._approval_activity_records()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
  select m.id from public.meeting_requests m
   where m.status in ('PENDING_HR', 'APPROVED', 'DECLINED', 'RETURNED', 'CANCELLED')
     and (m.series_id is null or m.series_anchor);
$$;
revoke all on function public._approval_activity_records() from public, anon, authenticated;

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
   where m.status = 'PENDING_HR' and m.applicant_id <> s
     and (m.series_id is null or m.series_anchor);
$$;
revoke all on function public._approval_activity_old_waiting() from public, anon, authenticated;

-- The module's work for an answer: the anchor, then every other date of its series still waiting.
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
  v_label text;
  v_name text;
  v_when text;
  v_actor_name text;
  v_more integer := 0;
  v_dates text := '';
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

  -- #1592: the same answer for every other date of the series that is still waiting.
  if v_req.series_id is not null then
    v_more := public._activity_series_follow(p_record, v_to, v_action, p_actor, p_reason);
    if v_more > 0 then
      v_dates := ' and its ' || v_more || ' other date' || case when v_more = 1 then '' else 's' end;
    end if;
  end if;

  select coalesce(t.name, 'Activity') into v_label
    from (select 1) x left join public.activity_type_settings t on t.activity_type = v_req.activity_type;
  select name into v_actor_name from public.employees where id = p_actor;
  v_when := to_char(v_req.starts_at at time zone 'Asia/Manila', 'FMMon FMDD, YYYY FMHH12:MI AM');
  -- The same line the HR's Activity Log shows today.
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (p_actor, 'SYSTEM', 'MEETING_REQUEST', p_record::text,
          coalesce(v_actor_name, 'Someone') || ' ' || p_answer || ' the Activity for ' || v_when || v_dates
            || case when p_reason is not null then '. Note: ' || p_reason else '.' end,
          jsonb_build_object('action', v_action, 'event', 'MEETING_REQUEST_' || v_action,
                             'from', v_req.status, 'to', v_to, 'note', p_reason));

  -- On the Calendar now: the Lead and Participants hear they are on it, once for the whole series.
  if p_answer = 'approved' then
    select name into v_name from public.employees where id = v_req.applicant_id;
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, p_actor, 'MEETING_APPROVED', 'You''re on an Activity',
           left(v_label || ': ' || v_when
                  || case when v_more > 0 then ' (repeats on ' || (v_more + 1) || ' dates)' else '' end
                  || ': ' || v_req.purpose || '. Scheduled by ' || coalesce(v_name, 'Someone') || '.', 500),
           p_record::text
      from (select v_req.facilitator_id as id
            union select mp.employee_id from public.meeting_request_participants mp where mp.request_id = p_record) r
      join public.employees e on e.id = r.id
     where r.id is not null and r.id <> v_req.applicant_id and not coalesce(e.is_deleted, false);
  end if;
end;
$$;
revoke all on function public._approval_activity_apply(uuid, text, text, uuid) from public, anon, authenticated;

-- Observe: a date of a series that is not its anchor opens no Approval and follows the anchor's answer.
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
  -- #1592: only the anchor stands for its series.
  if new.series_id is not null and not new.series_anchor then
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

-- ---------------------------------------------------------------------------
-- decide_meeting_request: the 20270101171000 body, plus the series (any date of a series acts on its anchor; on the
-- old path the answer is written to every waiting date; Live hands it to the engine, whose Apply does the same).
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
  v_anchor uuid;
  v_more integer := 0;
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

  -- #1592: a date of a series is decided through its anchor.
  select a.id into v_anchor
    from public.meeting_requests me
    join public.meeting_requests a on a.series_id = me.series_id and a.series_anchor
   where me.id = p_request_id and me.series_id is not null;
  if v_anchor is not null then
    p_request_id := v_anchor;
  end if;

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
      'series_dates', case when v_req.series_id is null then null else (
        select count(*) from public.meeting_requests s where s.series_id = v_req.series_id and s.status = v_req.status
      ) end,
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

  -- #1592: the same answer for every other date of the series still waiting for HR.
  if v_req.series_id is not null then
    v_more := public._activity_series_follow(p_request_id, v_to, v_action, v_actor, v_note);
  end if;

  return jsonb_build_object(
    'id', p_request_id,
    'action', v_action,
    'from_status', v_req.status,
    'to_status', v_to,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', v_req.facilitator_id,
    'series_dates', case when v_req.series_id is null then null else v_more + 1 end,
    'participant_ids', coalesce((
      select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.decide_meeting_request(uuid, text, text) from public, anon;
grant execute on function public.decide_meeting_request(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- resend_meeting_request: the 20261218180000 body, plus the series (any date of a returned series sends the anchor;
-- every returned date still ahead goes back to HR with it, and the engine sees one change on the anchor).
-- ---------------------------------------------------------------------------
create or replace function public.resend_meeting_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.meeting_requests%rowtype;
  v_to text;
  v_anchor uuid;
  v_ids uuid[];
  v_id uuid;
begin
  if v_actor is null then
    raise exception 'Sign in to send an Activity again.' using errcode = '42501';
  end if;

  -- #1592: a date of a series is sent again through its anchor. First the filer's own series settles its anchor, so
  -- an anchor date that has started and can no longer be sent is never the one it lands on (#1602).
  perform public._activity_series_repoint(me.series_id)
    from public.meeting_requests me
   where me.id = p_request_id and me.series_id is not null and me.applicant_id = v_actor;
  select a.id into v_anchor
    from public.meeting_requests me
    join public.meeting_requests a on a.series_id = me.series_id and a.series_anchor
   where me.id = p_request_id and me.series_id is not null;
  if v_anchor is not null then
    p_request_id := v_anchor;
  end if;

  select * into v_req from public.meeting_requests where id = p_request_id for update;
  if not found then
    raise exception 'Activity not found.' using errcode = 'P0002';
  end if;

  if v_req.applicant_id <> v_actor then
    raise exception 'Only the person who filed this Activity can send it again.' using errcode = '42501';
  end if;

  if v_req.status <> 'RETURNED' then
    raise exception 'Only a returned Activity can be sent again.' using errcode = '22023';
  end if;

  if v_req.starts_at <= now() then
    raise exception 'This Activity has already started, so it can no longer be sent again.' using errcode = '22023';
  end if;

  v_to := 'PENDING_HR';

  -- The other returned dates still ahead go back with the anchor, so the series waits as one.
  if v_req.series_id is not null then
    select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_ids
      from (select m.id, m.starts_at from public.meeting_requests m
             where m.series_id = v_req.series_id and m.id <> p_request_id and m.status = 'RETURNED' and m.starts_at > now()
             order by m.starts_at for update) q;
  else
    v_ids := '{}';
  end if;

  update public.meeting_requests set
    status = v_to,
    head_decided_at = null, head_note = null,
    hr_override = false, hr_decided_by = null, hr_decided_at = null, hr_note = null
  where id = p_request_id or id = any(v_ids);

  perform public.log_meeting_request_event(p_request_id, v_actor, 'RESENT', v_req.status, v_to, null, null);
  foreach v_id in array v_ids loop
    perform public.log_meeting_request_event(v_id, v_actor, 'RESENT', 'RETURNED', v_to, null, null);
  end loop;

  return jsonb_build_object(
    'id', p_request_id,
    'action', 'RESENT',
    'from_status', v_req.status,
    'to_status', v_to,
    'head_id', v_req.head_id,
    'applicant_id', v_req.applicant_id,
    'facilitator_id', v_req.facilitator_id,
    'series_dates', case when v_req.series_id is null then null else coalesce(array_length(v_ids, 1), 0) + 1 end,
    'participant_ids', coalesce((
      select jsonb_agg(mp.employee_id) from public.meeting_request_participants mp where mp.request_id = p_request_id
    ), '[]'::jsonb)
  );
end;
$function$;
revoke all on function public.resend_meeting_request(uuid) from public, anon;
grant execute on function public.resend_meeting_request(uuid) to authenticated;
