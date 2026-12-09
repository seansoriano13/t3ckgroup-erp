-- ============================================================================
-- Hotfix 2026-12-09: prod ran out of memory and refused logins (11:41-12:06 Manila).
--
-- Bursts of requests pushed the Micro database past its memory. This takes the database work out of
-- the busiest calls. Same rules, same answers: who can see what does not change.
--
-- 1. Six one-row "who am I" checks were VOLATILE, which tells Postgres it may not reuse their answer
--    within a query. They only read the caller's own employees row, so STABLE is their true kind.
--    is_super_admin() alone sits in 83 read rules.
--
-- 2. Four busy functions looked the caller up again for every row they read (each lookup about 30 us,
--    more under load). They now look the caller up once per call:
--      * costing_is_open_anywhere   every profile read; up to 6 lookups per SOR, ~110-210 ms -> ~1 ms
--      * sor_my_deal_team_sor_ids   My work on the SORs page; 6 lookups per SOR
--      * sor_my_sors_facets         My work; sor_access_level 3 times per SOR (1.7 s mean on 2026-12-09)
--      * my_unread_notification_count  the bell badge; the notifications read rule asked again for every
--        one of the caller's notifications (4,680 for one person, ~145 ms). It now reads as its owner,
--        limited to the caller's own rows, which is exactly what that rule allows.
--
-- 3. sor_locked_summaries(ids): sor_locked_summary for many SORs in one call. My work asked it once per
--    SOR (7,074 calls on the morning of 2026-12-09, 151 for one person per page open). sor_locked_summary
--    now answers through it, so the two can never differ.
--
-- SAFE TO RUN more than once. Never raises errcode 40001.
-- ============================================================================

-- 1. ---------------------------------------------------------------------------------------------
alter function public.is_super_admin() stable;
alter function public.is_hr() stable;
alter function public.is_head() stable;
alter function public.can_edit_sales_flows() stable;
alter function public.can_manage_leaves() stable;
alter function public.is_role_simulator() stable;

-- 2. ---------------------------------------------------------------------------------------------
create or replace function public.costing_is_open_anywhere()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (select public.get_employee_id() as id)
  select coalesce(public.is_super_admin(), false)
    or public.has_purchasing_access()
    or exists (
      select 1 from public.sales_opportunities o, me
      where me.id is not null
        and (o.registered_by = me.id or o.deal_owner_id = me.id or o.closing_sales_id = me.id
          or o.support_sales_1_id = me.id or o.support_sales_2_id = me.id or o.sales_director_id = me.id)
    )
$function$;

create or replace function public.sor_my_deal_team_sor_ids()
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (select public.get_employee_id() as id)
  select o.id
  from public.sales_opportunities o, me
  where not o.is_deleted and not o.is_scratch
    and me.id in (o.registered_by, o.deal_owner_id, o.closing_sales_id,
                  o.support_sales_1_id, o.support_sales_2_id, o.sales_director_id)
$function$;

create or replace function public.sor_my_sors_facets(p_opportunity_ids uuid[])
 returns table(opportunity_id uuid, sor_code text, sale_type_name text, last_activity_at timestamp with time zone, client_name text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (
    select
      public.get_employee_id() as employee_id,
      public.is_super_admin() as is_super_admin,
      public.costing_on_list('final_acquire') or public.costing_on_list('evaluation') as costing_lister
  )
  select o.id, o.sor_code, st.name,
    -- Last activity and the client are shown to Full and Participant readers
    -- only, as elsewhere; a locked reader gets neither.
    case when a.level in ('full', 'participant') then
      greatest(
        o.updated_at,
        (select max(greatest(v.entered_at, v.left_at)) from public.sor_stage_visits v where v.opportunity_id = o.id),
        (select max(l.created_at) from public.sales_opportunity_logs l where l.opportunity_id = o.id)
      )
    end,
    case when a.level in ('full', 'participant') then o.client_name end
  from me
  cross join public.sales_opportunities o
  -- offset 0 keeps the level worked out once per SOR, not once per place it is used.
  cross join lateral (
    select public._sor_access_level_as(o.id, me.employee_id, me.is_super_admin, me.costing_lister) as level
    offset 0
  ) a
  left join public.sale_types st on st.id = o.sale_type_id
  where o.id = any (p_opportunity_ids)
    and a.level <> 'none'
$function$;

create or replace function public.my_unread_notification_count()
 returns integer
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (select public.get_employee_id() as id),
  mine as (
    select n.type, n.reference_id, n.is_read,
      case
        when n.reference_id is null then null
        when n.type in ('GROUP_TASK_COMMENT', 'GROUP_TASK_REACTION', 'GROUP_TASK_MENTION', 'COMMITTEE_TASK_COMMENT')
          then 'GROUP_TASK:' || n.reference_id::text
        when n.type = 'TASK_MENTION' then 'TASK:' || n.reference_id::text
        else null
      end as chat_key
    from public.notifications n
    join me on n.recipient_id = me.id
  )
  select (
    (select count(*) from mine where chat_key is null and not coalesce(is_read, false))
    + (select count(distinct chat_key) from mine where chat_key is not null and not coalesce(is_read, false))
  )::integer;
$function$;

-- 3. ---------------------------------------------------------------------------------------------
create or replace function public.sor_locked_summaries(p_opportunity_ids uuid[])
 returns table(opportunity_id uuid, sales_reference text, project_title text, current_stage_name text, is_restricted boolean)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with me as materialized (
    select
      public.get_employee_id() as employee_id,
      public.is_super_admin() as is_super_admin,
      public.costing_on_list('final_acquire') or public.costing_on_list('evaluation') as costing_lister
  )
  select
    o.id,
    o.sales_reference,
    o.project_title,
    fs.name,
    (
      (
        public.sor_is_deal_team(o, me.employee_id)
        or public.sor_always_sees(o, me.employee_id)
      )
      and public.sor_is_stage_shut_out(o, me.employee_id, o.flow_stage_id)
      and not me.is_super_admin
    )
  from me
  cross join public.sales_opportunities o
  cross join lateral (
    select public._sor_access_level_as(o.id, me.employee_id, me.is_super_admin, me.costing_lister) as level
    offset 0
  ) a
  left join public.flow_stages fs on fs.id = o.flow_stage_id
  where o.id = any (p_opportunity_ids)
    and a.level in ('full', 'participant', 'locked')
$function$;

revoke all on function public.sor_locked_summaries(uuid[]) from public, anon;
grant execute on function public.sor_locked_summaries(uuid[]) to authenticated, service_role;

create or replace function public.sor_locked_summary(p_opportunity_id uuid)
 returns table(sales_reference text, project_title text, current_stage_name text, is_restricted boolean)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select s.sales_reference, s.project_title, s.current_stage_name, s.is_restricted
  from public.sor_locked_summaries(array[p_opportunity_id]) s
$function$;
