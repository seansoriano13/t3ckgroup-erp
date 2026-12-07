-- ============================================================================
-- The approval engine catches up with answers given while a type was Off (spec #1508, ADR 0057)
--
-- Off means the engine looks away: an answer goes only to the module's own fields. Turning the type on
-- again filled in records the engine had never seen, but skipped one it already held, so an answer given
-- in between stayed "waiting" in the engine (found in the staging browser test, 2026-12-07). Now the
-- fill-in also brings those up to date from Describe: the old answer is marked cleared, never deleted.
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ============================================================================
create or replace function public.approval_backfill(p_type text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_made integer := 0;
  v_record uuid;
  v_id uuid;
  v_state text;
  v_step text;
  v_desc jsonb;
begin
  for v_record in select r from public._approval_records(p_type) r
  loop
    select a.id, a.state, a.steps->0->>'key' into v_id, v_state, v_step
      from public.approvals a
     where a.type_key = p_type and a.record_id = v_record
     order by a.round desc limit 1;

    if v_id is null then
      if public._approval_ensure(p_type, v_record) is not null then
        v_made := v_made + 1;
      end if;
      continue;
    end if;

    -- Already in the engine: the module's fields win where they differ (answered while Off).
    v_desc := public._approval_describe(p_type, v_record);
    if v_desc is null or v_desc->>'state' is not distinct from v_state then
      continue;
    end if;
    update public.approval_answers
       set cleared_at = now(), cleared_by = nullif(v_desc->>'by', '')::uuid, cleared_reason = 'changed'
     where approval_id = v_id and cleared_at is null;
    if v_desc->>'state' in ('approved', 'declined', 'returned') then
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
      values (v_id, v_step, nullif(v_desc->>'by', '')::uuid, v_desc->>'state', nullif(v_desc->>'reason', ''),
              jsonb_build_object('filled_in', true), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
    end if;
    update public.approvals
       set state = v_desc->>'state',
           closed_at = case when v_desc->>'state' = 'waiting' then null else coalesce(nullif(v_desc->>'at', '')::timestamptz, now()) end
     where id = v_id;
    v_made := v_made + 1;
  end loop;
  return v_made;
end;
$$;
revoke all on function public.approval_backfill(text) from public, anon, authenticated;
grant execute on function public.approval_backfill(text) to service_role;
