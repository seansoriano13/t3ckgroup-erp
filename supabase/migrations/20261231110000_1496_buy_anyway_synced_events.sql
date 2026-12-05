-- ============================================================================
-- #1496 (spec #1493): Buy anyway also covers a Purchased written by the PO sync (item_po_synced) and by
--   an item following its SOR (item_followed_sor). Same rule as 20261231100000: tag the event with the
--   request's approval state when it is waiting or declined. SAFE TO RUN more than once.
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
     or new.metadata->>'event' not in ('item_status_changed', 'item_po_attached', 'item_po_synced', 'item_followed_sor')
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
