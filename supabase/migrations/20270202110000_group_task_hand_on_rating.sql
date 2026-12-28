-- Hand a Group Task's rating to someone else.
--
-- The window's "Evaluated by" picker wrote committee_tasks.evaluator_id directly. Two of the people it is for could
-- not use it:
--   * A head who rates the task but neither made it nor is a member. The moment the rating is someone else's they
--     no longer read the task, and an update whose new row the writer cannot read is refused.
--   * The heads of the Evaluator's department. After 12 days send_group_task_evaluation_reminders() tells them the
--     task is still not rated, but no read rule let them open it.
--
-- 1. A head reads a Group Task they were told about: it waits for its rating and the last reminder went out
--    (evaluation_reminders_sent = 4). Same shape as the rule for a task on hold (20261105060000). It ends when the
--    task is rated, goes back to its members, or its rating goes to another department.
-- 2. group_task_change_evaluator(): changes who rates, writes the history line with both names, and tells the new
--    Evaluator, in one transaction (ADR 0061). The creator or a manager who can open the task may use it, the same
--    people committee_tasks_guard_review() allows.
--
-- The reminders are not started again: they count from awaiting_evaluation_at, which the KPI score reads as the day
-- the members finished.
--
-- Re-runnable: functions are CREATE OR REPLACE, the policy is dropped by name first.

create or replace function public.group_task_told_head(p_evaluator_id uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  -- Is the caller a head of this Evaluator's department? The people the last reminder goes to.
  select exists (
    select 1
      from public.employees h
      join public.employees ev on ev.id = p_evaluator_id
     where h.id = (select public.get_employee_id())
       and h.is_head
       and not coalesce(h.is_deleted, false)
       and h.department is not null
       and h.department = ev.department
  )
$function$;

revoke all on function public.group_task_told_head(uuid) from public, anon;
grant execute on function public.group_task_told_head(uuid) to authenticated;

drop policy if exists "committee_tasks_read_told_head" on public.committee_tasks;
create policy "committee_tasks_read_told_head" on public.committee_tasks
  for select to authenticated
  using (
    status = 'AWAITING_EVALUATION'
    and evaluation_reminders_sent >= 4
    and public.group_task_told_head(coalesce(evaluator_id, created_by))
  );

create or replace function public.committee_task_visible(p_task_id uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.committee_tasks ct
    where ct.id = p_task_id
      and (
        ct.created_by = (select public.get_employee_id())
        or ct.evaluator_id = (select public.get_employee_id())
        or (select public.is_super_admin())
        or exists (
          select 1 from public.committee_task_members ctm
          where ctm.committee_task_id = ct.id
            and ctm.employee_id = (select public.get_employee_id())
        )
        or (
          ct.status = 'ON_HOLD'
          and exists (
            select 1
              from public.employees h
              join public.employees c on c.id = ct.created_by
             where h.id = (select public.get_employee_id())
               and h.is_head
               and not coalesce(h.is_deleted, false)
               and h.department is not null
               and h.department = c.department
          )
        )
        or (
          ct.status = 'AWAITING_EVALUATION'
          and ct.evaluation_reminders_sent >= 4
          and public.group_task_told_head(coalesce(ct.evaluator_id, ct.created_by))
        )
      )
  )
$function$;

create or replace function public.visible_committee_task_ids()
returns setof uuid
language sql
stable security definer
set search_path to 'public'
as $function$
  with me as materialized (
    select public.get_employee_id() as id,
           coalesce(public.is_super_admin(), false) as super_admin,
           coalesce(public.is_hr(), false) as hr
  )
  select ct.id
    from public.committee_tasks ct, me
   where me.super_admin
      or ct.created_by = me.id
      or ct.evaluator_id = me.id
      or exists (
        select 1 from public.committee_task_members ctm
         where ctm.committee_task_id = ct.id
           and ctm.employee_id = me.id
      )
      or (
        ct.status = 'ON_HOLD'
        and exists (
          select 1
            from public.employees h
            join public.employees c on c.id = ct.created_by
           where h.id = me.id
             and h.is_head
             and not coalesce(h.is_deleted, false)
             and h.department is not null
             and h.department = c.department
        )
      )
      or (
        ct.status = 'AWAITING_EVALUATION'
        and ct.evaluation_reminders_sent >= 4
        and public.group_task_told_head(coalesce(ct.evaluator_id, ct.created_by))
      )
      or (me.hr and ct.status in ('HR_PENDING', 'HR_VERIFIED'))
$function$;

create or replace function public.group_task_change_evaluator(p_group_task_id uuid, p_evaluator_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_task public.committee_tasks;
  v_from uuid;
  v_to_name text;
  v_message text;
begin
  select * into v_task from public.committee_tasks where id = p_group_task_id for update;
  if v_task.id is null or v_actor is null or not public.committee_task_visible(p_group_task_id) then
    raise exception 'This Group Task no longer exists, or you can no longer open it.' using errcode = 'P0002';
  end if;
  if not (v_task.created_by = v_actor or public.can_manage_group_tasks()) then
    raise exception 'Only the creator or a manager can change the evaluator' using errcode = '42501';
  end if;
  if v_task.status in ('CANCELLED', 'ON_HOLD', 'HR_VERIFIED') then
    raise exception 'The evaluator of this Group Task can no longer be changed.' using errcode = 'P0001';
  end if;

  select name into v_to_name from public.employees where id = p_evaluator_id and not coalesce(is_deleted, false);
  if v_to_name is null then
    raise exception 'Pick who will evaluate this group task.' using errcode = 'P0001';
  end if;

  v_from := coalesce(v_task.evaluator_id, v_task.created_by);
  if v_from = p_evaluator_id then
    return p_group_task_id;
  end if;

  update public.committee_tasks set evaluator_id = p_evaluator_id where id = p_group_task_id;

  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (p_group_task_id, 'TASK_UPDATED',
          jsonb_build_object('old', jsonb_build_object('evaluator_id', v_from),
                             'new', jsonb_build_object('evaluator_id', p_evaluator_id)),
          v_actor);

  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  select p_group_task_id, null, 'SYSTEM',
         format('%s changed the evaluator from %s to %s.', a.name, coalesce(f.name, 'nobody'), v_to_name),
         jsonb_build_object('event', 'EVALUATOR_CHANGED', 'from', v_from, 'to', p_evaluator_id, 'by', v_actor)
    from public.employees a
    left join public.employees f on f.id = v_from
   where a.id = v_actor;

  if p_evaluator_id is distinct from v_actor then
    v_message := case when v_task.status = 'AWAITING_EVALUATION'
                      then format('"%s" is done and waiting for you to rate it.', v_task.title)
                      else format('You will rate "%s" when its members are done.', v_task.title) end;
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    values (p_evaluator_id, v_actor, 'GROUP_TASK_AWAITING_EVALUATION',
            'You now rate a group task',
            v_message,
            p_group_task_id::text);
  end if;

  return p_group_task_id;
end;
$function$;

revoke all on function public.group_task_change_evaluator(uuid, uuid) from public, anon;
grant execute on function public.group_task_change_evaluator(uuid, uuid) to authenticated;
