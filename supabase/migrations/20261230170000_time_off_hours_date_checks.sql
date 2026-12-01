-- #1320 (spec #1317, tracker B2): the server refuses impossible hours and dates
-- on Time Off and overtime requests.
--
--   * hours > 0 and hours <= 24 on overtime_requests, offset_leaves and
--     undertime_requests (sil_leaves and lwop_leaves already refuse 0 or less).
--   * date within a year (366 days) either side of the day the row was filed,
--     on all five tables. Measured from created_at, not today, so a row stays
--     valid as it ages and can still be decided or withdrawn later.
--
-- CHECK constraints only (#1318 owns the trigger rules). Added NOT VALID:
-- staging holds the E2E test rows (-5, 0, 500 hrs, 9999-12-31) and prod holds
-- one offset row dated year 0026. New and changed rows are checked; old rows
-- are left alone until fixed by hand, then each constraint can be VALIDATEd.

alter table public.overtime_requests drop constraint if exists overtime_requests_hours_range_check;
alter table public.overtime_requests add constraint overtime_requests_hours_range_check
  check (hours > 0 and hours <= 24) not valid;

alter table public.offset_leaves drop constraint if exists offset_leaves_hours_range_check;
alter table public.offset_leaves add constraint offset_leaves_hours_range_check
  check (hours > 0 and hours <= 24) not valid;

alter table public.undertime_requests drop constraint if exists undertime_requests_hours_range_check;
alter table public.undertime_requests add constraint undertime_requests_hours_range_check
  check (hours > 0 and hours <= 24) not valid;

alter table public.overtime_requests drop constraint if exists overtime_requests_date_range_check;
alter table public.overtime_requests add constraint overtime_requests_date_range_check
  check (date between (coalesce(created_at, now()))::date - 366 and (coalesce(created_at, now()))::date + 366) not valid;

alter table public.offset_leaves drop constraint if exists offset_leaves_date_range_check;
alter table public.offset_leaves add constraint offset_leaves_date_range_check
  check (date between (coalesce(created_at, now()))::date - 366 and (coalesce(created_at, now()))::date + 366) not valid;

alter table public.sil_leaves drop constraint if exists sil_leaves_date_range_check;
alter table public.sil_leaves add constraint sil_leaves_date_range_check
  check (date between (coalesce(created_at, now()))::date - 366 and (coalesce(created_at, now()))::date + 366) not valid;

alter table public.lwop_leaves drop constraint if exists lwop_leaves_date_range_check;
alter table public.lwop_leaves add constraint lwop_leaves_date_range_check
  check (date between (coalesce(created_at, now()))::date - 366 and (coalesce(created_at, now()))::date + 366) not valid;

alter table public.undertime_requests drop constraint if exists undertime_requests_date_range_check;
alter table public.undertime_requests add constraint undertime_requests_date_range_check
  check (date between (coalesce(created_at, now()))::date - 366 and (coalesce(created_at, now()))::date + 366) not valid;
