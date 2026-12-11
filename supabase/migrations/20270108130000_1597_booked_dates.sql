-- ============================================================================
-- #1597 (spec #1584): the booked dates of a series, read in one call before sending.
-- activity_booked_dates takes every date the form is about to file, each with the Venue it would use
-- ([{ starts_at, ends_at, venue_id }]), and returns the Activity that already holds each booked one.
-- One round trip for the whole list, however many dates it has. It is a convenience only: the database
-- rule (ADR 0038, the venue clash trigger) still decides when the series is filed.
-- `p_exclude_series` leaves out the dates of one series, so a series being edited (#1602) does not clash
-- with its own dates. Holders are the same statuses the clash rule counts. Safe to run twice.
-- ============================================================================

create or replace function public.activity_booked_dates(
  p_items jsonb,
  p_exclude_series uuid default null
)
returns table (
  item_date date,
  venue_id uuid,
  holder_id uuid,
  purpose text,
  starts_at timestamptz,
  ends_at timestamptz,
  applicant_name text,
  venue_name text
)
language sql
stable
security definer
set search_path = public
as $function$
  select (w.starts_at at time zone 'Asia/Manila')::date, w.venue_id, h.id, h.purpose, h.starts_at, h.ends_at, h.applicant_name, h.venue_name
    from jsonb_to_recordset(
           case when jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) <= 400 then p_items else '[]'::jsonb end
         ) as w(starts_at timestamptz, ends_at timestamptz, venue_id uuid)
    cross join lateral (
      select m.id, m.purpose, d.starts_at, d.ends_at, e.name as applicant_name, v.name as venue_name
        from public.meeting_requests m
        join public.meeting_request_days d on d.request_id = m.id
        join public.employees e on e.id = m.applicant_id
        join public.calendar_venues v on v.id = m.venue_id
       where m.venue_id = w.venue_id
         and m.status in ('PENDING_HEAD', 'PENDING_HR', 'RETURNED', 'APPROVED')
         and tstzrange(d.starts_at, d.ends_at, '[)') && tstzrange(w.starts_at, w.ends_at, '[)')
         and (p_exclude_series is null or m.series_id is distinct from p_exclude_series)
       order by d.starts_at
       limit 1
    ) h
   where public.get_employee_id() is not null
     and w.venue_id is not null
     and w.starts_at is not null
     and w.ends_at is not null;
$function$;

revoke all on function public.activity_booked_dates(jsonb, uuid) from public, anon;
grant execute on function public.activity_booked_dates(jsonb, uuid) to authenticated;
