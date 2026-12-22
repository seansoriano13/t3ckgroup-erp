-- What a P0 line has left counts what actually arrived (Idea batch 3, item 1).
--
-- _transmittal_po_line_left (from 20261220040000_1126_transmittal_line_left.sql) took every live
-- slip's full quantity off the P0 line and never read quantity_received. So a slip carrying 512
-- with 1 received left 0 to deliver, the missing 511 dropped out of sight, and a slip raised for
-- them got an over-claim warning. It also counted a line as not delivered when the Warehouse rated
-- it NA and Technical then passed it GC, while Order Monitoring counts that line as delivered.
--
-- Now each live slip line counts:
--   * nothing, when its latest rating is NA: Technical's once Technical has rated it, else the
--     Warehouse's. A Warehouse NA that Technical then passes GC counts as delivered, as Order
--     Monitoring counts it (src/utils/orderStanding.js); a Warehouse NA still waiting on Technical
--     counts as not delivered, as before;
--   * otherwise its quantity received, where the check recorded one (transmittal_rate keeps it only
--     when it differs from the quantity sent), else the quantity on the slip.
-- A slip still being checked counts what it carries until a figure or an NA is recorded on it.
--
-- Same signature, so transmittal_pickable_po_lines, transmittal_ipas_po_lines and
-- _transmittal_over_claims pick the new count up unchanged. Safe to run twice.

create or replace function public._transmittal_po_line_left(p_ipas_id uuid, p_line_id integer, p_exclude uuid default null)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select nullif(l->>'quantity', '')::numeric - coalesce((
    select sum(coalesce(tl.quantity_received, tl.quantity))
      from public.transmittal_lines tl
      join public.transmittals t on t.id = tl.transmittal_id
     where tl.ipas_id = i.id
       and tl.odoo_po_line_id = p_line_id
       and t.state <> 'cancelled'
       and (p_exclude is null or t.id <> p_exclude)
       and coalesce(tl.tech_rating, tl.wh_rating) is distinct from 'na'
  ), 0)
  from public.ipas i
  cross join lateral jsonb_array_elements(coalesce(i.odoo_copy -> 'lines', '[]'::jsonb)) as l
 where i.id = p_ipas_id
   and (l->>'line_id')::integer = p_line_id
 limit 1;
$$;

comment on function public._transmittal_po_line_left(uuid, integer, uuid) is
  '#1126, batch 3: a P0 line''s quantity less what live slips delivered: the quantity received where recorded, else the slip quantity; a line whose latest rating is NA counts nothing.';

revoke all on function public._transmittal_po_line_left(uuid, integer, uuid) from public, anon, authenticated;
