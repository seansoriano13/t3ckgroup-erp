-- #2028 (spec #1898, follows #1912): the client may return the money kept back for the warranty in several payments.
--
-- Each payment is a record of its own, a 'warranty_return'. That the rest will not come back is a record of its own
-- too, 'warranty_closed', with a reason. An SOR has at most one 'warranty' line on each release, which pays every
-- payment that joined it. commission_release_line_payments says which payment is on which line: the payment is its key,
-- so the table itself keeps a payment from ever being on two.
--
-- What a line pays is the share up to and including its own payments, rounded, less the same for the payments on the
-- lines before it. So the parts add up to what waited, to the centavo, and the last payment brings the leftover.
-- The order of the lines is the order their releases were made in. There is one Draft at a time and it is always the
-- newest, and a payment only joins or leaves the line of the Draft. What is on an Approved release, or was marked paid
-- outside the app, never changes, so no line moves once it is paid. A payment recorded late, with an old day, waits for
-- the next release like any other and comes after them.
--
-- Every part is cut from one whole: the figures of the first part that was fixed, on an Approved release or by marking it
-- paid outside the app. commission_release_lines.outside_whole keeps them for the second.
--
-- One payment, and nothing kept back, give the figures they gave before. Safe to run twice.

create table if not exists public.commission_release_line_payments (
  payment_id uuid primary key references public.commission_release_conditions (id) on delete cascade,
  line_id uuid not null references public.commission_release_lines (id) on delete cascade
);
create index if not exists commission_release_line_payments_line_idx on public.commission_release_line_payments (line_id);
comment on table public.commission_release_line_payments is
  'Which release line pays which payment of the part kept back for the warranty (#2028). A payment is on one line at most; one with no row waits for a release.';
alter table public.commission_release_line_payments enable row level security;
revoke all on public.commission_release_line_payments from public, anon, authenticated;

-- Before #2028 a return could be undone after its line was marked paid outside the app. Which payment that line paid is
-- then nowhere, and recording it again would pay it again. So this stops, before it changes anything.
do $$
declare
  v_count integer;
begin
  select count(*) into v_count
    from public.commission_release_lines l
   where l.part = 'warranty' and l.status = 'paid_outside'
     and not exists (select 1 from public.commission_release_line_payments p where p.line_id = l.id)
     and not exists (select 1 from public.commission_release_conditions c
                      where c.opportunity_id = l.opportunity_id and c.condition = 'warranty_return' and c.undone_at is null and c.amount > 0
                        and not exists (select 1 from public.commission_release_line_payments p where p.payment_id = c.id));
  if v_count > 0 then
    raise exception '% warranty line(s) marked paid outside the app have no recorded payment, because it was undone since. Record what the client returned on those SORs again, then run this migration again.', v_count
      using hint = 'They are the commission_release_lines with part = warranty and status = paid_outside whose SOR has no warranty_return that is not undone.';
  end if;
end;
$$;

-- What is recorded -----------------------------------------------------------------------------------------
alter table public.commission_release_conditions disable trigger commission_release_conditions_locked;
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_condition_check;
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_check;
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_amount_check;
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_note_check;
drop index if exists public.commission_release_conditions_current_key;

drop trigger if exists commission_release_line_payments_locked on public.commission_release_line_payments;

-- What was recorded the old way: "nothing came back" was a return of zero, and a return of a part closed the rest.
update public.commission_release_conditions t
   set condition = 'warranty_closed', amount = f.amount, percent = f.percent
  from public.commission_release_conditions x
  left join lateral (select f.amount, f.percent from public.commission_release_conditions f
                      where f.opportunity_id = x.opportunity_id and f.condition = 'full_collection' and f.ticked_at <= x.ticked_at
                      order by f.ticked_at desc limit 1) f on true
 where x.id = t.id and t.condition = 'warranty_return' and t.amount = 0;
with partly as (
  update public.commission_release_conditions t set note = null
    from public.commission_release_conditions f, public.commission_release_conditions was
   where t.condition = 'warranty_return' and t.undone_at is null and t.note is not null and was.id = t.id
     and f.opportunity_id = t.opportunity_id and f.condition = 'full_collection' and f.undone_at is null and f.amount > t.amount
  returning t.opportunity_id, was.note, f.amount - t.amount as rest, round((f.amount - t.amount) * f.percent / f.amount, 2) as percent, t.ticked_by, t.ticked_at
)
insert into public.commission_release_conditions (opportunity_id, condition, amount, percent, note, ticked_by, ticked_at)
select opportunity_id, 'warranty_closed', rest, percent, note, ticked_by, ticked_at from partly;
-- An SOR had one return and one line for it.
insert into public.commission_release_line_payments (payment_id, line_id)
select c.id, l.id
  from public.commission_release_lines l
  join public.commission_release_conditions c on c.opportunity_id = l.opportunity_id and c.condition = 'warranty_return' and c.undone_at is null
 where l.part = 'warranty' and l.status in ('in_release', 'paid_outside')
   and not exists (select 1 from public.commission_release_line_payments p where p.line_id = l.id or p.payment_id = c.id)
on conflict do nothing;

create unique index commission_release_conditions_current_key on public.commission_release_conditions (opportunity_id, condition)
  where undone_at is null and condition <> 'warranty_return';
alter table public.commission_release_conditions add constraint commission_release_conditions_condition_check
  check (condition in ('full_collection', 'finance_validation', 'project_completion', 'hr_clearance', 'warranty_return', 'warranty_closed'));
alter table public.commission_release_conditions add constraint commission_release_conditions_check
  check ((condition in ('full_collection', 'warranty_return')) = (collected_on is not null));
alter table public.commission_release_conditions add constraint commission_release_conditions_amount_check
  check (amount is null or (condition in ('full_collection', 'warranty_return', 'warranty_closed') and amount > 0));
alter table public.commission_release_conditions add constraint commission_release_conditions_note_check
  check (note is null or condition in ('warranty_return', 'warranty_closed'));
alter table public.commission_release_conditions drop constraint if exists commission_release_conditions_closed_check;
alter table public.commission_release_conditions add constraint commission_release_conditions_closed_check
  check (condition <> 'warranty_closed' or note is not null);
alter table public.commission_release_conditions enable trigger commission_release_conditions_locked;
comment on column public.commission_release_conditions.amount is
  'Full Collection: the part of the contract the client keeps back until the warranty ends, null for none. warranty_return: one payment of it. warranty_closed: what will not come back.';
comment on column public.commission_release_conditions.note is
  'warranty_closed: why the rest will not come back. On a warranty_return only from before #2028: why it was not all of it.';

-- The first part still joins one release ever. The part kept back joins a release once (commission_release_lines_release_sor_key).
drop index if exists public.commission_release_lines_one_release_key;
create unique index commission_release_lines_one_release_key on public.commission_release_lines (opportunity_id)
  where part = 'main' and status in ('in_release', 'paid_outside');

-- The whole an SOR's parts are cut from, as it was when this line was marked paid outside the app. Lines marked before
-- #2028 have none, and are read from today's figures as before.
alter table public.commission_release_lines add column if not exists outside_whole jsonb;
alter table public.commission_release_lines drop constraint if exists commission_release_lines_outside_check;
alter table public.commission_release_lines add constraint commission_release_lines_outside_check
  check (outside_whole is null or status = 'paid_outside');
comment on column public.commission_release_lines.outside_whole is
  'The figures of the whole SOR when this line was marked paid outside the app, when a part is kept back (#2028). The other parts are cut from them.';

alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'adjustment_carried', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released', 'cutoff_changed', 'final_approved', 'final_approval_cleared',
                    'negligence_taken', 'payment_joined', 'payment_left'));

-- One more argument, or another answer: the old one goes first.
drop function if exists public.commission_undo_condition(uuid, text, text);
drop function if exists public._commission_hold_of(uuid);
drop function if exists public._commission_part_amount(numeric, text, numeric, numeric, numeric);
drop function if exists public._commission_negligence_outcome_on(public.commission_negligence_cases, uuid, text);

-- Which payment is on which line ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_payment_fixed(p_payment_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- Paid on an Approved release, or marked paid outside the app: from then on it stays as it is.
  select exists (
    select 1 from commission_release_line_payments p
      join commission_release_lines l on l.id = p.line_id
      join commission_releases r on r.id = l.release_id
     where p.payment_id = p_payment_id and (l.status = 'paid_outside' or r.status <> 'draft'));
$function$;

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
    raise exception 'A payment joins only the warranty line of its own SOR, on a Draft.' using errcode = 'AP409';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;
create trigger commission_release_line_payments_locked before insert or update or delete on public.commission_release_line_payments
  for each row execute function public._commission_line_payments_locked();

CREATE OR REPLACE FUNCTION public._commission_warranty_lines(p_opportunity_id uuid)
 RETURNS TABLE(n bigint, line_id uuid, release_id uuid, status text, release_status text, release jsonb, amount numeric, last_on date, payments jsonb, before numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- The lines that pay the part kept back, in the order their releases were made: what came back on each, and before it.
  select row_number() over w, l.id, r.id, l.status, r.status, jsonb_build_object('kind', r.kind, 'year', r.year, 'status', r.status),
         p.amount, p.last_on, p.payments, coalesce(sum(p.amount) over (w rows between unbounded preceding and 1 preceding), 0)
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id
   cross join lateral (
     select coalesce(sum(c.amount), 0) as amount, max(c.collected_on) as last_on,
            coalesce(jsonb_agg(jsonb_build_object('returnedOn', c.collected_on, 'amount', c.amount) order by c.collected_on, c.ticked_at, c.id), '[]'::jsonb) as payments
       from commission_release_line_payments x join commission_release_conditions c on c.id = x.payment_id and c.undone_at is null
      where x.line_id = l.id) p
   where l.opportunity_id = p_opportunity_id and l.part = 'warranty' and l.status in ('in_release', 'paid_outside')
  window w as (order by r.created_at, r.id);
$function$;

-- Finance records payments, and that the rest will not come ------------------------------------------------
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
            or case
                 -- With what came back of the part kept back for the warranty (#1912), and that the rest will not (#2028).
                 when p_condition in ('full_collection', 'finance_validation', 'warranty_return', 'warranty_closed') then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('finance'))
                 when p_condition = 'hr_clearance' then exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('hr'))
                 when p_condition = 'project_completion' then exists (
                   select 1 from public._commission_sor_holders_on(p_opportunity_id, (now() at time zone 'Asia/Manila')::date) h
                     join commission_positions p on p.id = h.position_id
                     join commission_departments d on d.id = p.department_id and d.key = 'operations'
                    where h.employee_id = e.id)
                 else false
               end));
$function$;

CREATE OR REPLACE FUNCTION public._commission_release_conditions_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if old.condition = 'warranty_return' then
    -- A payment can be put right until its own line is paid, whatever was paid before it.
    -- _commission_release_place then takes it off the Draft's line.
    if public._commission_payment_fixed(old.id) then
      raise exception 'This payment is already paid, so it cannot be undone.' using errcode = 'AP409';
    end if;
  -- That the rest will not come back moves no line, so it can always be undone.
  elsif old.condition <> 'warranty_closed' and public._commission_sor_released(old.opportunity_id) then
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
  -- A payment has a line of its own, which its own check reads (#2028).
  if p_reason is not null and p_part is null and public._commission_sor_released(p_opportunity_id) then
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
      raise exception 'The client already returned money kept back for the warranty on %, so Full Collection cannot be after that day.', to_char(v_returned, 'FMMon FMDD, YYYY')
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

CREATE OR REPLACE FUNCTION public.commission_undo_condition(p_opportunity_id uuid, p_condition text, p_reason text, p_payment_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_payments uuid[];
begin
  perform public._commission_lock_sor(p_opportunity_id);
  if not public._commission_may_tick(p_condition, p_opportunity_id, v_actor) then
    raise exception 'You are not allowed to undo this Release Condition.' using errcode = '42501';
  end if;
  if v_reason = '' then
    raise exception 'Give a reason for undoing this.' using errcode = '22023';
  end if;
  -- An approval that is on its way finishes first: what it paid cannot be undone (#2028).
  perform 1 from sales_opportunities where id = p_opportunity_id for share;
  perform public._commission_lock_releases(false);

  if p_condition = 'warranty_return' then
    -- Of several payments, the caller says which.
    v_payments := array(select id from commission_release_conditions
                         where opportunity_id = p_opportunity_id and condition = 'warranty_return' and undone_at is null
                           and id = coalesce(p_payment_id, id));
    if cardinality(v_payments) > 1 then
      raise exception 'Choose which payment to undo.' using errcode = '22023';
    end if;
  end if;
  update commission_release_conditions
     set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
   where opportunity_id = p_opportunity_id and condition = p_condition and undone_at is null
     and (v_payments is null or id = any (v_payments));
  if not found then
    raise exception '%', case when p_condition = 'warranty_return' then 'This payment is not recorded, or was already undone.' else 'This Release Condition is not ticked.' end
      using errcode = 'P0002';
  end if;
  -- What came back belongs to the part kept back, which goes with this tick. A payment marked paid outside the app was
  -- paid, whatever is ticked: it stays, so that it is never paid again (#2028).
  if p_condition = 'full_collection' then
    update commission_release_conditions
       set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
     where opportunity_id = p_opportunity_id and undone_at is null
       and (condition = 'warranty_closed' or (condition = 'warranty_return' and not public._commission_payment_fixed(id)));
  -- With a payment undone, "the rest" is no longer what Finance closed, and the payment could not be recorded again.
  elsif p_condition = 'warranty_return' then
    update commission_release_conditions
       set undone_by = v_actor, undone_at = now(), undo_reason = v_reason
     where opportunity_id = p_opportunity_id and condition = 'warranty_closed' and undone_at is null;
  end if;

  perform public._commission_release_sync(p_opportunity_id, v_reason, v_actor, case when p_condition in ('warranty_return', 'warranty_closed') then 'warranty' end);
end;
$function$;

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
    raise exception 'No part of this contract is kept back for the warranty.' using errcode = 'P0002';
  end if;
  select v_tick.amount - coalesce(h.returned, 0), h.contract into v_waits, v_contract from public._commission_hold_of(p_opportunity_id) h;
  if exists (select 1 from commission_release_conditions where opportunity_id = p_opportunity_id and condition = 'warranty_closed' and undone_at is null) then
    raise exception 'It is recorded that the rest will not come back. Undo that first.' using errcode = '23505';
  elsif v_waits <= 0 then
    raise exception 'All that the client kept back is already recorded as returned.' using errcode = '23505';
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
$function$;

-- Payments join and leave the line of the Draft ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_line_approval_clear(p_line_id uuid, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_line commission_release_lines;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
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
end;
$function$;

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
    perform public._commission_line_approval_clear(v_line.id, p_reason, p_actor);
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_payments_for(p_release commission_releases, p_opportunity_id uuid, p_line_id uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- The payments this release takes for one SOR: those on its line there, and those on no line yet.
  select array(
    select c.id
      from commission_release_conditions c
      join sales_opportunities o on o.id = c.opportunity_id
      left join commission_release_line_payments x on x.payment_id = c.id
     where c.opportunity_id = p_opportunity_id and c.condition = 'warranty_return' and c.undone_at is null
       and (x.line_id is null or x.line_id = p_line_id)
       and public._commission_release_takes(p_release, o.contract_date, c.collected_on)
       and public._commission_sor_ready(p_opportunity_id));
$function$;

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
          perform public._commission_line_approval_clear(v_line.id, coalesce(p_reason, 'Another payment of the part kept back joined this line.'), p_actor);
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
  -- The whole its amount was cut from, so that every other part is cut from it too. It goes when the mark goes (#2028).
  if new.status <> 'paid_outside' then
    new.outside_whole := null;
  elsif old.status <> 'paid_outside' then
    new.outside_whole := public._commission_release_line_copy(old)->'full';
  end if;
  -- Its payments wait for a release again. What is paid outside the app keeps them, so they are never paid twice (#2028).
  if new.status in ('held_back', 'removed') then
    delete from commission_release_line_payments where line_id = old.id;
  end if;
  return new;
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
  if new.status <> 'in_release' then
    return null;
  end if;
  -- Of the lines since the last one that was paid: a payment that comes later has no part in an adjustment made for
  -- the ones before it (#2028).
  with other as (
    select l.id, l.status, r.created_at as made_at, l.created_at
      from commission_release_lines l
      join commission_releases r on r.id = l.release_id
     where l.opportunity_id = new.opportunity_id and l.part = new.part and l.id <> new.id
  ), since as (
    select * from other o where not exists (select 1 from other p where p.status in ('in_release', 'paid_outside') and p.made_at >= o.made_at)
  )
  select s.id into v_from from since s
   where exists (select 1 from since where status = 'held_back')
   order by s.made_at desc, s.created_at desc
   limit 1;
  if v_from is null then
    return null;
  end if;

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
  -- The clock, now that no other release can be made: the order of the lines that pay a part kept back is read from it.
  insert into commission_releases (kind, year, coverage_start, coverage_end, collection_cutoff, created_by, created_at)
  values (p_kind, v_year, v_start, v_end, v_cutoff, v_actor, clock_timestamp())
  returning * into v_release;
  v_id := v_release.id;
  insert into commission_release_events (release_id, action, actor_id) values (v_id, 'created', v_actor);

  -- Every ready SOR the release takes that is on no release, and every part kept back with a payment on no line (#2028).
  with joined as (
    insert into commission_release_lines (release_id, opportunity_id, part)
    select v_id, c.opportunity_id, 'main'
      from commission_release_conditions c
     where c.condition = 'full_collection' and c.undone_at is null
       and public._commission_release_takes_sor(v_release, c.opportunity_id)
       and public._commission_sor_ready(c.opportunity_id)
       and not exists (select 1 from commission_release_lines l
                        where l.opportunity_id = c.opportunity_id and l.part = 'main' and l.status in ('in_release', 'paid_outside'))
    union all
    select v_id, c.opportunity_id, 'warranty'
      from (select distinct opportunity_id from commission_release_conditions where condition = 'warranty_return' and undone_at is null) c
     where cardinality(public._commission_payments_for(v_release, c.opportunity_id, null)) > 0
    returning opportunity_id, part
  )
  insert into commission_release_events (release_id, opportunity_id, part, action, actor_id)
  select v_id, opportunity_id, part, 'joined', v_actor from joined;
  insert into commission_release_line_payments (payment_id, line_id)
  select x, l.id from commission_release_lines l cross join lateral unnest(public._commission_payments_for(v_release, l.opportunity_id, null)) x
   where l.release_id = v_id and l.part = 'warranty';
  return v_id;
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
  -- For the part kept back: every payment on the line is one this release takes, and there is one (#2028).
  if not public._commission_sor_ready(v_line.opportunity_id)
     or not (case when v_line.part = 'main' then public._commission_release_takes_sor(v_release, v_line.opportunity_id)
                  else (select count(*) > 0 and bool_and(x.payment_id = any (public._commission_payments_for(v_release, v_line.opportunity_id, v_line.id)))
                         from commission_release_line_payments x where x.line_id = v_line.id) end) then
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

-- Which release each payment is on, or will join -----------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_part_release(p_sor sales_opportunities, p_payment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
-- For one payment of the part kept back, or with none for the SOR itself (its first part).
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_ready boolean := cardinality(public._commission_sor_missing(p_sor)) = 0;
  v_part text := case when p_payment_id is null then 'main' else 'warranty' end;
  v_collected date;
  v_joins_from date;
  v_own record;
  v_next record;
  v_line record;
  v_draft commission_releases;
  v_aside text;
  v_last date;
  v_release jsonb;
  v_late jsonb;
  v_waiting text[] := '{}';
begin
  select * into v_own from public._commission_cycle(p_sor.contract_date);

  select l.status, r.id, r.kind, r.year, r.status as release_status into v_line
    from commission_release_lines l join commission_releases r on r.id = l.release_id
   where l.opportunity_id = p_sor.id and l.part = v_part and l.status in ('in_release', 'paid_outside')
     and (p_payment_id is null or l.id = (select x.line_id from commission_release_line_payments x where x.payment_id = p_payment_id));
  if found then
    return jsonb_build_object(
      'cycleStart', v_own.cycle_start, 'cycleEnd', v_own.cycle_end,
      'release', case when v_line.status = 'in_release' then jsonb_build_object(
        'id', v_line.id, 'kind', v_line.kind, 'year', v_line.year, 'status', v_line.release_status) end,
      'onRelease', v_line.status = 'in_release', 'paidOutside', v_line.status = 'paid_outside',
      'waiting', '[]'::jsonb, 'lateFor', null);
  end if;

  if not v_ready then
    v_waiting := array['conditions'];
  end if;
  if p_sor.contract_date is not null then
    select c.collected_on into v_collected from commission_release_conditions c
     where case when p_payment_id is null then c.opportunity_id = p_sor.id and c.condition = 'full_collection' and c.undone_at is null else c.id = p_payment_id end;
    v_joins_from := coalesce(v_collected, v_today);
    select * into v_draft from commission_releases where status = 'draft';
    select max(coverage_end) into v_last from commission_releases;
    -- Its line on the Draft was set aside. For a payment also the line of an earlier one, marked paid outside the app.
    select l.status into v_aside from commission_release_lines l
     where l.release_id = v_draft.id and l.opportunity_id = p_sor.id and l.part = v_part and l.status in ('held_back', 'paid_outside');

    if v_aside is null and public._commission_release_takes(v_draft, p_sor.contract_date, v_joins_from) then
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

    if v_aside is not null then
      v_waiting := v_waiting || v_aside;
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
    if v_part = 'main' and v_collected > (v_late->>'collectionCutoff')::date then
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

CREATE OR REPLACE FUNCTION public._commission_sor_release(p_sor sales_opportunities, p_part text DEFAULT 'main'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_state text;
  v_payment uuid;
  v_own record;
begin
  if not public._commission_sor_eligible(p_sor) then
    return null;
  end if;
  if p_part <> 'warranty' then
    return public._commission_part_release(p_sor, null);
  end if;

  -- What comes next of the part kept back (#2028): the payment on the Draft, then the first one that waits for a
  -- release, then the money the client still has. When nothing more comes, the last one paid.
  select h.state into v_state from public._commission_hold_of(p_sor.id) h;
  select c.id into v_payment
    from commission_release_conditions c
    left join public._commission_warranty_lines(p_sor.id) w on w.line_id = (select x.line_id from commission_release_line_payments x where x.payment_id = c.id)
   cross join lateral (select case when w.line_id is null then 2 when w.status = 'in_release' and w.release_status = 'draft' then 1 else 3 end as place) p
   where c.opportunity_id = p_sor.id and c.condition = 'warranty_return' and c.undone_at is null
     and (p.place < 3 or v_state = 'returned')
   order by p.place, w.n desc, c.collected_on, c.ticked_at, c.id limit 1;
  if v_payment is null then
    select * into v_own from public._commission_cycle(p_sor.contract_date);
    return jsonb_build_object(
      'cycleStart', v_own.cycle_start, 'cycleEnd', v_own.cycle_end,
      'release', null, 'onRelease', false, 'paidOutside', false, 'waiting', jsonb_build_array('warranty'), 'lateFor', null);
  end if;
  return public._commission_part_release(p_sor, v_payment);
end;
$function$;

-- The figures of each part ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_fixed_whole(p_opportunity_id uuid, p_draft boolean DEFAULT true, p_but_line uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- The whole that every part of an SOR is cut from: the copy of the first part that was fixed, by an Approved release or
  -- by marking it paid outside the app. An approval on a Draft can be taken back, so it comes last, and only with p_draft.
  -- Null while nothing is fixed.
  select coalesce(l.outside_whole, l.approved_figures->'full')
    from commission_release_lines l
    join commission_releases r on r.id = l.release_id
   where l.opportunity_id = p_opportunity_id and l.id is distinct from p_but_line
     and (l.outside_whole is not null
          or (l.status = 'in_release' and l.approved_figures ? 'full' and (p_draft or r.status <> 'draft')))
   order by l.status = 'in_release' and r.status = 'draft', case when l.status = 'paid_outside' then l.acted_at else r.approved_at end, l.part
   limit 1;
$function$;

CREATE OR REPLACE FUNCTION public._commission_hold_of(p_opportunity_id uuid)
 RETURNS TABLE(held numeric, returned numeric, returned_on date, contract numeric, state text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- What the client keeps back of this SOR's contract, and all that came back of it so far. No row when nothing is kept
  -- back. 'waiting' and 'partly_returned' still wait for the client; 'returned' and 'not_returned' are finished.
  select c.amount, case when p.total is not null then p.total when x.id is not null then 0 end, p.last_on,
         -- The contract value the first fixed part was worked out from: a later change of it moves no part.
         greatest(coalesce((public._commission_fixed_whole(o.id, false)->>'contractValue')::numeric, o.expected_value, 0), c.amount),
         case when p.total is null then case when x.id is null then 'waiting' else 'not_returned' end
              when x.id is null and p.total < c.amount then 'partly_returned' else 'returned' end
    from commission_release_conditions c
    join sales_opportunities o on o.id = c.opportunity_id
   cross join lateral (select sum(t.amount) as total, max(t.collected_on) as last_on from commission_release_conditions t
                        where t.opportunity_id = o.id and t.condition = 'warranty_return' and t.undone_at is null) p
    left join commission_release_conditions x on x.opportunity_id = o.id and x.condition = 'warranty_closed' and x.undone_at is null
   where c.opportunity_id = p_opportunity_id and c.condition = 'full_collection' and c.undone_at is null and c.amount is not null;
$function$;

CREATE OR REPLACE FUNCTION public._commission_part_amount(p_full numeric, p_part text, p_held numeric, p_returned numeric, p_contract numeric, p_before numeric DEFAULT 0)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  -- One amount of an SOR, cut in whole centavo amounts: what waits is rounded, and what is paid now is the rest of the
  -- rounded whole, so the two are the whole. Untouched when nothing is kept back. For the part kept back 'p_returned' is
  -- all that came back up to and including this payment, and 'p_before' all before it: each is rounded, and the
  -- difference is paid, so any number of payments add up to the rounded part (#2028).
  select case when p_held is null then p_full
              when p_part = 'warranty' then round(p_full * coalesce(p_returned, 0) / p_contract, 2) - round(p_full * p_before / p_contract, 2)
              else round(p_full, 2) - round(p_full * p_held / p_contract, 2) end;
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
  v_on record;
  v_full jsonb;
  v_contract numeric;
  v_people jsonb;
  v_total numeric;
  v_release numeric;
  v_pool numeric;
  v_before numeric := 0;
  v_through numeric;
begin
  select * into v_line from commission_release_lines where id = p_line_id;
  select * into v_hold from public._commission_hold_of(v_line.opportunity_id);
  if v_hold.held is null then
    return public._commission_line_full_figures(p_line_id);
  end if;
  -- The payments on this line, after those on the lines before it (#2028). No row for the first part.
  select * into v_on from public._commission_warranty_lines(v_line.opportunity_id) w where w.line_id = p_line_id;
  if v_line.part = 'warranty' then
    v_before := coalesce(v_on.before, 0);
    v_through := v_before + coalesce(v_on.amount, 0);
  end if;

  -- All parts are cut from the same whole: once one is fixed, its copy is where the others come from.
  -- Without p_pin_draft an approval on a Draft does not count, to see whether what it was given for still stands.
  v_full := public._commission_fixed_whole(v_line.opportunity_id, p_pin_draft, p_line_id);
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
           public._commission_part_amount(x.exact, v_line.part, v_hold.held, v_through, v_contract, v_before) as amount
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
                        'waits', public._commission_part_amount(exact, 'warranty', v_hold.held, v_hold.held, v_contract))
                      -- What the lines before this one paid of it, and what is left after it.
                      || case when v_line.part = 'warranty' and v_before > 0 then jsonb_build_object(
                           'before', public._commission_part_amount(exact, 'warranty', v_hold.held, v_before, v_contract)) else '{}'::jsonb end
                      || case when v_line.part = 'warranty' and v_through < v_hold.held then jsonb_build_object(
                           'left', public._commission_part_amount(exact, 'warranty', v_hold.held, v_hold.held, v_contract, v_through)) else '{}'::jsonb end)
           order by employee->>'name', employee_id), '[]'::jsonb),
         coalesce(sum(amount), 0), coalesce(sum(adjusted), 0)
    into v_people, v_total, v_release
    from figured;
  v_pool := public._commission_part_amount((v_full->>'commissionPool')::numeric, v_line.part, v_hold.held, v_through, v_contract, v_before);

  return v_full || jsonb_build_object(
    'part', v_line.part,
    -- Full Collection can be undone and ticked again after a part was paid outside the app: its day is no part of the copy.
    'collectedOn', (select c.collected_on from commission_release_conditions c
                     where c.opportunity_id = v_line.opportunity_id and c.condition = 'full_collection' and c.undone_at is null),
    'hold', jsonb_build_object('held', v_hold.held, 'returned', case when v_line.part = 'warranty' then v_through - v_before else v_hold.returned end,
                               'returnedOn', case when v_line.part = 'warranty' then v_on.last_on else v_hold.returned_on end,
                               'contract', v_contract, 'percent', round(v_hold.held * 100 / v_contract, 2))
            || case when v_line.part = 'warranty' and v_before > 0 then jsonb_build_object('before', v_before) else '{}'::jsonb end
            || case when v_line.part = 'warranty' and jsonb_array_length(v_on.payments) > 1 then jsonb_build_object('payments', v_on.payments) else '{}'::jsonb end,
    'commissionPool', v_pool,
    'departmentShares', (select coalesce(jsonb_agg(d.value || jsonb_build_object('amount',
                                  public._commission_part_amount((d.value->>'amount')::numeric, v_line.part, v_hold.held, v_through, v_contract, v_before)) order by d.ordinality), '[]'::jsonb)
                           from jsonb_array_elements(v_full->'departmentShares') with ordinality d),
    'people', v_people,
    'releaseAmount', v_release,
    'keptByCompany', v_total - v_release,
    'unassignedAmount', case when (v_full->>'unassignedAmount')::numeric = 0 then 0 else v_pool - v_total end,
    -- The whole every part is cut from, kept in the fixed copy.
    'full', v_full);
end;
$function$;

CREATE OR REPLACE FUNCTION public._commission_warranty_share(p_exact numeric, p_opportunity_id uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- One amount of an SOR in the part kept back: what waits of it in all, what is paid of that after cuts, and where each
  -- piece is. 'p_lines' has, by line id, the 'amount', 'paid' and 'cuts' that lines on a release have for it. No row
  -- when nothing is kept back.
  with hold as (
    select h.*, h.state in ('waiting', 'partly_returned') as open, case when h.state in ('waiting', 'partly_returned') then h.held else h.returned end as comes
      from public._commission_hold_of(p_opportunity_id) h
  ), line as (
    select w.n, w.status, w.release, w.release_status, w.amount as pesos, p_lines->(w.line_id::text) as figures,
           public._commission_part_amount(p_exact, 'warranty', hold.held, w.before + w.amount, hold.contract, w.before) as share
      from hold cross join public._commission_warranty_lines(p_opportunity_id) w
  ), figured as (
    select line.*, coalesce((figures->>'amount')::numeric, share) as amount, coalesce((figures->>'paid')::numeric, share) as paid,
           figures is not null as known from line
  ), summed as (
    select coalesce(sum(pesos), 0) as pesos, sum(pesos) filter (where known) as known_pesos, sum(paid) filter (where known) as known_paid,
           sum(paid - amount) filter (where known) as cut,
           coalesce(bool_and(release_status <> 'draft'), false) and coalesce(bool_or(status = 'in_release'), false) as settled,
           coalesce(jsonb_agg(jsonb_build_object('release', release, 'paidOutside', status = 'paid_outside', 'settled', release_status <> 'draft',
                                                 'amount', round(amount, 2), 'paid', round(paid, 2)) order by n), '[]'::jsonb) as lines
      from figured
  )
  select jsonb_build_object(
           'waits', public._commission_part_amount(p_exact, 'warranty', hold.held, hold.held, hold.contract),
           'comesBack', c.comes,
           'paid', case when known_pesos is null then c.comes when known_pesos = hold.comes then round(known_paid, 2) else round(c.comes + cut, 2) end,
           'cuts', (select coalesce(jsonb_agg(x.value order by f.n, x.ordinality), '[]'::jsonb)
                      from figured f cross join lateral jsonb_array_elements(f.figures->'cuts') with ordinality x),
           'settled', settled and not hold.open and pesos = hold.returned)
         || case when lines <> '[]'::jsonb then jsonb_build_object('lines', lines) else '{}'::jsonb end
         -- Came back, and waits for a release.
         || case when hold.returned > pesos then jsonb_build_object('pending', public._commission_part_amount(p_exact, 'warranty', hold.held, hold.returned, hold.contract, pesos)) else '{}'::jsonb end
    from hold cross join summed
   cross join lateral (select public._commission_part_amount(p_exact, 'warranty', hold.held, hold.comes, hold.contract) as comes) c;
$function$;

-- Negligence Cases when the part kept back is paid on several releases -------------------------------------
CREATE OR REPLACE FUNCTION public._commission_negligence_outcome_on(p_case commission_negligence_cases, p_viewer uuid, p_line commission_release_lines)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
-- What it did to one line; with none, to what is on no line yet.
declare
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
  select * into v_release from commission_releases r where r.id = p_line.release_id and p_line.status = 'in_release';
  if v_release.status <> 'draft' then
    -- As that release used it, whatever changed since.
    select c into v_used from jsonb_array_elements(v_release.cut_inputs->'negligence'->'cases') c where c->>'id' = p_case.id::text;
    v_rate := case when v_used is not null then (v_used->>'percent')::numeric else v_rate end;
  end if;

  if v_used is null and p_case.happened_on < public._commission_cuts_start()
     and not exists (select 1 from commission_negligence_charges h where h.case_id = p_case.id and h.release_id is not null) then
    return jsonb_build_object('state', 'before_start', 'startsOn', public._commission_cuts_start());
  elsif p_line.status = 'paid_outside' then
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
      from public._commission_release_cut_lines(v_release.id, case when not v_all then array[p_viewer] end, false, array[p_line.id]) f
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
-- What a decided case did to the SOR and, apart from it, to each line that pays the part kept back for the warranty
-- (#1912, #2028). The last of those is for what is on no line yet.
declare
  v_line commission_release_lines;
  v_main jsonb;
  v_later jsonb;
  v_parts jsonb := '[]'::jsonb;
begin
  select * into v_line from commission_release_lines l where l.opportunity_id = p_case.opportunity_id and l.part = 'main' and l.status in ('in_release', 'paid_outside');
  v_main := public._commission_negligence_outcome_on(p_case, p_viewer, v_line);
  if v_main->>'state' in ('before_start', 'no_rate') then
    return v_main;
  end if;
  for v_line in
    select l.* from public._commission_hold_of(p_case.opportunity_id) h
     cross join public._commission_warranty_lines(p_case.opportunity_id) w join commission_release_lines l on l.id = w.line_id order by w.n
  loop
    v_later := public._commission_negligence_outcome_on(p_case, p_viewer, v_line);
    -- Both on one release that was already paid: its charge is for what both paid.
    if not (v_later->>'state' = 'after_payment' and v_later->'release' = v_main->'release') then
      v_parts := v_parts || v_later;
    end if;
  end loop;
  if exists (select 1 from public._commission_hold_of(p_case.opportunity_id) h
              where h.state in ('waiting', 'partly_returned')
                 or h.returned > (select coalesce(sum(w.amount), 0) from public._commission_warranty_lines(p_case.opportunity_id) w)) then
    v_parts := v_parts || public._commission_negligence_outcome_on(p_case, p_viewer, null);
  end if;
  return v_main || case when v_parts = '[]'::jsonb then '{}'::jsonb else jsonb_build_object('warranty', v_parts) end;
end;
$function$;

-- What each viewer reads -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._commission_warranty_history(p_opportunity_id uuid, p_full boolean, p_opens boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- Every undone payment, and every undone "the rest will not come back" ('closed'), with what it said; null for none.
  -- Pesos for the full view, what was typed for whoever opens the SOR.
  select jsonb_agg(jsonb_build_object(
             'id', t.id, 'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = t.ticked_by), 'at', t.ticked_at,
             'percent', t.percent, 'returnedOn', t.collected_on,
             'undoneBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = t.undone_by), 'undoneAt', t.undone_at)
             || case when t.condition = 'warranty_closed' then jsonb_build_object('closed', true) else '{}'::jsonb end
             || case when p_full then jsonb_build_object(case when t.condition = 'warranty_closed' then 'rest' else 'returned' end, t.amount) else '{}'::jsonb end
             || case when p_opens then jsonb_build_object('reason', t.undo_reason) else '{}'::jsonb end
             || case when p_opens and t.note is not null then jsonb_build_object('note', t.note) else '{}'::jsonb end order by t.undone_at, t.ticked_at, t.condition desc, t.id)
    from commission_release_conditions t
   where t.opportunity_id = p_opportunity_id and t.condition in ('warranty_return', 'warranty_closed') and t.undone_at is not null;
$function$;

CREATE OR REPLACE FUNCTION public._commission_warranty(p_sor sales_opportunities, p_viewer uuid, p_opens boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
-- The part kept back for the warranty, for one viewer: each payment, what still waits for the client, and whether the
-- rest is given up (#2028). The percentage is for everyone; pesos of the contract are absent outside the full view, and
-- what Finance typed is for whoever opens the SOR.
declare
  v_hold record;
  v_closed commission_release_conditions;
  v_may boolean := public._commission_may_tick('warranty_return', p_sor.id, p_viewer) and public._commission_sor_eligible(p_sor);
  v_full boolean := public._commission_full_view(p_viewer);
  v_open boolean;
  v_payments jsonb;
begin
  select * into v_hold from public._commission_hold_of(p_sor.id);
  if v_hold.held is null then
    return null;
  end if;
  v_open := v_hold.state in ('waiting', 'partly_returned');
  select * into v_closed from commission_release_conditions
   where opportunity_id = p_sor.id and condition = 'warranty_closed' and undone_at is null;
  select coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id, 'returnedOn', t.collected_on, 'percent', round(t.amount * 100 / v_hold.contract, 2),
             'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = t.ticked_by), 'at', t.ticked_at,
             'schedule', case when public._commission_sor_eligible(p_sor) then public._commission_part_release(p_sor, t.id) end,
             'canUndo', v_may and not public._commission_payment_fixed(t.id))
             || case when v_full then jsonb_build_object('amount', t.amount) else '{}'::jsonb end
             || case when p_opens and t.note is not null then jsonb_build_object('note', t.note) else '{}'::jsonb end order by t.collected_on, t.ticked_at, t.id), '[]'::jsonb)
    into v_payments
    from commission_release_conditions t where t.opportunity_id = p_sor.id and t.condition = 'warranty_return' and t.undone_at is null;
  return jsonb_build_object(
      'percent', round(v_hold.held * 100 / v_hold.contract, 2),
      'state', v_hold.state,
      'schedule', public._commission_sor_release(p_sor, 'warranty'),
      'payments', v_payments,
      'canRecord', v_may and v_open,
      'history', coalesce(public._commission_warranty_history(p_sor.id, v_full, p_opens), '[]'::jsonb))
    || case when v_full then jsonb_build_object('held', v_hold.held)
         -- The contract value came down to the part kept back or below it: nothing is left for the first part.
         || case when v_hold.held >= v_hold.contract then jsonb_build_object('coversContract', true) else '{}'::jsonb end
       else '{}'::jsonb end
    || case when v_hold.returned is null then '{}'::jsonb else jsonb_build_object(
         'returnedPercent', round(v_hold.returned * 100 / v_hold.contract, 2), 'returnedOn', v_hold.returned_on)
         || case when v_full then jsonb_build_object('returned', v_hold.returned) else '{}'::jsonb end end
    -- What the client still has.
    || case when not v_open then '{}'::jsonb else jsonb_build_object('waitsPercent', round((v_hold.held - coalesce(v_hold.returned, 0)) * 100 / v_hold.contract, 2))
         || case when v_full then jsonb_build_object('waits', v_hold.held - coalesce(v_hold.returned, 0)) else '{}'::jsonb end end
    || case when v_closed.id is null then '{}'::jsonb else jsonb_build_object('closed', jsonb_build_object(
         'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_closed.ticked_by), 'at', v_closed.ticked_at,
         'percent', round((v_hold.held - v_hold.returned) * 100 / v_hold.contract, 2), 'canUndo', v_may)
         || case when v_full then jsonb_build_object('amount', v_hold.held - v_hold.returned) else '{}'::jsonb end
         || case when p_opens then jsonb_build_object('reason', v_closed.note) else '{}'::jsonb end) end;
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
  v_released boolean := public._commission_sor_released(p_sor.id);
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
             -- Not what the undo itself would refuse: the SOR is on an Approved release (#2028).
             'canUndo', t.ticked_at is not null and v_eligible and not v_released and c.key <> 'management_approval' and public._commission_may_tick(c.key, p_sor.id, p_viewer),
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
  -- Undoing Full Collection undoes the payments too: with nothing kept back now, its history still shows.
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
      -- Paid in parts: once one is fixed all come from its copy, whatever the SOR's figures are now (#1912, #2028).
      left join lateral (
        select coalesce((select sum((x->>'amount')::numeric)
                           from jsonb_array_elements(w.whole->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                          where f->'employee'->>'id' = v_person::text), 0) as exact
          from (select public._commission_fixed_whole(p.id) as whole) w where w.whole is not null) fixed on true
     where p.scope is not null and (p.entry is null or mine.parts is not null)
  ), on_release as materialized (
    select l.opportunity_id, l.id as line_id, l.part, p->'amount' as amount, p->'releaseAmount' as paid, public._commission_cuts_shown(p->'cuts') as cuts, r.status <> 'draft' as settled
      from (select l.release_id, array_agg(l.id) as lines from commission_release_lines l join picked on picked.id = l.opportunity_id
             where l.status = 'in_release' group by l.release_id) g
      join commission_releases r on r.id = g.release_id
      -- What Management typed on a Draft goes to the full view only.
     cross join lateral public._commission_release_cut_lines(g.release_id, array[v_person], public._commission_full_view(v_viewer), g.lines) c
      join commission_release_lines l on l.id = c.line_id
     cross join lateral jsonb_array_elements(c.figures->'people') p
  ), row as (
    select scope, entry is null as unrated, contract_date, created_at, id,
           jsonb_build_object('id', id, 'sorCode', sor_code, 'projectTitle', project_title,
                              'clientName', client_name, 'contractDate', contract_date)
           || case when entry is null then '{}'::jsonb
                   else jsonb_build_object('parts', parts, 'amount', amount, 'departments', coalesce(departments, '[]'::jsonb))
                   || coalesce((select jsonb_build_object('paid', x.paid, 'cut', jsonb_build_object('paid', x.paid, 'cuts', x.cuts, 'settled', x.settled))
                                  from on_release x where x.opportunity_id = share.id and x.part = 'main' and x.cuts <> '[]'::jsonb),
                               jsonb_build_object('paid', coalesce((select public._commission_part_amount(exact, 'main', h.held, h.returned, h.contract)
                                                                      from public._commission_hold_of(share.id) h), amount)))
                   -- 'paid' is what is paid now, and this is what waits for the warranty (#1912), with a 'paid' of its own and
                   -- each release that pays some of it (#2028).
                   || coalesce((select jsonb_build_object('warranty', jsonb_build_object('percent', round(h.held * 100 / h.contract, 2), 'state', h.state)
                           || (w.share - 'cuts' - 'settled')
                           || case when w.share->'cuts' = '[]'::jsonb then '{}'::jsonb
                                   else jsonb_build_object('cut', jsonb_build_object('paid', w.share->'paid', 'cuts', w.share->'cuts', 'settled', w.share->'settled')) end)
                         from public._commission_hold_of(share.id) h
                        cross join lateral (select public._commission_warranty_share(exact, share.id, (
                          select jsonb_object_agg(x.line_id, jsonb_build_object('amount', x.amount, 'paid', x.paid, 'cuts', x.cuts))
                            from on_release x where x.opportunity_id = share.id and x.part = 'warranty')) as share) w), '{}'::jsonb) end as body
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
  v_later record;
  -- By line, what each person there gets of the part kept back.
  v_later_people jsonb := '[]'::jsonb;
  v_hold record;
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
  select * into v_hold from public._commission_hold_of(v_sor.id);
  -- Every part is cut from the same whole, which the copy of the first fixed one keeps. With nothing kept back, the line's own.
  v_copy := coalesce(public._commission_fixed_whole(v_sor.id), v_line.approved_figures);
  v_settled := coalesce((select r.status <> 'draft' from commission_releases r where r.id = v_line.release_id), false);
  -- What Management typed on a Draft can still change: the full view only.
  v_typed := v_settled or public._commission_full_view(v_viewer);

  -- No Commission Rate for its day: there is no split to show.
  if public._commission_sor_pool(v_sor, coalesce(v_sor.contract_date, (now() at time zone 'Asia/Manila')::date)) is not null then
    v_split := public.commission_sor_breakdown(v_sor.id);
    if v_copy is not null then
      v_split := public._commission_split_as_approved(v_split, v_copy, v_viewer);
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
    -- The part kept back for the warranty has a line on each release that pays some of it (#1912, #2028).
    for v_later in select * from public._commission_warranty_lines(v_sor.id) w where w.status = 'in_release' loop
      v_later_people := v_later_people || coalesce((
        select jsonb_agg(jsonb_build_object('lineId', v_later.line_id, 'person', f))
          from public._commission_release_cut_lines(v_later.release_id, v_people, v_later.release_status <> 'draft' or public._commission_full_view(v_viewer), array[v_later.line_id]) c
         cross join lateral jsonb_array_elements(c.figures->'people') f), '[]'::jsonb);
    end loop;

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
               || case when v_hold.held is null then '{}'::jsonb else jsonb_build_object('warranty', public._commission_warranty_share((share.share->>'amount')::numeric, v_sor.id, later.lines)) end
               else '{}'::jsonb end as share
        from share
       cross join lateral (select public._commission_part_amount((share.share->>'amount')::numeric, 'main', v_hold.held, v_hold.returned, v_hold.contract) as now) w
        left join lateral (select x as part
                             from jsonb_array_elements(v_figures->'people') f cross join lateral jsonb_array_elements(f->'parts') x
                            where f->'employee'->>'id' = share.share->'employee'->>'id'
                              and case when share.position_id is null then x->>'role' = share.share->>'role' else x->>'positionId' = share.position_id end
                            limit 1) mine on true
        left join lateral (select jsonb_object_agg(l->>'lineId', jsonb_build_object('amount', x->'amount', 'paid', x->'paid', 'cuts', x->'cuts')) as lines
                             from jsonb_array_elements(v_later_people) l cross join lateral jsonb_array_elements(l->'person'->'parts') x
                            where l->'person'->'employee'->>'id' = share.share->'employee'->>'id'
                              and case when share.position_id is null then x->>'role' = share.share->>'role' else x->>'positionId' = share.position_id end) later on true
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
    -- Whether they come from a line's fixed copy, which a later change of a rate or holder does not move.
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
      || case when v_hold.held is null then '{}'::jsonb else jsonb_build_object('warranty', public._commission_warranty_share(v_mine, v_sor.id, (
           select jsonb_object_agg(l->>'lineId', jsonb_build_object('amount', l->'person'->'amount', 'paid', l->'person'->'releaseAmount', 'cuts', public._commission_cuts_shown(l->'person'->'cuts')))
             from jsonb_array_elements(v_later_people) l where l->'person'->'employee'->>'id' = v_viewer::text))) end end)
    -- The Deal Team types it in while it is blank (after that, a Super Admin only).
    || case when v_sor.contract_date is null then jsonb_build_object('contractDateBy', jsonb_build_object(
         'dealOwner', (select e.name from employees e where e.id = v_sor.deal_owner_id),
         'canFill', public.sor_access_level(v_sor.id) = 'full' and coalesce(public.sor_can_edit_opportunity(v_sor.id), false))) else '{}'::jsonb end;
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
       and p.proname in ('_commission_payment_fixed', '_commission_line_payments_locked', '_commission_warranty_lines',
                         '_commission_may_tick', '_commission_release_conditions_locked', '_commission_release_sync',
                         '_commission_line_approval_clear', '_commission_release_recheck_line', '_commission_payments_for',
                         '_commission_release_place', '_commission_release_line_leaving', '_commission_release_adjustments_carry',
                         '_approval_commission_line_apply', '_commission_part_release', '_commission_sor_release',
                         '_commission_fixed_whole', '_commission_hold_of', '_commission_part_amount', '_commission_release_line_figures',
                         '_commission_warranty_share', '_commission_negligence_outcome_on', '_commission_negligence_outcome',
                         '_commission_warranty_history', '_commission_warranty', '_commission_sor_conditions')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('commission_tick_condition', 'commission_undo_condition', 'commission_record_warranty_return',
                         'commission_create_release', 'commission_person', 'commission_sor_view')
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
