-- #1665: adding or removing a Group Task Reference needs the caller to see the task.
--
-- add_group_task_reference and remove_group_task_reference let any Group Task manager (a head, HR or a super admin)
-- write on any hand-made task, even one they cannot open. They now also need committee_task_visible, the same check
-- the Group Task's own edit rule uses. A task the caller cannot see reads as not found. Everything else is as in
-- 20270106100000.
-- Safe to run twice: create or replace.

create or replace function public.add_group_task_reference(p_task_id uuid, p_kind text, p_record_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_task public.committee_tasks;
  v_id uuid;
  v_noun text;
begin
  if v_me is null then
    raise exception 'add_group_task_reference: not signed in' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('PURCHASE_REQUEST', 'SOR', 'IPAS', 'CANVASS') or p_record_id is null then
    raise exception 'add_group_task_reference: choose a Purchase Request, an SOR, an IPAS or a Canvass' using errcode = '22023';
  end if;

  select * into v_task from public.committee_tasks where id = p_task_id;
  -- #1665: a task the caller cannot see reads as not found, the same as the Group Task's own edit rule.
  if not found or not public.committee_task_visible(p_task_id) then
    raise exception 'add_group_task_reference: Group Task not found' using errcode = '42501';
  end if;
  if not (v_task.created_by = v_me or public.can_manage_group_tasks()) then
    raise exception 'add_group_task_reference: only the creator or a Group Task manager can add a Reference' using errcode = '42501';
  end if;
  if public.group_task_is_stage_action(v_task.stage_action_id, v_task.opportunity_id) then
    raise exception 'add_group_task_reference: a Group Task an SOR stage created takes no References' using errcode = '55000';
  end if;
  if not public.group_task_reference_record_exists(p_kind, p_record_id) then
    raise exception 'add_group_task_reference: that record is no longer available' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.committee_task_references r
     where r.committee_task_id = p_task_id and r.kind = p_kind and r.record_id = p_record_id
  ) then
    raise exception 'add_group_task_reference: that record is already a Reference on this Group Task' using errcode = '23505';
  end if;

  insert into public.committee_task_references (committee_task_id, kind, record_id, added_by)
  values (p_task_id, p_kind, p_record_id, v_me)
  returning id into v_id;

  v_noun := case p_kind when 'PURCHASE_REQUEST' then 'Purchase Request' when 'SOR' then 'SOR' when 'IPAS' then 'IPAS' else 'Canvass' end;
  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (p_task_id, 'REFERENCE_ADDED', jsonb_build_object('kind', p_kind), v_me);
  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  values (p_task_id, null, 'SYSTEM', v_noun || ' added as a Reference.',
          jsonb_build_object('event', 'REFERENCE_ADDED', 'kind', p_kind));

  return v_id;
end;
$function$;
revoke all on function public.add_group_task_reference(uuid, text, uuid) from public, anon;
grant execute on function public.add_group_task_reference(uuid, text, uuid) to authenticated;

create or replace function public.remove_group_task_reference(p_reference_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_ref public.committee_task_references;
  v_task public.committee_tasks;
  v_noun text;
begin
  if v_me is null then
    raise exception 'remove_group_task_reference: not signed in' using errcode = '42501';
  end if;

  select * into v_ref from public.committee_task_references where id = p_reference_id;
  if not found then
    raise exception 'remove_group_task_reference: Reference not found' using errcode = '42501';
  end if;
  -- #1665: a Reference on a task the caller cannot see reads as not found.
  if not public.committee_task_visible(v_ref.committee_task_id) then
    raise exception 'remove_group_task_reference: Reference not found' using errcode = '42501';
  end if;
  select * into v_task from public.committee_tasks where id = v_ref.committee_task_id;
  if not (v_task.created_by = v_me or public.can_manage_group_tasks()) then
    raise exception 'remove_group_task_reference: only the creator or a Group Task manager can remove a Reference' using errcode = '42501';
  end if;

  delete from public.committee_task_references where id = p_reference_id;

  v_noun := case v_ref.kind when 'PURCHASE_REQUEST' then 'Purchase Request' when 'SOR' then 'SOR' when 'IPAS' then 'IPAS' else 'Canvass' end;
  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (v_ref.committee_task_id, 'REFERENCE_REMOVED', jsonb_build_object('kind', v_ref.kind), v_me);
  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  values (v_ref.committee_task_id, null, 'SYSTEM', v_noun || ' Reference removed.',
          jsonb_build_object('event', 'REFERENCE_REMOVED', 'kind', v_ref.kind));
end;
$function$;
revoke all on function public.remove_group_task_reference(uuid) from public, anon;
grant execute on function public.remove_group_task_reference(uuid) to authenticated;
