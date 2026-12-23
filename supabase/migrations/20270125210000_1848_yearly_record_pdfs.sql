-- 20270125210000_1848_yearly_record_pdfs.sql
-- #1848 (spec #1845): the yearly record also holds a PDF of each signed form of the year.
--
--   * After the Excel files, a run waits in stage 'pdfs' for a job that runs a browser (GitHub, hourly). The job
--     reads with the service-role key, makes the PDFs, uploads them as zip files of the run, and publishes it.
--   * yearly_record_pdf_forms: per form, how many records were expected, how many PDFs were made, and the numbers
--     of those that failed. Super Admins read it.
--   * yearly_record_pdf_records: which records of a year count as approved or signed, one place for all seven forms.
--   * A run is stopped after 5 minutes of silence while the Excel files are made, 3 hours of waiting for the job,
--     or 15 minutes of silence from the job. One job per run; while it works, waiting runs are not stopped.
--   * A run with more failed and fewer made PDFs in any form than the current record does not replace it.
--   * The read functions the printed forms use also answer the service role. Nobody else's answer changes.
-- Safe to run twice.

-- plpgsql, so a helper that calls it keeps its query plan (#1830).
create or replace function public._is_service_role()
returns boolean language plpgsql stable set search_path = '' as $$
begin
  return coalesce(auth.role(), '') = 'service_role';
end;
$$;
revoke all on function public._is_service_role() from public, anon, authenticated;
grant execute on function public._is_service_role() to service_role;

-- ── Reads the printed forms make ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.ipas_sor_headers(p_ipas_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(ipas_id uuid, opportunity_id uuid, sales_reference text, project_title text, current_stage_name text, sor_code text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public._is_service_role() then
    if public.get_employee_id() is null then
      raise exception 'ipas_sor_headers: not signed in' using errcode = '42501';
    end if;
    if not public.ipas_can_read() then
      return;
    end if;
  end if;
  -- Ask for the IPAS you mean: no ids, no rows.
  if p_ipas_ids is null or cardinality(p_ipas_ids) = 0 then
    return;
  end if;

  return query
    select s.ipas_id, s.opportunity_id, o.sales_reference, o.project_title, fs.name, o.sor_code
      from public.ipas_sors s
      join public.sales_opportunities o on o.id = s.opportunity_id
      left join public.flow_stages fs on fs.id = o.flow_stage_id
     where s.ipas_id = any (p_ipas_ids)
     order by o.sales_reference nulls last, o.sor_code;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ipas_landed_cost(p_ipas_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when public._is_service_role() or coalesce(public.ipas_can_read(), false) then public._ipas_landed_cost(p_ipas_id) end
$function$;

CREATE OR REPLACE FUNCTION public.ipas_can_read_bank_details()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return (select public._is_service_role() or exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
            where l.employee_id = e.id
              and l.list_key in ('s1_approved', 's3_approved')
          )
        )
    ));
end;
$function$;

CREATE OR REPLACE FUNCTION public.transmittal_line_refs(p_transmittal_id uuid)
 RETURNS TABLE(line_id uuid, ipas_number text, po_number text, sor_id uuid, sor_reference text, sor_project text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public._is_service_role() then
    if auth.uid() is null then
      raise exception 'transmittal_line_refs: not signed in' using errcode = '42501';
    end if;
    if not public.transmittal_can_read(p_transmittal_id) then
      return;
    end if;
  end if;

  return query
    select l.id, i.number, i.po_number, o.id, o.sales_reference, o.project_title
      from public.transmittal_lines l
      left join public.ipas i on i.id = l.ipas_id
      left join public.sales_opportunities o on o.id = l.opportunity_id
     where l.transmittal_id = p_transmittal_id
     order by l.position;
end;
$function$;

CREATE OR REPLACE FUNCTION public.costing_matrix_read(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tier   text := case when public._is_service_role() then 'closed_book' else public.costing_tier(p_opportunity_id) end;
  v_matrix uuid;
  v_def    public.costing_tables;
  v_cols   text[];
  v_virtual text;
  v_rows   jsonb;
  v_tables jsonb := '{}'::jsonb;
  v_bands  text[];
  v_sees_bid boolean := public.costing_sees_bid(p_opportunity_id);
begin
  if v_tier is null then
    return null;
  end if;
  select public.costing_subject_matrix(p_opportunity_id) into v_matrix;
  if v_matrix is null then
    return null;
  end if;

  for v_def in select * from public.costing_tables order by table_name loop
    select coalesce(array_agg(c.column_name), '{}') into v_cols
    from public.costing_column_tiers c
    where c.table_name = v_def.table_name and c.column_name <> '*' and v_tier = any (c.tiers);
    if cardinality(v_cols) = 0 then
      continue;
    end if;
    -- #1107: the Bid Decision is not sent to a purchaser who is not the Deal Team, a decider or a Super Admin.
    if v_def.table_name = 'costing_bid_decisions' and not v_sees_bid then
      continue;
    end if;

    -- Computed columns, only those this tier may read.
    select coalesce(string_agg(format('%L, %s', vc.column_name, vc.expression), ', '), '') into v_virtual
    from public.costing_virtual_columns vc
    where vc.table_name = v_def.table_name and vc.column_name = any (v_cols);

    execute format(
      'select coalesce(jsonb_agg(public.costing_pick(to_jsonb(t) %s, $2) order by %s), ''[]''::jsonb) from public.%I t where %s',
      case when v_virtual = '' then '' else '|| jsonb_build_object(' || v_virtual || ')' end,
      v_def.order_by,
      v_def.table_name,
      public.costing_matrix_filter(v_def.table_name)
    ) into v_rows using v_matrix, v_cols;

    v_tables := v_tables || jsonb_build_object(v_def.table_name, v_rows);
  end loop;

  -- The write bands the caller is in, so the screen can show a cell read-only.
  select coalesce(array_agg(b), '{}') into v_bands
    from unnest(array['sales', 'purchasing', 'management', 'technical', 'finance', 'super_admin_only', 'markup']) b
   where public.costing_in_band(p_opportunity_id, b);

  return jsonb_build_object('tier', v_tier, 'matrix_id', v_matrix, 'bands', to_jsonb(v_bands), 'bid_visible', v_sees_bid, 'tables', v_tables);
end;
$function$;

CREATE OR REPLACE FUNCTION public.costing_matrix_header(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tier text := case when public._is_service_role() then 'closed_book' else public.costing_tier(p_opportunity_id) end;
  v_opp record;
  v_m   record;
begin
  if v_tier is null then
    return null;
  end if;
  select m.id, m.s0_number, m.sales_incharge_id into v_m
    from public.costing_matrices m where m.id = p_opportunity_id and m.opportunity_id is null;
  if v_m.id is not null then
    return jsonb_build_object(
      'id', v_m.id,
      'sor_code', null,
      'client_name', null,
      'project_title', v_m.s0_number,
      'sales_reference', v_m.s0_number,
      'deal_owner_id', v_m.sales_incharge_id,
      'standalone', true
    );
  end if;
  select id, sor_code, client_name, project_title, sales_reference, deal_owner_id
    into v_opp
    from public.sales_opportunities
   where id = p_opportunity_id;
  if v_opp.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'id', v_opp.id,
    'sor_code', v_opp.sor_code,
    'client_name', v_opp.client_name,
    'project_title', v_opp.project_title,
    'sales_reference', v_opp.sales_reference,
    'deal_owner_id', v_opp.deal_owner_id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.costing_component_purchases(p_opportunity_id uuid)
 RETURNS TABLE(component_id uuid, po_rfq_no text, ordered_quantity numeric, requests jsonb, ipas jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with comps as (
    select c.id, nullif(btrim(c.po_rfq_no), '') as po_rfq_no
    from public.costing_components c
    join public.costing_tender_lines t on t.id = c.tender_line_id
    join public.costing_matrices m on m.id = t.matrix_id
    where m.opportunity_id = p_opportunity_id
      and (public._is_service_role() or public.costing_can_read(p_opportunity_id))
  ),
  linked as (
    select ic.component_id, pri.id, pri.request_id, pri.name, pri.po_number, pri.status, pri.quantity, pri.odoo_po_line_ids, pri.created_at
    from public._costing_item_components(p_opportunity_id) ic
    join public.purchase_request_items pri on pri.id = ic.item_id
  )
  select
    comps.id,
    comps.po_rfq_no,
    (select coalesce(sum(l.quantity), 0) from linked l
      where l.component_id = comps.id and l.status in ('purchased', 'received')),
    coalesce((
      select jsonb_agg(jsonb_build_object('item_id', l.id, 'request_id', l.request_id, 'name', l.name, 'po_number', nullif(btrim(l.po_number), ''), 'status', l.status, 'odoo_po_line_ids', coalesce(to_jsonb(l.odoo_po_line_ids), '[]'::jsonb))
        order by l.created_at)
      from linked l
      where l.component_id = comps.id
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object('po_number', po.po_number, 'ipas_id', ip.id, 'number', ip.number, 'state', ip.state)
        order by po.po_number)
      from (
        select distinct p.po_number from (
          select nullif(btrim(l.po_number), '') as po_number
          from linked l
          where l.component_id = comps.id and l.status <> 'cancelled'
          union select comps.po_rfq_no
        ) p
        where p.po_number is not null
      ) po
      left join public.ipas ip on ip.id = public._lc_ipas_for_po(po.po_number)
    ), '[]'::jsonb)
  from comps
$function$;

CREATE OR REPLACE FUNCTION public.costing_landed_costs(p_opportunity_id uuid)
 RETURNS TABLE(component_id uuid, total_php numeric, unit_php numeric, mark text, blank_reason text, ordered_quantity numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with comps as (
    select c.id, c.quantity
    from public.costing_components c
    join public.costing_tender_lines t on t.id = c.tender_line_id
    join public.costing_matrices m on m.id = t.matrix_id
    where m.opportunity_id = p_opportunity_id
      and (public._is_service_role() or public.costing_can_read_cost(p_opportunity_id))
  ),
  -- Purchased and Received claim; Cancelled, Cancelled and Cannot source claim nothing.
  live as (
    select pri.id, pri.quantity, pri.po_number, coalesce(pri.odoo_po_line_ids, '{}') as picked
    from public.purchase_request_items pri
    where pri.status in ('purchased', 'received')
  ),
  items as (
    select live.*, ic.component_id, public._lc_ipas_for_po(live.po_number) as ipas_id
    from live
    join public._costing_item_components(p_opportunity_id) ic on ic.item_id = live.id
    join comps on comps.id = ic.component_id
  ),
  claims as (
    select items.id as item_id, items.component_id, items.quantity, items.ipas_id, pick.lid
    from items
    cross join lateral (select distinct u.lid from unnest(items.picked) as u(lid)) as pick
    where items.ipas_id is not null
  ),
  lc as (
    select s.ipas_id, l.odoo_line_id, l.total_php, l.mark
    from (select distinct claims.ipas_id from claims) s
    cross join lateral public.ipas_line_landed_costs(s.ipas_id) l
  ),
  -- Every live Requested Item, on any SOR, that picked the same line.
  claimants as (
    select k.ipas_id, k.lid, count(*) as n, sum(live.quantity) as q
    from (select distinct claims.ipas_id, claims.lid from claims) k
    join public.ipas ip on ip.id = k.ipas_id
    join live on btrim(live.po_number) = ip.po_number and k.lid = any (live.picked)
    group by k.ipas_id, k.lid
  ),
  shares as (
    select
      claims.component_id,
      lc.odoo_line_id is null as missing,
      lc.mark,
      case when coalesce(cm.n, 1) <= 1 then lc.total_php
           else lc.total_php * claims.quantity / nullif(cm.q, 0) end as share
    from claims
    left join lc on lc.ipas_id = claims.ipas_id and lc.odoo_line_id = claims.lid
    left join claimants cm on cm.ipas_id = claims.ipas_id and cm.lid = claims.lid
  ),
  per as (
    select
      comps.id,
      comps.quantity,
      (select count(*) from items where items.component_id = comps.id) as n_items,
      (select coalesce(sum(items.quantity), 0) from items where items.component_id = comps.id) as ordered,
      exists (
        select 1 from items
        where items.component_id = comps.id and (items.ipas_id is null or cardinality(items.picked) = 0)
      ) as not_picked,
      exists (select 1 from shares where shares.component_id = comps.id and shares.missing) as removed,
      exists (select 1 from shares where shares.component_id = comps.id and shares.mark = 'unavailable') as unavailable,
      (select sum(shares.share) from shares where shares.component_id = comps.id) as total,
      (select coalesce(bool_and(shares.mark = 'final'), false) from shares where shares.component_id = comps.id) as final
    from comps
  )
  select
    per.id,
    case when r.reason is null then round(per.total, 2) end,
    case when r.reason is null then round(per.total / nullif(per.quantity, 0), 2) end,
    case when r.reason is null then case when per.final then 'final' else 'provisional' end end,
    r.reason,
    per.ordered
  from per
  cross join lateral (
    select case
      when per.n_items = 0 then 'not_ordered'
      when per.not_picked then 'po_line_not_picked'
      when per.removed then 'line_removed'
      when per.unavailable or per.total is null then 'landed_cost_unavailable'
    end as reason
  ) r
$function$;

CREATE OR REPLACE FUNCTION public.canvass_po_suppliers(p_opportunity_id uuid)
 RETURNS TABLE(component_id uuid, po_number text, supplier_id text, supplier_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    c.id,
    i.po_number,
    nullif(btrim(i.odoo_copy #>> '{supplier,id}'), ''),
    nullif(btrim(i.odoo_copy #>> '{supplier,name}'), '')
  from public.costing_matrices m
  join public.costing_tender_lines l on l.matrix_id = m.id
  join public.costing_components c on c.tender_line_id = l.id
  join public.ipas i on i.po_number = upper(btrim(c.po_rfq_no)) and i.state <> 'cancelled'
  where m.opportunity_id = p_opportunity_id
    and (public._is_service_role() or public.costing_can_read(p_opportunity_id))
    and c.po_rfq_no is not null
$function$;

-- ── The run ─────────────────────────────────────────────────────────────────

alter table public.yearly_record_runs add column if not exists stage text not null default 'excel';
alter table public.yearly_record_runs add column if not exists pdf_job uuid;
alter table public.yearly_record_runs drop constraint if exists yearly_record_runs_stage_check;
alter table public.yearly_record_runs add constraint yearly_record_runs_stage_check check (stage in ('excel', 'pdfs'));

create table if not exists public.yearly_record_pdf_forms (
  run_id uuid not null references public.yearly_record_runs(id) on delete cascade,
  form text not null,
  name text not null,
  expected integer not null,
  made integer not null,
  failed text[] not null default '{}',
  position integer not null generated always as (
    case form when 'ipas' then 1 when 's0_evaluations' then 2 when 'tsr' then 3 when 'transmittals' then 4
              when 'leave' then 5 when 'overtime' then 6 else 7 end) stored,
  primary key (run_id, form),
  constraint yearly_record_pdf_forms_adds_up check (made >= 0 and expected = made + cardinality(failed)),
  constraint yearly_record_pdf_forms_form check (form in ('ipas', 's0_evaluations', 'tsr', 'transmittals', 'leave', 'overtime', 'undertime'))
);
alter table public.yearly_record_pdf_forms enable row level security;
drop policy if exists "yearly_record_pdf_forms_super_admin_read" on public.yearly_record_pdf_forms;
create policy "yearly_record_pdf_forms_super_admin_read" on public.yearly_record_pdf_forms
  for select to authenticated using (public.is_super_admin() is true);
revoke all on public.yearly_record_pdf_forms from anon;
grant select on public.yearly_record_pdf_forms to authenticated;
grant all on public.yearly_record_pdf_forms to service_role;

-- Internal: whether a running run has stopped.
create or replace function public._yearly_record_stalled(r public.yearly_record_runs)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select r.status = 'running' and r.heartbeat_at <= now() - case
    when r.stage = 'excel' then interval '5 minutes'
    when r.pdf_job is null then interval '3 hours'
    else interval '15 minutes'
  end;
$$;
revoke all on function public._yearly_record_stalled(public.yearly_record_runs) from public, anon, authenticated;

create or replace function public._yearly_record_failed(p_run_id uuid, p_file text, p_error text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run public.yearly_record_runs;
begin
  update public.yearly_record_runs
     set status = 'failed', finished_at = now(),
         failed_file = case when stage = 'pdfs' then 'PDFs' else p_file end, error = left(p_error, 500)
   where id = p_run_id and status = 'running'
  returning * into v_run;
  if v_run.id is null then return; end if;
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_run.id, v_run.year, v_run.started_by, 'failed',
          'Making the ' || v_run.year || ' record failed' ||
          case when v_run.stage = 'pdfs' then ' at the PDFs.' else coalesce(' at the ' || p_file || ' file', '') || '.' end);
end $$;

create or replace function public.yearly_record_start(p_year integer)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.yearly_record_runs;
  v_id uuid;
  v_me uuid := public.get_employee_id();
begin
  if public.is_super_admin() is not true then
    raise exception 'Only Super Admins can make a yearly record.' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > extract(year from now() at time zone 'Asia/Manila') then
    raise exception 'Pick a year from 2000 to this year.';
  end if;
  perform pg_advisory_xact_lock(hashtext('yearly_record'), p_year);

  select * into v_run from public.yearly_record_runs where year = p_year and status = 'running' for update;
  if v_run.id is not null then
    if not public._yearly_record_stalled(v_run) then
      raise exception 'The % record is already being made.', p_year;
    end if;
    perform public._yearly_record_failed(
      v_run.id,
      (select name from public.yearly_record_files where run_id = v_run.id and status <> 'done' order by position limit 1),
      'Stopped part way.');
  end if;

  insert into public.yearly_record_runs (year, started_by) values (p_year, v_me) returning id into v_id;
  insert into public.yearly_record_files (run_id, module, name, position)
  select v_id, m.module, m.name, m.position
    from (values
      (1, 'sors', 'SORs'),
      (2, 's0_evaluations', 'S0 Evaluations'),
      (3, 'purchase_requests', 'Purchase Requests'),
      (4, 'canvasses', 'Canvasses'),
      (5, 'ipas', 'IPAS'),
      (6, 'transmittals', 'Transmittals'),
      (7, 'tasks', 'Tasks'),
      (8, 'group_tasks', 'Group Tasks'),
      (9, 'time_off_overtime', 'Time off and overtime'),
      (10, 'activities', 'Activities')
    ) as m(position, module, name);
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_id, p_year, v_me, 'started', 'Started making the ' || p_year || ' record.');
  return v_id;
end $$;

create or replace function public.yearly_record_overview()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.is_super_admin() is not true then
    raise exception 'Only Super Admins can see yearly records.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'runs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', r.id, 'year', r.year, 'status', r.status,
          'started_at', r.started_at, 'finished_at', r.finished_at,
          'made_by', e.name,
          'stage', r.stage,
          'waiting', r.stage = 'pdfs' and r.pdf_job is null,
          'stalled', public._yearly_record_stalled(r),
          'failed_file', r.failed_file, 'error', r.error,
          'files', (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', f.id, 'name', f.name, 'status', f.status, 'row_counts', f.row_counts, 'bytes', f.bytes)
                      order by f.position), '[]'::jsonb)
                      from public.yearly_record_files f where f.run_id = r.id),
          'forms', (select coalesce(jsonb_agg(jsonb_build_object(
                        'form', p.form, 'name', p.name, 'expected', p.expected, 'made', p.made, 'failed', to_jsonb(p.failed))
                      order by p.position), '[]'::jsonb)
                      from public.yearly_record_pdf_forms p where p.run_id = r.id))
        order by r.year desc, r.started_at desc)
        from public.yearly_record_runs r
        left join public.employees e on e.id = r.started_by
       where r.status <> 'replaced'), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.created_at desc)
        from (select ev.id, ev.year, ev.action, ev.detail, ev.created_at, e.name as actor
                from public.yearly_record_events ev
                left join public.employees e on e.id = ev.actor_id
               order by ev.created_at desc limit 100) h), '[]'::jsonb));
end $$;

-- ── The PDF job (service role) ──────────────────────────────────────────────

-- The Excel files are made: the run now waits for the job.
create or replace function public.yearly_record_excel_done(p_run_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.yearly_record_files where run_id = p_run_id and status <> 'done') then
    raise exception 'The record is not finished.';
  end if;
  update public.yearly_record_runs set stage = 'pdfs', heartbeat_at = now()
   where id = p_run_id and status = 'running' and stage = 'excel';
end $$;

-- How many runs wait for a job.
create or replace function public.yearly_record_pdf_waiting()
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::integer from public.yearly_record_runs where status = 'running' and stage = 'pdfs' and pdf_job is null;
$$;

-- Takes the longest-waiting run for this job; no row when none waits.
create or replace function public.yearly_record_pdf_claim(p_job uuid)
returns table (run_id uuid, year integer)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare v_run public.yearly_record_runs;
begin
  select * into v_run from public.yearly_record_runs r
   where r.status = 'running' and r.stage = 'pdfs' and r.pdf_job is null
   order by r.started_at limit 1 for update skip locked;
  if v_run.id is null then return; end if;
  update public.yearly_record_runs r set pdf_job = p_job, heartbeat_at = now() where r.id = v_run.id;
  return query select v_run.id, v_run.year;
end $$;

-- A sign of life. False when the run is no longer this job's: it must stop.
create or replace function public.yearly_record_pdf_beat(p_run_id uuid, p_job uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_mine boolean;
begin
  update public.yearly_record_runs set heartbeat_at = now()
   where id = p_run_id and pdf_job = p_job and status = 'running';
  v_mine := found;
  -- A run waiting behind this one is not stopped: the job is alive and will get to it.
  if v_mine then
    update public.yearly_record_runs set heartbeat_at = now()
     where status = 'running' and stage = 'pdfs' and pdf_job is null;
  end if;
  return v_mine;
end $$;

-- Internal: the job's writes are refused once the run is not its own.
create or replace function public._yearly_record_job_run(p_run_id uuid, p_job uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.yearly_record_pdf_beat(p_run_id, p_job) is not true then
    raise exception 'This run is not this job''s any more.';
  end if;
end $$;

/**
 * Which records of a year get a PDF, oldest first: [{ id, number }], and for leave, overtime and undertime also
 * the table and the rows the form prints. A year is the created date in Manila.
 */
create or replace function public.yearly_record_pdf_records(p_form text, p_year integer)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_from timestamptz := make_timestamptz(p_year, 1, 1, 0, 0, 0, 'Asia/Manila');
  v_to timestamptz := make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'Asia/Manila');
  v_list jsonb;
begin
  if p_form = 'ipas' then
    select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.number) order by i.created_at, i.id) into v_list
      from public.ipas i
     where i.state = 'filed' and i.created_at >= v_from and i.created_at < v_to;
  elsif p_form = 's0_evaluations' then
    -- A live final approval. SORs are left out as in the Excel file (deleted and test ones).
    select jsonb_agg(jsonb_build_object(
             'id', coalesce(m.opportunity_id, m.id),
             'number', coalesce(nullif(o.sales_reference, ''), nullif(m.s0_number, ''), nullif(o.sor_code, ''), m.id::text))
           order by m.created_at, m.id) into v_list
      from public.costing_matrices m
      left join public.sales_opportunities o on o.id = m.opportunity_id
     where coalesce(o.is_deleted, false) = false and coalesce(o.is_scratch, false) = false
       and m.created_at >= v_from and m.created_at < v_to
       and exists (select 1 from public.costing_signoffs s
                    where s.matrix_id = m.id and s.role = 'final_approved' and s.cleared_at is null);
  elsif p_form = 'transmittals' then
    select jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number) order by t.created_at, t.id) into v_list
      from public.transmittals t
     where t.state = 'closed' and t.created_at >= v_from and t.created_at < v_to;
  elsif p_form = 'tsr' then
    select jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number) order by t.created_at, t.id) into v_list
      from public.transmittals t
     where t.state <> 'cancelled' and t.created_at >= v_from and t.created_at < v_to
       and exists (select 1 from public.transmittal_stages s
                    where s.transmittal_id = t.id and s.stage = 'technical_inspection' and s.completed_at is not null);
  elsif p_form in ('leave', 'overtime', 'undertime') then
    -- One form per application: the days of one leave share a group. The number is the one the form prints.
    with day_rows as (
      select 'sil_leaves' as tbl, id, coalesce(leave_group_id, id) as grp, date, created_at, 'LV' as prefix
        from public.sil_leaves where p_form = 'leave' and status = 'APPROVED'
      union all
      select 'offset_leaves', id, coalesce(leave_group_id, id), date, created_at, 'LV'
        from public.offset_leaves where p_form = 'leave' and status = 'APPROVED'
      union all
      select 'lwop_leaves', id, coalesce(leave_group_id, id), date, created_at, 'LV'
        from public.lwop_leaves where p_form = 'leave' and status = 'APPROVED'
      union all
      select 'overtime_requests', id, id, date, created_at, 'OT'
        from public.overtime_requests where p_form = 'overtime' and status in ('APPROVED_PAID', 'APPROVED_OFFSET')
      union all
      select 'undertime_requests', id, id, date, created_at, 'UT'
        from public.undertime_requests where p_form = 'undertime' and status = 'APPROVED'
    ), forms as (
      select tbl, grp, min(created_at) as made_at,
             (array_agg(id order by date, id))[1] as first_id,
             (array_agg(created_at order by date, id))[1] as first_made,
             min(prefix) as prefix,
             jsonb_agg(id order by date, id) as rows
        from day_rows group by tbl, grp
    )
    select jsonb_agg(jsonb_build_object(
             'id', grp,
             'number', prefix || '-' || to_char(first_made at time zone 'UTC', 'YYYY') || '-' || upper(left(replace(first_id::text, '-', ''), 4)),
             'table', tbl,
             'rows', rows)
           order by made_at, grp) into v_list
      from forms where made_at >= v_from and made_at < v_to;
  else
    raise exception 'No such form.';
  end if;
  return coalesce(v_list, '[]'::jsonb);
end $$;

-- A zip is about to be uploaded: it is listed with the run's files, so a failed run's upload can be removed.
create or replace function public.yearly_record_pdf_part(p_run_id uuid, p_job uuid, p_module text, p_name text, p_position integer, p_path text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  perform public._yearly_record_job_run(p_run_id, p_job);
  insert into public.yearly_record_files (run_id, module, name, position, status, path)
  values (p_run_id, p_module, p_name, p_position, 'working', p_path)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.yearly_record_pdf_part_done(p_file_id uuid, p_job uuid, p_count integer, p_bytes bigint)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._yearly_record_job_run((select run_id from public.yearly_record_files where id = p_file_id), p_job);
  update public.yearly_record_files
     set status = 'done', row_counts = jsonb_build_object('PDFs', p_count), bytes = p_bytes, done_at = now()
   where id = p_file_id;
end $$;

create or replace function public.yearly_record_pdf_form(p_run_id uuid, p_job uuid, p_form text, p_name text, p_expected integer, p_made integer, p_failed text[])
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._yearly_record_job_run(p_run_id, p_job);
  insert into public.yearly_record_pdf_forms (run_id, form, name, expected, made, failed)
  values (p_run_id, p_form, p_name, p_expected, p_made, coalesce(p_failed, '{}'))
  on conflict (run_id, form) do update
    set name = excluded.name, expected = excluded.expected, made = excluded.made, failed = excluded.failed;
end $$;

create or replace function public.yearly_record_publish(p_run_id uuid)
returns setof text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_run public.yearly_record_runs;
  v_failed integer;
begin
  select * into v_run from public.yearly_record_runs where id = p_run_id and status = 'running' for update;
  if v_run.id is null then return; end if;
  if v_run.stage <> 'pdfs'
     or exists (select 1 from public.yearly_record_files where run_id = p_run_id and status <> 'done')
     or (select count(*) from public.yearly_record_pdf_forms where run_id = p_run_id) < 7 then
    raise exception 'The record is not finished.';
  end if;
  select coalesce(sum(cardinality(failed)), 0) into v_failed from public.yearly_record_pdf_forms where run_id = p_run_id;
  perform pg_advisory_xact_lock(hashtext('yearly_record'), v_run.year);
  -- A less complete run never replaces the record: more PDFs failed and fewer were made, for any form.
  if exists (select 1 from public.yearly_record_pdf_forms n
               join public.yearly_record_pdf_forms o on o.form = n.form
               join public.yearly_record_runs c on c.id = o.run_id
              where n.run_id = p_run_id and c.year = v_run.year and c.status = 'current'
                and cardinality(n.failed) > cardinality(o.failed) and n.made < o.made) then
    raise exception 'Some PDFs could not be made, so the last record was kept.';
  end if;
  update public.yearly_record_runs set status = 'replaced' where year = v_run.year and status = 'current';
  update public.yearly_record_runs set status = 'current', finished_at = now() where id = p_run_id;
  insert into public.yearly_record_events (run_id, year, actor_id, action, detail)
  values (v_run.id, v_run.year, v_run.started_by, 'finished',
          'The ' || v_run.year || ' record is ready.' || case
            when v_failed = 0 then ''
            when v_failed = 1 then ' 1 PDF could not be made.'
            else ' ' || v_failed || ' PDFs could not be made.' end);
  return query
    select f.path from public.yearly_record_files f
      join public.yearly_record_runs r on r.id = f.run_id
     where r.year = v_run.year and r.status in ('replaced', 'failed') and f.path is not null and f.removed_at is null;
end $$;

revoke all on function public.yearly_record_excel_done(uuid) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_waiting() from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_claim(uuid) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_beat(uuid, uuid) from public, anon, authenticated;
revoke all on function public._yearly_record_job_run(uuid, uuid) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_records(text, integer) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_part(uuid, uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_part_done(uuid, uuid, integer, bigint) from public, anon, authenticated;
revoke all on function public.yearly_record_pdf_form(uuid, uuid, text, text, integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.yearly_record_excel_done(uuid) to service_role;
grant execute on function public.yearly_record_pdf_waiting() to service_role;
grant execute on function public.yearly_record_pdf_claim(uuid) to service_role;
grant execute on function public.yearly_record_pdf_beat(uuid, uuid) to service_role;
grant execute on function public.yearly_record_pdf_records(text, integer) to service_role;
grant execute on function public.yearly_record_pdf_part(uuid, uuid, text, text, integer, text) to service_role;
grant execute on function public.yearly_record_pdf_part_done(uuid, uuid, integer, bigint) to service_role;
grant execute on function public.yearly_record_pdf_form(uuid, uuid, text, text, integer, integer, text[]) to service_role;
