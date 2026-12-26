-- ==============================================================================
-- Release reels, the people side (ADR 0030, amendment 2026-12-27).
--
-- The reels themselves are files in the app (docs/release-reels.md). This is what
-- people do with them: comments with replies and mentions, saves, sharing with a
-- coworker, and how each reel is watched. A reel is named by its folder's id, so
-- nothing here breaks when a reel is retired.
--
--   release_reel_comments   everyone reads them. One level of replies. Taking one
--                           down empties its words and keeps the row, with who and when.
--   release_reel_saves      a person's own list. Taken back, the row stays with the time.
--   release_reel_shares     who sent a reel to whom, with a note.
--   release_reel_views      one row per time a person opens a reel: where from, which
--                           tenths of it played, sound, the end, the button to the page.
--   release_reel_offers     one row per person, reel and place the ERP offered it
--                           (What's New, the Dashboard card), and what they did.
--
-- Views and offers are read by Super Admin only, through release_reel_report().
-- Nobody writes a table directly; every function writes as the caller only.
--
-- SAFE TO RUN more than once, and at any time: new tables and functions only.
-- ==============================================================================

create table if not exists public.release_reel_comments (
  id uuid primary key default gen_random_uuid(),
  reel_id text not null check (reel_id ~ '^[a-z0-9-]{1,60}$'),
  parent_id uuid references public.release_reel_comments (id) on delete cascade,
  author_id uuid not null references public.employees (id),
  content text not null check (char_length(content) <= 1000),
  mentions jsonb not null default '[]',
  created_at timestamptz not null default clock_timestamp(),
  removed_at timestamptz,
  removed_by uuid references public.employees (id)
);
create index if not exists release_reel_comments_reel_idx on public.release_reel_comments (reel_id, created_at);
create index if not exists release_reel_comments_parent_idx on public.release_reel_comments (parent_id);
create index if not exists release_reel_comments_author_idx on public.release_reel_comments (author_id);

create table if not exists public.release_reel_saves (
  employee_id uuid not null references public.employees (id) on delete cascade,
  reel_id text not null check (reel_id ~ '^[a-z0-9-]{1,60}$'),
  saved_at timestamptz not null default now(),
  taken_back_at timestamptz,
  primary key (employee_id, reel_id)
);

create table if not exists public.release_reel_shares (
  id uuid primary key default gen_random_uuid(),
  reel_id text not null check (reel_id ~ '^[a-z0-9-]{1,60}$'),
  sender_id uuid not null references public.employees (id) on delete cascade,
  recipient_id uuid not null references public.employees (id) on delete cascade,
  note text check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists release_reel_shares_reel_idx on public.release_reel_shares (reel_id, created_at);
create index if not exists release_reel_shares_recipient_idx on public.release_reel_shares (recipient_id);
create index if not exists release_reel_shares_sender_idx on public.release_reel_shares (sender_id);

create table if not exists public.release_reel_views (
  id uuid primary key,
  employee_id uuid not null references public.employees (id) on delete cascade,
  reel_id text not null check (reel_id ~ '^[a-z0-9-]{1,60}$'),
  source text not null check (source in ('whats_new', 'dashboard', 'release_notes', 'next', 'notification', 'link')),
  started_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  seconds integer not null default 0 check (seconds >= 0),
  -- One bit per tenth of the reel that really played: bit 0 is the first tenth.
  parts integer not null default 0 check (parts between 0 and 1023),
  finished boolean not null default false,
  sound boolean not null default false,
  opened_page boolean not null default false
);
create index if not exists release_reel_views_person_idx on public.release_reel_views (employee_id, reel_id);
create index if not exists release_reel_views_started_idx on public.release_reel_views (started_at);

create table if not exists public.release_reel_offers (
  employee_id uuid not null references public.employees (id) on delete cascade,
  reel_id text not null check (reel_id ~ '^[a-z0-9-]{1,60}$'),
  place text not null check (place in ('whats_new', 'dashboard')),
  first_shown_at timestamptz not null default now(),
  last_shown_at timestamptz not null default now(),
  watched_at timestamptz,
  put_off_at timestamptz,
  primary key (employee_id, reel_id, place)
);

-- Functions

do $$
declare t text;
begin
  foreach t in array array['release_reel_comments', 'release_reel_saves', 'release_reel_shares', 'release_reel_views', 'release_reel_offers'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
  end loop;
end $$;

-- Comments are the only table the app reads itself, for any active employee.
grant select on public.release_reel_comments to authenticated;
create policy release_reel_comments_read on public.release_reel_comments
  for select to authenticated
  using (exists (select 1 from public.employees e
                  where e.id = (select public.get_employee_id()) and e.is_deleted is not true));

-- The caller, when they are an active employee; an error otherwise. Each function passes in who is signed in.
create or replace function public._release_reel_staff(p_caller uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the functions here).
begin
  if p_caller is null or not exists (select 1 from public.employees where id = p_caller and is_deleted is not true) then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  return p_caller;
end;
$function$;

-- Adds a comment, or a reply when p_parent is set. A reply to a reply joins the same thread.
-- Told, once each and never the author: people mentioned; on a reply, whoever wrote in that thread;
-- on a new comment, the people who answer Bug Reports, so a question gets an answer.
create or replace function public.add_release_reel_comment(p_reel text, p_content text, p_parent uuid default null, p_mentions uuid[] default '{}')
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
  v_text text := public.bug_report_trim(coalesce(p_content, ''));
  v_parent public.release_reel_comments;
  v_root uuid;
  v_mentions jsonb;
  v_told uuid[];
  v_id uuid;
  v_name text;
  v_ref text;
begin
  if length(v_text) = 0 then
    raise exception 'Write something before sending.' using errcode = '22023';
  end if;
  if length(v_text) > 1000 then
    raise exception 'Keep a comment under 1000 characters.' using errcode = '22023';
  end if;
  if p_parent is not null then
    select * into v_parent from public.release_reel_comments where id = p_parent;
    if v_parent.id is null or v_parent.reel_id <> p_reel then
      raise exception 'The comment you are replying to is not there any more.' using errcode = '22023';
    end if;
    v_root := coalesce(v_parent.parent_id, v_parent.id);
  end if;

  -- Only people whose name is really in the words are mentioned.
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name) order by e.name), '[]'), coalesce(array_agg(e.id), '{}')
    into v_mentions, v_told
    from public.employees e
   where e.id = any (p_mentions) and e.is_deleted is not true and strpos(v_text, '@' || e.name) > 0;

  insert into public.release_reel_comments (reel_id, parent_id, author_id, content, mentions)
  values (p_reel, v_root, v_me, v_text, v_mentions)
  returning id into v_id;

  select name into v_name from public.employees where id = v_me;
  v_ref := p_reel || '~' || v_id;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select p, v_me, 'REEL_MENTION', coalesce(v_name, 'Someone') || ' mentioned you on a reel', left(v_text, 280), v_ref
    from unnest(v_told) p where p <> v_me;

  if v_root is not null then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select distinct c.author_id, v_me, 'REEL_REPLY', coalesce(v_name, 'Someone') || ' replied on a reel', left(v_text, 280), v_ref
      from public.release_reel_comments c
      join public.employees e on e.id = c.author_id and e.is_deleted is not true
     where (c.id = v_root or c.parent_id = v_root) and c.removed_at is null
       and c.author_id <> v_me and not (c.author_id = any (v_told));
  else
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'REEL_COMMENT', coalesce(v_name, 'Someone') || ' commented on a reel', left(v_text, 280), v_ref
      from public.employees e
     where e.is_deleted is not true and e.id <> v_me and not (e.id = any (v_told))
       and exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'bug_reports'));
  end if;
  return v_id;
end;
$function$;

-- The author, or a Super Admin, takes a comment down. The row stays, with who and when; its words go,
-- here and in the notices it sent.
create or replace function public.remove_release_reel_comment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
  v_comment public.release_reel_comments;
begin
  select * into v_comment from public.release_reel_comments where id = p_id for update;
  if v_comment.id is null then
    raise exception 'Comment not found.' using errcode = '22023';
  end if;
  if v_comment.author_id <> v_me and not coalesce(public.is_super_admin(), false) then
    raise exception 'You can only remove your own comments.' using errcode = '42501';
  end if;
  if v_comment.removed_at is not null then
    return;
  end if;
  update public.release_reel_comments
     set content = '', mentions = '[]', removed_at = now(), removed_by = v_me
   where id = p_id;
  update public.notifications
     set message = 'Comment removed'
   where reference_id = v_comment.reel_id || '~' || p_id
     and type in ('REEL_MENTION', 'REEL_REPLY', 'REEL_COMMENT');
end;
$function$;

create or replace function public.set_release_reel_saved(p_reel text, p_saved boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
begin
  if p_saved is null then
    raise exception 'Say whether to save the reel.' using errcode = '22023';
  end if;
  if p_saved then
    insert into public.release_reel_saves (employee_id, reel_id) values (v_me, p_reel)
    on conflict (employee_id, reel_id) do update set saved_at = now(), taken_back_at = null
      where release_reel_saves.taken_back_at is not null;
  else
    update public.release_reel_saves set taken_back_at = now()
     where employee_id = v_me and reel_id = p_reel and taken_back_at is null;
  end if;
end;
$function$;

-- Sends a reel to coworkers: a notice each, with the note. Returns how many were told.
create or replace function public.share_release_reel(p_reel text, p_title text, p_people uuid[], p_note text default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
  v_note text := nullif(public.bug_report_trim(coalesce(p_note, '')), '');
  v_title text := left(public.bug_report_trim(coalesce(p_title, '')), 120);
  v_name text;
  v_n integer;
begin
  if coalesce(cardinality(p_people), 0) > 300 then
    raise exception 'Share with up to 300 people at a time.' using errcode = '22023';
  end if;
  if length(v_note) > 300 then
    raise exception 'Keep the note under 300 characters.' using errcode = '22023';
  end if;
  select name into v_name from public.employees where id = v_me;
  with told as (
    insert into public.release_reel_shares (reel_id, sender_id, recipient_id, note)
    select p_reel, v_me, e.id, v_note
      from public.employees e
     where e.id = any (p_people) and e.id <> v_me and e.is_deleted is not true
    returning recipient_id
  )
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select recipient_id, v_me, 'REEL_SHARED', coalesce(v_name, 'Someone') || ' shared a reel with you',
         left(v_title || coalesce(': ' || v_note, ''), 420), p_reel
    from told;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'Pick at least one coworker.' using errcode = '22023';
  end if;
  return v_n;
end;
$function$;

-- What the page needs to draw the reels for this person, in one read:
-- comment counts, and the reels they saved, watched to the end, or put off on the Dashboard.
create or replace function public.my_release_reels()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
begin
  return jsonb_build_object(
    'comments', (select coalesce(jsonb_object_agg(reel_id, n), '{}')
                   from (select reel_id, count(*) as n from public.release_reel_comments where removed_at is null group by reel_id) c),
    'saved', (select coalesce(jsonb_agg(reel_id order by saved_at desc), '[]')
                from public.release_reel_saves where employee_id = v_me and taken_back_at is null),
    'watched', (select coalesce(jsonb_agg(distinct reel_id), '[]')
                  from public.release_reel_views where employee_id = v_me and finished),
    'put_off', (select coalesce(jsonb_agg(reel_id), '[]')
                  from public.release_reel_offers where employee_id = v_me and place = 'dashboard' and put_off_at is not null)
  );
end;
$function$;

-- One view, sent a few times while it plays. Each send only adds: a late one never takes anything back.
create or replace function public.record_release_reel_view(
  p_view uuid, p_reel text, p_source text, p_seconds integer, p_parts integer,
  p_finished boolean default false, p_sound boolean default false, p_opened_page boolean default false)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
  v_seconds integer := least(greatest(coalesce(p_seconds, 0), 0), 3600);
  v_parts integer := coalesce(p_parts, 0) & 1023;
begin
  if p_view is null then
    raise exception 'A view needs its id.' using errcode = '22023';
  end if;
  -- A person cannot fill the table: past 200 views in a day, new ones are not kept.
  if not exists (select 1 from public.release_reel_views where id = p_view)
     and (select count(*) from public.release_reel_views where employee_id = v_me and started_at > now() - interval '1 day') >= 200 then
    return;
  end if;
  insert into public.release_reel_views as v (id, employee_id, reel_id, source, seconds, parts, finished, sound, opened_page)
  values (p_view, v_me, p_reel, p_source, v_seconds, v_parts, coalesce(p_finished, false), coalesce(p_sound, false), coalesce(p_opened_page, false))
  on conflict (id) do update
     set seconds = greatest(v.seconds, excluded.seconds), parts = v.parts | excluded.parts,
         finished = v.finished or excluded.finished, sound = v.sound or excluded.sound,
         opened_page = v.opened_page or excluded.opened_page, last_at = now()
   where v.employee_id = v_me and v.reel_id = excluded.reel_id;
end;
$function$;

-- The ERP offered a reel by itself, and what the person did: 'shown', 'watch' or 'later'.
create or replace function public.record_release_reel_offer(p_reel text, p_place text, p_answer text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public._release_reel_staff(public.get_employee_id());
begin
  if p_answer is null or p_answer not in ('shown', 'watch', 'later') then
    raise exception 'Unknown answer.' using errcode = '22023';
  end if;
  insert into public.release_reel_offers as o (employee_id, reel_id, place, watched_at, put_off_at)
  values (v_me, p_reel, p_place,
          case when p_answer = 'watch' then now() end, case when p_answer = 'later' then now() end)
  on conflict (employee_id, reel_id, place) do update
     set last_shown_at = now(),
         watched_at = coalesce(o.watched_at, excluded.watched_at),
         put_off_at = coalesce(o.put_off_at, excluded.put_off_at);
end;
$function$;

-- The Reels tab's read, Super Admin only, for Manila days p_from to p_to (null: from the start).
--   people   every active employee, for "who has not watched"
--   watches  one row per person and reel: views, seconds, tenths played, the end, sound, the page
--   sources  views and people per reel and way in
--   offers   per person, reel and place: whether they pressed Watch
--   counts   comments, saves and shares per reel
--   days     people who watched, per day
create or replace function public.release_reel_report(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_from timestamptz := coalesce(p_from::timestamp at time zone 'Asia/Manila', '-infinity');
  v_to timestamptz := coalesce((p_to + 1)::timestamp at time zone 'Asia/Manila', 'infinity');
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only Super Admin can read how reels are used.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'department', department) order by name), '[]')
                 from public.employees where is_deleted is not true and is_role_simulator is not true),
    'watches', (select coalesce(jsonb_agg(to_jsonb(w)), '[]') from (
        select v.employee_id as person, v.reel_id as reel, count(*) as views, sum(v.seconds) as seconds,
               bit_or(v.parts) as parts, bool_or(v.finished) as finished, bool_or(v.sound) as sound,
               bool_or(v.opened_page) as opened_page, max(v.last_at) as last_at
          from public.release_reel_views v join public.employees e on e.id = v.employee_id
         where v.started_at >= v_from and v.started_at < v_to and e.is_role_simulator is not true
         group by v.employee_id, v.reel_id) w),
    'sources', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from (
        select reel_id as reel, source, count(*) as views, count(distinct employee_id) as people
          from public.release_reel_views where started_at >= v_from and started_at < v_to group by reel_id, source) s),
    'offers', (select coalesce(jsonb_agg(jsonb_build_object('person', employee_id, 'reel', reel_id, 'place', place,
                                                            'watched', watched_at is not null, 'put_off', put_off_at is not null)), '[]')
                 from public.release_reel_offers where last_shown_at >= v_from and first_shown_at < v_to),
    'counts', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from (
        select reel, sum(comments) as comments, sum(saves) as saves, sum(shares) as shares from (
          select reel_id as reel, 1 as comments, 0 as saves, 0 as shares from public.release_reel_comments
           where removed_at is null and created_at >= v_from and created_at < v_to
          union all
          select reel_id, 0, 1, 0 from public.release_reel_saves
           where taken_back_at is null and saved_at >= v_from and saved_at < v_to
          union all
          select reel_id, 0, 0, 1 from public.release_reel_shares where created_at >= v_from and created_at < v_to
        ) x group by reel) c),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'person_ids', ids) order by day), '[]') from (
        select (started_at at time zone 'Asia/Manila')::date as day, jsonb_agg(distinct employee_id) as ids
          from public.release_reel_views where started_at >= v_from and started_at < v_to group by 1) d)
  );
end;
$function$;

revoke all on function public._release_reel_staff(uuid) from public, anon, authenticated;
revoke all on function public.add_release_reel_comment(text, text, uuid, uuid[]) from public, anon;
revoke all on function public.remove_release_reel_comment(uuid) from public, anon;
revoke all on function public.set_release_reel_saved(text, boolean) from public, anon;
revoke all on function public.share_release_reel(text, text, uuid[], text) from public, anon;
revoke all on function public.my_release_reels() from public, anon;
revoke all on function public.record_release_reel_view(uuid, text, text, integer, integer, boolean, boolean, boolean) from public, anon;
revoke all on function public.record_release_reel_offer(text, text, text) from public, anon;
revoke all on function public.release_reel_report(date, date) from public, anon;
grant execute on function public.add_release_reel_comment(text, text, uuid, uuid[]) to authenticated;
grant execute on function public.remove_release_reel_comment(uuid) to authenticated;
grant execute on function public.set_release_reel_saved(text, boolean) to authenticated;
grant execute on function public.share_release_reel(text, text, uuid[], text) to authenticated;
grant execute on function public.my_release_reels() to authenticated;
grant execute on function public.record_release_reel_view(uuid, text, text, integer, integer, boolean, boolean, boolean) to authenticated;
grant execute on function public.record_release_reel_offer(text, text, text) to authenticated;
grant execute on function public.release_reel_report(date, date) to authenticated;
