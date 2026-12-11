-- The Approval Center's list says whether each row was asked of the caller, or is only answerable by
-- them as a Super Admin (`asked`), so All can open on My team. A new column needs the function dropped
-- first; the rest of it is unchanged.
drop function if exists public.approval_waiting_for_me(text);

CREATE OR REPLACE FUNCTION public.approval_waiting_for_me(p_type text DEFAULT NULL::text)
 RETURNS TABLE(approval_id uuid, type_key text, type_label text, record_id uuid, step_key text, step_word text, ref text, title text, person_id uuid, person_name text, opened_at timestamp with time zone, asked boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_super boolean := coalesce(public.is_super_admin(), false);
begin
  if v_actor is null then
    return;
  end if;
  return query
    select a.id, a.type_key, t.label, a.record_id,
           cs.s->>'key', cs.s->>'word',
           c.card->>'ref', c.card->>'title',
           nullif(c.card->>'person_id', '')::uuid, c.card->>'person_name',
           coalesce(nullif(c.card->>'opened_at', '')::timestamptz, a.opened_at),
           -- A Super Admin may answer anyone's, but is asked only when the step names them.
           not v_super or v_actor in (select public._approval_step_people(cs.s, a.record_id))
      from public.approvals a
      join public.approval_types t on t.key = a.type_key and t.mode = 'live'
      cross join lateral (select a.steps -> (a.current_step - 1) as s) cs
      cross join lateral (select public._approval_card(a.type_key, a.record_id) as card) c
     where a.state = 'waiting'
       and (p_type is null or a.type_key = p_type)
       and coalesce((c.card->>'listable')::boolean, false)
       and public._approval_person_on_step(cs.s, a.record_id, v_actor)
       and not exists (select 1 from public.approval_answers n
                        where n.approval_id = a.id and n.step_key = cs.s->>'key'
                          and n.answered_by = v_actor and n.answer = 'approved' and n.cleared_at is null
                          and coalesce((cs.s->>'people_needed')::integer, 1) > 1)
     order by 11 desc;
end;
$function$;

revoke all on function public.approval_waiting_for_me(text) from public, anon;
grant execute on function public.approval_waiting_for_me(text) to authenticated, service_role;
