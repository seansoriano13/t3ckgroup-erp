-- ==============================================================================
-- 20270102150000_1564_transmittal_chat_people.sql
--
-- Spec #1564 review fixes.
--
-- 1. `transmittal_chat_people()`: who can be mentioned in a Transmittal Chat. One
--    source with the notify rule: it asks `_transmittal_employee_can_read` (IPAS
--    readers by the same flags `_ipas_employee_can_read` uses, plus the four
--    Transmittal signer lists) for every employee, with no slip, so the slip's
--    preparer clause never applies. Only signed-in people who can open Transmittals
--    may call it. Returns id, name, avatar_path.
--
-- 2. Live updates: the `realtime.messages` receive policy that every private
--    broadcast channel (ipas_messages-changes included) relies on is one shared
--    policy, so `transmittal_messages-changes` needs no policy of its own. It is
--    re-asserted here, idempotently, in case a stack lacks it.
--
-- SAFE TO RUN TWICE.
-- ==============================================================================

create or replace function public.transmittal_chat_people()
returns table (id uuid, name text, avatar_path text)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.name, e.avatar_path
    from public.employees e
   where public._transmittal_employee_can_read(e.id, null)
     and exists (
       select 1 from public.employees me
        where me.id = public.get_employee_id()
          and public._transmittal_employee_can_read(me.id, null)
     )
   order by e.name;
$$;

revoke all on function public.transmittal_chat_people() from public, anon;
grant execute on function public.transmittal_chat_people() to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null
     and not exists (
       select 1 from pg_policies
       where schemaname = 'realtime' and tablename = 'messages'
         and policyname = 'authenticated can receive broadcasts'
     ) then
    create policy "authenticated can receive broadcasts"
      on "realtime"."messages"
      for select
      to authenticated
      using (true);
  end if;
end $$;
