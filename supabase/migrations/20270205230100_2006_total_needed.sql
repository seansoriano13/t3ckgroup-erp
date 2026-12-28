-- Total needed (#2006, spec #2002): every Requested Item that is still to buy, one row per item.
-- The screen adds them up per Odoo product. Read only, and no prices. Safe to run twice.

create or replace function public.total_needed_rows()
returns table (
  item_id uuid,
  product_id integer,
  product_name text,
  unit text,
  quantity numeric,
  status text,
  request_id uuid,
  request_number text,
  request_title text,
  sor_reference text,
  project_title text,
  needed_on date,
  date_kind text
)
language sql
stable
security definer
set search_path = public
as $$
  -- The same readers as the Purchasing Dashboard.
  with gate as (
    select (
      coalesce(public.can_view_purchasing(), false)
      or coalesce(public.can_view_finance(), false)
      or coalesce(public.is_super_admin(), false)
    ) as ok
  ),
  items as (
    select i.id, i.odoo_product_id, i.name, nullif(btrim(i.unit), '') as unit, i.status,
           r.id as request_id, r.pr_number, r.title,
           -- A Direct request may name the SOR it is for.
           coalesce(r.opportunity_id, r.for_opportunity_id) as sor_id,
           r.opportunity_id as own_sor_id,
           -- Less what is already on a confirmed P0 or has arrived. These figures belong to the
           -- attached P0: undoing Purchased clears the P0 number and leaves them behind.
           i.quantity - case when nullif(btrim(i.po_number), '') is null then 0 else greatest(
             case when i.po_state = 'confirmed' then coalesce(i.po_ordered, 0) else 0 end,
             coalesce(i.po_received, 0),
             coalesce(i.odoo_received_qty, 0),
             0
           ) end as still
      from public.purchase_request_items i
      join public.purchase_requests r on r.id = i.request_id
      cross join gate
     where gate.ok
       and i.status in ('to_purchase', 'still_canvassing')
       and r.deleted_at is null
       and r.approval_state is distinct from 'declined'
  ),
  sors as (
    select o.id, o.sales_reference, o.sor_code, o.project_title, o.date_of_delivery
      from public.sales_opportunities o
     where o.id in (select sor_id from items)
       and not o.is_deleted and not o.is_scratch
  ),
  deadlines as (
    select d.opportunity_id, (d.due_at at time zone 'Asia/Manila')::date as due_on
      from public.sor_delivery_deadlines((select array_agg(id) from sors)) d
  )
  select i.id, i.odoo_product_id, i.name, i.unit, i.still, i.status,
         i.request_id, i.pr_number, i.title,
         coalesce(s.sales_reference, s.sor_code), s.project_title,
         coalesce(s.date_of_delivery, d.due_on),
         case when s.date_of_delivery is not null then 'needed_by'
              when d.due_on is not null then 'deadline' end
    from items i
    left join sors s on s.id = i.sor_id
    left join deadlines d on d.opportunity_id = s.id
   -- A project request whose SOR is deleted or a test copy is not bought for.
   where i.still > 0
     and (i.own_sor_id is null or s.id is not null)
$$;

revoke all on function public.total_needed_rows() from public, anon;
grant execute on function public.total_needed_rows() to authenticated, service_role;
