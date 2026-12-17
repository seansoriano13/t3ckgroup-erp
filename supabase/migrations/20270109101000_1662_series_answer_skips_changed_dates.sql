-- ============================================================================
-- #1662 (parent #1660): HR's answer on a series' anchor no longer reaches a date that was changed on its own.
-- Since #1602 one date of a series can be changed alone ("this meeting only", meeting_requests.series_changed): another
-- Venue, time, purpose or people. HR only sees the anchor's details, so copying the anchor's answer to such a date would
-- answer something HR never saw. Now _activity_series_follow moves only the waiting dates that were not changed on their
-- own. Then the series settles its anchor (_activity_series_repoint): a changed date still waiting becomes the anchor and
-- gets its own Approval, so it reaches HR as its own item. Both decision paths (decide_meeting_request and the engine's
-- _approval_activity_apply) call this function right after the anchor's own answer is saved, so both get the change.
-- Re-created from its latest body (20270108101000). Safe to run twice.
-- ============================================================================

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
  -- #1662: a date changed on its own waits for its own answer.
  select coalesce(array_agg(q.id order by q.starts_at), '{}') into v_ids
    from (select m.id, m.starts_at from public.meeting_requests m
           where m.series_id = v_series and m.id <> p_anchor and m.status = 'PENDING_HR' and not m.series_changed
           order by m.starts_at for update) q;
  if coalesce(array_length(v_ids, 1), 0) > 0 then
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
  end if;
  -- #1662: the anchor has its answer now; a date still waiting (one changed on its own) takes the anchor over.
  perform public._activity_series_repoint(v_series);
  return coalesce(array_length(v_ids, 1), 0);
end;
$$;
revoke all on function public._activity_series_follow(uuid, text, text, uuid, text) from public, anon, authenticated;
