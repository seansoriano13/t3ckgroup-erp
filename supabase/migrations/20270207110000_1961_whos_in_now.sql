-- Who's in now (#1961, spec #1956): In now on the Dashboard, the green dot, and Out today.
--
-- Nothing about being online is stored. In now is Realtime Presence on one private channel,
-- `whos-in`, held in the Realtime server's memory for as long as a tab is connected.
--
-- Safe to run twice.

-- 1. Who may use the channel ---------------------------------------------------
--
-- A private channel is gated by policies on realtime.messages: SELECT to join and hear,
-- INSERT to announce yourself. Only a signed-in employee gets either. The receive policy the
-- broadcast streams already use is `using (true)`, so the employee rule for this one topic has
-- to be RESTRICTIVE to hold beside it. Guarded: a local stack has no realtime.messages.

do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;

  drop policy if exists "whos-in is heard by employees only" on realtime.messages;
  create policy "whos-in is heard by employees only"
    on realtime.messages
    as restrictive
    for select
    to authenticated
    using (realtime.topic() <> 'whos-in' or (select public.get_employee_id()) is not null);

  drop policy if exists "employees receive whos-in" on realtime.messages;
  create policy "employees receive whos-in"
    on realtime.messages
    for select
    to authenticated
    using (realtime.topic() = 'whos-in' and (select public.get_employee_id()) is not null);

  drop policy if exists "employees announce themselves in whos-in" on realtime.messages;
  create policy "employees announce themselves in whos-in"
    on realtime.messages
    for insert
    to authenticated
    with check (
      extension = 'presence'
      and realtime.topic() = 'whos-in'
      and (select public.get_employee_id()) is not null
    );
end $$;

-- 2. Out today -----------------------------------------------------------------
--
-- Who is on approved leave on today's Manila date, and nothing else: no kind, no reason, no
-- times. A half day counts. Overtime and undertime are not leave.

create or replace function public.who_is_out_today()
returns table (employee_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select l.employee_id
    from (
      select s.employee_id, s.date, s.status from public.sil_leaves s
      union all
      select w.employee_id, w.date, w.status from public.lwop_leaves w
      union all
      select o.employee_id, o.date, o.status from public.offset_leaves o
    ) l
    join public.employees e on e.id = l.employee_id
   where public.get_employee_id() is not null
     and l.date = (now() at time zone 'Asia/Manila')::date
     and l.status in ('APPROVED', 'APPROVED_PAID', 'APPROVED_OFFSET')
     and e.is_deleted is not true
   group by l.employee_id;
$$;

revoke all on function public.who_is_out_today() from public, anon;
grant execute on function public.who_is_out_today() to authenticated;
