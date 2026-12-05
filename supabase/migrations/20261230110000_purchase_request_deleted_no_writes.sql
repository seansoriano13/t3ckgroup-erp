-- #1308 (spec #1307, findings A1 + A5)
-- A1: a deleted Purchase Request takes no more item writes. One trigger on
--     purchase_request_items covers every write path (add, edit, remove,
--     replace, set status, bulk status) with the same plain message.
--     Background jobs with no signed-in employee (Odoo sync) are not stopped.
--     A hard delete of the request cascades after the parent row is gone, so
--     the lookup finds nothing and the cascade passes.
-- A5: a second Take answered 55000 (HTTP 500). It now answers 22023 (HTTP 400)
--     with the same message naming the Buyer.

create or replace function public._purchase_request_items_refuse_deleted()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_request_id uuid := case when tg_op = 'DELETE' then old.request_id else new.request_id end;
begin
  if public.get_employee_id() is not null and exists (
    select 1 from public.purchase_requests r
    where r.id = v_request_id and r.deleted_at is not null
  ) then
    raise exception 'That request was deleted.' using errcode = '22023';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public._purchase_request_items_refuse_deleted() from public, anon, authenticated;

drop trigger if exists purchase_request_items_refuse_deleted on public.purchase_request_items;
create trigger purchase_request_items_refuse_deleted
  before insert or update or delete on public.purchase_request_items
  for each row execute function public._purchase_request_items_refuse_deleted();

create or replace function public.purchase_request_take(p_request_id uuid)
returns public.purchase_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
  v_name text;
begin
  if v_actor is null then
    raise exception 'purchase_request_take: not signed in' using errcode = '42501';
  end if;
  if not public.has_purchasing_access() then
    raise exception 'purchase_request_take: only someone with Purchasing access may take a request' using errcode = '42501';
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if v_req.id is null then
    raise exception 'purchase_request_take: request % not found', p_request_id using errcode = 'P0002';
  end if;
  if v_req.buyer_id is not null then
    select name into v_name from public.employees where id = v_req.buyer_id;
    raise exception 'purchase_request_take: % is already the Buyer', coalesce(v_name, 'someone else') using errcode = '22023';
  end if;

  update public.purchase_requests set buyer_id = v_actor where id = p_request_id
  returning * into v_req;

  perform public._purchase_request_add_member(p_request_id, v_actor, v_actor);

  select name into v_name from public.employees where id = v_actor;
  perform public._purchase_request_post_event(
    p_request_id, v_actor,
    format('%s took the request as Buyer.', coalesce(v_name, 'Someone')),
    jsonb_build_object('event', 'buyer_set', 'buyer_id', v_actor, 'previous_buyer_id', null, 'taken', true)
  );

  return v_req;
end;
$$;
