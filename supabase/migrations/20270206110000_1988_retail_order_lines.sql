-- ===========================================================================
-- #1988 (spec #1984): the products on each Retail Order, read from Odoo.
--
-- retail_order_lines holds one row per Odoo order line. Only the sync (service
-- role) writes them, through save_retail_order_lines(); whoever may read the
-- Retail Order may read its lines, and nobody else.
--
-- On retail_orders:
--   lines_tried_on  the day Odoo was last asked for the products.
--   lines_due_on    the day the scheduled sync asks next; null = nothing due.
--                   Orders stored before this migration stay null, so nothing
--                   fills them in by itself (docs/runbooks/retail-products-fill-in.md).
--                   An order stored after it is due at once.
--
-- SAFE TO RUN TWICE: every object is added only when missing or replaced.
-- ===========================================================================

alter table public.retail_orders add column if not exists lines_tried_on date;
-- Added without a default first, so existing rows keep null; the default is for new rows only.
alter table public.retail_orders add column if not exists lines_due_on date;
alter table public.retail_orders
  alter column lines_due_on set default ((now() at time zone 'Asia/Manila')::date);

comment on column public.retail_orders.lines_tried_on is
  'The day Odoo was last asked for this order''s products (Asia/Manila).';
comment on column public.retail_orders.lines_due_on is
  'The day the scheduled sync asks Odoo for this order''s products next; null when nothing is due.';

create index if not exists retail_orders_lines_due_idx
  on public.retail_orders (lines_due_on) where lines_due_on is not null;

create table if not exists public.retail_order_lines (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  retail_order_id uuid not null references public.retail_orders (id) on delete cascade,
  odoo_line_id integer not null,
  odoo_product_id integer not null,
  product_name text not null,
  quantity numeric not null,
  unit_price numeric not null default 0
);

-- Reading an order again replaces its lines, never doubles them.
create unique index if not exists retail_order_lines_order_line_key
  on public.retail_order_lines (retail_order_id, odoo_line_id);

alter table public.retail_order_lines enable row level security;

revoke all on public.retail_order_lines from public, anon, authenticated;
grant select on public.retail_order_lines to authenticated;
grant all on public.retail_order_lines to service_role;

-- The subquery runs under retail_orders' own policy: the same readers, always.
drop policy if exists "Retail order readers can view its lines" on public.retail_order_lines;
create policy "Retail order readers can view its lines" on public.retail_order_lines
  for select
  to authenticated
  using (exists (select 1 from public.retail_orders o where o.id = retail_order_lines.retail_order_id));

-- An order whose amount, state or Odoo id changed is read again: its lines may have changed too.
create or replace function public.retail_orders_lines_due_again()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if new.amount is distinct from old.amount
     or new.odoo_state is distinct from old.odoo_state
     or new.odoo_so_id is distinct from old.odoo_so_id then
    new.lines_due_on := (now() at time zone 'Asia/Manila')::date;
  end if;
  return new;
end;
$function$;

revoke all on function public.retail_orders_lines_due_again() from public, anon, authenticated;

drop trigger if exists retail_orders_lines_due_again on public.retail_orders;
create trigger retail_orders_lines_due_again
before update on public.retail_orders
for each row execute function public.retail_orders_lines_due_again();

-- The one way lines are written. In one transaction:
--   p_lines null  Odoo does not know the order: keep what is stored.
--   p_lines []    Odoo knows it and it has no product line.
--   otherwise     replace the order's lines with these.
-- An order left with no lines is due again tomorrow. A change to the lines
-- leaves a history line (ADR 0061); the sync is not a person, so it names nobody.
create or replace function public.save_retail_order_lines(p_order_id uuid, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the Odoo sync, with the service role).
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_number text;
  v_before text;
  v_after text;
  v_has_lines boolean;
begin
  -- The row lock keeps two runs from replacing one order's lines at once.
  select o.odoo_so_number into v_number from public.retail_orders o where o.id = p_order_id for update;
  if not found then
    return;
  end if;

  select string_agg(l.quantity::float8 || ' x ' || l.product_name || ' at ' || l.unit_price::float8, ', ' order by l.odoo_line_id)
    into v_before from public.retail_order_lines l where l.retail_order_id = p_order_id;

  if p_lines is not null then
    delete from public.retail_order_lines where retail_order_id = p_order_id;
    insert into public.retail_order_lines
      (retail_order_id, odoo_line_id, odoo_product_id, product_name, quantity, unit_price)
    select p_order_id, x.odoo_line_id, x.odoo_product_id, x.product_name, x.quantity, x.unit_price
      from jsonb_to_recordset(p_lines)
        as x(odoo_line_id integer, odoo_product_id integer, product_name text, quantity numeric, unit_price numeric);
  end if;

  select string_agg(l.quantity::float8 || ' x ' || l.product_name || ' at ' || l.unit_price::float8, ', ' order by l.odoo_line_id)
    into v_after from public.retail_order_lines l where l.retail_order_id = p_order_id;
  v_has_lines := v_after is not null;

  update public.retail_orders
     set lines_tried_on = v_today,
         lines_due_on = case when v_has_lines then null else v_today + 1 end
   where id = p_order_id;

  if v_before is distinct from v_after then
    insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
    values (
      null, 'SYSTEM', 'RETAIL_ORDER', p_order_id::text,
      'Products on ' || v_number || ' read from Odoo: was ' || coalesce(v_before, 'no product')
        || ', now ' || coalesce(v_after, 'no product') || '.',
      jsonb_build_object('from', v_before, 'to', v_after)
    );
  end if;
end;
$function$;

revoke all on function public.save_retail_order_lines(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_retail_order_lines(uuid, jsonb) to service_role;
