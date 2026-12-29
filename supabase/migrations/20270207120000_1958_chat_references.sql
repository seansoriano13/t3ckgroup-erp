-- ==============================================================================
-- 20270207120000_1958_chat_references.sql
--
-- References attached to a chat message (spec #1956 / ticket #1958).
--
-- WHERE
--   A message keeps them in `metadata.recordRefs`: a list of {kind, id}, never a number, a title or
--   an amount, because everyone who reads the chat reads the metadata. One trigger on every chat
--   table allows at most five and strips anything else.
--
-- KINDS
--   SOR, TASK, GROUP_TASK, PURCHASE_REQUEST, IPAS, TRANSMITTAL, MEMO.
--
-- READING THE CARDS
--   chat_reference_cards() runs with the caller's own rights: number, title and status come back only
--   for a record the caller can read. For the rest, chat_reference_unread() says only whether it still
--   exists. An SOR the caller may open as a participant is read there too.
--
-- HISTORY (ADR 0061)
--   The message is the history line: who, when, in the chat of the record. Unsend drops the
--   references with the rest of the message.
--
-- TEAM CHAT REPLIES
--   A reply no longer copies the quoted text into its metadata: someone who joined after the quoted
--   message would read it there. The app reads the quoted message itself, under the reader's rights.
--
-- SAFE TO RUN TWICE.
-- ==============================================================================

create or replace function public._chat_record_refs_check()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_refs jsonb;
  v_ref jsonb;
  v_one jsonb;
  v_clean jsonb := '[]'::jsonb;
begin
  if new.metadata is null or not coalesce(new.metadata ? 'recordRefs', false) then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.metadata->'recordRefs' is not distinct from old.metadata->'recordRefs' then
      return new;
    end if;
  end if;

  v_refs := new.metadata->'recordRefs';
  if jsonb_typeof(v_refs) <> 'array' then
    raise exception 'References must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_refs) > 5 then
    raise exception 'Attach at most 5 references.' using errcode = '22023';
  end if;
  for v_ref in select value from jsonb_array_elements(v_refs) loop
    if coalesce(v_ref->>'kind', '') not in ('SOR', 'TASK', 'GROUP_TASK', 'PURCHASE_REQUEST', 'IPAS', 'TRANSMITTAL', 'MEMO')
       or coalesce(v_ref->>'id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'That reference is not a record.' using errcode = '22023';
    end if;
    v_one := jsonb_build_object('kind', v_ref->>'kind', 'id', lower(v_ref->>'id'));
    if not v_clean @> jsonb_build_array(v_one) then
      v_clean := v_clean || v_one;
    end if;
  end loop;

  if v_clean = '[]'::jsonb then
    new.metadata := new.metadata - 'recordRefs';
  else
    new.metadata := jsonb_set(new.metadata, '{recordRefs}', v_clean);
  end if;
  return new;
end;
$function$;

revoke all on function public._chat_record_refs_check() from public, anon, authenticated;

drop trigger if exists chat_record_refs_check on public.task_activity;
create trigger chat_record_refs_check before insert or update on public.task_activity
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.committee_task_activity;
create trigger chat_record_refs_check before insert or update on public.committee_task_activity
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.sales_opportunity_logs;
create trigger chat_record_refs_check before insert or update on public.sales_opportunity_logs
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.ipas_messages;
create trigger chat_record_refs_check before insert or update on public.ipas_messages
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.purchase_request_messages;
create trigger chat_record_refs_check before insert or update on public.purchase_request_messages
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.transmittal_messages;
create trigger chat_record_refs_check before insert or update on public.transmittal_messages
  for each row execute function public._chat_record_refs_check();

drop trigger if exists chat_record_refs_check on public.team_chat_messages;
create trigger chat_record_refs_check before insert or update on public.team_chat_messages
  for each row execute function public._chat_record_refs_check();

-- ------------------------------------------------------------------------------
-- Cards
-- ------------------------------------------------------------------------------

-- A record the caller's own read did not return: still there, or gone. No number or title, except for
-- an SOR the caller may open although its row is not theirs to read (a participant).
create or replace function public.chat_reference_unread(p_kind text, p_record_id uuid)
returns table (state text, number text, title text, status text)
language plpgsql
stable
security definer
set search_path = public
as $function$
#variable_conflict use_column
declare
  v_exists boolean;
begin
  if public.get_employee_id() is null then
    return;
  end if;

  if p_kind = 'SOR' and coalesce(public.sor_access_level(p_record_id), 'none') in ('full', 'participant') then
    return query
      select 'open'::text, o.opportunity_no, coalesce(nullif(o.project_title, ''), o.client_name), coalesce(s.name, o.status)
        from public.sales_opportunities o
        left join public.flow_stages s on s.id = o.flow_stage_id
       where o.id = p_record_id and not coalesce(o.is_deleted, false);
    if found then
      return;
    end if;
  end if;

  v_exists := case p_kind
    when 'SOR' then exists (select 1 from public.sales_opportunities o where o.id = p_record_id and not coalesce(o.is_deleted, false))
    when 'TASK' then exists (select 1 from public.tasks t where t.id = p_record_id and t.status is distinct from 'DELETED')
    when 'GROUP_TASK' then exists (select 1 from public.committee_tasks t where t.id = p_record_id)
    when 'PURCHASE_REQUEST' then exists (select 1 from public.purchase_requests r where r.id = p_record_id and r.deleted_at is null)
    when 'IPAS' then exists (select 1 from public.ipas i where i.id = p_record_id)
    when 'TRANSMITTAL' then exists (select 1 from public.transmittals t where t.id = p_record_id)
    when 'MEMO' then exists (select 1 from public.memos m where m.id = p_record_id)
    else false
  end;

  return query select case when v_exists then 'no_access' else 'gone' end, null::text, null::text, null::text;
end;
$function$;

revoke all on function public.chat_reference_unread(text, uuid) from public, anon;
grant execute on function public.chat_reference_unread(text, uuid) to authenticated;

-- One call for every reference on a page of messages. Not security definer: each read below is the
-- caller's own, so a card never shows more than the record's read rule allows.
create or replace function public.chat_reference_cards(p_refs jsonb)
returns table (kind text, record_id uuid, state text, number text, title text, status text, item_statuses text[])
language plpgsql
stable
set search_path = public
as $function$
#variable_conflict use_column
declare
  v_ref record;
  v_number text;
  v_title text;
  v_status text;
  v_items text[];
  v_state text;
begin
  if jsonb_typeof(p_refs) is distinct from 'array' then
    return;
  end if;

  for v_ref in
    select distinct x.value->>'kind' as k, lower(x.value->>'id') as i
      from jsonb_array_elements(p_refs) x
     where x.value->>'kind' in ('SOR', 'TASK', 'GROUP_TASK', 'PURCHASE_REQUEST', 'IPAS', 'TRANSMITTAL', 'MEMO')
       and x.value->>'id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     limit 200
  loop
    v_number := null;
    v_title := null;
    v_status := null;
    v_items := null;
    v_state := 'open';

    if v_ref.k = 'SOR' then
      select o.opportunity_no, coalesce(nullif(o.project_title, ''), o.client_name), coalesce(s.name, o.status)
        into v_number, v_title, v_status
        from public.sales_opportunities o
        left join public.flow_stages s on s.id = o.flow_stage_id
       where o.id = v_ref.i::uuid and not coalesce(o.is_deleted, false);
    elsif v_ref.k = 'TASK' then
      select coalesce(nullif(btrim(t.project_title), ''), left(t.task_description, 120)), t.status
        into v_title, v_status
        from public.tasks t
       where t.id = v_ref.i::uuid and t.status is distinct from 'DELETED';
    elsif v_ref.k = 'GROUP_TASK' then
      select t.title, t.status into v_title, v_status
        from public.committee_tasks t
       where t.id = v_ref.i::uuid;
    elsif v_ref.k = 'PURCHASE_REQUEST' then
      select r.pr_number, r.title, r.approval_state,
             array(select i.status from public.purchase_request_items i where i.request_id = r.id)
        into v_number, v_title, v_status, v_items
        from public.purchase_requests r
       where r.id = v_ref.i::uuid and r.deleted_at is null;
    elsif v_ref.k = 'IPAS' then
      select i.number, concat_ws(' · ', nullif(i.po_number, ''), nullif(i.purpose, '')),
             case when i.state = 'cancelled' then 'cancelled' else i.status end
        into v_number, v_title, v_status
        from public.ipas i
       where i.id = v_ref.i::uuid;
    elsif v_ref.k = 'TRANSMITTAL' then
      select t.number,
             (select left(l.description, 120) from public.transmittal_lines l where l.transmittal_id = t.id order by l."position" limit 1),
             t.state
        into v_number, v_title, v_status
        from public.transmittals t
       where t.id = v_ref.i::uuid;
    else
      select m.number,
             (select v.subject from public.memo_versions v where v.memo_id = m.id and v.version = m.current_version),
             (select case when a.signed_at is null then 'to_sign' else 'signed' end
                from public.memo_acknowledgements a
                join public.memo_versions v on v.id = a.version_id
               where a.memo_id = m.id and v.version = m.current_version and a.employee_id = public.get_employee_id())
        into v_number, v_title, v_status
        from public.memos m
       where m.id = v_ref.i::uuid;
    end if;

    if not found then
      v_number := null;
      v_title := null;
      v_status := null;
      v_items := null;
      v_state := null;
      select u.state, u.number, u.title, u.status into v_state, v_number, v_title, v_status
        from public.chat_reference_unread(v_ref.k, v_ref.i::uuid) u;
      if v_state is null then
        continue;
      end if;
    end if;

    kind := v_ref.k;
    record_id := v_ref.i::uuid;
    state := v_state;
    number := v_number;
    title := v_title;
    status := v_status;
    item_statuses := v_items;
    return next;
  end loop;
end;
$function$;

revoke all on function public.chat_reference_cards(jsonb) from public, anon;
grant execute on function public.chat_reference_cards(jsonb) to authenticated;

-- ------------------------------------------------------------------------------
-- Team chat: references on a message, and no quoted text kept
-- ------------------------------------------------------------------------------

drop function if exists public.post_team_chat_message(uuid, text, jsonb, uuid[], boolean, uuid);

create or replace function public.post_team_chat_message(
  p_group_id uuid,
  p_content text default '',
  p_attachments jsonb default '[]'::jsonb,
  p_mention_ids uuid[] default '{}',
  p_mention_everyone boolean default false,
  p_reply_to uuid default null,
  p_references jsonb default '[]'::jsonb
)
returns public.team_chat_messages
language plpgsql
security definer
set search_path = public
as $function$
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

  if p_references is not null and jsonb_typeof(p_references) <> 'array' then
    raise exception 'References must be a list.' using errcode = '22023';
  end if;
  if v_text = '' and v_files = '[]'::jsonb and coalesce(p_references, '[]'::jsonb) = '[]'::jsonb then
    raise exception 'Write a message or attach a file.' using errcode = '22023';
  end if;
  -- The table's trigger holds the five and keeps only the kind and the id.
  if coalesce(p_references, '[]'::jsonb) <> '[]'::jsonb then
    v_meta := v_meta || jsonb_build_object('recordRefs', p_references);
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
    -- Never the quoted text: a later newcomer reads this metadata.
    v_meta := v_meta || jsonb_build_object('replyTo', jsonb_build_object(
      'id', v_reply.id,
      'authorId', v_reply.author_id,
      'authorName', coalesce((select name from public.employees where id = v_reply.author_id), 'Someone')
    ) || case when v_reply.metadata ? 'removed' then '{"removed":true}'::jsonb else '{}'::jsonb end);
  end if;

  insert into public.team_chat_messages (group_id, author_id, content, metadata)
  values (p_group_id, v_me, v_text, v_meta)
  returning * into v_row;

  select name into v_author from public.employees where id = v_me;
  select name into v_group from public.employee_groups where id = p_group_id;
  v_note := case
    when v_text = '' and v_files = '[]'::jsonb then v_group || ': Sent a reference'
    else v_group || ': "' || case when length(v_text) > 50 then left(v_text, 50) || '...' else v_text end || '"'
  end;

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
$function$;

revoke all on function public.post_team_chat_message(uuid, text, jsonb, uuid[], boolean, uuid, jsonb) from public, anon;
grant execute on function public.post_team_chat_message(uuid, text, jsonb, uuid[], boolean, uuid, jsonb) to authenticated;
