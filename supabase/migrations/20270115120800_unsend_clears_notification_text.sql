-- Unsending a task or group task chat message replaced it with "Message removed" in the chat,
-- but the notifications it made kept the text: the bell still read
-- `Name commented: "the unsent words"` for everyone the message reached.
-- Same function as before; it now also rewrites the quote in those notifications to
-- "Message removed". The notifications carry no message id, so they are found by what the
-- app writes for a chat message: same sender, same record, a chat notification type,
-- written within the 15 minutes a message can be unsent, ending in the message's quote.

create or replace function public.unsend_chat_message(p_table text, p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_author uuid;
  v_created timestamptz;
  v_record uuid;
  v_content text;
  v_snippet text;
  v_quote text;
  v_types text[];
  v_removed jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if p_table not in ('task_activity', 'committee_task_activity') then
    raise exception 'Invalid table %', p_table;
  end if;

  execute format('select author_id, created_at, task_id, content from public.%I where id = $1 and type = ''COMMENT''', p_table)
    into v_author, v_created, v_record, v_content using p_message_id;

  if v_created is null then
    raise exception 'Message not found';
  end if;
  if v_author is distinct from public.get_employee_id() then
    raise exception 'You can only unsend your own messages';
  end if;
  if now() - v_created > interval '15 minutes' then
    raise exception 'Messages can only be unsent within 15 minutes';
  end if;

  v_removed := jsonb_build_object('removed', true, 'removedAt', now());

  execute format('update public.%I set content = ''Message removed'', metadata = $2 where id = $1', p_table)
    using p_message_id, v_removed;

  execute format($q$update public.%I
    set metadata = jsonb_set(metadata, '{replyTo}',
      (metadata->'replyTo') || '{"content":"Message removed","removed":true}'::jsonb)
    where metadata->'replyTo'->>'id' = $1::text$q$, p_table)
    using p_message_id;

  -- The quote the app puts in the notification: the first 50 characters, then "...".
  if coalesce(btrim(v_content), '') <> '' and v_content <> 'Message removed' then
    v_snippet := case when length(v_content) > 50 then left(v_content, 50) || '...' else v_content end;
    v_quote := '"' || v_snippet || '"';
    v_types := case when p_table = 'task_activity'
                    then array['TASK_COMMENT', 'TASK_MENTION']
                    else array['GROUP_TASK_COMMENT', 'GROUP_TASK_MENTION', 'COMMITTEE_TASK_COMMENT'] end;

    update public.notifications n
       set message = left(n.message, length(n.message) - length(v_quote)) || '"Message removed"'
     where n.sender_id = v_author
       and n.reference_id = v_record::text
       and n.type = any (v_types)
       and n.created_at >= v_created - interval '1 minute'
       and n.created_at <= v_created + interval '16 minutes'
       and right(n.message, length(v_quote)) = v_quote;
  end if;

  return v_removed;
end;
$function$;

revoke all on function public.unsend_chat_message(text, uuid) from public, anon;
grant execute on function public.unsend_chat_message(text, uuid) to authenticated;
