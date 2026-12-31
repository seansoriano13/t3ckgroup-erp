-- The part of a contract a client keeps until the warranty ends reads "Retention" on every screen since 1.118.4. The
-- approval card of a release line, the refusals and one release history reason come from the database and still said
-- "kept back for the warranty", "the part kept back" or "Warranty Hold". They now say retention too.
--
-- Only wording changes. Each body is the live one (supabase/schema/staging.sql) with those texts as the only edits.
-- Names, stored values, error codes and permissions stay. Safe to run twice.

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
                    || case when l.part = 'warranty' then ', the retention' else '' end, 280),
    'opened_at', l.created_at,
    'listable', l.status = 'in_release' and r.status = 'draft'
  )
  from public.commission_release_lines l
  join public.commission_releases r on r.id = l.release_id
  join public.sales_opportunities o on o.id = l.opportunity_id
  left join public.employees e on e.id = o.deal_owner_id
  where l.id = p_record;
$function$
;

CREATE OR REPLACE FUNCTION public._commission_line_payments_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- A line that is itself being deleted is no longer there to keep its payments.
  if tg_op <> 'INSERT' and exists (
       select 1 from commission_release_lines l join commission_releases r on r.id = l.release_id
        where l.id = old.line_id and (l.status = 'paid_outside' or r.status <> 'draft')) then
    raise exception 'This payment is already paid, so it stays on its line.' using errcode = 'AP409';
  end if;
  if tg_op <> 'DELETE' and not exists (
       select 1 from commission_release_lines l
         join commission_releases r on r.id = l.release_id and r.status = 'draft'
         join commission_release_conditions c on c.opportunity_id = l.opportunity_id
        where l.id = new.line_id and l.part = 'warranty' and l.status = 'in_release'
          and c.id = new.payment_id and c.condition = 'warranty_return' and c.undone_at is null) then
    raise exception 'A payment joins only the retention line of its own SOR, on a Draft.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._commission_release_place(p_opportunity_id uuid, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_draft commission_releases;
  v_line commission_release_lines;
  v_wanted boolean;
  v_changed integer := 0;
  v_part text;
  v_payments uuid[];
begin
  perform public._commission_lock_releases(false);
  select * into v_draft from commission_releases where status = 'draft';
  if not found then
    return;
  end if;
  foreach v_part in array array['main', 'warranty'] loop
    v_line := null;
    if v_part = 'warranty' then
      select * into v_line from commission_release_lines where release_id = v_draft.id and opportunity_id = p_opportunity_id and part = 'warranty';
      -- Set aside on this Draft: a release has one line for this part, so a payment that comes now waits for the next one.
      if v_line.status in ('held_back', 'paid_outside') then
        continue;
      end if;
      v_payments := public._commission_payments_for(v_draft, p_opportunity_id, v_line.id);
      v_wanted := cardinality(v_payments) > 0;
    else
      v_wanted := public._commission_sor_ready(p_opportunity_id) and public._commission_release_takes_sor(v_draft, p_opportunity_id);
      if v_wanted and exists (select 1 from commission_release_lines
                               where opportunity_id = p_opportunity_id and part = 'main' and status in ('in_release', 'paid_outside')) then
        continue;
      end if;
    end if;

    if v_wanted then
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
      if v_part = 'warranty' then
        select * into v_line from commission_release_lines where release_id = v_draft.id and opportunity_id = p_opportunity_id and part = 'warranty';
        with gone as (
          delete from commission_release_line_payments where line_id = v_line.id and payment_id <> all (v_payments) returning payment_id
        ), come as (
          insert into commission_release_line_payments (payment_id, line_id)
          select x, v_line.id from unnest(v_payments) x
           where not exists (select 1 from commission_release_line_payments where payment_id = x)
          returning payment_id
        ), moved as (
          select payment_id, 'payment_left' as action, p_reason as reason from gone
          union all
          -- Those a line starts with are its own "joined".
          select payment_id, 'payment_joined', null from come where v_changed = 0
        )
        insert into commission_release_events (release_id, opportunity_id, part, action, detail, reason, actor_id)
        select v_draft.id, p_opportunity_id, v_part, m.action, jsonb_build_object('returnedOn', c.collected_on, 'amount', c.amount), m.reason, p_actor
          from moved m join commission_release_conditions c on c.id = m.payment_id
         order by c.collected_on, c.ticked_at, c.id;
        -- Approved for other payments than it has now. Each change adds or takes payments, never both, so the sum tells.
        if v_line.approved_at is not null and (v_line.approved_figures->'hold'->>'returned')::numeric is distinct from
             (select sum(amount) from commission_release_conditions where id = any (v_payments)) then
          perform public._commission_line_approval_clear(v_line.id, coalesce(p_reason, 'Another payment of the retention joined this line.'), p_actor);
        end if;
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
$function$
;

CREATE OR REPLACE FUNCTION public.commission_record_warranty_return(p_opportunity_id uuid, p_returned_on date, p_amount numeric DEFAULT NULL::numeric, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- One payment of the part kept back: with no amount, all that still waits. A reason says that the rest will not come
-- back; with an amount of zero that is all it says (#2028).
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_sor sales_opportunities;
  v_tick commission_release_conditions;
  v_waits numeric;
  v_amount numeric;
  v_contract numeric;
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
    raise exception 'This contract has no retention.' using errcode = 'P0002';
  end if;
  select v_tick.amount - coalesce(h.returned, 0), h.contract into v_waits, v_contract from public._commission_hold_of(p_opportunity_id) h;
  if exists (select 1 from commission_release_conditions where opportunity_id = p_opportunity_id and condition = 'warranty_closed' and undone_at is null) then
    raise exception 'It is recorded that the rest will not come back. Undo that first.' using errcode = '23505';
  elsif v_waits <= 0 then
    raise exception 'All of the retention is already recorded as returned.' using errcode = '23505';
  end if;

  v_amount := round(coalesce(p_amount, v_waits), 2);
  -- Two people recording it at once wait for each other on the lock of the SOR, so the second one finds the first.
  if exists (select 1 from commission_release_conditions
              where opportunity_id = p_opportunity_id and condition = 'warranty_return' and undone_at is null
                and collected_on = p_returned_on and amount = v_amount) then
    raise exception 'A payment of % pesos on % is already recorded. If the client made two equal payments that day, record them as one payment with the total.',
      to_char(v_amount, 'FM999,999,999,999,990.00'), to_char(p_returned_on, 'FMMon FMDD, YYYY') using errcode = '23505';
  end if;
  -- Written this way round, so that NaN is refused too.
  if not (v_amount >= 0 and v_amount <= v_waits) or (v_amount = 0 and p_amount <> 0) then
    raise exception 'A payment must be more than zero, and not more than the % pesos that still wait.', to_char(v_waits, 'FM999,999,999,999,990.00') using errcode = '22023';
  end if;
  if v_amount = 0 and v_reason is null then
    raise exception 'Give a reason why the rest will not come back.' using errcode = '22023';
  end if;
  if v_amount = v_waits and v_reason is not null then
    raise exception 'With this payment all of it came back, so there is no rest to give a reason for.' using errcode = '22023';
  end if;
  if v_amount > 0 and p_returned_on is null then
    raise exception 'Give the date the client returned the money.' using errcode = '22023';
  end if;
  if v_amount > 0 and p_returned_on < v_tick.collected_on then
    raise exception 'The client cannot return it before the day of Full Collection, %.', to_char(v_tick.collected_on, 'FMMon FMDD, YYYY')
      using errcode = '22023';
  end if;

  if v_amount > 0 then
    insert into commission_release_conditions (opportunity_id, condition, collected_on, amount, percent, ticked_by)
    values (p_opportunity_id, 'warranty_return', p_returned_on, v_amount, round(v_amount * 100 / v_contract, 2), v_actor);
  end if;
  if v_reason is not null then
    insert into commission_release_conditions (opportunity_id, condition, amount, percent, note, ticked_by)
    values (p_opportunity_id, 'warranty_closed', v_waits - v_amount, round((v_waits - v_amount) * 100 / v_contract, 2), v_reason, v_actor);
  end if;
  perform public._commission_release_sync(p_opportunity_id, null, v_actor);
end;
$function$
;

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
  v_returned date;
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
  -- A payment that was marked paid outside the app stays when the tick is undone (#2028), so its day still counts.
  if p_condition = 'full_collection' then
    select min(collected_on) into v_returned from commission_release_conditions
     where opportunity_id = p_opportunity_id and condition = 'warranty_return' and undone_at is null;
    if v_returned < p_collected_on then
      raise exception 'The client already returned some of the retention on %, so Full Collection cannot be after that day.', to_char(v_returned, 'FMMon FMDD, YYYY')
        using errcode = '22023';
    end if;
  end if;
  -- What was paid outside the app was worked out with the part kept back then. Another one now would pay some of it
  -- again, or never (#1912).
  if p_condition = 'full_collection' and exists (
       select 1 from commission_release_lines where opportunity_id = p_opportunity_id and status = 'paid_outside') then
    select amount into v_before from commission_release_conditions
     where opportunity_id = p_opportunity_id and condition = 'full_collection' order by ticked_at desc limit 1;
    if v_held is distinct from v_before then
      raise exception 'This SOR, or a part of it, is already marked paid outside the app, so the retention cannot change. Tick Full Collection again %.',
        case when v_before is null then 'with no retention' else 'with the same retention as before' end using errcode = 'AP409';
    end if;
  -- The part the client keeps back until the warranty ends. Written this way round, so that NaN is refused too.
  elsif v_held is not null then
    if p_condition <> 'full_collection' then
      raise exception 'Only Full Collection takes a retention.' using errcode = '22023';
    elsif not (v_held > 0 and v_held < 'Infinity') then
      raise exception 'The retention must be more than zero.' using errcode = '22023';
    elsif coalesce(v_sor.expected_value, 0) <= 0 then
      raise exception 'Give the SOR its contract value first, then the retention.' using errcode = '22023';
    elsif v_held >= v_sor.expected_value then
      raise exception 'The retention must be less than the contract value.' using errcode = '22023';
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
$function$
;

CREATE OR REPLACE FUNCTION public.sor_retention_collected(p_opportunity_id uuid, p_collected_on date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me uuid := public.get_employee_id();
  i record;
  v_old date;
begin
  -- One change at a time on an SOR.
  perform 1 from sales_opportunities where id = p_opportunity_id for no key update;
  select * into i from public._retention_items(p_opportunity_id);
  -- The person named may say it is collected, or their reminders would never end.
  if not (public._retention_may_write(p_opportunity_id)
          or exists (select 1 from employees e where e.id = v_me and e.id = i.collector_id and e.is_deleted is not true)) then
    raise exception 'Only the person named to collect it, the Deal Owner, someone who may edit this SOR, or Finance can mark the retention money collected.'
      using errcode = '42501';
  end if;
  if i.release_date is null then
    raise exception 'This SOR has no Retention release date.' using errcode = '22023';
  end if;
  if i.hold_state is not null then
    raise exception 'This SOR''s retention is recorded in Commission. Finance records what the client returned there, and that counts here too.'
      using errcode = '22023';
  end if;
  if p_collected_on > (now() at time zone 'Asia/Manila')::date then
    raise exception 'The day it was collected cannot be in the future.' using errcode = '22023';
  end if;
  v_old := i.collected_on;
  if v_old is not distinct from p_collected_on then
    return;
  end if;

  insert into sor_retention (opportunity_id, collected_on, collected_by)
  values (p_opportunity_id, p_collected_on, case when p_collected_on is not null then v_me end)
  on conflict (opportunity_id) do update
    set collected_on = excluded.collected_on, collected_by = excluded.collected_by, updated_at = now();

  perform public._retention_history(
    p_opportunity_id, v_me,
    case when p_collected_on is null then format('Retention money marked as not collected (was collected on %s).', to_char(v_old, 'FMMon FMDD, YYYY'))
         when v_old is null then format('Retention money marked as collected on %s.', to_char(p_collected_on, 'FMMon FMDD, YYYY'))
         else format('Retention money: collected date changed from %s to %s.', to_char(v_old, 'FMMon FMDD, YYYY'), to_char(p_collected_on, 'FMMon FMDD, YYYY')) end,
    jsonb_build_object('event', 'RETENTION_COLLECTED', 'from', v_old, 'to', p_collected_on, 'employeeId', v_me));
end;
$function$
;
