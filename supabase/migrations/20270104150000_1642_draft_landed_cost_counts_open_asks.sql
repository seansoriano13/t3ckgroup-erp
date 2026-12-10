-- #1642 + #1643 (spec #1641, ADR 0059): the Draft Landed Cost counts every open Charge or Freight ask, and Landed Cost
-- is Final only with no ask of any kind open.
--
--   * _ipas_landed_cost: an open ask (no close date) with a charge kind, or the Freight purpose, joins the
--     pool at the amount asked. In pesos it is taken as it is; in the PO's currency it converts at the
--     IPAS's blended rate; in any other currency it is left out and reported, while the rest of the figure
--     still shows. Once the ask is paid it is closed, so the recorded Charge counts instead (never both).
--     Down payment, balance and full payment asks never count (the goods are counted at the PO price).
--   * The result gains `reasons` (what keeps the figure a Draft: not marked final, payments without pesos,
--     open asks and asks left out for their currency) and `totals.asksPhp` (the counted asks, in pesos).
--   * `status` is 'final' only when all three hold: marked final (LC Odoo Done, or the IPAS is filed), every payment
--     has its pesos, and no ask of any kind is open (a Charge or Freight ask, one left out for its currency, or a
--     Down payment / Balance / Full payment ask: paying one moves the blended rate). A supplier ask adds nothing to
--     the pool; it only keeps the figure a Draft. Marking LC Odoo Done with an ask open is still allowed; the figure
--     reads Draft until the ask is paid, then Final with no new mark. The stored code stays 'provisional' for a
--     Draft; every word a person reads says Draft.
--   * An ask opened, changed, withdrawn, paid or removed runs the same "clear section 3 when Landed Cost
--     moved" step a charge change runs. It compares fingerprints, so a payment that matches its ask exactly
--     clears nothing.
-- Latest before: 20261224120100_1192_supplier_billed_freight_in_landed_cost.sql.
--
-- SAFE TO RUN AT ANY TIME: one function replacement, one trigger function and one trigger.

create or replace function public._ipas_landed_cost(p_ipas_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ipas      public.ipas;
  v_currency  text;
  v_php       boolean;
  v_split     text;
  v_used      text;
  v_final     boolean;
  v_php_paid  numeric;
  v_foreign   numeric;
  v_payments  integer;
  v_rate      numeric := 1;
  v_rate_json jsonb := null;
  v_charges   numeric;
  v_fees      numeric;
  v_shipping  numeric;
  v_freight   numeric := 0;
  v_pool      numeric;
  v_lines     jsonb;
  v_goods     numeric;
  v_base      jsonb;
  r           record;
  v_ref       numeric;
  v_ref_date  date;
  v_est_php   numeric;
  v_est_n     integer := 0;
  v_est_php_t numeric := 0;
  v_estimates jsonb := '[]'::jsonb;
  v_ship_c    numeric := 0;
  v_asks      numeric := 0;
  v_ask_cur   text;
  v_ask_c     numeric;
  v_ask_items jsonb := '[]'::jsonb;
  v_ask_n     integer := 0;
  v_ask_pool  integer := 0;
  v_ask_in    integer := 0;
begin
  select * into v_ipas from public.ipas where id = p_ipas_id;
  if not found then
    return null;
  end if;

  v_currency := v_ipas.odoo_copy #>> '{po,currency}';
  v_php := upper(btrim(coalesce(v_currency, ''))) = 'PHP';
  v_split := case when v_ipas.landed_cost_split in ('value', 'quantity', 'equal') then v_ipas.landed_cost_split else 'value' end;
  v_final := v_ipas.state = 'filed' or v_ipas.computation_status in ('lc_odoo_done', 'checked');

  v_base := jsonb_build_object(
    'currency', v_currency,
    'isForeign', not v_php,
    'rate', null,
    'split', v_split,
    'usedSplit', v_split,
    'estimate', false,
    'estimates', '[]'::jsonb,
    'reasons', null,
    'lines', '[]'::jsonb,
    'totals', null
  );

  -- Only lines that are goods being bought: a quantity above zero.
  if not exists (
    select 1
    from jsonb_array_elements(case when jsonb_typeof(v_ipas.odoo_copy -> 'lines') = 'array' then v_ipas.odoo_copy -> 'lines' else '[]'::jsonb end) as e(l)
    where public._lc_num(e.l ->> 'quantity') > 0
  ) then
    return v_base || jsonb_build_object('status', 'unavailable', 'reason', 'no_lines');
  end if;

  -- A foreign PO converts at what was actually paid: combined pesos taken from the bank / combined
  -- amount. A payment whose "Pesos taken from the bank" is still blank (#604) is taken at the
  -- Reference Rate of its payment date instead, which makes the whole figure an estimate. That
  -- estimate is only ever worked out here, on the way out; nothing is written back.
  if not v_php then
    v_php_paid := 0;
    v_foreign := 0;
    v_payments := 0;
    for r in
      select p.id, p.kind, p.paid_on, p.amount,
             case when p.forex_rate > 0 then round(p.amount * p.forex_rate, 2) else p.php_debited end as pesos
      from public.ipas_payments p
      where p.ipas_id = p_ipas_id and p.amount > 0
      order by p.paid_on, p.id
    loop
      v_payments := v_payments + 1;
      v_foreign := v_foreign + r.amount;
      if r.pesos > 0 then
        v_est_php := r.pesos;
        v_php_paid := v_php_paid + r.pesos;
      else
        v_ref := null;
        select rr.php_per_unit, rr.rate_date into v_ref, v_ref_date
        from public.reference_rate(v_currency, r.paid_on) rr;
        if v_ref is null then
          return v_base || jsonb_build_object('status', 'unavailable', 'reason', 'no_reference_rate');
        end if;
        v_est_php := round(r.amount * v_ref, 2);
        v_php_paid := v_php_paid + v_est_php;
        v_est_php_t := v_est_php_t + v_est_php;
        v_est_n := v_est_n + 1;
        v_estimates := v_estimates || jsonb_build_object(
          'paymentId', r.id, 'kind', r.kind, 'paidOn', r.paid_on, 'amount', r.amount,
          'referenceRate', v_ref, 'rateDate', v_ref_date, 'php', v_est_php);
      end if;
      if r.kind = 'shipping_fee' then
        v_ship_c := v_ship_c + round(v_est_php * 100);
      end if;
    end loop;
    if v_payments = 0 or v_foreign = 0 then
      return v_base || jsonb_build_object('status', 'unavailable', 'reason', 'no_payments');
    end if;
    v_rate := v_php_paid / v_foreign;
    v_rate_json := jsonb_build_object(
      'rate', v_rate, 'phpDebited', v_php_paid, 'foreignPaid', v_foreign, 'payments', v_payments,
      'estimatedPayments', v_est_n, 'estimatedPhp', v_est_php_t);
  end if;

  -- The pool, in centavos: every charge, every charge fee and every shipping fee.
  select coalesce(sum(round(coalesce(c.amount_php, 0) * 100)), 0) into v_charges
  from public.ipas_charges c where c.ipas_id = p_ipas_id;
  select
    coalesce(sum(round(coalesce(p.charge_fee_php, 0) * 100)), 0),
    coalesce(sum(case when p.kind = 'shipping_fee'
      then round(coalesce(case when v_php then p.amount else case when p.forex_rate > 0 then round(p.amount * p.forex_rate, 2) else p.php_debited end end, 0) * 100) else 0 end), 0)
    into v_fees, v_shipping
  from public.ipas_payments p where p.ipas_id = p_ipas_id;
  -- A foreign payment's shipping fee is its pesos, or its estimated pesos while those are blank.
  if not v_php then
    v_shipping := v_ship_c;
  end if;
  -- Freight (#709). Its own amount is the freight when one is typed; the older shipping-fee payments
  -- then no longer count (they would be the same freight twice). Freight in the PO's currency converts
  -- at the blended rate; a peso freight is taken as it is; any other currency can't be converted.
  if v_ipas.freight_amount is not null then
    v_shipping := 0;
    if upper(btrim(coalesce(v_ipas.freight_currency, 'PHP'))) <> 'PHP'
       and (v_php or upper(btrim(v_ipas.freight_currency)) <> upper(btrim(coalesce(v_currency, '')))) then
      return v_base || jsonb_build_object('status', 'unavailable', 'reason', 'freight_currency');
    end if;
    -- #1192: supplier-billed or not, Freight joins the pool once.
    if upper(btrim(coalesce(v_ipas.freight_currency, 'PHP'))) = 'PHP' then
      v_freight := round(v_ipas.freight_amount * 100);
    else
      v_freight := round(v_ipas.freight_amount * v_rate * 100);
    end if;
  end if;
  -- Open asks (#1642, #1643): every open Charge or Freight ask joins the pool at the amount asked. A supplier ask
  -- never joins it, but any open ask keeps the figure a Draft.
  for r in
    select a.id, a.amount,
           upper(btrim(coalesce(nullif(btrim(a.currency), ''), v_currency, ''))) as cur,
           coalesce(o.label, case a.purpose when 'full_payment' then 'Full payment' when 'charge' then 'Charge' else public._ipas_ask_purpose_label(a.purpose) end) as kind_label,
           (a.charge_kind_id is not null or a.purpose in ('charge', 'freight')) as in_pool
      from public.ipas_payment_asks a
      left join public.ipas_options o on o.id = a.charge_kind_id
     where a.ipas_id = p_ipas_id
       and a.closed_at is null
     order by a.asked_at, a.id
  loop
    v_ask_cur := r.cur;
    v_ask_c := null;
    if not r.in_pool then
      null;
    elsif v_ask_cur = 'PHP' then
      v_ask_c := round(r.amount * 100);
    elsif not v_php and v_ask_cur = upper(btrim(coalesce(v_currency, ''))) then
      v_ask_c := round(r.amount * v_rate * 100);
    end if;
    v_ask_n := v_ask_n + 1;
    if r.in_pool then
      v_ask_pool := v_ask_pool + 1;
    end if;
    if v_ask_c is not null then
      v_asks := v_asks + v_ask_c;
      v_ask_in := v_ask_in + 1;
    end if;
    v_ask_items := v_ask_items || jsonb_build_object(
      'askId', r.id, 'kind', r.kind_label, 'currency', r.cur, 'amount', r.amount,
      'inPool', r.in_pool, 'counted', v_ask_c is not null);
  end loop;
  v_pool := v_charges + v_freight + v_fees + v_shipping + v_asks;

  with lines as (
    select e.ord, e.l as line,
      public._lc_num(e.l ->> 'quantity') as qty,
      coalesce(public._lc_num(e.l ->> 'price_unit'), 0) as price
    from jsonb_array_elements(case when jsonb_typeof(v_ipas.odoo_copy -> 'lines') = 'array' then v_ipas.odoo_copy -> 'lines' else '[]'::jsonb end)
      with ordinality as e(l, ord)
    where public._lc_num(e.l ->> 'quantity') > 0
  ),
  goods as (
    select lines.*, round(qty * price * v_rate * 100) as goods_c from lines
  ),
  -- By value needs value to spread over; with nothing priced it falls back to equal.
  used as (
    select case when v_split = 'value' and not (coalesce(sum(goods_c), 0) > 0) then 'equal' else v_split end as split,
           coalesce(sum(goods_c), 0) as goods_total
    from goods
  ),
  weighted as (
    select goods.*, case used.split when 'value' then goods_c when 'quantity' then qty else 1 end as w
    from goods, used
  ),
  exact as (
    select weighted.*, case when sum(w) over () > 0 then v_pool * w / sum(w) over () else 0 end as x from weighted
  ),
  -- Largest remainder: floors first, then one centavo each to the largest remainders.
  ranked as (
    select exact.*, floor(x) as fl,
      row_number() over (order by x - floor(x) desc, ord) as rn,
      v_pool - sum(floor(x)) over () as left_over
    from exact
  ),
  shared as (
    select ranked.*, fl + case when rn <= left_over then 1 else 0 end as share_c from ranked
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'lineId', coalesce(line -> 'line_id', 'null'::jsonb),
      'name', coalesce(line -> 'name', '""'::jsonb),
      'brand', coalesce(line -> 'brand', 'null'::jsonb),
      'unit', coalesce(line -> 'unit', 'null'::jsonb),
      'quantity', qty,
      'unitPriceForeign', price,
      'unitPricePhp', round(price * v_rate * 100) / 100,
      'goodsPhp', goods_c / 100,
      'spreadPhp', share_c / 100,
      'landedPhp', (goods_c + share_c) / 100,
      'landedPerUnitPhp', round((goods_c + share_c) / qty) / 100
    ) order by ord), '[]'::jsonb),
    coalesce(sum(goods_c), 0),
    (select used.split from used)
    into v_lines, v_goods, v_used
  from shared;

  return v_base || jsonb_build_object(
    'status', case when v_final and v_est_n = 0 and v_ask_n = 0 then 'final' else 'provisional' end,
    'estimate', v_est_n > 0,
    'estimates', v_estimates,
    'reason', null,
    'reasons', jsonb_build_object(
      'notMarkedFinal', not v_final,
      'paymentsWithoutPesos', v_est_n,
      'openAsks', jsonb_build_object(
        'count', v_ask_n,
        'countedCount', v_ask_in,
        'countedPhp', v_asks / 100,
        'leftOutCount', v_ask_pool - v_ask_in,
        'items', v_ask_items)),
    'rate', v_rate_json,
    'usedSplit', v_used,
    'lines', v_lines,
    'totals', jsonb_build_object(
      'goodsPhp', v_goods / 100,
      'chargesPhp', v_charges / 100,
      'freightPhp', v_freight / 100,
      'asksPhp', v_asks / 100,
      'chargeFeesPhp', v_fees / 100,
      'shippingFeesPhp', v_shipping / 100,
      'spreadPhp', v_pool / 100,
      'landedPhp', (v_goods + v_pool) / 100
    )
  );
end;
$$;

comment on function public._ipas_landed_cost(uuid) is '#1642/#1643: open Charge and Freight asks join the pool; Final needs LC Odoo Done, every payment with its pesos and no open ask of any kind (ADR 0059). Latest before: 20261224120100.';

-- ---------------------------------------------------------------------------
-- An ask that moves the figure clears section 3, the way a charge change does.
-- ---------------------------------------------------------------------------
create or replace function public.ipas_lc_ask_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text;
begin
  if tg_op = 'DELETE' then
    v_reason := 'Ask for payment removed';
  elsif tg_op = 'INSERT' then
    v_reason := 'Ask for payment opened';
  elsif old.closed_at is null and new.closed_at is not null then
    v_reason := case when new.closed_reason = 'withdrawn' then 'Ask for payment withdrawn' else 'Ask for payment paid' end;
  elsif old.closed_at is not null and new.closed_at is null then
    v_reason := 'Ask for payment reopened';
  else
    v_reason := 'Ask for payment changed';
  end if;
  perform public._ipas_clear_section_3_for_lc(
    case when tg_op = 'DELETE' then old.ipas_id else new.ipas_id end,
    v_reason
  );
  return null;
end;
$$;

revoke all on function public.ipas_lc_ask_changed() from public, anon, authenticated;

drop trigger if exists ipas_payment_asks_lc_clear on public.ipas_payment_asks;
create trigger ipas_payment_asks_lc_clear
  after insert or delete or update of amount, currency, purpose, charge_kind_id, closed_at on public.ipas_payment_asks
  for each row execute function public.ipas_lc_ask_changed();
