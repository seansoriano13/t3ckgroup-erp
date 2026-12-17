-- #1609 (spec #1596): the usage tracker and the Usage tab of the Activity Log.
--
-- New table, functions, policy and job only; nothing that exists changes. Safe to run twice, and safe on
-- a live database: an older copy of the app never calls any of this.
--
--   page_visits            one row per person, per page, per day (Asia/Manila): a visit count and the first
--                          and last visit time. A page is its plain name ("IPAS", "My Tasks"), never an
--                          address, a record number or search text. Only Super Admin reads it; nobody
--                          writes it directly.
--   record_page_visits()   the only way in. One call takes a whole batch and adds to today's counts for the
--                          caller only. It bounds what it takes: at most 40 entries, a name of 1 to 60
--                          characters of plain words, 1 to 500 visits an entry, at most 60 different pages a person a day.
--   usage_overview()       Super Admin only. One read that aggregates in the database (the table is never
--                          pulled row by row, so the 1000-row cap does not matter): active people per day,
--                          the most used pages, and each person's last time online.
--   page_visits_cleanup()  deletes rows older than 90 days. Run daily by pg_cron (skipped where pg_cron is
--                          not installed, like a plain local database).

create table if not exists public.page_visits (
  person_id uuid not null references public.employees(id) on delete cascade,
  page text not null check (char_length(page) between 1 and 60),
  day date not null,
  visits integer not null default 1 check (visits > 0),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  primary key (person_id, page, day)
);

create index if not exists page_visits_day_idx on public.page_visits (day);
create index if not exists page_visits_person_last_idx on public.page_visits (person_id, last_at desc);

comment on table public.page_visits is
  'Usage tracker (#1609). One row per person, page name and Manila day. Page names only: never an address, record number or search text. Rows older than 90 days are deleted daily.';

alter table public.page_visits enable row level security;

revoke all on table public.page_visits from public, anon, authenticated;
grant select on table public.page_visits to authenticated;
grant all on table public.page_visits to service_role;

drop policy if exists "Super Admin reads page visits" on public.page_visits;
create policy "Super Admin reads page visits" on public.page_visits
  for select to authenticated
  using (public.is_super_admin() = true);

-- One batch in. [{ "page": "IPAS", "visits": 3 }, ...]. Writes the caller's own rows only: the person is
-- taken from the token, never from the batch. Bad entries are skipped, not raised, so one odd entry never
-- costs the rest of the batch.
create or replace function public.record_page_visits(p_visits jsonb)
returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_day date := (now() at time zone 'Asia/Manila')::date;
  v_today integer;
begin
  if v_me is null then
    raise exception 'Sign in to record page visits.' using errcode = '42501';
  end if;
  if p_visits is null or jsonb_typeof(p_visits) <> 'array' then
    raise exception 'A batch is a list of page visits.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_visits) > 40 then
    raise exception 'A batch holds at most 40 pages.' using errcode = '22023';
  end if;

  select count(*) into v_today from public.page_visits where person_id = v_me and day = v_day;

  with incoming as (
    select btrim(e ->> 'page') as page,
           least(1000, sum(
             case when (e ->> 'visits') ~ '^[0-9]{1,4}$' then least(greatest((e ->> 'visits')::integer, 1), 500) else 1 end
           ))::integer as n
      from jsonb_array_elements(p_visits) as e
     where jsonb_typeof(e) = 'object'
       and jsonb_typeof(e -> 'page') = 'string'
       and char_length(btrim(e ->> 'page')) between 1 and 60
       and (e ->> 'page') !~ '[[:cntrl:]]'
       -- Belt and braces for privacy: a page name is plain words, so an address piece or a record number
       -- (a run of three digits, like S07696) is not a page name and is never stored.
       and (e ->> 'page') !~ '[/?#=\\]'
       and (e ->> 'page') !~ '[0-9]{3}'
     group by btrim(e ->> 'page')
  ),
  tagged as (
    select i.page, i.n,
           exists (select 1 from public.page_visits p where p.person_id = v_me and p.day = v_day and p.page = i.page) as known
      from incoming i
  ),
  ranked as (
    select t.*, row_number() over (partition by t.known order by t.page) as rn from tagged t
  )
  insert into public.page_visits as pv (person_id, page, day, visits, first_at, last_at)
  select v_me, r.page, v_day, r.n, now(), now()
    from ranked r
   where r.known or r.rn <= greatest(0, 60 - v_today)
  on conflict (person_id, page, day)
  do update set visits = least(pv.visits + excluded.visits, 1000000), last_at = now();
end;
$function$;

-- The Usage tab's read, Super Admin only. A range is at most 90 Manila days.
--   days    every day of the range: how many people were active, and who (ids)
--   pages   the most used pages: visits and people
--   people  every active employee with their last time online (over all kept rows, so a person with no
--           visits in the range still shows, with the visits in the range as 0)
create or replace function public.usage_overview(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
declare
  v_result jsonb;
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only Super Admin can read usage.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 89 then
    raise exception 'Pick a range of 1 to 90 days.' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'days', (
      select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'people', coalesce(a.people, 0), 'person_ids', coalesce(a.ids, '[]'::jsonb)) order by d.day), '[]'::jsonb)
        from generate_series(0, p_to - p_from) as g(i)
        cross join lateral (select (p_from + g.i) as day) d
        left join (
          select pv.day, count(distinct pv.person_id)::integer as people, jsonb_agg(distinct pv.person_id) as ids
            from public.page_visits pv
           where pv.day between p_from and p_to
           group by pv.day
        ) a on a.day = d.day
    ),
    'pages', (
      select coalesce(jsonb_agg(jsonb_build_object('page', t.page, 'visits', t.visits, 'people', t.people) order by t.visits desc, t.page), '[]'::jsonb)
        from (
          select pv.page, sum(pv.visits)::integer as visits, count(distinct pv.person_id)::integer as people
            from public.page_visits pv
           where pv.day between p_from and p_to
           group by pv.page
           order by sum(pv.visits) desc, pv.page
           limit 50
        ) t
    ),
    'people', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.id, 'name', x.name, 'department', x.department,
               'last_online', x.last_online, 'visits', x.visits, 'days', x.days
             ) order by x.last_online desc nulls last, x.name), '[]'::jsonb)
        from (
          select e.id, e.name, e.department,
                 (select max(pv.last_at) from public.page_visits pv where pv.person_id = e.id) as last_online,
                 coalesce(r.visits, 0)::integer as visits,
                 coalesce(r.days, 0)::integer as days
            from public.employees e
            left join (
              select pv.person_id, sum(pv.visits) as visits, count(distinct pv.day) as days
                from public.page_visits pv
               where pv.day between p_from and p_to
               group by pv.person_id
            ) r on r.person_id = e.id
           where not coalesce(e.is_deleted, false) or r.person_id is not null
        ) x
    )
  ) into v_result;

  return v_result;
end;
$function$;

-- The daily cleanup: rows older than 90 days. Returns how many it deleted.
create or replace function public.page_visits_cleanup()
returns integer
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the daily job).
declare
  v_n integer;
begin
  delete from public.page_visits where day < (now() at time zone 'Asia/Manila')::date - 90;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;

revoke all on function public.record_page_visits(jsonb) from public, anon;
grant execute on function public.record_page_visits(jsonb) to authenticated;
revoke all on function public.usage_overview(date, date) from public, anon;
grant execute on function public.usage_overview(date, date) to authenticated;
revoke all on function public.page_visits_cleanup() from public, anon, authenticated;
grant execute on function public.page_visits_cleanup() to service_role;

-- Daily, 03:15 Manila (19:15 UTC). Skipped where pg_cron is not installed.
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobname) from cron.job where jobname = 'page-visits-cleanup';
    perform cron.schedule('page-visits-cleanup', '15 19 * * *', $job$select public.page_visits_cleanup();$job$);
  end if;
end;
$cron$;
