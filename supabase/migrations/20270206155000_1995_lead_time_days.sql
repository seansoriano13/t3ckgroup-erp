-- #1995 (spec #1994): a supplier's lead time on a Canvass is a number of days.
--
-- request_canvass_suppliers.lead_time keeps the text as typed and is now the note.
-- lead_time_days is the number. The database turns clear texts into days, both for the old rows
-- (below, once) and on every save, so an app copy still sending only text is served too. The rule
-- lives in lead_time_days_from_text alone. A change a person makes to either leaves a line in the
-- request's chat (ADR 0061); its event notifies nobody.

-- Only a text that says one thing is read: "10 days", "2 weeks", "1 month" (30 days), and ranges
-- such as "2 to 3 weeks" or "2-3 weeks", which take the longer end. Anything else is null.
create or replace function public.lead_time_days_from_text(p_text text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case when d between 1 and 999 then d end
    from (
      select greatest(m[1]::integer, coalesce(m[2]::integer, 0))
             * case left(m[3], 1) when 'w' then 7 when 'm' then 30 else 1 end as d
        from regexp_match(
          lower(btrim(p_text, E' \t\r\n.')),
          '^([0-9]{1,4})(?:\s*(?:to|-|–)\s*([0-9]{1,4}))?\s*(days?|calendar days?|weeks?|months?)$'
        ) as m
    ) x
$$;

revoke all on function public.lead_time_days_from_text(text) from public, anon, authenticated;

-- The column, and the old texts turned into days once: a second run must not refill days a person
-- has since cleared. The touch trigger is held off so no supplier looks edited.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'request_canvass_suppliers' and column_name = 'lead_time_days'
  ) then
    alter table public.request_canvass_suppliers add column lead_time_days integer;
    alter table public.request_canvass_suppliers disable trigger trg_request_canvass_suppliers_touch;
    update public.request_canvass_suppliers
       set lead_time_days = public.lead_time_days_from_text(lead_time)
     where public.lead_time_days_from_text(lead_time) is not null;
    alter table public.request_canvass_suppliers enable trigger trg_request_canvass_suppliers_touch;
  end if;
end
$$;

alter table public.request_canvass_suppliers drop constraint if exists request_canvass_suppliers_lead_days_chk;
alter table public.request_canvass_suppliers
  add constraint request_canvass_suppliers_lead_days_chk check (lead_time_days between 1 and 999);

comment on column public.request_canvass_suppliers.lead_time_days is '#1995: the lead time in days. Null when nobody has said a number.';
comment on column public.request_canvass_suppliers.lead_time is '#1995: the note beside lead_time_days (the free text the lead time was before).';

-- On save: days left blank are read from the note. On an edit, a changed note only moves days that
-- were blank or had themselves been read from the old note; days a person typed stay.
create or replace function public.request_canvass_suppliers_read_lead_days()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.lead_time_days is null then
      new.lead_time_days := public.lead_time_days_from_text(new.lead_time);
    end if;
  elsif new.lead_time is distinct from old.lead_time
    and new.lead_time_days is not distinct from old.lead_time_days
    and (old.lead_time_days is null or old.lead_time_days = public.lead_time_days_from_text(old.lead_time)) then
    new.lead_time_days := coalesce(public.lead_time_days_from_text(new.lead_time), old.lead_time_days);
  end if;
  return new;
end
$$;

revoke all on function public.request_canvass_suppliers_read_lead_days() from public, anon, authenticated;

drop trigger if exists trg_request_canvass_suppliers_read_lead_days on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_read_lead_days
  before insert or update of lead_time, lead_time_days on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_read_lead_days();

-- "14 days (note: from Manila)", "ex stock" (a note with no number yet) or "blank".
create or replace function public._canvass_lead_time_words(p_days integer, p_note text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_days is not null then
      p_days || case when p_days = 1 then ' day' else ' days' end
      || coalesce(' (note: ' || nullif(btrim(p_note), '') || ')', '')
    else coalesce('"' || nullif(btrim(p_note), '') || '"', 'blank')
  end
$$;

revoke all on function public._canvass_lead_time_words(integer, text) from public, anon, authenticated;

create or replace function public.request_canvass_suppliers_lead_time_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor  uuid := public.get_employee_id();
  v_canvass public.request_canvasses;
  v_new    text := public._canvass_lead_time_words(new.lead_time_days, new.lead_time);
  v_old    text := 'blank';
begin
  if tg_op = 'UPDATE' then
    v_old := public._canvass_lead_time_words(old.lead_time_days, old.lead_time);
  end if;
  -- Only what a person does is history.
  if v_actor is null or v_new = v_old then
    return null;
  end if;

  select * into v_canvass from public.request_canvasses where id = new.canvass_id;
  insert into public.purchase_request_messages (request_id, author_id, content, metadata)
  values (
    v_canvass.request_id,
    v_actor,
    case
      when tg_op = 'INSERT' then format('%s: lead time of %s is %s.', v_canvass.number, new.supplier_name, v_new)
      else format('%s: lead time of %s changed from %s to %s.', v_canvass.number, new.supplier_name, v_old, v_new)
    end,
    jsonb_build_object('event', 'canvass_lead_time', 'supplier_id', new.id,
      'days', new.lead_time_days, 'note', new.lead_time)
  );
  return null;
end
$$;

revoke all on function public.request_canvass_suppliers_lead_time_history() from public, anon, authenticated;

drop trigger if exists trg_request_canvass_suppliers_lead_time_history on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_lead_time_history
  after insert or update of lead_time, lead_time_days on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_lead_time_history();

-- canvass_add_supplier as in 20261208100000, plus lead_time_days.
create or replace function public.canvass_add_supplier(p_request_id uuid, p_supplier jsonb, p_price jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_canvass  public.request_canvasses;
  v_supplier public.request_canvass_suppliers;
  v_rate     numeric;
begin
  p_supplier := coalesce(p_supplier, '{}'::jsonb);
  p_price := coalesce(p_price, '{}'::jsonb);

  if public.get_employee_id() is null then
    raise exception 'canvass_add_supplier: sign in first' using errcode = '42501';
  end if;
  if not (public.canvass_can_write() and public.canvass_request_can_read(p_request_id)) then
    raise exception 'canvass_add_supplier: not allowed' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('canvass_request:' || p_request_id::text));

  select * into v_canvass from public.request_canvasses where request_id = p_request_id;
  if not found then
    insert into public.request_canvasses (request_id, number)
    values (p_request_id, 'pending')
    returning * into v_canvass;
  end if;

  insert into public.request_canvass_suppliers (
    canvass_id, supplier_name, odoo_supplier_id, currency, valid_until, lead_time, lead_time_days, quality_note,
    sort_order, created_by
  ) values (
    v_canvass.id,
    nullif(btrim(coalesce(p_supplier ->> 'supplier_name', '')), ''),
    nullif(p_supplier ->> 'odoo_supplier_id', '')::integer,
    coalesce(nullif(p_supplier ->> 'currency', ''), 'PHP'),
    nullif(p_supplier ->> 'valid_until', '')::date,
    p_supplier ->> 'lead_time',
    nullif(p_supplier ->> 'lead_time_days', '')::integer,
    p_supplier ->> 'quality_note',
    (select count(*)::integer from public.request_canvass_suppliers where canvass_id = v_canvass.id),
    public.get_employee_id()
  )
  returning * into v_supplier;

  -- The rate is money: its value is written only for a caller who may read it. The row is always
  -- made, so a money reader who comes later has a row to fill.
  if public.canvass_can_read_money(v_canvass.id) then
    v_rate := nullif(p_price ->> 'comparison_rate', '')::numeric;
  end if;
  insert into public.request_canvass_supplier_prices (supplier_id, comparison_rate)
  values (v_supplier.id, v_rate);

  return jsonb_build_object(
    'canvass_id', v_canvass.id,
    'number', v_canvass.number,
    'supplier', to_jsonb(v_supplier)
  );
end
$$;

revoke all on function public.canvass_add_supplier(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.canvass_add_supplier(uuid, jsonb, jsonb) to authenticated;
