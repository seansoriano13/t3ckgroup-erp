-- Sign-in is limited to the employee list: a login can only be created for an
-- email that belongs to an active employee. Turned on in config.toml for the
-- local stack; hosted projects switch it on in the dashboard (Auth > Hooks).

create or replace function public.hook_before_user_created(event jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(event -> 'user' ->> 'email'));
begin
  if v_email is null or v_email = '' or not exists (
    select 1 from public.employees e
    where lower(e.email) = v_email and not coalesce(e.is_deleted, false)
  ) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'This account is not on the T3CK Group employee list. Ask HR or IT to add you.'));
  end if;
  return '{}'::jsonb;
end $$;

revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
