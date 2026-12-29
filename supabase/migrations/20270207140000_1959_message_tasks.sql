-- ==============================================================================
-- 20270207140000_1959_message_tasks.sql
--
-- Make a task from a chat message (spec #1956 / ticket #1959).
--
-- WRITING THE LINK
--   A task or Group Task is saved with `from_chat_kind` and `from_message_id`. A before trigger
--   refuses a message the caller cannot read, and a change to either column later. An after trigger
--   writes the `message_tasks` row and the history line in the same transaction. Nobody else writes
--   the table.
--
-- KINDS
--   TASK, GROUP_TASK, SOR, IPAS, PURCHASE_REQUEST, TRANSMITTAL, TEAM: the chat the message is in.
--
-- WHO SEES WHAT
--   chat_message_chat_id() runs with the caller's own rights, so a message's chat is named only to
--   someone who can read it. "Became a task" rows follow the same rule; a task the reader cannot
--   open comes back with no title (chat_reference_cards).
--
-- HISTORY (ADR 0061)
--   MADE_FROM_MESSAGE on the new task: its activity, and a Group Task's history.
--
-- SAFE TO RUN TWICE.
-- ==============================================================================

alter table public.tasks add column if not exists from_chat_kind text;
alter table public.tasks add column if not exists from_message_id uuid;
alter table public.committee_tasks add column if not exists from_chat_kind text;
alter table public.committee_tasks add column if not exists from_message_id uuid;

alter table public.tasks drop constraint if exists tasks_from_chat_kind_check;
alter table public.tasks add constraint tasks_from_chat_kind_check
  check (from_chat_kind in ('TASK', 'GROUP_TASK', 'SOR', 'IPAS', 'PURCHASE_REQUEST', 'TRANSMITTAL', 'TEAM'));
alter table public.tasks drop constraint if exists tasks_from_message_check;
alter table public.tasks add constraint tasks_from_message_check
  check ((from_chat_kind is null) = (from_message_id is null));
alter table public.committee_tasks drop constraint if exists committee_tasks_from_chat_kind_check;
alter table public.committee_tasks add constraint committee_tasks_from_chat_kind_check
  check (from_chat_kind in ('TASK', 'GROUP_TASK', 'SOR', 'IPAS', 'PURCHASE_REQUEST', 'TRANSMITTAL', 'TEAM'));
alter table public.committee_tasks drop constraint if exists committee_tasks_from_message_check;
alter table public.committee_tasks add constraint committee_tasks_from_message_check
  check ((from_chat_kind is null) = (from_message_id is null));

create table if not exists public.message_tasks (
  id             uuid not null default gen_random_uuid(),
  chat_kind      text not null,
  message_id     uuid not null,
  task_id        uuid,
  group_task_id  uuid,
  made_by        uuid,
  made_at        timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_pkey') then
    alter table public.message_tasks add constraint message_tasks_pkey primary key (id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_task_id_key') then
    alter table public.message_tasks add constraint message_tasks_task_id_key unique (task_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_group_task_id_key') then
    alter table public.message_tasks add constraint message_tasks_group_task_id_key unique (group_task_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_one_task_check') then
    alter table public.message_tasks add constraint message_tasks_one_task_check
      check (num_nonnulls(task_id, group_task_id) = 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_task_id_fkey') then
    alter table public.message_tasks add constraint message_tasks_task_id_fkey
      foreign key (task_id) references public.tasks (id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_group_task_id_fkey') then
    alter table public.message_tasks add constraint message_tasks_group_task_id_fkey
      foreign key (group_task_id) references public.committee_tasks (id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'message_tasks_made_by_fkey') then
    alter table public.message_tasks add constraint message_tasks_made_by_fkey
      foreign key (made_by) references public.employees (id) on delete set null;
  end if;
end $$;

create index if not exists message_tasks_message_idx on public.message_tasks (chat_kind, message_id);

-- The chat a message is in, or null when the caller cannot read the message. Not security definer:
-- each table's own read rule decides.
create or replace function public.chat_message_chat_id(p_chat_kind text, p_message_id uuid)
returns uuid
language sql
stable
set search_path = public
as $function$
  select case p_chat_kind
    when 'TASK' then (select a.task_id from public.task_activity a where a.id = p_message_id)
    when 'GROUP_TASK' then (select a.task_id from public.committee_task_activity a where a.id = p_message_id)
    when 'SOR' then (select l.opportunity_id from public.sales_opportunity_logs l where l.id = p_message_id)
    when 'IPAS' then (select m.ipas_id from public.ipas_messages m where m.id = p_message_id)
    when 'PURCHASE_REQUEST' then (select m.request_id from public.purchase_request_messages m where m.id = p_message_id)
    when 'TRANSMITTAL' then (select m.transmittal_id from public.transmittal_messages m where m.id = p_message_id)
    when 'TEAM' then (select m.group_id from public.team_chat_messages m where m.id = p_message_id)
  end;
$function$;

revoke all on function public.chat_message_chat_id(text, uuid) from public, anon;
grant execute on function public.chat_message_chat_id(text, uuid) to authenticated;

alter table public.message_tasks enable row level security;
revoke all on public.message_tasks from anon, authenticated;
grant select on public.message_tasks to authenticated;

drop policy if exists message_tasks_read on public.message_tasks;
create policy message_tasks_read on public.message_tasks
  for select to authenticated
  using (public.chat_message_chat_id(chat_kind, message_id) is not null);

-- ------------------------------------------------------------------------------
-- Writing
-- ------------------------------------------------------------------------------

-- Not security definer: the message is looked for with the caller's own rights.
create or replace function public._message_task_guard()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  if tg_op = 'UPDATE' then
    if new.from_chat_kind is distinct from old.from_chat_kind or new.from_message_id is distinct from old.from_message_id then
      raise exception 'Where a task came from cannot be changed.' using errcode = '42501';
    end if;
  elsif new.from_chat_kind is not null or new.from_message_id is not null then
    if public.chat_message_chat_id(new.from_chat_kind, new.from_message_id) is null then
      raise exception 'You cannot open that message, so no task can be made from it.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function public._message_task_guard() from public, anon, authenticated;

create or replace function public._message_task_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_details jsonb := jsonb_build_object('event', 'MADE_FROM_MESSAGE', 'chat', new.from_chat_kind);
begin
  if tg_table_name = 'tasks' then
    insert into public.message_tasks (chat_kind, message_id, task_id, made_by)
    values (new.from_chat_kind, new.from_message_id, new.id, v_me);
    insert into public.task_activity (task_id, author_id, type, content, metadata)
    values (new.id, v_me, 'SYSTEM', 'Made from a message in a chat.', v_details);
  else
    insert into public.message_tasks (chat_kind, message_id, group_task_id, made_by)
    values (new.from_chat_kind, new.from_message_id, new.id, v_me);
    insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
    values (new.id, v_me, 'SYSTEM', 'Made from a message in a chat.', v_details);
    insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
    values (new.id, 'MADE_FROM_MESSAGE', jsonb_build_object('chat', new.from_chat_kind), v_me);
  end if;
  return new;
end;
$function$;

revoke all on function public._message_task_record() from public, anon, authenticated;

-- The app deletes a Group Task again when its members could not be saved. These two lines would
-- otherwise stop that delete (their foreign keys do not cascade).
create or replace function public._message_task_unrecord()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  delete from public.committee_task_activity where task_id = old.id and metadata->>'event' = 'MADE_FROM_MESSAGE';
  delete from public.committee_task_logs where committee_task_id = old.id and action = 'MADE_FROM_MESSAGE';
  return old;
end;
$function$;

revoke all on function public._message_task_unrecord() from public, anon, authenticated;

drop trigger if exists message_task_guard on public.tasks;
create trigger message_task_guard before insert or update on public.tasks
  for each row execute function public._message_task_guard();

drop trigger if exists message_task_guard on public.committee_tasks;
create trigger message_task_guard before insert or update on public.committee_tasks
  for each row execute function public._message_task_guard();

drop trigger if exists message_task_record on public.tasks;
create trigger message_task_record after insert on public.tasks
  for each row when (new.from_message_id is not null) execute function public._message_task_record();

drop trigger if exists message_task_record on public.committee_tasks;
create trigger message_task_record after insert on public.committee_tasks
  for each row when (new.from_message_id is not null) execute function public._message_task_record();

drop trigger if exists message_task_unrecord on public.committee_tasks;
create trigger message_task_unrecord before delete on public.committee_tasks
  for each row when (old.from_message_id is not null) execute function public._message_task_unrecord();

-- ------------------------------------------------------------------------------
-- Reading
-- ------------------------------------------------------------------------------

-- "Became a task" for a page of messages, in one call. Messages the caller cannot read give no rows.
create or replace function public.chat_message_tasks(p_chat_kind text, p_message_ids uuid[])
returns table (message_id uuid, kind text, record_id uuid, state text, title text, status text)
language sql
stable
set search_path = public
as $function$
  with links as (
    select m.message_id,
           case when m.task_id is not null then 'TASK' else 'GROUP_TASK' end as kind,
           coalesce(m.task_id, m.group_task_id) as record_id,
           m.made_at
      from public.message_tasks m
     where m.chat_kind = p_chat_kind and m.message_id = any (p_message_ids)
  ),
  cards as (
    select c.kind, c.record_id, c.state, c.title, c.status
      from public.chat_reference_cards(
             (select coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'id', l.record_id)), '[]'::jsonb) from links l)
           ) c
  )
  select l.message_id, l.kind, l.record_id, coalesce(c.state, 'gone'), c.title, c.status
    from links l
    left join cards c on c.kind = l.kind and c.record_id = l.record_id
   order by l.made_at, l.record_id;
$function$;

revoke all on function public.chat_message_tasks(text, uuid[]) from public, anon;
grant execute on function public.chat_message_tasks(text, uuid[]) to authenticated;

-- Where a task the caller can read came from. `chat_id` only for someone who can read the message.
create or replace function public.task_chat_source(p_task_kind text, p_task_id uuid)
returns table (chat_kind text, chat_id uuid)
language sql
stable
set search_path = public
as $function$
  select s.from_chat_kind, public.chat_message_chat_id(s.from_chat_kind, s.from_message_id)
    from (
      select t.from_chat_kind, t.from_message_id from public.tasks t
       where p_task_kind = 'TASK' and t.id = p_task_id
      union all
      select g.from_chat_kind, g.from_message_id from public.committee_tasks g
       where p_task_kind = 'GROUP_TASK' and g.id = p_task_id
    ) s
   where s.from_chat_kind is not null;
$function$;

revoke all on function public.task_chat_source(text, uuid) from public, anon;
grant execute on function public.task_chat_source(text, uuid) to authenticated;
