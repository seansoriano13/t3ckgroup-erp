-- ==============================================================================
-- 20270120190000_1547_accreditation_odoo_link_renewal_badge.sql
--
-- Supplier Accreditation, review fixes (spec #1547):
--   * Purchasing or a Super Admin links a supplier to Odoo later, or changes the
--     link, with a history line. Refused on a cancelled invite. The IPAS badge and
--     the batch list read the invite, so they follow it;
--   * a renewal being checked shows Expired on the IPAS badge, not Not accredited.
-- Idempotent.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.accreditation_set_odoo_supplier(p_invite_id uuid, p_odoo_supplier_id bigint, p_supplier_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_invite accreditation_invites;
  v_id uuid;
  v_name text := left(btrim(coalesce(p_supplier_name, '')), 200);
begin
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to link a supplier' using errcode = '42501';
  end if;
  if p_odoo_supplier_id is null or p_odoo_supplier_id < 1 then
    raise exception 'accreditation: pick a supplier from Odoo' using errcode = '22023';
  end if;
  select * into v_invite from accreditation_invites where id = p_invite_id for update;
  if not found then
    raise exception 'accreditation: no such invite' using errcode = 'AC404';
  end if;
  if v_invite.cancelled_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'cancelled');
  end if;
  if v_invite.odoo_supplier_id is not distinct from p_odoo_supplier_id then
    return jsonb_build_object('ok', true);
  end if;

  update accreditation_invites set odoo_supplier_id = p_odoo_supplier_id where id = p_invite_id;
  select a.id into v_id from accreditations a where a.invite_id = p_invite_id;
  perform public._accreditation_event(v_id, 'odoo', v_actor, 'staff',
    case when v_invite.odoo_supplier_id is null then 'Linked to the Odoo supplier ' else 'Odoo supplier changed to ' end
    || coalesce(nullif(v_name, ''), '#' || p_odoo_supplier_id::text));
  return jsonb_build_object('ok', true);
end;
$function$
;

revoke all on function public.accreditation_set_odoo_supplier(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.accreditation_set_odoo_supplier(uuid, bigint, text) to authenticated;

CREATE OR REPLACE FUNCTION public.accreditation_ipas_badge(p_ipas_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_supplier text;
  v_id uuid;
  v_status text;
  v_valid_until date;
begin
  -- Null means no badge: the caller does not read IPAS, or the IPAS has no Odoo supplier.
  if not public.ipas_can_read() then
    return null;
  end if;
  select odoo_copy->'supplier'->>'id' into v_supplier from ipas where id = p_ipas_id;
  if v_supplier is null then
    return null;
  end if;

  -- The best application whose invite is not cancelled: Approved first, then Expired, then a
  -- renewal being checked (approved once, so it holds a certificate number, and not Rejected).
  select a.id, a.status, a.valid_until into v_id, v_status, v_valid_until
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where i.odoo_supplier_id::text = v_supplier
     and i.cancelled_at is null
     and (a.status in ('approved', 'expired') or (a.certificate_number is not null and a.status <> 'rejected'))
   order by a.status = 'approved' desc, a.status = 'expired' desc, a.valid_until desc nulls last
   limit 1;

  return jsonb_build_object(
    'state', case when v_id is null then 'not_accredited' when v_status = 'approved' then 'accredited' else 'expired' end,
    'renewing', v_id is not null and v_status not in ('approved', 'expired'),
    'valid_until', v_valid_until,
    'accreditation_id',
      case when v_id is not null and (public.accreditation_can_read() or public.accreditation_approver_reads(v_id)) then v_id end
  );
end;
$function$
;
