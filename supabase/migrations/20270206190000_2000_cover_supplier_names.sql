-- #2000 (spec #1994): cover the supplier names of a Canvass until the winners are picked.
--
-- While a Canvass is covered the real values are MOVED out of the columns people can read, into
-- tables nobody can select. The columns hold "Supplier A" and blanks instead, so every reader of them
-- (direct selects and embeds, functions, the supplier page, history, the yearly record) gets the
-- letter with no rule of its own (ADR 0065). Only canvass_covered_own() gives a value back, and only
-- to the person who added that supplier. Uncovering moves everything back.

alter table public.request_canvasses add column if not exists covered boolean not null default false;
alter table public.request_canvasses add column if not exists names_revealed_at timestamptz;
alter table public.request_canvasses add column if not exists first_winner_at timestamptz;

-- ── Where the real values wait ──────────────────────────────────────────

create table if not exists public.request_canvass_covered_suppliers (
  supplier_id      uuid primary key references public.request_canvass_suppliers (id) on delete cascade deferrable initially deferred,
  canvass_id       uuid not null references public.request_canvasses (id) on delete cascade,
  letter_no        integer not null,
  supplier_name    text,
  odoo_supplier_id integer,
  sort_order       integer
);

create table if not exists public.request_canvass_covered_offers (
  quote_id    uuid primary key references public.request_canvass_quotes (id) on delete cascade deferrable initially deferred,
  source_link text,
  brochure    jsonb not null default '[]'::jsonb
);

create table if not exists public.request_canvass_covered_files (
  canvass_id  uuid primary key references public.request_canvasses (id) on delete cascade,
  attachments jsonb not null
);

create table if not exists public.request_canvass_covered_lines (
  message_id uuid primary key references public.purchase_request_messages (id) on delete cascade,
  canvass_id uuid not null references public.request_canvasses (id) on delete cascade,
  content    text not null,
  metadata   jsonb
);

-- The last winner of a line that was cleared after the names showed, so picking another still asks why.
create table if not exists public.request_canvass_cleared_winners (
  item_id     uuid primary key references public.purchase_request_items (id) on delete cascade,
  supplier_id uuid not null,
  reason      text
);

do $$
declare
  t text;
begin
  foreach t in array array['request_canvass_covered_suppliers', 'request_canvass_covered_offers',
                           'request_canvass_covered_files', 'request_canvass_covered_lines',
                           'request_canvass_cleared_winners'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- A Canvass that already has a winner is past "before the first winner".
update public.request_canvasses c
   set first_winner_at = w.at
  from (select i.request_id, min(win.chosen_at) as at
          from public.request_canvass_winners win
          join public.purchase_request_items i on i.id = win.item_id
         group by i.request_id) w
 where w.request_id = c.request_id and c.first_winner_at is null;

-- ── Small helpers ───────────────────────────────────────────────────────

create or replace function public._canvass_letter(p_no integer)
returns text language sql immutable set search_path = public as $$
  select 'Supplier ' || case when p_no <= 26 then chr(64 + p_no)
                             else chr(64 + (p_no - 1) / 26) || chr(65 + (p_no - 1) % 26) end
$$;

-- Set while this migration's own functions move values; the guards below stand aside for it.
create or replace function public._canvass_moving()
returns boolean language sql stable set search_path = public as $$
  select coalesce(current_setting('canvass.cover_move', true), '') = 'on'
$$;

create or replace function public._canvass_is_covered(p_canvass_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the cover triggers and functions).
  select coalesce((select c.covered from public.request_canvasses c where c.id = p_canvass_id), false)
$$;

revoke all on function public._canvass_letter(integer) from public, anon, authenticated;
revoke all on function public._canvass_moving() from public, anon, authenticated;
revoke all on function public._canvass_is_covered(uuid) from public, anon, authenticated;

-- ── Guards: what may be written while covered ───────────────────────────

-- The flag and its two stamps are written only by the functions here, and the working sheet's files
-- (which name the suppliers) stay shut while covered.
create or replace function public.request_canvasses_cover_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public._canvass_moving() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.covered := false;
    new.names_revealed_at := null;
    new.first_winner_at := null;
    return new;
  end if;
  if (new.covered, new.names_revealed_at, new.first_winner_at)
     is distinct from (old.covered, old.names_revealed_at, old.first_winner_at) then
    raise exception 'Names are covered and shown from the Canvass''s own button.' using errcode = '42501';
  end if;
  if old.covered and new.attachments is distinct from old.attachments then
    raise exception 'The files are closed while the supplier names are covered.' using errcode = '42501';
  end if;
  return new;
end
$$;

create or replace function public.request_canvass_suppliers_cover()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_me     uuid := public.get_employee_id();
  v_secret public.request_canvass_covered_suppliers;
  v_no     integer;
begin
  if public._canvass_moving() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.canvass_id <> old.canvass_id
     and (public._canvass_is_covered(old.canvass_id) or public._canvass_is_covered(new.canvass_id)) then
    raise exception 'A supplier stays on its Canvass.' using errcode = '42501';
  end if;
  -- A blank name is left for the table's own rules to refuse.
  if not public._canvass_is_covered(new.canvass_id) or nullif(btrim(new.supplier_name), '') is null then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.supplier_name is not distinct from old.supplier_name
       and new.odoo_supplier_id is not distinct from old.odoo_supplier_id then
      return new;
    end if;
    select * into v_secret from public.request_canvass_covered_suppliers where supplier_id = old.id;
    if auth.uid() is not null and (v_me is null or old.created_by is distinct from v_me) then
      raise exception 'Only the person who added this supplier can change who it is while names are covered.'
        using errcode = '42501';
    end if;
  end if;

  -- Said only about the caller's own names, so it gives away nobody else's.
  if exists (
    select 1 from public.request_canvass_covered_suppliers c
      join public.request_canvass_suppliers s on s.id = c.supplier_id
     where c.canvass_id = new.canvass_id and s.id <> new.id and s.created_by = v_me
       and lower(btrim(c.supplier_name)) = lower(btrim(new.supplier_name))
  ) then
    raise exception 'That supplier is already on this Canvass.' using errcode = '23505';
  end if;

  if tg_op = 'UPDATE' then
    update public.request_canvass_covered_suppliers
       set supplier_name = case when new.supplier_name is distinct from old.supplier_name then new.supplier_name else supplier_name end,
           odoo_supplier_id = case when new.supplier_name is distinct from old.supplier_name then new.odoo_supplier_id
                                   else coalesce(new.odoo_supplier_id, odoo_supplier_id) end
     where supplier_id = old.id;
    new.supplier_name := old.supplier_name;
    new.odoo_supplier_id := old.odoo_supplier_id;
  else
    perform pg_advisory_xact_lock(hashtext('canvass_cover:' || new.canvass_id::text));
    select coalesce(max(letter_no), 0) + 1 into v_no
      from public.request_canvass_covered_suppliers where canvass_id = new.canvass_id;
    insert into public.request_canvass_covered_suppliers
      (supplier_id, canvass_id, letter_no, supplier_name, odoo_supplier_id, sort_order)
    values (new.id, new.canvass_id, v_no, new.supplier_name, new.odoo_supplier_id, new.sort_order);
    new.supplier_name := public._canvass_letter(v_no);
    new.odoo_supplier_id := null;
    new.sort_order := v_no;
  end if;
  return new;
end
$$;

create or replace function public.request_canvass_quotes_cover()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_link  boolean;
  v_files boolean;
  v_quote uuid;
  v_owner uuid;
begin
  if public._canvass_moving() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.canvass_id <> old.canvass_id
     and (public._canvass_is_covered(old.canvass_id) or public._canvass_is_covered(new.canvass_id)) then
    raise exception 'A quote stays on its Canvass.' using errcode = '42501';
  end if;
  if not public._canvass_is_covered(new.canvass_id) then
    return new;
  end if;
  v_link := nullif(btrim(coalesce(new.source_link, '')), '') is not null;
  v_files := coalesce(new.brochure, '[]'::jsonb) <> '[]'::jsonb;
  if not v_link and not v_files then
    new.source_link := null;
    return new;
  end if;

  select s.created_by into v_owner from public.request_canvass_suppliers s where s.id = new.supplier_id;
  if auth.uid() is not null and (public.get_employee_id() is null or v_owner is distinct from public.get_employee_id()) then
    raise exception 'Only the person who added this supplier can give its link and files while names are covered.'
      using errcode = '42501';
  end if;

  -- An upsert comes here before it knows the quote is already there.
  select q.id into v_quote from public.request_canvass_quotes q
   where q.supplier_id = new.supplier_id and q.item_id = new.item_id;
  insert into public.request_canvass_covered_offers (quote_id, source_link, brochure)
  values (coalesce(v_quote, new.id), case when v_link then new.source_link end, coalesce(new.brochure, '[]'::jsonb))
  on conflict (quote_id) do update set
    source_link = case when v_link then excluded.source_link else request_canvass_covered_offers.source_link end,
    brochure    = case when v_files then excluded.brochure else request_canvass_covered_offers.brochure end;

  new.source_link := null;
  new.brochure := '[]'::jsonb;
  return new;
end
$$;

-- Taking a link or the last file off cannot be seen in the column (it is blank either way), so
-- canvass_save_quote says it here.
create or replace function public.canvass_covered_offer_clear(p_quote_id uuid, p_quote jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.request_canvass_covered_offers o
     set source_link = case when p_quote ? 'source_link' and nullif(btrim(coalesce(p_quote ->> 'source_link', '')), '') is null
                            then null else o.source_link end,
         brochure = case when p_quote ? 'brochure' and coalesce(p_quote -> 'brochure', '[]'::jsonb) in ('[]'::jsonb, 'null'::jsonb)
                         then '[]'::jsonb else o.brochure end
    from public.request_canvass_quotes q
    join public.request_canvass_suppliers s on s.id = q.supplier_id
   where o.quote_id = p_quote_id and q.id = o.quote_id
     and s.created_by = public.get_employee_id()
     and public.canvass_can_write() and public.canvass_can_read(q.canvass_id);
end
$$;
revoke all on function public.canvass_covered_offer_clear(uuid, jsonb) from public, anon;
grant execute on function public.canvass_covered_offer_clear(uuid, jsonb) to authenticated;

drop trigger if exists trg_request_canvasses_cover_guard on public.request_canvasses;
create trigger trg_request_canvasses_cover_guard before insert or update on public.request_canvasses
  for each row execute function public.request_canvasses_cover_guard();
drop trigger if exists trg_request_canvass_suppliers_cover on public.request_canvass_suppliers;
create trigger trg_request_canvass_suppliers_cover before insert or update on public.request_canvass_suppliers
  for each row execute function public.request_canvass_suppliers_cover();
drop trigger if exists trg_request_canvass_quotes_cover on public.request_canvass_quotes;
create trigger trg_request_canvass_quotes_cover before insert or update on public.request_canvass_quotes
  for each row execute function public.request_canvass_quotes_cover();

-- ── Covering and uncovering ─────────────────────────────────────────────

create or replace function public._canvass_cover(p_canvass_id uuid)
returns void language plpgsql security definer set search_path = public as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = canvass_set_cover).
declare
  v_canvass public.request_canvasses;
  v_line    record;
  v_name    record;
  v_content text;
  v_meta    jsonb;
  v_key     text;
  v_value   text;
  v_no      integer;
begin
  select * into v_canvass from public.request_canvasses where id = p_canvass_id for update;
  perform set_config('canvass.cover_move', 'on', true);

  -- A supplier covered before keeps its letter; the rest are shuffled after them.
  select coalesce(max(c.letter_no), 0) into v_no
    from public.request_canvass_covered_suppliers c where c.canvass_id = p_canvass_id;
  insert into public.request_canvass_covered_suppliers (supplier_id, canvass_id, letter_no)
  select s.id, p_canvass_id, v_no + (row_number() over (order by gen_random_uuid()))::integer
    from public.request_canvass_suppliers s
   where s.canvass_id = p_canvass_id
     and not exists (select 1 from public.request_canvass_covered_suppliers c where c.supplier_id = s.id);
  update public.request_canvass_covered_suppliers c
     set supplier_name = s.supplier_name, odoo_supplier_id = s.odoo_supplier_id, sort_order = s.sort_order
    from public.request_canvass_suppliers s
   where s.id = c.supplier_id and c.canvass_id = p_canvass_id;

  -- History lines already written that name a supplier say the letter until the names show.
  for v_line in
    select m.id, m.content, m.metadata from public.purchase_request_messages m
     where m.request_id = v_canvass.request_id
       and m.metadata ->> 'event' in ('canvass_lead_time', 'canvass_backup', 'canvass_cover')
  loop
    v_content := v_line.content;
    v_meta := v_line.metadata;
    if v_meta ->> 'event' = 'canvass_cover' then
      v_content := v_canvass.number || ': supplier names were shown before.';
    else
      if v_meta ->> 'event' = 'canvass_lead_time' then
        -- By id, so a line from before a rename says the letter too.
        v_content := regexp_replace(v_content, '(lead time of ).*?( (is|changed from) )',
          '\1' || coalesce((select public._canvass_letter(c.letter_no) from public.request_canvass_covered_suppliers c
                             where c.supplier_id::text = v_meta ->> 'supplier_id'), 'a supplier') || '\2');
      end if;
      for v_name in
        select c.supplier_name as name, public._canvass_letter(c.letter_no) as letter
          from public.request_canvass_covered_suppliers c
         where c.canvass_id = p_canvass_id and c.supplier_name is not null
         order by length(c.supplier_name) desc
      loop
        v_content := replace(v_content, v_name.name, v_name.letter);
      end loop;
      foreach v_key in array array['from', 'to'] loop
        v_value := v_meta ->> v_key;
        if v_meta ->> 'event' = 'canvass_backup' and v_value is not null then
          v_value := coalesce((select public._canvass_letter(c.letter_no) from public.request_canvass_covered_suppliers c
                                where c.canvass_id = p_canvass_id and c.supplier_name = v_value), 'a supplier');
          -- A supplier since removed or renamed.
          if v_value = 'a supplier' then
            v_content := replace(v_content, v_meta ->> v_key, v_value);
          end if;
          v_meta := jsonb_set(v_meta, array[v_key], to_jsonb(v_value));
        end if;
      end loop;
    end if;
    if v_content is distinct from v_line.content or v_meta is distinct from v_line.metadata then
      insert into public.request_canvass_covered_lines (message_id, canvass_id, content, metadata)
      values (v_line.id, p_canvass_id, v_line.content, v_line.metadata);
      update public.purchase_request_messages set content = v_content, metadata = v_meta where id = v_line.id;
    end if;
  end loop;

  insert into public.request_canvass_covered_offers (quote_id, source_link, brochure)
  select q.id, q.source_link, q.brochure from public.request_canvass_quotes q
   where q.canvass_id = p_canvass_id and (q.source_link is not null or q.brochure <> '[]'::jsonb)
  on conflict (quote_id) do update set source_link = excluded.source_link, brochure = excluded.brochure;
  update public.request_canvass_quotes set source_link = null, brochure = '[]'::jsonb
   where canvass_id = p_canvass_id and (source_link is not null or brochure <> '[]'::jsonb);

  if v_canvass.attachments <> '[]'::jsonb then
    insert into public.request_canvass_covered_files (canvass_id, attachments)
    values (p_canvass_id, v_canvass.attachments)
    on conflict (canvass_id) do update set attachments = excluded.attachments;
  end if;

  -- Two passes: a typed name may itself read like a letter. The columns stand in letter order, so
  -- their order says nothing about who was typed first.
  update public.request_canvass_suppliers set supplier_name = 'covering ' || id::text, odoo_supplier_id = null
   where canvass_id = p_canvass_id;
  update public.request_canvass_suppliers s
     set supplier_name = public._canvass_letter(c.letter_no), sort_order = c.letter_no
    from public.request_canvass_covered_suppliers c
   where c.supplier_id = s.id and s.canvass_id = p_canvass_id;

  update public.request_canvasses set covered = true, attachments = '[]'::jsonb where id = p_canvass_id;
  perform set_config('canvass.cover_move', '', true);
end
$$;

-- Moves everything back and writes the history line, which says which letter was who.
create or replace function public._canvass_uncover(p_canvass_id uuid, p_by_winners boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_canvass public.request_canvasses;
  v_actor   uuid := public.get_employee_id();
  v_row     record;
  v_name    text;
  v_n       integer;
  v_key     text;
  v_supplier uuid;
begin
  select * into v_canvass from public.request_canvasses where id = p_canvass_id for update;
  if v_canvass.id is null or not v_canvass.covered then
    return;
  end if;
  select string_agg(public._canvass_letter(c.letter_no) || ' is ' || c.supplier_name, ', ' order by c.letter_no)
    into v_key
    from public.request_canvass_covered_suppliers c
    join public.request_canvass_suppliers s on s.id = c.supplier_id
   where c.canvass_id = p_canvass_id;

  perform set_config('canvass.cover_move', 'on', true);
  update public.request_canvass_suppliers set supplier_name = 'covering ' || id::text where canvass_id = p_canvass_id;
  for v_row in
    select c.* from public.request_canvass_covered_suppliers c
      join public.request_canvass_suppliers s on s.id = c.supplier_id
     where c.canvass_id = p_canvass_id order by c.letter_no
  loop
    -- Someone who couldn't see a name may have added it again.
    v_name := v_row.supplier_name;
    v_n := 1;
    while exists (select 1 from public.request_canvass_suppliers s
                   where s.canvass_id = p_canvass_id and lower(btrim(s.supplier_name)) = lower(btrim(v_name))) loop
      v_n := v_n + 1;
      v_name := v_row.supplier_name || ' (' || v_n || ')';
    end loop;
    update public.request_canvass_suppliers
       set supplier_name = v_name, odoo_supplier_id = v_row.odoo_supplier_id, sort_order = v_row.sort_order
     where id = v_row.supplier_id;
  end loop;

  update public.request_canvass_quotes q
     set source_link = o.source_link, brochure = o.brochure
    from public.request_canvass_covered_offers o
   where o.quote_id = q.id and q.canvass_id = p_canvass_id;
  delete from public.request_canvass_covered_offers o
   using public.request_canvass_quotes q where q.id = o.quote_id and q.canvass_id = p_canvass_id;

  update public.purchase_request_messages m
     set content = l.content, metadata = l.metadata
    from public.request_canvass_covered_lines l
   where l.message_id = m.id and l.canvass_id = p_canvass_id;
  delete from public.request_canvass_covered_lines where canvass_id = p_canvass_id;

  update public.request_canvasses c
     set covered = false,
         names_revealed_at = case when p_by_winners then now() else c.names_revealed_at end,
         attachments = coalesce((select f.attachments from public.request_canvass_covered_files f where f.canvass_id = c.id), c.attachments)
   where c.id = p_canvass_id;
  delete from public.request_canvass_covered_files where canvass_id = p_canvass_id;
  perform set_config('canvass.cover_move', '', true);

  -- The winners' files can reach their Components now. Only for someone who may write the Canvass.
  if public.canvass_can_write() then
    for v_supplier in select s.id from public.request_canvass_suppliers s where s.canvass_id = p_canvass_id order by s.id loop
      perform public._canvass_refill_winners(v_supplier);
    end loop;
  end if;

  if v_actor is not null then
    perform public._purchase_request_post_event(
      v_canvass.request_id,
      v_actor,
      case when p_by_winners
        then format('%s: every line has a winner, so the supplier names are shown.', v_canvass.number)
        else format('%s: supplier names shown before every line had a winner.', v_canvass.number)
      end || coalesce(' ' || v_key || '.', ''),
      jsonb_build_object('event', 'canvass_cover', 'covered', false, 'by_winners', p_by_winners)
    );
  end if;
end
$$;

revoke all on function public._canvass_cover(uuid) from public, anon, authenticated;
revoke all on function public._canvass_uncover(uuid, boolean) from public, anon, authenticated;

create or replace function public.canvass_set_cover(p_canvass_id uuid, p_covered boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_actor   uuid := public.get_employee_id();
  v_canvass public.request_canvasses;
begin
  if v_actor is null then
    raise exception 'canvass_set_cover: sign in first' using errcode = '42501';
  end if;
  if p_covered is null then
    raise exception 'canvass_set_cover: say on or off' using errcode = '22023';
  end if;
  select * into v_canvass from public.request_canvasses where id = p_canvass_id for update;
  if v_canvass.id is null then
    raise exception 'canvass_set_cover: not found' using errcode = 'P0002';
  end if;
  if not (public.canvass_can_write() and public.canvass_can_read(p_canvass_id)) then
    raise exception 'Only Purchasing covers and shows the supplier names.' using errcode = '42501';
  end if;
  if v_canvass.covered = p_covered then
    return jsonb_build_object('canvass_id', p_canvass_id, 'covered', p_covered);
  end if;

  perform pg_advisory_xact_lock(hashtext('canvass_cover:' || p_canvass_id::text));
  if p_covered then
    if v_canvass.first_winner_at is not null then
      raise exception 'Names can only be covered before the first winner is picked.' using errcode = '22023';
    end if;
    perform public._canvass_cover(p_canvass_id);
    perform public._purchase_request_post_event(
      v_canvass.request_id, v_actor,
      format('%s: supplier names covered until every line has a winner.', v_canvass.number),
      jsonb_build_object('event', 'canvass_cover', 'covered', true)
    );
  else
    perform public._canvass_uncover(p_canvass_id, false);
  end if;
  return jsonb_build_object('canvass_id', p_canvass_id, 'covered', p_covered);
end
$$;
revoke all on function public.canvass_set_cover(uuid, boolean) from public, anon;
grant execute on function public.canvass_set_cover(uuid, boolean) to authenticated;

-- The values of the suppliers the CALLER added, and nobody else's. Super Admins get no more.
create or replace function public.canvass_covered_own(p_canvass_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with mine as (
    select c.supplier_id, c.supplier_name, c.odoo_supplier_id, public._canvass_letter(c.letter_no) as letter
      from public.request_canvass_covered_suppliers c
      join public.request_canvass_suppliers s on s.id = c.supplier_id
     where c.canvass_id = p_canvass_id
       and public._canvass_is_covered(p_canvass_id)
       and public.canvass_can_read(p_canvass_id)
       and s.created_by = public.get_employee_id()
  )
  select jsonb_build_object(
    'suppliers', coalesce((select jsonb_agg(to_jsonb(m)) from mine m), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object('quote_id', o.quote_id, 'source_link', o.source_link, 'brochure', o.brochure))
        from public.request_canvass_covered_offers o
        join public.request_canvass_quotes q on q.id = o.quote_id
        join mine m on m.supplier_id = q.supplier_id), '[]'::jsonb)
  )
$$;
revoke all on function public.canvass_covered_own(uuid) from public, anon;
grant execute on function public.canvass_covered_own(uuid) to authenticated;

-- ── Every line has a winner ─────────────────────────────────────────────

-- Deferred, so a pick of many lines at once is judged when all of them are in.
create or replace function public.request_canvass_reveal_when_done()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_item    uuid;
  v_request uuid;
  v_canvass uuid;
begin
  if tg_table_name = 'request_canvass_winners' then
    v_item := new.item_id;
    select i.request_id into v_request from public.purchase_request_items i where i.id = v_item;
  else
    v_request := case when tg_op = 'DELETE' then old.request_id else new.request_id end;
  end if;
  select c.id into v_canvass from public.request_canvasses c where c.request_id = v_request and c.covered;
  if v_canvass is null then
    return null;
  end if;
  -- A line can have a winner unless it is cancelled, cannot be sourced, or is bought and locked.
  if exists (
       select 1 from public.request_canvass_winners w
         join public.purchase_request_items i on i.id = w.item_id
        where i.request_id = v_request and i.status <> 'cancelled')
     and not exists (
       select 1 from public.purchase_request_items i
        where i.request_id = v_request
          and i.status not in ('cancelled', 'cannot_source')
          and not public.canvass_item_is_locked(i.id)
          and not exists (select 1 from public.request_canvass_winners w where w.item_id = i.id))
  then
    perform public._canvass_uncover(v_canvass, true);
  end if;
  return null;
end
$$;

drop trigger if exists trg_request_canvass_winners_zz_reveal on public.request_canvass_winners;
create constraint trigger trg_request_canvass_winners_zz_reveal after insert or update on public.request_canvass_winners
  deferrable initially deferred for each row execute function public.request_canvass_reveal_when_done();
drop trigger if exists trg_purchase_request_items_zz_canvass_reveal on public.purchase_request_items;
create constraint trigger trg_purchase_request_items_zz_canvass_reveal after update or delete on public.purchase_request_items
  deferrable initially deferred for each row execute function public.request_canvass_reveal_when_done();

-- ── Winners: the first one, and a change after the names showed ─────────

create or replace function public.request_canvass_winners_change_reason()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_item    public.purchase_request_items;
  v_canvass public.request_canvasses;
  v_before_supplier uuid;
  v_before_reason   text;
begin
  select * into v_item from public.purchase_request_items
   where id = case when tg_op = 'DELETE' then old.item_id else new.item_id end;
  if v_item.id is null then
    return coalesce(new, old);
  end if;
  select * into v_canvass from public.request_canvasses where request_id = v_item.request_id;
  if v_canvass.id is null or v_canvass.names_revealed_at is null then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    insert into public.request_canvass_cleared_winners (item_id, supplier_id, reason)
    values (old.item_id, old.supplier_id, old.reason)
    on conflict (item_id) do update set supplier_id = excluded.supplier_id, reason = excluded.reason;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    v_before_supplier := old.supplier_id;
    v_before_reason := old.reason;
  elsif not exists (select 1 from public.request_canvass_winners w where w.item_id = new.item_id) then
    select c.supplier_id, c.reason into v_before_supplier, v_before_reason
      from public.request_canvass_cleared_winners c where c.item_id = new.item_id;
  end if;
  if v_before_supplier is null or v_before_supplier = new.supplier_id then
    return new;
  end if;
  if lower(btrim(coalesce(new.reason, ''))) in ('', lower(btrim(coalesce(v_before_reason, '')))) then
    raise exception 'The supplier names were already shown. Give a new reason for changing the winner.'
      using errcode = '22023';
  end if;
  if public.get_employee_id() is not null then
    perform public._purchase_request_post_event(
      v_item.request_id, public.get_employee_id(),
      format('%s: winner changed from %s to %s. %s', v_item.name,
        coalesce((select supplier_name from public.request_canvass_suppliers where id = v_before_supplier), 'a removed supplier'),
        (select supplier_name from public.request_canvass_suppliers where id = new.supplier_id),
        btrim(new.reason)),
      jsonb_build_object('event', 'canvass_winner_changed', 'item_id', v_item.id)
    );
  end if;
  delete from public.request_canvass_cleared_winners where item_id = new.item_id;
  return new;
end
$$;

create or replace function public.request_canvass_winners_first()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('canvass.cover_move', 'on', true);
  update public.request_canvasses c set first_winner_at = now()
    from public.purchase_request_items i
   where i.id = new.item_id and c.request_id = i.request_id and c.first_winner_at is null;
  perform set_config('canvass.cover_move', '', true);
  return null;
end
$$;

drop trigger if exists trg_request_canvass_winners_reason_change on public.request_canvass_winners;
create trigger trg_request_canvass_winners_reason_change before insert or update or delete on public.request_canvass_winners
  for each row execute function public.request_canvass_winners_change_reason();
drop trigger if exists trg_request_canvass_winners_first on public.request_canvass_winners;
create trigger trg_request_canvass_winners_first after insert on public.request_canvass_winners
  for each row execute function public.request_canvass_winners_first();

do $$
declare
  f text;
begin
  foreach f in array array['request_canvasses_cover_guard', 'request_canvass_suppliers_cover', 'request_canvass_quotes_cover',
                           'request_canvass_reveal_when_done', 'request_canvass_winners_change_reason', 'request_canvass_winners_first'] loop
    execute format('revoke all on function public.%I() from public, anon, authenticated', f);
  end loop;
end $$;

-- ── Functions replaced (newest definitions, with the covered rule added) ─

CREATE OR REPLACE FUNCTION public.canvass_save_quote(p_supplier_id uuid, p_item_id uuid, p_quote jsonb, p_price jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_canvass uuid;
  v_quote   public.request_canvass_quotes;
  v_status  text;
begin
  p_quote := coalesce(p_quote, '{}'::jsonb);
  p_price := coalesce(p_price, '{}'::jsonb);

  select s.canvass_id into v_canvass from public.request_canvass_suppliers s where s.id = p_supplier_id;
  if v_canvass is null then
    raise exception 'canvass_save_quote: that supplier is not on a Canvass you can see' using errcode = 'P0002';
  end if;

  select i.status into v_status from public.purchase_request_items i where i.id = p_item_id;
  if v_status in ('cancelled', 'cannot_source') then
    raise exception 'This line is %, so it can''t take a quote.',
      case v_status when 'cancelled' then 'Cancelled' else 'Cannot source' end
      using errcode = '22023';
  end if;

  insert into public.request_canvass_quotes (
    canvass_id, supplier_id, item_id, brand, description, source_link, brochure, remarks, created_by
  ) values (
    v_canvass, p_supplier_id, p_item_id,
    p_quote ->> 'brand',
    p_quote ->> 'description',
    p_quote ->> 'source_link',
    case when jsonb_typeof(p_quote -> 'brochure') = 'array' then p_quote -> 'brochure' else '[]'::jsonb end,
    p_quote ->> 'remarks',
    public.get_employee_id()
  )
  on conflict (supplier_id, item_id) do update set
    brand       = case when p_quote ? 'brand' then excluded.brand else request_canvass_quotes.brand end,
    description = case when p_quote ? 'description' then excluded.description else request_canvass_quotes.description end,
    source_link = case when p_quote ? 'source_link' then excluded.source_link else request_canvass_quotes.source_link end,
    brochure    = case when p_quote ? 'brochure' then excluded.brochure else request_canvass_quotes.brochure end,
    remarks     = case when p_quote ? 'remarks' then excluded.remarks else request_canvass_quotes.remarks end
  returning * into v_quote;

  -- (#2000) A link or file taken off a covered Canvass. Does nothing on any other.
  perform public.canvass_covered_offer_clear(v_quote.id, p_quote);

  -- The price row is money: the table refuses a caller who may not read it, so only a money
  -- reader writes it.
  if public.canvass_can_read_money(v_canvass) then
    insert into public.request_canvass_quote_prices (quote_id, unit_price)
    values (v_quote.id, nullif(p_price ->> 'unit_price', '')::numeric)
    on conflict (quote_id) do update set
      unit_price = case when p_price ? 'unit_price' then excluded.unit_price else request_canvass_quote_prices.unit_price end;
  end if;

  return to_jsonb(v_quote);
end
$function$;

CREATE OR REPLACE FUNCTION public.request_canvass_quotes_guard_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item uuid := case when tg_op = 'DELETE' then old.item_id else new.item_id end;
begin
  if public._canvass_moving() -- (#2000) covering moves links and files
     or not public.canvass_lock_applies()
     or not exists (select 1 from public.purchase_request_items where id = v_item)
     or not public.canvass_item_is_locked(v_item) then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' and exists (
    select 1 from public.request_canvass_quotes q where q.supplier_id = new.supplier_id and q.item_id = new.item_id
  ) then
    -- An upsert onto a quote already there is judged when it updates.
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.brand, new.description, new.source_link, new.remarks, new.supplier_id, new.item_id, new.canvass_id)
        is not distinct from (old.brand, old.description, old.source_link, old.remarks, old.supplier_id, old.item_id, old.canvass_id) then
    -- Only the brochure moved: attachments stay open on a locked line.
    return new;
  end if;

  raise exception 'This line is Purchased, so its quotes, prices, winner and reason can''t change. A Super Admin can unlock it.'
    using errcode = '55000';
end
$function$;

CREATE OR REPLACE FUNCTION public.request_canvass_quotes_refill_winner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public._canvass_moving() and (new.description is distinct from old.description or new.brochure is distinct from old.brochure) then
    perform public._canvass_refill_winners(new.supplier_id, new.item_id);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public._supplier_canvass_rows(p_supplier integer)
 RETURNS SETOF request_canvass_suppliers
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select s.* from public.request_canvass_suppliers s
   where s.odoo_supplier_id = p_supplier
     and not public._canvass_is_covered(s.canvass_id)
  union all
  select s.* from public.supplier_name_links l
    join public.request_canvass_suppliers s
      on s.odoo_supplier_id is null and public._supplier_name_key(s.supplier_name) = l.name_key
   where l.odoo_supplier_id = p_supplier
     and not public._canvass_is_covered(s.canvass_id)
$function$;

CREATE OR REPLACE FUNCTION public.canvass_supplier_links(p_canvass_id uuid)
 RETURNS TABLE(supplier_id uuid, odoo_supplier_id integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.id, coalesce(s.odoo_supplier_id, l.odoo_supplier_id)
    from public.request_canvass_suppliers s
    left join public.supplier_name_links l
      on s.odoo_supplier_id is null and l.name_key = public._supplier_name_key(s.supplier_name)
   where s.canvass_id = p_canvass_id
     -- The caller: an active employee who may read this Canvass.
     and exists (select 1 from public.employees e where e.id = public.get_employee_id() and e.is_deleted is not true)
     and public.canvass_can_read(p_canvass_id)
     and not public._canvass_is_covered(p_canvass_id)
$function$;

CREATE OR REPLACE FUNCTION public.supplier_name_link(p_name text, p_supplier integer, p_supplier_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_key text := public._supplier_name_key(p_name);
  v_name text := left(btrim(coalesce(p_supplier_name, '')), 200);
  v_typed text;
  v_old public.supplier_name_links;
begin
  if v_actor is null or not public.canvass_can_write() then
    raise exception 'supplier_name_link: only Purchasing links a supplier' using errcode = '42501';
  end if;
  if p_supplier is null or p_supplier < 1 or v_name = '' then
    raise exception 'supplier_name_link: pick a supplier from Odoo' using errcode = '22023';
  end if;
  select btrim(s.supplier_name) into v_typed
    from public.request_canvass_suppliers s
   where s.odoo_supplier_id is null
     and public._supplier_name_key(s.supplier_name) = v_key
     and public.canvass_can_read(s.canvass_id)
     and not public._canvass_is_covered(s.canvass_id)
   order by s.created_at desc
   limit 1;
  if v_typed is null then
    raise exception 'supplier_name_link: no typed supplier of that name' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('supplier_name_link:' || v_key));
  select * into v_old from public.supplier_name_links where name_key = v_key;
  if v_old.odoo_supplier_id = p_supplier then
    return;
  end if;

  insert into public.supplier_name_links (name_key, typed_name, odoo_supplier_id, odoo_supplier_name, linked_by)
  values (v_key, v_typed, p_supplier, v_name, v_actor)
  on conflict (name_key) do update
    set typed_name = excluded.typed_name, odoo_supplier_id = excluded.odoo_supplier_id,
        odoo_supplier_name = excluded.odoo_supplier_name, linked_by = excluded.linked_by, linked_at = now();

  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (
    v_actor, 'SUPPLIER', p_supplier::text,
    case when v_old.name_key is null
      then format('Linked the typed supplier name "%s" to the Odoo supplier %s', v_typed, v_name)
      else format('Moved the typed supplier name "%s" from the Odoo supplier %s to %s', v_typed, v_old.odoo_supplier_name, v_name)
    end,
    'SYSTEM',
    jsonb_build_object('typed_name', v_typed, 'from', v_old.odoo_supplier_id, 'to', p_supplier)
  );
end
$function$;
