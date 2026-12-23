-- #1616 (spec #1605): approving a Commission Release line by line, then the whole release. Approving a
-- line is an Approval on the engine (ADR 0057) that keeps a fixed copy of the line's figures. Once the
-- release is Approved its lines, adjustments and Release Conditions are locked here in the database.

-- ---------------------------------------------------------------------------
-- Columns on #1615's tables
-- ---------------------------------------------------------------------------
alter table public.commission_release_lines
  add column if not exists approved_by uuid references public.employees (id),
  add column if not exists approved_at timestamptz,
  add column if not exists approved_figures jsonb;
alter table public.commission_release_lines drop constraint if exists commission_release_lines_copy_check;
alter table public.commission_release_lines add constraint commission_release_lines_copy_check
  check ((approved_at is null) = (approved_figures is null) and (approved_at is not null or approved_by is null)
         and (approved_at is null or status = 'in_release'));

alter table public.commission_releases
  add column if not exists approved_by uuid references public.employees (id),
  add column if not exists approved_at timestamptz;

alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved'));

-- ---------------------------------------------------------------------------
-- The type: one step, the Commission Management list (and a Super Admin, who is not asked)
-- ---------------------------------------------------------------------------
insert into public.approval_types (key, module, label, no_blocks, can_change, notify_base, blocks_editable, anyone_takes_back)
values ('commission_line', 'commission', 'Commission release line', false, true, 'COMMISSION_LINE_APPROVAL', false, true)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('commission_line', 'approve', 1, 'Approve', 'list', 'commission_management', array['approved'], 1, true, true)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- The type's own functions. The record is the release line. Nothing here carries an amount except the
-- fixed copy itself, which only the full view reads.
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_name(p_release public.commission_releases)
returns text
language sql
immutable
set search_path = public
as $$
  select case p_release.kind
           when 'may' then 'May ' || p_release.year
           when 'november' then 'November ' || p_release.year
           else p_release.year || ' catch-up' end;
$$;

-- The SOR's lock, its row, the releases lock, then the line: the order a tick and an SOR save take,
-- all before the engine takes the Approval.
create or replace function public._approval_commission_line_lock(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sor uuid;
begin
  select opportunity_id into v_sor from commission_release_lines where id = p_record;
  if v_sor is null then
    return;
  end if;
  perform public._commission_lock_sor(v_sor);
  perform 1 from sales_opportunities where id = v_sor for share;
  perform public._commission_lock_releases(false);
  perform 1 from commission_release_lines where id = p_record for update;
end;
$$;

create or replace function public._approval_commission_line_describe(p_record uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_state text;
begin
  select * into v_line from commission_release_lines where id = p_record;
  if not found then
    return null;
  end if;
  select * into v_release from commission_releases where id = v_line.release_id;
  v_state := case
    when v_line.status = 'in_release' and v_line.approved_at is not null then 'approved'
    when v_line.status = 'in_release' and v_release.status = 'draft' then 'waiting'
    else 'cancelled' end;
  return jsonb_build_object(
    'state', v_state,
    'by', v_line.approved_by,
    'at', v_line.approved_at,
    -- Nobody is left out of "needs your approval", not even whoever made the release.
    'opener', null,
    'notify', jsonb_build_array(v_release.created_by),
    'current', 'approve',
    'answers', case v_state
      when 'approved' then jsonb_build_array(jsonb_build_object(
        'step', 'approve', 'answer', 'approved', 'by', v_line.approved_by, 'at', v_line.approved_at))
      when 'waiting' then '[]'::jsonb end
  );
end;
$$;

-- A yes takes the fixed copy; 'taken_back' drops it. Both only while the release is a Draft.
create or replace function public._approval_commission_line_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_figures jsonb;
begin
  select * into v_line from commission_release_lines where id = p_record for update;
  if not found then
    raise exception 'That release line was not found.' using errcode = 'P0002';
  end if;
  select * into v_release from commission_releases where id = v_line.release_id;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is Approved, so its lines cannot change.' using errcode = 'AP409';
  end if;
  if v_line.status <> 'in_release' then
    raise exception 'This line is no longer on a Draft. Reload and try again.' using errcode = 'AP409';
  end if;

  if p_answer = 'taken_back' then
    if v_line.approved_at is null then
      raise exception 'This line is not approved.' using errcode = 'AP409';
    end if;
    update commission_release_lines
       set approved_by = null, approved_at = null, approved_figures = null
     where id = p_record;
    insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
    values (v_line.release_id, v_line.opportunity_id, 'approval_cleared',
            jsonb_build_object('approvedBy', v_line.approved_by, 'approvedAt', v_line.approved_at), p_reason, p_actor);
    return;
  end if;

  if p_answer is distinct from 'approved' then
    raise exception 'A release line is approved, or left waiting. Hold it back instead.' using errcode = '22023';
  end if;
  if v_line.approved_at is not null then
    raise exception 'This line is already approved.' using errcode = 'AP409';
  end if;
  if not public._commission_sor_ready(v_line.opportunity_id)
     or not exists (select 1 from commission_release_conditions c
                     where c.opportunity_id = v_line.opportunity_id and c.condition = 'full_collection'
                       and c.undone_at is null and c.collected_on <= v_release.coverage_end) then
    raise exception 'This SOR is no longer ready for this release, so it cannot be approved.' using errcode = 'AP409';
  end if;
  v_figures := public._commission_release_line_figures(p_record);
  if coalesce((v_figures->>'unrated')::boolean, false) then
    raise exception 'No Commission Rate covers this Contract Date, so there are no figures to approve.' using errcode = '22023';
  end if;
  update commission_release_lines
     set approved_by = p_actor, approved_at = now(), approved_figures = v_figures
   where id = p_record;
  insert into commission_release_events (release_id, opportunity_id, action, actor_id)
  values (v_line.release_id, v_line.opportunity_id, 'approved', p_actor);
end;
$$;

create or replace function public._approval_commission_line_card(p_record uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'noun', 'Commission release line',
    'ref', coalesce(o.sor_code, 'SOR-' || o.serial_no),
    'title', coalesce(o.project_title, o.client_name, 'Commission release line'),
    'person_id', o.deal_owner_id,
    'person_name', e.name,
    'summary', left(coalesce(o.sor_code, 'SOR-' || o.serial_no) || ' ' || coalesce(o.project_title, '')
                    || coalesce(' for ' || nullif(o.client_name, ''), '')
                    || ', ' || public._commission_release_name(r) || ' Commission Release', 280),
    'opened_at', l.created_at,
    'listable', l.status = 'in_release' and r.status = 'draft'
  )
  from public.commission_release_lines l
  join public.commission_releases r on r.id = l.release_id
  join public.sales_opportunities o on o.id = l.opportunity_id
  left join public.employees e on e.id = o.deal_owner_id
  where l.id = p_record;
$$;

create or replace function public._approval_commission_line_can_read()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public._commission_full_view(public.get_employee_id());
$$;

-- The list, and a Super Admin, who is not asked (so is in no step's people) but may answer.
create or replace function public._approval_commission_line_person_on_step(p_actor uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public._commission_can_override(p_actor);
$$;

create or replace function public._approval_commission_line_records()
returns setof uuid
language sql
security definer
stable
set search_path = public
as $$
  select l.id from public.commission_release_lines l
    join public.commission_releases r on r.id = l.release_id and r.status = 'draft'
   where l.status = 'in_release';
$$;

-- ---------------------------------------------------------------------------
-- Ask and Observe
-- ---------------------------------------------------------------------------
-- A line that leaves the Draft (an undone tick, a changed SOR) loses its approval and its copy, with the reason.
create or replace function public._commission_release_line_leaving()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'in_release' and old.approved_at is not null then
    insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
    values (old.release_id, old.opportunity_id, 'approval_cleared',
            jsonb_build_object('approvedBy', old.approved_by, 'approvedAt', old.approved_at), new.reason, new.acted_by);
    new.approved_by := null;
    new.approved_at := null;
    new.approved_figures := null;
  end if;
  return new;
end;
$$;

create or replace function public._approval_observe_commission_line()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_before text;
  v_after text;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    select id, state into v_id, v_before from approvals
     where type_key = 'commission_line' and record_id = new.id order by round desc limit 1;
    if v_id is null then
      v_id := public._approval_ensure('commission_line', new.id);
    else
      if new.approved_at is null then
        update approval_answers
           set cleared_at = now(), cleared_by = new.acted_by, cleared_reason = coalesce(new.reason, 'changed')
         where approval_id = v_id and cleared_at is null;
      end if;
      perform public._approval_reconcile(v_id, 'commission_line', new.id);
    end if;
    -- A new line, or one that came back to the Draft, asks again.
    select state into v_after from approvals where id = v_id;
    if v_after = 'waiting' and (v_before is null or v_before = 'cancelled') then
      perform public._approval_notify_needed(v_id);
    end if;
  exception when sqlstate 'AP403' then raise;
    when others then
    perform public._approval_log_error('commission_line', new.id, 'observe', sqlerrm, sqlstate);
  end;
  return null;
end;
$$;

drop trigger if exists commission_release_line_leaving on public.commission_release_lines;
create trigger commission_release_line_leaving
  before update of status on public.commission_release_lines
  for each row execute function public._commission_release_line_leaving();

drop trigger if exists commission_release_line_approval on public.commission_release_lines;
create trigger commission_release_line_approval
  after insert or update of status, approved_at on public.commission_release_lines
  for each row execute function public._approval_observe_commission_line();

-- ---------------------------------------------------------------------------
-- After Approved: locked in the database, whoever writes
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_lines_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_releases uuid[];
begin
  -- A release that is itself being deleted is no longer there to lock its lines.
  if tg_op = 'INSERT' then
    v_releases := array[new.release_id];
  elsif tg_op = 'DELETE' then
    v_releases := array[old.release_id];
  else
    v_releases := array[old.release_id, new.release_id];
  end if;
  if exists (select 1 from commission_releases where id = any (v_releases) and status <> 'draft') then
    raise exception 'This Commission Release is Approved, so its lines cannot change.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create or replace function public._commission_release_adjustments_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lines uuid[];
begin
  if tg_op = 'INSERT' then
    v_lines := array[new.line_id];
  elsif tg_op = 'DELETE' then
    v_lines := array[old.line_id];
  else
    v_lines := array[old.line_id, new.line_id];
  end if;
  if exists (select 1 from commission_release_lines l
               join commission_releases r on r.id = l.release_id and r.status <> 'draft'
              where l.id = any (v_lines)) then
    raise exception 'This Commission Release is Approved, so its Commission Adjustments cannot change.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Whether this SOR's line is on a release that is past Draft.
create or replace function public._commission_sor_released(p_opportunity_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.commission_release_lines l
      join public.commission_releases r on r.id = l.release_id and r.status <> 'draft'
     where l.opportunity_id = p_opportunity_id and l.status = 'in_release');
$$;

create or replace function public._commission_release_conditions_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public._commission_sor_released(old.opportunity_id) then
    raise exception 'This SOR is on an Approved Commission Release, so its Release Conditions cannot be undone.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- An Approved release never goes back, and keeps what it covers.
create or replace function public._commission_releases_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status <> 'draft'
     and (new.status = 'draft' or (old.status = 'released' and new.status <> 'released')
          or (new.kind, new.year, new.coverage_start, new.coverage_end)
             is distinct from (old.kind, old.year, old.coverage_start, old.coverage_end)) then
    raise exception 'This Commission Release is Approved, so it cannot change.' using errcode = 'AP409';
  end if;
  return new;
end;
$$;

drop trigger if exists commission_release_lines_locked on public.commission_release_lines;
create trigger commission_release_lines_locked
  before insert or update or delete on public.commission_release_lines
  for each row execute function public._commission_release_lines_locked();
drop trigger if exists commission_release_adjustments_locked on public.commission_release_adjustments;
create trigger commission_release_adjustments_locked
  before insert or update or delete on public.commission_release_adjustments
  for each row execute function public._commission_release_adjustments_locked();
drop trigger if exists commission_release_conditions_locked on public.commission_release_conditions;
create trigger commission_release_conditions_locked
  before update or delete on public.commission_release_conditions
  for each row execute function public._commission_release_conditions_locked();
drop trigger if exists commission_releases_locked on public.commission_releases;
create trigger commission_releases_locked
  before update on public.commission_releases
  for each row execute function public._commission_releases_locked();

-- #1614's hook, after every tick and undo. An undo is refused once the SOR's release is Approved; asked
-- under the releases lock, so one being approved at the same moment is seen.
create or replace function public._commission_release_sync(p_opportunity_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Waits for an unfinished save of the SOR, and makes the next one wait for this tick.
  perform 1 from sales_opportunities where id = p_opportunity_id for share;
  perform public._commission_lock_releases(false);
  if p_reason is not null and public._commission_sor_released(p_opportunity_id) then
    raise exception 'This SOR is on an Approved Commission Release, so its Release Conditions cannot be undone.' using errcode = 'AP409';
  end if;
  perform public._commission_release_place(p_opportunity_id, p_reason, p_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- Line actions: not on an approved line
-- ---------------------------------------------------------------------------
create or replace function public._commission_draft_line(p_line_id uuid, p_actor uuid, p_reason text)
returns public.commission_release_lines
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line commission_release_lines;
begin
  if not public._commission_can_override(p_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can change a release line.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  select * into v_line from commission_release_lines where id = p_line_id;
  if not found then
    raise exception 'That release line was not found.' using errcode = 'P0002';
  end if;
  perform public._commission_lock_sor(v_line.opportunity_id);
  perform public._commission_lock_releases(false);
  select * into v_line from commission_release_lines where id = p_line_id for update;
  if v_line.status <> 'in_release'
     or not exists (select 1 from commission_releases where id = v_line.release_id and status = 'draft') then
    raise exception 'This line is no longer on a Draft. Reload and try again.' using errcode = 'AP409';
  end if;
  if v_line.approved_at is not null then
    raise exception 'This line is approved. Take the approval back first.' using errcode = 'AP409';
  end if;
  return v_line;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
-- What a line shows: the fixed copy once approved, else the live figures. #1617 and #1618 read this.
-- Unmasked, like the figures function.
create or replace function public._commission_release_line_copy(p_line public.commission_release_lines)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(p_line.approved_figures, public._commission_release_line_figures(p_line.id));
$$;

create or replace function public._commission_release_header(p_release public.commission_releases)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_release.id, 'kind', p_release.kind, 'year', p_release.year, 'status', p_release.status,
    'coverageStart', p_release.coverage_start, 'coverageEnd', p_release.coverage_end,
    'createdAt', p_release.created_at,
    'createdBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = p_release.created_by),
    'approvedAt', p_release.approved_at,
    'approvedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = p_release.approved_by),
    'lineCount', c.total, 'approvedCount', c.approved, 'waitingCount', c.total - c.approved)
  from (select count(*) as total, count(l.approved_at) as approved
          from commission_release_lines l
         where l.release_id = p_release.id and l.status = 'in_release') c;
$$;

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
    'lines', v_lines);
end;
$$;

-- The release a line is on: the engine's notices and lists know only the line.
create or replace function public.commission_line_release(p_line_id uuid)
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public._commission_full_view(public.get_employee_id()) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  return (select release_id from commission_release_lines where id = p_line_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Approving the whole release
-- ---------------------------------------------------------------------------
create or replace function public.commission_approve_release(p_release_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_waiting integer;
  v_approved integer;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can approve a Commission Release.' using errcode = '42501';
  end if;
  -- Alone: no line is joining, leaving or being approved while this is decided.
  perform public._commission_lock_releases(true);
  select * into v_release from commission_releases where id = p_release_id for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is already Approved.' using errcode = 'AP409';
  end if;
  select count(*) filter (where approved_at is null), count(approved_at) into v_waiting, v_approved
    from commission_release_lines where release_id = p_release_id and status = 'in_release';
  if v_waiting > 0 then
    raise exception 'Lines still waiting: %. Approve, hold back or mark each one paid outside the app first.', v_waiting
      using errcode = '22023';
  end if;
  if v_approved = 0 then
    raise exception 'There is nothing to release: no line on this release is approved.' using errcode = '22023';
  end if;
  update commission_releases set status = 'approved', approved_by = v_actor, approved_at = now() where id = p_release_id;
  insert into commission_release_events (release_id, action, actor_id) values (p_release_id, 'release_approved', v_actor);
end;
$$;

-- Management Approval shows on the SOR's Release Conditions.
create or replace function public.commission_sor_conditions(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_eligible boolean;
  v_missing text[];
  v_conditions jsonb;
begin
  if not exists (select 1 from employees where id = v_viewer and not coalesce(is_deleted, false))
     or not (public._commission_sees_releases(v_viewer)
             or public._commission_may_tick('project_completion', p_opportunity_id, v_viewer)
             or public.sor_access_level(p_opportunity_id) in ('full', 'participant')) then
    raise exception 'You cannot open this SOR.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  v_eligible := public._commission_sor_eligible(v_sor);
  v_missing := public._commission_sor_missing(v_sor);

  with ticks as (
    select t.*,
           jsonb_build_object('id', b.id, 'name', b.name) as by_json,
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end as undone_by_json
      from commission_release_conditions t
      join employees b on b.id = t.ticked_by
      left join employees u on u.id = t.undone_by
     where t.opportunity_id = p_opportunity_id
    union all
    -- Management Approval is not a tick: it is the approval of the SOR's release line, and its clearings.
    select null, p_opportunity_id, 'management_approval', null, l.approved_by, l.approved_at,
           null, null, null,
           jsonb_build_object('id', b.id, 'name', b.name), null
      from commission_release_lines l
      join employees b on b.id = l.approved_by
     where l.opportunity_id = p_opportunity_id and l.status = 'in_release'
    union all
    select null, v.opportunity_id, 'management_approval', null, b.id, (v.detail->>'approvedAt')::timestamptz,
           v.actor_id, v.created_at, v.reason,
           jsonb_build_object('id', b.id, 'name', b.name),
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end
      from commission_release_events v
      left join employees b on b.id = (v.detail->>'approvedBy')::uuid
      left join employees u on u.id = v.actor_id
     where v.opportunity_id = p_opportunity_id and v.action = 'approval_cleared'
  )
  select jsonb_agg(
           jsonb_build_object(
             'key', c.key,
             'done', t.ticked_at is not null and t.undone_at is null,
             'by', t.by_json,
             'at', t.ticked_at,
             'collectedOn', t.collected_on,
             'canTick', v_eligible and public._commission_may_tick(c.key, p_opportunity_id, v_viewer),
             'history', coalesce(
               (select jsonb_agg(jsonb_build_object(
                         'by', h.by_json, 'at', h.ticked_at, 'collectedOn', h.collected_on,
                         'undoneBy', h.undone_by_json, 'undoneAt', h.undone_at, 'reason', h.undo_reason)
                       order by h.undone_at)
                  from ticks h where h.condition = c.key and h.undone_at is not null),
               '[]'::jsonb))
           order by c.n)
    into v_conditions
    from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance',
                      'management_approval']) with ordinality as c(key, n)
    left join ticks t on t.condition = c.key and t.undone_at is null and t.ticked_at is not null;

  return jsonb_build_object(
    'opportunityId', p_opportunity_id,
    'eligible', v_eligible,
    'ready', v_eligible and cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing),
    'conditions', v_conditions);
end;
$$;

-- ---------------------------------------------------------------------------
-- The shared part functions: their live definitions, plus one TYPE BRANCH: commission_line each.
-- (_approval_step_people needs none: the list is asked by the engine's own list rule.)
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
$function$;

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
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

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
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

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
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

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
    else
      return false;
  end case;
end;
$function$;

CREATE OR REPLACE FUNCTION public._approval_records(p_type text)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
begin
  case p_type
    when 'request_approval' then
      return query select r.id from public.purchase_requests r where r.deleted_at is null and r.approval_state is not null;
    when 'sil_leave' then
      return query select distinct l.leave_group_id from public.sil_leaves l;
    when 'lwop_leave' then
      return query select distinct l.leave_group_id from public.lwop_leaves l;
    when 'offset_leave' then
      return query select distinct l.leave_group_id from public.offset_leaves l;
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return query select r from public._approval_eval_records() r;
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return query select r from public._approval_activity_records() r;
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return query select r from public._approval_task_records() r;
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return query select r from public._approval_group_task_records() r;
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return query select r from public._approval_timeoff_row_records(p_type) r;
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return query select r from public._approval_ipas_records() r;
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return query select r from public._approval_transmittal_records() r;
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return query select r from public._approval_bid_records() r;
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return query select r from public._approval_commission_line_records() r;
    else
      raise exception '_approval_records: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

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
  if p_type = 'ipas_filing' and p_answer = 'returned' then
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
$function$;

CREATE OR REPLACE FUNCTION public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_take_back and approval_take_back_many,
-- which look the caller up once).
declare
  v_actor uuid := p_actor;
  v_type public.approval_types;
  v_a public.approvals;
  v_id uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_step jsonb;
  v_answerer uuid;
begin
  if v_actor is null then
    raise exception 'approval_take_back: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_take_back: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if not v_type.can_change then
    raise exception 'approval_take_back: % answers cannot be taken back', v_type.label using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'approval_take_back: taking back an answer needs a reason' using errcode = '22023';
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

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    perform public._approval_commission_line_lock(p_record);
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_take_back: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;
  select * into v_a from public.approvals where id = v_id for update;
  if v_a.state = 'waiting' and not exists (select 1 from public.approval_answers n where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null) then
    raise exception 'approval_take_back: nothing has been answered' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_take_back: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  select n.answered_by into v_answerer from public.approval_answers n
   where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null
   order by n.answered_at desc, n.id desc limit 1;
  if v_answerer is distinct from v_actor and not exists (select 1 from public._access_held h
                    where h.employee_id = v_actor and h.level = 'full' and h.right_key = 'super_admin')
     -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Undo approval asks only for the list, not "never the submitter".
     and not (v_type.anyone_takes_back and (public._approval_person_on_step(v_step, p_record, v_actor)
                                            or public._approval_ipas_may_answer_no(p_type, v_actor)
                                            -- >>> TYPE BRANCH: transmittal (#1520). Whoever may sign the step may undo it, as the old undo asks.
                                            or public._approval_transmittal_may_undo(p_type, v_step, p_record, v_actor))) then
    raise exception 'approval_take_back: only the person who answered, or a Super Admin, takes an answer back' using errcode = '42501';
  end if;

  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, 'taken_back', v_reason, '{}'::jsonb, v_actor);
  perform set_config('approval.engine', 'off', true);

  update public.approval_answers
     set cleared_at = now(), cleared_by = v_actor, cleared_reason = v_reason
   where approval_id = v_id and step_key = p_step and cleared_at is null;
  update public.approvals
     set state = 'waiting', current_step = (v_step->>'position')::integer, closed_at = null
   where id = v_id;

  return public._approval_read(v_id, v_actor);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Draft lines made before this type ask now
-- ---------------------------------------------------------------------------
select public._approval_ensure('commission_line', r) from public._approval_commission_line_records() r;

-- ---------------------------------------------------------------------------
-- Who may run what
-- ---------------------------------------------------------------------------
revoke all on function public._commission_release_name(public.commission_releases) from public, anon, authenticated;
revoke all on function public._approval_commission_line_lock(uuid) from public, anon, authenticated;
revoke all on function public._approval_commission_line_describe(uuid) from public, anon, authenticated;
revoke all on function public._approval_commission_line_apply(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public._approval_commission_line_card(uuid) from public, anon, authenticated;
revoke all on function public._approval_commission_line_can_read() from public, anon, authenticated;
revoke all on function public._approval_commission_line_person_on_step(uuid) from public, anon, authenticated;
revoke all on function public._approval_commission_line_records() from public, anon, authenticated;
revoke all on function public._commission_release_line_leaving() from public, anon, authenticated;
revoke all on function public._approval_observe_commission_line() from public, anon, authenticated;
revoke all on function public._commission_release_lines_locked() from public, anon, authenticated;
revoke all on function public._commission_release_adjustments_locked() from public, anon, authenticated;
revoke all on function public._commission_sor_released(uuid) from public, anon, authenticated;
revoke all on function public._commission_release_conditions_locked() from public, anon, authenticated;
revoke all on function public._commission_releases_locked() from public, anon, authenticated;
revoke all on function public._commission_release_sync(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._commission_draft_line(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public._commission_release_line_copy(public.commission_release_lines) from public, anon, authenticated;
revoke all on function public._commission_release_header(public.commission_releases) from public, anon, authenticated;
revoke all on function public._approval_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;
revoke all on function public._approval_describe(text, uuid) from public, anon, authenticated;
revoke all on function public._approval_card(text, uuid) from public, anon, authenticated;
revoke all on function public._approval_apply(text, uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public._approval_can_read(text, uuid) from public, anon, authenticated;
revoke all on function public._approval_records(text) from public, anon, authenticated;
revoke all on function public._approval_answer_as(uuid, text, uuid, text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public._approval_take_back_as(uuid, text, uuid, text, text) from public, anon, authenticated;

revoke all on function public.commission_release(uuid) from public, anon;
revoke all on function public.commission_line_release(uuid) from public, anon;
revoke all on function public.commission_approve_release(uuid) from public, anon;
revoke all on function public.commission_sor_conditions(uuid) from public, anon;
grant execute on function public.commission_release(uuid) to authenticated;
grant execute on function public.commission_line_release(uuid) to authenticated;
grant execute on function public.commission_approve_release(uuid) to authenticated;
grant execute on function public.commission_sor_conditions(uuid) to authenticated;
