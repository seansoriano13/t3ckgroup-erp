-- A slip that ticks a Product or Reference Checklist item a Super Admin has since retired
-- could not be saved at all: every save sent the ticked item back and was refused as
-- "isn't on the list", and the form no longer shows the retired item to untick it. An
-- item already on the slip stays allowed; a newly ticked item must still be on the list.
create or replace function public._transmittal_write_children(p_transmittal_id uuid, p_product_ids uuid[], p_reference_ids uuid[], p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_entity text;
  v_line jsonb;
  v_position integer := 0;
  v_ipas public.ipas;
  v_po_line jsonb;
  v_ipas_entity text;
  v_quantity numeric;
  v_opportunity uuid;
  v_sor_count integer;
  v_warnings jsonb := '[]'::jsonb;
begin
  perform public._transmittal_precheck(
    array(select x from unnest(coalesce(p_product_ids, '{}'::uuid[])) x
           where not exists (select 1 from public.transmittal_products p
                              where p.transmittal_id = p_transmittal_id and p.option_id = x)),
    array(select x from unnest(coalesce(p_reference_ids, '{}'::uuid[])) x
           where not exists (select 1 from public.transmittal_references r
                              where r.transmittal_id = p_transmittal_id and r.option_id = x)),
    p_lines);

  select t.entity into v_entity from public.transmittals t where t.id = p_transmittal_id;

  delete from public.transmittal_lines where transmittal_id = p_transmittal_id;
  delete from public.transmittal_products where transmittal_id = p_transmittal_id;
  delete from public.transmittal_references where transmittal_id = p_transmittal_id;

  insert into public.transmittal_products (transmittal_id, option_id)
  select p_transmittal_id, x from unnest(coalesce(p_product_ids, '{}'::uuid[])) as x;

  insert into public.transmittal_references (transmittal_id, option_id)
  select p_transmittal_id, x from unnest(coalesce(p_reference_ids, '{}'::uuid[])) as x;

  for v_line in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) as value loop
    v_position := v_position + 1;
    v_quantity := (v_line->>'quantity')::numeric;
    v_opportunity := nullif(v_line->>'opportunity_id', '')::uuid;

    if nullif(btrim(v_line->>'kind'), '') = 'po_line' then
      select * into v_ipas from public.ipas i where i.id = nullif(v_line->>'ipas_id', '')::uuid;
      select l into v_po_line
        from jsonb_array_elements(coalesce(v_ipas.odoo_copy -> 'lines', '[]'::jsonb)) as l
       where (l->>'line_id')::integer = (v_line->>'odoo_po_line_id')::integer
       limit 1;

      v_ipas_entity := coalesce(
        nullif(btrim(v_ipas.entity_override), ''),
        nullif(btrim(v_ipas.odoo_copy #>> '{po,company}'), '')
      );
      if v_ipas_entity is not null
         and lower(regexp_replace(btrim(v_ipas_entity), '\s+', ' ', 'g'))
             is distinct from lower(regexp_replace(btrim(coalesce(v_entity, '')), '\s+', ' ', 'g')) then
        v_warnings := v_warnings || jsonb_build_array(jsonb_build_object(
          'kind', 'entity', 'position', v_position, 'po_number', v_ipas.po_number, 'entity', v_ipas_entity
        ));
      end if;

      if v_opportunity is null then
        select count(*) into v_sor_count from public.ipas_sors s where s.ipas_id = v_ipas.id;
        if v_sor_count = 1 then
          select s.opportunity_id into v_opportunity from public.ipas_sors s where s.ipas_id = v_ipas.id;
        end if;
      end if;

      insert into public.transmittal_lines (
        transmittal_id, position, kind, ipas_id, odoo_po_line_id, description, quantity, unit,
        opportunity_id, serial_numbers, box_quantity, over_claim_remark
      ) values (
        p_transmittal_id, v_position, 'po_line', v_ipas.id, (v_po_line->>'line_id')::integer,
        coalesce(nullif(btrim(v_po_line->>'name'), ''), 'P0 line ' || (v_po_line->>'line_id')),
        v_quantity,
        nullif(btrim(v_po_line->>'unit'), ''),
        v_opportunity,
        nullif(btrim(v_line->>'serial_numbers'), ''),
        nullif(btrim(v_line->>'box_quantity'), ''),
        nullif(btrim(v_line->>'over_claim_remark'), '')
      );
    else
      insert into public.transmittal_lines (
        transmittal_id, position, kind, description, quantity, unit,
        opportunity_id, serial_numbers, box_quantity
      ) values (
        p_transmittal_id, v_position, 'typed', btrim(v_line->>'description'), v_quantity,
        btrim(v_line->>'unit'), v_opportunity,
        nullif(btrim(v_line->>'serial_numbers'), ''),
        nullif(btrim(v_line->>'box_quantity'), '')
      );
    end if;
  end loop;

  return v_warnings || public._transmittal_over_claims(p_transmittal_id);
end;
$function$
;

revoke execute on function public._transmittal_write_children(uuid, uuid[], uuid[], jsonb) from public, anon, authenticated;
