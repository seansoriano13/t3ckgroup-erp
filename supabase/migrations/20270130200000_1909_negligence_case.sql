-- 20270130200000_1909_negligence_case.sql
-- #1909 (spec #1898): a fault on an SOR is filed, answered and decided in the app. No money moves here.
--
--   * A head files for their own Commission Department on that SOR, HR for anyone, with proof. The person named
--     (each one with a share, for a case on the whole department) has 5 days to answer, once.
--   * Deciding is the type negligence_case on the approval engine (ADR 0057). The first Commission Final Approver
--     decides; a case decided as Critical, or on a whole department, also needs the second, who agrees or sends
--     it back. Nobody decides a case they are named on, and a Super Admin has no say in it.
--   * Who reads a case: the people named, who filed it, the head of that department on that SOR, HR, the Final
--     Approvers and the full view. To anyone else it does not exist: no table can be read, a wrong id and a
--     case one may not read give the same answer, and nothing is written to the Activity Log, the SOR's chat or
--     a release's history. The case has its own history (ADR 0061).
--   * Files sit in their own private bucket and open by signed link, only for who reads the case.
-- Safe to run twice.

-- ---------------------------------------------------------------------------
-- Tables: reached only through the functions below
-- ---------------------------------------------------------------------------
create table if not exists public.commission_negligence_cases (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.sales_opportunities (id) on delete cascade,
  -- The Commission Department the share is in: its rates will apply (#1910).
  department_id uuid not null references public.commission_departments (id),
  whole_department boolean not null default false,
  level_filed text not null check (level_filed in ('minor', 'moderate', 'major', 'critical')),
  happened_on date not null,
  description text not null check (btrim(description) <> ''),
  status text not null default 'answering'
    check (status in ('answering', 'deciding', 'confirming', 'decided', 'dismissed', 'withdrawn')),
  filed_by uuid references public.employees (id),
  filed_at timestamptz not null default now(),
  -- In Manila. The day of filing does not count: they may answer through the fifth day after it.
  filed_on date not null default (now() at time zone 'Asia/Manila')::date,
  answer_until date generated always as (filed_on + 5) stored,
  reminded_at timestamptz,
  -- The first Final Approver's decision. A null level with a decision means dismissed.
  first_by uuid references public.employees (id),
  first_at timestamptz,
  first_level text check (first_level in ('minor', 'moderate', 'major', 'critical')),
  first_reason text,
  second_by uuid references public.employees (id),
  second_at timestamptz,
  second_reason text,
  withdrawn_by uuid references public.employees (id),
  withdrawn_at timestamptz,
  withdrawn_reason text
);
create index if not exists commission_negligence_cases_sor_idx on public.commission_negligence_cases (opportunity_id, filed_at);
create index if not exists commission_negligence_cases_answering_idx on public.commission_negligence_cases (answer_until) where status = 'answering';
comment on table public.commission_negligence_cases is
  'Negligence Cases (#1909): a fault on one SOR, filed with proof, answered, then decided on the approval engine.';

-- Who the case names, kept as it was on the day it was filed. Each may answer once.
create table if not exists public.commission_negligence_case_people (
  case_id uuid not null references public.commission_negligence_cases (id) on delete cascade,
  employee_id uuid not null references public.employees (id),
  answer text,
  answered_at timestamptz,
  primary key (case_id, employee_id)
);
create index if not exists commission_negligence_case_people_employee_idx on public.commission_negligence_case_people (employee_id);

create table if not exists public.commission_negligence_case_files (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.commission_negligence_cases (id) on delete cascade,
  kind text not null check (kind in ('proof', 'answer')),
  added_by uuid not null references public.employees (id),
  -- One case only: a file is never lent to another one.
  path text not null unique,
  name text not null,
  type text not null default '',
  bytes bigint,
  created_at timestamptz not null default now()
);
create index if not exists commission_negligence_case_files_case_idx on public.commission_negligence_case_files (case_id);

create table if not exists public.commission_negligence_case_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.commission_negligence_cases (id) on delete cascade,
  action text not null
    check (action in ('filed', 'reminded', 'answered', 'time_over', 'decided', 'agreed', 'sent_back', 'withdrawn')),
  detail jsonb not null default '{}'::jsonb,
  reason text,
  -- Null: the app itself (a reminder, the end of the 5 days).
  actor_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists commission_negligence_case_events_case_idx on public.commission_negligence_case_events (case_id, created_at);

do $$
declare
  v_table text;
begin
  foreach v_table in array array['commission_negligence_cases', 'commission_negligence_case_people',
                                 'commission_negligence_case_files', 'commission_negligence_case_events'] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_table);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Who
-- ---------------------------------------------------------------------------
-- The people with a share in a Commission Department on an SOR: who a case can name.
create or replace function public._commission_negligence_share_people(p_sor public.sales_opportunities, p_department_id uuid)
returns table (employee_id uuid)
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select distinct x.id
    from commission_departments d
   cross join lateral (
     select s.employee_id as id from public._commission_sor_shares(p_sor) s
      where coalesce(d.key = 'sales' or lower(d.name) = 'sales', false)
     union all
     select h.employee_id from public._commission_sor_holders(p_sor.id) h
       join commission_positions p on p.id = h.position_id
      where p.department_id = d.id) x
    join employees e on e.id = x.id and not coalesce(e.is_deleted, false)
   where d.id = p_department_id;
$$;

-- The departments this person may file a case in, on this SOR: a head's own, or all of them for HR.
create or replace function public._commission_negligence_files_for(p_sor public.sales_opportunities, p_employee_id uuid)
returns table (department_id uuid)
language plpgsql
security definer
stable
set search_path = public
as $$
#variable_conflict use_column
-- No caller check by design: EXECUTE is revoked below (caller = other definers).
begin
  -- An open bid stays closed to whoever cannot see its commission: filing must not show who works on it.
  if not public._commission_sor_eligible(p_sor)
     or (p_sor.contract_date is null and not public._commission_may_see_sor(p_sor, p_employee_id)) then
    return;
  end if;
  if exists (select 1 from _access_held h where h.employee_id = p_employee_id and h.level = 'full' and h.right_key = 'hr') then
    return query select d.id from commission_departments d;
  else
    return query select l.department_id from public._commission_sor_levels(p_sor, p_employee_id) l where l.is_head;
  end if;
end;
$$;

-- What a reader sees of a case: 'all', 'named' (the person it names: everything but the others' answers),
-- or null for everyone it does not exist for.
create or replace function public._commission_negligence_reads(p_case public.commission_negligence_cases, p_viewer uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select case
    when not exists (select 1 from employees e where e.id = p_viewer and not coalesce(e.is_deleted, false)) then null
    when p_case.filed_by = p_viewer
      -- HR, both Final Approvers and the full view.
      or public._commission_sees_releases(p_viewer)
      or exists (select 1 from sales_opportunities o cross join lateral public._commission_sor_levels(o, p_viewer) l
                  where o.id = p_case.opportunity_id and l.department_id = p_case.department_id and l.is_head) then 'all'
    when exists (select 1 from commission_negligence_case_people p
                  where p.case_id = p_case.id and p.employee_id = p_viewer) then 'named' end;
$$;

create or replace function public._commission_negligence_names(p_case_id uuid, p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select exists (select 1 from commission_negligence_case_people where case_id = p_case_id and employee_id = p_employee_id);
$$;

-- Whether a decision at this level (null = dismissed) needs both Final Approvers. With one of them named on the
-- case the other decides alone, even a Critical one: only these two may decide, so there is nobody else to ask.
create or replace function public._commission_negligence_needs_both(p_case public.commission_negligence_cases, p_level text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select (coalesce(p_level = 'critical', false) or p_case.whole_department)
     and not coalesce(public._commission_negligence_names(p_case.id, public._commission_final_approver(1)), false)
     and not coalesce(public._commission_negligence_names(p_case.id, public._commission_final_approver(2)), false);
$$;

-- Who is asked at a step: 'decide' is the first Final Approver, or the second where the first is named on the
-- case; 'second' is whichever of the two did not decide. Null: a Super Admin has to set someone.
create or replace function public._commission_negligence_decider(p_case public.commission_negligence_cases, p_step text)
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select a.id
    from (select place, public._commission_final_approver(place) as id from generate_series(1, 2) place) a
   where a.id is not null and not public._commission_negligence_names(p_case.id, a.id)
     and case when p_step = 'second' then a.id is distinct from p_case.first_by
              else a.place = 1 or public._commission_negligence_names(p_case.id, public._commission_final_approver(1)) end
   order by case when p_step = 'second' then -a.place else a.place end
   limit 1;
$$;

create or replace function public._commission_negligence_sor_name(p_opportunity_id uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select coalesce(o.sor_code, 'SOR-' || o.serial_no) from sales_opportunities o where o.id = p_opportunity_id;
$$;

-- A notice to the people named, and to who filed it where asked. It names the SOR and never the person, the
-- level or the outcome: a notice can show on a screen others look at.
create or replace function public._commission_negligence_tell(p_case public.commission_negligence_cases, p_people uuid[], p_type text, p_title text, p_message text, p_sender uuid)
returns void
language sql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, p_sender, p_type, p_title, p_message, p_case.id::text
    from employees e where e.id = any (p_people) and not coalesce(e.is_deleted, false);
$$;

-- ---------------------------------------------------------------------------
-- Files: a private bucket, as #1620, but a file opens only through its case
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('negligence-case-files', 'negligence-case-files', false, 104857600, null)
on conflict (id) do update
  set public = false, file_size_limit = 104857600, allowed_mime_types = null;

-- Whether the caller may open this file: the proof for every reader, an answer's files for who gave it and for
-- everyone who reads the answers.
create or replace function public.commission_negligence_file_readable(p_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from commission_negligence_case_files f
      join commission_negligence_cases c on c.id = f.case_id
     cross join lateral (select public._commission_negligence_reads(c, public.get_employee_id()) as sees) r
     where f.path = p_path
       and (r.sees = 'all' or (r.sees = 'named' and (f.kind = 'proof' or f.added_by = public.get_employee_id()))));
$$;

-- Files sit under the id of who adds them. No update or delete policy: a file is never changed or removed.
drop policy if exists negligence_case_files_insert on storage.objects;
create policy negligence_case_files_insert on storage.objects for insert to authenticated
with check (bucket_id = 'negligence-case-files' and (storage.foldername(name))[1] = public.get_employee_id()::text);
drop policy if exists negligence_case_files_select on storage.objects;
create policy negligence_case_files_select on storage.objects for select to authenticated
using (bucket_id = 'negligence-case-files' and public.commission_negligence_file_readable(name));

-- Keeps the files someone uploaded with their case or answer. `p_files`: [{ path, name, type, bytes }].
create or replace function public._commission_negligence_keep_files(p_case_id uuid, p_kind text, p_files jsonb, p_actor uuid)
returns integer
language plpgsql
security definer
set search_path = public, storage
as $$
-- No caller check by design: EXECUTE is revoked below (caller = other definers).
declare
  v_file jsonb;
  v_kept integer := 0;
begin
  if p_files is null or p_files = 'null'::jsonb then
    return 0;
  end if;
  if jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) > 10 then
    raise exception 'Attach up to 10 files.' using errcode = '22023';
  end if;
  for v_file in select f from jsonb_array_elements(p_files) f loop
    -- Their own upload, really there, and on no other case.
    if (storage.foldername(v_file->>'path'))[1] is distinct from p_actor::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'negligence-case-files' and o.name = v_file->>'path')
       or exists (select 1 from commission_negligence_case_files f where f.path = v_file->>'path') then
      raise exception 'A file did not upload. Attach it again.' using errcode = '22023';
    end if;
    insert into commission_negligence_case_files (case_id, kind, added_by, path, name, type, bytes)
    values (p_case_id, p_kind, p_actor, v_file->>'path', coalesce(nullif(btrim(v_file->>'name'), ''), 'file'),
            coalesce(v_file->>'type', ''), (v_file->>'bytes')::bigint);
    v_kept := v_kept + 1;
  end loop;
  return v_kept;
end;
$$;

-- ---------------------------------------------------------------------------
-- Filing, answering, withdrawing
-- ---------------------------------------------------------------------------
-- p_employee_id null: the whole department, for when no one person is to blame.
create or replace function public.commission_file_negligence_case(
  p_opportunity_id uuid, p_department_id uuid, p_employee_id uuid, p_level text, p_happened_on date, p_description text, p_files jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_case commission_negligence_cases;
  v_people uuid[];
  v_kept integer;
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_actor is null or v_sor.id is null
     or not exists (select 1 from public._commission_negligence_files_for(v_sor, v_actor) f where f.department_id = p_department_id) then
    raise exception 'Only HR, or the head of that department on this SOR, can file a Negligence Case.' using errcode = '42501';
  end if;
  if p_level is null or p_level not in ('minor', 'moderate', 'major', 'critical') then
    raise exception 'Pick a level: Minor, Moderate, Major or Critical.' using errcode = '22023';
  end if;
  if p_happened_on is null then
    raise exception 'Pick the day it happened.' using errcode = '22023';
  end if;
  if p_happened_on > (now() at time zone 'Asia/Manila')::date then
    raise exception 'The day it happened cannot be in the future.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then
    raise exception 'Say what happened.' using errcode = '22023';
  end if;

  select array_agg(s.employee_id) into v_people from public._commission_negligence_share_people(v_sor, p_department_id) s
   where p_employee_id is null or s.employee_id = p_employee_id;
  if v_people is null then
    raise exception '% has no share in this department on this SOR.', case when p_employee_id is null then 'Nobody' else 'That person' end
      using errcode = '22023';
  end if;
  if p_employee_id is null and v_people @> array[public._commission_final_approver(1), public._commission_final_approver(2)] then
    raise exception 'Both Commission Final Approvers have a share in this department here, so nobody could decide this. File it about one person.'
      using errcode = '22023';
  end if;

  insert into commission_negligence_cases (opportunity_id, department_id, whole_department, level_filed, happened_on, description, filed_by)
  values (p_opportunity_id, p_department_id, p_employee_id is null, p_level, p_happened_on, btrim(p_description), v_actor)
  returning * into v_case;
  insert into commission_negligence_case_people (case_id, employee_id) select v_case.id, x from unnest(v_people) x;
  v_kept := public._commission_negligence_keep_files(v_case.id, 'proof', p_files, v_actor);
  if v_kept = 0 then
    raise exception 'Attach proof: at least one file.' using errcode = '22023';
  end if;
  insert into commission_negligence_case_events (case_id, action, detail, actor_id)
  values (v_case.id, 'filed', jsonb_build_object('level', p_level, 'files', v_kept, 'answerUntil', v_case.answer_until), v_actor);
  perform public._commission_negligence_tell(v_case, v_people, 'NEGLIGENCE_CASE_FILED', 'Your answer is needed',
    'A case was filed about work on ' || public._commission_negligence_sor_name(p_opportunity_id) || '. Read it and give your side by '
      || to_char(v_case.answer_until, 'FMDD Mon YYYY') || '.', v_actor);
  return v_case.id;
end;
$$;

-- Everyone named has answered, or the 5 days are over: the case goes to the Final Approvers, and its Approval
-- opens. Asked for when an answer arrives, by the daily job, and whenever someone opens or decides the case.
create or replace function public._commission_negligence_open(p_case_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = other definers).
declare
  v_case commission_negligence_cases;
  v_unanswered boolean;
begin
  select * into v_case from commission_negligence_cases where id = p_case_id and status = 'answering' for update;
  if v_case.id is null then
    return false;
  end if;
  v_unanswered := exists (select 1 from commission_negligence_case_people p where p.case_id = p_case_id and p.answered_at is null);
  if v_unanswered and (now() at time zone 'Asia/Manila')::date <= v_case.answer_until then
    return false;
  end if;
  update commission_negligence_cases set status = 'deciding' where id = p_case_id;
  if v_unanswered then
    insert into commission_negligence_case_events (case_id, action) values (p_case_id, 'time_over');
  end if;
  perform public._approval_ensure('negligence_case', p_case_id, true);
  return true;
end;
$$;

create or replace function public.commission_answer_negligence_case(p_case_id uuid, p_answer text, p_files jsonb default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_case commission_negligence_cases;
  v_mine commission_negligence_case_people;
  v_kept integer;
begin
  select * into v_case from commission_negligence_cases where id = p_case_id for update;
  if v_case.id is null or public._commission_negligence_reads(v_case, v_actor) is null then
    raise exception 'That case was not found.' using errcode = 'P0002';
  end if;
  select * into v_mine from commission_negligence_case_people where case_id = p_case_id and employee_id = v_actor;
  if v_mine.case_id is null then
    raise exception 'Only the person this case is about can answer it.' using errcode = '42501';
  end if;
  if v_mine.answered_at is not null then
    raise exception 'You already answered this case.' using errcode = 'AP409';
  end if;
  if v_case.status = 'withdrawn' then
    raise exception 'This case was withdrawn, so there is nothing to answer.' using errcode = 'AP409';
  end if;
  if v_case.status <> 'answering' or (now() at time zone 'Asia/Manila')::date > v_case.answer_until then
    raise exception 'The time to answer ended on %.', to_char(v_case.answer_until, 'FMDD Mon YYYY') using errcode = 'AP409';
  end if;
  if nullif(btrim(coalesce(p_answer, '')), '') is null then
    raise exception 'Write your side first.' using errcode = '22023';
  end if;

  update commission_negligence_case_people set answer = btrim(p_answer), answered_at = now() where case_id = p_case_id and employee_id = v_actor;
  v_kept := public._commission_negligence_keep_files(p_case_id, 'answer', p_files, v_actor);
  insert into commission_negligence_case_events (case_id, action, detail, actor_id)
  values (p_case_id, 'answered', jsonb_build_object('files', v_kept), v_actor);
  perform public._commission_negligence_open(p_case_id);
end;
$$;

-- For a case filed by mistake: by who filed it, until it is decided. It stays on record.
create or replace function public.commission_withdraw_negligence_case(p_case_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_case commission_negligence_cases;
begin
  select * into v_case from commission_negligence_cases where id = p_case_id for update;
  if v_case.id is null or public._commission_negligence_reads(v_case, v_actor) is null then
    raise exception 'That case was not found.' using errcode = 'P0002';
  end if;
  if v_case.filed_by is distinct from v_actor then
    raise exception 'Only the person who filed this case can withdraw it.' using errcode = '42501';
  end if;
  if v_case.status in ('decided', 'dismissed', 'withdrawn') then
    raise exception 'This case is already closed.' using errcode = 'AP409';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why you are withdrawing it.' using errcode = '22023';
  end if;
  -- Its Approval follows through the trigger below.
  update commission_negligence_cases
     set status = 'withdrawn', withdrawn_by = v_actor, withdrawn_at = now(), withdrawn_reason = btrim(p_reason)
   where id = p_case_id;
  insert into commission_negligence_case_events (case_id, action, reason, actor_id)
  values (p_case_id, 'withdrawn', btrim(p_reason), v_actor);
  perform public._commission_negligence_tell(v_case,
    array(select p.employee_id from commission_negligence_case_people p where p.case_id = p_case_id and p.employee_id <> v_actor),
    'NEGLIGENCE_CASE_WITHDRAWN', 'A case was withdrawn',
    'The case about work on ' || public._commission_negligence_sor_name(v_case.opportunity_id) || ' was withdrawn. You do not need to do anything.', v_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
create or replace function public._commission_negligence_person(p_employee_id uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path) from employees e where e.id = p_employee_id;
$$;

create or replace function public._commission_negligence_files(p_case_id uuid, p_kind text, p_added_by uuid default null)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select coalesce(jsonb_agg(jsonb_build_object('path', f.path, 'bucket', 'negligence-case-files', 'name', f.name, 'type', f.type, 'bytes', f.bytes)
                            order by f.created_at, f.name), '[]'::jsonb)
    from commission_negligence_case_files f
   where f.case_id = p_case_id and f.kind = p_kind and (p_added_by is null or f.added_by = p_added_by);
$$;

-- The cases on one SOR this viewer may read, and what they may file. Anyone else gets the same empty answer
-- whether or not there are any.
create or replace function public.commission_negligence_cases(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_departments jsonb;
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_viewer is not null and v_sor.id is not null then
    select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'people', s.people) order by d.name) into v_departments
      from public._commission_negligence_files_for(v_sor, v_viewer) f
      join commission_departments d on d.id = f.department_id
     cross join lateral (select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name) order by e.name, e.id) as people
                           from public._commission_negligence_share_people(v_sor, d.id) p join employees e on e.id = p.employee_id) s
     where s.people is not null;
  end if;
  return jsonb_build_object(
    'files', coalesce(v_departments, '[]'::jsonb),
    'cases', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'status', c.status, 'level', case when c.status = 'decided' then c.first_level else c.level_filed end,
               'department', (select d.name from commission_departments d where d.id = c.department_id),
               'wholeDepartment', c.whole_department,
               'people', (select jsonb_agg(public._commission_negligence_person(p.employee_id)) from commission_negligence_case_people p where p.case_id = c.id),
               'happenedOn', c.happened_on, 'filedOn', c.filed_on, 'answerUntil', c.answer_until) order by c.filed_at desc)
        from commission_negligence_cases c
       where c.opportunity_id = p_opportunity_id and public._commission_negligence_reads(c, v_viewer) is not null), '[]'::jsonb));
end;
$$;

-- One case for one reader. Not `stable`: opening it after the 5 days sends it on to the Final Approvers.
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
                  from commission_negligence_case_events v where v.case_id = v_case.id));
end;
$$;

-- For #1910: the decided cases that count for one person's share in one department on one SOR, oldest first.
-- A dismissed, withdrawn or undecided case is not here, and nor is a case on a whole department for someone it
-- did not name: they were never told or heard.
create or replace function public._commission_negligence_decided(p_opportunity_id uuid, p_department_id uuid, p_employee_id uuid)
returns table (case_id uuid, level text, happened_on date, reason text, decided_at timestamptz)
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select c.id, c.first_level, c.happened_on, c.first_reason, coalesce(c.second_at, c.first_at)
    from commission_negligence_cases c
   where c.opportunity_id = p_opportunity_id and c.department_id = p_department_id and c.status = 'decided'
     and public._commission_negligence_names(c.id, p_employee_id)
   order by coalesce(c.second_at, c.first_at), c.id;
$$;

-- ---------------------------------------------------------------------------
-- The approval type
-- ---------------------------------------------------------------------------
insert into public.approval_types (key, module, label, no_blocks, can_change, notify_base, blocks_editable, anyone_takes_back)
values ('negligence_case', 'commission', 'Negligence Case', true, false, 'NEGLIGENCE_CASE', false, false)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('negligence_case', 'decide', 1, 'Decide', 'list', 'commission_final_approvers', array['approved', 'declined'], 1, true, true),
       ('negligence_case', 'second', 2, 'Second decision', 'list', 'commission_final_approvers', array['approved', 'returned'], 1, true, true)
on conflict (type_key, key) do nothing;

create or replace function public._approval_negligence_case_describe(p_record uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'state', case c.status when 'decided' then 'approved' when 'dismissed' then 'declined' when 'withdrawn' then 'cancelled' else 'waiting' end,
    'by', c.first_by, 'at', coalesce(c.second_at, c.first_at), 'reason', c.first_reason,
    'opener', null,
    -- The case tells its own people, once it is final and without the outcome (_commission_negligence_tell).
    'notify', '[]'::jsonb,
    'current', case when c.status = 'confirming' then 'second' else 'decide' end,
    'skip', case when public._commission_negligence_needs_both(c, case when c.first_at is null then c.level_filed else c.first_level end)
                 then '[]'::jsonb else '["second"]'::jsonb end,
    'answers', case when c.status = 'withdrawn' then null else
      (case when c.first_at is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
         'step', 'decide', 'answer', case when c.first_level is null then 'declined' else 'approved' end,
         'by', c.first_by, 'reason', c.first_reason, 'at', c.first_at, 'detail', jsonb_build_object('level', c.first_level))) end)
      || (case when c.second_at is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
         'step', 'second', 'answer', 'approved', 'by', c.second_by, 'reason', c.second_reason, 'at', c.second_at)) end) end)
  from commission_negligence_cases c
  -- Nothing waits for an answer while the person named still has time.
  where c.id = p_record and c.status <> 'answering';
$$;

-- Only the Final Approvers are asked, so the title in their queue may name the person; the notice (summary) does
-- not. The queue's "Asked by" is who filed it.
create or replace function public._approval_negligence_case_card(p_record uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'noun', 'Negligence Case',
    'ref', public._commission_negligence_sor_name(c.opportunity_id),
    'title', 'Case about ' || case when c.whole_department then 'everyone in ' || d.name else
      (select e.name from commission_negligence_case_people x join employees e on e.id = x.employee_id where x.case_id = c.id) end,
    'person_id', c.filed_by,
    'person_name', (select e.name from employees e where e.id = c.filed_by),
    'summary', 'A case on ' || public._commission_negligence_sor_name(c.opportunity_id) || ' waits for your decision.',
    'opened_at', c.filed_at,
    'listable', c.status in ('deciding', 'confirming'))
  from commission_negligence_cases c
  join commission_departments d on d.id = c.department_id
  where c.id = p_record;
$$;

-- Before an answer: takes the case's lock first, opens it when the 5 days are over, and says in plain words
-- why it cannot be decided. The engine then checks the state and the person.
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
  select * into v_case from commission_negligence_cases where id = p_record for update;
  if v_case.id is null or public._commission_negligence_reads(v_case, p_actor) is null then
    raise exception 'That case was not found.' using errcode = 'P0002';
  end if;
  if public._commission_negligence_names(p_record, p_actor) and public._commission_is_final_approver(p_actor) then
    raise exception 'You are not asked to decide a case about you. The other Commission Final Approver decides it.' using errcode = '42501';
  end if;
  if v_case.status = 'answering' and not public._commission_negligence_open(p_record) then
    raise exception 'The person named can answer until %. The case can be decided after that, or once they have answered.',
      to_char(v_case.answer_until, 'FMDD Mon YYYY') using errcode = '22023';
  end if;
  if v_case.status = 'withdrawn' then
    raise exception 'This case was withdrawn.' using errcode = 'AP409';
  end if;
  if v_case.status not in ('decided', 'dismissed') and public._commission_negligence_decider(v_case, p_step) is null then
    raise exception 'Nobody is set to decide this. Ask a Super Admin to set both Commission Final Approvers in Settings > Approvers.' using errcode = '22023';
  end if;
end;
$$;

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
end;
$$;

-- Observe: a withdrawn case closes its Approval, and an operator's repair is followed.
create or replace function public._approval_observe_negligence_case()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select a.id into v_id from approvals a
     where a.type_key = 'negligence_case' and a.record_id = new.id order by a.round desc limit 1;
    if v_id is not null then
      perform public._approval_reconcile(v_id, 'negligence_case', new.id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('negligence_case', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;
drop trigger if exists commission_negligence_case_approval on public.commission_negligence_cases;
create trigger commission_negligence_case_approval
  after update of status on public.commission_negligence_cases
  for each row when (old.status is distinct from new.status)
  execute function public._approval_observe_negligence_case();

-- ---------------------------------------------------------------------------
-- Every morning: a reminder the day before the time to answer ends, then on to the Final Approvers
-- ---------------------------------------------------------------------------
create or replace function public.commission_negligence_daily()
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = pg_cron).
declare
  v_case commission_negligence_cases;
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  for v_case in select * from commission_negligence_cases where status = 'answering' and answer_until - 1 <= v_today order by filed_at loop
    begin
      if v_today > v_case.answer_until then
        perform public._commission_negligence_open(v_case.id);
      else
        -- A morning the job did not run is caught up on the last day.
        update commission_negligence_cases set reminded_at = now()
         where id = v_case.id and status = 'answering' and reminded_at is null;
        if found then
          perform public._commission_negligence_tell(v_case,
            array(select p.employee_id from commission_negligence_case_people p where p.case_id = v_case.id and p.answered_at is null),
            'NEGLIGENCE_CASE_REMINDER', 'Your answer is still needed',
            'The last day to give your side on the case about work on ' || public._commission_negligence_sor_name(v_case.opportunity_id) || ' is '
              || case when v_case.answer_until = v_today then 'today' else 'tomorrow' end || ', ' || to_char(v_case.answer_until, 'FMDD Mon YYYY') || '.', null);
          insert into commission_negligence_case_events (case_id, action) values (v_case.id, 'reminded');
        end if;
      end if;
    exception when others then
      perform public._approval_log_error('negligence_case', v_case.id, 'daily', sqlerrm, sqlstate);
    end;
  end loop;
end;
$$;

create extension if not exists pg_cron with schema extensions;
select cron.unschedule(jobname) from cron.job where jobname = 'commission-negligence-daily';
-- 00:00 UTC is 08:00 in Manila. Until then, opening a case whose time is over sends it on.
select cron.schedule('commission-negligence-daily', '0 0 * * *', $$select public.commission_negligence_daily();$$);

-- ---------------------------------------------------------------------------
-- The engine's shared functions, from their live definitions, each with its negligence_case branch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._approval_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_applicant uuid;
  v_head uuid;
begin
  if p_actor is null then
    return false;
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'bid_deciders' then
    return public._approval_bid_person_on_step(p_actor);
  end if;
  -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('transmittal_warehouse', 'transmittal_technical', 'transmittal_check_by') then
    return public._approval_transmittal_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
  if p_step->>'who_ref' = 'group_task' then
    return public._approval_group_task_person_on_step(p_step->>'key', p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  if p_step->>'who_ref' in ('overtime_requests', 'undertime_requests') then
    return public._approval_timeoff_row_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed', 's7_check', 's7_approved') then
    return public._approval_ipas_person_on_step(p_step, p_record, p_actor);
  end if;
  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'commission_management' then
    return public._approval_commission_line_person_on_step(p_actor);
  end if;
  -- >>> TYPE BRANCH: negligence_case (#1909). One of the two, and never on a case that names them.
  if p_step->>'who_ref' = 'commission_final_approvers' and p_step->>'key' in ('decide', 'second') then
    return exists (select 1 from public.commission_negligence_cases c
                    where c.id = p_record and public._commission_negligence_decider(c, p_step->>'key') = p_actor);
  end if;
  if p_step->>'who_kind' = 'list' then
    -- >>> TYPE BRANCH: eval_approval (#1514)
    if p_step->>'who_ref' = 'evaluation' then
      return public._approval_eval_person_on_step(p_record, p_actor);
    end if;
    return exists (
      select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref'
        and l.employee_id = p_actor
        and not coalesce(e.is_deleted, false)
    );
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    if p_step->>'who_ref' = 'activity' then
      return public._approval_activity_person_on_step(p_record, p_actor);
    end if;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    if p_step->>'who_ref' = 'task' then
      return public._approval_task_person_on_step(p_step->>'key', p_record, p_actor);
    end if;
    -- The same people as _approval_step_people, asked about one person (this runs once per waiting row).
    select g.employee_id, g.head_id into v_applicant, v_head
      from public._approval_leave_group(p_step->>'who_ref', p_record) g;
    if v_applicant is null or p_actor = v_applicant then
      return false;
    end if;
    return exists (
      select 1 from public.employees e
       where e.id = p_actor and not coalesce(e.is_deleted, false)
         and ((p_step->>'who_kind' = 'head' and v_head = p_actor)
              or exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('hr', 'super_admin', 'leave_management'))));
  end if;
  raise exception '_approval_person_on_step: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_step_people(p_step jsonb, p_record uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_applicant uuid;
  v_head uuid;
begin
  -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' = 'bid_deciders' then
    return query select p from public._approval_bid_step_people() p;
    return;
  end if;
  -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('transmittal_warehouse', 'transmittal_technical', 'transmittal_check_by') then
    return query select p from public._approval_transmittal_step_people(p_step, p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
  if p_step->>'who_ref' = 'group_task' then
    return query select p from public._approval_group_task_step_people(p_step->>'key', p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  if p_step->>'who_ref' in ('overtime_requests', 'undertime_requests') then
    return query select p from public._approval_timeoff_row_step_people(p_step, p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  if p_step->>'who_kind' = 'list' and p_step->>'who_ref' in ('s1_approved', 's3_approved', 's6_approved', 'logistics_signed', 's7_check', 's7_approved') then
    return query select p from public._approval_ipas_step_people(p_step, p_record) p;
    return;
  end if;
  -- >>> TYPE BRANCH: negligence_case (#1909). One of the two, and never on a case that names them.
  if p_step->>'who_ref' = 'commission_final_approvers' and p_step->>'key' in ('decide', 'second') then
    return query select d.id from public.commission_negligence_cases c
                  cross join lateral (select public._commission_negligence_decider(c, p_step->>'key') as id) d
                  where c.id = p_record and d.id is not null;
    return;
  end if;
  if p_step->>'who_kind' = 'list' then
    -- >>> TYPE BRANCH: eval_approval (#1514)
    if p_step->>'who_ref' = 'evaluation' then
      return query select p from public._approval_eval_step_people(p_record) p;
      return;
    end if;
    return query
      select l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref' and not coalesce(e.is_deleted, false);
    return;
  end if;
  if p_step->>'who_kind' in ('head', 'hr') then
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    if p_step->>'who_ref' = 'activity' then
      return query select p from public._approval_activity_step_people(p_record) p;
      return;
    end if;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    if p_step->>'who_ref' = 'task' then
      return query select p from public._approval_task_step_people(p_step->>'key', p_record) p;
      return;
    end if;
    select g.employee_id, g.head_id into v_applicant, v_head
      from public._approval_leave_group(p_step->>'who_ref', p_record) g;
    if v_applicant is null then
      return;
    end if;
    -- The routed head, then (on their behalf, as today) the people who run Time off. HR's step: those people.
    return query
      select distinct x from (
        select v_head as x where p_step->>'who_kind' = 'head'
        union all select s from public._approval_time_off_staff() s
      ) q
      where x is not null and x <> v_applicant
        and exists (select 1 from public.employees e where e.id = x and not coalesce(e.is_deleted, false));
    return;
  end if;
  raise exception '_approval_step_people: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_describe(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_req public.purchase_requests;
  g record;
  v_has_head boolean;
  v_state text;
  v_answers jsonb := '[]'::jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record;
      if v_req.id is null or v_req.deleted_at is not null or v_req.approval_state is null then
        return null;
      end if;
      return jsonb_build_object(
        'state', v_req.approval_state,
        'by', v_req.approval_by,
        'at', v_req.approval_at,
        'reason', v_req.approval_reason,
        'opener', v_req.created_by,
        'notify', (
          select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb) from (
            select v_req.created_by as x
            union all select v_req.buyer_id
            union all select i.requested_by from public.purchase_request_items i where i.request_id = p_record
          ) s where x is not null
        )
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      v_state := case g.status when 'PENDING' then 'waiting' when 'APPROVED' then 'approved'
                               when 'REJECTED' then 'declined' when 'CANCELLED' then 'cancelled' end;
      if v_state is null then
        return null;
      end if;
      -- A request filed without a routed head has no head step.
      v_has_head := g.head_id is not null or g.head_status <> 'APPROVED';
      if v_has_head and g.head_status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'head', 'answer', case g.head_status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.head_id, 'reason', g.head_note, 'at', g.head_decided_at));
      end if;
      if g.status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'hr', 'answer', case g.status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.hr_processed_by, 'reason', g.hr_notes, 'at', g.hr_processed_at,
          'detail', case when g.approved_hours is not null then jsonb_build_object('approved_hours', g.approved_hours) else '{}'::jsonb end
                    || case when g.hr_override then jsonb_build_object('override', true) else '{}'::jsonb end));
      end if;
      return jsonb_build_object(
        'state', v_state,
        'by', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_by end,
        'at', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_at end,
        'reason', case when g.status in ('APPROVED', 'REJECTED') then g.hr_notes end,
        'opener', g.employee_id,
        'notify', jsonb_build_array(g.employee_id),
        'current', case when v_has_head and g.head_status = 'PENDING' then 'head' else 'hr' end,
        'skip', case when v_has_head then '[]'::jsonb else jsonb_build_array('head') end,
        -- A withdrawn request keeps the answers it had; they are not re-read.
        'answers', case when v_state = 'cancelled' then null else v_answers end
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_describe(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_describe(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_describe(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_describe(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_describe(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_describe(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_describe(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_describe(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_describe(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_describe(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._approval_commission_release_describe(p_record);
    -- >>> TYPE BRANCH: negligence_case (#1909). Logic lives in _approval_negligence_case_*.
    when 'negligence_case' then
      return public._approval_negligence_case_describe(p_record);
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_apply(p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_req public.purchase_requests;
  v_name text;
  v_table text;
  g record;
  v_status text;
  v_sig text;
  v_res jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record for update;
      if v_req.id is null or v_req.deleted_at is not null then
        raise exception 'purchase_request_answer_approval: request not found' using errcode = 'P0002';
      end if;
      if v_req.approval_state is null then
        raise exception 'purchase_request_answer_approval: this request was opened before approval and never waits' using errcode = '22023';
      end if;
      select name into v_name from public.employees where id = p_actor;

      if p_answer = 'taken_back' then
        update public.purchase_requests
           set approval_state = 'waiting', approval_by = null, approval_at = null, approval_reason = null
         where id = p_record;
        insert into public.purchase_request_messages (request_id, author_id, content, metadata)
        values (p_record, p_actor,
                'Approval taken back by ' || coalesce(v_name, 'an approver') || ': ' || p_reason,
                jsonb_build_object('event', 'approval_taken_back', 'reason', p_reason));
        return;
      end if;

      update public.purchase_requests
         set approval_state = p_answer,
             approval_by = p_actor,
             approval_at = now(),
             approval_reason = case when p_answer = 'declined' then p_reason else null end
       where id = p_record;

      insert into public.purchase_request_messages (request_id, author_id, content, metadata)
      values (
        p_record, p_actor,
        case when p_answer = 'approved' then 'Approved by ' || coalesce(v_name, 'an approver')
             else 'Declined by ' || coalesce(v_name, 'an approver') || ': ' || p_reason end,
        jsonb_build_object('event', 'approval_answered', 'answer', p_answer, 'reason', case when p_answer = 'declined' then p_reason end)
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      v_table := public._approval_leave_table(p_type);
      -- Lock the whole group first, as today's decision functions do.
      execute format('select 1 from public.%I where leave_group_id = $1 order by id for update', v_table) using p_record;
      select * into g from public._approval_leave_group(v_table, p_record);
      if g.employee_id is null then
        raise exception 'Leave application not found.' using errcode = 'P0002';
      end if;
      -- The engine's own check: today some of these rely on the caller's row access, which does not apply here.
      if g.employee_id = p_actor then
        raise exception 'You cannot answer your own request.' using errcode = '42501';
      end if;

      if p_step = 'head' then
        if p_answer = 'taken_back' then
          raise exception 'The department head''s answer stands. HR can override it.' using errcode = '22023';
        end if;
        if g.status = 'CANCELLED' then
          raise exception 'This request was withdrawn.' using errcode = '22023';
        end if;
        if g.status <> 'PENDING' or g.head_status <> 'PENDING' then
          raise exception 'The department head has already answered.' using errcode = '22023';
        end if;
        select signature_path into v_sig from public.employees where id = p_actor;
        -- As the head decision is written today: the decider becomes the routed head on the record.
        execute format('update public.%I set head_status = $1, head_note = $2, head_decided_at = now(), '
                       'head_signature_version = $3, head_id = $4 where leave_group_id = $5', v_table)
          using case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end, p_reason, v_sig, p_actor, p_record;
        return;
      end if;

      -- The HR step.
      if g.status = 'CANCELLED' then
        raise exception 'This request was withdrawn.' using errcode = '22023';
      end if;
      if p_answer = 'taken_back' or g.status in ('APPROVED', 'REJECTED') then
        -- Undo, as HR does today (a change of mind is an undo, then the new decision).
        v_res := case v_table
                   when 'sil_leaves' then public.undo_sil_leave_decision(p_record, p_actor)
                   when 'lwop_leaves' then public.undo_lwop_leave_decision(p_record, p_actor)
                   else public.undo_offset_leave_decision(p_record, p_actor)
                 end;
        if coalesce((v_res->>'refund_withheld')::boolean, false) then
          insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
          values (p_actor, 'SYSTEM', 'SIL_LEAVE', p_record::text,
                  'SIL refund withheld: ' || (v_res->>'total_hours') || ' hrs were NOT credited back to '
                  || coalesce(v_res->>'employee_name', 'the employee') || ' because their current employment status ("'
                  || coalesce(v_res->>'employment_status', '—') || '") is not SIL-eligible. Review manually if this balance needs correcting.',
                  jsonb_build_object('event', 'SIL_REFUND_ANOMALY', 'employeeId', v_res->>'employee_id'));
        end if;
        if p_answer = 'taken_back' then
          return;
        end if;
      end if;

      v_status := case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end;
      -- Approving before the head said yes, or over the head's no, is HR's override, and it needs a reason.
      -- LWOP's decision function gates a no on the head stage too, so a no there is an override as well.
      if g.head_status <> 'APPROVED' and not g.hr_override and (p_answer = 'approved' or v_table = 'lwop_leaves') then
        if p_reason is null then
          raise exception 'Approving over the department head needs a reason.' using errcode = '22023';
        end if;
        execute format('update public.%I set hr_override = true where leave_group_id = $1', v_table) using p_record;
      end if;

      if v_table = 'sil_leaves' then
        perform public.decide_sil_leave_decision(p_record, v_status, p_reason, p_actor);
      elsif v_table = 'lwop_leaves' then
        perform public.decide_lwop_leave_decision(p_record, v_status, p_reason, p_actor);
      else
        perform public.decide_offset_leave_decision(
          p_record, v_status, p_reason, p_actor,
          case when p_answer = 'approved' then nullif(p_detail->>'approved_hours', '')::numeric end);
      end if;
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      perform public._approval_eval_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      perform public._approval_activity_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      perform public._approval_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      perform public._approval_group_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      perform public._approval_timeoff_row_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      perform public._approval_ipas_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      perform public._approval_transmittal_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      perform public._approval_bid_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      perform public._approval_commission_line_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      perform public._approval_accreditation_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      perform public._approval_commission_release_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: negligence_case (#1909). Logic lives in _approval_negligence_case_*.
    when 'negligence_case' then
      perform public._approval_negligence_case_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_card(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  g record;
  v_name text;
  v_label text;
  v_range text;
begin
  case p_type
    when 'request_approval' then
      return (
        select jsonb_build_object(
          'noun', 'Purchase Request',
          'ref', r.pr_number,
          'title', r.title,
          'person_id', r.created_by,
          'person_name', e.name,
          'summary', left(public._purchase_request_label(r.id), 280),
          'opened_at', r.created_at,
          'listable', r.deleted_at is null
                      and r.approval_state is not null
                      and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost')
        )
        from public.purchase_requests r
        left join public.sales_opportunities o on o.id = r.opportunity_id
        left join public.employees e on e.id = r.created_by
        where r.id = p_record
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      select e.name into v_name from public.employees e where e.id = g.employee_id;
      select t.label into v_label from public.approval_types t where t.key = p_type;
      v_range := case when g.dates[1] = g.dates[array_length(g.dates, 1)]
                      then to_char(g.dates[1], 'FMDD Mon YYYY')
                      else to_char(g.dates[1], 'FMDD Mon') || ' to ' || to_char(g.dates[array_length(g.dates, 1)], 'FMDD Mon YYYY') end;
      return jsonb_build_object(
        'noun', v_label,
        'ref', v_range,
        'title', trim_scale(g.total_hours)::text || ' hrs ' || v_label,
        'person_id', g.employee_id,
        'person_name', v_name,
        'summary', left(coalesce(v_name, 'An employee') || ': ' || trim_scale(g.total_hours)::text || ' hrs ' || v_label || ' (' || v_range || ')', 280),
        'opened_at', g.created_at,
        'listable', g.status = 'PENDING'
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_card(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_card(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_card(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_card(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_card(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_card(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_card(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_card(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_card(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_card(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._approval_commission_release_card(p_record);
    -- >>> TYPE BRANCH: negligence_case (#1909). Logic lives in _approval_negligence_case_*.
    when 'negligence_case' then
      return public._approval_negligence_case_card(p_record);
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_can_read(p_type text, p_record uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_me uuid;
begin
  case p_type
    when 'request_approval' then
      return public.can_read_purchase_request(p_record);
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      -- The person who filed it, the routed head, and the people who run Time off.
      v_me := public.get_employee_id();
      if v_me is null then
        return false;
      end if;
      return exists (
        select 1 from public._approval_leave_group(public._approval_leave_table(p_type), p_record) g
         where g.employee_id = v_me or g.head_id = v_me
            or exists (select 1 from public._approval_time_off_staff() s where s = v_me)
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public.costing_can_read(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_can_read(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_can_read(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_can_read(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_can_read(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public.ipas_can_read();
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public.transmittal_can_read(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      -- Who may read the Bid Decision on the sheet: not a purchaser with no part in the deal (#1107).
      return coalesce(public.costing_tier(p_record) = 'closed_book' and public.costing_sees_bid(p_record), false);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_can_read();
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public.accreditation_can_read() or public.accreditation_approver_reads(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._commission_full_view(public.get_employee_id());
    -- >>> TYPE BRANCH: negligence_case (#1909). Who reads the case.
    when 'negligence_case' then
      return exists (select 1 from public.commission_negligence_cases c
                      where c.id = p_record and public._commission_negligence_reads(c, public.get_employee_id()) is not null);
    else
      return false;
  end case;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._approval_answer_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_answer text, p_reason text DEFAULT NULL::text, p_detail jsonb DEFAULT '{}'::jsonb, p_seen_state text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_answer
-- and the old answer function, both of which look the caller up first).
declare
  v_type public.approval_types;
  v_id uuid;
  v_a public.approvals;
  v_step jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new_state text;
  v_next integer;
  v_card jsonb;
  v_desc jsonb;
  v_needed integer;
begin
  if p_actor is null then
    raise exception 'approval_answer: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_answer: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined', 'returned') then
    raise exception 'approval_answer: answer must be approved, declined or returned' using errcode = '22023';
  end if;
  if p_answer in ('declined', 'returned') and v_reason is null then
    raise exception 'approval_answer: a % needs a reason', case when p_answer = 'declined' then 'decline' else 'return' end using errcode = '22023';
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). The co-signer's Confirm or Decline is kept beside the signature; it is not a step answer.
  if p_type = 'transmittal' and coalesce((p_detail->>'cosign')::boolean, false) then
    return public._approval_transmittal_cosign(p_actor, p_record, p_step, p_answer, v_reason, p_seen_state);
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  -- Lock the request before the Approval, the order today's decision functions (and Observe after them) take.
  if p_type in ('overtime', 'undertime') then
    perform public._approval_timeoff_row_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: sil_leave, lwop_leave, offset_leave (#1523). Lock the leave rows before the Approval, the order today's decision
  -- functions (and Observe after them) take, so the two paths cannot wait on each other.
  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') then
    perform public._approval_leave_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: eval_approval (#1514). Lock the Costing Matrix before the Approval, the order a Technical verdict change (and Observe after it) takes.
  if p_type = 'eval_approval' then
    perform public._approval_eval_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing') then
    perform public._approval_ipas_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    perform public._approval_commission_line_lock(p_record);
    -- The fingerprint of the figures the approver saw, for Apply to compare with the copy it takes.
    perform set_config('commission.seen_figures', coalesce(p_detail->>'fingerprint', ''), true);
  end if;
  -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
  if p_type = 'commission_release' then
    perform public._approval_commission_release_before_answer(p_record, p_actor, p_detail->>'fingerprint');
  end if;

  -- >>> TYPE BRANCH: negligence_case (#1909). Logic lives in _approval_negligence_case_*.
  if p_type = 'negligence_case' then
    perform public._approval_negligence_case_before_answer(p_record, p_actor, p_step);
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_answer: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;

  -- One answer at a time per Approval.
  select * into v_a from public.approvals where id = v_id for update;

  if p_seen_state is not null and v_a.state is distinct from p_seen_state then
    raise exception 'approval_answer: someone already answered this; reload to see it' using errcode = 'AP409';
  end if;
  if v_a.state <> 'waiting' and not v_type.can_change then
    raise exception 'approval_answer: this was already answered' using errcode = 'AP409';
  end if;
  if v_a.state = 'cancelled' then
    raise exception 'approval_answer: this was cancelled' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_answer: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: task (#1521). The head may change the grade while the task waits for HR.
  -- >>> TYPE BRANCH: group_task (#1522). The Evaluator may rate again while the Group Task waits for HR.
  -- >>> TYPE BRANCH: ipas_filing (#1519). Filing is not pre-judged by its step: the module's own refusal says what is missing
  -- (the gate, Received first, the pesos, LC Odoo Done, "already checked"), as today's functions do.
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step
     and not (p_type = 'task' and p_step = 'grade')
     and not (p_type = 'group_task' and p_step = 'rate')
     and p_type <> 'ipas_filing' then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Whoever may manage Group Tasks may rate, as the old function lets them.
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Return asks only for the list; Approve also refuses the submitter.
  if not (public._approval_person_on_step(v_step, p_record, p_actor)
          or (p_type = 'group_task' and p_step = 'rate' and public._approval_group_task_can_rate(p_record, p_actor))
          or (p_answer <> 'approved' and public._approval_ipas_may_answer_no(p_type, p_actor))) then
    -- >>> TYPE BRANCH: ipas_filing (#1519). Someone who gave the Check is told, in the old words, why they cannot also file.
    raise exception '%', coalesce(
      case when p_type = 'ipas_filing' then public._approval_ipas_filing_refusal(p_record, p_step, p_actor) end,
      'approval_answer: you are not asked to answer this') using errcode = '42501';
  end if;

  v_needed := coalesce((v_step->>'people_needed')::integer, 1);
  if v_needed > 1 and p_answer = 'approved' and v_a.state in ('declined', 'returned') then
    raise exception 'approval_answer: this was closed by a no; no one adds a yes to it' using errcode = 'AP409';
  end if;
  if v_needed > 1 and v_a.state = 'waiting' and p_answer = 'approved' then
    if exists (select 1 from public.approval_answers n
                where n.approval_id = v_id and n.step_key = p_step and n.answered_by = p_actor
                  and n.answer = 'approved' and n.cleared_at is null) then
      raise exception 'approval_answer: you already answered this; a different person gives the other answer' using errcode = '42501';
    end if;
    if public._approval_step_yeses(v_id, p_step) + 1 < v_needed then
      -- The first of two: recorded, nothing else happens yet.
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
      values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));
      -- >>> TYPE BRANCH: commission_release (#1901). The first yes is on the release's history too (ADR 0061).
      if p_type = 'commission_release' then
        perform public._approval_commission_release_log_yes(p_record, p_actor);
      end if;
      return public._approval_read(v_id, p_actor);
    end if;
  end if;

  -- The module's work. It may refuse; then nothing below is saved.
  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb), p_actor);
  perform set_config('approval.engine', 'off', true);

  -- A one-person step keeps one standing answer; a two-person step keeps each person's own.
  update public.approval_answers
     set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'changed'
   where approval_id = v_id and step_key = p_step and cleared_at is null
     and (v_needed = 1 or answered_by = p_actor);
  insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
  values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));

  -- >>> TYPE BRANCH: ipas_filing (#1519). A Return sends Filing back to its first step: the Check it cleared is cleared here
  -- too (the answers are kept, marked cleared), and the Check list is asked again.
  -- >>> TYPE BRANCH: negligence_case (#1909). The second Final Approver sends a decision back to the first the same way.
  if p_type in ('ipas_filing', 'negligence_case') and p_answer = 'returned' then
    update public.approval_answers
       set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'returned'
     where approval_id = v_id and cleared_at is null;
    v_next := 1;
  -- The next step, for a yes, or for a no on a step whose no moves on.
  elsif p_answer = 'approved' or coalesce((v_step->>'decline_advances')::boolean, false) then
    select min((s->>'position')::integer) into v_next
      from jsonb_array_elements(v_a.steps) s
     where (s->>'position')::integer > (v_step->>'position')::integer;
  end if;
  if v_next is not null then
    v_new_state := 'waiting';
  elsif p_answer = 'approved' then
    v_new_state := 'approved';
  else
    v_new_state := p_answer;
  end if;
  -- >>> TYPE BRANCH: negligence_case (#1909). What was decided says what follows: the second Final Approver, back to the first, or closed.
  if p_type = 'negligence_case' then
    v_desc := public._approval_describe(p_type, p_record);
    v_new_state := v_desc->>'state';
    v_next := (select (s->>'position')::integer from public.approvals a cross join lateral jsonb_array_elements(a.steps) s
                where a.id = v_id and v_new_state = 'waiting' and s->>'key' = v_desc->>'current');
  end if;
  update public.approvals
     set state = v_new_state,
         current_step = case when v_new_state = 'waiting' then v_next else current_step end,
         closed_at = case when v_new_state = 'waiting' then null else now() end
   where id = v_id;

  v_card := public._approval_card(p_type, p_record);
  if v_new_state = 'waiting' then
    -- >>> TYPE BRANCH: transmittal (#1520). A stage signature's notices are held for the quick-undo window.
    if p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
      perform public._approval_transmittal_hold(v_id, p_record, p_step);
    else
      perform public._approval_notify_needed(v_id);
    end if;
  end if;
  -- The people on the record hear every answer, with its reason.
  v_desc := public._approval_describe(p_type, p_record);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, p_actor, v_type.notify_base || '_ANSWERED',
         coalesce(v_card->>'noun', v_type.label) || ' ' || p_answer,
         left(coalesce(v_card->>'summary', v_type.label) || case when v_reason is not null then ': ' || v_reason else '' end, 280),
         p_record::text
    from (select distinct (x #>> '{}')::uuid as id from jsonb_array_elements(coalesce(v_desc->'notify', '[]'::jsonb)) x) r
    join public.employees e on e.id = r.id
   where not coalesce(e.is_deleted, false) and e.id <> p_actor
     and not (p_type = 'task' and coalesce((p_detail->>'bulk')::boolean, false))
     -- >>> TYPE BRANCH: transmittal (#1520). A stage signature tells nobody until its quick-undo window has passed.
     and not (p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection'));

  return public._approval_read(v_id, p_actor);
end;
$function$
;

-- ---------------------------------------------------------------------------
-- Rights
-- ---------------------------------------------------------------------------
revoke execute on function
  public._commission_negligence_share_people(public.sales_opportunities, uuid),
  public._commission_negligence_files_for(public.sales_opportunities, uuid),
  public._commission_negligence_reads(public.commission_negligence_cases, uuid),
  public._commission_negligence_names(uuid, uuid),
  public._commission_negligence_needs_both(public.commission_negligence_cases, text),
  public._commission_negligence_decider(public.commission_negligence_cases, text),
  public._commission_negligence_sor_name(uuid),
  public._commission_negligence_tell(public.commission_negligence_cases, uuid[], text, text, text, uuid),
  public._commission_negligence_keep_files(uuid, text, jsonb, uuid),
  public._commission_negligence_open(uuid),
  public._commission_negligence_person(uuid),
  public._commission_negligence_files(uuid, text, uuid),
  public._commission_negligence_decided(uuid, uuid, uuid),
  public._approval_negligence_case_describe(uuid),
  public._approval_negligence_case_card(uuid),
  public._approval_negligence_case_before_answer(uuid, uuid, text),
  public._approval_negligence_case_apply(uuid, text, text, text, jsonb, uuid),
  public._approval_observe_negligence_case(),
  public.commission_negligence_daily()
from public, anon, authenticated;

revoke execute on function
  public.commission_file_negligence_case(uuid, uuid, uuid, text, date, text, jsonb),
  public.commission_answer_negligence_case(uuid, text, jsonb),
  public.commission_withdraw_negligence_case(uuid, text),
  public.commission_negligence_cases(uuid),
  public.commission_negligence_case(uuid),
  public.commission_negligence_file_readable(text)
from public, anon;
grant execute on function
  public.commission_file_negligence_case(uuid, uuid, uuid, text, date, text, jsonb),
  public.commission_answer_negligence_case(uuid, text, jsonb),
  public.commission_withdraw_negligence_case(uuid, text),
  public.commission_negligence_cases(uuid),
  public.commission_negligence_case(uuid),
  public.commission_negligence_file_readable(text)
to authenticated;

notify pgrst, 'reload schema';
