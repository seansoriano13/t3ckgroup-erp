-- #1987 (spec #1984): a page for each client.
--
-- WHY: the Company of an SOR was only the text in client_name, with odoo_partner_id when it was filled from
-- Odoo. A page, an address and a merge need a record of the client itself.
--
-- WHAT THIS ADDS
--   * client_companies: one record per client. (`companies` is the group's own entities.) An SOR links to it
--     through sales_opportunities.client_company_id, which only the database writes: by the Odoo partner when
--     there is one, else by the exact text typed. Nothing is matched by a guess; names that look alike are only
--     suggested to a Super Admin. Retail and practice SORs have no client record.
--   * client_company_events: the history of each record.
--   * client_company_page(): all the page shows, worked out from the SORs the caller may open.
--   * client_company_merge(): a Super Admin moves one record into another. The old one stays, hidden, pointing
--     at the winner, so its address still works.
--
-- Safe to run twice.

-- 1. The records -----------------------------------------------------------------

create table if not exists public.client_companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  odoo_partner_id bigint,
  merged_into uuid references public.client_companies(id),
  merged_at timestamptz,
  merged_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint client_companies_not_into_itself check (merged_into is distinct from id)
);
create unique index if not exists client_companies_partner_key
  on public.client_companies (odoo_partner_id) where odoo_partner_id is not null;
create unique index if not exists client_companies_typed_name_key
  on public.client_companies (name) where odoo_partner_id is null;
create index if not exists client_companies_merged_into_idx
  on public.client_companies (merged_into) where merged_into is not null;

create table if not exists public.client_company_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.client_companies(id) on delete cascade,
  actor_id uuid references public.employees(id) on delete set null,
  event text not null,
  content text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists client_company_events_company_idx
  on public.client_company_events (company_id, created_at);

alter table public.client_companies enable row level security;
alter table public.client_company_events enable row level security;
-- Read only through the functions below, which check what the caller may open.
revoke all on public.client_companies, public.client_company_events from anon, authenticated;

alter table public.sales_opportunities
  add column if not exists client_company_id uuid references public.client_companies(id);
create index if not exists sales_opportunities_client_company_idx
  on public.sales_opportunities (client_company_id) where client_company_id is not null;

-- 2. Which record an SOR belongs to ------------------------------------------------

-- The record for this Company text and Odoo partner, made when there is none. A merged record answers with the
-- record it was merged into. The row is share-locked, so a merge in progress is waited for.
create or replace function public._client_company_for(p_name text, p_partner bigint, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row client_companies;
  v_id uuid;
begin
  if nullif(btrim(p_name), '') is null then
    return null;
  end if;
  loop
    if p_partner is not null then
      select * into v_row from client_companies c where c.odoo_partner_id = p_partner for share;
    else
      select * into v_row from client_companies c where c.odoo_partner_id is null and c.name = p_name for share;
    end if;
    exit when found;
    insert into client_companies (name, odoo_partner_id) values (p_name, p_partner)
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      insert into client_company_events (company_id, actor_id, event, content)
      values (v_id, p_actor, 'created', 'Client record made for ' || p_name || '.');
      return v_id;
    end if;
  end loop;
  while v_row.merged_into is not null loop
    select * into v_row from client_companies c where c.id = v_row.merged_into for share;
  end loop;
  return v_row.id;
end;
$function$;
revoke all on function public._client_company_for(text, bigint, uuid) from public, anon, authenticated;

create or replace function public.sor_set_client_company()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('app.client_company_merge', true), '') = 'on' then
    return new;
  end if;
  if coalesce(new.is_retail, false) or coalesce(new.is_scratch, false) then
    new.client_company_id := null;
  elsif tg_op = 'INSERT'
        or old.client_company_id is null
        or new.client_name is distinct from old.client_name
        or new.odoo_partner_id is distinct from old.odoo_partner_id then
    new.client_company_id := public._client_company_for(new.client_name, new.odoo_partner_id, public.get_employee_id());
  else
    -- Nobody types this column.
    new.client_company_id := old.client_company_id;
  end if;
  return new;
end;
$function$;
revoke all on function public.sor_set_client_company() from public, anon, authenticated;

-- Named to fire after the other BEFORE triggers, so the guards see the row the person sent.
drop trigger if exists zz_sor_set_client_company on public.sales_opportunities;
create trigger zz_sor_set_client_company
  before insert or update on public.sales_opportunities
  for each row execute function public.sor_set_client_company();

-- 3. The SORs already there ------------------------------------------------------

-- Nothing about the SORs themselves changes, so no trigger on them should run.
alter table public.sales_opportunities disable trigger user;

with made as (
  insert into public.client_companies (name, odoo_partner_id)
  select distinct on (o.odoo_partner_id) o.client_name, o.odoo_partner_id
    from public.sales_opportunities o
   where o.client_company_id is null and o.odoo_partner_id is not null
     and not coalesce(o.is_retail, false) and not coalesce(o.is_scratch, false)
     and nullif(btrim(o.client_name), '') is not null
   order by o.odoo_partner_id, o.registered_at desc
  on conflict do nothing
  returning id, name
)
insert into public.client_company_events (company_id, event, content)
select id, 'created', 'Client record made for ' || name || ', from the SORs already registered.' from made;

with made as (
  insert into public.client_companies (name)
  select distinct o.client_name
    from public.sales_opportunities o
   where o.client_company_id is null and o.odoo_partner_id is null
     and not coalesce(o.is_retail, false) and not coalesce(o.is_scratch, false)
     and nullif(btrim(o.client_name), '') is not null
  on conflict do nothing
  returning id, name
)
insert into public.client_company_events (company_id, event, content)
select id, 'created', 'Client record made for ' || name || ', from the SORs already registered.' from made;

-- Two updates, each a plain equality join: one with both rules in it compares every SOR with every record and
-- holds the table locked for seconds.
update public.sales_opportunities o
   set client_company_id = coalesce(c.merged_into, c.id)
  from public.client_companies c
 where o.client_company_id is null
   and not coalesce(o.is_retail, false) and not coalesce(o.is_scratch, false)
   and c.odoo_partner_id = o.odoo_partner_id;

update public.sales_opportunities o
   set client_company_id = coalesce(c.merged_into, c.id)
  from public.client_companies c
 where o.client_company_id is null
   and not coalesce(o.is_retail, false) and not coalesce(o.is_scratch, false)
   and o.odoo_partner_id is null and c.odoo_partner_id is null and c.name = o.client_name;

alter table public.sales_opportunities enable trigger user;

-- 4. The page ----------------------------------------------------------------------

-- "Acme Trading, Inc." and "ACME TRADING" give the same key. Only used to suggest, never to match.
create or replace function public._client_name_key(p_name text)
returns text
language sql
immutable
set search_path = public
as $function$
  select regexp_replace(
           btrim(regexp_replace(regexp_replace(lower(p_name), '[.,]', ' ', 'g'), '\s+', ' ', 'g')),
           '( (inc|incorporated|corp|corporation))+$', '')
$function$;
revoke all on function public._client_name_key(text) from public, anon, authenticated;

-- The retention money of one SOR, in one place: its release date and whether it is still to come in, as #1986
-- works them out (its "collected" mark and what a Warranty Hold got back), and what the hold still keeps back.
-- A Warranty Hold with no release date typed yet is still to come in.
-- release_date is null to a caller who may not see it (the same rule as sor_retention); date_hidden says so.
create or replace function public._client_sor_retention(p_opportunity_id uuid)
returns table (release_date date, amount_left numeric, is_open boolean, has_date boolean, date_hidden boolean)
language sql
stable
security definer
set search_path = public
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated (caller = the client page function, which checks).
  select case when v.visible then i.release_date end,
         case when h.state in ('waiting', 'partly_returned') then h.held - coalesce(h.returned, 0) end,
         case when i.opportunity_id is not null then i.is_open
              else coalesce(h.state in ('waiting', 'partly_returned'), false) end,
         i.release_date is not null,
         i.release_date is not null and not coalesce(v.visible, false)
    from (select 1) one
    left join lateral public._retention_items(p_opportunity_id) i on true
    left join lateral public._commission_hold_of(p_opportunity_id) h on true
    left join lateral (
      select public._retention_date_visible(p_opportunity_id, i.stage_visit_id, i.collector_id) as visible
       where i.opportunity_id is not null
    ) v on true
$function$;
revoke all on function public._client_sor_retention(uuid) from public, anon, authenticated;

-- Everything the client page shows, from the SORs the caller may open (full or participant access). Amounts are
-- left out of an SOR the caller does not see the value of. Null when there is nothing they may see; a merged
-- record answers only with the id of the one it was merged into.
--
-- p_list: open, won, lost, delivered, deliveries (won, not delivered), collections (won, Full Collection not
-- ticked) or retention (retention money not in).
create or replace function public.client_company_page(
  p_company_id uuid,
  p_list text default 'open',
  p_page integer default 1,
  p_page_size integer default 10
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
#variable_conflict use_column
declare
  v_me uuid := public.get_employee_id();
  v_super boolean := coalesce(public.is_super_admin(), false);
  v_money boolean;
  v_costing boolean;
  v_company client_companies;
  v_size integer := least(greatest(coalesce(p_page_size, 10), 1), 50);
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_ids uuid[];
  v_rows jsonb;
  v_result jsonb;
begin
  if v_me is null or not exists (select 1 from employees e where e.id = v_me and e.is_deleted is not true) then
    return null;
  end if;
  if p_list is null or p_list not in ('open', 'won', 'lost', 'delivered', 'deliveries', 'collections', 'retention') then
    raise exception 'Unknown list.' using errcode = '22023';
  end if;
  select * into v_company from client_companies c where c.id = p_company_id;
  if not found then
    return null;
  end if;
  while v_company.merged_into is not null loop
    select * into v_company from client_companies c where c.id = v_company.merged_into;
  end loop;

  v_money := coalesce(public.commission_full_view(), false);
  v_costing := public.costing_on_list('final_acquire') or public.costing_on_list('evaluation');

  select coalesce(array_agg(o.id), '{}') into v_ids
    from sales_opportunities o
   cross join lateral (
     select public._sor_access_level_as(o.id, v_me, v_super, v_costing) as level offset 0
   ) a
   where o.client_company_id = v_company.id
     and not coalesce(o.is_deleted, false)
     and not coalesce(o.is_scratch, false)
     and not coalesce(o.is_retail, false)
     and a.level in ('full', 'participant');

  if cardinality(v_ids) = 0 and not v_super then
    return null;
  end if;
  if v_company.id <> p_company_id then
    return jsonb_build_object('movedTo', v_company.id);
  end if;

  with deadlines as materialized (
    -- The client's delivery deadline, and the day the SOR went on from the Stage that carries it.
    select d.opportunity_id,
           (d.due_at at time zone 'Asia/Manila')::date as due_day,
           (select (v.left_at at time zone 'Asia/Manila')::date
              from sor_stage_visits v
             where v.opportunity_id = d.opportunity_id
               and v.undone_at is null
               and v.entered_at = d.due_at - make_interval(days => d.days)
               and v.left_at is not null
               and v.revert_choice is null
               -- Sent back is not delivered.
               and not exists (select 1 from sor_stage_visits n
                                where n.opportunity_id = v.opportunity_id and n.undone_at is null
                                  and n.sequence = v.sequence + 1 and n.return_choice is not null)
             limit 1) as left_day
      from public.sor_delivery_deadlines(v_ids) d
     where d.due_at is not null
  ),
  base as materialized (
    select o.id, o.sor_code, o.sales_reference, o.project_title, o.contact_person, o.status, o.registered_at,
           o.lost_reason, o.lost_reason_code,
           coalesce(fs.name, ps.label, o.status) as stage_name,
           public._sor_access_level_as(o.id, v_me, v_super, v_costing) = 'full' as is_full,
           o.expected_value,
           public._commission_is_lost(o) as lost,
           public._commission_is_past_won(o) and not public._commission_is_lost(o) as won,
           dl.due_day,
           dl.left_day,
           coalesce(o.status in ('COLLECTION', 'CLOSED_WON', 'RETENTION') and o.flow_snapshot_id is null, false)
             or coalesce(fs.is_terminal and fs.terminal_outcome = 'won', false) as closed_won,
           coalesce(fs.is_terminal and fs.terminal_outcome = 'won', false) as terminal_won,
           r.release_date,
           r.has_date,
           r.date_hidden,
           r.amount_left,
           coalesce(r.is_open, false) as retention_open,
           exists (select 1 from commission_release_conditions c
                    where c.opportunity_id = o.id and c.condition = 'full_collection' and c.undone_at is null) as collected,
           -- Anything Finance ever recorded about collecting it, an undone tick included.
           exists (select 1 from commission_release_conditions c
                    where c.opportunity_id = o.id
                      and c.condition in ('full_collection', 'warranty_return', 'warranty_closed'))
             or exists (select 1 from sor_retention sr where sr.opportunity_id = o.id and sr.collected_by is not null)
             as collection_recorded
      from sales_opportunities o
      left join flow_stages fs on fs.id = o.flow_stage_id
      left join crm_pipeline_stages ps on ps.code = o.status
      left join deadlines dl on dl.opportunity_id = o.id
      cross join lateral public._client_sor_retention(o.id) r
     where o.id = any (v_ids)
  ),
  sors as materialized (
    select b.*,
           b.won and (b.left_day is not null or b.closed_won or b.has_date) as delivered,
           -- A finished deal nothing was ever recorded on is not known to be owed (most are from before the ticks).
           not b.collection_recorded
             and (coalesce(b.status = 'CLOSED_WON', false) or b.terminal_won) as not_recorded
      from base b
  ),
  listed as materialized (
    select l.name as list, s.*,
           l.name = 'collections' and s.not_recorded as is_unrecorded,
           case
             when l.name = 'retention' then case when v_money then s.amount_left end
             when l.name = 'collections' and s.not_recorded then null
             when s.is_full then s.expected_value
           end as amount
      from sors s
     cross join lateral (
       values ('open', not s.won and not s.lost),
              ('won', s.won),
              ('lost', s.lost),
              ('delivered', s.delivered),
              ('deliveries', s.won and not s.delivered),
              -- Money still to come in is shown only to those who see the SOR's value.
              ('collections', s.won and s.is_full and not s.collected),
              ('retention', not s.lost and s.is_full and s.retention_open)
     ) as l(name, is_in)
     where l.is_in
  ),
  totals as (
    select n.name,
           -- "Not recorded" is listed, and is not counted as owed.
           (count(l.id) filter (where not l.is_unrecorded))::integer as count,
           sum(l.amount) as amount,
           (count(l.id) filter (where not l.is_unrecorded) - count(l.amount))::integer as hidden,
           (count(l.id) filter (where l.is_unrecorded))::integer as not_recorded
      from unnest(array['open', 'won', 'lost', 'delivered', 'deliveries', 'collections', 'retention']) as n(name)
      left join listed l on l.list = n.name
     group by n.name
  ),
  page as (
    select l.*, row_number() over (
             order by
               case when p_list = 'deliveries' then l.due_day when p_list = 'retention' then l.release_date end asc nulls last,
               case when p_list = 'collections' then l.is_unrecorded end,
               case when p_list = 'delivered' then l.left_day end desc nulls last,
               l.registered_at desc, l.id) as n
      from listed l
     where l.list = p_list
  )
  select jsonb_build_object(
    'company', jsonb_build_object('id', v_company.id, 'name', v_company.name,
                                  'odooPartnerId', v_company.odoo_partner_id),
    'sorCount', cardinality(v_ids),
    'totals', (select jsonb_object_agg(t.name, jsonb_build_object('count', t.count, 'amount', t.amount, 'hidden', t.hidden,
                                              'notRecorded', t.not_recorded))
                 from totals t),
    'contacts', coalesce((
      select jsonb_agg(jsonb_build_object('name', c.name, 'sorCount', c.n) order by c.last desc, c.name)
        from (select btrim(s.contact_person) as name, count(*) as n, max(s.registered_at) as last
                from sors s
               where nullif(btrim(s.contact_person), '') is not null
               group by 1
               order by 3 desc
               limit 20) c), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id,
               'sorCode', p.sor_code,
               'salesReference', p.sales_reference,
               'projectTitle', p.project_title,
               'stageName', p.stage_name,
               'amount', p.amount,
               'lostReason', p.lost_reason,
               'lostReasonCode', p.lost_reason_code,
               'deadline', p.due_day,
               'deliveredOn', case when p.delivered then p.left_day end,
               'releaseDate', p.release_date,
               'releaseHidden', coalesce(p.date_hidden, false),
               'notRecorded', p.is_unrecorded) order by p.n)
        from page p
       where p.n > (v_page - 1) * v_size and p.n <= v_page * v_size), '[]'::jsonb)
  ) into v_result;

  -- The newest timeline line the caller may read, on any of these SORs.
  v_result := v_result || jsonb_build_object('lastActivity', (
    select jsonb_build_object('at', l.created_at, 'text', l.content, 'by', e.name,
                              'sorId', o.id, 'sorCode', o.sor_code)
      from public.sor_logs_for_sors(v_ids) l
      join sales_opportunities o on o.id = l.opportunity_id
      left join employees e on e.id = l.author_id
     order by l.created_at desc, l.id
     limit 1));

  if v_super then
    v_result := v_result || jsonb_build_object(
      'duplicates', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'odooPartnerId', c.odoo_partner_id,
                                            'sorCount', n.count) order by c.name, c.id)
          from client_companies c
         cross join lateral (
           select count(*) as count from sales_opportunities o
            where o.client_company_id = c.id and not coalesce(o.is_deleted, false)) n
         where c.id <> v_company.id and c.merged_into is null and n.count > 0
           and public._client_name_key(c.name) = public._client_name_key(v_company.name)), '[]'::jsonb),
      'history', coalesce((
        select jsonb_agg(jsonb_build_object('at', h.created_at, 'content', h.content, 'by', e.name)
                         order by h.created_at desc, h.id)
          from client_company_events h
          left join employees e on e.id = h.actor_id
         where h.company_id = v_company.id), '[]'::jsonb));
  end if;
  return v_result;
end;
$function$;
revoke all on function public.client_company_page(uuid, text, integer, integer) from public, anon;
grant execute on function public.client_company_page(uuid, text, integer, integer) to authenticated;

-- The records a Super Admin can pick to merge in.
create or replace function public.client_company_options()
returns table (id uuid, name text, odoo_partner_id bigint, sor_count integer)
language plpgsql
stable
security definer
set search_path = public
as $function$
#variable_conflict use_column
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only a Super Admin can merge client records.' using errcode = '42501';
  end if;
  return query
  select c.id, c.name, c.odoo_partner_id,
         (select count(*) from sales_opportunities o
           where o.client_company_id = c.id and not coalesce(o.is_deleted, false))::integer
    from client_companies c
   where c.merged_into is null
     and exists (select 1 from sales_opportunities o
                  where o.client_company_id = c.id and not coalesce(o.is_deleted, false))
   order by c.name, c.id;
end;
$function$;
revoke all on function public.client_company_options() from public, anon;
grant execute on function public.client_company_options() to authenticated;

-- 5. Merging -----------------------------------------------------------------------

-- Moves everything on p_loser to p_winner. Every foreign key to client_companies is either moved here or is the
-- record's own history; a policy test fails when a new one is added.
create or replace function public.client_company_merge(p_loser uuid, p_winner uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_loser client_companies;
  v_winner client_companies;
  v_sors uuid[];
  v_content text;
begin
  if v_me is null or not coalesce(public.is_super_admin(), false) then
    raise exception 'Only a Super Admin can merge client records.' using errcode = '42501';
  end if;
  if p_loser = p_winner then
    raise exception 'A record cannot be merged into itself.' using errcode = '22023';
  end if;
  -- Always in this order: the SORs by id, then the two records by id.
  perform 1 from sales_opportunities where client_company_id = p_loser order by id for no key update;
  perform 1 from client_companies where id in (p_loser, p_winner) order by id for update;
  select * into v_loser from client_companies where id = p_loser;
  select * into v_winner from client_companies where id = p_winner;
  if v_loser.id is null or v_winner.id is null then
    raise exception 'That client record was not found.' using errcode = 'P0002';
  end if;
  if v_loser.merged_into is not null or v_winner.merged_into is not null then
    raise exception 'That client record was already merged. Open the client again.' using errcode = '22023';
  end if;

  perform set_config('app.client_company_merge', 'on', true);
  with moved as (
    update sales_opportunities set client_company_id = p_winner where client_company_id = p_loser returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_sors from moved;
  perform set_config('app.client_company_merge', '', true);

  -- Records merged into the loser earlier now point straight at the winner.
  update client_companies set merged_into = p_winner where merged_into = p_loser;
  update client_companies set merged_into = p_winner, merged_at = now(), merged_by = v_me where id = p_loser;

  v_content := format('%s was merged into %s. %s moved.', v_loser.name, v_winner.name,
                      case when cardinality(v_sors) = 1 then '1 SOR' else cardinality(v_sors) || ' SORs' end);
  insert into client_company_events (company_id, actor_id, event, content, details)
  values (p_loser, v_me, 'merged_away', v_content, jsonb_build_object('into', p_winner, 'sors', v_sors)),
         (p_winner, v_me, 'merged_in', v_content, jsonb_build_object('from', p_loser, 'sors', v_sors));
  insert into system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_me, 'CLIENT_COMPANY', p_winner::text, v_content, 'SYSTEM',
          jsonb_build_object('event', 'CLIENT_MERGED', 'from', p_loser, 'to', p_winner, 'employeeId', v_me));
  return p_winner;
end;
$function$;
revoke all on function public.client_company_merge(uuid, uuid) from public, anon;
grant execute on function public.client_company_merge(uuid, uuid) to authenticated;

-- 6. The participant's SOR window links to the client too ----------------------------

drop function if exists public.sor_participant_record(uuid);
create function public.sor_participant_record(p_opportunity_id uuid)
returns table (
  id uuid,
  opportunity_no text,
  client_name text,
  contact_person text,
  project_title text,
  project_type text,
  sales_reference text,
  status text,
  lost_reason text,
  registration_date date,
  expected_award_date date,
  po_date date,
  lead_source text,
  lead_source_detail text,
  itb_number text,
  itb_exempt boolean,
  is_scratch boolean,
  sale_type_id uuid,
  flow_stage_id uuid,
  flow_snapshot_id uuid,
  registered_by uuid,
  deal_owner_id uuid,
  closing_sales_id uuid,
  support_sales_1_id uuid,
  support_sales_2_id uuid,
  sales_director_id uuid,
  client_company_id uuid
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    o.id, o.opportunity_no, o.client_name, o.contact_person, o.project_title, o.project_type, o.sales_reference,
    o.status, o.lost_reason, o.registration_date, o.expected_award_date, o.po_date, o.lead_source,
    o.lead_source_detail, o.itb_number, o.itb_exempt, o.is_scratch, o.sale_type_id, o.flow_stage_id,
    o.flow_snapshot_id, o.registered_by, o.deal_owner_id, o.closing_sales_id, o.support_sales_1_id,
    o.support_sales_2_id, o.sales_director_id, o.client_company_id
  from public.sales_opportunities o
  where o.id = p_opportunity_id
    and public.sor_access_level(p_opportunity_id) in ('full', 'participant')
$function$;

comment on function public.sor_participant_record(uuid) is
  'ADR 0021 / #295 & #297: the SOR projection with no expected_value column '
  'reachable, ever — not a UI hide, the money column is simply not selected '
  'here. Widened by #297 to carry every other field the SOR modal renders. '
  'Returns no rows below participant access.';
revoke all on function public.sor_participant_record(uuid) from public, anon;
grant execute on function public.sor_participant_record(uuid) to authenticated;

notify pgrst, 'reload schema';
