-- #1614 (spec #1605): the Release Conditions of each SOR. Four are ticked here; the fifth,
-- Management Approval, is given by approving the SOR's release line (#1616). An undo needs a reason
-- and is kept. Reads and writes go through the functions below only; none of them carries an amount.

-- ---------------------------------------------------------------------------
-- One row per tick; an undo stamps it and it stays. This table is the history.
-- ---------------------------------------------------------------------------
create table if not exists public.commission_release_conditions (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.sales_opportunities (id) on delete cascade,
  condition text not null
    check (condition in ('full_collection', 'finance_validation', 'project_completion', 'hr_clearance')),
  collected_on date,
  ticked_by uuid not null references public.employees (id),
  ticked_at timestamptz not null default now(),
  undone_by uuid references public.employees (id),
  undone_at timestamptz,
  undo_reason text,
  check ((condition = 'full_collection') = (collected_on is not null)),
  check ((undone_at is null) = (undone_by is null) and (undone_at is null) = (undo_reason is null))
);
-- One current tick per SOR and condition, whoever clicks at once.
create unique index if not exists commission_release_conditions_current_key
  on public.commission_release_conditions (opportunity_id, condition) where undone_at is null;
create index if not exists commission_release_conditions_sor_idx
  on public.commission_release_conditions (opportunity_id);

alter table public.commission_release_conditions enable row level security;
revoke all on public.commission_release_conditions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who
-- ---------------------------------------------------------------------------
-- Who sees the whole "Not ready yet" list.
create or replace function public._commission_sees_releases(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public._commission_full_view(p_employee_id)
      or exists (select 1 from public._access_held h
                    where h.employee_id = p_employee_id and h.level = 'full' and h.right_key in ('hr'));
$$;

-- Who may tick (and undo) one condition of one SOR.
create or replace function public._commission_may_tick(p_condition text, p_opportunity_id uuid, p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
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
                   select 1 from public._commission_sor_holders(p_opportunity_id) h
                     join commission_positions p on p.id = h.position_id
                     join commission_departments d on d.id = p.department_id and d.key = 'operations'
                    where h.employee_id = e.id)
                 else false
               end));
$$;

-- Holds an Operations Position, company-wide or on some SOR.
create or replace function public._commission_is_operations_holder(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from commission_position_holders h
      join commission_positions p on p.id = h.position_id and not public._commission_is_fund(p.name)
      join commission_departments d on d.id = p.department_id and d.key = 'operations'
      join employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
     where h.employee_id = p_employee_id);
$$;

-- ---------------------------------------------------------------------------
-- Ready
-- ---------------------------------------------------------------------------
-- An SOR commission can ever be released on.
create or replace function public._commission_sor_eligible(p_sor public.sales_opportunities)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select not coalesce(p_sor.is_deleted, false)
     and not coalesce(p_sor.is_scratch, false)
     and not coalesce(p_sor.is_retail, false)
     and not coalesce(public._commission_is_lost(p_sor), false);
$$;

-- What one SOR still lacks. A contract value of zero counts as none.
create or replace function public._commission_sor_missing(p_sor public.sales_opportunities)
returns text[]
language sql
security definer
stable
set search_path = public
as $$
  select array(
    select c.key
      from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance'])
           with ordinality as c(key, n)
     where not exists (select 1 from commission_release_conditions t
                        where t.opportunity_id = p_sor.id and t.condition = c.key and t.undone_at is null)
     order by c.n)
    || case when p_sor.contract_date is null then array['contract_date'] else '{}'::text[] end
    || case when coalesce(p_sor.expected_value, 0) <= 0 then array['contract_value'] else '{}'::text[] end;
$$;

-- The one answer to "is this SOR ready".
create or replace function public._commission_sor_ready(p_opportunity_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(
    (select public._commission_sor_eligible(o) and cardinality(public._commission_sor_missing(o)) = 0
       from sales_opportunities o where o.id = p_opportunity_id),
    false);
$$;

-- Runs after every tick (p_reason null) and undo, in the same transaction and under the SOR's lock.
-- #1615 puts an SOR on or off a Draft here; #1616 refuses an undo here once its release is Approved.
create or replace function public._commission_release_sync(p_opportunity_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  return;
end;
$$;

-- One writer per SOR at a time, so whoever makes the fourth tick sees the other three.
create or replace function public._commission_lock_sor(p_opportunity_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  select pg_advisory_xact_lock(hashtextextended('commission_release:' || p_opportunity_id::text, 0));
$$;

-- ---------------------------------------------------------------------------
-- Tick and undo
-- ---------------------------------------------------------------------------
create or replace function public.commission_tick_condition(
  p_opportunity_id uuid,
  p_condition text,
  p_collected_on date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_sor sales_opportunities;
begin
  if p_condition is null or p_condition not in ('full_collection', 'finance_validation', 'project_completion', 'hr_clearance') then
    raise exception 'This Release Condition cannot be ticked.' using errcode = '22023';
  end if;
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick(p_condition, p_opportunity_id, v_actor) then
    raise exception 'You are not allowed to tick this Release Condition.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  if not public._commission_sor_eligible(v_sor) then
    raise exception 'Retail, scratch, deleted and lost SORs have no Release Conditions.' using errcode = '22023';
  end if;
  if p_condition = 'full_collection' and p_collected_on is null then
    raise exception 'Give the date the client finished paying.' using errcode = '22023';
  end if;

  begin
    insert into commission_release_conditions (opportunity_id, condition, collected_on, ticked_by)
    values (p_opportunity_id, p_condition, case when p_condition = 'full_collection' then p_collected_on end, v_actor);
  exception when unique_violation then
    raise exception 'This Release Condition is already ticked.' using errcode = '23505';
  end;

  perform public._commission_release_sync(p_opportunity_id, null, v_actor);
end;
$$;

create or replace function public.commission_undo_condition(p_opportunity_id uuid, p_condition text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick(p_condition, p_opportunity_id, v_actor) then
    raise exception 'You are not allowed to undo this Release Condition.' using errcode = '42501';
  end if;
  if v_reason = '' then
    raise exception 'Give a reason for undoing this.' using errcode = '22023';
  end if;

  update commission_release_conditions
     set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
   where opportunity_id = p_opportunity_id and condition = p_condition and undone_at is null;
  if not found then
    raise exception 'This Release Condition is not ticked.' using errcode = 'P0002';
  end if;

  perform public._commission_release_sync(p_opportunity_id, v_reason, v_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
-- The five conditions of one SOR, for whoever can open it, ticks on it, or sees the releases.
create or replace function public.commission_sor_conditions(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_eligible boolean;
  v_missing text[];
  v_conditions jsonb;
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
  v_eligible := public._commission_sor_eligible(v_sor);
  v_missing := public._commission_sor_missing(v_sor);

  with ticks as (
    select t.*,
           jsonb_build_object('id', b.id, 'name', b.name) as by_json,
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end as undone_by_json
      from commission_release_conditions t
      join employees b on b.id = t.ticked_by
      left join employees u on u.id = t.undone_by
     where t.opportunity_id = p_opportunity_id
  )
  select jsonb_agg(
           jsonb_build_object(
             'key', c.key,
             'done', t.id is not null,
             'by', t.by_json,
             'at', t.ticked_at,
             'collectedOn', t.collected_on,
             'canTick', v_eligible and public._commission_may_tick(c.key, p_opportunity_id, v_viewer),
             'history', coalesce(
               (select jsonb_agg(jsonb_build_object(
                         'by', h.by_json, 'at', h.ticked_at, 'collectedOn', h.collected_on,
                         'undoneBy', h.undone_by_json, 'undoneAt', h.undone_at, 'reason', h.undo_reason)
                       order by h.undone_at)
                  from ticks h where h.condition = c.key and h.undone_at is not null),
               '[]'::jsonb))
           order by c.n)
    into v_conditions
    from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance',
                      'management_approval']) with ordinality as c(key, n)
    left join ticks t on t.condition = c.key and t.undone_at is null;

  return jsonb_build_object(
    'opportunityId', p_opportunity_id,
    'eligible', v_eligible,
    'ready', v_eligible and cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing),
    'conditions', v_conditions);
end;
$$;

-- SORs with a Contract Date and where they stand. Scope 'all' for those who see the releases; an
-- Operations Position Holder who is none of them gets only the SORs waiting for their own tick.
create or replace function public.commission_release_readiness()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_all boolean := public._commission_sees_releases(v_viewer);
  v_rows jsonb;
begin
  if not v_all and not public._commission_is_operations_holder(v_viewer) then
    raise exception 'You cannot see Commission Releases.' using errcode = '42501';
  end if;

  with picked as materialized (
    select o.id, o.sor_code, o.serial_no, o.project_title, o.client_name, o.contract_date,
           public._commission_sor_missing(o) as missing
      from sales_opportunities o
     where o.contract_date is not null and public._commission_sor_eligible(o)
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'opportunityId', p.id,
             'sorNo', coalesce(p.sor_code, 'SOR-' || p.serial_no),
             'projectTitle', p.project_title,
             'clientName', p.client_name,
             'contractDate', p.contract_date,
             'ready', cardinality(p.missing) = 0,
             'missing', to_jsonb(p.missing))
           order by p.contract_date, p.id), '[]'::jsonb)
    into v_rows
    from picked p
   where v_all
      or ('project_completion' = any (p.missing)
          and public._commission_may_tick('project_completion', p.id, v_viewer));

  return jsonb_build_object('scope', case when v_all then 'all' else 'mine' end, 'rows', v_rows);
end;
$$;

revoke all on function public._commission_sees_releases(uuid) from public, anon, authenticated;
revoke all on function public._commission_may_tick(text, uuid, uuid) from public, anon, authenticated;
revoke all on function public._commission_is_operations_holder(uuid) from public, anon, authenticated;
revoke all on function public._commission_sor_eligible(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_sor_missing(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_sor_ready(uuid) from public, anon, authenticated;
revoke all on function public._commission_release_sync(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._commission_lock_sor(uuid) from public, anon, authenticated;

revoke all on function public.commission_tick_condition(uuid, text, date) from public, anon;
revoke all on function public.commission_undo_condition(uuid, text, text) from public, anon;
revoke all on function public.commission_sor_conditions(uuid) from public, anon;
revoke all on function public.commission_release_readiness() from public, anon;
grant execute on function public.commission_tick_condition(uuid, text, date) to authenticated;
grant execute on function public.commission_undo_condition(uuid, text, text) to authenticated;
grant execute on function public.commission_sor_conditions(uuid) to authenticated;
grant execute on function public.commission_release_readiness() to authenticated;
