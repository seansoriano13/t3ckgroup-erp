-- ==============================================================================
-- 20270207100000_1957_team_chat.sql
--
-- Team chat for an Employee Group (spec #1956 / ticket #1957).
--
-- WHO
--   Being in the group is being in the chat: `employee_group_member_ids` is the
--   only right. There is no member list for the chat, and no Super Admin pass to
--   read or write. A Super Admin only turns a chat on and off.
--
-- FROM WHEN
--   A person sees the chat from the day (Manila) they joined the group.
--   `team_chat_joins` only dates the current members (a whole Team has no row of
--   its own to date); it gives no right and is rebuilt from the group's tables.
--
-- STATE
--   `team_chats.state`: 'on' or 'off'. No row means never turned on. Off keeps the
--   messages and refuses every write. (#1960 adds an 'asking' state.)
--
-- WRITES
--   Only through the functions below. Nobody has insert, update or delete on the
--   tables.
--
-- FILES
--   Private bucket `team-chat-files`, object names `<group_id>/<uuid>/<file name>`.
--
-- LIVE UPDATES
--   Broadcast to each current member's own private topic `team-chat:<employee id>`,
--   ids only. The list of recipients is worked out at send time, so someone who
--   has left gets nothing more, even on a channel they still hold open.
--
-- SAFE TO RUN TWICE.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- Tables
-- ------------------------------------------------------------------------------

create table if not exists public.team_chats (
  group_id    uuid primary key references public.employee_groups (id) on delete cascade,
  state       text not null default 'off' check (state in ('off', 'on')),
  changed_by  uuid references public.employees (id) on delete set null,
  changed_at  timestamptz not null default now()
);

create table if not exists public.team_chat_messages (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.team_chats (group_id) on delete cascade,
  author_id   uuid references public.employees (id),
  content     text not null default '',
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists team_chat_messages_group_created_idx
  on public.team_chat_messages (group_id, created_at desc, id desc);

create table if not exists public.team_chat_mutes (
  group_id     uuid not null references public.employee_groups (id) on delete cascade,
  employee_id  uuid not null references public.employees (id) on delete cascade,
  muted_at     timestamptz not null default now(),
  primary key (group_id, employee_id)
);

create table if not exists public.team_chat_joins (
  group_id     uuid not null references public.employee_groups (id) on delete cascade,
  employee_id  uuid not null references public.employees (id) on delete cascade,
  joined_at    timestamptz not null default now(),
  primary key (group_id, employee_id)
);

alter table public.team_chats enable row level security;
alter table public.team_chat_messages enable row level security;
alter table public.team_chat_mutes enable row level security;
alter table public.team_chat_joins enable row level security;

revoke all on public.team_chats, public.team_chat_messages, public.team_chat_mutes, public.team_chat_joins
  from anon, authenticated;
grant select on public.team_chats, public.team_chat_messages, public.team_chat_mutes to authenticated;

-- ------------------------------------------------------------------------------
-- Membership and the join day
-- ------------------------------------------------------------------------------

-- Brings `team_chat_joins` in line with who the groups mean now. A new row takes
-- the hand-picked row's own date when there is one; a person who stays in a group
-- (hand-picked to whole Team, or between two of its Teams) keeps the first date.
create or replace function public._team_chat_sync_joins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.team_chat_joins j
   where j.employee_id not in (select public.employee_group_member_ids(j.group_id));

  insert into public.team_chat_joins (group_id, employee_id, joined_at)
  select g.id, m.employee_id, coalesce(h.added_at, now())
    from public.employee_groups g
    cross join lateral public.employee_group_member_ids(g.id) as m(employee_id)
    left join public.employee_group_members h on h.group_id = g.id and h.employee_id = m.employee_id
  on conflict (group_id, employee_id) do nothing;
  return null;
end;
$$;

revoke all on function public._team_chat_sync_joins() from public, anon, authenticated;

drop trigger if exists team_chat_sync_joins on public.employee_group_members;
create trigger team_chat_sync_joins
  after insert or update or delete on public.employee_group_members
  for each statement execute function public._team_chat_sync_joins();

drop trigger if exists team_chat_sync_joins on public.employee_group_teams;
create trigger team_chat_sync_joins
  after insert or update or delete on public.employee_group_teams
  for each statement execute function public._team_chat_sync_joins();

drop trigger if exists team_chat_sync_joins on public.employees;
create trigger team_chat_sync_joins
  after insert or update of sub_department, is_deleted on public.employees
  for each statement execute function public._team_chat_sync_joins();

-- Today's members.
insert into public.team_chat_joins (group_id, employee_id, joined_at)
select g.id, m.employee_id, coalesce(h.added_at, now())
  from public.employee_groups g
  cross join lateral public.employee_group_member_ids(g.id) as m(employee_id)
  left join public.employee_group_members h on h.group_id = g.id and h.employee_id = m.employee_id
on conflict (group_id, employee_id) do nothing;

-- The first moment a person sees: the start of the Manila day they joined.
-- Null for someone who is not in the group now, so every comparison refuses.
create or replace function public._team_chat_since(p_group_id uuid, p_employee_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = team_chat_my_since and the write functions, which check).
  select date_trunc('day', coalesce(
           (select j.joined_at from public.team_chat_joins j
             where j.group_id = p_group_id and j.employee_id = p_employee_id),
           now()
         ) at time zone 'Asia/Manila') at time zone 'Asia/Manila'
   where p_employee_id in (select public.employee_group_member_ids(p_group_id));
$$;

revoke all on function public._team_chat_since(uuid, uuid) from public, anon, authenticated;

create or replace function public.team_chat_my_since(p_group_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select public._team_chat_since(p_group_id, public.get_employee_id());
$$;

revoke all on function public.team_chat_my_since(uuid) from public, anon;
grant execute on function public.team_chat_my_since(uuid) to authenticated;

-- Whether the signed-in person may write in this chat now.
create or replace function public.team_chat_can_post(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- The caller is checked by team_chat_my_since: null for anyone outside the group.
  select public.team_chat_my_since(p_group_id) is not null
     and exists (select 1 from public.team_chats c where c.group_id = p_group_id and c.state = 'on');
$$;

revoke all on function public.team_chat_can_post(uuid) from public, anon;
grant execute on function public.team_chat_can_post(uuid) to authenticated;

-- ------------------------------------------------------------------------------
-- Reading
-- ------------------------------------------------------------------------------

drop policy if exists team_chats_read on public.team_chats;
create policy team_chats_read on public.team_chats
  for select to authenticated
  using (public.team_chat_my_since(group_id) is not null or coalesce(public.is_super_admin(), false));

drop policy if exists team_chat_messages_read on public.team_chat_messages;
create policy team_chat_messages_read on public.team_chat_messages
  for select to authenticated
  using (created_at >= public.team_chat_my_since(group_id));

drop policy if exists team_chat_mutes_read on public.team_chat_mutes;
create policy team_chat_mutes_read on public.team_chat_mutes
  for select to authenticated
  using (employee_id = public.get_employee_id());

-- A read mark can name a team chat.
alter table public.chat_read_receipts drop constraint if exists chat_read_receipts_entity_type_check;
alter table public.chat_read_receipts add constraint chat_read_receipts_entity_type_check
  check (entity_type = any (array['TASK', 'SALES', 'COMMITTEE_TASK', 'GROUP_TASK', 'TEAM']));

-- Read marks ("Seen by") of a team chat are for its members too. The other chats'
-- marks are left as they were.
drop policy if exists chat_read_receipts_team_members on public.chat_read_receipts;
create policy chat_read_receipts_team_members on public.chat_read_receipts
  as restrictive
  for select to authenticated
  using (
    case
      when entity_type <> 'TEAM' then true
      when entity_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then public.team_chat_my_since(entity_id::uuid) is not null
      else false
    end
  );

-- ------------------------------------------------------------------------------
-- Who is mentionable
-- ------------------------------------------------------------------------------

create or replace function public.team_chat_people(p_group_id uuid)
returns table (id uuid, name text, avatar_path text)
language sql
stable
security definer
set search_path = public
as $$
  -- The caller is checked by team_chat_my_since: null for anyone outside the group.
  select e.id, e.name, e.avatar_path
    from public.employees e
   where e.id in (select public.employee_group_member_ids(p_group_id))
     and public.team_chat_my_since(p_group_id) is not null
   order by e.name;
$$;

revoke all on function public.team_chat_people(uuid) from public, anon;
grant execute on function public.team_chat_people(uuid) to authenticated;

-- ------------------------------------------------------------------------------
-- On and off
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

  select state into v_old from public.team_chats where group_id = p_group_id for update;
  if coalesce(v_old, 'off') = v_new then
    return v_new;
  end if;

  insert into public.team_chats (group_id, state, changed_by, changed_at)
  values (p_group_id, v_new, v_me, now())
  on conflict (group_id) do update
    set state = excluded.state, changed_by = excluded.changed_by, changed_at = excluded.changed_at;

  insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
  values (
    v_me, 'SYSTEM', 'EMPLOYEE_GROUP', p_group_id::text,
    format('Team chat turned %s for Employee Group "%s".', v_new, v_name),
    jsonb_build_object('event', 'TEAM_CHAT_' || upper(v_new), 'from', coalesce(v_old, 'off'), 'to', v_new, 'employeeId', v_me)
  );
  return v_new;
end;
$$;

revoke all on function public.set_team_chat(uuid, boolean) from public, anon;
grant execute on function public.set_team_chat(uuid, boolean) to authenticated;

-- ------------------------------------------------------------------------------
-- Writing
-- ------------------------------------------------------------------------------

-- Refuses unless the caller may write here. Holds the chat's row so that turning
-- it off waits for a message already being written.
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
  if v_state is distinct from 'on' then
    raise exception 'This team chat is off. Its messages can still be read.' using errcode = '42501';
  end if;
  return v_me;
end;
$$;

revoke all on function public._team_chat_require_post(uuid) from public, anon, authenticated;

create or replace function public.post_team_chat_message(
  p_group_id uuid,
  p_content text default '',
  p_attachments jsonb default '[]'::jsonb,
  p_mention_ids uuid[] default '{}',
  p_mention_everyone boolean default false,
  p_reply_to uuid default null
)
returns public.team_chat_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public._team_chat_require_post(p_group_id);
  v_text text := btrim(coalesce(p_content, ''));
  v_files jsonb := '[]'::jsonb;
  v_meta jsonb := '{}'::jsonb;
  v_mentioned uuid[] := '{}';
  v_mentions jsonb := '[]'::jsonb;
  v_file jsonb;
  v_reply public.team_chat_messages;
  v_row public.team_chat_messages;
  v_author text;
  v_group text;
  v_note text;
begin
  if p_attachments is not null and jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'Files must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_attachments, '[]'::jsonb)) > 5 then
    raise exception 'Attach at most 5 files.' using errcode = '22023';
  end if;
  for v_file in select * from jsonb_array_elements(coalesce(p_attachments, '[]'::jsonb)) loop
    -- Only a file the sender uploaded into this chat's folder.
    if not exists (
      select 1 from storage.objects o
       where o.bucket_id = 'team-chat-files'
         and o.name = v_file->>'path'
         and split_part(o.name, '/', 1) = p_group_id::text
         and o.owner_id = auth.uid()::text
    ) then
      raise exception 'That file was not uploaded to this chat.' using errcode = '22023';
    end if;
    v_files := v_files || jsonb_build_object(
      'path', v_file->>'path', 'name', v_file->>'name', 'type', v_file->>'type', 'bytes', v_file->'bytes');
  end loop;

  if v_text = '' and v_files = '[]'::jsonb then
    raise exception 'Write a message or attach a file.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_files) > 0 then
    v_meta := v_meta || jsonb_build_object('attachments', v_files);
  end if;

  -- Mentions are worked out here, at send time, from who is in the group now.
  select coalesce(array_agg(e.id order by e.name), '{}'),
         coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name) order by e.name), '[]'::jsonb)
    into v_mentioned, v_mentions
    from public.employees e
   where e.id <> v_me
     and e.id in (select public.employee_group_member_ids(p_group_id))
     and (coalesce(p_mention_everyone, false) or e.id = any (coalesce(p_mention_ids, '{}')));
  if coalesce(p_mention_everyone, false) then
    v_meta := v_meta || jsonb_build_object('everyone', true);
    v_mentions := v_mentions || jsonb_build_object('id', 'everyone', 'name', 'everyone');
  end if;
  if jsonb_array_length(v_mentions) > 0 then
    v_meta := v_meta || jsonb_build_object('mentions', v_mentions);
  end if;

  if p_reply_to is not null then
    select * into v_reply from public.team_chat_messages
     where id = p_reply_to and group_id = p_group_id
       and created_at >= public._team_chat_since(p_group_id, v_me);
    if v_reply.id is null then
      raise exception 'The message you are replying to is not in this chat.' using errcode = '22023';
    end if;
    v_meta := v_meta || jsonb_build_object('replyTo', jsonb_build_object(
      'id', v_reply.id,
      'authorId', v_reply.author_id,
      'authorName', coalesce((select name from public.employees where id = v_reply.author_id), 'Someone'),
      'content', case when v_reply.content <> '' then left(v_reply.content, 200) else '📷 Photo' end
    ) || case when v_reply.metadata ? 'removed' then '{"removed":true}'::jsonb else '{}'::jsonb end);
  end if;

  insert into public.team_chat_messages (group_id, author_id, content, metadata)
  values (p_group_id, v_me, v_text, v_meta)
  returning * into v_row;

  select name into v_author from public.employees where id = v_me;
  select name into v_group from public.employee_groups where id = p_group_id;
  v_note := v_group || ': "' || case when length(v_text) > 50 then left(v_text, 50) || '...' else v_text end || '"';

  -- A mention comes through a muted chat.
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r, v_me, 'TEAM_CHAT_MENTION',
         coalesce(v_author, 'Someone') || case when coalesce(p_mention_everyone, false) then ' mentioned everyone' else ' mentioned you' end,
         v_note, p_group_id::text
    from unnest(v_mentioned) r;

  -- Everyone else who has not muted it, once until they read the chat again.
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select m.id, v_me, 'TEAM_CHAT_MESSAGE', 'New message from ' || coalesce(v_author, 'someone'), v_note, p_group_id::text
    from public.employee_group_member_ids(p_group_id) as m(id)
   where m.id <> v_me
     and not (m.id = any (v_mentioned))
     and not exists (select 1 from public.team_chat_mutes u where u.group_id = p_group_id and u.employee_id = m.id)
     and not exists (
       select 1 from public.notifications n
        where n.recipient_id = m.id
          and n.type = 'TEAM_CHAT_MESSAGE'
          and n.reference_id = p_group_id::text
          and not coalesce(n.is_read, false)
          and n.created_at > coalesce((
                select r.last_read_at from public.chat_read_receipts r
                 where r.user_id = m.id and r.entity_type = 'TEAM' and r.entity_id = p_group_id::text
              ), '-infinity'::timestamptz)
     );

  return v_row;
end;
$$;

revoke all on function public.post_team_chat_message(uuid, text, jsonb, uuid[], boolean, uuid) from public, anon;
grant execute on function public.post_team_chat_message(uuid, text, jsonb, uuid[], boolean, uuid) to authenticated;

create or replace function public.react_team_chat_message(p_message_id uuid, p_emoji text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_row public.team_chat_messages;
  v_users jsonb;
  v_reactions jsonb;
begin
  select * into v_row from public.team_chat_messages where id = p_message_id for update;
  if v_row.id is null or not coalesce(v_row.created_at >= public._team_chat_since(v_row.group_id, v_me), false) then
    raise exception 'Message not found' using errcode = '42501';
  end if;
  perform public._team_chat_require_post(v_row.group_id);
  if v_row.metadata ? 'removed' or coalesce(btrim(p_emoji), '') = '' or length(p_emoji) > 16 then
    raise exception 'You cannot react to this.' using errcode = '22023';
  end if;

  v_reactions := coalesce(v_row.metadata->'reactions', '{}'::jsonb);
  v_users := coalesce(v_reactions->p_emoji, '[]'::jsonb);
  if v_users ? v_me::text then
    v_users := v_users - v_me::text;
  else
    v_users := v_users || to_jsonb(v_me::text);
  end if;
  v_reactions := case when jsonb_array_length(v_users) = 0
                      then v_reactions - p_emoji
                      else jsonb_set(v_reactions, array[p_emoji], v_users) end;

  update public.team_chat_messages
     set metadata = jsonb_set(metadata, '{reactions}', v_reactions)
   where id = p_message_id;

  -- A new reaction tells the author, unless they muted the chat or left the group.
  if v_reactions->p_emoji ? v_me::text
     and v_row.author_id is distinct from v_me
     and public._team_chat_since(v_row.group_id, v_row.author_id) is not null
     and not exists (select 1 from public.team_chat_mutes u where u.group_id = v_row.group_id and u.employee_id = v_row.author_id)
  then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select v_row.author_id, v_me, 'TEAM_CHAT_REACTION', 'New reaction',
           coalesce((select name from public.employees where id = v_me), 'Someone') || ' reacted with ' || p_emoji || ' to your message',
           v_row.group_id::text;
  end if;
  return v_reactions;
end;
$$;

revoke all on function public.react_team_chat_message(uuid, text) from public, anon;
grant execute on function public.react_team_chat_message(uuid, text) to authenticated;

-- As for the other chats: your own message, within 15 minutes. The files are
-- dropped from the message, and the bell's quote of it is rewritten.
create or replace function public.unsend_team_chat_message(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_row public.team_chat_messages;
  v_quote text;
  v_removed jsonb;
begin
  select * into v_row from public.team_chat_messages where id = p_message_id for update;
  if v_row.id is null or v_row.author_id is distinct from v_me then
    raise exception 'You can only unsend your own messages' using errcode = '42501';
  end if;
  perform public._team_chat_require_post(v_row.group_id);
  if now() - v_row.created_at > interval '15 minutes' then
    raise exception 'Messages can only be unsent within 15 minutes' using errcode = '22023';
  end if;

  v_removed := jsonb_build_object('removed', true, 'removedAt', now());
  update public.team_chat_messages set content = 'Message removed', metadata = v_removed where id = p_message_id;
  update public.team_chat_messages
     set metadata = jsonb_set(metadata, '{replyTo}',
           (metadata->'replyTo') || '{"content":"Message removed","removed":true}'::jsonb)
   where group_id = v_row.group_id and metadata->'replyTo'->>'id' = p_message_id::text;

  if v_row.content <> '' and v_row.content <> 'Message removed' then
    v_quote := '"' || case when length(v_row.content) > 50 then left(v_row.content, 50) || '...' else v_row.content end || '"';
    update public.notifications n
       set message = left(n.message, length(n.message) - length(v_quote)) || '"Message removed"'
     where n.sender_id = v_me
       and n.reference_id = v_row.group_id::text
       and n.type in ('TEAM_CHAT_MESSAGE', 'TEAM_CHAT_MENTION')
       and n.created_at >= v_row.created_at - interval '1 minute'
       and n.created_at <= v_row.created_at + interval '16 minutes'
       and right(n.message, length(v_quote)) = v_quote;
  end if;
  return v_removed;
end;
$$;

revoke all on function public.unsend_team_chat_message(uuid) from public, anon;
grant execute on function public.unsend_team_chat_message(uuid) to authenticated;

create or replace function public.set_team_chat_mute(p_group_id uuid, p_muted boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
begin
  if v_me is null or public._team_chat_since(p_group_id, v_me) is null then
    raise exception 'Only members of the group can mute this chat.' using errcode = '42501';
  end if;
  if p_muted then
    insert into public.team_chat_mutes (group_id, employee_id) values (p_group_id, v_me)
    on conflict (group_id, employee_id) do nothing;
  else
    delete from public.team_chat_mutes where group_id = p_group_id and employee_id = v_me;
  end if;
  return p_muted;
end;
$$;

revoke all on function public.set_team_chat_mute(uuid, boolean) from public, anon;
grant execute on function public.set_team_chat_mute(uuid, boolean) to authenticated;

-- ------------------------------------------------------------------------------
-- The caller's team chats, in the shape of get_user_active_chats
-- ------------------------------------------------------------------------------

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
    select c.group_id, c.state, c.changed_at, g.name,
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
    and (t.state = 'on' or last.id is not null)
  order by coalesce(last.created_at, t.changed_at) desc;
$$;

revoke all on function public.get_my_team_chats() from public, anon;
grant execute on function public.get_my_team_chats() to authenticated;

-- ------------------------------------------------------------------------------
-- Files
-- ------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit)
values ('team-chat-files', 'team-chat-files', false, 104857600)
on conflict (id) do nothing;

create or replace function public._team_chat_path_group(p_name text)
returns uuid
language sql
immutable
set search_path = public
as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then split_part(p_name, '/', 1)::uuid end;
$$;

revoke all on function public._team_chat_path_group(text) from public, anon;
grant execute on function public._team_chat_path_group(text) to authenticated;

-- A member reads a file of a message they can see, or one they uploaded.
create or replace function public.team_chat_can_see_file(p_name text, p_owner_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.team_chat_my_since(public._team_chat_path_group(p_name)) is not null
     and (
       p_owner_id = auth.uid()::text
       or exists (
         select 1 from public.team_chat_messages m
          where m.group_id = public._team_chat_path_group(p_name)
            and m.created_at >= public.team_chat_my_since(public._team_chat_path_group(p_name))
            and m.metadata->'attachments' @> jsonb_build_array(jsonb_build_object('path', p_name))
       )
     );
$$;

revoke all on function public.team_chat_can_see_file(text, text) from public, anon;
grant execute on function public.team_chat_can_see_file(text, text) to authenticated;

drop policy if exists team_chat_files_insert on storage.objects;
create policy team_chat_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'team-chat-files' and public.team_chat_can_post(public._team_chat_path_group(name)));

drop policy if exists team_chat_files_select on storage.objects;
create policy team_chat_files_select on storage.objects for select to authenticated
  using (bucket_id = 'team-chat-files' and public.team_chat_can_see_file(name, owner_id));

-- ------------------------------------------------------------------------------
-- Live updates: a nudge to each current member, never content
-- ------------------------------------------------------------------------------

create or replace function public._team_chat_nudge(p_employee_id uuid, p_group_id uuid, p_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the team chat functions, which check).
begin
  begin
    perform realtime.send(
      jsonb_build_object('group_id', p_group_id, 'id', p_id),
      'change',
      'team-chat:' || p_employee_id::text,
      true
    );
  exception when others then
    null; -- a Realtime outage never stops the write
  end;
end;
$$;

revoke all on function public._team_chat_nudge(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public._team_chat_message_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._team_chat_nudge(m.id, new.group_id, new.id)
     from public.employee_group_member_ids(new.group_id) as m(id);
  return null;
end;
$$;

revoke all on function public._team_chat_message_broadcast() from public, anon, authenticated;

drop trigger if exists team_chat_messages_broadcast on public.team_chat_messages;
create trigger team_chat_messages_broadcast
  after insert or update on public.team_chat_messages
  for each row execute function public._team_chat_message_broadcast();

create or replace function public._team_chat_state_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._team_chat_nudge(m.id, new.group_id)
     from public.employee_group_member_ids(new.group_id) as m(id);
  return null;
end;
$$;

revoke all on function public._team_chat_state_broadcast() from public, anon, authenticated;

drop trigger if exists team_chats_broadcast on public.team_chats;
create trigger team_chats_broadcast
  after insert or update on public.team_chats
  for each row execute function public._team_chat_state_broadcast();

-- Joining or leaving: tell that person, so the chat opens or closes on their screen.
create or replace function public._team_chat_join_broadcast()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.team_chat_joins := case when tg_op = 'DELETE' then old else new end;
begin
  if exists (select 1 from public.team_chats c where c.group_id = v_row.group_id) then
    perform public._team_chat_nudge(v_row.employee_id, v_row.group_id);
  end if;
  return null;
end;
$$;

revoke all on function public._team_chat_join_broadcast() from public, anon, authenticated;

drop trigger if exists team_chat_joins_broadcast on public.team_chat_joins;
create trigger team_chat_joins_broadcast
  after insert or delete on public.team_chat_joins
  for each row execute function public._team_chat_join_broadcast();

-- A person may join only their own topic. Restrictive, because the shared
-- "authenticated can receive broadcasts" policy lets every topic through.
create or replace function public.team_chat_topic_allowed(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_topic like 'team-chat:%' then coalesce(p_topic = 'team-chat:' || public.get_employee_id()::text, false)
    else true
  end;
$$;

revoke all on function public.team_chat_topic_allowed(text) from public, anon;
grant execute on function public.team_chat_topic_allowed(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists "team chat topics are their owner's" on "realtime"."messages";
    create policy "team chat topics are their owner's"
      on "realtime"."messages"
      as restrictive
      for select
      to authenticated
      using (public.team_chat_topic_allowed(realtime.topic()));
  end if;
end $$;
