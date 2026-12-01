-- A Project IPAS no longer needs an SOR. The SOR is optional on a Project; any other
-- Purpose still can't name one. Drops the "needs at least one SOR" check from the
-- trigger, the raise helper and the Purpose change.

-- ipas_enforce_sor_rule (latest: 20261023210000_refusal_codes.sql)
create or replace function public.ipas_enforce_sor_rule()
returns trigger
language plpgsql
as $$
declare
  v_ids uuid[];
  v_id uuid;
  v_purpose text;
  v_number text;
  v_count integer;
begin
  if tg_table_name = 'ipas' then
    v_ids := array[new.id];
  elsif tg_op = 'DELETE' then
    v_ids := array[old.ipas_id];
  elsif tg_op = 'UPDATE' and new.ipas_id is distinct from old.ipas_id then
    v_ids := array[new.ipas_id, old.ipas_id];
  else
    v_ids := array[new.ipas_id];
  end if;

  foreach v_id in array v_ids loop
    select i.purpose, i.number into v_purpose, v_number from public.ipas i where i.id = v_id;
    -- The IPAS itself is gone (a cascade): nothing left to hold to the rule.
    if v_purpose is null then
      continue;
    end if;
    select count(*) into v_count from public.ipas_sors s where s.ipas_id = v_id;
    if v_purpose <> 'project' and v_count > 0 then
      raise exception '% is not a Project IPAS and can''t name an SOR', v_number using errcode = '22023';
    end if;
  end loop;
  return null;
end;
$$;

-- _ipas_clean_sor_ids (latest: 20261023210000_refusal_codes.sql)
create or replace function public._ipas_clean_sor_ids(p_fn text, p_purpose text, p_sor_ids uuid[])
returns uuid[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_found integer;
begin
  if p_sor_ids is not null and array_position(p_sor_ids, null) is not null then
    raise exception '%: an SOR id is missing', p_fn using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct s), '{}'::uuid[]) into v_ids from unnest(coalesce(p_sor_ids, '{}'::uuid[])) s;

  if p_purpose <> 'project' and cardinality(v_ids) > 0 then
    raise exception '%: an Inventory, Supplies or Events IPAS can''t name an SOR; put the note in Remarks', p_fn
      using errcode = '22023';
  end if;

  if cardinality(v_ids) > 0 then
    select count(*) into v_found
      from public.sales_opportunities o
     where o.id = any (v_ids) and not coalesce(o.is_deleted, false);
    if v_found <> cardinality(v_ids) then
      raise exception '%: one of those SORs no longer exists', p_fn using errcode = '22023';
    end if;
  end if;
  return v_ids;
end;
$$;

-- ipas_set_purpose_and_sors (latest: 20261023210000_refusal_codes.sql)
create or replace function public.ipas_set_purpose_and_sors(
  p_ipas_id uuid,
  p_purpose text,
  p_sor_ids uuid[]
) returns public.ipas
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.ipas;
  v_before uuid[];
  v_after uuid[];
  v_from text;
begin
  if v_actor is null then
    raise exception 'ipas_set_purpose_and_sors: not signed in' using errcode = '42501';
  end if;
  if not public.has_purchasing_access() then
    raise exception 'ipas_set_purpose_and_sors: only Purchasing changes an IPAS' using errcode = '42501';
  end if;
  if p_purpose is null or p_purpose not in ('project', 'inventory', 'supplies', 'events') then
    raise exception 'ipas_set_purpose_and_sors: % isn''t a Purpose', coalesce(p_purpose, 'null') using errcode = '22023';
  end if;

  select * into v_row from public.ipas where id = p_ipas_id for update;
  if v_row.id is null then
    raise exception 'ipas_set_purpose_and_sors: IPAS % not found', p_ipas_id using errcode = '22023';
  end if;
  if v_row.state = 'filed' then
    raise exception 'ipas_set_purpose_and_sors: % is filed; a Super Admin reopens it first', v_row.number
      using errcode = '22023';
  end if;
  if v_row.state = 'cancelled' then
    raise exception 'ipas_set_purpose_and_sors: % is cancelled', v_row.number using errcode = '22023';
  end if;

  select coalesce(array_agg(s.opportunity_id order by s.opportunity_id), '{}'::uuid[]) into v_before
    from public.ipas_sors s where s.ipas_id = v_row.id;

  -- #551: the SOR list is fixed when the IPAS is raised. A list may be sent (older
  -- callers do) only if it is the list already there; null means "leave it".
  if p_sor_ids is not null then
    if array_position(p_sor_ids, null) is not null then
      raise exception 'ipas_set_purpose_and_sors: an SOR id is missing' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x order by x), '{}'::uuid[]) into v_after from unnest(p_sor_ids) x;
    if v_after is distinct from v_before then
      raise exception 'ipas_set_purpose_and_sors: the SORs of % can''t be changed after it is raised; cancel it and raise a new one', v_row.number
        using errcode = '22023';
    end if;
  end if;

  -- The Purpose still has to fit the SORs it already has.
  if p_purpose <> 'project' and cardinality(v_before) > 0 then
    raise exception 'ipas_set_purpose_and_sors: % names SORs, so it can only be a Project; the SORs can''t be changed after it is raised', v_row.number
      using errcode = '22023';
  end if;

  if v_row.purpose = p_purpose then
    return v_row;
  end if;

  v_from := v_row.purpose;
  update public.ipas set purpose = p_purpose where id = v_row.id returning * into v_row;

  perform public._ipas_write_event(v_row.id, v_actor, 'purpose_sors_changed', jsonb_build_object(
    'purpose_from', v_from,
    'purpose_to', v_row.purpose,
    'sor_ids_from', to_jsonb(v_before),
    'sor_ids_to', to_jsonb(v_before)
  ));

  return v_row;
end;
$$;

comment on function public.ipas_set_purpose_and_sors(uuid, text, uuid[]) is
  '#242/#551: Purchasing changes an open IPAS''s Purpose. The SOR list is fixed when the IPAS is raised: a different list is refused (22023), null leaves it, and the new Purpose must fit the SORs it already has (only a Project may have SORs; a Project may also have none). Refuses a filed or cancelled IPAS. Writes a "purpose_sors_changed" event when the Purpose changed.';
