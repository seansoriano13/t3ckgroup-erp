-- #1319: a head decision on a withdrawn (or otherwise no longer pending)
-- Time Off or overtime request is refused, for everyone signed in. Builds on
-- #1318's time_off_request_guard; this is a separate BEFORE UPDATE trigger so
-- the guard stays as it is. Service role, cron and migrations are not touched.

create or replace function public.time_off_head_decision_pending_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
begin
  if public.get_employee_id() is null then
    return new;
  end if;

  -- A withdrawn row takes no head decision from anyone. Other settled rows
  -- (HR already decided) are closed to heads; HR's own undo paths stay open.
  if new.head_status is distinct from old.head_status
     and old.status is distinct from 'PENDING'
     and (old.status = 'CANCELLED'
          or not (public.is_super_admin() or public.is_hr() or public.can_manage_leaves())) then
    raise exception 'This request was withdrawn.';
  end if;

  return new;
end;
$function$;

do $$
declare
  t text;
begin
  foreach t in array array['overtime_requests', 'offset_leaves', 'sil_leaves', 'lwop_leaves', 'undertime_requests'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_head_decision_pending', t);
    execute format(
      'create trigger %I before update on public.%I for each row execute function public.time_off_head_decision_pending_guard()',
      t || '_head_decision_pending', t);
  end loop;
end $$;
