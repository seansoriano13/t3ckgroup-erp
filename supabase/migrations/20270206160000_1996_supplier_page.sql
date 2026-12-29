-- #1996 (spec #1994): one page per supplier.
--
-- A supplier is its Odoo supplier id, never its name. A Canvass supplier typed by hand has none until
-- Purchasing links that typed name to one (supplier_name_link), which changes nothing on the Canvass
-- and can be undone. Two spellings linked to one id then read as one.
--
-- The page only gathers. Every part asks the reading rule of the record it comes from: IPAS for orders,
-- the request for Offers and their prices, the Transmittal for what it found, Accreditation for papers.
-- Safe to run twice.

-- ---------------------------------------------------------------------------
-- Typed names linked to an Odoo supplier
-- ---------------------------------------------------------------------------
create or replace function public._supplier_name_key(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(btrim(regexp_replace(p_name, '\s+', ' ', 'g')))
$$;

-- Used by an index, so a writer of a Canvass supplier must be able to run it.
revoke all on function public._supplier_name_key(text) from public, anon;
grant execute on function public._supplier_name_key(text) to authenticated, service_role;

create table if not exists public.supplier_name_links (
  name_key text primary key,
  typed_name text not null,
  odoo_supplier_id integer not null,
  odoo_supplier_name text not null,
  linked_by uuid references public.employees(id) on delete set null,
  linked_at timestamptz not null default now(),
  constraint supplier_name_links_id_chk check (odoo_supplier_id > 0)
);
create index if not exists supplier_name_links_supplier_idx on public.supplier_name_links (odoo_supplier_id);
create index if not exists supplier_name_links_linked_by_idx on public.supplier_name_links (linked_by);
-- Read and written only through the functions below.
alter table public.supplier_name_links enable row level security;
revoke all on public.supplier_name_links from public, anon, authenticated;
grant all on public.supplier_name_links to service_role;

create index if not exists ipas_odoo_supplier_idx on public.ipas ((odoo_copy #>> '{supplier,id}'));
create index if not exists request_canvass_suppliers_odoo_idx
  on public.request_canvass_suppliers (odoo_supplier_id) where odoo_supplier_id is not null;
create index if not exists request_canvass_suppliers_typed_idx
  on public.request_canvass_suppliers (public._supplier_name_key(supplier_name)) where odoo_supplier_id is null;
create index if not exists request_canvass_quotes_supplier_idx on public.request_canvass_quotes (supplier_id);
create index if not exists request_canvass_winners_supplier_idx on public.request_canvass_winners (supplier_id);
create index if not exists purchase_request_items_po_key_idx
  on public.purchase_request_items (upper(btrim(po_number))) where po_number is not null;

-- Every Canvass supplier row that is this Odoo supplier. No viewer check: callers make their own.
create or replace function public._supplier_canvass_rows(p_supplier integer)
returns setof public.request_canvass_suppliers
language sql
stable
set search_path = public
as $$
  select s.* from public.request_canvass_suppliers s
   where s.odoo_supplier_id = p_supplier
  union all
  select s.* from public.supplier_name_links l
    join public.request_canvass_suppliers s
      on s.odoo_supplier_id is null and public._supplier_name_key(s.supplier_name) = l.name_key
   where l.odoo_supplier_id = p_supplier
$$;

revoke all on function public._supplier_canvass_rows(integer) from public, anon, authenticated;

-- Which Odoo supplier each supplier of a Canvass is, for the names on it to link to.
create or replace function public.canvass_supplier_links(p_canvass_id uuid)
returns table (supplier_id uuid, odoo_supplier_id integer)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, coalesce(s.odoo_supplier_id, l.odoo_supplier_id)
    from public.request_canvass_suppliers s
    left join public.supplier_name_links l
      on s.odoo_supplier_id is null and l.name_key = public._supplier_name_key(s.supplier_name)
   where s.canvass_id = p_canvass_id
     -- The caller: an active employee who may read this Canvass.
     and exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
     and public.canvass_can_read(p_canvass_id)
$$;

revoke all on function public.canvass_supplier_links(uuid) from public, anon;
grant execute on function public.canvass_supplier_links(uuid) to authenticated, service_role;

create or replace function public.supplier_name_link(p_name text, p_supplier integer, p_supplier_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_key text := public._supplier_name_key(p_name);
  v_name text := left(btrim(coalesce(p_supplier_name, '')), 200);
  v_typed text;
  v_old public.supplier_name_links;
begin
  if v_actor is null or not public.canvass_can_write() then
    raise exception 'supplier_name_link: only Purchasing links a supplier' using errcode = '42501';
  end if;
  if p_supplier is null or p_supplier < 1 or v_name = '' then
    raise exception 'supplier_name_link: pick a supplier from Odoo' using errcode = '22023';
  end if;
  select btrim(s.supplier_name) into v_typed
    from public.request_canvass_suppliers s
   where s.odoo_supplier_id is null
     and public._supplier_name_key(s.supplier_name) = v_key
     and public.canvass_can_read(s.canvass_id)
   order by s.created_at desc
   limit 1;
  if v_typed is null then
    raise exception 'supplier_name_link: no typed supplier of that name' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('supplier_name_link:' || v_key));
  select * into v_old from public.supplier_name_links where name_key = v_key;
  if v_old.odoo_supplier_id = p_supplier then
    return;
  end if;

  insert into public.supplier_name_links (name_key, typed_name, odoo_supplier_id, odoo_supplier_name, linked_by)
  values (v_key, v_typed, p_supplier, v_name, v_actor)
  on conflict (name_key) do update
    set typed_name = excluded.typed_name, odoo_supplier_id = excluded.odoo_supplier_id,
        odoo_supplier_name = excluded.odoo_supplier_name, linked_by = excluded.linked_by, linked_at = now();

  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (
    v_actor, 'SUPPLIER', p_supplier::text,
    case when v_old.name_key is null
      then format('Linked the typed supplier name "%s" to the Odoo supplier %s', v_typed, v_name)
      else format('Moved the typed supplier name "%s" from the Odoo supplier %s to %s', v_typed, v_old.odoo_supplier_name, v_name)
    end,
    'SYSTEM',
    jsonb_build_object('typed_name', v_typed, 'from', v_old.odoo_supplier_id, 'to', p_supplier)
  );
end
$$;

revoke all on function public.supplier_name_link(text, integer, text) from public, anon;
grant execute on function public.supplier_name_link(text, integer, text) to authenticated, service_role;

create or replace function public.supplier_name_unlink(p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old public.supplier_name_links;
begin
  if v_actor is null or not public.canvass_can_write() then
    raise exception 'supplier_name_unlink: only Purchasing unlinks a supplier' using errcode = '42501';
  end if;
  delete from public.supplier_name_links where name_key = public._supplier_name_key(p_name) returning * into v_old;
  if v_old.name_key is null then
    return;
  end if;
  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (
    v_actor, 'SUPPLIER', v_old.odoo_supplier_id::text,
    format('Unlinked the typed supplier name "%s" from the Odoo supplier %s', v_old.typed_name, v_old.odoo_supplier_name),
    'SYSTEM',
    jsonb_build_object('typed_name', v_old.typed_name, 'from', v_old.odoo_supplier_id, 'to', null)
  );
end
$$;

revoke all on function public.supplier_name_unlink(text) from public, anon;
grant execute on function public.supplier_name_unlink(text) to authenticated, service_role;

-- can_read_purchase_request for many requests at once: the viewer's own rights are asked once, then
-- one join. The policy test holds the two to the same answer; change them together.
create or replace function public._supplier_readable_requests(p_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with me as materialized (
    select e.id,
           coalesce(public.is_super_admin(), false) or public._is_request_approver(e.id) as reads_all,
           coalesce(public.has_purchasing_access(), false) as buys,
           exists (select 1 from public._access_held h where h.employee_id = e.id and h.right_key = 'purchasing') as holds
      from (select public.get_employee_id() as id) e
  )
  select r.id
    from public.purchase_requests r
   cross join me
   where r.id = any (p_ids)
     and r.deleted_at is null
     and (
       me.reads_all
       or exists (select 1 from public.purchase_request_members m where m.request_id = r.id and m.employee_id = me.id)
       or (me.buys and r.buyer_id is null)
       or (not me.buys and me.holds)
     )
$$;

revoke all on function public._supplier_readable_requests(uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Orders: the supplier's IPAS
-- ---------------------------------------------------------------------------
-- Order day: the P0's order date in Odoo, else the day IPAS Status reached Ordered. Delivery day: the
-- day it reached Delivered, else the Delivered or Arrived in Whs. day typed. Promised: the lead time
-- of the Offer that won a line on the same P0 (the longest, when lines differ). One pass over sets;
-- nothing is asked order by order.
create or replace function public._supplier_orders(p_supplier integer)
returns table (
  ipas_id uuid, ipas_number text, po_number text, created_at timestamptz, done boolean, status text, on_hold boolean,
  order_day date, delivery_day date, promised_days integer, took_days integer
)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the supplier page functions).
  with orders as materialized (
    select i.id, i.number, i.po_number, i.created_at, i.state, i.status, i.status_before_payment, i.on_hold,
           i.delivered_on, i.arrived_in_whs_on, i.odoo_copy #>> '{po,ordered_on}' as odoo_ordered_on
      from public.ipas i
     where i.odoo_copy #>> '{supplier,id}' = p_supplier::text
       and i.state <> 'cancelled'
       and (select public.ipas_can_read())
  ),
  steps as (
    select s.ipas_id,
           max(s.reached_on) filter (where s.step = 'ordered') as ordered_on,
           max(s.reached_on) filter (where s.step = 'delivered') as delivered_on
      from public.ipas_status_steps s
     where s.ipas_id in (select o.id from orders o) and s.step in ('ordered', 'delivered')
     group by s.ipas_id
  ),
  wins as materialized (
    select upper(btrim(it.po_number)) as po_number, it.request_id, cs.lead_time_days
      from public._supplier_canvass_rows(p_supplier) cs
      join public.request_canvass_winners w on w.supplier_id = cs.id
      join public.purchase_request_items it on it.id = w.item_id
     where cs.lead_time_days is not null and it.po_number is not null
  ),
  readable as materialized (
    select public._supplier_readable_requests(array(select distinct request_id from wins)) as request_id
  ),
  promised as (
    select w.po_number, max(w.lead_time_days) as days
      from wins w join readable r on r.request_id = w.request_id
     group by w.po_number
  ),
  dated as (
    select o.*,
           coalesce(
             case when o.odoo_ordered_on ~ '^\d{4}-\d{2}-\d{2}$' then o.odoo_ordered_on::date end,
             s.ordered_on) as order_day,
           coalesce(s.delivered_on, o.delivered_on, o.arrived_in_whs_on) as delivery_day
      from orders o
      left join steps s on s.ipas_id = o.id
  )
  select d.id, d.number, d.po_number, d.created_at,
         d.state = 'filed' or public._ipas_has_arrived(d.status, d.status_before_payment, d.delivered_on),
         d.status, coalesce(d.on_hold, false), d.order_day, d.delivery_day, p.days,
         -- A delivery day before the order day is a typing slip, so it counts as missing.
         case when d.delivery_day >= d.order_day then d.delivery_day - d.order_day end
    from dated d
    left join promised p on p.po_number = d.po_number
$$;

revoke all on function public._supplier_orders(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Problems
-- ---------------------------------------------------------------------------
-- The supplier's problems since a day (all of them when null), one row each, with the record to open:
--   needs_attention  a Transmittal line rated NA at the Warehouse or Technical
--   short            a Transmittal line counted below what the slip says; quantity is what is missing
--   late             an order that took longer than promised; quantity is the days over
-- A row shows only to a viewer who may read the record it comes from. #1997 counts these by kind.
-- What the Transmittals found, apart from the orders so the page's header reads the orders once.
create or replace function public._supplier_slip_problems(p_supplier integer, p_since date default null)
returns table (
  kind text, happened_on date, record_type text, record_id uuid, reference text, item text, quantity numeric, detail text
)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the supplier page functions).
  with lines as materialized (
    select l.id, l.description, l.quantity, l.quantity_received, l.wh_rating, l.wh_remark, l.tech_rating, l.tech_remark,
           t.id as transmittal_id, t.number,
           (coalesce(t.submitted_at, t.created_at) at time zone 'Asia/Manila')::date as day
      from public.ipas i
      join public.transmittal_lines l on l.ipas_id = i.id
      join public.transmittals t on t.id = l.transmittal_id
     where i.odoo_copy #>> '{supplier,id}' = p_supplier::text
       and i.state <> 'cancelled'
       and t.state not in ('draft', 'cancelled')
       and (l.wh_rating = 'na' or l.tech_rating = 'na' or l.quantity_received < l.quantity)
       and (p_since is null or (coalesce(t.submitted_at, t.created_at) at time zone 'Asia/Manila')::date >= p_since)
  ),
  readable as materialized (
    select s.transmittal_id from (select distinct transmittal_id from lines) s
     where public.transmittal_can_read(s.transmittal_id)
  ),
  seen as (
    select l.* from lines l
      join readable r on r.transmittal_id = l.transmittal_id
     where l.id not in (select public.transmittal_blind_line_ids())
  )
  select 'needs_attention', s.day, 'transmittal', s.transmittal_id, s.number, s.description, s.quantity,
         concat_ws(' · ',
           case when s.wh_rating = 'na' then nullif(btrim(s.wh_remark), '') end,
           case when s.tech_rating = 'na' then nullif(btrim(s.tech_remark), '') end)
    from seen s
   where s.wh_rating = 'na' or s.tech_rating = 'na'
  union all
  select 'short', s.day, 'transmittal', s.transmittal_id, s.number, s.description, s.quantity - s.quantity_received, null
    from seen s
   where s.quantity_received < s.quantity
$$;

revoke all on function public._supplier_slip_problems(integer, date) from public, anon, authenticated;

create or replace function public._supplier_problems(p_supplier integer, p_since date default null)
returns table (
  kind text, happened_on date, record_type text, record_id uuid, reference text, item text, quantity numeric, detail text
)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the supplier page functions and canvass_supplier_history).
  select * from public._supplier_slip_problems(p_supplier, p_since)
  union all
  select 'late', o.delivery_day, 'ipas', o.ipas_id, o.ipas_number, o.po_number, o.took_days - o.promised_days,
         format('Promised %s days, took %s', o.promised_days, o.took_days)
    from public._supplier_orders(p_supplier) o
   where o.took_days > o.promised_days
     and (p_since is null or o.delivery_day >= p_since)
$$;

revoke all on function public._supplier_problems(integer, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The page
-- ---------------------------------------------------------------------------
create or replace function public.supplier_page_orders(p_supplier integer, p_limit integer default 10, p_offset integer default 0)
returns table (
  ipas_id uuid, ipas_number text, po_number text, done boolean, status text, on_hold boolean,
  order_day date, delivery_day date, promised_days integer, took_days integer, total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select o.ipas_id, o.ipas_number, o.po_number, o.done, o.status, o.on_hold,
         o.order_day, o.delivery_day, o.promised_days, o.took_days, count(*) over ()
    from public._supplier_orders(p_supplier) o
   -- The caller: an active employee, who may open the supplier page.
   where exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
   order by coalesce(o.order_day, (o.created_at at time zone 'Asia/Manila')::date) desc, o.ipas_number desc
   limit least(greatest(coalesce(p_limit, 10), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke all on function public.supplier_page_orders(integer, integer, integer) from public, anon;
grant execute on function public.supplier_page_orders(integer, integer, integer) to authenticated, service_role;

-- The Offers on the requests the viewer may read; the price only where the Canvass would show it.
create or replace function public._supplier_offers(p_supplier integer)
returns table (
  quote_id uuid, request_id uuid, canvass_number text, item_id uuid, brand text, typed_name text,
  currency text, offered_at timestamptz, won boolean
)
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the supplier page functions).
  with rows as materialized (
    select q.id as quote_id, c.request_id, c.number, q.item_id, q.brand, cs.supplier_name, cs.currency, q.created_at, cs.id as supplier_id
      from public._supplier_canvass_rows(p_supplier) cs
      join public.request_canvasses c on c.id = cs.canvass_id
      join public.request_canvass_quotes q on q.supplier_id = cs.id
  ),
  readable as materialized (
    select public._supplier_readable_requests(array(select distinct request_id from rows)) as request_id
  )
  select o.quote_id, o.request_id, o.number, o.item_id, o.brand, o.supplier_name, o.currency, o.created_at,
         exists (select 1 from public.request_canvass_winners w where w.item_id = o.item_id and w.supplier_id = o.supplier_id)
    from rows o
    join readable r on r.request_id = o.request_id
$$;

revoke all on function public._supplier_offers(integer) from public, anon, authenticated;

create or replace function public.supplier_page_offers(p_supplier integer, p_limit integer default 10, p_offset integer default 0)
returns table (
  quote_id uuid, request_id uuid, request_label text, canvass_number text, item_name text, brand text, typed_name text,
  offered_at timestamptz, won boolean, currency text, price_hidden boolean, unit_price numeric, total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with page as (
    select o.*, count(*) over () as total
      from public._supplier_offers(p_supplier) o
     -- The caller: an active employee, who may open the supplier page.
     where exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
     order by o.offered_at desc, o.quote_id
     limit least(greatest(coalesce(p_limit, 10), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  ),
  -- Whether the price may show, asked once per request on this page.
  money as (
    select r.request_id, public.canvass_request_can_read_money(r.request_id) as ok
      from (select distinct request_id from page) r
  )
  select p.quote_id, p.request_id, public._purchase_request_label(p.request_id), p.canvass_number, it.name, p.brand,
         p.typed_name, p.offered_at, p.won, p.currency, not m.ok,
         case when m.ok then (select v.unit_price from public.request_canvass_quote_prices v where v.quote_id = p.quote_id) end,
         p.total
    from page p
    join money m on m.request_id = p.request_id
    join public.purchase_request_items it on it.id = p.item_id
   order by p.offered_at desc, p.quote_id
$$;

revoke all on function public.supplier_page_offers(integer, integer, integer) from public, anon;
grant execute on function public.supplier_page_offers(integer, integer, integer) to authenticated, service_role;

create or replace function public.supplier_page_problems(p_supplier integer, p_limit integer default 10, p_offset integer default 0)
returns table (
  kind text, happened_on date, record_type text, record_id uuid, reference text, item text, quantity numeric, detail text,
  total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select p.*, count(*) over ()
    from public._supplier_problems(p_supplier) p
   -- The caller: an active employee, who may open the supplier page.
   where exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
   order by p.happened_on desc nulls last, p.reference desc, p.kind, p.item
   limit least(greatest(coalesce(p_limit, 10), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke all on function public.supplier_page_problems(integer, integer, integer) from public, anon;
grant execute on function public.supplier_page_problems(integer, integer, integer) to authenticated, service_role;

-- The top of the page: the name, the figures, Accreditation and the linked names.
create or replace function public.supplier_page_header(p_supplier integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_ipas boolean;
  v_acc boolean;
  v_orders jsonb;
  v_offers jsonb;
  v_problems jsonb;
  v_late integer := 0;
  v_applications jsonb;
  v_accreditation jsonb;
  v_links jsonb := '[]'::jsonb;
  v_name text;
begin
  if v_me is null or p_supplier is null or p_supplier < 1 then
    return null;
  end if;
  v_ipas := coalesce(public.ipas_can_read(), false);
  v_acc := coalesce(public.accreditation_can_read(), false);

  if v_ipas then
    select jsonb_build_object(
             'total', count(*),
             'open', count(*) filter (where not o.done),
             'done', count(*) filter (where o.done),
             'timed', count(o.took_days),
             'avg_took', round(avg(o.took_days)),
             'compared', count(*) filter (where o.took_days is not null and o.promised_days is not null),
             'avg_promised', round(avg(o.promised_days) filter (where o.took_days is not null)),
             'avg_took_compared', round(avg(o.took_days) filter (where o.promised_days is not null))),
           count(*) filter (where o.took_days > o.promised_days)
      into v_orders, v_late
      from public._supplier_orders(p_supplier) o;
  end if;

  select jsonb_build_object('total', count(*), 'won', count(*) filter (where o.won))
    into v_offers
    from public._supplier_offers(p_supplier) o;

  select jsonb_build_object(
           'needs_attention', count(*) filter (where p.kind = 'needs_attention'),
           'short', count(*) filter (where p.kind = 'short'),
           'late', v_late)
    into v_problems
    from public._supplier_slip_problems(p_supplier) p;

  -- Papers follow Accreditation: the list to its readers (or its approver), an expiry date only to
  -- who may open that paper's group.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'status', a.status, 'certificate_number', a.certificate_number,
           'company_name', i.company_name,
           'submitted_on', (a.submitted_at at time zone 'Asia/Manila')::date,
           'approved_on', a.approved_on, 'valid_until', a.valid_until,
           'papers', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'label', p.label, 'required', p.required, 'result', p.result,
                      'on_file', exists (select 1 from public.accreditation_paper_files f
                                          where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null),
                      'expires_on', case when public.accreditation_can_open_group(p.group_no) or public.accreditation_approver_opens(a.id) then
                        (select max(f.expiry_date) from public.accreditation_paper_files f
                          where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null) end
                    ) order by p.group_no, p.sort, p.label), '[]'::jsonb)
               from public.accreditation_papers p where p.accreditation_id = a.id)
         ) order by a.created_at desc), '[]'::jsonb)
    into v_applications
    from public.accreditation_invites i
    join public.accreditations a on a.invite_id = i.id
   where i.odoo_supplier_id = p_supplier and i.cancelled_at is null and a.kind <> 'dealer'
     and (v_acc or public.accreditation_approver_reads(a.id));

  -- The status line, as the IPAS badge words it, for who reads IPAS or Accreditation.
  if v_ipas or v_acc then
    select jsonb_build_object(
             'state', case when b.id is null then 'not_accredited' when b.status = 'approved' then 'accredited' else 'expired' end,
             'renewing', b.id is not null and b.status not in ('approved', 'expired'),
             'valid_until', b.valid_until)
      into v_accreditation
      from (select 1) one
      left join lateral (
        select a.id, a.status, a.valid_until
          from public.accreditations a
          join public.accreditation_invites i on i.id = a.invite_id
         where i.odoo_supplier_id = p_supplier and i.cancelled_at is null and a.kind <> 'dealer'
           and (a.status in ('approved', 'expired') or (a.certificate_number is not null and a.status <> 'rejected'))
         order by a.status = 'approved' desc, a.status = 'expired' desc, a.valid_until desc nulls last
         limit 1
      ) b on true;
  end if;

  if public.canvass_can_write() then
    select coalesce(jsonb_agg(jsonb_build_object(
             'typed_name', l.typed_name, 'linked_on', (l.linked_at at time zone 'Asia/Manila')::date, 'linked_by', e.name
           ) order by l.typed_name), '[]'::jsonb)
      into v_links
      from public.supplier_name_links l
      left join public.employees e on e.id = l.linked_by
     where l.odoo_supplier_id = p_supplier;
  end if;

  -- The name, only when the viewer sees something of this supplier. Odoo's own wording first.
  if coalesce((v_orders ->> 'total')::integer, 0) > 0 or (v_offers ->> 'total')::integer > 0
     or v_problems <> '{"needs_attention": 0, "short": 0, "late": 0}'::jsonb
     or jsonb_array_length(v_applications) > 0 or jsonb_array_length(v_links) > 0 then
    v_name := coalesce(
      (select nullif(btrim(i.odoo_copy #>> '{supplier,name}'), '') from public.ipas i
        where i.odoo_copy #>> '{supplier,id}' = p_supplier::text order by i.odoo_fetched_at desc limit 1),
      (select s.supplier_name from public.request_canvass_suppliers s
        where s.odoo_supplier_id = p_supplier order by s.created_at desc limit 1),
      (select l.odoo_supplier_name from public.supplier_name_links l
        where l.odoo_supplier_id = p_supplier order by l.linked_at desc limit 1),
      (select i.company_name from public.accreditation_invites i
        where i.odoo_supplier_id = p_supplier order by i.created_at desc limit 1));
  end if;

  return jsonb_build_object(
    'name', v_name,
    'can_link', public.canvass_can_write(),
    'orders', v_orders,
    'offers', v_offers,
    'problems', v_problems,
    'accreditation', v_accreditation,
    'applications', v_applications,
    'linked_names', v_links
  );
end
$$;

revoke all on function public.supplier_page_header(integer) from public, anon;
grant execute on function public.supplier_page_header(integer) to authenticated, service_role;
