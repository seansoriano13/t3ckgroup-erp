-- A browser's push subscription belongs to whoever signed in on it last.
--
-- Turning push on a second time in the same browser upserts the same row, but the table
-- had no update policy, so that upsert was refused. And on a shared computer, when a
-- second person turned push on, the first person's row for the same browser stayed, so
-- their notifications kept arriving on a computer they had left.

drop policy if exists "Users can update own push subscriptions" on public.push_subscriptions;
create policy "Users can update own push subscriptions" on public.push_subscriptions
  as permissive
  for update
  to authenticated
  using ((employee_id = get_employee_id()))
  with check ((employee_id = get_employee_id()));

create or replace function public.push_subscriptions_one_owner()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  -- Runs as the row's writer, for their own row (the insert policy holds): only rows for the
  -- same browser endpoint under someone else are removed.
  delete from public.push_subscriptions s
   where s.endpoint = new.endpoint
     and s.employee_id <> new.employee_id;
  return null;
end;
$$;

revoke execute on function public.push_subscriptions_one_owner() from public, anon, authenticated;

drop trigger if exists push_subscriptions_one_owner on public.push_subscriptions;
create trigger push_subscriptions_one_owner
  after insert or update of endpoint, employee_id on public.push_subscriptions
  for each row execute function public.push_subscriptions_one_owner();
