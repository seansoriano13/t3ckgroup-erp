-- #1907 (spec #1898, ADR 0067): a KPI Score becomes final in a way people can check. It still moves no amount.
--   When a cycle ends, everyone is told their score. For 7 days after its last day (Manila) the person can
--   question it, once. The first Final Approver types the score of every head and of anyone with too few
--   grades, answers questions and changes a score, always with a reason; the second does it for the first.
--   Nobody else can, not a Super Admin. After the 7 days, with nothing open, the score is fixed with a copy of
--   what it was based on, and no later task, grade, Due Date or grade value moves it.
-- This starts with the cycle that is running when this migration first runs. Older ones stay shown only:
-- nobody is told about them, and nothing in them is typed, questioned or fixed.
-- For #1908: _commission_kpi_settle(day), then _commission_kpi_standings(people, day). See each one's comment.
-- The _commission_kpi_* helpers check no caller, so they are granted to nobody.

-- Tables. ---------------------------------------------------------------------------------------------------

create table if not exists public.commission_kpi_cycles (
  cycle_start date primary key,
  told_at timestamptz
);
comment on table public.commission_kpi_cycles is
  'The Commission Cycles whose KPI Scores are decided (#1907): the earliest one here and every later one. told_at: when people were told their scores.';
alter table public.commission_kpi_cycles enable row level security;
revoke all on public.commission_kpi_cycles from public, anon, authenticated;
insert into public.commission_kpi_cycles (cycle_start)
select c.cycle_start from public._commission_cycle((now() at time zone 'Asia/Manila')::date) c
 where not exists (select 1 from public.commission_kpi_cycles);

create table if not exists public.commission_kpi_records (
  employee_id uuid not null references public.employees(id) on delete cascade,
  cycle_start date not null,
  -- Someone had to type it when the 7 days ended, and still has to, whatever grades come later.
  typed_because text check (typed_because in ('head', 'few_grades')),
  decided_score smallint check (decided_score between 0 and 100),
  decided_as text check (decided_as in ('typed', 'changed')),
  decided_reason text,
  decided_by uuid references public.employees(id) on delete set null,
  decided_at timestamptz,
  question text,
  question_at timestamptz,
  answer text,
  answered_by uuid references public.employees(id) on delete set null,
  answered_at timestamptz,
  fixed_at timestamptz,
  -- _commission_kpi_facts as it was when the score was fixed.
  facts jsonb,
  primary key (employee_id, cycle_start),
  constraint commission_kpi_records_decided check (num_nonnulls(decided_score, decided_as, decided_reason, decided_at) in (0, 4)),
  constraint commission_kpi_records_question check ((question is null) = (question_at is null)),
  constraint commission_kpi_records_answer check ((answer is null) = (answered_at is null) and (answered_at is null or question_at is not null)),
  constraint commission_kpi_records_fixed check ((fixed_at is null) = (facts is null))
);
comment on table public.commission_kpi_records is
  'What people decided about one person''s KPI Score in one cycle, and its fixed copy (#1907). No row = nothing decided and not fixed. Read through the KPI Score functions only.';
alter table public.commission_kpi_records enable row level security;
revoke all on public.commission_kpi_records from public, anon, authenticated;

create table if not exists public.commission_kpi_events (
  id bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  cycle_start date not null,
  -- The last three are #1908's.
  action text not null check (action in ('typed', 'changed', 'questioned', 'answered', 'fixed', 'keep_proposed', 'keep_agreed', 'keep_decided')),
  old_score smallint,
  new_score smallint,
  note text,
  -- Empty when the app itself did it.
  actor_id uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists commission_kpi_events_person_idx on public.commission_kpi_events (employee_id, cycle_start, id);
comment on table public.commission_kpi_events is
  'Every step of a KPI Score (#1907): who, when, old and new, and the reason. Read through commission_kpi_score only.';
alter table public.commission_kpi_events enable row level security;
revoke all on public.commission_kpi_events from public, anon, authenticated;

-- The days. -------------------------------------------------------------------------------------------------

-- Today for everything below. A function of its own so that a test can set the day.
create or replace function public._commission_kpi_today()
returns date
language sql
stable
set search_path = public
as $$ select (now() at time zone 'Asia/Manila')::date $$;
revoke all on function public._commission_kpi_today() from public, anon, authenticated;

-- The cycle a day falls in, and where today is in it.
--   counts     its scores are decided (it is not from before this migration)
--   is_over    its last day has passed
--   is_closed  the 7 days for questions have passed too
create or replace function public._commission_kpi_window(p_day date)
returns table (cycle_start date, cycle_end date, questions_until date, today date, counts boolean, is_over boolean, is_closed boolean)
language sql
stable
set search_path = public
as $$
  select c.cycle_start, c.cycle_end, c.cycle_end + 7, t.today,
         coalesce(c.cycle_start >= (select min(k.cycle_start) from commission_kpi_cycles k), false),
         t.today > c.cycle_end, t.today > c.cycle_end + 7
    from public._commission_cycle(p_day) c cross join (select public._commission_kpi_today() as today) t;
$$;
revoke all on function public._commission_kpi_window(date) from public, anon, authenticated;

-- "Apr to Sep 2026", "Oct 2026 to Mar 2027".
create or replace function public._commission_kpi_cycle_name(p_day date)
returns text
language sql
stable
set search_path = public
as $$
  select to_char(c.cycle_start, case when extract(year from c.cycle_start) = extract(year from c.cycle_end) then 'FMMon' else 'FMMon YYYY' end)
         || ' to ' || to_char(c.cycle_end, 'FMMon YYYY')
    from public._commission_cycle(p_day) c;
$$;
revoke all on function public._commission_kpi_cycle_name(date) from public, anon, authenticated;

-- Who. ------------------------------------------------------------------------------------------------------

-- The heads of a cycle, whose score is always typed: who was the company holder of their Commission Department's
-- manager position on any day of the cycle, so also a head replaced in the middle of it, and both of two who
-- followed each other. While the cycle runs, only its days until today count. In Sales they are the Sales Director
-- named on an SOR won in the cycle (its Contract Date). Never the Head switch.
create or replace function public._commission_kpi_heads(p_day date)
returns table (employee_id uuid)
language sql
stable
set search_path = public
as $$
  with cycle as (select w.*, least(w.cycle_end, w.today) as day from public._commission_kpi_window(p_day) w), head as (
    select h.employee_id as id
      from cycle
      join commission_positions p on p.is_manager
      join commission_position_holders h on h.position_id = p.id and h.opportunity_id is null
       and coalesce(h.starts_on <= cycle.day, true) and coalesce(h.ends_on >= cycle.cycle_start, true)
    union
    select o.sales_director_id
      from cycle
      join sales_opportunities o on o.contract_date between cycle.cycle_start and cycle.cycle_end and o.sales_director_id is not null
     where public._commission_sor_eligible(o)
  )
  select head.id from head join employees e on e.id = head.id and not coalesce(e.is_deleted, false);
$$;
revoke all on function public._commission_kpi_heads(date) from public, anon, authenticated;

-- Who types, answers and changes this person's score: the first Final Approver, or the second for the first
-- one's own. Null while that place is empty.
create or replace function public._commission_kpi_decider(p_employee_id uuid)
returns uuid
language sql
stable
set search_path = public
as $$
  select case when public._commission_final_approver(1) = p_employee_id then public._commission_final_approver(2)
              else public._commission_final_approver(1) end;
$$;
revoke all on function public._commission_kpi_decider(uuid) from public, anon, authenticated;

-- Whether a release that is already Approved used this score, so it can't change any more.
-- No release uses one yet: #1908 replaces it, so it is made here only while there is none.
do $do$
begin
  if to_regprocedure('public._commission_kpi_score_used(uuid, date)') is null then
    create function public._commission_kpi_score_used(p_employee_id uuid, p_cycle date)
    returns boolean
    language sql
    stable
    set search_path = public
    as $$ select false $$;
  end if;
end;
$do$;
revoke all on function public._commission_kpi_score_used(uuid, date) from public, anon, authenticated;

-- Where a score stands. -------------------------------------------------------------------------------------

-- THE score of these people (null = every employee who is not deleted) for the cycle a day falls in, one row
-- each. #1908 reads this for a release's people, after _commission_kpi_settle in the same transaction.
--   score   what a release uses, a whole number; null while there is none
--   source  computed (worked out by the app), typed or changed (by a Final Approver); null without a score
--   fixed   it moves only by a change with a reason. While false, a question can still come: a release waits
--   open    what someone still has to do once the cycle is over, the first of:
--             to_type       a Final Approver has to type it
--             question      a Final Approver has to answer
--             grade_points  a Super Admin has to type what the grades are worth
--   reason  why the app gives no score: head, few_grades or no_grade_points
--   facts   what it is based on, without `tasks`: the fixed copy once fixed, live until then. A head's holds no
--           worked-out score, nor does one a Final Approver typed or changed
create or replace function public._commission_kpi_standings(p_people uuid[], p_day date)
returns table (employee_id uuid, score integer, source text, fixed boolean, open text, reason text, facts jsonb)
language sql
stable
set search_path = public
as $$
  with cycle as materialized (
    select * from public._commission_kpi_window(p_day)
  ), person as materialized (
    select e.id, r.typed_because, r.decided_score, r.decided_as, r.question_at, r.answered_at, r.fixed_at, r.facts - 'tasks' as facts
      from employees e cross join cycle
      left join commission_kpi_records r on r.employee_id = e.id and r.cycle_start = cycle.cycle_start and cycle.counts
     where case when p_people is null then not coalesce(e.is_deleted, false) else e.id = any (p_people) end
  ), known as (
    select p.*, coalesce(p.facts, s.facts) as f, head.employee_id is not null as is_head, cycle.counts, cycle.is_over
      from person p cross join cycle
      left join public._commission_kpi_scores(array(select q.id from person q where q.fixed_at is null), p_day) s on s.employee_id = p.id
      left join public._commission_kpi_heads(p_day) head on head.employee_id = p.id
  ), reasoned as (
    select k.*, case when k.decided_score is not null then null
                     when k.fixed_at is not null then null
                     when k.typed_because is not null then k.typed_because
                     when k.is_head then 'head'
                     when k.counts and k.is_over and (k.f->'grades'->>'count')::integer < (k.f->'grades'->>'needed')::integer then 'few_grades'
                     else k.f->>'reason' end as why
      from known k
  ), scored as (
    select r.*, case when r.why is null then coalesce(r.decided_score, (r.f->>'score')::integer) end as final from reasoned r
  )
  select s.id, s.final, case when s.final is null then null else coalesce(s.decided_as, 'computed') end, s.fixed_at is not null,
         case when not s.counts or not s.is_over or s.fixed_at is not null then null
              when s.why in ('head', 'few_grades') then 'to_type'
              when s.question_at is not null and s.answered_at is null then 'question'
              when s.why = 'no_grade_points' then 'grade_points' end,
         s.why,
         case when s.decided_score is not null or s.why = 'head' then s.f - 'scoreExact' else s.f end
           || jsonb_build_object('score', s.final, 'reason', s.why)
    from scored s;
$$;
revoke all on function public._commission_kpi_standings(uuid[], date) from public, anon, authenticated;

-- Fixes what can be fixed in the cycle a day falls in, for these people (null = everyone): the 7 days are over
-- and nothing is open. A score that still has to be typed is marked so, and grades that come later don't
-- undo that. Safe to run any number of times. The daily job runs it at midnight; every reader runs it first, so
-- a missed job never shows. Returns how many it fixed.
create or replace function public._commission_kpi_settle(p_day date, p_people uuid[] default null)
returns integer
language plpgsql
set search_path = public
as $$
declare
  w record;
  s record;
  v_facts jsonb;
  v_score integer;
  v_fixed integer := 0;
begin
  select * into w from public._commission_kpi_window(p_day);
  if not w.counts or not w.is_closed then
    return 0;
  end if;
  for s in
    select t.* from public._commission_kpi_standings(p_people, w.cycle_start) t
     where not t.fixed and t.open is distinct from 'question' and t.open is distinct from 'grade_points'
       -- Already marked, so nothing to write.
       and not (t.open is not distinct from 'to_type' and exists (
         select 1 from commission_kpi_records r where r.employee_id = t.employee_id and r.cycle_start = w.cycle_start and r.typed_because is not null))
     order by t.employee_id
  loop
    if s.open = 'to_type' then
      insert into commission_kpi_records as r (employee_id, cycle_start, typed_because) values (s.employee_id, w.cycle_start, s.reason)
      on conflict (employee_id, cycle_start) do update set typed_because = excluded.typed_because
        where r.typed_because is null and r.decided_score is null and r.fixed_at is null;
      continue;
    end if;
    v_facts := public._commission_kpi_facts(s.employee_id, w.cycle_start);
    -- A grade taken off a moment ago: the next run sees it.
    continue when s.source = 'computed' and v_facts->>'score' is null;
    insert into commission_kpi_records as r (employee_id, cycle_start, fixed_at, facts) values (s.employee_id, w.cycle_start, now(), v_facts)
    on conflict (employee_id, cycle_start) do update set fixed_at = excluded.fixed_at, facts = excluded.facts
      where r.fixed_at is null and (r.question_at is null or r.answered_at is not null)
    returning coalesce(r.decided_score, (r.facts->>'score')::integer) into v_score;
    if found then
      insert into commission_kpi_events (employee_id, cycle_start, action, new_score) values (s.employee_id, w.cycle_start, 'fixed', v_score);
      v_fixed := v_fixed + 1;
    end if;
  end loop;
  return v_fixed;
end;
$$;
revoke all on function public._commission_kpi_settle(date, uuid[]) from public, anon, authenticated;

-- What people do. -------------------------------------------------------------------------------------------

-- The checks every step shares: the cycle is over and is one that is decided, and the person exists. Returns
-- the person's record, locked, with everything that was due before now already fixed.
create or replace function public._commission_kpi_open_record(p_employee_id uuid, p_cycle date)
returns public.commission_kpi_records
language plpgsql
set search_path = public
as $$
declare
  w record;
  v_record commission_kpi_records;
begin
  select * into w from public._commission_kpi_window(p_cycle);
  if w.cycle_start is null then
    raise exception 'Pick a cycle first.' using errcode = '22023';
  elsif not w.counts then
    raise exception 'The scores of % are only shown. They are not typed, questioned or changed.', public._commission_kpi_cycle_name(p_cycle)
      using errcode = '22023';
  elsif not w.is_over then
    raise exception 'This cycle is still running. Come back on %.', to_char(w.cycle_end + 1, 'FMMon FMDD, YYYY') using errcode = '22023';
  end if;
  if not exists (select 1 from employees e where e.id = p_employee_id and not coalesce(e.is_deleted, false)) then
    raise exception 'That person was not found.' using errcode = 'P0002';
  end if;
  -- One step at a time on one score.
  insert into commission_kpi_records (employee_id, cycle_start) values (p_employee_id, w.cycle_start) on conflict do nothing;
  perform 1 from commission_kpi_records r where r.employee_id = p_employee_id and r.cycle_start = w.cycle_start for update;
  perform public._commission_kpi_settle(w.cycle_start, array[p_employee_id]);
  select * into v_record from commission_kpi_records r where r.employee_id = p_employee_id and r.cycle_start = w.cycle_start;
  return v_record;
end;
$$;
revoke all on function public._commission_kpi_open_record(uuid, date) from public, anon, authenticated;

-- Refuses everyone but the one Final Approver who decides this person's score.
create or replace function public._commission_kpi_check_decider(p_actor uuid, p_employee_id uuid)
returns void
language plpgsql
stable
set search_path = public
as $$
declare
  v_decider uuid := public._commission_kpi_decider(p_employee_id);
begin
  if v_decider is null and public._commission_sees_releases(p_actor) then
    raise exception 'Nobody is set to decide this score. Ask a Super Admin to set both Commission Final Approvers in Settings > Approvers.'
      using errcode = '22023';
  elsif p_actor is null or p_actor is distinct from v_decider then
    raise exception '%', case
        when p_actor = p_employee_id then 'You can''t decide your own score. The other Commission Final Approver does.'
        else 'Only the Commission Final Approver who decides this score can do that.' end
      using errcode = '42501';
  end if;
end;
$$;
revoke all on function public._commission_kpi_check_decider(uuid, uuid) from public, anon, authenticated;

-- The person questions their own score: once per cycle, from the day after it ends to the 7th day after it.
create or replace function public.commission_question_kpi_score(p_cycle date, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  w record;
  v_record commission_kpi_records;
begin
  if not exists (select 1 from employees e where e.id = v_actor and not coalesce(e.is_deleted, false)) then
    raise exception 'You can question only your own score.' using errcode = '42501';
  end if;
  v_record := public._commission_kpi_open_record(v_actor, p_cycle);
  select * into w from public._commission_kpi_window(p_cycle);
  if v_record.question_at is not null then
    raise exception '%', case when v_record.answered_at is null then 'You already sent a question. It is waiting for an answer.'
                              else 'Your question was already answered. You can send one question per cycle.' end
      using errcode = '22023';
  elsif w.is_closed then
    raise exception 'Questions about this score closed on %.', to_char(w.questions_until, 'FMMon FMDD, YYYY') using errcode = '22023';
  elsif v_note is null then
    raise exception 'Write what you want to ask.' using errcode = '22023';
  end if;

  update commission_kpi_records set question = v_note, question_at = now() where employee_id = v_actor and cycle_start = w.cycle_start;
  insert into commission_kpi_events (employee_id, cycle_start, action, note, actor_id) values (v_actor, w.cycle_start, 'questioned', v_note, v_actor);
  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select d.id, v_actor, 'KPI_SCORE_QUESTION', e.name || ' questioned their KPI Score',
         public._commission_kpi_cycle_name(p_cycle) || ': ' || v_note, w.cycle_start || '~' || v_actor
    from (select public._commission_kpi_decider(v_actor) as id) d join employees e on e.id = v_actor
   where d.id is not null;
end;
$$;
comment on function public.commission_question_kpi_score(date, text) is 'The caller questions their own KPI Score, once per cycle, until 7 days after it ends.';
revoke all on function public.commission_question_kpi_score(date, text) from public, anon;
grant execute on function public.commission_question_kpi_score(date, text) to authenticated;

-- Types a score the app gives none for, or changes one, always with a reason the person reads. It also answers
-- the person's open question, with that reason. Allowed after the score is fixed, until an Approved release used it.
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
end;
$$;
comment on function public.commission_set_kpi_score(uuid, date, numeric, text) is
  'Types or changes a KPI Score with a reason: the first Commission Final Approver, or the second for the first one''s own.';
revoke all on function public.commission_set_kpi_score(uuid, date, numeric, text) from public, anon;
grant execute on function public.commission_set_kpi_score(uuid, date, numeric, text) to authenticated;

-- Answers a question and keeps the score as it is.
create or replace function public.commission_answer_kpi_question(p_employee_id uuid, p_cycle date, p_answer text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_answer text := nullif(btrim(coalesce(p_answer, '')), '');
  v_record commission_kpi_records;
  s record;
begin
  perform public._commission_kpi_check_decider(v_actor, p_employee_id);
  perform public._commission_lock_releases(false);
  v_record := public._commission_kpi_open_record(p_employee_id, p_cycle);
  if v_record.question_at is null or v_record.answered_at is not null then
    raise exception 'There is no open question to answer. Reload and try again.' using errcode = 'AP409';
  elsif v_answer is null then
    raise exception 'Write an answer.' using errcode = '22023';
  end if;
  select * into s from public._commission_kpi_standings(array[p_employee_id], v_record.cycle_start);
  if s.open = 'to_type' then
    raise exception 'This person has no score yet. Type one: your reason answers the question.' using errcode = '22023';
  end if;

  update commission_kpi_records set answer = v_answer, answered_by = v_actor, answered_at = now()
   where employee_id = p_employee_id and cycle_start = v_record.cycle_start;
  insert into commission_kpi_events (employee_id, cycle_start, action, old_score, new_score, note, actor_id)
  values (p_employee_id, v_record.cycle_start, 'answered', s.score, s.score, v_answer, v_actor);
  perform public._commission_kpi_settle(v_record.cycle_start, array[p_employee_id]);
  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (p_employee_id, v_actor, 'KPI_SCORE_DECIDED', 'Your question about your KPI Score was answered',
          public._commission_kpi_cycle_name(p_cycle) || case when s.score is null then '' else ', your score stays ' || s.score end || '. Answer: ' || v_answer,
          v_record.cycle_start::text);
  -- It can be the last thing a Draft waits for (#1908).
  perform public._commission_release_ask();
end;
$$;
comment on function public.commission_answer_kpi_question(uuid, date, text) is
  'Answers a question about a KPI Score and keeps the score: the Commission Final Approver who decides it.';
revoke all on function public.commission_answer_kpi_question(uuid, date, text) from public, anon;
grant execute on function public.commission_answer_kpi_question(uuid, date, text) to authenticated;

-- Reading. --------------------------------------------------------------------------------------------------

-- Both from their live definitions (#1906). They write now (a score due to be fixed is fixed first), so they are
-- no longer STABLE: PostgREST runs a STABLE function read-only.

-- One person's score and what is behind it. New in #1907, for a cycle whose scores are decided: `standing`,
-- { source, fixed, open, isOver, questionsUntil, decider, canDecide, canQuestion } and, for the person, the full view
-- and HR only (a head gets the score, not what was written about it): { question, answer, history }.
-- `before` { start, end, questionsUntil }: on the caller's own running cycle, the one before it for its 7 days.
create or replace function public.commission_kpi_score(p_employee_id uuid default null, p_cycle date default null)
returns jsonb
language plpgsql
volatile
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
    'isMine', v_person = v_viewer, 'cycles', public._commission_kpi_cycles());
  if not w.counts then
    return v_result;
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
        select jsonb_agg(jsonb_build_object('action', v.action, 'old', v.old_score, 'new', v.new_score, 'note', v.note, 'at', v.created_at,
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
revoke all on function public.commission_kpi_score(uuid, date) from public, anon;
grant execute on function public.commission_kpi_score(uuid, date) to authenticated;

-- The Scores list of one cycle. New in #1907: `standing` { isOver, questionsUntil, decider } for a cycle whose
-- scores are decided, and on each person source, fixed, open and canDecide. `before` { start, end, toType, questions }:
-- on the running cycle, for the full view and HR, what is still open in the one before it.
create or replace function public.commission_kpi_scores(p_cycle date default null)
returns jsonb
language plpgsql
volatile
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
    select jsonb_build_object('before', jsonb_build_object('start', b.cycle_start, 'end', b.cycle_end, 'toType', o.to_type, 'questions', o.questions))
      into v_before
      from public._commission_kpi_window(v_day) w
     cross join public._commission_kpi_window(w.cycle_start - 1) b
     cross join lateral (select count(*) filter (where s.open = 'to_type') as to_type, count(*) filter (where s.open = 'question') as questions
                           from public._commission_kpi_standings(null, b.cycle_start) s) o
     where not w.is_over and b.counts and o.to_type + o.questions > 0;
  end if;
  return coalesce(v_before, '{}'::jsonb) || (
    select jsonb_build_object(
             'cycleStart', w.cycle_start, 'cycleEnd', w.cycle_end, 'cycles', public._commission_kpi_cycles(), 'level', v_level,
             'people', coalesce((
               select jsonb_agg(s.facts - 'cycleStart' - 'cycleEnd'
                                || jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatarPath', e.avatar_path),
                                                      'department', e.department, 'source', s.source, 'fixed', s.fixed, 'open', s.open,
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
revoke all on function public.commission_kpi_scores(date) from public, anon;
grant execute on function public.commission_kpi_scores(date) to authenticated;

-- The daily job. --------------------------------------------------------------------------------------------

-- Tells everyone their score of a cycle that ended, and the Final Approvers how many they have to type.
create or replace function public._commission_kpi_tell(p_day date)
returns integer
language plpgsql
set search_path = public
as $$
declare
  w record;
  v_name text := public._commission_kpi_cycle_name(p_day);
  v_first uuid := public._commission_final_approver(1);
  v_second uuid := public._commission_final_approver(2);
  v_until text;
  v_told integer;
begin
  select * into w from public._commission_kpi_window(p_day);
  v_until := to_char(w.questions_until, 'FMMon FMDD, YYYY');
  with standing as materialized (
    select s.*, case when s.employee_id = v_first then v_second else v_first end as decider
      from public._commission_kpi_standings(null, p_day) s
  ), person as (
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select s.employee_id, null, 'KPI_SCORE_READY', 'Your KPI Score for ' || v_name,
           case when s.score is not null then 'It is ' || s.score || ' out of 100.'
                when s.open = 'to_type' then
                  case s.reason when 'head' then 'You lead a department, so ' else 'You have too few grades for the app to work it out, so ' end
                  || coalesce((select e.name from employees e where e.id = s.decider), 'a Commission Final Approver') || ' will type it.'
                else 'There is none yet, because what each grade is worth is not set.' end
             || case when w.is_closed then '' else ' You can send a question until ' || v_until || '.' end,
           w.cycle_start::text
      from standing s
    returning 1
  ), decider as (
    insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
    select s.decider, null, 'KPI_SCORES_TO_TYPE', 'KPI Scores to type: ' || count(*),
           v_name || '. ' || case when w.is_closed then 'They are still waiting.'
                                  else 'Type them soon: people can question a score only until ' || v_until || '.' end,
           w.cycle_start::text
      from standing s where s.open = 'to_type' and s.decider is not null
     group by s.decider
    returning 1
  )
  select count(*) into v_told from person;
  return v_told;
end;
$$;
revoke all on function public._commission_kpi_tell(date) from public, anon, authenticated;

-- For every cycle whose scores are decided and that is over: fixes what is due, then tells people, once per
-- cycle, and the Final Approvers when that leaves a Draft waiting for nothing but them. A cycle that fails is rolled back alone, warned about, and tried again the next day.
create or replace function public.commission_kpi_daily()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_fixed integer := 0;
  v_told integer := 0;
  v_failed integer := 0;
begin
  -- The caller is the scheduled job (or the service role): no client has EXECUTE.
  perform public._commission_lock_releases(false);
  for c in
    select x.cycle_start
      from (select min(k.cycle_start) as first from commission_kpi_cycles k) f
     cross join generate_series(f.first::timestamp, public._commission_kpi_today()::timestamp, interval '6 months') g
     cross join public._commission_kpi_window(g::date) x
     where x.is_over
     order by 1
  loop
    begin
      v_fixed := v_fixed + public._commission_kpi_settle(c.cycle_start);
      insert into commission_kpi_cycles as k (cycle_start, told_at) values (c.cycle_start, now())
      on conflict (cycle_start) do update set told_at = excluded.told_at where k.told_at is null;
      if found then
        v_told := v_told + public._commission_kpi_tell(c.cycle_start);
      end if;
    exception when others then
      v_failed := v_failed + 1;
      raise warning 'commission_kpi_daily: cycle % failed: % (%)', c.cycle_start, sqlerrm, sqlstate;
    end;
  end loop;
  -- The 7 days for questions end by themselves, and so can someone's employment: a Draft may be ready now.
  begin
    perform public._commission_release_ask();
  exception when others then
    v_failed := v_failed + 1;
    raise warning 'commission_kpi_daily: the Final Approvers were not told: % (%)', sqlerrm, sqlstate;
  end;
  return jsonb_build_object('fixed', v_fixed, 'told', v_told, 'failed', v_failed);
end;
$$;
revoke all on function public.commission_kpi_daily() from public, anon, authenticated;
grant execute on function public.commission_kpi_daily() to service_role;

create extension if not exists pg_cron with schema extensions;
select cron.unschedule(jobname) from cron.job where jobname = 'commission-kpi-daily';
-- 16:00 UTC is midnight in Manila, so a score is fixed as it was when its 7th day ended.
select cron.schedule('commission-kpi-daily', '0 16 * * *', $$select public.commission_kpi_daily();$$);

notify pgrst, 'reload schema';
