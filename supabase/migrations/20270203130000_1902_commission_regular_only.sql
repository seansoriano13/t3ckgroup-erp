-- #1902 (spec #1898): only Regular employees are paid from a Commission Release.
-- The employment status is read when the second Commission Final Approver approves the release, not when a
-- line is approved. The share of someone who is not Regular, has no status or was deleted stays with the
-- company; it goes to nobody else. The fixed copy of each line keeps the status of that day. Until then the
-- status is live: a change to it clears no approval, and a Draft lists who is not Regular so HR can fix it.
-- A release approved before this keeps its copy as it is.

-- ---------------------------------------------------------------------------
-- Is this person Regular?
-- ---------------------------------------------------------------------------
-- Always one row. Blank is not Regular, and neither is a deleted employee, whatever their status says.
create or replace function public._commission_employment(p_employee_id uuid)
returns table (status text, removed boolean, regular boolean)
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select nullif(btrim(e.employment_status), ''),
         e.id is null or coalesce(e.is_deleted, false),
         coalesce(e.employment_status = 'Regular' and not coalesce(e.is_deleted, false), false)
    from (select p_employee_id as id) x
    left join public.employees e on e.id = x.id;
$$;

-- ---------------------------------------------------------------------------
-- The step over a line's figures
-- ---------------------------------------------------------------------------
-- A line's two totals from its people, after a step changed what each is paid. `amount` is their share and
-- `releaseAmount` what they get; the company keeps the difference. What is not assigned does not move, so
-- released + kept + not assigned is still the pool.
create or replace function public._commission_figures_added_up(p_figures jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select p_figures || jsonb_build_object('releaseAmount', s.released, 'keptByCompany', s.shares - s.released)
    from (select coalesce(sum((p->>'amount')::numeric), 0) as shares,
                 coalesce(sum((p->>'releaseAmount')::numeric), 0) as released
            from jsonb_array_elements(p_figures->'people') p) s;
$$;

-- Each person's status on p_day (`employment`), and nothing to release for whoever is not Regular: what they
-- would have got is in `notRegular.keptAmount`, apart from a Commission Adjustment. Nobody else's amount moves.
create or replace function public._commission_figures_regular_only(p_figures jsonb, p_day date)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = _commission_release_finalise).
  select public._commission_figures_added_up(p_figures || jsonb_build_object(
    'regularOn', p_day,
    'people', coalesce((
      select jsonb_agg(
               p.value
               || jsonb_build_object('employment', jsonb_build_object('status', e.status, 'regular', e.regular))
               || case when e.regular then '{}'::jsonb
                       else jsonb_build_object(
                         'releaseAmount', 0,
                         'notRegular', jsonb_build_object('status', e.status, 'removed', e.removed,
                                                          'keptAmount', (p.value->>'releaseAmount')::numeric)) end
               order by p.ordinality)
        from jsonb_array_elements(p_figures->'people') with ordinality p
        cross join lateral public._commission_employment((p.value->'employee'->>'id')::uuid) e), '[]'::jsonb)));
$$;

-- ---------------------------------------------------------------------------
-- The second yes: the rule is applied here, once, for every line
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_finalise(p_release_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
-- No caller check by design: EXECUTE is revoked below (caller = the approval engine, which asked).
declare
  v_approvers jsonb;
  v_not_regular jsonb;
begin
  -- Who approved, at which place, as it is now: the list may change later.
  select jsonb_agg(jsonb_build_object('place', p.place, 'employeeId', p.id, 'at',
                     case when p.id = p_actor then now() else public._commission_release_final_yes(p_release_id, p.id) end)
                   order by p.place)
    into v_approvers
    from (select place, public._commission_final_approver(place) as id from generate_series(1, 2) place) p
   where p.id = p_actor or public._commission_release_final_yes(p_release_id, p.id) is not null;
  if jsonb_array_length(coalesce(v_approvers, '[]'::jsonb)) <> 2 then
    raise exception 'Both Commission Final Approvers have to approve this release.' using errcode = 'AP409';
  end if;

  -- While it is still a Draft: its lines are locked afterwards. One statement, so one status per person.
  update commission_release_lines
     set approved_figures = public._commission_figures_regular_only(approved_figures, (now() at time zone 'Asia/Manila')::date)
   where release_id = p_release_id and status = 'in_release';
  select coalesce(jsonb_agg(distinct jsonb_build_object(
           'employeeId', p->'employee'->'id', 'name', p->'employee'->'name', 'status', p->'notRegular'->'status')), '[]'::jsonb)
    into v_not_regular
    from commission_release_lines l
    cross join lateral jsonb_array_elements(l.approved_figures->'people') p
   where l.release_id = p_release_id and l.status = 'in_release' and p ? 'notRegular' and jsonb_array_length(p->'parts') > 0;

  update commission_releases set status = 'approved', approved_by = p_actor, approved_at = now() where id = p_release_id;
  perform public._approval_commission_release_log_yes(p_release_id, p_actor);
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'release_approved', jsonb_build_object('approvers', v_approvers, 'notRegular', v_not_regular), p_actor);
end;
$function$;

-- ---------------------------------------------------------------------------
-- Before that: the list on the Draft, and a person's own status
-- ---------------------------------------------------------------------------
-- Who has a share on the Draft and is not Regular today. Names and statuses only, for the full view and HR
-- (who sees nothing else of a Draft). Null when there is no Draft, or for anyone else.
create or replace function public.commission_draft_not_regular()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public._commission_sees_releases(public.get_employee_id()) then
    return null;
  end if;
  return (
    select jsonb_build_object(
             'id', r.id, 'kind', r.kind, 'year', r.year,
             'people', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'employee', jsonb_build_object('id', s.id, 'name', s.name),
                        'status', e.status, 'removed', e.removed) order by s.name, s.id)
                 from (select distinct on (p->'employee'->>'id')
                              (p->'employee'->>'id')::uuid as id, p->'employee'->>'name' as name
                         from commission_release_lines l
                         cross join lateral jsonb_array_elements(public._commission_release_line_copy(l)->'people') p
                        where l.release_id = r.id and l.status = 'in_release'
                          -- Not someone who only has an old adjustment left on the line.
                          and jsonb_array_length(p->'parts') > 0
                        order by p->'employee'->>'id') s
                 cross join lateral public._commission_employment(s.id) e
                where not e.regular), '[]'::jsonb))
      from commission_releases r
     where r.status = 'draft');
end;
$$;

-- The status beside a person's own estimate: their own, or anyone's for the full view.
create or replace function public.commission_person_employment(p_employee_id uuid default null)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  -- _commission_page_person refuses anyone who may not open that person's page.
  select jsonb_build_object('status', e.status, 'regular', e.regular)
    from public._commission_employment(public._commission_page_person(public.get_employee_id(), p_employee_id)) e;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function
  public._commission_employment(uuid),
  public._commission_figures_added_up(jsonb),
  public._commission_figures_regular_only(jsonb, date),
  public._commission_release_finalise(uuid, uuid)
from public, anon, authenticated;
revoke execute on function
  public.commission_draft_not_regular(),
  public.commission_person_employment(uuid)
from public, anon;
grant execute on function
  public.commission_draft_not_regular(),
  public.commission_person_employment(uuid)
to authenticated;
