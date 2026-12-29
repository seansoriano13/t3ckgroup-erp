-- Expected arrival on every IPAS (#2004, spec #2002).
-- The day we expect the goods, every change to it, a notice to the Warehouse the day before,
-- a late notice to Purchasing once per date, a Calendar entry and the day on the SOR.

-- 1. The day -------------------------------------------------------------------

alter table public.ipas add column if not exists expected_on date;
-- The Manila day someone pressed Skip: the question waits until the next day.
alter table public.ipas add column if not exists expected_skipped_on date;

create table if not exists public.ipas_expected_arrivals (
  id uuid primary key default gen_random_uuid(),
  ipas_id uuid not null references public.ipas(id) on delete cascade,
  old_on date,
  new_on date not null,
  reason text,
  changed_by uuid references public.employees(id),
  changed_at timestamptz not null default now()
);
create index if not exists ipas_expected_arrivals_ipas_id_idx on public.ipas_expected_arrivals (ipas_id, changed_at);
create index if not exists ipas_expected_arrivals_changed_by_idx on public.ipas_expected_arrivals (changed_by);

alter table public.ipas_expected_arrivals enable row level security;
revoke all on public.ipas_expected_arrivals from public, anon, authenticated;
grant select on public.ipas_expected_arrivals to authenticated;
drop policy if exists "ipas_expected_arrivals_read" on public.ipas_expected_arrivals;
create policy "ipas_expected_arrivals_read" on public.ipas_expected_arrivals
  for select to authenticated using ((select public.ipas_can_read()));

-- One notice per IPAS, kind and date, however often the job runs.
create table if not exists public.ipas_arrival_notices (
  ipas_id uuid not null references public.ipas(id) on delete cascade,
  kind text not null check (kind in ('day_before', 'late')),
  on_date date not null,
  sent_at timestamptz not null default now(),
  primary key (ipas_id, kind, on_date)
);
alter table public.ipas_arrival_notices enable row level security;
revoke all on public.ipas_arrival_notices from public, anon, authenticated;

-- 2. Helpers -------------------------------------------------------------------

-- Delivered, or past it. On For Payment the goods step under it says where the order is.
create or replace function public._ipas_has_arrived(p_status text, p_before text, p_delivered_on date)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_delivered_on is not null
      or coalesce(case when p_status = 'for_payment' then p_before else p_status end, '') in ('delivered', 'done');
$$;
revoke all on function public._ipas_has_arrived(text, text, date) from public, anon;
grant execute on function public._ipas_has_arrived(text, text, date) to authenticated, service_role;

-- Sends one notice, unless that IPAS, kind and date already had it.
--   day_before: the Transmittal Warehouse list, those of them who can open an IPAS
--               (nobody there: the Logistics right).
--   late:       whoever raised it, if they still have Purchasing access; else everyone who does.
create or replace function public._ipas_arrival_send(p_ipas_id uuid, p_kind text, p_on date)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
declare
  v_ipas public.ipas;
  v_to uuid[];
  v_name text;
  v_count integer;
begin
  select * into v_ipas from public.ipas where id = p_ipas_id;

  if p_kind = 'day_before' then
    select array_agg(distinct l.employee_id) into v_to
      from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = 'transmittal_warehouse'
       and not coalesce(e.is_deleted, false)
       -- The same people ipas_can_read() lets in.
       and (
         exists (select 1 from public._access_held h
                  where h.employee_id = e.id
                    and (h.right_key in ('purchasing', 'finance')
                         or (h.level = 'full' and h.right_key in ('logistics', 'super_admin'))))
         or exists (select 1 from public.ipas_signer_lists o
                     where o.employee_id = e.id
                       and o.list_key not in ('payers', 'request_approvers', 'commission_management',
                                              'commission_final_approvers', 'accreditation_approvers')
                       and o.list_key not like 'transmittal\_%' escape '\')
       );
    if v_to is null then
      select array_agg(distinct h.employee_id) into v_to
        from public._access_held h where h.right_key = 'logistics' and h.level = 'full';
    end if;
  else
    select array[e.id] into v_to
      from public.employees e
     where e.id = v_ipas.created_by
       and not coalesce(e.is_deleted, false)
       and public._employee_has_purchasing_access(e.id);
    if v_to is null then
      select array_agg(distinct h.employee_id) into v_to
        from public._access_held h where h.right_key = 'purchasing' and h.level = 'full';
    end if;
  end if;

  -- Nobody to tell yet: leave it unlogged, so a later run can send it.
  if v_to is null then
    return false;
  end if;

  insert into public.ipas_arrival_notices (ipas_id, kind, on_date)
  values (p_ipas_id, p_kind, p_on)
  on conflict do nothing;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    return false;
  end if;

  v_name := v_ipas.number || coalesce(' (' || nullif(btrim(v_ipas.odoo_copy #>> '{supplier,name}'), '') || ')', '');

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r, null,
         case when p_kind = 'day_before' then 'IPAS_ARRIVAL_TOMORROW' else 'IPAS_ARRIVAL_LATE' end,
         case when p_kind = 'day_before' then 'Delivery expected tomorrow' else 'Delivery past its date' end,
         case when p_kind = 'day_before'
              then format('%s is expected tomorrow, %s.', v_name, to_char(p_on, 'FMMon FMDD'))
              else format('%s was expected on %s and isn''t Delivered. Give a new date and the reason.',
                          v_name, to_char(p_on, 'FMMon FMDD'))
         end,
         p_ipas_id::text
    from unnest(v_to) as r;

  return true;
end;
$$;
revoke all on function public._ipas_arrival_send(uuid, text, date) from public, anon, authenticated;

-- 3. Setting and skipping ------------------------------------------------------

create or replace function public.ipas_set_expected_arrival(p_ipas_id uuid, p_date date, p_reason text default null)
returns public.ipas
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_status_writer('ipas_set_expected_arrival');
  v_row public.ipas;
  v_old date;
  v_reason text := nullif(btrim(p_reason), '');
  v_today date := public._ipas_today();
begin
  v_row := public._ipas_lock_open('ipas_set_expected_arrival', p_ipas_id);
  if public._ipas_has_arrived(v_row.status, v_row.status_before_payment, v_row.delivered_on) then
    raise exception 'ipas_set_expected_arrival: % is already delivered', v_row.number using errcode = '22023';
  end if;
  if p_date is null then
    raise exception 'ipas_set_expected_arrival: pick the day you expect it' using errcode = '22023';
  end if;
  v_old := v_row.expected_on;
  if v_old is not distinct from p_date then
    return v_row;
  end if;
  if p_date < v_today then
    raise exception 'ipas_set_expected_arrival: the expected day cannot be before today' using errcode = '22023';
  end if;
  if p_date > (v_today + interval '2 years')::date then
    raise exception 'ipas_set_expected_arrival: the expected day cannot be more than two years away' using errcode = '22023';
  end if;
  if v_old is not null and v_reason is null then
    raise exception 'ipas_set_expected_arrival: give a reason for changing the date' using errcode = '22023';
  end if;
  if length(v_reason) > 500 then
    raise exception 'ipas_set_expected_arrival: keep the reason to 500 characters' using errcode = '22023';
  end if;

  update public.ipas set expected_on = p_date, expected_skipped_on = null
   where id = v_row.id returning * into v_row;

  insert into public.ipas_expected_arrivals (ipas_id, old_on, new_on, reason, changed_by)
  values (v_row.id, v_old, p_date, v_reason, v_actor);

  perform public._ipas_write_event(v_row.id, v_actor, 'expected_arrival_set', jsonb_build_object(
    'from', v_old, 'to', p_date, 'reason', v_reason
  ));

  -- Typed the day before, after the morning job ran: the Warehouse still hears today.
  if p_date = v_today + 1 then
    perform public._ipas_arrival_send(v_row.id, 'day_before', p_date);
  end if;

  return v_row;
end;
$$;

create or replace function public.ipas_skip_expected_arrival(p_ipas_id uuid)
returns public.ipas
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_status_writer('ipas_skip_expected_arrival');
  v_row public.ipas;
  v_today date := public._ipas_today();
begin
  v_row := public._ipas_lock_open('ipas_skip_expected_arrival', p_ipas_id);
  if public._ipas_has_arrived(v_row.status, v_row.status_before_payment, v_row.delivered_on) then
    raise exception 'ipas_skip_expected_arrival: % is already delivered', v_row.number using errcode = '22023';
  end if;
  if v_row.expected_on >= v_today then
    raise exception 'ipas_skip_expected_arrival: % already has a date', v_row.number using errcode = '22023';
  end if;
  if v_row.expected_skipped_on = v_today then
    return v_row;
  end if;

  update public.ipas set expected_skipped_on = v_today where id = v_row.id returning * into v_row;

  perform public._ipas_write_event(v_row.id, v_actor, 'expected_arrival_skipped', jsonb_build_object(
    'date', v_row.expected_on
  ));

  return v_row;
end;
$$;

revoke all on function public.ipas_set_expected_arrival(uuid, date, text) from public, anon;
grant execute on function public.ipas_set_expected_arrival(uuid, date, text) to authenticated, service_role;
revoke all on function public.ipas_skip_expected_arrival(uuid) from public, anon;
grant execute on function public.ipas_skip_expected_arrival(uuid) to authenticated, service_role;

-- 4. The daily job -------------------------------------------------------------

-- Manila dates. Open, not yet delivered IPAS only. Safe to run twice: the log holds what was sent.
create or replace function public.ipas_arrivals_daily(p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers and the daily job).
declare
  v_today date := coalesce(p_today, (now() at time zone 'Asia/Manila')::date);
  v_row record;
  v_before integer := 0;
  v_late integer := 0;
begin
  for v_row in
    select i.id, i.expected_on
      from public.ipas i
     where i.state = 'open'
       and i.expected_on is not null
       and (i.expected_on = v_today + 1 or i.expected_on < v_today)
       and not public._ipas_has_arrived(i.status, i.status_before_payment, i.delivered_on)
     order by i.number
  loop
    if v_row.expected_on < v_today then
      if public._ipas_arrival_send(v_row.id, 'late', v_row.expected_on) then
        v_late := v_late + 1;
      end if;
    elsif public._ipas_arrival_send(v_row.id, 'day_before', v_row.expected_on) then
      v_before := v_before + 1;
    end if;
  end loop;

  return jsonb_build_object('day_before', v_before, 'late', v_late);
end;
$$;
revoke all on function public.ipas_arrivals_daily(date) from public, anon, authenticated;
grant execute on function public.ipas_arrivals_daily(date) to service_role;

create extension if not exists pg_cron with schema extensions;

select cron.unschedule(jobname) from cron.job where jobname = 'ipas-arrivals-daily';

-- 22:17 UTC is 06:17 in Manila.
select cron.schedule('ipas-arrivals-daily', '17 22 * * *', $$select public.ipas_arrivals_daily();$$);

-- 5. The SOR's IPAS summaries: the expected day, last ---------------------------

drop function if exists public.ipas_summaries_for_sor(uuid);
CREATE OR REPLACE FUNCTION public.ipas_summaries_for_sor(p_opportunity_id uuid)
 RETURNS TABLE(ipas_id uuid, number text, po_number text, supplier text, purpose text, state text, computation_status text, signoffs jsonb, landed_cost_total_php numeric, landed_cost_mark text, status text, status_reached_on date, on_hold boolean, direct_delivery boolean, compliance jsonb, expected_on date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    i.id,
    i.number,
    i.po_number,
    nullif(btrim(i.odoo_copy #>> '{supplier,name}'), ''),
    i.purpose,
    i.state,
    i.computation_status,
    jsonb_build_object(
      '1', jsonb_build_object(
        'prepared', '1:prepared' = any (lv.live),
        'approved', '1:approved' = any (lv.live)
      ),
      '3', jsonb_build_object(
        'prepared', '3:prepared' = any (lv.live),
        'approved', '3:approved' = any (lv.live)
      ),
      '6', jsonb_build_object(
        'prepared', '6:prepared' = any (lv.live),
        'approved', '6:approved' = any (lv.live)
      ),
      '7', jsonb_build_object(
        'received', '7:received' = any (lv.live),
        'noted', '7:noted' = any (lv.live),
        'checked', '7:checked' = any (lv.live),
        'approved', '7:approved' = any (lv.live)
      )
    ),
    lcost.total,
    lcost.mark,
    i.status,
    (select st.reached_on from public.ipas_status_steps st where st.ipas_id = i.id and st.step = i.status),
    coalesce(i.on_hold, false),
    coalesce(i.direct_delivery, false),
    -- #1251: null on an IPAS that does not ask; else the answer and each kind with its done day (no note).
    case when i.compliance_asked then
      jsonb_build_object(
        'needed', i.compliance_needed,
        'kinds', coalesce((
          select jsonb_agg(
                   jsonb_build_object('id', r.id, 'kind_id', r.kind_id, 'label', o.label, 'done_on', r.done_on)
                   order by o.sort, o.label)
            from public.ipas_compliance_requirements r
            join public.ipas_options o on o.id = r.kind_id
           where r.ipas_id = i.id
        ), '[]'::jsonb)
      )
    end,
    -- #2004: none once it has arrived.
    case when not public._ipas_has_arrived(i.status, i.status_before_payment, i.delivered_on) then i.expected_on end
  from public.ipas i
  cross join lateral (
    select coalesce(array_agg(so.section::text || ':' || so.role), '{}'::text[]) as live
    from public.ipas_signoffs so
    where so.ipas_id = i.id and so.cleared_at is null
  ) lv
  -- #283: the IPAS's Landed Cost total and mark, for cost-tier readers only.
  cross join lateral (
    select
      case when bool_or(l.mark = 'unavailable') then null else sum(l.total_php) end as total,
      case when count(*) = 0 then null
           when bool_or(l.mark = 'unavailable') then 'unavailable'
           when bool_and(l.mark = 'final') then 'final'
           else 'provisional' end as mark
    from public.ipas_line_landed_costs(i.id) l
    where public.costing_can_read_cost(p_opportunity_id)
  ) lcost
  where (select public.sor_access_level(p_opportunity_id)) = 'full'
    and i.purpose = 'project'
    and exists (
      select 1 from public.ipas_sors s
      where s.ipas_id = i.id and s.opportunity_id = p_opportunity_id
    )
  order by
    case i.state when 'open' then 0 when 'filed' then 1 else 2 end,
    i.number;
$function$
;
revoke all on function public.ipas_summaries_for_sor(uuid) from public, anon;
grant execute on function public.ipas_summaries_for_sor(uuid) to authenticated, service_role;

-- 6. The Calendar ---------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.calendar_entries(p_from date, p_to date, p_include_pending boolean DEFAULT false)
 RETURNS TABLE(kind text, id uuid, group_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, all_day boolean, manila_date date, employee jsonb, status text, hours numeric, venue text, title text, details jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select q.* from (
    select r.* from public.calendar_record_entries(p_from, p_to, p_include_pending) r

    union all

    -- ---- GROUP_TASK_DUE: the Due Date of a Group Task the caller can open (#1840) ----
    -- One all-day row on the Due Date's Manila day. On hold and cancelled tasks give none; a finished one
    -- stays. `mine` says the caller is a member, the creator or the Evaluator: the screen holds the others
    -- back behind a switch. Not the GROUP_TASK Activity type, which is a `MEETING` row filed by hand.
    select
      'GROUP_TASK_DUE'::text,
      ct.id,
      ct.id,
      ct.due_date,
      ct.due_date,
      true,
      (ct.due_date at time zone 'Asia/Manila')::date,
      null::jsonb,
      'APPROVED'::text,
      null::numeric,
      null::text,
      ct.title,
      jsonb_build_object(
        'task_status', ct.status,
        'mine', coalesce(ct.created_by = me.id, false)
                or coalesce(ct.evaluator_id = me.id, false)
                or ct.id in (select public.my_committee_task_ids()),
        'members', coalesce((
          select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'department', e.department) order by e.name, e.id)
            from public.employees e
           where e.id in (select m.employee_id from public.committee_task_members m where m.committee_task_id = ct.id)
        ), '[]'::jsonb)
      )
    from public.committee_tasks ct
    cross join (select public.get_employee_id() as id) me
    where me.id is not null
      and ct.due_date is not null
      and ct.status not in ('ON_HOLD', 'CANCELLED')
      and (ct.due_date at time zone 'Asia/Manila')::date between p_from and p_to

    union all

    -- ---- HOLIDAY: a company holiday from Settings > HR & Schedule (company_holidays) ----
    -- One all-day row on its day, for every signed-in employee. A regional holiday says its place.
    select
      'HOLIDAY'::text,
      h.id,
      h.id,
      (h.holiday_date::timestamp at time zone 'Asia/Manila'),
      ((h.holiday_date + 1)::timestamp at time zone 'Asia/Manila') - interval '1 second',
      true,
      h.holiday_date,
      null::jsonb,
      'APPROVED'::text,
      null::numeric,
      null::text,
      h.name || case when h.region is not null then ' (' || h.region || ')' else '' end,
      jsonb_build_object('holiday_kind', h.kind, 'region', h.region, 'name', h.name)
    from public.company_holidays h
    where h.holiday_date between p_from and p_to

    union all

    -- ---- IPAS_ARRIVAL: the day an open IPAS is expected (#2004) ----
    -- This function runs as the caller, so the IPAS read policy decides who sees one. No amounts.
    select
      'IPAS_ARRIVAL'::text,
      i.id,
      i.id,
      (i.expected_on::timestamp at time zone 'Asia/Manila'),
      ((i.expected_on + 1)::timestamp at time zone 'Asia/Manila') - interval '1 second',
      true,
      i.expected_on,
      null::jsonb,
      'APPROVED'::text,
      null::numeric,
      null::text,
      i.number || coalesce(' · ' || nullif(btrim(i.odoo_copy #>> '{supplier,name}'), ''), ''),
      jsonb_build_object('number', i.number, 'po_number', i.po_number,
                         'supplier', nullif(btrim(i.odoo_copy #>> '{supplier,name}'), ''))
    from public.ipas i
    where i.state = 'open'
      and i.expected_on between p_from and p_to
      and not public._ipas_has_arrived(i.status, i.status_before_payment, i.delivered_on)
  ) q
  order by q.manila_date, q.starts_at, q.id;
$function$
;
