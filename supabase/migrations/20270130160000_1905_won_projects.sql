-- #1905 (spec #1898): every employee sees the projects the company has won, and opens one to see its
-- commission and nothing else of the SOR. ADR 0021 (2026-12-23) and ADR 0065.
--
-- _commission_may_see_sor lets every employee see the commission of a won SOR: one with a Contract Date
-- that is not lost, deleted, practice or Retail. One without a Contract Date stays as it was. Nothing else
-- asks this function: sor_access_level and every policy on the SOR and its records are untouched.
--
-- commission_won_projects lists them, a page at a time. Each row is cut from commission_sor_view, so the
-- list never says more, or something else, than the window it opens.
--
-- The _commission_ helpers below check no caller and are granted to nobody.

-- As in 1904, plus the won SORs.
create or replace function public._commission_may_see_sor(p_sor public.sales_opportunities, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from employees e where e.id = p_viewer and not coalesce(e.is_deleted, false))
     and ((p_sor.contract_date is not null and public._commission_sor_eligible(p_sor))
          or public._commission_full_view(p_viewer)
          or public.sor_access_level(p_sor.id) in ('full', 'participant')
          or exists (select 1 from public._commission_sor_shares(p_sor) s where s.employee_id = p_viewer)
          or exists (select 1 from public._commission_sor_holders(p_sor.id) h where h.employee_id = p_viewer)
          or exists (select 1 from commission_release_lines l cross join lateral jsonb_array_elements(l.approved_figures->'people') p
                      where l.opportunity_id = p_sor.id and l.status = 'in_release'
                        and p->'employee'->>'id' = p_viewer::text and jsonb_array_length(p->'parts') > 0));
$$;
revoke all on function public._commission_may_see_sor(public.sales_opportunities, uuid) from public, anon, authenticated;

-- The name of the Stage an SOR is on, as the SOR's own screens show it: from the Sales Flow version it runs,
-- else the live flow, else its status where it has no flow Stage.
create or replace function public._commission_stage_label(p_sor public.sales_opportunities)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select s->>'name' from flow_snapshots f, jsonb_array_elements(f.snapshot_data->'stages') as s
      where f.id = p_sor.flow_snapshot_id and s->>'id' = p_sor.flow_stage_id::text limit 1),
    (select s.name from flow_stages s where s.id = p_sor.flow_stage_id),
    (select s.label from crm_pipeline_stages s where s.code = p_sor.status),
    p_sor.status);
$$;
revoke all on function public._commission_stage_label(public.sales_opportunities) from public, anon, authenticated;

-- As in 1904, less what is not commission for someone who cannot open the SOR.
CREATE OR REPLACE FUNCTION public.commission_sor_breakdown(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean;
  v_sor public.sales_opportunities;
  v_on date;
  v_entry jsonb;
begin
  if v_viewer is null then
    raise exception 'commission_sor_breakdown: not signed in' using errcode = '42501';
  end if;
  v_full := public._commission_full_view(v_viewer);

  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_entry := public._commission_sor_entry(v_sor, v_on, v_viewer, v_full);
  if v_entry is null then
    raise exception 'No effective Commission Rate found as of %.', v_on using errcode = 'P0002';
  end if;
  -- Each Department's Positions and holders, with the pool share they are cut from. A head reads their
  -- own department as the full view does.
  select v_entry || jsonb_build_object('departmentShares', coalesce(jsonb_agg(
           s.share || case when (s.share->>'isSales')::boolean then '{}'::jsonb else jsonb_build_object(
             'positions', public._commission_department_positions(
               v_sor.id, d.id,
               coalesce((s.share->>'amount')::numeric, public._commission_sor_pool(v_sor, v_on)
                 * ((s.share->>'allocationPercent')::numeric / 100)),
               v_viewer, v_full or coalesce((s.share->>'isHead')::boolean, false))) end
           order by s.n), '[]'::jsonb))
    into v_entry
    from jsonb_array_elements(v_entry->'departmentShares') with ordinality as s(share, n)
    join commission_departments d on d.name = s.share->>'name';

  -- Someone who cannot open the SOR gets its commission only: not where the deal stands or who else is on it.
  if not v_full and public.sor_access_level(v_sor.id) not in ('full', 'participant') then
    v_entry := v_entry - array['opportunityNo', 'status', 'saleTypeId', 'flowStageId', 'createdAt', 'participants', 'hasMissingParticipants'];
  end if;

  return v_entry || jsonb_build_object('fullView', v_full, 'opportunityId', v_sor.id, 'rateAsOfDate', v_on,
                                       'canOverride', public._commission_can_override(v_viewer));
end;
$function$;

-- As in 1904, plus what names the SOR.
CREATE OR REPLACE FUNCTION public.commission_sor_view(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor public.sales_opportunities;
  v_line commission_release_lines;
  v_settled boolean;
  v_figures jsonb;
  v_typed boolean;
  v_split jsonb;
  v_mine numeric;
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  select l.* into v_line from commission_release_lines l
   where l.opportunity_id = v_sor.id and l.status = 'in_release';
  v_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_line.release_id), false);
  -- What Management typed on a Draft can still change: the full view only.
  v_typed := v_settled or public._commission_full_view(v_viewer);
  if v_line.id is not null then
    v_figures := public._commission_release_line_copy(v_line);
  end if;

  -- No Commission Rate for its day: there is no split to show.
  if public._commission_sor_pool(v_sor, coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) is not null then
    v_split := public.commission_sor_breakdown(v_sor.id);
    if v_line.approved_figures is not null then
      v_split := public._commission_split_as_approved(v_split, v_line.approved_figures, v_viewer);
    end if;

    with share as (
      select s.share, s.n, 0 as d, 0::bigint as p from jsonb_array_elements(v_split->'salesRoleShares') with ordinality as s(share, n)
      union all
      select h.share, h.n, d.n, p.n
        from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n)
       cross join lateral jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n)
       cross join lateral jsonb_array_elements(p.pos->'holders') with ordinality as h(share, n)
    ), seen as (
      -- An amount in the breakdown is a share this viewer may see.
      select share.d, share.p, share.n, share.share || case when share.share ? 'amount'
               then public._commission_share_cuts(person.figures, (share.share->>'amount')::numeric, v_typed) else '{}'::jsonb end as share
        from share
        left join lateral (select f as figures from jsonb_array_elements(v_figures->'people') f
                            where f->'employee'->>'id' = share.share->'employee'->>'id') person on true
    )
    -- The duplicates of these shares are left out, so no amount is here twice.
    select (v_split - 'positionShares' - 'teamShares') || jsonb_build_object(
             'salesRoleShares', coalesce((select jsonb_agg(share order by n) from seen where d = 0), '[]'::jsonb),
             'departmentShares', (
               select jsonb_agg(d.share || jsonb_build_object('key', (select c.key from commission_departments c where c.name = d.share->>'name'))
                        || case when d.share ? 'positions' then jsonb_build_object('positions', (
                             select coalesce(jsonb_agg(p.pos || jsonb_build_object('holders', coalesce(
                                      (select jsonb_agg(share order by n) from seen where seen.d = d.n and seen.p = p.n), '[]'::jsonb)) order by p.n), '[]'::jsonb)
                               from jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n))) else '{}'::jsonb end
                        order by d.n)
                 from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n))),
           (select sum((share->>'amount')::numeric) from seen where share->'employee'->>'id' = v_viewer::text)
      into v_split, v_mine;
  end if;

  return jsonb_build_object(
    'opportunityId', v_sor.id,
    -- What names it, for someone who gets nothing else of the SOR (#1905).
    'sor', jsonb_build_object('sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no), 'projectTitle', v_sor.project_title,
                              'clientName', v_sor.client_name, 'stage', public._commission_stage_label(v_sor)),
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null),
    'schedule', public._commission_sor_release(v_sor),
    -- Whether the amounts are fixed: its release is Approved or Released.
    'settled', v_settled,
    -- Whether they come from the line's fixed copy, which a later change of a rate or holder does not move.
    'fixed', v_line.approved_figures is not null,
    'conditions', public._commission_sor_conditions(v_sor, v_viewer,
      public._commission_sees_releases(v_viewer) or public.sor_access_level(v_sor.id) in ('full', 'participant')),
    'split', v_split,
    -- Everything they get on this SOR, over all their shares; null with none.
    'mine', case when v_mine is not null then jsonb_build_object('amount', round(v_mine, 2)) || public._commission_share_cuts(
      (select f from jsonb_array_elements(v_figures->'people') f where f->'employee'->>'id' = v_viewer::text), v_mine, v_typed) end)
    -- The Deal Team types it in while it is blank (after that, a Super Admin only).
    || case when v_sor.contract_date is null then jsonb_build_object('contractDateBy', jsonb_build_object(
         'dealOwner', (select e.name from employees e where e.id = v_sor.deal_owner_id),
         'canFill', public.sor_access_level(v_sor.id) = 'full' and coalesce(public.sor_can_edit_opportunity(v_sor.id), false))) else '{}'::jsonb end;
end;
$function$;

-- The won projects, newest PO date first, for every employee. `mine` is the caller's own amount on it (and
-- what is paid of it after the cuts), null with no share. The contract value and the pool are there for the
-- full view only. `unrated`: no Commission Rate for its day, so there is no amount to show yet.
-- The search reads only what the list shows.
create or replace function public.commission_won_projects(p_search text default null, p_page integer default 1, p_page_size integer default 25)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean;
  v_search text := lower(btrim(coalesce(p_search, '')));
  v_size integer := least(greatest(coalesce(p_page_size, 25), 1), 50);
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_result jsonb;
begin
  if not exists (select 1 from employees where id = v_viewer and not coalesce(is_deleted, false)) then
    raise exception 'Sign in to see the won projects.' using errcode = '42501';
  end if;
  v_full := public._commission_full_view(v_viewer);

  with won as materialized (
    select o.id, o.contract_date, o.created_at
      from sales_opportunities o
     where o.contract_date is not null
       and (v_search = '' or position(v_search in lower(concat_ws(' ', coalesce(o.sor_code, 'SOR-' || o.serial_no), o.project_title, o.client_name))) > 0)
       and public._commission_sor_eligible(o)
  ), shown as materialized (
    select w.id, w.contract_date, w.created_at, public.commission_sor_view(w.id) as view
      from (select * from won order by contract_date desc, created_at desc, id limit v_size offset (v_page - 1) * v_size) w
  )
  select jsonb_build_object(
           'fullView', v_full,
           'total', (select count(*) from won),
           'rows', coalesce(jsonb_agg(
             jsonb_build_object('id', id) || (view->'sor') || jsonb_build_object(
               'contractDate', view->'contractDate',
               'collectedOn', view->'collectedOn',
               'schedule', view->'schedule',
               'unrated', view->'split' = 'null'::jsonb,
               'mine', case when view->'mine' <> 'null'::jsonb then (view->'mine') - 'cuts' end)
             || case when v_full then jsonb_build_object(
                  'contractValue', view->'split'->'contractValue', 'commissionPool', view->'split'->'commissionPool') else '{}'::jsonb end
             order by contract_date desc, created_at desc, id), '[]'::jsonb))
    into v_result
    from shown;
  return v_result;
end;
$$;
revoke all on function public.commission_won_projects(text, integer, integer) from public, anon;
grant execute on function public.commission_won_projects(text, integer, integer) to authenticated, service_role;
