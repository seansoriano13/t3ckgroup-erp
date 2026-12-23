-- #1903 (spec #1898, ADR 0065): what a person can see of commission gets three levels, worked out here.
--   Everyone: their own amounts, the percentages, and the total of the Commission Department(s) they
--             have a share in on that SOR.
--   Head:     also each person's amount in the department(s) they head on that SOR.
--   Full:     unchanged (_commission_full_view).
-- A head is the holder of the department's manager position; in Sales it is the Sales Director named on
-- the SOR. The Head switch on the employee (is_head) is never read. The one place that decides it is
-- _commission_sor_levels (one SOR) and _commission_headed_departments / _commission_heads_of (today,
-- not tied to an SOR). Nothing is cached: they are read on every call.
-- The four new _commission_ helpers are not SECURITY DEFINER and granted to nobody: only the commission
-- functions, which check the caller, call them.

-- The manager position: at most one per Commission Department. ------------------------------------------
alter table public.commission_positions add column if not exists is_manager boolean not null default false;
create unique index if not exists commission_positions_one_manager_per_department
  on public.commission_positions (department_id) where is_manager;

-- Only commission_set_manager_position writes the flag, so no change of it goes unlogged. A Super Admin
-- still writes the other columns directly, as before (row security: commission_positions_write).
revoke insert, update on public.commission_positions from public, anon, authenticated;
grant insert (id, department_id, name, allocation_percent, created_at, updated_at),
      update (department_id, name, allocation_percent, updated_at)
  on public.commission_positions to authenticated;

-- Whoever writes it, and also when a position is renamed.
create or replace function public._commission_manager_position_check()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public._commission_is_fund(new.name) then
    raise exception 'The Department Reserve Fund can''t be the manager position. Pick another position first.' using errcode = '22023';
  end if;
  if exists (select 1 from commission_departments d
              where d.id = new.department_id and coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)) then
    raise exception 'Sales has no manager position: its head is the Sales Director named on each SOR.' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public._commission_manager_position_check() from public, anon, authenticated;
drop trigger if exists commission_manager_position_check on public.commission_positions;
create trigger commission_manager_position_check before insert or update on public.commission_positions
  for each row when (new.is_manager) execute function public._commission_manager_position_check();

alter table public.commission_change_log drop constraint if exists commission_change_log_subject_check;
alter table public.commission_change_log add constraint commission_change_log_subject_check
  check (subject in ('position_holders', 'sor_departments', 'manager_position'));

-- Removing the position that was the manager's leaves a line too.
create or replace function public._commission_log_manager_removed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into commission_change_log (subject, position_id, label, old_value, new_value, actor_id)
  values ('manager_position', old.id,
          coalesce((select d.name || ': ' from commission_departments d where d.id = old.department_id), '') || 'manager position',
          jsonb_build_array(jsonb_build_object('name', old.name)), '[]'::jsonb, public.get_employee_id());
  return old;
end;
$$;
revoke all on function public._commission_log_manager_removed() from public, anon, authenticated;
drop trigger if exists commission_manager_position_removed on public.commission_positions;
create trigger commission_manager_position_removed before delete on public.commission_positions
  for each row when (old.is_manager) execute function public._commission_log_manager_removed();

-- Names a department's manager position, or none (p_position_id null). Super Admin only.
create or replace function public.commission_set_manager_position(p_department_id uuid, p_position_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_department text;
  v_old jsonb;
  v_new jsonb;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can choose the manager position.' using errcode = '42501';
  end if;
  -- One change to a department at a time.
  select name into v_department from commission_departments where id = p_department_id for update;
  if v_department is null then
    raise exception 'That Commission Department was not found.' using errcode = 'P0002';
  end if;
  if p_position_id is not null
     and not exists (select 1 from commission_positions where id = p_position_id and department_id = p_department_id) then
    raise exception 'That Commission Position is not in this department.' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('name', name)), '[]'::jsonb) into v_old
    from commission_positions where department_id = p_department_id and is_manager;
  update commission_positions set is_manager = false, updated_at = now()
   where department_id = p_department_id and is_manager and id is distinct from p_position_id;
  update commission_positions set is_manager = true, updated_at = now()
   where id = p_position_id and not is_manager;
  select coalesce(jsonb_agg(jsonb_build_object('name', name)), '[]'::jsonb) into v_new
    from commission_positions where department_id = p_department_id and is_manager;

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, position_id, label, old_value, new_value, actor_id)
    values ('manager_position', p_position_id, v_department || ': manager position', v_old, v_new, v_actor);
  end if;
end;
$$;
revoke all on function public.commission_set_manager_position(uuid, uuid) from public, anon;
grant execute on function public.commission_set_manager_position(uuid, uuid) to authenticated;

-- Who sees what: the one place. --------------------------------------------------------------------------

-- The Commission Departments a person has a share in on one SOR, and whether they head each. No row = no
-- more than the percentages. A deleted employee gets no row.
-- A head outside Sales must hold the manager position twice over: on the SOR (_commission_sor_holders,
-- so on its Contract Date, or named on the SOR itself) AND today. So
--   * a former manager keeps their own amount and the department total of the sales won in their days,
--     but no longer sees the people of any SOR;
--   * a new manager does not see the people of sales won before they started;
--   * someone named on one SOR as its manager position heads that SOR only, for as long as they are named.
-- Not for full viewers: callers skip it for them.
create or replace function public._commission_sor_levels(p_sor public.sales_opportunities, p_employee_id uuid)
returns table (department_id uuid, is_head boolean)
language plpgsql
stable
set search_path = public
as $$
#variable_conflict use_column
declare
  v_director boolean := coalesce(p_sor.sales_director_id = p_employee_id, false);
begin
  if not exists (select 1 from employees e where e.id = p_employee_id and not coalesce(e.is_deleted, false)) then
    return;
  end if;
  if v_director
     -- coalesce: an empty role makes this null, and the split would be read for nothing.
     or (coalesce(p_employee_id in (p_sor.deal_owner_id, p_sor.closing_sales_id, p_sor.support_sales_1_id, p_sor.support_sales_2_id), false)
         and exists (select 1 from public._commission_sor_shares(p_sor) s where s.employee_id = p_employee_id)) then
    return query
    select d.id, v_director from commission_departments d
     where coalesce(d.key = 'sales' or lower(d.name) = 'sales', false);
  end if;
  -- Most people hold nothing: don't work out the SOR's holders for them.
  if exists (select 1 from commission_position_holders mine where mine.employee_id = p_employee_id) then
    return query
    select p.department_id,
           bool_or(p.is_manager and exists (
             select 1 from commission_position_holders n
              where n.employee_id = p_employee_id and n.position_id = p.id
                and (n.opportunity_id = p_sor.id
                     or (n.opportunity_id is null
                         and public._commission_holds_on(n.starts_on, n.ends_on, (now() at time zone 'Asia/Manila')::date)))))
      -- _commission_sor_holders, with the SOR already in hand.
      from public._commission_sor_holders_on(p_sor.id, coalesce(p_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) h
      join commission_positions p on p.id = h.position_id
     where h.employee_id = p_employee_id
     group by p.department_id;
  end if;
end;
$$;
revoke all on function public._commission_sor_levels(public.sales_opportunities, uuid) from public, anon, authenticated;

-- The Commission Departments a person heads today, for what is not tied to one SOR (scores). Outside
-- Sales: a company holder of the manager position. Sales: the Sales Director named on an SOR that is
-- not deleted, lost, practice or Retail. Being named on one SOR as its manager position doesn't count.
create or replace function public._commission_headed_departments(p_employee_id uuid)
returns table (department_id uuid)
language sql
stable
set search_path = public
as $$
  select d.id
    from commission_departments d
   where exists (select 1 from employees e where e.id = p_employee_id and not coalesce(e.is_deleted, false))
     and case when coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
              then exists (select 1 from sales_opportunities o
                            where o.sales_director_id = p_employee_id and o.is_deleted is not true
                              and o.is_scratch = false and o.is_retail = false and not public._commission_is_lost(o))
              else exists (select 1 from commission_positions p
                             join commission_position_holders h on h.position_id = p.id and h.opportunity_id is null
                            where p.department_id = d.id and p.is_manager and h.employee_id = p_employee_id
                              and public._commission_holds_on(h.starts_on, h.ends_on, (now() at time zone 'Asia/Manila')::date))
         end;
$$;
revoke all on function public._commission_headed_departments(uuid) from public, anon, authenticated;

-- A person's heads today: the head of each Commission Department they hold a company position in today,
-- and the Sales Director of each such SOR they have a Sales share on. Never themselves, never a deleted employee.
create or replace function public._commission_heads_of(p_employee_id uuid)
returns table (employee_id uuid)
language sql
stable
set search_path = public
as $$
  with today as (select (now() at time zone 'Asia/Manila')::date as day), head as (
    select m.employee_id
      from today
      join commission_position_holders h on h.employee_id = p_employee_id and h.opportunity_id is null
       and public._commission_holds_on(h.starts_on, h.ends_on, today.day)
      join commission_positions p on p.id = h.position_id
      join commission_positions manager on manager.department_id = p.department_id and manager.is_manager
      join commission_position_holders m on m.position_id = manager.id and m.opportunity_id is null
       and public._commission_holds_on(m.starts_on, m.ends_on, today.day)
    union
    select o.sales_director_id
      from sales_opportunities o
     where p_employee_id in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id)
       and o.is_deleted is not true and o.is_scratch = false and o.is_retail = false and not public._commission_is_lost(o)
       and exists (select 1 from public._commission_sor_shares(o) s where s.employee_id = p_employee_id)
  )
  select head.employee_id
    from head join employees e on e.id = head.employee_id and not coalesce(e.is_deleted, false)
   where head.employee_id <> p_employee_id;
$$;
revoke all on function public._commission_heads_of(uuid) from public, anon, authenticated;

-- One person's Commission Departments on one release, from its fixed copy: the department total over the
-- lines where they have a share in it (or head it), before any adjustment, so it tells nothing of a
-- co-worker's cut. Where they head it, also each person and what the release gives them for that
-- department. Who heads a line's SOR is asked live. The caller checks who may ask.
create or replace function public._commission_release_departments(p_release_id uuid, p_employee_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  with line as (
    select l.id, l.approved_figures as f,
           array(select v.department_id from public._commission_sor_levels(o, p_employee_id) v where v.is_head) as headed
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status = 'in_release' and l.approved_figures is not null
  ), part as (
    -- What each person gets for each department on each line, and their whole amount there.
    select line.id as line_id, p->'employee' as employee, (p->>'releaseAmount')::numeric as released,
           sum((x->>'amount')::numeric) over (partition by line.id, p->'employee'->>'id') as whole,
           (x->>'amount')::numeric as amount, x ? 'role' as is_sales, x->>'department' as name, (x->>'positionId')::uuid as position_id
      from line cross join lateral jsonb_array_elements(line.f->'people') as p
     cross join lateral jsonb_array_elements(p->'parts') as x
  ), share as (
    select line.id as line_id, line.headed, s->>'name' as name, coalesce((s->>'isSales')::boolean, false) as is_sales,
           (s->>'amount')::numeric as amount,
           -- The copy keeps names, and a department may have been renamed since: its positions still point at it.
           case when (s->>'isSales')::boolean
                then (select d.id from commission_departments d where coalesce(d.key = 'sales' or lower(d.name) = 'sales', false) limit 1)
                else coalesce(
                  (select p.department_id from part join commission_positions p on p.id = part.position_id
                    where part.line_id = line.id and part.name = s->>'name' limit 1),
                  (select d.id from commission_departments d where d.name = s->>'name')) end as department_id
      from line cross join lateral jsonb_array_elements(line.f->'departmentShares') as s
  ), seen as (
    select share.*, coalesce(share.department_id = any(share.headed), false) as is_head
      from share
     where share.department_id = any(share.headed)
        or exists (select 1 from part where part.line_id = share.line_id and part.employee->>'id' = p_employee_id::text
                      and (case when share.is_sales then part.is_sales else part.name = share.name end))
  ), paid as (
    select seen.department_id, part.line_id, part.employee->>'id' as employee_id, (array_agg(part.employee))[1] as employee,
           coalesce(round(max(part.released) * sum(part.amount) / nullif(max(part.whole), 0), 2), 0) as amount
      from seen join part on part.line_id = seen.line_id
       and case when seen.is_sales then part.is_sales else part.name = seen.name end
     where seen.is_head
     group by seen.department_id, part.line_id, part.employee->>'id'
  ), person as (
    select department_id, employee_id, (array_agg(employee))[1] as employee, sum(amount) as amount
      from paid group by department_id, employee_id
  ), total as (
    select department_id, coalesce((select d.name from commission_departments d where d.id = department_id), max(name)) as name,
           round(sum(amount), 2) as amount, bool_or(is_head) as is_head
      from seen group by department_id, case when department_id is null then name end
  )
  select coalesce(jsonb_agg(
           jsonb_build_object('name', t.name, 'amount', t.amount)
           || case when t.is_head then jsonb_build_object('isHead', true, 'people', coalesce(
                (select jsonb_agg(jsonb_build_object('employee', person.employee, 'amount', person.amount)
                                  order by person.employee->>'name', person.employee_id)
                   from person where person.department_id = t.department_id), '[]'::jsonb)) else '{}'::jsonb end
           order by t.name), '[]'::jsonb)
    from total t;
$$;
revoke all on function public._commission_release_departments(uuid, uuid) from public, anon, authenticated;

-- The figures, by level. --------------------------------------------------------------------------------

-- One SOR priced for one viewer. Without the full view, a department's amount only where the viewer has a
-- share in it, and other people's amounts only where they head it: `isHead` marks that department, the
-- Sales shares carry their amounts, and `teamShares` has the other Position Holders.
CREATE OR REPLACE FUNCTION public._commission_sor_entry(p_sor sales_opportunities, p_on date, p_viewer uuid, p_full boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_team_shares jsonb;
  v_seen uuid[] := '{}';
  v_headed uuid[] := '{}';
begin
  if v_vat is null or v_wht is null or v_pool_rate is null then
    return null;
  end if;
  v_revenue := v_value / (1 + v_vat / 100) * (1 - v_wht / 100);
  v_pool := v_revenue * (v_pool_rate / 100);

  if not p_full then
    select coalesce(array_agg(l.department_id), '{}'), coalesce(array_agg(l.department_id) filter (where l.is_head), '{}')
      into v_seen, v_headed
      from public._commission_sor_levels(p_sor, p_viewer) l;
  end if;

  v_own_departments := exists (select 1 from commission_sor_departments where opportunity_id = p_sor.id);
  v_own_holders := exists (select 1 from commission_position_holders where opportunity_id = p_sor.id);

  -- The SOR's own Department Allocation, where it has one.
  with department as (
    select d.id, d.name, coalesce(d.key = 'sales' or lower(d.name) = 'sales', false) as is_sales,
           case when v_own_departments then coalesce(o.percent, 0) else d.allocation_percent end as percent
      from commission_departments d
      left join commission_sor_departments o on o.department_id = d.id and o.opportunity_id = p_sor.id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object('name', name, 'allocationPercent', percent, 'isSales', is_sales)
           || case when p_full or id = any(v_seen) then jsonb_build_object('amount', v_pool * (percent / 100)) else '{}'::jsonb end
           || case when id = any(v_headed) then jsonb_build_object('isHead', true) else '{}'::jsonb end
           order by name), '[]'::jsonb),
         (array_agg(percent order by name) filter (where is_sales))[1]
    into v_departments, v_sales_percent
    from department;
  v_sales := v_pool * (coalesce(v_sales_percent, 0) / 100);

  select coalesce(jsonb_agg(
           jsonb_build_object('role', s.role, 'percent', s.percent,
                              'employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path))
           || case when p_full or s.employee_id = p_viewer
                     -- The Sales Director heads Sales here (a deleted one heads nothing).
                     or (p_sor.sales_director_id = p_viewer and cardinality(v_headed) > 0)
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

  -- The viewer's own Position Holder shares, and apart from them those of the departments they head.
  -- Everyone's are on the SOR's commission view.
  select coalesce(jsonb_agg(x.share order by d.name, p.name) filter (where h.employee_id = p_viewer), '[]'::jsonb),
         jsonb_agg(x.share order by d.name, p.name, e.name, e.id) filter (where h.employee_id <> p_viewer)
    into v_position_shares, v_team_shares
    -- _commission_sor_holders, with the SOR already in hand.
    from public._commission_sor_holders_on(p_sor.id, coalesce(p_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) h
    join employees e on e.id = h.employee_id
    join commission_positions p on p.id = h.position_id
    join commission_departments d on d.id = p.department_id
    left join commission_sor_departments o on o.department_id = d.id and o.opportunity_id = p_sor.id
   cross join lateral (select jsonb_build_object(
             'department', d.name, 'position', p.name, 'positionPercent', p.allocation_percent, 'percent', h.percent,
             'employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path),
             'amount', v_pool
               * (case when v_own_departments then coalesce(o.percent, 0) else d.allocation_percent end / 100)
               * (p.allocation_percent / 100) * (h.percent / 100)) as share) x
   where (h.employee_id = p_viewer or d.id = any(v_headed))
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

  if v_team_shares is not null then
    v_entry := v_entry || jsonb_build_object('teamShares', v_team_shares);
  end if;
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
$function$;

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
            -- coalesce: an empty role makes this null, and the split would be read for nothing.
            or (coalesce(v_viewer in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id), false)
                and exists (select 1 from public._commission_sor_shares(o) s where s.employee_id = v_viewer))
            or o.sales_director_id = v_viewer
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
  -- otherwise the caller's own, and those of the department where they head it on that SOR.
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
    -- The caller's own Position Holder shares, and their people's, come with each SOR; the full view
    -- takes every holder's.
    select (s->'employee'->>'id')::uuid, s->'employee'->>'name', s->'employee'->>'avatar_path', null,
           (s->>'amount')::numeric, d->>'id', d->>'contractDate' is not null, (d->>'contractValue')::numeric
      from jsonb_array_elements(v_ledger) as d, jsonb_array_elements((d->'positionShares') || coalesce(d->'teamShares', '[]'::jsonb)) as s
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

  -- The Department totals: each Department's share of every SOR's pool. Without the full view, over the
  -- SORs where the caller has a share in it, or its percentage alone when there is none.
  with total as (
    select s->>'name' as name, sum((s->>'amount')::numeric) as amount, bool_or(s ? 'isHead') as is_head
      from jsonb_array_elements(v_ledger) as d, jsonb_array_elements(d->'departmentShares') as s
     where s ? 'amount'
     group by s->>'name'
  )
  select coalesce(jsonb_agg(
           jsonb_build_object('name', c.name, 'allocationPercent', c.allocation_percent,
                              'isSales', coalesce(c.key = 'sales' or lower(c.name) = 'sales', false))
           || case when v_full or t.name is not null then jsonb_build_object('amount', coalesce(t.amount, 0)) else '{}'::jsonb end
           || case when t.is_head then jsonb_build_object('isHead', true) else '{}'::jsonb end
           order by c.name), '[]'::jsonb)
    into v_departments
    from commission_departments c
    left join total t on t.name = c.name;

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

CREATE OR REPLACE FUNCTION public.commission_person(p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
           -- Priced as that person's own normal view: no other amount goes out below but their department totals.
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_person, false) as entry
      from public._commission_person_sors(v_person) o
  ), share as (
    select p.*, mine.parts, mine.amount, mine.departments
      from picked p
      left join lateral (
        select jsonb_agg(x.part - 'employee' - 'amount' order by x.n, x.part->>'role', x.part->>'position') as parts,
               round(sum((x.part->>'amount')::numeric), 2) as amount,
               -- The total of each department they have a share in, and whether they head it there.
               (select jsonb_agg(jsonb_build_object('name', d->'name', 'amount', round((d->>'amount')::numeric, 2))
                                 || case when d ? 'isHead' then jsonb_build_object('isHead', true) else '{}'::jsonb end
                                 order by d->>'name')
                  from jsonb_array_elements(p.entry->'departmentShares') as d where d ? 'amount') as departments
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
                   else jsonb_build_object('parts', parts, 'amount', amount, 'departments', coalesce(departments, '[]'::jsonb)) end as body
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
     and (exists (select 1 from public._commission_release_amounts(r.id) a
                  where a.employee_id = v_person and a.total > 0)
          -- A head with nothing of their own there still sees their people.
          or exists (select 1 from jsonb_array_elements(public._commission_release_departments(r.id, v_person)) d where d ? 'people'));

  return jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'fullView', public._commission_full_view(v_viewer),
    'realized', v_realized,
    'projected', v_projected,
    'unrated', v_unrated,
    'releases', v_releases);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_release_card(p_release_id uuid, p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_lines jsonb;
  v_total numeric;
  v_state text;
  v_departments jsonb;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> v_viewer and not v_full) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  select a.lines, a.total into v_lines, v_total
    from public._commission_release_amounts(p_release_id) a
   where a.employee_id = v_person and a.total > 0;
  v_departments := public._commission_release_departments(p_release_id, v_person);
  -- A head with nothing of their own there still sees their people.
  if v_total is null and not exists (select 1 from jsonb_array_elements(v_departments) d where d ? 'people') then
    raise exception 'There is no amount for % on this Commission Release.',
      case when v_person = v_viewer then 'you' else 'them' end using errcode = 'P0002';
  end if;
  if v_total is not null then
    v_state := public._commission_confirmation_state(p_release_id, v_person);
  end if;

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year,
    'coverageStart', v_release.coverage_start, 'coverageEnd', v_release.coverage_end, 'collectionCutoff', v_release.collection_cutoff,
    'releasedOn', v_release.released_on, 'referenceNo', v_release.reference_no,
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'lines', coalesce(v_lines, '[]'::jsonb),
    'total', coalesce(v_total, 0),
    'departments', v_departments,
    'state', v_state,
    'canConfirm', coalesce(v_person = v_viewer and v_state = 'waiting', false),
    'history', public._commission_confirmation_history(p_release_id, v_person, true)
  ) || case when v_full then jsonb_build_object('proofUrl', v_release.proof_url) else '{}'::jsonb end;
end;
$function$;
