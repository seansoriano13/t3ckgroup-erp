-- Importation charges in any currency (Purchasing feedback 2026-12-02): a charge can be typed in USD
-- or another currency with the rate Purchasing agreed. The pesos (amount_php) stay the one figure
-- Landed Cost adds up; the currency, the amount in it and the rate are kept beside it for the record.
-- A charge with no currency is in pesos, as before.

alter table public.ipas_charges add column if not exists currency text;
alter table public.ipas_charges add column if not exists amount_foreign numeric(14,2);
alter table public.ipas_charges add column if not exists rate numeric(14,6);

alter table public.ipas_charges drop constraint if exists ipas_charges_currency_chk;
alter table public.ipas_charges add constraint ipas_charges_currency_chk check (
  (currency is null and amount_foreign is null and rate is null)
  or (currency ~ '^[A-Z]{3}$' and currency <> 'PHP' and amount_foreign > 0 and rate > 0)
);

comment on column public.ipas_charges.currency is
  'The currency the charge was typed in; null when it is in pesos. amount_php is always the pesos (amount_foreign x rate).';

create or replace function public.ipas_set_charge_currency(p_charge_id uuid, p_currency text, p_amount numeric, p_rate numeric)
returns public.ipas_charges
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_money_writer('ipas_set_charge_currency');
  v_ipas_id uuid;
  v_before public.ipas_charges;
  v_row public.ipas_charges;
  v_currency text := upper(nullif(btrim(coalesce(p_currency, '')), ''));
  v_amount numeric := round(p_amount, 2);
begin
  select ipas_id into v_ipas_id from public.ipas_charges where id = p_charge_id;
  if v_ipas_id is null then
    raise exception 'ipas_set_charge_currency: charge % not found', p_charge_id using errcode = '22023';
  end if;
  perform public._ipas_lock_open('ipas_set_charge_currency', v_ipas_id);
  select * into v_before from public.ipas_charges where id = p_charge_id for update;

  if v_currency is null or v_currency = 'PHP' then
    -- Back to pesos: the pesos stay as they are.
    if v_before.currency is null then
      return v_before;
    end if;
    update public.ipas_charges set currency = null, amount_foreign = null, rate = null
     where id = v_before.id returning * into v_row;
  else
    if v_currency !~ '^[A-Z]{3}$' then
      raise exception 'ipas_set_charge_currency: give the currency as three letters, like USD' using errcode = '22023';
    end if;
    if v_amount is null or v_amount <= 0 then
      raise exception 'ipas_set_charge_currency: the amount must be more than zero' using errcode = '22023';
    end if;
    if p_rate is null or p_rate <= 0 then
      raise exception 'ipas_set_charge_currency: give the rate, in pesos for one %', v_currency using errcode = '22023';
    end if;
    if v_before.currency is not distinct from v_currency
       and v_before.amount_foreign is not distinct from v_amount
       and v_before.rate is not distinct from p_rate
       and v_before.amount_php is not distinct from round(v_amount * p_rate, 2) then
      return v_before;
    end if;
    update public.ipas_charges
       set currency = v_currency, amount_foreign = v_amount, rate = p_rate, amount_php = round(v_amount * p_rate, 2)
     where id = v_before.id returning * into v_row;
  end if;

  perform public._ipas_write_event(v_ipas_id, v_actor, 'charge_changed', jsonb_build_object(
    'charge_id', v_row.id,
    'kind', (select o.label from public.ipas_options o where o.id = v_row.kind_id),
    'changes', jsonb_build_object('currency', jsonb_build_object('from', v_before.currency, 'to', v_row.currency))
  ));
  return v_row;
end;
$$;

revoke all on function public.ipas_set_charge_currency(uuid, text, numeric, numeric) from public, anon;
grant execute on function public.ipas_set_charge_currency(uuid, text, numeric, numeric) to authenticated;
