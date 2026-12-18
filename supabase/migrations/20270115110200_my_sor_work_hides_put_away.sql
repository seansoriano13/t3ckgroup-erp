-- SA11: My SOR work hid archived SORs with a plain read of sales_opportunities,
-- which only Super Admin, the Deal Team and Always-sees may read. Everyone
-- else (Stage Participants, mentioned people, buyers, people with a task on
-- the SOR) got nothing back, so archived SORs stayed on their list. Deleted
-- SORs were never checked at all: a deleted SOR kept showing for anyone with a
-- window, a task, a group task part or a purchase request on it.
--
-- This returns which of the given SORs are put away (archived or deleted),
-- limited to SORs the caller has some link to, so it tells nobody anything
-- about SORs they have never been on.
create or replace function public.sor_put_away_among(p_opportunity_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path to 'public'
as $function$
  with me as materialized (
    select public.get_employee_id() as employee_id, public.is_super_admin() as is_super_admin
  )
  select o.id
  from me
  cross join public.sales_opportunities o
  where o.id = any (p_opportunity_ids)
    and (o.archived_at is not null or coalesce(o.is_deleted, false))
    and (
      me.is_super_admin
      or public._sor_access_level_as(o.id, me.employee_id, me.is_super_admin) <> 'none'
      or exists (select 1 from public.tasks t where t.opportunity_id = o.id and t.logged_by = me.employee_id)
      or exists (
        select 1 from public.committee_task_members m
        join public.committee_tasks c on c.id = m.committee_task_id
        where c.opportunity_id = o.id and m.employee_id = me.employee_id
      )
      or exists (select 1 from public.purchase_requests r where r.opportunity_id = o.id and r.buyer_id = me.employee_id)
    )
  order by o.id
$function$;

comment on function public.sor_put_away_among(uuid[]) is
  'SA11: which of these SORs are archived or deleted, among SORs the caller has a link to. My SOR work leaves them out.';

revoke all on function public.sor_put_away_among(uuid[]) from public, anon;
grant execute on function public.sor_put_away_among(uuid[]) to authenticated, service_role;
