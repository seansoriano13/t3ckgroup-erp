-- #1990 (spec #1989): "Is there still time?" on the Bid Decision.
--
-- From today to the delivery deadline, step by step (award, order, production, shipping, customs, delivery), with how
-- long each step took on our own past orders: the usual (median) and the slow (80th percentile), in calendar days.
-- A step with fewer than five past orders has no number, and the answer then never says there is enough time.
-- A person may type a step's days for one bid, with a reason; each change leaves a history line (ADR 0061).
-- What a Bid Decision saw is kept with it and never worked again. It informs only: nothing here blocks a decision.
-- Only counts and days leave the database: no other SOR's client, supplier or number.

-- ---------------------------------------------------------------------------
-- The typed days, and what a decision saw. Read and written only through the functions below.
-- ---------------------------------------------------------------------------

create table if not exists public.costing_bid_time_steps (
  matrix_id uuid not null references public.costing_matrices (id) on delete cascade,
  step      text not null,
  days      integer not null,
  reason    text not null,
  typed_by  uuid references public.employees (id) on delete set null,
  typed_at  timestamptz not null default now(),

  primary key (matrix_id, step),
  constraint costing_bid_time_steps_step_chk
    check (step in ('award', 'order', 'production', 'shipping', 'customs', 'delivery')),
  constraint costing_bid_time_steps_days_chk check (days between 0 and 999),
  constraint costing_bid_time_steps_reason_chk check (length(btrim(reason)) > 0)
);

comment on table public.costing_bid_time_steps is
  '#1990: days a person typed for one step of one bid, with why. Instead of what past orders say.';

create table if not exists public.costing_bid_still_time (
  decision_id uuid primary key references public.costing_bid_decisions (id) on delete cascade,
  estimate    jsonb not null,
  seen_at     timestamptz not null default now()
);

comment on table public.costing_bid_still_time is
  '#1990: "Is there still time?" as it looked the day this Bid Decision was taken. Never worked again.';

alter table public.costing_bid_time_steps enable row level security;
alter table public.costing_bid_still_time enable row level security;

-- The history lines of a typed step are read with the rest of the S0 Evaluation's history, by the tiers that read the bid.
insert into public.costing_column_tiers (table_name, column_name, tiers) values
  ('costing_bid_time_steps', 'days', '{price,closed_book}')
on conflict (table_name, column_name) do update set tiers = excluded.tiers;

-- ---------------------------------------------------------------------------
-- The stage deadline, without the caller's gate, so both sor_delivery_deadlines and the estimate use one rule.
-- ---------------------------------------------------------------------------

create or replace function public._sor_delivery_deadlines_of(p_opportunity_ids uuid[])
returns table (opportunity_id uuid, due_at timestamptz, days integer)
language sql
stable
security definer
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers, which check).
  with conds as (
    select a.id as opportunity_id,
           c.cond->>'stage_id' as stage_id,
           (c.cond->'config'->>'days')::integer as days
      from public.sales_opportunities a
      join public.flow_snapshots fs on fs.id = a.flow_snapshot_id
      cross join lateral (
        select e.cond
          from jsonb_array_elements(
                 case jsonb_typeof(fs.snapshot_data->'conditions')
                   when 'array' then fs.snapshot_data->'conditions'
                   when 'object' then (
                     select coalesce(jsonb_agg(x.val), '[]'::jsonb)
                       from jsonb_each(fs.snapshot_data->'conditions') je,
                            jsonb_array_elements(je.value) x(val)
                      where jsonb_typeof(je.value) = 'array'
                   )
                   else '[]'::jsonb
                 end
               ) e(cond)
         where e.cond->>'kind' = 'deadline'
           and (e.cond->>'archived_at') is null
           and (e.cond->'config'->>'days') ~ '^[0-9]+$'
      ) c
     where a.id = any (coalesce(p_opportunity_ids, '{}'::uuid[]))
  ),
  dated as (
    select c.opportunity_id,
           c.days,
           (
             select v.entered_at
               from public.sor_stage_visits v
              where v.opportunity_id = c.opportunity_id
                and v.flow_stage_id::text = c.stage_id
                and v.undone_at is null
              order by v.entered_at desc
              limit 1
           ) as entered_at
      from conds c
     where c.days > 0
  )
  select distinct on (d.opportunity_id)
         d.opportunity_id,
         d.entered_at + (d.days || ' days')::interval as due_at,
         d.days
    from dated d
   where d.entered_at is not null
   order by d.opportunity_id, d.entered_at + (d.days || ' days')::interval;
$function$;

revoke all on function public._sor_delivery_deadlines_of(uuid[]) from public, anon, authenticated;

create or replace function public.sor_delivery_deadlines(p_opportunity_ids uuid[])
returns table (opportunity_id uuid, due_at timestamptz, days integer)
language sql
stable
security definer
set search_path = public
as $function$
  select d.opportunity_id, d.due_at, d.days
    from public._sor_delivery_deadlines_of(array(
      select o.id
        from public.sales_opportunities o
       where public.get_employee_id() is not null
         and o.id = any (coalesce(p_opportunity_ids, '{}'::uuid[]))
         and not o.is_deleted
         and (
           coalesce(public.can_view_purchasing(), false)
           or coalesce(public.can_view_finance(), false)
           or coalesce(public.is_super_admin(), false)
           or coalesce(public.sor_access_level(o.id), 'none') <> 'none'
         )
    )) d
$function$;

revoke all on function public.sor_delivery_deadlines(uuid[]) from public, anon;
grant execute on function public.sor_delivery_deadlines(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- How long each step took on past orders: one row per order and step, days only.
--   award      the first Go on a past bid -> its Date of Award. All bids, local or imported.
--   order      Date of Award -> the P0 was placed (Odoo's order day, else Ordered set by a person).
--   production ordered -> Ready for Shipment (else Shipped).
--   shipping   ready -> Philippines (Import) or our warehouse, or the client on a Direct delivery (Local).
--   customs    in the Philippines -> Arrived at Local Hub (else Import Clearance). Import only.
--   delivery   cleared (Import) or in our warehouse (Local) -> it left for the client (the first "all set" Delivery
--              Check), or Delivered on a Direct delivery.
-- An order is an IPAS that is filed or has arrived, of the same kind (Local or Import) as the bid. A pair of dates in
-- the wrong order is a typing slip and is left out. Practice SORs are left out, and so is the bid's own SOR.
-- ---------------------------------------------------------------------------

create or replace function public._still_time_samples(p_kind text, p_skip uuid)
returns table (step text, days integer)
language sql
stable
security definer
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = _still_time_estimate).
  with orders as materialized (
    select i.id, i.source, i.direct_delivery, i.delivered_on, i.arrived_in_whs_on, i.arrived_in_ph_on,
           i.shipped_out_on, i.import_clearance_on, i.odoo_copy #>> '{po,ordered_on}' as odoo_ordered_on
      from public.ipas i
     where i.source = p_kind
       and i.state <> 'cancelled'
       and (i.state = 'filed' or public._ipas_has_arrived(i.status, i.status_before_payment, i.delivered_on))
       and not exists (
         select 1 from public.ipas_sors s
           join public.sales_opportunities o on o.id = s.opportunity_id
          where s.ipas_id = i.id and (o.is_scratch or o.id = p_skip))
  ),
  steps as (
    select t.ipas_id,
           -- An Ordered filled in by the switch-over (no person) is the day Odoo was read, not the day of the order.
           max(t.reached_on) filter (where t.step = 'ordered' and t.set_by is not null) as ordered_on,
           max(t.reached_on) filter (where t.step = 'ready_for_shipment') as ready_on,
           max(t.reached_on) filter (where t.step = 'shipped') as shipped_on,
           max(t.reached_on) filter (where t.step = 'customs') as customs_on,
           max(t.reached_on) filter (where t.step = 'local_hub') as hub_on,
           max(t.reached_on) filter (where t.step = 'delivered') as delivered_on
      from public.ipas_status_steps t
     where t.ipas_id in (select id from orders)
     group by t.ipas_id
  ),
  dated as (
    select o.id, o.source, o.direct_delivery,
           (select min(so.date_of_award)
              from public.ipas_sors s
              join public.sales_opportunities so on so.id = s.opportunity_id
             where s.ipas_id = o.id) as award_day,
           coalesce(case when o.odoo_ordered_on ~ '^\d{4}-\d{2}-\d{2}$' then o.odoo_ordered_on::date end,
                    st.ordered_on) as order_day,
           coalesce(st.ready_on, st.shipped_on, o.shipped_out_on) as ready_day,
           coalesce(st.customs_on, o.arrived_in_ph_on) as ph_day,
           coalesce(st.hub_on, o.import_clearance_on) as cleared_day,
           coalesce(st.delivered_on, o.delivered_on, o.arrived_in_whs_on) as arrived_day
      from orders o
      left join steps st on st.ipas_id = o.id
  ),
  ends as (
    select d.*,
           case
             when d.direct_delivery then d.arrived_day
             else (select min((c.saved_at at time zone 'Asia/Manila')::date)
                     from public.delivery_checks c
                     join public.ipas_sors s on s.opportunity_id = c.opportunity_id
                    where s.ipas_id = d.id
                      and c.state = 'all_set'
                      and (c.saved_at at time zone 'Asia/Manila')::date >= d.arrived_day)
           end as client_day,
           case when d.source = 'import' then d.cleared_day
                when not d.direct_delivery then d.arrived_day end as leaving_from
      from dated d
  ),
  past as (
    select v.step, v.days
      from ends e
      cross join lateral (values
        ('order', e.order_day - e.award_day),
        ('production', e.ready_day - e.order_day),
        ('shipping', case when e.source = 'import' then e.ph_day else e.arrived_day end - e.ready_day),
        ('customs', case when e.source = 'import' then e.cleared_day - e.ph_day end),
        ('delivery', e.client_day - e.leaving_from)
      ) v(step, days)
    union all
    select 'award', o.date_of_award - (min(d.decided_at) at time zone 'Asia/Manila')::date
      from public.sales_opportunities o
      join public.costing_matrices m on m.opportunity_id = o.id
      join public.costing_bid_decisions d on d.matrix_id = m.id and d.verdict = 'go'
     where o.date_of_award is not null
       and not o.is_scratch
       and not o.is_deleted
       and o.id is distinct from p_skip
     group by o.id
  )
  select p.step, p.days from past p where p.days >= 0
$function$;

revoke all on function public._still_time_samples(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The estimate for one bid: counts, days and the answer.
-- ---------------------------------------------------------------------------

create or replace function public._still_time_estimate(p_matrix_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = costing_still_time and the keep trigger).
declare
  v_today    date := public._ipas_today();
  v_opp      uuid := public.costing_matrix_opp(p_matrix_id);
  v_sor      public.sales_opportunities;
  v_deadline date;
  v_from     text;
  v_left     integer;
  v_kind     text;
  v_unsaid   integer;
  v_steps    jsonb;
  v_usual    integer;
  v_slow     integer;
  v_unknown  integer;
  v_verdict  text;
begin
  select * into v_sor from public.sales_opportunities where id = v_opp and not is_deleted;

  if v_sor.date_of_delivery is not null then
    v_deadline := v_sor.date_of_delivery;
    v_from := 'date_of_delivery';
  else
    select (d.due_at at time zone 'Asia/Manila')::date into v_deadline
      from public._sor_delivery_deadlines_of(array[v_opp]) d;
    if v_deadline is not null then
      v_from := 'stage_deadline';
    end if;
  end if;
  v_left := v_deadline - v_today;

  -- One imported part makes the bid take the imported road, which is the longer one.
  select case when bool_or(c.source = 'import') then 'import'
              when bool_or(c.source = 'local') then 'local' end,
         count(*) filter (where c.source is null)
    into v_kind, v_unsaid
    from public.costing_components c
    join public.costing_tender_lines t on t.id = c.tender_line_id
   where t.matrix_id = p_matrix_id;

  with past as (
    select s.step,
           count(*)::integer as orders,
           percentile_disc(0.5) within group (order by s.days) as usual,
           percentile_disc(0.8) within group (order by s.days) as slow
      from public._still_time_samples(v_kind, v_opp) s
     group by s.step
  ),
  road as (
    select r.step, r.seq,
           r.step = 'award' and v_sor.date_of_award is not null as done,
           coalesce(p.orders, 0) as orders,
           case when p.orders >= 5 then p.usual end as usual,
           case when p.orders >= 5 then p.slow end as slow,
           t.days as typed_days, t.reason, t.typed_by
      from (values ('award', 1), ('order', 2), ('production', 3), ('shipping', 4), ('customs', 5), ('delivery', 6)) r(step, seq)
      left join past p on p.step = r.step
      left join public.costing_bid_time_steps t on t.matrix_id = p_matrix_id and t.step = r.step
     where not (r.step = 'customs' and v_kind is not distinct from 'local')
  ),
  worked as (
    select w.*,
           case when w.done then 0 else coalesce(w.typed_days, w.usual) end as counted_usual,
           case when w.done then 0 else coalesce(w.typed_days, w.slow) end as counted_slow
      from road w
  )
  select jsonb_agg(jsonb_build_object(
           'step', w.step,
           'done', w.done,
           'orders', w.orders,
           'usual', w.usual,
           'slow', w.slow,
           'typed', case when w.typed_days is not null
                         then jsonb_build_object('days', w.typed_days, 'reason', w.reason, 'by', w.typed_by) end
         ) order by w.seq),
         coalesce(sum(w.counted_usual), 0),
         coalesce(sum(w.counted_slow), 0),
         count(*) filter (where w.counted_usual is null)
    into v_steps, v_usual, v_slow, v_unknown
    from worked w;

  -- With a step unknown, the known steps alone can already be too long; they can never show there is enough.
  v_verdict := case
    when v_deadline is null then null
    when v_usual > v_left then 'not_enough'
    when v_slow > v_left then 'tight'
    when v_unknown > 0 then 'unknown'
    else 'enough'
  end;

  return jsonb_build_object(
    'as_of', v_today,
    'deadline', v_deadline,
    'deadline_from', v_from,
    'days_left', v_left,
    'kind', v_kind,
    'parts_unsaid', coalesce(v_unsaid, 0),
    'steps', v_steps,
    'usual_total', v_usual,
    'slow_total', v_slow,
    'unknown_steps', v_unknown,
    'verdict', v_verdict
  );
end;
$function$;

revoke all on function public._still_time_estimate(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The read: whoever reads the Bid Decision.
-- ---------------------------------------------------------------------------

create or replace function public.costing_still_time(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_matrix uuid;
  v_live   public.costing_bid_decisions;
begin
  if public.get_employee_id() is null
     or coalesce(public.costing_tier(p_opportunity_id), '') not in ('price', 'closed_book')
     or not public.costing_sees_bid(p_opportunity_id) then
    return null;
  end if;
  v_matrix := public.costing_subject_matrix(p_opportunity_id);
  if v_matrix is null then
    return null;
  end if;
  select * into v_live from public.costing_bid_decisions where matrix_id = v_matrix and cleared_at is null;

  return jsonb_build_object(
    'now', public._still_time_estimate(v_matrix),
    'seen', (select s.estimate from public.costing_bid_still_time s where s.decision_id = v_live.id),
    'can_type', v_live.verdict is distinct from 'go'
  );
end;
$function$;

revoke all on function public.costing_still_time(uuid) from public, anon;
grant execute on function public.costing_still_time(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Typing a step's days for this bid. Blank days take the typed number away.
-- ---------------------------------------------------------------------------

create or replace function public.costing_type_bid_time_step(p_matrix_id uuid, p_step text, p_days integer default null, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor  uuid := public.get_employee_id();
  v_opp    uuid := public.costing_matrix_opp(p_matrix_id);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_old    public.costing_bid_time_steps;
begin
  if v_actor is null
     or v_opp is null
     or coalesce(public.costing_tier(v_opp), '') not in ('price', 'closed_book')
     or not public.costing_sees_bid(v_opp) then
    raise exception 'costing_bid: only the people who read the Bid Decision can type a step''s days' using errcode = '42501';
  end if;
  if p_step is null or p_step not in ('award', 'order', 'production', 'shipping', 'customs', 'delivery') then
    raise exception 'costing_bid: that step is not one of the steps' using errcode = '22023';
  end if;
  if p_days is not null and p_days not between 0 and 999 then
    raise exception 'costing_bid: type the days as a whole number from 0 to 999' using errcode = '22023';
  end if;
  if p_days is not null and v_reason is null then
    raise exception 'costing_bid: write why you are typing the days' using errcode = '22023';
  end if;

  perform 1 from public.costing_matrices where id = p_matrix_id for update;
  if exists (select 1 from public.costing_bid_decisions where matrix_id = p_matrix_id and cleared_at is null and verdict = 'go') then
    raise exception 'costing_bid: the sheet is locked by a Go. Unlock it first' using errcode = '22023';
  end if;

  select * into v_old from public.costing_bid_time_steps where matrix_id = p_matrix_id and step = p_step;
  if p_days is null then
    if v_old.matrix_id is null then
      return;
    end if;
    delete from public.costing_bid_time_steps where matrix_id = p_matrix_id and step = p_step;
    v_reason := null;
  else
    if v_old.days = p_days and v_old.reason = v_reason then
      return;
    end if;
    insert into public.costing_bid_time_steps (matrix_id, step, days, reason, typed_by)
    values (p_matrix_id, p_step, p_days, v_reason, v_actor)
    on conflict (matrix_id, step) do update
      set days = excluded.days, reason = excluded.reason, typed_by = excluded.typed_by, typed_at = now();
  end if;

  insert into public.costing_events (matrix_id, actor_id, kind, detail)
  values (p_matrix_id, v_actor, 'changed', jsonb_build_object(
    'table', 'costing_bid_time_steps', 'row', p_step, 'column', 'days',
    'old', v_old.days, 'new', p_days, 'old_reason', v_old.reason, 'reason', v_reason));
end;
$function$;

revoke all on function public.costing_type_bid_time_step(uuid, text, integer, text) from public, anon;
grant execute on function public.costing_type_bid_time_step(uuid, text, integer, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What a decision saw is kept with it. A failure here never stops the decision.
-- ---------------------------------------------------------------------------

create or replace function public.costing_bid_still_time_keep()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  begin
    insert into public.costing_bid_still_time (decision_id, estimate)
    values (new.id, public._still_time_estimate(new.matrix_id))
    on conflict (decision_id) do nothing;
  exception when others then
    raise warning 'costing_bid_still_time_keep: %', sqlerrm;
  end;
  return new;
end;
$function$;

revoke all on function public.costing_bid_still_time_keep() from public, anon, authenticated;

drop trigger if exists costing_bid_still_time_keep on public.costing_bid_decisions;
create trigger costing_bid_still_time_keep
  after insert on public.costing_bid_decisions
  for each row execute function public.costing_bid_still_time_keep();
