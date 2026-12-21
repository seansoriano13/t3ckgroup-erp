-- ==============================================================================
-- 20270115121000_purchase_request_types.sql
--
-- A Purchase Request's type is now a list the business edits in
-- Settings > Purchasing > Request types, instead of two words fixed in code.
--
--   purchase_request_types     one row per type: label, order, on/off, and a
--                              key for the two types the code relies on.
--   purchase_requests.type_id  the type each request was filed under.
--
-- Two types start the list, the two the app showed before:
--   Project (key 'project')  a request raised from an SOR. Every request with an
--                            SOR gets it automatically, and only those do. It can
--                            be renamed, never switched off, and is never offered
--                            when someone opens a request by hand.
--   Direct  (key 'direct')   a request with no SOR. Renameable and can be switched
--                            off once another type is on.
-- Types the business adds are kinds of Direct request (no SOR). What a request
-- can do still follows whether it has an SOR (opportunity_id), never its type.
--
-- Everyone signed in reads the list. Purchasing access and Super Admins add,
-- rename, reorder and switch types off, like the Request units list. Types are
-- never deleted: a type switched off is no longer offered for new requests and
-- stays on the requests that already use it.
--
-- purchase_request_open gains p_type_id (a Direct type; empty = the first one on).
-- purchase_request_set_type changes a Direct request's type and writes a
-- history line. purchase_request_queue (and its alias pr_queue) return the type
-- and who opened the request (created_by).
-- SAFE TO RUN more than once.
-- ==============================================================================

create table if not exists public.purchase_request_types (
  id         uuid primary key default gen_random_uuid(),
  key        text,
  label      text not null,
  sort       integer not null default 0,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchase_request_types_label_chk check (btrim(label) <> '' and char_length(btrim(label)) <= 40),
  constraint purchase_request_types_key_chk check (key is null or key in ('project', 'direct'))
);

comment on table public.purchase_request_types is
  'The types a Purchase Request is filed under. Purchasing access and Super Admins edit; never deleted, only switched off.';
comment on column public.purchase_request_types.key is
  'project = the type every request with an SOR gets; direct = the starting type for requests with no SOR. Null for types the business added.';
comment on column public.purchase_request_types.sort is 'Display order, lowest first.';
comment on column public.purchase_request_types.active is
  'Off = no longer offered for new requests; requests that already use it keep it.';

create unique index if not exists purchase_request_types_label_key on public.purchase_request_types (lower(btrim(label)));
create unique index if not exists purchase_request_types_key_key on public.purchase_request_types (key) where key is not null;
create index if not exists purchase_request_types_sort_idx on public.purchase_request_types (sort);

create or replace function public.purchase_request_types_touch()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  new.updated_at := now();
  new.label := btrim(new.label);
  if tg_op = 'UPDATE' and new.key is distinct from old.key then
    raise exception 'purchase_request_types: a type''s key cannot change' using errcode = '22023';
  end if;
  return new;
end;
$function$;

drop trigger if exists purchase_request_types_touch on public.purchase_request_types;
create trigger purchase_request_types_touch
  before insert or update on public.purchase_request_types
  for each row execute function public.purchase_request_types_touch();

-- Project stays on (every SOR request uses it), and at least one other type stays
-- on, so a request can always be opened by hand.
create or replace function public.purchase_request_types_keep_on()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  if new.active = false and old.active then
    if old.key = 'project' then
      raise exception 'purchase_request_types: the Project type cannot be switched off' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.purchase_request_types t
       where t.active and t.id <> new.id and t.key is distinct from 'project'
    ) then
      raise exception 'purchase_request_types: at least one type for requests without an SOR must stay on' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists purchase_request_types_keep_on on public.purchase_request_types;
create trigger purchase_request_types_keep_on
  before update on public.purchase_request_types
  for each row execute function public.purchase_request_types_keep_on();

alter table public.purchase_request_types enable row level security;

drop policy if exists purchase_request_types_read on public.purchase_request_types;
create policy purchase_request_types_read on public.purchase_request_types
  for select to authenticated
  using (true);

-- A type added through the API has no key: the two keyed types come from this migration only.
drop policy if exists purchase_request_types_insert on public.purchase_request_types;
create policy purchase_request_types_insert on public.purchase_request_types
  for insert to authenticated
  with check (key is null and (public.has_purchasing_access() or coalesce(public.is_super_admin(), false)));

drop policy if exists purchase_request_types_update on public.purchase_request_types;
create policy purchase_request_types_update on public.purchase_request_types
  for update to authenticated
  using (public.has_purchasing_access() or coalesce(public.is_super_admin(), false))
  with check (public.has_purchasing_access() or coalesce(public.is_super_admin(), false));

revoke all on public.purchase_request_types from anon, authenticated;
grant select, insert, update on public.purchase_request_types to authenticated;

-- The two types the app showed before.
insert into public.purchase_request_types (key, label, sort)
select v.key, v.label, v.sort
  from (values ('project', 'Project', 10), ('direct', 'Direct', 20)) as v(key, label, sort)
 where not exists (select 1 from public.purchase_request_types t where t.key = v.key)
   and not exists (select 1 from public.purchase_request_types t where lower(btrim(t.label)) = lower(v.label));

-- ------------------------------------------------------------------------------
-- Each request's type.
-- ------------------------------------------------------------------------------

alter table public.purchase_requests
  add column if not exists type_id uuid references public.purchase_request_types (id);

comment on column public.purchase_requests.type_id is
  'The type the request is filed under (purchase_request_types). Requests with an SOR are always the Project type.';

create index if not exists purchase_requests_type_id_idx on public.purchase_requests (type_id);

-- The type a request with no SOR starts on: the first type that is on, Project
-- aside, or Direct when none is. Also the column's default, so a row written
-- with triggers off (a seed, a restore) still gets a type.
create or replace function public.purchase_request_default_type_id()
returns uuid
language sql
stable
set search_path = public
as $function$
  select coalesce(
    (select t.id from public.purchase_request_types t
      where t.active and t.key is distinct from 'project'
      order by t.sort, t.label limit 1),
    (select t.id from public.purchase_request_types t where t.key = 'direct')
  );
$function$;

revoke all on function public.purchase_request_default_type_id() from public, anon;
grant execute on function public.purchase_request_default_type_id() to authenticated, service_role;

-- A request with an SOR is always Project. One without keeps the type it names,
-- and without one (or naming Project) gets the first type that is on.
create or replace function public.purchase_requests_set_type()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_project uuid;
begin
  select id into v_project from public.purchase_request_types where key = 'project';
  if new.opportunity_id is not null then
    new.type_id := v_project;
  elsif new.type_id is null or new.type_id is not distinct from v_project then
    new.type_id := public.purchase_request_default_type_id();
  end if;
  return new;
end;
$function$;

drop trigger if exists purchase_requests_set_type on public.purchase_requests;
create trigger purchase_requests_set_type
  before insert or update of type_id, opportunity_id on public.purchase_requests
  for each row execute function public.purchase_requests_set_type();

-- The requests already filed: the type they showed before.
update public.purchase_requests r
   set type_id = t.id
  from public.purchase_request_types t
 where r.type_id is null
   and t.key = case when r.opportunity_id is not null then 'project' else 'direct' end;

alter table public.purchase_requests alter column type_id set default public.purchase_request_default_type_id();
alter table public.purchase_requests alter column type_id set not null;

-- Trigger functions: nobody calls them directly.
revoke all on function public.purchase_request_types_touch() from public, anon, authenticated;
revoke all on function public.purchase_request_types_keep_on() from public, anon, authenticated;
revoke all on function public.purchase_requests_set_type() from public, anon, authenticated;

-- ------------------------------------------------------------------------------
-- purchase_request_open: the same as 20261104140000, plus the type.
-- The signature changes, so the old one goes (a second overload would make a
-- three-argument call ambiguous).
-- ------------------------------------------------------------------------------

drop function if exists public.purchase_request_open(text, jsonb, uuid);

create or replace function public.purchase_request_open(
  p_title text,
  p_items jsonb,
  p_for_opportunity_id uuid default null,
  p_type_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_title text := btrim(p_title);
  v_req public.purchase_requests;
  v_type public.purchase_request_types;
  v_item jsonb;
  v_emp uuid;
begin
  if v_actor is null then
    raise exception 'purchase_request_open: not signed in' using errcode = '42501';
  end if;
  if nullif(v_title, '') is null then
    raise exception 'purchase_request_open: a Purchase Request needs a title' using errcode = '22023';
  end if;
  if char_length(v_title) > 120 then
    raise exception 'purchase_request_open: the title must be 120 characters or fewer' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'purchase_request_open: ask for at least one item' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 50 then
    raise exception 'purchase_request_open: at most 50 items at once' using errcode = '22023';
  end if;
  if p_for_opportunity_id is not null
     and not exists (select 1 from public.sales_opportunities o where o.id = p_for_opportunity_id) then
    raise exception 'purchase_request_open: that project does not exist' using errcode = '22023';
  end if;
  if p_type_id is not null then
    select * into v_type from public.purchase_request_types where id = p_type_id;
    if v_type.id is null then
      raise exception 'purchase_request_open: that type does not exist' using errcode = '22023';
    end if;
    if v_type.key = 'project' then
      raise exception 'purchase_request_open: the Project type is only for requests raised from an SOR' using errcode = '22023';
    end if;
    if not v_type.active then
      raise exception 'purchase_request_open: the type "%" is switched off', v_type.label using errcode = '22023';
    end if;
  end if;

  insert into public.purchase_requests (title, created_by, for_opportunity_id, type_id)
  values (v_title, v_actor, p_for_opportunity_id, p_type_id)
  returning * into v_req;

  -- The Requester, then everyone with Purchasing access (a live request).
  perform public._purchase_request_add_member(v_req.id, v_actor, v_actor);
  for v_emp in
    select e.id from public.employees e where public._employee_has_purchasing_access(e.id)
  loop
    perform public._purchase_request_add_member(v_req.id, v_emp, v_actor);
  end loop;

  -- No Buyer yet: the `opened` event tells everyone with Purchasing access.
  insert into public.purchase_request_messages (request_id, author_id, content, metadata)
  values (v_req.id, v_actor, 'Purchase Request opened.', jsonb_build_object('event', 'opened', 'type_id', v_req.type_id));

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'purchase_request_open: each item must be an object' using errcode = '22023';
    end if;
    perform public.purchase_request_add_new_item(
      v_req.id,
      v_item->>'name',
      nullif(v_item->>'quantity', '')::numeric,
      v_item->>'unit',
      v_item->>'description',
      coalesce(v_item->'images', '[]'::jsonb)
    );
  end loop;

  return v_req.id;
end;
$$;
comment on function public.purchase_request_open(text, jsonb, uuid, uuid) is
  '#179, #689: any employee opens a Direct Purchase Request (no SOR) with a title and new-product items, optionally naming the SOR it is for (a separate link; it stays Direct) and its type (a type that is on and is not Project; empty = the first one on). They are its Requester, Purchasing joins and hears. Returns the request id.';

revoke all on function public.purchase_request_open(text, jsonb, uuid, uuid) from public, anon;
grant execute on function public.purchase_request_open(text, jsonb, uuid, uuid) to authenticated;

-- ------------------------------------------------------------------------------
-- purchase_request_set_type: change a Direct request's type.
-- Its Requester, a purchasing member or a Super Admin. Writes a history line.
-- ------------------------------------------------------------------------------

create or replace function public.purchase_request_set_type(p_request_id uuid, p_type_id uuid)
returns public.purchase_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
  v_type public.purchase_request_types;
  v_before text;
  v_before_id uuid;
begin
  if v_actor is null then
    raise exception 'purchase_request_set_type: not signed in' using errcode = '42501';
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if v_req.id is null or not public.can_read_purchase_request(p_request_id) then
    raise exception 'purchase_request_set_type: request % not found', p_request_id using errcode = 'P0002';
  end if;
  if not (v_req.created_by = v_actor or public.purchase_request_can_manage_members(p_request_id)) then
    raise exception 'purchase_request_set_type: only the Requester, a purchasing member or a Super Admin may change the type' using errcode = '42501';
  end if;
  if v_req.deleted_at is not null then
    raise exception 'purchase_request_set_type: the request is deleted' using errcode = '22023';
  end if;
  if v_req.opportunity_id is not null then
    raise exception 'purchase_request_set_type: a request raised from an SOR is always the Project type' using errcode = '22023';
  end if;

  select * into v_type from public.purchase_request_types where id = p_type_id;
  if v_type.id is null then
    raise exception 'purchase_request_set_type: that type does not exist' using errcode = '22023';
  end if;
  if v_type.key = 'project' then
    raise exception 'purchase_request_set_type: the Project type is only for requests raised from an SOR' using errcode = '22023';
  end if;
  if v_req.type_id = v_type.id then
    raise exception 'purchase_request_set_type: nothing to change' using errcode = '22023';
  end if;
  if not v_type.active then
    raise exception 'purchase_request_set_type: the type "%" is switched off', v_type.label using errcode = '22023';
  end if;

  v_before_id := v_req.type_id;
  select label into v_before from public.purchase_request_types where id = v_before_id;

  update public.purchase_requests set type_id = v_type.id where id = p_request_id
  returning * into v_req;

  perform public._purchase_request_post_event(
    p_request_id, v_actor,
    format('Type changed from %s to %s.', coalesce(v_before, 'none'), v_type.label),
    jsonb_build_object('event', 'type_set', 'type_id', v_type.id, 'previous_type_id', v_before_id,
                       'from', v_before, 'to', v_type.label)
  );

  return v_req;
end;
$$;
comment on function public.purchase_request_set_type(uuid, uuid) is
  'The Requester, a purchasing member or a Super Admin changes a Direct request''s type to another type that is on (never Project). Posts a history line on the request.';

revoke all on function public.purchase_request_set_type(uuid, uuid) from public, anon;
grant execute on function public.purchase_request_set_type(uuid, uuid) to authenticated;

-- ------------------------------------------------------------------------------
-- purchase_request_queue: the body of 20270110120000, plus the type.
-- The return type changes, so it and its alias pr_queue are dropped and made
-- again with the same grants. pr_queue stays a thin alias with the same columns.
-- ------------------------------------------------------------------------------

drop function if exists public.pr_queue(uuid);
drop function if exists public.purchase_request_queue(uuid);

create function public.purchase_request_queue(p_request_id uuid default null)
returns table (
  id uuid,
  opportunity_id uuid,
  sales_reference text,
  project_title text,
  stage_name text,
  sor_closed text,
  buyer_id uuid,
  buyer_name text,
  buyer_avatar_path text,
  created_at timestamptz,
  updated_at timestamptz,
  item_count integer,
  open_count integer,
  last_activity_at timestamptz,
  sor_status text,
  title text,
  pr_number text,
  approval_state text,
  type_id uuid,
  type_key text,
  type_label text,
  created_by uuid
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    r.id,
    r.opportunity_id,
    coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no),
    o.project_title,
    fs.name,
    case when o.id is not null then public._sor_purchasing_closed_reason(o) end,
    r.buyer_id,
    b.name,
    b.avatar_path,
    r.created_at,
    r.updated_at,
    coalesce(i.item_count, 0)::integer,
    coalesce(i.open_count, 0)::integer,
    greatest(r.updated_at, m.last_message_at),
    o.status,
    r.title,
    r.pr_number,
    r.approval_state,
    r.type_id,
    t.key,
    t.label,
    r.created_by
  from public.purchase_requests r
  left join public.sales_opportunities o on o.id = r.opportunity_id
  left join public.flow_stages fs on fs.id = o.flow_stage_id
  left join public.employees b on b.id = r.buyer_id
  left join public.purchase_request_types t on t.id = r.type_id
  left join lateral (
    select
      count(*) as item_count,
      count(*) filter (where not public._purchase_request_item_is_closed(it.status)) as open_count
    from public.purchase_request_items it
    where it.request_id = r.id
      and it.removed_at is null
  ) i on true
  left join lateral (
    select max(msg.created_at) as last_message_at
    from public.purchase_request_messages msg
    where msg.request_id = r.id
  ) m on true
  where (p_request_id is null or r.id = p_request_id)
    and public.can_read_purchase_request(r.id)
  order by greatest(r.updated_at, m.last_message_at) desc nulls last, r.created_at desc;
$function$;

comment on function public.purchase_request_queue(uuid) is
  '#308, #179, #683, #1494: the Purchase Requests list — every Purchase Request the caller may read: a Project request with its SOR''s locked header (reference, project, Stage, and sor_closed: deleted or lost; sor_status, the legacy status for an SOR with no Flow Stage), the Buyer, item counts and last activity. A Direct request (no SOR) carries its title instead. Every request carries its pr_number (PR_0042), approval_state (waiting / approved / declined; null when opened before approval existed), its type (type_id, type_key, type_label) and who opened it (created_by). With p_request_id, that one request.';

create function public.pr_queue(p_request_id uuid default null)
returns table (
  id uuid,
  opportunity_id uuid,
  sales_reference text,
  project_title text,
  stage_name text,
  sor_closed text,
  buyer_id uuid,
  buyer_name text,
  buyer_avatar_path text,
  created_at timestamptz,
  updated_at timestamptz,
  item_count integer,
  open_count integer,
  last_activity_at timestamptz,
  sor_status text,
  title text,
  pr_number text,
  approval_state text,
  type_id uuid,
  type_key text,
  type_label text,
  created_by uuid
)
language sql
stable
security definer
set search_path = public
as $$
  select * from public.purchase_request_queue(p_request_id);
$$;

comment on function public.pr_queue(uuid) is
  '#506: alias of purchase_request_queue, kept so an older frontend keeps working.';

revoke all on function public.purchase_request_queue(uuid) from public, anon;
revoke all on function public.pr_queue(uuid) from public, anon;
grant execute on function public.purchase_request_queue(uuid) to authenticated;
grant execute on function public.pr_queue(uuid) to authenticated;
