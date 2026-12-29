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
--   * retention_to_collect(): Finance's list. retention_mine(): the rows one person is named on, without amounts.
--   * restore_flow_snapshot carries retention_release.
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

-- A stored "YYYY-MM-DD" as a date; null for anything else, an impossible day such as 2027-02-31 included, so one
-- bad value does not break the lists and the reminders for every SOR.
create or replace function public._safe_date(p_text text)
returns date
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_text is null or p_text !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return make_date(substr(p_text, 1, 4)::int, substr(p_text, 6, 2)::int, substr(p_text, 9, 2)::int);
exception when others then
  return null;
end;
$$;
revoke all on function public._safe_date(text) from public, anon, authenticated;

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
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers, which check).
  select d.opportunity_id, d.day, d.stage_visit_id, r.collector_id,
         case when h.state is null then r.collected_on is null else h.state in ('waiting', 'partly_returned') end,
         case when h.state is null then r.collected_on
              when h.state in ('returned', 'not_returned') then h.returned_on end,
         h.state,
         case when h.state in ('waiting', 'partly_returned') then h.held - coalesce(h.returned, 0) end
    from (
      select distinct on (val.opportunity_id)
             val.opportunity_id, val.stage_visit_id,
             public._safe_date(val.value #>> '{}') as day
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
     -- Lost by its Stage for a Sales Flow SOR, by its status for the others.
     and not public._commission_is_lost(o);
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
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the open work list of #1954, which checks).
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

-- Who sees the date of one SOR: the people who see it on the Calendar, plus those who act on it.
create or replace function public._retention_date_visible(p_opportunity_id uuid, p_stage_visit_id uuid, p_collector_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public._retention_may_write(p_opportunity_id)
    or coalesce(public.can_view_finance(), false)
    or p_collector_id = public.get_employee_id()
    or exists (select 1 from public._sor_visible_visit_ids_as(
                 p_opportunity_id, public.get_employee_id(), coalesce(public.is_super_admin(), false)) as vv(id)
                where vv.id = p_stage_visit_id), false);
$$;
revoke all on function public._retention_date_visible(uuid, uuid, uuid) from public, anon, authenticated;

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
  if not public._retention_date_visible(p_opportunity_id, i.stage_visit_id, i.collector_id) then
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

-- The rows the caller is named to collect, for someone without Finance access. No amount. can_open says whether
-- they may already open the SOR; being named gives them no access to it.
create or replace function public.retention_mine()
returns table (
  opportunity_id uuid,
  sales_reference text,
  project_title text,
  release_date date,
  can_open boolean
)
language sql
stable
security definer
set search_path = public
as $$
  -- Answers for the caller only (get_employee_id).
  select w.opportunity_id, w.sales_reference, coalesce(nullif(btrim(w.project_title), ''), w.client_name),
         w.release_date, public.sor_access_level(w.opportunity_id) in ('full', 'participant')
    from public.employees e
   cross join lateral public.retention_open_work(e.id) w
   where e.id = public.get_employee_id() and e.is_deleted is not true
   order by w.release_date, w.sales_reference, w.opportunity_id;
$$;
revoke all on function public.retention_mine() from public, anon;
grant execute on function public.retention_mine() to authenticated;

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
  n record;
  c record;
  v_told integer := 0;
  v_failed integer := 0;
begin
  -- The caller is the scheduled job (or the service role): no client has EXECUTE.
  -- Each SOR with someone named is worked out on its own, so one that fails does not stop the others.
  for n in select r.opportunity_id from sor_retention r where r.collector_id is not null order by r.opportunity_id
  loop
    begin
      select i.opportunity_id, i.release_date, i.collector_id,
             case when v_today >= i.release_date then i.release_date + ((v_today - i.release_date) / 7) * 7
                  else i.release_date - 30 end as due_on,
             coalesce(nullif(o.sales_reference, ''), o.client_name) as name,
             coalesce(nullif(btrim(o.project_title), ''), o.client_name) as project
        into c
        from public._retention_items(n.opportunity_id) i
        join public.sales_opportunities o on o.id = i.opportunity_id
        join public.employees e on e.id = i.collector_id and e.is_deleted is not true
       where i.is_open and v_today >= i.release_date - 30;
      continue when not found;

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
      raise warning 'retention_daily: SOR % failed: % (%)', n.opportunity_id, sqlerrm, sqlstate;
    end;
  end loop;
  return jsonb_build_object('told', v_told, 'failed', v_failed);
end;
$$;
revoke all on function public.retention_daily(date) from public, anon, authenticated;
grant execute on function public.retention_daily(date) to service_role;

-- 8. Restoring a Flow version keeps the mark ------------------------------------------------

-- restore_flow_snapshot (copied from 20270107110000) now carries retention_release.
create or replace function public.restore_flow_snapshot(
  p_flow_id uuid,
  p_snapshot_id uuid
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_flow record;
  v_snapshot record;
  v_data jsonb;
  v_target_stage_ids uuid[];
  v_target_edge_ids uuid[];
  v_target_action_ids uuid[];
  v_target_condition_ids uuid[];
  v_target_field_ids uuid[];
  v_target_form_field_ids uuid[];
  v_target_follow_up_stage_ids uuid[];
  v_won_stage_id uuid;
  v_award_stage_id uuid;
  v_contract_stage_id uuid;
  v_blockers text[] := array[]::text[];
  v_rec record;
  v_elem jsonb;
begin
  -- #884: a signed-in employee must be a Super Admin or a Flow editor. RLS would
  -- refuse the writes below anyway; this says so plainly, before anything changes.
  -- With no signed-in user (the service role, or a direct database connection
  -- such as scripts/transfer-sales-flows.mjs) auth.role() is not
  -- 'authenticated', so operator tooling is not gated here.
  if auth.role() = 'authenticated' and not (is_super_admin() or can_edit_sales_flows()) then
    raise exception 'Only a Super Admin or a Flow editor can restore a Sales Flow.'
      using errcode = '42501';
  end if;
  -- Lock the Sales Flow row first (ADR 0013 / lock_sales_flow).
  select * into v_flow from sales_flows where id = p_flow_id for update;
  if not found then
    raise exception 'Sales Flow not found.';
  end if;
  if v_flow.state <> 'draft' then
    raise exception 'This Sales Flow is locked. Unlock it first, with a reason, to make changes.';
  end if;

  select * into v_snapshot from flow_snapshots where id = p_snapshot_id;
  if not found then
    raise exception 'That Flow Snapshot does not exist.';
  end if;
  if v_snapshot.flow_id <> p_flow_id then
    raise exception 'That Flow Snapshot does not belong to this flow.';
  end if;

  v_data := v_snapshot.snapshot_data;
  v_won_stage_id := nullif(v_data->>'wonStageId', '')::uuid;
  v_award_stage_id := nullif(v_data->>'awardStageId', '')::uuid;
  v_contract_stage_id := nullif(v_data->>'contractStageId', '')::uuid;

  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_stage_ids
  from jsonb_array_elements(coalesce(v_data->'stages', '[]'::jsonb)) as e;

  -- Refuse before writing anything if a live Stage the target drops is still
  -- referenced by an SOR. The foreign key sees soft-deleted SORs too, so they
  -- count, and the message says when they are the whole reason.
  for v_rec in
    select st.name as stage_name,
           count(*) as total,
           count(*) filter (where o.is_deleted is true) as soft_deleted
    from flow_stages st
    join sales_opportunities o on o.flow_stage_id = st.id
    where st.flow_id = p_flow_id
      and not (st.id = any(v_target_stage_ids))
    group by st.id, st.name
    order by st.name
  loop
    v_blockers := array_append(
      v_blockers,
      format(
        '"%s" is referenced by %s SOR%s%s',
        v_rec.stage_name,
        v_rec.total,
        case when v_rec.total = 1 then '' else 's' end,
        case
          when v_rec.soft_deleted = v_rec.total then format(' (all %s soft-deleted)', v_rec.total)
          when v_rec.soft_deleted > 0 then format(' (%s of them soft-deleted)', v_rec.soft_deleted)
          else ''
        end
      )
    );
  end loop;
  if array_length(v_blockers, 1) > 0 then
    raise exception 'This version cannot be restored yet: %. Move those deals to another Stage first.',
      array_to_string(v_blockers, '; ');
  end if;

  -- From here the draft is reshaped to match the target, keeping ids. Clear
  -- the Won Stage first so a dropped Stage that held it can be deleted.
  update sales_flows set won_stage_id = null, award_stage_id = null, contract_stage_id = null, updated_at = now() where id = p_flow_id;

  -- Two Stages can swap names. The one-name-per-flow index is checked row by
  -- row, so park every surviving Stage on a unique placeholder first.
  -- The one-flag-per-flow index is checked row by row too, so clear the flag here and set it from the target.
  update flow_stages set name = '__restore__' || id::text, buying_opens_here = false where flow_id = p_flow_id;

  -- Drop the Stages the target does not have. Their edges, conditions and
  -- actions go by cascade; the check above proved no SOR is referenced.
  delete from flow_stages
   where flow_id = p_flow_id
     and not (id = any(v_target_stage_ids));

  -- Upsert every target Stage under its original id.
  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'stages', '[]'::jsonb)) as e
  loop
    insert into flow_stages (
      id, flow_id, name, sort_order, is_terminal, terminal_outcome, buying_opens_here, pos_x, pos_y, color, bracket_label, created_at, updated_at, notify_on_enter
    )
    values (
      (v_elem->>'id')::uuid,
      p_flow_id,
      v_elem->>'name',
      coalesce((v_elem->>'sort_order')::int, 0),
      coalesce((v_elem->>'is_terminal')::boolean, false),
      case when coalesce((v_elem->>'is_terminal')::boolean, false) then nullif(v_elem->>'terminal_outcome', '') end,
      coalesce((v_elem->>'buying_opens_here')::boolean, false),
      coalesce((v_elem->>'pos_x')::int, 0),
      coalesce((v_elem->>'pos_y')::int, 0),
      nullif(v_elem->>'color', ''),
      nullif(v_elem->>'bracket_label', ''),
      coalesce((v_elem->>'created_at')::timestamptz, now()),
      now(),
      case when jsonb_typeof(v_elem->'notify_on_enter') = 'array' then v_elem->'notify_on_enter' else '[]'::jsonb end
    )
    on conflict (id) do update set
      name = excluded.name,
      sort_order = excluded.sort_order,
      is_terminal = excluded.is_terminal,
      terminal_outcome = excluded.terminal_outcome,
      buying_opens_here = excluded.buying_opens_here,
      pos_x = excluded.pos_x,
      pos_y = excluded.pos_y,
      color = excluded.color,
      bracket_label = excluded.bracket_label,
      notify_on_enter = case when jsonb_typeof(v_elem->'notify_on_enter') = 'array' then excluded.notify_on_enter else flow_stages.notify_on_enter end,
      updated_at = now();
  end loop;

  -- Moves.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_edge_ids
  from jsonb_array_elements(coalesce(v_data->'edges', '[]'::jsonb)) as e;

  delete from flow_edges
   where flow_id = p_flow_id
     and not (id = any(v_target_edge_ids));

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'edges', '[]'::jsonb)) as e
  loop
    insert into flow_edges (id, flow_id, from_stage_id, to_stage_id, created_at)
    values (
      (v_elem->>'id')::uuid,
      p_flow_id,
      (v_elem->>'from_stage_id')::uuid,
      (v_elem->>'to_stage_id')::uuid,
      coalesce((v_elem->>'created_at')::timestamptz, now())
    )
    on conflict (id) do update set
      from_stage_id = excluded.from_stage_id,
      to_stage_id = excluded.to_stage_id;
  end loop;

  -- Stage Actions.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_action_ids
  from jsonb_array_elements(coalesce(v_data->'actions', '[]'::jsonb)) as e;

  delete from flow_stage_actions
   where stage_id in (select id from flow_stages where flow_id = p_flow_id)
     and not (id = any(v_target_action_ids));

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'actions', '[]'::jsonb)) as e
  loop
    insert into flow_stage_actions (id, stage_id, kind, config, sort_order, archived_at, created_at, updated_at)
    values (
      (v_elem->>'id')::uuid,
      (v_elem->>'stage_id')::uuid,
      v_elem->>'kind',
      coalesce(v_elem->'config', '{}'::jsonb),
      coalesce((v_elem->>'sort_order')::int, 0),
      nullif(v_elem->>'archived_at', '')::timestamptz,
      coalesce((v_elem->>'created_at')::timestamptz, now()),
      now()
    )
    on conflict (id) do update set
      stage_id = excluded.stage_id,
      kind = excluded.kind,
      config = excluded.config,
      sort_order = excluded.sort_order,
      archived_at = excluded.archived_at,
      updated_at = now();
  end loop;

  -- Stage Conditions.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_condition_ids
  from jsonb_array_elements(coalesce(v_data->'conditions', '[]'::jsonb)) as e;

  delete from stage_conditions
   where stage_id in (select id from flow_stages where flow_id = p_flow_id)
     and not (id = any(v_target_condition_ids));

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'conditions', '[]'::jsonb)) as e
  loop
    insert into stage_conditions (id, stage_id, kind, label, is_required, sort_order, config, archived_at, created_at, updated_at)
    values (
      (v_elem->>'id')::uuid,
      (v_elem->>'stage_id')::uuid,
      v_elem->>'kind',
      v_elem->>'label',
      coalesce((v_elem->>'is_required')::boolean, true),
      coalesce((v_elem->>'sort_order')::int, 0),
      coalesce(v_elem->'config', '{}'::jsonb),
      nullif(v_elem->>'archived_at', '')::timestamptz,
      coalesce((v_elem->>'created_at')::timestamptz, now()),
      now()
    )
    on conflict (id) do update set
      stage_id = excluded.stage_id,
      kind = excluded.kind,
      label = excluded.label,
      is_required = excluded.is_required,
      sort_order = excluded.sort_order,
      config = excluded.config,
      archived_at = excluded.archived_at,
      updated_at = now();
  end loop;

  -- Stage Fields (#331). Values recorded against a field cascade from it, so
  -- a field the target lacks is archived, not deleted: the SOR data stays.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_field_ids
  from jsonb_array_elements(coalesce(v_data->'stageFields', '[]'::jsonb)) as e;

  update flow_stage_fields
     set archived_at = now(), updated_at = now()
   where stage_id in (select id from flow_stages where flow_id = p_flow_id)
     and not (id = any(v_target_field_ids))
     and archived_at is null;

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'stageFields', '[]'::jsonb)) as e
  loop
    insert into flow_stage_fields (
      id, stage_id, label, help, source, sor_field, field_type, options, is_required, sort_order, archived_at, created_at, updated_at, show_when, show_on_calendar, retention_release
    )
    values (
      (v_elem->>'id')::uuid,
      (v_elem->>'stage_id')::uuid,
      v_elem->>'label',
      nullif(v_elem->>'help', ''),
      v_elem->>'source',
      nullif(v_elem->>'sor_field', ''),
      v_elem->>'field_type',
      coalesce(v_elem->'options', '[]'::jsonb),
      coalesce((v_elem->>'is_required')::boolean, true),
      coalesce((v_elem->>'sort_order')::int, 0),
      nullif(v_elem->>'archived_at', '')::timestamptz,
      coalesce((v_elem->>'created_at')::timestamptz, now()),
      now(),
      case when jsonb_typeof(v_elem->'show_when') = 'object' then v_elem->'show_when' end,
      coalesce((v_elem->>'show_on_calendar')::boolean, false),
      coalesce((v_elem->>'retention_release')::boolean, false)
    )
    on conflict (id) do update set
      stage_id = excluded.stage_id,
      label = excluded.label,
      help = excluded.help,
      source = excluded.source,
      sor_field = excluded.sor_field,
      field_type = excluded.field_type,
      options = excluded.options,
      is_required = excluded.is_required,
      sort_order = excluded.sort_order,
      archived_at = excluded.archived_at,
      show_when = excluded.show_when,
      show_on_calendar = excluded.show_on_calendar,
      -- A snapshot from before this column keeps the field's value, while the field is still a custom date.
      retention_release = case
        when v_elem ? 'retention_release' then excluded.retention_release
        else flow_stage_fields.retention_release and excluded.source = 'custom' and excluded.field_type = 'date'
      end,
      updated_at = now();
  end loop;

  -- Registration form fields: same archive-don't-delete rule (sor_form_values).
  -- A 'default' row is unique per (flow, default_key). When the draft already
  -- has one for a key the target customizes, under a different id, that row
  -- is updated in place (keeping its id and its values) rather than replaced.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_form_field_ids
  from jsonb_array_elements(coalesce(v_data->'formFields', '[]'::jsonb)) as e;

  update flow_form_fields
     set archived_at = now(), updated_at = now()
   where flow_id = p_flow_id
     and not (id = any(v_target_form_field_ids))
     and not (
       source = 'default'
       and default_key in (
         select e->>'default_key'
         from jsonb_array_elements(coalesce(v_data->'formFields', '[]'::jsonb)) as e
         where e->>'source' = 'default'
       )
     )
     and archived_at is null;

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'formFields', '[]'::jsonb)) as e
  loop
    if v_elem->>'source' = 'default' then
      update flow_form_fields set
        label = nullif(v_elem->>'label', ''),
        help = nullif(v_elem->>'help', ''),
        field_type = nullif(v_elem->>'field_type', ''),
        options = coalesce(v_elem->'options', '[]'::jsonb),
        is_required = (v_elem->>'is_required')::boolean,
        is_hidden = coalesce((v_elem->>'is_hidden')::boolean, false),
        sort_order = coalesce((v_elem->>'sort_order')::int, 0),
        archived_at = nullif(v_elem->>'archived_at', '')::timestamptz,
        updated_at = now()
      where flow_id = p_flow_id
        and source = 'default'
        and default_key = v_elem->>'default_key'
        and id <> (v_elem->>'id')::uuid;
      if found then
        continue;
      end if;
    end if;

    insert into flow_form_fields (
      id, flow_id, source, default_key, label, help, field_type, options, is_required, is_hidden, sort_order, archived_at, created_at, updated_at
    )
    values (
      (v_elem->>'id')::uuid,
      p_flow_id,
      v_elem->>'source',
      nullif(v_elem->>'default_key', ''),
      nullif(v_elem->>'label', ''),
      nullif(v_elem->>'help', ''),
      nullif(v_elem->>'field_type', ''),
      coalesce(v_elem->'options', '[]'::jsonb),
      (v_elem->>'is_required')::boolean,
      coalesce((v_elem->>'is_hidden')::boolean, false),
      coalesce((v_elem->>'sort_order')::int, 0),
      nullif(v_elem->>'archived_at', '')::timestamptz,
      coalesce((v_elem->>'created_at')::timestamptz, now()),
      now()
    )
    on conflict (id) do update set
      source = excluded.source,
      default_key = excluded.default_key,
      label = excluded.label,
      help = excluded.help,
      field_type = excluded.field_type,
      options = excluded.options,
      is_required = excluded.is_required,
      is_hidden = excluded.is_hidden,
      sort_order = excluded.sort_order,
      archived_at = excluded.archived_at,
      updated_at = now();
  end loop;

  -- Follow-up Cadence: one row per Stage, carried in the snapshot keyed by
  -- its Stage id (`id` = stage_id), in followUpService's camelCase shape
  -- (everyDays, proofRequired). Nothing hangs off it, so plain replace.
  select coalesce(array_agg((e->>'id')::uuid), array[]::uuid[])
    into v_target_follow_up_stage_ids
  from jsonb_array_elements(coalesce(v_data->'followUps', '[]'::jsonb)) as e;

  delete from flow_stage_follow_ups
   where stage_id in (select id from flow_stages where flow_id = p_flow_id)
     and not (stage_id = any(v_target_follow_up_stage_ids));

  for v_elem in select e from jsonb_array_elements(coalesce(v_data->'followUps', '[]'::jsonb)) as e
  loop
    insert into flow_stage_follow_ups (stage_id, enabled, every_days, recipients, proof_required, created_at, updated_at)
    values (
      (v_elem->>'id')::uuid,
      coalesce((v_elem->>'enabled')::boolean, false),
      nullif(coalesce(v_elem->>'everyDays', v_elem->>'every_days'), '')::int,
      coalesce(v_elem->'recipients', '[{"type":"role","role":"deal_owner"}]'::jsonb),
      coalesce(coalesce(v_elem->>'proofRequired', v_elem->>'proof_required')::boolean, true),
      coalesce(coalesce(v_elem->>'createdAt', v_elem->>'created_at')::timestamptz, now()),
      now()
    )
    on conflict (stage_id) do update set
      enabled = excluded.enabled,
      every_days = excluded.every_days,
      recipients = excluded.recipients,
      proof_required = excluded.proof_required,
      updated_at = now();
  end loop;

  -- Access configuration (snapshot `access`) is deliberately NOT restored:
  -- who sees a flow's SORs is set per environment, and the release transfer
  -- (#331) must land Government and Outright with no flow_access_settings.

  update sales_flows
     set won_stage_id = v_won_stage_id,
         award_stage_id = v_award_stage_id,
         contract_stage_id = v_contract_stage_id,
         updated_at = now()
   where id = p_flow_id
  returning * into v_flow;

  return json_build_object('flow', row_to_json(v_flow), 'version', v_snapshot.version);
end;
$$;

grant execute on function public.restore_flow_snapshot(uuid, uuid) to authenticated;

create extension if not exists pg_cron with schema extensions;
select cron.unschedule(jobname) from cron.job where jobname = 'retention-daily';
-- 16:10 UTC is 00:10 in Manila.
select cron.schedule('retention-daily', '10 16 * * *', $$select public.retention_daily();$$);

notify pgrst, 'reload schema';
