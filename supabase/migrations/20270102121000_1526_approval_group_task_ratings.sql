-- ============================================================================
-- #1526 (spec #1508, ADR 0057): what HR verifies on a Group Task, for the review panel.
--   The engine asks HR to verify a rated Group Task, but committee_tasks_read has no HR clause: plain HR could answer
--   it without seeing who the members are or the grades the Evaluator gave. This read answers only someone who may
--   already read the Group Task, or whom its open Approval is waiting for at this moment, and gives the brief and
--   each member's work and rating; nothing else of the Group Task, and no table rule changes.
-- SAFE TO RUN more than once.
-- ============================================================================

create or replace function public.approval_group_task_ratings(p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_out jsonb;
begin
  if v_me is null then
    raise exception 'Sign in to see this Group Task.' using errcode = '42501';
  end if;

  if not (
    public.committee_task_visible(p_record)
    or exists (
      select 1
      from public.approvals a
      where a.type_key = 'group_task'
        and a.record_id = p_record
        and a.state = 'waiting'
        and public._approval_person_on_step(a.steps -> (a.current_step - 1), p_record, v_me)
    )
  ) then
    raise exception 'You cannot see this Group Task.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'description', t.description,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'name', e.name,
        'role', coalesce(nullif(m.custom_role, ''), m.role),
        'task_description', m.task_description,
        'grade', m.grade,
        'grade_remarks', m.grade_remarks
      ) order by e.name)
      from public.committee_task_members m
      join public.employees e on e.id = m.employee_id
      where m.committee_task_id = t.id
    ), '[]'::jsonb)
  )
  into v_out
  from public.committee_tasks t
  where t.id = p_record;

  return v_out;
end;
$$;
revoke all on function public.approval_group_task_ratings(uuid) from public, anon;
grant execute on function public.approval_group_task_ratings(uuid) to authenticated;
