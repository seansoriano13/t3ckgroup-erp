-- =============================================================================
-- #2012 (spec #2009): the delivery checklist, "Check before leaving".
--
--   * delivery_checks: one per trip of an SOR, numbered. delivery_check_lines:
--     the SOR's products, the Inclusions of its bundles and typed extras.
--     delivery_check_photos, and delivery_check_events (append-only history).
--   * A new check lists what earlier saved checks have not sent yet.
--   * It never blocks: no gate or guard elsewhere reads these tables.
--   * Read: full access to the SOR, or whoever may write. Write: Logistics,
--     Purchasing, Super Admins, the Transmittal Warehouse and Technical lists,
--     the SOR's deal team and its open Stage participants. No price is sent.
--   * Ticks are queued on the phone, so every write is safe to send twice, and
--     the latest change per line (by the phone's own time) wins.
--
-- Safe to run twice.
-- =============================================================================

-- 1. Tables -------------------------------------------------------------------

create table if not exists public.delivery_checks (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.sales_opportunities(id) on delete cascade,
  trip integer not null check (trip > 0),
  state text not null default 'open' check (state in ('open', 'all_set', 'missing')),
  started_by uuid references public.employees(id),
  started_at timestamptz not null default now(),
  saved_by uuid references public.employees(id),
  saved_at timestamptz,
  missing_note text,
  constraint delivery_checks_saved_chk check ((state = 'open') = (saved_at is null)),
  unique (opportunity_id, trip)
);
create unique index if not exists delivery_checks_one_open_idx on public.delivery_checks (opportunity_id) where state = 'open';

create table if not exists public.delivery_check_lines (
  id uuid primary key default gen_random_uuid(),
  check_id uuid not null references public.delivery_checks(id) on delete cascade,
  parent_line_id uuid references public.delivery_check_lines(id) on delete cascade,
  kind text not null check (kind in ('product', 'inclusion', 'extra')),
  -- The SOR line or the Inclusion this came from. No foreign key: the SOR may change after a check was saved.
  source_id uuid,
  parent_label text,
  description text not null check (length(btrim(description)) > 0),
  unit text,
  promised numeric not null check (promised >= 0),
  sent_before numeric not null default 0 check (sent_before >= 0),
  going numeric not null check (going >= 0),
  counted numeric check (counted >= 0),
  ticked boolean not null default false,
  missing boolean not null default false,
  note text,
  checked_by uuid references public.employees(id),
  checked_at timestamptz,
  changed_by uuid references public.employees(id),
  changed_at timestamptz,
  sort_order integer not null default 0,
  constraint delivery_check_lines_going_chk check (kind = 'extra' or going <= greatest(promised - sent_before, 0))
);
create index if not exists delivery_check_lines_check_idx on public.delivery_check_lines (check_id, sort_order);

create table if not exists public.delivery_check_photos (
  id uuid primary key,
  check_id uuid not null references public.delivery_checks(id) on delete cascade,
  line_id uuid not null references public.delivery_check_lines(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  mime_type text,
  size_bytes bigint not null,
  uploaded_by uuid references public.employees(id),
  created_at timestamptz not null default now()
);
create index if not exists delivery_check_photos_check_idx on public.delivery_check_photos (check_id);

create table if not exists public.delivery_check_events (
  id uuid primary key default gen_random_uuid(),
  check_id uuid not null references public.delivery_checks(id) on delete cascade,
  actor_id uuid references public.employees(id),
  kind text not null check (length(btrim(kind)) > 0),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists delivery_check_events_check_idx on public.delivery_check_events (check_id, created_at);

create or replace function public.delivery_check_events_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Only the cascade from a deleted check removes history.
  if tg_op = 'DELETE' and not exists (select 1 from public.delivery_checks c where c.id = old.check_id) then
    return old;
  end if;
  raise exception 'delivery_check_events is append-only: history can''t be changed (% refused)', tg_op using errcode = '42501';
end;
$$;
drop trigger if exists delivery_check_events_no_change on public.delivery_check_events;
create trigger delivery_check_events_no_change before update or delete on public.delivery_check_events
  for each row execute function public.delivery_check_events_append_only();

-- 2. Who may ------------------------------------------------------------------

create or replace function public._delivery_employee_can_write(p_employee uuid, p_opportunity_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (select 1 from public.employees e where e.id = p_employee and not coalesce(e.is_deleted, false))
    and exists (
      select 1 from public.sales_opportunities o
       where o.id = p_opportunity_id and not o.is_deleted
         and (
           exists (select 1 from public._access_held h
                    where h.employee_id = p_employee and h.level = 'full'
                      and h.right_key in ('logistics', 'purchasing', 'super_admin'))
           or public._transmittal_actor_on_list(p_employee, 'transmittal_warehouse')
           or public._transmittal_actor_on_list(p_employee, 'transmittal_technical')
           or public.sor_is_deal_team(o, p_employee)
           or exists (select 1 from public.sor_stage_participants p
                       where p.opportunity_id = o.id and p.employee_id = p_employee and p.closed_at is null)
         )
    );
$$;

create or replace function public.delivery_can_write(p_opportunity_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public._delivery_employee_can_write(public.get_employee_id(), p_opportunity_id), false);
$$;

create or replace function public.delivery_can_read(p_opportunity_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.sor_access_level(p_opportunity_id) = 'full', false)
      or public.delivery_can_write(p_opportunity_id);
$$;

alter table public.delivery_checks enable row level security;
alter table public.delivery_check_lines enable row level security;
alter table public.delivery_check_photos enable row level security;
alter table public.delivery_check_events enable row level security;

revoke all on public.delivery_checks, public.delivery_check_lines, public.delivery_check_photos, public.delivery_check_events
  from public, anon, authenticated;
grant select on public.delivery_checks, public.delivery_check_lines, public.delivery_check_photos, public.delivery_check_events
  to authenticated;
grant all on public.delivery_checks, public.delivery_check_lines, public.delivery_check_photos, public.delivery_check_events
  to service_role;

drop policy if exists delivery_checks_read on public.delivery_checks;
create policy delivery_checks_read on public.delivery_checks for select to authenticated
  using (public.delivery_can_read(opportunity_id));
drop policy if exists delivery_check_lines_read on public.delivery_check_lines;
create policy delivery_check_lines_read on public.delivery_check_lines for select to authenticated
  using (exists (select 1 from public.delivery_checks c where c.id = check_id));
drop policy if exists delivery_check_photos_read on public.delivery_check_photos;
create policy delivery_check_photos_read on public.delivery_check_photos for select to authenticated
  using (exists (select 1 from public.delivery_checks c where c.id = check_id));
drop policy if exists delivery_check_events_read on public.delivery_check_events;
create policy delivery_check_events_read on public.delivery_check_events for select to authenticated
  using (exists (select 1 from public.delivery_checks c where c.id = check_id));

-- 3. Reading ------------------------------------------------------------------

/**
 * Ready to deliver. No Stage is marked as delivery, so: goods are bought or received (an IPAS or a submitted
 * Transmittal names the SOR), a Stage that waits for goods was passed, or the SOR is Won. Never on a lost SOR.
 */
create or replace function public._delivery_ready(p_opportunity_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = delivery_check_get).
  select exists (
    select 1
      from public.sales_opportunities o
      left join public.flow_stages s on s.id = o.flow_stage_id
     where o.id = p_opportunity_id and not o.is_deleted
       and s.terminal_outcome is distinct from 'lost'
       and (
         s.terminal_outcome = 'won'
         or exists (select 1 from public.ipas_sors x join public.ipas i on i.id = x.ipas_id
                     where x.opportunity_id = o.id and i.state <> 'cancelled')
         or exists (select 1 from public.transmittal_lines l join public.transmittals t on t.id = l.transmittal_id
                     where l.opportunity_id = o.id and t.state not in ('draft', 'cancelled'))
         or exists (select 1 from public.sor_stage_visits v join public.stage_conditions c on c.stage_id = v.flow_stage_id
                     where v.opportunity_id = o.id and v.left_at is not null and v.undone_at is null
                       and c.kind in ('goods_checked', 'orders_filed') and c.archived_at is null)
       )
  );
$$;

/** Everything the SOR's button and the phone screen show. Null for someone who may not read. */
create or replace function public.delivery_check_get(p_opportunity_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_opp public.sales_opportunities;
begin
  if public.get_employee_id() is null or not public.delivery_can_read(p_opportunity_id) then
    return null;
  end if;
  select * into v_opp from public.sales_opportunities where id = p_opportunity_id and not is_deleted;
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'can_write', public.delivery_can_write(p_opportunity_id),
    'ready', public._delivery_ready(p_opportunity_id),
    'sor', jsonb_build_object('id', v_opp.id, 'code', v_opp.sor_code, 'reference', v_opp.sales_reference,
                              'title', v_opp.project_title),
    'checks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'trip', c.trip, 'state', c.state,
               'started_by_name', sb.name, 'started_at', c.started_at,
               'saved_by_name', vb.name, 'saved_at', c.saved_at, 'missing_note', c.missing_note,
               'lines', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', l.id, 'parent_line_id', l.parent_line_id, 'kind', l.kind, 'parent_label', l.parent_label,
                          'description', l.description, 'unit', l.unit, 'promised', l.promised,
                          'sent_before', l.sent_before, 'going', l.going, 'counted', l.counted, 'ticked', l.ticked,
                          'missing', l.missing, 'note', l.note, 'changed_at', l.changed_at,
                          'photos', coalesce((
                            select jsonb_agg(jsonb_build_object('id', p.id, 'storage_path', p.storage_path,
                                                                'file_name', p.file_name) order by p.created_at, p.id)
                              from public.delivery_check_photos p where p.line_id = l.id), '[]'::jsonb))
                        order by l.sort_order, l.id)
                   from public.delivery_check_lines l where l.check_id = c.id), '[]'::jsonb),
               'events', coalesce((
                 select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'detail', e.detail,
                                                     'actor_name', a.name, 'created_at', e.created_at)
                                  order by e.created_at, e.id)
                   from public.delivery_check_events e
                   left join public.employees a on a.id = e.actor_id
                  where e.check_id = c.id), '[]'::jsonb))
             order by c.trip)
        from public.delivery_checks c
        left join public.employees sb on sb.id = c.started_by
        left join public.employees vb on vb.id = c.saved_by
       where c.opportunity_id = p_opportunity_id), '[]'::jsonb),
    -- Open repairs of this SOR, and stock items (no SOR) with the name of something on a check.
    'repairs', coalesce((
      select jsonb_agg(jsonb_build_object('product', r.product, 'fault', r.fault) order by r.since, r.id)
        from public.repairs r
       where r.state = 'open'
         and (r.opportunity_id = p_opportunity_id
              or (r.opportunity_id is null and exists (
                    select 1 from public.delivery_check_lines l join public.delivery_checks c on c.id = l.check_id
                     where c.opportunity_id = p_opportunity_id and c.state = 'open'
                       and lower(regexp_replace(btrim(l.description), '\s+', ' ', 'g'))
                           = lower(regexp_replace(btrim(r.product), '\s+', ' ', 'g')))))), '[]'::jsonb)
  );
end;
$$;

-- 4. Writing ------------------------------------------------------------------

create or replace function public._delivery_event(p_check uuid, p_actor uuid, p_kind text, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the write functions).
  insert into public.delivery_check_events (check_id, actor_id, kind, detail)
  values (p_check, p_actor, p_kind, coalesce(p_detail, '{}'::jsonb));
$$;

create or replace function public._delivery_writer(p_fn text, p_opportunity_id uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null then
    raise exception '%: not signed in', p_fn using errcode = '42501';
  end if;
  if not public.delivery_can_write(p_opportunity_id) then
    raise exception '%: only the people who work this delivery can change its check', p_fn using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

/** "2 pcs", "1.5 Unit": a quantity without its trailing zeros. */
create or replace function public._delivery_qty(p_n numeric)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(regexp_replace(p_n::text, '(\.\d*?)0+$', '\1'), '\.$', '');
$$;

/** Starts the SOR's next check, or gives back the one that is open. */
create or replace function public.delivery_check_start(p_opportunity_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._delivery_writer('delivery_check_start', p_opportunity_id);
  v_check uuid;
  v_trip integer;
begin
  perform 1 from public.sales_opportunities where id = p_opportunity_id for update;

  select id into v_check from public.delivery_checks where opportunity_id = p_opportunity_id and state = 'open';
  if v_check is not null then
    return v_check;
  end if;

  select coalesce(max(trip), 0) + 1 into v_trip from public.delivery_checks where opportunity_id = p_opportunity_id;
  insert into public.delivery_checks (opportunity_id, trip, started_by)
  values (p_opportunity_id, v_trip, v_actor)
  returning id into v_check;

  -- What earlier checks sent. Where something was missing, only what was ticked went; a flagged line, what was counted.
  with sent as (
    select l.kind, l.source_id,
           sum(case
                 when c.state = 'all_set' then l.going
                 when l.ticked and not l.missing then l.going
                 else least(coalesce(l.counted, 0), l.going)
               end) as qty
      from public.delivery_check_lines l
      join public.delivery_checks c on c.id = l.check_id
     where c.opportunity_id = p_opportunity_id and c.state <> 'open' and l.source_id is not null
     group by l.kind, l.source_id
  ),
  products as (
    select i.id, i.product_name, i.unit, i.quantity, i.sort_order, i.created_at,
           coalesce(s.qty, 0) as sent_before
      from public.sales_opportunity_items i
      left join sent s on s.kind = 'product' and s.source_id = i.id
     where i.opportunity_id = p_opportunity_id and not i.removed_from_s0 and length(btrim(i.product_name)) > 0
  ),
  added_products as (
    insert into public.delivery_check_lines
      (check_id, kind, source_id, description, unit, promised, sent_before, going, sort_order)
    select v_check, 'product', p.id, p.product_name, p.unit, p.quantity, p.sent_before, p.quantity - p.sent_before,
           (row_number() over (order by p.sort_order, p.created_at, p.id))::integer * 1000
      from products p
     where p.quantity > p.sent_before
    returning id, source_id, sort_order
  ),
  inclusions as (
    select n.id, n.description, n.unit, n.quantity * k.quantity as quantity, t.sor_item_id,
           coalesce(i.product_name, nullif(btrim(k.name), ''), nullif(btrim(t.tender_specification), '')) as parent_label,
           coalesce(s.qty, 0) as sent_before,
           (row_number() over (order by t.position, k.position, n.position, n.id))::integer as ord
      from public.costing_matrices m
      join public.costing_tender_lines t on t.matrix_id = m.id
      join public.costing_components k on k.tender_line_id = t.id and k.is_bundle
      join public.costing_inclusions n on n.component_id = k.id
      left join public.sales_opportunity_items i on i.id = t.sor_item_id
      left join sent s on s.kind = 'inclusion' and s.source_id = n.id
     where m.opportunity_id = p_opportunity_id
       and n.completeness <> 'NOT_REQUIRED'
       and length(btrim(n.description)) > 0
       and not coalesce(i.removed_from_s0, false)
  )
  insert into public.delivery_check_lines
    (check_id, parent_line_id, kind, source_id, parent_label, description, unit, promised, sent_before, going, sort_order)
  select v_check, a.id, 'inclusion', n.id, n.parent_label, n.description, n.unit, n.quantity, n.sent_before,
         n.quantity - n.sent_before, coalesce(a.sort_order, 900000) + least(n.ord, 999)
    from inclusions n
    left join added_products a on a.source_id = n.sor_item_id
   where n.quantity > n.sent_before;

  perform public._delivery_event(v_check, v_actor, 'started', jsonb_build_object('trip', v_trip));
  return v_check;
end;
$$;

/**
 * One line as the phone has it now, or a new extra line. 'stale' when the line already has a change as
 * late as this one (a resend, or someone's later change), which is left as it is.
 */
create or replace function public.delivery_check_put_line(
  p_check_id uuid, p_line_id uuid, p_at timestamptz,
  p_ticked boolean, p_counted numeric, p_going numeric, p_note text,
  p_description text default null, p_unit text default null
) returns text language plpgsql security definer set search_path = public as $$
declare
  v_check public.delivery_checks;
  v_actor uuid;
  v_old public.delivery_check_lines;
  v_new public.delivery_check_lines;
  v_at timestamptz := least(coalesce(p_at, clock_timestamp()), clock_timestamp());
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_exists boolean;
begin
  select * into v_check from public.delivery_checks where id = p_check_id for update;
  v_actor := public._delivery_writer('delivery_check_put_line', v_check.opportunity_id);

  select * into v_old from public.delivery_check_lines where id = p_line_id for update;
  v_exists := found;
  if v_exists and v_old.check_id <> p_check_id then
    raise exception 'delivery_check_put_line: that line is on another check' using errcode = '22023';
  end if;
  if v_exists and v_old.changed_at >= v_at then
    return 'stale';
  end if;
  if v_check.state <> 'open' then
    raise exception 'delivery_check_put_line: this check was already saved' using errcode = '22023';
  end if;
  if p_going is null or p_going < 0 or p_counted < 0 then
    raise exception 'delivery_check_put_line: a quantity is zero or more' using errcode = '22023';
  end if;

  if not v_exists then
    if nullif(btrim(coalesce(p_description, '')), '') is null then
      raise exception 'delivery_check_put_line: say what the extra item is' using errcode = '22023';
    end if;
    insert into public.delivery_check_lines
      (id, check_id, kind, description, unit, promised, going, counted, ticked, note, checked_by, checked_at,
       changed_by, changed_at, sort_order)
    values (p_line_id, p_check_id, 'extra', btrim(p_description), nullif(btrim(coalesce(p_unit, '')), ''), p_going, p_going,
            p_counted, coalesce(p_ticked, false), v_note,
            case when p_ticked then v_actor end, case when p_ticked then v_at end, v_actor, v_at,
            (select coalesce(max(sort_order), 0) + 1 from public.delivery_check_lines where check_id = p_check_id
              and sort_order >= 1000000) + 1000000)
    returning * into v_new;
    perform public._delivery_event(p_check_id, v_actor, 'line_added',
      jsonb_build_object('item', v_new.description, 'going', v_new.going));
    return 'saved';
  end if;

  if v_old.kind <> 'extra' and p_going > greatest(v_old.promised - v_old.sent_before, 0) then
    raise exception 'delivery_check_put_line: no more than % is still to send',
      public._delivery_qty(greatest(v_old.promised - v_old.sent_before, 0)) using errcode = '22023';
  end if;

  update public.delivery_check_lines
     set ticked = coalesce(p_ticked, false), counted = p_counted, going = p_going, note = v_note,
         promised = case when kind = 'extra' then p_going else promised end,
         checked_by = case when not coalesce(p_ticked, false) then null when v_old.ticked then v_old.checked_by else v_actor end,
         checked_at = case when not coalesce(p_ticked, false) then null when v_old.ticked then v_old.checked_at else v_at end,
         changed_by = v_actor, changed_at = v_at
   where id = p_line_id
  returning * into v_new;

  if (v_old.ticked, v_old.counted, v_old.going, v_old.note) is distinct from (v_new.ticked, v_new.counted, v_new.going, v_new.note) then
    perform public._delivery_event(p_check_id, v_actor, 'line_changed', jsonb_build_object(
      'item', v_new.description,
      'from', jsonb_build_object('ticked', v_old.ticked, 'counted', v_old.counted, 'going', v_old.going, 'note', v_old.note),
      'to', jsonb_build_object('ticked', v_new.ticked, 'counted', v_new.counted, 'going', v_new.going, 'note', v_new.note)));
  end if;
  return 'saved';
end;
$$;

/** "All set" or "Something is missing". Sending the same answer again changes nothing. */
create or replace function public.delivery_check_save(
  p_check_id uuid, p_outcome text, p_note text default null, p_missing_line_ids uuid[] default '{}',
  p_at timestamptz default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_check public.delivery_checks;
  v_actor uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_ids uuid[] := coalesce(p_missing_line_ids, '{}');
  v_what text;
  v_said text;
  v_opp public.sales_opportunities;
  v_name text;
begin
  select * into v_check from public.delivery_checks where id = p_check_id for update;
  v_actor := public._delivery_writer('delivery_check_save', v_check.opportunity_id);

  if p_outcome is null or p_outcome not in ('all_set', 'missing') then
    raise exception 'delivery_check_save: say all set or something is missing' using errcode = '22023';
  end if;
  if v_check.state = p_outcome and v_check.saved_by = v_actor then
    return;
  end if;
  if v_check.state <> 'open' then
    raise exception 'delivery_check_save: this check was already saved' using errcode = '22023';
  end if;
  if p_outcome = 'missing' then
    if exists (select 1 from unnest(v_ids) x where not exists (
                 select 1 from public.delivery_check_lines l where l.id = x and l.check_id = p_check_id)) then
      raise exception 'delivery_check_save: that line isn''t on this check' using errcode = '22023';
    end if;
    if cardinality(v_ids) = 0 and v_note is null then
      raise exception 'delivery_check_save: say what is missing' using errcode = '22023';
    end if;
    update public.delivery_check_lines set missing = true where check_id = p_check_id and id = any (v_ids);
  else
    v_note := null;
  end if;

  update public.delivery_checks
     set state = p_outcome, saved_by = v_actor, saved_at = least(coalesce(p_at, now()), now()), missing_note = v_note
   where id = p_check_id;

  select string_agg(l.description || case
           when l.counted is not null and l.counted < l.going
             then ' (' || public._delivery_qty(l.counted) || ' of ' || public._delivery_qty(l.going) || ' here)'
           else '' end, ', ' order by l.sort_order, l.id)
    into v_what
    from public.delivery_check_lines l where l.check_id = p_check_id and l.missing;
  v_said := concat_ws('. ', 'Missing: ' || v_what, 'Note: ' || v_note);

  perform public._delivery_event(p_check_id, v_actor, p_outcome,
    jsonb_strip_nulls(jsonb_build_object('missing', v_what, 'note', v_note)));

  select * into v_opp from public.sales_opportunities where id = v_check.opportunity_id;
  select name into v_name from public.employees where id = v_actor;

  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content)
  values (v_check.opportunity_id, v_actor, 'SYSTEM',
          'Delivery check ' || v_check.trip || ': ' ||
          case when p_outcome = 'all_set' then 'all set.' else 'something is missing. ' || v_said end);

  if p_outcome = 'missing' then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select e.id, v_actor, 'DELIVERY_CHECK_MISSING',
           'Something is missing for ' || coalesce(v_opp.sales_reference, v_opp.sor_code),
           left(coalesce(v_name || ' checked before leaving. ', '') || v_said, 500),
           v_check.opportunity_id::text
      from public.employees e
     where not coalesce(e.is_deleted, false)
       and e.id <> v_actor
       and (e.id = v_opp.deal_owner_id
            or exists (select 1 from public._access_held h
                        where h.employee_id = e.id and h.level = 'full' and h.right_key = 'purchasing'));
  end if;
end;
$$;

-- 5. Photos -------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('delivery-photos', 'delivery-photos', false, 20971520,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
on conflict (id) do nothing;

/** May the caller see, or (p_add) store, the file at <check>/<line>/<name>? Adding needs an open check. */
create or replace function public.delivery_photo_allowed(p_name text, p_add boolean)
returns boolean language sql stable security definer set search_path = public as $$
  select public.get_employee_id() is not null and exists (
    select 1 from public.delivery_checks c
     where c.id::text = split_part(p_name, '/', 1)
       and case when p_add then c.state = 'open' and public.delivery_can_write(c.opportunity_id)
                else public.delivery_can_read(c.opportunity_id) end);
$$;

drop policy if exists delivery_photos_select on storage.objects;
create policy delivery_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'delivery-photos' and public.delivery_photo_allowed(name, false));
drop policy if exists delivery_photos_insert on storage.objects;
create policy delivery_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'delivery-photos' and public.delivery_photo_allowed(name, true));
drop policy if exists delivery_photos_delete on storage.objects;
create policy delivery_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'delivery-photos' and public.delivery_photo_allowed(name, true)
         and owner_id = (select auth.uid())::text);

/** Records a stored photo. The id is the phone's, so a resend adds nothing. */
create or replace function public.delivery_check_add_photo(
  p_photo_id uuid, p_line_id uuid, p_path text, p_file_name text, p_mime text, p_size bigint
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_line public.delivery_check_lines;
  v_check public.delivery_checks;
  v_actor uuid;
  v_name text := coalesce(nullif(btrim(coalesce(p_file_name, '')), ''), 'photo');
begin
  select * into v_line from public.delivery_check_lines where id = p_line_id;
  select * into v_check from public.delivery_checks where id = v_line.check_id for update;
  v_actor := public._delivery_writer('delivery_check_add_photo', v_check.opportunity_id);

  if exists (select 1 from public.delivery_check_photos where id = p_photo_id) then
    return;
  end if;
  if v_check.state <> 'open' then
    raise exception 'delivery_check_add_photo: this check was already saved' using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 or p_size > 20971520 then
    raise exception 'delivery_check_add_photo: a photo is 20 MB or less' using errcode = '22023';
  end if;
  if p_path is null or split_part(p_path, '/', 1) <> v_check.id::text or split_part(p_path, '/', 2) <> p_line_id::text
     or not exists (select 1 from storage.objects o where o.bucket_id = 'delivery-photos' and o.name = p_path) then
    raise exception 'delivery_check_add_photo: that file isn''t stored for this line' using errcode = '22023';
  end if;

  insert into public.delivery_check_photos (id, check_id, line_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
  values (p_photo_id, v_check.id, p_line_id, p_path, v_name, p_mime, p_size, v_actor);
  perform public._delivery_event(v_check.id, v_actor, 'photo_added',
    jsonb_build_object('item', v_line.description, 'file', v_name));
end;
$$;

-- 6. Grants -------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'delivery_check_events_append_only()', '_delivery_employee_can_write(uuid, uuid)', '_delivery_ready(uuid)',
    '_delivery_event(uuid, uuid, text, jsonb)', '_delivery_writer(text, uuid)', '_delivery_qty(numeric)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;

  -- The "may I" helpers stay callable: the policies run as the caller.
  foreach f in array array[
    'delivery_can_write(uuid)', 'delivery_can_read(uuid)', 'delivery_photo_allowed(text, boolean)',
    'delivery_check_get(uuid)', 'delivery_check_start(uuid)',
    'delivery_check_put_line(uuid, uuid, timestamptz, boolean, numeric, numeric, text, text, text)',
    'delivery_check_save(uuid, text, text, uuid[], timestamptz)',
    'delivery_check_add_photo(uuid, uuid, text, text, text, bigint)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
