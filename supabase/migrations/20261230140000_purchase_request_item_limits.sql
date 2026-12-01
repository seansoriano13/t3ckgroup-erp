-- #1309 (spec #1307, findings A2 + A3): limits on a Purchase Request's items and delete reason.
-- A2: a quantity above 9,999,999,999.99 (what purchase_request_items.quantity, numeric(12,2),
--     holds) gave the raw "numeric field overflow". It is now refused first with
--     "The quantity is too big." Numbers are checked after rounding to 2 places, as the column does.
-- A3: an item's name (200), unit (30) and description (2,000), and the delete reason (500), had
--     no limit. They are now capped like the title (120), on the form and here.
-- Every item write that takes these fields (add one, add several, open with items via
-- add_new_item, edit) calls one helper. Rows already saved are left as they are.

create or replace function public._purchase_request_item_limits(
  p_at text, p_name text, p_quantity numeric, p_unit text, p_description text
) returns void
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_quantity is not null and round(p_quantity, 2) > 9999999999.99 then
    raise exception '%The quantity is too big. It can be at most 9,999,999,999.99.', coalesce(nullif(initcap(left(p_at, 1)) || substr(p_at, 2), ''), '') using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) > 200 then
    raise exception '%The product name must be 200 characters or fewer.', coalesce(nullif(initcap(left(p_at, 1)) || substr(p_at, 2), ''), '') using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_unit, ''))) > 30 then
    raise exception '%The unit must be 30 characters or fewer.', coalesce(nullif(initcap(left(p_at, 1)) || substr(p_at, 2), ''), '') using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_description, ''))) > 2000 then
    raise exception '%The details must be 2,000 characters or fewer.', coalesce(nullif(initcap(left(p_at, 1)) || substr(p_at, 2), ''), '') using errcode = '22023';
  end if;
end;
$$;

revoke all on function public._purchase_request_item_limits(text, text, numeric, text, text) from public, anon, authenticated;

create or replace function public.purchase_request_add_new_item(
  p_request_id uuid,
  p_name text,
  p_quantity numeric,
  p_unit text default null,
  p_description text default null,
  p_images jsonb default '[]'::jsonb,
  p_purpose text default 'client'
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.purchase_requests := public._purchase_request_for_adding(p_request_id, 'purchase_request_add_new_item');
  v_images jsonb := coalesce(p_images, '[]'::jsonb);
  v_item public.purchase_request_items;
begin
  if nullif(btrim(p_name), '') is null then
    raise exception 'purchase_request_add_new_item: a new product needs a name' using errcode = '22023';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'purchase_request_add_new_item: the quantity must be more than zero' using errcode = '22023';
  end if;
  perform public._purchase_request_item_limits('', p_name, p_quantity, p_unit, p_description);
  if p_purpose is null or p_purpose not in ('client', 'job') then
    raise exception 'purchase_request_add_new_item: say whether it is for the client or material for the job' using errcode = '22023';
  end if;
  if jsonb_typeof(v_images) <> 'array'
     or jsonb_array_length(v_images) > 5
     or exists (
       select 1 from jsonb_array_elements(v_images) img
       where jsonb_typeof(img) <> 'object' or nullif(img->>'url', '') is null
     ) then
    raise exception 'purchase_request_add_new_item: images must be up to 5 uploaded files' using errcode = '22023';
  end if;

  insert into public.purchase_request_items
    (request_id, source, name, unit, quantity, description, images, purpose, requested_by)
  values
    (v_req.id, 'new', btrim(p_name), nullif(btrim(p_unit), ''), p_quantity,
     nullif(btrim(p_description), ''), v_images, p_purpose, public.get_employee_id())
  returning * into v_item;


create or replace function public.purchase_request_add_items(p_request_id uuid, p_items jsonb)
returns uuid[]
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_req public.purchase_requests := public._purchase_request_for_adding(p_request_id, 'purchase_request_add_items');
  v_count int;
  v_row jsonb;
  v_n int := 0;
  v_at text;
  v_name text;
  v_quantity numeric;
  v_purpose text;
  v_images jsonb;
  v_odoo int;
  v_item public.purchase_request_items;
  v_ids uuid[] := '{}';
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'purchase_request_add_items: add at least one product' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_items);
  if v_count > 50 then
    raise exception 'purchase_request_add_items: add at most 50 products at a time' using errcode = '22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_items) loop
    v_n := v_n + 1;
    v_at := case when v_count > 1 then format('product %s: ', v_n) else '' end;

    if jsonb_typeof(v_row) <> 'object' then
      raise exception 'purchase_request_add_items: %each product must be an object', v_at using errcode = '22023';
    end if;

    v_name := nullif(btrim(v_row->>'name'), '');
    if v_name is null then
      raise exception 'purchase_request_add_items: %a product needs a name', v_at using errcode = '22023';
    end if;

    begin
      v_quantity := (v_row->>'quantity')::numeric;
    exception when others then
      v_quantity := null;
    end;
    if v_quantity is null or v_quantity <= 0 then
      raise exception 'purchase_request_add_items: %the quantity must be more than zero', v_at using errcode = '22023';
    end if;
    perform public._purchase_request_item_limits(v_at, v_name, v_quantity, v_row->>'unit', v_row->>'description');

    v_purpose := coalesce(nullif(v_row->>'purpose', ''), 'client');
    if v_purpose not in ('client', 'job') then
      raise exception 'purchase_request_add_items: %say whether it is for the client or material for the job', v_at using errcode = '22023';
    end if;

    v_images := coalesce(v_row->'images', '[]'::jsonb);
    if jsonb_typeof(v_images) <> 'array'
       or jsonb_array_length(v_images) > 5
       or exists (
         select 1 from jsonb_array_elements(v_images) img
         where jsonb_typeof(img) <> 'object' or nullif(img->>'url', '') is null
       ) then
      raise exception 'purchase_request_add_items: %images must be up to 5 uploaded files', v_at using errcode = '22023';
    end if;

    v_odoo := null;
    if nullif(v_row->>'odoo_product_id', '') is not null then
      begin
        v_odoo := (v_row->>'odoo_product_id')::int;
      exception when others then
        v_odoo := null;
      end;
      if v_odoo is null or v_odoo <= 0 then
        raise exception 'purchase_request_add_items: %the Odoo product is not valid', v_at using errcode = '22023';
      end if;
    end if;

    insert into public.purchase_request_items
      (request_id, source, odoo_product_id, name, unit, quantity, description, images, purpose, requested_by)
    values
      (v_req.id, 'new', v_odoo, v_name, nullif(btrim(v_row->>'unit'), ''), v_quantity,
       nullif(btrim(v_row->>'description'), ''), v_images, v_purpose, public.get_employee_id())
    returning * into v_item;

    perform public._purchase_request_item_added(v_item);
    v_ids := v_ids || v_item.id;
  end loop;

  return v_ids;
end;
$$;

create or replace function public.purchase_request_edit_item(p_item_id uuid, p_item jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.purchase_request_items := public._purchase_request_item_for_changing(p_item_id, 'purchase_request_edit_item');
  v_name text;
  v_quantity numeric;
  v_unit text;
  v_description text;
  v_purpose text;
  v_images jsonb;
  v_odoo int;
  v_parts text[] := '{}';
  v_actor uuid := public.get_employee_id();
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then
    raise exception 'purchase_request_edit_item: send the product as an object' using errcode = '22023';
  end if;

  v_name := nullif(btrim(p_item->>'name'), '');
  if v_name is null then
    raise exception 'purchase_request_edit_item: a product needs a name' using errcode = '22023';
  end if;

  begin
    v_quantity := (p_item->>'quantity')::numeric;
  exception when others then
    v_quantity := null;
  end;
  if v_quantity is null or v_quantity <= 0 then
    raise exception 'purchase_request_edit_item: the quantity must be more than zero' using errcode = '22023';
  end if;

  v_unit := nullif(btrim(p_item->>'unit'), '');
  v_description := nullif(btrim(p_item->>'description'), '');
  perform public._purchase_request_item_limits('', v_name, v_quantity, v_unit, v_description);

  v_purpose := coalesce(nullif(p_item->>'purpose', ''), 'client');
  if v_purpose not in ('client', 'job') then
    raise exception 'purchase_request_edit_item: say whether it is for the client or material for the job' using errcode = '22023';
  end if;

  v_images := coalesce(p_item->'images', '[]'::jsonb);
  if jsonb_typeof(v_images) <> 'array'
     or jsonb_array_length(v_images) > 5
     or exists (
       select 1 from jsonb_array_elements(v_images) img
       where jsonb_typeof(img) <> 'object' or nullif(img->>'url', '') is null
     ) then
    raise exception 'purchase_request_edit_item: images must be up to 5 uploaded files' using errcode = '22023';
  end if;

  v_odoo := null;
  if nullif(p_item->>'odoo_product_id', '') is not null then
    begin
      v_odoo := (p_item->>'odoo_product_id')::int;
    exception when others then
      v_odoo := null;
    end;
    if v_odoo is null or v_odoo <= 0 then
      raise exception 'purchase_request_edit_item: the Odoo product is not valid' using errcode = '22023';
    end if;
  end if;

  if v_name is distinct from v_old.name then
    v_parts := v_parts || format('name to %s', v_name);
  elsif v_odoo is distinct from v_old.odoo_product_id then
    v_parts := v_parts || case when v_odoo is null then 'no longer from Odoo' else 'now from Odoo' end;
  end if;
  if v_quantity is distinct from v_old.quantity or v_unit is distinct from nullif(btrim(v_old.unit), '') then
    v_parts := v_parts || format('quantity %s → %s',
      public._purchase_request_item_amount(v_old.quantity, v_old.unit),
      public._purchase_request_item_amount(v_quantity, v_unit));
  end if;
  if v_purpose is distinct from v_old.purpose then
    v_parts := v_parts || case when v_purpose = 'job' then 'now material for the job' else 'now for the client' end;
  end if;
  if v_description is distinct from nullif(btrim(v_old.description), '') then
    v_parts := v_parts || 'description'::text;
  end if;
  if v_images is distinct from v_old.images then
    v_parts := v_parts || 'photos'::text;
  end if;

  if cardinality(v_parts) = 0 then
    return false;
  end if;

  update public.purchase_request_items
     set name = v_name,
         quantity = v_quantity,
         unit = v_unit,
         description = v_description,
         images = v_images,
         purpose = v_purpose,
         odoo_product_id = v_odoo
   where id = v_old.id;

  perform public._purchase_request_post_event(
    v_old.request_id,
    v_actor,
    format('Changed %s: %s.', v_old.name, array_to_string(v_parts, ', ')),
    jsonb_build_object(
      'event', 'item_edited',
      'item_id', v_old.id,
      'before', jsonb_build_object(
        'name', v_old.name, 'quantity', v_old.quantity, 'unit', v_old.unit, 'description', v_old.description,
        'images', v_old.images, 'purpose', v_old.purpose, 'odoo_product_id', v_old.odoo_product_id),
      'after', jsonb_build_object(
        'name', v_name, 'quantity', v_quantity, 'unit', v_unit, 'description', v_description,
        'images', v_images, 'purpose', v_purpose, 'odoo_product_id', v_odoo)
    )
  );
  return true;
end;
$$;

create or replace function public.purchase_request_delete(p_request_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_label text;
begin
  if v_actor is null then
    raise exception 'purchase_request_delete: not signed in' using errcode = '42501';
  end if;
  if v_reason = '' then
    raise exception 'Say why you are deleting this request.' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'The reason must be 500 characters or fewer.' using errcode = '22023';
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if not found or v_req.deleted_at is not null then
    raise exception 'That request no longer exists.' using errcode = '22023';
  end if;

  if not (
    coalesce(public.is_super_admin(), false)
    or coalesce(public.has_purchasing_access(), false)
    or v_req.created_by = v_actor
  ) then
    raise exception 'purchase_request_delete: not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.purchase_request_items i
    where i.request_id = p_request_id
      and (i.status in ('purchased', 'received') or i.ipas_number is not null or i.ipas_pending)
  ) then
    raise exception 'A line is already purchased, received or on an IPAS. Cancel those lines one by one instead.'
      using errcode = '22023';
  end if;

  update public.purchase_requests
     set deleted_at = now(), deleted_by = v_actor, delete_reason = v_reason, updated_at = now()
   where id = p_request_id;

  v_label := coalesce(v_req.pr_number, 'Purchase Request');
  perform public._purchase_request_post_event(
    p_request_id, v_actor,
    'Deleted this request: ' || v_reason,
    jsonb_build_object('event', 'deleted', 'reason', v_reason)
  );
  perform public._purchase_request_notify(
    p_request_id,
    array(select m.employee_id from public.purchase_request_members m where m.request_id = p_request_id),
    v_actor, 'PURCHASE_REQUEST_DELETED',
    v_label || ' was deleted', v_reason, true
  );
end;
$$;
