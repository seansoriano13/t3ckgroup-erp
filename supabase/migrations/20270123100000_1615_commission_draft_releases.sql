-- #1615 (spec #1605): Draft Commission Releases. Ready SORs join the Draft by themselves; each line can
-- take a Commission Adjustment, be held back, or be marked paid outside the app. A Draft's line shows
-- live figures (#1616 keeps the fixed copy). Reads and writes go through the functions below only.

-- ---------------------------------------------------------------------------
-- Tables. No direct grants.
-- ---------------------------------------------------------------------------
create table if not exists public.commission_releases (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('may', 'november', 'catch_up')),
  year integer not null,
  coverage_start date,
  coverage_end date not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'released')),
  created_by uuid not null references public.employees (id),
  created_at timestamptz not null default now(),
  -- There is only the 2026 catch-up.
  check (kind <> 'catch_up' or year = 2026)
);
create unique index if not exists commission_releases_kind_year_key on public.commission_releases (kind, year);
create unique index if not exists commission_releases_one_draft_key on public.commission_releases ((true)) where status = 'draft';

-- 'removed': the SOR stopped being ready while the release was a Draft; it can come back.
-- 'held_back' and 'paid_outside' are kept with who, when and why, and never come back on this release.
create table if not exists public.commission_release_lines (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.commission_releases (id) on delete cascade,
  opportunity_id uuid not null references public.sales_opportunities (id) on delete cascade,
  status text not null default 'in_release' check (status in ('in_release', 'removed', 'held_back', 'paid_outside')),
  reason text,
  acted_by uuid references public.employees (id),
  acted_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists commission_release_lines_release_sor_key
  on public.commission_release_lines (release_id, opportunity_id);
-- An SOR is never on two releases, and one paid outside the app is never on any.
create unique index if not exists commission_release_lines_one_release_key
  on public.commission_release_lines (opportunity_id) where status in ('in_release', 'paid_outside');

-- One Commission Adjustment per person per line, on all that person's shares. The events keep what it was.
create table if not exists public.commission_release_adjustments (
  line_id uuid not null references public.commission_release_lines (id) on delete cascade,
  employee_id uuid not null references public.employees (id),
  percent numeric(6,3) not null check (percent >= 0 and percent <= 100),
  reason text not null,
  set_by uuid not null references public.employees (id),
  set_at timestamptz not null default now(),
  primary key (line_id, employee_id)
);

-- History (ADR 0061). Never a peso amount.
create table if not exists public.commission_release_events (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.commission_releases (id) on delete cascade,
  opportunity_id uuid references public.sales_opportunities (id) on delete cascade,
  action text not null
    check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'held_back', 'paid_outside')),
  detail jsonb not null default '{}'::jsonb,
  reason text,
  actor_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists commission_release_events_release_idx
  on public.commission_release_events (release_id, opportunity_id, created_at);

alter table public.commission_releases enable row level security;
alter table public.commission_release_lines enable row level security;
alter table public.commission_release_adjustments enable row level security;
alter table public.commission_release_events enable row level security;
revoke all on public.commission_releases, public.commission_release_lines,
  public.commission_release_adjustments, public.commission_release_events
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Joining and leaving the Draft
-- ---------------------------------------------------------------------------
-- Making a release holds this alone; whatever puts one SOR on or off the Draft shares it, so neither
-- can miss the other. #1616 takes it alone to approve a release.
create or replace function public._commission_lock_releases(p_alone boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_alone then
    perform pg_advisory_xact_lock(hashtextextended('commission_releases', 0));
  else
    perform pg_advisory_xact_lock_shared(hashtextextended('commission_releases', 0));
  end if;
end;
$$;

-- Puts one SOR on the Draft, or takes it off, as it now stands. The caller holds the SOR's row.
create or replace function public._commission_release_place(p_opportunity_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_draft commission_releases;
  v_wanted boolean;
  v_changed integer := 0;
begin
  perform public._commission_lock_releases(false);
  select * into v_draft from commission_releases where status = 'draft';
  if not found then
    return;
  end if;
  v_wanted := public._commission_sor_ready(p_opportunity_id)
    and exists (select 1 from commission_release_conditions c
                 where c.opportunity_id = p_opportunity_id and c.condition = 'full_collection'
                   and c.undone_at is null and c.collected_on <= v_draft.coverage_end);

  if v_wanted then
    if exists (select 1 from commission_release_lines
                where opportunity_id = p_opportunity_id and status in ('in_release', 'paid_outside')) then
      return;
    end if;
    -- A held-back line stays as it is: that SOR waits for the next Draft.
    insert into commission_release_lines as l (release_id, opportunity_id)
    values (v_draft.id, p_opportunity_id)
    on conflict (release_id, opportunity_id) do update
      set status = 'in_release', reason = null, acted_by = null, acted_at = null
      where l.status = 'removed';
    get diagnostics v_changed = row_count;
    if v_changed > 0 then
      insert into commission_release_events (release_id, opportunity_id, action, actor_id)
      values (v_draft.id, p_opportunity_id, 'joined', p_actor);
    end if;
  else
    update commission_release_lines
       set status = 'removed', reason = p_reason, acted_by = p_actor, acted_at = now()
     where release_id = v_draft.id and opportunity_id = p_opportunity_id and status = 'in_release';
    if found then
      insert into commission_release_events (release_id, opportunity_id, action, reason, actor_id)
      values (v_draft.id, p_opportunity_id, 'left', p_reason, p_actor);
    end if;
  end if;
end;
$$;

-- #1614's hook, after every tick and undo. #1616 refuses an undo here once the release is Approved.
create or replace function public._commission_release_sync(p_opportunity_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Waits for an unfinished save of the SOR, and makes the next one wait for this tick.
  perform 1 from sales_opportunities where id = p_opportunity_id for share;
  perform public._commission_release_place(p_opportunity_id, p_reason, p_actor);
end;
$$;

-- The SOR itself changed. Never stops the save.
create or replace function public._commission_release_sor_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Without a Full Collection tick an SOR is on no Draft and cannot join one.
  if not exists (select 1 from commission_release_conditions
                  where opportunity_id = new.id and condition = 'full_collection' and undone_at is null) then
    return null;
  end if;
  begin
    perform public._commission_release_place(new.id, 'The SOR was changed.', public.get_employee_id());
  exception when others then
    raise warning 'commission release: SOR % was not placed: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists commission_release_sor_changed on public.sales_opportunities;
create trigger commission_release_sor_changed
  after update of contract_date, expected_value, is_deleted, is_scratch, is_retail,
                  status, flow_stage_id, flow_snapshot_id, sale_type_id
  on public.sales_opportunities
  for each row
  when ((old.contract_date, old.expected_value, old.is_deleted, old.is_scratch, old.is_retail,
         old.status, old.flow_stage_id, old.flow_snapshot_id, old.sale_type_id)
        is distinct from
        (new.contract_date, new.expected_value, new.is_deleted, new.is_scratch, new.is_retail,
         new.status, new.flow_stage_id, new.flow_snapshot_id, new.sale_type_id))
  execute function public._commission_release_sor_changed();

-- ---------------------------------------------------------------------------
-- Making a release
-- ---------------------------------------------------------------------------
create or replace function public.commission_create_release(p_kind text, p_year integer default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_year integer := case when p_kind = 'catch_up' then coalesce(p_year, 2026) else p_year end;
  v_start date;
  v_end date;
  v_id uuid;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can make a Commission Release.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('may', 'november', 'catch_up') then
    raise exception 'Choose May, November or the 2026 catch-up.' using errcode = '22023';
  end if;
  if v_year is null or v_year not between 2026 and 2100 or (p_kind = 'catch_up' and v_year <> 2026) then
    raise exception 'Give a year from 2026. The catch-up is for 2026 only.' using errcode = '22023';
  end if;
  if p_kind = 'may' then
    v_start := make_date(v_year - 1, 10, 1);
    v_end := make_date(v_year, 3, 31);
  elsif p_kind = 'november' then
    v_start := make_date(v_year, 4, 1);
    v_end := make_date(v_year, 9, 30);
  else
    v_end := make_date(2026, 12, 31);
  end if;

  -- Wait out any unfinished save of a candidate SOR, before holding anything that save would need.
  perform 1 from sales_opportunities o
    where o.id in (select c.opportunity_id from commission_release_conditions c
                    where c.condition = 'full_collection' and c.undone_at is null and c.collected_on <= v_end)
    order by o.id
    for share;
  perform public._commission_lock_releases(true);

  if exists (select 1 from commission_releases where kind = p_kind and year = v_year) then
    raise exception 'That Commission Release was already made.' using errcode = '23505';
  end if;
  if exists (select 1 from commission_releases where status = 'draft') then
    raise exception 'Another Commission Release is still a Draft.' using errcode = '23505';
  end if;
  insert into commission_releases (kind, year, coverage_start, coverage_end, created_by)
  values (p_kind, v_year, v_start, v_end, v_actor)
  returning id into v_id;
  insert into commission_release_events (release_id, action, actor_id) values (v_id, 'created', v_actor);

  -- Every ready SOR collected by the end of the coverage that is on no release.
  with joined as (
    insert into commission_release_lines (release_id, opportunity_id)
    select v_id, c.opportunity_id
      from commission_release_conditions c
     where c.condition = 'full_collection' and c.undone_at is null and c.collected_on <= v_end
       and public._commission_sor_ready(c.opportunity_id)
       and not exists (select 1 from commission_release_lines l
                        where l.opportunity_id = c.opportunity_id and l.status in ('in_release', 'paid_outside'))
    returning opportunity_id
  )
  insert into commission_release_events (release_id, opportunity_id, action, actor_id)
  select v_id, opportunity_id, 'joined', v_actor from joined;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Line actions
-- ---------------------------------------------------------------------------
-- The line a Super Admin or the Commission Management list is about to act on, held until commit.
create or replace function public._commission_draft_line(p_line_id uuid, p_actor uuid, p_reason text)
returns public.commission_release_lines
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line commission_release_lines;
begin
  if not public._commission_can_override(p_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can change a release line.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  select * into v_line from commission_release_lines where id = p_line_id;
  if not found then
    raise exception 'That release line was not found.' using errcode = 'P0002';
  end if;
  perform public._commission_lock_sor(v_line.opportunity_id);
  perform public._commission_lock_releases(false);
  select * into v_line from commission_release_lines where id = p_line_id for update;
  if v_line.status <> 'in_release'
     or not exists (select 1 from commission_releases where id = v_line.release_id and status = 'draft') then
    raise exception 'This line is no longer on a Draft. Reload and try again.' using errcode = 'AP409';
  end if;
  return v_line;
end;
$$;

-- One line's full figures, live: what a Draft shows and what #1616 keeps. Unmasked, so never served as
-- it is to anyone without the full view. A person's parts are all their shares on the SOR, and one
-- adjustment reduces them all. What it takes off is kept by the company.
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
           p.amount * (1 - coalesce(x.percent, 0) / 100) as adjusted,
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
             'parts', parts, 'amount', amount, 'adjustment', adjustment, 'releaseAmount', adjusted)
           order by name, employee_id), '[]'::jsonb),
         coalesce(sum(amount), 0),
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
    -- Unfilled Sales roles, Positions with no holder and the Department Reserve Fund.
    'unassignedAmount', greatest(0, v_pool - v_total));
end;
$$;

-- Sets, changes or (p_percent null) removes one person's Commission Adjustment on one line.
create or replace function public.commission_set_adjustment(
  p_line_id uuid,
  p_employee_id uuid,
  p_percent numeric,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_line commission_release_lines := public._commission_draft_line(p_line_id, v_actor, p_reason);
  v_old numeric;
  v_name text;
begin
  select percent into v_old from commission_release_adjustments where line_id = p_line_id and employee_id = p_employee_id;
  select name into v_name from employees where id = p_employee_id;

  if p_percent is null then
    delete from commission_release_adjustments where line_id = p_line_id and employee_id = p_employee_id;
    if not found then
      raise exception 'There is no Commission Adjustment to remove.' using errcode = 'P0002';
    end if;
  else
    if not p_percent between 0 and 100 then
      raise exception 'A Commission Adjustment takes off from 0 to 100 percent.' using errcode = '22023';
    end if;
    if not exists (select 1 from jsonb_array_elements(public._commission_release_line_figures(p_line_id)->'people') as s
                    where (s->'employee'->>'id')::uuid = p_employee_id) then
      raise exception 'That person has no share on this line.' using errcode = '22023';
    end if;
    insert into commission_release_adjustments (line_id, employee_id, percent, reason, set_by)
    values (p_line_id, p_employee_id, p_percent, btrim(p_reason), v_actor)
    on conflict (line_id, employee_id) do update
      set percent = excluded.percent, reason = excluded.reason, set_by = excluded.set_by, set_at = now();
  end if;

  insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
  values (v_line.release_id, v_line.opportunity_id,
          case when p_percent is null then 'adjustment_removed' else 'adjustment_set' end,
          jsonb_build_object('employeeId', p_employee_id, 'name', v_name, 'oldPercent', v_old, 'newPercent', p_percent),
          btrim(p_reason), v_actor);
end;
$$;

-- 'held_back': off this release, joins the next Draft. 'paid_outside': never joins any release.
create or replace function public.commission_set_line_aside(p_line_id uuid, p_how text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_line commission_release_lines := public._commission_draft_line(p_line_id, v_actor, p_reason);
begin
  if p_how is null or p_how not in ('held_back', 'paid_outside') then
    raise exception 'Hold the line back or mark it paid outside the app.' using errcode = '22023';
  end if;
  update commission_release_lines
     set status = p_how, reason = btrim(p_reason), acted_by = v_actor, acted_at = now()
   where id = p_line_id;
  insert into commission_release_events (release_id, opportunity_id, action, reason, actor_id)
  values (v_line.release_id, v_line.opportunity_id, p_how, btrim(p_reason), v_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads: the full view only. Anyone else gets no release and no line.
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_header(p_release public.commission_releases)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_release.id, 'kind', p_release.kind, 'year', p_release.year, 'status', p_release.status,
    'coverageStart', p_release.coverage_start, 'coverageEnd', p_release.coverage_end,
    'createdAt', p_release.created_at,
    'createdBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = p_release.created_by),
    'lineCount', (select count(*) from commission_release_lines l
                   where l.release_id = p_release.id and l.status = 'in_release'));
$$;

create or replace function public.commission_releases()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean := public._commission_full_view(v_viewer);
begin
  return jsonb_build_object(
    'canSee', v_full,
    'canManage', public._commission_can_override(v_viewer),
    'releases', case when v_full then coalesce(
      (select jsonb_agg(public._commission_release_header(r) order by r.coverage_end desc, r.created_at desc)
         from commission_releases r), '[]'::jsonb) else '[]'::jsonb end);
end;
$$;

create or replace function public.commission_release(p_release_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  with line as (
    select l.*,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then public._commission_release_line_figures(l.id)
                else jsonb_build_object(
                  'opportunityId', l.opportunity_id, 'sorNo', l.sor_no, 'projectTitle', l.project_title,
                  'clientName', l.client_name, 'reason', l.reason, 'actedAt', l.acted_at,
                  'actedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.acted_by))
           end
           || jsonb_build_object('id', l.id, 'status', l.status, 'history', coalesce(
                (select jsonb_agg(jsonb_build_object(
                          'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                          'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
                        order by v.created_at)
                   from commission_release_events v
                  where v.release_id = p_release_id and v.opportunity_id = l.opportunity_id), '[]'::jsonb))
           order by l.client_name, l.sor_no, l.id), '[]'::jsonb)
    into v_lines
    from line l;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'lines', v_lines);
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may run what
-- ---------------------------------------------------------------------------
revoke all on function public._commission_lock_releases(boolean) from public, anon, authenticated;
revoke all on function public._commission_release_place(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._commission_release_sync(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._commission_release_sor_changed() from public, anon, authenticated;
revoke all on function public._commission_draft_line(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public._commission_release_line_figures(uuid) from public, anon, authenticated;
revoke all on function public._commission_release_header(public.commission_releases) from public, anon, authenticated;

revoke all on function public.commission_create_release(text, integer) from public, anon;
revoke all on function public.commission_set_adjustment(uuid, uuid, numeric, text) from public, anon;
revoke all on function public.commission_set_line_aside(uuid, text, text) from public, anon;
revoke all on function public.commission_releases() from public, anon;
revoke all on function public.commission_release(uuid) from public, anon;
grant execute on function public.commission_create_release(text, integer) to authenticated;
grant execute on function public.commission_set_adjustment(uuid, uuid, numeric, text) to authenticated;
grant execute on function public.commission_set_line_aside(uuid, text, text) to authenticated;
grant execute on function public.commission_releases() to authenticated;
grant execute on function public.commission_release(uuid) to authenticated;
