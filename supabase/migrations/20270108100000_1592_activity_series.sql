-- ============================================================================
-- #1592 (spec #1584): an Activity can repeat. The series, and filing it in one go.
--   Series   One row per series: who filed it and the rule (every N days, weeks or months; on which week days;
--            where it ends). The rule is kept so screens can say it in words. The dates are NOT worked out here:
--            the form works them out (Manila dates) and the database files exactly the list it is sent.
--   Dates    Each date is its own Activity (meeting_requests row), with its own day, Venue, status and reminder.
--            meeting_requests.series_id links them. series_anchor marks the ONE date that stands for the series in
--            the Approval Center: the first date that waits for HR (or the first date, when none does).
--   Filing   file_activity_series files every date by calling file_meeting_request for each, inside one call, so a
--            refusal on any date undoes all of them. Each date may carry its own Venue ("venue_id" in p_dates).
--            A booked Venue is refused with the date named, before anything is saved.
-- A trigger on meeting_requests stamps series_id and series_anchor from two transaction-local settings that only
-- file_activity_series sets, so file_meeting_request keeps its signature and no caller can attach a date to a
-- series by hand (clients cannot write meeting_requests at all).
-- SAFE TO RUN more than once.
-- ============================================================================

create table if not exists public.activity_series (
  id uuid primary key default gen_random_uuid(),
  filed_by uuid not null references public.employees(id),
  unit text not null,
  every_n integer not null default 1,
  weekdays smallint[] not null default '{}',
  starts_on date not null,
  ends_on date,
  ends_after integer,
  created_at timestamptz not null default now(),
  constraint activity_series_unit_check check (unit in ('day', 'week', 'month')),
  constraint activity_series_every_check check (every_n between 1 and 99),
  constraint activity_series_weekdays_check check (weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  constraint activity_series_one_end check ((ends_on is not null) <> (ends_after is not null)),
  constraint activity_series_after_check check (ends_after is null or ends_after between 1 and 400)
);
comment on table public.activity_series is
  '#1592: a repeating Activity. Each date is a meeting_requests row linked by series_id; this row keeps the rule.';
comment on column public.activity_series.weekdays is 'ISO week days, 1 = Monday to 7 = Sunday. Used by a weekly rule.';
comment on column public.activity_series.starts_on is 'The first date, a Manila date. A monthly rule repeats its day number.';

alter table public.activity_series enable row level security;
drop policy if exists activity_series_read on public.activity_series;
create policy activity_series_read on public.activity_series for select to authenticated using (true);
revoke all on public.activity_series from anon, authenticated;
grant select on public.activity_series to authenticated;

alter table public.meeting_requests add column if not exists series_id uuid references public.activity_series(id);
alter table public.meeting_requests add column if not exists series_anchor boolean not null default false;
comment on column public.meeting_requests.series_id is '#1592: the series this date belongs to. Null on a single Activity.';
comment on column public.meeting_requests.series_anchor is
  '#1592: the one date that stands for its series in the Approval Center (the first date waiting for HR).';
alter table public.meeting_requests drop constraint if exists meeting_requests_anchor_in_series;
alter table public.meeting_requests
  add constraint meeting_requests_anchor_in_series check (not series_anchor or series_id is not null);
create index if not exists meeting_requests_series_idx on public.meeting_requests (series_id) where series_id is not null;
create unique index if not exists meeting_requests_one_anchor_per_series
  on public.meeting_requests (series_id) where series_anchor;

-- Stamps the date being filed. Only file_activity_series sets these settings, and it is the one that created the
-- series in this same transaction, so the check below is a seat belt, not the rule.
create or replace function public.meeting_requests_series_stamp()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_series text := nullif(current_setting('activity.series_id', true), '');
begin
  if v_series is null then
    return new;
  end if;
  if not exists (select 1 from public.activity_series s where s.id = v_series::uuid and s.filed_by = new.applicant_id) then
    raise exception 'That series was not filed by this person.' using errcode = '42501';
  end if;
  new.series_id := v_series::uuid;
  new.series_anchor := coalesce(current_setting('activity.series_anchor', true), '') = 'on';
  return new;
end;
$function$;

drop trigger if exists meeting_requests_series_stamp on public.meeting_requests;
create trigger meeting_requests_series_stamp before insert on public.meeting_requests
  for each row execute function public.meeting_requests_series_stamp();

-- File every date of a series, all or nothing.
--   p_dates   [{ "starts_at", "ends_at", "venue_id"? }] one entry per date; a date without venue_id uses p_venue_id.
--   rule      p_unit day|week|month, p_every, p_weekdays (ISO), and exactly one of p_ends_on / p_ends_after.
-- Returns { series_id, anchor_id, ids, status } where status is the anchor's.
create or replace function public.file_activity_series(
  p_dates jsonb,
  p_unit text,
  p_every integer,
  p_weekdays integer[],
  p_ends_on date,
  p_ends_after integer,
  p_facilitator_id uuid,
  p_purpose text,
  p_venue_id uuid default null,
  p_guests text[] default '{}',
  p_participant_ids uuid[] default '{}',
  p_meeting_type text default null,
  p_meeting_link text default null,
  p_guest_emails text[] default '{}',
  p_activity_type text default 'MEETING'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_applicant uuid := public.get_employee_id();
  v_atype text := upper(coalesce(p_activity_type, 'MEETING'));
  v_unit text := lower(coalesce(p_unit, ''));
  v_series uuid;
  v_n integer;
  v_distinct integer;
  v_anchor integer;
  v_i integer := 0;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_status text;
  v_anchor_id uuid;
  v_venue uuid;
  v_label text;
  r record;
  h record;
begin
  if v_applicant is null then
    raise exception 'Sign in to file an Activity.' using errcode = '42501';
  end if;
  if v_atype not in ('MEETING', 'ADMIN_TASK', 'OPERATIONS_TASK', 'EVENT') then
    raise exception 'Only a Meeting, an Admin Task, an Operations Task or an Event can repeat.' using errcode = '22023';
  end if;
  if v_unit not in ('day', 'week', 'month') then
    raise exception 'Choose how often the Activity repeats.' using errcode = '22023';
  end if;
  if coalesce(p_every, 0) not between 1 and 99 then
    raise exception 'Repeat every 1 to 99 days, weeks or months.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(p_weekdays, '{}')) w where w not between 1 and 7) then
    raise exception 'Choose week days from Monday to Sunday.' using errcode = '22023';
  end if;
  if (p_ends_on is null) = (p_ends_after is null) then
    raise exception 'End the series on a date or after a number of times.' using errcode = '22023';
  end if;
  if p_ends_after is not null and p_ends_after not between 1 and 400 then
    raise exception 'A series can end after 1 to 400 times.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_dates) <> 'array' then
    raise exception 'Send the dates the series will create.' using errcode = '22023';
  end if;

  select count(*), count(distinct (x.starts_at at time zone 'Asia/Manila')::date)
    into v_n, v_distinct
    from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid);
  if v_n < 2 then
    raise exception 'A repeating Activity needs at least two dates.' using errcode = '22023';
  end if;
  if v_n > 400 then
    raise exception 'A series can have at most 400 dates.' using errcode = '22023';
  end if;
  if v_n <> v_distinct then
    raise exception 'Each date can be on the list once.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
    where x.starts_at is null or x.ends_at is null
  ) then
    raise exception 'Every date needs a start and an end.' using errcode = '22023';
  end if;

  -- The date that stands for the series with HR: the first one that waits for HR, else the first date.
  v_anchor := 1;
  for r in
    select x.venue_id, row_number() over (order by x.starts_at) as pos
      from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
     order by x.starts_at
  loop
    if public.activity_needs_hr(v_atype, case when v_atype = 'MEETING' then coalesce(r.venue_id, p_venue_id) end, v_applicant) then
      v_anchor := r.pos;
      exit;
    end if;
  end loop;

  -- A booked Venue refuses the whole series before anything is saved, and names the date.
  for r in
    select x.starts_at, x.ends_at, coalesce(x.venue_id, p_venue_id) as venue_id
      from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
     order by x.starts_at
  loop
    if v_atype = 'MEETING' and r.venue_id is not null then
      select * into h from public.meeting_request_holder(r.venue_id, r.starts_at, r.ends_at);
      if found then
        raise exception '%: % is already held % to % for "%" (requested by %). Nothing was filed.',
          to_char(r.starts_at at time zone 'Asia/Manila', 'FMDay, FMMon FMDD, YYYY'),
          coalesce(h.venue_name, 'That Venue'),
          to_char(h.starts_at at time zone 'Asia/Manila', 'FMHH12:MI AM'),
          to_char(h.ends_at at time zone 'Asia/Manila', 'FMHH12:MI AM'),
          h.purpose, h.applicant_name
          using errcode = '23P01';
      end if;
    end if;
  end loop;

  insert into public.activity_series (filed_by, unit, every_n, weekdays, starts_on, ends_on, ends_after)
  select v_applicant, v_unit, p_every, coalesce(p_weekdays, '{}')::smallint[],
         (min(x.starts_at) at time zone 'Asia/Manila')::date, p_ends_on, p_ends_after
    from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
  returning id into v_series;

  perform set_config('activity.series_id', v_series::text, true);

  for r in
    select x.starts_at, x.ends_at, coalesce(x.venue_id, p_venue_id) as venue_id
      from jsonb_to_recordset(p_dates) as x(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
     order by x.starts_at
  loop
    v_i := v_i + 1;
    v_venue := case when v_atype = 'MEETING' then r.venue_id end;
    v_label := to_char(r.starts_at at time zone 'Asia/Manila', 'FMDay, FMMon FMDD, YYYY');
    perform set_config('activity.series_anchor', case when v_i = v_anchor then 'on' else 'off' end, true);
    begin
      v_id := public.file_meeting_request(
        p_venue_id := v_venue,
        p_starts_at := r.starts_at,
        p_ends_at := r.ends_at,
        p_facilitator_id := p_facilitator_id,
        p_purpose := p_purpose,
        p_guests := p_guests,
        p_participant_ids := p_participant_ids,
        p_meeting_type := p_meeting_type,
        p_meeting_link := p_meeting_link,
        p_guest_emails := p_guest_emails,
        p_activity_type := v_atype
      );
    exception when others then
      -- Name the date; the whole call is undone by the error.
      raise exception '%: %', v_label, sqlerrm using errcode = sqlstate;
    end;
    v_ids := v_ids || v_id;
    if v_i = v_anchor then
      v_anchor_id := v_id;
    end if;
  end loop;

  perform set_config('activity.series_id', '', true);
  perform set_config('activity.series_anchor', '', true);

  select m.status into v_status from public.meeting_requests m where m.id = v_anchor_id;
  return jsonb_build_object('series_id', v_series, 'anchor_id', v_anchor_id, 'ids', to_jsonb(v_ids), 'status', v_status);
end;
$function$;

revoke all on function public.file_activity_series(jsonb, text, integer, integer[], date, integer, uuid, text, uuid, text[], uuid[], text, text, text[], text) from public, anon;
grant execute on function public.file_activity_series(jsonb, text, integer, integer[], date, integer, uuid, text, uuid, text[], uuid[], text, text, text[], text) to authenticated;
