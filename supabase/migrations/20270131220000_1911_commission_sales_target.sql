-- #1911 (spec #1898): the yearly sales target and the Sales Target Deduction, the second step of the chain of
-- cuts (20270131205000 explains the chain).
--
-- THE RESULT of a target year (1 April to 31 March) is the contract value of every SOR with a Contract Date in it,
-- against the target a Super Admin typed for that year. Lost, deleted, practice and Retail SORs are left out by the
-- same rule that says what earns commission (_commission_sor_eligible), so an SOR from an online store lead that is
-- not a Retail order counts. _commission_sales_result is the one place that works it out.
--
-- ROUNDING. The result is cut down to a whole percent before the table is read, and the table's rows are whole
-- percents from 0 to 99 with no gap and no overlap. So every result is in exactly one row, and one a centavo under
-- the target is 99, never 100. From 100 on nothing is taken off, and no row can say otherwise.
--
-- THE DEDUCTION is on a May release only, for the target year that ended on 31 March before it, and only when that
-- year starts on or after the day cuts start (_commission_cuts_start): May 2028 is the first. It is on every Sales
-- share on that release, also of a sale from an earlier year, and on no other share of the same person.
--
-- WHEN IT IS FIXED. It is live until the May release is approved, so a sale typed in late still counts. Then
-- commission_releases.cut_inputs keeps the target, what was sold, the result and the table, and nothing moves. The
-- target of that year cannot be typed over after that; the table can, for the years to come.
-- A sale can change the result between the two Final Approvers. No trigger on every save of an SOR watches for it:
-- the yes keeps a fingerprint of the cuts it was given for (_commission_release_stale_yeses), the second approval
-- compares it, clears a first yes that no longer fits and asks again. That is early enough, because until then
-- nothing is fixed. Typing a target or the table does say so at once (_commission_release_cuts_moved).
--
-- WHO SEES WHAT. A person in Sales (_commission_in_sales) and the full view read the result as a whole
-- percent. What was sold and the target are in the full view's data only, also in the reason of a cut: it names the
-- percentage, and its detail is not sent to anyone else. The table of targets is granted to nobody.
--
-- No percentage and no target is here: both are typed on the Formula tab. The helpers (a leading _) check no caller
-- and are granted to nobody.

create table if not exists public.commission_sales_targets (
  year_start date primary key check (extract(month from year_start) = 4 and extract(day from year_start) = 1),
  target numeric(18, 2) not null check (target > 0)
);
comment on table public.commission_sales_targets is
  'The company''s sales target per target year, by its 1 April (#1911). Typed on the Formula tab. An amount only the full view may see: read it through commission_sales_target().';
alter table public.commission_sales_targets enable row level security;
revoke all on public.commission_sales_targets from public, anon, authenticated;

create table if not exists public.commission_sales_target_bands (
  from_percent smallint primary key check (from_percent between 0 and 99),
  to_percent smallint not null check (to_percent between 0 and 99),
  take_percent numeric(5, 2) not null check (take_percent between 0 and 100),
  constraint commission_sales_target_bands_order check (from_percent <= to_percent)
);
comment on table public.commission_sales_target_bands is
  'The policy''s deduction table (#1911): how much is taken off a Sales share at each result below the target, in whole percents. From 100 on nothing is. Typed on the Formula tab; empty until then.';
alter table public.commission_sales_target_bands enable row level security;
revoke all on public.commission_sales_target_bands from public, anon, authenticated;
grant select on public.commission_sales_target_bands to authenticated;
drop policy if exists commission_sales_target_bands_read on public.commission_sales_target_bands;
create policy commission_sales_target_bands_read on public.commission_sales_target_bands for select to authenticated using (true);

-- Every subject of #1898, in each file that sets this list: running one file again never takes a later one's away.
alter table public.commission_change_log drop constraint if exists commission_change_log_subject_check;
alter table public.commission_change_log add constraint commission_change_log_subject_check
  check (subject in ('position_holders', 'sor_departments', 'manager_position', 'grade_points', 'kpi_bands', 'cut_start',
                     'negligence_rates', 'sales_target', 'sales_target_bands'));

-- The result. -----------------------------------------------------------------------------------------------

-- The 1 April that starts the target year a day is in.
create or replace function public._commission_sales_year(p_day date)
returns date
language sql
immutable
set search_path = public
as $$ select make_date(extract(year from p_day - interval '3 months')::integer, 4, 1) $$;

create or replace function public._commission_sales_year_name(p_year date)
returns text
language sql
stable
set search_path = public
as $$ select to_char(p_year, 'FMMon YYYY') || ' to ' || to_char(p_year + interval '11 months', 'FMMon YYYY') $$;

-- Whether the year's May release is approved: nothing about the year counts for anything after that.
create or replace function public._commission_sales_year_done(p_year date)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (select 1 from commission_releases r
                  where r.kind = 'may' and r.status <> 'draft' and r.year = extract(year from p_year) + 1);
$$;

-- { yearStart, year (its name), target, sold, result, table: [{ from, to, take }], from, to, take }
-- result: whole percent, rounded down; null with no target. take: what comes off a Sales share: 0 from 100 on, null
-- while it is not known.
create or replace function public._commission_sales_result(p_year date)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
           'yearStart', p_year, 'year', public._commission_sales_year_name(p_year),
           'target', t.target, 'sold', s.sold, 'result', x.result,
           'table', coalesce((select jsonb_agg(jsonb_build_object('from', a.from_percent, 'to', a.to_percent, 'take', a.take_percent) order by a.from_percent desc)
                                from commission_sales_target_bands a), '[]'::jsonb),
           'from', b.from_percent, 'to', b.to_percent,
           'take', case when x.result >= 100 then 0 else b.take_percent end)
    from (select coalesce(sum(o.expected_value), 0) as sold
            from sales_opportunities o
           where o.contract_date >= p_year and o.contract_date < (p_year + interval '1 year')::date
             and public._commission_sor_eligible(o)) s
    left join commission_sales_targets t on t.year_start = p_year
   -- div is exact: a division that rounds could make 100 of a result just under it.
   cross join lateral (select case when t.target is not null then greatest(div(s.sold * 100, t.target), 0) end as result) x
    left join commission_sales_target_bands b on x.result between b.from_percent and b.to_percent;
$$;

-- Who is in Sales, so who reads how far the company is: whoever holds the Sales right on the access engine (at any
-- level), is named as Deal Owner, Closing Sales, Supporting Sales or Sales Director on an SOR that earns commission,
-- won or still open, or holds a Position in the Sales Commission Department today. So a salesperson who has not won
-- anything yet reads it too.
create or replace function public._commission_in_sales(p_employee_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (select 1 from employees e where e.id = p_employee_id and not coalesce(e.is_deleted, false))
     and (exists (select 1 from _access_held a where a.employee_id = p_employee_id and a.right_key = 'sales')
          or exists (select 1 from sales_opportunities o
                      where p_employee_id in (o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
                        and public._commission_sor_eligible(o))
          or exists (select 1 from commission_position_holders h
                       join commission_positions p on p.id = h.position_id
                       join commission_departments d on d.id = p.department_id
                      where h.employee_id = p_employee_id and h.opportunity_id is null
                        and coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
                        and public._commission_holds_on(h.starts_on, h.ends_on, public._commission_kpi_today())));
$$;

-- The three functions of this kind of cut. ------------------------------------------------------------------

-- Null where the release has no Sales Target Deduction: a November release, the catch-up, and a target year that
-- started before the day cuts start.
create or replace function public._commission_inputs_sales_target(p_release_id uuid, p_people uuid[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select public._commission_sales_result(y.year_start)
    from commission_releases r
   cross join lateral (select make_date(r.year - 1, 4, 1) as year_start) y
   where r.id = p_release_id and r.kind = 'may' and y.year_start >= public._commission_cuts_start();
$$;

create or replace function public._commission_cut_sales_target(
  p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
returns table (percent numeric, reason text, detail jsonb)
language sql
stable
set search_path = public
as $$
  select (p_inputs->>'take')::numeric,
         'The company reached ' || (p_inputs->>'result') || '% of its sales target for ' || (p_inputs->>'year') || '. The deduction table takes '
           || trim_scale((p_inputs->>'take')::numeric) || '% off every Sales share.',
         p_inputs - 'table'
   where p_is_sales and (p_inputs->>'take')::numeric > 0;
$$;

-- Only when somebody who is paid from the release has a Sales share on it: otherwise there is nothing to lower.
create or replace function public._commission_blockers_sales_target(p_release_id uuid, p_people uuid[], p_inputs jsonb)
returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
language sql
stable
set search_path = public
as $$
  select m.kind, null::uuid, null::uuid, m.message
    from (select 'sales_target' as kind, 'The sales target for ' || (p_inputs->>'year') || ' is not typed yet. A Super Admin types it on the Formula tab.' as message
           where p_inputs->>'yearStart' is not null and p_inputs->>'target' is null
          union all
          select 'sales_target_table', 'The company is below its sales target for ' || (p_inputs->>'year') || ', and the deduction table is not typed yet. A Super Admin types it on the Formula tab.'
           where p_inputs->>'target' is not null and p_inputs->>'take' is null) m
   where exists (select 1
                   from commission_release_lines l
                  cross join lateral jsonb_array_elements(public._commission_release_line_copy(l)->'people') p
                  cross join lateral jsonb_array_elements(p->'parts') x
                  cross join lateral public._commission_part_department(x) d
                  where l.release_id = p_release_id and l.status = 'in_release'
                    and (p->'employee'->>'id')::uuid = any (p_people) and d.is_sales);
$$;

-- Reading it. -----------------------------------------------------------------------------------------------

-- Null for someone who is not in Sales. Otherwise { fullView, years: [{ yearStart, year, releaseYear, isOver, result,
-- take }] }: the target year that is running and, until its May release is approved, the one before, newest first.
-- Years before cuts start are not there. Without a target there is no result: only the full view gets that row.
-- The full view also gets target and sold on each year, and targets: [{ yearStart, year, target, open }], one per
-- year a target is or can be typed for.
create or replace function public.commission_sales_target()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean := public._commission_full_view(v_viewer);
  v_today date := public._commission_kpi_today();
  v_now date := public._commission_sales_year(v_today);
  v_start date := public._commission_cuts_start();
  v_years jsonb;
begin
  if not v_full and not public._commission_in_sales(v_viewer) then
    return null;
  end if;
  select coalesce(jsonb_agg(
           jsonb_build_object('yearStart', y.day, 'year', s.r->'year', 'releaseYear', extract(year from y.day) + 1, 'isOver', y.day < v_now,
                              'result', s.r->'result', 'take', s.r->'take')
           || case when v_full then jsonb_build_object('target', s.r->'target', 'sold', s.r->'sold') else '{}'::jsonb end order by y.day desc), '[]'::jsonb)
    into v_years
    from (select v_now as day union all select (v_now - interval '1 year')::date) y
   cross join lateral (select public._commission_sales_result(y.day) as r) s
   where y.day >= v_start and not public._commission_sales_year_done(y.day)
     and (v_full or s.r->>'result' is not null);

  return jsonb_build_object('fullView', v_full, 'years', v_years)
    || case when not v_full then '{}'::jsonb else jsonb_build_object('targets', (
         select coalesce(jsonb_agg(jsonb_build_object('yearStart', a.day, 'year', public._commission_sales_year_name(a.day), 'target', t.target, 'open', a.open) order by a.day desc), '[]'::jsonb)
           from (select d.day, d.day >= v_start and not public._commission_sales_year_done(d.day) as open
                   from (select t.year_start as day from commission_sales_targets t
                         union
                         -- From the first year with a deduction to the one after this year.
                         select g::date from generate_series(public._commission_sales_year((v_start + interval '1 year' - interval '1 day')::date)::timestamp,
                                                             (greatest(v_now, public._commission_sales_year(v_start)) + interval '1 year'), interval '1 year') g) d) a
           left join commission_sales_targets t on t.year_start = a.day
          where a.open or t.target is not null)) end;
end;
$$;

-- Typing it. ------------------------------------------------------------------------------------------------

-- Sets the target of one year, given by its 1 April. Super Admin only, and not once its May release is approved.
create or replace function public.commission_set_sales_target(p_year date, p_target numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old numeric;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set the sales target.' using errcode = '42501';
  end if;
  if p_year is null or not isfinite(p_year) or p_year <> public._commission_sales_year(p_year) then
    raise exception 'A target year starts on 1 April. Pick the year again.' using errcode = '22023';
  -- Also what is not a number: it sorts above every amount.
  elsif p_target is null or p_target <= 0 or p_target >= 1e15 or p_target <> round(p_target, 2) then
    raise exception 'Type the target as an amount above 0, with at most two decimals.' using errcode = '22023';
  end if;
  -- Not while a release that uses it is being approved.
  perform public._commission_lock_releases(false);
  if p_year < public._commission_cuts_start() then
    raise exception 'Cuts start on %, after this year started, so it has no Sales Target Deduction. Pick a later year.', to_char(public._commission_cuts_start(), 'FMMon FMDD, YYYY')
      using errcode = '22023';
  elsif public._commission_sales_year_done(p_year) then
    raise exception 'The May % release is already Approved, so this target can''t change.', extract(year from p_year) + 1 using errcode = 'AP409';
  end if;
  -- One change at a time, so the history shows the true old value.
  lock table commission_sales_targets in share row exclusive mode;
  select t.target into v_old from commission_sales_targets t where t.year_start = p_year;
  if v_old is not distinct from p_target then
    return;
  end if;
  insert into commission_sales_targets (year_start, target) values (p_year, p_target)
  on conflict (year_start) do update set target = excluded.target;
  insert into commission_change_log (subject, label, old_value, new_value, actor_id)
  values ('sales_target', 'Sales target ' || public._commission_sales_year_name(p_year),
          case when v_old is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('target', v_old)) end,
          jsonb_build_array(jsonb_build_object('target', p_target)), v_actor);
  perform public._commission_release_cuts_moved('The sales target changed.');
end;
$$;

-- Sets the whole deduction table at once: a list of rows, each with from and to (the first and last whole percent of
-- the target it is for) and take (the percentage taken off). Super Admin only. Each whole percent from 0 to 99 is in
-- exactly one row.
create or replace function public.commission_set_sales_target_bands(p_bands jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_next integer := 0;
  v_old jsonb;
  v_new jsonb;
  b record;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set the deduction table.' using errcode = '42501';
  end if;
  if p_bands is null or jsonb_typeof(p_bands) <> 'array' or jsonb_array_length(p_bands) = 0 then
    raise exception 'Type at least one row.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_bands) x
              where jsonb_typeof(x->'from') is distinct from 'number' or jsonb_typeof(x->'to') is distinct from 'number'
                 or jsonb_typeof(x->'take') is distinct from 'number') then
    raise exception 'Each row needs a first percent, a last percent and what is taken off.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_bands) x cross join lateral unnest(array[(x->>'from')::numeric, (x->>'to')::numeric]) n
              where n not between 0 and 99 or n <> trunc(n)) then
    raise exception 'The rows are whole percents from 0 to 99. From 100%% on nothing is taken off.' using errcode = '22023';
  end if;
  for b in
    select (x->>'from')::numeric::integer as first, (x->>'to')::numeric::integer as last, (x->>'take')::numeric as take
      from jsonb_array_elements(p_bands) x order by 1, 2
  loop
    if b.first > b.last then
      raise exception 'The row from % to % goes the wrong way. Type the lower percent first.', b.first, b.last using errcode = '22023';
    elsif b.first > v_next then
      raise exception 'There is a gap: no row holds %.', case when b.first - 1 = v_next then v_next::text else v_next || ' to ' || b.first - 1 end using errcode = '22023';
    elsif b.first < v_next then
      raise exception 'Two rows overlap: both hold %.', b.first using errcode = '22023';
    elsif b.take not between 0 and 100 or b.take <> round(b.take, 2) then
      raise exception 'Type what is taken off for a result from % to %: 0 to 100 percent, at most two decimals.', b.first, b.last using errcode = '22023';
    end if;
    v_next := b.last + 1;
  end loop;
  if v_next <= 99 then
    raise exception 'There is a gap: no row holds %.', case when v_next = 99 then '99' else v_next || ' to 99' end using errcode = '22023';
  end if;

  perform public._commission_lock_releases(false);
  -- One change at a time, so the history shows the true old values.
  lock table commission_sales_target_bands in share row exclusive mode;
  select coalesce(jsonb_agg(jsonb_build_object('from', from_percent, 'to', to_percent, 'take', take_percent) order by from_percent desc), '[]'::jsonb)
    into v_old from commission_sales_target_bands;
  delete from commission_sales_target_bands where true;
  insert into commission_sales_target_bands (from_percent, to_percent, take_percent)
  select (x->>'from')::numeric, (x->>'to')::numeric, (x->>'take')::numeric from jsonb_array_elements(p_bands) x;
  select jsonb_agg(jsonb_build_object('from', from_percent, 'to', to_percent, 'take', take_percent) order by from_percent desc)
    into v_new from commission_sales_target_bands;

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, label, old_value, new_value, actor_id)
    values ('sales_target_bands', 'Sales target deduction table', v_old, v_new, v_actor);
    perform public._commission_release_cuts_moved('The deduction table of the sales target changed.');
  end if;
end;
$$;

-- Who may call what. ----------------------------------------------------------------------------------------
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('_commission_sales_year', '_commission_sales_year_name', '_commission_sales_year_done', '_commission_sales_result',
                         '_commission_in_sales', '_commission_inputs_sales_target', '_commission_cut_sales_target', '_commission_blockers_sales_target')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('commission_sales_target', 'commission_set_sales_target', 'commission_set_sales_target_bands')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
