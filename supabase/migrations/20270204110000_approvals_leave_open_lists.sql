-- An open approvals list drops a request the moment it stops waiting.
--
-- A withdrawn request closes its row in public.approvals at once, but nothing told a list already on screen, so the
-- head kept seeing it until the page was opened again. This announces the approval's id on `approvals-changes` (see
-- docs/realtime-policy.md) when it closes or moves to its next step. Only the id goes out: what kind of request it
-- is, whose, and the answer stay behind the read rules. The list reads itself again only when the id is on it, so a
-- new request (an insert) announces nothing.
--
-- Re-runnable: the function is CREATE OR REPLACE and the trigger is dropped by name first.

create or replace function public.approvals_broadcast_change()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  -- A broadcast that fails must never undo the answer or the withdrawal it is about.
  begin
    perform realtime.send(
      jsonb_build_object('id', new.id),
      tg_op,
      'approvals-changes',
      true -- private: gated by the realtime.messages policy, not public
    );
  exception when others then
    null;
  end;
  return null;
end;
$function$;

revoke all on function public.approvals_broadcast_change() from public, anon, authenticated;

drop trigger if exists approvals_broadcast_change_trigger on public.approvals;
create trigger approvals_broadcast_change_trigger
after update on public.approvals
for each row
when (old.state is distinct from new.state or old.current_step is distinct from new.current_step)
execute function public.approvals_broadcast_change();
