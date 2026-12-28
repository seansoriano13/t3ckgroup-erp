-- Company holidays (idea 7 of the Dec 22 review): one list HR keeps, read by leave filing and the Calendar.
--
-- Before this, a leave range skipped weekends only, so a holiday inside it had to be taken out by hand, and
-- the Calendar showed no holidays at all. HR's memo 2026-37 (Dec 5, 2026) gives the 2027 list, loaded below.
--
--   kind REGULAR              a paid day off
--   kind SPECIAL_NON_WORKING  office closed, no work no pay
--   kind SPECIAL_WORKING      shown on the Calendar, but a normal work day
--   region                    empty for the whole company; a place name for a regional holiday, which the
--                             leave form does not skip (the app does not know who works where)
--
-- Everyone signed in reads the list. HR and Super Admin change it (can_manage_activity_settings).
-- calendar_entries gains a HOLIDAY branch; its body is otherwise the one in 20270119090000_1840.
--
-- Safe to run twice.

create table if not exists public.company_holidays (
  id uuid primary key default gen_random_uuid(),
  holiday_date date not null,
  name text not null check (btrim(name) <> ''),
  kind text not null default 'REGULAR' check (kind in ('REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING')),
  region text check (region is null or btrim(region) <> ''),
  created_by uuid references public.employees(id) default public.get_employee_id(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists company_holidays_one_per_day_and_place
  on public.company_holidays (holiday_date, (coalesce(region, '')));

alter table public.company_holidays enable row level security;

drop policy if exists "Signed-in people read company holidays" on public.company_holidays;
create policy "Signed-in people read company holidays" on public.company_holidays
  for select to authenticated using (true);

drop policy if exists "HR and Super Admin add company holidays" on public.company_holidays;
create policy "HR and Super Admin add company holidays" on public.company_holidays
  for insert to authenticated with check (public.can_manage_activity_settings());

drop policy if exists "HR and Super Admin change company holidays" on public.company_holidays;
create policy "HR and Super Admin change company holidays" on public.company_holidays
  for update to authenticated
  using (public.can_manage_activity_settings())
  with check (public.can_manage_activity_settings());

drop policy if exists "HR and Super Admin remove company holidays" on public.company_holidays;
create policy "HR and Super Admin remove company holidays" on public.company_holidays
  for delete to authenticated using (public.can_manage_activity_settings());

revoke all on public.company_holidays from anon;
grant select, insert, update, delete on public.company_holidays to authenticated;

-- 2027, from HR's memo 2026-37. A row already there (same day and place) is left as HR set it.
insert into public.company_holidays (holiday_date, name, kind, region, created_by) values
  ('2027-01-01', 'New Year''s Day', 'REGULAR', null, null),
  ('2027-03-25', 'Maundy Thursday', 'REGULAR', null, null),
  ('2027-03-26', 'Good Friday', 'REGULAR', null, null),
  ('2027-04-09', 'Araw ng Kagitingan', 'REGULAR', null, null),
  ('2027-05-01', 'Labor Day', 'REGULAR', null, null),
  ('2027-06-12', 'Independence Day', 'REGULAR', null, null),
  ('2027-08-30', 'National Heroes Day', 'REGULAR', null, null),
  ('2027-11-30', 'Bonifacio Day', 'REGULAR', null, null),
  ('2027-12-25', 'Christmas Day', 'REGULAR', null, null),
  ('2027-12-30', 'Rizal Day', 'REGULAR', null, null),
  ('2027-02-06', 'Chinese New Year', 'SPECIAL_NON_WORKING', null, null),
  ('2027-03-27', 'Black Saturday', 'SPECIAL_NON_WORKING', null, null),
  ('2027-08-21', 'Ninoy Aquino Day', 'SPECIAL_NON_WORKING', null, null),
  ('2027-11-01', 'All Saints Day', 'SPECIAL_NON_WORKING', null, null),
  ('2027-11-02', 'All Souls Day', 'SPECIAL_NON_WORKING', null, null),
  ('2027-12-08', 'Feast of the Immaculate Conception of Mary', 'SPECIAL_NON_WORKING', null, null),
  ('2027-12-24', 'Christmas Eve', 'SPECIAL_NON_WORKING', null, null),
  ('2027-12-31', 'Last Day of the Year', 'SPECIAL_NON_WORKING', null, null),
  ('2027-02-25', 'EDSA People Power Revolution Anniversary', 'SPECIAL_WORKING', null, null),
  ('2027-06-15', 'CDO Charter Day', 'SPECIAL_NON_WORKING', 'Cagayan de Oro City', null),
  ('2027-08-28', 'CDO Feast Day', 'SPECIAL_NON_WORKING', 'Cagayan de Oro City', null),
  ('2027-03-04', 'Balayong Festival', 'SPECIAL_NON_WORKING', 'Palawan', null),
  ('2027-06-23', 'Palawan Day', 'SPECIAL_NON_WORKING', 'Palawan', null),
  ('2027-11-11', 'Subaraw Festival', 'SPECIAL_NON_WORKING', 'Palawan', null),
  ('2027-03-16', 'Blood Compact Day', 'SPECIAL_NON_WORKING', 'Tagbilaran', null),
  ('2027-07-01', 'Tagbilaran Charter Day', 'SPECIAL_NON_WORKING', 'Tagbilaran', null),
  ('2027-07-22', 'Bohol Day', 'SPECIAL_NON_WORKING', 'Tagbilaran', null),
  ('2027-11-04', 'President Carlos P. Garcia Day', 'SPECIAL_NON_WORKING', 'Tagbilaran', null)
on conflict (holiday_date, (coalesce(region, ''))) do nothing;

CREATE OR REPLACE FUNCTION public.calendar_entries(p_from date, p_to date, p_include_pending boolean DEFAULT false)
 RETURNS TABLE(kind text, id uuid, group_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, all_day boolean, manila_date date, employee jsonb, status text, hours numeric, venue text, title text, details jsonb)
 LANGUAGE sql
 STABLE SECURITY INVOKER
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
  ) q
  order by q.manila_date, q.starts_at, q.id;
$function$;

revoke all on function public.calendar_entries(date, date, boolean) from public, anon;
grant execute on function public.calendar_entries(date, date, boolean) to authenticated;

