-- #1311 (spec #1307, findings B2 and B4).
--
--   B2  canvass_save_quote refuses a Cancelled or Cannot source line: a winner on such a line is
--       refused, so a quote there could never be used.
--   B4  The winner check asks "may this person pick a winner?" before it counts suppliers, so a
--       person without Purchasing is told they are not allowed instead of "needs three suppliers".
--       The service role (no auth.uid()) is trusted, as before.
--
-- Named after staging's latest migration so it replaces the #969 and #956 versions on a replay.

create or replace function public.canvass_save_quote(p_supplier_id uuid, p_item_id uuid, p_quote jsonb, p_price jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_canvass uuid;
  v_quote   public.request_canvass_quotes;
  v_status  text;
begin
  p_quote := coalesce(p_quote, '{}'::jsonb);
  p_price := coalesce(p_price, '{}'::jsonb);

  select s.canvass_id into v_canvass from public.request_canvass_suppliers s where s.id = p_supplier_id;
  if v_canvass is null then
    raise exception 'canvass_save_quote: that supplier is not on a Canvass you can see' using errcode = 'P0002';
  end if;

  select i.status into v_status from public.purchase_request_items i where i.id = p_item_id;
  if v_status in ('cancelled', 'cannot_source') then
    raise exception 'This line is %, so it can''t take a quote.',
      case v_status when 'cancelled' then 'Cancelled' else 'Cannot source' end
      using errcode = '22023';
  end if;

  insert into public.request_canvass_quotes (
    canvass_id, supplier_id, item_id, brand, description, source_link, brochure, remarks, created_by
  ) values (
    v_canvass, p_supplier_id, p_item_id,
    p_quote ->> 'brand',
    p_quote ->> 'description',
    p_quote ->> 'source_link',
    case when jsonb_typeof(p_quote -> 'brochure') = 'array' then p_quote -> 'brochure' else '[]'::jsonb end,
    p_quote ->> 'remarks',
    public.get_employee_id()
  )
  on conflict (supplier_id, item_id) do update set
    brand       = case when p_quote ? 'brand' then excluded.brand else request_canvass_quotes.brand end,
    description = case when p_quote ? 'description' then excluded.description else request_canvass_quotes.description end,
    source_link = case when p_quote ? 'source_link' then excluded.source_link else request_canvass_quotes.source_link end,
    brochure    = case when p_quote ? 'brochure' then excluded.brochure else request_canvass_quotes.brochure end,
    remarks     = case when p_quote ? 'remarks' then excluded.remarks else request_canvass_quotes.remarks end
  returning * into v_quote;

  -- The price row is money: the table refuses a caller who may not read it, so only a money
  -- reader writes it.
  if public.canvass_can_read_money(v_canvass) then
    insert into public.request_canvass_quote_prices (quote_id, unit_price)
    values (v_quote.id, nullif(p_price ->> 'unit_price', '')::numeric)
    on conflict (quote_id) do update set
      unit_price = case when p_price ? 'unit_price' then excluded.unit_price else request_canvass_quote_prices.unit_price end;
  end if;

  return to_jsonb(v_quote);
end
$$;

grant execute on function public.canvass_save_quote(uuid, uuid, jsonb, jsonb) to authenticated;

create or replace function public.request_canvass_winners_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item   uuid := case when tg_op = 'DELETE' then old.item_id else new.item_id end;
  v_status text;
  v_canvass uuid;
begin
  select i.status into v_status from public.purchase_request_items i where i.id = v_item;
  -- The line is going (a cascade): nothing left to protect.
  if not found then
    return coalesce(new, old);
  end if;

  if public.canvass_lock_applies() and public.canvass_item_is_locked(v_item) then
    raise exception 'This line is Purchased, so its winner and reason can''t change. A Super Admin can unlock it.'
      using errcode = '55000';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  -- The person first: someone without Purchasing is not allowed, whatever the supplier count.
  if auth.uid() is not null and not public.canvass_can_write() then
    raise exception 'You are not allowed to pick a Canvass winner.' using errcode = '42501';
  end if;

  if v_status = 'cancelled' then
    raise exception 'A cancelled line can''t get a winner.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(new.reason, ''))) = 0 then
    raise exception 'A winner needs a reason.' using errcode = '22023';
  end if;

  select q.canvass_id into v_canvass
    from public.request_canvass_quotes q
   where q.supplier_id = new.supplier_id and q.item_id = new.item_id;
  if v_canvass is null then
    raise exception 'That supplier did not quote this line.' using errcode = '23503';
  end if;
  if not public.canvass_suppliers_covered(v_canvass) then
    raise exception 'A winner needs three suppliers, or a No other supplier note for the missing ones.' using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    new.chosen_by := coalesce(new.chosen_by, public.get_employee_id());
  end if;
  new.reason := btrim(new.reason);
  return new;
end
$$;
