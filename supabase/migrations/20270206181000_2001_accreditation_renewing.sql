-- #2001 (spec #1994): the accreditation badge says Renewing, and since when, while new papers are checked.
--
-- One place works it out when read; the Accreditation Status is not stored differently and not changed.
--   accredited      an Approved application
--   expired         one approved before (it holds a certificate number) and not Approved now: nothing
--                   was sent, a paper in the new set was Declined, it was sent back, or it was Rejected
--   renewing        expired, and the new papers are waiting to be checked. renewing_since is the Manila
--                   day they were last sent
--   not_accredited  none of these
-- A Dealer Accreditation is not a supplier's, so it decides nothing. Reads only. Safe to run twice.
create or replace function public._supplier_accreditation_state(p_supplier text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the badge, supplier page and Canvass functions).
  select jsonb_build_object(
           'id', b.id,
           'state', case when b.id is null then 'not_accredited' when b.status = 'approved' then 'accredited' else 'expired' end,
           'renewing', coalesce(r.renewing, false),
           'valid_until', b.valid_until)
         || case when s.day is null then '{}'::jsonb else jsonb_build_object('renewing_since', s.day) end
    from (select 1) one
    left join lateral (
      select a.id, a.status, a.valid_until
        from public.accreditations a
        join public.accreditation_invites i on i.id = a.invite_id
       where i.odoo_supplier_id::text = p_supplier and i.cancelled_at is null and a.kind <> 'dealer'
         and (a.status in ('approved', 'expired') or a.certificate_number is not null)
       order by a.status = 'approved' desc, a.status = 'expired' desc, a.status = 'rejected', a.valid_until desc nulls last
       limit 1
    ) b on true
    left join lateral (
      select b.status in ('submitted', 'under_review', 'for_approval')
             and not exists (select 1 from public.accreditation_papers p
                               join public.accreditation_paper_files f
                                 on f.paper_id = p.id and f.replaced_at is null and f.removed_at is null
                              where p.accreditation_id = b.id and not p.staff_only and f.verdict = 'needs_fix') as renewing
    ) r on true
    left join lateral (
      -- Sent from Expired, or sent again after being sent back.
      select (max(e.created_at) at time zone 'Asia/Manila')::date as day
        from public.accreditation_events e
       where r.renewing and e.accreditation_id = b.id and e.action = 'status'
         and (e.to_status = 'submitted' or (e.from_status = 'expired' and e.to_status = 'under_review'))
    ) s on true
$$;

revoke all on function public._supplier_accreditation_state(text) from public, anon, authenticated;

create or replace function public.accreditation_ipas_badge(p_ipas_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_supplier text;
  v_state jsonb;
  v_id uuid;
begin
  -- Null means no badge: the caller does not read IPAS, or the IPAS has no Odoo supplier.
  if not public.ipas_can_read() then
    return null;
  end if;
  select odoo_copy->'supplier'->>'id' into v_supplier from ipas where id = p_ipas_id;
  if v_supplier is null then
    return null;
  end if;

  v_state := public._supplier_accreditation_state(v_supplier);
  v_id := v_state ->> 'id';
  return (v_state - 'id') || jsonb_build_object(
    'accreditation_id',
      case when v_id is not null and (public.accreditation_can_read() or public.accreditation_approver_reads(v_id)) then v_id end
  );
end;
$$;

revoke all on function public.accreditation_ipas_badge(uuid) from public, anon;
grant execute on function public.accreditation_ipas_badge(uuid) to authenticated, service_role;

-- The same answer for every linked supplier of a Canvass, for who reads IPAS or Accreditation.
create or replace function public.canvass_supplier_accreditation(p_canvass_id uuid)
returns table (supplier_id uuid, accreditation jsonb)
language sql
stable
security definer
set search_path = public
as $$
  -- The caller is checked here: an active employee who may read this Canvass.
  select l.supplier_id, public._supplier_accreditation_state(l.odoo_supplier_id::text) - 'id'
    from public.canvass_supplier_links(p_canvass_id) l
   where l.odoo_supplier_id is not null
     and exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
     and public.canvass_can_read(p_canvass_id)
     and (coalesce(public.ipas_can_read(), false) or coalesce(public.accreditation_can_read(), false))
$$;

revoke all on function public.canvass_supplier_accreditation(uuid) from public, anon;
grant execute on function public.canvass_supplier_accreditation(uuid) to authenticated, service_role;

-- The supplier page (#1996) as it was, now reading the same answer.
create or replace function public.supplier_page_header(p_supplier integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_ipas boolean;
  v_acc boolean;
  v_orders jsonb;
  v_offers jsonb;
  v_problems jsonb;
  v_late integer := 0;
  v_applications jsonb;
  v_accreditation jsonb;
  v_links jsonb := '[]'::jsonb;
  v_name text;
begin
  if v_me is null or p_supplier is null or p_supplier < 1 then
    return null;
  end if;
  v_ipas := coalesce(public.ipas_can_read(), false);
  v_acc := coalesce(public.accreditation_can_read(), false);

  if v_ipas then
    select jsonb_build_object(
             'total', count(*),
             'open', count(*) filter (where not o.done),
             'done', count(*) filter (where o.done),
             'timed', count(o.took_days),
             'avg_took', round(avg(o.took_days)),
             'compared', count(*) filter (where o.took_days is not null and o.promised_days is not null),
             'avg_promised', round(avg(o.promised_days) filter (where o.took_days is not null)),
             'avg_took_compared', round(avg(o.took_days) filter (where o.promised_days is not null))),
           count(*) filter (where o.took_days > o.promised_days)
      into v_orders, v_late
      from public._supplier_orders(p_supplier) o;
  end if;

  select jsonb_build_object('total', count(*), 'won', count(*) filter (where o.won))
    into v_offers
    from public._supplier_offers(p_supplier) o;

  select jsonb_build_object(
           'needs_attention', count(*) filter (where p.kind = 'needs_attention'),
           'short', count(*) filter (where p.kind = 'short'),
           'late', v_late)
    into v_problems
    from public._supplier_slip_problems(p_supplier) p;

  -- Papers follow Accreditation: the list to its readers (or its approver), an expiry date only to
  -- who may open that paper's group.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'status', a.status, 'certificate_number', a.certificate_number,
           'company_name', i.company_name,
           'submitted_on', (a.submitted_at at time zone 'Asia/Manila')::date,
           'approved_on', a.approved_on, 'valid_until', a.valid_until,
           'papers', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'label', p.label, 'required', p.required, 'result', p.result,
                      'on_file', exists (select 1 from public.accreditation_paper_files f
                                          where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null),
                      'expires_on', case when public.accreditation_can_open_group(p.group_no) or public.accreditation_approver_opens(a.id) then
                        (select max(f.expiry_date) from public.accreditation_paper_files f
                          where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null) end
                    ) order by p.group_no, p.sort, p.label), '[]'::jsonb)
               from public.accreditation_papers p where p.accreditation_id = a.id)
         ) order by a.created_at desc), '[]'::jsonb)
    into v_applications
    from public.accreditation_invites i
    join public.accreditations a on a.invite_id = i.id
   where i.odoo_supplier_id = p_supplier and i.cancelled_at is null and a.kind <> 'dealer'
     and (v_acc or public.accreditation_approver_reads(a.id));

  -- The status line, as the IPAS badge words it, for who reads IPAS or Accreditation.
  if v_ipas or v_acc then
    v_accreditation := public._supplier_accreditation_state(p_supplier::text) - 'id';
  end if;

  if public.canvass_can_write() then
    select coalesce(jsonb_agg(jsonb_build_object(
             'typed_name', l.typed_name, 'linked_on', (l.linked_at at time zone 'Asia/Manila')::date, 'linked_by', e.name
           ) order by l.typed_name), '[]'::jsonb)
      into v_links
      from public.supplier_name_links l
      left join public.employees e on e.id = l.linked_by
     where l.odoo_supplier_id = p_supplier;
  end if;

  -- The name, only when the viewer sees something of this supplier. Odoo's own wording first.
  if coalesce((v_orders ->> 'total')::integer, 0) > 0 or (v_offers ->> 'total')::integer > 0
     or v_problems <> '{"needs_attention": 0, "short": 0, "late": 0}'::jsonb
     or jsonb_array_length(v_applications) > 0 or jsonb_array_length(v_links) > 0 then
    v_name := coalesce(
      (select nullif(btrim(i.odoo_copy #>> '{supplier,name}'), '') from public.ipas i
        where i.odoo_copy #>> '{supplier,id}' = p_supplier::text order by i.odoo_fetched_at desc limit 1),
      (select s.supplier_name from public.request_canvass_suppliers s
        where s.odoo_supplier_id = p_supplier order by s.created_at desc limit 1),
      (select l.odoo_supplier_name from public.supplier_name_links l
        where l.odoo_supplier_id = p_supplier order by l.linked_at desc limit 1),
      (select i.company_name from public.accreditation_invites i
        where i.odoo_supplier_id = p_supplier order by i.created_at desc limit 1));
  end if;

  return jsonb_build_object(
    'name', v_name,
    'can_link', public.canvass_can_write(),
    'orders', v_orders,
    'offers', v_offers,
    'problems', v_problems,
    'accreditation', v_accreditation,
    'applications', v_applications,
    'linked_names', v_links
  );
end
$$;

revoke all on function public.supplier_page_header(integer) from public, anon;
grant execute on function public.supplier_page_header(integer) to authenticated, service_role;
