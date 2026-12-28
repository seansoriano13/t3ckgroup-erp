-- Paid but not here (#2005, spec #2002): the open IPAS we have paid for and don't fully have.
-- Read only. Safe to run twice.

create or replace function public.paid_not_here_rows()
returns table (
  ipas_id uuid,
  ipas_number text,
  po_number text,
  supplier text,
  sors jsonb,
  first_paid_on date,
  days_waited integer,
  expected_on date,
  status text,
  on_hold boolean,
  missing jsonb,
  paid_amount numeric,
  order_amount numeric,
  currency text
)
language sql
stable
security definer
set search_path = public
as $$
  -- The same readers as the Purchasing Dashboard; amounts only to those who can open an IPAS.
  with gate as (
    select (
      coalesce(public.can_view_purchasing(), false)
      or coalesce(public.can_view_finance(), false)
      or coalesce(public.is_super_admin(), false)
    ) as ok,
    coalesce(public.ipas_can_read(), false) as money
  ),
  paid as (
    select p.ipas_id, min(p.paid_on) as first_on, sum(p.amount) as total
      from public.ipas_payments p
     group by p.ipas_id
  ),
  orders as (
    select i.*, paid.first_on, paid.total as paid_total, gate.money,
           case when jsonb_typeof(i.odoo_copy -> 'lines') = 'array' then i.odoo_copy -> 'lines' else '[]'::jsonb end as po_lines
      from public.ipas i
      join paid on paid.ipas_id = i.id
      cross join gate
     where gate.ok
       and i.state = 'open'
       -- A Direct delivery, or a Delivered or Done order, counts as here.
       and not coalesce(i.direct_delivery, false)
       and not public._ipas_has_arrived(i.status, i.status_before_payment, i.delivered_on)
  ),
  -- What submitted, uncancelled Transmittals have brought in, per PO line. A typed quantity received
  -- counts at once; else the quantity counts when the slip's checking stage is complete. NA does not.
  received as (
    select tl.ipas_id, tl.odoo_po_line_id as line_id,
           sum(coalesce(
             tl.quantity_received,
             case when exists (
               select 1 from public.transmittal_stages s
                where s.transmittal_id = t.id
                  and s.stage = case when t.check_technical then 'technical_inspection' else 'warehouse_checking' end
                  and s.completed_at is not null
             ) then tl.quantity end,
             0
           )) as quantity
      from public.transmittal_lines tl
      join public.transmittals t on t.id = tl.transmittal_id
     where tl.ipas_id in (select o.id from orders o)
       and t.state not in ('draft', 'cancelled')
       and coalesce(tl.tech_rating, tl.wh_rating) is distinct from 'na'
     group by tl.ipas_id, tl.odoo_po_line_id
  ),
  -- The PO lines with goods on them. The stored P0 copy does not say which lines are services, so
  -- every line with a quantity counts.
  po_lines as (
    select o.id as ipas_id, l.position, (l.line ->> 'line_id')::integer as line_id,
           l.line ->> 'name' as name, l.line ->> 'unit' as unit,
           nullif(l.line ->> 'quantity', '')::numeric as ordered
      from orders o
      cross join lateral jsonb_array_elements(o.po_lines) with ordinality as l(line, position)
  ),
  goods as (
    select p.ipas_id,
           count(*) as line_count,
           jsonb_agg(
             jsonb_build_object(
               'line_id', p.line_id, 'name', p.name, 'unit', p.unit, 'ordered', p.ordered,
               'received', coalesce(r.quantity, 0), 'missing', p.ordered - coalesce(r.quantity, 0))
             order by p.position
           ) filter (where p.ordered > coalesce(r.quantity, 0)) as missing
      from po_lines p
      left join received r on r.ipas_id = p.ipas_id and r.line_id = p.line_id
     where p.ordered > 0
     group by p.ipas_id
  )
  select o.id, o.number, o.po_number,
         o.odoo_copy -> 'supplier' ->> 'name',
         coalesce((
           select jsonb_agg(jsonb_build_object('id', s.opportunity_id, 'reference', coalesce(so.sales_reference, so.sor_code))
                            order by so.sales_reference nulls last, so.sor_code)
             from public.ipas_sors s
             join public.sales_opportunities so on so.id = s.opportunity_id
            where s.ipas_id = o.id
         ), '[]'::jsonb),
         o.first_on,
         greatest(0, (now() at time zone 'Asia/Manila')::date - o.first_on),
         o.expected_on,
         o.status,
         coalesce(o.on_hold, false),
         coalesce(g.missing, '[]'::jsonb),
         case when o.money then o.paid_total end,
         -- The order amount as the IPAS shows it (ipasFigures): P.I/QT Amount, else the P0 total,
         -- else its line subtotals.
         case when o.money then coalesce(
           o.pi_qt_amount,
           nullif(o.odoo_copy -> 'po' ->> 'amount_total', '')::numeric,
           (select sum(nullif(l ->> 'price_subtotal', '')::numeric) from jsonb_array_elements(o.po_lines) as l)
         ) end,
         case when o.money then o.odoo_copy -> 'po' ->> 'currency' end
    from orders o
    left join goods g on g.ipas_id = o.id
   -- Off the list once every line is here. With no lines on the copy, nothing says it is.
   where g.ipas_id is null or g.missing is not null
   order by 7 desc, o.number
$$;

revoke all on function public.paid_not_here_rows() from public, anon;
grant execute on function public.paid_not_here_rows() to authenticated, service_role;
