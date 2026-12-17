-- ============================================================================
-- My work on the SORs page: every SOR the person is on the Deal Team of.
--
-- sor_my_deal_team_sor_ids() returns one row per SOR, and the server hands back at most 1,000 rows
-- per call with no error. Someone on more than 1,000 Deal Teams (a sales director is named on most
-- SORs) lost the rest from My work. The app now reads the list page by page; paging needs a fixed
-- order, so the list now comes back ordered by SOR id. Nothing else changes.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ============================================================================

create or replace function public.sor_my_deal_team_sor_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (select public.get_employee_id() as id)
  select o.id
  from public.sales_opportunities o, me
  where not o.is_deleted and not o.is_scratch
    and me.id in (o.registered_by, o.deal_owner_id, o.closing_sales_id,
                  o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
  order by o.id
$function$;
