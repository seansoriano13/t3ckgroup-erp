-- 20270115120300_remove_supplier_keeps_winners_covered.sql
-- A winner needs three suppliers, or a "No other supplier" note for the missing ones (#969).
-- The note can't be taken off while a winner depends on it, but a supplier could: removing the
-- third supplier left the other suppliers' winners standing on a Canvass with two suppliers and
-- no note, which the rule never allows. Now that removal is refused with a plain message, as the
-- note's removal is. Removing the Canvass or the request (a cascade) still goes through.
-- Idempotent.

create or replace function public.request_canvass_suppliers_keep_winners_covered()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_left integer;
begin
  -- The Canvass is going (a cascade): nothing left to protect.
  if not exists (select 1 from public.request_canvasses where id = old.canvass_id) then
    return old;
  end if;

  select count(*)::integer - 1 into v_left
    from public.request_canvass_suppliers
   where canvass_id = old.canvass_id;

  if v_left >= 3 or v_left = 0 then
    return old;
  end if;
  if exists (select 1 from public.request_canvass_no_other_supplier m where m.canvass_id = old.canvass_id) then
    return old;
  end if;

  if exists (
    select 1
      from public.request_canvass_winners w
      join public.request_canvass_quotes q on q.item_id = w.item_id and q.supplier_id = w.supplier_id
     where q.canvass_id = old.canvass_id
       and w.supplier_id <> old.id
  ) then
    raise exception 'A winner needs three suppliers. Take the winners off first, add another supplier, or add a No other supplier note.'
      using errcode = '22023';
  end if;
  return old;
end
$$;

revoke all on function public.request_canvass_suppliers_keep_winners_covered() from public, anon, authenticated;

drop trigger if exists trg_request_canvass_suppliers_keep_winners_covered on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_keep_winners_covered
  before delete on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_keep_winners_covered();
