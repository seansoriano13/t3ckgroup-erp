-- #1511 (spec #1508, ADR 0057): the switch, the way back, and the alarm. Safe to run twice.
-- Redefines NO shared _approval_* function. Adds: approval_go_live, approval_go_silent, approval_modes (for the
-- app's reload check), and a once-only version of approval_agreement_log that notifies Super Admins.
-- Run by hand (service role), never in a migration:
--   select public.approval_go_live();     -- every type Live; refuses, saying why, while there is a difference
--   select public.approval_go_silent();   -- the way back: every type Silent; answers given while Live stay

-- The switch. All or nothing: any refusal rolls the whole call back.
create or replace function public.approval_go_live()
returns text
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_type text;
  v_n integer;
  v_list text;
begin
  -- Off types become Silent first, which fills them in, so the check below has something to compare.
  for v_type in select key from public.approval_types where mode = 'off' order by key loop
    perform public.approval_set_mode(v_type, 'silent');
  end loop;

  select count(*), string_agg(distinct c.type_key || ': ' || c.kind, ', ')
    into v_n, v_list
    from public.approval_agreement_check() c;
  if v_n > 0 then
    raise exception 'approval_go_live: % difference(s) between the engine and the old pages (%); nothing was switched', v_n, v_list
      using errcode = '55000';
  end if;

  for v_type in select key from public.approval_types where mode <> 'live' order by key loop
    perform public.approval_set_mode(v_type, 'live');
  end loop;
  return 'every type is live';
end;
$$;
revoke all on function public.approval_go_live() from public, anon, authenticated;
grant execute on function public.approval_go_live() to service_role;

-- The way back. Answers already given stay in the engine's tables and still show, with their result.
create or replace function public.approval_go_silent()
returns text
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_type text;
begin
  for v_type in select key from public.approval_types where mode = 'live' order by key loop
    perform public.approval_set_mode(v_type, 'silent');
  end loop;
  return 'every live type is silent';
end;
$$;
revoke all on function public.approval_go_silent() from public, anon, authenticated;
grant execute on function public.approval_go_silent() to service_role;

-- Every type's mode in one read, so an open copy of the app can see the switch happen. Not a secret.
create or replace function public.approval_modes()
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_object_agg(t.key, t.mode), '{}'::jsonb) from public.approval_types t;
$$;
revoke all on function public.approval_modes() from public, anon;
grant execute on function public.approval_modes() to authenticated;

-- Differences already reported and still standing. A difference is told once, then not again until it has
-- gone and come back.
create table if not exists public.approval_known_differences (
  type_key text not null,
  kind text not null,
  record_id uuid,
  person_id uuid,
  first_seen timestamptz not null default now()
);
create unique index if not exists approval_known_differences_key
  on public.approval_known_differences (type_key, kind, coalesce(record_id, '00000000-0000-0000-0000-000000000000'),
                                        coalesce(person_id, '00000000-0000-0000-0000-000000000000'));
alter table public.approval_known_differences enable row level security;
revoke all on public.approval_known_differences from public, anon, authenticated;

-- The daily run: new differences go in the log and tell Super Admins once. Returns how many are new.
create or replace function public.approval_agreement_log()
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the daily job).
declare
  v_n integer;
begin
  create temporary table if not exists _approval_found (like public.approval_known_differences including defaults) on commit drop;
  truncate _approval_found;
  insert into _approval_found (type_key, kind, record_id, person_id)
    select c.type_key, c.kind, c.record_id, c.person_id from public.approval_agreement_check() c;

  -- Gone ones are forgotten, so they can be told again if they return.
  delete from public.approval_known_differences k
   where not exists (select 1 from _approval_found f
                      where f.type_key = k.type_key and f.kind = k.kind
                        and f.record_id is not distinct from k.record_id and f.person_id is not distinct from k.person_id);

  with fresh as (
    insert into public.approval_known_differences (type_key, kind, record_id, person_id)
    select f.type_key, f.kind, f.record_id, f.person_id from _approval_found f
    on conflict do nothing
    returning type_key, kind, record_id, person_id
  ), logged as (
    insert into public.approval_errors (type_key, record_id, source, message, detail)
    select c.type_key, c.record_id, 'agreement', c.kind || ' differs',
           jsonb_build_object('kind', c.kind, 'person_id', c.person_id, 'engine', c.engine, 'describe', c.describe)
      from public.approval_agreement_check() c
      join fresh f on f.type_key = c.type_key and f.kind = c.kind
                  and f.record_id is not distinct from c.record_id and f.person_id is not distinct from c.person_id
    returning 1
  )
  select count(*) into v_n from logged;

  if v_n > 0 then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, null, 'APPROVAL_DIFFERENCE',
           'Approval check found ' || v_n || ' new difference' || case when v_n = 1 then '' else 's' end,
           'The approval engine and the old pages disagree. See the engine log.', null
      from public.employees e
     where coalesce(e.is_super_admin, false) and not coalesce(e.is_deleted, false);
  end if;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function public.approval_agreement_log() from public, anon, authenticated;
grant execute on function public.approval_agreement_log() to service_role;
