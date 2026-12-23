-- #1900 (spec #1898): a company Position Holder has a start day and an end day, so a share goes to
-- whoever held the Commission Position on the SOR's Contract Date (ADR 0066), not to today's holder.
-- No start day = from the beginning; no end day = still holding; both days count. Rows from before
-- this migration have neither, so nothing changes for them. An SOR's own holders have no days.

alter table public.commission_position_holders add column if not exists starts_on date;
alter table public.commission_position_holders add column if not exists ends_on date;

alter table public.commission_position_holders drop constraint if exists commission_position_holders_days_order;
alter table public.commission_position_holders add constraint commission_position_holders_days_order
  check (ends_on >= starts_on);
alter table public.commission_position_holders drop constraint if exists commission_position_holders_days_company_only;
alter table public.commission_position_holders add constraint commission_position_holders_days_company_only
  check (opportunity_id is null or (starts_on is null and ends_on is null));

-- One person may hold a Position again later, but not twice on one day.
drop index if exists public.commission_position_holders_company_key;
alter table public.commission_position_holders drop constraint if exists commission_position_holders_no_overlap;
alter table public.commission_position_holders add constraint commission_position_holders_no_overlap
  exclude using gist (position_id with =, employee_id with =, daterange(starts_on, ends_on, '[]') with &&)
  where (opportunity_id is null);

create or replace function public._commission_holds_on(p_starts_on date, p_ends_on date, p_day date)
returns boolean
language sql
immutable
set search_path = public
as $$
  select (p_starts_on is null or p_starts_on <= p_day) and (p_ends_on is null or p_ends_on >= p_day);
$$;
revoke all on function public._commission_holds_on(date, date, date) from public, anon, authenticated;

-- The holders in force on one SOR on one day, each with their percentage of the Position: the SOR's
-- own holders of a Position where it has any, the company holders of that day otherwise. Without typed
-- percentages the people of that day split evenly. A deleted employee gets nothing; Sales Positions
-- and the fund have no holders. Not SECURITY DEFINER and granted to nobody: only the commission
-- functions call it.
create or replace function public._commission_sor_holders_on(p_opportunity_id uuid, p_day date)
returns table (position_id uuid, employee_id uuid, percent numeric)
language plpgsql
stable
set search_path = public
as $$
#variable_conflict use_column
begin
  -- Someone who was deleted keeps their place in the split, and is then left out: their part stays with
  -- the company and never goes to the other holders (#1902).
  return query
  select s.position_id, s.employee_id, s.percent
    from (select h.position_id, h.employee_id,
                 coalesce(h.percent, 100.0 / count(*) over (partition by h.position_id)) as percent
            from commission_position_holders h
            join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
            join commission_departments d on d.id = p.department_id
             and not coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
           where case
                   when exists (select 1 from commission_position_holders own
                                 where own.opportunity_id = p_opportunity_id and own.position_id = h.position_id)
                     then h.opportunity_id = p_opportunity_id
                   else h.opportunity_id is null and public._commission_holds_on(h.starts_on, h.ends_on, p_day)
                 end) s
    join employees e on e.id = s.employee_id and not coalesce(e.is_deleted, false);
end;
$$;
revoke all on function public._commission_sor_holders_on(uuid, date) from public, anon, authenticated;

-- Who is paid on one SOR: the one answer every figure uses. On its Contract Date, or today while it has none.
create or replace function public._commission_sor_holders(p_opportunity_id uuid)
returns table (position_id uuid, employee_id uuid, percent numeric)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  return query
  select h.position_id, h.employee_id, h.percent
    from public._commission_sor_holders_on(p_opportunity_id, coalesce(
           (select o.contract_date from sales_opportunities o where o.id = p_opportunity_id),
           (now() at time zone 'Asia/Manila')::date)) h;
end;
$$;

-- Project Completion is ticked by whoever does that work now, so both of these ask for today's holders.
CREATE OR REPLACE FUNCTION public._commission_is_operations_holder(p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from commission_position_holders h
      join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
      join commission_departments d on d.id = p.department_id and d.key = 'operations'
      join employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
     where h.employee_id = p_employee_id
       and (h.opportunity_id is not null
            or public._commission_holds_on(h.starts_on, h.ends_on, (now() at time zone 'Asia/Manila')::date)));
$function$;

CREATE OR REPLACE FUNCTION public._commission_may_tick(p_condition text, p_opportunity_id uuid, p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
     where e.id = p_employee_id and not coalesce(e.is_deleted, false)
       and (exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin'))
            or case p_condition
                 when 'full_collection' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 when 'finance_validation' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 when 'hr_clearance' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('hr'))
                 when 'project_completion' then exists (
                   select 1 from public._commission_sor_holders_on(p_opportunity_id, (now() at time zone 'Asia/Manila')::date) h
                     join commission_positions p on p.id = h.position_id
                     join commission_departments d on d.id = p.department_id and d.key = 'operations'
                    where h.employee_id = e.id)
                 else false
               end));
$function$;

-- The SORs a person has a share on: a company holder's are those of the days they hold the Position.
CREATE OR REPLACE FUNCTION public._commission_person_sors(p_employee_id uuid)
 RETURNS SETOF sales_opportunities
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with held as (
    select h.opportunity_id, h.position_id, h.starts_on, h.ends_on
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
                        and public._commission_holds_on(h.starts_on, h.ends_on,
                              coalesce(o.contract_date, (now() at time zone 'Asia/Manila')::date))
                        and not exists (select 1 from commission_position_holders own
                                         where own.opportunity_id = o.id and own.position_id = h.position_id)))
     and not public._commission_is_lost(o);
$function$;

-- The Pool tab.
CREATE OR REPLACE FUNCTION public.commission_dashboard(p_scope text DEFAULT 'REALIZED'::text, p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    select distinct h.position_id, h.opportunity_id is null as company, h.starts_on, h.ends_on
      from commission_position_holders h
      join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
      join commission_departments d on d.id = p.department_id
       and not coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
      join employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
     where h.employee_id = v_viewer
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
                          and public._commission_holds_on(p.starts_on, p.ends_on, coalesce(o.contract_date, v_today))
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
  -- Sales shares carry a role; Position Holder shares do not. The company holders are read once for
  -- each stretch of days in which they stay the same (one, when no holder has days): only an SOR with
  -- its own holders is asked for its set.
  with company_days as materialized (
    select x.from_day, coalesce(lead(x.from_day) over (order by x.from_day), 'infinity') as next_from
      from (select '-infinity'::date as from_day
            union select h.starts_on from commission_position_holders h where h.starts_on is not null
            union select h.ends_on + 1 from commission_position_holders h where h.ends_on is not null) x
     where v_full
  ), company_holders as materialized (
    select c.from_day, c.next_from, h.position_id, h.employee_id, h.percent
      from company_days c cross join lateral public._commission_sor_holders_on(null, c.from_day) h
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
            select c.position_id, c.employee_id, c.percent
              from company_holders c
             where not (d->>'usesOwnHolders')::boolean
               and coalesce((d->>'contractDate')::date, v_today) >= c.from_day
               and coalesce((d->>'contractDate')::date, v_today) < c.next_from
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
$function$;

-- What the history keeps: the holders with their days.
CREATE OR REPLACE FUNCTION public._commission_holder_set(p_position_id uuid, p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(
           jsonb_build_object('employeeId', h.employee_id, 'name', e.name, 'percent', h.percent)
           -- An SOR's own holders have no days.
           || case when h.opportunity_id is null
                   then jsonb_build_object('startsOn', h.starts_on, 'endsOn', h.ends_on) else '{}'::jsonb end
           order by e.name, h.employee_id, h.starts_on nulls first), '[]'::jsonb)
    from commission_position_holders h
    join employees e on e.id = h.employee_id
   where h.position_id = p_position_id and h.opportunity_id is not distinct from p_opportunity_id;
$function$;

-- Replaces one Position's holders. Each company holder: { employeeId, percent, startsOn, endsOn }.
CREATE OR REPLACE FUNCTION public.commission_set_position_holders(p_position_id uuid, p_holders jsonb, p_opportunity_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_holders jsonb := coalesce(p_holders, '[]'::jsonb);
  v_position record;
  v_old jsonb;
  v_new jsonb;
  v_count integer;
  v_typed integer;
  v_total numeric;
  v_from date;
  v_check text;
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

  v_count := jsonb_array_length(v_holders);
  if v_count > 0 then
    if v_position.is_sales then
      raise exception 'Sales shares follow the people named on the SOR.' using errcode = '22023';
    end if;
    if public._commission_is_fund(v_position.name) then
      raise exception 'The Department Reserve Fund has no holder.' using errcode = '22023';
    end if;
    if p_opportunity_id is not null
       and exists (select 1 from jsonb_array_elements(v_holders) as h
                    where h->>'startsOn' is not null or h->>'endsOn' is not null) then
      raise exception 'Holders named on one SOR have no start or end day.' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_holders) as h
                where (h->>'endsOn')::date < (h->>'startsOn')::date) then
      raise exception 'The end day can''t be before the start day.' using errcode = '22023';
    end if;
    -- The same person may hold a Position again later, never twice on one day.
    if exists (
      select 1
        from jsonb_array_elements(v_holders) with ordinality as a(h, n)
        join jsonb_array_elements(v_holders) with ordinality as b(h, n)
          on a.n < b.n and (a.h->>'employeeId')::uuid = (b.h->>'employeeId')::uuid
       where daterange((a.h->>'startsOn')::date, (a.h->>'endsOn')::date, '[]')
             && daterange((b.h->>'startsOn')::date, (b.h->>'endsOn')::date, '[]')
    ) then
      raise exception 'Name each holder once for the same days.' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_holders) as h
       where not exists (select 1 from employees e
                          where e.id = (h->>'employeeId')::uuid and not coalesce(e.is_deleted, false))
         -- Someone who left the company stays listed for the days they held it.
         and not (p_opportunity_id is null
                  and exists (select 1 from commission_position_holders c
                               where c.opportunity_id is null and c.position_id = p_position_id
                                 and c.employee_id = (h->>'employeeId')::uuid))
    ) then
      raise exception 'A holder must be an active employee.' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_holders) as h where (h->>'percent')::numeric not between 0 and 100) then
      raise exception 'Each percentage must be from 0 to 100.' using errcode = '22023';
    end if;
    -- The people holding it change only on a start day or the day after an end day: check each of those.
    -- A day with no typed percentage is an even split, and a day with no one is a gap: both are fine.
    with holder as (
      select round((h->>'percent')::numeric, 3) as percent, (h->>'startsOn')::date as starts_on, (h->>'endsOn')::date as ends_on
        from jsonb_array_elements(v_holders) as h
    ), day as (
      select '-infinity'::date as from_day
      union select starts_on from holder where starts_on is not null
      union select ends_on + 1 from holder where ends_on is not null
    )
    select d.from_day, count(*), count(h.percent), sum(h.percent)
      into v_from, v_count, v_typed, v_total
      from day d join holder h on public._commission_holds_on(h.starts_on, h.ends_on, d.from_day)
     group by d.from_day
    having count(h.percent) > 0 and (count(h.percent) <> count(*) or abs(sum(h.percent) - 100) > 0.01)
     order by d.from_day
     limit 1;
    if found then
      v_check := case when isfinite(v_from) then ' Check who holds it on ' || to_char(v_from, 'FMMonth FMDD, YYYY') || '.' else '' end;
      if v_typed <> v_count then
        raise exception 'Type a percentage for every holder, or for none.%', v_check using errcode = '22023';
      end if;
      raise exception 'The holders'' percentages must add up to 100.%', v_check using errcode = '22023';
    end if;
  end if;

  -- One change to a Position at a time.
  perform pg_advisory_xact_lock(hashtext('commission_holders:' || p_position_id::text));
  v_old := public._commission_holder_set(p_position_id, p_opportunity_id);

  delete from commission_position_holders
   where position_id = p_position_id and opportunity_id is not distinct from p_opportunity_id;
  insert into commission_position_holders (opportunity_id, position_id, employee_id, percent, starts_on, ends_on)
  select p_opportunity_id, p_position_id, (h->>'employeeId')::uuid, (h->>'percent')::numeric,
         (h->>'startsOn')::date, (h->>'endsOn')::date
    from jsonb_array_elements(v_holders) as h;

  v_new := public._commission_holder_set(p_position_id, p_opportunity_id);
  if v_new is distinct from v_old then
    insert into commission_change_log (subject, opportunity_id, position_id, label, old_value, new_value, actor_id)
    values ('position_holders', p_opportunity_id, p_position_id, v_position.department || ': ' || v_position.name, v_old, v_new, v_actor);
  end if;
end;
$function$;

notify pgrst, 'reload schema';
