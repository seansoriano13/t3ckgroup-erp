-- Time off review: what the approver sees, and one notice per approver.
--
-- 1. approval_time_off_detail(type, record): the request as the approver needs it before a yes or a no.
--    The engine's card for SIL, LWOP, Offset, Overtime and Undertime only says "4 hrs SIL" and a date; the
--    old head review that showed the reason, the times, the files and the balance went with the old paths
--    (#1529). This read gives them back to whoever may read the request (the person who filed it, the routed
--    head, the people who run Time off), whatever RLS says about the rows themselves.
--
-- 2. _approval_notify_needed: at a time-off request's department-head step, only the routed head is told.
--    The people who run Time off may still answer for the head and still see it in their list, but they are
--    told once, when HR's own step opens. Before, each of them got a notice at filing and another when the
--    head answered: one SIL request sent 31 notices for 16 people on staging.
--
-- Safe to run twice: create or replace only.

create or replace function public.approval_time_off_detail(p_type text, p_record uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_table text;
  v_out jsonb;
  v_emp uuid;
  v_this numeric;
  v_balance numeric;
  v_pending numeric;
begin
  if p_type not in ('sil_leave', 'lwop_leave', 'offset_leave', 'overtime', 'undertime') then
    raise exception 'approval_time_off_detail: % is not a time off type', p_type using errcode = '22023';
  end if;
  if public.get_employee_id() is null or not coalesce(public._approval_can_read(p_type, p_record), false) then
    raise exception 'You cannot see this request.' using errcode = '42501';
  end if;

  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') then
    v_table := public._approval_leave_table(p_type);
    -- One row per day, grouped by leave_group_id. Reason and category are the group's; files are every
    -- distinct file on any of its days.
    execute format($q$
      select jsonb_build_object(
               'employee_id', (array_agg(r.employee_id order by r.date, r.id))[1],
               'reason', (array_agg(r.reason order by r.date, r.id) filter (where nullif(trim(r.reason), '') is not null))[1],
               'category', (select c.label from public.hr_leave_categories c
                             where c.id = (array_agg(r.category_id order by r.date, r.id) filter (where r.category_id is not null))[1]),
               'hours', coalesce(sum(r.hours), 0),
               'days', jsonb_agg(jsonb_build_object('date', r.date, 'start_time', r.start_time, 'end_time', r.end_time,
                                                    'hours', r.hours) order by r.date, r.start_time nulls first, r.id),
               'attachments', coalesce((
                 select jsonb_agg(distinct a)
                   from %1$I x
                   cross join lateral jsonb_array_elements(case when jsonb_typeof(x.attachments) = 'array'
                                                                then x.attachments else '[]'::jsonb end) a
                  where x.leave_group_id = $1), '[]'::jsonb)
             )
        from %1$I r
       where r.leave_group_id = $1
      having count(*) > 0
    $q$, v_table) into v_out using p_record;
  elsif p_type = 'overtime' then
    select jsonb_build_object(
             'employee_id', r.employee_id,
             'reason', nullif(trim(r.reason), ''),
             'category', c.label,
             'hours', r.hours,
             'days', jsonb_build_array(jsonb_build_object('date', r.date, 'start_time', r.start_time,
                                                          'end_time', r.end_time, 'hours', r.hours)),
             'attachments', case when jsonb_typeof(r.attachments) = 'array' then r.attachments else '[]'::jsonb end
           )
      into v_out
      from public.overtime_requests r
      left join public.hr_leave_categories c on c.id = r.category_id
     where r.id = p_record;
  else
    select jsonb_build_object(
             'employee_id', r.employee_id,
             'reason', nullif(trim(r.reason), ''),
             'category', c.label,
             'hours', r.hours,
             'days', jsonb_build_array(jsonb_build_object('date', r.date, 'start_time', r.actual_start_time,
                                                          'end_time', r.actual_end_time, 'hours', r.hours,
                                                          'shift_start', r.original_start_time,
                                                          'shift_end', r.original_end_time)),
             'attachments', case when jsonb_typeof(r.attachments) = 'array' then r.attachments else '[]'::jsonb end
           )
      into v_out
      from public.undertime_requests r
      left join public.hr_leave_categories c on c.id = r.category_id
     where r.id = p_record;
  end if;

  if v_out is null then
    return null;
  end if;

  -- SIL and Offset draw on a balance, which moves only when HR approves. "Available" is the balance less the
  -- employee's other pending requests of that kind; "after" also takes this one, as the HR list shows it.
  if p_type in ('sil_leave', 'offset_leave') then
    v_emp := (v_out->>'employee_id')::uuid;
    v_this := (v_out->>'hours')::numeric;
    if p_type = 'sil_leave' then
      select e.sil_hours_balance into v_balance from public.employees e where e.id = v_emp;
      select coalesce(sum(x.hours), 0) into v_pending from public.sil_leaves x
       where x.employee_id = v_emp and x.status = 'PENDING';
    else
      select e.offset_hours_balance into v_balance from public.employees e where e.id = v_emp;
      select coalesce(sum(x.hours), 0) into v_pending from public.offset_leaves x
       where x.employee_id = v_emp and x.status = 'PENDING';
    end if;
    v_out := v_out || jsonb_build_object('balance', jsonb_build_object(
      'balance', coalesce(v_balance, 0),
      'other_pending', greatest(v_pending - v_this, 0),
      'available', coalesce(v_balance, 0) - greatest(v_pending - v_this, 0),
      'after', coalesce(v_balance, 0) - greatest(v_pending - v_this, 0) - v_this
    ));
  end if;

  return v_out - 'employee_id';
end;
$$;
revoke all on function public.approval_time_off_detail(text, uuid) from public, anon;
grant execute on function public.approval_time_off_detail(text, uuid) to authenticated;

-- Who is told that a step needs them. Everyone the step asks, except at a time-off request's head step,
-- where only the routed head is (when there is one, still employed, and not the person who filed it).
create or replace function public._approval_notify_people(p_type text, p_step jsonb, p_record uuid)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_applicant uuid;
  v_head uuid;
begin
  if p_step->>'who_kind' = 'head' and p_type in ('sil_leave', 'lwop_leave', 'offset_leave', 'overtime', 'undertime') then
    if p_type in ('overtime', 'undertime') then
      select g.employee_id, g.head_id into v_applicant, v_head
        from public._approval_timeoff_row(public._approval_timeoff_row_table(p_type), p_record) g;
    else
      select g.employee_id, g.head_id into v_applicant, v_head
        from public._approval_leave_group(public._approval_leave_table(p_type), p_record) g;
    end if;
    if v_head is not null and v_head is distinct from v_applicant
       and exists (select 1 from public.employees e where e.id = v_head and not coalesce(e.is_deleted, false)) then
      return query select v_head;
      return;
    end if;
  end if;
  return query select x from public._approval_step_people(p_step, p_record) x;
end;
$$;
revoke all on function public._approval_notify_people(text, jsonb, uuid) from public, anon, authenticated;

create or replace function public._approval_notify_needed(p_approval uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_a public.approvals;
  v_t public.approval_types;
  v_card jsonb;
begin
  select * into v_a from public.approvals where id = p_approval;
  select * into v_t from public.approval_types where key = v_a.type_key;
  v_card := public._approval_card(v_a.type_key, v_a.record_id);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select p.id, v_a.opened_by, v_t.notify_base || '_NEEDED',
         'A ' || coalesce(v_card->>'noun', v_t.label) || ' needs your approval',
         left(coalesce(v_card->>'summary', v_t.label), 280),
         v_a.record_id::text
    from (select distinct x as id
            from public._approval_notify_people(v_a.type_key, v_a.steps -> (v_a.current_step - 1), v_a.record_id) x) p
   where p.id is distinct from v_a.opened_by;
end;
$$;
revoke all on function public._approval_notify_needed(uuid) from public, anon, authenticated;
