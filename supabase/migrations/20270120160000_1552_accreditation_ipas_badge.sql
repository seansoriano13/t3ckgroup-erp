-- #1552: the accreditation badge on the IPAS header (spec #1547).
-- People who read IPAS (Logistics, sign-off list members) do not read accreditations, so this answers
-- with the badge state and valid-until date only. The record id goes only to a caller who reads that
-- application.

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

  -- The best application whose invite is not cancelled: Approved first, then Expired.
  select a.id, a.status, a.valid_until into v_id, v_status, v_valid_until
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where i.odoo_supplier_id::text = v_supplier
     and i.cancelled_at is null
     and a.status in ('approved', 'expired')
   order by a.status = 'approved' desc, a.valid_until desc nulls last
   limit 1;

  return jsonb_build_object(
    'state', case v_status when 'approved' then 'accredited' when 'expired' then 'expired' else 'not_accredited' end,
    'valid_until', v_valid_until,
    'accreditation_id',
      case when v_id is not null and (public.accreditation_can_read() or public.accreditation_approver_reads(v_id)) then v_id end
  );
end;
$function$
;

revoke all on function public.accreditation_ipas_badge(uuid) from public, anon, authenticated;
grant execute on function public.accreditation_ipas_badge(uuid) to authenticated;
