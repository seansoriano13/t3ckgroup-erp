-- ==============================================================================
-- #1985 (spec #1984): a lost SOR asks when to try again.
--
-- One day on the SOR (try_again_on). On that day the Deal Owner sees it under
-- "Needs me today"; when the Deal Owner has left, the head of Sales does. Only the
-- functions below write the day, and every change leaves a history line (ADR 0061).
--
-- SAFE TO RUN more than once.
-- ==============================================================================

alter table public.sales_opportunities add column if not exists try_again_on date;

comment on column public.sales_opportunities.try_again_on is
  'The day to try a lost SOR again (#1985). Written only by sor_set_try_again, sor_close_for_good and mark_opportunity_lost_try_again; cleared when the SOR is no longer lost.';

create index if not exists sales_opportunities_try_again_idx
  on public.sales_opportunities (try_again_on) where try_again_on is not null;

-- Who the head of Sales is ----------------------------------------------------

-- A head of the Sales department: the one with no team of their own when there is
-- one, else every Sales head. Never a deleted employee.
create or replace function public._sor_is_sales_head(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  with heads as (
    select e.id, nullif(btrim(e.sub_department), '') as team
      from public.employees e
     where e.is_head and e.is_deleted is not true and upper(btrim(e.department)) = 'SALES'
  )
  select exists (
    select 1 from heads h
     where h.id = p_employee_id
       and (h.team is null or not exists (select 1 from heads x where x.team is null)));
$function$;

revoke all on function public._sor_is_sales_head(uuid) from public, anon, authenticated;

create or replace function public.sor_i_am_sales_head()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- Answers about the caller only.
  select public._sor_is_sales_head(public.get_employee_id());
$function$;

revoke all on function public.sor_i_am_sales_head() from public, anon;
grant execute on function public.sor_i_am_sales_head() to authenticated, service_role;

-- A lost SOR whose Deal Owner is no longer an employee (or that has none).
create or replace function public.sor_is_orphaned_lost(p_sor public.sales_opportunities)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: it says nothing the passed row and the directory do not.
  select case
    when coalesce(p_sor.is_deleted, false) then false
    when exists (select 1 from public.employees e
                  where e.id = p_sor.deal_owner_id and e.is_deleted is not true) then false
    else public._commission_is_lost(p_sor)
  end;
$function$;

revoke all on function public.sor_is_orphaned_lost(public.sales_opportunities) from public, anon;
grant execute on function public.sor_is_orphaned_lost(public.sales_opportunities) to authenticated, service_role;

-- The head of Sales reads those, to be able to act on the reminder.
drop policy if exists "sor_read_orphaned_lost" on public.sales_opportunities;
create policy "sor_read_orphaned_lost" on public.sales_opportunities
  for select to authenticated
  using ((select public.sor_i_am_sales_head()) and public.sor_is_orphaned_lost(sales_opportunities));

-- And acts on them as anyone who may move them does. Newest definition plus one arm.
CREATE OR REPLACE FUNCTION public._sor_access_level_as(p_opportunity_id uuid, p_employee_id uuid, p_is_super_admin boolean, p_costing_lister boolean DEFAULT NULL::boolean)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when not exists (select 1 from public.sales_opportunities where id = p_opportunity_id) then 'none'
    when p_is_super_admin then 'full'
    when exists (
      select 1 from public.sales_opportunities o
      where o.id = p_opportunity_id
        and (
          public.sor_is_deal_team(o, p_employee_id)
          or public.sor_always_sees(o, p_employee_id)
        )
    ) then 'full'
    -- #1985: a lost SOR whose Deal Owner has left is the head of Sales' to try again.
    when exists (
      select 1 from public.sales_opportunities o
      where o.id = p_opportunity_id and public.sor_is_orphaned_lost(o)
    ) and public._sor_is_sales_head(p_employee_id) then 'full'
    -- #545: the Final Acquire list or the Evaluation list, on an SOR that has a Costing Matrix.
    -- Independent of stage, mention and Stage Participants. Null = not worked out yet: work it out here,
    -- only when this arm is reached (as before).
    when coalesce(p_costing_lister, public.costing_on_list('final_acquire') or public.costing_on_list('evaluation'))
      and exists (select 1 from public.costing_matrices m where m.opportunity_id = p_opportunity_id)
    then 'participant'
    when exists (
      select 1 from public.sor_stage_participants p
      where p.opportunity_id = p_opportunity_id
        and p.employee_id = p_employee_id
        and p.closed_at is null
    ) then 'participant'
    -- #883: the Buyer and the SOR's Purchasing Incharge, while a Purchase Request has an open line.
    -- _purchase_request_buyer_access needs a Purchase Request on this SOR; skip the call when there is none.
    when exists (select 1 from public.purchase_requests r where r.opportunity_id = p_opportunity_id)
      and public._purchase_request_buyer_access(p_opportunity_id, p_employee_id) then 'participant'
    -- An open Mention Window, or the header grant on an SOR that still has no visit.
    when exists (
      select 1 from public.sor_mention_viewers m
      left join public.sor_stage_visits v on v.id = m.stage_visit_id
      where m.opportunity_id = p_opportunity_id
        and m.employee_id = p_employee_id
        and (
          (m.stage_visit_id is null
            and not exists (select 1 from public.sor_stage_visits sv where sv.opportunity_id = p_opportunity_id))
          -- v.id, not just v.left_at: a null grant left-joins to all-null v.
          or (v.id is not null and v.left_at is null and v.undone_at is null)
        )
    ) then 'participant'
    when exists (
      select 1 from public.sor_stage_participants p
      where p.opportunity_id = p_opportunity_id
        and p.employee_id = p_employee_id
    ) then 'locked'
    -- A Mention Window the SOR has since left, or a header grant it outgrew.
    when exists (
      select 1 from public.sor_mention_viewers m
      where m.opportunity_id = p_opportunity_id
        and m.employee_id = p_employee_id
    ) then 'locked'
    when exists (
      select 1 from public.purchase_request_members m
      join public.purchase_requests r on r.id = m.request_id
      where r.opportunity_id = p_opportunity_id
        and m.employee_id = p_employee_id
    ) then 'locked'
    else 'none'
  end
$function$;

-- A person who may move but not edit the SOR may still set the day.
CREATE OR REPLACE FUNCTION public.sor_guard_non_editor_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_skip text[] := array['flow_stage_id', 'contract_date', 'date_of_award', 'updated_at', 'sor_code'];
begin
  if auth.role() = 'service_role' or auth.uid() is null then
    return NEW;
  end if;

  if public.sor_can_edit_opportunity(OLD.id) then
    return NEW;
  end if;

  -- Mark as Lost and Reopen write the reason and the Stage it came from (SA3).
  if coalesce(current_setting('app.sor_lost_move', true), '') = 'on' then
    v_skip := v_skip || array['lost_reason_code', 'lost_reason', 'lost_from_flow_stage_id', 'lost_from_status'];
  end if;

  -- #1985: the day to try again is written by its own functions, which check who may.
  if coalesce(current_setting('app.sor_try_again', true), '') = 'on' then
    v_skip := v_skip || array['try_again_on'];
  end if;

  if (to_jsonb(NEW) - v_skip) is distinct from (to_jsonb(OLD) - v_skip) then
    raise exception 'You can move this SOR, but not edit it.' using errcode = '42501';
  end if;

  return NEW;
end;
$function$;

-- Keeping the day honest ------------------------------------------------------

-- Named to fire after the other BEFORE triggers: clearing the day must not look
-- like an edit to the guard that stops people who may only move the SOR.
create or replace function public.sor_keep_try_again()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_person boolean := auth.uid() is not null and coalesce(auth.role(), '') <> 'service_role';
  v_actor uuid;
  v_text text;
  v_meta jsonb;
begin
  if coalesce(current_setting('app.sor_try_again', true), '') = 'on' then
    return NEW;
  end if;

  if TG_OP = 'INSERT' then
    if v_person and NEW.try_again_on is not null then
      raise exception 'Set the day to try again from the SOR itself.' using errcode = '42501';
    end if;
    return NEW;
  end if;

  if v_person and NEW.try_again_on is distinct from OLD.try_again_on then
    raise exception 'Set the day to try again from the SOR itself.' using errcode = '42501';
  end if;

  if OLD.try_again_on is not null
     and (NEW.flow_stage_id is distinct from OLD.flow_stage_id or NEW.status is distinct from OLD.status)
     and not public._commission_is_lost(NEW) then
    NEW.try_again_on := null;
    v_actor := public.get_employee_id();
    v_text := 'Try again day removed (was ' || to_char(OLD.try_again_on, 'Mon FMDD, YYYY') || '): the SOR is no longer Lost.';
    v_meta := jsonb_build_object('event', 'TRY_AGAIN_CLEARED', 'from', OLD.try_again_on, 'to', null, 'employeeId', v_actor);
    insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
    values (NEW.id, v_actor, 'SYSTEM', v_text, v_meta);
    insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
    values (v_actor, 'OPPORTUNITY', NEW.id::text, v_text, 'SYSTEM', v_meta);
  end if;

  return NEW;
end;
$function$;

revoke all on function public.sor_keep_try_again() from public, anon, authenticated;

drop trigger if exists zz_sor_keep_try_again on public.sales_opportunities;
create trigger zz_sor_keep_try_again
  before insert or update on public.sales_opportunities
  for each row execute function public.sor_keep_try_again();

-- Reopening an SOR whose Deal Owner has left ------------------------------------

-- Reopen alone would leave it with the leaver, where nobody may be able to open it.
-- So it is refused, and sor_reopen_with_owner names the new Deal Owner in the same go.
create or replace function public.sor_reopen_needs_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if auth.uid() is not null and coalesce(auth.role(), '') <> 'service_role'
     and coalesce(current_setting('app.sor_reopen_owner', true), '') <> 'on'
     and (NEW.flow_stage_id is distinct from OLD.flow_stage_id or NEW.status is distinct from OLD.status)
     and public.sor_is_orphaned_lost(OLD)
     and not public._commission_is_lost(NEW) then
    raise exception 'Choose who the new Deal Owner is: the last one no longer works here, or there is none.'
      using errcode = 'P0001', hint = 'NEEDS_DEAL_OWNER';
  end if;
  return NEW;
end;
$function$;

revoke all on function public.sor_reopen_needs_owner() from public, anon, authenticated;

drop trigger if exists zz_sor_reopen_needs_owner on public.sales_opportunities;
create trigger zz_sor_reopen_needs_owner
  before update on public.sales_opportunities
  for each row execute function public.sor_reopen_needs_owner();

create or replace function public.sor_reopen_with_owner(p_opportunity_id uuid, p_deal_owner_id uuid)
returns public.sales_opportunities
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_opp public.sales_opportunities;
  v_old_name text;
  v_new_name text;
  v_text text;
  v_meta jsonb;
begin
  select * into v_opp from public.sales_opportunities
    where id = p_opportunity_id and coalesce(is_deleted, false) = false
    for update;
  if v_opp.id is null then
    raise exception 'Reopen: that SOR could not be found.' using errcode = 'P0002';
  end if;
  -- Changing the Deal Owner is an edit of the SOR, so the same people may.
  if v_actor is null or not coalesce(public.sor_can_edit_opportunity(v_opp.id), false) then
    raise exception 'You do not have access to change the Deal Owner of this SOR.' using errcode = '42501';
  end if;
  if not public.sor_is_orphaned_lost(v_opp) then
    raise exception 'Reopen: this SOR still has its Deal Owner, or is not Lost.' using errcode = 'P0001';
  end if;
  select e.name into v_new_name from public.employees e where e.id = p_deal_owner_id and e.is_deleted is not true;
  if not found then
    raise exception 'Name a new Deal Owner who still works here.' using errcode = '22023';
  end if;
  select e.name into v_old_name from public.employees e where e.id = v_opp.deal_owner_id;

  -- Reopen first, while the access to this orphaned SOR still holds. It checks who may.
  perform set_config('app.sor_reopen_owner', 'on', true);
  perform public.reopen_opportunity(p_opportunity_id);
  perform set_config('app.sor_reopen_owner', 'off', true);

  update public.sales_opportunities set deal_owner_id = p_deal_owner_id
    where id = v_opp.id returning * into v_opp;

  v_text := format('Deal Owner changed from "%s" to "%s"', coalesce(v_old_name, 'None'), v_new_name);
  v_meta := jsonb_build_object('event', 'DEAL_OWNER_CHANGED', 'to', p_deal_owner_id, 'employeeId', v_actor);
  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
  values (v_opp.id, v_actor, 'SYSTEM', v_text, v_meta);
  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'OPPORTUNITY', v_opp.id::text, v_text, 'SYSTEM', v_meta);

  return v_opp;
end;
$function$;

revoke all on function public.sor_reopen_with_owner(uuid, uuid) from public, anon;
grant execute on function public.sor_reopen_with_owner(uuid, uuid) to authenticated, service_role;

-- Writing the day -------------------------------------------------------------

-- The people who may mark it Lost or Reopen it (the head of Sales has Full access
-- to an orphaned one, above).
create or replace function public._sor_may_try_again(p_sor public.sales_opportunities, p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select p_employee_id is not null
     and public.sor_access_level(p_sor.id) = 'full'
     and not (coalesce(p_sor.lost_from_flow_stage_id, p_sor.flow_stage_id) is not null
              and public.sor_is_stage_shut_out(p_sor, p_employee_id,
                    coalesce(p_sor.lost_from_flow_stage_id, p_sor.flow_stage_id)));
$function$;

revoke all on function public._sor_may_try_again(public.sales_opportunities, uuid) from public, anon, authenticated;

-- One write for both ways: a day, or none (Close for good).
create or replace function public._sor_write_try_again(p_opportunity_id uuid, p_day date)
returns public.sales_opportunities
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated; the check is below for the callers.
declare
  v_actor uuid := public.get_employee_id();
  v_opp public.sales_opportunities;
  v_old date;
  v_text text;
  v_meta jsonb;
begin
  select * into v_opp from public.sales_opportunities
    where id = p_opportunity_id and coalesce(is_deleted, false) = false
    for update;
  if v_opp.id is null then
    raise exception 'That SOR could not be found.' using errcode = 'P0002';
  end if;
  if not public._sor_may_try_again(v_opp, v_actor) then
    raise exception 'You do not have access to set when to try this SOR again.' using errcode = '42501';
  end if;
  if not public._commission_is_lost(v_opp) then
    raise exception 'Only a Lost SOR can be tried again.' using errcode = 'P0001';
  end if;

  v_old := v_opp.try_again_on;
  if v_old is not distinct from p_day then
    return v_opp;
  end if;

  perform set_config('app.sor_try_again', 'on', true);
  update public.sales_opportunities set try_again_on = p_day
    where id = v_opp.id returning * into v_opp;
  perform set_config('app.sor_try_again', 'off', true);

  v_text := case
    when p_day is null then 'Closed for good: the SOR stays Lost and will not come back (was set for '
                            || to_char(v_old, 'Mon FMDD, YYYY') || ').'
    when v_old is null then 'Try again on ' || to_char(p_day, 'Mon FMDD, YYYY') || '.'
    else 'Try again day changed from ' || to_char(v_old, 'Mon FMDD, YYYY') || ' to ' || to_char(p_day, 'Mon FMDD, YYYY') || '.'
  end;
  v_meta := jsonb_build_object(
    'event', case when p_day is null then 'TRY_AGAIN_CLOSED' when v_old is null then 'TRY_AGAIN_SET' else 'TRY_AGAIN_CHANGED' end,
    'from', v_old, 'to', p_day, 'employeeId', v_actor);
  insert into public.sales_opportunity_logs (opportunity_id, author_id, type, content, metadata)
  values (v_opp.id, v_actor, 'SYSTEM', v_text, v_meta);
  insert into public.system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'OPPORTUNITY', v_opp.id::text, v_text, 'SYSTEM', v_meta);

  return v_opp;
end;
$function$;

revoke all on function public._sor_write_try_again(uuid, date) from public, anon, authenticated;

create or replace function public.sor_set_try_again(p_opportunity_id uuid, p_day date)
returns public.sales_opportunities
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  -- _sor_write_try_again checks who the caller is (_sor_may_try_again).
  if p_day is null or p_day <= (now() at time zone 'Asia/Manila')::date then
    raise exception 'Pick a day after today.' using errcode = 'P0001';
  end if;
  return public._sor_write_try_again(p_opportunity_id, p_day);
end;
$function$;

create or replace function public.sor_close_for_good(p_opportunity_id uuid)
returns public.sales_opportunities
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  -- _sor_write_try_again checks who the caller is (_sor_may_try_again).
  return public._sor_write_try_again(p_opportunity_id, null);
end;
$function$;

-- Mark as Lost with a day, in one transaction: mark_opportunity_lost checks who
-- may and writes the Lost line, sor_set_try_again the day and its line.
create or replace function public.mark_opportunity_lost_try_again(
  p_opportunity_id uuid, p_reason_code text, p_note text, p_lost_stage_id uuid, p_try_again_on date)
returns public.sales_opportunities
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  -- Both calls check the caller (get_employee_id) themselves.
  perform public.mark_opportunity_lost(p_opportunity_id, p_reason_code, p_note, p_lost_stage_id);
  return public.sor_set_try_again(p_opportunity_id, p_try_again_on);
end;
$function$;

-- Reading ----------------------------------------------------------------------

-- The SORs to try again today (Manila), for the caller: their own as Deal Owner,
-- or, for the head of Sales, those whose Deal Owner has left.
create or replace function public.sor_try_again_due()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  -- Answers for the caller only (get_employee_id).
  with me as materialized (
    select public.get_employee_id() as id, public.sor_i_am_sales_head() as heads_sales
  )
  select o.id
    from me
    join public.sales_opportunities o on o.try_again_on <= (now() at time zone 'Asia/Manila')::date
   where me.id is not null
     and o.is_deleted is not true
     and o.archived_at is null
     and o.is_scratch is not true
     and o.is_retail is not true
     and public._commission_is_lost(o)
     and case
           when exists (select 1 from public.employees e
                         where e.id = o.deal_owner_id and e.is_deleted is not true)
           then o.deal_owner_id = me.id
           else me.heads_sales
         end
   order by o.try_again_on, o.id;
$function$;

-- What the SOR window shows on a Lost SOR: why, the day, the work already done,
-- and whether the caller may act. Null when it is not Lost or not theirs to read in full.
create or replace function public.sor_try_again_card(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_opp public.sales_opportunities;
begin
  if v_me is null or public.sor_access_level(p_opportunity_id) is distinct from 'full' then
    return null;
  end if;
  select * into v_opp from public.sales_opportunities where id = p_opportunity_id and is_deleted is not true;
  if v_opp.id is null or not public._commission_is_lost(v_opp) then
    return null;
  end if;
  return jsonb_build_object(
    'tryAgainOn', v_opp.try_again_on,
    'reasonCode', v_opp.lost_reason_code,
    'note', v_opp.lost_reason,
    'canWrite', public._sor_may_try_again(v_opp, v_me),
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object('name', s.name, 'enteredAt', v.entered_at) order by v.sequence)
        from public.sor_stage_visits v
        join public.flow_stages s on s.id = v.flow_stage_id
       where v.opportunity_id = v_opp.id
         and v.undone_at is null
         and v.flow_stage_id is distinct from v_opp.flow_stage_id
         and not public.sor_is_stage_shut_out(v_opp, v_me, v.flow_stage_id)), '[]'::jsonb),
    'tasksDone',
      (select count(*) from public.tasks t where t.opportunity_id = v_opp.id and t.status = 'COMPLETED')
      + (select count(*) from public.committee_tasks c
          where c.opportunity_id = v_opp.id and c.status in ('HR_PENDING', 'HR_VERIFIED')));
end;
$function$;

revoke all on function public.sor_set_try_again(uuid, date) from public, anon;
revoke all on function public.sor_close_for_good(uuid) from public, anon;
revoke all on function public.mark_opportunity_lost_try_again(uuid, text, text, uuid, date) from public, anon;
revoke all on function public.sor_try_again_due() from public, anon;
revoke all on function public.sor_try_again_card(uuid) from public, anon;
grant execute on function public.sor_set_try_again(uuid, date) to authenticated, service_role;
grant execute on function public.sor_close_for_good(uuid) to authenticated, service_role;
grant execute on function public.mark_opportunity_lost_try_again(uuid, text, text, uuid, date) to authenticated, service_role;
grant execute on function public.sor_try_again_due() to authenticated, service_role;
grant execute on function public.sor_try_again_card(uuid) to authenticated, service_role;
