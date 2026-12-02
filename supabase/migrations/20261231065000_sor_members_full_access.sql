-- Adding a member follows the same rule as calling someone in: an editor of the SOR, or anyone with
-- full access to it (Closing Sales, "always sees"), and added_by is the person doing it.
drop policy if exists "sales_opportunity_members_insert" on public.sales_opportunity_members;
create policy "sales_opportunity_members_insert" on public.sales_opportunity_members
  for insert to authenticated
  with check (
    (public.sor_can_edit_opportunity(opportunity_id) or public.sor_access_level(opportunity_id) = 'full')
    and (added_by is null or added_by = public.get_employee_id())
  );
