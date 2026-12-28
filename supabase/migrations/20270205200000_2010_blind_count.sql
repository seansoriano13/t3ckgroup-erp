-- #2010 Blind count: the person checking a Transmittal types their count before the expected number is shown.
--
-- "Blind": the setting is on, the slip is in its checking stage (Warehouse checking, or Technical inspection
-- on a slip with no Warehouse checking), the caller is on that stage's list, did not prepare the slip, and the
-- line has no final count. Such a line's row is not returned by transmittal_lines; transmittal_blind_view
-- returns it without its quantity.

-- ---------------------------------------------------------------------------
-- The switch
-- ---------------------------------------------------------------------------
create table if not exists public.transmittal_settings (
  id boolean primary key default true,
  blind_count boolean not null default true,
  updated_by uuid references public.employees(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint transmittal_settings_one_row_chk check (id = true)
);
insert into public.transmittal_settings (id) values (true) on conflict (id) do nothing;

alter table public.transmittal_settings enable row level security;
revoke all on public.transmittal_settings from public, anon, authenticated;
grant select on public.transmittal_settings to authenticated;
grant all on public.transmittal_settings to service_role;
drop policy if exists transmittal_settings_read on public.transmittal_settings;
create policy transmittal_settings_read on public.transmittal_settings
  for select to authenticated using (public.get_employee_id() is not null);

create or replace function public.transmittal_set_blind_count(p_on boolean)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_was boolean;
begin
  if v_actor is null or not coalesce(public.is_super_admin(), false) then
    raise exception 'transmittal_set_blind_count: only a Super Admin turns blind count on or off' using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'transmittal_set_blind_count: say on or off' using errcode = '22023';
  end if;
  select blind_count into v_was from public.transmittal_settings where id for update;
  if v_was is distinct from p_on then
    update public.transmittal_settings set blind_count = p_on, updated_by = v_actor, updated_at = now() where id;
    insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
    values (v_actor, 'TRANSMITTAL_SETTINGS', 'blind_count',
            'Blind count turned ' || case when p_on then 'on' else 'off' end
              || ' (was ' || case when v_was then 'on' else 'off' end || ')',
            'SYSTEM', jsonb_build_object('from', v_was, 'to', p_on));
  end if;
  return jsonb_build_object('blind_count', p_on);
end;
$function$;
revoke all on function public.transmittal_set_blind_count(boolean) from public, anon;
grant execute on function public.transmittal_set_blind_count(boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The counts
-- ---------------------------------------------------------------------------
-- No foreign key to the line: an edit of the slip deletes and rewrites its lines under the same ids.
create table if not exists public.transmittal_line_counts (
  id uuid primary key default gen_random_uuid(),
  transmittal_id uuid not null references public.transmittals(id) on delete cascade,
  line_id uuid not null,
  attempt smallint not null check (attempt in (1, 2)),
  counted numeric not null check (counted >= 0),
  is_final boolean not null,
  counted_by uuid not null references public.employees(id),
  counted_at timestamptz not null default now(),
  constraint transmittal_line_counts_line_attempt_key unique (line_id, attempt)
);
create index if not exists transmittal_line_counts_transmittal_id_idx on public.transmittal_line_counts (transmittal_id);
create index if not exists transmittal_line_counts_counted_by_idx on public.transmittal_line_counts (counted_by);

alter table public.transmittal_line_counts enable row level security;
revoke all on public.transmittal_line_counts from public, anon, authenticated;
grant select on public.transmittal_line_counts to authenticated;
grant all on public.transmittal_line_counts to service_role;
drop policy if exists transmittal_line_counts_read on public.transmittal_line_counts;
create policy transmittal_line_counts_read on public.transmittal_line_counts
  for select to authenticated using (public.transmittal_can_read(transmittal_id));

-- ---------------------------------------------------------------------------
-- Who is blind to what
-- ---------------------------------------------------------------------------
create or replace function public._transmittal_blind_line_ids(p_employee uuid)
 returns setof uuid language sql stable security definer set search_path to 'public'
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (callers = definers below).
  select l.id
    from public.transmittals t
    join public.transmittal_lines l on l.transmittal_id = t.id
   where t.state in ('warehouse_checking', 'technical_inspection')
     and (select coalesce((select s.blind_count from public.transmittal_settings s where s.id), true))
     and t.prepared_by is distinct from p_employee
     and ((t.state = 'warehouse_checking' and t.check_warehouse
             and (select public._transmittal_actor_on_list(p_employee, 'transmittal_warehouse')))
       or (t.state = 'technical_inspection' and not t.check_warehouse
             and (select public._transmittal_actor_on_list(p_employee, 'transmittal_technical'))))
     and not exists (select 1 from public.transmittal_line_counts c where c.line_id = l.id and c.is_final);
$function$;
revoke all on function public._transmittal_blind_line_ids(uuid) from public, anon, authenticated;
grant execute on function public._transmittal_blind_line_ids(uuid) to service_role;

-- The caller's own, for the read policies (evaluated once per statement).
create or replace function public.transmittal_blind_line_ids()
 returns setof uuid language sql stable security definer set search_path to 'public'
as $function$
  select public._transmittal_blind_line_ids(public.get_employee_id());
$function$;
create or replace function public.transmittal_blind_slip_ids()
 returns setof uuid language sql stable security definer set search_path to 'public'
as $function$
  select distinct l.transmittal_id from public.transmittal_lines l
   where l.id in (select public._transmittal_blind_line_ids(public.get_employee_id()));
$function$;
revoke all on function public.transmittal_blind_line_ids() from public, anon;
revoke all on function public.transmittal_blind_slip_ids() from public, anon;
grant execute on function public.transmittal_blind_line_ids() to authenticated, service_role;
grant execute on function public.transmittal_blind_slip_ids() to authenticated, service_role;

drop policy if exists transmittal_lines_read on public.transmittal_lines;
create policy transmittal_lines_read on public.transmittal_lines
  for select to authenticated
  using (public.transmittal_can_read(transmittal_id) and id not in (select public.transmittal_blind_line_ids()));

-- The note of an edit spells out old and new quantities.
drop policy if exists transmittal_messages_read on public.transmittal_messages;
create policy transmittal_messages_read on public.transmittal_messages
  for select to authenticated
  using (public.transmittal_can_read(transmittal_id)
         and (coalesce(metadata->>'event', '') <> 'edited'
              or transmittal_id not in (select public.transmittal_blind_slip_ids())));

drop policy if exists pms_handoff_events_read on public.pms_handoff_events;
create policy pms_handoff_events_read on public.pms_handoff_events
  for select to authenticated
  using (record_type = 'transmittal' and public.transmittal_can_read(record_id)
         and (kind <> 'edited' or record_id not in (select public.transmittal_blind_slip_ids())));

-- It reads lines as the person writing the IPAS, who may be blind to them.
alter function public.ipas_actual_checking_hand_guard() security definer;

-- The blind lines without their quantity (nor the boxes and the over-quantity remark, which give it away), and the counts saved on the named slips.
-- With no ids: every line the caller is blind to, and no counts.
create or replace function public.transmittal_blind_view(p_transmittal_ids uuid[] default null)
 returns jsonb language plpgsql stable security definer set search_path to 'public'
as $function$
begin
  if public.get_employee_id() is null then
    raise exception 'transmittal_blind_view: not signed in' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'lines', coalesce((
      select jsonb_agg(
               (to_jsonb(l) - 'quantity' - 'quantity_received' - 'over_claim_remark' - 'box_quantity')
               || jsonb_build_object(
                    'quantity_hidden', true,
                    'wh_in_charge', (select jsonb_build_object('id', e.id, 'name', e.name) from public.employees e where e.id = l.wh_in_charge_id),
                    'tech_in_charge', (select jsonb_build_object('id', e.id, 'name', e.name) from public.employees e where e.id = l.tech_in_charge_id))
               order by l.transmittal_id, l.position)
        from public.transmittal_lines l
       where l.id in (select public.transmittal_blind_line_ids())
         and (p_transmittal_ids is null or l.transmittal_id = any(p_transmittal_ids))), '[]'::jsonb),
    'counts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'line_id', c.line_id, 'attempt', c.attempt, 'counted', c.counted, 'is_final', c.is_final,
               'counted_by', e.name, 'counted_at', c.counted_at) order by c.line_id, c.attempt)
        from public.transmittal_line_counts c
        join public.employees e on e.id = c.counted_by
       where c.transmittal_id = any(p_transmittal_ids)
         and public.transmittal_can_read(c.transmittal_id)), '[]'::jsonb));
end;
$function$;
revoke all on function public.transmittal_blind_view(uuid[]) from public, anon;
grant execute on function public.transmittal_blind_view(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Saving counts
-- ---------------------------------------------------------------------------
create or replace function public.transmittal_save_counts(p_transmittal_id uuid, p_counts jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_blind uuid[];
  v_seen uuid[] := '{}';
  v_item jsonb;
  v_line public.transmittal_lines;
  v_counted numeric;
  v_attempt int;
  v_final boolean;
  v_results jsonb := '[]'::jsonb;
  v_history text[] := '{}';
  v_diffs text[] := '{}';
  v_diff_ipas uuid[] := '{}';
  v_name text;
  v_unit text;
  v_gap text;
begin
  if v_actor is null then
    raise exception 'transmittal_save_counts: not signed in' using errcode = '42501';
  end if;
  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_save_counts: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not ((v_row.state = 'warehouse_checking' and public.transmittal_on_list('transmittal_warehouse'))
       or (v_row.state = 'technical_inspection' and not v_row.check_warehouse
             and public.transmittal_on_list('transmittal_technical'))) then
    raise exception 'transmittal_save_counts: only the list checking % counts its lines, while it is being checked', v_row.number
      using errcode = '42501';
  end if;
  if jsonb_typeof(p_counts) is distinct from 'array' or jsonb_array_length(p_counts) = 0 then
    raise exception 'transmittal_save_counts: the counts are a list' using errcode = '22023';
  end if;

  v_blind := array(select public._transmittal_blind_line_ids(v_actor));

  for v_item in select value from jsonb_array_elements(p_counts) loop
    select * into v_line from public.transmittal_lines l
     where l.id = nullif(v_item->>'line_id', '')::uuid and l.transmittal_id = p_transmittal_id;
    if not found then
      raise exception 'transmittal_save_counts: that line isn''t on %', v_row.number using errcode = '22023';
    end if;
    if v_line.id = any(v_seen) or not (v_line.id = any(v_blind)) then
      raise exception 'transmittal_save_counts: line % isn''t waiting for your count', v_line.position using errcode = '42501';
    end if;
    v_seen := v_seen || v_line.id;

    v_counted := nullif(v_item->>'count', '')::numeric;
    -- NaN sorts above Infinity, so this refuses both.
    if v_counted is null or v_counted < 0 or v_counted >= 'Infinity'::numeric then
      raise exception 'transmittal_save_counts: a count is zero or more' using errcode = '22023';
    end if;

    select count(*) + 1 into v_attempt from public.transmittal_line_counts c where c.line_id = v_line.id;
    v_final := v_attempt >= 2 or v_counted = v_line.quantity;

    insert into public.transmittal_line_counts (transmittal_id, line_id, attempt, counted, is_final, counted_by)
    values (p_transmittal_id, v_line.id, v_attempt, v_counted, v_final, v_actor);

    v_name := format('Line %s (%s)', v_line.position, v_line.description);
    v_unit := case when v_line.unit is null then '' else ' ' || v_line.unit end;

    if not v_final then
      -- Says nothing of the expected number, not even which way it differs.
      v_history := v_history || format('%s: counted %s%s. Count again.', v_name, trim_scale(v_counted), v_unit);
      v_results := v_results || jsonb_build_object('line_id', v_line.id, 'result', 'again');
    else
      update public.transmittal_lines
         set quantity_received = nullif(v_counted, v_line.quantity)
       where id = v_line.id;
      if v_counted = v_line.quantity then
        v_history := v_history || format('%s: counted %s%s, which matches.', v_name, trim_scale(v_counted), v_unit);
        v_results := v_results || jsonb_build_object('line_id', v_line.id, 'result', 'matched');
      else
        v_gap := trim_scale(abs(v_counted - v_line.quantity)) || case when v_counted < v_line.quantity then ' short' else ' over' end;
        v_history := v_history || format('%s: counted %s%s, expected %s, %s.',
          v_name, trim_scale(v_counted), v_unit, trim_scale(v_line.quantity), v_gap);
        v_diffs := v_diffs || format('%s: %s (counted %s, expected %s)',
          v_line.description, v_gap, trim_scale(v_counted), trim_scale(v_line.quantity));
        if v_line.ipas_id is not null then
          v_diff_ipas := v_diff_ipas || v_line.ipas_id;
        end if;
        v_results := v_results || jsonb_build_object('line_id', v_line.id,
          'result', case when v_counted < v_line.quantity then 'short' else 'over' end);
      end if;
    end if;
  end loop;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'counted',
    jsonb_build_object('number', v_row.number, 'changes', array_to_string(v_history, E'\n')));
  insert into public.transmittal_messages (transmittal_id, author_id, content, metadata)
  values (p_transmittal_id, v_actor, E'Counted:\n' || array_to_string(v_history, E'\n'), jsonb_build_object('event', 'counted'));

  if cardinality(v_diffs) > 0 then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_actor, 'TRANSMITTAL_COUNT_DIFFERENCE',
           v_row.number || ': the count is different',
           left(array_to_string(v_diffs, '; '), 500),
           p_transmittal_id::text
      from public.employees e
     where e.id is distinct from v_actor
       and not coalesce(e.is_deleted, false)
       and (e.id = v_row.prepared_by
            or (e.id in (select i.created_by from public.ipas i where i.id = any(v_diff_ipas))
                and exists (select 1 from public._access_held h
                             where h.employee_id = e.id and h.level = 'full' and h.right_key = 'purchasing')));
  end if;

  return jsonb_build_object('id', p_transmittal_id, 'number', v_row.number, 'results', v_results);
end;
$function$;
revoke all on function public.transmittal_save_counts(uuid, jsonb) from public, anon;
grant execute on function public.transmittal_save_counts(uuid, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The existing paths
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transmittal_rate(p_transmittal_id uuid, p_line_ratings jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_stage public.transmittal_stages;
  v_item jsonb;
  v_line public.transmittal_lines;
  v_rating text;
  v_remark text;
  v_in_charge uuid;
  v_received numeric;
  v_count int := 0;
  v_tech boolean;
  v_blind uuid[];
  v_keep boolean;
begin
  if v_actor is null then
    raise exception 'transmittal_rate: not signed in' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_rate: that Transmittal doesn''t exist' using errcode = '22023';
  end if;

  -- Technical inspection is rated by the Technical list; Warehouse checking by the Warehouse list.
  v_tech := v_row.state = 'technical_inspection';
  if v_tech then
    if not public.transmittal_on_list('transmittal_technical') then
      raise exception 'transmittal_rate: only the Technical list rates the lines' using errcode = '42501';
    end if;
  elsif not public.transmittal_on_list('transmittal_warehouse') then
    raise exception 'transmittal_rate: only the Warehouse list rates the lines' using errcode = '42501';
  end if;
  if jsonb_typeof(p_line_ratings) is distinct from 'array' then
    raise exception 'transmittal_rate: the ratings are a list' using errcode = '22023';
  end if;

  select * into v_stage from public.transmittal_stages s
   where s.transmittal_id = p_transmittal_id
     and s.stage = case when v_tech then 'technical_inspection' else 'warehouse_checking' end;
  if not found or v_stage.completed_at is not null
     or v_row.state not in ('warehouse_checking', 'technical_inspection') then
    raise exception 'transmittal_rate: % is not open on %', case when v_tech then 'Technical inspection' else 'Warehouse checking' end,
      v_row.number using errcode = '42501';
  end if;
  if not v_tech and v_row.state <> 'warehouse_checking' then
    raise exception 'transmittal_rate: Warehouse checking is not open on %', v_row.number using errcode = '42501';
  end if;

  v_blind := array(select public._transmittal_blind_line_ids(v_actor));

  for v_item in select value from jsonb_array_elements(p_line_ratings) loop
    select * into v_line from public.transmittal_lines l
     where l.id = nullif(v_item->>'line_id', '')::uuid and l.transmittal_id = p_transmittal_id;
    if not found then
      raise exception 'transmittal_rate: that line isn''t on %', v_row.number using errcode = '22023';
    end if;

    v_rating := lower(coalesce(v_item->>'rating', ''));
    if v_rating not in ('gc', 'na') then
      raise exception 'transmittal_rate: each line is GC or NA' using errcode = '22023';
    end if;

    v_remark := nullif(btrim(coalesce(v_item->>'remark', '')), '');
    if v_rating = 'na' and v_remark is null then
      raise exception 'transmittal_rate: an NA needs a remark' using errcode = '22023';
    end if;

    v_in_charge := coalesce(nullif(v_item->>'in_charge_id', '')::uuid, v_actor);
    if not exists (
      select 1 from public.ipas_signer_lists l
       where l.list_key = case when v_tech then 'transmittal_technical' else 'transmittal_warehouse' end
         and l.employee_id = v_in_charge
    ) then
      raise exception 'transmittal_rate: the in-charge is on the % list',
        case when v_tech then 'Technical' else 'Warehouse' end using errcode = '22023';
    end if;

    -- One quantity received per line: the Warehouse's, or Technical's on a
    -- slip with no Warehouse checking.
    v_received := nullif(v_item->>'quantity_received', '')::numeric;
    if v_received is not null and v_received < 0 then
      raise exception 'transmittal_rate: a quantity received is zero or more' using errcode = '22023';
    end if;
    -- Blind count (#2010): no quantity received until the line is counted. Refused whatever the number is.
    if v_received is not null and v_line.id = any(v_blind) then
      raise exception 'transmittal_rate: count line % first', v_line.position using errcode = '42501';
    end if;
    -- A rating on its own leaves a counted result alone.
    v_keep := v_received is null and (v_line.id = any(v_blind)
      or exists (select 1 from public.transmittal_line_counts c where c.line_id = v_line.id and c.is_final));
    if v_received = v_line.quantity then
      v_received := null;
    end if;
    if v_keep then
      v_received := v_line.quantity_received;
    end if;

    if v_tech then
      update public.transmittal_lines
         set tech_in_charge_id = v_in_charge,
             tech_rating = v_rating,
             tech_remark = v_remark,
             quantity_received = case when v_row.check_warehouse then quantity_received else v_received end
       where id = v_line.id;
    else
      update public.transmittal_lines
         set wh_in_charge_id = v_in_charge,
             wh_rating = v_rating,
             wh_remark = v_remark,
             quantity_received = v_received
       where id = v_line.id;
    end if;
    v_count := v_count + 1;
  end loop;

  perform public._transmittal_event(p_transmittal_id, v_actor, 'rated', jsonb_build_object(
    'number', v_row.number,
    'lines', v_count,
    'stage', case when v_tech then 'technical_inspection' else 'warehouse_checking' end
  ));

  return jsonb_build_object('id', p_transmittal_id, 'number', v_row.number, 'rated', v_count);
end;
$function$;

CREATE OR REPLACE FUNCTION public.transmittal_update_draft(p_transmittal_id uuid, p_fields jsonb, p_product_ids uuid[], p_reference_ids uuid[], p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.transmittals;
  v_header jsonb;
  v_warnings jsonb;
  v_before jsonb;
  v_old_lines jsonb;
  v_changes text;
begin
  if v_actor is null then
    raise exception 'transmittal_update_draft: not signed in' using errcode = '42501';
  end if;
  if not public.transmittal_can_prepare() then
    raise exception 'transmittal_update_draft: only a Transmittal preparer changes a slip' using errcode = '42501';
  end if;

  select * into v_row from public.transmittals t where t.id = p_transmittal_id for update;
  if not found then
    raise exception 'transmittal_update_draft: that Transmittal doesn''t exist' using errcode = '22023';
  end if;
  if not (v_row.prepared_by = v_actor or coalesce(public.has_purchasing_access(), false)) then
    raise exception 'transmittal_update_draft: only the preparer or Purchasing changes a slip' using errcode = '42501';
  end if;
  if v_row.state = 'cancelled' then
    raise exception 'transmittal_update_draft: % is cancelled and can''t change', v_row.number
      using errcode = '42501';
  end if;
  if v_row.state <> 'draft' and jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'transmittal_update_draft: % needs at least one line', v_row.number using errcode = '22023';
  end if;

  -- An edit shows and sets every quantity, so someone still counting the slip can't make one (#2010).
  if exists (select 1 from public.transmittal_lines l
              where l.transmittal_id = p_transmittal_id
                and l.id in (select public._transmittal_blind_line_ids(v_actor))) then
    raise exception 'transmittal_update_draft: count the lines of % before you edit it', v_row.number using errcode = '42501';
  end if;

  v_header := public._transmittal_clean_header(coalesce(p_fields, '{}'::jsonb));
  if v_row.state <> 'draft' then
    -- The ticks decided which stages exist.
    v_header := v_header || jsonb_build_object(
      'check_warehouse', v_row.check_warehouse, 'check_technical', v_row.check_technical);
    v_before := public._transmittal_snapshot(p_transmittal_id);
    select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) into v_old_lines
      from public.transmittal_lines l where l.transmittal_id = p_transmittal_id;
    perform set_config('app.transmittal_edit', 'on', true);
  end if;

  update public.transmittals set
    origin = v_header->>'origin',
    origin_other = v_header->>'origin_other',
    check_warehouse = (v_header->>'check_warehouse')::boolean,
    check_technical = (v_header->>'check_technical')::boolean,
    check_other = v_header->>'check_other',
    priority = v_header->>'priority',
    entity = v_header->>'entity',
    product_other = v_header->>'product_other',
    item_location_id = nullif(v_header->>'item_location_id', '')::uuid
   where id = p_transmittal_id;

  v_warnings := public._transmittal_write_children(p_transmittal_id, p_product_ids, p_reference_ids, p_lines);

  if v_row.state <> 'draft' then
    -- A line that was already on the slip keeps its id, ratings and quantity received.
    update public.transmittal_lines l set
      id = o.id,
      created_at = o.created_at,
      wh_in_charge_id = o.wh_in_charge_id,
      wh_rating = o.wh_rating,
      wh_remark = o.wh_remark,
      tech_in_charge_id = o.tech_in_charge_id,
      tech_rating = o.tech_rating,
      tech_remark = o.tech_remark,
      quantity_received = o.quantity_received
      from jsonb_array_elements(p_lines) with ordinality s(v, n)
      join jsonb_populate_recordset(null::public.transmittal_lines, v_old_lines) o
        on o.id = nullif(s.v->>'id', '')::uuid
     where l.transmittal_id = p_transmittal_id and l.position = s.n;

    -- Counts start over on a line whose expected quantity (or what it counts) changed, or that is gone.
    with stale as (
      select distinct c.line_id from public.transmittal_line_counts c
       where c.transmittal_id = p_transmittal_id
         and not exists (
           select 1 from public.transmittal_lines l
             join jsonb_populate_recordset(null::public.transmittal_lines, v_old_lines) o on o.id = l.id
            where l.id = c.line_id
              and (l.quantity, l.unit, l.kind, l.ipas_id, l.odoo_po_line_id)
                  is not distinct from (o.quantity, o.unit, o.kind, o.ipas_id, o.odoo_po_line_id)
              and (l.kind = 'po_line' or l.description = o.description))
    ), cleared as (
      update public.transmittal_lines l set quantity_received = null
       where l.transmittal_id = p_transmittal_id and l.id in (select line_id from stale)
    )
    delete from public.transmittal_line_counts c where c.line_id in (select line_id from stale);
    perform set_config('app.transmittal_edit', '', true);

    v_changes := public._transmittal_changes(v_before, public._transmittal_snapshot(p_transmittal_id));
    if v_changes <> '' then
      insert into public.transmittal_messages (transmittal_id, author_id, content, metadata)
      values (p_transmittal_id, v_actor, E'Edited the slip:\n' || v_changes, jsonb_build_object('event', 'edited'));
      perform public._transmittal_event(p_transmittal_id, v_actor, 'edited', jsonb_build_object(
        'number', v_row.number, 'changes', v_changes));
    end if;
  else
    perform public._transmittal_event(p_transmittal_id, v_actor, 'draft_updated', jsonb_build_object(
      'number', v_row.number,
      'lines', coalesce(jsonb_array_length(coalesce(p_lines, '[]'::jsonb)), 0)
    ));
  end if;

  return jsonb_build_object('id', p_transmittal_id, 'number', v_row.number, 'warnings', v_warnings);
end;
$function$;

CREATE OR REPLACE FUNCTION public._transmittal_message_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_slip public.transmittals;
  v_author text;
  v_mentioned uuid[] := '{}';
  v_others uuid[] := '{}';
  v_blind uuid[] := '{}';
begin
  select * into v_slip from public.transmittals where id = new.transmittal_id;
  if v_slip.id is null then
    return null;
  end if;
  -- Saved counts (#2010) tell Purchasing themselves, only when something differs.
  if new.metadata->>'event' = 'counted' and new.content like E'Counted:\n%' then
    return null;
  end if;
  -- The note of an edit spells out quantities: whoever is still counting gets no copy of it.
  if new.metadata->>'event' = 'edited' then
    select coalesce(array_agg(e.id), '{}') into v_blind
      from public.employees e
     where exists (select 1 from public.transmittal_lines l
                    where l.transmittal_id = v_slip.id and l.id in (select public._transmittal_blind_line_ids(e.id)))
       and e.id in (select l.employee_id from public.ipas_signer_lists l
                     where l.list_key in ('transmittal_warehouse', 'transmittal_technical'));
  end if;
  select name into v_author from public.employees where id = new.author_id;

  if jsonb_typeof(new.metadata->'mentions') = 'array' then
    select coalesce(array_agg(distinct e.id), '{}') into v_mentioned
    from jsonb_array_elements(new.metadata->'mentions') x
    join public.employees e on e.id::text = x->>'id'
    where jsonb_typeof(x) = 'object'
      and e.id is distinct from new.author_id
      and public._transmittal_employee_can_read(e.id, v_slip.id);

    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select r, new.author_id, 'TRANSMITTAL_MENTION',
           coalesce(v_author, 'Someone') || ' mentioned you',
           left(v_slip.number || ': ' || case when r = any (v_blind) then 'The slip was edited.' else new.content end, 280),
           v_slip.id::text
    from unnest(v_mentioned) r;
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_others
  from (
    select v_slip.prepared_by as x
    union
    select m.author_id from public.transmittal_messages m where m.transmittal_id = v_slip.id and m.id <> new.id
  ) q
  where x is not null
    and x is distinct from new.author_id
    and not (x = any (v_mentioned))
    and public._transmittal_employee_can_read(x, v_slip.id);

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select r, new.author_id, 'TRANSMITTAL_MESSAGE',
         'New message from ' || coalesce(v_author, 'someone'),
         left(v_slip.number || ': ' || case when r = any (v_blind) then 'The slip was edited.' else new.content end, 280),
         v_slip.id::text
  from unnest(v_others) r;

  return null;
end;
$function$;

notify pgrst, 'reload schema';
