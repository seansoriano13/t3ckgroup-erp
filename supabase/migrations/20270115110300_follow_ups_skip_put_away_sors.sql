-- SA12: follow-up reminders kept going out for deleted and archived SORs.
-- Deleting or archiving an SOR leaves its current Stage Visit open, and
-- sor_due_follow_ups only looked at open visits, so the hourly sweep kept
-- posting "Follow-up due" notes and notices on SORs that were put away.
-- Same function, now skipping put-away SORs. Restoring or un-archiving an SOR
-- brings its reminders back.
CREATE OR REPLACE FUNCTION public.sor_due_follow_ups(p_now timestamp with time zone DEFAULT now())
 RETURNS TABLE(opportunity_id uuid, stage_visit_id uuid, stage_id uuid, entered_at timestamp with time zone, every_days integer, recipients jsonb, due_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with open_visits as (
    select
      v.id as stage_visit_id,
      v.opportunity_id,
      v.flow_stage_id as stage_id,
      v.entered_at,
      so.flow_snapshot_id
    from public.sor_stage_visits v
    join public.sales_opportunities so on so.id = v.opportunity_id
    where v.left_at is null
      -- SA12: a deleted or archived SOR is put away; nobody should be reminded about it.
      and not coalesce(so.is_deleted, false)
      and so.archived_at is null
  ),
  cadences as (
    select
      ov.*,
      fu.value as follow_up_cfg
    from open_visits ov
    join public.flow_snapshots fs on fs.id = ov.flow_snapshot_id
    cross join lateral jsonb_array_elements(coalesce(fs.snapshot_data->'followUps', '[]'::jsonb)) as fu(value)
    where fu.value->>'id' = ov.stage_id::text
      and (fu.value->>'enabled')::boolean is true
      and (fu.value->>'everyDays') is not null
  ),
  last_logged as (
    select
      (metadata->>'stageVisitId')::uuid as stage_visit_id,
      max(created_at) as last_at
    from public.sales_opportunity_logs
    where metadata->>'event' = 'FOLLOW_UP_LOGGED'
    group by 1
  ),
  last_reminder as (
    select
      (metadata->>'stageVisitId')::uuid as stage_visit_id,
      max(created_at) as last_at
    from public.sales_opportunity_logs
    where metadata->>'event' = 'FOLLOW_UP_REMINDER'
    group by 1
  )
  select
    c.opportunity_id,
    c.stage_visit_id,
    c.stage_id,
    c.entered_at,
    (c.follow_up_cfg->>'everyDays')::integer as every_days,
    coalesce(c.follow_up_cfg->'recipients', '[]'::jsonb) as recipients,
    greatest(c.entered_at, coalesce(ll.last_at, c.entered_at), coalesce(lr.last_at, c.entered_at))
      + ((c.follow_up_cfg->>'everyDays')::integer) * interval '1 day' as due_at
  from cadences c
  left join last_logged ll on ll.stage_visit_id = c.stage_visit_id
  left join last_reminder lr on lr.stage_visit_id = c.stage_visit_id
  where
    greatest(c.entered_at, coalesce(ll.last_at, c.entered_at), coalesce(lr.last_at, c.entered_at))
      + ((c.follow_up_cfg->>'everyDays')::integer) * interval '1 day' <= p_now;
$function$;
