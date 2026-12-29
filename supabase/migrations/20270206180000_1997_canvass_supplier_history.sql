-- #1997 (spec #1994): what a Canvass says about each supplier's past, for the whole Canvass at once.
--
-- One row per supplier of the Canvass that is linked to an Odoo supplier. A typed name nobody linked has
-- a row only for who reads IPAS, with no Odoo id and no_orders true: the screen says it has no orders
-- because it is not linked. The counts are #1996's problems over the last 12 months (by
-- Manila day), so they follow what the viewer may read. no_orders is true only for who reads IPAS;
-- anyone else cannot tell an empty history from one they may not see. Reads only. Safe to run twice.
create or replace function public.canvass_supplier_history(p_canvass_id uuid)
returns table (supplier_id uuid, odoo_supplier_id integer, no_orders boolean, late integer, damaged integer, short integer)
language sql
stable
security definer
set search_path = public
as $$
  -- The caller is checked here: an active employee who may read this Canvass.
  with linked as materialized (
    select l.supplier_id, l.odoo_supplier_id
      from public.canvass_supplier_links(p_canvass_id) l
     where exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
       and public.canvass_can_read(p_canvass_id)
  ),
  counted as (
    select s.odoo_supplier_id,
           count(*) filter (where p.kind = 'late')::integer as late,
           count(*) filter (where p.kind = 'needs_attention')::integer as damaged,
           count(*) filter (where p.kind = 'short')::integer as short
      from (select distinct l.odoo_supplier_id from linked l where l.odoo_supplier_id is not null) s
     cross join lateral public._supplier_problems(
             s.odoo_supplier_id,
             ((now() at time zone 'Asia/Manila')::date - interval '12 months')::date) p
     group by s.odoo_supplier_id
  )
  select l.supplier_id, l.odoo_supplier_id,
         coalesce((select public.ipas_can_read()), false)
           and not exists (select 1 from public.ipas i
                            where i.odoo_copy #>> '{supplier,id}' = l.odoo_supplier_id::text
                              and i.state <> 'cancelled'),
         coalesce(c.late, 0), coalesce(c.damaged, 0), coalesce(c.short, 0)
    from linked l
    left join counted c on c.odoo_supplier_id = l.odoo_supplier_id
   where l.odoo_supplier_id is not null or coalesce((select public.ipas_can_read()), false)
$$;

revoke all on function public.canvass_supplier_history(uuid) from public, anon;
grant execute on function public.canvass_supplier_history(uuid) to authenticated, service_role;
