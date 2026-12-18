-- M1: an S0 line priced at ₱0 is "included" in the line above it (#700). The
-- costing sheet shows its ABC and Final Offer as ₱0 ("incl") and treats them as
-- filled, so the Bid Decision card says every line has a Final Offer. Nobody
-- types a price on such a line, so its stored Final Offer and ABC stay blank,
-- and the database counted it as missing: the totals came back blank and
-- deciding the bid failed with "every Tender Line needs a Final Offer".
--
-- The database now applies the sheet's rule (shapeMatrix in
-- costingMatrixService.js): a line from the S0 whose S0 unit price is ₱0, and
-- which is not the matrix's first line (by position, then created_at), counts
-- as ₱0 for ABC and Final Offer. A price typed on it still wins.
-- The helper runs as its caller: only the two definer totals below call it.

create or replace function public._costing_line_prices_for_totals(p_matrix_id uuid)
returns table (tender_line_id uuid, quantity numeric, abc_unit numeric, final_offer_unit numeric)
language sql
stable
security invoker
set search_path to 'public'
as $function$
  select
    x.id,
    x.quantity,
    case when x.included then coalesce(x.abc_unit, 0) else x.abc_unit end,
    case when x.included then coalesce(x.final_offer_unit, 0) else x.final_offer_unit end
  from (
    select
      l.id,
      l.quantity,
      p.abc_unit,
      p.final_offer_unit,
      l.source = 'sor_line'
        and public.costing_quotation_price_unit(l.id) = 0
        and row_number() over (order by l.position, l.created_at) > 1 as included
    from public.costing_tender_lines l
    left join public.costing_tender_line_prices p on p.tender_line_id = l.id
    where l.matrix_id = p_matrix_id
  ) x
$function$;

revoke all on function public._costing_line_prices_for_totals(uuid) from public, anon, authenticated;
grant execute on function public._costing_line_prices_for_totals(uuid) to service_role;

create or replace function public.costing_offer_total(p_matrix_id uuid)
returns numeric
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case
    when m.offer_mode = 'total_only' then (case when count(l.tender_line_id) > 0 then m.offer_total end)
    when count(l.tender_line_id) > 0 and count(l.tender_line_id) filter (where l.final_offer_unit is null) = 0
      then sum(round(l.final_offer_unit * l.quantity, 2))
  end
  from public.costing_matrices m
  left join lateral public._costing_line_prices_for_totals(m.id) l on true
  where m.id = p_matrix_id
  group by m.offer_mode, m.offer_total
$function$;

create or replace function public.costing_bid_totals(p_matrix_id uuid)
returns table (final_offer_total numeric, abc_total numeric, line_count integer, missing_offer integer, missing_abc integer)
language sql
stable
security definer
set search_path to 'public'
as $function$
  select
    public.costing_offer_total(m.id),
    case when m.abc_mode = 'total_only' then (case when count(l.tender_line_id) > 0 then m.abc_total end)
         when count(l.tender_line_id) > 0 and count(l.tender_line_id) filter (where l.abc_unit is null) = 0
         then sum(round(l.abc_unit * l.quantity, 2)) end,
    count(l.tender_line_id)::integer,
    case when m.offer_mode = 'total_only' then (case when count(l.tender_line_id) > 0 and m.offer_total is null then 1 else 0 end)
         else (count(l.tender_line_id) filter (where l.final_offer_unit is null))::integer end,
    case when m.abc_mode = 'total_only' then (case when count(l.tender_line_id) > 0 and m.abc_total is null then 1 else 0 end)
         else (count(l.tender_line_id) filter (where l.abc_unit is null))::integer end
  from public.costing_matrices m
  left join lateral public._costing_line_prices_for_totals(m.id) l on true
  where m.id = p_matrix_id
  group by m.id, m.abc_mode, m.abc_total, m.offer_mode, m.offer_total
$function$;
