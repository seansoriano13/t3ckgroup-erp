-- #1611 (spec #1596): "Actions per module" on the Usage tab.
--
-- One read counts the rows of every log table the app keeps, per module and per Manila day, for a range of
-- up to 90 days. Nothing that exists changes: one new function, and a date index on each log table that
-- had none. Safe to run twice, and safe on a live database: an older copy of the app never calls it.
--
--   usage_module_actions()  Super Admin only. A module's actions are the rows its log tables gained that
--                           day. The days are Asia/Manila days. The range is turned into two moments
--                           (the first instant of the first day, the first instant after the last day) and
--                           each table is filtered on its raw created_at with >= and <, so a plain index
--                           on created_at is used. Only days with actions are returned.
--
-- The log tables, by module (CONTEXT.md names):
--   Tasks             task_activity
--   Group Tasks       committee_task_activity, committee_task_logs
--   SORs              sales_opportunity_logs
--   IPAS              ipas_events, ipas_signer_list_log
--   S0 Evaluation     costing_events
--   Activities        meeting_request_events
--   Transmittals      pms_handoff_events (Transmittals and Packing Lists)
--   System log        system_audit_logs
-- Not counted: revenue_activity_logs (no screen writes it, and its policies were closed in #1402), and the
-- Chat message tables (a message is a conversation, not a logged action).

-- A date index on every log table that had none. ipas_signer_list_log already has one (created_at desc).
create index if not exists task_activity_created_at_idx on public.task_activity (created_at);
create index if not exists committee_task_activity_created_at_idx on public.committee_task_activity (created_at);
create index if not exists committee_task_logs_created_at_idx on public.committee_task_logs (created_at);
create index if not exists sales_opportunity_logs_created_at_idx on public.sales_opportunity_logs (created_at);
create index if not exists ipas_events_created_at_idx on public.ipas_events (created_at);
create index if not exists costing_events_created_at_idx on public.costing_events (created_at);
create index if not exists meeting_request_events_created_at_idx on public.meeting_request_events (created_at);
create index if not exists pms_handoff_events_created_at_idx on public.pms_handoff_events (created_at);
create index if not exists system_audit_logs_created_at_idx on public.system_audit_logs (created_at);

-- Returns { "modules": [every module name, in display order], "counts": [{ "module", "day", "actions" }] }.
create or replace function public.usage_module_actions(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path to public, pg_temp
as $function$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_counts jsonb;
begin
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'Only Super Admin can read usage.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 89 then
    raise exception 'Pick a range of 1 to 90 days.' using errcode = '22023';
  end if;

  v_start := p_from::timestamp at time zone 'Asia/Manila';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Manila';

  select coalesce(jsonb_agg(jsonb_build_object('module', t.module, 'day', t.day, 'actions', t.actions) order by t.module, t.day), '[]'::jsonb)
    into v_counts
    from (
      select u.module, u.day, count(*)::integer as actions
        from (
          select 'Tasks'::text as module, (a.created_at at time zone 'Asia/Manila')::date as day
            from public.task_activity a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'Group Tasks', (a.created_at at time zone 'Asia/Manila')::date
            from public.committee_task_activity a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'Group Tasks', (a.created_at at time zone 'Asia/Manila')::date
            from public.committee_task_logs a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'SORs', (a.created_at at time zone 'Asia/Manila')::date
            from public.sales_opportunity_logs a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'IPAS', (a.created_at at time zone 'Asia/Manila')::date
            from public.ipas_events a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'IPAS', (a.created_at at time zone 'Asia/Manila')::date
            from public.ipas_signer_list_log a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'S0 Evaluation', (a.created_at at time zone 'Asia/Manila')::date
            from public.costing_events a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'Activities', (a.created_at at time zone 'Asia/Manila')::date
            from public.meeting_request_events a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'Transmittals', (a.created_at at time zone 'Asia/Manila')::date
            from public.pms_handoff_events a where a.created_at >= v_start and a.created_at < v_end
          union all
          select 'System log', (a.created_at at time zone 'Asia/Manila')::date
            from public.system_audit_logs a where a.created_at >= v_start and a.created_at < v_end
        ) u
       group by u.module, u.day
    ) t;

  return jsonb_build_object(
    'modules', jsonb_build_array('Tasks', 'Group Tasks', 'SORs', 'IPAS', 'S0 Evaluation', 'Activities', 'Transmittals', 'System log'),
    'counts', v_counts
  );
end;
$function$;

revoke all on function public.usage_module_actions(date, date) from public, anon;
grant execute on function public.usage_module_actions(date, date) to authenticated;
