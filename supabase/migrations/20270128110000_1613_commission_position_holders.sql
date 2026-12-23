-- #1613 (spec #1605): Position Holders, and per-SOR overrides of the Department Allocation and of the
-- holders. Every holder's share is worked out and masked by the same functions as Sales shares (#1612).

-- ---------------------------------------------------------------------------
-- Tables. Everyone signed in reads names and percentages; only the functions below write.
-- ---------------------------------------------------------------------------
-- opportunity_id null = the company set; otherwise that SOR's own holders of the Position.
create table if not exists public.commission_position_holders (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid references public.sales_opportunities (id) on delete cascade,
  position_id uuid not null references public.commission_positions (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  percent numeric(6,3) check (percent >= 0 and percent <= 100),
  created_at timestamptz not null default now()
);
create unique index if not exists commission_position_holders_company_key
  on public.commission_position_holders (position_id, employee_id) where opportunity_id is null;
create unique index if not exists commission_position_holders_sor_key
  on public.commission_position_holders (opportunity_id, position_id, employee_id) where opportunity_id is not null;
create index if not exists commission_position_holders_employee_idx on public.commission_position_holders (employee_id);

create table if not exists public.commission_sor_departments (
  opportunity_id uuid not null references public.sales_opportunities (id) on delete cascade,
  department_id uuid not null references public.commission_departments (id) on delete cascade,
  percent numeric(6,3) not null check (percent >= 0 and percent <= 100),
  primary key (opportunity_id, department_id)
);

-- History of both (ADR 0061). Names and percentages only, never a peso amount.
create table if not exists public.commission_change_log (
  id uuid primary key default gen_random_uuid(),
  subject text not null check (subject in ('position_holders', 'sor_departments')),
  opportunity_id uuid references public.sales_opportunities (id) on delete cascade,
  position_id uuid,
  label text not null,
  old_value jsonb not null,
  new_value jsonb not null,
  actor_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists commission_change_log_sor_idx on public.commission_change_log (opportunity_id, created_at desc);

alter table public.commission_position_holders enable row level security;
alter table public.commission_sor_departments enable row level security;
alter table public.commission_change_log enable row level security;

revoke all on public.commission_position_holders, public.commission_sor_departments, public.commission_change_log
  from public, anon, authenticated;
grant select on public.commission_position_holders, public.commission_sor_departments, public.commission_change_log
  to authenticated;

drop policy if exists commission_position_holders_read on public.commission_position_holders;
create policy commission_position_holders_read on public.commission_position_holders
  for select to authenticated using (true);
drop policy if exists commission_sor_departments_read on public.commission_sor_departments;
create policy commission_sor_departments_read on public.commission_sor_departments
  for select to authenticated using (true);
drop policy if exists commission_change_log_read on public.commission_change_log;
create policy commission_change_log_read on public.commission_change_log
  for select to authenticated using (public.commission_full_view());

-- ---------------------------------------------------------------------------
-- Who holds what on one SOR
-- ---------------------------------------------------------------------------
-- The Department Reserve Fund is a fund, matched by name: it never has a holder.
create or replace function public._commission_is_fund(p_name text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(btrim(p_name)) = 'department reserve fund';
$$;

-- The holders in force on one SOR, each with their percentage of the Position: the SOR's own holders
-- of a Position where it has any, the company holders otherwise. Without typed percentages they split
-- evenly. A deleted employee gets nothing; Sales Positions and the fund have no holders.
create or replace function public._commission_sor_holders(p_opportunity_id uuid)
returns table (position_id uuid, employee_id uuid, percent numeric)
language plpgsql
security definer
stable
set search_path = public
as $$
#variable_conflict use_column
begin
  return query
  select h.position_id, h.employee_id,
         coalesce(h.percent, 100.0 / count(*) over (partition by h.position_id))
    from commission_position_holders h
    join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
    join commission_departments d on d.id = p.department_id
     and not coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
    join employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
   where case
           when exists (select 1 from commission_position_holders own
                         where own.opportunity_id = p_opportunity_id and own.position_id = h.position_id)
             then h.opportunity_id = p_opportunity_id
           else h.opportunity_id is null
         end;
end;
$$;

-- One Department's Positions on one SOR. p_amount is the Department's share of the pool; no amount of
-- it is served without p_full except the viewer's own.
create or replace function public._commission_department_positions(
  p_opportunity_id uuid,
  p_department_id uuid,
  p_amount numeric,
  p_viewer uuid,
  p_full boolean
)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with held as (
    select h.position_id, h.percent, e.id, e.name, e.avatar_path
      from public._commission_sor_holders(p_opportunity_id) h
      join employees e on e.id = h.employee_id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', p.id, 'name', p.name, 'allocationPercent', p.allocation_percent,
             'isFund', public._commission_is_fund(p.name),
             'ownSet', exists (select 1 from commission_position_holders own
                                where own.opportunity_id = p_opportunity_id and own.position_id = p.id),
             'unattributedPercent',
               case when public._commission_is_fund(p.name) then 0
                    -- Within 0.01 of 100 is all of it: three even thirds, or typed thirds.
                    when 100 - t.given <= 0.01 then 0 else 100 - t.given end,
             'holders', (
               select coalesce(jsonb_agg(
                        jsonb_build_object('percent', h.percent,
                                           'employee', jsonb_build_object('id', h.id, 'name', h.name, 'avatar_path', h.avatar_path))
                        || case when p_full or h.id = p_viewer then jsonb_build_object(
                             'amount', p_amount * (p.allocation_percent / 100) * (h.percent / 100)) else '{}'::jsonb end
                        order by h.name, h.id), '[]'::jsonb)
                 from held h where h.position_id = p.id))
           || case when p_full then jsonb_build_object('amount', p_amount * (p.allocation_percent / 100)) else '{}'::jsonb end
           order by p.name), '[]'::jsonb)
    from commission_positions p
    cross join lateral (select coalesce(sum(h.percent), 0) as given from held h where h.position_id = p.id) t
   where p.department_id = p_department_id;
$$;

-- The Commission Pool of one SOR, for the functions that cut it further. Never served as it is.
create or replace function public._commission_sor_pool(p_sor public.sales_opportunities, p_on date)
returns numeric
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(p_sor.expected_value, 0)
         / (1 + public._commission_rate('VAT', p_on) / 100)
         * (1 - public._commission_rate('WITHHOLDING', p_on) / 100)
         * (public._commission_rate('POOL', p_on) / 100);
$$;

create or replace function public._commission_can_override(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from employees e
    where e.id = p_employee_id
      and not coalesce(e.is_deleted, false)
      and (exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin'))
           or public._ipas_on_list('commission_management', e.id))
  );
$$;

-- ---------------------------------------------------------------------------
-- The figures (#1612's functions, now with holders and overrides)
-- ---------------------------------------------------------------------------
create or replace function public._commission_sor_entry(
  p_sor public.sales_opportunities,
  p_on date,
  p_viewer uuid,
  p_full boolean
)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_vat numeric := public._commission_rate('VAT', p_on);
  v_wht numeric := public._commission_rate('WITHHOLDING', p_on);
  v_pool_rate numeric := public._commission_rate('POOL', p_on);
  v_value numeric := coalesce(p_sor.expected_value, 0);
  v_revenue numeric;
  v_pool numeric;
  v_sales_percent numeric;
  v_sales numeric;
  v_departments jsonb;
  v_shares jsonb;
  v_attributed numeric;
  v_attributed_percent numeric;
  v_people jsonb;
  v_entry jsonb;
  v_own_departments boolean;
  v_own_holders boolean;
  v_position_shares jsonb;
begin
  if v_vat is null or v_wht is null or v_pool_rate is null then
    return null;
  end if;
  v_revenue := v_value / (1 + v_vat / 100) * (1 - v_wht / 100);
  v_pool := v_revenue * (v_pool_rate / 100);

  v_own_departments := exists (select 1 from commission_sor_departments where opportunity_id = p_sor.id);
  v_own_holders := exists (select 1 from commission_position_holders where opportunity_id = p_sor.id);

  -- The SOR's own Department Allocation, where it has one.
  with department as (
    select d.name, coalesce(d.key = 'sales' or lower(d.name) = 'sales', false) as is_sales,
           case when v_own_departments then coalesce(o.percent, 0) else d.allocation_percent end as percent
      from commission_departments d
      left join commission_sor_departments o on o.department_id = d.id and o.opportunity_id = p_sor.id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object('name', name, 'allocationPercent', percent, 'isSales', is_sales)
           || case when p_full then jsonb_build_object('amount', v_pool * (percent / 100)) else '{}'::jsonb end
           order by name), '[]'::jsonb),
         (array_agg(percent order by name) filter (where is_sales))[1]
    into v_departments, v_sales_percent
    from department;
  v_sales := v_pool * (coalesce(v_sales_percent, 0) / 100);

  select coalesce(jsonb_agg(
           jsonb_build_object('role', s.role, 'percent', s.percent,
                              'employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path))
           || case when p_full or s.employee_id = p_viewer
                   then jsonb_build_object('amount', v_sales * (s.percent / 100)) else '{}'::jsonb end
           order by s.role_order), '[]'::jsonb),
         coalesce(sum(v_sales * (s.percent / 100)), 0),
         coalesce(sum(s.percent), 0)
    into v_shares, v_attributed, v_attributed_percent
    from public._commission_sor_shares(p_sor) s
    join employees e on e.id = s.employee_id;

  select jsonb_object_agg(x.k, case when e.id is not null
           then jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path) end)
    into v_people
    from (values ('dealOwner', p_sor.deal_owner_id), ('closingSales', p_sor.closing_sales_id),
                 ('support1', p_sor.support_sales_1_id), ('support2', p_sor.support_sales_2_id),
                 ('salesDirector', p_sor.sales_director_id)) as x(k, id)
    left join employees e on e.id = x.id;

  -- The viewer's own Position Holder shares. Everyone's are on the SOR's commission view.
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'department', d.name, 'position', p.name, 'positionPercent', p.allocation_percent, 'percent', h.percent,
             'employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path),
             'amount', v_pool
               * (case when v_own_departments then coalesce(o.percent, 0) else d.allocation_percent end / 100)
               * (p.allocation_percent / 100) * (h.percent / 100))
           order by d.name, p.name), '[]'::jsonb)
    into v_position_shares
    from public._commission_sor_holders(p_sor.id) h
    join employees e on e.id = h.employee_id
    join commission_positions p on p.id = h.position_id
    join commission_departments d on d.id = p.department_id
    left join commission_sor_departments o on o.department_id = d.id and o.opportunity_id = p_sor.id
   where h.employee_id = p_viewer
     -- Most viewers hold nothing: don't work out the SOR's holders for them.
     and exists (select 1 from commission_position_holders mine where mine.employee_id = p_viewer);

  v_entry := jsonb_build_object(
    'id', p_sor.id,
    'opportunityNo', p_sor.opportunity_no,
    'sorCode', coalesce(p_sor.sor_code, 'SOR-' || p_sor.serial_no),
    'projectTitle', p_sor.project_title,
    'clientName', p_sor.client_name,
    'status', p_sor.status,
    'saleTypeId', p_sor.sale_type_id,
    'flowStageId', p_sor.flow_stage_id,
    'projectType', p_sor.project_type,
    'contractDate', p_sor.contract_date,
    'createdAt', p_sor.created_at,
    'rates', jsonb_build_object('vatPercent', v_vat, 'withholdingPercent', v_wht, 'poolPercent', v_pool_rate),
    'departmentShares', v_departments,
    'salesRoleShares', v_shares,
    'positionShares', v_position_shares,
    'usesOwnDepartments', v_own_departments,
    'usesOwnHolders', v_own_holders,
    'unattributedSalesPercent', greatest(0, 100 - v_attributed_percent),
    'hasMissingParticipants', p_sor.deal_owner_id is null or p_sor.sales_director_id is null
      or (coalesce(p_sor.project_type, 'SSP') = 'STRATEGIC' and p_sor.closing_sales_id is null),
    'participants', v_people
  );

  if p_full then
    v_entry := v_entry || jsonb_build_object(
      'contractValue', v_value,
      'commissionableRevenue', v_revenue,
      'commissionPool', v_pool,
      'salesShareAmount', v_sales,
      'unattributedSalesAmount', greatest(0, v_sales - v_attributed));
  end if;
  return v_entry;
end;
$$;

create or replace function public.commission_sor_breakdown(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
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
  -- Without the full view: only someone who can open the SOR, or has a share on it.
  if not v_full
     and coalesce(public.sor_access_level(p_opportunity_id), 'none') not in ('full', 'participant')
     and not exists (select 1 from public._commission_sor_shares(v_sor) s where s.employee_id = v_viewer)
     and not exists (select 1 from public._commission_sor_holders(v_sor.id) h where h.employee_id = v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_entry := public._commission_sor_entry(v_sor, v_on, v_viewer, v_full);
  if v_entry is null then
    raise exception 'No effective Commission Rate found as of %.', v_on using errcode = 'P0002';
  end if;
  -- Each Department's Positions and holders, with the pool share they are cut from.
  select v_entry || jsonb_build_object('departmentShares', coalesce(jsonb_agg(
           s.share || case when (s.share->>'isSales')::boolean then '{}'::jsonb else jsonb_build_object(
             'positions', public._commission_department_positions(
               v_sor.id, d.id,
               coalesce((s.share->>'amount')::numeric, public._commission_sor_pool(v_sor, v_on)
                 * ((s.share->>'allocationPercent')::numeric / 100)),
               v_viewer, v_full)) end
           order by s.n), '[]'::jsonb))
    into v_entry
    from jsonb_array_elements(v_entry->'departmentShares') with ordinality as s(share, n)
    join commission_departments d on d.name = s.share->>'name';

  return v_entry || jsonb_build_object('fullView', v_full, 'opportunityId', v_sor.id, 'rateAsOfDate', v_on,
                                       'canOverride', public._commission_can_override(v_viewer));
end;
$$;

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
  with share as (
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
  ), per_sor as (
    select employee_id, name, avatar_path, sor_id, won, value, sum(amount) as amount
      from share group by employee_id, name, avatar_path, sor_id, won, value
  ), per_role as (
    select employee_id, role, sum(amount) as amount from share group by employee_id, role
  ), person as (
    select p.employee_id, p.name, p.avatar_path,
           count(*) filter (where p.won) as won_count, count(*) as deal_count,
           sum(p.value) as value, sum(p.amount) as amount, jsonb_agg(p.sor_id) as sor_ids
      from per_sor p group by p.employee_id, p.name, p.avatar_path
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employeeId', p.employee_id, 'name', p.name, 'avatarPath', p.avatar_path,
             'wonDealsCount', p.won_count, 'totalDealsCount', p.deal_count,
             'totalCommissionShare', p.amount,
             'roleBreakdown', jsonb_build_object('deal_owner', 0, 'supporting_salesperson', 0, 'closing_salesperson', 0, 'sales_director', 0)
               || (select jsonb_object_agg(r.role, r.amount) from per_role r where r.employee_id = p.employee_id),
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
-- Naming holders, and the SOR's own Department Allocation
-- ---------------------------------------------------------------------------
-- A Position's holders as the history keeps them.
create or replace function public._commission_holder_set(p_position_id uuid, p_opportunity_id uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('employeeId', h.employee_id, 'name', e.name, 'percent', h.percent)
           order by e.name, h.employee_id), '[]'::jsonb)
    from commission_position_holders h
    join employees e on e.id = h.employee_id
   where h.position_id = p_position_id and h.opportunity_id is not distinct from p_opportunity_id;
$$;

-- Replaces one Position's holders: the company set (Super Admin), or one SOR's own set (Super Admin or
-- the Commission Management list). p_holders is [{employeeId, percent}]; an empty list removes them,
-- which puts an SOR back on the company holders.
create or replace function public.commission_set_position_holders(
  p_position_id uuid,
  p_holders jsonb,
  p_opportunity_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_holders jsonb := coalesce(p_holders, '[]'::jsonb);
  v_position record;
  v_old jsonb;
  v_new jsonb;
  v_count integer;
  v_typed integer;
  v_total numeric;
begin
  if p_opportunity_id is null then
    if v_actor is null or not exists (select 1 from public._access_held h
                    where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
      raise exception 'Only a Super Admin can name Position Holders.' using errcode = '42501';
    end if;
  elsif not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can set an SOR''s own holders.' using errcode = '42501';
  elsif not exists (select 1 from sales_opportunities where id = p_opportunity_id) then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;

  select p.name, d.name as department, coalesce(d.key = 'sales' or lower(d.name) = 'sales', false) as is_sales
    into v_position
    from commission_positions p join commission_departments d on d.id = p.department_id
   where p.id = p_position_id;
  if v_position.name is null then
    raise exception 'That Commission Position was not found.' using errcode = 'P0002';
  end if;

  select count(*), count(h->>'percent'), sum(round((h->>'percent')::numeric, 3))
    into v_count, v_typed, v_total
    from jsonb_array_elements(v_holders) as h;
  if v_count > 0 then
    if v_position.is_sales then
      raise exception 'Sales shares follow the people named on the SOR.' using errcode = '22023';
    end if;
    if public._commission_is_fund(v_position.name) then
      raise exception 'The Department Reserve Fund has no holder.' using errcode = '22023';
    end if;
    if (select count(distinct h->>'employeeId') from jsonb_array_elements(v_holders) as h) <> v_count then
      raise exception 'Name each holder once.' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_holders) as h
       where not exists (select 1 from employees e
                          where e.id = (h->>'employeeId')::uuid and not coalesce(e.is_deleted, false))
    ) then
      raise exception 'A holder must be an active employee.' using errcode = '22023';
    end if;
    if v_typed > 0 then
      if v_typed <> v_count then
        raise exception 'Type a percentage for every holder, or for none.' using errcode = '22023';
      end if;
      if abs(v_total - 100) > 0.01
         or exists (select 1 from jsonb_array_elements(v_holders) as h where (h->>'percent')::numeric not between 0 and 100) then
        raise exception 'The holders'' percentages must add up to 100.' using errcode = '22023';
      end if;
    end if;
  end if;

  -- One change to a Position at a time.
  perform pg_advisory_xact_lock(hashtext('commission_holders:' || p_position_id::text));
  v_old := public._commission_holder_set(p_position_id, p_opportunity_id);

  delete from commission_position_holders
   where position_id = p_position_id and opportunity_id is not distinct from p_opportunity_id;
  insert into commission_position_holders (opportunity_id, position_id, employee_id, percent)
  select p_opportunity_id, p_position_id, (h->>'employeeId')::uuid, (h->>'percent')::numeric
    from jsonb_array_elements(v_holders) as h;

  v_new := public._commission_holder_set(p_position_id, p_opportunity_id);
  if v_new is distinct from v_old then
    insert into commission_change_log (subject, opportunity_id, position_id, label, old_value, new_value, actor_id)
    values ('position_holders', p_opportunity_id, p_position_id, v_position.department || ': ' || v_position.name, v_old, v_new, v_actor);
  end if;
end;
$$;

-- Sets an SOR's own Department Allocation, [{departmentId, percent}] for every Commission Department,
-- adding up to 100. An empty list puts the SOR back on the company set.
create or replace function public.commission_set_sor_departments(
  p_opportunity_id uuid,
  p_allocations jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_wanted jsonb := coalesce(p_allocations, '[]'::jsonb);
  v_old jsonb;
  v_new jsonb;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can set an SOR''s own allocation.' using errcode = '42501';
  end if;
  -- One change to an SOR at a time.
  perform 1 from sales_opportunities where id = p_opportunity_id for no key update;
  if not found then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;

  if jsonb_array_length(v_wanted) > 0 then
    if jsonb_array_length(v_wanted) <> (select count(*) from commission_departments)
       or exists (select 1 from commission_departments d
                   where not exists (select 1 from jsonb_array_elements(v_wanted) as a
                                      where (a->>'departmentId')::uuid = d.id and a->>'percent' is not null)) then
      raise exception 'Give every Commission Department a percentage.' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_wanted) as a where (a->>'percent')::numeric not between 0 and 100)
       or abs((select sum(round((a->>'percent')::numeric, 3)) from jsonb_array_elements(v_wanted) as a) - 100) > 0.01 then
      raise exception 'The Department percentages must add up to 100.' using errcode = '22023';
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('departmentId', d.id, 'name', d.name, 'percent', o.percent) order by d.name), '[]'::jsonb)
    into v_old
    from commission_sor_departments o join commission_departments d on d.id = o.department_id
   where o.opportunity_id = p_opportunity_id;

  delete from commission_sor_departments where opportunity_id = p_opportunity_id;
  insert into commission_sor_departments (opportunity_id, department_id, percent)
  select p_opportunity_id, (a->>'departmentId')::uuid, (a->>'percent')::numeric
    from jsonb_array_elements(v_wanted) as a;

  select coalesce(jsonb_agg(jsonb_build_object('departmentId', d.id, 'name', d.name, 'percent', o.percent) order by d.name), '[]'::jsonb)
    into v_new
    from commission_sor_departments o join commission_departments d on d.id = o.department_id
   where o.opportunity_id = p_opportunity_id;

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, opportunity_id, label, old_value, new_value, actor_id)
    values ('sor_departments', p_opportunity_id, 'Department Allocation', v_old, v_new, v_actor);
  end if;
end;
$$;

-- Deleting a Position (the Formula tab's position editor) takes its holders with it: keep that too.
create or replace function public._commission_log_position_removed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into commission_change_log (subject, opportunity_id, position_id, label, old_value, new_value, actor_id)
  select 'position_holders', s.opportunity_id, old.id,
         coalesce((select d.name || ': ' from commission_departments d where d.id = old.department_id), '') || old.name,
         public._commission_holder_set(old.id, s.opportunity_id), '[]'::jsonb, public.get_employee_id()
    from (select distinct opportunity_id from commission_position_holders where position_id = old.id) s;
  return old;
end;
$$;

drop trigger if exists commission_position_removed on public.commission_positions;
create trigger commission_position_removed
  before delete on public.commission_positions
  for each row execute function public._commission_log_position_removed();

-- ---------------------------------------------------------------------------
-- Who may run what
-- ---------------------------------------------------------------------------
revoke all on function public._commission_is_fund(text) from public, anon, authenticated;
revoke all on function public._commission_sor_holders(uuid) from public, anon, authenticated;
revoke all on function public._commission_department_positions(uuid, uuid, numeric, uuid, boolean) from public, anon, authenticated;
revoke all on function public._commission_sor_pool(public.sales_opportunities, date) from public, anon, authenticated;
revoke all on function public._commission_can_override(uuid) from public, anon, authenticated;
revoke all on function public._commission_holder_set(uuid, uuid) from public, anon, authenticated;
revoke all on function public._commission_log_position_removed() from public, anon, authenticated;

revoke all on function public.commission_set_position_holders(uuid, jsonb, uuid) from public, anon;
revoke all on function public.commission_set_sor_departments(uuid, jsonb) from public, anon;
grant execute on function public.commission_set_position_holders(uuid, jsonb, uuid) to authenticated;
grant execute on function public.commission_set_sor_departments(uuid, jsonb) to authenticated;
