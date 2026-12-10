-- IPAS starts with the S0 Evaluation's Compliance Requirements (#1591, spec #1579).
--
-- WHY: Admin answers Compliance Requirements per product on the S0 Evaluation (#1582). When an IPAS asks the same
-- question later, Purchasing should not answer it twice.
--
-- WHAT THIS ADDS
--   * ipas_compliance_from_s0(p_ipas_id): read-only. For an IPAS that asks (compliance_asked), is still open and has
--     no answer yet (compliance_needed is null), it reads the Components named by the Requested Items bought on the
--     IPAS's PO (purchase_request_items.po_number = ipas.po_number, component_id not null) and returns
--       { state: 'kinds', kinds: [{ kind_id, label, active }] }   some product needs kinds: the union of them, active
--                                                                  kinds only (a retired kind is not offered for a new answer)
--       { state: 'none',  kinds: [] }                              every linked product is None needed
--       null                                                       none linked or answered, mixed none/unanswered
--                                                                  with no kinds, answered/filed/cancelled/older IPAS
--     Nothing is written: the answer is saved by a person through ipas_set_compliance, with who and when.
--   * Callers: those who read IPAS (ipas_can_read), Logistics access or a Super Admin. The function is security
--     definer because Purchasing cannot read the S0 Evaluation's rows directly; it returns kinds only, no money.
--
-- SAFE TO RUN AT ANY TIME: create or replace. Idempotent.

create or replace function public.ipas_compliance_from_s0(p_ipas_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ipas public.ipas;
  v_components uuid[];
  v_none integer;
  v_kinds jsonb;
begin
  if public.get_employee_id() is null then
    return null;
  end if;
  if not (
    coalesce(public.ipas_can_read(), false)
    or coalesce(public.has_logistics_access(), false)
    or coalesce(public.is_super_admin(), false)
  ) then
    return null;
  end if;

  select * into v_ipas from public.ipas where id = p_ipas_id;
  if not found or v_ipas.state is distinct from 'open' or not v_ipas.compliance_asked or v_ipas.compliance_needed is not null then
    return null;
  end if;

  -- The distinct Components named by the Requested Items bought on this IPAS's PO.
  select coalesce(array_agg(distinct i.component_id), '{}') into v_components
    from public.purchase_request_items i
   where i.po_number = v_ipas.po_number and i.component_id is not null;

  select count(*) into v_none
    from public.costing_components c
   where c.id = any (v_components) and c.cr_answer = 'none';

  select coalesce(jsonb_agg(jsonb_build_object('kind_id', o.id, 'label', o.label, 'active', o.active) order by o.sort, o.label), '[]'::jsonb)
    into v_kinds
    from public.ipas_options o
   where o.list = 'compliance_kind'
     and o.active
     and o.id in (
       select k
         from public.costing_components c, unnest(c.cr_kind_ids) k
        where c.id = any (v_components) and c.cr_answer = 'kinds'
     );

  if jsonb_array_length(v_kinds) > 0 then
    return jsonb_build_object('state', 'kinds', 'kinds', v_kinds);
  end if;
  -- "None needed" starts the answer as No only when every linked product says it.
  if v_none > 0 and v_none = cardinality(v_components) then
    return jsonb_build_object('state', 'none', 'kinds', '[]'::jsonb);
  end if;
  return null;
end;
$$;

comment on function public.ipas_compliance_from_s0(uuid) is
  '#1591: the Compliance Requirements an unanswered, open IPAS starts with, read from the S0 Evaluation through the Requested Items bought on its PO: {state: kinds|none, kinds} or null. Writes nothing.';

revoke all on function public.ipas_compliance_from_s0(uuid) from public, anon;
grant execute on function public.ipas_compliance_from_s0(uuid) to authenticated;
