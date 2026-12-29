-- #2023 (spec #2017): a saved Commission Computation remembers the SOR it was filled from. The id is an
-- optional link; the reference is its words as they were then, so it still reads when the SOR is deleted or
-- the viewer may not open it. Computations saved before this have neither.

alter table public.commission_computations
  add column if not exists opportunity_id uuid references public.sales_opportunities (id) on delete set null,
  add column if not exists sor_reference text;
create index if not exists commission_computations_opportunity_idx
  on public.commission_computations (opportunity_id);

-- A computed field of a computation: the SOR to link to, or null when there is none, it was deleted, or the
-- viewer may not open it. Someone locked out of the SOR (a closed Stage or Mention window) may not open it.
create or replace function public.sor_link_id(p public.commission_computations)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select o.id from sales_opportunities o
   where o.id = p.opportunity_id
     and o.is_deleted is not true
     and public.sor_access_level(o.id) in ('full', 'participant');
$$;
revoke all on function public.sor_link_id(public.commission_computations) from public, anon;
grant execute on function public.sor_link_id(public.commission_computations) to authenticated;

-- As in 1605, with the SOR added to what a computation says.
create or replace function public._commission_computation_facts(p public.commission_computations)
returns table (field text, value text, place integer)
language sql
stable
set search_path = public
as $$
  select * from (values
    ('Client', p.client_name, 1),
    ('Project', p.project_title, 2),
    ('Contract value', '₱' || to_char(p.contract_value, 'FM999,999,999,999,990.00'), 3),
    ('Project Type', case p.project_type when 'SSP' then 'Single' when 'CP' then 'Collaborative' else 'Strategic' end, 4),
    ('VAT', trim_scale(p.vat_percent)::text || '%', 5),
    ('Withholding', trim_scale(p.withholding_percent)::text || '%', 6),
    ('Pool rate', trim_scale(p.pool_percent)::text || '%', 7),
    ('Date collected', to_char(p.collected_on, 'FMMon FMDD, YYYY'), 8),
    ('Date released', to_char(p.released_on, 'FMMon FMDD, YYYY'), 9),
    ('Note', p.note, 10),
    ('SOR', p.sor_reference, 11)
  ) f (field, value, place)
  union all
  select d.value ->> 'name', trim_scale((d.value ->> 'percent')::numeric)::text || '%', 100 * d.ordinality::integer
    from jsonb_array_elements(p.departments) with ordinality d
  union all
  select (d.value ->> 'name') || ': ' || (q.value ->> 'label'),
         concat_ws(', ', trim_scale((q.value ->> 'percent')::numeric)::text || '%',
                   (select string_agg(n.value, ', ' order by n.ordinality)
                      from jsonb_array_elements_text(q.value -> 'names') with ordinality n)),
         100 * d.ordinality::integer + q.ordinality::integer
    from jsonb_array_elements(p.departments) with ordinality d
    cross join lateral jsonb_array_elements(d.value -> 'parts') with ordinality q;
$$;

-- As in 1605, with the SOR. The person saving must be one who may see it (_commission_may_see_sor, #1904).
create or replace function public.commission_save_computation(p_id uuid, p_values jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old commission_computations;
  v_new commission_computations;
  v_changes jsonb;
  v_sor public.sales_opportunities;
  v_sor_id uuid := nullif(p_values ->> 'opportunityId', '')::uuid;
begin
  if not public._commission_full_view(v_actor) then
    raise exception 'Only a Super Admin, the Commission Management list or Finance access can save a Commission Computation.' using errcode = '42501';
  end if;

  if p_id is not null then
    select * into v_old from commission_computations where id = p_id and deleted_at is null for update;
    if not found then
      raise exception 'This Commission Computation was deleted. Save it as a new one.' using errcode = 'P0002';
    end if;
  end if;

  v_new := v_old;
  v_new.client_name := btrim(coalesce(p_values ->> 'clientName', ''));
  v_new.project_title := nullif(btrim(coalesce(p_values ->> 'projectTitle', '')), '');
  v_new.contract_value := round((p_values ->> 'contractValue')::numeric, 2);
  v_new.project_type := p_values ->> 'projectType';
  v_new.vat_percent := (p_values ->> 'vatPercent')::numeric;
  v_new.withholding_percent := (p_values ->> 'withholdingPercent')::numeric;
  v_new.pool_percent := (p_values ->> 'poolPercent')::numeric;
  v_new.departments := public._commission_computation_shares(p_values -> 'departments');
  v_new.collected_on := nullif(p_values ->> 'collectedOn', '')::date;
  v_new.released_on := nullif(p_values ->> 'releasedOn', '')::date;
  v_new.note := nullif(btrim(coalesce(p_values ->> 'note', '')), '');

  -- The SOR it was filled from. It is only ever added or swapped, never cleared: an app copy opened before
  -- this sends no SOR, and a deleted SOR leaves no id to send. A copy takes the SOR of the one it came
  -- from, also after that SOR was deleted. The reference is read here, never taken from the caller.
  if p_id is null and nullif(p_values ->> 'copyOf', '') is not null then
    select c.opportunity_id, c.sor_reference into v_new.opportunity_id, v_new.sor_reference
      from commission_computations c where c.id = (p_values ->> 'copyOf')::uuid;
  end if;
  if v_sor_id is distinct from v_new.opportunity_id then
    select * into v_sor from sales_opportunities where id = v_sor_id;
    -- One that is gone altogether is passed over, so a form that still holds it can be saved.
    if found then
      if v_sor.is_deleted is true or not public._commission_may_see_sor(v_sor, v_actor) then
        raise exception 'You can''t link that SOR. It was deleted, or you may not see it.' using errcode = '42501';
      end if;
      v_new.opportunity_id := v_sor.id;
      v_new.sor_reference := coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no);
    end if;
  end if;

  if v_new.client_name = '' then
    raise exception 'Give the client''s name.' using errcode = '22023';
  end if;
  if coalesce(v_new.contract_value, 0) <= 0 then
    raise exception 'Give the contract value.' using errcode = '22023';
  end if;
  if v_new.project_type is null or v_new.project_type not in ('SSP', 'CP', 'STRATEGIC') then
    raise exception 'Choose the Project Type.' using errcode = '22023';
  end if;
  if v_new.vat_percent is null or v_new.withholding_percent is null or v_new.pool_percent is null
     or v_new.vat_percent not between 0 and 100 or v_new.withholding_percent not between 0 and 100
     or v_new.pool_percent not between 0 and 100 then
    raise exception 'VAT, withholding and the pool rate go from 0 to 100.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into commission_computations (client_name, project_title, contract_value, project_type, vat_percent,
      withholding_percent, pool_percent, departments, collected_on, released_on, note, created_by,
      opportunity_id, sor_reference)
    values (v_new.client_name, v_new.project_title, v_new.contract_value, v_new.project_type, v_new.vat_percent,
      v_new.withholding_percent, v_new.pool_percent, v_new.departments, v_new.collected_on, v_new.released_on, v_new.note, v_actor,
      v_new.opportunity_id, v_new.sor_reference)
    returning * into v_new;
    insert into commission_computation_events (computation_id, action, actor_id) values (v_new.id, 'created', v_actor);
    return v_new.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('field', coalesce(o.field, n.field), 'old', o.value, 'new', n.value)
                            order by coalesce(n.place, o.place)), '[]'::jsonb)
    into v_changes
    from public._commission_computation_facts(v_old) o
    full join public._commission_computation_facts(v_new) n on n.field = o.field
   where o.value is distinct from n.value;
  if v_changes = '[]'::jsonb then
    return p_id;
  end if;

  update commission_computations
     set client_name = v_new.client_name, project_title = v_new.project_title, contract_value = v_new.contract_value,
         project_type = v_new.project_type, vat_percent = v_new.vat_percent, withholding_percent = v_new.withholding_percent,
         pool_percent = v_new.pool_percent, departments = v_new.departments, collected_on = v_new.collected_on,
         released_on = v_new.released_on, note = v_new.note,
         opportunity_id = v_new.opportunity_id, sor_reference = v_new.sor_reference, updated_by = v_actor, updated_at = now()
   where id = p_id;
  insert into commission_computation_events (computation_id, action, changes, actor_id)
  values (p_id, 'changed', v_changes, v_actor);
  return p_id;
end;
$$;

revoke all on function public._commission_computation_facts(public.commission_computations) from public, anon, authenticated;
revoke all on function public.commission_save_computation(uuid, jsonb) from public, anon;
grant execute on function public.commission_save_computation(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
