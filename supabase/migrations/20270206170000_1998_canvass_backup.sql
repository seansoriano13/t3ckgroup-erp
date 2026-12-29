-- #1998 (spec #1994): the backup supplier of a request line, and why it lost.
--
--   One per line      request_canvass_backups is keyed by line (a line has one Canvass, its request's).
--   Never the winner  the line needs a winner, and the backup is another supplier that quoted it.
--   Who               the people who may pick a winner (canvass_can_write); read like the winner.
--   Goes by itself    the backup becomes the winner, its quote is removed, or the winner is cleared:
--                     the mark goes in the same transaction.
--   History           every mark, change and removal is a line on the request (ADR 0061).
--
-- Making the backup the winner is the ordinary winner write; there is no second path. Idempotent.

create table if not exists public.request_canvass_backups (
  item_id     uuid primary key references public.purchase_request_items (id) on delete cascade,
  supplier_id uuid not null,
  reason      text not null,
  marked_by   uuid references public.employees (id) on delete set null,
  marked_at   timestamptz not null default now(),

  constraint request_canvass_backups_quote_fkey
    foreign key (supplier_id, item_id)
    references public.request_canvass_quotes (supplier_id, item_id) on delete cascade on update cascade,
  constraint request_canvass_backups_reason_chk
    check (length(btrim(reason)) between 1 and 200 and reason !~ '[\r\n]')
);

comment on table public.request_canvass_backups is
  '#1998: a line''s backup supplier (the second choice) and one line on why it lost. At most one per line, never the winner.';

alter table public.request_canvass_backups enable row level security;

drop policy if exists request_canvass_backups_read on public.request_canvass_backups;
create policy request_canvass_backups_read on public.request_canvass_backups
  for select to authenticated using (public.canvass_item_can_read(item_id));
drop policy if exists request_canvass_backups_insert on public.request_canvass_backups;
create policy request_canvass_backups_insert on public.request_canvass_backups
  for insert to authenticated
  with check (public.canvass_can_write() and public.canvass_item_can_read(item_id));
drop policy if exists request_canvass_backups_update on public.request_canvass_backups;
create policy request_canvass_backups_update on public.request_canvass_backups
  for update to authenticated
  using (public.canvass_can_write() and public.canvass_item_can_read(item_id))
  with check (public.canvass_can_write() and public.canvass_item_can_read(item_id));
drop policy if exists request_canvass_backups_delete on public.request_canvass_backups;
create policy request_canvass_backups_delete on public.request_canvass_backups
  for delete to authenticated
  using (public.canvass_can_write() and public.canvass_item_can_read(item_id));

revoke all on public.request_canvass_backups from public, anon, authenticated;
grant select, insert, update, delete on public.request_canvass_backups to authenticated;

-- Guard and stamp -------------------------------------------------------------------------------

create or replace function public.request_canvass_backups_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_winner uuid;
begin
  -- A quote moving to another line ("Is this yours?") carries its mark with it, winner and all.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1
     and new.supplier_id = old.supplier_id and new.reason = old.reason then
    return new;
  end if;

  if auth.uid() is not null and not public.canvass_can_write() then
    raise exception 'You are not allowed to mark a backup supplier.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.item_id <> old.item_id then
    raise exception 'A backup stays on its line.' using errcode = '42501';
  end if;

  select i.status into v_status from public.purchase_request_items i where i.id = new.item_id;
  if v_status = 'cancelled' then
    raise exception 'A cancelled line can''t take a backup.' using errcode = '22023';
  end if;
  select w.supplier_id into v_winner from public.request_canvass_winners w where w.item_id = new.item_id;
  if v_winner is null then
    raise exception 'Pick the winner first, then the backup.' using errcode = '22023';
  end if;
  if v_winner = new.supplier_id then
    raise exception 'The winner can''t also be the backup.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.request_canvass_quotes q where q.supplier_id = new.supplier_id and q.item_id = new.item_id
  ) then
    raise exception 'That supplier did not quote this line.' using errcode = '23503';
  end if;

  new.reason := btrim(coalesce(new.reason, ''));
  if new.reason = '' then
    raise exception 'Say why this supplier lost.' using errcode = '22023';
  end if;
  if auth.uid() is not null then
    new.marked_by := public.get_employee_id();
    new.marked_at := now();
  end if;
  return new;
end
$$;

drop trigger if exists trg_request_canvass_backups_guard on public.request_canvass_backups;
create trigger trg_request_canvass_backups_guard before insert or update on public.request_canvass_backups
  for each row execute function public.request_canvass_backups_guard();

-- History ----------------------------------------------------------------------------------------

create or replace function public.request_canvass_backups_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row  public.request_canvass_backups;
  v_item public.purchase_request_items;
  v_from text;
  v_to   text;
  v_why  text := coalesce(current_setting('canvass.backup_drop', true), '');
  v_text text;
begin
  if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
  if tg_op = 'UPDATE' and new.supplier_id = old.supplier_id and new.reason = old.reason then
    return null;
  end if;

  -- The line or the whole request is going (a cascade): there is no history left to write on.
  select * into v_item from public.purchase_request_items where id = v_row.item_id;
  if v_item.id is null or not exists (select 1 from public.purchase_requests r where r.id = v_item.request_id) then
    return null;
  end if;

  if tg_op <> 'INSERT' then
    select coalesce(s.supplier_name, 'a supplier') into v_from
      from public.request_canvass_suppliers s where s.id = old.supplier_id;
    v_from := coalesce(v_from, 'a supplier');
  end if;
  if tg_op <> 'DELETE' then
    select s.supplier_name into v_to from public.request_canvass_suppliers s where s.id = new.supplier_id;
  end if;

  if tg_op = 'INSERT' then
    v_text := format('%s: %s marked as backup. Why it lost: %s', v_item.name, v_to, new.reason);
  elsif tg_op = 'UPDATE' and new.supplier_id <> old.supplier_id then
    v_text := format('%s: backup %s → %s. Why it lost: %s', v_item.name, v_from, v_to, new.reason);
  elsif tg_op = 'UPDATE' then
    v_text := format('%s: why the backup %s lost: "%s" → "%s".', v_item.name, v_from, old.reason, new.reason);
  else
    v_text := case v_why
      when 'winner' then format('%s: %s was the backup and is now the winner.', v_item.name, v_from)
      when 'cleared' then format('%s: backup %s removed, because the winner was cleared.', v_item.name, v_from)
      when 'quote' then format('%s: backup %s removed with its quote.', v_item.name, v_from)
      else format('%s: backup %s removed.', v_item.name, v_from)
    end;
  end if;

  perform public._purchase_request_post_event(
    v_item.request_id,
    public.get_employee_id(),
    v_text,
    jsonb_build_object('event', 'canvass_backup', 'item_id', v_item.id, 'from', v_from, 'to', v_to)
  );
  return null;
end
$$;

drop trigger if exists trg_request_canvass_backups_history on public.request_canvass_backups;
create trigger trg_request_canvass_backups_history after insert or update or delete on public.request_canvass_backups
  for each row execute function public.request_canvass_backups_history();

-- The mark goes by itself ------------------------------------------------------------------------

-- Removes a line's backup (only `p_supplier_id`'s, when given), telling the history trigger why.
create or replace function public._canvass_drop_backup(p_item_id uuid, p_supplier_id uuid, p_why text)
returns void
language plpgsql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the backup triggers).
begin
  perform set_config('canvass.backup_drop', p_why, true);
  delete from public.request_canvass_backups
   where item_id = p_item_id and (p_supplier_id is null or supplier_id = p_supplier_id);
  perform set_config('canvass.backup_drop', '', true);
end
$$;

create or replace function public.request_canvass_winners_drop_backup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public._canvass_drop_backup(old.item_id, null, 'cleared');
  else
    perform public._canvass_drop_backup(new.item_id, new.supplier_id, 'winner');
  end if;
  return null;
end
$$;

drop trigger if exists trg_request_canvass_winners_drop_backup on public.request_canvass_winners;
create trigger trg_request_canvass_winners_drop_backup after insert or update or delete on public.request_canvass_winners
  for each row execute function public.request_canvass_winners_drop_backup();

-- Before the quote or its supplier goes, so the history line can still name the supplier.
create or replace function public.request_canvass_quotes_drop_backup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._canvass_drop_backup(old.item_id, old.supplier_id, 'quote');
  return old;
end
$$;

-- Named to run after the lock guard on the same table.
drop trigger if exists trg_request_canvass_quotes_zz_drop_backup on public.request_canvass_quotes;
create trigger trg_request_canvass_quotes_zz_drop_backup before delete on public.request_canvass_quotes
  for each row execute function public.request_canvass_quotes_drop_backup();

create or replace function public.request_canvass_suppliers_drop_backup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item uuid;
begin
  for v_item in select item_id from public.request_canvass_backups where supplier_id = old.id order by item_id loop
    perform public._canvass_drop_backup(v_item, old.id, 'quote');
  end loop;
  return old;
end
$$;

drop trigger if exists trg_request_canvass_suppliers_zz_drop_backup on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_zz_drop_backup before delete on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_drop_backup();

revoke all on function public.request_canvass_backups_guard() from public, anon, authenticated;
revoke all on function public.request_canvass_backups_history() from public, anon, authenticated;
revoke all on function public._canvass_drop_backup(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.request_canvass_winners_drop_backup() from public, anon, authenticated;
revoke all on function public.request_canvass_quotes_drop_backup() from public, anon, authenticated;
revoke all on function public.request_canvass_suppliers_drop_backup() from public, anon, authenticated;
