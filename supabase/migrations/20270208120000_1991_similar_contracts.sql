-- #1991 (spec #1989): similar finished contracts on the Bid Decision.
--
-- Up to five SORs we won and finished that look like this bid, each with why, how long it took against its
-- deadline, and what came back or was missing. It informs only.
--
--   * Only SORs the caller may open are listed, and only their amounts are sent where they see the value. Neither
--     "similar size" nor the order uses an amount the caller does not see.
--   * "Similar" is: the same client record, the same Odoo product, or words shared by the product names and titles.
--     The same Sale Type and a contract value of about the same size (half to double) add to it, never alone.
--   * costing_bid_similar_events is what people changed for this bid ("Not similar", added by hand, and the undo of
--     both). It is the history and the current state: the newest line per SOR counts. It is read only through the
--     function, so a line about an SOR the caller may not open is never sent.
--
-- Safe to run twice.

create table if not exists public.costing_bid_similar_events (
  id             uuid primary key default gen_random_uuid(),
  matrix_id      uuid not null references public.costing_matrices (id) on delete cascade,
  opportunity_id uuid not null references public.sales_opportunities (id) on delete cascade,
  action         text not null,
  actor_id       uuid references public.employees (id) on delete set null,
  created_at     timestamptz not null default clock_timestamp(),

  constraint costing_bid_similar_events_action_chk check (action in ('hidden', 'shown', 'added', 'removed'))
);

comment on table public.costing_bid_similar_events is
  '#1991: "Not similar" and "added by hand" on one bid, and their undo. The newest line per SOR is what holds.';

create index if not exists costing_bid_similar_events_matrix_idx
  on public.costing_bid_similar_events (matrix_id, opportunity_id, created_at);

alter table public.costing_bid_similar_events enable row level security;
revoke all on public.costing_bid_similar_events from public, anon, authenticated;

-- So that looking through thousands of SORs stays quick.
create index if not exists sales_opportunity_items_product_idx
  on public.sales_opportunity_items (odoo_product_id) where odoo_product_id is not null;
create index if not exists sales_opportunity_items_words_idx
  on public.sales_opportunity_items using gin (to_tsvector('simple'::regconfig, product_name));
create index if not exists sales_opportunities_title_words_idx
  on public.sales_opportunities using gin (to_tsvector('simple'::regconfig, project_title));
create index if not exists costing_tender_lines_product_idx
  on public.costing_tender_lines (odoo_product_id) where odoo_product_id is not null;
create index if not exists costing_components_product_idx
  on public.costing_components (odoo_product_id) where odoo_product_id is not null;

-- ---------------------------------------------------------------------------
-- The words of a product name or title that can say what kind of thing it is.
-- ---------------------------------------------------------------------------

create or replace function public._similar_words(p_text text)
returns table (word text)
language sql
immutable
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (it only splits text).
  select distinct case when length(w) > 4 and w like '%s' and w not like '%ss' then left(w, -1) else w end
    from regexp_split_to_table(lower(coalesce(p_text, '')), '[^a-z0-9]+') w
   where length(w) >= 4
     and w !~ '^[0-9]+'
     and w <> all (array[
       'accessories', 'assorted', 'brand', 'capacity', 'complete', 'contract', 'deliveries', 'delivery', 'department',
       'duty', 'each', 'equipment', 'from', 'goods', 'government', 'heavy', 'include', 'included', 'includes', 'including',
       'installation', 'item', 'items', 'lots', 'material', 'materials', 'model', 'office', 'other', 'others', 'package',
       'phase', 'piece', 'pieces', 'procurement', 'project', 'projects', 'purchase', 'service', 'services', 'sets', 'size',
       'special', 'specification', 'specifications', 'supplies', 'supply', 'system', 'systems', 'type', 'unit', 'units',
       'various', 'with', 'without', 'work', 'works', 'year'])
$function$;

revoke all on function public._similar_words(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The day an SOR reached its client, by #1990's rules: the last Delivery Check all set, or the day a Direct
-- delivery was Delivered. Without either, the day it left the Stage that carries the delivery deadline.
-- ---------------------------------------------------------------------------

create or replace function public._similar_done_on(p_opportunity_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers, which check).
  select coalesce(
    greatest(
      (select case when c.state = 'all_set' then (c.saved_at at time zone 'Asia/Manila')::date end
         from public.delivery_checks c
        where c.opportunity_id = p_opportunity_id and c.state <> 'open'
        order by c.trip desc
        limit 1),
      (select max(coalesce(t.reached_on, i.delivered_on, i.arrived_in_whs_on))
         from public.ipas_sors s
         join public.ipas i on i.id = s.ipas_id and i.direct_delivery and i.state <> 'cancelled'
         left join public.ipas_status_steps t on t.ipas_id = i.id and t.step = 'delivered'
        where s.opportunity_id = p_opportunity_id)
    ),
    (select (v.left_at at time zone 'Asia/Manila')::date
       from public._sor_delivery_deadlines_of(array[p_opportunity_id]) d
       join public.sor_stage_visits v
         on v.opportunity_id = d.opportunity_id
        and v.undone_at is null
        and v.entered_at = d.due_at - make_interval(days => d.days)
        and v.left_at is not null
        and v.revert_choice is null
      -- Sent back is not delivered.
      where not exists (select 1 from public.sor_stage_visits n
                         where n.opportunity_id = v.opportunity_id and n.undone_at is null
                           and n.sequence = v.sequence + 1 and n.return_choice is not null)
      limit 1)
  )
$function$;

revoke all on function public._similar_done_on(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Won and finished. Practice, Retail, deleted and lost SORs are none of these.
-- ---------------------------------------------------------------------------

create or replace function public._similar_finished(p_sor public.sales_opportunities)
returns boolean
language sql
stable
security definer
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers, which check).
  select case
    when p_sor.id is null or p_sor.is_deleted or p_sor.is_scratch or p_sor.is_retail then false
    when public._commission_is_lost(p_sor) or not public._commission_is_past_won(p_sor) then false
    -- Closed as won.
    when p_sor.flow_snapshot_id is null and p_sor.status in ('COLLECTION', 'CLOSED_WON', 'RETENTION') then true
    when exists (select 1 from public.flow_stages f
                  where f.id = p_sor.flow_stage_id and f.is_terminal and f.terminal_outcome = 'won') then true
    when public._similar_done_on(p_sor.id) is not null then true
    -- A retention release date is only there once the goods are in.
    else coalesce((select r.has_date from public._client_sor_retention(p_sor.id) r), false)
  end
$function$;

revoke all on function public._similar_finished(public.sales_opportunities) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- One listed SOR. p_full: the caller sees its value.
-- ---------------------------------------------------------------------------

create or replace function public._similar_item(p_opportunity_id uuid, p_full boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = costing_similar_contracts, which checks).
declare
  v_sor      public.sales_opportunities;
  v_done     date;
  v_deadline date;
  v_back     jsonb;
  v_missing  jsonb;
  v_item     jsonb;
begin
  select * into v_sor from public.sales_opportunities where id = p_opportunity_id;
  v_done := public._similar_done_on(p_opportunity_id);
  v_deadline := v_sor.date_of_delivery;
  if v_deadline is null then
    select (d.due_at at time zone 'Asia/Manila')::date into v_deadline
      from public._sor_delivery_deadlines_of(array[p_opportunity_id]) d;
  end if;

  -- Left null, not empty, for a caller who may not read it: "nothing came back" is only said when we know.
  if p_full or public.repair_can_read() then
    select coalesce(jsonb_agg(jsonb_build_object('product', r.product, 'fault', r.fault, 'state', r.state)
                              order by r.since, r.id), '[]'::jsonb)
      into v_back
      from public.repairs r
     where r.opportunity_id = p_opportunity_id
       and (r.transmittal_line_id is null
            or r.transmittal_line_id not in (select public.transmittal_blind_line_ids()));
  end if;
  if public.delivery_can_read(p_opportunity_id) then
    select coalesce(jsonb_agg(x.words order by x.words), '[]'::jsonb) into v_missing
      from (
        select l.description as words
          from public.delivery_checks c
          join public.delivery_check_lines l on l.check_id = c.id
         where c.opportunity_id = p_opportunity_id and c.state = 'missing' and l.missing
        union
        select c.missing_note
          from public.delivery_checks c
         where c.opportunity_id = p_opportunity_id and c.state = 'missing' and c.missing_note is not null
      ) x;
  end if;

  v_item := jsonb_build_object(
    'id', v_sor.id,
    'sor_code', v_sor.sor_code,
    'sales_reference', v_sor.sales_reference,
    'title', v_sor.project_title,
    'client', v_sor.client_name,
    'awarded_on', v_sor.date_of_award,
    'done_on', v_done,
    'deadline', v_deadline,
    'days_taken', case when v_done >= v_sor.date_of_award then v_done - v_sor.date_of_award end,
    'days_late', v_done - v_deadline,
    'came_back', v_back,
    'missing', v_missing
  );
  -- The amount is left out of the answer, not blanked (ADR 0065).
  if p_full and v_sor.expected_value > 0 then
    v_item := v_item || jsonb_build_object('amount', v_sor.expected_value);
  end if;
  return v_item;
end;
$function$;

revoke all on function public._similar_item(uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The read: whoever reads the Bid Decision.
-- ---------------------------------------------------------------------------

create or replace function public.costing_similar_contracts(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
#variable_conflict use_column
declare
  v_me        uuid := public.get_employee_id();
  v_super     boolean := coalesce(public.is_super_admin(), false);
  v_lister    boolean;
  v_matrix    uuid;
  v_bid       public.sales_opportunities;
  v_bid_full  boolean;
  v_products  jsonb;
  v_words     text[];
  v_query     tsquery;
  v_marks     jsonb;
  v_found     jsonb := '[]'::jsonb;
  v_items     jsonb := '[]'::jsonb;
  v_need      integer;
  v_nth       integer;
  v_level     text;
  v_size      boolean;
  v_sor       public.sales_opportunities;
  r           record;
begin
  if v_me is null
     or coalesce(public.costing_tier(p_opportunity_id), '') not in ('price', 'closed_book')
     or not public.costing_sees_bid(p_opportunity_id) then
    return null;
  end if;
  v_matrix := public.costing_subject_matrix(p_opportunity_id);
  if v_matrix is null then
    return null;
  end if;
  v_lister := public.costing_on_list('final_acquire') or public.costing_on_list('evaluation');
  select * into v_bid from public.sales_opportunities where id = p_opportunity_id;
  v_bid_full := v_bid.id is not null and public._sor_access_level_as(v_bid.id, v_me, v_super, v_lister) = 'full';

  -- This bid's Odoo products, and the words of what it offers.
  with mine as (
    select i.odoo_product_id as product, i.product_name as name
      from public.sales_opportunity_items i
     where i.opportunity_id = p_opportunity_id and not i.removed_from_s0
    union all
    select t.odoo_product_id, split_part(t.tender_specification, E'\n', 1)
      from public.costing_tender_lines t
     where t.matrix_id = v_matrix
    union all
    select c.odoo_product_id, c.name
      from public.costing_components c
      join public.costing_tender_lines t on t.id = c.tender_line_id
     where t.matrix_id = v_matrix
  )
  select
    (select coalesce(jsonb_object_agg(x.product, x.name), '{}'::jsonb)
       from (select m.product, min(left(m.name, 80)) as name from mine m where m.product is not null group by m.product) x),
    (select array_agg(x.word order by x.word)
       from (select distinct w.word
               from (select m.name from mine m union all select v_bid.project_title) n
              cross join lateral public._similar_words(n.name) w
              order by w.word
              limit 60) x)
    into v_products, v_words;
  -- Words are letters and digits only, so they are safe to put in a query. Each also matches its longer forms.
  v_query := to_tsquery('simple', coalesce(array_to_string(array(select w || ':*' from unnest(v_words) w), ' | '), ''));

  -- What people changed for this bid: the newest line per SOR.
  select coalesce(jsonb_object_agg(m.opportunity_id, jsonb_build_object('action', m.action, 'by', e.name, 'at', m.created_at)), '{}'::jsonb)
    into v_marks
    from (
      select distinct on (s.opportunity_id) s.opportunity_id, s.action, s.actor_id, s.created_at
        from public.costing_bid_similar_events s
       where s.matrix_id = v_matrix
       order by s.opportunity_id, s.created_at desc, s.id
    ) m
    left join public.employees e on e.id = m.actor_id;

  -- Added by hand come first, to those who may open them.
  for r in
    select m.key::uuid as id, m.value as mark
      from jsonb_each(v_marks) m
     where m.value ->> 'action' = 'added'
     order by (m.value ->> 'at')::timestamptz desc, m.key
  loop
    exit when jsonb_array_length(v_items) >= 5;
    select * into v_sor from public.sales_opportunities where id = r.id;
    continue when not public._similar_finished(v_sor);
    v_level := public._sor_access_level_as(r.id, v_me, v_super, v_lister);
    continue when v_level not in ('full', 'participant');
    v_items := v_items || (public._similar_item(r.id, v_level = 'full')
      || jsonb_build_object('added', r.mark - 'action', 'reasons', '{}'::jsonb));
  end loop;
  v_need := 5 - jsonb_array_length(v_items);

  -- The candidates, best possible first. `score` uses nothing the caller may not see; `best` adds the size, which
  -- only counts once it is known that they see the value of both SORs. So the walk can stop early.
  for r in
    with product as (
      select p.key::integer as id, p.value as name from jsonb_each_text(v_products) p
    ),
    word as (
      select w as word, to_tsquery('simple', w || ':*') as query from unnest(v_words) w
    ),
    hits as (
      select o.id, true as same_client, null::integer as product, null::text as word
        from public.sales_opportunities o
       where o.client_company_id = v_bid.client_company_id
      union all
      select i.opportunity_id, false, i.odoo_product_id, null
        from public.sales_opportunity_items i
       where i.odoo_product_id in (select p.id from product p) and not i.removed_from_s0
      union all
      select m.opportunity_id, false, t.odoo_product_id, null
        from public.costing_tender_lines t
        join public.costing_matrices m on m.id = t.matrix_id
       where t.odoo_product_id in (select p.id from product p)
      union all
      select m.opportunity_id, false, c.odoo_product_id, null
        from public.costing_components c
        join public.costing_tender_lines t on t.id = c.tender_line_id
        join public.costing_matrices m on m.id = t.matrix_id
       where c.odoo_product_id in (select p.id from product p)
      union all
      select x.opportunity_id, false, null, w.word
        from (select i.opportunity_id, to_tsvector('simple'::regconfig, i.product_name) as words
                from public.sales_opportunity_items i
               where to_tsvector('simple'::regconfig, i.product_name) @@ v_query and not i.removed_from_s0) x
        join word w on x.words @@ w.query
      union all
      select x.id, false, null, w.word
        from (select o.id, to_tsvector('simple'::regconfig, o.project_title) as words
                from public.sales_opportunities o
               where to_tsvector('simple'::regconfig, o.project_title) @@ v_query) x
        join word w on x.words @@ w.query
    ),
    matched as (
      select h.id,
             bool_or(h.same_client) as same_client,
             array_agg(distinct h.product) filter (where h.product is not null) as products,
             array_agg(distinct h.word) filter (where h.word is not null) as words
        from hits h
       where h.id is not null
       group by h.id
    ),
    scored as (
      select o.id, o.date_of_award, m.same_client, m.products, m.words,
             o.sale_type_id = v_bid.sale_type_id as same_type,
             case when m.same_client then 4 else 0 end
               + case when m.products is not null then 5 else 0 end
               + case when cardinality(m.words) >= 2 then 3 when m.words is not null then 2 else 0 end
               + case when o.sale_type_id = v_bid.sale_type_id then 1 else 0 end as score,
             coalesce(v_bid_full and v_bid.expected_value > 0
                      and o.expected_value between v_bid.expected_value / 2 and v_bid.expected_value * 2, false) as near_size
        from matched m
        join public.sales_opportunities o on o.id = m.id
       where o.id <> p_opportunity_id
         and not o.is_deleted and not o.is_scratch and not o.is_retail
         -- Only a cheap first sieve; _similar_finished decides.
         and (o.flow_snapshot_id is not null or o.status in (
           'AWARDED', 'PAYMENT_VERIFICATION', 'PO_RECEIVED', 'PROJECT_DELIVERY', 'COLLECTION', 'CLOSED_WON', 'RETENTION'))
         and coalesce(v_marks -> o.id::text ->> 'action', '') not in ('hidden', 'added')
    )
    select s.*, s.score + case when s.near_size then 2 else 0 end as best
      from scored s
     order by best desc, s.date_of_award desc nulls last, s.id
  loop
    exit when v_need <= 0 or r.best < v_nth;
    select * into v_sor from public.sales_opportunities where id = r.id;
    continue when not public._similar_finished(v_sor);
    v_level := public._sor_access_level_as(r.id, v_me, v_super, v_lister);
    continue when v_level not in ('full', 'participant');
    v_size := r.near_size and v_level = 'full';
    v_found := v_found || jsonb_build_object(
      'id', r.id,
      'full', v_level = 'full',
      'score', r.score + case when v_size then 2 else 0 end,
      'awarded', r.date_of_award,
      'reasons', jsonb_build_object(
        'client', r.same_client,
        'products', (select coalesce(jsonb_agg(v_products ->> p::text order by p), '[]'::jsonb) from unnest(r.products) p),
        'words', to_jsonb(coalesce(r.words, '{}'::text[])),
        'sale_type', case when r.same_type then (select t.name from public.sale_types t where t.id = v_bid.sale_type_id) end,
        'size', v_size
      ));
    -- The score of the last one that would be listed, once there are enough.
    select (f.value ->> 'score')::integer into v_nth
      from jsonb_array_elements(v_found) f
     order by 1 desc
    offset v_need - 1
     limit 1;
  end loop;

  for r in
    select f.value as found
      from jsonb_array_elements(v_found) f
     order by (f.value ->> 'score')::integer desc, (f.value ->> 'awarded')::date desc nulls last, f.value ->> 'id'
     limit greatest(v_need, 0)
  loop
    v_items := v_items || (public._similar_item((r.found ->> 'id')::uuid, (r.found ->> 'full')::boolean)
      || jsonb_build_object('added', null, 'reasons', r.found -> 'reasons'));
  end loop;

  -- The "Not similar" ones and the history, only of SORs the caller may open.
  return jsonb_build_object(
    'items', v_items,
    'hidden', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'sor_code', o.sor_code, 'sales_reference', o.sales_reference, 'title', o.project_title,
               'by', m.value ->> 'by', 'at', m.value -> 'at')
             order by (m.value ->> 'at')::timestamptz desc, o.id)
        from jsonb_each(v_marks) m
        join public.sales_opportunities o on o.id = m.key::uuid and not o.is_deleted
       where m.value ->> 'action' = 'hidden'
         and public._sor_access_level_as(o.id, v_me, v_super, v_lister) in ('full', 'participant')), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'action', s.action, 'at', s.created_at, 'by', e.name,
               'sor_code', o.sor_code, 'sales_reference', o.sales_reference)
             order by s.created_at desc, s.id)
        from public.costing_bid_similar_events s
        join public.sales_opportunities o on o.id = s.opportunity_id
        left join public.employees e on e.id = s.actor_id
       where s.matrix_id = v_matrix
         and public._sor_access_level_as(o.id, v_me, v_super, v_lister) in ('full', 'participant')), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.costing_similar_contracts(uuid) from public, anon;
grant execute on function public.costing_similar_contracts(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Looking for one to add by hand: finished SORs the caller may open.
-- ---------------------------------------------------------------------------

create or replace function public.costing_similar_search(p_opportunity_id uuid, p_term text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_me     uuid := public.get_employee_id();
  v_super  boolean := coalesce(public.is_super_admin(), false);
  v_lister boolean;
  v_like   text := '%' || regexp_replace(btrim(coalesce(p_term, '')), '([\\%_])', '\\\1', 'g') || '%';
  v_found  jsonb := '[]'::jsonb;
  v_sor    public.sales_opportunities;
begin
  if v_me is null
     or coalesce(public.costing_tier(p_opportunity_id), '') not in ('price', 'closed_book')
     or not public.costing_sees_bid(p_opportunity_id)
     or length(btrim(coalesce(p_term, ''))) < 2 then
    return '[]'::jsonb;
  end if;
  v_lister := public.costing_on_list('final_acquire') or public.costing_on_list('evaluation');

  for v_sor in
    select o.*
      from public.sales_opportunities o
     where o.id <> p_opportunity_id
       and not o.is_deleted and not o.is_scratch and not o.is_retail
       and (o.sor_code ilike v_like or o.sales_reference ilike v_like
            or o.project_title ilike v_like or o.client_name ilike v_like)
     order by o.date_of_award desc nulls last, o.registered_at desc, o.id
  loop
    continue when not public._similar_finished(v_sor);
    continue when public._sor_access_level_as(v_sor.id, v_me, v_super, v_lister) not in ('full', 'participant');
    v_found := v_found || jsonb_build_object(
      'id', v_sor.id, 'sor_code', v_sor.sor_code, 'sales_reference', v_sor.sales_reference,
      'title', v_sor.project_title, 'client', v_sor.client_name);
    exit when jsonb_array_length(v_found) >= 8;
  end loop;
  return v_found;
end;
$function$;

revoke all on function public.costing_similar_search(uuid, text) from public, anon;
grant execute on function public.costing_similar_search(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- "Not similar" (hidden), its undo (shown), added by hand (added) and its undo (removed).
-- ---------------------------------------------------------------------------

create or replace function public.costing_similar_mark(p_opportunity_id uuid, p_similar_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me     uuid := public.get_employee_id();
  v_matrix uuid;
  v_sor    public.sales_opportunities;
  v_now    text;
begin
  if v_me is null
     or coalesce(public.costing_tier(p_opportunity_id), '') not in ('price', 'closed_book')
     or not public.costing_sees_bid(p_opportunity_id) then
    raise exception 'costing_bid: only the people who read the Bid Decision can change this list' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('hidden', 'shown', 'added', 'removed') then
    raise exception 'costing_bid: that is not a change to this list' using errcode = '22023';
  end if;
  v_matrix := public.costing_subject_matrix(p_opportunity_id);
  -- One answer for "not there" and "not yours to open", so it says nothing about which SORs exist.
  select * into v_sor from public.sales_opportunities where id = p_similar_id and not is_deleted;
  if v_matrix is null or v_sor.id is null or p_similar_id = p_opportunity_id
     or public.sor_access_level(p_similar_id) not in ('full', 'participant')
     or (p_action = 'added' and not public._similar_finished(v_sor)) then
    raise exception 'costing_bid: that SOR can''t be used here' using errcode = '22023';
  end if;

  perform 1 from public.costing_matrices where id = v_matrix for update;
  select s.action into v_now
    from public.costing_bid_similar_events s
   where s.matrix_id = v_matrix and s.opportunity_id = p_similar_id
   order by s.created_at desc, s.id
   limit 1;

  -- Sent twice, or an undo of something not done: nothing to record.
  if coalesce(v_now, '') = p_action
     or (p_action = 'shown' and v_now is distinct from 'hidden')
     or (p_action = 'removed' and v_now is distinct from 'added') then
    return;
  end if;

  insert into public.costing_bid_similar_events (matrix_id, opportunity_id, action, actor_id)
  values (v_matrix, p_similar_id, p_action, v_me);
end;
$function$;

revoke all on function public.costing_similar_mark(uuid, uuid, text) from public, anon;
grant execute on function public.costing_similar_mark(uuid, uuid, text) to authenticated, service_role;
