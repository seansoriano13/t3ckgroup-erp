-- 20270130210000_1910_negligence_cut.sql
-- #1910 (spec #1898): a decided Negligence Case lowers the commission of the person at fault, on that SOR only.
--
-- BEFORE THE SOR IS PAID the cut is a step of the chain of #1908, after the sales target and before a typed
-- Commission Adjustment: one step per decided case, in the order they were decided, each from what is left. It
-- reaches the shares of the case's Commission Department on that SOR: those of the person named, or every one of
-- them for a case on the whole department, also of someone who was not named when it was filed. The percentage is
-- that department's rate for the level that was decided. Nobody else's amount moves; what is cut stays with the
-- company. A case that is not decided yet, or a rate that is needed and not typed, holds up the final approval.
--
-- AFTER IT WAS PAID (its release is Approved or Released) the copy of that release never changes. The case leaves
-- one row per person in commission_negligence_charges, with what they were paid there for those shares. Its amount
-- is worked out live (a case decided later takes from what the ones before it left) until the next release that
-- pays this person anything is approved. That one takes it off their total there, after every percentage and after
-- the Regular rule, down to zero; the rest is dropped. Someone no later release pays is charged nothing. It is not
-- a cut of a share, so it is not in the figures of a line: it sits beside the lines, per person and release.
--   Over a release: the pools = released + kept by the company + not assigned + rounding, and the charges are in "kept".
--
-- THE START: a case lowers something only where both the day of the fault and the start of the release's Commission
-- Cycle are on or after _commission_cuts_start(), the same for the cut on its SOR and for the release that takes a
-- charge. So a fault after that day on an SOR paid from a release of an earlier cycle cuts nothing there, whenever the
-- case is decided: it leaves a charge, and the person's next release that has cuts takes it.
--
-- WHO DECIDES (#1909): the level that is decided says who has to agree, not the one it was filed at. The first Final
-- Approver alone may lower or dismiss a case filed as Critical; the second joins when it is decided as Critical.
--
-- WHAT IS FIXED by _commission_release_finalise: the cases and rates used (cut_inputs.negligence), the cuts in the
-- lines, and the charges it took with their percentage and amounts. A case or a rate that changes the cuts or the
-- charges of a Draft clears a first yes given before it, as #1908 does for the KPI Score.
--
-- WHO SEES IT: the cut of a share goes to whoever sees that share. A charge goes to the person and the full view,
-- and in the case itself also to the head of that department on that SOR. HR reads what a case did, without
-- amounts. No department total moves: they are before cuts.
--
-- No percentage is here: a Super Admin types the rates on the Formula tab. Safe to run twice. The helpers (a
-- leading _) check no caller and are granted to nobody: only the commission functions call them.

-- Settings and charges. -------------------------------------------------------------------------------------

create table if not exists public.commission_negligence_rates (
  department_id uuid not null references public.commission_departments (id) on delete cascade,
  level text not null check (level in ('minor', 'moderate', 'major', 'critical')),
  percent numeric(5, 2) not null check (percent between 0 and 100),
  primary key (department_id, level)
);
comment on table public.commission_negligence_rates is
  'What a decided Negligence Case takes off a share (#1910), per Commission Department and level. Typed on the Formula tab; a level that is not typed has no row.';
alter table public.commission_negligence_rates enable row level security;
revoke all on public.commission_negligence_rates from public, anon, authenticated;
grant select on public.commission_negligence_rates to authenticated;
drop policy if exists commission_negligence_rates_read on public.commission_negligence_rates;
create policy commission_negligence_rates_read on public.commission_negligence_rates for select to authenticated using (true);

create table if not exists public.commission_negligence_charges (
  case_id uuid not null references public.commission_negligence_cases (id) on delete cascade,
  employee_id uuid not null references public.employees (id),
  paid_release_id uuid not null references public.commission_releases (id) on delete cascade,
  -- Exact, as the shares are kept: the person's shares in the case's department on that SOR, after every cut.
  paid numeric not null check (paid > 0),
  created_at timestamptz not null default now(),
  -- Null until a later release takes it. taken is what there was to take from; the rest of the amount is dropped.
  release_id uuid references public.commission_releases (id) on delete cascade,
  percent numeric(5, 2),
  amount numeric(14, 2),
  taken numeric(14, 2),
  primary key (case_id, employee_id),
  constraint commission_negligence_charges_taken check (num_nonnulls(release_id, percent, amount, taken) in (0, 4) and taken between 0 and amount)
);
create index if not exists commission_negligence_charges_employee_idx on public.commission_negligence_charges (employee_id);
create index if not exists commission_negligence_charges_release_idx on public.commission_negligence_charges (release_id);
comment on table public.commission_negligence_charges is
  'A Negligence Case decided after the SOR was paid (#1910): what each person was paid there, and what their next release took. Reached only through functions.';
alter table public.commission_negligence_charges enable row level security;
revoke all on public.commission_negligence_charges from public, anon, authenticated;

-- Every subject of #1898, in each file that sets this list: running one file again never takes a later one's away.
alter table public.commission_change_log drop constraint if exists commission_change_log_subject_check;
alter table public.commission_change_log add constraint commission_change_log_subject_check
  check (subject in ('position_holders', 'sor_departments', 'manager_position', 'grade_points', 'kpi_bands', 'cut_start',
                     'negligence_rates', 'sales_target', 'sales_target_bands'));

-- And every action.
alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'adjustment_carried', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released', 'cutoff_changed', 'final_approved', 'final_approval_cleared',
                    'negligence_taken'));

-- The rates of one Commission Department: a list with a level and a percent each. Super Admin only. A level with no
-- percentage, or left out, is not typed.
create or replace function public.commission_set_negligence_rates(p_department_id uuid, p_rates jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_department text;
  v_old jsonb;
  v_new jsonb;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set the negligence rates.' using errcode = '42501';
  end if;
  select d.name into v_department from commission_departments d where d.id = p_department_id;
  if v_department is null then
    raise exception 'That department was not found.' using errcode = 'P0002';
  end if;
  if p_rates is null or jsonb_typeof(p_rates) <> 'array' then
    raise exception 'Type a percentage for each level.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rates) x
              where coalesce(x->>'level', '') not in ('minor', 'moderate', 'major', 'critical')
                 or coalesce(jsonb_typeof(x->'percent'), 'null') not in ('number', 'null'))
     or (select count(*) <> count(distinct x->>'level') from jsonb_array_elements(p_rates) x) then
    raise exception 'Give each level once: Minor, Moderate, Major and Critical.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rates) x
              where (x->>'percent')::numeric not between 0 and 100 or (x->>'percent')::numeric <> round((x->>'percent')::numeric, 2)) then
    raise exception 'Each rate is 0 to 100 percent, with at most two decimals.' using errcode = '22023';
  end if;

  perform public._commission_lock_releases(false);
  -- One change at a time, so the history shows the true old values.
  lock table commission_negligence_rates in share row exclusive mode;
  v_old := public._commission_negligence_rates_of(p_department_id);
  delete from commission_negligence_rates where department_id = p_department_id;
  insert into commission_negligence_rates (department_id, level, percent)
  select p_department_id, x->>'level', (x->>'percent')::numeric from jsonb_array_elements(p_rates) x where x->>'percent' is not null;
  v_new := public._commission_negligence_rates_of(p_department_id);

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, label, old_value, new_value, actor_id)
    values ('negligence_rates', 'Negligence rates, ' || v_department, v_old, v_new, v_actor);
    perform public._commission_release_cuts_moved('The negligence rates of ' || v_department || ' changed.');
  end if;
end;
$$;

create or replace function public._commission_negligence_rates_of(p_department_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('level', r.level, 'percent', r.percent)
                            order by array_position(array['minor', 'moderate', 'major', 'critical'], r.level)), '[]'::jsonb)
    from commission_negligence_rates r where r.department_id = p_department_id;
$$;

-- The three functions of the chain (#1908). -----------------------------------------------------------------

-- What whoever sees the share reads beside the cut or the charge.
create or replace function public._commission_negligence_reason(p_level text, p_happened_on date, p_department text, p_whole boolean, p_reason text)
returns text
language sql
stable
set search_path = public
as $$
  select initcap(p_level) || ' case' || case when p_whole then ' on everyone in ' || p_department else '' end
         || ', for ' || to_char(p_happened_on, 'FMMon FMDD, YYYY') || ': ' || p_reason;
$$;

-- { cases: [{ id, opportunityId, departmentId, department, wholeDepartment, employeeId, level, happenedOn, reason,
--             decidedAt, percent }] }, in the order they were decided: those that count on the SORs of the release.
-- percent: the rate in use, null while it is not typed. null where there is none, and on a release that has no cuts.
create or replace function public._commission_inputs_negligence(p_release_id uuid, p_people uuid[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select case when count(*) > 0 then jsonb_build_object('cases', jsonb_agg(jsonb_build_object(
           'id', k.id, 'opportunityId', k.opportunity_id, 'departmentId', k.department_id, 'department', d.name,
           'wholeDepartment', k.whole_department,
           'employeeId', case when not k.whole_department then (select p.employee_id from commission_negligence_case_people p where p.case_id = k.id) end,
           'level', k.first_level, 'happenedOn', k.happened_on, 'reason', k.first_reason,
           'decidedAt', coalesce(k.second_at, k.first_at), 'percent', r.percent)
         order by coalesce(k.second_at, k.first_at), k.id)) end
    from commission_release_lines l
    join commission_releases this on this.id = l.release_id and public._commission_cuts_apply(this)
    join commission_negligence_cases k on k.opportunity_id = l.opportunity_id and k.status = 'decided' and k.happened_on >= public._commission_cuts_start()
    join commission_departments d on d.id = k.department_id
    left join commission_negligence_rates r on r.department_id = k.department_id and r.level = k.first_level
   where l.release_id = p_release_id and l.status = 'in_release';
$$;

create or replace function public._commission_cut_negligence(
  p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
returns table (percent numeric, reason text, detail jsonb)
language sql
stable
set search_path = public
as $$
  select (k.c->>'percent')::numeric,
         public._commission_negligence_reason(k.c->>'level', (k.c->>'happenedOn')::date, k.c->>'department', (k.c->>'wholeDepartment')::boolean, k.c->>'reason'),
         jsonb_build_object('caseId', k.c->'id', 'level', k.c->'level', 'wholeDepartment', k.c->'wholeDepartment')
    from jsonb_array_elements(p_inputs->'cases') with ordinality as k(c, n)
   where k.c->>'opportunityId' = p_opportunity_id::text and k.c->>'departmentId' = p_department_id::text
     and ((k.c->>'wholeDepartment')::boolean or k.c->>'employeeId' = p_employee_id::text)
     and k.c->>'percent' is not null
   order by k.n;
$$;

-- After the SOR was paid. -----------------------------------------------------------------------------------

-- Not named after the table alone: _<table> is the name of its array type, and a call would read as a cast.
-- The charges of these people (null: everyone), taken or still waiting, in the order the cases were decided. For
-- one that waits, counts says whether the day of the fault is one that counts, percent is the rate in use and
-- amount what it comes to, null while a rate is missing. Several on the same shares each take from what is left.
create or replace function public._commission_negligence_charges_of(p_people uuid[])
returns table (case_id uuid, employee_id uuid, opportunity_id uuid, department_id uuid, department text, level text, reason text,
               decided_at timestamptz, paid_release_id uuid, release_id uuid, counts boolean, percent numeric, amount numeric, taken numeric)
language plpgsql
stable
set search_path = public
as $$
#variable_conflict use_column
declare
  v_start date := public._commission_cuts_start();
  v_shares text;
  v_left numeric;
  c record;
begin
  for c in
    select h.*, k.opportunity_id as sor_id, k.department_id as dept_id, d.name as dept, k.first_level, k.happened_on, r.percent as rate,
           coalesce(k.second_at, k.first_at) as decided,
           public._commission_negligence_reason(k.first_level, k.happened_on, d.name, k.whole_department, k.first_reason) as says
      from commission_negligence_charges h
      join commission_negligence_cases k on k.id = h.case_id
      join commission_departments d on d.id = k.department_id
      left join commission_negligence_rates r on r.department_id = k.department_id and r.level = k.first_level
     where p_people is null or h.employee_id = any (p_people)
     order by h.employee_id, k.opportunity_id, k.department_id, coalesce(k.second_at, k.first_at), k.id
  loop
    if v_shares is distinct from concat(c.employee_id, c.sor_id, c.dept_id) then
      v_shares := concat(c.employee_id, c.sor_id, c.dept_id);
      v_left := c.paid;
    end if;
    case_id := c.case_id; employee_id := c.employee_id; opportunity_id := c.sor_id; department_id := c.dept_id; department := c.dept;
    level := c.first_level; reason := c.says; decided_at := c.decided; paid_release_id := c.paid_release_id; release_id := c.release_id;
    taken := c.taken;
    counts := c.release_id is not null or c.happened_on >= v_start;
    percent := case when c.release_id is not null then c.percent when counts then c.rate end;
    amount := case when c.release_id is not null then c.amount else round(v_left, 2) - round(v_left * (100 - percent) / 100, 2) end;
    if counts then
      v_left := v_left * (100 - percent) / 100;
    end if;
    return next;
  end loop;
end;
$$;

-- An open case on one of the SORs, and each rate that is needed and not typed: by a case that lowers a share here,
-- or by a charge on someone who is paid from this release.
create or replace function public._commission_blockers_negligence(p_release_id uuid, p_people uuid[], p_inputs jsonb)
returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
language sql
stable
set search_path = public
as $$
  (select 'negligence_open', null::uuid, k.opportunity_id,
          public._commission_negligence_sor_name(k.opportunity_id) || ' has a Negligence Case that is not decided. '
            || case when k.status = 'answering' and (now() at time zone 'Asia/Manila')::date <= k.answer_until
                    then 'The time to answer ends on ' || to_char(k.answer_until, 'FMMon FMDD, YYYY') || '.'
                    when k.status = 'confirming' then coalesce(e.name, 'A Commission Final Approver') || ' has to agree or send it back.'
                    else coalesce(e.name, 'A Commission Final Approver') || ' has to decide it.' end
     from commission_release_lines l
     join commission_negligence_cases k on k.opportunity_id = l.opportunity_id and k.status in ('answering', 'deciding', 'confirming')
     left join employees e on e.id = public._commission_negligence_decider(k, case when k.status = 'confirming' then 'second' else 'decide' end)
    where l.release_id = p_release_id and l.status = 'in_release'
    order by 4, k.filed_at)
  union all
  (select 'negligence_rate', null, null,
          'A Negligence Case needs the ' || initcap(x.level) || ' rate of ' || x.department || ', which is not typed yet. A Super Admin types it on the Formula tab.'
     from (select c->>'level' as level, c->>'department' as department
             from jsonb_array_elements(p_inputs->'cases') c
            where c->>'percent' is null and cardinality(p_people) > 0
              and ((c->>'wholeDepartment')::boolean or (c->>'employeeId')::uuid = any (p_people))
           union
           select c.level, c.department from public._commission_negligence_charges_of(p_people) c
            where c.release_id is null and c.counts and c.percent is null
              and exists (select 1 from commission_releases r where r.id = p_release_id and public._commission_cuts_apply(r))) x
    order by x.department, x.level);
$$;

-- What each person gets on these lines: { <employee id>: <amount> }. p_lines: [<figures of a line>].
create or replace function public._commission_lines_paid(p_lines jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_object_agg(x.id, x.amount), '{}'::jsonb)
    from (select p->'employee'->>'id' as id, sum((p->>'releaseAmount')::numeric) as amount
            from jsonb_array_elements(p_lines) l cross join lateral jsonb_array_elements(l->'people') p group by 1) x;
$$;

-- The charges of one release: those it took, or for a Draft those it would take, where p_paid is what each person
-- gets on its lines (_commission_lines_paid). Someone it pays nothing keeps theirs for a later release, and so does
-- everyone on a release that has no cuts.
create or replace function public._commission_release_charges(p_release_id uuid, p_paid jsonb default '{}')
returns table (case_id uuid, employee_id uuid, opportunity_id uuid, paid_release_id uuid, percent numeric, reason text,
               decided_at timestamptz, amount numeric, taken numeric)
language sql
stable
set search_path = public
as $$
  select c.case_id, c.employee_id, c.opportunity_id, c.paid_release_id, c.percent, c.reason, c.decided_at, c.amount, c.taken
    from public._commission_negligence_charges_of(null) c
   where c.release_id = p_release_id
  union all
  select c.case_id, c.employee_id, c.opportunity_id, c.paid_release_id, c.percent, c.reason, c.decided_at, c.amount,
         greatest(0, least(c.amount, (p_paid->>(c.employee_id::text))::numeric - c.before))
    from (select w.*, coalesce(sum(w.amount) over (partition by w.employee_id order by w.decided_at, w.case_id
                                                   rows between unbounded preceding and 1 preceding), 0) as before
            from public._commission_negligence_charges_of(array(select k::uuid from jsonb_object_keys(p_paid) k)) w
           where w.release_id is null and w.amount is not null) c
   where (p_paid->>(c.employee_id::text))::numeric > 0
     and exists (select 1 from commission_releases r where r.id = p_release_id and r.status = 'draft' and public._commission_cuts_apply(r));
$$;

-- As a release shows them. employee is left out of the person's own card.
create or replace function public._commission_charges_shown(p_release_id uuid, p_paid jsonb, p_employee_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
             'caseId', c.case_id, 'opportunityId', c.opportunity_id, 'sorNo', public._commission_negligence_sor_name(c.opportunity_id),
             'paidOn', (select jsonb_build_object('kind', r.kind, 'year', r.year) from commission_releases r where r.id = c.paid_release_id),
             'percent', c.percent, 'reason', c.reason, 'amount', c.amount, 'taken', c.taken, 'dropped', c.amount - c.taken)
           || case when p_employee_id is null then jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name)) else '{}'::jsonb end
           order by e.name, e.id, c.decided_at, c.case_id), '[]'::jsonb)
    from public._commission_release_charges(p_release_id, p_paid) c join employees e on e.id = c.employee_id
   -- A rate of zero takes nothing.
   where c.amount > 0 and (p_employee_id is null or c.employee_id = p_employee_id);
$$;

-- Where the SOR of a decided case is on an Approved or Released release, each person it covers who was paid for those
-- shares gets a charge.
create or replace function public._commission_negligence_leave_charges(p_case public.commission_negligence_cases)
returns void
language plpgsql
set search_path = public
as $$
begin
  insert into commission_negligence_charges (case_id, employee_id, paid_release_id, paid)
  select p_case.id, e.id, l.release_id, sum((x->>'paid')::numeric)
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id and r.status <> 'draft'
   cross join lateral public._commission_release_cut_lines(l.release_id, null, true, array[l.id]) c
   cross join lateral jsonb_array_elements(c.figures->'people') p
   cross join lateral (select (p->'employee'->>'id')::uuid as id) e
   cross join lateral jsonb_array_elements(p->'parts') x
   cross join lateral public._commission_part_department(x) d
   where l.opportunity_id = p_case.opportunity_id and l.status = 'in_release' and d.department_id = p_case.department_id
     and (p_case.whole_department or public._commission_negligence_names(p_case.id, e.id))
   group by e.id, l.release_id
  having round(sum((x->>'paid')::numeric), 2) > 0
  on conflict do nothing;
end;
$$;

-- A case was decided. On an SOR that is paid it leaves charges. Anywhere else the chain reads it, and a first yes on
-- the Draft is asked again.
create or replace function public._commission_negligence_took_effect(p_case public.commission_negligence_cases)
returns void
language plpgsql
set search_path = public
as $$
begin
  perform public._commission_negligence_leave_charges(p_case);
  perform public._commission_release_cuts_moved('A Negligence Case on ' || public._commission_negligence_sor_name(p_case.opportunity_id) || ' was decided.');
end;
$$;

-- What a decided case did, for one reader:
--   { state, startsOn | release, percent?, people?: [{ employee, amount, taken?, release? }] }
-- state: before_start; paid_outside; not_on_release; no_rate; lowered (on the SOR's own release); before_cycle (that
-- release is a Draft of a cycle from before cuts start, so it takes nothing); after_payment (that release is approved
-- and did not take it: it was decided later, or, with earlierCycle, the release has no cuts). startsOn comes with
-- before_start, before_cycle and earlierCycle. people is there only for who may see amounts: the full view
-- and the head of that department on that SOR see everyone, the person sees themselves. HR gets no people.
create or replace function public._commission_negligence_outcome(p_case public.commission_negligence_cases, p_viewer uuid)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_used jsonb;
  v_rate numeric := (select r.percent from commission_negligence_rates r where r.department_id = p_case.department_id and r.level = p_case.first_level);
  v_result jsonb;
  v_people jsonb;
  v_earlier boolean;
  v_all boolean := public._commission_full_view(p_viewer) or exists (
    select 1 from sales_opportunities o cross join lateral public._commission_sor_levels(o, p_viewer) l
     where o.id = p_case.opportunity_id and l.department_id = p_case.department_id and l.is_head);
begin
  select * into v_line from commission_release_lines l where l.opportunity_id = p_case.opportunity_id and l.status in ('in_release', 'paid_outside');
  select * into v_release from commission_releases r where r.id = v_line.release_id and v_line.status = 'in_release';
  if v_release.status <> 'draft' then
    -- As that release used it, whatever changed since.
    select c into v_used from jsonb_array_elements(v_release.cut_inputs->'negligence'->'cases') c where c->>'id' = p_case.id::text;
    v_rate := case when v_used is not null then (v_used->>'percent')::numeric else v_rate end;
  end if;

  if v_used is null and p_case.happened_on < public._commission_cuts_start()
     and not exists (select 1 from commission_negligence_charges h where h.case_id = p_case.id and h.release_id is not null) then
    return jsonb_build_object('state', 'before_start', 'startsOn', public._commission_cuts_start());
  elsif v_line.status = 'paid_outside' then
    return jsonb_build_object('state', 'paid_outside');
  end if;
  v_earlier := v_release.id is not null and not public._commission_cuts_apply(v_release);
  v_result := case when v_rate is null then '{}'::jsonb else jsonb_build_object('percent', v_rate) end
    || case when v_release.id is null then '{}'::jsonb
            else jsonb_build_object('release', jsonb_build_object('kind', v_release.kind, 'year', v_release.year, 'status', v_release.status)) end
    || case when v_earlier then jsonb_build_object('earlierCycle', true, 'startsOn', public._commission_cuts_start()) else '{}'::jsonb end;

  if v_release.status <> 'draft' and v_used is null then
    select coalesce(jsonb_agg(jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name), 'amount', c.amount)
             || case when t.id is null then '{}'::jsonb else jsonb_build_object(
                  'percent', c.percent, 'taken', c.taken, 'release', jsonb_build_object('kind', t.kind, 'year', t.year, 'status', t.status)) end
             order by e.name, e.id), '[]'::jsonb)
      into v_people
      from public._commission_negligence_charges_of(null) c
      join employees e on e.id = c.employee_id
      left join commission_releases t on t.id = c.release_id
     where c.case_id = p_case.id and (v_all or c.employee_id = p_viewer);
    v_result := v_result || jsonb_build_object('state', case when v_rate is null and not exists (
      select 1 from commission_negligence_charges h where h.case_id = p_case.id and h.release_id is not null) then 'no_rate' else 'after_payment' end);
  elsif v_earlier then
    v_result := v_result || jsonb_build_object('state', 'before_cycle');
  elsif v_rate is null then
    v_result := v_result || jsonb_build_object('state', 'no_rate');
  elsif v_release.id is null then
    v_result := v_result || jsonb_build_object('state', 'not_on_release');
  else
    select coalesce(jsonb_agg(jsonb_build_object('employee', jsonb_build_object('id', p->'employee'->'id', 'name', p->'employee'->'name'), 'amount', c->'amount')
             order by p->'employee'->>'name', p->'employee'->>'id'), '[]'::jsonb)
      into v_people
      from public._commission_release_cut_lines(v_release.id, case when not v_all then array[p_viewer] end, false, array[v_line.id]) f
     cross join lateral jsonb_array_elements(f.figures->'people') p
     cross join lateral jsonb_array_elements(p->'cuts') c
     where c->'detail'->>'caseId' = p_case.id::text;
    v_result := v_result || jsonb_build_object('state', 'lowered');
  end if;
  return v_result || case when v_people is not null and (v_all or public._commission_negligence_names(p_case.id, p_viewer))
                          then jsonb_build_object('people', v_people) else '{}'::jsonb end;
end;
$$;

-- What is there already, with the charges. ------------------------------------------------------------------
-- Each starts from its current text; only the lines about a Negligence Case are new.

-- With the charges the Draft would take. Without any it is the same text as before, so a standing yes stays.
create or replace function public._commission_release_cut_state(p_release_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  with line as materialized (select c.line_id, c.figures from public._commission_release_cut_lines(p_release_id) c)
  select md5(coalesce(string_agg(c.line_id || (
           select coalesce(jsonb_agg(jsonb_build_array(p->'employee'->'id', p->'releaseAmount', public._commission_cuts_shown(p->'cuts')) order by p->'employee'->>'id'), '[]'::jsonb)
             from jsonb_array_elements(c.figures->'people') p)::text, ',' order by c.line_id), '')
         || coalesce((select string_agg(k.case_id || ' ' || k.employee_id || ' ' || k.percent || ' ' || k.taken, ',' order by k.case_id, k.employee_id)
                        from public._commission_release_charges(p_release_id, public._commission_lines_paid((select jsonb_agg(figures) from line))) k
                       where k.amount > 0), ''))
    from line c;
$$;

-- And takes the charges, from what each person is really paid.
create or replace function public._commission_release_finalise(p_release_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = the approval engine, which asked).
declare
  v_approvers jsonb;
  v_not_regular jsonb;
  v_inputs jsonb;
begin
  -- Who approved, at which place, as it is now: the list may change later.
  select jsonb_agg(jsonb_build_object('place', p.place, 'employeeId', p.id, 'at',
                     case when p.id = p_actor then now() else public._commission_release_final_yes(p_release_id, p.id) end)
                   order by p.place)
    into v_approvers
    from (select place, public._commission_final_approver(place) as id from generate_series(1, 2) place) p
   where p.id = p_actor or public._commission_release_final_yes(p_release_id, p.id) is not null;
  if jsonb_array_length(coalesce(v_approvers, '[]'::jsonb)) <> 2 then
    raise exception 'Both Commission Final Approvers have to approve this release.' using errcode = 'AP409';
  end if;

  -- before_answer checked it under the same lock. Again, for a change that did not take the lock.
  if cardinality(public._commission_release_stale_yeses(p_release_id)) > 0 then
    raise exception 'The cuts on this release changed since the other approval. Reload and check them again.' using errcode = 'AP409';
  end if;
  v_inputs := public._commission_cut_inputs(p_release_id, public._commission_release_people(p_release_id));

  -- While it is still a Draft: its lines are locked afterwards. One statement, so one status per person.
  update commission_release_lines
     set approved_figures = public._commission_figures_regular_only(
           public._commission_figures_cut(p_release_id, opportunity_id, approved_figures, v_inputs, null, true), (now() at time zone 'Asia/Manila')::date)
   where release_id = p_release_id and status = 'in_release';
  select coalesce(jsonb_agg(distinct jsonb_build_object(
           'employeeId', p->'employee'->'id', 'name', p->'employee'->'name', 'status', p->'notRegular'->'status')), '[]'::jsonb)
    into v_not_regular
    from commission_release_lines l
    cross join lateral jsonb_array_elements(l.approved_figures->'people') p
   where l.release_id = p_release_id and l.status = 'in_release' and p ? 'notRegular' and jsonb_array_length(p->'parts') > 0;

  -- Still a Draft, with the Regular rule in its lines. Each charge taken is on the history of the release.
  with taken as (
    update commission_negligence_charges h
       set release_id = p_release_id, percent = c.percent, amount = c.amount, taken = c.taken
      from public._commission_release_charges(p_release_id, public._commission_lines_paid(
             (select jsonb_agg(l.approved_figures) from commission_release_lines l where l.release_id = p_release_id and l.status = 'in_release'))) c
     where h.case_id = c.case_id and h.employee_id = c.employee_id
    returning h.*
  )
  insert into commission_release_events (release_id, action, detail, actor_id)
  select p_release_id, 'negligence_taken', jsonb_build_object('caseId', t.case_id, 'employeeId', t.employee_id, 'percent', t.percent,
                                                              'amount', t.amount, 'taken', t.taken), p_actor
    from taken t;

  update commission_releases set status = 'approved', approved_by = p_actor, approved_at = now(), cut_inputs = v_inputs where id = p_release_id;
  -- A release that has no cuts pays the shares of a decided case in full: what it would have taken there waits for the
  -- person's next release that has them.
  perform public._commission_negligence_leave_charges(k)
     from commission_negligence_cases k
     join commission_release_lines l on l.opportunity_id = k.opportunity_id and l.release_id = p_release_id and l.status = 'in_release'
     join commission_releases r on r.id = p_release_id and not public._commission_cuts_apply(r)
    where k.status = 'decided';
  perform public._approval_commission_release_log_yes(p_release_id, p_actor);
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'release_approved', jsonb_build_object('approvers', v_approvers, 'notRegular', v_not_regular), p_actor);
end;
$$;

-- total is what the person gets: their lines less the charges the release took.
create or replace function public._commission_release_amounts(p_release_id uuid)
returns TABLE(employee_id uuid, lines jsonb, total numeric)
language sql
stable security definer
set search_path = public
as $$
  with share as (
    select (p->'employee'->>'id')::uuid as employee_id,
           l.id as line_id,
           c.figures as f,
           p,
           round((p->>'releaseAmount')::numeric, 2) as amount
      from commission_release_lines l
      join public._commission_release_cut_lines(p_release_id) c on c.line_id = l.id
      cross join lateral jsonb_array_elements(c.figures->'people') as p
     where l.release_id = p_release_id and l.status = 'in_release' and l.approved_figures is not null
  )
  select s.employee_id,
         jsonb_agg(jsonb_build_object(
           'lineId', s.line_id,
           'sorNo', s.f->>'sorNo',
           'projectTitle', s.f->>'projectTitle',
           'clientName', s.f->>'clientName',
           'parts', (select coalesce(jsonb_agg(part - 'amount' - 'positionId' - 'paid' - 'cuts'), '[]'::jsonb)
                       from jsonb_array_elements(s.p->'parts') as part),
           'share', round((s.p->>'amount')::numeric, 2),
           'cuts', public._commission_cuts_shown(s.p->'cuts'),
           'amount', s.amount
         ) order by s.f->>'clientName', s.f->>'sorNo', s.line_id),
         sum(s.amount) - coalesce((select sum(c.taken) from public._commission_release_charges(p_release_id) c where c.employee_id = s.employee_id), 0)
    from share s
   group by s.employee_id;
$$;

-- charges: what this release takes for cases decided after their SOR was paid. totals: over all its lines, with them.
create or replace function public.commission_release(p_release_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
  v_open jsonb;
  v_paid jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  if v_release.status = 'draft' and public._commission_cuts_apply(v_release) then
    -- Fixes the scores that are due, as opening a score does (#1907). This is why it is volatile.
    perform public._commission_kpi_settle(v_release.coverage_start);
  end if;

  with line as (
    select l.id, l.status, l.opportunity_id, l.reason, l.acted_at, l.acted_by, l.approved_at, l.approved_by,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then f.figures
                  || case when l.approved_at is null then jsonb_build_object('fingerprint', md5(f.raw::text))
                          else '{}'::jsonb end
                  || jsonb_build_object('approved', case when l.approved_at is not null then jsonb_build_object(
                       'at', l.approved_at,
                       'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.approved_by)) end)
                else jsonb_build_object(
                  'opportunityId', l.opportunity_id, 'sorNo', l.sor_no, 'projectTitle', l.project_title,
                  'clientName', l.client_name, 'reason', l.reason, 'actedAt', l.acted_at,
                  'actedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.acted_by))
           end
           || jsonb_build_object('id', l.id, 'status', l.status, 'history', coalesce(
                (select jsonb_agg(jsonb_build_object(
                          'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                          'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
                        order by v.created_at)
                   from commission_release_events v
                  where v.release_id = p_release_id and v.opportunity_id = l.opportunity_id), '[]'::jsonb))
           order by l.client_name, l.sor_no, l.id), '[]'::jsonb)
    into v_lines
    from line l
    -- Shown with the cuts. The line's own fingerprint is of the figures before them, which is what a line's approval fixes.
    left join public._commission_release_cut_lines(p_release_id) f on f.line_id = l.id;

  v_paid := public._commission_lines_paid(v_lines);

  if v_release.status = 'draft' then
    select jsonb_agg(jsonb_build_object('kind', b.kind, 'text', b.message)
                     || case when e.id is null then '{}'::jsonb else jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name)) end
                     || case when b.opportunity_id is null then '{}'::jsonb else jsonb_build_object('opportunityId', b.opportunity_id) end order by b.n)
      into v_open
      from public._commission_release_blockers(p_release_id, array(
             select distinct (p->'employee'->>'id')::uuid from jsonb_array_elements(v_lines) l cross join lateral jsonb_array_elements(l->'people') p
              where jsonb_array_length(p->'parts') > 0)) with ordinality as b(kind, employee_id, opportunity_id, message, n)
      left join employees e on e.id = b.employee_id;
  end if;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'canRelease', public._commission_may_release(v_viewer),
    'finalApproval', public._commission_release_final_approval(v_release, v_viewer)
                     || case when v_open is null then '{}'::jsonb else jsonb_build_object('canAnswer', false) end,
    -- What has to be settled before the final approval, for the Final Approvers and Management.
    'open', coalesce(v_open, '[]'::jsonb),
    'releasedOn', v_release.released_on,
    'releasedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_release.released_by),
    'referenceNo', v_release.reference_no,
    'proofUrl', v_release.proof_url,
    'lines', v_lines,
    'charges', public._commission_charges_shown(p_release_id, v_paid, null),
    -- Released + kept by the company + not assigned + rounding = the pools of its SORs.
    'totals', (select jsonb_build_object('released', x.released - c.taken, 'keptByCompany', x.kept + c.taken, 'notAssigned', x.unassigned, 'rounding', x.rounding)
                 from (select coalesce(sum((l->>'releaseAmount')::numeric), 0) as released, coalesce(sum((l->>'keptByCompany')::numeric), 0) as kept,
                              coalesce(sum((l->>'unassignedAmount')::numeric), 0) as unassigned,
                              coalesce(sum((l->>'rounding')::numeric), 0) as rounding
                         from jsonb_array_elements(v_lines) l where l->>'status' = 'in_release') x
                cross join (select coalesce(sum(k.taken), 0) as taken from public._commission_release_charges(p_release_id, v_paid) k) c));
end;
$$;

-- charges, and the card is there for someone whose whole amount they took: they read why.
create or replace function public.commission_release_card(p_release_id uuid, p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_lines jsonb;
  v_total numeric;
  v_state text;
  v_departments jsonb;
  v_charges jsonb;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> v_viewer and not v_full) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  v_charges := public._commission_charges_shown(p_release_id, '{}', v_person);
  select a.lines, a.total into v_lines, v_total
    from public._commission_release_amounts(p_release_id) a
   where a.employee_id = v_person and (a.total > 0 or v_charges <> '[]'::jsonb);
  v_departments := public._commission_release_departments(p_release_id, v_person);
  -- A head with nothing of their own there still sees their people.
  if v_total is null and not exists (select 1 from jsonb_array_elements(v_departments) d where d ? 'people') then
    raise exception 'There is no amount for % on this Commission Release.',
      case when v_person = v_viewer then 'you' else 'them' end using errcode = 'P0002';
  end if;
  if v_total > 0 then
    v_state := public._commission_confirmation_state(p_release_id, v_person);
  end if;

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year,
    'coverageStart', v_release.coverage_start, 'coverageEnd', v_release.coverage_end, 'collectionCutoff', v_release.collection_cutoff,
    'releasedOn', v_release.released_on, 'referenceNo', v_release.reference_no,
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'lines', coalesce(v_lines, '[]'::jsonb),
    'charges', v_charges,
    'total', coalesce(v_total, 0),
    'departments', v_departments,
    'state', v_state,
    'canConfirm', coalesce(v_person = v_viewer and v_state = 'waiting', false),
    'history', public._commission_confirmation_history(p_release_id, v_person, true)
  ) || case when v_full then jsonb_build_object('proofUrl', v_release.proof_url) else '{}'::jsonb end;
end;
$function$;

-- charges: what a later release will take. A release that took something is listed, also when nothing was left.
create or replace function public.commission_person(p_employee_id uuid DEFAULT NULL::uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := public._commission_page_person(v_viewer, p_employee_id);
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_realized jsonb;
  v_projected jsonb;
  v_unrated jsonb;
  v_releases jsonb;
  v_charges jsonb;
begin
  with picked as materialized (
    select o.id, o.contract_date, o.created_at, o.project_title, o.client_name,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_code,
           -- Realized and Projected as the Commission Dashboard splits them.
           case when o.contract_date is not null then 'realized'
                when not public._commission_is_past_won(o) then 'projected' end as scope,
           -- Priced as that person's own normal view: no other amount goes out below but their department totals.
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_person, false) as entry
      from public._commission_person_sors(v_person) o
  ), share as (
    select p.*, mine.parts, mine.amount, mine.departments
      from picked p
      left join lateral (
        select jsonb_agg(x.part - 'employee' - 'amount' order by x.n, x.part->>'role', x.part->>'position') as parts,
               round(sum((x.part->>'amount')::numeric), 2) as amount,
               -- The total of each department they have a share in, and whether they head it there.
               (select jsonb_agg(jsonb_build_object('name', d->'name', 'amount', round((d->>'amount')::numeric, 2))
                                 || case when d ? 'isHead' then jsonb_build_object('isHead', true) else '{}'::jsonb end
                                 order by d->>'name')
                  from jsonb_array_elements(p.entry->'departmentShares') as d where d ? 'amount') as departments
          from (select 1 as n, s as part from jsonb_array_elements(p.entry->'salesRoleShares') as s
                 where s->'employee'->>'id' = v_person::text
                union all
                select 2, s from jsonb_array_elements(p.entry->'positionShares') as s) x) mine on true
     where p.scope is not null and (p.entry is null or mine.parts is not null)
  ), cut as materialized (
    select l.opportunity_id, jsonb_build_object('paid', p->'releaseAmount', 'cuts', public._commission_cuts_shown(p->'cuts'), 'settled', r.status <> 'draft') as body
      from (select l.release_id, array_agg(l.id) as lines from commission_release_lines l join picked on picked.id = l.opportunity_id
             where l.status = 'in_release' group by l.release_id) g
      join commission_releases r on r.id = g.release_id
      -- What Management typed on a Draft goes to the full view only.
     cross join lateral public._commission_release_cut_lines(g.release_id, array[v_person], public._commission_full_view(v_viewer), g.lines) c
      join commission_release_lines l on l.id = c.line_id
     cross join lateral jsonb_array_elements(c.figures->'people') p
     where p->'cuts' <> '[]'::jsonb
  ), row as (
    select scope, entry is null as unrated, contract_date, created_at, id,
           jsonb_build_object('id', id, 'sorCode', sor_code, 'projectTitle', project_title,
                              'clientName', client_name, 'contractDate', contract_date)
           || case when entry is null then '{}'::jsonb
                   else jsonb_build_object('parts', parts, 'amount', amount, 'departments', coalesce(departments, '[]'::jsonb))
                   || coalesce((select jsonb_build_object('cut', cut.body) from cut where cut.opportunity_id = share.id), '{}'::jsonb) end as body
      from share
  )
  select coalesce(jsonb_agg(body order by contract_date desc nulls last, created_at desc, id)
                    filter (where scope = 'realized' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id)
                    filter (where scope = 'projected' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id) filter (where unrated), '[]'::jsonb)
    into v_realized, v_projected, v_unrated
    from row;

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'year', r.year)
                            order by r.released_on desc, r.released_at desc), '[]'::jsonb)
    into v_releases
    from commission_releases r
   where r.status = 'released'
     and (exists (select 1 from public._commission_release_amounts(r.id) a
                  where a.employee_id = v_person and a.total > 0)
          or exists (select 1 from commission_negligence_charges c where c.release_id = r.id and c.employee_id = v_person and c.taken > 0)
          -- A head with nothing of their own there still sees their people.
          or exists (select 1 from jsonb_array_elements(public._commission_release_departments(r.id, v_person)) d where d ? 'people'));

  select coalesce(jsonb_agg(jsonb_build_object('caseId', c.case_id, 'opportunityId', c.opportunity_id, 'sorNo', public._commission_negligence_sor_name(c.opportunity_id),
                                               'percent', c.percent, 'amount', c.amount, 'reason', c.reason) order by c.decided_at, c.case_id), '[]'::jsonb)
    into v_charges
    from public._commission_negligence_charges_of(array[v_person]) c
   where c.release_id is null and c.amount > 0;

  return jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'fullView', public._commission_full_view(v_viewer),
    'realized', v_realized,
    'projected', v_projected,
    'unrated', v_unrated,
    'releases', v_releases,
    'charges', v_charges);
end;
$$;

-- The releases first: what is decided can move a Draft's cuts, and must not fall inside an approval.
create or replace function public._approval_negligence_case_before_answer(p_record uuid, p_actor uuid, p_step text)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = the engine).
declare
  v_case commission_negligence_cases;
begin
  perform public._commission_lock_releases(false);
  select * into v_case from commission_negligence_cases where id = p_record for update;
  if v_case.id is null or public._commission_negligence_reads(v_case, p_actor) is null then
    raise exception 'That case was not found.' using errcode = 'P0002';
  end if;
  if public._commission_negligence_names(p_record, p_actor) and public._commission_is_final_approver(p_actor) then
    raise exception 'You are not asked to decide a case about you. The other Commission Final Approver decides it.' using errcode = '42501';
  end if;
  if v_case.status = 'answering' and not public._commission_negligence_open(p_record) then
    raise exception 'The person named can answer until %. The case can be decided after that, or once they have answered.',
      to_char(v_case.answer_until, 'FMMon FMDD, YYYY') using errcode = '22023';
  end if;
  if v_case.status = 'withdrawn' then
    raise exception 'This case was withdrawn.' using errcode = 'AP409';
  end if;
  if v_case.status not in ('decided', 'dismissed') and public._commission_negligence_decider(v_case, p_step) is null then
    raise exception 'Nobody is set to decide this. Ask a Super Admin to set both Commission Final Approvers in Settings > Approvers.' using errcode = '22023';
  end if;
end;
$$;

-- And a case that is decided lowers a share, or leaves charges.
create or replace function public._approval_negligence_case_apply(p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = the engine).
declare
  v_case commission_negligence_cases;
  v_level text;
  v_both boolean;
begin
  select * into v_case from commission_negligence_cases where id = p_record for update;
  if v_case.status is distinct from (case p_step when 'second' then 'confirming' else 'deciding' end) then
    raise exception 'This case moved on since you looked. Reload to see it.' using errcode = 'AP409';
  end if;

  if p_step = 'second' then
    if p_answer = 'returned' then
      insert into commission_negligence_case_events (case_id, action, detail, reason, actor_id)
      values (p_record, 'sent_back', jsonb_build_object('level', v_case.first_level), p_reason, p_actor);
      update commission_negligence_cases
         set status = 'deciding', first_by = null, first_at = null, first_level = null, first_reason = null
       where id = p_record returning * into v_case;
    else
      update commission_negligence_cases
         set status = case when first_level is null then 'dismissed' else 'decided' end,
             second_by = p_actor, second_at = now(), second_reason = p_reason
       where id = p_record returning * into v_case;
      insert into commission_negligence_case_events (case_id, action, detail, reason, actor_id)
      values (p_record, 'agreed', jsonb_build_object('level', v_case.first_level), p_reason, p_actor);
    end if;
  else
    if p_reason is null then
      raise exception 'Say why you decide this. The person named reads it.' using errcode = '22023';
    end if;
    if p_answer = 'approved' then
      v_level := coalesce(nullif(p_detail->>'level', ''), v_case.level_filed);
      if v_level not in ('minor', 'moderate', 'major', 'critical') then
        raise exception 'Pick a level: Minor, Moderate, Major or Critical.' using errcode = '22023';
      end if;
    end if;
    v_both := public._commission_negligence_needs_both(v_case, v_level);
    v_case.first_by := p_actor;
    if v_both and public._commission_negligence_decider(v_case, 'second') is null then
      raise exception 'This decision needs both Commission Final Approvers. Ask a Super Admin to set the second one in Settings > Approvers.' using errcode = '22023';
    end if;
    update commission_negligence_cases
       set status = case when v_both then 'confirming' when v_level is null then 'dismissed' else 'decided' end,
           first_by = p_actor, first_at = now(), first_level = v_level, first_reason = p_reason
     where id = p_record returning * into v_case;
    insert into commission_negligence_case_events (case_id, action, detail, reason, actor_id)
    values (p_record, 'decided', jsonb_build_object('from', v_case.level_filed, 'level', v_level, 'final', not v_both), p_reason, p_actor);
  end if;

  -- The second step is there only while this decision needs it.
  update approvals a
     set steps = (select jsonb_agg(jsonb_build_object(
                           'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
                           'answers', to_jsonb(s.answers), 'people_needed', s.people_needed, 'decline_advances', s.decline_advances) order by s.position)
                    from approval_steps s
                   where s.type_key = 'negligence_case'
                     and not (public._approval_negligence_case_describe(p_record)->'skip') ? s.key)
   where a.type_key = 'negligence_case' and a.record_id = p_record;

  if v_case.status in ('decided', 'dismissed') then
    perform public._commission_negligence_tell(v_case,
      array(select p.employee_id from commission_negligence_case_people p where p.case_id = p_record) || v_case.filed_by,
      'NEGLIGENCE_CASE_DECIDED', 'A case was decided',
      'The case about work on ' || public._commission_negligence_sor_name(v_case.opportunity_id) || ' is decided. Open it to read the decision.', p_actor);
  end if;
  if v_case.status = 'decided' then
    perform public._commission_negligence_took_effect(v_case);
  elsif v_case.status = 'dismissed' then
    -- It can be the last thing a Draft waits for.
    perform public._commission_release_ask();
  end if;
end;
$$;

-- outcome: what it did to the commission, once it is decided.
create or replace function public.commission_negligence_case(p_case_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_case commission_negligence_cases;
  v_sees text;
  v_decider uuid;
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  select * into v_case from commission_negligence_cases where id = p_case_id;
  v_sees := case when v_case.id is not null then public._commission_negligence_reads(v_case, v_viewer) end;
  if v_sees is null then
    raise exception 'That case was not found.' using errcode = 'P0002';
  end if;
  if v_case.status = 'answering' and v_today > v_case.answer_until and public._commission_negligence_open(p_case_id) then
    select * into v_case from commission_negligence_cases where id = p_case_id;
  end if;
  v_decider := public._commission_negligence_decider(v_case, case when v_case.status = 'confirming' then 'second' else 'decide' end);

  return jsonb_build_object(
    'id', v_case.id,
    'opportunityId', v_case.opportunity_id,
    'sorCode', public._commission_negligence_sor_name(v_case.opportunity_id),
    'projectTitle', (select o.project_title from sales_opportunities o where o.id = v_case.opportunity_id),
    'department', (select d.name from commission_departments d where d.id = v_case.department_id),
    'wholeDepartment', v_case.whole_department,
    'status', v_case.status,
    'levelFiled', v_case.level_filed,
    'happenedOn', v_case.happened_on,
    'description', v_case.description,
    'proof', public._commission_negligence_files(v_case.id, 'proof'),
    'filedBy', public._commission_negligence_person(v_case.filed_by),
    'filedOn', v_case.filed_on,
    'answerUntil', v_case.answer_until,
    -- 0 on the last day.
    'daysLeft', case when v_case.status = 'answering' then v_case.answer_until - v_today end,
    -- What the others answered is absent for someone who is only named.
    'people', (select jsonb_agg(jsonb_build_object('employee', public._commission_negligence_person(p.employee_id), 'answeredAt', p.answered_at)
                        || case when p.answered_at is not null and (v_sees = 'all' or p.employee_id = v_viewer)
                                then jsonb_build_object('answer', p.answer, 'files', public._commission_negligence_files(v_case.id, 'answer', p.employee_id))
                                else '{}'::jsonb end order by e.name, e.id)
                 from commission_negligence_case_people p join employees e on e.id = p.employee_id where p.case_id = v_case.id),
    'decision', case when v_case.first_at is not null then jsonb_build_object(
      'level', v_case.first_level, 'reason', v_case.first_reason, 'at', v_case.first_at, 'by', public._commission_negligence_person(v_case.first_by),
      'second', case when v_case.second_at is not null then jsonb_build_object(
        'by', public._commission_negligence_person(v_case.second_by), 'at', v_case.second_at, 'reason', v_case.second_reason) end) end,
    -- Who is asked now; null while someone has to be set in Settings > Approvers.
    'asked', case when v_case.status in ('deciding', 'confirming') then public._commission_negligence_person(v_decider) end,
    -- Whether each outcome 'decide' can give also needs the other Final Approver.
    'needsBoth', jsonb_build_object('critical', public._commission_negligence_needs_both(v_case, 'critical'),
                                    'other', public._commission_negligence_needs_both(v_case, null)),
    'canAnswer', v_case.status = 'answering' and exists (select 1 from commission_negligence_case_people p
                   where p.case_id = v_case.id and p.employee_id = v_viewer and p.answered_at is null),
    'canDecide', v_case.status in ('deciding', 'confirming') and coalesce(v_decider = v_viewer, false),
    'canWithdraw', v_case.filed_by = v_viewer and v_case.status in ('answering', 'deciding', 'confirming'),
    'history', (select jsonb_agg(jsonb_build_object('action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                         'by', public._commission_negligence_person(v.actor_id)) order by v.created_at)
                  from commission_negligence_case_events v where v.case_id = v_case.id))
    || case when v_case.status = 'decided' then jsonb_build_object('outcome', public._commission_negligence_outcome(v_case, v_viewer)) else '{}'::jsonb end;
end;
$$;

-- Who may call what. ----------------------------------------------------------------------------------------
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('_commission_negligence_rates_of', '_commission_negligence_reason', '_commission_inputs_negligence', '_commission_cut_negligence',
                         '_commission_blockers_negligence', '_commission_negligence_charges_of', '_commission_lines_paid', '_commission_release_charges',
                         '_commission_charges_shown', '_commission_negligence_leave_charges', '_commission_negligence_took_effect', '_commission_negligence_outcome',
                         '_commission_release_cut_state', '_commission_release_finalise', '_commission_release_amounts',
                         '_approval_negligence_case_before_answer', '_approval_negligence_case_apply')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('commission_set_negligence_rates', 'commission_release', 'commission_release_card', 'commission_person', 'commission_negligence_case')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
