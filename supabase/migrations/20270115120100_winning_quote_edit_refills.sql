-- P3: a line's winner fills the request line's price and the Component's
-- Acquire, Offer Specification and documents, but only at the moment of the
-- pick. Editing the winning quote afterwards (its price, its description or
-- brochure), or the winning supplier's currency or comparison rate, left the
-- old figures in place, so the request and the Costing Matrix kept a price
-- the Canvass no longer showed. Those edits now fill again from the winner.
-- A Purchased (locked) line is left as it was.

-- Runs with the rights of the triggers below that call it (they are the only callers).
create or replace function public._canvass_refill_winners(p_supplier_id uuid, p_item_id uuid default null)
returns void
language plpgsql
set search_path to 'public'
as $$
declare
  v_item uuid;
begin
  for v_item in
    select w.item_id
      from public.request_canvass_winners w
     where w.supplier_id = p_supplier_id
       and (p_item_id is null or w.item_id = p_item_id)
       and not public.canvass_item_is_locked(w.item_id)
     order by w.item_id
  loop
    perform public.canvass_fill_from_winner(v_item, p_supplier_id);
  end loop;
end;
$$;

revoke all on function public._canvass_refill_winners(uuid, uuid) from public, anon, authenticated;
grant execute on function public._canvass_refill_winners(uuid, uuid) to service_role;

create or replace function public.request_canvass_quotes_refill_winner()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.description is distinct from old.description or new.brochure is distinct from old.brochure then
    perform public._canvass_refill_winners(new.supplier_id, new.item_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_request_canvass_quotes_refill_winner on public.request_canvass_quotes;
create trigger trg_request_canvass_quotes_refill_winner
  after update of description, brochure on public.request_canvass_quotes
  for each row execute function public.request_canvass_quotes_refill_winner();

create or replace function public.request_canvass_quote_prices_refill_winner()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_quote public.request_canvass_quotes;
begin
  if tg_op = 'UPDATE' and new.unit_price is not distinct from old.unit_price then
    return null;
  end if;
  select * into v_quote from public.request_canvass_quotes q where q.id = new.quote_id;
  if v_quote.id is not null then
    perform public._canvass_refill_winners(v_quote.supplier_id, v_quote.item_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_request_canvass_quote_prices_refill_winner on public.request_canvass_quote_prices;
create trigger trg_request_canvass_quote_prices_refill_winner
  after insert or update of unit_price on public.request_canvass_quote_prices
  for each row execute function public.request_canvass_quote_prices_refill_winner();

create or replace function public.request_canvass_supplier_prices_refill_winner()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if tg_op = 'UPDATE' and new.comparison_rate is not distinct from old.comparison_rate then
    return null;
  end if;
  perform public._canvass_refill_winners(new.supplier_id);
  return null;
end;
$$;

drop trigger if exists trg_request_canvass_supplier_prices_refill_winner on public.request_canvass_supplier_prices;
create trigger trg_request_canvass_supplier_prices_refill_winner
  after insert or update of comparison_rate on public.request_canvass_supplier_prices
  for each row execute function public.request_canvass_supplier_prices_refill_winner();

create or replace function public.request_canvass_suppliers_refill_winner()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.currency is distinct from old.currency then
    perform public._canvass_refill_winners(new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_request_canvass_suppliers_refill_winner on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_refill_winner
  after update of currency on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_refill_winner();

revoke all on function public.request_canvass_quotes_refill_winner() from public, anon, authenticated;
revoke all on function public.request_canvass_quote_prices_refill_winner() from public, anon, authenticated;
revoke all on function public.request_canvass_supplier_prices_refill_winner() from public, anon, authenticated;
revoke all on function public.request_canvass_suppliers_refill_winner() from public, anon, authenticated;
