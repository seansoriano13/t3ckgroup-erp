-- ============================================================================
-- #1496 (spec #1493): Buy anyway. The server records going ahead without a yes.
--   Whenever a status or P0 event says an item went to Purchased, and the request's approval state
--   is 'waiting' or 'declined' at that moment, the event's metadata gets approval_state. One trigger
--   on the chat table covers every writer, so no path can skip it and the screen sends no flag.
--   Nothing is refused. Approved or null states add nothing. SAFE TO RUN more than once.
-- ============================================================================
create or replace function public._purchase_request_message_buy_anyway()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_state text;
begin
  if new.metadata is null
     or new.metadata->>'event' not in ('item_status_changed', 'item_po_attached')
     or new.metadata->>'to' is distinct from 'purchased' then
    return new;
  end if;

  select approval_state into v_state from public.purchase_requests where id = new.request_id;
  if v_state in ('waiting', 'declined') then
    new.metadata := new.metadata || jsonb_build_object('approval_state', v_state);
  end if;
  return new;
end;
$$;
revoke all on function public._purchase_request_message_buy_anyway() from public, anon, authenticated;

drop trigger if exists purchase_request_messages_buy_anyway on public.purchase_request_messages;
create trigger purchase_request_messages_buy_anyway
  before insert on public.purchase_request_messages
  for each row execute function public._purchase_request_message_buy_anyway();
