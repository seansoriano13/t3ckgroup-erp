-- Stage-action functions now check the caller.

revoke all on function public.sor_begin_action_run(uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.sor_decide_action_run(uuid, text, uuid) from public, anon;
grant execute on function public.sor_decide_action_run(uuid, text, uuid) to authenticated;
revoke all on function public.sor_finish_action_run(uuid, text, uuid, uuid) from public, anon;
grant execute on function public.sor_finish_action_run(uuid, text, uuid, uuid) to authenticated;
grant execute on function public.sor_begin_action_run(uuid, uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.sor_finish_action_run(uuid, text, uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.sor_decide_action_run(p_run_id uuid, p_decision text, p_actor_id uuid)
 RETURNS sor_action_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row public.sor_action_runs;
  v_opportunity public.sales_opportunities;
  v_selector jsonb;
  v_allowed boolean := false;
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null then
    raise exception 'sor_decide_action_run: sign in first' using errcode = '42501';
  end if;
  if p_actor_id is not null and p_actor_id <> v_actor then
    raise exception 'sor_decide_action_run: you can only decide as yourself' using errcode = '42501';
  end if;

  if p_decision not in ('create', 'skip') then
    raise exception 'sor_decide_action_run: invalid decision %', p_decision;
  end if;

  select * into v_row from public.sor_action_runs where id = p_run_id;
  if v_row.id is null then
    raise exception 'sor_decide_action_run: run % not found', p_run_id;
  end if;

  if v_row.outcome <> 'pending' then
    raise exception 'sor_decide_action_run: run % already decided', p_run_id;
  end if;
  if v_row.held_at is not null then
    raise exception 'sor_decide_action_run: run % is on hold, not decidable', p_run_id;
  end if;
  if v_row.closed_off_at is not null then
    raise exception 'sor_decide_action_run: run % is closed off, not decidable', p_run_id;
  end if;

  select * into v_opportunity from public.sales_opportunities where id = v_row.opportunity_id;

  if v_row.decider is null or jsonb_array_length(v_row.decider) = 0 then
    v_allowed := false;
  else
    for v_selector in select * from jsonb_array_elements(v_row.decider)
    loop
      if v_selector->>'type' = 'employee' and (v_selector->>'id')::uuid = v_actor then
        v_allowed := true;
      elsif v_selector->>'type' = 'group'
        and exists (
          select 1 from public.employee_group_members egm
          where egm.group_id = (v_selector->>'id')::uuid
            and egm.employee_id = v_actor
        ) then
        v_allowed := true;
      elsif v_selector->>'type' = 'team'
        and exists (
          select 1 from public.employees e
          where e.id = v_actor
            and upper(trim(e.sub_department)) = upper(trim(v_selector->>'team'))
        ) then
        v_allowed := true;
      elsif v_selector->>'type' = 'department'
        and exists (
          select 1 from public.employees e
          where e.id = v_actor
            and nullif(upper(trim(e.department)), '') = upper(trim(v_selector->>'department'))
        ) then
        v_allowed := true;
      elsif v_selector->>'type' = 'role' and v_opportunity.id is not null then
        case v_selector->>'role'
          when 'deal_owner' then
            v_allowed := v_opportunity.deal_owner_id = v_actor;
          when 'closing_sales' then
            v_allowed := v_opportunity.closing_sales_id = v_actor;
          when 'support_sales' then
            v_allowed := v_opportunity.support_sales_1_id = v_actor
              or v_opportunity.support_sales_2_id = v_actor;
          when 'sales_director' then
            v_allowed := v_opportunity.sales_director_id = v_actor;
          when 'registrar' then
            v_allowed := v_opportunity.registered_by = v_actor;
          else
            v_allowed := false;
        end case;
      end if;
      exit when v_allowed;
    end loop;
  end if;

  if not v_allowed then
    raise exception 'sor_decide_action_run: actor % is not a decider for run %', v_actor, p_run_id using errcode = '42501';
  end if;

  update public.sor_action_runs
  set decided_by = v_actor,
      decided_at = now(),
      outcome = case when p_decision = 'create' then 'created' else 'skipped' end
  where id = p_run_id
  returning * into v_row;


  return v_row;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sor_finish_action_run(p_run_id uuid, p_outcome text, p_task_id uuid DEFAULT NULL::uuid, p_group_task_id uuid DEFAULT NULL::uuid)
 RETURNS sor_action_runs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row public.sor_action_runs;
  v_opportunity_id uuid;
begin
  if p_outcome not in ('created', 'skipped', 'failed') then
    raise exception 'sor_finish_action_run: invalid outcome %', p_outcome;
  end if;

  -- Whoever is signed in must be able to see the SOR. Only the service role skips it.
  if coalesce(auth.role(), '') <> 'service_role' then
    select r.opportunity_id into v_opportunity_id from public.sor_action_runs r where r.id = p_run_id;
    if v_opportunity_id is null
       or coalesce(public.sor_access_level(v_opportunity_id), 'none') not in ('full', 'participant') then
      raise exception 'sor_finish_action_run: not allowed on this SOR' using errcode = '42501';
    end if;
  end if;

  update public.sor_action_runs
  set outcome = p_outcome,
      task_id = coalesce(p_task_id, task_id),
      group_task_id = coalesce(p_group_task_id, group_task_id)
  where id = p_run_id
  returning * into v_row;

  return v_row;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sor_certify_condition(p_opportunity_id uuid, p_condition_id uuid, p_stage_id uuid, p_actor_id uuid)
 RETURNS TABLE(id uuid, opportunity_id uuid, condition_id uuid, satisfied_by uuid, satisfied_at timestamp with time zone, stage_visit_id uuid, was_new boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_has_flow boolean;
  v_visit public.sor_stage_visits;
  v_existing public.sor_condition_status;
  v_row public.sor_condition_status;
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null
     or coalesce(public.sor_access_level(p_opportunity_id), 'none') not in ('full', 'participant') then
    raise exception 'Certify: you cannot tick conditions on this SOR.' using errcode = '42501';
  end if;
  if p_actor_id is not null and p_actor_id <> v_actor then
    raise exception 'Certify: you can only tick as yourself.' using errcode = '42501';
  end if;

  select so.flow_stage_id is not null into v_has_flow
    from public.sales_opportunities so
    where so.id = p_opportunity_id and coalesce(so.is_deleted, false) = false;
  if v_has_flow is null then
    raise exception 'Certify: that SOR could not be found.' using errcode = 'P0002';
  end if;

  -- A legacy pipeline deal (no flow_stage_id, so no visit ever opens for it)
  -- keeps the pre-#203 opportunity-wide read: stage_visit_id null, same as
  -- the client-side read this replaces.
  if v_has_flow then
    select v.* into v_visit from public.sor_stage_visits v
      where v.opportunity_id = p_opportunity_id and v.left_at is null
      order by v.sequence desc limit 1;
    if v_visit.id is null or v_visit.flow_stage_id is distinct from p_stage_id then
      raise exception 'Certify: the SOR has left this condition''s Stage — the tick was not recorded.' using errcode = 'P0001';
    end if;
  end if;

  select s.* into v_existing from public.sor_condition_status s
    where s.opportunity_id = p_opportunity_id and s.condition_id = p_condition_id
      and s.stage_visit_id is not distinct from v_visit.id;
  if v_existing.id is not null then
    return query select
      v_existing.id, v_existing.opportunity_id, v_existing.condition_id,
      v_existing.satisfied_by, v_existing.satisfied_at, v_existing.stage_visit_id, false;
    return;
  end if;

  insert into public.sor_condition_status (opportunity_id, condition_id, satisfied_by, stage_visit_id)
  values (p_opportunity_id, p_condition_id, v_actor, v_visit.id)
  returning * into v_row;

  return query select
    v_row.id, v_row.opportunity_id, v_row.condition_id,
    v_row.satisfied_by, v_row.satisfied_at, v_row.stage_visit_id, true;
end;
$function$
;
