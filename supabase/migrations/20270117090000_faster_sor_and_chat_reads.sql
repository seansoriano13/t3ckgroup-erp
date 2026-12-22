-- ============================================================================
-- Faster SOR list, chat list and Group Task reads. Same rules, same answers: who can see what does not
-- change. Measured on prod 2026-12-22 as an ordinary employee, with no other load:
--
-- 1. sor_read asked "is this a Super Admin", "who is this" and "does this person always see it" again for
--    every SOR (604 rows, ~330 ms). It now asks each once per query. "Always sees" depends only on the
--    SOR's Sale Type, except for a `role` selector (deal owner, closing sales, support sales, sales
--    director, registrar), and everyone a `role` selector can name is already on the deal team.
--    The rule still reads the row's own columns: a list of SOR ids would not hold a row that was only
--    just inserted, and `insert ... returning` would be refused.
--
-- 2. visible_committee_task_ids (~130 ms) had its `me` folded into the query, so the caller was looked up
--    again for every Group Task. `materialized` keeps it to one lookup. The chat list and every read of
--    committee_task_members go through it.
--
-- 3. The tasks and SOR item read rules wrap their caller checks, as the Group Task rule already does. The
--    item rule repeated the SOR rule's own words on a table that rule already filters, so finding the SOR is enough.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ============================================================================

create or replace function public.my_always_seen_sale_type_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (select public.get_employee_id() as id)
  select distinct f.sale_type_id
  from me
  cross join public.sales_flows f
  join public.flow_access_settings fas on fas.flow_id = f.id
  cross join lateral jsonb_array_elements(coalesce(fas.always_sees, '[]'::jsonb)) as selector
  where f.sale_type_id is not null
    -- No SOR in hand: every selector but `role` ignores it, and `role` is covered by the deal team.
    and public.sor_selector_covers(selector, null::public.sales_opportunities, me.id)
$function$;

revoke all on function public.my_always_seen_sale_type_ids() from public, anon;
grant execute on function public.my_always_seen_sale_type_ids() to authenticated, service_role;

alter policy sor_read on public.sales_opportunities using (
  (select public.is_super_admin())
  or (select public.get_employee_id()) in (
    registered_by, deal_owner_id, closing_sales_id, support_sales_1_id, support_sales_2_id, sales_director_id
  )
  or sale_type_id in (select public.my_always_seen_sale_type_ids())
);

create or replace function public.visible_committee_task_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (
    select public.get_employee_id() as id,
           coalesce(public.is_super_admin(), false) as super_admin,
           coalesce(public.is_hr(), false) as hr
  )
  select ct.id
    from public.committee_tasks ct, me
   where me.super_admin
      or ct.created_by = me.id
      or ct.evaluator_id = me.id
      or exists (
        select 1 from public.committee_task_members ctm
         where ctm.committee_task_id = ct.id
           and ctm.employee_id = me.id
      )
      or (
        ct.status = 'ON_HOLD'
        and exists (
          select 1
            from public.employees h
            join public.employees c on c.id = ct.created_by
           where h.id = me.id
             and h.is_head
             and not coalesce(h.is_deleted, false)
             and h.department is not null
             and h.department = c.department
        )
      )
      or (me.hr and ct.status in ('HR_PENDING', 'HR_VERIFIED'))
$function$;

alter policy "Allow public read of tasks" on public.tasks using (
  opportunity_id is null
  or (select public.is_super_admin())
  or logged_by = (select public.get_employee_id())
  or reported_to = (select public.get_employee_id())
  or (select public.is_hr())
  or (stage_visit_id is not null and stage_visit_id in (select public.sor_visible_visit_ids(tasks.opportunity_id)))
  or (stage_visit_id is null and public.sor_access_level(opportunity_id) = any (array['full'::text, 'participant'::text]))
);

alter policy sor_items_read on public.sales_opportunity_items using (
  (select public.is_super_admin())
  or (select public.is_hr())
  or exists (select 1 from public.sales_opportunities o where o.id = sales_opportunity_items.opportunity_id)
);
