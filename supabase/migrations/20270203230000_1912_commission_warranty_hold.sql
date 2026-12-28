-- #1912 (spec #1898): Warranty Hold. The client may keep back a part of the contract until the warranty ends. Finance
-- records it with the Full Collection tick, and the SOR counts as collected without it. The same part of every share
-- waits. When Finance records the day the money came back, that part joins the next release whose cut-off it meets, as
-- a line of its own: an SOR has at most one line for each of its two parts, 'main' and 'warranty'.
--
-- The two parts are cut from one whole. A person's whole share is rounded once, what waits is rounded, and what is
-- paid now is the rest, so they add up to the centavo. Whichever part is approved first keeps the whole in its fixed
-- copy ('full'), and the other part comes from there: a later rate, holder or contract value cannot come between them.
-- The cuts, the KPI Score and the Regular rule are read for each line on its own release, as for any line.
--
-- With nothing kept back no figure and no answer has anything new in it, but for the part of a release line ('main').
-- Safe to run twice.

-- What is recorded -----------------------------------------------------------------------------------------
-- 'amount' is what the client keeps back on a Full Collection tick, and what came back on a 'warranty_return': zero
-- when nothing ever does, which has no date. 'note' is why it was not all of it.
alter table public.commission_release_conditions add column if not exists amount numeric(18,2);
alter table public.commission_release_conditions add column if not exists note text;
-- What the amount was of the contract value on the day it was recorded, so that an undone line still says it after the
-- contract value changes.
alter table public.commission_release_conditions add column if not exists percent numeric;
comment on column public.commission_release_conditions.amount is
  'Full Collection: the part of the contract the client keeps back until the warranty ends, null for none. warranty_return: what came back of it, zero for nothing.';
comment on column public.commission_release_conditions.note is 'warranty_return: why the client did not return all of it.';
comment on column public.commission_release_conditions.percent is 'What the amount was of the contract value when it was recorded, for the history lines.';
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_condition_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_condition_check
  check (condition in ('full_collection', 'finance_validation', 'project_completion', 'hr_clearance', 'warranty_return'));
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_check
  check ((condition = 'full_collection' or (condition = 'warranty_return' and amount > 0)) = (collected_on is not null));
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_amount_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_amount_check
  check (amount is null or (condition = 'full_collection' and amount > 0) or (condition = 'warranty_return' and amount >= 0));
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_return_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_return_check
  check (condition <> 'warranty_return' or amount is not null);
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_note_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_note_check
  check (note is null or condition = 'warranty_return');

-- Once per part --------------------------------------------------------------------------------------------
alter table public.commission_release_lines add column if not exists part text not null default 'main';
alter table public.commission_release_lines drop constraint if exists commission_release_lines_part_check;
alter table public.commission_release_lines add constraint commission_release_lines_part_check check (part in ('main', 'warranty'));
comment on column public.commission_release_lines.part is
  'Which part of the SOR this line pays: main, or warranty for the part the client kept back until the warranty ended (#1912).';
drop index if exists public.commission_release_lines_one_release_key;
create unique index commission_release_lines_one_release_key on public.commission_release_lines (opportunity_id, part) where status in ('in_release', 'paid_outside');
drop index if exists public.commission_release_lines_release_sor_key;
create unique index commission_release_lines_release_sor_key on public.commission_release_lines (release_id, opportunity_id, part);
alter table public.commission_release_events add column if not exists part text not null default 'main';
alter table public.commission_release_events drop constraint if exists commission_release_events_part_check;
alter table public.commission_release_events add constraint commission_release_events_part_check check (part in ('main', 'warranty'));

-- A case decided after both parts were paid takes from each: one row per release that paid.
alter table public.commission_negligence_charges drop constraint if exists commission_negligence_charges_pkey;
alter table public.commission_negligence_charges add constraint commission_negligence_charges_pkey primary key (case_id, employee_id, paid_release_id);

-- These get one more argument, so the old one goes: two of the same name would be ambiguous.
drop function if exists public.commission_tick_condition(uuid, text, date);
drop function if exists public._commission_sor_released(uuid);
drop function if exists public._commission_release_sync(uuid, text, uuid);
drop function if exists public._commission_release_takes_sor(public.commission_releases, uuid);
drop function if exists public._commission_sor_release(public.sales_opportunities);
drop function if exists public._commission_release_line_figures(uuid);
drop function if exists public._commission_cut_adjustment(uuid, uuid, uuid, uuid, boolean, jsonb);
drop function if exists public._commission_share_steps(uuid, uuid, uuid, uuid, boolean, jsonb);

-- A tick keeps what the client keeps back, and one more tick says what came back ----------------------------
CREATE OR REPLACE FUNCTION public._commission_may_tick(p_condition text, p_opportunity_id uuid, p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
     where e.id = p_employee_id and not coalesce(e.is_deleted, false)
       and (exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin'))
            or case p_condition
                 when 'full_collection' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 when 'finance_validation' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 -- What came back of the part kept back for the warranty (#1912).
                 when 'warranty_return' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 when 'hr_clearance' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('hr'))
                 when 'project_completion' then exists (
                   select 1 from public._commission_sor_holders_on(p_opportunity_id, (now() at time zone 'Asia/Manila')::date) h
                     join commission_positions p on p.id = h.position_id
                     join commission_departments d on d.id = p.department_id and d.key = 'operations'
                    where h.employee_id = e.id)
                 else false
               end));
$function$;

CREATE OR REPLACE FUNCTION public._commission_sor_released(p_opportunity_id uuid, p_part text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.commission_release_lines l
      join public.commission_releases r on r.id = l.release_id and r.status <> 'draft'
     where l.opportunity_id = p_opportunity_id and l.status = 'in_release' and l.part = coalesce(p_part, l.part));
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_conditions_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- What came back can be put right until its own line is approved: the first part may be paid long before.
  if public._commission_sor_released(old.opportunity_id, case when old.condition = 'warranty_return' then 'warranty' end) then
    raise exception 'This SOR is on an Approved Commission Release, so its Release Conditions cannot be undone.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_sync(p_opportunity_id uuid, p_reason text, p_actor uuid, p_part text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Waits for an unfinished save of the SOR, and makes the next one wait for this tick.
  perform 1 from sales_opportunities where id = p_opportunity_id for share;
  perform public._commission_lock_releases(false);
  if p_reason is not null and public._commission_sor_released(p_opportunity_id, p_part) then
    raise exception 'This SOR is on an Approved Commission Release, so its Release Conditions cannot be undone.' using errcode = 'AP409';
  end if;
  perform public._commission_release_place(p_opportunity_id, p_reason, p_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_tick_condition(p_opportunity_id uuid, p_condition text, p_collected_on date DEFAULT NULL::date, p_held_back numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_sor sales_opportunities;
  v_held numeric := round(p_held_back, 2);
  v_before numeric;
begin
  if p_condition is null or p_condition not in ('full_collection', 'finance_validation', 'project_completion', 'hr_clearance') then
    raise exception 'This Release Condition cannot be ticked.' using errcode = '22023';
  end if;
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick(p_condition, p_opportunity_id, v_actor) then
    raise exception 'You are not allowed to tick this Release Condition.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  if not public._commission_sor_eligible(v_sor) then
    raise exception 'Retail, scratch, deleted and lost SORs have no Release Conditions.' using errcode = '22023';
  end if;
  if p_condition = 'full_collection' and p_collected_on is null then
    raise exception 'Give the date the client finished paying.' using errcode = '22023';
  end if;
  -- What was paid outside the app was worked out with the part kept back then. Another one now would pay some of it
  -- again, or never (#1912).
  if p_condition = 'full_collection' and exists (
       select 1 from commission_release_lines where opportunity_id = p_opportunity_id and status = 'paid_outside') then
    select amount into v_before from commission_release_conditions
     where opportunity_id = p_opportunity_id and condition = 'full_collection' order by ticked_at desc limit 1;
    if v_held is distinct from v_before then
      raise exception 'This SOR, or a part of it, is already marked paid outside the app, so the part kept back for the warranty cannot change. Tick Full Collection again %.',
        case when v_before is null then 'with nothing kept back' else 'with the same amount kept back as before' end using errcode = 'AP409';
    end if;
  -- The part the client keeps back until the warranty ends. Written this way round, so that NaN is refused too.
  elsif v_held is not null then
    if p_condition <> 'full_collection' then
      raise exception 'Only Full Collection takes a part kept back for the warranty.' using errcode = '22023';
    elsif not (v_held > 0 and v_held < 'Infinity') then
      raise exception 'The part kept back must be more than zero.' using errcode = '22023';
    elsif coalesce(v_sor.expected_value, 0) <= 0 then
      raise exception 'Give the SOR its contract value first, then the part kept back.' using errcode = '22023';
    elsif v_held >= v_sor.expected_value then
      raise exception 'The part kept back must be less than the contract value.' using errcode = '22023';
    end if;
  end if;

  begin
    insert into commission_release_conditions (opportunity_id, condition, collected_on, amount, percent, ticked_by)
    values (p_opportunity_id, p_condition, case when p_condition = 'full_collection' then p_collected_on end, v_held,
            round(v_held * 100 / greatest(v_sor.expected_value, v_held), 2), v_actor);
  exception when unique_violation then
    raise exception 'This Release Condition is already ticked.' using errcode = '23505';
  end;

  perform public._commission_release_sync(p_opportunity_id, null, v_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_undo_condition(p_opportunity_id uuid, p_condition text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick(p_condition, p_opportunity_id, v_actor) then
    raise exception 'You are not allowed to undo this Release Condition.' using errcode = '42501';
  end if;
  if v_reason = '' then
    raise exception 'Give a reason for undoing this.' using errcode = '22023';
  end if;

  update commission_release_conditions
     set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
   where opportunity_id = p_opportunity_id and condition = p_condition and undone_at is null;
  if not found then
    raise exception 'This Release Condition is not ticked.' using errcode = 'P0002';
  end if;
  -- What came back belongs to the part kept back, which goes with this tick.
  if p_condition = 'full_collection' then
    update commission_release_conditions
       set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
     where opportunity_id = p_opportunity_id and condition = 'warranty_return' and undone_at is null;
  end if;

  perform public._commission_release_sync(p_opportunity_id, v_reason, v_actor, case when p_condition = 'warranty_return' then 'warranty' end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_record_warranty_return(p_opportunity_id uuid, p_returned_on date, p_amount numeric DEFAULT NULL::numeric, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_sor sales_opportunities;
  v_tick commission_release_conditions;
  v_amount numeric;
begin
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick('warranty_return', p_opportunity_id, v_actor) then
    raise exception 'Only Finance or a Super Admin can record what the client returned.' using errcode = '42501';
  end if;
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if not found then
    raise exception 'SOR not found.' using errcode = 'P0002';
  end if;
  if not public._commission_sor_eligible(v_sor) then
    raise exception 'Retail, scratch, deleted and lost SORs have no Release Conditions.' using errcode = '22023';
  end if;
  select * into v_tick from commission_release_conditions
   where opportunity_id = p_opportunity_id and condition = 'full_collection' and undone_at is null and amount is not null;
  if not found then
    raise exception 'No part of this contract is kept back for the warranty.' using errcode = 'P0002';
  end if;

  -- No amount: all of it. Zero: the client never returned it, so there is no day either.
  v_amount := round(coalesce(p_amount, v_tick.amount), 2);
  if not (v_amount >= 0 and v_amount <= v_tick.amount) then
    raise exception 'What came back must be from zero to the part kept back.' using errcode = '22023';
  end if;
  if v_amount < v_tick.amount and v_reason is null then
    raise exception 'Give a reason why the client did not return all of it.' using errcode = '22023';
  end if;
  if v_amount > 0 and p_returned_on is null then
    raise exception 'Give the date the client returned the money.' using errcode = '22023';
  end if;
  if v_amount > 0 and p_returned_on < v_tick.collected_on then
    raise exception 'The client cannot return it before the day of Full Collection, %.', to_char(v_tick.collected_on, 'FMMon FMDD, YYYY')
      using errcode = '22023';
  end if;

  begin
    insert into commission_release_conditions (opportunity_id, condition, collected_on, amount, percent, note, ticked_by)
    values (p_opportunity_id, 'warranty_return', case when v_amount > 0 then p_returned_on end, v_amount,
            (select round(v_amount * 100 / h.contract, 2) from public._commission_hold_of(p_opportunity_id) h), v_reason, v_actor);
  exception when unique_violation then
    raise exception 'What the client returned is already recorded.' using errcode = '23505';
  end;
  perform public._commission_release_sync(p_opportunity_id, null, v_actor);
end;
$function$;


-- Each part of an SOR joins a release on its own ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_part_condition(p_part text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  -- The condition whose day decides which release takes this part of an SOR.
  select case p_part when 'warranty' then 'warranty_return' else 'full_collection' end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_takes_sor(p_release commission_releases, p_opportunity_id uuid, p_part text DEFAULT 'main'::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
      from commission_release_conditions c
      join sales_opportunities o on o.id = c.opportunity_id
     where c.opportunity_id = p_opportunity_id and c.condition = public._commission_part_condition(p_part) and c.undone_at is null
       and public._commission_release_takes(p_release, o.contract_date, c.collected_on));
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_place(p_opportunity_id uuid, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_draft commission_releases;
  v_wanted boolean;
  v_changed integer := 0;
  v_part text;
begin
  perform public._commission_lock_releases(false);
  select * into v_draft from commission_releases where status = 'draft';
  if not found then
    return;
  end if;
  foreach v_part in array array['main', 'warranty'] loop
    v_wanted := public._commission_sor_ready(p_opportunity_id)
      and public._commission_release_takes_sor(v_draft, p_opportunity_id, v_part);

    if v_wanted then
      if exists (select 1 from commission_release_lines
                  where opportunity_id = p_opportunity_id and part = v_part and status in ('in_release', 'paid_outside')) then
        continue;
      end if;
      -- A held-back line stays as it is: that SOR waits for the next Draft.
      insert into commission_release_lines as l (release_id, opportunity_id, part)
      values (v_draft.id, p_opportunity_id, v_part)
      on conflict (release_id, opportunity_id, part) do update
        set status = 'in_release', reason = null, acted_by = null, acted_at = null
        where l.status = 'removed';
      get diagnostics v_changed = row_count;
      if v_changed > 0 then
        insert into commission_release_events (release_id, opportunity_id, part, action, actor_id)
        values (v_draft.id, p_opportunity_id, v_part, 'joined', p_actor);
      end if;
    else
      update commission_release_lines
         set status = 'removed', reason = p_reason, acted_by = p_actor, acted_at = now()
       where release_id = v_draft.id and opportunity_id = p_opportunity_id and part = v_part and status = 'in_release';
      if found then
        insert into commission_release_events (release_id, opportunity_id, part, action, reason, actor_id)
        values (v_draft.id, p_opportunity_id, v_part, 'left', p_reason, p_actor);
      end if;
    end if;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_create_release(p_kind text, p_year integer DEFAULT NULL::integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_year integer := case when p_kind = 'catch_up' then coalesce(p_year, 2026) else p_year end;
  v_start date;
  v_end date;
  v_cutoff date;
  v_release commission_releases;
  v_id uuid;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can make a Commission Release.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('may', 'november', 'catch_up') then
    raise exception 'Choose May, November or the 2026 catch-up.' using errcode = '22023';
  end if;
  if v_year is null or v_year not between 2026 and 2100 or (p_kind = 'catch_up' and v_year <> 2026) then
    raise exception 'Give a year from 2026. The catch-up is for 2026 only.' using errcode = '22023';
  end if;
  if p_kind = 'catch_up' then
    v_end := public._commission_catch_up_end();
    v_cutoff := v_end;
  else
    select cycle_start, cycle_end, usual_cutoff into v_start, v_end, v_cutoff
      from public._commission_cycle(make_date(v_year, case p_kind when 'may' then 1 else 4 end, 1));
  end if;

  -- Wait out any unfinished save of a candidate SOR, before holding anything that save would need.
  perform 1 from sales_opportunities o
    where o.id in (select c.opportunity_id from commission_release_conditions c
                    where c.condition in ('full_collection', 'warranty_return') and c.undone_at is null and c.collected_on <= v_cutoff)
    order by o.id
    for share;
  perform public._commission_lock_releases(true);

  if exists (select 1 from commission_releases where kind = p_kind and year = v_year) then
    raise exception 'That Commission Release was already made.' using errcode = '23505';
  end if;
  if exists (select 1 from commission_releases where status = 'draft') then
    raise exception 'Another Commission Release is still a Draft.' using errcode = '23505';
  end if;
  insert into commission_releases (kind, year, coverage_start, coverage_end, collection_cutoff, created_by)
  values (p_kind, v_year, v_start, v_end, v_cutoff, v_actor)
  returning * into v_release;
  v_id := v_release.id;
  insert into commission_release_events (release_id, action, actor_id) values (v_id, 'created', v_actor);

  -- Every ready SOR the release takes that is on no release, and every part kept back that came back (#1912).
  with joined as (
    insert into commission_release_lines (release_id, opportunity_id, part)
    select v_id, c.opportunity_id, p.part
      from commission_release_conditions c
     cross join lateral (select case c.condition when 'warranty_return' then 'warranty' else 'main' end as part) p
     where c.condition in ('full_collection', 'warranty_return') and c.undone_at is null
       and public._commission_release_takes_sor(v_release, c.opportunity_id, p.part)
       and public._commission_sor_ready(c.opportunity_id)
       and not exists (select 1 from commission_release_lines l
                        where l.opportunity_id = c.opportunity_id and l.part = p.part and l.status in ('in_release', 'paid_outside'))
    returning opportunity_id, part
  )
  insert into commission_release_events (release_id, opportunity_id, part, action, actor_id)
  select v_id, opportunity_id, part, 'joined', v_actor from joined;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_set_release_cutoff(p_release_id uuid, p_cutoff date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_release commission_releases;
  v_sor uuid;
  v_reason text;
begin
  if not public._commission_can_override(v_actor) then
    raise exception 'Only a Super Admin or the Commission Management list can change the cut-off.' using errcode = '42501';
  end if;
  if p_cutoff is null then
    raise exception 'Give the new cut-off date.' using errcode = '22023';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  -- The order commission_create_release uses: the SORs this can move, then the releases, alone.
  perform 1 from sales_opportunities o
    where o.id in (select c.opportunity_id from commission_release_conditions c
                    where c.condition in ('full_collection', 'warranty_return') and c.undone_at is null
                      and c.collected_on > v_release.coverage_end)
    order by o.id
    for share;
  perform public._commission_lock_releases(true);
  select * into v_release from commission_releases where id = p_release_id for no key update;
  if not found or v_release.status <> 'draft' then
    raise exception 'This Commission Release is no longer a Draft, so its cut-off cannot change.' using errcode = 'AP409';
  end if;
  if v_release.kind = 'catch_up' then
    raise exception 'The 2026 catch-up takes SORs collected by December 31, 2026. That date cannot change.' using errcode = '22023';
  end if;
  if p_cutoff < v_release.coverage_end then
    raise exception 'The cut-off cannot be before the cycle ends on %.', to_char(v_release.coverage_end, 'FMMon FMDD, YYYY')
      using errcode = '22023';
  end if;
  if p_cutoff = v_release.collection_cutoff then
    return;
  end if;

  update commission_releases set collection_cutoff = p_cutoff where id = p_release_id;
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'cutoff_changed',
          jsonb_build_object('oldCutoff', v_release.collection_cutoff, 'newCutoff', p_cutoff), v_actor);

  v_reason := format('The cut-off changed from %s to %s.', to_char(v_release.collection_cutoff, 'FMMon FMDD, YYYY'),
                     to_char(p_cutoff, 'FMMon FMDD, YYYY'));
  for v_sor in
    select distinct c.opportunity_id from commission_release_conditions c
     where c.condition in ('full_collection', 'warranty_return') and c.undone_at is null
       and c.collected_on > least(v_release.collection_cutoff, p_cutoff)
       and c.collected_on <= greatest(v_release.collection_cutoff, p_cutoff)
     order by c.opportunity_id
  loop
    perform public._commission_release_place(v_sor, v_reason, v_actor);
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_sor_release(p_sor sales_opportunities, p_part text DEFAULT 'main'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_ready boolean := cardinality(public._commission_sor_missing(p_sor)) = 0;
  v_collected date;
  v_joins_from date;
  v_own record;
  v_next record;
  v_line record;
  v_draft commission_releases;
  v_held_back boolean;
  v_last date;
  v_release jsonb;
  v_late jsonb;
  v_waiting text[] := '{}';
begin
  if not public._commission_sor_eligible(p_sor) then
    return null;
  end if;
  select * into v_own from public._commission_cycle(p_sor.contract_date);

  select l.status, r.id, r.kind, r.year, r.status as release_status into v_line
    from commission_release_lines l join commission_releases r on r.id = l.release_id
   where l.opportunity_id = p_sor.id and l.part = p_part and l.status in ('in_release', 'paid_outside');
  if found then
    return jsonb_build_object(
      'cycleStart', v_own.cycle_start, 'cycleEnd', v_own.cycle_end,
      'release', case when v_line.status = 'in_release' then jsonb_build_object(
        'id', v_line.id, 'kind', v_line.kind, 'year', v_line.year, 'status', v_line.release_status) end,
      'onRelease', v_line.status = 'in_release', 'paidOutside', v_line.status = 'paid_outside',
      'waiting', '[]'::jsonb, 'lateFor', null);
  end if;

  -- The part kept back for the warranty waits for the client, whatever else the SOR waits for (#1912).
  if p_part = 'warranty' and not exists (select 1 from commission_release_conditions c
       where c.opportunity_id = p_sor.id and c.condition = 'warranty_return' and c.undone_at is null and c.collected_on is not null) then
    return jsonb_build_object(
      'cycleStart', v_own.cycle_start, 'cycleEnd', v_own.cycle_end,
      'release', null, 'onRelease', false, 'paidOutside', false, 'waiting', jsonb_build_array('warranty'), 'lateFor', null);
  end if;

  if not v_ready then
    v_waiting := array['conditions'];
  end if;
  if p_sor.contract_date is not null then
    select c.collected_on into v_collected from commission_release_conditions c
     where c.opportunity_id = p_sor.id and c.condition = public._commission_part_condition(p_part) and c.undone_at is null;
    v_joins_from := coalesce(v_collected, v_today);
    select * into v_draft from commission_releases where status = 'draft';
    select max(coverage_end) into v_last from commission_releases;
    v_held_back := exists (select 1 from commission_release_lines
                       where release_id = v_draft.id and opportunity_id = p_sor.id and part = p_part and status = 'held_back');

    if not v_held_back and public._commission_release_takes(v_draft, p_sor.contract_date, v_joins_from) then
      v_release := jsonb_build_object('id', v_draft.id, 'kind', v_draft.kind, 'year', v_draft.year, 'status', v_draft.status);
    elsif v_joins_from <= public._commission_catch_up_end()
          and coalesce(v_last < public._commission_catch_up_end(), true) then
      v_release := jsonb_build_object('id', null, 'kind', 'catch_up', 'year', 2026, 'status', null);
    else
      select * into v_next from public._commission_cycle(greatest(p_sor.contract_date, v_last + 1));
      while v_next.usual_cutoff < v_joins_from loop
        select * into v_next from public._commission_cycle(v_next.cycle_end + 1);
      end loop;
      v_release := jsonb_build_object('id', null, 'kind', v_next.release_kind, 'year', v_next.release_year, 'status', null);
    end if;

    if v_held_back then
      v_waiting := v_waiting || 'held_back'::text;
    end if;
    -- The Draft is for an earlier cycle; or its own cycle is still running and has no release yet.
    if (v_draft.kind <> 'catch_up' and p_sor.contract_date > v_draft.coverage_end)
       or (v_today <= v_own.cycle_end and v_release->>'id' is null
           and v_release->>'kind' = v_own.release_kind and (v_release->>'year')::integer = v_own.release_year) then
      v_waiting := v_waiting || 'cycle'::text;
    end if;

    -- The release that would have taken it, had the client paid in time: the latest one made that its
    -- Contract Date fits, else its own cycle's. The catch-up stands in for the 2026 ones nobody made.
    select jsonb_build_object('kind', r.kind, 'year', r.year, 'collectionCutoff', r.collection_cutoff) into v_late
      from commission_releases r where r.coverage_end >= p_sor.contract_date
     order by r.coverage_end desc limit 1;
    v_late := coalesce(v_late, case when v_own.usual_cutoff < public._commission_catch_up_end()
      then jsonb_build_object('kind', 'catch_up', 'year', 2026, 'collectionCutoff', public._commission_catch_up_end())
      else jsonb_build_object('kind', v_own.release_kind, 'year', v_own.release_year, 'collectionCutoff', v_own.usual_cutoff) end);
    -- Money kept back for a warranty is never "paid late".
    if p_part = 'main' and v_collected > (v_late->>'collectionCutoff')::date then
      v_waiting := v_waiting || 'collected_late'::text;
    else
      -- In time for its cut-off, but that release was already Approved. Not yet collected: as if collected today.
      select jsonb_build_object('kind', r.kind, 'year', r.year, 'collectionCutoff', r.collection_cutoff) into v_late
        from commission_releases r
       where r.status <> 'draft' and public._commission_release_takes(r, p_sor.contract_date, v_joins_from)
       order by r.coverage_end desc limit 1;
      if v_late is not null then
        v_waiting := v_waiting || 'release_closed'::text;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'cycleStart', v_own.cycle_start, 'cycleEnd', v_own.cycle_end,
    'release', v_release, 'onRelease', false, 'paidOutside', false,
    'waiting', to_jsonb(v_waiting), 'lateFor', v_late);
end;
$function$;


-- The figures of each part ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_hold_of(p_opportunity_id uuid)
 RETURNS TABLE(held numeric, returned numeric, returned_on date, contract numeric, state text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- What the client keeps back of this SOR's contract, and what came of it. No row when nothing is kept back.
  select c.amount, t.amount, t.collected_on,
         -- The contract value the first approved part was worked out from: a later change of it moves neither part.
         greatest(coalesce((select (l.approved_figures->'full'->>'contractValue')::numeric
                              from commission_release_lines l join commission_releases r on r.id = l.release_id and r.status <> 'draft'
                             where l.opportunity_id = o.id and l.status = 'in_release' and l.approved_figures ? 'full'
                             order by r.approved_at limit 1), o.expected_value, 0), c.amount),
         case when t.id is null then 'waiting' when t.amount = 0 then 'not_returned' else 'returned' end
    from commission_release_conditions c
    join sales_opportunities o on o.id = c.opportunity_id
    left join commission_release_conditions t on t.opportunity_id = o.id and t.condition = 'warranty_return' and t.undone_at is null
   where c.opportunity_id = p_opportunity_id and c.condition = 'full_collection' and c.undone_at is null and c.amount is not null;
$function$;

CREATE OR REPLACE FUNCTION public._commission_part_amount(p_full numeric, p_part text, p_held numeric, p_returned numeric, p_contract numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  -- One amount of an SOR, cut in two whole centavo amounts: what waits is rounded, and what is paid now is the rest
  -- of the rounded whole, so the two are the whole. Untouched when nothing is kept back.
  select case when p_held is null then p_full
              when p_part = 'warranty' then round(p_full * coalesce(p_returned, 0) / p_contract, 2)
              else round(p_full, 2) - round(p_full * p_held / p_contract, 2) end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_line_full_figures(p_line_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- The figures of the whole SOR, before any part kept back (#1912).
-- No caller check by design: EXECUTE is revoked below (caller = _commission_release_line_figures).
declare
  v_line commission_release_lines;
  v_sor sales_opportunities;
  v_on date;
  v_entry jsonb;
  v_identity jsonb;
  v_people jsonb;
  v_pool numeric;
  v_total numeric;
  v_exact numeric;
  v_release numeric;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
  select * into v_sor from sales_opportunities where id = v_line.opportunity_id;
  v_on := coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date);
  v_identity := jsonb_build_object(
    'opportunityId', v_sor.id,
    'sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no),
    'projectTitle', v_sor.project_title,
    'clientName', v_sor.client_name,
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null));
  v_entry := public._commission_sor_entry(v_sor, v_on, null, true);
  if v_entry is null then
    return v_identity || jsonb_build_object('unrated', true, 'people', '[]'::jsonb);
  end if;
  v_pool := (v_entry->>'commissionPool')::numeric;

  with part as (
    select (s->'employee'->>'id')::uuid as employee_id, 1 as n,
           jsonb_build_object('role', s->>'role', 'percent', (s->>'percent')::numeric,
                              'amount', (s->>'amount')::numeric) as part,
           (s->>'amount')::numeric as amount
      from jsonb_array_elements(v_entry->'salesRoleShares') as s
    union all
    select h.employee_id, 2,
           jsonb_build_object('department', d.name, 'positionId', p.id, 'position', p.name,
                              'positionPercent', p.allocation_percent, 'percent', h.percent, 'amount', a.amount),
           a.amount
      from public._commission_sor_holders(v_sor.id) h
      join commission_positions p on p.id = h.position_id
      join commission_departments d on d.id = p.department_id
      join lateral (
        select v_pool * ((s->>'allocationPercent')::numeric / 100) * (p.allocation_percent / 100) * (h.percent / 100) as amount
          from jsonb_array_elements(v_entry->'departmentShares') as s
         where s->>'name' = d.name) a on true
  ), person as (
    select employee_id, jsonb_agg(part order by n, part->>'role', part->>'position') as parts, sum(amount) as amount
      from part group by employee_id
    union all
    -- Adjusted, then left the SOR: still listed, so the adjustment can be seen and removed.
    select x.employee_id, '[]'::jsonb, 0
      from commission_release_adjustments x
     where x.line_id = v_line.id and not exists (select 1 from part where part.employee_id = x.employee_id)
  ), figured as (
    select p.*, e.name, e.avatar_path,
           -- To the centavo, per person per line, as their card shows them.
           round(p.amount, 2) as shown,
           round(p.amount * (1 - coalesce(x.percent, 0) / 100), 2) as adjusted,
           case when x.line_id is not null then jsonb_build_object(
             'percent', x.percent, 'reason', x.reason, 'at', x.set_at,
             'by', (select jsonb_build_object('id', b.id, 'name', b.name) from employees b where b.id = x.set_by))
           end as adjustment
      from person p
      join employees e on e.id = p.employee_id
      left join commission_release_adjustments x on x.line_id = v_line.id and x.employee_id = p.employee_id
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'employee', jsonb_build_object('id', employee_id, 'name', name, 'avatar_path', avatar_path),
             'parts', parts, 'amount', shown, 'adjustment', adjustment, 'releaseAmount', adjusted)
           order by name, employee_id), '[]'::jsonb),
         coalesce(sum(shown), 0),
         coalesce(sum(adjusted), 0),
         coalesce(sum(amount), 0)
    into v_people, v_total, v_release, v_exact
    from figured;

  return v_identity || jsonb_build_object(
    'projectType', v_entry->'projectType',
    'rateAsOfDate', v_on,
    'rates', v_entry->'rates',
    'contractValue', v_entry->'contractValue',
    'commissionableRevenue', v_entry->'commissionableRevenue',
    'commissionPool', v_pool,
    'departmentShares', v_entry->'departmentShares',
    'usesOwnDepartments', v_entry->'usesOwnDepartments',
    'usesOwnHolders', v_entry->'usesOwnHolders',
    'people', v_people,
    'releaseAmount', v_release,
    'keptByCompany', v_total - v_release,
    -- Unfilled Sales roles, Positions with no holder and the Department Reserve Fund. The remainder of
    -- the pool, so that released + kept + not assigned is the pool to the centavo.
    -- Nothing, when the whole pool is assigned and only the rounding of each person differs.
    'unassignedAmount', case when abs(v_pool - v_exact) < 0.005 then 0 else round(v_pool, 2) - v_total end);
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_line_figures(p_line_id uuid, p_pin_draft boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked below (caller = other definers).
declare
  v_line commission_release_lines;
  v_hold record;
  v_full jsonb;
  v_contract numeric;
  v_people jsonb;
  v_total numeric;
  v_release numeric;
  v_pool numeric;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
  select * into v_hold from public._commission_hold_of(v_line.opportunity_id);
  if v_hold.held is null then
    return public._commission_line_full_figures(p_line_id);
  end if;

  -- Both parts are cut from the same whole: once one part is approved, its fixed copy is where the other comes from.
  -- Without p_pin_draft an approval on a Draft does not count, to see whether what it was given for still stands.
  select l.approved_figures->'full' into v_full
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id
   where l.opportunity_id = v_line.opportunity_id and l.part <> v_line.part and l.status = 'in_release'
     and l.approved_figures ? 'full' and (p_pin_draft or r.status <> 'draft');
  if v_full is null then
    v_full := public._commission_line_full_figures(p_line_id);
    if coalesce((v_full->>'unrated')::boolean, false) then
      return v_full || jsonb_build_object('part', v_line.part);
    end if;
    -- The whole, without what belongs to this line alone: its adjustments.
    v_full := (v_full - 'releaseAmount' - 'keptByCompany') || jsonb_build_object('people', (
      select coalesce(jsonb_agg(p.value - 'adjustment' - 'releaseAmount' order by p.ordinality), '[]'::jsonb)
        from jsonb_array_elements(v_full->'people') with ordinality p
       where jsonb_array_length(p.value->'parts') > 0));
  end if;
  v_contract := greatest((v_full->>'contractValue')::numeric, v_hold.held);

  with person as (
    select (p->'employee'->>'id')::uuid as employee_id, p->'employee' as employee, p->'parts' as parts, x.exact,
           public._commission_part_amount(x.exact, v_line.part, v_hold.held, v_hold.returned, v_contract) as amount
      from jsonb_array_elements(v_full->'people') p
     cross join lateral (select sum((part->>'amount')::numeric) as exact from jsonb_array_elements(p->'parts') part) x
    union all
    -- Adjusted, then left the SOR: still listed, as on a line with nothing kept back.
    select e.id, jsonb_build_object('id', e.id, 'name', e.name, 'avatar_path', e.avatar_path), '[]'::jsonb, 0, 0
      from commission_release_adjustments a join employees e on e.id = a.employee_id
     where a.line_id = v_line.id
       and not exists (select 1 from jsonb_array_elements(v_full->'people') p where p->'employee'->>'id' = a.employee_id::text)
  ), figured as (
    select person.*, round(person.amount * (1 - coalesce(x.percent, 0) / 100), 2) as adjusted,
           case when x.line_id is not null then jsonb_build_object(
             'percent', x.percent, 'reason', x.reason, 'at', x.set_at,
             'by', (select jsonb_build_object('id', b.id, 'name', b.name) from employees b where b.id = x.set_by)) end as adjustment
      from person left join commission_release_adjustments x on x.line_id = v_line.id and x.employee_id = person.employee_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
             'employee', employee, 'amount', amount, 'adjustment', adjustment, 'releaseAmount', adjusted,
             -- Each share in the same proportion, so that together they are the person's whole centavo amount.
             'parts', (select coalesce(jsonb_agg(part.value || jsonb_build_object('amount', case when exact = 0 then 0
                                         else (part.value->>'amount')::numeric * amount / exact end) order by part.ordinality), '[]'::jsonb)
                         from jsonb_array_elements(parts) with ordinality part),
             'split', jsonb_build_object('full', round(exact, 2),
                        'now', public._commission_part_amount(exact, 'main', v_hold.held, v_hold.returned, v_contract),
                        'waits', public._commission_part_amount(exact, 'warranty', v_hold.held, v_hold.held, v_contract)))
           order by employee->>'name', employee_id), '[]'::jsonb),
         coalesce(sum(amount), 0), coalesce(sum(adjusted), 0)
    into v_people, v_total, v_release
    from figured;
  v_pool := public._commission_part_amount((v_full->>'commissionPool')::numeric, v_line.part, v_hold.held, v_hold.returned, v_contract);

  return v_full || jsonb_build_object(
    'part', v_line.part,
    'hold', jsonb_build_object('held', v_hold.held, 'returned', v_hold.returned, 'returnedOn', v_hold.returned_on, 'contract', v_contract,
                               'percent', round(v_hold.held * 100 / v_contract, 2)),
    'commissionPool', v_pool,
    'departmentShares', (select coalesce(jsonb_agg(d.value || jsonb_build_object('amount',
                                  public._commission_part_amount((d.value->>'amount')::numeric, v_line.part, v_hold.held, v_hold.returned, v_contract)) order by d.ordinality), '[]'::jsonb)
                           from jsonb_array_elements(v_full->'departmentShares') with ordinality d),
    'people', v_people,
    'releaseAmount', v_release,
    'keptByCompany', v_total - v_release,
    'unassignedAmount', case when (v_full->>'unassignedAmount')::numeric = 0 then 0 else v_pool - v_total end,
    -- The whole both parts are cut from, kept in the fixed copy.
    'full', v_full);
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_cut_adjustment(p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb, p_part text DEFAULT 'main'::text)
 RETURNS TABLE(percent numeric, reason text, detail jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select a.percent, a.reason, jsonb_build_object('setBy', a.set_by, 'setAt', a.set_at)
    from commission_release_lines l
    join commission_release_adjustments a on a.line_id = l.id and a.employee_id = p_employee_id
   where l.release_id = p_release_id and l.opportunity_id = p_opportunity_id and l.part = p_part;
$function$;

CREATE OR REPLACE FUNCTION public._commission_share_steps(p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb, p_part text DEFAULT 'main'::text)
 RETURNS TABLE(step integer, key text, percent numeric, reason text, detail jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select 1000 + c.n::integer, 'kpi', c.percent, c.reason, c.detail
    from public._commission_cut_kpi(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'kpi')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 2000 + c.n::integer, 'sales_target', c.percent, c.reason, c.detail
    from public._commission_cut_sales_target(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'sales_target')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 3000 + c.n::integer, 'negligence', c.percent, c.reason, c.detail
    from public._commission_cut_negligence(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, p_inputs->'negligence')
         with ordinality as c(percent, reason, detail, n)
  union all
  select 4000 + c.n::integer, 'adjustment', c.percent, c.reason, c.detail
    from public._commission_cut_adjustment(p_release_id, p_opportunity_id, p_employee_id, p_department_id, p_is_sales, null, p_part)
         with ordinality as c(percent, reason, detail, n)
  order by 1;
$function$;

CREATE OR REPLACE FUNCTION public._commission_figures_cut(p_release_id uuid, p_opportunity_id uuid, p_figures jsonb, p_inputs jsonb, p_people uuid[], p_typed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_people jsonb;
begin
  select coalesce(jsonb_agg(p.value order by p.ordinality), '[]'::jsonb) into v_people
    from jsonb_array_elements(p_figures->'people') with ordinality p
   where p_people is null or (p.value->'employee'->>'id')::uuid = any (p_people);

  if p_inputs is not null or exists (select 1 from jsonb_array_elements(v_people) p where not p ? 'cuts') then
    with share as (
      select p.ordinality as n, p.value as person, x.ordinality as m, x.value as part, s.steps
        from jsonb_array_elements(v_people) with ordinality p
       cross join lateral jsonb_array_elements(p.value->'parts') with ordinality x
       cross join lateral (select (p.value->'employee'->>'id')::uuid as id) e
       cross join lateral public._commission_part_department(x.value) d
       cross join lateral (
         select coalesce(jsonb_agg(to_jsonb(q) order by q.step), '[]'::jsonb) as steps
           from (select t.step, t.key, t.percent, t.reason, t.detail
                   from public._commission_share_steps(p_release_id, p_opportunity_id, e.id, d.department_id, d.is_sales, p_inputs, coalesce(p_figures->>'part', 'main')) t
                  where p_inputs is not null and (p_typed or t.key <> 'adjustment')
                 union all
                 select 4001, 'adjustment', (p.value->'adjustment'->>'percent')::numeric, p.value->'adjustment'->>'reason', null
                  where p_inputs is null and p.value->'adjustment'->>'percent' is not null
                 union all
                 select 5000, 'not_regular', 100, 'Not a Regular employee when the release was approved', null
                  where p_inputs is null and p.value ? 'notRegular') q) s
    ), done as (
      select share.n, jsonb_agg(share.part || jsonb_build_object('paid', c.chain->'left', 'cuts', public._commission_cuts_shown(c.chain->'cuts')) order by share.m) as parts,
             public._commission_cut_chain(jsonb_agg(jsonb_build_object('amount', share.part->'amount', 'steps', share.steps) order by share.m)) as chain
        from share
       cross join lateral (select public._commission_cut_chain(jsonb_build_array(jsonb_build_object('amount', share.part->'amount', 'steps', share.steps))) as chain) c
       group by share.n
    )
    select coalesce(jsonb_agg(p.value || jsonb_build_object('parts', coalesce(done.parts, '[]'::jsonb), 'cuts', coalesce(done.chain->'cuts', '[]'::jsonb),
                                                            'releaseAmount', coalesce(done.chain->'paid', to_jsonb(0))) order by p.ordinality), '[]'::jsonb)
      into v_people
      from jsonb_array_elements(v_people) with ordinality p left join done on done.n = p.ordinality;
  end if;

  p_figures := p_figures || jsonb_build_object('people', v_people);
  return case when p_inputs is null or p_people is not null or not p_figures ? 'commissionPool' then p_figures
              else public._commission_figures_added_up(p_figures) end;
end;
$function$;


-- A line, its approval and its history know their part ------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_release_recheck_line(p_opportunity_id uuid, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_line commission_release_lines;
begin
  -- No caller check by design: EXECUTE is revoked below (caller = the trigger on the SOR).
  perform public._commission_lock_releases(false);
  for v_line in
    select l.*
      from commission_release_lines l join commission_releases r on r.id = l.release_id and r.status = 'draft'
     where l.opportunity_id = p_opportunity_id and l.status = 'in_release' and l.approved_at is not null
       order by l.part
       for update of l
  loop
    if public._commission_figures_gross(public._commission_release_line_figures(v_line.id, false)) = public._commission_figures_gross(v_line.approved_figures) then
      continue;
    end if;

    insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id)
    values (v_line.release_id, v_line.opportunity_id, v_line.part, 'approval_cleared',
            jsonb_build_object('approvedBy', v_line.approved_by, 'approvedAt', v_line.approved_at), p_reason, p_actor);
    -- The Approval first, so its answer keeps the reason; then the line, which the engine finds as it should be.
    update approval_answers n
       set cleared_at = now(), cleared_by = p_actor, cleared_reason = p_reason
      from approvals a
     where a.id = n.approval_id and a.type_key = 'commission_line' and a.record_id = v_line.id and n.cleared_at is null;
    update approvals set state = 'waiting', closed_at = null
     where type_key = 'commission_line' and record_id = v_line.id and state = 'approved';
    update commission_release_lines set approved_by = null, approved_at = null, approved_figures = null where id = v_line.id;
    perform public._approval_notify_needed(a.id) from approvals a where a.type_key = 'commission_line' and a.record_id = v_line.id and a.state = 'waiting';
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_line_leaving()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.status <> 'in_release' and old.approved_at is not null then
    insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id)
    values (old.release_id, old.opportunity_id, old.part, 'approval_cleared',
            jsonb_build_object('approvedBy', old.approved_by, 'approvedAt', old.approved_at), new.reason, new.acted_by);
    new.approved_by := null;
    new.approved_at := null;
    new.approved_figures := null;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public._approval_commission_line_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_figures jsonb;
begin
  select * into v_line from commission_release_lines where id = p_record for update;
  if not found then
    raise exception 'That release line was not found.' using errcode = 'P0002';
  end if;
  select * into v_release from commission_releases where id = v_line.release_id;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is Approved, so its lines cannot change.' using errcode = 'AP409';
  end if;
  if v_line.status <> 'in_release' then
    raise exception 'This line is no longer on a Draft. Reload and try again.' using errcode = 'AP409';
  end if;

  if p_answer = 'taken_back' then
    if v_line.approved_at is null then
      raise exception 'This line is not approved.' using errcode = 'AP409';
    end if;
    update commission_release_lines
       set approved_by = null, approved_at = null, approved_figures = null
     where id = p_record;
    insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id)
    values (v_line.release_id, v_line.opportunity_id, v_line.part, 'approval_cleared',
            jsonb_build_object('approvedBy', v_line.approved_by, 'approvedAt', v_line.approved_at), p_reason, p_actor);
    return;
  end if;

  if p_answer is distinct from 'approved' then
    raise exception 'A release line is approved, or left waiting. Hold it back instead.' using errcode = '22023';
  end if;
  if v_line.approved_at is not null then
    raise exception 'This line is already approved.' using errcode = 'AP409';
  end if;
  if not public._commission_sor_ready(v_line.opportunity_id)
     or not public._commission_release_takes_sor(v_release, v_line.opportunity_id, v_line.part) then
    raise exception 'This SOR is no longer ready for this release, so it cannot be approved.' using errcode = 'AP409';
  end if;
  v_figures := public._commission_release_line_figures(p_record);
  if coalesce((v_figures->>'unrated')::boolean, false) then
    raise exception 'No Commission Rate covers this Contract Date, so there are no figures to approve.' using errcode = '22023';
  end if;
  if coalesce(current_setting('commission.seen_figures', true), '') not in ('', md5(v_figures::text)) then
    raise exception 'The figures changed since you looked. Check them and approve again.' using errcode = 'AP409';
  end if;
  update commission_release_lines
     set approved_by = p_actor, approved_at = now(), approved_figures = v_figures
   where id = p_record;
  insert into commission_release_events (release_id, opportunity_id, part, action, actor_id)
  values (v_line.release_id, v_line.opportunity_id, v_line.part, 'approved', p_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public._approval_commission_line_card(p_record uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'noun', 'Commission release line',
    'ref', coalesce(o.sor_code, 'SOR-' || o.serial_no),
    'title', coalesce(o.project_title, o.client_name, 'Commission release line'),
    'person_id', o.deal_owner_id,
    'person_name', e.name,
    'summary', left(coalesce(o.sor_code, 'SOR-' || o.serial_no) || ' ' || coalesce(o.project_title, '')
                    || coalesce(' for ' || nullif(o.client_name, ''), '')
                    || ', ' || public._commission_release_name(r) || ' Commission Release'
                    || case when l.part = 'warranty' then ', the part kept back for the warranty' else '' end, 280),
    'opened_at', l.created_at,
    'listable', l.status = 'in_release' and r.status = 'draft'
  )
  from public.commission_release_lines l
  join public.commission_releases r on r.id = l.release_id
  join public.sales_opportunities o on o.id = l.opportunity_id
  left join public.employees e on e.id = o.deal_owner_id
  where l.id = p_record;
$function$;

CREATE OR REPLACE FUNCTION public.commission_set_line_aside(p_line_id uuid, p_how text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_line commission_release_lines := public._commission_draft_line(p_line_id, v_actor, p_reason);
begin
  if p_how is null or p_how not in ('held_back', 'paid_outside') then
    raise exception 'Hold the line back or mark it paid outside the app.' using errcode = '22023';
  end if;
  update commission_release_lines
     set status = p_how, reason = btrim(p_reason), acted_by = v_actor, acted_at = now()
   where id = p_line_id;
  insert into commission_release_events (release_id, opportunity_id, part, action, reason, actor_id)
  values (v_line.release_id, v_line.opportunity_id, v_line.part, p_how, btrim(p_reason), v_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_set_adjustment(p_line_id uuid, p_employee_id uuid, p_percent numeric, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_line commission_release_lines := public._commission_draft_line(p_line_id, v_actor, p_reason);
  v_old numeric;
  v_name text;
begin
  select percent into v_old from commission_release_adjustments where line_id = p_line_id and employee_id = p_employee_id;
  select name into v_name from employees where id = p_employee_id;

  if p_percent is null then
    delete from commission_release_adjustments where line_id = p_line_id and employee_id = p_employee_id;
    if not found then
      raise exception 'There is no Commission Adjustment to remove.' using errcode = 'P0002';
    end if;
  else
    if not p_percent between 0 and 100 then
      raise exception 'A Commission Adjustment takes off from 0 to 100 percent.' using errcode = '22023';
    end if;
    if not exists (select 1 from jsonb_array_elements(public._commission_release_line_figures(p_line_id)->'people') as s
                    where (s->'employee'->>'id')::uuid = p_employee_id) then
      raise exception 'That person has no share on this line.' using errcode = '22023';
    end if;
    insert into commission_release_adjustments (line_id, employee_id, percent, reason, set_by)
    values (p_line_id, p_employee_id, p_percent, btrim(p_reason), v_actor)
    on conflict (line_id, employee_id) do update
      set percent = excluded.percent, reason = excluded.reason, set_by = excluded.set_by, set_at = now();
  end if;

  insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id)
  values (v_line.release_id, v_line.opportunity_id, v_line.part,
          case when p_percent is null then 'adjustment_removed' else 'adjustment_set' end,
          jsonb_build_object('employeeId', p_employee_id, 'name', v_name, 'oldPercent', v_old, 'newPercent', p_percent),
          btrim(p_reason), v_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_adjustments_carry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from uuid;
begin
  if new.status <> 'in_release'
     or not exists (select 1 from commission_release_lines
                     where opportunity_id = new.opportunity_id and part = new.part and id <> new.id and status = 'held_back') then
    return null;
  end if;
  select l.id into v_from
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id
   where l.opportunity_id = new.opportunity_id and l.part = new.part and l.id <> new.id
   order by r.created_at desc, l.created_at desc
   limit 1;

  with carried as (
    insert into commission_release_adjustments (line_id, employee_id, percent, reason, set_by, set_at)
    select new.id, employee_id, percent, reason, set_by, set_at
      from commission_release_adjustments
     where line_id = v_from
    returning employee_id, percent, reason, set_by, set_at
  )
  -- The clock, not the transaction's time: it reads after the line's "joined".
  insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id, created_at)
  select new.release_id, new.opportunity_id, new.part, 'adjustment_carried',
         jsonb_build_object('employeeId', c.employee_id, 'name', e.name, 'percent', c.percent,
                            'setBy', c.set_by, 'setByName', b.name, 'setAt', c.set_at),
         c.reason, public.get_employee_id(), clock_timestamp()
    from carried c
    join employees e on e.id = c.employee_id
    left join employees b on b.id = c.set_by;
  return null;
end;
$function$;


-- Negligence Cases when an SOR is paid in two parts ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_inputs_negligence(p_release_id uuid, p_people uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select case when count(*) > 0 then jsonb_build_object('cases', jsonb_agg(jsonb_build_object(
           'id', k.id, 'opportunityId', k.opportunity_id, 'departmentId', k.department_id, 'department', d.name,
           'wholeDepartment', k.whole_department,
           'employeeId', case when not k.whole_department then (select p.employee_id from commission_negligence_case_people p where p.case_id = k.id) end,
           'level', k.first_level, 'happenedOn', k.happened_on, 'reason', k.first_reason,
           'decidedAt', coalesce(k.second_at, k.first_at), 'percent', r.percent)
         order by coalesce(k.second_at, k.first_at), k.id)) end
    from commission_releases this
    -- Once, also with both parts of the SOR on this release (#1912): it lowers each of them.
    join commission_negligence_cases k on exists (select 1 from commission_release_lines l
          where l.release_id = this.id and l.opportunity_id = k.opportunity_id and l.status = 'in_release') and k.status = 'decided' and k.happened_on >= public._commission_cuts_start()
    join commission_departments d on d.id = k.department_id
    left join commission_negligence_rates r on r.department_id = k.department_id and r.level = k.first_level
   where this.id = p_release_id and public._commission_cuts_apply(this);
$function$;

CREATE OR REPLACE FUNCTION public._commission_blockers_negligence(p_release_id uuid, p_people uuid[], p_inputs jsonb)
 RETURNS TABLE(kind text, employee_id uuid, opportunity_id uuid, message text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  (select 'negligence_open', null::uuid, k.opportunity_id,
          public._commission_negligence_sor_name(k.opportunity_id) || ' has a Negligence Case that is not decided. '
            || case when k.status = 'answering' and (now() at time zone 'Asia/Manila')::date <= k.answer_until
                    then 'The time to answer ends on ' || to_char(k.answer_until, 'FMMon FMDD, YYYY') || '.'
                    when k.status = 'confirming' then coalesce(e.name, 'A Commission Final Approver') || ' has to agree or send it back.'
                    else coalesce(e.name, 'A Commission Final Approver') || ' has to decide it.' end
     from (select distinct opportunity_id from commission_release_lines where release_id = p_release_id and status = 'in_release') l
     join commission_negligence_cases k on k.opportunity_id = l.opportunity_id and k.status in ('answering', 'deciding', 'confirming')
     left join employees e on e.id = public._commission_negligence_decider(k, case when k.status = 'confirming' then 'second' else 'decide' end)
    order by 4, k.filed_at)
  union all
  (select 'negligence_rate', null, null,
          'A Negligence Case needs the ' || initcap(x.level) || ' rate of ' || x.department || ', which is not typed yet. A Super Admin types it on the Formula tab.'
     from (select c->>'level' as level, c->>'department' as department
             from jsonb_array_elements(p_inputs->'cases') c
            where c->>'percent' is null and cardinality(p_people) > 0
              and ((c->>'wholeDepartment')::boolean or (c->>'employeeId')::uuid = any (p_people))
           union
           select c.level, c.department from public._commission_negligence_charges_of(p_people) c
            where c.release_id is null and c.counts and c.percent is null
              and exists (select 1 from commission_releases r where r.id = p_release_id and public._commission_cuts_apply(r))) x
    order by x.department, x.level);
$function$;

CREATE OR REPLACE FUNCTION public._commission_negligence_charges_of(p_people uuid[])
 RETURNS TABLE(case_id uuid, employee_id uuid, opportunity_id uuid, department_id uuid, department text, level text, reason text, decided_at timestamp with time zone, paid_release_id uuid, release_id uuid, counts boolean, percent numeric, amount numeric, taken numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_start date := public._commission_cuts_start();
  v_shares text;
  v_left numeric;
  c record;
begin
  for c in
    select h.*, k.opportunity_id as sor_id, k.department_id as dept_id, d.name as dept, k.first_level, k.happened_on, r.percent as rate,
           coalesce(k.second_at, k.first_at) as decided,
           public._commission_negligence_reason(k.first_level, k.happened_on, d.name, k.whole_department, k.first_reason) as says
      from commission_negligence_charges h
      join commission_negligence_cases k on k.id = h.case_id
      join commission_departments d on d.id = k.department_id
      left join commission_negligence_rates r on r.department_id = k.department_id and r.level = k.first_level
     where p_people is null or h.employee_id = any (p_people)
     order by h.employee_id, k.opportunity_id, k.department_id, h.paid_release_id, coalesce(k.second_at, k.first_at), k.id
  loop
    if v_shares is distinct from concat(c.employee_id, c.sor_id, c.dept_id, c.paid_release_id) then
      v_shares := concat(c.employee_id, c.sor_id, c.dept_id, c.paid_release_id);
      v_left := c.paid;
    end if;
    case_id := c.case_id; employee_id := c.employee_id; opportunity_id := c.sor_id; department_id := c.dept_id; department := c.dept;
    level := c.first_level; reason := c.says; decided_at := c.decided; paid_release_id := c.paid_release_id; release_id := c.release_id;
    taken := c.taken;
    counts := c.release_id is not null or c.happened_on >= v_start;
    percent := case when c.release_id is not null then c.percent when counts then c.rate end;
    amount := case when c.release_id is not null then c.amount else round(v_left, 2) - round(v_left * (100 - percent) / 100, 2) end;
    if counts then
      v_left := v_left * (100 - percent) / 100;
    end if;
    return next;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_charges(p_release_id uuid, p_paid jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(case_id uuid, employee_id uuid, opportunity_id uuid, paid_release_id uuid, percent numeric, reason text, decided_at timestamp with time zone, amount numeric, taken numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select c.case_id, c.employee_id, c.opportunity_id, c.paid_release_id, c.percent, c.reason, c.decided_at, c.amount, c.taken
    from public._commission_negligence_charges_of(null) c
   where c.release_id = p_release_id
  union all
  select c.case_id, c.employee_id, c.opportunity_id, c.paid_release_id, c.percent, c.reason, c.decided_at, c.amount,
         greatest(0, least(c.amount, (p_paid->>(c.employee_id::text))::numeric - c.before))
    from (select w.*, coalesce(sum(w.amount) over (partition by w.employee_id order by w.decided_at, w.case_id, w.paid_release_id
                                                   rows between unbounded preceding and 1 preceding), 0) as before
            from public._commission_negligence_charges_of(array(select k::uuid from jsonb_object_keys(p_paid) k)) w
           where w.release_id is null and w.amount is not null) c
   where (p_paid->>(c.employee_id::text))::numeric > 0
     and exists (select 1 from commission_releases r where r.id = p_release_id and r.status = 'draft' and public._commission_cuts_apply(r));
$function$;

CREATE OR REPLACE FUNCTION public._commission_charges_shown(p_release_id uuid, p_paid jsonb, p_employee_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
             'caseId', c.case_id, 'opportunityId', c.opportunity_id, 'sorNo', public._commission_negligence_sor_name(c.opportunity_id),
             'paidOn', (select jsonb_build_object('kind', r.kind, 'year', r.year) from commission_releases r where r.id = c.paid_release_id),
             'percent', c.percent, 'reason', c.reason, 'amount', c.amount, 'taken', c.taken, 'dropped', c.amount - c.taken)
           || case when p_employee_id is null then jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name)) else '{}'::jsonb end
           order by e.name, e.id, c.decided_at, c.case_id, c.paid_release_id), '[]'::jsonb)
    from public._commission_release_charges(p_release_id, p_paid) c join employees e on e.id = c.employee_id
   -- A rate of zero takes nothing.
   where c.amount > 0 and (p_employee_id is null or c.employee_id = p_employee_id);
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_cut_state(p_release_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with line as materialized (select c.line_id, c.figures from public._commission_release_cut_lines(p_release_id) c)
  select md5(coalesce(string_agg(c.line_id || (
           select coalesce(jsonb_agg(jsonb_build_array(p->'employee'->'id', p->'releaseAmount', public._commission_cuts_shown(p->'cuts')) order by p->'employee'->>'id'), '[]'::jsonb)
             from jsonb_array_elements(c.figures->'people') p)::text, ',' order by c.line_id), '')
         || coalesce((select string_agg(k.case_id || ' ' || k.employee_id || ' ' || k.percent || ' ' || k.taken, ',' order by k.case_id, k.employee_id, k.paid_release_id)
                        from public._commission_release_charges(p_release_id, public._commission_lines_paid((select jsonb_agg(figures) from line))) k
                       where k.amount > 0), ''))
    from line c;
$function$;

CREATE OR REPLACE FUNCTION public._commission_negligence_leave_charges(p_case commission_negligence_cases)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  insert into commission_negligence_charges (case_id, employee_id, paid_release_id, paid)
  select p_case.id, e.id, l.release_id, sum((x->>'paid')::numeric)
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id and r.status <> 'draft'
   cross join lateral public._commission_release_cut_lines(l.release_id, null, true, array[l.id]) c
   cross join lateral jsonb_array_elements(c.figures->'people') p
   cross join lateral (select (p->'employee'->>'id')::uuid as id) e
   cross join lateral jsonb_array_elements(p->'parts') x
   cross join lateral public._commission_part_department(x) d
   where l.opportunity_id = p_case.opportunity_id and l.status = 'in_release' and d.department_id = p_case.department_id
     and (p_case.whole_department or public._commission_negligence_names(p_case.id, e.id))
     -- Not where the case already was a cut: the first part of an SOR can have had it when the second is approved (#1912).
     and not exists (select 1 from jsonb_array_elements(r.cut_inputs->'negligence'->'cases') u where u->>'id' = p_case.id::text)
   group by e.id, l.release_id
  having round(sum((x->>'paid')::numeric), 2) > 0
  on conflict do nothing;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_finalise(p_release_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked below (caller = the approval engine, which asked).
declare
  v_approvers jsonb;
  v_not_regular jsonb;
  v_inputs jsonb;
begin
  -- Who approved, at which place, as it is now: the list may change later.
  select jsonb_agg(jsonb_build_object('place', p.place, 'employeeId', p.id, 'at',
                     case when p.id = p_actor then now() else public._commission_release_final_yes(p_release_id, p.id) end)
                   order by p.place)
    into v_approvers
    from (select place, public._commission_final_approver(place) as id from generate_series(1, 2) place) p
   where p.id = p_actor or public._commission_release_final_yes(p_release_id, p.id) is not null;
  if jsonb_array_length(coalesce(v_approvers, '[]'::jsonb)) <> 2 then
    raise exception 'Both Commission Final Approvers have to approve this release.' using errcode = 'AP409';
  end if;

  -- before_answer checked it under the same lock. Again, for a change that did not take the lock.
  if cardinality(public._commission_release_stale_yeses(p_release_id)) > 0 then
    raise exception 'The cuts on this release changed since the other approval. Reload and check them again.' using errcode = 'AP409';
  end if;
  v_inputs := public._commission_cut_inputs(p_release_id, public._commission_release_people(p_release_id));

  -- While it is still a Draft: its lines are locked afterwards. One statement, so one status per person.
  update commission_release_lines
     set approved_figures = public._commission_figures_regular_only(
           public._commission_figures_cut(p_release_id, opportunity_id, approved_figures, v_inputs, null, true), (now() at time zone 'Asia/Manila')::date)
   where release_id = p_release_id and status = 'in_release';
  select coalesce(jsonb_agg(distinct jsonb_build_object(
           'employeeId', p->'employee'->'id', 'name', p->'employee'->'name', 'status', p->'notRegular'->'status')), '[]'::jsonb)
    into v_not_regular
    from commission_release_lines l
    cross join lateral jsonb_array_elements(l.approved_figures->'people') p
   where l.release_id = p_release_id and l.status = 'in_release' and p ? 'notRegular' and jsonb_array_length(p->'parts') > 0;

  -- Still a Draft, with the Regular rule in its lines. Each charge taken is on the history of the release.
  with taken as (
    update commission_negligence_charges h
       set release_id = p_release_id, percent = c.percent, amount = c.amount, taken = c.taken
      from public._commission_release_charges(p_release_id, public._commission_lines_paid(
             (select jsonb_agg(l.approved_figures) from commission_release_lines l where l.release_id = p_release_id and l.status = 'in_release'))) c
     where h.case_id = c.case_id and h.employee_id = c.employee_id and h.paid_release_id = c.paid_release_id
    returning h.*
  )
  insert into commission_release_events (release_id, action, detail, actor_id)
  select p_release_id, 'negligence_taken', jsonb_build_object('caseId', t.case_id, 'employeeId', t.employee_id, 'percent', t.percent,
                                                              'amount', t.amount, 'taken', t.taken), p_actor
    from taken t;

  update commission_releases set status = 'approved', approved_by = p_actor, approved_at = now(), cut_inputs = v_inputs where id = p_release_id;
  -- A release that has no cuts pays the shares of a decided case in full: what it would have taken there waits for the
  -- person's next release that has them.
  perform public._commission_negligence_leave_charges(k)
     from commission_negligence_cases k
     join commission_release_lines l on l.opportunity_id = k.opportunity_id and l.release_id = p_release_id and l.status = 'in_release'
     join commission_releases r on r.id = p_release_id and not public._commission_cuts_apply(r)
    where k.status = 'decided';
  perform public._approval_commission_release_log_yes(p_release_id, p_actor);
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'release_approved', jsonb_build_object('approvers', v_approvers, 'notRegular', v_not_regular), p_actor);
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_negligence_outcome_on(p_case commission_negligence_cases, p_viewer uuid, p_part text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_line commission_release_lines;
  v_release commission_releases;
  v_used jsonb;
  v_rate numeric := (select r.percent from commission_negligence_rates r where r.department_id = p_case.department_id and r.level = p_case.first_level);
  v_result jsonb;
  v_people jsonb;
  v_earlier boolean;
  v_all boolean := public._commission_full_view(p_viewer) or exists (
    select 1 from sales_opportunities o cross join lateral public._commission_sor_levels(o, p_viewer) l
     where o.id = p_case.opportunity_id and l.department_id = p_case.department_id and l.is_head);
begin
  select * into v_line from commission_release_lines l where l.opportunity_id = p_case.opportunity_id and l.part = p_part and l.status in ('in_release', 'paid_outside');
  select * into v_release from commission_releases r where r.id = v_line.release_id and v_line.status = 'in_release';
  if v_release.status <> 'draft' then
    -- As that release used it, whatever changed since.
    select c into v_used from jsonb_array_elements(v_release.cut_inputs->'negligence'->'cases') c where c->>'id' = p_case.id::text;
    v_rate := case when v_used is not null then (v_used->>'percent')::numeric else v_rate end;
  end if;

  if v_used is null and p_case.happened_on < public._commission_cuts_start()
     and not exists (select 1 from commission_negligence_charges h where h.case_id = p_case.id and h.release_id is not null) then
    return jsonb_build_object('state', 'before_start', 'startsOn', public._commission_cuts_start());
  elsif v_line.status = 'paid_outside' then
    return jsonb_build_object('state', 'paid_outside');
  end if;
  v_earlier := v_release.id is not null and not public._commission_cuts_apply(v_release);
  v_result := case when v_rate is null then '{}'::jsonb else jsonb_build_object('percent', v_rate) end
    || case when v_release.id is null then '{}'::jsonb
            else jsonb_build_object('release', jsonb_build_object('kind', v_release.kind, 'year', v_release.year, 'status', v_release.status)) end
    || case when v_earlier then jsonb_build_object('earlierCycle', true, 'startsOn', public._commission_cuts_start()) else '{}'::jsonb end;

  if v_release.status <> 'draft' and v_used is null then
    select coalesce(jsonb_agg(jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name), 'amount', c.amount)
             || case when t.id is null then '{}'::jsonb else jsonb_build_object(
                  'percent', c.percent, 'taken', c.taken, 'release', jsonb_build_object('kind', t.kind, 'year', t.year, 'status', t.status)) end
             order by e.name, e.id), '[]'::jsonb)
      into v_people
      from public._commission_negligence_charges_of(null) c
      join employees e on e.id = c.employee_id
      left join commission_releases t on t.id = c.release_id
     where c.case_id = p_case.id and c.paid_release_id = v_release.id and (v_all or c.employee_id = p_viewer);
    v_result := v_result || jsonb_build_object('state', case when v_rate is null and not exists (
      select 1 from commission_negligence_charges h where h.case_id = p_case.id and h.release_id is not null) then 'no_rate' else 'after_payment' end);
  elsif v_earlier then
    v_result := v_result || jsonb_build_object('state', 'before_cycle');
  elsif v_rate is null then
    v_result := v_result || jsonb_build_object('state', 'no_rate');
  elsif v_release.id is null then
    v_result := v_result || jsonb_build_object('state', 'not_on_release');
  else
    select coalesce(jsonb_agg(jsonb_build_object('employee', jsonb_build_object('id', p->'employee'->'id', 'name', p->'employee'->'name'), 'amount', c->'amount')
             order by p->'employee'->>'name', p->'employee'->>'id'), '[]'::jsonb)
      into v_people
      from public._commission_release_cut_lines(v_release.id, case when not v_all then array[p_viewer] end, false, array[v_line.id]) f
     cross join lateral jsonb_array_elements(f.figures->'people') p
     cross join lateral jsonb_array_elements(p->'cuts') c
     where c->'detail'->>'caseId' = p_case.id::text;
    v_result := v_result || jsonb_build_object('state', 'lowered');
  end if;
  return v_result || case when v_people is not null and (v_all or public._commission_negligence_names(p_case.id, p_viewer))
                          then jsonb_build_object('people', v_people) else '{}'::jsonb end;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_negligence_outcome(p_case commission_negligence_cases, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
-- What a decided case did to the SOR and, apart from it, to the part kept back for the warranty where that differs (#1912).
declare
  v_main jsonb := public._commission_negligence_outcome_on(p_case, p_viewer, 'main');
  v_later jsonb;
begin
  if v_main->>'state' in ('before_start', 'no_rate')
     or not exists (select 1 from public._commission_hold_of(p_case.opportunity_id) h where h.state <> 'not_returned') then
    return v_main;
  end if;
  v_later := public._commission_negligence_outcome_on(p_case, p_viewer, 'warranty');
  -- Both on one release that was already paid: its charge is for what both paid.
  if v_later->>'state' = 'after_payment' and v_later->'release' = v_main->'release' then
    return v_main;
  end if;
  return v_main || jsonb_build_object('warranty', v_later);
end;
$function$;


-- What each viewer reads ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_warranty_history(p_opportunity_id uuid, p_full boolean, p_opens boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- Every undone return, with what it said; null for none. Pesos for the full view, what was typed for whoever opens the SOR.
  select jsonb_agg(jsonb_build_object(
             'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = t.ticked_by), 'at', t.ticked_at,
             'percent', t.percent, 'returnedOn', t.collected_on,
             'undoneBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = t.undone_by), 'undoneAt', t.undone_at)
             || case when p_full then jsonb_build_object('returned', t.amount) else '{}'::jsonb end
             || case when p_opens then jsonb_build_object('reason', t.undo_reason) else '{}'::jsonb end
             || case when p_opens and t.note is not null then jsonb_build_object('note', t.note) else '{}'::jsonb end order by t.undone_at)
    from commission_release_conditions t
   where t.opportunity_id = p_opportunity_id and t.condition = 'warranty_return' and t.undone_at is not null;
$function$;

CREATE OR REPLACE FUNCTION public._commission_warranty(p_sor sales_opportunities, p_viewer uuid, p_opens boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
-- The part kept back for the warranty, for one viewer. The percentage is for everyone; pesos of the contract are absent
-- outside the full view, and what Finance typed is for whoever opens the SOR.
declare
  v_hold record;
  v_tick commission_release_conditions;
  v_may boolean := public._commission_may_tick('warranty_return', p_sor.id, p_viewer);
  v_full boolean := public._commission_full_view(p_viewer);
begin
  select * into v_hold from public._commission_hold_of(p_sor.id);
  if v_hold.held is null then
    return null;
  end if;
  select * into v_tick from commission_release_conditions
   where opportunity_id = p_sor.id and condition = 'warranty_return' and undone_at is null;
  return jsonb_build_object(
      'percent', round(v_hold.held * 100 / v_hold.contract, 2),
      'state', v_hold.state,
      'schedule', public._commission_sor_release(p_sor, 'warranty'),
      'canRecord', v_may and v_tick.id is null and public._commission_sor_eligible(p_sor),
      'canUndo', v_may and v_tick.id is not null and not public._commission_sor_released(p_sor.id, 'warranty'),
      'history', coalesce(public._commission_warranty_history(p_sor.id, v_full, p_opens), '[]'::jsonb))
    || case when v_full then jsonb_build_object('held', v_hold.held)
         -- The contract value came down to the part kept back or below it: nothing is left for the first part.
         || case when v_hold.held >= v_hold.contract then jsonb_build_object('coversContract', true) else '{}'::jsonb end
       else '{}'::jsonb end
    || case when v_tick.id is null then '{}'::jsonb else jsonb_build_object(
         'returnedPercent', round(v_hold.returned * 100 / v_hold.contract, 2), 'returnedOn', v_hold.returned_on,
         'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_tick.ticked_by), 'at', v_tick.ticked_at)
         || case when v_full then jsonb_build_object('returned', v_hold.returned) else '{}'::jsonb end
         || case when p_opens and v_tick.note is not null then jsonb_build_object('reason', v_tick.note) else '{}'::jsonb end end;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_sor_conditions(p_sor sales_opportunities, p_viewer uuid, p_opens boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_full boolean;
  v_eligible boolean;
  v_missing text[];
  v_conditions jsonb;
  v_warranty jsonb;
  v_undone jsonb;
begin
  v_full := public._commission_full_view(p_viewer);
  v_eligible := public._commission_sor_eligible(p_sor);
  v_missing := public._commission_sor_missing(p_sor);

  with ticks as (
    select t.id, t.opportunity_id, t.condition, t.collected_on, t.ticked_by, t.ticked_at, t.undone_by, t.undone_at, t.undo_reason, t.percent, t.amount,
           jsonb_build_object('id', b.id, 'name', b.name) as by_json,
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end as undone_by_json
      from commission_release_conditions t
      join employees b on b.id = t.ticked_by
      left join employees u on u.id = t.undone_by
     where t.opportunity_id = p_sor.id
    union all
    -- Management Approval is not a tick: it is the approval of the SOR's release line, and its clearings.
    select null, p_sor.id, 'management_approval', null, l.approved_by, l.approved_at,
           null, null, null, null, null,
           jsonb_build_object('id', b.id, 'name', b.name), null
      from commission_release_lines l
      join employees b on b.id = l.approved_by
     where l.opportunity_id = p_sor.id and l.part = 'main' and l.status = 'in_release'
    union all
    select null, v.opportunity_id, 'management_approval', null, b.id, (v.detail->>'approvedAt')::timestamptz,
           v.actor_id, v.created_at, v.reason, null, null,
           jsonb_build_object('id', b.id, 'name', b.name),
           case when u.id is not null then jsonb_build_object('id', u.id, 'name', u.name) end
      from commission_release_events v
      left join employees b on b.id = (v.detail->>'approvedBy')::uuid
      left join employees u on u.id = v.actor_id
     where v.opportunity_id = p_sor.id and v.part = 'main' and v.action = 'approval_cleared'
  )
  select jsonb_agg(
           jsonb_build_object(
             'key', c.key,
             'done', t.ticked_at is not null and t.undone_at is null,
             'by', t.by_json,
             'at', t.ticked_at,
             'collectedOn', t.collected_on,
             -- Management Approval is never ticked: a Super Admin was offered a Tick that was then refused.
             'canTick', v_eligible and c.key <> 'management_approval' and public._commission_may_tick(c.key, p_sor.id, p_viewer),
             'history', coalesce(
               (select jsonb_agg(jsonb_build_object(
                         'by', h.by_json, 'at', h.ticked_at, 'collectedOn', h.collected_on,
                         'undoneBy', h.undone_by_json, 'undoneAt', h.undone_at)
                         -- What the client kept back of the contract (#1912).
                         || case when h.amount is not null then jsonb_build_object('heldPercent', h.percent) else '{}'::jsonb end
                         || case when h.amount is not null and v_full then jsonb_build_object('held', h.amount) else '{}'::jsonb end
                         -- What Management typed, or what cleared its approval: the full view only.
                         || case when p_opens then jsonb_build_object(
                              'reason', case when h.condition <> 'management_approval' or v_full then h.undo_reason end)
                            else '{}'::jsonb end
                       order by h.undone_at)
                  from ticks h where h.condition = c.key and h.undone_at is not null),
               '[]'::jsonb))
           order by c.n)
    into v_conditions
    from unnest(array['full_collection', 'finance_validation', 'project_completion', 'hr_clearance',
                      'management_approval']) with ordinality as c(key, n)
    left join ticks t on t.condition = c.key and t.undone_at is null and t.ticked_at is not null;

  v_warranty := public._commission_warranty(p_sor, p_viewer, p_opens);
  -- Undoing Full Collection undoes the return too: with nothing kept back now, its history still shows.
  if v_warranty is null then
    v_undone := public._commission_warranty_history(p_sor.id, v_full, p_opens);
  end if;
  return jsonb_build_object(
    'opportunityId', p_sor.id,
    'eligible', v_eligible,
    'ready', v_eligible and cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing),
    'conditions', v_conditions)
    || case when v_warranty is null then '{}'::jsonb else jsonb_build_object('warrantyHold', v_warranty) end
    || case when v_undone is null then '{}'::jsonb else jsonb_build_object('warrantyHistory', v_undone) end;
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_release_readiness()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_all boolean := public._commission_sees_releases(v_viewer);
  v_rows jsonb;
begin
  if not v_all and not public._commission_is_operations_holder(v_viewer) then
    raise exception 'You cannot see Commission Releases.' using errcode = '42501';
  end if;

  with picked as materialized (
    select o.id, o.sor_code, o.serial_no, o.project_title, o.client_name, o.contract_date,
           public._commission_sor_missing(o) as missing,
           case when v_all then public._commission_sor_release(o) end as release,
           -- The part kept back for the warranty has a release of its own (#1912).
           case when v_all then (select jsonb_build_object('warrantyHold', jsonb_build_object(
                    'percent', round(h.held * 100 / h.contract, 2), 'state', h.state, 'schedule', public._commission_sor_release(o, 'warranty')))
                  from public._commission_hold_of(o.id) h) end as warranty
      from sales_opportunities o
     where o.contract_date is not null and public._commission_sor_eligible(o)
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'opportunityId', p.id,
             'sorNo', coalesce(p.sor_code, 'SOR-' || p.serial_no),
             'projectTitle', p.project_title,
             'clientName', p.client_name,
             'contractDate', p.contract_date,
             'ready', cardinality(p.missing) = 0,
             'missing', to_jsonb(p.missing)) || coalesce(p.release, '{}'::jsonb) || coalesce(p.warranty, '{}'::jsonb)
           order by p.contract_date, p.id), '[]'::jsonb)
    into v_rows
    from picked p
   where v_all
      or ('project_completion' = any (p.missing)
          and public._commission_may_tick('project_completion', p.id, v_viewer));

  return jsonb_build_object('scope', case when v_all then 'all' else 'mine' end, 'rows', v_rows);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_release(p_release_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
  v_open jsonb;
  v_paid jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  if v_release.status = 'draft' and public._commission_cuts_apply(v_release) then
    -- Fixes the scores that are due, as opening a score does (#1907). This is why it is volatile.
    perform public._commission_kpi_settle(v_release.coverage_start);
  end if;

  with line as (
    select l.id, l.status, l.part, l.opportunity_id, l.reason, l.acted_at, l.acted_by, l.approved_at, l.approved_by,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then f.figures - 'full'
                  || case when l.approved_at is null then jsonb_build_object('fingerprint', md5(f.raw::text))
                          else '{}'::jsonb end
                  || jsonb_build_object('approved', case when l.approved_at is not null then jsonb_build_object(
                       'at', l.approved_at,
                       'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.approved_by)) end)
                else jsonb_build_object(
                  'opportunityId', l.opportunity_id, 'sorNo', l.sor_no, 'projectTitle', l.project_title,
                  'clientName', l.client_name, 'reason', l.reason, 'actedAt', l.acted_at,
                  'actedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.acted_by))
           end
           || jsonb_build_object('id', l.id, 'status', l.status, 'part', l.part, 'history', coalesce(
                (select jsonb_agg(jsonb_build_object(
                          'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                          'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
                        order by v.created_at)
                   from commission_release_events v
                  where v.release_id = p_release_id and v.opportunity_id = l.opportunity_id and v.part = l.part), '[]'::jsonb))
           order by l.client_name, l.sor_no, l.part, l.id), '[]'::jsonb)
    into v_lines
    from line l
    -- Shown with the cuts. The line's own fingerprint is of the figures before them, which is what a line's approval fixes.
    left join public._commission_release_cut_lines(p_release_id) f on f.line_id = l.id;

  v_paid := public._commission_lines_paid(v_lines);

  if v_release.status = 'draft' then
    select jsonb_agg(jsonb_build_object('kind', b.kind, 'text', b.message)
                     || case when e.id is null then '{}'::jsonb else jsonb_build_object('employee', jsonb_build_object('id', e.id, 'name', e.name)) end
                     || case when b.opportunity_id is null then '{}'::jsonb else jsonb_build_object('opportunityId', b.opportunity_id) end order by b.n)
      into v_open
      from public._commission_release_blockers(p_release_id, array(
             select distinct (p->'employee'->>'id')::uuid from jsonb_array_elements(v_lines) l cross join lateral jsonb_array_elements(l->'people') p
              where jsonb_array_length(p->'parts') > 0)) with ordinality as b(kind, employee_id, opportunity_id, message, n)
      left join employees e on e.id = b.employee_id;
  end if;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'canRelease', public._commission_may_release(v_viewer),
    'finalApproval', public._commission_release_final_approval(v_release, v_viewer)
                     || case when v_open is null then '{}'::jsonb else jsonb_build_object('canAnswer', false) end,
    -- What has to be settled before the final approval, for the Final Approvers and Management.
    'open', coalesce(v_open, '[]'::jsonb),
    'releasedOn', v_release.released_on,
    'releasedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_release.released_by),
    'referenceNo', v_release.reference_no,
    'proofUrl', v_release.proof_url,
    'lines', v_lines,
    'charges', public._commission_charges_shown(p_release_id, v_paid, null),
    -- Released + kept by the company + not assigned + rounding = the pools of its SORs.
    'totals', (select jsonb_build_object('released', x.released - c.taken, 'keptByCompany', x.kept + c.taken, 'notAssigned', x.unassigned, 'rounding', x.rounding)
                 from (select coalesce(sum((l->>'releaseAmount')::numeric), 0) as released, coalesce(sum((l->>'keptByCompany')::numeric), 0) as kept,
                              coalesce(sum((l->>'unassignedAmount')::numeric), 0) as unassigned,
                              coalesce(sum((l->>'rounding')::numeric), 0) as rounding
                         from jsonb_array_elements(v_lines) l where l->>'status' = 'in_release') x
                cross join (select coalesce(sum(k.taken), 0) as taken from public._commission_release_charges(p_release_id, v_paid) k) c));
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_amounts(p_release_id uuid)
 RETURNS TABLE(employee_id uuid, lines jsonb, total numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with share as (
    select (p->'employee'->>'id')::uuid as employee_id,
           l.id as line_id,
           c.figures as f,
           p,
           round((p->>'releaseAmount')::numeric, 2) as amount
      from commission_release_lines l
      join public._commission_release_cut_lines(p_release_id) c on c.line_id = l.id
      cross join lateral jsonb_array_elements(c.figures->'people') as p
     where l.release_id = p_release_id and l.status = 'in_release' and l.approved_figures is not null
  )
  select s.employee_id,
         jsonb_agg(jsonb_build_object(
           'lineId', s.line_id,
           'sorNo', s.f->>'sorNo',
           'projectTitle', s.f->>'projectTitle',
           'clientName', s.f->>'clientName',
           'parts', (select coalesce(jsonb_agg(part - 'amount' - 'positionId' - 'paid' - 'cuts'), '[]'::jsonb)
                       from jsonb_array_elements(s.p->'parts') as part),
           'share', round((s.p->>'amount')::numeric, 2),
           'cuts', public._commission_cuts_shown(s.p->'cuts'),
           'amount', s.amount
         )
         -- The person's own share, whole and in its two parts; of the contract only the percentage.
         || case when s.f ? 'hold' then jsonb_build_object('part', s.f->'part', 'heldPercent', s.f->'hold'->'percent', 'split', s.p->'split') else '{}'::jsonb end
         order by s.f->>'clientName', s.f->>'sorNo', s.line_id),
         sum(s.amount) - coalesce((select sum(c.taken) from public._commission_release_charges(p_release_id) c where c.employee_id = s.employee_id), 0)
    from share s
   group by s.employee_id;
$function$;

CREATE OR REPLACE FUNCTION public.commission_person(p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := public._commission_page_person(v_viewer, p_employee_id);
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_realized jsonb;
  v_projected jsonb;
  v_unrated jsonb;
  v_releases jsonb;
  v_charges jsonb;
begin
  with picked as materialized (
    select o.id, o.contract_date, o.created_at, o.project_title, o.client_name,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_code,
           -- Realized and Projected as the Commission Dashboard splits them.
           case when o.contract_date is not null then 'realized'
                when not public._commission_is_past_won(o) then 'projected' end as scope,
           -- Priced as that person's own normal view: no other amount goes out below but their department totals.
           public._commission_sor_entry(o, coalesce(o.contract_date, v_today), v_person, false) as entry
      from public._commission_person_sors(v_person) o
  ), share as (
    select p.*, mine.parts, coalesce(round(fixed.exact, 2), mine.amount) as amount, coalesce(fixed.exact, mine.exact) as exact, mine.departments
      from picked p
      left join lateral (
        select jsonb_agg(x.part - 'employee' - 'amount' order by x.n, x.part->>'role', x.part->>'position') as parts,
               round(sum((x.part->>'amount')::numeric), 2) as amount, sum((x.part->>'amount')::numeric) as exact,
               -- The total of each department they have a share in, and whether they head it there.
               (select jsonb_agg(jsonb_build_object('name', d->'name', 'amount', round((d->>'amount')::numeric, 2))
                                 || case when d ? 'isHead' then jsonb_build_object('isHead', true) else '{}'::jsonb end
                                 order by d->>'name')
                  from jsonb_array_elements(p.entry->'departmentShares') as d where d ? 'amount') as departments
          from (select 1 as n, s as part from jsonb_array_elements(p.entry->'salesRoleShares') as s
                 where s->'employee'->>'id' = v_person::text
                union all
                select 2, s from jsonb_array_elements(p.entry->'positionShares') as s) x) mine on true
      -- Paid in two parts: once one is approved both come from its fixed copy, whatever the SOR's figures are now (#1912).
      left join lateral (
        select coalesce((select sum((x->>'amount')::numeric)
                           from jsonb_array_elements(l.approved_figures->'full'->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                          where f->'employee'->>'id' = v_person::text), 0) as exact
          from commission_release_lines l
         where l.opportunity_id = p.id and l.status = 'in_release' and l.approved_figures ? 'full'
         order by l.part limit 1) fixed on true
     where p.scope is not null and (p.entry is null or mine.parts is not null)
  ), cut as materialized (
    select l.opportunity_id, l.part, jsonb_build_object('paid', p->'releaseAmount', 'cuts', public._commission_cuts_shown(p->'cuts'), 'settled', r.status <> 'draft') as body
      from (select l.release_id, array_agg(l.id) as lines from commission_release_lines l join picked on picked.id = l.opportunity_id
             where l.status = 'in_release' group by l.release_id) g
      join commission_releases r on r.id = g.release_id
      -- What Management typed on a Draft goes to the full view only.
     cross join lateral public._commission_release_cut_lines(g.release_id, array[v_person], public._commission_full_view(v_viewer), g.lines) c
      join commission_release_lines l on l.id = c.line_id
     cross join lateral jsonb_array_elements(c.figures->'people') p
     where p->'cuts' <> '[]'::jsonb
  ), row as (
    select scope, entry is null as unrated, contract_date, created_at, id,
           jsonb_build_object('id', id, 'sorCode', sor_code, 'projectTitle', project_title,
                              'clientName', client_name, 'contractDate', contract_date)
           || case when entry is null then '{}'::jsonb
                   else jsonb_build_object('parts', parts, 'amount', amount, 'departments', coalesce(departments, '[]'::jsonb))
                   || coalesce((select jsonb_build_object('paid', cut.body->'paid', 'cut', cut.body) from cut where cut.opportunity_id = share.id and cut.part = 'main'),
                               jsonb_build_object('paid', coalesce((select public._commission_part_amount(exact, 'main', h.held, h.returned, h.contract)
                                                                      from public._commission_hold_of(share.id) h), amount)))
                   -- 'paid' is what is paid now, and this is what waits for the warranty (#1912), with a 'paid' of its own.
                   || coalesce((select jsonb_build_object('warranty', jsonb_build_object(
                             'percent', round(h.held * 100 / h.contract, 2), 'state', h.state,
                             'waits', public._commission_part_amount(exact, 'warranty', h.held, h.held, h.contract),
                             'comesBack', w.comes, 'paid', w.comes)
                           || coalesce((select jsonb_build_object('paid', cut.body->'paid', 'cut', cut.body) from cut where cut.opportunity_id = share.id and cut.part = 'warranty'), '{}'::jsonb))
                         from public._commission_hold_of(share.id) h
                        cross join lateral (select public._commission_part_amount(exact, 'warranty', h.held, case when h.state = 'waiting' then h.held else h.returned end, h.contract) as comes) w), '{}'::jsonb) end as body
      from share
  )
  select coalesce(jsonb_agg(body order by contract_date desc nulls last, created_at desc, id)
                    filter (where scope = 'realized' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id)
                    filter (where scope = 'projected' and not unrated), '[]'::jsonb),
         coalesce(jsonb_agg(body order by created_at desc, id) filter (where unrated), '[]'::jsonb)
    into v_realized, v_projected, v_unrated
    from row;

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'year', r.year)
                            order by r.released_on desc, r.released_at desc), '[]'::jsonb)
    into v_releases
    from commission_releases r
   where r.status = 'released'
     and (exists (select 1 from public._commission_release_amounts(r.id) a
                  where a.employee_id = v_person and a.total > 0)
          or exists (select 1 from commission_negligence_charges c where c.release_id = r.id and c.employee_id = v_person and c.taken > 0)
          -- A head with nothing of their own there still sees their people.
          or exists (select 1 from jsonb_array_elements(public._commission_release_departments(r.id, v_person)) d where d ? 'people'));

  select coalesce(jsonb_agg(jsonb_build_object('caseId', c.case_id, 'opportunityId', c.opportunity_id, 'sorNo', public._commission_negligence_sor_name(c.opportunity_id),
                                               'percent', c.percent, 'amount', c.amount, 'reason', c.reason) order by c.decided_at, c.case_id, c.paid_release_id), '[]'::jsonb)
    into v_charges
    from public._commission_negligence_charges_of(array[v_person]) c
   where c.release_id is null and c.amount > 0;

  return jsonb_build_object(
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'fullView', public._commission_full_view(v_viewer),
    'realized', v_realized,
    'projected', v_projected,
    'unrated', v_unrated,
    'releases', v_releases,
    'charges', v_charges);
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_sor_view(p_opportunity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_sor public.sales_opportunities;
  v_line commission_release_lines;
  v_settled boolean;
  v_figures jsonb;
  v_typed boolean;
  v_split jsonb;
  v_mine numeric;
  v_later commission_release_lines;
  v_later_figures jsonb;
  v_later_settled boolean;
  v_hold record;
  v_comes numeric;
  v_copy jsonb;
  v_people uuid[];
begin
  select * into v_sor from sales_opportunities where id = p_opportunity_id;
  if v_sor.id is null then
    raise exception 'That SOR was not found.' using errcode = 'P0002';
  end if;
  if not public._commission_may_see_sor(v_sor, v_viewer) then
    raise exception 'You can''t see the commission on this SOR.' using errcode = '42501';
  end if;

  select l.* into v_line from commission_release_lines l
   where l.opportunity_id = v_sor.id and l.part = 'main' and l.status = 'in_release';
  -- The part kept back for the warranty is a line of its own (#1912).
  select l.* into v_later from commission_release_lines l
   where l.opportunity_id = v_sor.id and l.part = 'warranty' and l.status = 'in_release';
  v_later_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_later.release_id), false);
  select * into v_hold from public._commission_hold_of(v_sor.id);
  v_comes := case when v_hold.state = 'waiting' then v_hold.held else v_hold.returned end;
  -- Both parts are cut from the same whole, which either copy keeps.
  v_copy := coalesce(v_line.approved_figures, v_later.approved_figures);
  v_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_line.release_id), false);
  -- What Management typed on a Draft can still change: the full view only.
  v_typed := v_settled or public._commission_full_view(v_viewer);

  -- No Commission Rate for its day: there is no split to show.
  if public._commission_sor_pool(v_sor, coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) is not null then
    v_split := public.commission_sor_breakdown(v_sor.id);
    if v_copy is not null then
      v_split := public._commission_split_as_approved(v_split, coalesce(v_copy->'full', v_copy), v_viewer);
    end if;
    -- The cuts of the people whose share this viewer may see, and of nobody else.
    v_people := array(
      select distinct (s->'employee'->>'id')::uuid
        from (select jsonb_array_elements(v_split->'salesRoleShares') as s
              union all
              select jsonb_path_query(v_split, '$.departmentShares[*].positions[*].holders[*]')) x
       where s ? 'amount');
    if v_line.id is not null then
      select c.figures into v_figures from public._commission_release_cut_lines(v_line.release_id, v_people, v_typed, array[v_line.id]) c;
    end if;
    if v_later.id is not null then
      select c.figures into v_later_figures
        from public._commission_release_cut_lines(v_later.release_id, v_people, v_later_settled or public._commission_full_view(v_viewer), array[v_later.id]) c;
    end if;

    with share as (
      select s.share, s.n, 0 as d, 0::bigint as p, null::text as position_id from jsonb_array_elements(v_split->'salesRoleShares') with ordinality as s(share, n)
      union all
      select h.share, h.n, d.n, p.n, p.pos->>'id'
        from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n)
       cross join lateral jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n)
       cross join lateral jsonb_array_elements(p.pos->'holders') with ordinality as h(share, n)
    ), seen as (
      -- An amount in the breakdown is a share this viewer may see.
      select share.d, share.p, share.n, share.share || case when share.share ? 'amount'
               then jsonb_build_object('paid', round(coalesce((mine.part->>'paid')::numeric, w.now), 2), 'cuts', coalesce(mine.part->'cuts', '[]'::jsonb))
               || case when v_hold.held is null then '{}'::jsonb else jsonb_build_object('warranty', jsonb_build_object(
                    'waits', w.waits, 'comesBack', w.comes, 'paid', round(coalesce((later.part->>'paid')::numeric, w.comes), 2), 'cuts', coalesce(later.part->'cuts', '[]'::jsonb))) end
               else '{}'::jsonb end as share
        from share
       cross join lateral (select public._commission_part_amount((share.share->>'amount')::numeric, 'main', v_hold.held, v_hold.returned, v_hold.contract) as now,
                                  public._commission_part_amount((share.share->>'amount')::numeric, 'warranty', v_hold.held, v_hold.held, v_hold.contract) as waits,
                                  public._commission_part_amount((share.share->>'amount')::numeric, 'warranty', v_hold.held, v_comes, v_hold.contract) as comes) w
        left join lateral (select x as part
                             from jsonb_array_elements(v_figures->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                            where f->'employee'->>'id' = share.share->'employee'->>'id'
                              and case when share.position_id is null then x->>'role' = share.share->>'role' else x->>'positionId' = share.position_id end
                            limit 1) mine on true
        left join lateral (select x as part
                             from jsonb_array_elements(v_later_figures->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                            where f->'employee'->>'id' = share.share->'employee'->>'id'
                              and case when share.position_id is null then x->>'role' = share.share->>'role' else x->>'positionId' = share.position_id end
                            limit 1) later on true
    )
    -- The duplicates of these shares are left out, so no amount is here twice.
    select (v_split - 'positionShares' - 'teamShares') || jsonb_build_object(
             'salesRoleShares', coalesce((select jsonb_agg(share order by n) from seen where d = 0), '[]'::jsonb),
             'departmentShares', (
               select jsonb_agg(d.share || jsonb_build_object('key', (select c.key from commission_departments c where c.name = d.share->>'name'))
                        || case when d.share ? 'positions' then jsonb_build_object('positions', (
                             select coalesce(jsonb_agg(p.pos || jsonb_build_object('holders', coalesce(
                                      (select jsonb_agg(share order by n) from seen where seen.d = d.n and seen.p = p.n), '[]'::jsonb)) order by p.n), '[]'::jsonb)
                               from jsonb_array_elements(d.share->'positions') with ordinality as p(pos, n))) else '{}'::jsonb end
                        order by d.n)
                 from jsonb_array_elements(v_split->'departmentShares') with ordinality as d(share, n))),
           (select sum((share->>'amount')::numeric) from seen where share->'employee'->>'id' = v_viewer::text)
      into v_split, v_mine;
  end if;

  return jsonb_build_object(
    'opportunityId', v_sor.id,
    -- What names it, for someone who gets nothing else of the SOR (#1905).
    'sor', jsonb_build_object('sorNo', coalesce(v_sor.sor_code, 'SOR-' || v_sor.serial_no), 'projectTitle', v_sor.project_title,
                              'clientName', v_sor.client_name, 'stage', public._commission_stage_label(v_sor)),
    'contractDate', v_sor.contract_date,
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_sor.id and c.condition = 'full_collection' and c.undone_at is null),
    'schedule', public._commission_sor_release(v_sor),
    -- Whether the amounts are fixed: its release is Approved or Released.
    'settled', v_settled,
    -- Whether they come from the line's fixed copy, which a later change of a rate or holder does not move.
    'fixed', v_copy is not null,
    'conditions', public._commission_sor_conditions(v_sor, v_viewer,
      public._commission_sees_releases(v_viewer) or public.sor_access_level(v_sor.id) in ('full', 'participant')),
    'split', v_split,
    -- Everything they get on this SOR, over all their shares; null with none.
    'mine', case when v_mine is not null then jsonb_build_object('amount', round(v_mine, 2)) || coalesce(
      (select jsonb_build_object('paid', f->'releaseAmount', 'cuts', public._commission_cuts_shown(f->'cuts'))
         from jsonb_array_elements(v_figures->'people') f where f->'employee'->>'id' = v_viewer::text),
      jsonb_build_object('paid', round(public._commission_part_amount(v_mine, 'main', v_hold.held, v_hold.returned, v_hold.contract), 2), 'cuts', '[]'::jsonb))
      -- Apart from it, what waits for the warranty and what is paid of that.
      || case when v_hold.held is null then '{}'::jsonb else jsonb_build_object('warranty', jsonb_build_object(
           'waits', public._commission_part_amount(v_mine, 'warranty', v_hold.held, v_hold.held, v_hold.contract),
           'comesBack', public._commission_part_amount(v_mine, 'warranty', v_hold.held, v_comes, v_hold.contract),
           'settled', v_later_settled) || coalesce(
             (select jsonb_build_object('paid', f->'releaseAmount', 'cuts', public._commission_cuts_shown(f->'cuts'))
                from jsonb_array_elements(v_later_figures->'people') f where f->'employee'->>'id' = v_viewer::text),
             jsonb_build_object('paid', public._commission_part_amount(v_mine, 'warranty', v_hold.held, v_comes, v_hold.contract), 'cuts', '[]'::jsonb))) end end)
    -- The Deal Team types it in while it is blank (after that, a Super Admin only).
    || case when v_sor.contract_date is null then jsonb_build_object('contractDateBy', jsonb_build_object(
         'dealOwner', (select e.name from employees e where e.id = v_sor.deal_owner_id),
         'canFill', public.sor_access_level(v_sor.id) = 'full' and coalesce(public.sor_can_edit_opportunity(v_sor.id), false))) else '{}'::jsonb end;
end;
$function$;

CREATE OR REPLACE FUNCTION public.commission_won_projects(p_search text DEFAULT NULL::text, p_page integer DEFAULT 1, p_page_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_full boolean;
  v_search text := lower(btrim(coalesce(p_search, '')));
  v_size integer := least(greatest(coalesce(p_page_size, 25), 1), 50);
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_result jsonb;
begin
  if not exists (select 1 from employees where id = v_viewer and not coalesce(is_deleted, false)) then
    raise exception 'Sign in to see the won projects.' using errcode = '42501';
  end if;
  v_full := public._commission_full_view(v_viewer);

  with won as materialized (
    select o.id, o.contract_date, o.created_at
      from sales_opportunities o
     where o.contract_date is not null
       and (v_search = '' or position(v_search in lower(concat_ws(' ', coalesce(o.sor_code, 'SOR-' || o.serial_no), o.project_title, o.client_name))) > 0)
       and public._commission_sor_eligible(o)
  ), shown as materialized (
    select w.id, w.contract_date, w.created_at, public.commission_sor_view(w.id) as view
      from (select * from won order by contract_date desc, created_at desc, id limit v_size offset (v_page - 1) * v_size) w
  )
  select jsonb_build_object(
           'fullView', v_full,
           'total', (select count(*) from won),
           'rows', coalesce(jsonb_agg(
             jsonb_build_object('id', id) || (view->'sor') || jsonb_build_object(
               'contractDate', view->'contractDate',
               'collectedOn', view->'collectedOn',
               'schedule', view->'schedule',
               'unrated', view->'split' = 'null'::jsonb,
               'mine', case when view->'mine' <> 'null'::jsonb then ((view->'mine') - 'cuts') #- '{warranty,cuts}' end)
             || case when v_full then jsonb_build_object(
                  'contractValue', view->'split'->'contractValue', 'commissionPool', view->'split'->'commissionPool') else '{}'::jsonb end
             order by contract_date desc, created_at desc, id), '[]'::jsonb))
    into v_result
    from shown;
  return v_result;
end;
$function$;

-- Who may call what. ----------------------------------------------------------------------------------------
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('_commission_may_tick', '_commission_sor_released', '_commission_release_conditions_locked', '_commission_release_sync', 
                         '_commission_release_takes_sor', '_commission_release_place', '_commission_sor_release', '_commission_hold_of', 
                         '_commission_part_amount', '_commission_part_condition', '_commission_line_full_figures', '_commission_release_line_figures', '_commission_cut_adjustment', 
                         '_commission_share_steps', '_commission_figures_cut', '_commission_release_recheck_line', '_commission_release_line_leaving', 
                         '_approval_commission_line_apply', '_approval_commission_line_card', '_commission_release_adjustments_carry', '_commission_inputs_negligence', 
                         '_commission_blockers_negligence', '_commission_negligence_charges_of', '_commission_release_charges', '_commission_charges_shown', 
                         '_commission_release_cut_state', '_commission_negligence_leave_charges', '_commission_release_finalise', '_commission_negligence_outcome_on', 
                         '_commission_negligence_outcome', '_commission_warranty', '_commission_warranty_history', '_commission_sor_conditions', '_commission_release_amounts')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('commission_tick_condition', 'commission_undo_condition', 'commission_record_warranty_return', 'commission_create_release', 
                         'commission_set_release_cutoff', 'commission_set_line_aside', 'commission_set_adjustment', 'commission_release_readiness', 
                         'commission_release', 'commission_person', 'commission_sor_view', 'commission_won_projects')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
