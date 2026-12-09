-- ==============================================================================
-- 20270102140000_1566_transmittal_chat_notify.sql
--
-- Posting on a Transmittal Chat notifies people, the same way the IPAS Chat does
-- (`_ipas_message_notify`), spec #1564 / ticket #1566.
--
-- WHO HEARS (one trigger on every message, `_transmittal_message_notify`)
--   * TRANSMITTAL_MENTION: each person mentioned who can open the slip. Once.
--   * TRANSMITTAL_MESSAGE: the slip's preparer and everyone who posted on the slip
--     before, minus the people just mentioned.
--   The author and deleted employees are never notified. Whoever owes the next step
--   is not told unless they are mentioned or an earlier poster.
--
-- "CAN OPEN THE SLIP" for a given person (the policy function reads the signed-in
-- user, so the trigger asks the same question about the recipient): IPAS reader,
-- on a Transmittal signer list, or the slip's preparer.
--
-- SAFE TO RUN TWICE: create or replace, drop trigger if exists.
-- ==============================================================================

create or replace function public._transmittal_employee_can_read(p_employee uuid, p_transmittal uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employees e where e.id = p_employee and not coalesce(e.is_deleted, false))
    and (
      public._ipas_employee_can_read(p_employee)
      or public._transmittal_actor_on_list(p_employee, 'transmittal_warehouse')
      or public._transmittal_actor_on_list(p_employee, 'transmittal_technical')
      or public._transmittal_actor_on_list(p_employee, 'transmittal_logistics')
      or public._transmittal_actor_on_list(p_employee, 'transmittal_check_by')
      or exists (select 1 from public.transmittals t where t.id = p_transmittal and t.prepared_by = p_employee)
    );
$$;

revoke all on function public._transmittal_employee_can_read(uuid, uuid) from public, anon, authenticated;

create or replace function public._transmittal_message_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slip public.transmittals;
  v_author text;
  v_mentioned uuid[] := '{}';
  v_others uuid[] := '{}';
begin
  select * into v_slip from public.transmittals where id = new.transmittal_id;
  if v_slip.id is null then
    return null;
  end if;
  select name into v_author from public.employees where id = new.author_id;

  if jsonb_typeof(new.metadata->'mentions') = 'array' then
    select coalesce(array_agg(distinct e.id), '{}') into v_mentioned
    from jsonb_array_elements(new.metadata->'mentions') x
    join public.employees e on e.id::text = x->>'id'
    where jsonb_typeof(x) = 'object'
      and e.id is distinct from new.author_id
      and public._transmittal_employee_can_read(e.id, v_slip.id);

    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select r, new.author_id, 'TRANSMITTAL_MENTION',
           coalesce(v_author, 'Someone') || ' mentioned you',
           left(v_slip.number || ': ' || new.content, 280),
           v_slip.id::text
    from unnest(v_mentioned) r;
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_others
  from (
    select v_slip.prepared_by as x
    union
    select m.author_id from public.transmittal_messages m where m.transmittal_id = v_slip.id and m.id <> new.id
  ) q
  where x is not null
    and x is distinct from new.author_id
    and not (x = any (v_mentioned))
    and public._transmittal_employee_can_read(x, v_slip.id);

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r, new.author_id, 'TRANSMITTAL_MESSAGE',
         'New message from ' || coalesce(v_author, 'someone'),
         left(v_slip.number || ': ' || new.content, 280),
         v_slip.id::text
  from unnest(v_others) r;

  return null;
end;
$$;

revoke all on function public._transmittal_message_notify() from public, anon, authenticated;

drop trigger if exists transmittal_messages_notify on public.transmittal_messages;
create trigger transmittal_messages_notify
after insert on public.transmittal_messages
for each row execute function public._transmittal_message_notify();
