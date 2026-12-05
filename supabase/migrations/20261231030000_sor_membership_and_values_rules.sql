-- SOR membership and field values now follow SOR access.

-- Stage Participants: only someone who can edit the SOR (or has full access) calls people in,
-- and only on a visit of that same SOR.
drop policy if exists "sor_stage_participants_insert" on public.sor_stage_participants;
create policy "sor_stage_participants_insert" on public.sor_stage_participants
  for insert to authenticated
  with check (
    (public.sor_can_edit_opportunity(opportunity_id) or public.sor_access_level(opportunity_id) = 'full')
    and exists (select 1 from public.sor_stage_visits v
                where v.id = opened_visit_id and v.opportunity_id = sor_stage_participants.opportunity_id)
  );

-- Members: only someone who can edit the SOR, and added_by is them.
drop policy if exists "sales_opportunity_members_insert" on public.sales_opportunity_members;
create policy "sales_opportunity_members_insert" on public.sales_opportunity_members
  for insert to authenticated
  with check (
    public.sor_can_edit_opportunity(opportunity_id)
    and (added_by is null or added_by = public.get_employee_id())
  );

-- Registration form values: read with the SOR, write by its editors.
drop policy if exists "sor_form_values_read" on public.sor_form_values;
create policy "sor_form_values_read" on public.sor_form_values
  for select to authenticated
  using (exists (select 1 from public.sales_opportunities so where so.id = sor_form_values.opportunity_id));
drop policy if exists "sor_form_values_write" on public.sor_form_values;
create policy "sor_form_values_write" on public.sor_form_values
  for all to authenticated
  using (public.sor_can_edit_opportunity(opportunity_id))
  with check (
    public.sor_can_edit_opportunity(opportunity_id)
    and (updated_by is null or updated_by = public.get_employee_id())
  );

-- Stage Field values: written on a visit the caller can see, of the same SOR.
drop policy if exists "sor_stage_field_values_insert" on public.sor_stage_field_values;
create policy "sor_stage_field_values_insert" on public.sor_stage_field_values
  for insert to authenticated
  with check (
    (public.is_super_admin()
      or stage_visit_id in (select public.sor_visible_visit_ids(sor_stage_field_values.opportunity_id)))
    and exists (select 1 from public.sor_stage_visits v
                where v.id = stage_visit_id and v.opportunity_id = sor_stage_field_values.opportunity_id)
    and (updated_by is null or updated_by = public.get_employee_id())
  );
drop policy if exists "sor_stage_field_values_update" on public.sor_stage_field_values;
create policy "sor_stage_field_values_update" on public.sor_stage_field_values
  for update to authenticated
  using (public.is_super_admin()
         or stage_visit_id in (select public.sor_visible_visit_ids(sor_stage_field_values.opportunity_id)))
  with check (
    (public.is_super_admin()
      or stage_visit_id in (select public.sor_visible_visit_ids(sor_stage_field_values.opportunity_id)))
    and exists (select 1 from public.sor_stage_visits v
                where v.id = stage_visit_id and v.opportunity_id = sor_stage_field_values.opportunity_id)
    and (updated_by is null or updated_by = public.get_employee_id())
  );
drop policy if exists "sor_stage_field_values_delete" on public.sor_stage_field_values;
create policy "sor_stage_field_values_delete" on public.sor_stage_field_values
  for delete to authenticated
  using (public.is_super_admin()
         or stage_visit_id in (select public.sor_visible_visit_ids(sor_stage_field_values.opportunity_id)));
