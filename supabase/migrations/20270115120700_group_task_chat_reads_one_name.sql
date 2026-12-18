-- A group task's chat had two names for who has read it. The chat window (get_user_active_chats)
-- kept reads and archives under COMMITTEE_TASK, and the group task's own page under GROUP_TASK,
-- so reading a thread on the page never cleared it in the chat window, and each place showed
-- its own "Seen by". Both now use GROUP_TASK: the old rows are folded in, the inbox names the
-- thread GROUP_TASK, and a write that still says COMMITTEE_TASK is stored as GROUP_TASK.
--
-- A read is also stamped with the database clock, not the device's: a phone whose clock ran
-- behind left a thread unread right after it was opened.

-- Fold the old reads in, keeping the later read where both exist.
insert into public.chat_read_receipts (user_id, entity_type, entity_id, last_read_at)
select user_id, 'GROUP_TASK', entity_id, last_read_at
  from public.chat_read_receipts
 where entity_type = 'COMMITTEE_TASK'
on conflict (user_id, entity_type, entity_id)
do update set last_read_at = greatest(public.chat_read_receipts.last_read_at, excluded.last_read_at);
delete from public.chat_read_receipts where entity_type = 'COMMITTEE_TASK';

insert into public.chat_user_archives (user_id, entity_type, entity_id, archived_at)
select user_id, 'GROUP_TASK', entity_id, archived_at
  from public.chat_user_archives
 where entity_type = 'COMMITTEE_TASK'
on conflict (user_id, entity_type, entity_id)
do update set archived_at = greatest(public.chat_user_archives.archived_at, excluded.archived_at);
delete from public.chat_user_archives where entity_type = 'COMMITTEE_TASK';

create or replace function public.chat_reads_one_name()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.entity_type = 'COMMITTEE_TASK' then
    new.entity_type := 'GROUP_TASK';
  end if;
  if tg_table_name = 'chat_read_receipts' then
    new.last_read_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists chat_read_receipts_one_name on public.chat_read_receipts;
create trigger chat_read_receipts_one_name
  before insert or update on public.chat_read_receipts
  for each row execute function public.chat_reads_one_name();

drop trigger if exists chat_user_archives_one_name on public.chat_user_archives;
create trigger chat_user_archives_one_name
  before insert or update on public.chat_user_archives
  for each row execute function public.chat_reads_one_name();

create or replace function public.get_user_active_chats(p_user_id uuid, p_limit integer DEFAULT 30)
 RETURNS TABLE(entity_id text, entity_type text, title text, subtitle text, status text, latest_message text, latest_author text, latest_created_at timestamp with time zone, last_read_at timestamp with time zone, is_unread boolean, is_deleted boolean, is_archived boolean)
 LANGUAGE plpgsql
AS $function$
begin
    return query
    with my_tasks as (
        select t.id from public.tasks t
        where t.logged_by = p_user_id or t.reported_to = p_user_id
        union
        select ta.task_id from public.task_activity ta where ta.author_id = p_user_id
    ),
    task_chats as (
        select
            t.id::text as entity_id,
            'TASK'::text as entity_type,
            coalesce(t.project_title, left(t.task_description, 40)) as title,
            (select emp.name from public.employees emp where emp.id = t.logged_by) as subtitle,
            t.status as status,
            ta.content as latest_message,
            (select emp.name from public.employees emp where emp.id = ta.author_id) as latest_author,
            ta.created_at as latest_created_at,
            (t.status = 'DELETED') as is_deleted
        from my_tasks m
        join public.tasks t on t.id = m.id
        cross join lateral (
            select x.content, x.author_id, x.created_at
            from public.task_activity x
            where x.task_id = t.id and x.type = 'COMMENT'
            order by x.created_at desc
            limit 1
        ) ta
    ),
    my_committee_tasks as (
        select ct.id from public.committee_tasks ct where ct.created_by = p_user_id
        union
        select ctm.committee_task_id from public.committee_task_members ctm where ctm.employee_id = p_user_id
    ),
    committee_chats as (
        select
            ct.id::text as entity_id,
            'GROUP_TASK'::text as entity_type,
            ct.title as title,
            'Committee Task'::text as subtitle,
            ct.status as status,
            cta.content as latest_message,
            coalesce(e.name, 'System') as latest_author,
            cta.created_at as latest_created_at,
            false as is_deleted
        from my_committee_tasks m
        join public.committee_tasks ct on ct.id = m.id
        cross join lateral (
            select x.content, x.author_id, x.created_at
            from public.committee_task_activity x
            where x.task_id = ct.id
            order by x.created_at desc
            limit 1
        ) cta
        left join public.employees e on e.id = cta.author_id
        -- Hidden while its SOR is archived or deleted.
        where ct.opportunity_id is null or not public.sor_is_put_away(ct.opportunity_id)
    ),
    combined_chats as (
        select * from task_chats
        union all
        select * from committee_chats
    )
    select
        c.entity_id,
        c.entity_type,
        c.title,
        c.subtitle,
        c.status,
        c.latest_message,
        c.latest_author,
        c.latest_created_at,
        r.last_read_at,
        (r.last_read_at is null or c.latest_created_at > r.last_read_at) as is_unread,
        c.is_deleted,
        (a.archived_at is not null) as is_archived
    from combined_chats c
    left join public.chat_read_receipts r
        on c.entity_id = r.entity_id
        and c.entity_type = r.entity_type
        and r.user_id = p_user_id
    left join public.chat_user_archives a
        on c.entity_id = a.entity_id
        and c.entity_type = a.entity_type
        and a.user_id = p_user_id
    order by c.latest_created_at desc
    limit p_limit;
end;
$function$
;
