-- #1644 (spec #1641, ADR 0059): Filing waits until no ask is open. A filed IPAS is frozen, so an open ask could
-- never be paid on it. _ipas_sign_core refuses the Filing Approved sign-off while any ask on the IPAS is open,
-- naming each one; ipas_open_asks gives the same phrases to the filing question and Your move, so the screen and
-- the database say the same thing. Reopening a filed IPAS is not touched. Body of _ipas_sign_core otherwise as
-- in 20270102114000.

-- The open asks, one phrase each ("Freight of USD 500.00"). Empty when none is open. Security invoker: it is
-- only called from inside _ipas_sign_core and ipas_open_asks, which already run as the owner, and nobody else
-- may call it.
create or replace function public._ipas_open_asks_list(p_ipas_id uuid)
returns text[]
language sql
stable
set search_path = public
as $$
  select coalesce(array_agg(
           coalesce(nullif(m ->> 'kind', ''),
                    case m ->> 'purpose' when 'full_payment' then 'Full payment' when 'charge' then 'Charge' else m ->> 'purpose_label' end)
             || ' of ' || btrim((m ->> 'currency') || ' ' || trim(to_char((m ->> 'amount')::numeric, 'FM999G999G999G990.00')))
           order by a.asked_at, a.id), '{}'::text[])
    from public.ipas_payment_asks a
   cross join lateral public._ipas_ask_meta(a) as m
   where a.ipas_id = p_ipas_id and a.closed_at is null;
$$;
revoke all on function public._ipas_open_asks_list(uuid) from public, anon, authenticated;

-- The filing question's list: the open asks as phrases. Empty when none is open.
create or replace function public.ipas_open_asks(p_ipas_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'ipas_open_asks: not signed in' using errcode = '42501';
  end if;
  if not public.ipas_can_read() then
    raise exception 'ipas_open_asks: you may not read IPAS' using errcode = '42501';
  end if;
  return public._ipas_open_asks_list(p_ipas_id);
end;
$$;

comment on function public.ipas_open_asks(uuid) is
  '#1644: the asks still open on an IPAS, as phrases; what ipas_sign refuses Approve and file on.';

revoke all on function public.ipas_open_asks(uuid) from public, anon;
grant execute on function public.ipas_open_asks(uuid) to authenticated;

create or replace function public._ipas_sign_core(p_actor uuid, p_ipas_id uuid, p_section integer, p_role text, p_decline_signature boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := p_actor;
  v_ipas public.ipas;
  v_prepared public.ipas_signoffs;
  v_row public.ipas_signoffs;
  v_list_key text;
  v_signature text;
  v_notify uuid[] := '{}';
  v_stage text;
  v_filed boolean := false;
  v_waiting text;
  v_open_asks text[];
begin
  if v_actor is null then
    raise exception 'ipas_sign: not signed in' using errcode = '42501';
  end if;
  if p_section is null or p_role is null or not public._ipas_signoff_pair_ok(p_section, p_role) then
    raise exception 'ipas_sign: section % has no % sign-off', coalesce(public._ipas_section_no(p_section)::text, 'null'), coalesce(p_role, 'null')
      using errcode = '22023';
  end if;

  v_ipas := public._ipas_lock_open('ipas_sign', p_ipas_id);
  v_list_key := public._ipas_signoff_list_key(p_section, p_role);

  if p_role = 'prepared' then
    if not public.has_purchasing_access() then
      raise exception 'ipas_sign: only Purchasing prepares a section' using errcode = '42501';
    end if;
  elsif not public._ipas_on_list(v_list_key, v_actor) then
    -- Every other sign-off belongs to its list, and a Super Admin is no
    -- exception: they sign when they are on it.
    raise exception 'ipas_sign: you are not on the list that may give this sign-off' using errcode = '42501';
  end if;

  -- Section 3 (stored 6) is the Landed Cost check: Purchasing submits it once the
  -- Computation status is LC Odoo Done, and not before.
  if p_section = 6 and p_role = 'prepared'
     and v_ipas.computation_status is distinct from 'lc_odoo_done' then
    raise exception 'ipas_sign: section % can be submitted once the Computation status is LC Odoo Done', public._ipas_section_no(6)
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.ipas_signoffs s
     where s.ipas_id = v_ipas.id and s.section = p_section and s.role = p_role and s.cleared_at is null
  ) then
    raise exception 'ipas_sign: section % is already % on %', public._ipas_section_no(p_section), p_role, v_ipas.number using errcode = '22023';
  end if;

  if p_role = 'approved' and p_section in (1, 3, 6) then
    select * into v_prepared
      from public.ipas_signoffs s
     where s.ipas_id = v_ipas.id and s.section = p_section and s.role = 'prepared' and s.cleared_at is null;
    if v_prepared.id is null then
      raise exception 'ipas_sign: section % hasn''t been prepared yet', public._ipas_section_no(p_section) using errcode = '22023';
    end if;
    if v_prepared.signed_by = v_actor then
      raise exception 'ipas_sign: you prepared section %, so someone else approves it', public._ipas_section_no(p_section) using errcode = '42501';
    end if;
  end if;

  if p_section = 7 then
    -- Section 7 (Filing, screen section 4) opens once sections 1, 2 and 3 are
    -- approved (stored 1, 3 and 6). Checked at every step: an approval undone by an
    -- Odoo change closes it again. The gate runs for every section 7 role, so
    -- Approved waits for section 3 too, and so does a Noted or Checked not yet given
    -- (#590); the ones already given stay.
    if not public._ipas_filing_open(v_ipas.id) then
      raise exception 'ipas_sign: section % opens once sections %, %, % and Logistics are signed', public._ipas_section_no(7), public._ipas_section_no(1), public._ipas_section_no(3), public._ipas_section_no(6) using errcode = '22023';
    end if;

    -- Received first; Noted and Checked after it, in any order.
    if p_role in ('noted', 'checked') and not exists (
      select 1 from public.ipas_signoffs s
       where s.ipas_id = v_ipas.id and s.section = 7 and s.role = 'received' and s.cleared_at is null
    ) then
      raise exception 'ipas_sign: Received comes first; % can only be given after it', initcap(p_role) using errcode = '22023';
    end if;

    if p_role = 'approved' then
      if (
        select count(*) from public.ipas_signoffs s
         where s.ipas_id = v_ipas.id and s.section = 7 and s.role in ('received', 'noted', 'checked') and s.cleared_at is null
      ) < 3 then
        raise exception 'ipas_sign: Approved needs Received, Noted and Checked first' using errcode = '22023';
      end if;
      -- #921: whoever gave the Check cannot also file. One person on both lists
      -- could otherwise check and file the same IPAS alone.
      if exists (
        select 1 from public.ipas_signoffs s
         where s.ipas_id = v_ipas.id and s.section = 7 and s.role in ('received', 'noted', 'checked')
           and s.cleared_at is null and s.signed_by = v_actor
      ) then
        raise exception 'ipas_sign: you checked %, so someone else on the Filing approvers list files it', v_ipas.number
          using errcode = '42501';
      end if;
      -- #1124: Filing freezes Landed Cost as final, so no foreign payment may still be waiting for its pesos.
      v_waiting := public._ipas_payments_missing_pesos(v_ipas.id);
      if v_waiting is not null then
        raise exception 'ipas_sign: Filing waits for the pesos of %: %', v_ipas.number, v_waiting
          using errcode = '22023';
      end if;
      -- #1644 (ADR 0059): a filed IPAS is frozen, so an ask still open could never be paid on it.
      v_open_asks := public._ipas_open_asks_list(v_ipas.id);
      if cardinality(v_open_asks) > 0 then
        raise exception 'ipas_sign: Filing waits for the open asks of %: %', v_ipas.number, array_to_string(v_open_asks, '; ')
          using errcode = '22023';
      end if;
      if v_ipas.computation_status not in ('lc_odoo_done', 'checked') then
        raise exception 'ipas_sign: % can''t be filed until LC Odoo Done: Landed Cost is still a Draft, and Filing freezes it as final', v_ipas.number
          using errcode = '22023';
      end if;
    end if;
  end if;

  if p_decline_signature then
    v_signature := null;
  else
    select e.signature_path into v_signature from public.employees e where e.id = v_actor;
  end if;

  insert into public.ipas_signoffs (ipas_id, section, role, signed_by, signature_declined, signature_version)
  values (v_ipas.id, p_section, p_role, v_actor, coalesce(p_decline_signature, false), v_signature)
  returning * into v_row;

  perform public._ipas_write_event(v_ipas.id, v_actor, 'signed', jsonb_build_object(
    'section', p_section,
    'role', p_role,
    'signoff_id', v_row.id,
    'signature_declined', v_row.signature_declined
  ));

  if p_section = 7 and p_role = 'approved' then
    -- The one point that locks the IPAS. The freeze lets this update through:
    -- the row is still open until it is made.
    update public.ipas
       set state = 'filed', filed_at = now()
     where id = v_ipas.id
    returning * into v_ipas;
    v_filed := true;
    v_stage := 'filed';

    perform public._ipas_write_event(v_ipas.id, v_actor, 'filed', jsonb_build_object(
      'computation_status', v_ipas.computation_status,
      'signoff_id', v_row.id
    ));
  elsif p_role = 'prepared' then
    -- Prepared is ready for approval: tell that section's approval list (never
    -- the person who just prepared it).
    v_stage := 'section_prepared';
    v_notify := public._ipas_list_members(array[public._ipas_signoff_list_key(p_section, 'approved')], v_actor);
  elsif p_section in (1, 3, 6, 8) then
    -- This section is approved. When it was the last of sections 1, 2 and 3 and
    -- section 7 hasn't started, section 7 is ready for Received (#590).
    if public._ipas_filing_open(v_ipas.id)
       and not exists (
         select 1 from public.ipas_signoffs s
          where s.ipas_id = v_ipas.id and s.section = 7 and s.cleared_at is null
       ) then
      v_stage := 'received_ready';
      v_notify := public._ipas_list_members(array['s7_received'], v_actor);
    end if;
  elsif p_role = 'received' then
    v_stage := 'noted_checked_ready';
    v_notify := public._ipas_list_members(array['s7_noted', 's7_checked'], v_actor);
  elsif p_role in ('noted', 'checked') then
    -- Noted and Checked both given: Approved is ready.
    if exists (
      select 1 from public.ipas_signoffs s
       where s.ipas_id = v_ipas.id and s.section = 7
         and s.role = case p_role when 'noted' then 'checked' else 'noted' end
         and s.cleared_at is null
    ) then
      v_stage := 'approve_ready';
      v_notify := public._ipas_list_members(array['s7_approved'], v_actor);
    end if;
  end if;

  return jsonb_build_object(
    'signoff', to_jsonb(v_row),
    'ipas', to_jsonb(v_ipas),
    'section', p_section,
    'role', p_role,
    'stage', v_stage,
    'filed', v_filed,
    'notify_ids', to_jsonb(v_notify)
  );
end;
$$;
revoke all on function public._ipas_sign_core(uuid, uuid, integer, text, boolean) from public, anon, authenticated;
