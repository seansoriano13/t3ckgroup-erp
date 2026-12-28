-- HR Logs shows the answers to time off again, and an absence HR records itself asks nobody.
--
-- Since #1529 every SIL, LWOP, Offset, Overtime and Undertime answer goes through the approval engine, and the lines
-- the screens used to write to HR Logs went with the old way of answering. The database writes them now (ADR 0061):
-- one line for each answer, and one when an answer is taken back.
--
-- "Record as absent (already approved)" files the LWOP and approves it a moment later, so the filing told HR that a
-- request needed their approval when none did. A leave HR files as recorded still opens its approval, without the notice.
--
-- Re-runnable: the functions are CREATE OR REPLACE and the triggers are dropped by name first.

create or replace function public._hr_log_time_off_answer()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
-- No caller check by design: a trigger function; EXECUTE is revoked from anon and authenticated below.
declare
  v_a public.approvals;
  v_card jsonb;
  v_entity text;
  v_what text;
  v_who text;
begin
  select * into v_a from public.approvals where id = new.approval_id;
  v_entity := case v_a.type_key
    when 'sil_leave' then 'SIL_LEAVE'
    when 'lwop_leave' then 'LWOP_LEAVE'
    when 'offset_leave' then 'OFFSET_LEAVE'
    when 'overtime' then 'OVERTIME'
    when 'undertime' then 'UNDERTIME'
  end;
  if v_entity is null then
    return null;
  end if;

  v_card := public._approval_card(v_a.type_key, v_a.record_id);
  v_what := coalesce(v_card->>'title', v_a.type_key) || ' for ' || coalesce(v_card->>'person_name', 'an employee')
            || coalesce(' (' || (v_card->>'ref') || ')', '');
  v_who := case when new.step_key = 'head' then 'the department head' else 'HR' end;

  if tg_op = 'INSERT' then
    insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
    values (new.answered_by, 'APPROVAL', v_entity, v_a.record_id::text,
            v_what || ' was ' || new.answer || ' by ' || v_who || '.'
              || case when nullif(btrim(new.reason), '') is not null then ' Note: ' || btrim(new.reason) else '' end,
            jsonb_build_object('event', v_entity || '_DECISION', 'status', upper(new.answer), 'step', new.step_key,
                               'employeeId', v_card->>'person_id'));
  else
    insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
    values (new.cleared_by, 'SYSTEM', v_entity, v_a.record_id::text,
            v_what || ': the answer of ' || v_who || ' was taken back (it was ' || new.answer || '). Reason: '
              || new.cleared_reason,
            jsonb_build_object('event', v_entity || '_DECISION_UNDONE', 'previousStatus', upper(new.answer),
                               'step', new.step_key, 'employeeId', v_card->>'person_id'));
  end if;
  return null;
end;
$function$;

revoke all on function public._hr_log_time_off_answer() from public, anon, authenticated;

-- An answer a person gave. Rows the engine fills in for an older record, or follows by rule, are not answers given now.
drop trigger if exists approval_answers_hr_log_given on public.approval_answers;
create trigger approval_answers_hr_log_given
  after insert on public.approval_answers
  for each row
  when (new.answered_by is not null and not (new.detail ? 'filled_in') and not (new.detail ? 'via'))
  execute function public._hr_log_time_off_answer();

-- An answer a person took back. 'changed' is the engine clearing an answer for the new one, which has its own line.
drop trigger if exists approval_answers_hr_log_taken_back on public.approval_answers;
create trigger approval_answers_hr_log_taken_back
  after update of cleared_at on public.approval_answers
  for each row
  when (old.cleared_at is null and new.cleared_at is not null and new.cleared_by is not null
        and new.cleared_reason is distinct from 'changed')
  execute function public._hr_log_time_off_answer();

create or replace function public._approval_leave_ask()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_type text := tg_argv[0];
  v_group uuid;
  v_recorded boolean;
begin
  -- Only lwop_leaves has recorded_by_hr. HR files such a leave already approved, so nobody is asked; from anyone else
  -- the mark means nothing and the notice goes out as usual.
  for v_group, v_recorded in
    select n.leave_group_id, bool_and(coalesce((to_jsonb(n)->>'recorded_by_hr')::boolean, false))
      from newrows n group by n.leave_group_id
  loop
    begin
      perform public._approval_ensure(v_type, v_group,
        not (v_recorded and (coalesce(public.is_hr(), false) or coalesce(public.is_super_admin(), false))));
    exception when sqlstate 'AP403' then raise;
      when others then
      perform public._approval_log_error(v_type, v_group, 'ask', sqlerrm, sqlstate);
    end;
  end loop;
  return null;
end;
$function$;
