-- ==============================================================================
-- 20270111090000_hotfix_transmittal_editable.sql
--
-- A Transmittal stays editable after Submit, Closed included (not Cancelled),
-- by the preparer or Purchasing. Every such change is posted on the slip's Chat.
--
--   * transmittal_update_draft keeps its name and arguments, so open tabs keep
--     working. A line sent with its `id` keeps that id, its ratings and the
--     quantity received.
--   * The Warehouse / TCA Technical ticks stay as submitted: they decide which
--     stages exist. State and signatures are left alone.
--   * The three guards step aside only while that function runs.
--
-- Guard bodies are the ones on production, with one early return added.
-- SAFE TO RUN TWICE: create or replace only.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.transmittals_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- transmittal_update_draft changes a submitted or closed slip (hotfix: editable Transmittals).
  if coalesce(current_setting('app.transmittal_edit', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'transmittal: a Transmittal is never deleted; cancel it instead' using errcode = '42501';
  end if;

  -- transmittal_undo_signature clears a signature, and reopens a closed slip when it clears a Check by.
  if coalesce(current_setting('app.transmittal_undo', true), '') = 'on' then
    return new;
  end if;

  -- A Check by signer may decline or re-apply their stored signature on a
  -- closed slip: nothing else about the row may change.
  if old.state = 'closed'
     and (to_jsonb(new) - 'check_by_first_signature_declined' - 'check_by_second_signature_declined')
       = (to_jsonb(old) - 'check_by_first_signature_declined' - 'check_by_second_signature_declined') then
    return new;
  end if;

  if old.state in ('closed', 'cancelled') then
    raise exception 'transmittal: % is %, and can''t change', old.number, old.state using errcode = '42501';
  end if;

  if new.number is distinct from old.number
     or new.prepared_by is distinct from old.prepared_by
     or new.prepared_on is distinct from old.prepared_on then
    raise exception 'transmittal: the number, preparer and date of % can''t change', old.number using errcode = '42501';
  end if;

  if old.state <> 'draft' and (
       new.origin, new.origin_other, new.check_warehouse, new.check_technical, new.check_other,
       new.priority, new.entity, new.product_other, new.item_location_id
     ) is distinct from (
       old.origin, old.origin_other, old.check_warehouse, old.check_technical, old.check_other,
       old.priority, old.entity, old.product_other, old.item_location_id
     ) then
    raise exception 'transmittal: % is submitted; its header is fixed', old.number using errcode = '42501';
  end if;

  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.transmittal_children_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid := coalesce(new.transmittal_id, old.transmittal_id);
  v_state text;
  v_number text;
begin
  -- transmittal_update_draft changes a submitted or closed slip (hotfix: editable Transmittals).
  if coalesce(current_setting('app.transmittal_edit', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  select state, number into v_state, v_number from public.transmittals where id = v_id;
  if v_state is distinct from 'draft' then
    raise exception 'transmittal: % is %, and its % can''t change', v_number, v_state, tg_table_name
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.transmittal_lines_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid := coalesce(new.transmittal_id, old.transmittal_id);
  v_state text;
  v_number text;
begin
  -- transmittal_update_draft changes a submitted or closed slip (hotfix: editable Transmittals).
  if coalesce(current_setting('app.transmittal_edit', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  select state, number into v_state, v_number from public.transmittals where id = v_id;

  if tg_op = 'DELETE' then
    if v_state is distinct from 'draft' then
      raise exception 'transmittal: % is %, and its lines can''t change', v_number, v_state using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if v_state is distinct from 'draft' then
      raise exception 'transmittal: % is %, and its lines can''t change', v_number, v_state using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  if v_state in ('closed', 'cancelled') then
    raise exception 'transmittal: % is %, and its lines can''t change', v_number, v_state using errcode = '42501';
  end if;
  if v_state = 'draft' then
    return new;
  end if;

  if (new.position, new.kind, new.ipas_id, new.odoo_po_line_id, new.description, new.quantity,
      new.unit, new.opportunity_id, new.serial_numbers, new.box_quantity)
     is distinct from
     (old.position, old.kind, old.ipas_id, old.odoo_po_line_id, old.description, old.quantity,
      old.unit, old.opportunity_id, old.serial_numbers, old.box_quantity) then
    raise exception 'transmittal: % is submitted; its lines are fixed', v_number using errcode = '42501';
  end if;

  if (new.wh_in_charge_id, new.wh_rating, new.wh_remark, new.quantity_received)
     is distinct from
     (old.wh_in_charge_id, old.wh_rating, old.wh_remark, old.quantity_received) then
    if exists (
      select 1 from public.transmittal_stages s
       where s.transmittal_id = v_id and s.stage = 'warehouse_checking' and s.completed_at is not null
    ) then
      raise exception 'transmittal: % Warehouse checking is signed; its ratings can''t change', v_number
        using errcode = '42501';
    end if;
  end if;

  if (new.tech_in_charge_id, new.tech_rating, new.tech_remark)
     is distinct from
     (old.tech_in_charge_id, old.tech_rating, old.tech_remark) then
    if exists (
      select 1 from public.transmittal_stages s
       where s.transmittal_id = v_id and s.stage = 'technical_inspection' and s.completed_at is not null
    ) then
      raise exception 'transmittal: % Technical inspection is signed; its ratings can''t change', v_number
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$
;

-- The slip in the words a person reads, for comparing before and after an edit.
create or replace function public._transmittal_snapshot(p_transmittal_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'header', jsonb_build_array(
      jsonb_build_array('Origin', concat_ws(': ', initcap(t.origin), t.origin_other)),
      jsonb_build_array('Priority', initcap(t.priority)),
      jsonb_build_array('Company', t.entity),
      jsonb_build_array('Location', (select o.label from public.ipas_options o where o.id = t.item_location_id)),
      jsonb_build_array('Checking, others', t.check_other),
      jsonb_build_array('Products', (
        select string_agg(o.label, ', ' order by o.label) from public.transmittal_products p
          join public.ipas_options o on o.id = p.option_id where p.transmittal_id = t.id)),
      jsonb_build_array('Products, others', t.product_other),
      jsonb_build_array('References', (
        select string_agg(o.label, ', ' order by o.label) from public.transmittal_references r
          join public.ipas_options o on o.id = r.option_id where r.transmittal_id = t.id))
    ),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', l.id,
          'name', l.description,
          'fields', jsonb_build_array(
            jsonb_build_array('description', l.description),
            jsonb_build_array('quantity', trim_scale(l.quantity)::text),
            jsonb_build_array('unit', l.unit),
            jsonb_build_array('SOR', (select o.sales_reference from public.sales_opportunities o where o.id = l.opportunity_id)),
            jsonb_build_array('serial numbers', l.serial_numbers),
            jsonb_build_array('box quantity', l.box_quantity),
            jsonb_build_array('over-quantity remark', l.over_claim_remark)
          )
        ) order by l.position)
        from public.transmittal_lines l where l.transmittal_id = t.id), '[]'::jsonb)
  )
    from public.transmittals t
   where t.id = p_transmittal_id;
$$;

revoke all on function public._transmittal_snapshot(uuid) from public, anon, authenticated;

-- One line of text per change between two snapshots; empty when nothing changed.
create or replace function public._transmittal_changes(p_old jsonb, p_new jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  with header as (
    select 0 as part, o.n as line_no, 0::bigint as field_no,
           format('%s: %s → %s', o.v->>0, coalesce(nullif(o.v->>1, ''), 'blank'),
                  coalesce(nullif(x.v->>1, ''), 'blank')) as text
      from jsonb_array_elements(p_old->'header') with ordinality o(v, n)
      join jsonb_array_elements(p_new->'header') with ordinality x(v, n) using (n)
     where coalesce(o.v->>1, '') <> coalesce(x.v->>1, '')
  ), before as (
    select v, n from jsonb_array_elements(p_old->'lines') with ordinality t(v, n)
  ), after as (
    select v, n from jsonb_array_elements(p_new->'lines') with ordinality t(v, n)
  ), edited as (
    select 1, a.n, f.n,
           format('Line %s (%s), %s: %s → %s', a.n, b.v->>'name', f.v->>0,
                  coalesce(nullif(f.v->>1, ''), 'blank'), coalesce(nullif(g.v->>1, ''), 'blank'))
      from before b
      join after a on a.v->>'id' = b.v->>'id'
     cross join lateral jsonb_array_elements(b.v->'fields') with ordinality f(v, n)
      join lateral jsonb_array_elements(a.v->'fields') with ordinality g(v, n) on g.n = f.n
     where coalesce(f.v->>1, '') <> coalesce(g.v->>1, '')
  ), removed as (
    select 2, b.n, 0::bigint,
           format('Removed line: %s (%s %s)', b.v->>'name', b.v #>> '{fields,1,1}', coalesce(b.v #>> '{fields,2,1}', ''))
      from before b where not exists (select 1 from after a where a.v->>'id' = b.v->>'id')
  ), added as (
    select 3, a.n, 0::bigint,
           format('Added line: %s (%s %s)', a.v->>'name', a.v #>> '{fields,1,1}', coalesce(a.v #>> '{fields,2,1}', ''))
      from after a where not exists (select 1 from before b where b.v->>'id' = a.v->>'id')
  )
  select coalesce(string_agg(c.text, E'\n' order by c.part, c.line_no, c.field_no), '')
    from (select * from header union all select * from edited union all select * from removed union all select * from added) c;
$$;

revoke all on function public._transmittal_changes(jsonb, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.transmittal_update_draft(p_transmittal_id uuid, p_fields jsonb, p_product_ids uuid[], p_reference_ids uuid[], p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_header jsonb;
  v_warnings jsonb;
  v_before jsonb;
  v_old_lines jsonb;
  v_changes text;
begin
  if v_actor is null then
    raise exception 'transmittal_update_draft: not signed in' using errcode = '42501';
  end if;
  if not public.transmittal_can_prepare() then
    raise exception 'transmittal_update_draft: only a Transmittal preparer changes a slip' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_update_draft: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not (v_row.prepared_by = v_actor or coalesce(public.has_purchasing_access(), false)) then
    raise exception 'transmittal_update_draft: only the preparer or Purchasing changes a slip' using errcode = '42501';
  end if;
  if v_row.state = 'cancelled' then
    raise exception 'transmittal_update_draft: % is cancelled and can''t change', v_row.number
      using errcode = '42501';
  end if;
  if v_row.state <> 'draft' and jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'transmittal_update_draft: % needs at least one line', v_row.number using errcode = '22023';
  end if;

  v_header := public._transmittal_clean_header(coalesce(p_fields, '{}'::jsonb));
  if v_row.state <> 'draft' then
    -- The ticks decided which stages exist.
    v_header := v_header || jsonb_build_object(
      'check_warehouse', v_row.check_warehouse, 'check_technical', v_row.check_technical);
    v_before := public._transmittal_snapshot(p_transmittal_id);
    select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) into v_old_lines
      from public.transmittal_lines l where l.transmittal_id = p_transmittal_id;
    perform set_config('app.transmittal_edit', 'on', true);
  end if;

  update public.transmittals set
    origin = v_header->>'origin',
    origin_other = v_header->>'origin_other',
    check_warehouse = (v_header->>'check_warehouse')::boolean,
    check_technical = (v_header->>'check_technical')::boolean,
    check_other = v_header->>'check_other',
    priority = v_header->>'priority',
    entity = v_header->>'entity',
    product_other = v_header->>'product_other',
    item_location_id = nullif(v_header->>'item_location_id', '')::uuid
   where id = p_transmittal_id;

  v_warnings := public._transmittal_write_children(p_transmittal_id, p_product_ids, p_reference_ids, p_lines);

  if v_row.state <> 'draft' then
    -- A line that was already on the slip keeps its id, ratings and quantity received.
    update public.transmittal_lines l set
      id = o.id,
      created_at = o.created_at,
      wh_in_charge_id = o.wh_in_charge_id,
      wh_rating = o.wh_rating,
      wh_remark = o.wh_remark,
      tech_in_charge_id = o.tech_in_charge_id,
      tech_rating = o.tech_rating,
      tech_remark = o.tech_remark,
      quantity_received = o.quantity_received
      from jsonb_array_elements(p_lines) with ordinality s(v, n)
      join jsonb_populate_recordset(null::public.transmittal_lines, v_old_lines) o
        on o.id = nullif(s.v->>'id', '')::uuid
     where l.transmittal_id = p_transmittal_id and l.position = s.n;
    perform set_config('app.transmittal_edit', '', true);

    v_changes := public._transmittal_changes(v_before, public._transmittal_snapshot(p_transmittal_id));
    if v_changes <> '' then
      insert into public.transmittal_messages (transmittal_id, author_id, content, metadata)
      values (p_transmittal_id, v_actor, E'Edited the slip:\n' || v_changes, jsonb_build_object('event', 'edited'));
      perform public._transmittal_event(p_transmittal_id, v_actor, 'edited', jsonb_build_object(
        'number', v_row.number, 'changes', v_changes));
    end if;
  else
    perform public._transmittal_event(p_transmittal_id, v_actor, 'draft_updated', jsonb_build_object(
      'number', v_row.number,
      'lines', coalesce(jsonb_array_length(coalesce(p_lines, '[]'::jsonb)), 0)
    ));
  end if;

  return jsonb_build_object('id', p_transmittal_id, 'number', v_row.number, 'warnings', v_warnings);
end;
$function$
;
