-- #1310 (spec #1307, finding B1): the Canvass stamps the real person and time.
--
-- A purchaser could save a winner or a "No other supplier" note under another person's id and any
-- date, because the browser's values were kept. Now, for any signed-in caller, the row's person is
-- get_employee_id() and its time is now(), whatever was sent. A winner is restamped only when its
-- supplier changes; a reason-only edit keeps the original person and time. A note is restamped on
-- every update, since its text is the content. The service role (no auth.uid()) is
-- trusted and keeps what it sends, so seeds and server jobs still work.
--
-- A supplier's created_by is set once, at insert, and can't be changed afterwards.
--
-- Separate triggers named *_stamp fire after the *_guard triggers (Postgres runs them by name).

create or replace function public.request_canvass_winners_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' or new.supplier_id is distinct from old.supplier_id then
      new.chosen_by := public.get_employee_id();
      new.chosen_at := now();
    else
      -- Same supplier (say, only the reason changed): keep who chose it and when.
      new.chosen_by := old.chosen_by;
      new.chosen_at := old.chosen_at;
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists trg_request_canvass_winners_stamp on public.request_canvass_winners;
create trigger trg_request_canvass_winners_stamp before insert or update on public.request_canvass_winners
  for each row execute function public.request_canvass_winners_stamp();

create or replace function public.request_canvass_no_other_supplier_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.actor_id := public.get_employee_id();
    new.created_at := now();
  end if;
  return new;
end
$$;

drop trigger if exists trg_request_canvass_no_other_supplier_stamp on public.request_canvass_no_other_supplier;
create trigger trg_request_canvass_no_other_supplier_stamp before insert or update on public.request_canvass_no_other_supplier
  for each row execute function public.request_canvass_no_other_supplier_stamp();

create or replace function public.request_canvass_suppliers_keep_created_by()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_by := old.created_by;
  return new;
end
$$;

drop trigger if exists trg_request_canvass_suppliers_keep_created_by on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_keep_created_by before update of created_by on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_keep_created_by();

revoke execute on function public.request_canvass_winners_stamp() from public, anon, authenticated;
revoke execute on function public.request_canvass_no_other_supplier_stamp() from public, anon, authenticated;
revoke execute on function public.request_canvass_suppliers_keep_created_by() from public, anon, authenticated;
