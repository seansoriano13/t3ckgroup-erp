-- #1618 (spec #1605): each person's commission page with a task summary; Position Holders on the
-- Commission Dashboard's People list; and a release line's people rounded to the centavo, as their cards are.

-- ---------------------------------------------------------------------------
-- A release line's figures (#1615), with each person's amounts to the centavo
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_line_figures(p_line_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_sor sales_opportunities;
  v_on date;
  v_entry jsonb;
  v_identity jsonb;
  v_people jsonb;
  v_pool numeric;
  v_total numeric;
  v_release numeric;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
  select * into v_sor from sales_opportunities where id = v_line.opportunity_id;
  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_identity := jsonb_build_object(
    'opportunityId', v_sor.id,
    'sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no),
    'projectTitle', v_sor.project_title,
    'clientName', v_sor.client_name,
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null));
  v_entry := public._commission_sor_entry(v_sor, v_on, null, true);
  if v_entry is null then
    return v_identity || jsonb_build_object('unrated', true, 'people', '[]'::jsonb);
  end if;
  v_pool := (v_entry->>'commissionPool')::numeric;

  with part as (
    select (s->'employee'->>'id')::uuid as employee_id, 1 as n,
           jsonb_build_object('role', s->>'role', 'percent', (s->>'percent')::numeric,
                              'amount', (s->>'amount')::numeric) as part,
           (s->>'amount')::numeric as amount
      from jsonb_array_elements(v_entry->'salesRoleShares') as s
    union all
    select h.employee_id, 2,
           jsonb_build_object('department', d.name, 'positionId', p.id, 'position', p.name,
                              'positionPercent', p.allocation_percent, 'percent', h.percent, 'amount', a.amount),
           a.amount
      from public._commission_sor_holders(v_sor.id) h
      join commission_positions p on p.id = h.position_id
      join commission_departments d on d.id = p.department_id
      join lateral (
        select v_pool * ((s->>'allocationPercent')::numeric / 100) * (p.allocation_percent / 100) * (h.percent / 100) as amount
          from jsonb_array_elements(v_entry->'departmentShares') as s
         where s->>'name' = d.name) a on true
  ), person as (
    select employee_id, jsonb_agg(part order by n, part->>'role', part->>'position') as parts, sum(amount) as amount
      from part group by employee_id
    union all
    -- Adjusted, then left the SOR: still listed, so the adjustment can be seen and removed.
    select x.employee_id, '[]'::jsonb, 0
      from commission_release_adjustments x
     where x.line_id = v_line.id and not exists (select 1 from part where part.employee_id = x.employee_id)
  ), figured as (
    select p.*, e.name, e.avatar_path,
           -- To the centavo, per person per line, as their card shows them.
           round(p.amount, 2) as shown,
           round(p.amount * (1 - coalesce(x.percent, 0) / 100), 2) as adjusted,
           case when x.line_id is not null then jsonb_build_object(
             'percent', x.percent, 'reason', x.reason, 'at', x.set_at,
             'by', (select jsonb_build_object('id', b.id, 'name', b.name) from employees b where b.id = x.set_by))
           end as adjustment
      from person p
      join employees e on e.id = p.employee_id
      left join commission_release_adjustments x on x.line_id = v_line.id and x.employee_id = p.employee_id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employee', jsonb_build_object('id', employee_id, 'name', name, 'avatar_path', avatar_path),
             'parts', parts, 'amount', shown, 'adjustment', adjustment, 'releaseAmount', adjusted)
           order by name, employee_id), '[]'::jsonb),
         coalesce(sum(shown), 0),
         coalesce(sum(adjusted), 0)
    into v_people, v_total, v_release
    from figured;

  return v_identity || jsonb_build_object(
    'projectType', v_entry->'projectType',
    'rateAsOfDate', v_on,
    'rates', v_entry->'rates',
    'contractValue', v_entry->'contractValue',
    'commissionableRevenue', v_entry->'commissionableRevenue',
    'commissionPool', v_pool,
    'departmentShares', v_entry->'departmentShares',
    'usesOwnDepartments', v_entry->'usesOwnDepartments',
    'usesOwnHolders', v_entry->'usesOwnHolders',
    'people', v_people,
    'releaseAmount', v_release,
    'keptByCompany', v_total - v_release,
    -- Unfilled Sales roles, Positions with no holder and the Department Reserve Fund. The remainder of
    -- the pool, so that released + kept + not assigned is the pool to the centavo.
    'unassignedAmount', round(v_pool, 2) - v_total);
end;
$$;

-- ---------------------------------------------------------------------------
-- The Commission Dashboard (#1613), with Position Holders on the People list
-- ---------------------------------------------------------------------------
create or replace function public.commission_dashboard(
  p_scope text default 'REALIZED',
  p_start date default null,
  p_end date default null
)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_ledger jsonb;
  v_unrated jsonb;
  v_won integer;
  v_departments jsonb;
  v_people jsonb;
  v_result jsonb;
  v_value numeric;
  v_revenue numeric;
  v_pool numeric;
  v_sales numeric;
begin
  if v_viewer is null then
    raise exception 'commission_dashboard: not signed in' using errcode = '42501';
  end if;
  if p_scope is null or p_scope not in ('ALL', 'REALIZED', 'FORECAST') then
    raise exception 'commission_dashboard: % isn''t a scope', coalesce(p_scope, 'null') using errcode = '22023';
  end if;
  v_full := public._commission_full_view(v_viewer);

  -- The Positions the caller can have a share through.
  with company_or_own as (
    select h.position_id, bool_or(h.opportunity_id is null) as company
      from commission_position_holders h
      join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
      join commission_departments d on d.id = p.department_id
       and not coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
      join employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
     where h.employee_id = v_viewer
     group by h.position_id
  ), picked as materialized (
    -- Materialized: each SOR is priced once. Inlined, the entry would be worked out for every use of it.
    select o.id, o.contract_date, o.created_at, o.project_title,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_code,
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_viewer, v_full) as entry
      from sales_opportunities o
     where o.is_deleted is not true
       and o.is_scratch = false
       and o.is_retail = false
       and (v_full
            or (v_viewer in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
                and exists (select 1 from public._commission_sor_shares(o) s where s.employee_id = v_viewer))
            -- A Position Holder: company-wide unless the SOR has its own holders of that Position,
            -- or named on the SOR's own set.
            or o.id in (select h.opportunity_id from commission_position_holders h
                         where h.employee_id = v_viewer and h.opportunity_id is not null
                           and h.position_id in (select p.position_id from company_or_own p))
            or exists (select 1 from company_or_own p
                        where p.company
                          and not exists (select 1 from commission_position_holders own
                                           where own.opportunity_id = o.id and own.position_id = p.position_id)))
       and not public._commission_is_lost(o)
       and (p_scope <> 'REALIZED' or o.contract_date is not null)
       and (p_scope <> 'FORECAST' or (o.contract_date is null and not public._commission_is_past_won(o)))
       and (p_start is null or coalesce(o.contract_date, (o.created_at at time zone 'Asia/Manila')::date, p_start) >= p_start)
       and (p_end is null or coalesce(o.contract_date, (o.created_at at time zone 'Asia/Manila')::date, p_end) <= p_end)
  )
  select
    coalesce(jsonb_agg(entry order by contract_date desc nulls last, created_at desc, id) filter (where entry is not null), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object('id', id, 'sorCode', sor_code, 'projectTitle', project_title, 'contractDate', contract_date)
                       order by contract_date desc nulls last, created_at desc, id) filter (where entry is null), '[]'::jsonb),
    count(*) filter (where entry is not null and contract_date is not null)
    into v_ledger, v_unrated, v_won
    from picked;

  -- One row per person and SOR. Only shares that carry an amount: all of them for the full view,
  -- the caller's own otherwise.
  -- Sales shares carry a role; Position Holder shares do not. The company holders are read once: only
  -- an SOR with its own holders is asked for its set.
  with company_holders as materialized (
    select * from public._commission_sor_holders(null) where v_full
  ), share as (
    select (s->'employee'->>'id')::uuid as employee_id,
           s->'employee'->>'name' as name,
           s->'employee'->>'avatar_path' as avatar_path,
           s->>'role' as role,
           (s->>'amount')::numeric as amount,
           d->>'id' as sor_id,
           d->>'contractDate' is not null as won,
           (d->>'contractValue')::numeric as value
      from jsonb_array_elements(v_ledger) as d, jsonb_array_elements(d->'salesRoleShares') as s
     where s ? 'amount'
    union all
    -- The caller's own Position Holder shares come with each SOR; the full view takes every holder's.
    select (s->'employee'->>'id')::uuid, s->'employee'->>'name', s->'employee'->>'avatar_path', null,
           (s->>'amount')::numeric, d->>'id', d->>'contractDate' is not null, (d->>'contractValue')::numeric
      from jsonb_array_elements(v_ledger) as d, jsonb_array_elements(d->'positionShares') as s
     where not v_full
    union all
    select e.id, e.name, e.avatar_path, null,
           (d->>'commissionPool')::numeric * (x.percent / 100) * (p.allocation_percent / 100) * (h.percent / 100),
           d->>'id', d->>'contractDate' is not null, (d->>'contractValue')::numeric
      from jsonb_array_elements(v_ledger) as d
     cross join lateral (
            select c.* from company_holders c where not (d->>'usesOwnHolders')::boolean
            union all
            select o.* from public._commission_sor_holders((d->>'id')::uuid) as o where (d->>'usesOwnHolders')::boolean
          ) as h
      join employees e on e.id = h.employee_id
      join commission_positions p on p.id = h.position_id
      join commission_departments c on c.id = p.department_id
     cross join lateral (select (a->>'allocationPercent')::numeric as percent
                           from jsonb_array_elements(d->'departmentShares') as a
                          where a->>'name' = c.name) as x
     where v_full
  ), per_sor as (
    select employee_id, name, avatar_path, sor_id, won, value, sum(amount) as amount,
           coalesce(sum(amount) filter (where role is not null), 0) as sales
      from share group by employee_id, name, avatar_path, sor_id, won, value
  ), per_role as (
    select employee_id, role, sum(amount) as amount from share where role is not null group by employee_id, role
  ), person as (
    select p.employee_id, p.name, p.avatar_path,
           count(*) filter (where p.won) as won_count, count(*) as deal_count,
           sum(p.value) as value, sum(p.amount) as amount, sum(p.sales) as sales, jsonb_agg(p.sor_id) as sor_ids
      from per_sor p group by p.employee_id, p.name, p.avatar_path
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employeeId', p.employee_id, 'name', p.name, 'avatarPath', p.avatar_path,
             'wonDealsCount', p.won_count, 'totalDealsCount', p.deal_count,
             'totalCommissionShare', p.amount,
             'salesCommissionShare', p.sales,
             'roleBreakdown', jsonb_build_object('deal_owner', 0, 'supporting_salesperson', 0, 'closing_salesperson', 0, 'sales_director', 0)
               || coalesce((select jsonb_object_agg(r.role, r.amount) from per_role r where r.employee_id = p.employee_id), '{}'::jsonb),
             'dealIds', p.sor_ids)
           || case when v_full then jsonb_build_object('totalContractValue', p.value) else '{}'::jsonb end
           order by p.amount desc, p.name), '[]'::jsonb)
    into v_people
    from person p;

  -- The Department totals: each Department's share of every SOR's pool, or its percentage alone.
  select coalesce(jsonb_agg(
           jsonb_build_object('name', c.name, 'allocationPercent', c.allocation_percent,
                              'isSales', coalesce(c.key = 'sales' or lower(c.name) = 'sales', false))
           || case when v_full then jsonb_build_object('amount', (
                select coalesce(sum((s->>'amount')::numeric), 0)
                  from jsonb_array_elements(v_ledger) as d, jsonb_array_elements(d->'departmentShares') as s
                 where s->>'name' = c.name)) else '{}'::jsonb end
           order by c.name), '[]'::jsonb)
    into v_departments
    from commission_departments c;

  v_result := jsonb_build_object(
    'fullView', v_full,
    'totalDealsCount', jsonb_array_length(v_ledger),
    'wonDealsCount', v_won,
    'departmentTotals', v_departments,
    'salesEmployees', v_people,
    'dealLedger', v_ledger,
    'unratedDeals', v_unrated);

  if v_full then
    select coalesce(sum((d->>'contractValue')::numeric), 0),
           coalesce(sum((d->>'commissionableRevenue')::numeric), 0),
           coalesce(sum((d->>'commissionPool')::numeric), 0)
      into v_value, v_revenue, v_pool
      from jsonb_array_elements(v_ledger) as d;
    select coalesce(sum((s->>'amount')::numeric), 0) into v_sales
      from jsonb_array_elements(v_departments) as s
     where (s->>'isSales')::boolean;
    v_result := v_result || jsonb_build_object(
      'totalContractValue', v_value,
      'totalCommissionableRevenue', v_revenue,
      'totalCommissionPool', v_pool,
      'salesDeptTotal', v_sales,
      'otherDeptsTotal', v_pool - v_sales);
  end if;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- The person page. Only that person's amounts go in it, whoever asks.
-- ---------------------------------------------------------------------------
-- Whose page the caller asked for: their own, or anyone's for the full view.
create or replace function public._commission_page_person(p_viewer uuid, p_employee_id uuid)
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_person uuid := coalesce(p_employee_id, p_viewer);
begin
  if not exists (select 1 from employees e where e.id = p_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> p_viewer and not public._commission_full_view(p_viewer)) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  if not exists (select 1 from employees e where e.id = v_person) then
    raise exception 'That person was not found.' using errcode = 'P0002';
  end if;
  return v_person;
end;
$$;

-- The SORs a person may have a share on: a Sales role, or a Position they hold (company-wide unless the
-- SOR has its own holders of it, or named on the SOR's own set). The dashboard picks its SORs the same way.
create or replace function public._commission_person_sors(p_employee_id uuid)
returns setof public.sales_opportunities
language sql
security definer
stable
set search_path = public
as $$
  with held as (
    select h.opportunity_id, h.position_id
      from commission_position_holders h
     where h.employee_id = p_employee_id
  )
  select o.*
    from sales_opportunities o
   where o.is_deleted is not true
     and o.is_scratch = false
     and o.is_retail = false
     and (p_employee_id in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
          or o.id in (select opportunity_id from held where opportunity_id is not null)
          or exists (select 1 from held h
                      where h.opportunity_id is null
                        and not exists (select 1 from commission_position_holders own
                                         where own.opportunity_id = o.id and own.position_id = h.position_id)))
     and not public._commission_is_lost(o);
$$;

create or replace function public.commission_person(p_employee_id uuid default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := public._commission_page_person(v_viewer, p_employee_id);
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_realized jsonb;
  v_projected jsonb;
  v_unrated jsonb;
  v_releases jsonb;
begin
  with picked as materialized (
    select o.id, o.contract_date, o.created_at, o.project_title, o.client_name,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_code,
           -- Realized and Projected as the Commission Dashboard splits them.
           case when o.contract_date is not null then 'realized'
                when not public._commission_is_past_won(o) then 'projected' end as scope,
           -- Priced as that person's own normal view: no other amount comes back.
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_person, false) as entry
      from public._commission_person_sors(v_person) o
  ), share as (
    select p.*, mine.parts, mine.amount
      from picked p
      left join lateral (
        select jsonb_agg(x.part - 'employee' - 'amount' order by x.n, x.part->>'role', x.part->>'position') as parts,
               round(sum((x.part->>'amount')::numeric), 2) as amount
          from (select 1 as n, s as part from jsonb_array_elements(p.entry->'salesRoleShares') as s
                 where s->'employee'->>'id' = v_person::text
                union all
                select 2, s from jsonb_array_elements(p.entry->'positionShares') as s) x) mine on true
     where p.scope is not null and (p.entry is null or mine.parts is not null)
  ), row as (
    select scope, entry is null as unrated, contract_date, created_at, id,
           jsonb_build_object('id', id, 'sorCode', sor_code, 'projectTitle', project_title,
                              'clientName', client_name, 'contractDate', contract_date)
           || case when entry is null then '{}'::jsonb
                   else jsonb_build_object('parts', parts, 'amount', amount) end as body
      from share
  )
  select coalesce(jsonb_agg(body order by contract_date desc nulls last, created_at desc, id)
                    filter (where scope = 'realized' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id)
                    filter (where scope = 'projected' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id) filter (where unrated), '[]'::jsonb)
    into v_realized, v_projected, v_unrated
    from row;

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'year', r.year)
                            order by r.released_on desc, r.released_at desc), '[]'::jsonb)
    into v_releases
    from commission_releases r
   where r.status = 'released'
     and exists (select 1 from public._commission_release_amounts(r.id) a
                  where a.employee_id = v_person and a.total > 0);

  return jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'fullView', public._commission_full_view(v_viewer),
    'realized', v_realized,
    'projected', v_projected,
    'unrated', v_unrated,
    'releases', v_releases);
end;
$$;

-- ---------------------------------------------------------------------------
-- The task summary: numbers only, for information. It reads no commission table but the releases' dates.
--
-- A task or Group Task falls in the period of its due date (Manila day), or of the day it was made when
-- it has none. Cancelled and converted ones are left out; ungraded ones are counted but not averaged.
-- On time: sent for evaluation on or before the due date. Those with no due date, those with no record
-- of when they were sent, and those still open and not yet due are not in that count.
--
-- With no end date, the period is the current Commission Release's coverage (the one not yet Released,
-- else the latest), else the policy period containing today. A period with no start runs from the first.
-- ---------------------------------------------------------------------------
create or replace function public.commission_task_summary(
  p_employee_id uuid default null,
  p_start date default null,
  p_end date default null
)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := public._commission_page_person(v_viewer, p_employee_id);
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_default boolean := p_end is null;
  v_start date := p_start;
  v_end date := p_end;
  v_release jsonb;
  v_year integer;
  v_tasks jsonb;
  v_groups jsonb;
begin
  if v_default then
    select r.coverage_start, r.coverage_end, jsonb_build_object('kind', r.kind, 'year', r.year)
      into v_start, v_end, v_release
      from commission_releases r
     order by (r.status <> 'released') desc, r.coverage_end desc, r.created_at desc
     limit 1;
    if v_end is null then
      v_year := extract(year from v_today);
      if extract(month from v_today) between 4 and 9 then
        v_start := make_date(v_year, 4, 1);
        v_end := make_date(v_year, 9, 30);
      else
        if extract(month from v_today) < 4 then v_year := v_year - 1; end if;
        v_start := make_date(v_year, 10, 1);
        v_end := make_date(v_year + 1, 3, 31);
      end if;
    end if;
  elsif v_start > v_end then
    raise exception 'The period starts after it ends.' using errcode = '22023';
  end if;

  select jsonb_build_object(
           'count', count(*),
           'graded', count(*) filter (where t.grade > 0),
           'averageGrade', round(avg(t.grade) filter (where t.grade > 0), 2))
    into v_tasks
    from tasks t
    cross join lateral (select (coalesce(t.end_at, t.created_at) at time zone 'Asia/Manila')::date as day) d
   where t.logged_by = v_person
     and t.converted_to_group_task_id is null
     -- A cancelled task is kept as CANCELLED, or as DELETED with its reason.
     and coalesce(t.status, '') not in ('CANCELLED', 'DELETED')
     and (v_start is null or d.day >= v_start) and d.day <= v_end;

  with mine as (
    select c.status, c.awaiting_evaluation_at,
           (c.due_date at time zone 'Asia/Manila')::date as due,
           (coalesce(c.due_date, c.created_at) at time zone 'Asia/Manila')::date as day,
           c.status in ('AWAITING_EVALUATION', 'HR_PENDING', 'HR_VERIFIED') as sent,
           (select max(m.grade) from committee_task_members m
             where m.committee_task_id = c.id and m.employee_id = v_person and m.grade > 0) as grade
      from committee_tasks c
     where c.status <> 'CANCELLED'
       and exists (select 1 from committee_task_members m where m.committee_task_id = c.id and m.employee_id = v_person)
  ), timed as (
    select grade,
           due is null as no_due,
           due is not null and sent and awaiting_evaluation_at is null as no_record,
           -- A send-back leaves the old stamp, so only one that is sent now counts as sent.
           due is not null and ((sent and awaiting_evaluation_at is not null)
                                or (not sent and status <> 'ON_HOLD' and due < v_today)) as counted,
           sent and (awaiting_evaluation_at at time zone 'Asia/Manila')::date <= due as on_time
      from mine
     where (v_start is null or day >= v_start) and day <= v_end
  )
  select jsonb_build_object(
           'count', count(*),
           'graded', count(grade),
           'averageGrade', round(avg(grade), 2),
           'onTime', count(*) filter (where counted and on_time),
           'dueCount', count(*) filter (where counted),
           'noDueDate', count(*) filter (where no_due),
           'noRecord', count(*) filter (where no_record))
    into v_groups
    from timed;

  return jsonb_build_object(
    'start', v_start, 'end', v_end, 'isDefault', v_default, 'release', v_release,
    'tasks', v_tasks, 'groupTasks', v_groups);
end;
$$;

revoke all on function public._commission_page_person(uuid, uuid) from public, anon, authenticated;
revoke all on function public._commission_person_sors(uuid) from public, anon, authenticated;
revoke all on function public.commission_person(uuid) from public, anon;
revoke all on function public.commission_task_summary(uuid, date, date) from public, anon;
grant execute on function public.commission_person(uuid) to authenticated;
grant execute on function public.commission_task_summary(uuid, date, date) to authenticated;
