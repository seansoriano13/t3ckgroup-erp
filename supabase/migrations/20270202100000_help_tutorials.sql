-- ==============================================================================
-- Help tutorials use the release reels' tables (docs/help-tutorials.md).
--
-- A help tutorial is a reel whose id starts with "help-", so comments, saves, shares
-- and views need nothing new. Three things do:
--
--   release_reel_views.source   two more ways in: the Help page, and the "?" on a page.
--   release_reel_report()       p_kind says which videos it counts: 'release' (the reels,
--                               as before, and still the default) or 'help'.
--   the notices                 say "a help video" when that is what it is.
--
-- SAFE TO RUN more than once. The app before this one keeps working: it calls the report
-- without p_kind.
-- ==============================================================================

alter table public.release_reel_views drop constraint if exists release_reel_views_source_check;
alter table public.release_reel_views add constraint release_reel_views_source_check
  check (source in ('whats_new', 'dashboard', 'release_notes', 'next', 'notification', 'link', 'help', 'page_help'));

-- A third argument makes a second function, so the two-argument one goes first.
drop function if exists public.release_reel_report(date, date);
create or replace function public.release_reel_report(p_from date default null, p_to date default null, p_kind text default 'release')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_from timestamptz := coalesce(p_from::timestamp at time zone 'Asia/Manila', '-infinity');
  v_help boolean := p_kind = 'help';
  v_to timestamptz := coalesce((p_to + 1)::timestamp at time zone 'Asia/Manila', 'infinity');
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only Super Admin can read how reels are used.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('release', 'help') then
    raise exception 'The report counts release reels or help tutorials.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'department', department) order by name), '[]')
                 from public.employees where is_deleted is not true and is_role_simulator is not true),
    'watches', (select coalesce(jsonb_agg(to_jsonb(w)), '[]') from (
        select v.employee_id as person, v.reel_id as reel, count(*) as views, sum(v.seconds) as seconds,
               bit_or(v.parts) as parts, bool_or(v.finished) as finished, bool_or(v.sound) as sound,
               bool_or(v.opened_page) as opened_page, max(v.last_at) as last_at
          from public.release_reel_views v join public.employees e on e.id = v.employee_id
         where v.started_at >= v_from and v.started_at < v_to and (v.reel_id like 'help-%') = v_help and e.is_role_simulator is not true
         group by v.employee_id, v.reel_id) w),
    'sources', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from (
        select reel_id as reel, source, count(*) as views, count(distinct employee_id) as people
          from public.release_reel_views where started_at >= v_from and started_at < v_to and (reel_id like 'help-%') = v_help group by reel_id, source) s),
    'offers', (select coalesce(jsonb_agg(jsonb_build_object('person', employee_id, 'reel', reel_id, 'place', place,
                                                            'watched', watched_at is not null, 'put_off', put_off_at is not null)), '[]')
                 from public.release_reel_offers where last_shown_at >= v_from and first_shown_at < v_to and (reel_id like 'help-%') = v_help),
    'counts', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from (
        select reel, sum(comments) as comments, sum(saves) as saves, sum(shares) as shares from (
          select reel_id as reel, 1 as comments, 0 as saves, 0 as shares from public.release_reel_comments
           where removed_at is null and created_at >= v_from and created_at < v_to
          union all
          select reel_id, 0, 1, 0 from public.release_reel_saves
           where taken_back_at is null and saved_at >= v_from and saved_at < v_to
          union all
          select reel_id, 0, 0, 1 from public.release_reel_shares where created_at >= v_from and created_at < v_to
        ) x where (reel like 'help-%') = v_help group by reel) c),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'person_ids', ids) order by day), '[]') from (
        select (started_at at time zone 'Asia/Manila')::date as day, jsonb_agg(distinct employee_id) as ids
          from public.release_reel_views where started_at >= v_from and started_at < v_to and (reel_id like 'help-%') = v_help group by 1) d)
  );
end;
$function$;
revoke all on function public.release_reel_report(date, date, text) from public, anon;
grant execute on function public.release_reel_report(date, date, text) to authenticated;

-- The same functions as in 20270202090000, with the notice's wording worked out.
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
  select p, v_me, 'REEL_MENTION', coalesce(v_name, 'Someone') || ' mentioned you on ' || case when p_reel like 'help-%' then 'a help video' else 'a reel' end, left(v_text, 280), v_ref
    from unnest(v_told) p where p <> v_me;

  if v_root is not null then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select distinct c.author_id, v_me, 'REEL_REPLY', coalesce(v_name, 'Someone') || ' replied on ' || case when p_reel like 'help-%' then 'a help video' else 'a reel' end, left(v_text, 280), v_ref
      from public.release_reel_comments c
      join public.employees e on e.id = c.author_id and e.is_deleted is not true
     where (c.id = v_root or c.parent_id = v_root) and c.removed_at is null
       and c.author_id <> v_me and not (c.author_id = any (v_told));
  else
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_me, 'REEL_COMMENT', coalesce(v_name, 'Someone') || ' commented on ' || case when p_reel like 'help-%' then 'a help video' else 'a reel' end, left(v_text, 280), v_ref
      from public.employees e
     where e.is_deleted is not true and e.id <> v_me and not (e.id = any (v_told))
       and exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'bug_reports'));
  end if;
  return v_id;
end;
$function$;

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
  select recipient_id, v_me, 'REEL_SHARED', coalesce(v_name, 'Someone') || ' shared ' || case when p_reel like 'help-%' then 'a help video' else 'a reel' end || ' with you',
         left(v_title || coalesce(': ' || v_note, ''), 420), p_reel
    from told;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'Pick at least one coworker.' using errcode = '22023';
  end if;
  return v_n;
end;
$function$;
