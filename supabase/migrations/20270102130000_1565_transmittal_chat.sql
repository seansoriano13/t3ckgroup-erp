-- ==============================================================================
-- 20270102130000_1565_transmittal_chat.sql
--
-- Every Transmittal gets its own Chat, the same shape as the IPAS Chat
-- (20261217100000_ipas_chat), spec #1564 / ticket #1565.
--
-- THE CHAT
--   `transmittal_messages`: one row per message. Append-only (no update or delete
--   policy). Mentions ride in `metadata.mentions` ([{id, name}]) and files in
--   `metadata.attachments`, as on the IPAS.
--
-- WHO READS AND POSTS
--   Whoever can open the slip (`transmittal_can_read(transmittal_id)`). There are
--   no members, and the slip's state does not matter: Draft, open, Closed and
--   Cancelled slips all allow posting. Event lines are never written here.
--
-- LIVE UPDATES
--   A row-id broadcast on `transmittal_messages-changes` (id + transmittal_id,
--   never content), for `useTableRealtime`.
--
-- Notifications come in the next ticket (#1566).
--
-- SAFE TO RUN AT ANY TIME: a new table, a function and a trigger; nothing
-- existing is changed. Idempotent.
-- ==============================================================================

create table if not exists public.transmittal_messages (
  id             uuid primary key default gen_random_uuid(),
  transmittal_id uuid not null references public.transmittals (id) on delete cascade,
  author_id      uuid references public.employees (id),
  content        text not null,
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);

comment on table public.transmittal_messages is
  'A Transmittal''s own Chat. Append-only: no update or delete policy. Anyone who can read the slip reads and posts.';

create index if not exists transmittal_messages_transmittal_id_idx
  on public.transmittal_messages (transmittal_id, created_at);

alter table public.transmittal_messages enable row level security;

drop policy if exists transmittal_messages_read on public.transmittal_messages;
create policy transmittal_messages_read on public.transmittal_messages
  for select to authenticated
  using (public.transmittal_can_read(transmittal_id));

drop policy if exists transmittal_messages_insert on public.transmittal_messages;
create policy transmittal_messages_insert on public.transmittal_messages
  for insert to authenticated
  with check (
    author_id = public.get_employee_id()
    and not (metadata ? 'event')
    and public.transmittal_can_read(transmittal_id)
  );

grant select, insert on public.transmittal_messages to authenticated;

-- ------------------------------------------------------------------------------
-- Live updates: a nudge, never content
-- ------------------------------------------------------------------------------

create or replace function public.transmittal_messages_broadcast_change()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  begin
    perform realtime.send(
      jsonb_build_object('id', new.id, 'transmittal_id', new.transmittal_id),
      tg_op,
      'transmittal_messages-changes',
      true -- private: gated by the realtime.messages policy, not public
    );
  exception when others then
    null;
  end;
  return null;
end;
$function$;

revoke all on function public.transmittal_messages_broadcast_change() from public, anon, authenticated;

drop trigger if exists transmittal_messages_broadcast_change_trigger on public.transmittal_messages;
create trigger transmittal_messages_broadcast_change_trigger
after insert on public.transmittal_messages
for each row execute function public.transmittal_messages_broadcast_change();
