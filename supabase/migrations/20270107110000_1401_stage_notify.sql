-- #1401 (spec #1399): a Stage lists who gets told when an SOR reaches it. The Date of Award notice (#746, #890) rides on it.
--
-- WHY: the "SOR Awarded" notice was sent by the browser (sorAwardService.notifyPurchasing), only on a path the app
-- happened to take, and only to Purchasing. Now a Sales Flow says, per Stage, who to tell, and the database sends it.
--
-- WHAT THIS ADDS
--   * flow_stages.notify_on_enter: a jsonb array of the same people selectors PeoplePicker makes (employee, group, team,
--     department, role, everyone) plus one new type, {"type":"purchasing"}: "the SOR's Purchasing people", resolved by the
--     body of sor_award_notice_recipients (#890). That body now lives in an internal helper the RPC calls.
--   * sor_stage_notices: one row per SOR and Stage once that Stage has told its list. Each SOR notifies each Stage's list
--     once, ever: a Revert then a second arrival does not repeat it. No client policies: only the functions below write it.
--   * _sor_send_stage_notice: reads the list from the SOR's own Flow Snapshot when that snapshot's Stage carries the key,
--     else from the live Stage (older snapshots lack it). Skips deleted and scratch SORs. Tells live employees a selector
--     covers, never the mover. At the flow's Notice of Award Stage with a Date of Award it writes "SOR Awarded" with the
--     same words the app used; anywhere else "SOR reached <Stage>".
--   * an AFTER INSERT trigger on sor_stage_visits (every arrival) and an AFTER UPDATE OF date_of_award trigger on
--     sales_opportunities (a Date of Award typed ahead). A Date stamped by the move itself reaches both; the notices row
--     makes it exactly one notice whichever fires first. Neither may fail the move or the save: they only warn.
--   * restore_flow_snapshot (copied from 20261224120500) brings notify_on_enter back; a snapshot without the key keeps the
--     live Stage's value.
--   * Data: every flow's Notice of Award Stage gets {"type":"purchasing"}, and SORs that already have a Date of Award are
--     marked as told, so nobody is told twice.
--
-- Idempotent: columns, constraint and rows are added only if missing; functions are replaced.

alter table public.flow_stages add column if not exists notify_on_enter jsonb not null default '[]'::jsonb;

alter table public.flow_stages drop constraint if exists flow_stages_notify_on_enter_array_chk;
alter table public.flow_stages add constraint flow_stages_notify_on_enter_array_chk
  check (jsonb_typeof(notify_on_enter) = 'array');

create table if not exists public.sor_stage_notices (
  opportunity_id uuid not null references public.sales_opportunities(id) on delete cascade,
  flow_stage_id uuid not null references public.flow_stages(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (opportunity_id, flow_stage_id)
);

alter table public.sor_stage_notices enable row level security;
revoke all on table public.sor_stage_notices from anon, authenticated;

-- ---- who "the SOR's Purchasing people" are ----------------------------------------------------------------------
-- The body of sor_award_notice_recipients (20261121170000, #890) without the signed-in check, so a trigger can use it.
create or replace function public._sor_purchasing_notice_recipients(p_opportunity_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_buyers uuid[];
  v_people uuid[];
  v_heads uuid[];
begin
  select coalesce(array_agg(distinct r.buyer_id), '{}'::uuid[])
    into v_buyers
  from public.purchase_requests r
  join public.employees e on e.id = r.buyer_id
  where r.opportunity_id = p_opportunity_id
    and e.is_deleted is not true;

  if cardinality(v_buyers) = 0 then
    select coalesce(array_agg(e.id), '{}'::uuid[])
      into v_heads
    from public.employees e
    where e.is_head
      and e.has_purchasing_flow
      and e.is_deleted is not true;
    return v_heads;
  end if;

  select coalesce(array_agg(distinct p.id), '{}'::uuid[])
    into v_people
  from (
    select unnest(v_buyers) as id
    union
    select m.purchasing_incharge_id
    from public.costing_matrices m
    where m.opportunity_id = p_opportunity_id
      and m.purchasing_incharge_id is not null
    union
    select pm.employee_id
    from public.purchase_request_members pm
    join public.purchase_requests r on r.id = pm.request_id
    where r.opportunity_id = p_opportunity_id
      and pm.side = 'purchasing'
  ) p
  join public.employees e on e.id = p.id
  where e.is_deleted is not true;

  return v_people;
end;
$$;

revoke all on function public._sor_purchasing_notice_recipients(uuid) from public, anon, authenticated;

create or replace function public.sor_award_notice_recipients(p_opportunity_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.get_employee_id() is null then
    raise exception 'sor_award_notice_recipients: not signed in' using errcode = '42501';
  end if;

  return public._sor_purchasing_notice_recipients(p_opportunity_id);
end;
$$;

comment on function public.sor_award_notice_recipients(uuid) is
  '#890: the employee ids the SOR Awarded notice goes to: the SOR''s Purchase Request Buyers, its Purchasing Incharge and its request''s purchasing members; the Purchasing heads when no request has a Buyer yet.';

grant execute on function public.sor_award_notice_recipients(uuid) to authenticated;

-- ---- the flow's Notice of Award Stage, as the SOR sees it ---------------------------------------------------------
-- The SOR's own Flow Snapshot decides when it has the key (the client stamps from it too); an older snapshot without
-- the key, or an SOR with no snapshot, reads the live flow. Null: the flow names no Notice of Award Stage.
create or replace function public._sor_award_stage_id(p_opportunity_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_snapshot_id uuid;
  v_stage_id uuid;
  v_data jsonb;
  v_flow_id uuid;
begin
  select o.flow_snapshot_id, o.flow_stage_id
    into v_snapshot_id, v_stage_id
  from public.sales_opportunities o
  where o.id = p_opportunity_id;

  if v_snapshot_id is not null then
    select fs.snapshot_data, fs.flow_id
      into v_data, v_flow_id
    from public.flow_snapshots fs
    where fs.id = v_snapshot_id;
    if v_data is not null and (v_data -> 'awardStageId') is not null then
      return nullif(v_data ->> 'awardStageId', '')::uuid;
    end if;
  end if;

  if v_flow_id is null and v_stage_id is not null then
    select st.flow_id into v_flow_id from public.flow_stages st where st.id = v_stage_id;
  end if;
  if v_flow_id is null then
    return null;
  end if;

  return (select f.award_stage_id from public.sales_flows f where f.id = v_flow_id);
end;
$$;

revoke all on function public._sor_award_stage_id(uuid) from public, anon, authenticated;

-- ---- a Stage's "tell people" list, as the SOR sees it -------------------------------------------------------------
create or replace function public._sor_stage_notify_list(p_opportunity_id uuid, p_stage_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_data jsonb;
  v_stage jsonb;
  v_list jsonb;
begin
  select fs.snapshot_data
    into v_data
  from public.sales_opportunities o
  join public.flow_snapshots fs on fs.id = o.flow_snapshot_id
  where o.id = p_opportunity_id;

  if v_data is not null and jsonb_typeof(v_data -> 'stages') = 'array' then
    select e
      into v_stage
    from jsonb_array_elements(v_data -> 'stages') as e
    where e ->> 'id' = p_stage_id::text
    limit 1;
    if v_stage is not null and (v_stage -> 'notify_on_enter') is not null then
      v_list := v_stage -> 'notify_on_enter';
      return case when jsonb_typeof(v_list) = 'array' then v_list else '[]'::jsonb end;
    end if;
  end if;

  select st.notify_on_enter into v_list from public.flow_stages st where st.id = p_stage_id;
  v_list := coalesce(v_list, '[]'::jsonb);
  -- An older snapshot may name a Notice of Award Stage the live flow has since moved: it still tells Purchasing.
  if v_list = '[]'::jsonb and p_stage_id = public._sor_award_stage_id(p_opportunity_id) then
    v_list := '[{"type":"purchasing"}]'::jsonb;
  end if;
  return v_list;
end;
$$;

revoke all on function public._sor_stage_notify_list(uuid, uuid) from public, anon, authenticated;

-- ---- send one Stage's notice -------------------------------------------------------------------------------------
-- Tells the people the Stage's list covers, once per SOR and Stage, ever. The row is written only when the list names
-- somebody the SOR can actually reach (an empty list, or a Purchasing list with nobody to tell yet, keeps the notice for
-- later), and only the call that wins the row sends. The mover is never told.
create or replace function public._sor_send_stage_notice(p_opportunity_id uuid, p_stage_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opp public.sales_opportunities;
  v_list jsonb;
  v_purchasing uuid[] := '{}'::uuid[];
  v_recipients uuid[];
  v_won boolean;
  v_stage_name text;
  v_label text;
  v_type text;
  v_title text;
  v_message text;
begin
  select * into v_opp from public.sales_opportunities where id = p_opportunity_id;
  if v_opp.id is null or coalesce(v_opp.is_deleted, false) or coalesce(v_opp.is_scratch, false) then
    return;
  end if;

  v_list := public._sor_stage_notify_list(p_opportunity_id, p_stage_id);
  if jsonb_typeof(v_list) is distinct from 'array' or jsonb_array_length(v_list) = 0 then
    return;
  end if;

  if exists (
    select 1 from jsonb_array_elements(v_list) as s
    where jsonb_typeof(s) = 'object' and s ->> 'type' = 'purchasing'
  ) then
    v_purchasing := public._sor_purchasing_notice_recipients(p_opportunity_id);
  end if;

  select coalesce(array_agg(e.id), '{}'::uuid[])
    into v_recipients
  from public.employees e
  where not coalesce(e.is_deleted, false)
    and e.id is distinct from p_actor
    and (
      e.id = any (v_purchasing)
      or exists (
        select 1 from jsonb_array_elements(v_list) as s
        where jsonb_typeof(s) = 'object'
          and public.sor_selector_covers(s, v_opp, e.id)
      )
    );
  if cardinality(v_recipients) = 0 then
    return;
  end if;

  insert into public.sor_stage_notices (opportunity_id, flow_stage_id)
  values (p_opportunity_id, p_stage_id)
  on conflict (opportunity_id, flow_stage_id) do nothing
  returning true into v_won;
  if not coalesce(v_won, false) then
    return;
  end if;

  select st.name into v_stage_name from public.flow_stages st where st.id = p_stage_id;
  v_label := coalesce(nullif(btrim(v_opp.sales_reference), ''), nullif(btrim(v_opp.project_title), ''), 'An SOR');

  if v_opp.date_of_award is not null
     and p_stage_id is not distinct from public._sor_award_stage_id(p_opportunity_id) then
    v_type := 'SOR_AWARDED';
    v_title := 'SOR Awarded';
    v_message := format('%s is Awarded (Date of Award %s).', v_label, to_char(v_opp.date_of_award, 'Mon FMDD, YYYY'));
  else
    v_type := 'SOR_STAGE_REACHED';
    v_title := 'SOR reached ' || coalesce(v_stage_name, 'a new Stage');
    v_message := format('%s reached %s.', v_label, coalesce(v_stage_name, 'a new Stage'));
  end if;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r.id, p_actor, v_type, left(v_title, 200), left(v_message, 280), p_opportunity_id::text
  from unnest(v_recipients) as r(id)
  where r.id is distinct from p_actor;
end;
$$;

revoke all on function public._sor_send_stage_notice(uuid, uuid, uuid) from public, anon, authenticated;

-- ---- triggers ---------------------------------------------------------------------------------------------------
create or replace function public.sor_notify_on_stage_visit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if NEW.undone_at is null then
    begin
      perform public._sor_send_stage_notice(NEW.opportunity_id, NEW.flow_stage_id, NEW.entered_by);
    exception when others then
      raise warning 'sor_notify_on_stage_visit: %', sqlerrm;
    end;
  end if;
  return NEW;
end;
$$;

drop trigger if exists sor_stage_visits_notify on public.sor_stage_visits;
create trigger sor_stage_visits_notify
  after insert on public.sor_stage_visits
  for each row execute function public.sor_notify_on_stage_visit();

-- A Date of Award that goes from blank to filled tells the flow's Notice of Award Stage's list, whether the move to
-- that Stage stamped it or the Deal Team typed it ahead of time. A flow that names no Notice of Award Stage still tells
-- Purchasing, as before.
create or replace function public.sor_notify_on_date_of_award()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_stage uuid;
  v_label text;
begin
  if OLD.date_of_award is not null or NEW.date_of_award is null then
    return NEW;
  end if;
  if coalesce(NEW.is_deleted, false) or coalesce(NEW.is_scratch, false) then
    return NEW;
  end if;

  begin
    v_stage := public._sor_award_stage_id(NEW.id);
    if v_stage is not null then
      perform public._sor_send_stage_notice(NEW.id, v_stage, v_actor);
    else
      v_label := coalesce(nullif(btrim(NEW.sales_reference), ''), nullif(btrim(NEW.project_title), ''), 'An SOR');
      insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
      select r.id, v_actor, 'SOR_AWARDED', 'SOR Awarded',
             left(format('%s is Awarded (Date of Award %s).', v_label, to_char(NEW.date_of_award, 'Mon FMDD, YYYY')), 280),
             NEW.id::text
      from unnest(public._sor_purchasing_notice_recipients(NEW.id)) as r(id)
      where r.id is distinct from v_actor;
    end if;
  exception when others then
    raise warning 'sor_notify_on_date_of_award: %', sqlerrm;
  end;
  return NEW;
end;
$$;

drop trigger if exists sor_award_notify on public.sales_opportunities;
create trigger sor_award_notify
  after update of date_of_award on public.sales_opportunities
  for each row execute function public.sor_notify_on_date_of_award();

-- ---- restore_flow_snapshot (copied from 20261224120500) now carries notify_on_enter ------------------------------
-- A snapshot taken before this column existed has no key, and keeps the live Stage's list.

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
      id, stage_id, label, help, source, sor_field, field_type, options, is_required, sort_order, archived_at, created_at, updated_at, show_when, show_on_calendar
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
      coalesce((v_elem->>'show_on_calendar')::boolean, false)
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

-- ---- data: the #746 notice, now a Stage setting ---------------------------------------------------------------------
-- Every flow's Notice of Award Stage tells the SOR's Purchasing people, as the app did. Skipped where it already does.
update public.flow_stages st
   set notify_on_enter = st.notify_on_enter || '[{"type":"purchasing"}]'::jsonb,
       updated_at = now()
  from public.sales_flows f
 where f.award_stage_id = st.id
   and not exists (
     select 1 from jsonb_array_elements(st.notify_on_enter) as s
     where jsonb_typeof(s) = 'object' and s ->> 'type' = 'purchasing'
   );

-- An SOR that already has a Date of Award was told about it by the app. Mark its Notice of Award Stage as told, so
-- reaching or revisiting that Stage never tells anyone again.
insert into public.sor_stage_notices (opportunity_id, flow_stage_id)
select o.id, a.stage_id
  from public.sales_opportunities o
 cross join lateral (select public._sor_award_stage_id(o.id) as stage_id) a
 where o.date_of_award is not null
   and a.stage_id is not null
   and exists (select 1 from public.flow_stages st where st.id = a.stage_id)
on conflict (opportunity_id, flow_stage_id) do nothing;
