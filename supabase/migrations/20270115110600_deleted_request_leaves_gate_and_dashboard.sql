-- P2: a deleted Purchase Request was still counted as live work.
-- * Its open lines kept the Purchasing settled Stage condition unmet, so the
--   deal team could not move the SOR on (server guard and the gate's
--   evidence both read it).
-- * Its lines stayed on the Purchasing dashboard and order monitoring.
-- A deleted request now counts as no request in all three; restoring it
-- brings it back.

CREATE OR REPLACE FUNCTION public.sor_purchase_request_item_states(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_request_id uuid;
begin
  if public.get_employee_id() is null then
    raise exception 'sor_purchase_request_item_states: sign in first' using errcode = '42501';
  end if;
  if public.sor_access_level(p_opportunity_id) = 'none' then
    raise exception 'sor_purchase_request_item_states: you can''t see this SOR' using errcode = '42501';
  end if;

  select r.id into v_request_id
    from public.purchase_requests r
   where r.opportunity_id = p_opportunity_id
     and r.deleted_at is null;
  if v_request_id is null then
    return null;
  end if;

  return coalesce(
    (select jsonb_agg(
              jsonb_build_object(
                'status', i.status,
                'created_at', i.created_at,
                'status_changed_at', i.status_changed_at
              )
              order by i.created_at, i.id
            )
       from public.purchase_request_items i
      where i.request_id = v_request_id
        and i.removed_at is null),
    '[]'::jsonb
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public.purchasing_dashboard_rows()
 RETURNS TABLE(opportunity_id uuid, sales_reference text, project_title text, grp text, target_kind text, target_id uuid, target_label text, item_count integer, no_canvass_count integer, buyer_id uuid, canvasser_id uuid, since timestamp with time zone, request_id uuid, delivery_note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with gate as (
    select (
      coalesce(public.has_purchasing_access(), false)
      or coalesce(public.has_finance_access(), false)
      or coalesce(public.is_super_admin(), false)
    ) as ok
  ),
  sors as (
    select o.id, o.sales_reference, o.project_title
      from public.sales_opportunities o, gate
     where gate.ok and not o.is_deleted and not o.is_scratch
  ),
  items as (
    select i.*, r.opportunity_id, r.buyer_id, r.title as request_title,
           coalesce(c.purchasing_incharge_id, cm.purchasing_incharge_id, r.buyer_id) as canvasser_id,
           case when nullif(btrim(i.po_number), '') is not null then public._lc_ipas_for_po(i.po_number) end as ipas_id
      from public.purchase_request_items i
      join public.purchase_requests r on r.id = i.request_id
      cross join gate
      left join public.costing_components c on c.id = i.component_id
      left join public.costing_tender_lines ct on ct.id = c.tender_line_id
      left join public.costing_matrices cm on cm.id = ct.matrix_id
     where gate.ok
       and r.deleted_at is null
       and (r.opportunity_id is null or r.opportunity_id in (select id from sors))
  ),
  matrices as (
    select m.id, m.opportunity_id, m.created_at, m.purchasing_incharge_id, d.verdict, d.decided_at
      from public.costing_matrices m
      join sors s on s.id = m.opportunity_id
      left join lateral (
        select bd.verdict, bd.decided_at from public.costing_bid_decisions bd
         where bd.matrix_id = m.id and bd.cleared_at is null
         order by bd.decided_at desc limit 1
      ) d on true
  ),
  comps as (
    select c.id, c.name, c.created_at, nullif(btrim(c.po_rfq_no), '') as po_rfq_no,
           coalesce(c.purchasing_incharge_id, m.purchasing_incharge_id) as purchasing_incharge_id,
           m.id as matrix_id, m.opportunity_id, m.verdict, m.decided_at,
           cc.acquire_unit,
           (nullif(btrim(c.po_rfq_no), '') is not null
             or exists (select 1 from public.purchase_request_items pi where pi.component_id = c.id and pi.status in ('purchased', 'received'))) as is_ordered
      from public.costing_components c
      join public.costing_tender_lines t on t.id = c.tender_line_id
      join matrices m on m.id = t.matrix_id
      left join public.costing_component_costs cc on cc.component_id = c.id
  ),
  -- A line has a Canvass when a supplier has quoted it (#967: one Canvass per request).
  has_canvass as (
    select i.id as item_id
      from items i
     where exists (select 1 from public.request_canvass_quotes q where q.item_id = i.id)
  ),
  r as (
  -- Not checked: nobody has looked yet. One row per Purchase Request.
  select i.opportunity_id, 'not_checked'::text as grp, 'purchase_request'::text as target_kind, i.request_id as target_id,
         max(i.request_title) as target_label, count(*)::int as item_count, 0 as no_canvass_count,
         max(i.buyer_id::text)::uuid as buyer_id, max(i.canvasser_id::text)::uuid as canvasser_id, min(i.created_at) as since, i.request_id as request_id,
         null::text as delivery_note
    from items i
   where i.status = 'not_checked'
   group by i.opportunity_id, i.request_id
  union all
  -- Still canvassing: lines whose Canvass is open, one row per Purchase Request
  select i.opportunity_id, 'still_canvassing', 'purchase_request', i.request_id,
         max(i.request_title), count(*)::int, 0,
         max(i.buyer_id::text)::uuid, max(i.canvasser_id::text)::uuid, min(coalesce(i.status_changed_at, i.created_at)), i.request_id,
         null::text
    from items i
   where i.status = 'still_canvassing'
   group by i.opportunity_id, i.request_id
  union all
  -- Still canvassing: Components with no Acquire yet, plus the matrix when it still needs a Bid Decision
  select m.opportunity_id, 'still_canvassing', 'costing_matrix', m.opportunity_id, null,
         (select count(*) from comps c where c.matrix_id = m.id and c.acquire_unit is null)::int,
         0, null, m.purchasing_incharge_id, m.created_at, null,
         null::text
    from matrices m
   where coalesce(m.verdict, '') <> 'no_go'
     and ((m.verdict is null or m.verdict = 'revise')
          or exists (select 1 from comps c where c.matrix_id = m.id and c.acquire_unit is null))
  union all
  -- To purchase: lines that need buying and have no confirmed P0 yet. One row per Purchase Request.
  select i.opportunity_id, 'to_purchase', 'purchase_request', i.request_id,
         max(i.request_title), count(*)::int, 0,
         max(i.buyer_id::text)::uuid, max(i.canvasser_id::text)::uuid, min(coalesce(i.status_changed_at, i.created_at)), i.request_id,
         null::text
    from items i
   where i.status = 'to_purchase'
   group by i.opportunity_id, i.request_id
  union all
  -- Purchased (not received): confirmed on a P0, not all here yet. One row per IPAS when the
  -- P0 has one, else per Purchase Request. The delivery note says how much arrived, or when.
  select i.opportunity_id, 'purchased',
         case when i.ipas_id is not null then 'ipas' else 'purchase_request' end,
         coalesce(i.ipas_id, i.request_id),
         coalesce((select ip.number from public.ipas ip where ip.id = i.ipas_id), max(i.request_title)),
         count(*)::int,
         count(*) filter (where i.id not in (select item_id from has_canvass))::int,
         max(i.buyer_id::text)::uuid, max(i.canvasser_id::text)::uuid, min(coalesce(i.status_changed_at, i.created_at)),
         max(i.request_id::text)::uuid,
         case
           when count(*) = 1 then
             case
               when coalesce(max(i.po_received), 0) > 0 and coalesce(max(i.po_received), 0) < coalesce(max(i.po_ordered), 0)
                 then trim_scale(max(i.po_received))::text || ' of ' || trim_scale(max(i.po_ordered))::text || ' received'
               when max(i.po_eta) is not null then 'Not received yet · ETA ' || to_char(max(i.po_eta), 'Mon FMDD')
               else 'Not received yet · no ETA set'
             end
           else concat_ws(' · ',
             case when count(*) filter (where coalesce(i.po_received, 0) = 0) > 0
                  then (count(*) filter (where coalesce(i.po_received, 0) = 0))::text || ' not received yet' end,
             case when count(*) filter (where coalesce(i.po_received, 0) > 0) > 0
                  then (count(*) filter (where coalesce(i.po_received, 0) > 0))::text || ' part received' end,
             case when min(i.po_eta) filter (where coalesce(i.po_received, 0) = 0) is not null
                  then 'ETA ' || to_char(min(i.po_eta) filter (where coalesce(i.po_received, 0) = 0), 'Mon FMDD') end)
         end
    from items i
   where i.status = 'purchased'
   group by i.opportunity_id, i.ipas_id, coalesce(i.ipas_id, i.request_id)
  )
  -- The SOR's name is filled once here rather than in each branch above.
  select r.opportunity_id, s.sales_reference, coalesce(s.project_title, case when r.opportunity_id is null then 'Direct request' end), r.grp, r.target_kind, r.target_id, r.target_label,
         r.item_count, r.no_canvass_count, r.buyer_id, r.canvasser_id, r.since, r.request_id, r.delivery_note
    from r left join sors s on s.id = r.opportunity_id
   -- A matrix row with no count is kept on purpose: it is the pending Bid Decision, shown as its own move.
   where r.item_count > 0 or r.target_kind = 'costing_matrix'
$function$

;

CREATE OR REPLACE FUNCTION public.sor_guard_stage_move()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_snapshot_data jsonb;
  v_from_sort_order integer;
  v_to_sort_order integer;
  v_backward boolean;
  v_current_visit_id uuid;
  v_missing_fields text[] := '{}';
  v_missing_conditions text[] := '{}';
  v_field record;
  v_cond record;
  v_field_val text;
  v_cond_met boolean;
  v_matrix_id uuid;
  v_incharge uuid;
  v_components integer;
  v_no_acquire integer;
begin
  if NEW.flow_stage_id is not distinct from OLD.flow_stage_id then
    return NEW;
  end if;

  if auth.role() = 'service_role' then
    return NEW;
  end if;

  -- Revert authorises itself (mover / Deal Owner / Super Admin) and a
  -- Restricted Stage does not stop it.
  if coalesce(current_setting('app.sor_revert', true), '') = 'on' then
    return NEW;
  end if;

  if public.sor_access_level(OLD.id) <> 'full' then
    raise exception 'You do not have access to move this stage.' using errcode = '42501';
  end if;

  if public.sor_is_stage_shut_out(OLD, public.get_employee_id(), OLD.flow_stage_id) then
    raise exception 'This stage is restricted — you cannot move this SOR.' using errcode = '42501';
  end if;

  if OLD.flow_stage_id is null then
    return NEW;
  end if;

  -- Mark as Lost and Reopen check their own rights and skip the gates (SA2).
  if coalesce(current_setting('app.sor_lost_move', true), '') = 'on' then
    return NEW;
  end if;

  -- Resolve sort orders of the from-stage and to-stage
  if OLD.flow_snapshot_id is not null then
    select snapshot_data into v_snapshot_data
      from public.flow_snapshots
     where id = OLD.flow_snapshot_id;
  end if;

  if v_snapshot_data is not null and jsonb_typeof(v_snapshot_data->'stages') = 'array' then
    select (st->>'sort_order')::integer into v_from_sort_order
      from jsonb_array_elements(v_snapshot_data->'stages') st
     where (st->>'id')::uuid = OLD.flow_stage_id;

    select (st->>'sort_order')::integer into v_to_sort_order
      from jsonb_array_elements(v_snapshot_data->'stages') st
     where (st->>'id')::uuid = NEW.flow_stage_id;
  end if;

  if v_from_sort_order is null then
    select sort_order into v_from_sort_order
      from public.flow_stages
     where id = OLD.flow_stage_id;
  end if;

  if v_to_sort_order is null and NEW.flow_stage_id is not null then
    select sort_order into v_to_sort_order
      from public.flow_stages
     where id = NEW.flow_stage_id;
  end if;

  -- A move skips gates only when going backward (#390, #831, #832).
  -- A forward move to a visited stage still checks gates.
  -- Direction comes from the edges, not from canvas order: a Stage added out
  -- of order sorts before the Stage that leads to it, and a forward move onto
  -- it skipped the gates. Canvas order decides only a move the walk never
  -- reaches (src/constants/salesFlow.js, movesBackward).
  if v_snapshot_data is not null
     and jsonb_typeof(v_snapshot_data->'stages') = 'array'
     and jsonb_typeof(v_snapshot_data->'edges') = 'array' then
    v_backward := public.flow_move_is_backward(
      v_snapshot_data->'stages', v_snapshot_data->'edges', OLD.flow_stage_id, NEW.flow_stage_id);
  else
    select public.flow_move_is_backward(
             (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'sort_order', s.sort_order)), '[]'::jsonb)
                from public.flow_stages s where s.flow_id = fs.flow_id),
             (select coalesce(jsonb_agg(jsonb_build_object('from_stage_id', e.from_stage_id, 'to_stage_id', e.to_stage_id)), '[]'::jsonb)
                from public.flow_edges e where e.flow_id = fs.flow_id),
             OLD.flow_stage_id, NEW.flow_stage_id)
      into v_backward
      from public.flow_stages fs
     where fs.id = OLD.flow_stage_id;
  end if;

  if v_backward is null then
    v_backward := v_from_sort_order is not null and v_to_sort_order is not null and v_to_sort_order < v_from_sort_order;
  end if;

  if v_backward then
    return NEW;
  end if;

  -- Current visit for visit-scoped fields and conditions
  select id into v_current_visit_id
    from public.sor_stage_visits
   where opportunity_id = OLD.id
     and left_at is null
   order by sequence desc
   limit 1;

  -- 1. Check Stage Fields for OLD.flow_stage_id
  if v_snapshot_data is not null and jsonb_typeof(v_snapshot_data->'stageFields') = 'array' then
    for v_field in
      select (f->>'id')::uuid as id,
             f->>'label' as label,
             f->>'source' as source,
             f->>'sor_field' as sor_field,
             f->'show_when' as show_when
        from jsonb_array_elements(v_snapshot_data->'stageFields') f
       where (f->>'stage_id')::uuid = OLD.flow_stage_id
         and coalesce((f->>'is_required')::boolean, false) = true
         and f->>'archived_at' is null
       order by coalesce((f->>'sort_order')::integer, 0)
    loop
      if not stage_field_shown(v_field.show_when, to_jsonb(NEW), v_current_visit_id) then
        continue;
      end if;
      if v_field.source = 'sor' then
        v_field_val := to_jsonb(NEW) ->> v_field.sor_field;
        if v_field_val is null or btrim(v_field_val) = '' then
          v_missing_fields := array_append(v_missing_fields, v_field.label);
        end if;
      elsif v_field.source = 'custom' then
        if v_current_visit_id is null then
          v_missing_fields := array_append(v_missing_fields, v_field.label);
        else
          select case
                   when value is null or jsonb_typeof(value) = 'null' then ''
                   when jsonb_typeof(value) = 'string' then value #>> '{}'
                   else value::text
                 end into v_field_val
            from public.sor_stage_field_values
           where stage_visit_id = v_current_visit_id
             and field_id = v_field.id;
          if v_field_val is null or btrim(v_field_val) = '' then
            v_missing_fields := array_append(v_missing_fields, v_field.label);
          end if;
        end if;
      end if;
    end loop;
  else
    for v_field in
      select id, label, source, sor_field, show_when
        from public.flow_stage_fields
       where stage_id = OLD.flow_stage_id
         and is_required = true
         and archived_at is null
       order by sort_order, created_at
    loop
      if not stage_field_shown(v_field.show_when, to_jsonb(NEW), v_current_visit_id) then
        continue;
      end if;
      if v_field.source = 'sor' then
        v_field_val := to_jsonb(NEW) ->> v_field.sor_field;
        if v_field_val is null or btrim(v_field_val) = '' then
          v_missing_fields := array_append(v_missing_fields, v_field.label);
        end if;
      elsif v_field.source = 'custom' then
        if v_current_visit_id is null then
          v_missing_fields := array_append(v_missing_fields, v_field.label);
        else
          select case
                   when value is null or jsonb_typeof(value) = 'null' then ''
                   when jsonb_typeof(value) = 'string' then value #>> '{}'
                   else value::text
                 end into v_field_val
            from public.sor_stage_field_values
           where stage_visit_id = v_current_visit_id
             and field_id = v_field.id;
          if v_field_val is null or btrim(v_field_val) = '' then
            v_missing_fields := array_append(v_missing_fields, v_field.label);
          end if;
        end if;
      end if;
    end loop;
  end if;

  if cardinality(v_missing_fields) > 0 then
    raise exception 'Fill in: %', array_to_string(v_missing_fields, ', ')
      using errcode = '22023';
  end if;

  -- 2. Check Stage Conditions for OLD.flow_stage_id
  if v_snapshot_data is not null and jsonb_typeof(v_snapshot_data->'conditions') = 'array' then
    for v_cond in
      select case
               when c->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then (c->>'id')::uuid
               else null
             end as id,
             c->>'id' as id_text,
             c->>'label' as label,
             c->>'kind' as kind,
             coalesce(c->'config', '{}'::jsonb) as config
        from jsonb_array_elements(v_snapshot_data->'conditions') c
       where (c->>'stage_id')::uuid = OLD.flow_stage_id
         and coalesce((c->>'is_required')::boolean, false) = true
         and c->>'archived_at' is null
         and c->>'kind' <> 'deadline'
       order by coalesce((c->>'sort_order')::integer, 0)
    loop
      case
        when v_cond.kind = 'attachment' then
          v_cond_met := exists (
            select 1
              from public.sales_opportunity_logs l,
                   jsonb_array_elements(coalesce(l.metadata->'attachments', '[]'::jsonb)) att
             where l.opportunity_id = OLD.id
               and (
                 v_current_visit_id is null
                 or (att->>'stageVisitId') is null
                 or att->>'stageVisitId' = v_current_visit_id::text
               )
               and (
                 case
                   when nullif(btrim(v_cond.config->>'documentType'), '') is not null then
                     att->>'documentType' = v_cond.config->>'documentType'
                   else
                     (att->>'conditionId') = v_cond.id_text
                     and (
                       not (v_cond.config ? 'accepts')
                       or jsonb_array_length(coalesce(v_cond.config->'accepts', '[]'::jsonb)) = 0
                       or exists (
                         select 1
                           from jsonb_array_elements_text(v_cond.config->'accepts') acc
                          where acc = att->>'type'
                       )
                     )
                 end
               )
          );

        when v_cond.kind = 'purchasing_settled' then
          if not exists (select 1 from public.purchase_requests where opportunity_id = OLD.id and deleted_at is null) then
            v_cond_met := true;
          else
            v_cond_met := not exists (
              select 1
                from public.purchase_request_items pri
                join public.purchase_requests pr on pr.id = pri.request_id
               where pr.opportunity_id = OLD.id
                 and pr.deleted_at is null
                 and pri.status not in ('available', 'received', 'cannot_source', 'cancelled')
            );
          end if;

        when v_cond.kind = 'costing_settled' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := public.costing_settled_met(v_matrix_id);
          end if;

        when v_cond.kind = 'costing_priced' then
          select id, purchasing_incharge_id into v_matrix_id, v_incharge
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            select count(*),
                   count(*) filter (where cc.acquire_unit is null and cc.p0_unit_price is null)
              into v_components, v_no_acquire
              from public.costing_components c
              join public.costing_tender_lines l on l.id = c.tender_line_id
              left join public.costing_component_costs cc on cc.component_id = c.id
             where l.matrix_id = v_matrix_id;

            v_no_acquire := v_no_acquire + (
              select count(*)
                from public.costing_cost_rows r
               where r.matrix_id = v_matrix_id and r.acquire_unit is null
            );

            v_cond_met := (v_components > 0 and v_no_acquire = 0 and v_incharge is not null);
          end if;

        when v_cond.kind = 'costing_evaluation_approved' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := exists (
              select 1
                from public.costing_signoffs s
               where s.matrix_id = v_matrix_id
                 and s.role = 'evaluation_approved'
                 and s.cleared_at is null
            );
          end if;

        when v_cond.kind = 'costing_compliance_answered' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := public.costing_compliance_answered_met(v_matrix_id);
          end if;

        when v_cond.kind = 'tickbox' then
          v_cond_met := exists (
            select 1
              from public.sor_condition_status scs
             where scs.opportunity_id = OLD.id
               and (scs.condition_id = v_cond.id or scs.condition_id::text = v_cond.id_text)
               and (v_current_visit_id is null or scs.stage_visit_id = v_current_visit_id)
          );

        when v_cond.kind = 'assignment' then
          v_cond_met := exists (
            select 1
              from public.sales_opportunity_members som
              join public.employees e on e.id = som.employee_id
             where som.opportunity_id = OLD.id
               and (
                 case
                   when nullif(btrim(v_cond.config->>'department'), '') is not null then
                     e.department = v_cond.config->>'department'
                   when v_cond.config ? 'who' and jsonb_array_length(coalesce(v_cond.config->'who', '[]'::jsonb)) > 0 then
                     exists (
                       select 1
                         from jsonb_array_elements(v_cond.config->'who') sel
                        where (
                          (sel->>'type' = 'employee' and (sel->>'id')::uuid = som.employee_id)
                          or (sel->>'type' = 'group' and exists (
                            select 1 from public.employee_group_members egm
                             where egm.group_id = (sel->>'id')::uuid and egm.employee_id = som.employee_id
                          ))
                          or (sel->>'type' = 'team' and (e.sub_department = sel->>'team' or e.sub_department = sel->>'id'))
                        )
                     )
                   else false
                 end
               )
          );

        when v_cond.kind = 'inclusions' then
          v_cond_met := exists (
            select 1 from public.sor_inclusions where opportunity_id = OLD.id
          );

        when v_cond.kind = 'purchasing' then
          v_cond_met := exists (
            select 1 from public.sor_procurement_requests where opportunity_id = OLD.id
          );

        when v_cond.kind = 'goods_checked' then
          v_cond_met := (
            exists (
              select 1
                from public.transmittals t
                join public.transmittal_lines l on l.transmittal_id = t.id
               where l.opportunity_id = OLD.id
                 and t.state not in ('draft', 'cancelled')
            )
            and not exists (
              select 1
                from public.transmittals t
                join public.transmittal_lines l on l.transmittal_id = t.id
               where l.opportunity_id = OLD.id
                 and t.state in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection', 'awaiting_check')
            )
          );

        when v_cond.kind = 'orders_filed' then
          v_cond_met := (
            exists (
              select 1
                from public.ipas i
                join public.ipas_sors s on s.ipas_id = i.id
               where s.opportunity_id = OLD.id
                 and i.state <> 'cancelled'
            )
            and not exists (
              select 1
                from public.ipas i
                join public.ipas_sors s on s.ipas_id = i.id
               where s.opportunity_id = OLD.id
                 and i.state = 'open'
            )
          );

        when v_cond.kind in ('deadline', 'field', 'project_evaluation') then
          v_cond_met := true;
        else
          v_cond_met := false;
      end case;

      if not v_cond_met then
        v_missing_conditions := array_append(v_missing_conditions, v_cond.label);
      end if;
    end loop;
  else
    for v_cond in
      select id,
             id::text as id_text,
             label,
             kind,
             coalesce(config, '{}'::jsonb) as config
        from public.stage_conditions
       where stage_id = OLD.flow_stage_id
         and is_required = true
         and archived_at is null
         and kind <> 'deadline'
       order by sort_order, created_at
    loop
      case
        when v_cond.kind = 'attachment' then
          v_cond_met := exists (
            select 1
              from public.sales_opportunity_logs l,
                   jsonb_array_elements(coalesce(l.metadata->'attachments', '[]'::jsonb)) att
             where l.opportunity_id = OLD.id
               and (
                 v_current_visit_id is null
                 or (att->>'stageVisitId') is null
                 or att->>'stageVisitId' = v_current_visit_id::text
               )
               and (
                 case
                   when nullif(btrim(v_cond.config->>'documentType'), '') is not null then
                     att->>'documentType' = v_cond.config->>'documentType'
                   else
                     (att->>'conditionId') = v_cond.id_text
                     and (
                       not (v_cond.config ? 'accepts')
                       or jsonb_array_length(coalesce(v_cond.config->'accepts', '[]'::jsonb)) = 0
                       or exists (
                         select 1
                           from jsonb_array_elements_text(v_cond.config->'accepts') acc
                          where acc = att->>'type'
                       )
                     )
                 end
               )
          );

        when v_cond.kind = 'purchasing_settled' then
          if not exists (select 1 from public.purchase_requests where opportunity_id = OLD.id and deleted_at is null) then
            v_cond_met := true;
          else
            v_cond_met := not exists (
              select 1
                from public.purchase_request_items pri
                join public.purchase_requests pr on pr.id = pri.request_id
               where pr.opportunity_id = OLD.id
                 and pr.deleted_at is null
                 and pri.status not in ('available', 'received', 'cannot_source', 'cancelled')
            );
          end if;

        when v_cond.kind = 'costing_settled' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := public.costing_settled_met(v_matrix_id);
          end if;

        when v_cond.kind = 'costing_priced' then
          select id, purchasing_incharge_id into v_matrix_id, v_incharge
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            select count(*),
                   count(*) filter (where cc.acquire_unit is null and cc.p0_unit_price is null)
              into v_components, v_no_acquire
              from public.costing_components c
              join public.costing_tender_lines l on l.id = c.tender_line_id
              left join public.costing_component_costs cc on cc.component_id = c.id
             where l.matrix_id = v_matrix_id;

            v_no_acquire := v_no_acquire + (
              select count(*)
                from public.costing_cost_rows r
               where r.matrix_id = v_matrix_id and r.acquire_unit is null
            );

            v_cond_met := (v_components > 0 and v_no_acquire = 0 and v_incharge is not null);
          end if;

        when v_cond.kind = 'costing_evaluation_approved' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := exists (
              select 1
                from public.costing_signoffs s
               where s.matrix_id = v_matrix_id
                 and s.role = 'evaluation_approved'
                 and s.cleared_at is null
            );
          end if;

        when v_cond.kind = 'costing_compliance_answered' then
          select id into v_matrix_id
            from public.costing_matrices
           where opportunity_id = OLD.id;

          if v_matrix_id is null then
            v_cond_met := false;
          else
            v_cond_met := public.costing_compliance_answered_met(v_matrix_id);
          end if;

        when v_cond.kind = 'tickbox' then
          v_cond_met := exists (
            select 1
              from public.sor_condition_status scs
             where scs.opportunity_id = OLD.id
               and (scs.condition_id = v_cond.id or scs.condition_id::text = v_cond.id_text)
               and (v_current_visit_id is null or scs.stage_visit_id = v_current_visit_id)
          );

        when v_cond.kind = 'assignment' then
          v_cond_met := exists (
            select 1
              from public.sales_opportunity_members som
              join public.employees e on e.id = som.employee_id
             where som.opportunity_id = OLD.id
               and (
                 case
                   when nullif(btrim(v_cond.config->>'department'), '') is not null then
                     e.department = v_cond.config->>'department'
                   when v_cond.config ? 'who' and jsonb_array_length(coalesce(v_cond.config->'who', '[]'::jsonb)) > 0 then
                     exists (
                       select 1
                         from jsonb_array_elements(v_cond.config->'who') sel
                        where (
                          (sel->>'type' = 'employee' and (sel->>'id')::uuid = som.employee_id)
                          or (sel->>'type' = 'group' and exists (
                            select 1 from public.employee_group_members egm
                             where egm.group_id = (sel->>'id')::uuid and egm.employee_id = som.employee_id
                          ))
                          or (sel->>'type' = 'team' and (e.sub_department = sel->>'team' or e.sub_department = sel->>'id'))
                        )
                     )
                   else false
                 end
               )
          );

        when v_cond.kind = 'inclusions' then
          v_cond_met := exists (
            select 1 from public.sor_inclusions where opportunity_id = OLD.id
          );

        when v_cond.kind = 'purchasing' then
          v_cond_met := exists (
            select 1 from public.sor_procurement_requests where opportunity_id = OLD.id
          );

        when v_cond.kind = 'goods_checked' then
          v_cond_met := (
            exists (
              select 1
                from public.transmittals t
                join public.transmittal_lines l on l.transmittal_id = t.id
               where l.opportunity_id = OLD.id
                 and t.state not in ('draft', 'cancelled')
            )
            and not exists (
              select 1
                from public.transmittals t
                join public.transmittal_lines l on l.transmittal_id = t.id
               where l.opportunity_id = OLD.id
                 and t.state in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection', 'awaiting_check')
            )
          );

        when v_cond.kind = 'orders_filed' then
          v_cond_met := (
            exists (
              select 1
                from public.ipas i
                join public.ipas_sors s on s.ipas_id = i.id
               where s.opportunity_id = OLD.id
                 and i.state <> 'cancelled'
            )
            and not exists (
              select 1
                from public.ipas i
                join public.ipas_sors s on s.ipas_id = i.id
               where s.opportunity_id = OLD.id
                 and i.state = 'open'
            )
          );

        when v_cond.kind in ('deadline', 'field', 'project_evaluation') then
          v_cond_met := true;
        else
          v_cond_met := false;
      end case;

      if not v_cond_met then
        v_missing_conditions := array_append(v_missing_conditions, v_cond.label);
      end if;
    end loop;
  end if;

  if cardinality(v_missing_conditions) > 0 then
    raise exception 'Can''t move on yet — missing: %', array_to_string(v_missing_conditions, ', ')
      using errcode = '22023';
  end if;

  return NEW;
end;
$function$

;
