-- Draft Landed Cost always has a figure (ADR 0060, from Purchasing's ask to see the Draft before freight is paid).
--
--   * A foreign-currency IPAS with nothing paid yet no longer reads "Not available". The Draft converts at the
--     Reference Rate of the day the IPAS was raised (a fixed day, so the figure does not move overnight), and
--     says so (`reasons.noPaymentsYet`, `rate.referenceRate`, `rate.rateDate`). Only with no Reference Rate at
--     all is there still no figure ('no_payments').
--   * A blank charge (no amount yet) counts as zero, as before, and now keeps the figure a Draft: `status` is
--     'final' only with no blank charge. `reasons.blankCharges` names each one ({ count, items: [{ chargeId, kind }] }).
--   * An open Charge or Freight ask in a currency that is neither pesos nor the PO's converts at the Reference
--     Rate of the day it was asked for, instead of being left out. It is left out only with no Reference Rate.
--     Each ask item gains `referenceRate` and `rateDate` (null unless that rate was used).
--   * Everything else is as 20270104150000_1642_draft_landed_cost_counts_open_asks.sql left it.
-- Latest before: 20270104150000_1642_draft_landed_cost_counts_open_asks.sql.
--
-- SAFE TO RUN AT ANY TIME: one function replacement.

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
  v_ask_ref   numeric;
  v_ask_day   date;
  v_ask_rate  numeric;
  v_ask_rdate date;
  v_no_pay    boolean := false;
  v_blank_n   integer := 0;
  v_blank     jsonb := '[]'::jsonb;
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
      -- Nothing paid yet (ADR 0060): the Draft converts at the Reference Rate of the day the IPAS was
      -- raised, so the figure stays put from day to day. With no Reference Rate either, there is no figure.
      v_ref := null;
      select rr.php_per_unit, rr.rate_date into v_ref, v_ref_date
      from public.reference_rate(v_currency, (v_ipas.created_at at time zone 'Asia/Manila')::date) rr;
      if v_ref is null then
        return v_base || jsonb_build_object('status', 'unavailable', 'reason', 'no_payments');
      end if;
      v_no_pay := true;
      v_rate := v_ref;
      v_rate_json := jsonb_build_object(
        'rate', v_rate, 'phpDebited', 0, 'foreignPaid', 0, 'payments', 0,
        'estimatedPayments', 0, 'estimatedPhp', 0,
        'referenceRate', v_ref, 'rateDate', v_ref_date);
    else
      v_rate := v_php_paid / v_foreign;
      v_rate_json := jsonb_build_object(
        'rate', v_rate, 'phpDebited', v_php_paid, 'foreignPaid', v_foreign, 'payments', v_payments,
        'estimatedPayments', v_est_n, 'estimatedPhp', v_est_php_t);
    end if;
  end if;

  -- The pool, in centavos: every charge, every charge fee and every shipping fee.
  select coalesce(sum(round(coalesce(c.amount_php, 0) * 100)), 0) into v_charges
  from public.ipas_charges c where c.ipas_id = p_ipas_id;
  -- A blank charge (no amount yet) counts as zero in the Draft and keeps it a Draft (ADR 0060). Named, so the
  -- team knows what to chase. Same test as isBlankCharge: amount_php is null (0 counts as filled).
  select count(*),
         coalesce(jsonb_agg(jsonb_build_object('chargeId', c.id, 'kind', coalesce(o.label, 'Charge')) order by c.created_at, c.id), '[]'::jsonb)
    into v_blank_n, v_blank
  from public.ipas_charges c
  left join public.ipas_options o on o.id = c.kind_id
  where c.ipas_id = p_ipas_id and c.amount_php is null;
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
    select a.id, a.amount, a.asked_at,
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
    v_ask_rate := null;
    v_ask_rdate := null;
    if not r.in_pool then
      null;
    elsif v_ask_cur = 'PHP' then
      v_ask_c := round(r.amount * 100);
    elsif not v_php and v_ask_cur = upper(btrim(coalesce(v_currency, ''))) then
      v_ask_c := round(r.amount * v_rate * 100);
    else
      -- Any other currency (ADR 0060): the Reference Rate of the day it was asked for (the bill's day). Left out
      -- only when there is no Reference Rate for it.
      v_ask_day := (coalesce(r.asked_at, now()) at time zone 'Asia/Manila')::date;
      v_ask_ref := null;
      select rr.php_per_unit, rr.rate_date into v_ask_ref, v_ask_rdate
      from public.reference_rate(v_ask_cur, v_ask_day) rr;
      if v_ask_ref is not null then
        v_ask_rate := v_ask_ref;
        v_ask_c := round(r.amount * v_ask_ref * 100);
      end if;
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
      'inPool', r.in_pool, 'counted', v_ask_c is not null,
      'referenceRate', v_ask_rate, 'rateDate', v_ask_rdate);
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
    'status', case when v_final and v_est_n = 0 and v_ask_n = 0 and v_blank_n = 0 and not v_no_pay then 'final' else 'provisional' end,
    'estimate', v_est_n > 0,
    'estimates', v_estimates,
    'reason', null,
    'reasons', jsonb_build_object(
      'notMarkedFinal', not v_final,
      'paymentsWithoutPesos', v_est_n,
      'noPaymentsYet', v_no_pay,
      'blankCharges', jsonb_build_object('count', v_blank_n, 'items', v_blank),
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

comment on function public._ipas_landed_cost(uuid) is 'ADR 0060: a Draft with nothing paid converts at the Reference Rate of the day the IPAS was raised; blank charges count as zero and keep it a Draft; a third-currency ask converts at the Reference Rate of its day. Latest before: 20270104150000.';
