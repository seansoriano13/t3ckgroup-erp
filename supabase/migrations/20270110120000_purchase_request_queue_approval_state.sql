-- ============================================================================
-- The Purchase Requests list shows each request's approval (#1494).
--
-- purchase_request_queue gains approval_state (waiting / approved / declined;
-- null for a request opened before approval existed), read straight from
-- purchase_requests.approval_state, the fact the approval writes.
-- The return type changes, so the function is dropped and made again with the
-- same grants. Its old-name alias pr_queue keeps its own columns and now names
-- them, so the new column doesn't break it.
-- SAFE TO RUN more than once.
-- ============================================================================

drop function if exists public.pr_queue(uuid);
drop function if exists public.purchase_request_queue(uuid);

-- Body as of 20261229170000_purchase_request_item_edit_remove, plus approval_state.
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
  approval_state text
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
    r.approval_state
  from public.purchase_requests r
  left join public.sales_opportunities o on o.id = r.opportunity_id
  left join public.flow_stages fs on fs.id = o.flow_stage_id
  left join public.employees b on b.id = r.buyer_id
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
  '#308, #179, #683, #1494: the Purchase Requests list — every Purchase Request the caller may read: a Project request with its SOR''s locked header (reference, project, Stage, and sor_closed: deleted or lost; sor_status, the legacy status for an SOR with no Flow Stage), the Buyer, item counts and last activity. A Direct request (no SOR) carries its title instead. Every request carries its pr_number (PR_0042) and approval_state (waiting / approved / declined; null when opened before approval existed). With p_request_id, that one request.';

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
  pr_number text
)
language sql
stable
security definer
set search_path = public
as $$
  select q.id, q.opportunity_id, q.sales_reference, q.project_title, q.stage_name, q.sor_closed,
         q.buyer_id, q.buyer_name, q.buyer_avatar_path, q.created_at, q.updated_at, q.item_count,
         q.open_count, q.last_activity_at, q.sor_status, q.title, q.pr_number
    from public.purchase_request_queue(p_request_id) q;
$$;

comment on function public.pr_queue(uuid) is
  '#506: alias of purchase_request_queue, kept so an older frontend keeps working.';

revoke all on function public.purchase_request_queue(uuid) from public, anon;
revoke all on function public.pr_queue(uuid) from public, anon;
grant execute on function public.purchase_request_queue(uuid) to authenticated;
grant execute on function public.pr_queue(uuid) to authenticated;
