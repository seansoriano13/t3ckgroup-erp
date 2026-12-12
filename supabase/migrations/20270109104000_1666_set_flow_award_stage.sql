-- #1666: set a Sales Flow's Notice of Award Stage in one database call.
--
-- The client set sales_flows.award_stage_id and then, in separate calls, took the "tell Purchasing" entry off the old
-- Stage's list and put it on the new one, working from a copy of the flow read before the change. A failure between
-- the calls, or two people changing it at once, left Purchasing told at the wrong Stage, at two Stages or at none.
-- set_flow_award_stage does all of it in one transaction, with the flow row locked.
--
-- Invoker: the caller's own row rules on sales_flows and flow_stages still apply (super admin or Flow editor).
-- Returns { flow, removed_from, added_to }: the flow row, and each Stage whose list changed (id, name, list) or null.
-- Safe to run twice: create or replace.

create or replace function public.set_flow_award_stage(p_flow_id uuid, p_stage_id uuid)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  v_flow public.sales_flows;
  v_old uuid;
  v_removed jsonb;
  v_added jsonb;
begin
  if not (public.is_super_admin() or public.can_edit_sales_flows()) then
    raise exception 'Only a super admin or a Flow editor can change a Sales Flow.' using errcode = '42501';
  end if;
  select * into v_flow from public.sales_flows where id = p_flow_id for update;
  if not found then
    raise exception 'Sales Flow not found.' using errcode = 'P0002';
  end if;
  if v_flow.state = 'locked' then
    raise exception 'This Sales Flow is locked. Unlock it first, with a reason, to make changes.' using errcode = '55000';
  end if;
  if p_stage_id is not null
     and not exists (select 1 from public.flow_stages s where s.id = p_stage_id and s.flow_id = p_flow_id) then
    raise exception 'A flow''s Notice of Award Stage must be one of its own Stages.' using errcode = '22023';
  end if;

  v_old := v_flow.award_stage_id;
  update public.sales_flows set award_stage_id = p_stage_id, updated_at = now()
   where id = p_flow_id
   returning * into v_flow;

  -- The Date of Award notice (#746) is the Notice of Award Stage's "tell people" list (#1401): the old Stage stops
  -- telling Purchasing (its other entries keep their order) and the new one starts.
  if v_old is distinct from p_stage_id then
    if v_old is not null then
      update public.flow_stages s set
        notify_on_enter = coalesce((
          select jsonb_agg(e.v order by e.n)
            from jsonb_array_elements(s.notify_on_enter) with ordinality as e(v, n)
           where e.v->>'type' is distinct from 'purchasing'
        ), '[]'::jsonb),
        updated_at = now()
       where s.id = v_old
         and exists (select 1 from jsonb_array_elements(s.notify_on_enter) as x(v) where x.v->>'type' = 'purchasing')
       returning jsonb_build_object('id', s.id, 'name', s.name, 'notify_on_enter', s.notify_on_enter) into v_removed;
    end if;
    if p_stage_id is not null then
      update public.flow_stages s set
        notify_on_enter = s.notify_on_enter || jsonb_build_array(jsonb_build_object('type', 'purchasing')),
        updated_at = now()
       where s.id = p_stage_id
         and not exists (select 1 from jsonb_array_elements(s.notify_on_enter) as x(v) where x.v->>'type' = 'purchasing')
       returning jsonb_build_object('id', s.id, 'name', s.name, 'notify_on_enter', s.notify_on_enter) into v_added;
    end if;
  end if;

  return jsonb_build_object('flow', to_jsonb(v_flow), 'removed_from', v_removed, 'added_to', v_added);
end;
$function$;
revoke all on function public.set_flow_award_stage(uuid, uuid) from public, anon;
grant execute on function public.set_flow_award_stage(uuid, uuid) to authenticated;
