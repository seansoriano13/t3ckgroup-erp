-- 20270115120200_yours_moves_delivery_facts.sql
-- "Yes, this is mine" moves a P0 from another request's line onto the S0 line. It moved the
-- status and P0 figures but left the P0's Expected Arrival, last read time, received count,
-- IPAS number, the "IPAS to create" retry flag and the "ordered early" reason on the line it
-- closed. The S0 line then showed no ETA and no IPAS, and lost the IPAS retry button.
-- Now those follow the P0 too, and the closed line lets go of them. Idempotent.

create or replace function public.purchase_request_answer_yours(p_item_id uuid, p_same boolean)
 RETURNS purchase_request_items
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_s0 public.purchase_request_items;
  v_other public.purchase_request_items;
  v_po text;
begin
  if v_actor is null then
    raise exception 'purchase_request_answer_yours: not signed in' using errcode = '42501';
  end if;
  if p_same is null then
    raise exception 'purchase_request_answer_yours: answer yes or no' using errcode = '22023';
  end if;

  select * into v_s0 from public.purchase_request_items where id = p_item_id for update;
  if v_s0.id is null then
    raise exception 'purchase_request_answer_yours: item % not found', p_item_id using errcode = 'P0002';
  end if;
  if coalesce(public.purchase_request_actor_side(v_s0.request_id), '') not in ('purchasing', 'sales') then
    raise exception 'purchase_request_answer_yours: only Purchasing or the sales side answers this' using errcode = '42501';
  end if;
  if not v_s0.new_on_s0 then
    raise exception 'purchase_request_answer_yours: % has no open question', v_s0.name using errcode = '22023';
  end if;

  if not p_same then
    update public.purchase_request_items
       set new_on_s0 = false, yours_item_id = null
     where id = v_s0.id
    returning * into v_s0;
    return v_s0;
  end if;

  select * into v_other from public.purchase_request_items where id = v_s0.yours_item_id for update;
  if v_other.id is null or v_other.status = 'cancelled' or v_other.po_number is null then
    raise exception 'purchase_request_answer_yours: the request this was compared with has changed; answer No, or refresh' using errcode = '22023';
  end if;
  if v_s0.po_number is not null then
    raise exception 'purchase_request_answer_yours: % already has a P0', v_s0.name using errcode = '22023';
  end if;
  v_po := v_other.po_number;

  -- The Other request lets go of the P0 first (a P0 sits on one line).
  update public.purchase_request_items
     set status = 'cancelled',
         status_changed_by = v_actor,
         status_changed_at = now(),
         po_number = null,
         po_verification = 'UNVERIFIED',
         po_state = null,
         po_ordered = null,
         po_received = null,
         bought_as = null,
         bought_product_id = null,
         odoo_po_line_ids = '{}',
         po_eta = null,
         po_synced_at = null,
         odoo_received_qty = null,
         ipas_pending = false,
         ipas_number = null,
         ordered_early_reason = null,
         closed_note = format('Closed · %s and its delivery moved onto %s', v_po, v_s0.name)
   where id = v_other.id;

  update public.purchase_request_items
     set status = v_other.status,
         status_changed_by = v_actor,
         status_changed_at = now(),
         po_number = v_other.po_number,
         po_verification = v_other.po_verification,
         po_state = v_other.po_state,
         po_ordered = v_other.po_ordered,
         po_received = v_other.po_received,
         bought_as = v_other.bought_as,
         bought_product_id = v_other.bought_product_id,
         odoo_po_line_ids = v_other.odoo_po_line_ids,
         po_eta = v_other.po_eta,
         po_synced_at = v_other.po_synced_at,
         odoo_received_qty = v_other.odoo_received_qty,
         ipas_pending = v_other.ipas_pending,
         ipas_number = v_other.ipas_number,
         ordered_early_reason = coalesce(v_s0.ordered_early_reason, v_other.ordered_early_reason),
         new_on_s0 = false,
         yours_item_id = null
   where id = v_s0.id
  returning * into v_s0;

  -- History, Canvass, price and the links other items hold follow the P0 onto the S0 line.
  update public.purchase_request_messages
     set metadata = metadata || jsonb_build_object('item_id', v_s0.id)
   where request_id = v_s0.request_id and metadata->>'item_id' = v_other.id::text;

  -- (#967) The quotes follow when both lines are on one request's Canvass; a Canvass belongs to
  -- one request, so a quote never moves across requests.
  if v_other.request_id = v_s0.request_id
     and not exists (select 1 from public.request_canvass_quotes q where q.item_id = v_s0.id) then
    update public.request_canvass_quotes set item_id = v_s0.id where item_id = v_other.id;
  end if;

  update public.purchase_request_item_prices set item_id = v_s0.id
   where item_id = v_other.id
     and not exists (select 1 from public.purchase_request_item_prices p where p.item_id = v_s0.id);

  update public.purchase_request_items set substitute_for_item_id = v_s0.id
   where substitute_for_item_id = v_other.id and id <> v_s0.id;

  perform public._purchase_request_post_event(
    v_s0.request_id,
    v_actor,
    format('%s: same product as the request for %s. %s and its delivery moved onto the S0 line; the request is closed.', v_s0.name, v_other.name, v_po),
    jsonb_build_object(
      'event', 'item_yours_merged',
      'item_id', v_s0.id,
      'closed_item_id', v_other.id,
      'po_number', v_po
    )
  );

  return v_s0;
end;
$function$;
