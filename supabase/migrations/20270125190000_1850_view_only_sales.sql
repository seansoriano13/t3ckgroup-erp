-- ==============================================================================
-- #1850 (spec #1830, ADR 0064): View only on Sales. It opens the SOR register
-- and registers nothing.
--
-- Until now registering only asked that the SOR carry the caller's own name.
-- It now also needs Full access: to Sales or Purchasing, or HR or Super Admin,
-- the people whose SOR page offers Register SOR. View only meets none of them.
-- Who reads an SOR (sor_read) and who changes it are not touched.
--
-- Retail's approval (approve_retail_queue_item) is a definer function with its
-- own Retail check, so this policy does not reach it.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create or replace function public.can_register_sor()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id() and h.level = 'full'
                      and h.right_key in ('sales', 'purchasing', 'hr', 'super_admin')));
end;
$function$;

revoke all on function public.can_register_sor() from public, anon;
grant execute on function public.can_register_sor() to authenticated, service_role;

drop policy if exists sor_insert on public.sales_opportunities;
create policy sor_insert on public.sales_opportunities
  for insert to authenticated
  with check (registered_by = public.get_employee_id() and (select public.can_register_sor()));
