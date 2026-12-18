-- ============================================================================
-- A task names the head who grades it (reported_to). When that person has since left (is_deleted) or is no
-- longer a head, the task used to wait on nobody: it was in no queue but a Super Admin's, and no head could
-- grade it. It now goes to the author's department heads, the same people a task with nobody named goes to.
-- Same functions as #1521 otherwise, word for word. SAFE TO RUN more than once.
-- ============================================================================

create or replace function public._approval_task_grade_people(p_record uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  -- r: the named head, only while they can still grade (active, and a head or a Super Admin).
  select e.id
    from public.tasks t
    join public.employees c on c.id = t.logged_by
    left join public.employees r
      on r.id = t.reported_to and not coalesce(r.is_deleted, false)
     and (coalesce(r.is_head, false) or coalesce(r.is_super_admin, false))
    join public.employees e on not coalesce(e.is_deleted, false) and e.id is distinct from t.logged_by
   where t.id = p_record
     and t.status in ('INCOMPLETE', 'AWAITING APPROVAL')
     and (
       (r.id is not null and e.id = r.id)
       or (r.id is null and coalesce(e.is_head, false)
           and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                or (nullif(e.sub_department, '') is null and c.department = e.department))
           and (t.status = 'INCOMPLETE'
                or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
     );
$$;
revoke all on function public._approval_task_grade_people(uuid) from public, anon, authenticated;

create or replace function public._approval_task_person_on_step(p_step text, p_record uuid, p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select coalesce((
    select case
      when t.logged_by = e.id then false
      when coalesce(e.is_super_admin, false) then true
      when p_step = 'verify' then coalesce(e.is_hr, false)
      else
        (r.id is not null and r.id = e.id and coalesce(e.is_head, false))
        or (t.evaluated_by = e.id and coalesce(e.is_head, false))
        or (r.id is null and coalesce(e.is_head, false)
            and ((nullif(e.sub_department, '') is not null and coalesce(c.sub_department, '') = e.sub_department)
                 or (nullif(e.sub_department, '') is null and c.department = e.department))
            and (t.status <> 'AWAITING APPROVAL'
                 or not (coalesce(c.sub_department, '') = 'MARKETING' or coalesce(c.department, '') = 'MARKETING')))
    end
      from public.tasks t
      join public.employees c on c.id = t.logged_by
      left join public.employees r
        on r.id = t.reported_to and not coalesce(r.is_deleted, false)
       and (coalesce(r.is_head, false) or coalesce(r.is_super_admin, false))
      join public.employees e on e.id = p_actor and not coalesce(e.is_deleted, false)
     where t.id = p_record
  ), false);
$$;
revoke all on function public._approval_task_person_on_step(text, uuid, uuid) from public, anon, authenticated;
