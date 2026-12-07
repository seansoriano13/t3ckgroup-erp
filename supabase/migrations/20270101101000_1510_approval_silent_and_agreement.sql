-- #1510 (spec #1508, ADR 0057): Silent mode, filling in, and the agreement check.
-- Safe to run twice.

-- ---------------------------------------------------------------------------
-- The engine's own log: failures in Silent (and everywhere Observe runs) and differences found by the
-- agreement check. Not readable by the app; the operator reads it with the service role.
-- ---------------------------------------------------------------------------
create table if not exists public.approval_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  type_key text,
  record_id uuid,
  source text not null,      -- 'observe', 'ask' or 'agreement'
  message text not null,
  sqlstate text,
  detail jsonb
);
alter table public.approval_errors enable row level security;
revoke all on public.approval_errors from public, anon, authenticated;

-- Logging must never be the thing that stops a real answer.
create or replace function public._approval_log_error(
  p_type text, p_record uuid, p_source text, p_message text, p_sqlstate text default null, p_detail jsonb default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
begin
  begin
    insert into public.approval_errors (type_key, record_id, source, message, sqlstate, detail)
    values (p_type, p_record, p_source, left(coalesce(p_message, ''), 1000), p_sqlstate, p_detail);
  exception when others then
    raise warning '_approval_log_error: % (%)', sqlerrm, sqlstate;
  end;
end;
$$;
revoke all on function public._approval_log_error(text, uuid, text, text, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The mode: Silent allowed. Off -> Silent or Live fills the engine in first (safe to run twice).
-- ---------------------------------------------------------------------------
create or replace function public.approval_set_mode(p_type text, p_mode text)
returns text
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_old text;
begin
  if p_mode is null or p_mode not in ('off', 'silent', 'live') then
    raise exception 'approval_set_mode: mode must be off, silent or live' using errcode = '22023';
  end if;
  select mode into v_old from public.approval_types where key = p_type for update;
  if not found then
    raise exception 'approval_set_mode: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if p_mode in ('silent', 'live') and v_old = 'off' then
    perform public.approval_backfill(p_type);
  end if;
  update public.approval_types set mode = p_mode where key = p_type;
  return v_old || ' -> ' || p_mode;
end;
$$;
revoke all on function public.approval_set_mode(text, text) from public, anon, authenticated;
grant execute on function public.approval_set_mode(text, text) to service_role;

-- Silent shows nothing: a record's Approval is read by the app only once the type is Live.
create or replace function public.approval_for_record(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_id uuid;
begin
  if v_actor is null or public._approval_mode(p_type) <> 'live' or not public._approval_can_read(p_type, p_record) then
    return null;
  end if;
  select a.id into v_id from public.approvals a
   where a.type_key = p_type and a.record_id = p_record
   order by a.round desc limit 1;
  if v_id is null then
    return null;
  end if;
  return public._approval_read(v_id, v_actor);
end;
$$;
revoke all on function public.approval_for_record(text, uuid) from public, anon;
grant execute on function public.approval_for_record(text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Observe (Request approval): report an answer made through the old path. An error is logged, never raised.
-- ---------------------------------------------------------------------------
create or replace function public._approval_observe_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_answer text;
  v_had boolean;
begin
  if new.approval_state is null
     or public._approval_mode('request_approval') = 'off'
     or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    v_had := exists (select 1 from public.approvals a where a.type_key = 'request_approval' and a.record_id = new.id);
    v_id := public._approval_ensure('request_approval', new.id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this answer.
      return null;
    end if;
    v_answer := new.approval_state;
    update public.approval_answers
       set cleared_at = now(), cleared_by = new.approval_by, cleared_reason = 'changed'
     where approval_id = v_id and step_key = 'approve' and cleared_at is null;
    if v_answer in ('approved', 'declined') then
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
      values (v_id, 'approve', new.approval_by, v_answer, new.approval_reason, jsonb_build_object('via', 'old path'), coalesce(new.approval_at, now()));
    end if;
    update public.approvals
       set state = v_answer, closed_at = case when v_answer = 'waiting' then null else now() end
     where id = v_id;
  exception when others then
    perform public._approval_log_error('request_approval', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_request() from public, anon, authenticated;

-- "Needs your approval": once, by the engine when Live; by this trigger otherwise. Silent also opens the
-- engine's Approval, with no bell, so Observe can follow the answer that comes.
create or replace function public._purchase_request_approval_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := public._approval_mode('request_approval');
begin
  if v_mode = 'live' then
    begin
      perform public._approval_ensure('request_approval', new.id, true);
    exception when others then
      perform public._approval_log_error('request_approval', new.id, 'ask', sqlerrm, sqlstate);
    end;
    return null;
  end if;
  if v_mode = 'silent' then
    begin
      perform public._approval_ensure('request_approval', new.id, false);
    exception when others then
      perform public._approval_log_error('request_approval', new.id, 'ask', sqlerrm, sqlstate);
    end;
  end if;
  if new.approval_state = 'waiting' then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select l.employee_id, new.created_by, 'PURCHASE_REQUEST_APPROVAL_NEEDED',
           'A Purchase Request needs your approval',
           left(public._purchase_request_label(new.id), 280),
           new.id::text
      from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = 'request_approvers'
       and not coalesce(e.is_deleted, false)
       and l.employee_id is distinct from new.created_by;
  end if;
  return null;
end;
$$;
revoke all on function public._purchase_request_approval_ask() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The agreement check
-- ---------------------------------------------------------------------------
-- What the old page shows each person: (person, record) pairs waiting for them, per type, by a fixed list in code.
create or replace function public._approval_old_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
begin
  case p_type
    when 'request_approval' then
      return query
        select l.employee_id, r.id
          from public.purchase_requests r
          left join public.sales_opportunities o on o.id = r.opportunity_id
          cross join public.ipas_signer_lists l
          join public.employees e on e.id = l.employee_id
         where l.list_key = 'request_approvers'
           and not coalesce(e.is_deleted, false)
           and r.approval_state = 'waiting'
           and r.deleted_at is null
           and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost');
    else
      raise exception '_approval_old_waiting: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_old_waiting(text) from public, anon, authenticated;

-- What the engine says waits for each person, whatever the mode (the app list needs Live).
create or replace function public._approval_engine_waiting(p_type text)
returns table (person_id uuid, record_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the agreement check).
  select p.person, a.record_id
    from public.approvals a
    cross join lateral (select a.steps -> (a.current_step - 1) as s) cs
    cross join lateral (select public._approval_card(a.type_key, a.record_id) as card) c
    cross join lateral public._approval_step_people(cs.s, a.record_id) p(person)
   where a.type_key = p_type
     and a.state = 'waiting'
     and coalesce((c.card->>'listable')::boolean, false);
$$;
revoke all on function public._approval_engine_waiting(text) from public, anon, authenticated;

-- Every difference between the engine and the module's own fields. Empty when all is well.
--   record rows: kind 'missing', 'extra', 'state', 'answered by', 'reason'  (person_id null)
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
            ('extra',       case when w.d is null and (w.ap).state = 'waiting' then 'waiting' end,
                            case when w.d is null and (w.ap).state = 'waiting' then 'nothing waits' end),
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

-- The daily run: every difference goes into the engine's log. Returns how many it found.
create or replace function public.approval_agreement_log()
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the daily job).
declare
  v_n integer;
begin
  insert into public.approval_errors (type_key, record_id, source, message, detail)
  select c.type_key, c.record_id, 'agreement', c.kind || ' differs',
         jsonb_build_object('kind', c.kind, 'person_id', c.person_id, 'engine', c.engine, 'describe', c.describe)
    from public.approval_agreement_check() c;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.approval_agreement_log() from public, anon, authenticated;
grant execute on function public.approval_agreement_log() to service_role;

-- Daily, 04:30 Manila (20:30 UTC). Skipped where pg_cron is not installed.
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname = 'approval-agreement-check';
    perform cron.schedule('approval-agreement-check', '30 20 * * *', $job$select public.approval_agreement_log();$job$);
  end if;
end;
$cron$;
