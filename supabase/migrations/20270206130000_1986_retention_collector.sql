-- #1986 (spec #1984): someone is named to collect the Retention Money, and is reminded.
--
-- WHY: the Retention release date is typed on the SOR and shows on the Calendar, and nobody is named to collect
-- the money.
--
-- WHAT THIS ADDS
--   * flow_stage_fields.retention_release: the Flow marks which date Stage Field is the Retention release date, so
--     a rename breaks nothing. Set once, here, on the fields already on the Calendar that are about retention.
--   * sor_retention: who collects it, and the day it was collected. Read and written only through functions.
--   * Where the SOR has a Warranty Hold (#1912, #2028), what Finance records there as returned by the client is the
--     one record of it: nothing is marked twice.
--   * retention_daily(): reminds the named person 30 days before, on the day, and each week after.
--   * retention_to_collect(): Finance's list.
--   * retention_open_work(employee): what one person still has to collect, for the open work list of #1954.
--
-- Idempotent.

-- 1. Which field is the date ----------------------------------------------------

alter table public.flow_stage_fields add column if not exists retention_release boolean not null default false;

-- Only while nothing is marked, so a later change in the Flow editor is kept.
update public.flow_stage_fields f
   set retention_release = true
  from public.flow_stages s
 where s.id = f.stage_id and f.show_on_calendar and f.source = 'custom' and f.field_type = 'date'
   and (s.name ilike '%retention%' or f.label ilike '%retention%')
   and not exists (select 1 from public.flow_stage_fields m where m.retention_release);

alter table public.flow_stage_fields drop constraint if exists flow_stage_fields_retention_release_chk;
alter table public.flow_stage_fields add constraint flow_stage_fields_retention_release_chk
  check (not retention_release or (source = 'custom' and field_type = 'date'));

-- 2. The records -----------------------------------------------------------------

create table if not exists public.sor_retention (
  opportunity_id uuid primary key references public.sales_opportunities(id) on delete cascade,
  collector_id uuid references public.employees(id) on delete set null,
  collected_on date,
  collected_by uuid references public.employees(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists sor_retention_collector_idx on public.sor_retention (collector_id);

-- One row per reminder sent, so a second run of a day tells nobody twice and a moved date reminds afresh.
create table if not exists public.sor_retention_reminders (
  opportunity_id uuid not null references public.sales_opportunities(id) on delete cascade,
  release_date date not null,
  due_on date not null,
  recipient_id uuid not null references public.employees(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (opportunity_id, release_date, due_on, recipient_id)
);

alter table public.sor_retention enable row level security;
alter table public.sor_retention_reminders enable row level security;
revoke all on public.sor_retention, public.sor_retention_reminders from anon, authenticated;

-- 3. What is there to collect ------------------------------------------------------

-- Every live SOR with a Retention release date (one SOR, or all of them). The date is the latest value of a
-- marked field, on a Stage Visit that was not undone. Lost, deleted and scratch SORs have nothing to collect.
create or replace function public._retention_items(p_opportunity_id uuid default null)
returns table (
  opportunity_id uuid,
  release_date date,
  stage_visit_id uuid,
  collector_id uuid,
  is_open boolean,
  collected_on date,
  hold_state text,
  amount_left numeric
)
language sql
stable
security definer
set search_path = public
as $$
  select d.opportunity_id, d.day, d.stage_visit_id, r.collector_id,
         case when h.state is null then r.collected_on is null else h.state in ('waiting', 'partly_returned') end,
         case when h.state is null then r.collected_on
              when h.state in ('returned', 'not_returned') then h.returned_on end,
         h.state,
         case when h.state in ('waiting', 'partly_returned') then h.held - coalesce(h.returned, 0) end
    from (
      select distinct on (val.opportunity_id)
             val.opportunity_id, val.stage_visit_id,
             case when (val.value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$' then (val.value #>> '{}')::date end as day
        from public.sor_stage_field_values val
        join public.flow_stage_fields f on f.id = val.field_id and f.retention_release and f.archived_at is null
        join public.sor_stage_visits vis on vis.id = val.stage_visit_id and vis.undone_at is null
       where p_opportunity_id is null or val.opportunity_id = p_opportunity_id
       order by val.opportunity_id, val.updated_at desc, val.id
    ) d
    join public.sales_opportunities o on o.id = d.opportunity_id
    left join public.sor_retention r on r.opportunity_id = d.opportunity_id
    left join lateral public._commission_hold_of(d.opportunity_id) h on true
   where d.day is not null
     and not coalesce(o.is_deleted, false)
     and not coalesce(o.is_scratch, false)
     and not exists (select 1 from public.crm_pipeline_stages ps where ps.code = o.status and ps.is_lost);
$$;
revoke all on function public._retention_items(uuid) from public, anon, authenticated;

-- What one person still has to collect. No caller check by design: nobody signed in may call it; the open work
-- list of a leaver (#1954) reads it from its own function, which checks who asks.
create or replace function public.retention_open_work(p_employee_id uuid)
returns table (opportunity_id uuid, sales_reference text, client_name text, project_title text, release_date date)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.sales_reference, o.client_name, o.project_title, i.release_date
    from public._retention_items() i
    join public.sales_opportunities o on o.id = i.opportunity_id
   where i.is_open and i.collector_id = p_employee_id
   order by i.release_date, o.id;
$$;
revoke all on function public.retention_open_work(uuid) from public, anon, authenticated;
grant execute on function public.retention_open_work(uuid) to service_role;

-- Who may name the collector and mark it collected: the Deal Owner, whoever may edit the SOR, and Finance access.
create or replace function public._retention_may_write(p_opportunity_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
     and (coalesce(public.has_finance_access(), false)
          or coalesce(public.sor_can_edit_opportunity(p_opportunity_id), false));
$$;
revoke all on function public._retention_may_write(uuid) from public, anon, authenticated;

-- 4. Reading one SOR's ---------------------------------------------------------------

-- Null when the SOR has no date, or the caller may not see it. No amount: the SOR screen shows none.
create or replace function public.sor_retention(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  i record;
  v_owner uuid;
  v_may boolean;
begin
  if v_me is null or not exists (select 1 from employees e where e.id = v_me and e.is_deleted is not true) then
    return null;
  end if;
  select * into i from public._retention_items(p_opportunity_id);
  if not found then
    return null;
  end if;
  select o.deal_owner_id into v_owner from sales_opportunities o where o.id = p_opportunity_id;
  v_may := public._retention_may_write(p_opportunity_id);
  -- The same people who see the date on the Calendar, plus those who act on it.
  if not (v_may
          or coalesce(public.can_view_finance(), false)
          or i.collector_id is not distinct from v_me
          or exists (select 1 from public._sor_visible_visit_ids_as(p_opportunity_id, v_me, coalesce(public.is_super_admin(), false)) as vv(id)
                      where vv.id = i.stage_visit_id)) then
    return null;
  end if;
  return jsonb_build_object(
    'releaseDate', i.release_date,
    'collector', (select jsonb_build_object('id', e.id, 'name', e.name, 'left', e.is_deleted is true)
                    from employees e where e.id = i.collector_id),
    'dealOwnerId', v_owner,
    'open', i.is_open,
    'collectedOn', i.collected_on,
    'holdState', i.hold_state,
    'canWrite', v_may,
    'canCollect', v_may or i.collector_id is not distinct from v_me);
end;
$$;
revoke all on function public.sor_retention(uuid) from public, anon;
grant execute on function public.sor_retention(uuid) to authenticated;

-- 5. Writing -----------------------------------------------------------------------

create or replace function public._retention_history(p_opportunity_id uuid, p_actor uuid, p_content text, p_meta jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
  values (p_opportunity_id, p_actor, 'SYSTEM', p_content, p_meta);
  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (p_actor, 'OPPORTUNITY', p_opportunity_id::text, p_content, 'SYSTEM', p_meta);
$$;
revoke all on function public._retention_history(uuid, uuid, text, jsonb) from public, anon, authenticated;

-- Names who collects it; null takes the name off.
create or replace function public.sor_retention_name(p_opportunity_id uuid, p_employee_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  i record;
  v_old uuid;
  v_old_name text;
  v_new_name text;
begin
  if not public._retention_may_write(p_opportunity_id) then
    raise exception 'Only the Deal Owner, someone who may edit this SOR, or Finance can name who collects the retention money.'
      using errcode = '42501';
  end if;
  -- One change at a time on an SOR.
  perform 1 from sales_opportunities where id = p_opportunity_id for no key update;
  select * into i from public._retention_items(p_opportunity_id);
  if not found then
    raise exception 'This SOR has no Retention release date.' using errcode = '22023';
  end if;
  if not i.is_open then
    raise exception 'There is nothing left to collect on this SOR.' using errcode = '22023';
  end if;
  if p_employee_id is not null then
    select e.name into v_new_name from employees e where e.id = p_employee_id and e.is_deleted is not true;
    if not found then
      raise exception 'Name someone who still works here.' using errcode = '22023';
    end if;
  end if;
  v_old := i.collector_id;
  if v_old is not distinct from p_employee_id then
    return;
  end if;
  select e.name into v_old_name from employees e where e.id = v_old;

  insert into sor_retention (opportunity_id, collector_id) values (p_opportunity_id, p_employee_id)
  on conflict (opportunity_id) do update set collector_id = excluded.collector_id, updated_at = now();

  perform public._retention_history(
    p_opportunity_id, v_me,
    case when p_employee_id is null then format('Retention money: no one is named to collect it now (was %s).', v_old_name)
         when v_old is null then format('Retention money: %s is to collect it.', v_new_name)
         else format('Retention money: %s is to collect it, instead of %s.', v_new_name, v_old_name) end,
    jsonb_build_object('event', 'RETENTION_COLLECTOR', 'from', v_old, 'to', p_employee_id, 'employeeId', v_me));
end;
$$;
revoke all on function public.sor_retention_name(uuid, uuid) from public, anon;
grant execute on function public.sor_retention_name(uuid, uuid) to authenticated;

-- Marks it collected on a day; null takes the mark off.
create or replace function public.sor_retention_collected(p_opportunity_id uuid, p_collected_on date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  i record;
  v_old date;
begin
  -- One change at a time on an SOR.
  perform 1 from sales_opportunities where id = p_opportunity_id for no key update;
  select * into i from public._retention_items(p_opportunity_id);
  -- The person named may say it is collected, or their reminders would never end.
  if not (public._retention_may_write(p_opportunity_id)
          or exists (select 1 from employees e where e.id = v_me and e.id = i.collector_id and e.is_deleted is not true)) then
    raise exception 'Only the person named to collect it, the Deal Owner, someone who may edit this SOR, or Finance can mark the retention money collected.'
      using errcode = '42501';
  end if;
  if i.release_date is null then
    raise exception 'This SOR has no Retention release date.' using errcode = '22023';
  end if;
  if i.hold_state is not null then
    raise exception 'This SOR has a Warranty Hold. Finance records what the client returned there, and that counts here too.'
      using errcode = '22023';
  end if;
  if p_collected_on > (now() at time zone 'Asia/Manila')::date then
    raise exception 'The day it was collected cannot be in the future.' using errcode = '22023';
  end if;
  v_old := i.collected_on;
  if v_old is not distinct from p_collected_on then
    return;
  end if;

  insert into sor_retention (opportunity_id, collected_on, collected_by)
  values (p_opportunity_id, p_collected_on, case when p_collected_on is not null then v_me end)
  on conflict (opportunity_id) do update
    set collected_on = excluded.collected_on, collected_by = excluded.collected_by, updated_at = now();

  perform public._retention_history(
    p_opportunity_id, v_me,
    case when p_collected_on is null then format('Retention money marked as not collected (was collected on %s).', to_char(v_old, 'FMMon FMDD, YYYY'))
         when v_old is null then format('Retention money marked as collected on %s.', to_char(p_collected_on, 'FMMon FMDD, YYYY'))
         else format('Retention money: collected date changed from %s to %s.', to_char(v_old, 'FMMon FMDD, YYYY'), to_char(p_collected_on, 'FMMon FMDD, YYYY')) end,
    jsonb_build_object('event', 'RETENTION_COLLECTED', 'from', v_old, 'to', p_collected_on, 'employeeId', v_me));
end;
$$;
revoke all on function public.sor_retention_collected(uuid, date) from public, anon;
grant execute on function public.sor_retention_collected(uuid, date) to authenticated;

-- 6. Finance's list -------------------------------------------------------------------

-- Finance access (View only included) and Super Admins: the people who see every contract amount today. The
-- amount is what a Warranty Hold still keeps back; null where none is recorded.
create or replace function public.retention_to_collect()
returns table (
  opportunity_id uuid,
  sales_reference text,
  client_name text,
  project_title text,
  release_date date,
  collector_id uuid,
  collector_name text,
  collector_left boolean,
  amount_left numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if not (coalesce(public.can_view_finance(), false) or coalesce(public.is_super_admin(), false)) then
    raise exception 'Only Finance can see the retention money to collect.' using errcode = '42501';
  end if;
  return query
  select o.id, o.sales_reference, o.client_name, o.project_title, i.release_date,
         e.id, e.name, coalesce(e.is_deleted, false), i.amount_left
    from public._retention_items() i
    join public.sales_opportunities o on o.id = i.opportunity_id
    left join public.employees e on e.id = i.collector_id
   where i.is_open
   order by i.release_date, o.sales_reference, o.id;
end;
$$;
revoke all on function public.retention_to_collect() from public, anon;
grant execute on function public.retention_to_collect() to authenticated;

-- 7. The reminders ------------------------------------------------------------------------

-- 30 days before the date, on it, and each week after. Only the latest one due is sent, once: a second run of a
-- day does nothing, and a day the job missed is made up for by the next run. No amount is in the message.
create or replace function public.retention_daily(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'Asia/Manila')::date);
  c record;
  v_told integer := 0;
  v_failed integer := 0;
begin
  -- The caller is the scheduled job (or the service role): no client has EXECUTE.
  for c in
    select i.opportunity_id, i.release_date, i.collector_id,
           case when v_today >= i.release_date then i.release_date + ((v_today - i.release_date) / 7) * 7
                else i.release_date - 30 end as due_on,
           coalesce(nullif(o.sales_reference, ''), o.client_name) as name,
           coalesce(nullif(btrim(o.project_title), ''), o.client_name) as project
      from public._retention_items() i
      join public.sales_opportunities o on o.id = i.opportunity_id
      join public.employees e on e.id = i.collector_id and e.is_deleted is not true
     where i.is_open and v_today >= i.release_date - 30
  loop
    begin
      insert into sor_retention_reminders (opportunity_id, release_date, due_on, recipient_id)
      values (c.opportunity_id, c.release_date, c.due_on, c.collector_id)
      on conflict do nothing;
      if found then
        insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
        values (c.collector_id, null, 'RETENTION_COLLECT_REMINDER', 'Retention money: ' || c.name,
                c.project || '. ' ||
                case when v_today < c.release_date then 'You can collect it on ' || to_char(c.release_date, 'FMMon FMDD, YYYY') || '.'
                     when v_today = c.release_date then 'You can collect it today.'
                     else 'It could be collected since ' || to_char(c.release_date, 'FMMon FMDD, YYYY') || ' and is not marked collected yet.' end,
                c.opportunity_id::text);
        v_told := v_told + 1;
      end if;
    exception when others then
      v_failed := v_failed + 1;
      raise warning 'retention_daily: SOR % failed: % (%)', c.opportunity_id, sqlerrm, sqlstate;
    end;
  end loop;
  return jsonb_build_object('told', v_told, 'failed', v_failed);
end;
$$;
revoke all on function public.retention_daily(date) from public, anon, authenticated;
grant execute on function public.retention_daily(date) to service_role;

create extension if not exists pg_cron with schema extensions;
select cron.unschedule(jobname) from cron.job where jobname = 'retention-daily';
-- 16:10 UTC is 00:10 in Manila.
select cron.schedule('retention-daily', '10 16 * * *', $$select public.retention_daily();$$);

notify pgrst, 'reload schema';
