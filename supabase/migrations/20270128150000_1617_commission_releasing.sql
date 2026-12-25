-- #1617 (spec #1605): Finance marks an Approved Commission Release Released, and each person with an
-- amount on it gives their Received Confirmation. A person's amounts come only from the lines' fixed copies.

-- ---------------------------------------------------------------------------
-- What releasing keeps
-- ---------------------------------------------------------------------------
alter table public.commission_releases
  add column if not exists released_by uuid references public.employees (id),
  add column if not exists released_at timestamptz,
  add column if not exists released_on date,
  add column if not exists reference_no text,
  add column if not exists proof_url text;
alter table public.commission_releases drop constraint if exists commission_releases_released_check;
alter table public.commission_releases add constraint commission_releases_released_check
  check ((status = 'released') = (released_at is not null and released_on is not null and reference_no is not null));

alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released'));

-- Released is final: nothing about such a release changes. Before that, as #1616 left it.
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
          or (new.kind, new.year, new.coverage_start, new.coverage_end)
             is distinct from (old.kind, old.year, old.coverage_start, old.coverage_end)) then
    raise exception 'This Commission Release is Approved, so it cannot change.' using errcode = 'AP409';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Each person's amounts: the fixed copies, after Commission Adjustments, rounded to the centavo per
-- line so that a total is always the sum of the lines shown. A total of zero is no amount.
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_amounts(p_release_id uuid)
returns table (employee_id uuid, lines jsonb, total numeric)
language sql
security definer
stable
set search_path = public
as $$
  with share as (
    select (p->'employee'->>'id')::uuid as employee_id,
           l.id as line_id,
           l.approved_figures as f,
           p,
           round((p->>'releaseAmount')::numeric, 2) as amount
      from commission_release_lines l
      cross join lateral jsonb_array_elements(l.approved_figures->'people') as p
     where l.release_id = p_release_id and l.status = 'in_release'
  )
  select s.employee_id,
         jsonb_agg(jsonb_build_object(
           'lineId', s.line_id,
           'sorNo', s.f->>'sorNo',
           'projectTitle', s.f->>'projectTitle',
           'clientName', s.f->>'clientName',
           'parts', (select coalesce(jsonb_agg(part - 'amount' - 'positionId'), '[]'::jsonb)
                       from jsonb_array_elements(s.p->'parts') as part),
           'adjustedPercent', s.p->'adjustment'->'percent',
           'amount', s.amount
         ) order by s.f->>'clientName', s.f->>'sorNo', s.line_id),
         sum(s.amount)
    from share s
   group by s.employee_id;
$$;

-- Finance access or a Super Admin. The Commission Management list alone is not enough.
create or replace function public._commission_may_release(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from employees e
     where e.id = p_employee_id and not coalesce(e.is_deleted, false)
       and exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'finance')));
$$;

create or replace function public.commission_mark_released(
  p_release_id uuid,
  p_reference text,
  p_released_on date,
  p_proof_url text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_reference text := btrim(coalesce(p_reference, ''));
  v_proof text := nullif(btrim(coalesce(p_proof_url, '')), '');
begin
  if not public._commission_may_release(v_actor) then
    raise exception 'Only Finance access or a Super Admin can mark a Commission Release Released.' using errcode = '42501';
  end if;
  if v_reference = '' then
    raise exception 'Give the reference number: voucher, payroll batch or check number.' using errcode = '22023';
  end if;
  if p_released_on is null then
    raise exception 'Give the date it was released.' using errcode = '22023';
  end if;
  if v_proof is not null and v_proof !~* '^https?://' then
    raise exception 'That proof file link is not valid.' using errcode = '22023';
  end if;
  -- Alone, so that a second click waits and then finds it Released: one set of notices.
  perform public._commission_lock_releases(true);
  select * into v_release from commission_releases where id = p_release_id for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status = 'released' then
    raise exception 'This Commission Release is already Released.' using errcode = 'AP409';
  end if;
  if v_release.status <> 'approved' then
    raise exception 'Only an Approved Commission Release can be marked Released.' using errcode = 'AP409';
  end if;

  update commission_releases
     set status = 'released', released_by = v_actor, released_at = now(), released_on = p_released_on,
         reference_no = v_reference, proof_url = v_proof
   where id = p_release_id;
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'released', jsonb_build_object('referenceNo', v_reference, 'releasedOn', p_released_on), v_actor);

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select a.employee_id, v_actor, 'COMMISSION_RELEASED', 'Commission released',
         'The ' || public._commission_release_name(v_release)
           || ' Commission Release was marked Released. Open it and confirm you received yours.',
         p_release_id::text
    from public._commission_release_amounts(p_release_id) a
    join employees e on e.id = a.employee_id and not coalesce(e.is_deleted, false)
   where a.total > 0;
end;
$$;

revoke all on function public._commission_release_amounts(uuid) from public, anon, authenticated;
revoke all on function public._commission_may_release(uuid) from public, anon, authenticated;
revoke all on function public.commission_mark_released(uuid, text, date, text) from public, anon;
grant execute on function public.commission_mark_released(uuid, text, date, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Received Confirmation: one per person per release, kept as its steps. No direct grants.
-- ---------------------------------------------------------------------------
create table if not exists public.commission_release_confirmations (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.commission_releases (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  action text not null check (action in ('received', 'not_received', 'answered')),
  note text,
  actor_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists commission_release_confirmations_person_idx
  on public.commission_release_confirmations (release_id, employee_id, created_at);
alter table public.commission_release_confirmations enable row level security;
revoke all on public.commission_release_confirmations from public, anon, authenticated;

-- 'waiting' (never answered, or asked again after Finance's answer), 'received' or 'disputed'.
create or replace function public._commission_confirmation_state(p_release_id uuid, p_employee_id uuid)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(
    (select case c.action when 'received' then 'received' when 'not_received' then 'disputed' else 'waiting' end
       from commission_release_confirmations c
      where c.release_id = p_release_id and c.employee_id = p_employee_id
      order by c.created_at desc limit 1),
    'waiting');
$$;

create or replace function public._commission_confirmation_history(p_release_id uuid, p_employee_id uuid, p_notes boolean)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('action', c.action, 'at', c.created_at,
             'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = c.actor_id))
           || case when p_notes then jsonb_build_object('note', c.note) else '{}'::jsonb end
           order by c.created_at), '[]'::jsonb)
    from commission_release_confirmations c
   where c.release_id = p_release_id and c.employee_id = p_employee_id;
$$;

-- One at a time per person and release, so a double click answers once.
create or replace function public._commission_lock_confirmation(p_release_id uuid, p_employee_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  select pg_advisory_xact_lock(hashtextextended('commission_confirmation:' || p_release_id || ':' || p_employee_id, 0));
$$;

create or replace function public.commission_confirm_receipt(p_release_id uuid, p_received boolean, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_state text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not exists (select 1 from employees e where e.id = v_actor and not coalesce(e.is_deleted, false)) then
    raise exception 'You cannot confirm this.' using errcode = '42501';
  end if;
  if p_received is null then
    raise exception 'Say Received or Not received.' using errcode = '22023';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status <> 'released' then
    raise exception 'This Commission Release is not Released yet.' using errcode = 'AP409';
  end if;
  if not exists (select 1 from public._commission_release_amounts(p_release_id) a where a.employee_id = v_actor and a.total > 0) then
    raise exception 'You have no amount on this Commission Release.' using errcode = '42501';
  end if;
  if not p_received and v_note is null then
    raise exception 'Say what is wrong in a note.' using errcode = '22023';
  end if;
  perform public._commission_lock_confirmation(p_release_id, v_actor);
  v_state := public._commission_confirmation_state(p_release_id, v_actor);
  if v_state = 'received' then
    raise exception 'You already confirmed Received.' using errcode = 'AP409';
  end if;
  if v_state = 'disputed' then
    raise exception 'Finance has not answered your last note yet.' using errcode = 'AP409';
  end if;

  insert into commission_release_confirmations (release_id, employee_id, action, note, actor_id)
  values (p_release_id, v_actor, case when p_received then 'received' else 'not_received' end, v_note, v_actor);

  if not p_received then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_actor, 'COMMISSION_NOT_RECEIVED', 'Commission not received',
           coalesce((select name from employees where id = v_actor), 'Someone') || ' says they did not receive theirs from the '
             || public._commission_release_name(v_release) || ' Commission Release.',
           p_release_id::text
      from employees e
     where exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('hr', 'finance'))
       and not coalesce(e.is_deleted, false) and e.id <> v_actor;
  end if;
end;
$$;

create or replace function public.commission_answer_dispute(p_release_id uuid, p_employee_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public._commission_may_release(v_actor) then
    raise exception 'Only Finance access or a Super Admin can answer a dispute.' using errcode = '42501';
  end if;
  if v_note is null then
    raise exception 'Answer with a note.' using errcode = '22023';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  perform public._commission_lock_confirmation(p_release_id, p_employee_id);
  if public._commission_confirmation_state(p_release_id, p_employee_id) <> 'disputed' then
    raise exception 'There is no open dispute to answer. Reload and try again.' using errcode = 'AP409';
  end if;

  insert into commission_release_confirmations (release_id, employee_id, action, note, actor_id)
  values (p_release_id, p_employee_id, 'answered', v_note, v_actor);

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, v_actor, 'COMMISSION_DISPUTE_ANSWERED', 'Finance answered your commission note',
         'Finance answered about the ' || public._commission_release_name(v_release)
           || ' Commission Release. Open it and confirm again.',
         p_release_id::text
    from employees e
   where e.id = p_employee_id and not coalesce(e.is_deleted, false) and e.id <> v_actor;
end;
$$;

-- One person's card: their own lines and total on a Released release. Their own, or any for the full
-- view (#1618's person page). The proof file goes to the full view only.
create or replace function public.commission_release_card(p_release_id uuid, p_employee_id uuid default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_lines jsonb;
  v_total numeric;
  v_state text;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> v_viewer and not v_full) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  select a.lines, a.total into v_lines, v_total
    from public._commission_release_amounts(p_release_id) a
   where a.employee_id = v_person and a.total > 0;
  if found then
    v_state := public._commission_confirmation_state(p_release_id, v_person);
  end if;

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year,
    'releasedOn', v_release.released_on, 'referenceNo', v_release.reference_no,
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'lines', coalesce(v_lines, '[]'::jsonb),
    'total', coalesce(v_total, 0),
    'state', v_state,
    'canConfirm', coalesce(v_person = v_viewer and v_state = 'waiting', false),
    'history', public._commission_confirmation_history(p_release_id, v_person, true)
  ) || case when v_full then jsonb_build_object('proofUrl', v_release.proof_url) else '{}'::jsonb end;
end;
$$;

-- Who has confirmed on a Released release: the full view and HR. No amount goes in it, and notes (free
-- text, which may name a figure) go to the full view only. "Overdue" is worked out on each read: not
-- Received 7 Manila days after the day it was marked Released.
create or replace function public.commission_release_confirmations(p_release_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_late boolean;
  v_people jsonb;
begin
  if not public._commission_sees_releases(v_viewer) then
    raise exception 'You cannot see who has confirmed.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  v_late := (now() at time zone 'Asia/Manila')::date - (v_release.released_at at time zone 'Asia/Manila')::date >= 7;

  select coalesce(jsonb_agg(jsonb_build_object(
           'employee', jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path),
           'state', s.state,
           'overdue', v_late and s.state <> 'received',
           'history', public._commission_confirmation_history(p_release_id, e.id, v_full)
         ) order by e.name, e.id), '[]'::jsonb)
    into v_people
    from public._commission_release_amounts(p_release_id) a
    join employees e on e.id = a.employee_id
    cross join lateral (select public._commission_confirmation_state(p_release_id, e.id) as state) s
   where a.total > 0;

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year, 'releasedOn', v_release.released_on,
    'canAnswer', public._commission_may_release(v_viewer),
    'people', v_people);
end;
$$;

-- The Released releases, for those who follow up (HR has no other list of them). No counts, no money.
create or replace function public.commission_follow_up_releases()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public._commission_sees_releases(public.get_employee_id()) then
    return '[]'::jsonb;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'kind', r.kind, 'year', r.year, 'status', r.status,
      'coverageStart', r.coverage_start, 'coverageEnd', r.coverage_end, 'releasedOn', r.released_on
    ) order by r.coverage_end desc, r.created_at desc)
    from commission_releases r where r.status = 'released'), '[]'::jsonb);
end;
$$;

revoke all on function public._commission_confirmation_state(uuid, uuid) from public, anon, authenticated;
revoke all on function public._commission_confirmation_history(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public._commission_lock_confirmation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.commission_confirm_receipt(uuid, boolean, text) from public, anon;
revoke all on function public.commission_answer_dispute(uuid, uuid, text) from public, anon;
revoke all on function public.commission_release_card(uuid, uuid) from public, anon;
revoke all on function public.commission_release_confirmations(uuid) from public, anon;
revoke all on function public.commission_follow_up_releases() from public, anon;
grant execute on function public.commission_confirm_receipt(uuid, boolean, text) to authenticated;
grant execute on function public.commission_answer_dispute(uuid, uuid, text) to authenticated;
grant execute on function public.commission_release_card(uuid, uuid) to authenticated;
grant execute on function public.commission_release_confirmations(uuid) to authenticated;
grant execute on function public.commission_follow_up_releases() to authenticated;

-- The release window (#1616) with what releasing kept. Full view only, so the proof file is too.
create or replace function public.commission_release(p_release_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  with line as (
    select l as row, l.id, l.status, l.opportunity_id, l.reason, l.acted_at, l.acted_by, l.approved_at, l.approved_by,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then public._commission_release_line_copy(l.row)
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
    from line l;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'canRelease', public._commission_may_release(v_viewer),
    'releasedOn', v_release.released_on,
    'releasedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_release.released_by),
    'referenceNo', v_release.reference_no,
    'proofUrl', v_release.proof_url,
    'lines', v_lines);
end;
$$;
