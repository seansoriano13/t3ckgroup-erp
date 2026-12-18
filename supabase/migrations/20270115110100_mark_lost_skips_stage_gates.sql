-- SA2: Mark as Lost moves the deal through the Stage-move guard, and the
-- guard checked the gates of the Stage being left. A Lost Stage has no edge
-- from the current Stage and usually sorts last, so the move counted as
-- forward, and a deal with an unfilled required field could not be marked
-- Lost (or reopened onto that Stage afterwards).
--
-- mark_opportunity_lost and reopen_opportunity now set app.sor_lost_move
-- for their own update, and the guard skips the gates for it after its
-- access checks. A plain update onto a Lost Stage still checks the gates.
--
-- SA3: the same update also writes the reason and where the deal came from,
-- and sor_guard_non_editor_update refused that for anyone who can move the
-- Stage but not edit the deal (the closing salesperson). Under the same flag
-- it now lets those Lost columns change too, and nothing else.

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
          if not exists (select 1 from public.purchase_requests where opportunity_id = OLD.id) then
            v_cond_met := true;
          else
            v_cond_met := not exists (
              select 1
                from public.purchase_request_items pri
                join public.purchase_requests pr on pr.id = pri.request_id
               where pr.opportunity_id = OLD.id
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
          if not exists (select 1 from public.purchase_requests where opportunity_id = OLD.id) then
            v_cond_met := true;
          else
            v_cond_met := not exists (
              select 1
                from public.purchase_request_items pri
                join public.purchase_requests pr on pr.id = pri.request_id
               where pr.opportunity_id = OLD.id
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
$function$;

CREATE OR REPLACE FUNCTION public.mark_opportunity_lost(p_opportunity_id uuid, p_reason_code text, p_note text DEFAULT NULL::text, p_lost_stage_id uuid DEFAULT NULL::uuid)
 RETURNS sales_opportunities
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_opp public.sales_opportunities;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_code text := nullif(btrim(coalesce(p_reason_code, '')), '');
  v_label text;
  v_data jsonb;
  v_won uuid;
  v_from jsonb;
  v_lost_ids uuid[];
  v_to_id uuid;
  v_to_text text;
  v_from_text text;
  v_from_status public.crm_pipeline_stages;
  v_lost_code text;
  v_content text;
  v_meta jsonb;
  v_request uuid;
begin
  if v_code is null then
    raise exception 'Mark as Lost: pick a reason.' using errcode = 'P0001';
  end if;
  v_label := case v_code
    when 'NO_RESPONSE' then 'No response from client'
    when 'PRICE_TOO_HIGH' then 'Price too high'
    when 'LOST_TO_COMPETITOR' then 'Lost to competitor'
    when 'CLIENT_CANCELLED' then 'Client cancelled the project'
    when 'NO_BUDGET' then 'No budget / not approved'
    when 'REQUIREMENTS_NOT_MET' then 'Did not meet the requirements'
    when 'OTHER' then 'Other'
    else null
  end;
  if v_label is null then
    raise exception 'Mark as Lost: that is not a reason on the list.' using errcode = 'P0001';
  end if;
  if v_code = 'OTHER' and v_note is null then
    raise exception 'Mark as Lost: say what happened when the reason is Other.' using errcode = 'P0001';
  end if;

  select * into v_opp from public.sales_opportunities
    where id = p_opportunity_id and coalesce(is_deleted, false) = false
    for update;
  if v_opp.id is null then
    raise exception 'Mark as Lost: that SOR could not be found.' using errcode = 'P0002';
  end if;

  -- Same check as moving the Stage (sor_guard_stage_move).
  if v_actor is null or public.sor_access_level(v_opp.id) <> 'full' then
    raise exception 'You do not have access to move this stage.' using errcode = '42501';
  end if;
  if v_opp.flow_stage_id is not null
     and public.sor_is_stage_shut_out(v_opp, v_actor, v_opp.flow_stage_id) then
    raise exception 'This stage is restricted — you cannot move this SOR.' using errcode = '42501';
  end if;

  if v_opp.flow_stage_id is null then
    -- Old pipeline: status codes. Closed = the Won or Lost status.
    select * into v_from_status from public.crm_pipeline_stages where code = v_opp.status;
    if v_from_status.code is not null and (v_from_status.is_won or v_from_status.is_lost) then
      raise exception 'Mark as Lost: this deal is already closed.' using errcode = 'P0001';
    end if;
    select code into v_lost_code from public.crm_pipeline_stages
      where is_lost order by sort_order, code limit 1;
    if v_lost_code is null then
      raise exception 'This pipeline has no Lost status.' using errcode = 'P0001';
    end if;

    -- The Sales Reference trigger lets a move to the Lost status through.
    update public.sales_opportunities
      set status = v_lost_code,
          lost_reason_code = v_code,
          lost_reason = v_note,
          lost_from_status = v_opp.status
      where id = v_opp.id
      returning * into v_opp;

    v_from_text := v_from_status.code;
    v_to_text := v_lost_code;
  else
    if v_opp.flow_snapshot_id is null then
      raise exception 'This deal has no Flow Snapshot on record, so it cannot be moved. A Super Admin needs to assign one first.'
        using errcode = 'P0001';
    end if;

    select snapshot_data into v_data from public.flow_snapshots where id = v_opp.flow_snapshot_id;
    v_won := nullif(v_data->>'wonStageId', '')::uuid;

    select st into v_from
      from jsonb_array_elements(coalesce(v_data->'stages', '[]'::jsonb)) st
      where (st->>'id')::uuid = v_opp.flow_stage_id;
    if v_from is null then
      raise exception 'That is not a Stage in this deal''s flow.' using errcode = 'P0001';
    end if;
    if coalesce((v_from->>'is_terminal')::boolean, false) then
      raise exception 'Mark as Lost: this deal is already closed.' using errcode = 'P0001';
    end if;

    select coalesce(array_agg((st->>'id')::uuid), '{}') into v_lost_ids
      from jsonb_array_elements(coalesce(v_data->'stages', '[]'::jsonb)) st
      where coalesce((st->>'is_terminal')::boolean, false)
        and st->>'terminal_outcome' = 'lost'
        and (v_won is null or (st->>'id')::uuid <> v_won);

    if cardinality(v_lost_ids) = 0 then
      raise exception 'This flow has no Lost Stage. Add one in Flow Canvas.' using errcode = 'P0001';
    end if;
    if p_lost_stage_id is not null then
      if not (p_lost_stage_id = any (v_lost_ids)) then
        raise exception 'Mark as Lost: that is not a Lost Stage of this deal''s flow.' using errcode = 'P0001';
      end if;
      v_to_id := p_lost_stage_id;
    elsif cardinality(v_lost_ids) > 1 then
      raise exception 'Mark as Lost: this flow has more than one Lost Stage. Pick which one.' using errcode = 'P0001';
    else
      v_to_id := v_lost_ids[1];
    end if;

    -- The move itself: the visit trigger closes the open Stage Visit and opens
    -- one on the Lost Stage; the move guard re-checks the permission above.
    -- Losing or reopening a deal is not a move forward through the flow, so
    -- the move guard skips the gates of the Stage being left (SA2).
    perform set_config('app.sor_lost_move', 'on', true);
    update public.sales_opportunities
      set flow_stage_id = v_to_id,
          lost_reason_code = v_code,
          lost_reason = v_note,
          lost_from_flow_stage_id = v_opp.flow_stage_id
      where id = v_opp.id
      returning * into v_opp;
    perform set_config('app.sor_lost_move', 'off', true);

    v_from_text := v_from->>'id';
    v_to_text := v_to_id::text;
  end if;

  v_content := 'Deal marked Lost: ' || v_label || coalesce(' — ' || v_note, '');
  v_meta := jsonb_build_object(
    'event', 'MARKED_LOST',
    'from', v_from_text,
    'to', v_to_text,
    'reasonCode', v_code,
    'reason', v_label,
    'note', v_note,
    'employeeId', v_actor
  );

  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
  values (v_opp.id, v_actor, 'SYSTEM', v_content, v_meta);

  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'OPPORTUNITY', v_opp.id::text, v_content, 'SYSTEM', v_meta);

  -- Tell the Purchase Request chat, when there is one. Nothing is cancelled.
  select id into v_request from public.purchase_requests where opportunity_id = v_opp.id;
  if v_request is not null then
    insert into public.purchase_request_messages (request_id, author_id, content, metadata)
    values (
      v_request, v_actor,
      v_content,
      jsonb_build_object('event', 'deal_marked_lost', 'reason_code', v_code)
    );
  end if;

  return v_opp;
end;
$function$;

CREATE OR REPLACE FUNCTION public.reopen_opportunity(p_opportunity_id uuid)
 RETURNS sales_opportunities
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_opp public.sales_opportunities;
  v_data jsonb;
  v_cur jsonb;
  v_status public.crm_pipeline_stages;
  v_from_text text;
  v_to_text text;
  v_prev_code text;
  v_content text := 'Deal reopened';
  v_meta jsonb;
  v_request uuid;
begin
  select * into v_opp from public.sales_opportunities
    where id = p_opportunity_id and coalesce(is_deleted, false) = false
    for update;
  if v_opp.id is null then
    raise exception 'Reopen: that SOR could not be found.' using errcode = 'P0002';
  end if;

  -- Same check as moving the Stage (sor_guard_stage_move).
  if v_actor is null or public.sor_access_level(v_opp.id) <> 'full' then
    raise exception 'You do not have access to move this stage.' using errcode = '42501';
  end if;

  v_prev_code := v_opp.lost_reason_code;

  if v_opp.flow_stage_id is not null then
    if v_opp.flow_snapshot_id is null then
      raise exception 'This deal has no Flow Snapshot on record, so it cannot be moved. A Super Admin needs to assign one first.'
        using errcode = 'P0001';
    end if;
    select snapshot_data into v_data from public.flow_snapshots where id = v_opp.flow_snapshot_id;
    select st into v_cur
      from jsonb_array_elements(coalesce(v_data->'stages', '[]'::jsonb)) st
      where (st->>'id')::uuid = v_opp.flow_stage_id;
    if v_cur is null
       or not coalesce((v_cur->>'is_terminal')::boolean, false)
       or v_cur->>'terminal_outcome' is distinct from 'lost' then
      raise exception 'Reopen: this deal is not Lost.' using errcode = 'P0001';
    end if;
    if v_opp.lost_from_flow_stage_id is null then
      raise exception 'Reopen: there is no record of the Stage this deal was lost from.' using errcode = 'P0001';
    end if;
    if public.sor_is_stage_shut_out(v_opp, v_actor, v_opp.lost_from_flow_stage_id) then
      raise exception 'This stage is restricted — you cannot move this SOR.' using errcode = '42501';
    end if;

    v_from_text := v_opp.flow_stage_id::text;
    v_to_text := v_opp.lost_from_flow_stage_id::text;

    -- Losing or reopening a deal is not a move forward through the flow, so
    -- the move guard skips the gates of the Stage being left (SA2).
    perform set_config('app.sor_lost_move', 'on', true);
    update public.sales_opportunities
      set flow_stage_id = lost_from_flow_stage_id,
          lost_reason_code = null,
          lost_reason = null,
          lost_from_flow_stage_id = null,
          lost_from_status = null
      where id = v_opp.id
      returning * into v_opp;
    perform set_config('app.sor_lost_move', 'off', true);
  else
    select * into v_status from public.crm_pipeline_stages where code = v_opp.status;
    if v_status.code is null or not v_status.is_lost then
      raise exception 'Reopen: this deal is not Lost.' using errcode = 'P0001';
    end if;
    if v_opp.lost_from_status is null then
      raise exception 'Reopen: there is no record of the status this deal was lost from.' using errcode = 'P0001';
    end if;

    v_from_text := v_opp.status;
    v_to_text := v_opp.lost_from_status;

    update public.sales_opportunities
      set status = lost_from_status,
          lost_reason_code = null,
          lost_reason = null,
          lost_from_status = null,
          lost_from_flow_stage_id = null
      where id = v_opp.id
      returning * into v_opp;
  end if;

  v_meta := jsonb_build_object(
    'event', 'REOPENED',
    'from', v_from_text,
    'to', v_to_text,
    'previousReasonCode', v_prev_code,
    'employeeId', v_actor
  );

  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
  values (v_opp.id, v_actor, 'SYSTEM', v_content, v_meta);

  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'OPPORTUNITY', v_opp.id::text, v_content, 'SYSTEM', v_meta);

  select id into v_request from public.purchase_requests where opportunity_id = v_opp.id;
  if v_request is not null then
    insert into public.purchase_request_messages (request_id, author_id, content, metadata)
    values (v_request, v_actor, v_content, jsonb_build_object('event', 'deal_reopened'));
  end if;

  return v_opp;
end;
$function$;

create or replace function public.sor_guard_non_editor_update()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_skip text[] := array['flow_stage_id', 'contract_date', 'date_of_award', 'updated_at', 'sor_code'];
begin
  if auth.role() = 'service_role' or auth.uid() is null then
    return NEW;
  end if;

  if public.sor_can_edit_opportunity(OLD.id) then
    return NEW;
  end if;

  -- Mark as Lost and Reopen write the reason and the Stage it came from (SA3).
  if coalesce(current_setting('app.sor_lost_move', true), '') = 'on' then
    v_skip := v_skip || array['lost_reason_code', 'lost_reason', 'lost_from_flow_stage_id', 'lost_from_status'];
  end if;

  if (to_jsonb(NEW) - v_skip) is distinct from (to_jsonb(OLD) - v_skip) then
    raise exception 'You can move this SOR, but not edit it.' using errcode = '42501';
  end if;

  return NEW;
end;
$function$;
