-- ==============================================================================
-- #1849 (spec #1830, docs/adr/0064): View only on Purchasing and Finance.
--
-- Reads ask at View level; every write stays with what meant Full access. The
-- old switches and has_*_access() are still Full only. Supplier bank details,
-- prices and the money side of an S0 Evaluation are not opened.
--
-- SAFE TO RUN more than once.
-- ==============================================================================

-- Holds the right at any level, View only included. For reading only.
create or replace function public.can_view_purchasing()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id()
                      and h.right_key = 'purchasing'));
end;
$function$;
create or replace function public.can_view_finance()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (select 1 from public._access_held h
                    where h.employee_id = public.get_employee_id()
                      and h.right_key = 'finance'));
end;
$function$;
revoke all on function public.can_view_purchasing() from public, anon;
revoke all on function public.can_view_finance() from public, anon;
grant execute on function public.can_view_purchasing() to authenticated, service_role;
grant execute on function public.can_view_finance() to authenticated, service_role;

-- IPAS: who may act (the old rule of ipas_can_read), and who may read. -------

-- Full access or a sign-off list: may write in an IPAS chat and record the Odoo copy.
create or replace function public.ipas_can_post()
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;
revoke all on function public.ipas_can_post() from public, anon;
grant execute on function public.ipas_can_post() to authenticated, service_role;

-- Also follows into transmittal_can_read, packing_list_can_read and the files
-- and signatures on those records.
create or replace function public.ipas_can_read()
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and (h.right_key in ('purchasing', 'finance')
                          or (h.level = 'full' and h.right_key in ('logistics', 'super_admin'))))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

create or replace function public.transmittal_can_post(p_transmittal_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $function$
  select public.ipas_can_post()
    or public.transmittal_on_list('transmittal_warehouse')
    or public.transmittal_on_list('transmittal_technical')
    or public.transmittal_on_list('transmittal_logistics')
    or public.transmittal_on_list('transmittal_check_by')
    or exists (
      select 1 from public.transmittals t
       where t.id = p_transmittal_id
         and t.prepared_by = public.get_employee_id()
    );
$function$;
revoke all on function public.transmittal_can_post(uuid) from public, anon;
grant execute on function public.transmittal_can_post(uuid) to authenticated, service_role;

drop policy if exists ipas_messages_insert on public.ipas_messages;
create policy ipas_messages_insert on public.ipas_messages
  for insert to authenticated
  with check (
    author_id = public.get_employee_id()
    and not (metadata ? 'event')
    and public.ipas_can_post()
  );

drop policy if exists transmittal_messages_insert on public.transmittal_messages;
create policy transmittal_messages_insert on public.transmittal_messages
  for insert to authenticated
  with check (
    author_id = public.get_employee_id()
    and not (metadata ? 'event')
    and public.transmittal_can_post(transmittal_id)
  );

-- The server records the Odoo copy as the person looking at the IPAS.
CREATE OR REPLACE FUNCTION public.ipas_record_odoo_copy(p_ipas_id uuid, p_odoo_copy jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.ipas;
  v_before public.ipas;
  v_note jsonb;
  v_lines_changed boolean;
  v_digest_changed boolean;
  v_state_from text;
  v_state_to text;
  v_filled text[] := '{}';
  v_sections integer[] := '{}';
  v_preparers uuid[] := '{}';
begin
  if v_actor is null then
    raise exception 'ipas_record_odoo_copy: not signed in' using errcode = '42501';
  end if;
  if not public.ipas_can_post() then
    raise exception 'ipas_record_odoo_copy: you can''t read IPAS' using errcode = '42501';
  end if;

  if p_odoo_copy is null
     or jsonb_typeof(p_odoo_copy) <> 'object'
     or jsonb_typeof(p_odoo_copy->'po') is distinct from 'object'
     or jsonb_typeof(p_odoo_copy->'lines') is distinct from 'array' then
    raise exception 'ipas_record_odoo_copy: the Odoo copy is missing' using errcode = '22023';
  end if;

  select * into v_row from public.ipas where id = p_ipas_id for update;
  if v_row.id is null then
    raise exception 'ipas_record_odoo_copy: IPAS % not found', p_ipas_id using errcode = '22023';
  end if;
  if upper(btrim(p_odoo_copy->'po'->>'name')) is distinct from v_row.po_number then
    raise exception 'ipas_record_odoo_copy: the Odoo copy is for %, not %',
      coalesce(p_odoo_copy->'po'->>'name', 'no PO'), v_row.po_number
      using errcode = '22023';
  end if;
  if v_row.state = 'cancelled' then
    raise exception 'ipas_record_odoo_copy: % is cancelled and keeps the copy it had', v_row.number
      using errcode = '22023';
  end if;

  v_before := v_row;
  v_digest_changed := public._ipas_copy_digest(v_row.odoo_copy) is distinct from public._ipas_copy_digest(p_odoo_copy);

  -- A filed IPAS keeps its frozen copy. All that moves is the flag, in step with
  -- whether the PO still matches what was filed.
  if v_row.state = 'filed' then
    if v_digest_changed is distinct from v_row.odoo_changed_since_filing then
      update public.ipas set odoo_changed_since_filing = v_digest_changed where id = v_row.id returning * into v_row;
      if v_digest_changed then
        perform public._ipas_write_event(v_row.id, v_actor, 'odoo_changed_since_filing', jsonb_build_object(
          'note', public._ipas_change_note(v_before.odoo_copy, p_odoo_copy, v_before.odoo_fetched_at)
        ));
      end if;
    end if;
    return jsonb_build_object(
      'ipas', to_jsonb(v_row),
      'changed', false,
      'filed', true,
      'approvals_cleared', '[]'::jsonb,
      'preparer_ids', '[]'::jsonb
    );
  end if;

  v_note := public._ipas_change_note(v_row.odoo_copy, p_odoo_copy, v_row.odoo_fetched_at);
  v_lines_changed := v_note is not null;
  v_state_from := public._ipas_po_state_class(v_row.odoo_copy);
  v_state_to := public._ipas_po_state_class(p_odoo_copy);

  -- The trigger fills a blank contact and P.I # from the new copy.
  update public.ipas
     set odoo_copy = p_odoo_copy,
         odoo_fetched_at = now(),
         odoo_po_id = case when (p_odoo_copy->'po'->>'id') ~ '^[0-9]+$' then (p_odoo_copy->'po'->>'id')::integer else odoo_po_id end,
         odoo_change_note = case
           when v_note is null then odoo_change_note
           else v_note || jsonb_build_object('at', now())
         end
   where id = v_row.id
  returning * into v_row;

  if v_row.supplier_contact is distinct from v_before.supplier_contact then
    v_filled := array_append(v_filled, 'supplier_contact');
  end if;
  if v_row.pi_number is distinct from v_before.pi_number then
    v_filled := array_append(v_filled, 'pi_number');
  end if;
  if cardinality(v_filled) > 0 then
    perform public._ipas_write_event(v_row.id, v_actor, 'filled_from_odoo', jsonb_build_object(
      'fields', to_jsonb(v_filled),
      'supplier_contact', case when 'supplier_contact' = any (v_filled) then v_row.supplier_contact end,
      'pi_number', case when 'pi_number' = any (v_filled) then v_row.pi_number end
    ));
  end if;

  if v_lines_changed or v_state_from is distinct from v_state_to then
    perform public._ipas_write_event(v_row.id, v_actor, 'odoo_copy_changed', jsonb_build_object(
      'note', v_note,
      'po_state_from', v_before.odoo_copy->'po'->>'state',
      'po_state_to', p_odoo_copy->'po'->>'state'
    ));
  end if;

  -- Lines or the total changed: the live section 1 and 3 approvals no longer
  -- approve what is being bought. Prepared stays, so the section goes back to
  -- awaiting approval.
  if v_lines_changed then
    select c.sections, c.preparer_ids
      into v_sections, v_preparers
      from public._ipas_clear_approvals(v_row.id, v_actor, 'PO changed in Odoo') c;
  end if;

  return jsonb_build_object(
    'ipas', to_jsonb(v_row),
    'changed', v_lines_changed,
    'filed', false,
    'approvals_cleared', to_jsonb(v_sections),
    'preparer_ids', to_jsonb(v_preparers)
  );
end;
$function$;

-- Purchase Requests (and so Canvasses). View only on Purchasing reads every
-- request that is not deleted. Full Purchasing keeps the rule it had. Money
-- stays behind canvass_request_can_read_money.
create or replace function public.can_read_purchase_request(p_request_id uuid)
returns boolean language plpgsql stable security definer set search_path = public
as $function$
begin
  return (
    select not exists (
        select 1 from purchase_requests r
        where r.id = p_request_id and r.deleted_at is not null
      )
      and (
        coalesce(is_super_admin(), false)
        or is_purchase_request_member(p_request_id)
        or public._is_request_approver(get_employee_id())
        or (
          has_purchasing_access()
          and exists (
            select 1 from purchase_requests r
            where r.id = p_request_id and r.buyer_id is null
          )
        )
        or (
          not coalesce(has_purchasing_access(), false)
          and exists (select 1 from public._access_held h
                       where h.employee_id = public.get_employee_id()
                         and h.right_key = 'purchasing')
        )
      )
  );
end;
$function$;

-- The Purchasing Dashboard and the dates it shows. ---------------------------
CREATE OR REPLACE FUNCTION public.purchasing_dashboard_rows()
 RETURNS TABLE(opportunity_id uuid, sales_reference text, project_title text, grp text, target_kind text, target_id uuid, target_label text, item_count integer, no_canvass_count integer, buyer_id uuid, canvasser_id uuid, since timestamp with time zone, request_id uuid, delivery_note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with gate as (
    select (
      coalesce(public.can_view_purchasing(), false)
      or coalesce(public.can_view_finance(), false)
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
  -- A Direct request has no SOR: its own title names it, so each one can be told apart and searched.
  select r.opportunity_id, s.sales_reference,
         coalesce(s.project_title, case when r.opportunity_id is null then coalesce(nullif(btrim(pr.title), ''), 'Direct request') end),
         r.grp, r.target_kind, r.target_id, r.target_label,
         r.item_count, r.no_canvass_count, r.buyer_id, r.canvasser_id, r.since, r.request_id, r.delivery_note
    from r left join sors s on s.id = r.opportunity_id
    left join public.purchase_requests pr on r.opportunity_id is null and pr.id = r.request_id
   -- A matrix row with no count is kept on purpose: it is the pending Bid Decision, shown as its own move.
   where r.item_count > 0 or r.target_kind = 'costing_matrix'
$function$;
CREATE OR REPLACE FUNCTION public.sor_delivery_deadlines(p_opportunity_ids uuid[])
 RETURNS TABLE(opportunity_id uuid, due_at timestamp with time zone, days integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with asked as (
    select o.id, o.flow_snapshot_id
      from public.sales_opportunities o
     where public.get_employee_id() is not null
       and o.id = any (coalesce(p_opportunity_ids, '{}'::uuid[]))
       and not o.is_deleted
       and (
         coalesce(public.can_view_purchasing(), false)
         or coalesce(public.can_view_finance(), false)
         or coalesce(public.is_super_admin(), false)
         or coalesce(public.sor_access_level(o.id), 'none') <> 'none'
       )
  ),
  conds as (
    select a.id as opportunity_id,
           c.cond->>'stage_id' as stage_id,
           (c.cond->'config'->>'days')::integer as days
      from asked a
      join public.flow_snapshots fs on fs.id = a.flow_snapshot_id
      cross join lateral (
        select e.cond
          from jsonb_array_elements(
                 case jsonb_typeof(fs.snapshot_data->'conditions')
                   when 'array' then fs.snapshot_data->'conditions'
                   when 'object' then (
                     select coalesce(jsonb_agg(x.val), '[]'::jsonb)
                       from jsonb_each(fs.snapshot_data->'conditions') je,
                            jsonb_array_elements(je.value) x(val)
                      where jsonb_typeof(je.value) = 'array'
                   )
                   else '[]'::jsonb
                 end
               ) e(cond)
         where e.cond->>'kind' = 'deadline'
           and (e.cond->>'archived_at') is null
           and (e.cond->'config'->>'days') ~ '^[0-9]+$'
      ) c
  ),
  dated as (
    select c.opportunity_id,
           c.days,
           (
             select v.entered_at
               from public.sor_stage_visits v
              where v.opportunity_id = c.opportunity_id
                and v.flow_stage_id::text = c.stage_id
                and v.undone_at is null
              order by v.entered_at desc
              limit 1
           ) as entered_at
      from conds c
     where c.days > 0
  )
  select distinct on (d.opportunity_id)
         d.opportunity_id,
         d.entered_at + (d.days || ' days')::interval as due_at,
         d.days
    from dated d
   where d.entered_at is not null
   order by d.opportunity_id, d.entered_at + (d.days || ' days')::interval;
$function$;
CREATE OR REPLACE FUNCTION public.sor_award_dates(p_opportunity_ids uuid[])
 RETURNS TABLE(id uuid, date_of_award date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select o.id, o.date_of_award
    from public.sales_opportunities o
   where o.id = any(p_opportunity_ids)
     and o.date_of_award is not null
     and (coalesce(public.can_view_purchasing(), false) or coalesce(public.is_super_admin(), false));
$function$;

-- OPEX Report: Finance at either level reads, Full access writes. ------------

do $$
declare
  t text;
  v_read constant text := '((select public.can_view_finance()) or (select coalesce(public.is_super_admin(), false)))';
  v_write constant text := '((select public.has_finance_access()) or (select coalesce(public.is_super_admin(), false)))';
begin
  foreach t in array array['opex_reports', 'opex_report_p0s', 'opex_typed_costs', 'opex_line_prices',
                           'opex_left_out_expenses', 'opex_report_snapshots'] loop
    execute format('drop policy if exists %I on public.%I', t || '_finance', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_read', t, v_read);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', t || '_insert', t, v_write);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', t || '_update', t, v_write, v_write);
    execute format('create policy %I on public.%I for delete to authenticated using (%s)', t || '_delete', t, v_write);
  end loop;
end $$;
