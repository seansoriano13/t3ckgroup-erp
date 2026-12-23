-- #1908 (spec #1898, ADR 0067): the KPI Score lowers a release share by the policy's table, and the chain of
-- cuts that the Negligence Case (#1910) and the yearly sales target (#1911) join.
--
-- THE CHAIN. A cut is worked out per SHARE (one Sales role or Position of one person on one SOR), because some
-- cuts reach only one Commission Department. _commission_share_steps lists a share's steps in their order: kpi,
-- sales_target, negligence, adjustment. Each takes its percentage off the exact amount the one before left, so
-- cuts are never added up. A person's amount is rounded once, at the end. The amount shown for a cut is the
-- difference of the rounded running total, so share - cuts = paid, and released + kept by the company + not
-- assigned + rounding = the pool, to the centavo. Whoever is not Regular loses the rest last (#1902).
-- Each kind of cut has three small functions, and nothing else knows about it:
--   _commission_inputs_<kind>(release, people)   what it is worked out from, once per release. Kept on Approval.
--   _commission_cut_<kind>(release, sor, employee, department, is_sales, inputs)   the steps for one share.
--   _commission_blockers_<kind>(release, people, inputs)   what has to be settled before the final approval.
-- Those of sales_target and negligence are empty until #1911 and #1910 replace them. Whatever changes a cut takes
-- _commission_lock_releases(false) first and ends with _commission_release_cuts_moved(why).
--
-- WHEN IT IS FIXED. The cuts of a Draft are live, also on a line Management already approved: that copy keeps
-- the shares before cuts and its rates, and the cuts are laid over it. Approving a line cannot be what fixes
-- them, because lines are approved before every score is in, and the sales result moves until the release is
-- approved. They are fixed by _commission_release_finalise, on the second Final Approver's yes: every score,
-- table row, percentage, reason and amount. After that nothing moves. So that nobody's yes covers figures they
-- did not see, the fingerprint of the final approval has the cuts in it (not the employment status, #1902), and
-- a first yes given for other cuts is cleared, with a line in the history, and both are asked again.
--
-- WHO SEES WHAT is as before (ADR 0065): a cut goes only to whoever may see that share. On a Draft the person
-- sees their own live cuts as an estimate. A Commission Adjustment on a Draft goes to the full view only: for
-- everyone else the figures are worked out without it, so it cannot be guessed from what is left.
--
-- No percentage is here: the KPI table is typed on the Formula tab. The helpers (a leading _) check no caller
-- and are granted to nobody: only the commission functions call them.

-- Settings. -------------------------------------------------------------------------------------------------

create table if not exists public.commission_cut_start (
  only_one boolean primary key default true check (only_one),
  starts_on date not null,
  updated_at timestamptz not null default now()
);
comment on table public.commission_cut_start is
  'The day cuts start (#1908): KPI cuts apply to a release whose Commission Cycle starts on or after it. One row, changed on the Formula tab.';
alter table public.commission_cut_start enable row level security;
revoke all on public.commission_cut_start from public, anon, authenticated;
grant select on public.commission_cut_start to authenticated;
drop policy if exists commission_cut_start_read on public.commission_cut_start;
create policy commission_cut_start_read on public.commission_cut_start for select to authenticated using (true);
-- The day in ADR 0067.
insert into public.commission_cut_start (starts_on) values ('2027-04-01') on conflict do nothing;

create table if not exists public.commission_kpi_bands (
  from_score smallint primary key check (from_score between 0 and 100),
  to_score smallint not null check (to_score between 0 and 100),
  keep_percent numeric(5, 2) check (keep_percent between 0 and 100),
  constraint commission_kpi_bands_order check (from_score <= to_score),
  constraint commission_kpi_bands_lowest check ((from_score = 0) = (keep_percent is null))
);
comment on table public.commission_kpi_bands is
  'The policy''s KPI table (#1908): how much of a share a person keeps at each KPI Score. The row that holds 0 has no percentage: both Commission Final Approvers agree on one per person. Typed on the Formula tab; empty until then.';
alter table public.commission_kpi_bands enable row level security;
revoke all on public.commission_kpi_bands from public, anon, authenticated;
grant select on public.commission_kpi_bands to authenticated;
drop policy if exists commission_kpi_bands_read on public.commission_kpi_bands;
create policy commission_kpi_bands_read on public.commission_kpi_bands for select to authenticated using (true);

create table if not exists public.commission_kpi_reviews (
  employee_id uuid not null references public.employees(id) on delete cascade,
  cycle_start date not null,
  -- What was decided is for this score only: a score that is changed later is looked at again.
  score smallint not null check (score between 0 and 100),
  keep_percent numeric(5, 2) not null check (keep_percent between 0 and 100),
  reason text not null,
  proposed_by uuid references public.employees(id) on delete set null,
  proposed_at timestamptz not null,
  -- Null with agreed_at set: the score is a Final Approver's own, so the other one decided alone.
  agreed_by uuid references public.employees(id) on delete set null,
  agreed_at timestamptz,
  primary key (employee_id, cycle_start)
);
comment on table public.commission_kpi_reviews is
  'What a person with a KPI Score in the lowest band keeps (#1908): the last percentage proposed, and whether both Commission Final Approvers agreed. Its history is in commission_kpi_events.';
alter table public.commission_kpi_reviews enable row level security;
revoke all on public.commission_kpi_reviews from public, anon, authenticated;

alter table public.commission_kpi_events add column if not exists percent numeric(5, 2);
alter table public.commission_kpi_events drop constraint if exists commission_kpi_events_action_check;
alter table public.commission_kpi_events add constraint commission_kpi_events_action_check
  check (action in ('typed', 'changed', 'questioned', 'answered', 'fixed', 'keep_proposed', 'keep_agreed', 'keep_decided'));

alter table public.commission_change_log drop constraint if exists commission_change_log_subject_check;
-- Every subject of #1898, in each file that sets this list: running one file again never takes a later one's away.
alter table public.commission_change_log add constraint commission_change_log_subject_check
  check (subject in ('position_holders', 'sor_departments', 'manager_position', 'grade_points', 'kpi_bands', 'cut_start',
                     'negligence_rates', 'sales_target', 'sales_target_bands'));

alter table public.commission_releases add column if not exists cut_inputs jsonb;
comment on column public.commission_releases.cut_inputs is
  'What every cut was worked out from when the release was approved (#1908): one key per kind of cut, from _commission_cut_inputs. Null on a Draft, and on a release approved before #1908.';

create or replace function public._commission_cuts_start()
returns date
language sql
stable
set search_path = public
as $$ select s.starts_on from commission_cut_start s $$;

-- Whether KPI cuts and Negligence Cases count on this release: its Commission Cycle starts on or after the day cuts
-- start. The catch-up has no cycle.
create or replace function public._commission_cuts_apply(p_release public.commission_releases)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(p_release.kind <> 'catch_up' and p_release.coverage_start >= public._commission_cuts_start(), false);
$$;

-- The three functions of the two kinds of cut that come later: empty, and made only while there are none, so that
-- running this file again leaves #1910's and #1911's as they are.
do $do$
declare
  v_kind text;
begin
  foreach v_kind in array array['sales_target', 'negligence'] loop
    if to_regprocedure(format('public._commission_inputs_%s(uuid, uuid[])', v_kind)) is null then
      execute format($f$create function public._commission_inputs_%s(p_release_id uuid, p_people uuid[])
        returns jsonb language sql stable set search_path = public as $$ select null::jsonb $$$f$, v_kind);
    end if;
    if to_regprocedure(format('public._commission_cut_%s(uuid, uuid, uuid, uuid, boolean, jsonb)', v_kind)) is null then
      execute format($f$create function public._commission_cut_%s(
          p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
        returns table (percent numeric, reason text, detail jsonb)
        language sql stable set search_path = public as $$ select null::numeric, null::text, null::jsonb where false $$$f$, v_kind);
    end if;
    if to_regprocedure(format('public._commission_blockers_%s(uuid, uuid[], jsonb)', v_kind)) is null then
      execute format($f$create function public._commission_blockers_%s(p_release_id uuid, p_people uuid[], p_inputs jsonb)
        returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
        language sql stable set search_path = public as $$ select null::text, null::uuid, null::uuid, null::text where false $$$f$, v_kind);
    end if;
  end loop;
end;
$do$;

-- KPI: what it is worked out from. --------------------------------------------------------------------------

-- An Approved release used this person's score of this cycle, so neither it nor what they keep can change.
create or replace function public._commission_kpi_score_used(p_employee_id uuid, p_cycle date)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (select 1 from commission_releases r
                  where r.status <> 'draft' and r.kind <> 'catch_up' and r.coverage_start = p_cycle
                    and r.cut_inputs->'kpi'->'people'->(p_employee_id::text)->>'score' is not null);
$$;

-- null where KPI cuts do not apply to the release, else
--   { cycleStart, cycleEnd, cycle (its name), table: [{ from, to, keep }],
--     people: { <employee id>: { score, source, fixed, open, from, to, keep, review } } }
-- keep: the percentage of the share they keep, null while it is not known. review: what the Final Approvers
-- decided for a score in the lowest band, or have only proposed so far (agreed false).
create or replace function public._commission_inputs_kpi(p_release_id uuid, p_people uuid[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
           'cycleStart', r.coverage_start, 'cycleEnd', r.coverage_end, 'cycle', public._commission_kpi_cycle_name(r.coverage_start),
           'table', coalesce((select jsonb_agg(jsonb_build_object('from', b.from_score, 'to', b.to_score, 'keep', b.keep_percent) order by b.from_score desc)
                                from commission_kpi_bands b), '[]'::jsonb),
           'people', coalesce((
             select jsonb_object_agg(s.employee_id, jsonb_build_object(
                      'score', s.score, 'source', s.source, 'fixed', s.fixed, 'open', s.open,
                      'from', b.from_score, 'to', b.to_score,
                      'keep', case when b.from_score = 0 then case when v.agreed_at is not null then v.keep_percent end else b.keep_percent end)
                    || case when v.employee_id is null then '{}'::jsonb else jsonb_build_object('review', jsonb_build_object(
                         'percent', v.keep_percent, 'reason', v.reason, 'agreed', v.agreed_at is not null, 'alone', v.agreed_at is not null and v.agreed_by is null,
                         'proposedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.proposed_by), 'proposedAt', v.proposed_at,
                         'agreedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.agreed_by), 'agreedAt', v.agreed_at)) end)
               from public._commission_kpi_standings(p_people, r.coverage_start) s
               left join commission_kpi_bands b on s.score between b.from_score and b.to_score
               left join commission_kpi_reviews v on b.from_score = 0 and v.employee_id = s.employee_id and v.cycle_start = r.coverage_start and v.score = s.score), '{}'::jsonb))
    from commission_releases r
   where r.id = p_release_id and public._commission_cuts_apply(r);
$$;

-- Everything the cuts of a release are worked out from, for these people: one key per kind of cut. Read once per
-- release, not per share. A kind with none has no key. The final approval keeps it in commission_releases.cut_inputs.
create or replace function public._commission_cut_inputs(p_release_id uuid, p_people uuid[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_object_agg(x.kind, x.inputs) filter (where x.inputs is not null), '{}'::jsonb)
    from (values ('startsOn', to_jsonb(public._commission_cuts_start())),
                 ('kpi', public._commission_inputs_kpi(p_release_id, p_people)),
                 ('sales_target', public._commission_inputs_sales_target(p_release_id, p_people)),
                 ('negligence', public._commission_inputs_negligence(p_release_id, p_people))) x(kind, inputs);
$$;

-- The steps of one share. -----------------------------------------------------------------------------------
-- Each returns no row, or one row per cut in the order they apply: percent taken off (0 to 100) of what is left,
-- the reason in everyday words (whoever sees the share reads it), and detail (the full view only).
-- p_inputs: this kind's own key of _commission_cut_inputs.

create or replace function public._commission_cut_kpi(
  p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
returns table (percent numeric, reason text, detail jsonb)
language sql
stable
set search_path = public
as $$
  select 100 - (k.person->>'keep')::numeric,
         'A score of ' || (k.person->>'score') || ' for ' || (p_inputs->>'cycle') || '. '
           || case when k.person->'review' is null then 'The KPI table pays '
                   when (k.person->'review'->>'alone')::boolean then 'The other Commission Final Approver decided to pay '
                   else 'Both Commission Final Approvers agreed to pay ' end
           || trim_scale((k.person->>'keep')::numeric) || '% of the share.',
         k.person - 'fixed' - 'open'
    from (select p_inputs->'people'->(p_employee_id::text) as person) k
   where k.person->>'keep' is not null;
$$;

-- What Management typed on the line. It cannot change once the line is approved.
create or replace function public._commission_cut_adjustment(
  p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
returns table (percent numeric, reason text, detail jsonb)
language sql
stable
set search_path = public
as $$
  select a.percent, a.reason, jsonb_build_object('setBy', a.set_by, 'setAt', a.set_at)
    from commission_release_lines l
    join commission_release_adjustments a on a.line_id = l.id and a.employee_id = p_employee_id
   where l.release_id = p_release_id and l.opportunity_id = p_opportunity_id;
$$;

-- The one list of a share's steps, in the order they apply. step: 1001 is the first KPI step, 3002 the second
-- Negligence Case. Step 5000 is not here: whoever is not Regular is known only when the release is approved.
create or replace function public._commission_share_steps(
  p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb)
returns table (step integer, key text, percent numeric, reason text, detail jsonb)
language sql
stable
set search_path = public
as $$
  select 1000 + c.n::integer, 'kpi', c.percent, c.reason, c.detail
    from public._commission_cut_kpi(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'kpi')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 2000 + c.n::integer, 'sales_target', c.percent, c.reason, c.detail
    from public._commission_cut_sales_target(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'sales_target')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 3000 + c.n::integer, 'negligence', c.percent, c.reason, c.detail
    from public._commission_cut_negligence(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'negligence')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 4000 + c.n::integer, 'adjustment', c.percent, c.reason, c.detail
    from public._commission_cut_adjustment(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, null)
         with ordinality as c(percent, reason, detail, n)
  order by 1;
$$;

-- The arithmetic. -------------------------------------------------------------------------------------------

-- Applies the steps of one share, or of all of a person's shares together: [{ amount, steps: [...] }] ->
-- { cuts: [{ key, percent, amount, reason, detail }], paid (rounded), left (exact) }. A step that several shares
-- have in common is one cut. A step that takes nothing off is left out.
create or replace function public._commission_cut_chain(p_shares jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_left numeric[] := array(select (s.value->>'amount')::numeric from jsonb_array_elements(p_shares) with ordinality s order by s.ordinality);
  v_total numeric := coalesce((select sum(x) from unnest(v_left) x), 0);
  v_next numeric;
  v_cuts jsonb := '[]'::jsonb;
  v_at integer;
  c record;
begin
  for c in
    select x.step, x.key, x.percent, x.reason, x.detail, array_agg(s.ordinality::integer) as shares
      from jsonb_array_elements(p_shares) with ordinality s
     cross join lateral jsonb_to_recordset(s.value->'steps') as x(step integer, key text, percent numeric, reason text, detail jsonb)
     where x.percent > 0
     group by x.step, x.key, x.percent, x.reason, x.detail
     order by x.step, x.reason, x.detail::text
  loop
    foreach v_at in array c.shares loop
      v_left[v_at] := v_left[v_at] * (100 - c.percent) / 100;
    end loop;
    v_next := (select sum(x) from unnest(v_left) x);
    v_cuts := v_cuts || (jsonb_build_object('key', c.key, 'amount', round(v_total, 2) - round(v_next, 2), 'reason', c.reason)
      || case when c.key = 'not_regular' then '{}'::jsonb else jsonb_build_object('percent', c.percent) end
      || case when c.detail is null then '{}'::jsonb else jsonb_build_object('detail', c.detail) end);
    v_total := v_next;
  end loop;
  return jsonb_build_object('cuts', v_cuts, 'paid', round(v_total, 2), 'left', v_total);
end;
$$;

-- The Commission Department a part of a line's figures belongs to, and whether it is a Sales share.
create or replace function public._commission_part_department(p_part jsonb)
returns table (department_id uuid, is_sales boolean)
language sql
stable
set search_path = public
as $$
  select d.id, p_part ? 'role' or coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
    from (select 1) one
    left join lateral (
      select d.id, d.key, d.name
        from commission_departments d
       where case when p_part ? 'role' then d.key = 'sales' or lower(d.name) = 'sales'
                  else d.id = coalesce((select p.department_id from commission_positions p where p.id = (p_part->>'positionId')::uuid),
                                       -- The Position is gone since the line was approved: the copy still has the name.
                                       (select n.id from commission_departments n where n.name = p_part->>'department')) end
       order by coalesce(d.key = 'sales', false) desc limit 1) d on true;
$$;

-- What a cut shows to whoever may see the share: not how it was worked out.
create or replace function public._commission_cuts_shown(p_cuts jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_agg(c.value - 'detail' order by c.ordinality), '[]'::jsonb)
    from jsonb_array_elements(p_cuts) with ordinality c;
$$;

-- A line's figures with every cut laid over them: each part gets paid (exact, as its amount is) and cuts, each
-- person cuts and their releaseAmount, the line its totals. p_inputs null: the release is approved, so the cuts
-- are the ones in the copy; a copy older than #1908 has only its Commission Adjustment and Regular rule.
-- p_people: only these people, and no totals. p_typed false: as if no Commission Adjustment was typed.
create or replace function public._commission_figures_cut(
  p_release_id uuid, p_opportunity_id uuid, p_figures jsonb, p_inputs jsonb, p_people uuid[], p_typed boolean)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_people jsonb;
begin
  select coalesce(jsonb_agg(p.value order by p.ordinality), '[]'::jsonb) into v_people
    from jsonb_array_elements(p_figures->'people') with ordinality p
   where p_people is null or (p.value->'employee'->>'id')::uuid = any (p_people);

  if p_inputs is not null or exists (select 1 from jsonb_array_elements(v_people) p where not p ? 'cuts') then
    with share as (
      select p.ordinality as n, p.value as person, x.ordinality as m, x.value as part, s.steps
        from jsonb_array_elements(v_people) with ordinality p
       cross join lateral jsonb_array_elements(p.value->'parts') with ordinality x
       cross join lateral (select (p.value->'employee'->>'id')::uuid as id) e
       cross join lateral public._commission_part_department(x.value) d
       cross join lateral (
         select coalesce(jsonb_agg(to_jsonb(q) order by q.step), '[]'::jsonb) as steps
           from (select t.step, t.key, t.percent, t.reason, t.detail
                   from public._commission_share_steps(p_release_id, p_opportunity_id, e.id, d.department_id, d.is_sales, p_inputs) t
                  where p_inputs is not null and (p_typed or t.key <> 'adjustment')
                 union all
                 select 4001, 'adjustment', (p.value->'adjustment'->>'percent')::numeric, p.value->'adjustment'->>'reason', null
                  where p_inputs is null and p.value->'adjustment'->>'percent' is not null
                 union all
                 select 5000, 'not_regular', 100, 'Not a Regular employee when the release was approved', null
                  where p_inputs is null and p.value ? 'notRegular') q) s
    ), done as (
      select share.n, jsonb_agg(share.part || jsonb_build_object('paid', c.chain->'left', 'cuts', public._commission_cuts_shown(c.chain->'cuts')) order by share.m) as parts,
             public._commission_cut_chain(jsonb_agg(jsonb_build_object('amount', share.part->'amount', 'steps', share.steps) order by share.m)) as chain
        from share
       cross join lateral (select public._commission_cut_chain(jsonb_build_array(jsonb_build_object('amount', share.part->'amount', 'steps', share.steps))) as chain) c
       group by share.n
    )
    select coalesce(jsonb_agg(p.value || jsonb_build_object('parts', coalesce(done.parts, '[]'::jsonb), 'cuts', coalesce(done.chain->'cuts', '[]'::jsonb),
                                                            'releaseAmount', coalesce(done.chain->'paid', to_jsonb(0))) order by p.ordinality), '[]'::jsonb)
      into v_people
      from jsonb_array_elements(v_people) with ordinality p left join done on done.n = p.ordinality;
  end if;

  p_figures := p_figures || jsonb_build_object('people', v_people);
  return case when p_inputs is null or p_people is not null or not p_figures ? 'commissionPool' then p_figures
              else public._commission_figures_added_up(p_figures) end;
end;
$$;

-- One release's lines with their cuts, worked out once for all of them: raw is the figures before cuts (the copy
-- of an approved line, live otherwise), figures has the cuts. p_people and p_typed as above; p_lines: only these.
create or replace function public._commission_release_cut_lines(
  p_release_id uuid, p_people uuid[] default null, p_typed boolean default true, p_lines uuid[] default null)
returns table (line_id uuid, raw jsonb, figures jsonb)
language sql
stable
set search_path = public
as $$
  with line as materialized (
    select l.id, l.opportunity_id, public._commission_release_line_copy(l) as raw
      from commission_release_lines l
     where l.release_id = p_release_id and l.status = 'in_release' and (p_lines is null or l.id = any (p_lines))
  ), known as materialized (
    select case when r.status = 'draft' then public._commission_cut_inputs(r.id, array(
             select distinct (p->'employee'->>'id')::uuid from line cross join lateral jsonb_array_elements(line.raw->'people') p
              where jsonb_array_length(p->'parts') > 0 and (p_people is null or (p->'employee'->>'id')::uuid = any (p_people)))) end as inputs
      from commission_releases r where r.id = p_release_id
  )
  select line.id, line.raw, public._commission_figures_cut(p_release_id, line.opportunity_id, line.raw, known.inputs, p_people, p_typed)
    from line cross join known;
$$;

-- What still has to be settled before the final approval. ---------------------------------------------------
-- Each source returns a row per thing that is open: its kind, the person or the SOR it is about, and a sentence
-- that says who has to do what. p_people: who is paid from this release if it is approved now. Someone who is not
-- Regular is not in it: they get nothing, so their score holds nobody up. p_inputs: this kind's own key.

create or replace function public._commission_blockers_kpi(p_release_id uuid, p_people uuid[], p_inputs jsonb)
returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
language sql
stable
set search_path = public
as $$
  with cycle as (
    select w.*, p_inputs->>'cycle' as name from public._commission_kpi_window((p_inputs->>'cycleStart')::date) w
     where p_inputs is not null and cardinality(p_people) > 0
  ), person as (
    select e.id, e.name, k.score, coalesce(d.name, 'a Commission Final Approver') as decider,
           case when k.score->>'open' is not null then k.score->>'open'
                when cycle.is_closed and not (k.score->>'fixed')::boolean then 'not_fixed'
                when (k.score->>'fixed')::boolean and (k.score->>'from')::integer = 0 and k.score->>'keep' is null then 'review' end as waits
      from cycle
      join employees e on e.id = any (p_people)
     cross join lateral (select p_inputs->'people'->(e.id::text) as score) k
      left join employees d on d.id = public._commission_kpi_decider(e.id)
  )
  select 'kpi_table', null::uuid, null::uuid, 'The KPI table is not typed yet. A Super Admin types it on the Formula tab.'
    from cycle where p_inputs->'table' = '[]'::jsonb
  union all
  select 'kpi_grade_points', null, null, 'What each grade is worth is not typed yet, so there are no KPI Scores. A Super Admin types it on the Formula tab.'
    from cycle where exists (select 1 from person where waits = 'grade_points')
  union all
  select 'kpi_window', null, null,
         case when is_over then 'KPI Scores for ' || name || ' can be questioned until ' || to_char(questions_until, 'FMMon FMDD, YYYY') || '. They are final after that.'
              else 'The cycle ' || name || ' ends on ' || to_char(cycle_end, 'FMMon FMDD, YYYY') || '. Its KPI Scores are final after ' || to_char(questions_until, 'FMMon FMDD, YYYY') || '.' end
    from cycle where not is_closed
  union all
  select 'kpi_' || waits, id, null,
         case waits
           when 'to_type' then name || ' has no KPI Score yet. ' || decider || ' has to type it.'
           when 'question' then name || ' asked a question about their KPI Score. ' || decider || ' has to answer it.'
           when 'not_fixed' then 'The KPI Score of ' || name || ' is not final yet. Open it on the Scores tab and try again.'
           else name || ' has a KPI Score of ' || (score->>'score') || ', in the lowest row of the KPI table. '
                || case when id in (first_id, second_id) then decider || ' has to decide what they keep.'
                        when score->'review'->'proposedBy'->>'id' = first_id::text then first_name || ' proposed ' || trim_scale((score->'review'->>'percent')::numeric) || '%. ' || second_name || ' has to agree.'
                        when score->'review'->'proposedBy'->>'id' = second_id::text then second_name || ' proposed ' || trim_scale((score->'review'->>'percent')::numeric) || '%. ' || first_name || ' has to agree.'
                        else first_name || ' and ' || second_name || ' have to agree on what they keep.' end end
    from (select person.*, a.id as first_id, coalesce(a.name, 'the first Commission Final Approver') as first_name,
                 b.id as second_id, coalesce(b.name, 'the second Commission Final Approver') as second_name
            from person
            left join employees a on a.id = public._commission_final_approver(1)
            left join employees b on b.id = public._commission_final_approver(2)
           where waits is not null and waits <> 'grade_points' order by person.name, person.id) p;
$$;

-- The one list of what holds up the final approval of a release. p_people: everyone with a share on its lines.
create or replace function public._commission_release_blockers(p_release_id uuid, p_people uuid[])
returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
language sql
stable
set search_path = public
as $$
  with paid as materialized (
    select array(select x from unnest(p_people) x where (select e.regular from public._commission_employment(x) e)) as people
  ), known as materialized (
    select paid.people, public._commission_cut_inputs(p_release_id, paid.people) as inputs from paid
  )
  select b.* from known cross join lateral public._commission_blockers_kpi(p_release_id, known.people, known.inputs->'kpi') b
  union all
  select b.* from known cross join lateral public._commission_blockers_sales_target(p_release_id, known.people, known.inputs->'sales_target') b
  union all
  select b.* from known cross join lateral public._commission_blockers_negligence(p_release_id, known.people, known.inputs->'negligence') b;
$$;

-- Everyone with a share on the release's approved lines.
create or replace function public._commission_release_people(p_release_id uuid)
returns uuid[]
language sql
stable
set search_path = public
as $$
  select array(select distinct (p->'employee'->>'id')::uuid
                 from commission_release_lines l cross join lateral jsonb_array_elements(l.approved_figures->'people') p
                where l.release_id = p_release_id and l.status = 'in_release' and jsonb_array_length(p->'parts') > 0);
$$;

-- As in 1901, and nothing the cuts need is open either: only then are the Final Approvers told. Volatile: it fixes the
-- scores that are due first, as whatever reads them does, so one nobody opened yet holds nothing up.
create or replace function public._commission_release_is_ready(p_release_id uuid)
returns boolean
language plpgsql
volatile security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = other definers).
declare
  v_release commission_releases;
  v_people uuid[];
begin
  -- What is open is worked out only once no line waits.
  if public._commission_release_waiting(p_release_id) > 0
     or not coalesce((public._approval_commission_release_card(p_release_id)->>'listable')::boolean, false) then
    return false;
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  v_people := public._commission_release_people(p_release_id);
  if public._commission_cuts_apply(v_release) then
    perform public._commission_kpi_settle(v_release.coverage_start, v_people);
  end if;
  return not exists (select 1 from public._commission_release_blockers(p_release_id, v_people));
end;
$$;

-- A yes covers the cuts it was given for. -------------------------------------------------------------------

-- The cut figures of a Draft with every line approved: what each person is paid on each line, and why.
create or replace function public._commission_release_cut_state(p_release_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  select md5(coalesce(string_agg(c.line_id || (
           select coalesce(jsonb_agg(jsonb_build_array(p->'employee'->'id', p->'releaseAmount', public._commission_cuts_shown(p->'cuts')) order by p->'employee'->>'id'), '[]'::jsonb)
             from jsonb_array_elements(c.figures->'people') p)::text, ',' order by c.line_id), ''))
    from public._commission_release_cut_lines(p_release_id) c;
$$;

-- The Final Approvers whose standing yes was given for other cuts than the release has now.
create or replace function public._commission_release_stale_yeses(p_release_id uuid)
returns uuid[]
language sql
stable
set search_path = public
as $$
  with yes as (
    select a.id, (select v.detail->>'cutState' from commission_release_events v
                   where v.release_id = p_release_id and v.action = 'final_approved' and v.actor_id = a.id
                   order by v.created_at desc limit 1) as seen
      from (select public._commission_final_approver(place) as id from generate_series(1, 2) place) a
     where public._commission_release_final_yes(p_release_id, a.id) is not null
  )
  select coalesce((select array_agg(yes.id) from yes
                    where yes.seen is distinct from (select public._commission_release_cut_state(p_release_id))), '{}');
$$;

-- To be called last by whatever changed something a cut is worked out from. A first yes on the Draft that was
-- given for other cuts is cleared, with the reason in the release's history, and both are asked again. It also tells
-- them when the Draft waited for just this.
create or replace function public._commission_release_cuts_moved(p_reason text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_draft uuid := (select r.id from commission_releases r where r.status = 'draft');
begin
  if v_draft is not null and cardinality(public._commission_release_stale_yeses(v_draft)) > 0 then
    perform public._approval_commission_release_changed(v_draft, p_reason);
  end if;
  perform public._commission_release_ask();
end;
$$;

-- Typing the settings. --------------------------------------------------------------------------------------

-- Sets the whole KPI table at once: a list of rows, each with from and to (the first and last score it is for) and
-- keep (the percentage a person keeps). Super Admin only. Each score from 0 to 100 is in exactly one row. The row that
-- holds 0 takes no percentage: its keep is null.
create or replace function public.commission_set_kpi_bands(p_bands jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_next integer := 0;
  v_old jsonb;
  v_new jsonb;
  b record;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set the KPI table.' using errcode = '42501';
  end if;
  if p_bands is null or jsonb_typeof(p_bands) <> 'array' or jsonb_array_length(p_bands) < 2 then
    raise exception 'Type at least two rows: the lowest one and one above it.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_bands) x
              where jsonb_typeof(x->'from') is distinct from 'number' or jsonb_typeof(x->'to') is distinct from 'number'
                 or coalesce(jsonb_typeof(x->'keep'), 'null') not in ('number', 'null')) then
    raise exception 'Each row needs a first score, a last score and what the person keeps.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_bands) x cross join lateral unnest(array[(x->>'from')::numeric, (x->>'to')::numeric]) n
              where n not between 0 and 100 or n <> trunc(n)) then
    raise exception 'Scores are whole numbers from 0 to 100.' using errcode = '22023';
  end if;
  for b in
    select (x->>'from')::numeric::integer as first, (x->>'to')::numeric::integer as last, (x->>'keep')::numeric as keep
      from jsonb_array_elements(p_bands) x order by 1, 2
  loop
    if b.first > b.last then
      raise exception 'The row from % to % goes the wrong way. Type the lower score first.', b.first, b.last using errcode = '22023';
    elsif b.first > v_next then
      raise exception 'There is a gap: no row holds %.', case when b.first - 1 = v_next then v_next::text else v_next || ' to ' || b.first - 1 end using errcode = '22023';
    elsif b.first < v_next then
      raise exception 'Two rows overlap: both hold %.', b.first using errcode = '22023';
    elsif b.first = 0 and b.keep is not null then
      raise exception 'The lowest row takes no percentage: both Commission Final Approvers agree on one per person.' using errcode = '22023';
    elsif b.first > 0 and (b.keep is null or b.keep not between 0 and 100 or b.keep <> round(b.keep, 2)) then
      raise exception 'Type what a person keeps with a score from % to %: 0 to 100 percent, at most two decimals.', b.first, b.last using errcode = '22023';
    end if;
    v_next := b.last + 1;
  end loop;
  if v_next <= 100 then
    raise exception 'There is a gap: no row holds %.', case when v_next = 100 then '100' else v_next || ' to 100' end using errcode = '22023';
  end if;

  perform public._commission_lock_releases(false);
  -- One change at a time, so the history shows the true old values.
  lock table commission_kpi_bands in share row exclusive mode;
  select coalesce(jsonb_agg(jsonb_build_object('from', from_score, 'to', to_score, 'keep', keep_percent) order by from_score desc), '[]'::jsonb)
    into v_old from commission_kpi_bands;
  delete from commission_kpi_bands where true;
  insert into commission_kpi_bands (from_score, to_score, keep_percent)
  select (x->>'from')::numeric, (x->>'to')::numeric, (x->>'keep')::numeric from jsonb_array_elements(p_bands) x;
  select jsonb_agg(jsonb_build_object('from', from_score, 'to', to_score, 'keep', keep_percent) order by from_score desc)
    into v_new from commission_kpi_bands;

  if v_new is distinct from v_old then
    insert into commission_change_log (subject, label, old_value, new_value, actor_id)
    values ('kpi_bands', 'KPI table', v_old, v_new, v_actor);
    perform public._commission_release_cuts_moved('The KPI table changed.');
  end if;
end;
$$;

-- Moves the day cuts start. Super Admin only, and never to a day that would give an Approved release cuts it
-- was approved without, or take away the ones it has.
create or replace function public.commission_set_cut_start(p_day date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old date;
  v_first date := (select min(k.cycle_start) from commission_kpi_cycles k);
  v_release text;
begin
  if v_actor is null or not exists (select 1 from public._access_held h
                  where h.employee_id = v_actor and h.level = 'full' and h.right_key in ('super_admin')) then
    raise exception 'Only a Super Admin can set the day cuts start.' using errcode = '42501';
  end if;
  if p_day is null or not isfinite(p_day) then
    raise exception 'Pick a day.' using errcode = '22023';
  elsif p_day < v_first then
    raise exception 'KPI Scores are decided only from the cycle that starts on %. Pick that day or a later one.', to_char(v_first, 'FMMon FMDD, YYYY')
      using errcode = '22023';
  end if;
  -- Alone: no release is being approved while this moves.
  perform public._commission_lock_releases(true);
  select s.starts_on into v_old from commission_cut_start s for update;
  if p_day = v_old then
    return;
  end if;
  select public._commission_release_name(r) into v_release
    from commission_releases r
   where r.status <> 'draft' and r.kind <> 'catch_up' and (r.coverage_start >= v_old) <> (r.coverage_start >= p_day)
   order by r.coverage_start limit 1;
  if found then
    raise exception 'The % release is already Approved, and this day would change whether it has cuts. Pick another day.', v_release using errcode = 'AP409';
  end if;
  update commission_cut_start set starts_on = p_day, updated_at = now() where only_one;
  insert into commission_change_log (subject, label, old_value, new_value, actor_id)
  values ('cut_start', 'Day cuts start', jsonb_build_array(jsonb_build_object('startsOn', v_old)), jsonb_build_array(jsonb_build_object('startsOn', p_day)), v_actor);
  perform public._commission_release_cuts_moved('The day cuts start changed.');
end;
$$;

-- A score in the lowest row of the KPI table. ---------------------------------------------------------------
-- Both Commission Final Approvers agree on what the person keeps: one proposes a percentage with a reason, the
-- other agrees or proposes another. Nobody decides on their own pay, and there are only two of them, so for the
-- score of a Final Approver the other one decides alone. It can change until a release that used it is Approved.
-- The person reads every step in the history of their score.

-- What is still open about it: 'to_decide', 'to_agree' (one of them proposed), or null. A proposal of someone who
-- left the list since is none.
create or replace function public._commission_kpi_review_state(p_employee_id uuid, p_cycle date, p_score integer, p_fixed boolean)
returns text
language sql
stable
set search_path = public
as $$
  select case when v.agreed_at is not null then null when public._commission_is_final_approver(v.proposed_by) then 'to_agree' else 'to_decide' end
    from commission_kpi_bands b
    left join commission_kpi_reviews v on v.employee_id = p_employee_id and v.cycle_start = p_cycle and v.score = p_score
   where b.from_score = 0 and p_score <= b.to_score and p_fixed and p_cycle >= public._commission_cuts_start()
     -- Nothing uses the score any more once the cycle's release is approved.
     and not exists (select 1 from commission_releases r where r.status <> 'draft' and r.kind <> 'catch_up' and r.coverage_start = p_cycle);
$$;

-- What this score does to the person's commission: null where the cycle has no cuts. Once a release used it, as
-- it was then.
create or replace function public._commission_kpi_pay(p_employee_id uuid, p_cycle date, p_score integer)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('release', jsonb_build_object('kind', c.release_kind, 'year', c.release_year), 'used', u.person is not null)
         || case when u.person is not null then jsonb_build_object('from', u.person->'from', 'to', u.person->'to', 'keep', u.person->'keep')
                 else jsonb_build_object('from', b.from_score, 'to', b.to_score,
                        'keep', case when b.from_score = 0 then (select v.keep_percent from commission_kpi_reviews v
                                  where v.employee_id = p_employee_id and v.cycle_start = p_cycle and v.score = p_score and v.agreed_at is not null)
                                else b.keep_percent end) end
    from public._commission_cycle(p_cycle) c
    left join commission_kpi_bands b on p_score between b.from_score and b.to_score
    left join lateral (select r.cut_inputs->'kpi'->'people'->(p_employee_id::text) as person from commission_releases r
                        where r.status <> 'draft' and r.kind <> 'catch_up' and r.coverage_start = c.cycle_start
                          and public._commission_kpi_score_used(p_employee_id, c.cycle_start)) u on true
   where c.cycle_start >= public._commission_cuts_start();
$$;

-- For the two functions below: checks that this person may decide it now, and returns the score.
create or replace function public._commission_kpi_review_open(p_actor uuid, p_employee_id uuid, p_cycle date)
returns integer
language plpgsql
set search_path = public
as $$
declare
  w record;
  s record;
begin
  if p_actor is null or not public._commission_is_final_approver(p_actor) then
    raise exception 'Only the two Commission Final Approvers decide this.' using errcode = '42501';
  elsif p_actor = p_employee_id then
    raise exception 'You can''t decide what you keep yourself. The other Commission Final Approver does.' using errcode = '42501';
  elsif num_nonnulls(public._commission_final_approver(1), public._commission_final_approver(2)) < 2 then
    raise exception 'This needs both Commission Final Approvers. Ask a Super Admin to set both in Settings > Approvers.' using errcode = '22023';
  end if;
  -- Not while a release that uses it is being approved.
  perform public._commission_lock_releases(false);
  if not exists (select 1 from employees e where e.id = p_employee_id and not coalesce(e.is_deleted, false)) then
    raise exception 'That person was not found.' using errcode = 'P0002';
  end if;
  select * into w from public._commission_kpi_window(p_cycle);
  if w.cycle_start is null or not w.counts or w.cycle_start < public._commission_cuts_start() then
    raise exception 'The scores of this cycle lower no commission, so there is nothing to decide.' using errcode = '22023';
  end if;
  perform public._commission_kpi_settle(w.cycle_start, array[p_employee_id]);
  select * into s from public._commission_kpi_standings(array[p_employee_id], w.cycle_start);
  if public._commission_kpi_score_used(p_employee_id, w.cycle_start) then
    raise exception 'An Approved release already used this score, so this can''t change.' using errcode = 'AP409';
  elsif not s.fixed then
    raise exception 'This score is not final yet. Decide this once it is.' using errcode = '22023';
  elsif not exists (select 1 from commission_kpi_bands b where b.from_score = 0 and s.score <= b.to_score) then
    raise exception 'A score of % is not in the lowest row of the KPI table, so the table decides.', s.score using errcode = '22023';
  end if;
  -- One step at a time on one person.
  perform 1 from commission_kpi_records r where r.employee_id = p_employee_id and r.cycle_start = w.cycle_start for update;
  return s.score;
end;
$$;

create or replace function public.commission_propose_kpi_keep(p_employee_id uuid, p_cycle date, p_percent numeric, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_cycle date := (select c.cycle_start from public._commission_cycle(p_cycle) c);
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_score integer := public._commission_kpi_review_open(v_actor, p_employee_id, v_cycle);
  v_first uuid := public._commission_final_approver(1);
  v_second uuid := public._commission_final_approver(2);
  v_alone boolean := p_employee_id in (v_first, v_second);
  v_now commission_kpi_reviews;
  v_name text := (select e.name from employees e where e.id = p_employee_id);
begin
  if p_percent is null or p_percent not between 0 and 100 or p_percent <> round(p_percent, 2) then
    raise exception 'Type a percentage from 0 to 100, with at most two decimals.' using errcode = '22023';
  elsif v_reason is null then
    raise exception 'Give a reason. They will read it.' using errcode = '22023';
  end if;
  select * into v_now from commission_kpi_reviews v where v.employee_id = p_employee_id and v.cycle_start = v_cycle and v.score = v_score;
  if v_now.keep_percent = p_percent and v_now.agreed_at is not null then
    raise exception 'That is what they keep already.' using errcode = '22023';
  elsif v_now.keep_percent = p_percent and v_now.proposed_by <> v_actor and not v_alone then
    raise exception 'That percentage is already proposed. Agree to it instead.' using errcode = '22023';
  end if;

  insert into commission_kpi_reviews (employee_id, cycle_start, score, keep_percent, reason, proposed_by, proposed_at, agreed_by, agreed_at)
  values (p_employee_id, v_cycle, v_score, p_percent, v_reason, v_actor, now(), null, case when v_alone then now() end)
  on conflict (employee_id, cycle_start) do update
    set score = excluded.score, keep_percent = excluded.keep_percent, reason = excluded.reason, proposed_by = excluded.proposed_by,
        proposed_at = excluded.proposed_at, agreed_by = excluded.agreed_by, agreed_at = excluded.agreed_at;
  insert into commission_kpi_events (employee_id, cycle_start, action, old_score, new_score, percent, note, actor_id)
  values (p_employee_id, v_cycle, case when v_alone then 'keep_decided' else 'keep_proposed' end, v_score, v_score, p_percent, v_reason, v_actor);

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select case when v_alone then p_employee_id when v_actor = v_first then v_second else v_first end, v_actor,
         case when v_alone then 'KPI_SCORE_DECIDED' else 'KPI_SCORE_KEEP_PROPOSED' end,
         case when v_alone then 'Your KPI Score pays ' || trim_scale(p_percent) || '% of your share'
              else 'Agree on what ' || v_name || ' keeps: ' || trim_scale(p_percent) || '% proposed' end,
         public._commission_kpi_cycle_name(v_cycle) || ', KPI Score ' || v_score || '. Reason: ' || v_reason,
         case when v_alone then v_cycle::text else v_cycle || '~' || p_employee_id end;
  perform public._commission_release_cuts_moved('What ' || v_name || ' keeps for their KPI Score changed.');
end;
$$;

create or replace function public.commission_agree_kpi_keep(p_employee_id uuid, p_cycle date, p_percent numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_cycle date := (select c.cycle_start from public._commission_cycle(p_cycle) c);
  v_score integer := public._commission_kpi_review_open(v_actor, p_employee_id, v_cycle);
  v_now commission_kpi_reviews;
begin
  select * into v_now from commission_kpi_reviews v where v.employee_id = p_employee_id and v.cycle_start = v_cycle and v.score = v_score;
  if v_now.employee_id is null or v_now.agreed_at is not null then
    raise exception 'There is no proposal to agree to.' using errcode = 'AP409';
  elsif v_now.proposed_by = v_actor then
    raise exception 'This is your own proposal. The other Commission Final Approver has to agree.' using errcode = '42501';
  elsif v_now.proposed_by is null or not public._commission_is_final_approver(v_now.proposed_by) then
    raise exception 'Whoever proposed this is no longer a Commission Final Approver. Propose a percentage yourself.' using errcode = 'AP409';
  elsif p_percent is distinct from v_now.keep_percent then
    raise exception 'The proposal changed since you looked. It is now %.', trim_scale(v_now.keep_percent) || '%' using errcode = 'AP409';
  end if;
  update commission_kpi_reviews set agreed_by = v_actor, agreed_at = now() where employee_id = p_employee_id and cycle_start = v_cycle;
  insert into commission_kpi_events (employee_id, cycle_start, action, old_score, new_score, percent, actor_id)
  values (p_employee_id, v_cycle, 'keep_agreed', v_score, v_score, v_now.keep_percent, v_actor);
  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (p_employee_id, v_actor, 'KPI_SCORE_DECIDED', 'Your KPI Score pays ' || trim_scale(v_now.keep_percent) || '% of your share',
          public._commission_kpi_cycle_name(v_cycle) || ', KPI Score ' || v_score || '. Both Commission Final Approvers agreed. Reason: ' || v_now.reason, v_cycle::text);
  perform public._commission_release_cuts_moved('What ' || (select e.name from employees e where e.id = p_employee_id) || ' keeps for their KPI Score changed.');
end;
$$;

-- What is there already, reading the chain. ------------------------------------------------------------------
-- Each starts from its current text; only the lines about cuts are new.

-- #1902's, and now with rounding: the centavo or so by which shares that are each rounded differ from the rounded
-- pool, more or less. It is nobody's cut, so it is not in keptByCompany, which is never below zero:
-- released + kept + not assigned + rounding is the pool, always.
create or replace function public._commission_figures_added_up(p_figures jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select p_figures || jsonb_build_object('releaseAmount', s.released, 'keptByCompany', s.shares - s.released,
           'unassignedAmount', greatest((p_figures->>'unassignedAmount')::numeric, 0),
           'rounding', coalesce(round((p_figures->>'commissionPool')::numeric, 2) - greatest((p_figures->>'unassignedAmount')::numeric, 0) - s.shares, 0))
    from (select coalesce(sum((p->>'amount')::numeric), 0) as shares,
                 coalesce(sum((p->>'releaseAmount')::numeric), 0) as released
            from jsonb_array_elements(p_figures->'people') p) s;
$$;

-- #1902's, and the rest goes into the list of cuts as its last one.
create or replace function public._commission_figures_regular_only(p_figures jsonb, p_day date)
returns jsonb
language sql
stable security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = _commission_release_finalise).
  select public._commission_figures_added_up(p_figures || jsonb_build_object(
    'regularOn', p_day,
    'people', coalesce((
      select jsonb_agg(
               p.value
               || jsonb_build_object('employment', jsonb_build_object('status', e.status, 'regular', e.regular))
               || case when e.regular then '{}'::jsonb
                       else jsonb_build_object(
                         'releaseAmount', 0,
                         'cuts', (p.value->'cuts') || jsonb_build_object('key', 'not_regular', 'amount', (p.value->>'releaseAmount')::numeric, 'reason', n.reason),
                         'parts', (select coalesce(jsonb_agg(x.value || jsonb_build_object('paid', 0, 'cuts', (x.value->'cuts') || jsonb_build_object(
                                            'key', 'not_regular', 'amount', round((x.value->>'paid')::numeric, 2), 'reason', n.reason)) order by x.ordinality), '[]'::jsonb)
                                     from jsonb_array_elements(p.value->'parts') with ordinality x),
                         'notRegular', jsonb_build_object('status', e.status, 'removed', e.removed,
                                                          'keptAmount', (p.value->>'releaseAmount')::numeric)) end
               order by p.ordinality)
        from jsonb_array_elements(p_figures->'people') with ordinality p
        cross join (select 'Not a Regular employee when the release was approved' as reason) n
        cross join lateral public._commission_employment((p.value->'employee'->>'id')::uuid) e), '[]'::jsonb)));
$$;

-- What the cuts were worked out from cannot change either.
create or replace function public._commission_releases_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'released' then
    raise exception 'This Commission Release is Released, so it cannot change.' using errcode = 'AP409';
  end if;
  if old.status <> 'draft'
     and (new.status = 'draft'
          or (new.kind, new.year, new.coverage_start, new.coverage_end, new.collection_cutoff, new.cut_inputs)
             is distinct from (old.kind, old.year, old.coverage_start, old.coverage_end, old.collection_cutoff, old.cut_inputs)) then
    raise exception 'This Commission Release is Approved, so it cannot change.' using errcode = 'AP409';
  end if;
  return new;
end;
$$;

-- cut_inputs is a result of the approval, not one of the terms it is given for.
create or replace function public._commission_release_terms(p_release commission_releases)
returns jsonb
language sql
stable
set search_path = public
as $$
  select to_jsonb(p_release) - array['status', 'created_by', 'created_at', 'approved_by', 'approved_at',
                                     'released_by', 'released_at', 'released_on', 'reference_no', 'proof_url', 'asked_at', 'cut_inputs'];
$$;

-- With the cut figures, once every line is approved: before that nobody can approve the release.
create or replace function public._commission_release_fingerprint(p_release commission_releases)
returns text
language sql
stable security definer
set search_path = public
as $$
  select md5(public._commission_release_terms(p_release)::text || coalesce(
    (select string_agg(l.id || l.status || coalesce(extract(epoch from l.approved_at)::text, ''), ',' order by l.id)
       from public.commission_release_lines l where l.release_id = p_release.id and l.status <> 'removed'), '')
    || case when public._commission_release_waiting(p_release.id) = 0 then public._commission_release_cut_state(p_release.id) else '' end);
$$;

-- A first yes keeps which cuts it was given for (_commission_release_stale_yeses).
create or replace function public._approval_commission_release_log_yes(p_record uuid, p_actor uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.commission_release_events (release_id, action, detail, actor_id)
  select p_record, 'final_approved', case when r.status = 'draft' then jsonb_build_object('cutState', public._commission_release_cut_state(r.id)) else '{}'::jsonb end, p_actor
    from public.commission_releases r where r.id = p_record;
$$;

-- The checks on both yeses: also that nothing the cuts need is open, and that the other yes covers these cuts.
create or replace function public._approval_commission_release_before_answer(p_record uuid, p_actor uuid, p_fingerprint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_release commission_releases;
  v_set integer;
  v_waiting integer;
  v_people uuid[];
  v_stale uuid[];
  v_open text[];
begin
  -- Alone: no line is joining, leaving or being approved while this is decided.
  perform public._commission_lock_releases(true);
  v_set := num_nonnulls(public._commission_final_approver(1), public._commission_final_approver(2));
  if not public._commission_is_final_approver(p_actor) and (v_set = 2 or not public._commission_full_view(p_actor)) then
    raise exception 'You are not asked to approve this. Only the two Commission Final Approvers approve a Commission Release.'
      using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_record for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is already Approved.' using errcode = 'AP409';
  end if;
  if v_set < 2 then
    raise exception 'A Commission Release needs two Commission Final Approvers. People set: %. Ask a Super Admin to set both in Settings > Approvers.', v_set
      using errcode = '22023';
  end if;
  v_waiting := public._commission_release_waiting(p_record);
  if v_waiting > 0 then
    raise exception 'Lines still waiting: %. Approve, hold back or mark each one paid outside the app first.', v_waiting
      using errcode = '22023';
  end if;
  if public._commission_cuts_apply(v_release) then
    -- Scores that are due and were not fixed by the daily job yet.
    perform public._commission_kpi_settle(v_release.coverage_start);
  end if;
  v_people := public._commission_release_people(p_record);
  v_open := array(select b.message from public._commission_release_blockers(p_record, v_people) b);
  if cardinality(v_open) > 0 then
    raise exception 'This release can''t be approved yet. %', array_to_string(v_open[1:5], ' ')
        || case when cardinality(v_open) > 5 then ' More like this: ' || cardinality(v_open) - 5 || '.' else '' end
      using errcode = '22023';
  end if;
  -- Normally whatever moved a cut has cleared it already.
  v_stale := public._commission_release_stale_yeses(p_record);
  if cardinality(v_stale) > 0 then
    perform public._commission_release_clear_final(p_record, 'The cuts on this release changed after this approval.',
      array(select x from unnest(array[public._commission_final_approver(1), public._commission_final_approver(2)]) x where x <> all (v_stale)));
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select x, p_actor, 'COMMISSION_RELEASE_APPROVAL_NEEDED', 'A Commission Release needs your approval again', 'The cuts on it changed after you approved it.', p_record::text
      from unnest(v_stale) x where x <> p_actor;
  end if;
  if public._commission_release_final_yes(p_record, p_actor) is not null then
    raise exception 'You already approved this release. The other Commission Final Approver has to approve it too.' using errcode = '42501';
  end if;
  if coalesce(p_fingerprint, '') not in ('', public._commission_release_fingerprint(v_release)) then
    raise exception 'This release changed since you looked. Check it and approve again.' using errcode = 'AP409';
  end if;
end;
$$;

-- The one place where the cuts are fixed.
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

  update commission_releases set status = 'approved', approved_by = p_actor, approved_at = now(), cut_inputs = v_inputs where id = p_release_id;
  perform public._approval_commission_release_log_yes(p_release_id, p_actor);
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'release_approved', jsonb_build_object('approvers', v_approvers, 'notRegular', v_not_regular), p_actor);
end;
$$;

-- With each line's share before cuts and its cuts.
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
         sum(s.amount)
    from share s
   group by s.employee_id;
$$;

-- A head's people: what each is paid for that department's shares, after the cuts on those shares.
create or replace function public._commission_release_departments(p_release_id uuid, p_employee_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  with line as (
    select l.id, c.figures as f,
           array(select v.department_id from public._commission_sor_levels(o, p_employee_id) v where v.is_head) as headed
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
      join public._commission_release_cut_lines(p_release_id) c on c.line_id = l.id
     where l.release_id = p_release_id and l.status = 'in_release' and l.approved_figures is not null
  ), part as (
    -- What each person gets for each of their shares on each line.
    select line.id as line_id, p->'employee' as employee, (x->>'paid')::numeric as paid, x ? 'role' as is_sales, x->>'department' as name, (x->>'positionId')::uuid as position_id
      from line cross join lateral jsonb_array_elements(line.f->'people') as p
     cross join lateral jsonb_array_elements(p->'parts') as x
  ), share as (
    select line.id as line_id, line.headed, s->>'name' as name, coalesce((s->>'isSales')::boolean, false) as is_sales,
           (s->>'amount')::numeric as amount,
           -- The copy keeps names, and a department may have been renamed since: its positions still point at it.
           case when (s->>'isSales')::boolean
                then (select d.id from commission_departments d where coalesce(d.key = 'sales' or lower(d.name) = 'sales', false) limit 1)
                else coalesce(
                  (select p.department_id from part join commission_positions p on p.id = part.position_id
                    where part.line_id = line.id and part.name = s->>'name' limit 1),
                  (select d.id from commission_departments d where d.name = s->>'name')) end as department_id
      from line cross join lateral jsonb_array_elements(line.f->'departmentShares') as s
  ), seen as (
    select share.*, coalesce(share.department_id = any(share.headed), false) as is_head
      from share
     where share.department_id = any(share.headed)
        or exists (select 1 from part where part.line_id = share.line_id and part.employee->>'id' = p_employee_id::text
                      and (case when share.is_sales then part.is_sales else part.name = share.name end))
  ), paid as (
    select seen.department_id, part.line_id, part.employee->>'id' as employee_id, (array_agg(part.employee))[1] as employee,
           round(sum(part.paid), 2) as amount
      from seen join part on part.line_id = seen.line_id
       and case when seen.is_sales then part.is_sales else part.name = seen.name end
     where seen.is_head
     group by seen.department_id, part.line_id, part.employee->>'id'
  ), person as (
    select department_id, employee_id, (array_agg(employee))[1] as employee, sum(amount) as amount
      from paid group by department_id, employee_id
  ), total as (
    select department_id, coalesce((select d.name from commission_departments d where d.id = department_id), max(name)) as name,
           round(sum(amount), 2) as amount, bool_or(is_head) as is_head
      from seen group by department_id, case when department_id is null then name end
  )
  select coalesce(jsonb_agg(
           jsonb_build_object('name', t.name, 'amount', t.amount)
           || case when t.is_head then jsonb_build_object('isHead', true, 'people', coalesce(
                (select jsonb_agg(jsonb_build_object('employee', person.employee, 'amount', person.amount)
                                  order by person.employee->>'name', person.employee_id)
                   from person where person.department_id = t.department_id), '[]'::jsonb)) else '{}'::jsonb end
           order by t.name), '[]'::jsonb)
    from total t;
$$;

-- Each line with its cuts, and what still has to be settled before the final approval.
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
    'lines', v_lines);
end;
$$;

-- Each share this viewer may see with its own cuts, from the chain.
create or replace function public.commission_sor_view(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor public.sales_opportunities;
  v_line commission_release_lines;
  v_settled boolean;
  v_figures jsonb;
  v_typed boolean;
  v_split jsonb;
  v_mine numeric;
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  select l.* into v_line from commission_release_lines l
   where l.opportunity_id = v_sor.id and l.status = 'in_release';
  v_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_line.release_id), false);
  -- What Management typed on a Draft can still change: the full view only.
  v_typed := v_settled or public._commission_full_view(v_viewer);

  -- No Commission Rate for its day: there is no split to show.
  if public._commission_sor_pool(v_sor, coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) is not null then
    v_split := public.commission_sor_breakdown(v_sor.id);
    if v_line.approved_figures is not null then
      v_split := public._commission_split_as_approved(v_split, v_line.approved_figures, v_viewer);
    end if;
    if v_line.id is not null then
      -- The cuts of the people whose share this viewer may see, and of nobody else.
      select c.figures into v_figures
        from public._commission_release_cut_lines(v_line.release_id, array(
               select distinct (s->'employee'->>'id')::uuid
                 from (select jsonb_array_elements(v_split->'salesRoleShares') as s
                       union all
                       select jsonb_path_query(v_split, '$.departmentShares[*].positions[*].holders[*]')) x
                where s ? 'amount'), v_typed, array[v_line.id]) c;
    end if;

    with share as (
      select s.share, s.n, 0 as d, 0::bigint as p, null::text as position_id from jsonb_array_elements(v_split->'salesRoleShares') with ordinality as s(share, n)
      union all
      select h.share, h.n, d.n, p.n, p.pos->>'id'
        from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n)
       cross join lateral jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n)
       cross join lateral jsonb_array_elements(p.pos->'holders') with ordinality as h(share, n)
    ), seen as (
      -- An amount in the breakdown is a share this viewer may see.
      select share.d, share.p, share.n, share.share || case when share.share ? 'amount'
               then jsonb_build_object('paid', round(coalesce(mine.part->>'paid', share.share->>'amount')::numeric, 2), 'cuts', coalesce(mine.part->'cuts', '[]'::jsonb)) else '{}'::jsonb end as share
        from share
        left join lateral (select x as part
                             from jsonb_array_elements(v_figures->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                            where f->'employee'->>'id' = share.share->'employee'->>'id'
                              and case when share.position_id is null then x->>'role' = share.share->>'role' else x->>'positionId' = share.position_id end
                            limit 1) mine on true
    )
    -- The duplicates of these shares are left out, so no amount is here twice.
    select (v_split - 'positionShares' - 'teamShares') || jsonb_build_object(
             'salesRoleShares', coalesce((select jsonb_agg(share order by n) from seen where d = 0), '[]'::jsonb),
             'departmentShares', (
               select jsonb_agg(d.share || jsonb_build_object('key', (select c.key from commission_departments c where c.name = d.share->>'name'))
                        || case when d.share ? 'positions' then jsonb_build_object('positions', (
                             select coalesce(jsonb_agg(p.pos || jsonb_build_object('holders', coalesce(
                                      (select jsonb_agg(share order by n) from seen where seen.d = d.n and seen.p = p.n), '[]'::jsonb)) order by p.n), '[]'::jsonb)
                               from jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n))) else '{}'::jsonb end
                        order by d.n)
                 from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n))),
           (select sum((share->>'amount')::numeric) from seen where share->'employee'->>'id' = v_viewer::text)
      into v_split, v_mine;
  end if;

  return jsonb_build_object(
    'opportunityId', v_sor.id,
    -- What names it, for someone who gets nothing else of the SOR (#1905).
    'sor', jsonb_build_object('sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no), 'projectTitle', v_sor.project_title,
                              'clientName', v_sor.client_name, 'stage', public._commission_stage_label(v_sor)),
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null),
    'schedule', public._commission_sor_release(v_sor),
    -- Whether the amounts are fixed: its release is Approved or Released.
    'settled', v_settled,
    -- Whether they come from the line's fixed copy, which a later change of a rate or holder does not move.
    'fixed', v_line.approved_figures is not null,
    'conditions', public._commission_sor_conditions(v_sor, v_viewer,
      public._commission_sees_releases(v_viewer) or public.sor_access_level(v_sor.id) in ('full', 'participant')),
    'split', v_split,
    -- Everything they get on this SOR, over all their shares; null with none.
    'mine', case when v_mine is not null then jsonb_build_object('amount', round(v_mine, 2)) || coalesce(
      (select jsonb_build_object('paid', f->'releaseAmount', 'cuts', public._commission_cuts_shown(f->'cuts'))
         from jsonb_array_elements(v_figures->'people') f where f->'employee'->>'id' = v_viewer::text),
      jsonb_build_object('paid', round(v_mine, 2), 'cuts', '[]'::jsonb)) end)
    -- The Deal Team types it in while it is blank (after that, a Super Admin only).
    || case when v_sor.contract_date is null then jsonb_build_object('contractDateBy', jsonb_build_object(
         'dealOwner', (select e.name from employees e where e.id = v_sor.deal_owner_id),
         'canFill', public.sor_access_level(v_sor.id) = 'full' and coalesce(public.sor_can_edit_opportunity(v_sor.id), false))) else '{}'::jsonb end;
end;
$$;

-- Each SOR on a release with what is left of the amount after its cuts, where it has any.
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
          -- A head with nothing of their own there still sees their people.
          or exists (select 1 from jsonb_array_elements(public._commission_release_departments(r.id, v_person)) d where d ? 'people'));

  return jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'fullView', public._commission_full_view(v_viewer),
    'realized', v_realized,
    'projected', v_projected,
    'unrated', v_unrated,
    'releases', v_releases);
end;
$$;

-- A changed score can move a Draft's cuts, and cannot change while a release that uses it is being approved.
create or replace function public.commission_set_kpi_score(p_employee_id uuid, p_cycle date, p_score numeric, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_record commission_kpi_records;
  v_answers boolean;
  w record;
  s record;
begin
  perform public._commission_kpi_check_decider(v_actor, p_employee_id);
  if p_score is null or p_score not between 0 and 100 or p_score <> trunc(p_score) then
    raise exception 'Type a whole number from 0 to 100.' using errcode = '22023';
  elsif v_reason is null then
    raise exception 'Give a reason. They will read it.' using errcode = '22023';
  end if;
  perform public._commission_lock_releases(false);
  v_record := public._commission_kpi_open_record(p_employee_id, p_cycle);
  v_answers := v_record.question_at is not null and v_record.answered_at is null;
  select * into w from public._commission_kpi_window(p_cycle);
  if public._commission_kpi_score_used(p_employee_id, w.cycle_start) then
    raise exception 'An Approved release already used this score, so it can''t change.' using errcode = 'AP409';
  end if;
  select * into s from public._commission_kpi_standings(array[p_employee_id], w.cycle_start);
  if s.reason = 'no_grade_points' then
    raise exception 'There is no score to change yet. A Super Admin has to set what each grade is worth, on the Formula tab.' using errcode = '22023';
  elsif s.score = p_score then
    raise exception 'The score is already %.', s.score using errcode = '22023';
  end if;

  update commission_kpi_records
     set decided_score = p_score, decided_as = case when s.score is null then 'typed' else 'changed' end,
         decided_reason = v_reason, decided_by = v_actor, decided_at = now(),
         answer = case when v_answers then v_reason else answer end,
         answered_by = case when v_answers then v_actor else answered_by end,
         answered_at = case when v_answers then now() else answered_at end
   where employee_id = p_employee_id and cycle_start = w.cycle_start;
  insert into commission_kpi_events (employee_id, cycle_start, action, old_score, new_score, note, actor_id)
  values (p_employee_id, w.cycle_start, case when s.score is null then 'typed' else 'changed' end, s.score, p_score, v_reason, v_actor);
  perform public._commission_kpi_settle(w.cycle_start, array[p_employee_id]);

  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (p_employee_id, v_actor, 'KPI_SCORE_DECIDED',
          case when s.score is null then 'Your KPI Score is ' || p_score else 'Your KPI Score went from ' || s.score || ' to ' || p_score end,
          public._commission_kpi_cycle_name(p_cycle) || '. Reason: ' || v_reason
            || case when v_record.question_at is null and not w.is_closed
                    then ' (You can question it until ' || to_char(w.questions_until, 'FMMon FMDD, YYYY') || '.)' else '' end,
          w.cycle_start::text);
  perform public._commission_release_cuts_moved('The KPI Score of ' || (select e.name from employees e where e.id = p_employee_id) || ' changed.');
end;
$$;

-- Also: from which cycle a score lowers commission, what this one does, and the decision on a score in the lowest row.
create or replace function public.commission_kpi_score(p_employee_id uuid DEFAULT NULL::uuid, p_cycle date DEFAULT NULL::date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_day date;
  v_level text;
  v_record commission_kpi_records;
  v_result jsonb;
  v_decider uuid;
  w record;
  v_before record;
  s record;
  v_pay jsonb;
  v_review commission_kpi_reviews;
  v_other uuid;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false)) then
    raise exception 'You can see only your own score.' using errcode = '42501';
  end if;
  v_day := public._commission_kpi_day(p_cycle);
  if v_person <> v_viewer then
    v_level := public._commission_kpi_level(v_viewer);
    if v_level is null then
      raise exception 'You can see only your own score.' using errcode = '42501';
    elsif v_level = 'people' and not exists (select 1 from public._commission_kpi_people(v_viewer, v_day) p where p.employee_id = v_person) then
      raise exception 'You can see only your own score and the scores of your people.' using errcode = '42501';
    elsif not exists (select 1 from employees e where e.id = v_person) then
      raise exception 'That person was not found.' using errcode = 'P0002';
    end if;
  end if;

  perform public._commission_kpi_settle(v_day, array[v_person]);
  select * into w from public._commission_kpi_window(v_day);
  select * into s from public._commission_kpi_standings(array[v_person], v_day);
  select * into v_record from commission_kpi_records r where r.employee_id = v_person and r.cycle_start = w.cycle_start and w.counts;
  v_result := s.facts || jsonb_build_object(
    'tasks', coalesce(v_record.facts, public._commission_kpi_facts(v_person, v_day))->'tasks',
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer, 'cycles', public._commission_kpi_cycles(), 'cutsFrom', public._commission_cuts_start());
  if not w.counts then
    return v_result;
  end if;

  v_pay := public._commission_kpi_pay(v_person, w.cycle_start, s.score);
  if v_pay is not null then
    v_result := v_result || jsonb_build_object('pay', v_pay);
  end if;
  -- A head is not sent what was written, as in 'standing'.
  if (v_pay->>'from')::integer = 0 and v_level is distinct from 'people' then
    select * into v_review from commission_kpi_reviews v where v.employee_id = v_person and v.cycle_start = w.cycle_start and v.score = s.score;
    v_other := case when public._commission_is_final_approver(v_viewer) and v_viewer <> v_person and s.fixed and not (v_pay->>'used')::boolean
                    then case when v_viewer = public._commission_final_approver(1) then public._commission_final_approver(2) else public._commission_final_approver(1) end end;
    v_result := v_result || jsonb_build_object('review', jsonb_build_object(
        'state', public._commission_kpi_review_state(v_person, w.cycle_start, s.score, s.fixed),
        -- The score of a Final Approver: the other one decides alone.
        'alone', v_person in (public._commission_final_approver(1), public._commission_final_approver(2)),
        'canPropose', v_other is not null,
        'canAgree', v_other is not null and v_review.agreed_at is null and coalesce(v_review.proposed_by = v_other, false))
      || case when v_review.employee_id is null then '{}'::jsonb else jsonb_build_object(
        'percent', v_review.keep_percent, 'reason', v_review.reason, 'proposedAt', v_review.proposed_at, 'agreedAt', v_review.agreed_at,
        'proposedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_review.proposed_by),
        'agreedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_review.agreed_by)) end);
  end if;
  v_decider := public._commission_kpi_decider(v_person);
  v_result := v_result || jsonb_build_object('standing', jsonb_build_object(
      'source', s.source, 'fixed', s.fixed, 'open', s.open, 'isOver', w.is_over, 'questionsUntil', w.questions_until,
      'decider', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_decider),
      'canDecide', w.is_over and coalesce(v_decider = v_viewer, false) and not public._commission_kpi_score_used(v_person, w.cycle_start),
      'canQuestion', v_person = v_viewer and w.is_over and not w.is_closed and v_record.question_at is null)
    || case when v_level = 'people' then '{}'::jsonb else jsonb_build_object(
      'question', case when v_record.question_at is not null then jsonb_build_object('note', v_record.question, 'at', v_record.question_at) end,
      'answer', case when v_record.answered_at is not null then jsonb_build_object(
                  'note', v_record.answer, 'at', v_record.answered_at,
                  'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_record.answered_by)) end,
      'history', coalesce((
        select jsonb_agg(jsonb_build_object('action', v.action, 'old', v.old_score, 'new', v.new_score, 'note', v.note, 'percent', v.percent, 'at', v.created_at,
                                            'by', case when b.id is not null then jsonb_build_object('id', b.id, 'name', b.name) end) order by v.id)
          from commission_kpi_events v left join employees b on b.id = v.actor_id
         where v.employee_id = v_person and v.cycle_start = w.cycle_start), '[]'::jsonb)) end);
  -- The one running: the cycle just ended is where a question can still be sent.
  select * into v_before from public._commission_kpi_window(w.cycle_start - 1);
  if v_person = v_viewer and not w.is_over and v_before.counts and not v_before.is_closed then
    v_result := v_result || jsonb_build_object('before', jsonb_build_object(
      'start', v_before.cycle_start, 'end', v_before.cycle_end, 'questionsUntil', v_before.questions_until));
  end if;
  return v_result;
end;
$$;

-- Also: from which cycle scores lower commission, and who still waits for a decision on the lowest row.
create or replace function public.commission_kpi_scores(p_cycle date DEFAULT NULL::date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_level text := public._commission_kpi_level(v_viewer);
  v_day date;
  v_people uuid[];
  v_first uuid := public._commission_final_approver(1);
  v_second uuid := public._commission_final_approver(2);
  v_before jsonb;
begin
  if v_level is null then
    raise exception 'Only heads, HR and Management can open the scores. Your own is on My commission.' using errcode = '42501';
  end if;
  v_day := public._commission_kpi_day(p_cycle);
  if v_level = 'people' then
    v_people := array(select p.employee_id from public._commission_kpi_people(v_viewer, v_day) p);
  end if;
  perform public._commission_kpi_settle(v_day, v_people);
  if v_level = 'all' then
    select jsonb_build_object('before', jsonb_build_object('start', b.cycle_start, 'end', b.cycle_end, 'toType', o.to_type, 'questions', o.questions, 'reviews', o.reviews))
      into v_before
      from public._commission_kpi_window(v_day) w
     cross join public._commission_kpi_window(w.cycle_start - 1) b
     cross join lateral (select count(*) filter (where s.open = 'to_type') as to_type, count(*) filter (where s.open = 'question') as questions,
                                count(public._commission_kpi_review_state(s.employee_id, b.cycle_start, s.score, s.fixed)) as reviews
                           from public._commission_kpi_standings(null, b.cycle_start) s) o
     where not w.is_over and b.counts and o.to_type + o.questions + o.reviews > 0;
  end if;
  return coalesce(v_before, '{}'::jsonb) || (
    select jsonb_build_object(
             'cycleStart', w.cycle_start, 'cycleEnd', w.cycle_end, 'cycles', public._commission_kpi_cycles(), 'level', v_level, 'cutsFrom', public._commission_cuts_start(),
             'people', coalesce((
               select jsonb_agg(s.facts - 'cycleStart' - 'cycleEnd'
                                || jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatarPath', e.avatar_path),
                                                      'department', e.department, 'source', s.source, 'fixed', s.fixed, 'open', s.open,
                                                      'review', public._commission_kpi_review_state(s.employee_id, w.cycle_start, s.score, s.fixed),
                                                      'canReview', public._commission_is_final_approver(v_viewer) and e.id <> v_viewer,
                                                      'canDecide', w.counts and w.is_over
                                                                   and coalesce(v_viewer = case when e.id = v_first then v_second else v_first end, false)
                                                                   and not public._commission_kpi_score_used(e.id, w.cycle_start))
                                order by e.name, e.id)
                 from public._commission_kpi_standings(v_people, v_day) s join employees e on e.id = s.employee_id), '[]'::jsonb))
           || case when not w.counts then '{}'::jsonb else jsonb_build_object('standing', jsonb_build_object(
                'isOver', w.is_over, 'questionsUntil', w.questions_until,
                'decider', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_first))) end
      from public._commission_kpi_window(v_day) w);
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
       and p.proname in ('_commission_cuts_start', '_commission_cuts_apply', '_commission_kpi_score_used', '_commission_cut_inputs',
                         '_commission_inputs_kpi', '_commission_inputs_sales_target', '_commission_inputs_negligence',
                         '_commission_cut_kpi', '_commission_cut_sales_target', '_commission_cut_negligence', '_commission_cut_adjustment',
                         '_commission_blockers_kpi', '_commission_blockers_sales_target', '_commission_blockers_negligence',
                         '_commission_share_steps', '_commission_cut_chain', '_commission_part_department', '_commission_cuts_shown',
                         '_commission_figures_cut', '_commission_release_cut_lines', '_commission_release_blockers', '_commission_release_people',
                         '_commission_release_is_ready', '_commission_release_cut_state', '_commission_release_stale_yeses', '_commission_release_cuts_moved',
                         '_commission_kpi_review_state', '_commission_kpi_pay', '_commission_kpi_review_open',
                         '_commission_figures_added_up', '_commission_figures_regular_only', '_commission_releases_locked',
                         '_commission_release_terms', '_commission_release_fingerprint', '_commission_release_finalise',
                         '_approval_commission_release_log_yes', '_approval_commission_release_before_answer',
                         '_commission_release_amounts', '_commission_release_departments')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('commission_set_kpi_bands', 'commission_set_cut_start', 'commission_propose_kpi_keep', 'commission_agree_kpi_keep',
                         'commission_release', 'commission_sor_view', 'commission_person', 'commission_set_kpi_score',
                         'commission_kpi_score', 'commission_kpi_scores')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
