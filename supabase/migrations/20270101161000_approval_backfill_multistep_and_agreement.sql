-- ============================================================================
-- Approval engine: two fixes found on staging (spec #1508, ADR 0057)
--   (a) approval_backfill's catch-up wrote ONE answer, at the first step: right for a one-step type only.
--       Time off (sil_leave, lwop_leave, offset_leave: head, then HR) now goes through _approval_reconcile,
--       so every step is caught up. This is the latest approval_backfill; any later redefinition must keep
--       the catch-up (the contract check "catches up with an answer given while the type was Off" guards it).
--   (b) approval_agreement_check reported "extra: waiting / nothing waits" for a Purchase Request that was
--       soft-deleted while it waited. The list is right (it is not listed), so that was a false alarm that
--       would repeat daily. Those are skipped; a restored request is checked again as usual.
-- Never raises errcode 40001. SAFE TO RUN more than once (create or replace only).
-- ============================================================================

create or replace function public._approval_record_soft_deleted(p_type text, p_record uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select p_type = 'request_approval'
     and exists (select 1 from public.purchase_requests r where r.id = p_record and r.deleted_at is not null);
$$;
revoke all on function public._approval_record_soft_deleted(text, uuid) from public, anon, authenticated;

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
  v_before text;
  v_after text;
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
    if v_desc is null then
      continue;
    end if;

    if jsonb_typeof(v_desc->'answers') = 'array' then
      -- A type that describes each step's answer (Time off): catch every step up.
      select a.state || '/' || coalesce(a.current_step, 0) || '/' ||
             (select count(*) from public.approval_answers n where n.approval_id = a.id) || '/' ||
             (select count(*) from public.approval_answers n where n.approval_id = a.id and n.cleared_at is null)
        into v_before from public.approvals a where a.id = v_id;
      perform public._approval_reconcile(v_id, p_type, v_record);
      select a.state || '/' || coalesce(a.current_step, 0) || '/' ||
             (select count(*) from public.approval_answers n where n.approval_id = a.id) || '/' ||
             (select count(*) from public.approval_answers n where n.approval_id = a.id and n.cleared_at is null)
        into v_after from public.approvals a where a.id = v_id;
      if v_before is distinct from v_after then
        v_made := v_made + 1;
      end if;
      continue;
    end if;

    if v_desc->>'state' is not distinct from v_state then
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

--   person rows: kind 'old page only', 'engine only'                          (the person and the record)
create or replace function public.approval_agreement_check(p_type text default null)
returns table (type_key text, kind text, record_id uuid, person_id uuid, engine text, describe text)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_type text;
begin
  for v_type in select t.key from public.approval_types t
                 where (p_type is null and t.mode <> 'off') or t.key = p_type
                 order by t.key
  loop
    -- Per record
    return query
      with ids as (
        select r as rid from public._approval_records(v_type) r
        union
        select a.record_id from public.approvals a where a.type_key = v_type
      ), pairs as (
        select i.rid,
               public._approval_describe(v_type, i.rid) as d,
               (select a from public.approvals a where a.type_key = v_type and a.record_id = i.rid
                 order by a.round desc limit 1) as ap
          from ids i
      ), withans as (
        select p.rid, p.d, p.ap,
               (select x from public.approval_answers x
                 where x.approval_id = (p.ap).id and x.cleared_at is null
                 order by x.answered_at desc, x.id desc limit 1) as ans
          from pairs p
      )
      select v_type, k.kind, w.rid, null::uuid, k.eng, k.des
        from withans w
        cross join lateral (
          select * from (values
            ('missing',     case when w.d is not null and (w.ap).id is null then 'no Approval' end,
                            case when w.d is not null and (w.ap).id is null then w.d->>'state' end),
            ('extra',       case when w.d is null and (w.ap).state = 'waiting' and not public._approval_record_soft_deleted(v_type, w.rid) then 'waiting' end,
                            case when w.d is null and (w.ap).state = 'waiting' and not public._approval_record_soft_deleted(v_type, w.rid) then 'nothing waits' end),
            ('state',       case when w.d is not null and (w.ap).id is not null and (w.ap).state is distinct from (w.d->>'state') then (w.ap).state end,
                            case when w.d is not null and (w.ap).id is not null and (w.ap).state is distinct from (w.d->>'state') then w.d->>'state' end),
            ('answered by', case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and (w.ans).answered_by is distinct from nullif(w.d->>'by', '')::uuid then (w.ans).answered_by::text end,
                            case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and (w.ans).answered_by is distinct from nullif(w.d->>'by', '')::uuid then w.d->>'by' end),
            ('reason',      case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and nullif((w.ans).reason, '') is distinct from nullif(w.d->>'reason', '') then coalesce((w.ans).reason, '') end,
                            case when w.d is not null and (w.ap).state not in ('waiting', 'cancelled') and (w.ap).state = (w.d->>'state')
                                      and nullif((w.ans).reason, '') is distinct from nullif(w.d->>'reason', '') then coalesce(w.d->>'reason', '') end)
          ) as v(kind, eng, des)
          where v.eng is not null
        ) k;

    -- Per person
    return query
      select v_type, 'old page only'::text, o.record_id, o.person_id, 'not waiting for them'::text, 'waiting for them'::text
        from public._approval_old_waiting(v_type) o
       where not exists (select 1 from public._approval_engine_waiting(v_type) e
                          where e.person_id = o.person_id and e.record_id = o.record_id);
    return query
      select v_type, 'engine only'::text, e.record_id, e.person_id, 'waiting for them'::text, 'not waiting for them'::text
        from public._approval_engine_waiting(v_type) e
       where not exists (select 1 from public._approval_old_waiting(v_type) o
                          where e.person_id = o.person_id and e.record_id = o.record_id);
  end loop;
end;
$$;
revoke all on function public.approval_agreement_check(text) from public, anon, authenticated;
grant execute on function public.approval_agreement_check(text) to service_role;
