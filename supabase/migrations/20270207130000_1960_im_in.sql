-- ==============================================================================
-- 20270207130000_1960_im_in.sql
--
-- "I'm in": a team moves into its new chat together (spec #1956 / ticket #1960).
--
-- STATE
--   `team_chats.state` gains 'asking'. A Super Admin asks with a number that must
--   agree and a deadline; the chat opens, under the chat row's lock, on the tap
--   that reaches the number. A Super Admin can still turn it on directly.
--
-- DEADLINE
--   Worked out when reading and writing: a lapsed ask already reads as off. The
--   daily job only writes it down (and its history line) when nobody else has.
--
-- NOBODY SEES WHO ANSWERED
--   `team_chat_answers` has no grant and no policy for any API role, the service
--   role included. Functions give out the total and the caller's own answer.
--   No history line, notice or live nudge is made from one person's answer in a
--   way that names them, and the opening is signed by nobody. Answers are deleted
--   when the ask ends. Nothing shown may depend on whether someone who left the
--   group had answered, beyond the total itself.
--
--   What a total cannot hide: in a group of one, or when a member is taken out
--   while it is being asked and the total drops, the total itself tells.
--
-- SAFE TO RUN TWICE.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- Tables
-- ------------------------------------------------------------------------------

alter table public.team_chats add column if not exists ask_needed integer;
alter table public.team_chats add column if not exists ask_deadline timestamptz;

alter table public.team_chats drop constraint if exists team_chats_state_check;
alter table public.team_chats add constraint team_chats_state_check check (state in ('off', 'on', 'asking'));
alter table public.team_chats drop constraint if exists team_chats_ask_check;
alter table public.team_chats add constraint team_chats_ask_check
  check (state <> 'asking' or (ask_needed is not null and ask_deadline is not null));

-- No time of answering: it could be matched to who was at their desk.
create table if not exists public.team_chat_answers (
  group_id     uuid not null references public.team_chats (group_id) on delete cascade,
  employee_id  uuid not null references public.employees (id) on delete cascade,
  primary key (group_id, employee_id)
);

alter table public.team_chat_answers enable row level security;
revoke all on public.team_chat_answers from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------------------------

-- Answers of people who are in the group now.
create or replace function public._team_chat_answer_count(p_group_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers, which check).
  select count(*)::integer
    from public.team_chat_answers a
   where a.group_id = p_group_id
     and a.employee_id in (select public.employee_group_member_ids(p_group_id));
$$;

revoke all on function public._team_chat_answer_count(uuid) from public, anon, authenticated;

-- The same notice to everyone in the group, except `p_except`.
create or replace function public._team_chat_tell_group(
  p_group_id uuid, p_type text, p_title text, p_message text, p_sender_id uuid default null, p_except uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers, which check).
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select m.id, p_sender_id, p_type, p_title, p_message, p_group_id::text
    from public.employee_group_member_ids(p_group_id) as m(id)
   where m.id is distinct from p_except;
end;
$$;

revoke all on function public._team_chat_tell_group(uuid, text, text, text, uuid, uuid) from public, anon, authenticated;

-- Ends an ask whose deadline has passed: off, answers gone, one history line.
create or replace function public._team_chat_lapse(p_group_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers and the daily job).
  perform 1 from public.team_chats
    where group_id = p_group_id and state = 'asking' and ask_deadline <= now()
    for update;
  if not found then
    return false;
  end if;

  update public.team_chats
     set state = 'off', ask_needed = null, ask_deadline = null, changed_by = null, changed_at = now()
   where group_id = p_group_id;
  delete from public.team_chat_answers where group_id = p_group_id;

  select name into v_name from public.employee_groups where id = p_group_id;
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (
    null, 'SYSTEM', 'EMPLOYEE_GROUP', p_group_id::text,
    format('The deadline passed before enough people said "I''m in". The team chat of Employee Group "%s" stays off.', v_name),
    jsonb_build_object('event', 'TEAM_CHAT_ASK_LAPSED', 'from', 'asking', 'to', 'off')
  );
  return true;
end;
$$;

revoke all on function public._team_chat_lapse(uuid) from public, anon, authenticated;

create or replace function public.close_lapsed_team_chat_asks()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group uuid;
  v_closed integer := 0;
begin
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the daily job).
  for v_group in select group_id from public.team_chats where state = 'asking' and ask_deadline <= now() loop
    if public._team_chat_lapse(v_group) then
      v_closed := v_closed + 1;
    end if;
  end loop;
  return v_closed;
end;
$$;

revoke all on function public.close_lapsed_team_chat_asks() from public, anon, authenticated;

-- 00:02 in Manila: the screen's deadlines are the end of a day.
select cron.schedule('team-chat-ask-deadline', '2 16 * * *', $$select public.close_lapsed_team_chat_asks();$$);

-- Leaving the group takes the answer with it. Nothing else happens here: a nudge
-- only for those who had answered would say who had.
create or replace function public._team_chat_forget_answer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.team_chat_answers where group_id = old.group_id and employee_id = old.employee_id;
  return null;
end;
$$;

revoke all on function public._team_chat_forget_answer() from public, anon, authenticated;

drop trigger if exists team_chat_joins_forget_answer on public.team_chat_joins;
create trigger team_chat_joins_forget_answer
  after delete on public.team_chat_joins
  for each row execute function public._team_chat_forget_answer();

-- ------------------------------------------------------------------------------
-- Asking and answering
-- ------------------------------------------------------------------------------

create or replace function public.ask_team_chat(p_group_id uuid, p_needed integer, p_deadline timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_name text;
  v_old text;
  v_size integer;
  v_by text;
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only a Super Admin can ask a team to move to its chat.' using errcode = '42501';
  end if;
  select name into v_name from public.employee_groups where id = p_group_id for update;
  if v_name is null then
    raise exception 'That Employee Group no longer exists.' using errcode = 'P0002';
  end if;

  perform public._team_chat_lapse(p_group_id);
  select state into v_old from public.team_chats where group_id = p_group_id for update;
  if v_old = 'on' then
    raise exception 'That team chat is already open.' using errcode = '22023';
  end if;
  if v_old = 'asking' then
    raise exception 'The team is already being asked.' using errcode = '22023';
  end if;

  select count(*) into v_size from public.employee_group_member_ids(p_group_id);
  if p_needed is null or p_needed < 1 then
    raise exception 'At least one person must agree.' using errcode = '22023';
  end if;
  if p_needed > v_size then
    raise exception 'The number that must agree is larger than the group, which has % now.', v_size using errcode = '22023';
  end if;
  if p_deadline is null or p_deadline <= now() then
    raise exception 'Pick a deadline that is still ahead.' using errcode = '22023';
  end if;

  delete from public.team_chat_answers where group_id = p_group_id;
  insert into public.team_chats (group_id, state, ask_needed, ask_deadline, changed_by, changed_at)
  values (p_group_id, 'asking', p_needed, p_deadline, v_me, now())
  on conflict (group_id) do update
    set state = excluded.state, ask_needed = excluded.ask_needed, ask_deadline = excluded.ask_deadline,
        changed_by = excluded.changed_by, changed_at = excluded.changed_at;

  v_by := to_char(p_deadline at time zone 'Asia/Manila', 'Mon FMDD, YYYY FMHH12:MI AM');
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (
    v_me, 'SYSTEM', 'EMPLOYEE_GROUP', p_group_id::text,
    format('Asked Employee Group "%s" to move to its team chat: %s must say "I''m in" by %s.', v_name, p_needed, v_by),
    jsonb_build_object('event', 'TEAM_CHAT_ASKED', 'from', coalesce(v_old, 'off'), 'to', 'asking',
      'needed', p_needed, 'deadline', p_deadline, 'employeeId', v_me)
  );

  perform public._team_chat_tell_group(
    p_group_id, 'TEAM_CHAT_ASK', 'Move the chat here?',
    format('%s: say "I''m in" by %s.', v_name, v_by),
    v_me, v_me);
end;
$$;

revoke all on function public.ask_team_chat(uuid, integer, timestamptz) from public, anon;
grant execute on function public.ask_team_chat(uuid, integer, timestamptz) to authenticated;

-- Says "I'm in" (p_in true) or takes it back. Returns the chat's state afterwards:
-- 'asking', 'on' (opened, by this tap or before it) or 'off' (no longer asked).
create or replace function public.answer_team_chat_ask(p_group_id uuid, p_in boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_state text;
  v_needed integer;
  v_name text;
begin
  if v_me is null or public._team_chat_since(p_group_id, v_me) is null then
    raise exception 'Only members of the group can answer.' using errcode = '42501';
  end if;
  -- Not raised: that would undo the line saying the deadline passed.
  perform public._team_chat_lapse(p_group_id);

  -- Two taps at the same second take turns here, so the chat opens once.
  select state, ask_needed into v_state, v_needed from public.team_chats where group_id = p_group_id for update;
  if v_state is distinct from 'asking' then
    return coalesce(v_state, 'off');
  end if;

  if coalesce(p_in, false) then
    insert into public.team_chat_answers (group_id, employee_id) values (p_group_id, v_me)
    on conflict (group_id, employee_id) do nothing;
  else
    delete from public.team_chat_answers where group_id = p_group_id and employee_id = v_me;
  end if;

  if public._team_chat_answer_count(p_group_id) < v_needed then
    perform public._team_chat_nudge(m.id, p_group_id)
       from public.employee_group_member_ids(p_group_id) as m(id);
    return 'asking';
  end if;

  -- Signed by nobody: the last tap is as private as the others.
  update public.team_chats
     set state = 'on', ask_needed = null, ask_deadline = null, changed_by = null, changed_at = now()
   where group_id = p_group_id;
  delete from public.team_chat_answers where group_id = p_group_id;

  select name into v_name from public.employee_groups where id = p_group_id;
  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (
    null, 'SYSTEM', 'EMPLOYEE_GROUP', p_group_id::text,
    format('Team chat opened for Employee Group "%s": enough people said "I''m in".', v_name),
    jsonb_build_object('event', 'TEAM_CHAT_ON', 'from', 'asking', 'to', 'on')
  );
  perform public._team_chat_tell_group(
    p_group_id, 'TEAM_CHAT_OPENED', 'Your team chat is open', format('%s: the chat is now under Chats.', v_name));
  return 'on';
end;
$$;

revoke all on function public.answer_team_chat_ask(uuid, boolean) from public, anon;
grant execute on function public.answer_team_chat_ask(uuid, boolean) to authenticated;

-- The asks still running that the caller may know of: the total and their own
-- answer, never anybody else's.
create or replace function public.get_team_chat_asks()
returns table (group_id uuid, needed integer, deadline timestamptz, answered integer, members integer, mine boolean, can_answer boolean)
language sql
stable
security definer
set search_path = public
as $$
  select c.group_id, c.ask_needed, c.ask_deadline,
         public._team_chat_answer_count(c.group_id),
         (select count(*)::integer from public.employee_group_member_ids(c.group_id)),
         exists (select 1 from public.team_chat_answers a where a.group_id = c.group_id and a.employee_id = public.get_employee_id()),
         public._team_chat_since(c.group_id, public.get_employee_id()) is not null
    from public.team_chats c
   where c.state = 'asking'
     and c.ask_deadline > now()
     and (public._team_chat_since(c.group_id, public.get_employee_id()) is not null or coalesce(public.is_super_admin(), false));
$$;

revoke all on function public.get_team_chat_asks() from public, anon;
grant execute on function public.get_team_chat_asks() to authenticated;

-- ------------------------------------------------------------------------------
-- #1957's functions, knowing about 'asking'
-- ------------------------------------------------------------------------------

create or replace function public.set_team_chat(p_group_id uuid, p_on boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_name text;
  v_old text;
  v_new text := case when p_on then 'on' else 'off' end;
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only a Super Admin can turn a team chat on or off.' using errcode = '42501';
  end if;
  select name into v_name from public.employee_groups where id = p_group_id for update;
  if v_name is null then
    raise exception 'That Employee Group no longer exists.' using errcode = 'P0002';
  end if;

  perform public._team_chat_lapse(p_group_id);
  select state into v_old from public.team_chats where group_id = p_group_id for update;
  if coalesce(v_old, 'off') = v_new then
    return v_new;
  end if;

  insert into public.team_chats (group_id, state, changed_by, changed_at)
  values (p_group_id, v_new, v_me, now())
  on conflict (group_id) do update
    set state = excluded.state, ask_needed = null, ask_deadline = null,
        changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  delete from public.team_chat_answers where group_id = p_group_id;

  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (
    v_me, 'SYSTEM', 'EMPLOYEE_GROUP', p_group_id::text,
    format('Team chat turned %s for Employee Group "%s".', v_new, v_name),
    jsonb_build_object('event', 'TEAM_CHAT_' || upper(v_new), 'from', coalesce(v_old, 'off'), 'to', v_new, 'employeeId', v_me)
  );

  -- Opened without waiting: those who were asked are told the same way.
  if v_old = 'asking' and v_new = 'on' then
    perform public._team_chat_tell_group(
      p_group_id, 'TEAM_CHAT_OPENED', 'Your team chat is open', format('%s: the chat is now under Chats.', v_name));
  end if;
  return v_new;
end;
$$;

revoke all on function public.set_team_chat(uuid, boolean) from public, anon;
grant execute on function public.set_team_chat(uuid, boolean) to authenticated;

create or replace function public._team_chat_require_post(p_group_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_state text;
begin
  if v_me is null or public._team_chat_since(p_group_id, v_me) is null then
    raise exception 'Only members of the group can write in this chat.' using errcode = '42501';
  end if;
  select state into v_state from public.team_chats where group_id = p_group_id for share;
  if v_state = 'asking' then
    raise exception 'This team chat is not open yet.' using errcode = '42501';
  end if;
  if v_state is distinct from 'on' then
    raise exception 'This team chat is off. Its messages can still be read.' using errcode = '42501';
  end if;
  return v_me;
end;
$$;

revoke all on function public._team_chat_require_post(uuid) from public, anon, authenticated;

-- A chat being asked about is listed, so its question can be found.
create or replace function public.get_my_team_chats()
returns table (
  entity_id text, entity_type text, title text, subtitle text, status text,
  latest_message text, latest_author text, latest_created_at timestamptz, last_read_at timestamptz,
  is_unread boolean, is_deleted boolean, is_archived boolean,
  unread_count integer, is_muted boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select c.group_id, c.changed_at, g.name,
           case when c.state = 'asking' and c.ask_deadline <= now() then 'off' else c.state end as state,
           public._team_chat_since(c.group_id, public.get_employee_id()) as since
      from public.team_chats c
      join public.employee_groups g on g.id = c.group_id
  )
  select
    t.group_id::text, 'TEAM'::text, t.name, 'Team chat'::text, t.state,
    case when last.id is null then null
         when last.content <> '' then last.content
         when last.metadata ? 'recordRefs' and not last.metadata ? 'attachments' then 'Sent a reference'
         else 'Sent a file' end,
    author.name,
    coalesce(last.created_at, t.changed_at),
    r.last_read_at,
    unread.n > 0,
    false,
    a.archived_at is not null,
    unread.n,
    exists (select 1 from public.team_chat_mutes u where u.group_id = t.group_id and u.employee_id = public.get_employee_id())
  from mine t
  left join lateral (
    select m.id, m.content, m.author_id, m.created_at, m.metadata
      from public.team_chat_messages m
     where m.group_id = t.group_id and m.created_at >= t.since
     order by m.created_at desc, m.id desc
     limit 1
  ) last on true
  left join public.employees author on author.id = last.author_id
  left join public.chat_read_receipts r
    on r.user_id = public.get_employee_id() and r.entity_type = 'TEAM' and r.entity_id = t.group_id::text
  left join public.chat_user_archives a
    on a.user_id = public.get_employee_id() and a.entity_type = 'TEAM' and a.entity_id = t.group_id::text
  cross join lateral (
    select count(*)::integer as n
      from public.team_chat_messages m
     where m.group_id = t.group_id
       and m.created_at >= t.since
       and m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)
       and m.author_id is distinct from public.get_employee_id()
       and not (m.metadata ? 'removed')
  ) unread
  where t.since is not null
    -- A chat that is off and has nothing this person can read is not listed.
    and (t.state <> 'off' or last.id is not null)
  order by coalesce(last.created_at, t.changed_at) desc;
$$;

revoke all on function public.get_my_team_chats() from public, anon;
grant execute on function public.get_my_team_chats() to authenticated;
