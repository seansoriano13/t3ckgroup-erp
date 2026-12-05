-- ============================================================================
-- #1495 (spec #1493): the Approval Center's Purchase Requests tab.
--   purchase_request_approval_queue(): the requests waiting for approval, for a Request approver
--   only (anyone else gets no rows). A request is listed while approval_state = 'waiting', it is not
--   deleted, and its SOR (when it has one) is not in a Lost stage. The filter is live, so a deal that
--   is reopened brings its unanswered requests back by itself.
-- The notification when a request opens ships with #1494 (trigger purchase_requests_approval_ask).
-- SAFE TO RUN more than once.
-- ============================================================================

create or replace function public.purchase_request_approval_queue()
returns table (
  id uuid,
  opportunity_id uuid,
  sales_reference text,
  project_title text,
  title text,
  pr_number text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id,
    r.opportunity_id,
    coalesce(nullif(o.sales_reference, ''), o.sor_code, o.opportunity_no),
    o.project_title,
    r.title,
    r.pr_number,
    r.created_by,
    e.name,
    r.created_at
  from public.purchase_requests r
  left join public.sales_opportunities o on o.id = r.opportunity_id
  left join public.employees e on e.id = r.created_by
  where public._is_request_approver(public.get_employee_id())
    and r.approval_state = 'waiting'
    and r.deleted_at is null
    and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost')
  order by r.created_at desc;
$$;
revoke all on function public.purchase_request_approval_queue() from public, anon;
grant execute on function public.purchase_request_approval_queue() to authenticated;
