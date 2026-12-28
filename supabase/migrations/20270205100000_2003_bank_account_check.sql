-- ==============================================================================
-- 20270205100000_2003_bank_account_check.sql  (#2003, spec #2002)
--
-- Payment waits until a new or changed bank account is checked. Purchasing calls
-- the supplier on a number we already had and writes it down, Finance confirms
-- (a different person), and only then can a payment be asked for or saved.
--
-- ipas_account_checks holds one row per (IPAS, supplier, account). An account is
-- trusted for a supplier once a confirmed row exists for it on any IPAS; without
-- an Odoo supplier id a check counts for that IPAS only. A rejected account is
-- locked for the supplier. The stop is enforced by BEFORE triggers on
-- ipas_payments and ipas_payment_asks, so every write path is covered.
--
-- The full account key is never granted to signed-in people, never written to
-- ipas_events or a notification: only the last four digits are.
--
-- Safe to run twice.
-- ==============================================================================

create table if not exists public.ipas_account_checks (
  id            uuid primary key default gen_random_uuid(),
  ipas_id       uuid not null references public.ipas (id) on delete cascade,
  supplier_id   text,
  account_key   text not null,
  account_last4 text not null,
  status        text not null default 'waiting',
  spoke_to      text,
  called_on     date,
  number_source text,
  called_by     uuid references public.employees (id),
  called_at     timestamptz,
  confirmed_by  uuid references public.employees (id),
  confirmed_at  timestamptz,
  rejected_by   uuid references public.employees (id),
  rejected_at   timestamptz,
  grandfathered boolean not null default false,
  superseded_at timestamptz,
  created_at    timestamptz not null default now(),

  constraint ipas_account_checks_status_chk check (status in ('waiting', 'called', 'confirmed', 'rejected')),
  constraint ipas_account_checks_spoke_to_chk check (spoke_to is null or length(spoke_to) <= 200),
  constraint ipas_account_checks_number_source_chk check (number_source is null or length(number_source) <= 300)
);

comment on table public.ipas_account_checks is
  'The check of a supplier''s bank account before it is paid (#2003): the call Purchasing made and Finance''s confirmation. Written only by the database. account_key is not readable by signed-in people.';

create unique index if not exists ipas_account_checks_one_idx
  on public.ipas_account_checks (ipas_id, coalesce(supplier_id, ''), account_key);
create index if not exists ipas_account_checks_supplier_idx on public.ipas_account_checks (supplier_id, account_key);

alter table public.ipas_account_checks enable row level security;

drop policy if exists ipas_account_checks_read on public.ipas_account_checks;
create policy ipas_account_checks_read on public.ipas_account_checks
  for select to authenticated
  using (public.ipas_can_read_bank_details());

revoke all on table public.ipas_account_checks from public, anon, authenticated;
grant select (
  id, ipas_id, supplier_id, account_last4, status, spoke_to, called_on, number_source, called_by, called_at,
  confirmed_by, confirmed_at, rejected_by, rejected_at, grandfathered, superseded_at, created_at
) on public.ipas_account_checks to authenticated;

-- ------------------------------------------------------------------------------
-- Internals
-- ------------------------------------------------------------------------------

create or replace function public._ipas_account_last4(p_key text)
returns text
language sql
immutable
as $$
  -- A number of four characters or fewer would be shown whole, so it shows one.
  select case when length(p_key) > 4 then right(p_key, 4) else right(p_key, 1) end;
$$;

create or replace function public._ipas_account_rejected(p_supplier text, p_ipas_id uuid, p_key text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
  select exists (
    select 1 from ipas_account_checks c
     where c.account_key = p_key and c.status = 'rejected'
       and case when p_supplier is null then c.ipas_id = p_ipas_id and c.supplier_id is null else c.supplier_id = p_supplier end
  );
$$;

create or replace function public._ipas_account_trusted(p_supplier text, p_ipas_id uuid, p_key text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
  select not public._ipas_account_rejected(p_supplier, p_ipas_id, p_key)
     and exists (
       select 1 from ipas_account_checks c
        where c.account_key = p_key and c.status = 'confirmed'
          and case when p_supplier is null then c.ipas_id = p_ipas_id and c.supplier_id is null else c.supplier_id = p_supplier end
     );
$$;

-- Paid in full, as the page works it out (ADR 0036): a Full payment is recorded, or the payments reach the
-- P.I/QT Amount, else the P0 total with the freight the supplier bills.
create or replace function public._ipas_paid_in_full(p_ipas_id uuid)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
declare
  v public.ipas;
  v_total numeric;
  v_amount numeric;
  v_paid numeric;
  v_full boolean;
begin
  select * into v from public.ipas where id = p_ipas_id;
  select coalesce(sum(amount), 0), coalesce(bool_or(kind = 'full_payment'), false)
    into v_paid, v_full
    from public.ipas_payments where ipas_id = p_ipas_id;
  if v_full then return true; end if;

  v_total := (v.odoo_copy #>> '{po,amount_total}')::numeric;
  if v_total is null and jsonb_typeof(v.odoo_copy -> 'lines') = 'array' then
    select sum((l ->> 'price_subtotal')::numeric) into v_total from jsonb_array_elements(v.odoo_copy -> 'lines') l;
  end if;
  if v_total is not null and v.freight_billed_by_supplier and coalesce(v.freight_amount, 0) > 0
     and upper(btrim(coalesce(v.freight_currency, ''))) = upper(btrim(coalesce(v.odoo_copy #>> '{po,currency}', ''))) then
    v_total := v_total + v.freight_amount;
  end if;
  v_amount := coalesce(v.pi_qt_amount, v_total);
  return v_amount is not null and v_paid > 0 and v_paid >= v_amount;
end;
$$;

-- Why payment is stopped on an IPAS: 'waiting' (no call written down), 'called' (waiting for Finance),
-- 'rejected', 'blank' (the number under check was removed), or null when it is open.
create or replace function public._ipas_account_stop(p_ipas_id uuid)
returns text
language plpgsql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
declare
  v_supplier text;
  v_key text;
  v_reason text;
begin
  select nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), public._ipas_account_key(b.account_number)
    into v_supplier, v_key
    from public.ipas i
    left join public.ipas_bank_details b on b.ipas_id = i.id
   where i.id = p_ipas_id;

  if coalesce(v_key, '') <> '' then
    if public._ipas_account_rejected(v_supplier, p_ipas_id, v_key) then
      v_reason := 'rejected';
    elsif not public._ipas_account_trusted(v_supplier, p_ipas_id, v_key) then
      v_reason := case when exists (
        select 1 from public.ipas_account_checks c
         where c.ipas_id = p_ipas_id and c.account_key = v_key and c.supplier_id is not distinct from v_supplier
           and c.status = 'called'
      ) then 'called' else 'waiting' end;
    end if;
  elsif exists (select 1 from public.ipas_account_checks c where c.ipas_id = p_ipas_id and c.status = 'rejected') then
    v_reason := 'rejected';
  elsif exists (
    select 1 from public.ipas_account_checks c
     where c.ipas_id = p_ipas_id and c.status in ('waiting', 'called') and c.superseded_at is null
       and not public._ipas_account_trusted(c.supplier_id, p_ipas_id, c.account_key)
  ) then
    v_reason := 'blank';
  end if;

  if v_reason is not null and public._ipas_paid_in_full(p_ipas_id) then
    return null;
  end if;
  return v_reason;
end;
$$;

revoke all on function public._ipas_account_last4(text) from public, anon, authenticated;
revoke all on function public._ipas_account_rejected(text, uuid, text) from public, anon, authenticated;
revoke all on function public._ipas_account_trusted(text, uuid, text) from public, anon, authenticated;
revoke all on function public._ipas_paid_in_full(uuid) from public, anon, authenticated;
revoke all on function public._ipas_account_stop(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- A typed number starts a check
-- ------------------------------------------------------------------------------

create or replace function public._ipas_account_number_typed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := public._ipas_account_key(new.account_number);
  v_supplier text;
begin
  if tg_op = 'UPDATE' and public._ipas_account_key(old.account_number) = v_key then
    return null;
  end if;
  -- A blanked number keeps the open check, so blanking opens nothing.
  if v_key = '' then
    return null;
  end if;
  select nullif(odoo_copy -> 'supplier' ->> 'id', '') into v_supplier from public.ipas where id = new.ipas_id;

  update public.ipas_account_checks
     set superseded_at = now()
   where ipas_id = new.ipas_id and status in ('waiting', 'called') and superseded_at is null
     and not (account_key = v_key and supplier_id is not distinct from v_supplier);

  if public._ipas_account_trusted(v_supplier, new.ipas_id, v_key) then
    return null;
  end if;

  -- Typing a number again starts its check over.
  insert into public.ipas_account_checks as c (ipas_id, supplier_id, account_key, account_last4, status)
  values (
    new.ipas_id, v_supplier, v_key, public._ipas_account_last4(v_key),
    case when public._ipas_account_rejected(v_supplier, new.ipas_id, v_key) then 'rejected' else 'waiting' end
  )
  on conflict (ipas_id, (coalesce(supplier_id, '')), account_key) do update
     set status = case when c.status = 'rejected' then 'rejected' else excluded.status end,
         spoke_to = case when c.status = 'rejected' then c.spoke_to end,
         called_on = case when c.status = 'rejected' then c.called_on end,
         number_source = case when c.status = 'rejected' then c.number_source end,
         called_by = case when c.status = 'rejected' then c.called_by end,
         called_at = case when c.status = 'rejected' then c.called_at end,
         superseded_at = null;
  return null;
end;
$$;

revoke all on function public._ipas_account_number_typed() from public, anon, authenticated;

drop trigger if exists ipas_bank_details_account_check on public.ipas_bank_details;
create trigger ipas_bank_details_account_check
  after insert or update on public.ipas_bank_details
  for each row execute function public._ipas_account_number_typed();

-- ------------------------------------------------------------------------------
-- The stop
-- ------------------------------------------------------------------------------

create or replace function public._ipas_account_refuse(p_ipas_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
declare
  v_reason text := public._ipas_account_stop(p_ipas_id);
begin
  if v_reason = 'rejected' then
    raise exception 'ipas_account_check: Payment is stopped until this account is checked. The supplier said this account is not theirs.'
      using errcode = '22023';
  elsif v_reason is not null then
    raise exception 'ipas_account_check: Payment is stopped until this account is checked.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public._ipas_account_guard_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A correction stays possible; more money, another IPAS or becoming a Full payment does not.
  if tg_op = 'INSERT'
     or new.amount > old.amount
     or new.ipas_id is distinct from old.ipas_id
     or (new.kind = 'full_payment' and old.kind is distinct from 'full_payment') then
    perform public._ipas_account_refuse(new.ipas_id);
  end if;
  return new;
end;
$$;

create or replace function public._ipas_account_guard_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and not (
    new.amount > old.amount or new.ipas_id is distinct from old.ipas_id or new.currency is distinct from old.currency
  ) then
    return new;
  end if;
  -- A charge is paid to another party, except the freight the supplier puts on its own bill.
  if new.purpose = 'charge' and not exists (
    select 1 from public.ipas i, public.ipas_options o
     where i.id = new.ipas_id and i.freight_billed_by_supplier
       and o.id = new.charge_kind_id and lower(btrim(o.label)) = 'freight'
  ) then
    return new;
  end if;
  perform public._ipas_account_refuse(new.ipas_id);
  return new;
end;
$$;

revoke all on function public._ipas_account_refuse(uuid) from public, anon, authenticated;
revoke all on function public._ipas_account_guard_payment() from public, anon, authenticated;
revoke all on function public._ipas_account_guard_ask() from public, anon, authenticated;

drop trigger if exists ipas_payments_account_check on public.ipas_payments;
create trigger ipas_payments_account_check
  before insert or update on public.ipas_payments
  for each row execute function public._ipas_account_guard_payment();

drop trigger if exists ipas_payment_asks_account_check on public.ipas_payment_asks;
create trigger ipas_payment_asks_account_check
  before insert or update on public.ipas_payment_asks
  for each row execute function public._ipas_account_guard_ask();

-- ------------------------------------------------------------------------------
-- Notices
-- ------------------------------------------------------------------------------

create or replace function public._ipas_account_finance_ids()
returns uuid[]
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
  select coalesce(array_agg(distinct h.employee_id), '{}'::uuid[])
    from _access_held h join employees e on e.id = h.employee_id
   where h.right_key = 'finance' and h.level = 'full' and not coalesce(e.is_deleted, false);
$$;

-- Tells each recipient but the sender. The message is built from the IPAS number, the supplier and the last four.
create or replace function public._ipas_account_notify(
  p_ipas public.ipas, p_recipients uuid[], p_sender uuid, p_type text, p_title text, p_text text
) returns void
language sql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select distinct r, p_sender, p_type, p_title,
         left(concat_ws(' — ', p_ipas.number, nullif(p_ipas.odoo_copy -> 'supplier' ->> 'name', '')) || ': ' || p_text, 280),
         p_ipas.id::text
    from unnest(p_recipients) r
   where r is not null and r is distinct from p_sender;
$$;

revoke all on function public._ipas_account_finance_ids() from public, anon, authenticated;
revoke all on function public._ipas_account_notify(public.ipas, uuid[], uuid, text, text, text) from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- What a person does
-- ------------------------------------------------------------------------------

create or replace function public.ipas_account_record_call(
  p_ipas_id uuid, p_spoke_to text, p_called_on date, p_number_source text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_ipas public.ipas;
  v_key text;
  v_supplier text;
  v_who text := nullif(btrim(p_spoke_to), '');
  v_source text := nullif(btrim(p_number_source), '');
  v_row public.ipas_account_checks;
  v_before public.ipas_account_checks;
begin
  if v_actor is null then
    raise exception 'ipas_account_record_call: not signed in' using errcode = '42501';
  end if;
  if not public.has_purchasing_access() then
    raise exception 'ipas_account_record_call: only Purchasing writes down the call' using errcode = '42501';
  end if;
  v_ipas := public._ipas_lock_open('ipas_account_record_call', p_ipas_id);
  select public._ipas_account_key(account_number) into v_key from public.ipas_bank_details where ipas_id = v_ipas.id;
  v_supplier := nullif(v_ipas.odoo_copy -> 'supplier' ->> 'id', '');
  if coalesce(v_key, '') = '' then
    raise exception 'ipas_account_record_call: type the Account # first' using errcode = '22023';
  end if;
  if public._ipas_account_rejected(v_supplier, v_ipas.id, v_key) then
    raise exception 'ipas_account_record_call: the supplier said this account is not theirs' using errcode = '22023';
  end if;
  if public._ipas_account_trusted(v_supplier, v_ipas.id, v_key) then
    raise exception 'ipas_account_record_call: this account is already confirmed' using errcode = '22023';
  end if;
  if v_who is null then
    raise exception 'ipas_account_record_call: type who you spoke to' using errcode = '22023';
  end if;
  if v_source is null then
    raise exception 'ipas_account_record_call: type where the phone number came from' using errcode = '22023';
  end if;
  if length(v_who) > 200 or length(v_source) > 300 then
    raise exception 'ipas_account_record_call: keep the name under 200 characters and the source under 300' using errcode = '22023';
  end if;
  -- History is read more widely than bank details.
  if position(v_key in public._ipas_account_key(v_who)) > 0 or position(v_key in public._ipas_account_key(v_source)) > 0 then
    raise exception 'ipas_account_record_call: leave the account number out of these boxes' using errcode = '22023';
  end if;
  if p_called_on is null or p_called_on > public._ipas_today() then
    raise exception 'ipas_account_record_call: the day of the call is today or earlier' using errcode = '22023';
  end if;
  perform public._ipas_check_date('ipas_account_record_call', p_called_on, 'the day of the call');

  select * into v_before from public.ipas_account_checks
   where ipas_id = v_ipas.id and account_key = v_key and supplier_id is not distinct from v_supplier;

  insert into public.ipas_account_checks as c
    (ipas_id, supplier_id, account_key, account_last4, status, spoke_to, called_on, number_source, called_by, called_at)
  values (v_ipas.id, v_supplier, v_key, public._ipas_account_last4(v_key), 'called', v_who, p_called_on, v_source, v_actor, now())
  on conflict (ipas_id, (coalesce(supplier_id, '')), account_key) do update
     set status = 'called', spoke_to = excluded.spoke_to, called_on = excluded.called_on,
         number_source = excluded.number_source, called_by = excluded.called_by, called_at = excluded.called_at,
         superseded_at = null
  returning * into v_row;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'account_check_called', jsonb_build_object(
    'last4', v_row.account_last4, 'spoke_to', v_who, 'called_on', p_called_on, 'number_source', v_source,
    'previous_spoke_to', v_before.spoke_to, 'previous_called_on', v_before.called_on
  ));
  perform public._ipas_account_notify(
    v_ipas, public._ipas_account_finance_ids(), v_actor, 'IPAS_ACCOUNT_CALLED', 'A bank account waits for your confirmation',
    'Purchasing called about the account ending ' || v_row.account_last4 || '. Payment stays stopped until Finance confirms.');
end;
$$;

create or replace function public.ipas_account_confirm(p_check_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_ipas public.ipas;
  v_row public.ipas_account_checks;
  v_key text;
begin
  if v_actor is null then
    raise exception 'ipas_account_confirm: not signed in' using errcode = '42501';
  end if;
  if not public.has_finance_access() then
    raise exception 'ipas_account_confirm: only Finance confirms an account' using errcode = '42501';
  end if;
  select * into v_row from public.ipas_account_checks where id = p_check_id;
  if v_row.id is null then
    raise exception 'ipas_account_confirm: that check was not found' using errcode = '22023';
  end if;
  v_ipas := public._ipas_lock_open('ipas_account_confirm', v_row.ipas_id);
  select * into v_row from public.ipas_account_checks where id = p_check_id for update;
  select public._ipas_account_key(account_number) into v_key from public.ipas_bank_details where ipas_id = v_ipas.id;
  if v_key is distinct from v_row.account_key
     or nullif(v_ipas.odoo_copy -> 'supplier' ->> 'id', '') is distinct from v_row.supplier_id then
    raise exception 'ipas_account_confirm: the account on this IPAS changed; reload and check the new one' using errcode = '22023';
  end if;
  if v_row.status <> 'called' or public._ipas_account_rejected(v_row.supplier_id, v_row.ipas_id, v_row.account_key) then
    raise exception 'ipas_account_confirm: there is no call waiting for a confirmation' using errcode = '22023';
  end if;
  if v_row.called_by = v_actor then
    raise exception 'ipas_account_confirm: you wrote down the call, so someone else in Finance confirms it' using errcode = '42501';
  end if;

  update public.ipas_account_checks set status = 'confirmed', confirmed_by = v_actor, confirmed_at = now() where id = v_row.id;
  -- Other IPAS waiting on the same supplier and account are covered by this one.
  update public.ipas_account_checks
     set superseded_at = now()
   where id <> v_row.id and supplier_id = v_row.supplier_id and account_key = v_row.account_key
     and status in ('waiting', 'called') and superseded_at is null;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'account_check_confirmed', jsonb_build_object('last4', v_row.account_last4));
  perform public._ipas_account_notify(
    v_ipas, array[v_row.called_by], v_actor, 'IPAS_ACCOUNT_CONFIRMED', 'Bank account confirmed',
    'Finance confirmed the account ending ' || v_row.account_last4 || '. Payment is open again.');
end;
$$;

create or replace function public.ipas_account_reject(p_ipas_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_ipas public.ipas;
  v_key text;
  v_supplier text;
  v_last4 text;
begin
  if v_actor is null then
    raise exception 'ipas_account_reject: not signed in' using errcode = '42501';
  end if;
  if not (public.has_purchasing_access() or public.has_finance_access()) then
    raise exception 'ipas_account_reject: only Purchasing or Finance says an account is not theirs' using errcode = '42501';
  end if;
  v_ipas := public._ipas_lock_open('ipas_account_reject', p_ipas_id);
  select public._ipas_account_key(account_number) into v_key from public.ipas_bank_details where ipas_id = v_ipas.id;
  v_supplier := nullif(v_ipas.odoo_copy -> 'supplier' ->> 'id', '');
  if coalesce(v_key, '') = '' then
    raise exception 'ipas_account_reject: there is no Account # on this IPAS' using errcode = '22023';
  end if;
  if public._ipas_account_rejected(v_supplier, v_ipas.id, v_key) then
    raise exception 'ipas_account_reject: this account is already locked' using errcode = '22023';
  end if;
  if public._ipas_account_trusted(v_supplier, v_ipas.id, v_key) then
    raise exception 'ipas_account_reject: this account is already confirmed' using errcode = '22023';
  end if;
  v_last4 := public._ipas_account_last4(v_key);

  insert into public.ipas_account_checks (ipas_id, supplier_id, account_key, account_last4)
  values (v_ipas.id, v_supplier, v_key, v_last4)
  on conflict (ipas_id, (coalesce(supplier_id, '')), account_key) do nothing;

  update public.ipas_account_checks
     set status = 'rejected', rejected_by = v_actor, rejected_at = now(), superseded_at = null
   where account_key = v_key
     and case when v_supplier is null then ipas_id = v_ipas.id and supplier_id is null else supplier_id = v_supplier end;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'account_check_rejected', jsonb_build_object('last4', v_last4));
  perform public._ipas_account_notify(
    v_ipas,
    public._ipas_account_finance_ids() || array(
      select id from public.employees where call_sign = '101' and not coalesce(is_deleted, false)),
    v_actor, 'IPAS_ACCOUNT_REJECTED', 'Not the supplier''s account',
    'The supplier said the account ending ' || v_last4 || ' is not theirs. It is locked: do not pay it.');
end;
$$;

-- What the IPAS page shows. Null for someone who may not read bank details.
create or replace function public.ipas_account_check_state(p_ipas_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_supplier text;
  v_key text;
  v_check jsonb;
begin
  if not public.ipas_can_read_bank_details() then
    return null;
  end if;
  select nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), public._ipas_account_key(b.account_number)
    into v_supplier, v_key
    from public.ipas i left join public.ipas_bank_details b on b.ipas_id = i.id
   where i.id = p_ipas_id;

  select jsonb_build_object(
      'id', c.id, 'status', c.status, 'spoke_to', c.spoke_to, 'called_on', c.called_on,
      'number_source', c.number_source, 'called_by', c.called_by, 'called_by_name', caller.name,
      'confirmed_by_name', confirmer.name, 'confirmed_at', c.confirmed_at,
      'rejected_by_name', rejecter.name, 'rejected_at', c.rejected_at, 'grandfathered', c.grandfathered)
    into v_check
    from public.ipas_account_checks c
    left join public.employees caller on caller.id = c.called_by
    left join public.employees confirmer on confirmer.id = c.confirmed_by
    left join public.employees rejecter on rejecter.id = c.rejected_by
   where c.account_key = v_key
     and case when v_supplier is null then c.ipas_id = p_ipas_id and c.supplier_id is null else c.supplier_id = v_supplier end
     and (c.ipas_id = p_ipas_id or c.status in ('confirmed', 'rejected'))
   order by (c.status = 'rejected') desc, (c.status = 'confirmed') desc, (c.ipas_id = p_ipas_id) desc, c.created_at desc
   limit 1;

  return jsonb_build_object(
    'reason', public._ipas_account_stop(p_ipas_id),
    'last4', case when coalesce(v_key, '') <> '' then public._ipas_account_last4(v_key) end,
    'check', v_check);
end;
$$;

revoke all on function public.ipas_account_record_call(uuid, text, date, text) from public, anon;
revoke all on function public.ipas_account_confirm(uuid) from public, anon;
revoke all on function public.ipas_account_reject(uuid) from public, anon;
revoke all on function public.ipas_account_check_state(uuid) from public, anon;
grant execute on function public.ipas_account_record_call(uuid, text, date, text) to authenticated;
grant execute on function public.ipas_account_confirm(uuid) to authenticated;
grant execute on function public.ipas_account_reject(uuid) to authenticated;
grant execute on function public.ipas_account_check_state(uuid) to authenticated;

-- ------------------------------------------------------------------------------
-- Accounts from before the check
-- ------------------------------------------------------------------------------

-- Accounts already paid, and not flagged as changed, are confirmed with nobody named. Once only: the table is
-- empty on the first run.
insert into public.ipas_account_checks (ipas_id, supplier_id, account_key, account_last4, status, grandfathered)
select distinct on (coalesce(nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), i.id::text), public._ipas_account_key(b.account_number))
       i.id, nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), public._ipas_account_key(b.account_number),
       public._ipas_account_last4(public._ipas_account_key(b.account_number)), 'confirmed', true
  from public.ipas_bank_details b
  join public.ipas i on i.id = b.ipas_id
 where i.state <> 'cancelled'
   and not b.account_flagged
   and public._ipas_account_key(b.account_number) <> ''
   and exists (select 1 from public.ipas_payments p where p.ipas_id = i.id)
   and not exists (select 1 from public.ipas_account_checks)
 order by coalesce(nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), i.id::text), public._ipas_account_key(b.account_number), i.created_at
on conflict do nothing;

-- Open IPAS whose account is not trusted wait for their call.
insert into public.ipas_account_checks (ipas_id, supplier_id, account_key, account_last4)
select i.id, nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), public._ipas_account_key(b.account_number),
       public._ipas_account_last4(public._ipas_account_key(b.account_number))
  from public.ipas_bank_details b
  join public.ipas i on i.id = b.ipas_id
 where i.state = 'open'
   and public._ipas_account_key(b.account_number) <> ''
   and not public._ipas_account_trusted(nullif(i.odoo_copy -> 'supplier' ->> 'id', ''), i.id, public._ipas_account_key(b.account_number))
   and not public._ipas_paid_in_full(i.id)
on conflict do nothing;

comment on column public.ipas_bank_details.account_number is
  'Sensitive. Never copied to ipas_events or a notification; printed masked to the last four digits, the filing copy included (#2003).';
