-- #1899 (spec #1898, ADR 0066): the PO date picks an SOR's Commission Cycle, the client's payment picks
-- the release. The first version looked at the Full Collection date alone. Now a release takes an SOR when
-- its Contract Date is on or before the end of the release's cycle and it was fully collected by the
-- Collection Cut-off kept on the release. coverage_start and coverage_end stay the Commission Cycle.
-- The 2026 catch-up looks at the collected date only, as before.

-- ---------------------------------------------------------------------------
-- The Commission Cycle, in one place
-- ---------------------------------------------------------------------------
-- The Commission Cycle a day falls in, the release it is paid in, and that release's usual cut-off.
create or replace function public._commission_cycle(p_on date)
returns table (cycle_start date, cycle_end date, release_kind text, release_year integer, usual_cutoff date)
language sql
immutable
set search_path = public
as $$
  select case when november then make_date(y, 4, 1) else make_date(y - 1, 10, 1) end,
         case when november then make_date(y, 9, 30) else make_date(y, 3, 31) end,
         case when november then 'november' else 'may' end,
         y,
         case when november then make_date(y, 10, 31) else make_date(y, 4, 30) end
    from (select extract(month from p_on) between 4 and 9 as november,
                 extract(year from p_on + interval '3 months')::integer as y) d
   where p_on is not null;
$$;

-- The last day the one 2026 catch-up covers.
create or replace function public._commission_catch_up_end()
returns date
language sql
immutable
set search_path = public
as $$ select date '2026-12-31' $$;

-- ---------------------------------------------------------------------------
-- The Collection Cut-off on each release
-- ---------------------------------------------------------------------------
alter table public.commission_releases add column if not exists collection_cutoff date;

-- A Released release refuses every update, so its lock is off for this fill only.
do $$
begin
  if exists (select 1 from public.commission_releases where collection_cutoff is null) then
    alter table public.commission_releases disable trigger commission_releases_locked;
    update public.commission_releases r
       set collection_cutoff = case when r.kind = 'catch_up' then r.coverage_end
                                    else (select c.usual_cutoff from public._commission_cycle(r.coverage_end) c) end
     where r.collection_cutoff is null;
    alter table public.commission_releases enable trigger commission_releases_locked;
  end if;
end;
$$;

alter table public.commission_releases alter column collection_cutoff set not null;
alter table public.commission_releases drop constraint if exists commission_releases_cutoff_check;
alter table public.commission_releases add constraint commission_releases_cutoff_check
  check (collection_cutoff >= coverage_end);

alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
-- Every action of #1898, in each file that sets this list: running one file again never takes a later one's away.
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'adjustment_carried', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released', 'cutoff_changed', 'final_approved', 'final_approval_cleared',
                    'negligence_taken'));

-- An Approved release keeps its cut-off, as it keeps its cycle.
create or replace function public._commission_releases_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if old.status = 'released' then
    raise exception 'This Commission Release is Released, so it cannot change.' using errcode = 'AP409';
  end if;
  if old.status <> 'draft'
     and (new.status = 'draft'
          or (new.kind, new.year, new.coverage_start, new.coverage_end, new.collection_cutoff)
             is distinct from (old.kind, old.year, old.coverage_start, old.coverage_end, old.collection_cutoff)) then
    raise exception 'This Commission Release is Approved, so it cannot change.' using errcode = 'AP409';
  end if;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The joining rule, in one place
-- ---------------------------------------------------------------------------
-- Whether a release takes an SOR with these two dates. Being ready is asked apart (_commission_sor_ready).
create or replace function public._commission_release_takes(
  p_release public.commission_releases,
  p_contract_date date,
  p_collected_on date
)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    p_collected_on <= p_release.collection_cutoff
      and (p_release.kind = 'catch_up' or p_contract_date <= p_release.coverage_end),
    false);
$$;

-- The same, for an SOR as it now stands: false without a Full Collection tick.
create or replace function public._commission_release_takes_sor(
  p_release public.commission_releases,
  p_opportunity_id uuid
)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
      from commission_release_conditions c
      join sales_opportunities o on o.id = c.opportunity_id
     where c.opportunity_id = p_opportunity_id and c.condition = 'full_collection' and c.undone_at is null
       and public._commission_release_takes(p_release, o.contract_date, c.collected_on));
$$;
create or replace function public._commission_release_place(p_opportunity_id uuid, p_reason text, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_draft commission_releases;
  v_wanted boolean;
  v_changed integer := 0;
begin
  perform public._commission_lock_releases(false);
  select * into v_draft from commission_releases where status = 'draft';
  if not found then
    return;
  end if;
  v_wanted := public._commission_sor_ready(p_opportunity_id)
    and public._commission_release_takes_sor(v_draft, p_opportunity_id);

  if v_wanted then
    if exists (select 1 from commission_release_lines
                where opportunity_id = p_opportunity_id and status in ('in_release', 'paid_outside')) then
      return;
    end if;
    -- A held-back line stays as it is: that SOR waits for the next Draft.
    insert into commission_release_lines as l (release_id, opportunity_id)
    values (v_draft.id, p_opportunity_id)
    on conflict (release_id, opportunity_id) do update
      set status = 'in_release', reason = null, acted_by = null, acted_at = null
      where l.status = 'removed';
    get diagnostics v_changed = row_count;
    if v_changed > 0 then
      insert into commission_release_events (release_id, opportunity_id, action, actor_id)
      values (v_draft.id, p_opportunity_id, 'joined', p_actor);
    end if;
  else
    update commission_release_lines
       set status = 'removed', reason = p_reason, acted_by = p_actor, acted_at = now()
     where release_id = v_draft.id and opportunity_id = p_opportunity_id and status = 'in_release';
    if found then
      insert into commission_release_events (release_id, opportunity_id, action, reason, actor_id)
      values (v_draft.id, p_opportunity_id, 'left', p_reason, p_actor);
    end if;
  end if;
end;
$function$;

-- ---------------------------------------------------------------------------
-- An SOR that changes under an approved line
-- ---------------------------------------------------------------------------
-- What a line's figures say before any cut: who has which share of what. Two copies with the same answer pay the same.
create or replace function public._commission_figures_gross(p_figures jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'contractValue', p_figures->'contractValue', 'pool', p_figures->'commissionPool',
    'people', (select jsonb_agg(jsonb_build_array(p->'employee'->'id', (
                        select jsonb_agg(jsonb_build_array(x.share, x.part->'percent', x.part->'amount') order by x.share, x.part->>'amount')
                          from (select part, coalesce(part->>'role', part->>'positionId') as share from jsonb_array_elements(p->'parts') part) x))
                        order by p->'employee'->>'id')
                 from jsonb_array_elements(p_figures->'people') p where jsonb_array_length(p->'parts') > 0));
$$;

-- The SOR on an approved Draft line changed. Where that moves a share, Management's approval is cleared with a
-- history line and they are asked again; a first final yes goes with it, as for any change of a line. A change that
-- moves nothing clears nothing. Only for a change on the SOR: a rate or a holder changed since stays out of an
-- approved line.
create or replace function public._commission_release_recheck_line(p_opportunity_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line commission_release_lines;
begin
  -- No caller check by design: EXECUTE is revoked below (caller = the trigger on the SOR).
  perform public._commission_lock_releases(false);
  select l.* into v_line
    from commission_release_lines l join commission_releases r on r.id = l.release_id and r.status = 'draft'
   where l.opportunity_id = p_opportunity_id and l.status = 'in_release' and l.approved_at is not null
     for update of l;
  if not found
     or public._commission_figures_gross(public._commission_release_line_figures(v_line.id)) = public._commission_figures_gross(v_line.approved_figures) then
    return;
  end if;

  insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
  values (v_line.release_id, v_line.opportunity_id, 'approval_cleared',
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
$$;

-- As before, and also when the project type or the Deal Team changes: they decide who is paid what.
create or replace function public._commission_release_sor_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Without a Full Collection tick an SOR is on no Draft and cannot join one.
  if not exists (select 1 from commission_release_conditions
                  where opportunity_id = new.id and condition = 'full_collection' and undone_at is null) then
    return null;
  end if;
  begin
    perform public._commission_release_place(new.id, 'The SOR was changed.', public.get_employee_id());
  exception when others then
    raise warning 'commission release: SOR % was not placed: %', new.id, sqlerrm;
  end;
  -- Not caught: a save that fails is tried again, an approval that outlived what it was given for pays the wrong person.
  if (new.contract_date, new.expected_value, new.project_type, new.deal_owner_id, new.closing_sales_id, new.support_sales_1_id, new.support_sales_2_id, new.sales_director_id)
     is distinct from (old.contract_date, old.expected_value, old.project_type, old.deal_owner_id, old.closing_sales_id, old.support_sales_1_id, old.support_sales_2_id, old.sales_director_id) then
    perform public._commission_release_recheck_line(new.id, 'The SOR was changed.', public.get_employee_id());
  end if;
  return null;
end;
$$;

drop trigger if exists commission_release_sor_changed on public.sales_opportunities;
create trigger commission_release_sor_changed
  after update of contract_date, expected_value, is_deleted, is_scratch, is_retail, status, flow_stage_id, flow_snapshot_id, sale_type_id,
                  project_type, deal_owner_id, closing_sales_id, support_sales_1_id, support_sales_2_id, sales_director_id
  on public.sales_opportunities
  for each row
  when (old.contract_date is distinct from new.contract_date or old.expected_value is distinct from new.expected_value
        or old.is_deleted is distinct from new.is_deleted or old.is_scratch is distinct from new.is_scratch
        or old.is_retail is distinct from new.is_retail or old.status is distinct from new.status
        or old.flow_stage_id is distinct from new.flow_stage_id or old.flow_snapshot_id is distinct from new.flow_snapshot_id
        or old.sale_type_id is distinct from new.sale_type_id or old.project_type is distinct from new.project_type
        or old.deal_owner_id is distinct from new.deal_owner_id or old.closing_sales_id is distinct from new.closing_sales_id
        or old.support_sales_1_id is distinct from new.support_sales_1_id or old.support_sales_2_id is distinct from new.support_sales_2_id
        or old.sales_director_id is distinct from new.sales_director_id)
  execute function public._commission_release_sor_changed();

-- Approving a line asks the same rule again.
create or replace function public._approval_commission_line_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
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
    insert into commission_release_events (release_id, opportunity_id, action, detail, reason, actor_id)
    values (v_line.release_id, v_line.opportunity_id, 'approval_cleared',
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
     or not public._commission_release_takes_sor(v_release, v_line.opportunity_id) then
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
  insert into commission_release_events (release_id, opportunity_id, action, actor_id)
  values (v_line.release_id, v_line.opportunity_id, 'approved', p_actor);
end;
$function$;

create or replace function public.commission_create_release(p_kind text, p_year integer DEFAULT NULL::integer)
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
                    where c.condition = 'full_collection' and c.undone_at is null and c.collected_on <= v_cutoff)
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

  -- Every ready SOR the release takes that is on no release.
  with joined as (
    insert into commission_release_lines (release_id, opportunity_id)
    select v_id, c.opportunity_id
      from commission_release_conditions c
     where c.condition = 'full_collection' and c.undone_at is null
       and public._commission_release_takes_sor(v_release, c.opportunity_id)
       and public._commission_sor_ready(c.opportunity_id)
       and not exists (select 1 from commission_release_lines l
                        where l.opportunity_id = c.opportunity_id and l.status in ('in_release', 'paid_outside'))
    returning opportunity_id
  )
  insert into commission_release_events (release_id, opportunity_id, action, actor_id)
  select v_id, opportunity_id, 'joined', v_actor from joined;
  return v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Changing a Draft's cut-off
-- ---------------------------------------------------------------------------
-- The lines follow at once. An approved line that leaves loses its approval, like any line that leaves.
create or replace function public.commission_set_release_cutoff(p_release_id uuid, p_cutoff date)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
                    where c.condition = 'full_collection' and c.undone_at is null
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
    select c.opportunity_id from commission_release_conditions c
     where c.condition = 'full_collection' and c.undone_at is null
       and c.collected_on > least(v_release.collection_cutoff, p_cutoff)
       and c.collected_on <= greatest(v_release.collection_cutoff, p_cutoff)
     order by c.opportunity_id
  loop
    perform public._commission_release_place(v_sor, v_reason, v_actor);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Which release an SOR is on or will join, and why it waits
-- ---------------------------------------------------------------------------
-- Null for an SOR that earns no commission (_commission_sor_eligible). Otherwise:
--   cycleStart, cycleEnd  its Commission Cycle; null without a Contract Date
--   release               { id, kind, year, status } it is on or will join; id and status are null while
--                         nobody has made it, and the whole is null when none can be told
--   onRelease             whether it is on that release now
--   paidOutside           whether it was paid outside the app, so it joins none
--   waiting               any of conditions, cycle, collected_late, release_closed, held_back
--   lateFor               with collected_late or release_closed: { kind, year, collectionCutoff } of the release it missed.
--                         release_closed: its dates fit, but that release was Approved before the SOR could join it
-- An SOR not yet collected is placed as if it were collected today. Releases are made in order, so one
-- nobody made is passed over once a later one exists, and an Approved or Released one takes no more SORs.
-- No amounts, but no check on the caller either: for other database functions only.
create or replace function public._commission_sor_release(p_sor public.sales_opportunities)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_ready boolean := cardinality(public._commission_sor_missing(p_sor)) = 0;
  v_collected date;
  v_joins_from date;
  v_own record;
  v_next record;
  v_line record;
  v_draft commission_releases;
  v_held boolean;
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
   where l.opportunity_id = p_sor.id and l.status in ('in_release', 'paid_outside');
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
     where c.opportunity_id = p_sor.id and c.condition = 'full_collection' and c.undone_at is null;
    v_joins_from := coalesce(v_collected, v_today);
    select * into v_draft from commission_releases where status = 'draft';
    select max(coverage_end) into v_last from commission_releases;
    v_held := exists (select 1 from commission_release_lines
                       where release_id = v_draft.id and opportunity_id = p_sor.id and status = 'held_back');

    if not v_held and public._commission_release_takes(v_draft, p_sor.contract_date, v_joins_from) then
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

    if v_held then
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
    if v_collected > (v_late->>'collectionCutoff')::date then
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
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
create or replace function public._commission_release_header(p_release commission_releases)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', p_release.id, 'kind', p_release.kind, 'year', p_release.year, 'status', p_release.status,
    'coverageStart', p_release.coverage_start, 'coverageEnd', p_release.coverage_end,
    'collectionCutoff', p_release.collection_cutoff,
    'cutoffChanges', coalesce(
      (select jsonb_agg(jsonb_build_object(
                'from', v.detail->'oldCutoff', 'to', v.detail->'newCutoff', 'at', v.created_at,
                'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
              order by v.created_at)
         from commission_release_events v
        where v.release_id = p_release.id and v.action = 'cutoff_changed'), '[]'::jsonb),
    'createdAt', p_release.created_at,
    'createdBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = p_release.created_by),
    'approvedAt', p_release.approved_at,
    'approvedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = p_release.approved_by),
    'lineCount', c.total, 'approvedCount', c.approved, 'waitingCount', c.total - c.approved)
  from (select count(*) as total, count(l.approved_at) as approved
          from commission_release_lines l
         where l.release_id = p_release.id and l.status = 'in_release') c;
$function$;

create or replace function public.commission_follow_up_releases()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public._commission_sees_releases(public.get_employee_id()) then
    return '[]'::jsonb;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'kind', r.kind, 'year', r.year, 'status', r.status,
      'coverageStart', r.coverage_start, 'coverageEnd', r.coverage_end, 'collectionCutoff', r.collection_cutoff,
      'releasedOn', r.released_on
    ) order by r.coverage_end desc, r.created_at desc)
    from commission_releases r where r.status = 'released'), '[]'::jsonb);
end;
$function$;

create or replace function public.commission_release_card(p_release_id uuid, p_employee_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_person uuid := coalesce(p_employee_id, v_viewer);
  v_full boolean := public._commission_full_view(v_viewer);
  v_release commission_releases;
  v_lines jsonb;
  v_total numeric;
  v_state text;
begin
  if not exists (select 1 from employees e where e.id = v_viewer and not coalesce(e.is_deleted, false))
     or (v_person <> v_viewer and not v_full) then
    raise exception 'You can see only your own commission.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id and status = 'released';
  if not found then
    raise exception 'That Commission Release was not found, or is not Released yet.' using errcode = 'P0002';
  end if;
  select a.lines, a.total into v_lines, v_total
    from public._commission_release_amounts(p_release_id) a
   where a.employee_id = v_person and a.total > 0;
  if not found then
    raise exception 'There is no amount for % on this Commission Release.',
      case when v_person = v_viewer then 'you' else 'them' end using errcode = 'P0002';
  end if;
  v_state := public._commission_confirmation_state(p_release_id, v_person);

  return jsonb_build_object(
    'id', v_release.id, 'kind', v_release.kind, 'year', v_release.year,
    'coverageStart', v_release.coverage_start, 'coverageEnd', v_release.coverage_end, 'collectionCutoff', v_release.collection_cutoff,
    'releasedOn', v_release.released_on, 'referenceNo', v_release.reference_no,
    'employee', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_person),
    'isMine', v_person = v_viewer,
    'lines', v_lines,
    'total', v_total,
    'state', v_state,
    'canConfirm', coalesce(v_person = v_viewer and v_state = 'waiting', false),
    'history', public._commission_confirmation_history(p_release_id, v_person, true)
  ) || case when v_full then jsonb_build_object('proofUrl', v_release.proof_url) else '{}'::jsonb end;
end;
$function$;

-- Everyone but an Operations holder also reads each SOR's cycle, its release and why it waits.
create or replace function public.commission_release_readiness()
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
           case when v_all then public._commission_sor_release(o) end as release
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
             'missing', to_jsonb(p.missing)) || coalesce(p.release, '{}'::jsonb)
           order by p.contract_date, p.id), '[]'::jsonb)
    into v_rows
    from picked p
   where v_all
      or ('project_completion' = any (p.missing)
          and public._commission_may_tick('project_completion', p.id, v_viewer));

  return jsonb_build_object('scope', case when v_all then 'all' else 'mine' end, 'rows', v_rows);
end;
$function$;

-- ---------------------------------------------------------------------------
-- A Draft made under the old rule: its lines follow the new one, each with a history line
-- ---------------------------------------------------------------------------
do $$
declare
  v_sor uuid;
begin
  for v_sor in
    select opportunity_id from public.commission_release_conditions
     where condition = 'full_collection' and undone_at is null
       and exists (select 1 from public.commission_releases where status = 'draft')
     order by opportunity_id
  loop
    perform public._commission_release_place(v_sor, 'Releases now go by the Contract Date and a collection cut-off.', null);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may run what
-- ---------------------------------------------------------------------------
-- Internal: they check no caller, so only the functions above call them.
revoke all on function public._commission_cycle(date) from public, anon, authenticated;
revoke all on function public._commission_catch_up_end() from public, anon, authenticated;
revoke all on function public._commission_release_takes(public.commission_releases, date, date) from public, anon, authenticated;
revoke all on function public._commission_release_takes_sor(public.commission_releases, uuid) from public, anon, authenticated;
revoke all on function public._commission_sor_release(public.sales_opportunities) from public, anon, authenticated;
revoke all on function public._commission_figures_gross(jsonb) from public, anon, authenticated;
revoke all on function public._commission_release_recheck_line(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._commission_release_sor_changed() from public, anon, authenticated;

revoke all on function public.commission_set_release_cutoff(uuid, date) from public, anon;
grant execute on function public.commission_set_release_cutoff(uuid, date) to authenticated;
