-- #1594 (spec #1584): the Activity banner reads "my approved Activities today" once, from this one function.
-- It returns the caller's own Activities only: filed by them, led by them, or listing them as a Participant.
-- Only an approved Activity counts (never pending, returned, declined or cancelled), and never a Group Task
-- Activity. One row per day of an Activity whose day is today in Manila (ADR 0039), soonest first.
-- The function is security definer so it can read the Participants, but the caller is decided inside it by
-- get_employee_id(), never by an argument, so nobody can ask for someone else's day.
-- Written as a file only. Apply it through the normal staging/prod path.

create or replace function public.my_activities_today()
returns table (
  request_id uuid,
  day_id uuid,
  activity_type text,
  purpose text,
  meeting_type text,
  meeting_link text,
  starts_at timestamptz,
  ends_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select r.id, d.id, r.activity_type, r.purpose, r.meeting_type, r.meeting_link, d.starts_at, d.ends_at
    from public.meeting_request_days d
    join public.meeting_requests r on r.id = d.request_id
   where public.get_employee_id() is not null
     and r.status = 'APPROVED'
     and r.activity_type <> 'GROUP_TASK'
     and (d.starts_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
     and (
       r.applicant_id = public.get_employee_id()
       or r.facilitator_id = public.get_employee_id()
       or exists (
         select 1 from public.meeting_request_participants p
          where p.request_id = r.id and p.employee_id = public.get_employee_id()
       )
     )
   order by d.starts_at, d.ends_at, r.id;
$function$;

revoke all on function public.my_activities_today() from public, anon;
grant execute on function public.my_activities_today() to authenticated;
