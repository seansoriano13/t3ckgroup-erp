-- The Compliance Officer starts as the Compliance Officer Position Holder (#1595, spec #1579).
--
-- WHY: Sales or Purchasing named the same Admin employee by hand on every S0 Evaluation.
--
-- WHAT THIS ADDS
--   * costing_compliance_officer_holders(sor): who holds the Compliance Officer Commission Position today: the SOR's
--     own holders where it has any, the company's otherwise. Matched by the Position's name (trimmed, any case).
--     The picker lists them first. The rows are already readable by everyone signed in.
--   * A new S0 Evaluation with exactly one such holder starts with that person as its Compliance Officer. With none
--     or several, nobody is named. A holder outside the Admin sub-department can't be the Compliance Officer
--     (#1582), so nobody is named then either: the S0 Evaluation must still open.
--   * A standalone S0 Evaluation (#966) has no SOR for the notice to open, so the person hears it when it joins one.
--
-- UNCHANGED: S0 Evaluations that already exist, and who may change the Compliance Officer.
--
-- SAFE TO RUN AT ANY TIME: create or replace, drop-then-create for triggers. Idempotent.

-- Not SECURITY DEFINER and granted to nobody: only the two functions below call it.
create or replace function public._costing_compliance_officer_holders(p_opportunity_id uuid)
returns setof uuid
language sql
stable
set search_path = public
as $$
  select distinct h.employee_id
    from public._commission_sor_holders_on(p_opportunity_id, (now() at time zone 'Asia/Manila')::date) h
    join public.commission_positions p on p.id = h.position_id
    join public.employees e on e.id = h.employee_id and not coalesce(e.is_deleted, false)
   where lower(btrim(p.name)) = 'compliance officer'
$$;

revoke all on function public._costing_compliance_officer_holders(uuid) from public, anon, authenticated;

create or replace function public.costing_compliance_officer_holders(p_opportunity_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select h from public._costing_compliance_officer_holders(p_opportunity_id) h
   where public.get_employee_id() is not null
$$;

revoke all on function public.costing_compliance_officer_holders(uuid) from public, anon;
grant execute on function public.costing_compliance_officer_holders(uuid) to authenticated;

create or replace function public.costing_start_compliance_officer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_holders uuid[];
begin
  if new.compliance_officer_id is not null then
    return new;
  end if;
  v_holders := array(select public._costing_compliance_officer_holders(new.opportunity_id));
  if cardinality(v_holders) = 1 then
    -- The rule of costing_check_compliance_officer: an Admin employee, or nobody.
    select e.id into new.compliance_officer_id
      from public.employees e
     where e.id = v_holders[1] and lower(btrim(e.sub_department)) = 'admin';
  end if;
  return new;
end;
$$;

revoke all on function public.costing_start_compliance_officer() from public, anon, authenticated;

-- Runs after costing_bands (triggers fire by name): the start is the database's, not a write by whoever opens it.
drop trigger if exists costing_start_compliance_officer on public.costing_matrices;
create trigger costing_start_compliance_officer
  before insert on public.costing_matrices
  for each row execute function public.costing_start_compliance_officer();

-- The #1582 body, plus: joining an SOR counts as being named on it.
create or replace function public._costing_notify_compliance_officer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sor text;
  v_project text;
begin
  if new.compliance_officer_id is null or new.opportunity_id is null then
    return null;
  end if;
  if tg_op = 'UPDATE'
     and new.compliance_officer_id is not distinct from old.compliance_officer_id
     and old.opportunity_id is not null then
    return null;
  end if;
  if new.compliance_officer_id is not distinct from public.get_employee_id() then
    return null;
  end if;
  if not exists (
    select 1 from public.employees e where e.id = new.compliance_officer_id and not coalesce(e.is_deleted, false)
  ) then
    return null;
  end if;

  select o.sor_code, o.project_title into v_sor, v_project
    from public.sales_opportunities o where o.id = new.opportunity_id;

  if exists (
    select 1 from public.notifications n
     where n.recipient_id = new.compliance_officer_id
       and n.type = 'COSTING_COMPLIANCE_OFFICER_NAMED'
       and n.reference_id = new.opportunity_id::text
       and coalesce(n.is_read, false) = false
  ) then
    return null;
  end if;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (
    new.compliance_officer_id,
    public.get_employee_id(),
    'COSTING_COMPLIANCE_OFFICER_NAMED',
    'You are the Compliance Officer',
    coalesce(v_sor, 'An SOR') || ' · ' || coalesce(v_project, '') || ': products are waiting for your Compliance Requirements answer.',
    new.opportunity_id::text
  );
  return null;
end;
$$;

revoke all on function public._costing_notify_compliance_officer() from public, anon, authenticated;

drop trigger if exists costing_notify_compliance_officer on public.costing_matrices;
create trigger costing_notify_compliance_officer
  after insert or update of compliance_officer_id, opportunity_id on public.costing_matrices
  for each row execute function public._costing_notify_compliance_officer();
