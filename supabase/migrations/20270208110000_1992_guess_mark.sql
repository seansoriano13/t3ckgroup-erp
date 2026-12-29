-- #1992 (spec #1989): "It's right" on a cost that looks like a round guess.
--
-- The "~" itself is worked out on screen from the figures the caller was sent (src/utils/guessMark.js),
-- so it says nothing to someone who is not sent the amount (ADR 0065). The database keeps only the answer:
--
--   What      who said it, when, the source if they have one, and the figure as it was.
--   Who       someone who is sent the figure and may change it, and not while a Go locks the sheet.
--   Read      by the tiers that read the figure.
--   Ends      when the figure changes or its row goes: the answer is removed in the same transaction.
--             The change has its own history line.
--   History   a line in costing_events on the figure's column (ADR 0061), so costing_history masks it.
--
-- Changes no figure. Idempotent.

create table if not exists public.costing_guess_oks (
  matrix_id    uuid not null references public.costing_matrices (id) on delete cascade,
  table_name   text not null,
  row_id       uuid not null,
  column_name  text not null,
  amount       numeric(18,2) not null,
  source       text,
  confirmed_by uuid references public.employees (id) on delete set null,
  confirmed_at timestamptz not null default now(),

  constraint costing_guess_oks_pkey primary key (table_name, row_id, column_name),
  constraint costing_guess_oks_table_chk
    check (table_name in ('costing_component_costs', 'costing_cost_rows', 'costing_matrix_money')),
  constraint costing_guess_oks_column_chk
    check (column_name in ('acquire_unit', 'final_acquire_unit', 'marketing')),
  constraint costing_guess_oks_source_chk
    check (source is null or length(btrim(source)) between 1 and 200)
);

create index if not exists costing_guess_oks_matrix_idx on public.costing_guess_oks (matrix_id);

comment on table public.costing_guess_oks is
  '#1992: a round cost somebody who may change it said is right. It goes when the figure changes.';

-- Read --------------------------------------------------------------------------------------------

create or replace function public.costing_guess_ok_readable(p_matrix_id uuid, p_table text, p_column text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- The caller's tier on this evaluation must be one that is sent the figure.
  select exists (
    select 1 from public.costing_column_tiers c
    where c.table_name = p_table and c.column_name = p_column
      and public.costing_tier(public.costing_matrix_opp(p_matrix_id)) = any (c.tiers)
  )
$$;

revoke all on function public.costing_guess_ok_readable(uuid, text, text) from public, anon;
grant execute on function public.costing_guess_ok_readable(uuid, text, text) to authenticated;

alter table public.costing_guess_oks enable row level security;

drop policy if exists costing_guess_oks_read on public.costing_guess_oks;
create policy costing_guess_oks_read on public.costing_guess_oks
  for select to authenticated
  using (public.costing_guess_ok_readable(matrix_id, table_name, column_name));

revoke all on public.costing_guess_oks from public, anon, authenticated;
grant select on public.costing_guess_oks to authenticated;

-- It's right --------------------------------------------------------------------------------------

create or replace function public.costing_confirm_guess(
  p_table text,
  p_row uuid,
  p_column text,
  p_seen numeric,
  p_source text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_who     uuid := public.get_employee_id();
  v_source  text := nullif(btrim(coalesce(p_source, '')), '');
  v_matrix  uuid;
  v_opp     uuid;
  v_amount  numeric;
  v_qty     numeric := 1;
  v_columns text[] := array[p_column];
  v_percent numeric;
begin
  if v_who is null then
    raise exception 'costing_guess: sign in first' using errcode = '42501';
  end if;

  if p_table = 'costing_component_costs' and p_column in ('acquire_unit', 'final_acquire_unit') then
    select case p_column when 'acquire_unit' then k.acquire_unit else k.final_acquire_unit end
      into v_amount
      from public.costing_component_costs k where k.component_id = p_row for update;
    v_matrix := public.costing_matrix_of(p_table, jsonb_build_object('component_id', p_row));
  elsif p_table = 'costing_cost_rows' and p_column in ('acquire_unit', 'final_acquire_unit') then
    -- An Other costs row is read as its amount: the unit cost times the quantity.
    select r.matrix_id, r.quantity, r.abc_pct,
           round(case p_column when 'acquire_unit' then r.acquire_unit else r.final_acquire_unit end * r.quantity, 2)
      into v_matrix, v_qty, v_percent, v_amount
      from public.costing_cost_rows r where r.id = p_row for update;
    -- A row typed as a percent of the ABC is changed through the percent too (#963).
    if v_percent is not null and p_column = 'acquire_unit' then
      v_columns := v_columns || 'abc_pct'::text;
    end if;
  elsif p_table = 'costing_matrix_money' and p_column = 'marketing' then
    select m.matrix_id, m.marketing into v_matrix, v_amount
      from public.costing_matrix_money m where m.matrix_id = p_row for update;
  else
    raise exception 'costing_guess: that figure takes no answer' using errcode = '22023';
  end if;

  v_opp := public.costing_matrix_opp(v_matrix);
  if v_opp is null then
    raise exception 'costing_guess: the figure was not found' using errcode = '22023';
  end if;
  if not public.costing_guess_ok_readable(v_matrix, p_table, p_column)
     or not exists (
       select 1
         from public.costing_column_bands b
        cross join lateral unnest(b.bands) as band
        where b.table_name = p_table and b.column_name = any (v_columns)
          and public.costing_in_band(v_opp, band)
     ) then
    raise exception 'costing_guess: only someone who may change this figure can say it is right' using errcode = '42501';
  end if;
  if exists (select 1 from public.costing_bid_decisions d
              where d.matrix_id = v_matrix and d.cleared_at is null and d.verdict = 'go') then
    raise exception 'costing_bid: the sheet is locked by a Go. Unlock it, with a reason, to change it' using errcode = '42501';
  end if;
  -- The answer is for the figure the person saw. A percent row's screen figure may differ by a centavo a unit.
  if v_amount is null or p_seen is null or abs(v_amount - p_seen) > greatest(v_qty, 1) * 0.01 then
    raise exception 'costing_guess: the figure has changed. Look at it again' using errcode = '22023';
  end if;
  if length(v_source) > 200 then
    raise exception 'costing_guess: the source takes up to 200 characters' using errcode = '22023';
  end if;

  insert into public.costing_guess_oks (matrix_id, table_name, row_id, column_name, amount, source, confirmed_by)
  values (v_matrix, p_table, p_row, p_column, v_amount, v_source, v_who)
  on conflict (table_name, row_id, column_name) do update
    set amount = excluded.amount, source = excluded.source, confirmed_by = excluded.confirmed_by, confirmed_at = now();

  insert into public.costing_events (matrix_id, actor_id, kind, detail)
  values (v_matrix, v_who, 'changed', jsonb_build_object(
    'table', p_table, 'row', p_row, 'column', p_column, 'old', v_amount, 'new', v_amount,
    'said', 'The round figure is right', 'source', v_source
  ));
end;
$$;

revoke all on function public.costing_confirm_guess(text, uuid, text, numeric, text) from public, anon;
grant execute on function public.costing_confirm_guess(text, uuid, text, numeric, text) to authenticated;

-- A changed figure is checked again ----------------------------------------------------------------

create or replace function public.costing_guess_oks_clear()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_row uuid;
begin
  v_row := (v_old ->> case tg_table_name
    when 'costing_component_costs' then 'component_id'
    when 'costing_cost_rows' then 'id'
    else 'matrix_id'
  end)::uuid;
  delete from public.costing_guess_oks g
   where g.table_name = tg_table_name and g.row_id = v_row
     and (
       tg_op = 'DELETE'
       or (v_new -> g.column_name) is distinct from (v_old -> g.column_name)
       -- An Other costs row's amount also moves with its quantity.
       or (tg_table_name = 'costing_cost_rows' and (v_new -> 'quantity') is distinct from (v_old -> 'quantity'))
     );
  return null;
end;
$$;

drop trigger if exists costing_guess_oks_clear on public.costing_component_costs;
create trigger costing_guess_oks_clear after update or delete on public.costing_component_costs
  for each row execute function public.costing_guess_oks_clear();
drop trigger if exists costing_guess_oks_clear on public.costing_cost_rows;
create trigger costing_guess_oks_clear after update or delete on public.costing_cost_rows
  for each row execute function public.costing_guess_oks_clear();
drop trigger if exists costing_guess_oks_clear on public.costing_matrix_money;
create trigger costing_guess_oks_clear after update or delete on public.costing_matrix_money
  for each row execute function public.costing_guess_oks_clear();
