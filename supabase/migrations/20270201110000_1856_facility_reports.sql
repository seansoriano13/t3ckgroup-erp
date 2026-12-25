-- ==============================================================================
-- #1856 (spec #782): report an area that needs cleaning.
--
-- One open report per area; whoever reports while it is open joins it. It closes
-- with the button or by a tick (a trigger on facility_area_days, so the tick
-- functions of #1854 are not redefined); undoing that tick opens it again.
-- Photos sit in the private facility-photos bucket, under the sender's own id.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ==============================================================================

create table if not exists public.facility_reports (
  id uuid primary key default gen_random_uuid(),
  area_id uuid not null references public.facility_areas (id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'closed', 'taken_back')),
  created_at timestamptz not null default clock_timestamp(),
  closed_by uuid,
  closed_at timestamptz,
  closed_how text check (closed_how in ('button', 'tick')),
  after_photos jsonb not null default '[]'
);

create unique index if not exists facility_reports_one_open_per_area
  on public.facility_reports (area_id) where status = 'open';

-- The people on a report, the first one too.
create table if not exists public.facility_report_people (
  report_id uuid not null references public.facility_reports (id) on delete cascade,
  employee_id uuid not null,
  note text,
  photos jsonb not null default '[]',
  created_at timestamptz not null default clock_timestamp(),
  taken_back_at timestamptz,
  -- Set when they were told it is done, so a reopened report tells them once only.
  told_at timestamptz,
  primary key (report_id, employee_id)
);

-- Functions

-- Any active employee reads; only the functions below write.
do $$
declare t text;
begin
  foreach t in array array['facility_reports', 'facility_report_people'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (exists (select 1 from public.employees e
                         where e.id = (select public.get_employee_id()) and e.is_deleted is not true))',
      t || '_read', t);
  end loop;
end $$;

-- Photos ----------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('facility-photos', 'facility-photos', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- No update or delete policy: a photo is never changed or removed from the browser.
drop policy if exists "facility_photos_insert" on storage.objects;
create policy "facility_photos_insert"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'facility-photos'
  and name ~ ('^' || (select public.get_employee_id())::text || '/[^/]+$')
  and exists (select 1 from public.employees e
               where e.id = (select public.get_employee_id()) and e.is_deleted is not true)
);

drop policy if exists "facility_photos_select" on storage.objects;
create policy "facility_photos_select"
on storage.objects for select
to authenticated
using (
  bucket_id = 'facility-photos'
  and exists (select 1 from public.employees e
               where e.id = (select public.get_employee_id()) and e.is_deleted is not true)
);

-- The photos a person sends, as [{path, name}]: each one their own upload.
create or replace function public._facility_photos(p_photos jsonb, p_actor uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_clean jsonb;
begin
  if p_photos is null or p_photos = 'null'::jsonb then
    return '[]';
  end if;
  if jsonb_typeof(p_photos) <> 'array' then
    raise exception 'The photos must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_photos) > 5 then
    raise exception 'You can add up to 5 photos.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_photos) x
     where coalesce(x ->> 'path', '') !~ ('^' || p_actor::text || '/[^/]+$')
        or not exists (select 1 from storage.objects o
                        where o.bucket_id = 'facility-photos' and o.name = x ->> 'path')
  ) then
    raise exception 'A photo did not upload properly. Add it again.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('path', x.photo ->> 'path',
                                               'name', coalesce(nullif(x.photo ->> 'name', ''), 'Photo'))
                            order by x.place), '[]')
    into v_clean
    from jsonb_array_elements(p_photos) with ordinality as x(photo, place);
  return v_clean;
end;
$function$;

-- Tells the people on a closed report, once each, except whoever closed it.
create or replace function public._facility_report_tell(p_report uuid, p_area uuid, p_closer uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  with told as (
    update public.facility_report_people
       set told_at = clock_timestamp()
     where report_id = p_report and taken_back_at is null and told_at is null
       and employee_id is distinct from p_closer
    returning employee_id
  )
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select t.employee_id, p_closer, 'FACILITY_REPORT_DONE', 'Cleaned', a.name || ': your report is done.', p_area::text
    from told t
    join public.employees e on e.id = t.employee_id and e.is_deleted is not true
    join public.facility_areas a on a.id = p_area;
end;
$function$;

-- Reporting -------------------------------------------------------------------

create or replace function public.facilities_report(p_area uuid, p_note text default null, p_photos jsonb default null)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_name text;
  v_active boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_photos jsonb;
  v_report uuid;
  v_first boolean := false;
  v_mine public.facility_report_people;
begin
  if v_actor is null
     or not exists (select 1 from public.employees e where e.id = v_actor and e.is_deleted is not true) then
    raise exception 'Only employees can report an area.' using errcode = '42501';
  end if;
  -- Two reports of one area wait here, so the second joins the first.
  select name, active into v_name, v_active from public.facility_areas where id = p_area for no key update;
  if not found then
    raise exception 'That area does not exist.' using errcode = 'P0002';
  end if;
  if not v_active then
    raise exception 'That area has been retired.' using errcode = '22023';
  end if;
  if length(v_note) > 500 then
    raise exception 'Keep the note to 500 characters.' using errcode = '22023';
  end if;
  v_photos := public._facility_photos(p_photos, v_actor);

  select id into v_report from public.facility_reports where area_id = p_area and status = 'open';
  if v_report is null then
    insert into public.facility_reports (area_id) values (p_area) returning id into v_report;
    v_first := true;
  end if;

  select * into v_mine from public.facility_report_people where report_id = v_report and employee_id = v_actor;
  if v_mine.employee_id is null then
    insert into public.facility_report_people (report_id, employee_id, note, photos)
    values (v_report, v_actor, v_note, v_photos);
  elsif v_mine.taken_back_at is not null then
    update public.facility_report_people
       set note = v_note, photos = v_photos, created_at = clock_timestamp(), taken_back_at = null, told_at = null
     where report_id = v_report and employee_id = v_actor;
  else
    -- Already on it: more for the same report, or nothing new.
    if v_note is null and v_photos = '[]' then
      return v_report;
    end if;
    if jsonb_array_length(v_mine.photos) + jsonb_array_length(v_photos) > 5 then
      raise exception 'You can add up to 5 photos.' using errcode = '22023';
    end if;
    update public.facility_report_people
       set note = coalesce(v_note, note), photos = photos || v_photos, told_at = null
     where report_id = v_report and employee_id = v_actor;
  end if;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (p_area, public.facilities_today(), case when v_first then 'reported' else 'report_joined' end, v_actor,
          jsonb_build_object('report_id', v_report, 'note', v_note, 'photos', v_photos));

  if v_first then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select h.id, v_actor, 'FACILITY_REPORT', 'Needs cleaning', v_name || coalesce(': ' || v_note, ''), p_area::text
      from public._access_people('facilities') as h(id)
     where h.id <> v_actor;
  end if;
  return v_report;
end;
$function$;

-- Closing with the button also marks the area clean for the day.
create or replace function public.facilities_close_report(p_report uuid, p_date date, p_after_photos jsonb default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public._facilities_assert_may_tick(p_date); -- the caller check
  v_area uuid;
  v_active boolean;
  v_photos jsonb;
begin
  select area_id into v_area from public.facility_reports where id = p_report;
  if not found then
    raise exception 'That report does not exist.' using errcode = 'P0002';
  end if;
  -- The area first, as the tick and the report do.
  select active into v_active from public.facility_areas where id = v_area for no key update;
  v_photos := public._facility_photos(p_after_photos, v_actor);

  update public.facility_reports
     set status = 'closed', closed_by = v_actor, closed_at = clock_timestamp(), closed_how = 'button',
         after_photos = v_photos
   where id = p_report and status = 'open';
  if not found then
    raise exception 'That report is already closed. Refresh the page.' using errcode = '22023';
  end if;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (v_area, p_date, 'report_closed', v_actor,
          jsonb_build_object('report_id', p_report, 'how', 'button', 'photos', v_photos));
  if v_active then
    perform public.facilities_tick(v_area, p_date);
  end if;
  perform public._facility_report_tell(p_report, v_area, v_actor);
end;
$function$;

create or replace function public.facilities_take_back_report(p_report uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_area uuid;
  v_status text;
  v_taken timestamptz;
  v_ended boolean;
begin
  select area_id into v_area from public.facility_reports where id = p_report;
  perform 1 from public.facility_areas where id = v_area for no key update;
  select r.status, p.taken_back_at into v_status, v_taken
    from public.facility_report_people p
    join public.facility_reports r on r.id = p.report_id
   where p.report_id = p_report and p.employee_id = v_actor;
  -- The caller check: only someone on the report.
  if not found then
    raise exception 'Only the person who reported can take it back.' using errcode = '42501';
  end if;
  if v_taken is not null then
    return;
  end if;
  if v_status <> 'open' then
    raise exception 'That report is already closed.' using errcode = '22023';
  end if;

  update public.facility_report_people set taken_back_at = clock_timestamp()
   where report_id = p_report and employee_id = v_actor;
  v_ended := not exists (select 1 from public.facility_report_people
                          where report_id = p_report and taken_back_at is null);
  if v_ended then
    update public.facility_reports set status = 'taken_back' where id = p_report;
  end if;

  insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
  values (v_area, public.facilities_today(), 'report_taken_back', v_actor,
          jsonb_build_object('report_id', p_report, 'ended', v_ended));
end;
$function$;

-- A tick closes the open report; undoing that tick opens it again ---------------

create or replace function public._facility_reports_follow_day()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: a trigger on facility_area_days, which only the definer functions write.
declare
  v_report uuid;
begin
  if tg_op = 'DELETE' then
    if old.status = 'clean' then
      -- "That tick": closed by a tick, at the time on the row now going.
      update public.facility_reports r
         set status = 'open', closed_by = null, closed_at = null, closed_how = null
       where r.area_id = old.area_id and r.status = 'closed' and r.closed_how = 'tick' and r.closed_at = old.done_at
         and not exists (select 1 from public.facility_reports o where o.area_id = old.area_id and o.status = 'open')
      returning r.id into v_report;
      if v_report is not null then
        insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
        values (old.area_id, old.work_date, 'report_reopened', public.get_employee_id(),
                jsonb_build_object('report_id', v_report));
      end if;
    end if;
    return old;
  end if;

  if new.status = 'clean' then
    update public.facility_reports
       set status = 'closed', closed_by = new.done_by, closed_at = new.done_at, closed_how = 'tick'
     where area_id = new.area_id and status = 'open'
    returning id into v_report;
    if v_report is not null then
      insert into public.facility_events (area_id, work_date, kind, actor_id, detail)
      values (new.area_id, new.work_date, 'report_closed', new.done_by,
              jsonb_build_object('report_id', v_report, 'how', 'tick'));
      perform public._facility_report_tell(v_report, new.area_id, new.done_by);
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists facility_area_days_reports on public.facility_area_days;
create trigger facility_area_days_reports
  after insert or update of status or delete on public.facility_area_days
  for each row execute function public._facility_reports_follow_day();

revoke all on function public._facility_photos(jsonb, uuid) from public, anon, authenticated;
revoke all on function public._facility_report_tell(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public._facility_reports_follow_day() from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'facilities_report(uuid, text, jsonb)', 'facilities_close_report(uuid, date, jsonb)',
    'facilities_take_back_report(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- The app reads the new shape at once.
notify pgrst, 'reload schema';
