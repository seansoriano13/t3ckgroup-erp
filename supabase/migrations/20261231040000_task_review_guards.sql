-- Task review fields and Group Task ratings.
-- Review fields on tasks and Group Tasks are written by reviewers; an evaluator's Group Task
-- ratings are saved by one function in a single step.

-- 1. tasks: review columns are written by the reviewing head, HR or a Super Admin.
create or replace function public.tasks_guard_review()
returns trigger language plpgsql set search_path = public as $$
declare
  v_me uuid := public.get_employee_id();
  v_reviewer boolean;
  v_owner uuid;
  v_reported uuid;
begin
  if current_user not in ('authenticated', 'anon') or auth.uid() is null then
    return new;
  end if;
  -- Reviewers are worked out from the saved task, not from the values being written.
  if tg_op = 'INSERT' then
    v_owner := new.logged_by;
    v_reported := new.reported_to;
  else
    v_owner := old.logged_by;
    v_reported := old.reported_to;
  end if;
  v_reviewer := coalesce(
    public.is_super_admin() or public.is_hr()
    or (v_reported = v_me and v_owner is distinct from v_me)
    or (public.is_head() and exists (
          select 1 from public.employees me join public.employees creator on creator.id = v_owner
          where me.id = v_me and not (me.department is distinct from creator.department))),
    false);
  if v_reviewer then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status in ('COMPLETED', 'NOT APPROVED') or coalesce(new.grade, 0) <> 0
       or new.evaluated_by is not null or coalesce(new.hr_verified, false) then
      raise exception 'Only the reviewing head or HR can record a review' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.status is distinct from old.status and new.status in ('COMPLETED', 'NOT APPROVED'))
     or (new.grade is distinct from old.grade and coalesce(new.grade, 0) <> 0)
     or (new.evaluated_by is distinct from old.evaluated_by and new.evaluated_by is not null)
     or (new.evaluated_at is distinct from old.evaluated_at and new.evaluated_at is not null) then
    raise exception 'Only the reviewing head or HR can record a review' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_tasks_guard_review on public.tasks;
create trigger trg_tasks_guard_review before insert or update on public.tasks
  for each row execute function public.tasks_guard_review();

-- 2. committee_tasks: an update is limited to the Group Tasks the person can see.
drop policy if exists "Allow update for authenticated users" on public.committee_tasks;
drop policy if exists "committee_tasks_update" on public.committee_tasks;
create policy "committee_tasks_update" on public.committee_tasks
  for update to authenticated
  using (public.committee_task_visible(id))
  with check (public.committee_task_visible(id));

-- 3. committee_tasks: HR fields are written by HR; ratings go through group_task_rate_members.
create or replace function public.committee_tasks_guard_review()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') or auth.uid() is null then
    return new;
  end if;

  if new.hr_verified is distinct from old.hr_verified
     or new.hr_verified_at is distinct from old.hr_verified_at
     or new.hr_verified_by is distinct from old.hr_verified_by
     or (new.hr_remarks is distinct from old.hr_remarks and new.hr_remarks is not null)
     or (new.status is distinct from old.status and new.status = 'HR_VERIFIED') then
    if not (public.is_hr() or public.is_super_admin()) then
      raise exception 'Only HR can verify a Group Task' using errcode = '42501';
    end if;
  end if;

  if new.status is distinct from old.status and new.status = 'HR_PENDING'
     and not public.can_manage_group_tasks() then
    raise exception 'Ratings are submitted with the rating button' using errcode = '42501';
  end if;

  if new.created_by is distinct from old.created_by and not public.can_manage_group_tasks() then
    raise exception 'Only a manager can change who created a Group Task' using errcode = '42501';
  end if;

  if new.evaluator_id is distinct from old.evaluator_id
     and not (public.can_manage_group_tasks() or old.created_by = public.get_employee_id()) then
    raise exception 'Only the creator or a manager can change the evaluator' using errcode = '42501';
  end if;

  return new;
end $$;

drop trigger if exists trg_committee_tasks_guard_review on public.committee_tasks;
create trigger trg_committee_tasks_guard_review before update on public.committee_tasks
  for each row execute function public.committee_tasks_guard_review();

-- 4. committee_task_members: grades are written by the rating function or a manager.
create or replace function public.committee_task_members_guard_grade()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') or auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if (coalesce(new.grade, 0) <> 0 or new.rated_by is not null)
       and not public.can_manage_group_tasks() then
      raise exception 'Grades are saved with the rating button' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.grade is distinct from old.grade
      or new.grade_remarks is distinct from old.grade_remarks
      or new.rated_at is distinct from old.rated_at
      or new.rated_by is distinct from old.rated_by)
     and not public.can_manage_group_tasks() then
    raise exception 'Grades are saved with the rating button' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_committee_task_members_guard_grade on public.committee_task_members;
create trigger trg_committee_task_members_guard_grade before insert or update on public.committee_task_members
  for each row execute function public.committee_task_members_guard_grade();

-- 5. The evaluator's ratings are saved in one step.
create or replace function public.group_task_rate_members(p_group_task_id uuid, p_ratings jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := public.get_employee_id();
  v_task public.committee_tasks;
  v_rating jsonb;
  v_count integer := 0;
  v_changed integer;
begin
  if v_me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into v_task from public.committee_tasks where id = p_group_task_id for update;
  if v_task.id is null then raise exception 'Group Task not found' using errcode = 'P0002'; end if;
  if coalesce(v_task.evaluator_id, v_task.created_by) is distinct from v_me
     and not public.can_manage_group_tasks() then
    raise exception 'Only the evaluator can rate this Group Task' using errcode = '42501';
  end if;
  if v_task.status in ('HR_VERIFIED', 'CANCELLED') then
    raise exception 'This Group Task can no longer be rated' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_ratings) is distinct from 'array' then
    raise exception 'Give at least one rating' using errcode = '22023';
  end if;
  if jsonb_array_length(p_ratings) = 0 then
    raise exception 'Give at least one rating' using errcode = '22023';
  end if;
  for v_rating in select * from jsonb_array_elements(p_ratings) loop
    update public.committee_task_members
       set grade = (v_rating->>'grade')::integer,
           grade_remarks = v_rating->>'grade_remarks',
           rated_at = now(),
           rated_by = v_me
     where id = (v_rating->>'member_id')::uuid
       and committee_task_id = p_group_task_id;
    get diagnostics v_changed = row_count;
    if v_changed <> 1 then
      raise exception 'Member % is not on this Group Task', v_rating->>'member_id' using errcode = '22023';
    end if;
    v_count := v_count + 1;
  end loop;
  update public.committee_tasks set status = 'HR_PENDING', hr_remarks = null where id = p_group_task_id;
  return v_count;
end $$;

revoke all on function public.group_task_rate_members(uuid, jsonb) from public, anon;
grant execute on function public.group_task_rate_members(uuid, jsonb) to authenticated;
