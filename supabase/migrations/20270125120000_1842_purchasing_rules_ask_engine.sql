-- ==============================================================================
-- #1842 (spec #1830): the last functions of Purchasing, Finance and Logistics
-- that read an old switch ask the access engine instead (see docs/adr/0064).
-- The helpers these modules' rules call were already moved by #1831. Nobody's
-- access changes.
--
-- The two IPAS seed functions ran once from their own migrations and nothing in
-- the database calls them. They are rewritten, not dropped: policy tests still
-- run them (111-ipas-section3-signoff, 1223-ipas-payers-list).
--
-- SAFE TO RUN more than once.
-- ==============================================================================

-- Latest before this: 20270107110000_1401_stage_notify.
create or replace function public._sor_purchasing_notice_recipients(p_opportunity_id uuid)
returns uuid[]
language plpgsql
stable
set search_path to 'public'
as $function$
declare
  v_buyers uuid[];
  v_people uuid[];
  v_heads uuid[];
begin
  select coalesce(array_agg(distinct r.buyer_id), '{}'::uuid[])
    into v_buyers
  from public.purchase_requests r
  join public.employees e on e.id = r.buyer_id
  where r.opportunity_id = p_opportunity_id
    and e.is_deleted is not true;

  if cardinality(v_buyers) = 0 then
    select coalesce(array_agg(e.id), '{}'::uuid[])
      into v_heads
    from public.employees e
    where e.is_head
      and exists (select 1 from public._access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key = 'purchasing');
    return v_heads;
  end if;

  select coalesce(array_agg(distinct p.id), '{}'::uuid[])
    into v_people
  from (
    select unnest(v_buyers) as id
    union
    select m.purchasing_incharge_id
    from public.costing_matrices m
    where m.opportunity_id = p_opportunity_id
      and m.purchasing_incharge_id is not null
    union
    select pm.employee_id
    from public.purchase_request_members pm
    join public.purchase_requests r on r.id = pm.request_id
    where r.opportunity_id = p_opportunity_id
      and pm.side = 'purchasing'
  ) p
  join public.employees e on e.id = p.id
  where e.is_deleted is not true;

  return v_people;
end;
$function$;

-- Latest before this: 20261227180000_1233_ipas_payers_seed_by_name.
create or replace function public._ipas_seed_payers()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = other definers).
declare
  v_added integer;
begin
  insert into public.ipas_signer_lists (list_key, employee_id)
  select 'payers', e.id
    from public.employees e
   where not coalesce(e.is_deleted, false)
     and (
       e.call_sign = '201'
       or (
         e.call_sign is null
         and e.name = '201'
         and public._employee_has_access(e.id, 'super_admin')
         and not exists (
           select 1 from public.employees c
            where c.call_sign = '201' and not coalesce(c.is_deleted, false)
         )
       )
     )
  on conflict do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end;
$function$;

-- Latest before this: 20261025110000_586_ipas_section3_signoff.
create or replace function public._ipas_seed_s6_approved()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_added integer;
begin
  insert into public.ipas_signer_lists (list_key, employee_id)
  select 's6_approved', p.id
    from public._access_people('finance') as p(id)
   where not exists (
       select 1 from public.ipas_signer_lists l where l.list_key = 's6_approved' and l.employee_id = p.id
     );
  get diagnostics v_added = row_count;
  return v_added;
end;
$function$;

-- The OPEX Report edge function (supabase/functions/odoo-opex-report) asks with
-- the service role. #1831 left it this grant by default; say it out loud.
grant execute on function public._employee_has_access(uuid, text, text) to service_role;
