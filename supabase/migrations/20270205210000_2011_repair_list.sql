-- =============================================================================
-- #2011 (spec #2009): the Repair list.
--
--   * repairs: one row per item that needs work, fed by a Transmittal line rated
--     NA (one per line) or added by hand. repair_events is its history
--     (append-only), repair_photos the pictures added on the item itself.
--   * An AFTER trigger on transmittal_lines adds and keeps the item in step with
--     the line's ratings.
--   * Reads: Purchasing, Finance or Logistics access, Super Admins and the
--     Transmittal Warehouse and Technical lists. Writes: the same without
--     Finance and View only. All writes go through the functions below.
--   * repairs_for_sor: what an SOR's own people see of it.
--   * Lines already rated NA are added once, on slips that aren't cancelled.
--
-- Safe to run twice.
-- =============================================================================

-- 1. Tables -------------------------------------------------------------------

create table if not exists public.repairs (
  id uuid primary key default gen_random_uuid(),
  -- No foreign key on purpose: an edited slip deletes its lines and writes them again under the same id.
  transmittal_line_id uuid unique,
  transmittal_id uuid references public.transmittals(id) on delete cascade,
  ipas_id uuid references public.ipas(id) on delete set null,
  opportunity_id uuid references public.sales_opportunities(id) on delete set null,
  product text not null check (length(btrim(product)) > 0),
  quantity numeric not null default 1 check (quantity > 0),
  unit text,
  fault text not null check (length(btrim(fault)) > 0),
  holder_id uuid references public.employees(id),
  next_step text,
  next_date date,
  state text not null default 'open' check (state in ('open', 'fixed', 'replaced', 'returned', 'written_off')),
  closing_note text,
  closed_by uuid references public.employees(id),
  closed_at timestamptz,
  rated_good_at timestamptz,
  since timestamptz not null default now(),
  added_by uuid references public.employees(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint repairs_closing_chk check (state = 'open' or length(btrim(coalesce(closing_note, ''))) > 0)
);
create index if not exists repairs_opportunity_idx on public.repairs (opportunity_id) where state = 'open';
create index if not exists repairs_transmittal_idx on public.repairs (transmittal_id);

create table if not exists public.repair_events (
  id uuid primary key default gen_random_uuid(),
  repair_id uuid not null references public.repairs(id) on delete cascade,
  transmittal_id uuid,
  actor_id uuid references public.employees(id),
  kind text not null check (length(btrim(kind)) > 0),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists repair_events_repair_idx on public.repair_events (repair_id, created_at);

create table if not exists public.repair_photos (
  id uuid primary key default gen_random_uuid(),
  repair_id uuid not null references public.repairs(id) on delete cascade,
  transmittal_id uuid,
  storage_path text not null unique,
  file_name text not null,
  mime_type text,
  size_bytes bigint not null,
  uploaded_by uuid references public.employees(id),
  created_at timestamptz not null default now()
);
create index if not exists repair_photos_repair_idx on public.repair_photos (repair_id);

create or replace function public.repair_events_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'repair_events is append-only: history can''t be changed (% refused)', tg_op using errcode = '42501';
end;
$$;
drop trigger if exists repair_events_no_change on public.repair_events;
create trigger repair_events_no_change before update or delete on public.repair_events
  for each row execute function public.repair_events_append_only();

-- 2. Who may ------------------------------------------------------------------

create or replace function public._repair_employee_can_read(p_employee uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (select 1 from public.employees e where e.id = p_employee and not coalesce(e.is_deleted, false))
    and (
      exists (select 1 from public._access_held h
               where h.employee_id = p_employee
                 and (h.right_key in ('purchasing', 'finance')
                      or (h.right_key in ('logistics', 'super_admin') and h.level = 'full')))
      or public._transmittal_actor_on_list(p_employee, 'transmittal_warehouse')
      or public._transmittal_actor_on_list(p_employee, 'transmittal_technical')
    );
$$;

create or replace function public.repair_can_read()
returns boolean language sql stable security definer set search_path = public as $$
  select public._repair_employee_can_read(public.get_employee_id()) or coalesce(public.is_super_admin(), false);
$$;

create or replace function public.repair_can_write()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.has_purchasing_access(), false)
    or coalesce(public.has_logistics_access(), false)
    or coalesce(public.is_super_admin(), false)
    or public.transmittal_on_list('transmittal_warehouse')
    or public.transmittal_on_list('transmittal_technical');
$$;

alter table public.repairs enable row level security;
alter table public.repair_events enable row level security;
alter table public.repair_photos enable row level security;

revoke all on public.repairs, public.repair_events, public.repair_photos from public, anon, authenticated;
grant select on public.repairs, public.repair_events, public.repair_photos to authenticated;
grant all on public.repairs, public.repair_events, public.repair_photos to service_role;

drop policy if exists repairs_read on public.repairs;
-- An item of a line whose expected number the reader has yet to count (#2010) holds that number: repair_list leaves it out.
create policy repairs_read on public.repairs for select to authenticated
  using (public.repair_can_read()
         and (transmittal_line_id is null or transmittal_line_id not in (select public.transmittal_blind_line_ids())));
drop policy if exists repair_events_read on public.repair_events;
create policy repair_events_read on public.repair_events for select to authenticated
  using (public.repair_can_read()
         and (kind <> 'line_changed' or transmittal_id is null
              or transmittal_id not in (select public.transmittal_blind_slip_ids())));
drop policy if exists repair_photos_read on public.repair_photos;
create policy repair_photos_read on public.repair_photos for select to authenticated using (public.repair_can_read());

-- 3. Fed by the Transmittal ----------------------------------------------------

create or replace function public._repair_event(p_repair public.repairs, p_actor uuid, p_kind text, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.repair_events (repair_id, transmittal_id, actor_id, kind, detail)
  values (p_repair.id, p_repair.transmittal_id, p_actor, p_kind, coalesce(p_detail, '{}'::jsonb));
$$;

/** What is wrong, from the NA remarks of a line. Null when no side rates it NA. */
create or replace function public._repair_fault(p_line public.transmittal_lines)
returns text language sql immutable set search_path = public as $$
  select nullif(concat_ws(' · ',
    case when p_line.wh_rating = 'na' then 'Warehouse: ' || btrim(p_line.wh_remark) end,
    case when p_line.tech_rating = 'na' then 'Technical: ' || btrim(p_line.tech_remark) end), '');
$$;

create or replace function public.transmittal_lines_repair()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public.get_employee_id();
  v_row public.repairs;
  v_old public.repairs;
  v_fault text := public._repair_fault(new);
  -- transmittal_update_draft writes the lines again and then puts their ratings back: that is not a new rating.
  v_editing boolean := coalesce(current_setting('app.transmittal_edit', true), '') = 'on';
  v_rated_again boolean;
begin
  select * into v_row from public.repairs r where r.transmittal_line_id = new.id for update;

  if not found then
    if v_fault is not null and not v_editing then
      insert into public.repairs (
        transmittal_line_id, transmittal_id, ipas_id, opportunity_id, product, quantity, unit, fault, added_by
      ) values (
        new.id, new.transmittal_id, new.ipas_id, new.opportunity_id, new.description, new.quantity, new.unit, v_fault, v_actor
      )
      on conflict (transmittal_line_id) do nothing
      returning * into v_row;
      if v_row.id is not null then
        perform public._repair_event(v_row, v_actor, 'added', jsonb_build_object('fault', v_fault));
      end if;
    end if;
    return null;
  end if;

  -- The slip was edited: the open item follows its line.
  if v_row.state = 'open'
     and (v_row.product, v_row.quantity, v_row.unit, v_row.opportunity_id, v_row.ipas_id)
         is distinct from (new.description, new.quantity, new.unit, new.opportunity_id, new.ipas_id) then
    v_old := v_row;
    update public.repairs
       set product = new.description, quantity = new.quantity, unit = new.unit,
           opportunity_id = new.opportunity_id, ipas_id = new.ipas_id, updated_at = now()
     where id = v_row.id
    returning * into v_row;
    perform public._repair_event(v_row, v_actor, 'line_changed', jsonb_build_object(
      'product_from', v_old.product, 'product_to', v_row.product,
      'quantity_from', v_old.quantity, 'quantity_to', v_row.quantity));
  end if;

  if v_editing or tg_op <> 'UPDATE' then
    return null;
  end if;

  v_rated_again :=
    (new.wh_rating = 'na' and (old.wh_rating is distinct from 'na' or old.wh_remark is distinct from new.wh_remark))
    or (new.tech_rating = 'na' and (old.tech_rating is distinct from 'na' or old.tech_remark is distinct from new.tech_remark));

  if v_row.state <> 'open' then
    if v_rated_again then
      v_old := v_row;
      update public.repairs
         set state = 'open', closing_note = null, closed_by = null, closed_at = null, rated_good_at = null,
             fault = v_fault, since = now(), updated_at = now(),
             product = new.description, quantity = new.quantity, unit = new.unit,
             opportunity_id = new.opportunity_id, ipas_id = new.ipas_id
       where id = v_row.id
      returning * into v_row;
      perform public._repair_event(v_row, v_actor, 'reopened', jsonb_build_object(
        'rated_again', true, 'was', v_old.state, 'fault', v_fault));
    end if;
    return null;
  end if;

  if v_fault is null then
    if public._repair_fault(old) is not null and v_row.rated_good_at is null then
      update public.repairs set rated_good_at = now(), updated_at = now() where id = v_row.id returning * into v_row;
      perform public._repair_event(v_row, v_actor, 'rated_good');
    end if;
  elsif v_rated_again or public._repair_fault(old) is distinct from v_fault then
    if v_row.fault is distinct from v_fault or v_row.rated_good_at is not null then
      v_old := v_row;
      update public.repairs set fault = v_fault, rated_good_at = null, updated_at = now() where id = v_row.id returning * into v_row;
      perform public._repair_event(v_row, v_actor, 'reason_changed', jsonb_build_object('from', v_old.fault, 'to', v_fault));
    end if;
  end if;
  return null;
end;
$$;

drop trigger if exists transmittal_lines_repair on public.transmittal_lines;
create trigger transmittal_lines_repair after insert or update on public.transmittal_lines
  for each row execute function public.transmittal_lines_repair();

-- 4. Reading the list ----------------------------------------------------------

-- A definer, because a Warehouse or Technical member can't read the SOR or IPAS an item names.
create or replace function public.repair_list()
returns table (
  id uuid, transmittal_id uuid, transmittal_number text, ipas_id uuid, ipas_number text, po_number text,
  opportunity_id uuid, sor_reference text, sor_project text, product text, quantity numeric, unit text, fault text,
  holder_id uuid, holder_name text, next_step text, next_date date, state text, closing_note text,
  closed_by_name text, closed_at timestamptz, rated_good_at timestamptz, since timestamptz, added_by_name text
) language sql stable security definer set search_path = public as $$
  -- The caller is checked by repair_can_read() below.
  select r.id, r.transmittal_id, t.number, r.ipas_id, i.number, i.po_number,
         r.opportunity_id, o.sales_reference, o.project_title, r.product,
         case when r.transmittal_line_id is null or r.transmittal_line_id not in (select public.transmittal_blind_line_ids()) then r.quantity end,
         r.unit, r.fault,
         r.holder_id, h.name, r.next_step, r.next_date, r.state, r.closing_note,
         c.name, r.closed_at, r.rated_good_at, r.since, a.name
    from public.repairs r
    left join public.transmittals t on t.id = r.transmittal_id
    left join public.ipas i on i.id = r.ipas_id
    left join public.sales_opportunities o on o.id = r.opportunity_id
    left join public.employees h on h.id = r.holder_id
    left join public.employees c on c.id = r.closed_by
    left join public.employees a on a.id = r.added_by
   where public.repair_can_read()
   order by r.since, r.id;
$$;

/** Who can be named as having an item: the people who can open it, so the hand-over notice opens. */
create or replace function public.repair_people()
returns table (id uuid, name text) language sql stable security definer set search_path = public as $$
  -- The caller is checked by repair_can_write() below.
  select e.id, e.name from public.employees e
   where public.repair_can_write() and public._repair_employee_can_read(e.id)
   order by e.name;
$$;

/** SORs to pick from when adding by hand. */
create or replace function public.repair_sor_search(p_term text)
returns table (id uuid, sales_reference text, project_title text)
language sql stable security definer set search_path = public as $$
  -- The caller is checked by repair_can_write() below.
  select o.id, o.sales_reference, o.project_title
    from public.sales_opportunities o
   where public.repair_can_write()
     and length(btrim(coalesce(p_term, ''))) >= 2
     and (strpos(lower(coalesce(o.sales_reference, '')), lower(btrim(p_term))) > 0
          or strpos(lower(coalesce(o.project_title, '')), lower(btrim(p_term))) > 0)
   order by o.sales_reference nulls last
   limit 20;
$$;

/**
 * The open items of one SOR, for anyone with full access to it. With p_products (#2012), also the open
 * items held for stock whose product has one of those names (case and spacing ignored).
 */
create or replace function public.repairs_for_sor(p_opportunity_id uuid, p_products text[] default null)
returns table (id uuid, product text, fault text, state text, since timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, r.product, r.fault, r.state, r.since
    from public.repairs r
   where public.sor_access_level(p_opportunity_id) = 'full'
     and r.state = 'open'
     and (r.opportunity_id = p_opportunity_id
          or (r.opportunity_id is null and exists (
                select 1 from unnest(p_products) as x
                 where lower(regexp_replace(btrim(x), '\s+', ' ', 'g'))
                       = lower(regexp_replace(btrim(r.product), '\s+', ' ', 'g')))))
   order by r.since, r.id;
$$;

-- 5. Writing -------------------------------------------------------------------

create or replace function public._repair_writer(p_fn text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_actor uuid := public.get_employee_id();
begin
  if v_actor is null then
    raise exception '%: not signed in', p_fn using errcode = '42501';
  end if;
  if not public.repair_can_write() then
    raise exception '%: only Purchasing, Logistics, the Warehouse list or the Technical list changes the Repair list', p_fn
      using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

create or replace function public._repair_check_holder(p_fn text, p_holder uuid)
returns void language plpgsql stable security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the repair functions).
begin
  if p_holder is not null and not public._repair_employee_can_read(p_holder) then
    raise exception '%: that person can''t open the Repair list', p_fn using errcode = '22023';
  end if;
end;
$$;

create or replace function public._repair_hand_over(p_repair public.repairs, p_actor uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select p_repair.holder_id, p_actor, 'REPAIR_HANDED_OVER', 'A repair item is with you',
         left(p_repair.product || ': ' || coalesce(nullif(btrim(p_repair.next_step), ''), p_repair.fault), 280),
         p_repair.id::text
   where p_repair.holder_id is not null and p_repair.holder_id is distinct from p_actor;
$$;

create or replace function public.repair_add(
  p_product text, p_fault text, p_quantity numeric default 1, p_unit text default null,
  p_opportunity_id uuid default null, p_holder_id uuid default null, p_next_step text default null,
  p_next_date date default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_add');
  v_row public.repairs;
begin
  if nullif(btrim(coalesce(p_product, '')), '') is null then
    raise exception 'repair_add: say what the item is' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_fault, '')), '') is null then
    raise exception 'repair_add: say what is wrong' using errcode = '22023';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'repair_add: the quantity is more than zero' using errcode = '22023';
  end if;
  perform public._repair_check_holder('repair_add', p_holder_id);

  insert into public.repairs (product, fault, quantity, unit, opportunity_id, holder_id, next_step, next_date, added_by)
  values (btrim(p_product), btrim(p_fault), p_quantity, nullif(btrim(coalesce(p_unit, '')), ''), p_opportunity_id,
          p_holder_id, nullif(btrim(coalesce(p_next_step, '')), ''), p_next_date, v_actor)
  returning * into v_row;

  perform public._repair_event(v_row, v_actor, 'added', jsonb_build_object(
    'fault', v_row.fault, 'by_hand', true,
    'holder', (select name from public.employees where id = v_row.holder_id),
    'next_step', v_row.next_step, 'next_date', v_row.next_date));
  perform public._repair_hand_over(v_row, v_actor);
  return v_row.id;
end;
$$;

/** Who has it, the next step and its day, set together. */
create or replace function public.repair_set_next(p_id uuid, p_holder_id uuid, p_next_step text, p_next_date date)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_set_next');
  v_old public.repairs;
  v_row public.repairs;
  v_step text := nullif(btrim(coalesce(p_next_step, '')), '');
begin
  select * into v_old from public.repairs r where r.id = p_id for update;
  if not found then
    raise exception 'repair_set_next: that item doesn''t exist' using errcode = '22023';
  end if;
  if v_old.state <> 'open' then
    raise exception 'repair_set_next: that item is closed; reopen it first' using errcode = '22023';
  end if;
  if (v_old.holder_id, v_old.next_step, v_old.next_date) is not distinct from (p_holder_id, v_step, p_next_date) then
    return;
  end if;
  if v_old.holder_id is distinct from p_holder_id then
    perform public._repair_check_holder('repair_set_next', p_holder_id);
  end if;

  update public.repairs set holder_id = p_holder_id, next_step = v_step, next_date = p_next_date, updated_at = now()
   where id = p_id returning * into v_row;

  perform public._repair_event(v_row, v_actor, 'next_set', jsonb_build_object(
    'holder_from', (select name from public.employees where id = v_old.holder_id),
    'holder_to', (select name from public.employees where id = v_row.holder_id),
    'next_step_from', v_old.next_step, 'next_step_to', v_row.next_step,
    'next_date_from', v_old.next_date, 'next_date_to', v_row.next_date));
  if v_old.holder_id is distinct from v_row.holder_id then
    perform public._repair_hand_over(v_row, v_actor);
  end if;
end;
$$;

create or replace function public.repair_close(p_id uuid, p_state text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_close');
  v_row public.repairs;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_row from public.repairs r where r.id = p_id for update;
  if not found then
    raise exception 'repair_close: that item doesn''t exist' using errcode = '22023';
  end if;
  if v_row.state <> 'open' then
    raise exception 'repair_close: that item is already closed' using errcode = '22023';
  end if;
  if p_state is null or p_state not in ('fixed', 'replaced', 'returned', 'written_off') then
    raise exception 'repair_close: close it as fixed, replaced, returned to supplier or written off' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'repair_close: closing needs one line on what was done' using errcode = '22023';
  end if;

  update public.repairs set state = p_state, closing_note = v_note, closed_by = v_actor, closed_at = now(), updated_at = now()
   where id = p_id returning * into v_row;
  perform public._repair_event(v_row, v_actor, 'closed', jsonb_build_object('state', p_state, 'note', v_note));
end;
$$;

create or replace function public.repair_reopen(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_reopen');
  v_old public.repairs;
  v_row public.repairs;
begin
  select * into v_old from public.repairs r where r.id = p_id for update;
  if not found then
    raise exception 'repair_reopen: that item doesn''t exist' using errcode = '22023';
  end if;
  if v_old.state = 'open' then
    raise exception 'repair_reopen: that item is already open' using errcode = '22023';
  end if;

  update public.repairs set state = 'open', closing_note = null, closed_by = null, closed_at = null, updated_at = now()
   where id = p_id returning * into v_row;
  perform public._repair_event(v_row, v_actor, 'reopened', jsonb_build_object('was', v_old.state, 'note', v_old.closing_note));
end;
$$;

-- 6. Photos --------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('repair-photos', 'repair-photos', false, 20971520,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
on conflict (id) do nothing;

/** The item a stored photo's path names (<item>/<file>), when it is still open. */
create or replace function public._repair_photo_open(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  -- Says only whether an item is open; the storage policies check the caller with repair_can_write().
  select exists (select 1 from public.repairs r where r.id::text = split_part(p_name, '/', 1) and r.state = 'open');
$$;

drop policy if exists repair_photos_select_readers on storage.objects;
create policy repair_photos_select_readers on storage.objects for select to authenticated
  using (bucket_id = 'repair-photos' and public.repair_can_read());
drop policy if exists repair_photos_insert_writers on storage.objects;
create policy repair_photos_insert_writers on storage.objects for insert to authenticated
  with check (bucket_id = 'repair-photos' and public.repair_can_write() and public._repair_photo_open(name));
drop policy if exists repair_photos_delete_uploader on storage.objects;
create policy repair_photos_delete_uploader on storage.objects for delete to authenticated
  using (bucket_id = 'repair-photos' and public.repair_can_write() and public._repair_photo_open(name)
         and owner_id = (select auth.uid())::text);

create or replace function public.repair_add_photo(p_id uuid, p_path text, p_file_name text, p_mime text, p_size bigint)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_add_photo');
  v_row public.repairs;
  v_id uuid;
  v_name text := coalesce(nullif(btrim(coalesce(p_file_name, '')), ''), 'photo');
begin
  select * into v_row from public.repairs r where r.id = p_id for update;
  if not found or v_row.state <> 'open' then
    raise exception 'repair_add_photo: photos go on an open item' using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 or p_size > 20971520 then
    raise exception 'repair_add_photo: a photo is 20 MB or less' using errcode = '22023';
  end if;
  if p_path is null or split_part(p_path, '/', 1) <> p_id::text
     or not exists (select 1 from storage.objects o where o.bucket_id = 'repair-photos' and o.name = p_path) then
    raise exception 'repair_add_photo: that file isn''t stored for this item' using errcode = '22023';
  end if;

  insert into public.repair_photos (repair_id, transmittal_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
  values (p_id, v_row.transmittal_id, p_path, v_name, p_mime, p_size, v_actor)
  returning id into v_id;
  perform public._repair_event(v_row, v_actor, 'photo_added', jsonb_build_object('file', v_name));
  return v_id;
end;
$$;

create or replace function public.repair_remove_photo(p_photo_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := public._repair_writer('repair_remove_photo');
  v_photo public.repair_photos;
  v_row public.repairs;
begin
  select * into v_photo from public.repair_photos p where p.id = p_photo_id for update;
  if not found then
    raise exception 'repair_remove_photo: that photo doesn''t exist' using errcode = '22023';
  end if;
  if v_photo.uploaded_by is distinct from v_actor then
    raise exception 'repair_remove_photo: only the person who added a photo removes it' using errcode = '42501';
  end if;
  select * into v_row from public.repairs r where r.id = v_photo.repair_id;
  if v_row.state <> 'open' then
    raise exception 'repair_remove_photo: that item is closed' using errcode = '22023';
  end if;
  delete from public.repair_photos where id = p_photo_id;
  perform public._repair_event(v_row, v_actor, 'photo_removed', jsonb_build_object('file', v_photo.file_name));
end;
$$;

-- 7. Grants --------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'repair_events_append_only()', 'transmittal_lines_repair()',
    '_repair_employee_can_read(uuid)', '_repair_event(public.repairs, uuid, text, jsonb)',
    '_repair_fault(public.transmittal_lines)', '_repair_writer(text)', '_repair_check_holder(text, uuid)',
    '_repair_hand_over(public.repairs, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;

  -- _repair_photo_open and the two "may I" helpers stay callable: the policies run as the caller.
  foreach f in array array[
    'repair_can_read()', 'repair_can_write()', '_repair_photo_open(text)', 'repair_list()', 'repair_people()',
    'repair_sor_search(text)', 'repairs_for_sor(uuid, text[])',
    'repair_add(text, text, numeric, text, uuid, uuid, text, date)', 'repair_set_next(uuid, uuid, text, date)',
    'repair_close(uuid, text, text)', 'repair_reopen(uuid)', 'repair_add_photo(uuid, text, text, text, bigint)',
    'repair_remove_photo(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- 8. The items already rated NA --------------------------------------------------

with na as (
  select l.*, t.prepared_on,
         -- The first time that stage was rated, else when it was signed.
         least(
           case when l.wh_rating = 'na' then coalesce(
             (select min(e.created_at) from public.pms_handoff_events e
               where e.record_type = 'transmittal' and e.record_id = l.transmittal_id
                 and e.kind = 'rated' and e.detail->>'stage' = 'warehouse_checking'),
             (select s.completed_at from public.transmittal_stages s
               where s.transmittal_id = l.transmittal_id and s.stage = 'warehouse_checking')) end,
           case when l.tech_rating = 'na' then coalesce(
             (select min(e.created_at) from public.pms_handoff_events e
               where e.record_type = 'transmittal' and e.record_id = l.transmittal_id
                 and e.kind = 'rated' and e.detail->>'stage' = 'technical_inspection'),
             (select s.completed_at from public.transmittal_stages s
               where s.transmittal_id = l.transmittal_id and s.stage = 'technical_inspection')) end
         ) as rated_at
    from public.transmittal_lines l
    join public.transmittals t on t.id = l.transmittal_id
   where t.state <> 'cancelled' and (l.wh_rating = 'na' or l.tech_rating = 'na')
), added as (
  insert into public.repairs (
    transmittal_line_id, transmittal_id, ipas_id, opportunity_id, product, quantity, unit, fault, since
  )
  select n.id, n.transmittal_id, n.ipas_id, n.opportunity_id, n.description, n.quantity, n.unit,
         concat_ws(' · ',
           case when n.wh_rating = 'na' then 'Warehouse: ' || btrim(n.wh_remark) end,
           case when n.tech_rating = 'na' then 'Technical: ' || btrim(n.tech_remark) end),
         coalesce(n.rated_at, n.prepared_on)
    from na n
  on conflict (transmittal_line_id) do nothing
  returning id, transmittal_id, fault
)
insert into public.repair_events (repair_id, transmittal_id, kind, detail)
select id, transmittal_id, 'added', jsonb_build_object('fault', fault, 'already_rated', true) from added;

notify pgrst, 'reload schema';
