-- #1612 (spec #1605, ADR 0065): Privacy Masking is done by the database.
--
-- Commission figures are worked out here and served by two functions, which give each caller only what
-- they may see. Full view: Super Admin, the Commission Management list, or Finance access. Everyone
-- else gets their own amounts and the percentages; every other amount is left out of the payload.
-- The math repeats src/utils/commission.js, in numeric and unrounded.

-- ---------------------------------------------------------------------------
-- The Commission Management list, kept with the other approver lists
-- ---------------------------------------------------------------------------
alter table public.ipas_signer_lists drop constraint if exists ipas_signer_lists_key_chk;
alter table public.ipas_signer_lists add constraint ipas_signer_lists_key_chk check (list_key in (
  's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed',
  'payers', 'request_approvers', 'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
  'commission_management'));

alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_key_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_key_chk check (list_key in (
  's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed',
  'payers', 'request_approvers', 'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
  'final_acquire', 'evaluation', 'markup', 'commission_management'));

create or replace function public.ipas_set_signer_list(
  p_list_key text,
  p_employee_ids uuid[]
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_wanted uuid[];
  v_have uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_missing uuid;
begin
  if v_actor is null then
    raise exception 'ipas_set_signer_list: not signed in' using errcode = '42501';
  end if;
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'ipas_set_signer_list: only a Super Admin changes who is on a sign-off list' using errcode = '42501';
  end if;
  if p_list_key is null or p_list_key not in (
    's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed', 'payers', 'request_approvers',
    'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
    'commission_management'
  ) then
    raise exception 'ipas_set_signer_list: % isn''t a sign-off list', coalesce(p_list_key, 'null') using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}'::uuid[])
    into v_wanted
    from unnest(coalesce(p_employee_ids, '{}'::uuid[])) as x
   where x is not null;

  -- One change to a list at a time.
  perform pg_advisory_xact_lock(hashtext('ipas_signer_list:' || p_list_key));

  select coalesce(array_agg(l.employee_id), '{}'::uuid[])
    into v_have
    from public.ipas_signer_lists l
   where l.list_key = p_list_key;

  select x into v_missing
    from unnest(v_wanted) as x
   where x <> all (v_have)
     and not exists (
       select 1 from public.employees e where e.id = x and not coalesce(e.is_deleted, false)
     )
   limit 1;
  if v_missing is not null then
    raise exception 'ipas_set_signer_list: employee % isn''t an active employee', v_missing using errcode = '22023';
  end if;

  select coalesce(array_agg(x), '{}'::uuid[]) into v_added from unnest(v_wanted) as x where x <> all (v_have);
  select coalesce(array_agg(x), '{}'::uuid[]) into v_removed from unnest(v_have) as x where x <> all (v_wanted);

  if cardinality(v_removed) > 0 then
    delete from public.ipas_signer_lists
     where list_key = p_list_key and employee_id = any (v_removed);
  end if;
  if cardinality(v_added) > 0 then
    insert into public.ipas_signer_lists (list_key, employee_id)
    select p_list_key, x from unnest(v_added) as x;
  end if;

  insert into public.ipas_signer_list_log (list_key, employee_id, action, actor_id)
  select p_list_key, x, 'removed', v_actor from unnest(v_removed) as x
  union all
  select p_list_key, x, 'added', v_actor from unnest(v_added) as x;

  return jsonb_build_object(
    'list_key', p_list_key,
    'added', to_jsonb(v_added),
    'removed', to_jsonb(v_removed)
  );
end;
$$;

-- The list gives commission rights only: no IPAS read.
create or replace function public.ipas_can_read()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and (h.right_key in ('purchasing', 'finance')
                          or (h.level = 'full' and h.right_key in ('logistics', 'super_admin'))))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public._ipas_employee_can_read(p_employee_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$

  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  return (select exists (
      select 1 from employees e
      where e.id = p_employee_id
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;


create or replace function public.ipas_can_post()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

-- ---------------------------------------------------------------------------
-- Who sees every figure
-- ---------------------------------------------------------------------------
create or replace function public._commission_full_view(p_employee_id uuid)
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
      and (
        exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'finance'))
        or public._ipas_on_list('commission_management', e.id)
      )
  );
$$;

create or replace function public.commission_full_view()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public._commission_full_view(public.get_employee_id());
$$;

comment on function public.commission_full_view() is
  '#1612: whether the caller sees every commission figure: Super Admin, the Commission Management list or Finance access; never a deleted employee.';

-- ---------------------------------------------------------------------------
-- The rate in force, and whether an SOR is lost or past the Won Stage
-- ---------------------------------------------------------------------------
create or replace function public._commission_rate(p_type text, p_on date)
returns numeric
language sql
security definer
stable
set search_path = public
as $$
  select percent from commission_rates
   where rate_type = p_type and effective_from <= p_on
   order by effective_from desc
   limit 1;
$$;

-- classifyFlowStage (src/constants/salesFlow.js): WON, POST_WON, PRE_WON, LOST or null.
create or replace function public._commission_flow_stage_class(p_snapshot jsonb, p_stage_id uuid)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_won text := p_snapshot->>'wonStageId';
  v_id text := p_stage_id::text;
  v_stage jsonb;
  v_stage_at bigint;
  v_won_stage jsonb;
  v_won_at bigint;
  v_from_won boolean;
  v_to_won boolean;
begin
  select s, n into v_stage, v_stage_at
    from jsonb_array_elements(p_snapshot->'stages') with ordinality as t(s, n)
   where s->>'id' = v_id limit 1;
  if v_stage is null then
    return null;
  end if;

  if coalesce((v_stage->>'is_terminal')::boolean, false) and v_id is distinct from v_won then
    return case v_stage->>'terminal_outcome' when 'won' then 'POST_WON' when 'lost' then 'LOST' end;
  end if;
  if v_won is null then
    return 'PRE_WON';
  end if;
  if v_id = v_won then
    return 'WON';
  end if;

  with recursive edge as (
    select e->>'from_stage_id' as a, e->>'to_stage_id' as b
      from jsonb_array_elements(coalesce(p_snapshot->'edges', '[]'::jsonb)) as e
  ), after_won(id) as (
    select v_won union select edge.b from after_won join edge on edge.a = after_won.id
  ), after_stage(id) as (
    select v_id union select edge.b from after_stage join edge on edge.a = after_stage.id
  )
  select exists (select 1 from after_won where id = v_id), exists (select 1 from after_stage where id = v_won)
    into v_from_won, v_to_won;

  if v_from_won and not v_to_won then
    return 'POST_WON';
  end if;
  if not v_from_won and not v_to_won then
    -- No path either way: the stage order decides.
    select s, n into v_won_stage, v_won_at
      from jsonb_array_elements(p_snapshot->'stages') with ordinality as t(s, n)
     where s->>'id' = v_won limit 1;
    if v_won_stage is not null
       and coalesce((v_stage->>'sort_order')::numeric, v_stage_at - 1)
         > coalesce((v_won_stage->>'sort_order')::numeric, v_won_at - 1) then
      return 'POST_WON';
    end if;
  end if;
  return 'PRE_WON';
end;
$$;

-- isLostOpportunity (src/constants/sor.js). An SOR with no Sale Type, or no flow version, is judged by
-- its stage code; any other by its own Flow Snapshot.
create or replace function public._commission_is_lost(p_sor public.sales_opportunities)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when p_sor.sale_type_id is null or p_sor.flow_snapshot_id is null then coalesce(p_sor.status = 'CLOSED_LOST', false)
    else exists (
      select 1
        from flow_snapshots f, jsonb_array_elements(f.snapshot_data->'stages') as s
       where f.id = p_sor.flow_snapshot_id
         and s->>'id' = p_sor.flow_stage_id::text
         and coalesce((s->>'is_terminal')::boolean, false)
         and s->>'terminal_outcome' = 'lost'
         and s->>'id' is distinct from f.snapshot_data->>'wonStageId')
  end;
$$;

-- isRealizedOpportunity (src/constants/sor.js): on or past the Won Stage.
create or replace function public._commission_is_past_won(p_sor public.sales_opportunities)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when p_sor.sale_type_id is null or p_sor.flow_snapshot_id is null then coalesce(p_sor.status in (
      'AWARDED', 'PAYMENT_VERIFICATION', 'PO_RECEIVED', 'PROJECT_DELIVERY', 'COLLECTION', 'CLOSED_WON', 'RETENTION'), false)
    else coalesce((
      select public._commission_flow_stage_class(f.snapshot_data, p_sor.flow_stage_id) in ('WON', 'POST_WON')
        from flow_snapshots f where f.id = p_sor.flow_snapshot_id), false)
  end;
$$;

-- ---------------------------------------------------------------------------
-- One SOR: who has a share, and the figures the viewer may see
-- ---------------------------------------------------------------------------
-- Each person's share of the Sales Commission Department on one SOR, as a percentage of that
-- Department's share. The two support slots split their row evenly; an empty role gets no row.
create or replace function public._commission_sor_shares(p_sor public.sales_opportunities)
returns table (role_order integer, role text, employee_id uuid, percent numeric)
language sql
security definer
stable
set search_path = public
as $$
  with person(role, slot, employee_id) as (
    values ('deal_owner', 1, p_sor.deal_owner_id),
           ('closing_salesperson', 2, p_sor.closing_sales_id),
           ('supporting_salesperson', 3, p_sor.support_sales_1_id),
           ('supporting_salesperson', 4, p_sor.support_sales_2_id),
           ('sales_director', 5, p_sor.sales_director_id)
  )
  select p.slot, p.role, p.employee_id, s.percent / count(*) over (partition by p.role)
    from person p
    join commission_splits s on s.project_type = coalesce(p_sor.project_type, 'SSP') and s.share_role = p.role
   where p.employee_id is not null;
$$;

-- The one place an SOR's figures are worked out and masked. Null when no VAT, Withholding or Pool
-- rate is in force on p_on. With p_full false an amount is only ever put on the viewer's own share.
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
begin
  if v_vat is null or v_wht is null or v_pool_rate is null then
    return null;
  end if;
  v_revenue := v_value / (1 + v_vat / 100) * (1 - v_wht / 100);
  v_pool := v_revenue * (v_pool_rate / 100);

  select coalesce(jsonb_agg(
           jsonb_build_object('name', d.name, 'allocationPercent', d.allocation_percent,
                              'isSales', coalesce(d.key = 'sales' or lower(d.name) = 'sales', false))
           || case when p_full then jsonb_build_object('amount', v_pool * (d.allocation_percent / 100)) else '{}'::jsonb end
           order by d.name), '[]'::jsonb)
    into v_departments
    from commission_departments d;

  select allocation_percent into v_sales_percent
    from commission_departments where key = 'sales' or lower(name) = 'sales'
   order by name limit 1;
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

-- ---------------------------------------------------------------------------
-- An SOR's commission view
-- ---------------------------------------------------------------------------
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
     and not exists (select 1 from public._commission_sor_shares(v_sor) s where s.employee_id = v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_entry := public._commission_sor_entry(v_sor, v_on, v_viewer, v_full);
  if v_entry is null then
    raise exception 'No effective Commission Rate found as of %.', v_on using errcode = 'P0002';
  end if;
  return v_entry || jsonb_build_object('fullView', v_full, 'opportunityId', v_sor.id, 'rateAsOfDate', v_on);
end;
$$;

-- ---------------------------------------------------------------------------
-- The Commission Dashboard
-- ---------------------------------------------------------------------------
-- aggregateOpportunityCommissions (src/utils/commission.js), for the caller. Without the full view
-- only the SORs the caller has a share on are read, and no total of other people's money is made.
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

  with picked as (
    select o.id, o.contract_date, o.created_at, o.project_title,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_code,
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_viewer, v_full) as entry
      from sales_opportunities o
     where o.is_deleted is not true
       and o.is_scratch = false
       and o.is_retail = false
       and (v_full
            or (v_viewer in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
                and exists (select 1 from public._commission_sor_shares(o) s where s.employee_id = v_viewer)))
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
-- Who may run what
-- ---------------------------------------------------------------------------
revoke all on function public._commission_full_view(uuid) from public, anon, authenticated;
revoke all on function public._commission_rate(text, date) from public, anon, authenticated;
revoke all on function public._commission_flow_stage_class(jsonb, uuid) from public, anon, authenticated;
revoke all on function public._commission_is_lost(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_is_past_won(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_sor_shares(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_sor_entry(public.sales_opportunities, date, uuid, boolean) from public, anon, authenticated;

revoke all on function public.commission_full_view() from public, anon;
revoke all on function public.commission_sor_breakdown(uuid) from public, anon;
revoke all on function public.commission_dashboard(text, date, date) from public, anon;
grant execute on function public.commission_full_view() to authenticated;
grant execute on function public.commission_sor_breakdown(uuid) to authenticated;
grant execute on function public.commission_dashboard(text, date, date) to authenticated;
