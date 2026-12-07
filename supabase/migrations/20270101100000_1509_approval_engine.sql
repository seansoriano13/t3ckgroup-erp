-- ============================================================================
-- #1509 (spec #1508, ADR 0057): the approval engine, proven on Request approval.
--   Tables  approval_types, approval_steps, approvals, approval_answers.
--   Core    approval_answer (the one function that takes every answer), approval_take_back,
--           approval_waiting_for_me, approval_waiting_count, approval_for_record.
--   Parts   the four an Approval type supplies, here for Request approval, picked by a fixed
--           list in code (never a name stored in a table):
--             _approval_describe  _approval_apply  _approval_card  _approval_observe_request
--           (plus _approval_can_read, the read check approval_for_record needs).
--   Mode    approval_types.mode: off | silent | live. Set only by the operator command
--           approval_set_mode (service role), never by a migration. This ticket builds Off and Live;
--           Silent comes next. Off: the engine does nothing and every old path runs as before.
--   Live    Request approval answers go through the engine. The old answer function and the queue
--           route into it, so an old copy of the app and the Approval Center page both reach it.
--           The module's own fields (approval_state/by/at/reason) are filled by Apply in the same
--           transaction. The "needs your approval" notice is sent once, by the engine.
-- Approver lists stay where they live today (ipas_signer_lists). Never raises errcode 40001.
-- SAFE TO RUN more than once.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.approval_types (
  key text primary key,
  module text not null,
  label text not null,
  mode text not null default 'off' check (mode in ('off', 'silent', 'live')),
  no_blocks boolean not null default false,   -- true: a no blocks the module; false: it only warns
  can_change boolean not null default false,  -- an answer can change, or be taken back, later
  notify_base text not null,                  -- notification types: <base>_NEEDED and <base>_ANSWERED
  created_at timestamptz not null default now()
);

create table if not exists public.approval_steps (
  type_key text not null references public.approval_types (key),
  key text not null,
  position integer not null,
  word text not null,
  who_kind text not null check (who_kind in ('list', 'head', 'hr', 'record_person', 'access')),
  who_ref text,
  answers text[] not null,
  people_needed integer not null default 1 check (people_needed >= 1),
  enabled boolean not null default true,
  locked boolean not null default false,
  primary key (type_key, key),
  unique (type_key, position)
);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  type_key text not null references public.approval_types (key),
  record_id uuid not null,
  round integer not null default 1,
  state text not null check (state in ('waiting', 'approved', 'declined', 'returned', 'cancelled')),
  steps jsonb not null,              -- the steps, copied when the Approval opens
  current_step integer not null default 1,
  opened_by uuid references public.employees (id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (type_key, record_id, round)
);
-- At most one open Approval per type and record.
create unique index if not exists approvals_one_open on public.approvals (type_key, record_id) where state = 'waiting';
create index if not exists approvals_waiting on public.approvals (type_key, opened_at) where state = 'waiting';

create table if not exists public.approval_answers (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.approvals (id),
  step_key text not null,
  answered_by uuid references public.employees (id),
  answer text not null check (answer in ('approved', 'declined', 'returned')),
  reason text,
  detail jsonb not null default '{}'::jsonb,   -- the module's extra detail (a grade, approved hours)
  answered_at timestamptz not null default now(),
  cleared_at timestamptz,                      -- never deleted: one taken back is marked cleared
  cleared_by uuid references public.employees (id),
  cleared_reason text
);
create index if not exists approval_answers_by_approval on public.approval_answers (approval_id);

alter table public.approval_types enable row level security;
alter table public.approval_steps enable row level security;
alter table public.approvals enable row level security;
alter table public.approval_answers enable row level security;

revoke all on public.approval_types, public.approval_steps, public.approvals, public.approval_answers from public, anon, authenticated;
grant select on public.approval_types, public.approval_steps to authenticated;

drop policy if exists approval_types_read on public.approval_types;
create policy approval_types_read on public.approval_types for select to authenticated using (true);
drop policy if exists approval_steps_read on public.approval_steps;
create policy approval_steps_read on public.approval_steps for select to authenticated using (true);
-- approvals and approval_answers: no policy, so no direct access; the functions below read them.

-- Seed: Request approval. Never touches a mode already set.
insert into public.approval_types (key, module, label, mode, no_blocks, can_change, notify_base)
values ('request_approval', 'purchasing', 'Request approval', 'off', false, true, 'PURCHASE_REQUEST_APPROVAL')
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('request_approval', 'approve', 1, 'Approve', 'list', 'request_approvers', array['approved', 'declined'], 1, true, true)
on conflict (type_key, key) do nothing;

-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create or replace function public._approval_mode(p_type text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((select t.mode from public.approval_types t where t.key = p_type), 'off');
$$;
revoke all on function public._approval_mode(text) from public, anon, authenticated;

-- The mode, for the app. Not a secret.
create or replace function public.approval_mode(p_type text)
returns text
language sql
stable
set search_path = public
as $$
  select coalesce((select t.mode from public.approval_types t where t.key = p_type), 'off');
$$;
revoke all on function public.approval_mode(text) from public, anon;
grant execute on function public.approval_mode(text) to authenticated;

-- Is this person asked at this step? The caller's id is passed in, never looked up per row.
create or replace function public._approval_person_on_step(p_step jsonb, p_record uuid, p_actor uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_actor is null then
    return false;
  end if;
  if p_step->>'who_kind' = 'list' then
    return exists (
      select 1 from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref'
        and l.employee_id = p_actor
        and not coalesce(e.is_deleted, false)
    );
  end if;
  raise exception '_approval_person_on_step: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;
revoke all on function public._approval_person_on_step(jsonb, uuid, uuid) from public, anon, authenticated;

create or replace function public._approval_step_people(p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  if p_step->>'who_kind' = 'list' then
    return query
      select l.employee_id from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
      where l.list_key = p_step->>'who_ref' and not coalesce(e.is_deleted, false);
    return;
  end if;
  raise exception '_approval_step_people: who kind % is not built yet', p_step->>'who_kind' using errcode = '0A000';
end;
$$;
revoke all on function public._approval_step_people(jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The four parts, for Request approval (picked by a fixed list in code)
-- ---------------------------------------------------------------------------
-- 1. Describe: what the module's own fields say the Approval looks like. Null: the record does not
--    exist, is deleted, or was opened before approval existed (it never waits).
create or replace function public._approval_describe(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_req public.purchase_requests;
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
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_describe(text, uuid) from public, anon, authenticated;

-- 2. Apply: the module's work for an answer, writing the module's existing fields. May refuse.
--    p_answer is approved | declined | returned, or taken_back (back to waiting).
create or replace function public._approval_apply(
  p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_req public.purchase_requests;
  v_name text;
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
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_apply(text, uuid, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- 3. Card: what the list shows for a record. 'listable' false keeps it out of "waiting for me".
create or replace function public._approval_card(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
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
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_card(text, uuid) from public, anon, authenticated;

-- Who may read the record's Approval (approval_for_record). Uses the caller's own access.
create or replace function public._approval_can_read(p_type text, p_record uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  case p_type
    when 'request_approval' then
      return public.can_read_purchase_request(p_record);
    else
      return false;
  end case;
end;
$$;
revoke all on function public._approval_can_read(text, uuid) from public, anon, authenticated;

-- The records of a type that have an Approval to fill in (Describe is not null).
create or replace function public._approval_records(p_type text)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_backfill).
begin
  case p_type
    when 'request_approval' then
      return query select r.id from public.purchase_requests r where r.deleted_at is null and r.approval_state is not null;
    else
      raise exception '_approval_records: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$$;
revoke all on function public._approval_records(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Opening, notifying
-- ---------------------------------------------------------------------------
-- Open (or find) the record's Approval from what Describe says. Returns its id; null when the
-- record never waits. The latest round is reused; a new round is not opened here.
create or replace function public._approval_ensure(p_type text, p_record uuid, p_notify boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_id uuid;
  v_desc jsonb;
  v_steps jsonb;
  v_state text;
begin
  select a.id into v_id from public.approvals a
   where a.type_key = p_type and a.record_id = p_record
   order by a.round desc limit 1;
  if v_id is not null then
    return v_id;
  end if;

  v_desc := public._approval_describe(p_type, p_record);
  if v_desc is null then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'key', s.key, 'position', s.position, 'word', s.word, 'who_kind', s.who_kind, 'who_ref', s.who_ref,
           'answers', to_jsonb(s.answers), 'people_needed', s.people_needed) order by s.position), '[]'::jsonb)
    into v_steps
    from public.approval_steps s
   where s.type_key = p_type and s.enabled;

  v_state := v_desc->>'state';
  insert into public.approvals (type_key, record_id, state, steps, opened_by, opened_at, closed_at)
  values (p_type, p_record, v_state, v_steps, nullif(v_desc->>'opener', '')::uuid, now(),
          case when v_state = 'waiting' then null else coalesce(nullif(v_desc->>'at', '')::timestamptz, now()) end)
  returning id into v_id;

  if v_state <> 'waiting' then
    -- Already answered through the module's fields: keep that as the answer.
    insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
    values (v_id, v_steps->0->>'key', nullif(v_desc->>'by', '')::uuid, v_state, nullif(v_desc->>'reason', ''),
            jsonb_build_object('filled_in', true), coalesce(nullif(v_desc->>'at', '')::timestamptz, now()));
  elsif p_notify then
    perform public._approval_notify_needed(v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public._approval_ensure(text, uuid, boolean) from public, anon, authenticated;

-- "Needs your approval": the people asked at the current step, never the person who opened it.
create or replace function public._approval_notify_needed(p_approval uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_a public.approvals;
  v_t public.approval_types;
  v_card jsonb;
begin
  select * into v_a from public.approvals where id = p_approval;
  select * into v_t from public.approval_types where key = v_a.type_key;
  v_card := public._approval_card(v_a.type_key, v_a.record_id);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select p.id, v_a.opened_by, v_t.notify_base || '_NEEDED',
         'A ' || coalesce(v_card->>'noun', v_t.label) || ' needs your approval',
         left(coalesce(v_card->>'summary', v_t.label), 280),
         v_a.record_id::text
    from (select distinct x as id from public._approval_step_people(v_a.steps -> (v_a.current_step - 1), v_a.record_id) x) p
   where p.id is distinct from v_a.opened_by;
end;
$$;
revoke all on function public._approval_notify_needed(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Answering
-- ---------------------------------------------------------------------------
create or replace function public._approval_read(p_approval uuid, p_actor uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
  select jsonb_build_object(
    'approval_id', a.id,
    'type', a.type_key,
    'mode', public._approval_mode(a.type_key),
    'round', a.round,
    'state', a.state,
    'current_step', a.current_step,
    'steps', a.steps,
    'opened_at', a.opened_at,
    'closed_at', a.closed_at,
    'can_answer', (
      select coalesce(public._approval_person_on_step(a.steps -> (a.current_step - 1), a.record_id, p_actor), false)
        and (a.state = 'waiting' or (select t.can_change from public.approval_types t where t.key = a.type_key))
    ),
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'step', n.step_key, 'answer', n.answer, 'reason', n.reason, 'detail', n.detail,
               'by_id', n.answered_by, 'by_name', e.name, 'at', n.answered_at,
               'cleared_at', n.cleared_at, 'cleared_by', n.cleared_by, 'cleared_reason', n.cleared_reason)
             order by n.answered_at, n.id)
        from public.approval_answers n
        left join public.employees e on e.id = n.answered_by
       where n.approval_id = a.id
    ), '[]'::jsonb)
  )
  from public.approvals a
  where a.id = p_approval;
$$;
revoke all on function public._approval_read(uuid, uuid) from public, anon, authenticated;

-- The body of every answer. Takes the caller's id so a caller that already looked it up does not repeat it.
create or replace function public._approval_answer_as(
  p_actor uuid, p_type text, p_record uuid, p_step text, p_answer text,
  p_reason text default null, p_detail jsonb default '{}'::jsonb, p_seen_state text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
begin
  if p_actor is null then
    raise exception 'approval_answer: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_answer: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if v_type.mode <> 'live' then
    raise exception 'approval_answer: % is not live', v_type.label using errcode = '55000';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined', 'returned') then
    raise exception 'approval_answer: answer must be approved, declined or returned' using errcode = '22023';
  end if;
  if p_answer in ('declined', 'returned') and v_reason is null then
    raise exception 'approval_answer: a % needs a reason', case when p_answer = 'declined' then 'decline' else 'return' end using errcode = '22023';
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
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  if not public._approval_person_on_step(v_step, p_record, p_actor) then
    raise exception 'approval_answer: you are not asked to answer this' using errcode = '42501';
  end if;

  -- The module's work. It may refuse; then nothing below is saved.
  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb), p_actor);
  perform set_config('approval.engine', 'off', true);

  update public.approval_answers
     set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'changed'
   where approval_id = v_id and step_key = p_step and cleared_at is null;
  insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
  values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));

  if p_answer = 'approved' then
    select min((s->>'position')::integer) into v_next
      from jsonb_array_elements(v_a.steps) s
     where (s->>'position')::integer > (v_step->>'position')::integer;
    if v_next is null then
      v_new_state := 'approved';
    else
      v_new_state := 'waiting';
    end if;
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
    perform public._approval_notify_needed(v_id);
  else
    v_desc := public._approval_describe(p_type, p_record);
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, p_actor, v_type.notify_base || '_ANSWERED',
           coalesce(v_card->>'noun', v_type.label) || ' ' || p_answer,
           left(coalesce(v_card->>'summary', v_type.label) || case when v_reason is not null then ': ' || v_reason else '' end, 280),
           p_record::text
      from (select distinct (x #>> '{}')::uuid as id from jsonb_array_elements(coalesce(v_desc->'notify', '[]'::jsonb)) x) r
      join public.employees e on e.id = r.id
     where not coalesce(e.is_deleted, false) and e.id <> p_actor;
  end if;

  return public._approval_read(v_id, p_actor);
end;
$$;
revoke all on function public._approval_answer_as(uuid, text, uuid, text, text, text, jsonb, text) from public, anon, authenticated;

-- The one function that takes every answer.
create or replace function public.approval_answer(
  p_type text, p_record uuid, p_step text, p_answer text,
  p_reason text default null, p_detail jsonb default '{}'::jsonb, p_seen_state text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._approval_answer_as(public.get_employee_id(), p_type, p_record, p_step, p_answer, p_reason, p_detail, p_seen_state);
end;
$$;
revoke all on function public.approval_answer(text, uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.approval_answer(text, uuid, text, text, text, jsonb, text) to authenticated;

-- Take an answer back (with a reason): the answer is marked cleared, the module's fields go back to waiting.
create or replace function public.approval_take_back(p_type text, p_record uuid, p_step text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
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
  if v_type.mode <> 'live' then
    raise exception 'approval_take_back: % is not live', v_type.label using errcode = '55000';
  end if;
  if not v_type.can_change then
    raise exception 'approval_take_back: % answers cannot be taken back', v_type.label using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'approval_take_back: taking back an answer needs a reason' using errcode = '22023';
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_take_back: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;
  select * into v_a from public.approvals where id = v_id for update;
  if v_a.state = 'waiting' then
    raise exception 'approval_take_back: nothing has been answered' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_take_back: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  select n.answered_by into v_answerer from public.approval_answers n
   where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null
   order by n.answered_at desc, n.id desc limit 1;
  if v_answerer is distinct from v_actor and not coalesce(public.is_super_admin(), false) then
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
$$;
revoke all on function public.approval_take_back(text, uuid, text, text) from public, anon;
grant execute on function public.approval_take_back(text, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Reading: what waits for me, the count, one record's Approval
-- ---------------------------------------------------------------------------
create or replace function public.approval_waiting_for_me(p_type text default null)
returns table (
  approval_id uuid,
  type_key text,
  type_label text,
  record_id uuid,
  step_key text,
  step_word text,
  ref text,
  title text,
  person_id uuid,
  person_name text,
  opened_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null then
    return;
  end if;
  return query
    select a.id, a.type_key, t.label, a.record_id,
           cs.s->>'key', cs.s->>'word',
           c.card->>'ref', c.card->>'title',
           nullif(c.card->>'person_id', '')::uuid, c.card->>'person_name',
           coalesce(nullif(c.card->>'opened_at', '')::timestamptz, a.opened_at)
      from public.approvals a
      join public.approval_types t on t.key = a.type_key and t.mode = 'live'
      cross join lateral (select a.steps -> (a.current_step - 1) as s) cs
      cross join lateral (select public._approval_card(a.type_key, a.record_id) as card) c
     where a.state = 'waiting'
       and (p_type is null or a.type_key = p_type)
       and coalesce((c.card->>'listable')::boolean, false)
       and public._approval_person_on_step(cs.s, a.record_id, v_actor)
     order by 11 desc;
end;
$$;
revoke all on function public.approval_waiting_for_me(text) from public, anon;
grant execute on function public.approval_waiting_for_me(text) to authenticated;

create or replace function public.approval_waiting_count(p_type text default null)
returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer from public.approval_waiting_for_me(p_type);
$$;
revoke all on function public.approval_waiting_count(text) from public, anon;
grant execute on function public.approval_waiting_count(text) to authenticated;

-- One record's Approval, for the caller. Null when they cannot read the record or it never waits.
create or replace function public.approval_for_record(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_id uuid;
begin
  if v_actor is null or not public._approval_can_read(p_type, p_record) then
    return null;
  end if;
  select a.id into v_id from public.approvals a
   where a.type_key = p_type and a.record_id = p_record
   order by a.round desc limit 1;
  if v_id is null then
    return null;
  end if;
  return public._approval_read(v_id, v_actor);
end;
$$;
revoke all on function public.approval_for_record(text, uuid) from public, anon;
grant execute on function public.approval_for_record(text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The mode: the operator's command
-- ---------------------------------------------------------------------------
-- Fills in the engine from Describe for every record that has an Approval to fill in. Safe to run twice.
create or replace function public.approval_backfill(p_type text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_made integer := 0;
  v_record uuid;
begin
  for v_record in select r from public._approval_records(p_type) r
                   where not exists (select 1 from public.approvals a where a.type_key = p_type and a.record_id = r)
  loop
    if public._approval_ensure(p_type, v_record) is not null then
      v_made := v_made + 1;
    end if;
  end loop;
  return v_made;
end;
$$;
revoke all on function public.approval_backfill(text) from public, anon, authenticated;
grant execute on function public.approval_backfill(text) to service_role;

-- select public.approval_set_mode('request_approval', 'live');   -- run by hand, never in a migration
create or replace function public.approval_set_mode(p_type text, p_mode text)
returns text
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (operator = service role).
declare
  v_old text;
begin
  if p_mode is null or p_mode not in ('off', 'live') then
    raise exception 'approval_set_mode: mode must be off or live (silent comes with a later ticket)' using errcode = '22023';
  end if;
  select mode into v_old from public.approval_types where key = p_type for update;
  if not found then
    raise exception 'approval_set_mode: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if p_mode = 'live' and v_old = 'off' then
    perform public.approval_backfill(p_type);
  end if;
  update public.approval_types set mode = p_mode where key = p_type;
  return v_old || ' -> ' || p_mode;
end;
$$;
revoke all on function public.approval_set_mode(text, text) from public, anon, authenticated;
grant execute on function public.approval_set_mode(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Observe (Request approval): an answer made through the old path is reported to the engine.
-- Never stops the real answer: an error here is a warning. The engine's own writes are skipped.
-- ---------------------------------------------------------------------------
create or replace function public._approval_observe_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_answer text;
  v_had boolean;
begin
  if new.approval_state is null
     or public._approval_mode('request_approval') = 'off'
     or coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  begin
    v_had := exists (select 1 from public.approvals a where a.type_key = 'request_approval' and a.record_id = new.id);
    v_id := public._approval_ensure('request_approval', new.id);
    if v_id is null or not v_had then
      -- Not an Approval yet: filling it in from Describe already holds this answer.
      return null;
    end if;
    v_answer := new.approval_state;
    update public.approval_answers
       set cleared_at = now(), cleared_by = new.approval_by, cleared_reason = 'changed'
     where approval_id = v_id and step_key = 'approve' and cleared_at is null;
    if v_answer in ('approved', 'declined') then
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail, answered_at)
      values (v_id, 'approve', new.approval_by, v_answer, new.approval_reason, jsonb_build_object('via', 'old path'), coalesce(new.approval_at, now()));
    end if;
    update public.approvals
       set state = v_answer, closed_at = case when v_answer = 'waiting' then null else now() end
     where id = v_id;
  exception when others then
    raise warning '_approval_observe_request: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function public._approval_observe_request() from public, anon, authenticated;

drop trigger if exists purchase_requests_approval_observe on public.purchase_requests;
create trigger purchase_requests_approval_observe
  after update of approval_state on public.purchase_requests
  for each row
  when (old.approval_state is distinct from new.approval_state)
  execute function public._approval_observe_request();

-- ---------------------------------------------------------------------------
-- Request approval, wired in
-- ---------------------------------------------------------------------------
-- "Needs your approval" is sent once: by the engine when the type is Live, by this trigger otherwise.
create or replace function public._purchase_request_approval_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public._approval_mode('request_approval') = 'live' then
    begin
      perform public._approval_ensure('request_approval', new.id, true);
    exception when others then
      raise warning '_purchase_request_approval_ask: % (%)', sqlerrm, sqlstate;
    end;
    return null;
  end if;
  if new.approval_state = 'waiting' then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select l.employee_id, new.created_by, 'PURCHASE_REQUEST_APPROVAL_NEEDED',
           'A Purchase Request needs your approval',
           left(public._purchase_request_label(new.id), 280),
           new.id::text
      from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = 'request_approvers'
       and not coalesce(e.is_deleted, false)
       and l.employee_id is distinct from new.created_by;
  end if;
  return null;
end;
$$;
revoke all on function public._purchase_request_approval_ask() from public, anon, authenticated;

-- The old answer function: unchanged while Off; Live, it hands the answer to the engine (an old copy of
-- the app, or the Approval Center, reaches the engine the same way).
create or replace function public.purchase_request_answer_approval(
  p_request_id uuid,
  p_answer text,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
  v_name text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_recipients uuid[];
begin
  if v_actor is null or not public._is_request_approver(v_actor) then
    raise exception 'purchase_request_answer_approval: only a Request approver may answer' using errcode = '42501';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined') then
    raise exception 'purchase_request_answer_approval: answer must be approved or declined' using errcode = '22023';
  end if;
  if p_answer = 'declined' and v_reason is null then
    raise exception 'purchase_request_answer_approval: a decline needs a reason' using errcode = '22023';
  end if;

  if public._approval_mode('request_approval') = 'live' then
    perform public._approval_answer_as(v_actor, 'request_approval', p_request_id, 'approve', p_answer, v_reason);
    return;
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if v_req.id is null or v_req.deleted_at is not null then
    raise exception 'purchase_request_answer_approval: request not found' using errcode = 'P0002';
  end if;
  if v_req.approval_state is null then
    raise exception 'purchase_request_answer_approval: this request was opened before approval and never waits' using errcode = '22023';
  end if;

  select name into v_name from public.employees where id = v_actor;

  update public.purchase_requests
     set approval_state = p_answer,
         approval_by = v_actor,
         approval_at = now(),
         approval_reason = case when p_answer = 'declined' then v_reason else null end
   where id = p_request_id;

  insert into public.purchase_request_messages (request_id, author_id, content, metadata)
  values (
    p_request_id, v_actor,
    case when p_answer = 'approved' then 'Approved by ' || coalesce(v_name, 'an approver')
         else 'Declined by ' || coalesce(v_name, 'an approver') || ': ' || v_reason end,
    jsonb_build_object('event', 'approval_answered', 'answer', p_answer, 'reason', case when p_answer = 'declined' then v_reason end)
  );

  select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_recipients
    from (
      select v_req.created_by as x
      union all select v_req.buyer_id
      union all select i.requested_by from public.purchase_request_items i where i.request_id = p_request_id
    ) s
   where x is not null;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, v_actor, 'PURCHASE_REQUEST_APPROVAL_ANSWERED',
         case when p_answer = 'approved' then 'Purchase Request approved' else 'Purchase Request declined' end,
         left(public._purchase_request_label(p_request_id)
              || case when p_answer = 'declined' then ': ' || v_reason else '' end, 280),
         p_request_id::text
    from unnest(v_recipients) r(id)
    join public.employees e on e.id = r.id
   where not coalesce(e.is_deleted, false) and e.id <> v_actor;
end;
$$;
revoke all on function public.purchase_request_answer_approval(uuid, text, text) from public, anon;
grant execute on function public.purchase_request_answer_approval(uuid, text, text) to authenticated;

-- The Approval Center list: from the engine when Live, otherwise as before.
create or replace function public.purchase_request_approval_queue()
returns table (
  id uuid,
  opportunity_id uuid,
  sales_reference text,
  project_title text,
  title text,
  pr_number text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public._approval_mode('request_approval') = 'live' then
    return query
      select r.id, r.opportunity_id,
             coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no),
             o.project_title, r.title, r.pr_number, r.created_by, e.name, r.created_at
        from public.approval_waiting_for_me('request_approval') w
        join public.purchase_requests r on r.id = w.record_id
        left join public.sales_opportunities o on o.id = r.opportunity_id
        left join public.employees e on e.id = r.created_by
       order by r.created_at desc;
    return;
  end if;
  return query
    select
      r.id,
      r.opportunity_id,
      coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no),
      o.project_title,
      r.title,
      r.pr_number,
      r.created_by,
      e.name,
      r.created_at
    from public.purchase_requests r
    left join public.sales_opportunities o on o.id = r.opportunity_id
    left join public.employees e on e.id = r.created_by
    where public._is_request_approver(public.get_employee_id())
      and r.approval_state = 'waiting'
      and r.deleted_at is null
      and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost')
    order by r.created_at desc;
end;
$$;
revoke all on function public.purchase_request_approval_queue() from public, anon;
grant execute on function public.purchase_request_approval_queue() to authenticated;
