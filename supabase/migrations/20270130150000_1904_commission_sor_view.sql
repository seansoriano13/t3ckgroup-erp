-- #1904 (spec #1898): the SOR window's Commission view gets everything it shows from one function,
-- commission_sor_view: the dates, the release, the Release Conditions, the split and the viewer's own
-- amount with its cuts. My commission draws the same picture from it.
--
-- Who sees which amount is still decided in one place, commission_sor_breakdown (ADR 0065, #1903): a
-- share that carries an `amount` there may be seen by this viewer, and only those get `paid` and `cuts`
-- here. Everyone else's say nothing about cuts, and department totals are the ones before any cut.
--
-- Once a line has a fixed copy, the figures come from the copy: a later change of a rate or a holder does
-- not move them.
--
-- The _commission_ helpers below check no caller and are granted to nobody: only the commission functions,
-- which check it, call them.

-- Who may open an SOR's commission: whoever can open the SOR, has a share on it (now, or on its approved
-- line, should its holders have changed since), or has the full view.
-- The one place that decides it. The caller passes the signed-in employee.
create or replace function public._commission_may_see_sor(p_sor public.sales_opportunities, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from employees e where e.id = p_viewer and not coalesce(e.is_deleted, false))
     and (public._commission_full_view(p_viewer)
          or public.sor_access_level(p_sor.id) in ('full', 'participant')
          or exists (select 1 from public._commission_sor_shares(p_sor) s where s.employee_id = p_viewer)
          or exists (select 1 from public._commission_sor_holders(p_sor.id) h where h.employee_id = p_viewer)
          or exists (select 1 from commission_release_lines l cross join lateral jsonb_array_elements(l.approved_figures->'people') p
                      where l.opportunity_id = p_sor.id and l.status = 'in_release'
                        and p->'employee'->>'id' = p_viewer::text and jsonb_array_length(p->'parts') > 0));
$$;
revoke all on function public._commission_may_see_sor(public.sales_opportunities, uuid) from public, anon, authenticated;

-- As in 1903, with its check moved to _commission_may_see_sor.
CREATE OR REPLACE FUNCTION public.commission_sor_breakdown(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean;
  v_sor public.sales_opportunities;
  v_on date;
  v_entry jsonb;
begin
  if v_viewer is null then
    raise exception 'commission_sor_breakdown: not signed in' using errcode = '42501';
  end if;
  v_full := public._commission_full_view(v_viewer);

  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_entry := public._commission_sor_entry(v_sor, v_on, v_viewer, v_full);
  if v_entry is null then
    raise exception 'No effective Commission Rate found as of %.', v_on using errcode = 'P0002';
  end if;
  -- Each Department's Positions and holders, with the pool share they are cut from. A head reads their
  -- own department as the full view does.
  select v_entry || jsonb_build_object('departmentShares', coalesce(jsonb_agg(
           s.share || case when (s.share->>'isSales')::boolean then '{}'::jsonb else jsonb_build_object(
             'positions', public._commission_department_positions(
               v_sor.id, d.id,
               coalesce((s.share->>'amount')::numeric, public._commission_sor_pool(v_sor, v_on)
                 * ((s.share->>'allocationPercent')::numeric / 100)),
               v_viewer, v_full or coalesce((s.share->>'isHead')::boolean, false))) end
           order by s.n), '[]'::jsonb))
    into v_entry
    from jsonb_array_elements(v_entry->'departmentShares') with ordinality as s(share, n)
    join commission_departments d on d.name = s.share->>'name';

  return v_entry || jsonb_build_object('fullView', v_full, 'opportunityId', v_sor.id, 'rateAsOfDate', v_on,
                                       'canOverride', public._commission_can_override(v_viewer));
end;
$function$;

-- The body of commission_sor_conditions, for the two functions that show them. Without `p_opens` (a viewer
-- who has a share but cannot open the SOR) the typed reasons are left out: they are notes on the SOR.
create or replace function public._commission_sor_conditions(p_sor public.sales_opportunities, p_viewer uuid, p_opens boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_full boolean;
  v_eligible boolean;
  v_missing text[];
  v_conditions jsonb;
begin
  v_full := public._commission_full_view(p_viewer);
  v_eligible := public._commission_sor_eligible(p_sor);
  v_missing := public._commission_sor_missing(p_sor);

  with ticks as (
    select t.*,
           jsonb_build_object('id', b.id, 'name', b.name) as by_json,
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end as undone_by_json
      from commission_release_conditions t
      join employees b on b.id = t.ticked_by
      left join employees u on u.id = t.undone_by
     where t.opportunity_id = p_sor.id
    union all
    -- Management Approval is not a tick: it is the approval of the SOR's release line, and its clearings.
    select null, p_sor.id, 'management_approval', null, l.approved_by, l.approved_at,
           null, null, null,
           jsonb_build_object('id', b.id, 'name', b.name), null
      from commission_release_lines l
      join employees b on b.id = l.approved_by
     where l.opportunity_id = p_sor.id and l.status = 'in_release'
    union all
    select null, v.opportunity_id, 'management_approval', null, b.id, (v.detail->>'approvedAt')::timestamptz,
           v.actor_id, v.created_at, v.reason,
           jsonb_build_object('id', b.id, 'name', b.name),
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end
      from commission_release_events v
      left join employees b on b.id = (v.detail->>'approvedBy')::uuid
      left join employees u on u.id = v.actor_id
     where v.opportunity_id = p_sor.id and v.action = 'approval_cleared'
  )
  select jsonb_agg(
           jsonb_build_object(
             'key', c.key,
             'done', t.ticked_at is not null and t.undone_at is null,
             'by', t.by_json,
             'at', t.ticked_at,
             'collectedOn', t.collected_on,
             -- Management Approval is never ticked: a Super Admin was offered a Tick that was then refused.
             'canTick', v_eligible and c.key <> 'management_approval' and public._commission_may_tick(c.key, p_sor.id, p_viewer),
             'history', coalesce(
               (select jsonb_agg(jsonb_build_object(
                         'by', h.by_json, 'at', h.ticked_at, 'collectedOn', h.collected_on,
                         'undoneBy', h.undone_by_json, 'undoneAt', h.undone_at)
                         -- What Management typed, or what cleared its approval: the full view only.
                         || case when p_opens then jsonb_build_object(
                              'reason', case when h.condition <> 'management_approval' or v_full then h.undo_reason end)
                            else '{}'::jsonb end
                       order by h.undone_at)
                  from ticks h where h.condition = c.key and h.undone_at is not null),
               '[]'::jsonb))
           order by c.n)
    into v_conditions
    from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance',
                      'management_approval']) with ordinality as c(key, n)
    left join ticks t on t.condition = c.key and t.undone_at is null and t.ticked_at is not null;

  return jsonb_build_object(
    'opportunityId', p_sor.id,
    'eligible', v_eligible,
    'ready', v_eligible and cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing),
    'conditions', v_conditions);
end;
$$;
revoke all on function public._commission_sor_conditions(public.sales_opportunities, uuid, boolean) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.commission_sor_conditions(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor sales_opportunities;
begin
  if not exists (select 1 from employees where id = v_viewer and not coalesce(is_deleted, false))
     or not (public._commission_sees_releases(v_viewer)
             or public._commission_may_tick('project_completion', p_opportunity_id, v_viewer)
             or public.sor_access_level(p_opportunity_id) in ('full', 'participant')) then
    raise exception 'You cannot open this SOR.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  return public._commission_sor_conditions(v_sor, v_viewer, true);
end;
$function$;

-- One share after its cuts: `cuts` in the order they apply, each from what the one before left, and `paid`.
-- `p_person` is the person on the release line's figures (null when the SOR is on no release), `p_amount`
-- the share before cuts, not rounded. `p_typed`: whether the viewer may see what Management typed.
-- A new kind of cut goes here, in its place in the chain.
create or replace function public._commission_share_cuts(p_person jsonb, p_amount numeric, p_typed boolean)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_left numeric := p_amount;
  v_next numeric;
  v_cuts jsonb := '[]'::jsonb;
  v_percent numeric := (p_person->'adjustment'->>'percent')::numeric;
begin
  if p_typed and v_percent > 0 then
    v_next := v_left * (1 - v_percent / 100);
    v_cuts := v_cuts || jsonb_build_object('key', 'adjustment', 'percent', v_percent,
      'amount', round(v_left, 2) - round(v_next, 2), 'reason', p_person->'adjustment'->'reason');
    v_left := v_next;
  end if;
  if p_person ? 'notRegular' then
    v_cuts := v_cuts || jsonb_build_object('key', 'not_regular', 'amount', round(v_left, 2),
      'reason', 'Not a Regular employee when the release was approved');
    v_left := 0;
  end if;
  return jsonb_build_object('cuts', v_cuts, 'paid', round(v_left, 2));
end;
$$;
revoke all on function public._commission_share_cuts(jsonb, numeric, boolean) from public, anon, authenticated;

-- A breakdown with its figures taken from a line's fixed copy. It shows an amount only where the breakdown
-- lets this viewer see one: the full view, a department they head, a department total they already have,
-- and their own.
create or replace function public._commission_split_as_approved(p_split jsonb, p_figures jsonb, p_viewer uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  with part as (
    select p->'employee' as employee, x.part, (x.part->>'amount')::numeric as amount, (x.part->>'percent')::numeric as percent,
           p->'employee'->>'id' = p_viewer::text as mine
      from jsonb_array_elements(p_figures->'people') p cross join lateral jsonb_array_elements(p->'parts') as x(part)
  ), department as (
    select s.share || jsonb_build_object('allocationPercent', coalesce(f.share->'allocationPercent', s.share->'allocationPercent'))
             || case when s.share ? 'amount' and f.share is not null then jsonb_build_object('amount', f.share->'amount') else '{}'::jsonb end as share,
           (p_split->>'fullView')::boolean or s.share ? 'isHead' as sees_people, s.n
      from jsonb_array_elements(p_split->'departmentShares') with ordinality as s(share, n)
      left join lateral (select f.share from jsonb_array_elements(p_figures->'departmentShares') as f(share)
                          where f.share->>'name' = s.share->>'name') f on true
  ), position as (
    select d.n as department_n, p.n, p.pos
             || jsonb_build_object(
                  'allocationPercent', a.percent,
                  'unattributedPercent', case when (p.pos->>'isFund')::boolean or 100 - h.given <= 0.01 then 0 else 100 - h.given end,
                  'holders', h.holders)
             || case when p.pos ? 'amount' then jsonb_build_object('amount', (d.share->>'amount')::numeric * a.percent / 100) else '{}'::jsonb end as pos
      from department d
     cross join lateral jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n)
     cross join lateral (
       select coalesce(sum(part.percent), 0) as given, max((part.part->>'positionPercent')::numeric) as held_at,
              coalesce(jsonb_agg(jsonb_build_object('percent', part.percent, 'employee', part.employee)
                                 || case when d.sees_people or part.mine then jsonb_build_object('amount', part.amount) else '{}'::jsonb end
                                 order by part.employee->>'name', part.employee->>'id'), '[]'::jsonb) as holders
         from part where part.part->>'positionId' = p.pos->>'id') h
     cross join lateral (select coalesce(h.held_at, (p.pos->>'allocationPercent')::numeric) as percent) a
  ), sales as (
    select coalesce(sum(part.percent), 0) as given, coalesce(sum(part.amount), 0) as amount,
           coalesce(jsonb_agg(jsonb_build_object('role', part.part->'role', 'percent', part.percent, 'employee', part.employee)
                              || case when d.sees_people or part.mine then jsonb_build_object('amount', part.amount) else '{}'::jsonb end
                              order by array_position(array['deal_owner', 'closing_salesperson', 'supporting_salesperson', 'sales_director'], part.part->>'role'),
                                       part.employee->>'name', part.employee->>'id'), '[]'::jsonb) as shares
      from part left join department d on (d.share->>'isSales')::boolean
     where part.part ? 'role'
  )
  select p_split || jsonb_build_object(
           'rates', p_figures->'rates',
           'salesRoleShares', sales.shares,
           'unattributedSalesPercent', greatest(0, 100 - sales.given),
           'departmentShares', (
             select jsonb_agg(d.share || case when d.share ? 'positions' then jsonb_build_object('positions', coalesce(
                      (select jsonb_agg(p.pos order by p.n) from position p where p.department_n = d.n), '[]'::jsonb)) else '{}'::jsonb end
                      order by d.n)
               from department d))
         || case when (p_split->>'fullView')::boolean then jsonb_build_object(
              'contractValue', p_figures->'contractValue', 'commissionableRevenue', p_figures->'commissionableRevenue',
              'commissionPool', p_figures->'commissionPool',
              'salesShareAmount', t.amount, 'unattributedSalesAmount', greatest(0, t.amount - sales.amount))
            else '{}'::jsonb end
    from sales
   cross join (select (max(d.share->>'amount') filter (where (d.share->>'isSales')::boolean))::numeric as amount from department d) t;
$$;
revoke all on function public._commission_split_as_approved(jsonb, jsonb, uuid) from public, anon, authenticated;

-- Everything about one SOR's commission, for one viewer.
create or replace function public.commission_sor_view(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor public.sales_opportunities;
  v_line commission_release_lines;
  v_settled boolean;
  v_figures jsonb;
  v_typed boolean;
  v_split jsonb;
  v_mine numeric;
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  select l.* into v_line from commission_release_lines l
   where l.opportunity_id = v_sor.id and l.status = 'in_release';
  v_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_line.release_id), false);
  -- What Management typed on a Draft can still change: the full view only.
  v_typed := v_settled or public._commission_full_view(v_viewer);
  if v_line.id is not null then
    v_figures := public._commission_release_line_copy(v_line);
  end if;

  -- No Commission Rate for its day: there is no split to show.
  if public._commission_sor_pool(v_sor, coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) is not null then
    v_split := public.commission_sor_breakdown(v_sor.id);
    if v_line.approved_figures is not null then
      v_split := public._commission_split_as_approved(v_split, v_line.approved_figures, v_viewer);
    end if;

    with share as (
      select s.share, s.n, 0 as d, 0::bigint as p from jsonb_array_elements(v_split->'salesRoleShares') with ordinality as s(share, n)
      union all
      select h.share, h.n, d.n, p.n
        from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n)
       cross join lateral jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n)
       cross join lateral jsonb_array_elements(p.pos->'holders') with ordinality as h(share, n)
    ), seen as (
      -- An amount in the breakdown is a share this viewer may see.
      select share.d, share.p, share.n, share.share || case when share.share ? 'amount'
               then public._commission_share_cuts(person.figures, (share.share->>'amount')::numeric, v_typed) else '{}'::jsonb end as share
        from share
        left join lateral (select f as figures from jsonb_array_elements(v_figures->'people') f
                            where f->'employee'->>'id' = share.share->'employee'->>'id') person on true
    )
    -- The duplicates of these shares are left out, so no amount is here twice.
    select (v_split - 'positionShares' - 'teamShares') || jsonb_build_object(
             'salesRoleShares', coalesce((select jsonb_agg(share order by n) from seen where d = 0), '[]'::jsonb),
             'departmentShares', (
               select jsonb_agg(d.share || jsonb_build_object('key', (select c.key from commission_departments c where c.name = d.share->>'name'))
                        || case when d.share ? 'positions' then jsonb_build_object('positions', (
                             select coalesce(jsonb_agg(p.pos || jsonb_build_object('holders', coalesce(
                                      (select jsonb_agg(share order by n) from seen where seen.d = d.n and seen.p = p.n), '[]'::jsonb)) order by p.n), '[]'::jsonb)
                               from jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n))) else '{}'::jsonb end
                        order by d.n)
                 from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n))),
           (select sum((share->>'amount')::numeric) from seen where share->'employee'->>'id' = v_viewer::text)
      into v_split, v_mine;
  end if;

  return jsonb_build_object(
    'opportunityId', v_sor.id,
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null),
    'schedule', public._commission_sor_release(v_sor),
    -- Whether the amounts are fixed: its release is Approved or Released.
    'settled', v_settled,
    -- Whether they come from the line's fixed copy, which a later change of a rate or holder does not move.
    'fixed', v_line.approved_figures is not null,
    'conditions', public._commission_sor_conditions(v_sor, v_viewer,
      public._commission_sees_releases(v_viewer) or public.sor_access_level(v_sor.id) in ('full', 'participant')),
    'split', v_split,
    -- Everything they get on this SOR, over all their shares; null with none.
    'mine', case when v_mine is not null then jsonb_build_object('amount', round(v_mine, 2)) || public._commission_share_cuts(
      (select f from jsonb_array_elements(v_figures->'people') f where f->'employee'->>'id' = v_viewer::text), v_mine, v_typed) end)
    -- The Deal Team types it in while it is blank (after that, a Super Admin only).
    || case when v_sor.contract_date is null then jsonb_build_object('contractDateBy', jsonb_build_object(
         'dealOwner', (select e.name from employees e where e.id = v_sor.deal_owner_id),
         'canFill', public.sor_access_level(v_sor.id) = 'full' and coalesce(public.sor_can_edit_opportunity(v_sor.id), false))) else '{}'::jsonb end;
end;
$$;
revoke all on function public.commission_sor_view(uuid) from public, anon;
grant execute on function public.commission_sor_view(uuid) to authenticated;
