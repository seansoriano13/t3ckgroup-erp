-- ============================================================================
-- #1512 (spec #1508, ADR 0057): Settings > Approvers.
--   Steps   approval_set_step: a Super Admin turns a step on or off and sets one person or two. Applies to
--           new Approvals only (a waiting Approval carries its own copy of the steps). A locked step refuses
--           every change, and a trigger refuses it for any writer. The last step on cannot be turned off.
--   Blocks  approval_set_blocks: block or warn, only for a type that allows it (blocks_editable).
--   Two     a step that needs two people records each answer; the module is applied, and the next step
--           opens, only on the second different person's yes. Any no or return still closes it at once.
--   Lists   the approver lists stay where they live (ipas_signer_lists, costing_signer_lists), so every rule
--           that reads them keeps working. Changes to the Costing Matrix lists are now logged beside the
--           IPAS ones, in ipas_signer_list_log, so the one screen shows one history.
-- Never raises errcode 40001. SAFE TO RUN more than once.
-- ============================================================================

alter table public.approval_types add column if not exists blocks_editable boolean not null default false;

-- ---------------------------------------------------------------------------
-- Locked steps cannot be turned off, through any door
-- ---------------------------------------------------------------------------
create or replace function public._approval_step_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.locked and (new.enabled is distinct from old.enabled or new.people_needed is distinct from old.people_needed) then
    raise exception 'approval step %: this step is locked and cannot be changed', old.key using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public._approval_step_guard() from public, anon, authenticated;
drop trigger if exists approval_steps_guard on public.approval_steps;
create trigger approval_steps_guard before update on public.approval_steps
  for each row execute function public._approval_step_guard();

-- ---------------------------------------------------------------------------
-- Super Admin setters
-- ---------------------------------------------------------------------------
create or replace function public.approval_set_step(p_type text, p_step text, p_enabled boolean, p_people_needed integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_step public.approval_steps;
begin
  if public.get_employee_id() is null or not coalesce(public.is_super_admin(), false) then
    raise exception 'approval_set_step: only a Super Admin changes the steps' using errcode = '42501';
  end if;
  if p_enabled is null or p_people_needed is null or p_people_needed < 1 or p_people_needed > 2 then
    raise exception 'approval_set_step: a step is on or off, with one person or two' using errcode = '22023';
  end if;
  select * into v_step from public.approval_steps where type_key = p_type and key = p_step for update;
  if v_step.key is null then
    raise exception 'approval_set_step: % has no step %', coalesce(p_type, 'null'), coalesce(p_step, 'null') using errcode = '22023';
  end if;
  if v_step.locked then
    raise exception 'approval_set_step: this step is locked and cannot be changed' using errcode = '42501';
  end if;
  if not p_enabled and not exists (
       select 1 from public.approval_steps s where s.type_key = p_type and s.key <> p_step and s.enabled) then
    raise exception 'approval_set_step: at least one step must stay on' using errcode = '22023';
  end if;
  update public.approval_steps set enabled = p_enabled, people_needed = p_people_needed
   where type_key = p_type and key = p_step;
end;
$$;
revoke all on function public.approval_set_step(text, text, boolean, integer) from public, anon;
grant execute on function public.approval_set_step(text, text, boolean, integer) to authenticated;

create or replace function public.approval_set_blocks(p_type text, p_no_blocks boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type public.approval_types;
begin
  if public.get_employee_id() is null or not coalesce(public.is_super_admin(), false) then
    raise exception 'approval_set_blocks: only a Super Admin changes this' using errcode = '42501';
  end if;
  if p_no_blocks is null then
    raise exception 'approval_set_blocks: block or warn' using errcode = '22023';
  end if;
  select * into v_type from public.approval_types where key = p_type for update;
  if v_type.key is null then
    raise exception 'approval_set_blocks: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if not v_type.blocks_editable then
    raise exception 'approval_set_blocks: % has its own rule for a no', v_type.label using errcode = '42501';
  end if;
  update public.approval_types set no_blocks = p_no_blocks where key = p_type;
end;
$$;
revoke all on function public.approval_set_blocks(text, boolean) from public, anon;
grant execute on function public.approval_set_blocks(text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- One history for every approver list
-- ---------------------------------------------------------------------------
alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_key_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_key_chk check (list_key = any (array[
  's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed',
  'payers', 'request_approvers', 'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
  'final_acquire', 'evaluation', 'markup']));

create or replace function public._costing_signer_list_logged()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.costing_signer_lists := case when tg_op = 'DELETE' then old else new end;
begin
  -- No signed-in employee (the service role, a cascade): nothing to log. A removed employee has no row to point at.
  if v_actor is null or not exists (select 1 from public.employees e where e.id = v_row.employee_id) then
    return null;
  end if;
  insert into public.ipas_signer_list_log (list_key, employee_id, action, actor_id)
  values (v_row.list_key, v_row.employee_id, case when tg_op = 'DELETE' then 'removed' else 'added' end, v_actor);
  return null;
end;
$$;
revoke all on function public._costing_signer_list_logged() from public, anon, authenticated;
drop trigger if exists costing_signer_lists_logged on public.costing_signer_lists;
create trigger costing_signer_lists_logged after insert or delete on public.costing_signer_lists
  for each row execute function public._costing_signer_list_logged();

-- ---------------------------------------------------------------------------
-- A step that needs two people
-- ---------------------------------------------------------------------------
-- Yes answers still standing at the step, by different people.
create or replace function public._approval_step_yeses(p_approval uuid, p_step text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
  select count(distinct n.answered_by)::integer from public.approval_answers n
   where n.approval_id = p_approval and n.step_key = p_step and n.answer = 'approved'
     and n.cleared_at is null and n.answered_by is not null and coalesce(n.detail->>'filled_in', '') <> 'true';
$$;
revoke all on function public._approval_step_yeses(uuid, text) from public, anon, authenticated;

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
    'progress', jsonb_build_object(
      'have', case when a.state = 'waiting' then public._approval_step_yeses(a.id, a.steps -> (a.current_step - 1) ->> 'key') else 0 end,
      'needed', coalesce((a.steps -> (a.current_step - 1) ->> 'people_needed')::integer, 1)),
    'can_answer', (
      select coalesce(public._approval_person_on_step(a.steps -> (a.current_step - 1), a.record_id, p_actor), false)
        and (a.state = 'waiting' or (select t.can_change from public.approval_types t where t.key = a.type_key))
        and not (a.state = 'waiting' and coalesce((a.steps -> (a.current_step - 1) ->> 'people_needed')::integer, 1) > 1
                 and exists (select 1 from public.approval_answers n
                              where n.approval_id = a.id and n.step_key = a.steps -> (a.current_step - 1) ->> 'key'
                                and n.answered_by = p_actor and n.answer = 'approved' and n.cleared_at is null))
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

-- The body of every answer (as #1509, plus the two-person step).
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
  v_needed integer;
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

  v_needed := coalesce((v_step->>'people_needed')::integer, 1);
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

-- What waits for me: not what I already answered at a two-person step.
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
       and not exists (select 1 from public.approval_answers n
                        where n.approval_id = a.id and n.step_key = cs.s->>'key'
                          and n.answered_by = v_actor and n.answer = 'approved' and n.cleared_at is null
                          and coalesce((cs.s->>'people_needed')::integer, 1) > 1)
     order by 11 desc;
end;
$$;
revoke all on function public.approval_waiting_for_me(text) from public, anon;
grant execute on function public.approval_waiting_for_me(text) to authenticated;
