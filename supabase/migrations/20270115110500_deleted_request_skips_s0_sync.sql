-- P1: a deleted Purchase Request no longer stops the deal team from saving
-- the SOR's Product List. The S0 line sync wrote into the deleted request and
-- #1308's guard refused it, so every Product List save on that SOR failed
-- with "That request was deleted." The sync now skips a deleted request, and
-- restoring the request brings its S0 lines up to date. Removing a line from
-- the Product List only unlinks the deleted request's item, which the guard
-- now lets through.

CREATE OR REPLACE FUNCTION public._purchase_request_sync_sor_line(p_line sales_opportunity_items)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req    public.purchase_requests;
  v_name   text := btrim(p_line.product_name);
  v_unit   text := nullif(btrim(p_line.unit), '');
begin
  if v_name is null or v_name = '' then
    return;
  end if;

  select * into v_req from public.purchase_requests where opportunity_id = p_line.opportunity_id;
  -- A deleted request takes no S0 line changes (#1308 refuses them); its
  -- lines catch up when it is restored.
  if v_req.id is null or v_req.deleted_at is not null then
    return;
  end if;

  insert into public.purchase_request_items
    (request_id, source, odoo_product_id, sor_item_id, name, unit, quantity, sor_line_snapshot,
     removed_from_s0, requested_by)
  values
    (v_req.id, 'sor_line', p_line.odoo_product_id, p_line.id, v_name, v_unit,
     case when coalesce(p_line.quantity, 0) > 0 then p_line.quantity else 1 end,
     jsonb_build_object('name', v_name, 'quantity', p_line.quantity, 'unit', v_unit),
     p_line.removed_from_s0, v_req.created_by)
  on conflict (sor_item_id) where sor_item_id is not null do update
  set odoo_product_id = excluded.odoo_product_id,
      name = excluded.name,
      unit = excluded.unit,
      -- A line with no quantity leaves the item's quantity as it was.
      quantity = case when coalesce(p_line.quantity, 0) > 0 then p_line.quantity else purchase_request_items.quantity end,
      sor_line_snapshot = excluded.sor_line_snapshot,
      removed_from_s0 = excluded.removed_from_s0
  where (purchase_request_items.odoo_product_id, purchase_request_items.name, purchase_request_items.unit,
         purchase_request_items.quantity, purchase_request_items.removed_from_s0)
        is distinct from
        (excluded.odoo_product_id, excluded.name, excluded.unit,
         case when coalesce(p_line.quantity, 0) > 0 then p_line.quantity else purchase_request_items.quantity end,
         excluded.removed_from_s0);
end;
$function$

;
CREATE OR REPLACE FUNCTION public.purchase_request_restore(p_request_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
begin
  if v_actor is null or not (
    coalesce(public.is_super_admin(), false) or coalesce(public.has_purchasing_access(), false)
  ) then
    raise exception 'purchase_request_restore: not allowed' using errcode = '42501';
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if not found or v_req.deleted_at is null then
    raise exception 'That request is not deleted.' using errcode = '22023';
  end if;

  update public.purchase_requests
     set deleted_at = null, deleted_by = null, delete_reason = null, updated_at = now()
   where id = p_request_id;

  -- Bring the S0 lines up to date with Product List edits made while it
  -- was deleted.
  perform public._purchase_request_sync_sor_items(p_request_id);

  perform public._purchase_request_post_event(
    p_request_id, v_actor, 'Restored this request.', jsonb_build_object('event', 'restored')
  );
  perform public._purchase_request_notify(
    p_request_id,
    array(select m.employee_id from public.purchase_request_members m where m.request_id = p_request_id),
    v_actor, 'PURCHASE_REQUEST_RESTORED',
    coalesce(v_req.pr_number, 'Purchase Request') || ' was restored', 'It is back in the queue.', true
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public._purchase_request_items_refuse_deleted()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_request_id uuid := case when tg_op = 'DELETE' then old.request_id else new.request_id end;
begin
  -- A Product List line removed from the SOR only unlinks the item (the
  -- foreign key's ON DELETE SET NULL); that is not an edit of the request.
  if tg_op = 'UPDATE' and old.sor_item_id is not null and new.sor_item_id is null
     and (to_jsonb(new) - 'sor_item_id') = (to_jsonb(old) - 'sor_item_id') then
    return new;
  end if;

  if public.get_employee_id() is not null and exists (
    select 1 from public.purchase_requests r
    where r.id = v_request_id and r.deleted_at is not null
  ) then
    raise exception 'That request was deleted.' using errcode = '22023';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$

;
