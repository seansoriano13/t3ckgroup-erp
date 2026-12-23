-- #1901 (spec #1898): a Commission Release is final only when both Commission Final Approvers approve it.
-- The list of two (who decides first, who is second) joins the other approver lists. Approving a whole
-- release becomes the type commission_release on the approval engine (ADR 0057): one step, two people, in
-- any order. A Super Admin who is not on the list cannot answer or take back. commission_approve_release goes.

-- ---------------------------------------------------------------------------
-- The list: two people, each at a place
-- ---------------------------------------------------------------------------
alter table public.ipas_signer_lists add column if not exists place smallint;
alter table public.ipas_signer_lists drop constraint if exists ipas_signer_lists_key_chk;
alter table public.ipas_signer_lists add constraint ipas_signer_lists_key_chk
  check (list_key in ('s1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved',
                      'logistics_signed', 'payers', 'request_approvers', 'transmittal_warehouse', 'transmittal_technical',
                      'transmittal_logistics', 'transmittal_check_by', 'commission_management', 'accreditation_approvers',
                      'commission_final_approvers'));
alter table public.ipas_signer_lists drop constraint if exists ipas_signer_lists_place_chk;
alter table public.ipas_signer_lists add constraint ipas_signer_lists_place_chk
  check ((list_key = 'commission_final_approvers') = (place is not null) and (place is null or place in (1, 2)));
create unique index if not exists ipas_signer_lists_place_key on public.ipas_signer_lists (list_key, place) where place is not null;
comment on column public.ipas_signer_lists.place is
  'Commission Final Approvers only: 1 decides first (scores and cases), 2 is the second.';

alter table public.ipas_signer_list_log add column if not exists place smallint;
alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_key_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_key_chk
  check (list_key in ('s1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved',
                      'logistics_signed', 'payers', 'request_approvers', 'transmittal_warehouse', 'transmittal_technical',
                      'transmittal_logistics', 'transmittal_check_by', 'final_acquire', 'evaluation', 'markup',
                      'commission_management', 'accreditation_approvers', 'commission_final_approvers'));
-- 'moved': the same person, now at the other place.
alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_action_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_action_chk
  check (action in ('added', 'removed', 'moved'));

-- Who is at a place (1 decides first, 2 is the second), or null. A deleted employee never counts.
create or replace function public._commission_final_approver(p_place integer)
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select l.employee_id
    from public.ipas_signer_lists l
    join public.employees e on e.id = l.employee_id and not coalesce(e.is_deleted, false)
   where l.list_key = 'commission_final_approvers' and l.place = p_place;
$$;

create or replace function public._commission_is_final_approver(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select public._ipas_on_list('commission_final_approvers', p_employee_id);
$$;

-- ---------------------------------------------------------------------------
-- The release's Approval: open while no line waits, and a yes that covers only what was seen
-- ---------------------------------------------------------------------------
-- Every action of #1898, as in 20270131100000.
alter table public.commission_release_events drop constraint if exists commission_release_events_action_check;
alter table public.commission_release_events add constraint commission_release_events_action_check
  check (action in ('created', 'joined', 'left', 'adjustment_set', 'adjustment_removed', 'adjustment_carried', 'held_back', 'paid_outside',
                    'approved', 'approval_cleared', 'release_approved', 'released', 'cutoff_changed', 'final_approved', 'final_approval_cleared',
                    'negligence_taken'));

alter table public.commission_releases add column if not exists asked_at timestamptz;
comment on column public.commission_releases.asked_at is
  'When the Commission Final Approvers were told this Draft waits for them (#1901). Null while something else has to happen first, so they are told once each time it becomes ready.';

insert into public.approval_types (key, module, label, no_blocks, can_change, notify_base, blocks_editable, anyone_takes_back)
values ('commission_release', 'commission', 'Commission Release', false, true, 'COMMISSION_RELEASE_APPROVAL', false, false)
on conflict (key) do nothing;

insert into public.approval_steps (type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked)
values ('commission_release', 'approve', 1, 'Approve', 'list', 'commission_final_approvers', array['approved'], 2, true, true)
on conflict (type_key, key) do nothing;

create or replace function public._commission_release_waiting(p_release_id uuid)
returns integer
language sql
security definer
stable
set search_path = public
as $$
  select count(*)::integer from public.commission_release_lines
   where release_id = p_release_id and status = 'in_release' and approved_at is null;
$$;

-- What a release covers, without who made, approved or released it. A column added later counts by itself.
create or replace function public._commission_release_terms(p_release public.commission_releases)
returns jsonb
language sql
stable
set search_path = public
as $$
  select to_jsonb(p_release) - array['status', 'created_by', 'created_at', 'approved_by', 'approved_at',
                                     'released_by', 'released_at', 'released_on', 'reference_no', 'proof_url', 'asked_at'];
$$;

-- What a yes covers. An approved line's figures are a fixed copy, so when it was approved stands for them.
create or replace function public._commission_release_fingerprint(p_release public.commission_releases)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select md5(public._commission_release_terms(p_release)::text || coalesce(
    (select string_agg(l.id || l.status || coalesce(extract(epoch from l.approved_at)::text, ''), ',' order by l.id)
       from public.commission_release_lines l where l.release_id = p_release.id and l.status <> 'removed'), ''));
$$;

create or replace function public._approval_commission_release_describe(p_record uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'state', case when r.status <> 'draft' then 'approved'
                  when public._commission_release_waiting(r.id) = 0 then 'waiting'
                  else 'cancelled' end,
    'by', r.approved_by,
    'at', r.approved_at,
    'opener', null,
    -- Told once it is Approved: whoever can mark it Released.
    'notify', case when r.status = 'draft' then '[]'::jsonb else
      (select coalesce(jsonb_agg(e.id), '[]'::jsonb) from employees e where public._commission_may_release(e.id)) end,
    'current', 'approve')
  from commission_releases r where r.id = p_record;
$$;

create or replace function public._approval_commission_release_card(p_record uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'noun', 'Commission Release',
    'ref', public._commission_release_name(r),
    'title', public._commission_release_name(r) || ' Commission Release',
    'person_id', r.created_by,
    'person_name', e.name,
    'summary', public._commission_release_name(r) || ' Commission Release, SORs: ' || c.in_release,
    'opened_at', r.created_at,
    -- An empty Draft can still be approved, so it never blocks the next one, but nobody is asked to.
    'listable', r.status = 'draft' and c.lines > 0)
  from public.commission_releases r
  left join public.employees e on e.id = r.created_by
  cross join lateral (select count(*) as lines, count(*) filter (where l.status = 'in_release') as in_release
                        from public.commission_release_lines l where l.release_id = r.id and l.status <> 'removed') c
  where r.id = p_record;
$$;

-- Clears the approvals that no longer stand (all of them, or all but p_keep's), each with a history line.
create or replace function public._commission_release_clear_final(p_release_id uuid, p_reason text, p_keep uuid[] default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  with cleared as (
    update approval_answers n
       set cleared_at = now(), cleared_by = public.get_employee_id(), cleared_reason = p_reason
      from approvals a
     where a.id = n.approval_id and a.type_key = 'commission_release' and a.record_id = p_release_id
       and n.cleared_at is null and (p_keep is null or n.answered_by <> all (p_keep))
    returning n.answered_by, n.answered_at
  )
  insert into commission_release_events (release_id, action, detail, reason, actor_id)
  select p_release_id, 'final_approval_cleared',
         jsonb_build_object('approvedBy', c.answered_by, 'name', e.name, 'approvedAt', c.answered_at),
         p_reason, public.get_employee_id()
    from cleared c left join employees e on e.id = c.answered_by;
  return found;
end;
$$;

-- Whether a Draft waits for nothing but the Final Approvers. #1908 replaces it: the scores, cases and settings its
-- cuts need count too. So it is made here only while there is none.
do $do$
begin
  if to_regprocedure('public._commission_release_is_ready(uuid)') is null then
    create function public._commission_release_is_ready(p_release_id uuid)
    returns boolean
    language sql
    security definer
    stable
    set search_path = public
    as $$
      select public._commission_release_waiting(p_release_id) = 0
         and coalesce((public._approval_commission_release_card(p_release_id)->>'listable')::boolean, false);
    $$;
  end if;
end;
$do$;

-- Tells these Final Approvers that the release waits for them, but not one whose yes stands.
create or replace function public._commission_release_tell(p_release_id uuid, p_people uuid[], p_sender uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  insert into notifications (recipient_id, sender_id, type, title, message, reference_id)
  select x, p_sender, 'COMMISSION_RELEASE_APPROVAL_NEEDED', 'A Commission Release needs your approval',
         public._approval_commission_release_card(p_release_id)->>'summary', p_release_id::text
    from unnest(p_people) x
   where x is not null and x is distinct from p_sender and public._commission_release_final_yes(p_release_id, x) is null;
end;
$$;

-- The last call of whatever can make the Draft ready for its final approval, or stop it being ready: the Final
-- Approvers are told once each time it becomes ready. The caller took _commission_lock_releases first.
create or replace function public._commission_release_ask()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_release commission_releases;
  v_ready boolean;
begin
  -- No caller check by design: EXECUTE is revoked below (caller = other definers).
  select * into v_release from commission_releases where status = 'draft' for no key update;
  if not found then
    return;
  end if;
  v_ready := public._commission_release_is_ready(v_release.id);
  if v_ready = (v_release.asked_at is not null) then
    return;
  end if;
  update commission_releases set asked_at = case when v_ready then now() end where id = v_release.id;
  if v_ready then
    perform public._commission_release_tell(v_release.id, array[public._commission_final_approver(1), public._commission_final_approver(2)], null);
  end if;
end;
$$;

-- After any change to a Draft: the approval given before it is cleared, and the release waits again or not. The
-- caller asks the Final Approvers after it. Not wrapped in an error trap: a yes must never outlive what it covered.
create or replace function public._approval_commission_release_changed(p_release_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_approval approvals;
  v_id uuid;
  v_state text;
  v_cleared boolean;
begin
  -- One at a time: the last two lines approved at the same moment still see each other.
  perform 1 from commission_releases where id = p_release_id and status = 'draft' for no key update;
  if not found then
    return;
  end if;
  select * into v_approval from approvals
   where type_key = 'commission_release' and record_id = p_release_id order by round desc limit 1 for update;
  v_cleared := public._commission_release_clear_final(p_release_id, p_reason);
  v_id := coalesce(v_approval.id, public._approval_ensure('commission_release', p_release_id));
  v_state := public._approval_commission_release_describe(p_release_id)->>'state';
  update approvals set state = v_state, closed_at = case when v_state = 'cancelled' then now() end
   where id = v_id and state is distinct from v_state;
  -- What they approved is gone, so they are asked again.
  if v_cleared then
    update commission_releases set asked_at = null where id = p_release_id;
  end if;
end;
$$;

create or replace function public._commission_release_draft_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_release uuid;
  v_sor uuid;
begin
  if tg_op = 'UPDATE' and old is not distinct from new then
    return null;
  end if;
  if tg_table_name = 'commission_releases' then
    if tg_op = 'UPDATE' and public._commission_release_terms(old) = public._commission_release_terms(new) then
      return null;
    end if;
    perform public._approval_commission_release_changed(new.id, 'The dates of the release changed.');
    perform public._commission_release_ask();
    return null;
  end if;

  if tg_table_name = 'commission_release_adjustments' then
    select l.release_id, l.opportunity_id into v_release, v_sor from commission_release_lines l
     where l.id = case when tg_op = 'DELETE' then old.line_id else new.line_id end;
  elsif tg_op = 'DELETE' then
    v_release := old.release_id;
    v_sor := old.opportunity_id;
  else
    v_release := new.release_id;
    v_sor := new.opportunity_id;
  end if;
  perform public._approval_commission_release_changed(v_release,
    coalesce((select coalesce(o.sor_code, 'SOR-' || o.serial_no) from sales_opportunities o where o.id = v_sor), 'An SOR')
      || ' changed on this release.');
  -- One answer to many lines comes here once per line, after all of them: one look is enough.
  if coalesce(current_setting('commission.release_asked', true), '') <> txid_current()::text then
    perform set_config('commission.release_asked', txid_current()::text, true);
    perform public._commission_release_ask();
  end if;
  return null;
end;
$$;

-- At the end of the transaction, so one answer to many lines takes no lock early and asks once.
drop trigger if exists commission_release_line_changed on public.commission_release_lines;
create constraint trigger commission_release_line_changed
  after insert or update or delete on public.commission_release_lines
  deferrable initially deferred
  for each row execute function public._commission_release_draft_changed();
drop trigger if exists commission_release_adjustment_changed on public.commission_release_adjustments;
create constraint trigger commission_release_adjustment_changed
  after insert or update or delete on public.commission_release_adjustments
  deferrable initially deferred
  for each row execute function public._commission_release_draft_changed();
drop trigger if exists commission_release_terms_changed on public.commission_releases;
create constraint trigger commission_release_terms_changed
  after insert or update on public.commission_releases
  deferrable initially deferred
  for each row execute function public._commission_release_draft_changed();

-- Observe: a release approved any other way is refused for a person; an operator's repair is followed.
create or replace function public._approval_observe_commission_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if coalesce(current_setting('approval.engine', true), '') = 'on' then
    return null;
  end if;
  perform public._approval_refuse_old_path('commission_release');
  select id into v_id from approvals
   where type_key = 'commission_release' and record_id = new.id order by round desc limit 1;
  if v_id is not null then
    perform public._approval_reconcile(v_id, 'commission_release', new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists commission_release_approval on public.commission_releases;
create trigger commission_release_approval
  after update of status on public.commission_releases
  for each row when (old.status = 'draft' and new.status <> 'draft')
  execute function public._approval_observe_commission_release();

-- ---------------------------------------------------------------------------
-- Answering
-- ---------------------------------------------------------------------------
-- Before a yes: takes the locks, then says in plain words why it cannot be given. The engine runs Apply only
-- on the second yes, so what the first one needs is asked here too.
create or replace function public._approval_commission_release_before_answer(p_record uuid, p_actor uuid, p_fingerprint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_release commission_releases;
  v_set integer;
  v_waiting integer;
begin
  -- Alone: no line is joining, leaving or being approved while this is decided.
  perform public._commission_lock_releases(true);
  v_set := num_nonnulls(public._commission_final_approver(1), public._commission_final_approver(2));
  if not public._commission_is_final_approver(p_actor) and (v_set = 2 or not public._commission_full_view(p_actor)) then
    raise exception 'You are not asked to approve this. Only the two Commission Final Approvers approve a Commission Release.'
      using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_record for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_release.status <> 'draft' then
    raise exception 'This Commission Release is already Approved.' using errcode = 'AP409';
  end if;
  if v_set < 2 then
    raise exception 'A Commission Release needs two Commission Final Approvers. People set: %. Ask a Super Admin to set both in Settings > Approvers.', v_set
      using errcode = '22023';
  end if;
  v_waiting := public._commission_release_waiting(p_record);
  if v_waiting > 0 then
    raise exception 'Lines still waiting: %. Approve, hold back or mark each one paid outside the app first.', v_waiting
      using errcode = '22023';
  end if;
  if public._commission_release_final_yes(p_record, p_actor) is not null then
    raise exception 'You already approved this release. The other Commission Final Approver has to approve it too.' using errcode = '42501';
  end if;
  if coalesce(p_fingerprint, '') not in ('', public._commission_release_fingerprint(v_release)) then
    raise exception 'This release changed since you looked. Check it and approve again.' using errcode = 'AP409';
  end if;
end;
$$;

-- When this person approved the release, while that approval still stands.
create or replace function public._commission_release_final_yes(p_release_id uuid, p_employee_id uuid)
returns timestamptz
language sql
security definer
stable
set search_path = public
as $$
  select max(n.answered_at) from public.approval_answers n
    join public.approvals a on a.id = n.approval_id
   where a.type_key = 'commission_release' and a.record_id = p_release_id
     and n.answered_by = p_employee_id and n.answer = 'approved' and n.cleared_at is null;
$$;

create or replace function public._approval_commission_release_log_yes(p_record uuid, p_actor uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.commission_release_events (release_id, action, actor_id) values (p_record, 'final_approved', p_actor);
$$;

-- Only the person who approved, and only until both have. No Super Admin steps in here.
create or replace function public._approval_commission_release_before_take_back(p_record uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  perform public._commission_lock_releases(true);
  if not public._commission_full_view(p_actor) then
    raise exception 'Only the person who approved this release can take that approval back.' using errcode = '42501';
  end if;
  select status into v_status from commission_releases where id = p_record for update;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;
  if v_status <> 'draft' then
    raise exception 'Both have approved this release, so an approval can no longer be taken back.' using errcode = 'AP409';
  end if;
  if public._commission_release_final_yes(p_record, p_actor) is null then
    raise exception 'Only the person who approved this release can take that approval back.' using errcode = '42501';
  end if;
end;
$$;

-- The one place a release becomes final, on the second yes and under the releases lock: a rule that must hold
-- at that moment raises before the update, and work that belongs to it follows. #1902 and #1908 add theirs here.
create or replace function public._commission_release_finalise(p_release_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_approvers jsonb;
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

  update commission_releases set status = 'approved', approved_by = p_actor, approved_at = now() where id = p_release_id;
  perform public._approval_commission_release_log_yes(p_release_id, p_actor);
  insert into commission_release_events (release_id, action, detail, actor_id)
  values (p_release_id, 'release_approved', jsonb_build_object('approvers', v_approvers), p_actor);
end;
$$;

-- The engine keeps the first yes itself (see log_yes), so 'approved' here is always the second.
create or replace function public._approval_commission_release_apply(p_record uuid, p_answer text, p_reason text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_answer = 'approved' then
    perform public._commission_release_finalise(p_record, p_actor);
  elsif p_answer = 'taken_back' then
    perform public._commission_release_clear_final(p_record, p_reason);
  else
    raise exception 'A Commission Release is approved, or left waiting.' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Changing the list
-- ---------------------------------------------------------------------------
-- p_people is [who decides first, the second]; null leaves a place empty.
create or replace function public._commission_set_final_approvers(p_people uuid[], p_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked below (caller = ipas_set_signer_list, which asked for a Super Admin).
declare
  v_new uuid[] := array[p_people[1], p_people[2]];
  v_old uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_draft uuid;
begin
  if cardinality(p_people) > 2 then
    raise exception 'Only two people can be Commission Final Approvers.' using errcode = '22023';
  end if;
  if v_new[1] = v_new[2] then
    raise exception 'Pick two different people.' using errcode = '22023';
  end if;
  -- Alone: an approval reads this list.
  perform public._commission_lock_releases(true);
  v_old := array[(select employee_id from ipas_signer_lists where list_key = 'commission_final_approvers' and place = 1),
                 (select employee_id from ipas_signer_lists where list_key = 'commission_final_approvers' and place = 2)];
  select coalesce(array_agg(x), '{}') into v_added from unnest(array_remove(v_new, null)) x where x <> all (array_remove(v_old, null));
  select coalesce(array_agg(x), '{}') into v_removed from unnest(array_remove(v_old, null)) x where x <> all (array_remove(v_new, null));
  if exists (select 1 from unnest(v_added) x
              where not exists (select 1 from employees e where e.id = x and not coalesce(e.is_deleted, false))) then
    raise exception 'That person is not an active employee.' using errcode = '22023';
  end if;

  delete from ipas_signer_lists
   where list_key = 'commission_final_approvers' and employee_id is distinct from v_new[place];
  insert into ipas_signer_lists (list_key, employee_id, place)
  select 'commission_final_approvers', v_new[p], p from generate_series(1, 2) p
   where v_new[p] is not null and v_new[p] is distinct from v_old[p];

  insert into ipas_signer_list_log (list_key, employee_id, action, actor_id, place)
  select 'commission_final_approvers', v_old[p], 'removed', p_actor, p from generate_series(1, 2) p where v_old[p] = any (v_removed)
  union all
  select 'commission_final_approvers', v_new[p], case when v_new[p] = any (v_added) then 'added' else 'moved' end, p_actor, p
    from generate_series(1, 2) p where v_new[p] is not null and v_new[p] is distinct from v_old[p];

  -- The approval of someone who left the list no longer stands, and someone new is asked.
  select r.id into v_draft from commission_releases r where r.status = 'draft';
  if v_draft is not null then
    perform public._commission_release_clear_final(v_draft, 'No longer a Commission Final Approver.', array_remove(v_new, null));
    if public._commission_release_is_ready(v_draft) then
      perform public._commission_release_tell(v_draft, v_added, p_actor);
    end if;
  end if;

  return jsonb_build_object('list_key', 'commission_final_approvers', 'added', to_jsonb(v_added), 'removed', to_jsonb(v_removed));
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
-- Who has approved the whole release and who has not, for commission_release (its caller has the full view).
create or replace function public._commission_release_final_approval(p_release public.commission_releases, p_viewer uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with person as (
    select place, public._commission_final_approver(place) as id,
           public._commission_release_final_yes(p_release.id, public._commission_final_approver(place)) as at
      from generate_series(1, 2) place
     where p_release.status = 'draft'
    union all
    -- Once Approved: who they were then.
    select (a->>'place')::integer, (a->>'employeeId')::uuid, (a->>'at')::timestamptz
      from commission_release_events v, jsonb_array_elements(v.detail->'approvers') a
     where p_release.status <> 'draft' and v.release_id = p_release.id and v.action = 'release_approved'
  )
  select jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
                        'place', p.place,
                        'employee', case when e.id is not null then jsonb_build_object('id', e.id, 'name', e.name) end,
                        'approved', p.at is not null, 'at', p.at) order by p.place), '[]'::jsonb)
                 from person p left join employees e on e.id = p.id),
    'canAnswer', p_release.status = 'draft' and public._commission_release_waiting(p_release.id) = 0
                 and (select count(id) = 2 and coalesce(bool_or(id = p_viewer and at is null), false) from person),
    'canTakeBack', p_release.status = 'draft' and coalesce((select bool_or(id = p_viewer and at is not null) from person), false),
    -- Approved now, it still misses what is collected until its cut-off: said on the card, never a reason to refuse.
    'beforeCutoff', p_release.status = 'draft' and p_release.collection_cutoff >= (now() at time zone 'Asia/Manila')::date,
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
                         'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                         'by', case when b.id is not null then jsonb_build_object('id', b.id, 'name', b.name) end) order by v.created_at), '[]'::jsonb)
                  from commission_release_events v left join employees b on b.id = v.actor_id
                 where v.release_id = p_release.id and v.action in ('final_approved', 'final_approval_cleared')))
    || case when p_release.status = 'draft'
            then jsonb_build_object('fingerprint', public._commission_release_fingerprint(p_release)) else '{}'::jsonb end;
$$;

-- ---------------------------------------------------------------------------
-- Pre-existing functions, from their live definitions
-- ---------------------------------------------------------------------------
-- The Final Approvers read every figure. They get no other commission right.
CREATE OR REPLACE FUNCTION public._commission_full_view(p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
    where e.id = p_employee_id
      and not coalesce(e.is_deleted, false)
      and (
        exists (select 1 from public._access_held h
                    where h.employee_id = e.id and h.level = 'full' and h.right_key in ('super_admin', 'finance'))
        or public._ipas_on_list('commission_management', e.id)
        -- They read what they approve (#1901).
        or public._ipas_on_list('commission_final_approvers', e.id)
      )
  );
$function$;

-- The list gives no IPAS right.
CREATE OR REPLACE FUNCTION public.ipas_can_read()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and (h.right_key in ('purchasing', 'finance')
                          or (h.level = 'full' and h.right_key in ('logistics', 'super_admin'))))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'commission_final_approvers', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

-- The list gives no IPAS right.
CREATE OR REPLACE FUNCTION public.ipas_can_post()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  return (select exists (
      select 1 from employees e
      where e.id = get_employee_id()
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id
                     and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'commission_final_approvers', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

-- The list gives no IPAS right.
CREATE OR REPLACE FUNCTION public._ipas_employee_can_read(p_employee_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
begin
  return (select exists (
      select 1 from employees e
      where e.id = p_employee_id
        and not coalesce(e.is_deleted, false)
        and (
          exists (select 1 from _access_held h
                   where h.employee_id = e.id and h.level = 'full'
                     and h.right_key in ('purchasing', 'finance', 'logistics', 'super_admin'))
          or exists (
            select 1 from ipas_signer_lists l
             where l.employee_id = e.id
               and l.list_key not in ('payers', 'request_approvers', 'commission_management', 'commission_final_approvers', 'accreditation_approvers')
               and l.list_key not like 'transmittal\_%' escape '\'
          )
        )
    ));
end;
$function$;

-- The one setter of every list.
CREATE OR REPLACE FUNCTION public.ipas_set_signer_list(p_list_key text, p_employee_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := public.get_employee_id();
  v_wanted uuid[];
  v_have uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_missing uuid;
begin
  if v_actor is null then
    raise exception 'ipas_set_signer_list: not signed in' using errcode = '42501';
  end if;
  if not coalesce(public.is_super_admin(), false) then
    raise exception 'ipas_set_signer_list: only a Super Admin changes who is on a sign-off list' using errcode = '42501';
  end if;
  -- Two people, each at a place (#1901).
  if p_list_key = 'commission_final_approvers' then
    return public._commission_set_final_approvers(p_employee_ids, v_actor);
  end if;
  if p_list_key is null or p_list_key not in (
    's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed', 'payers', 'request_approvers',
    'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by',
    'commission_management', 'accreditation_approvers'
  ) then
    raise exception 'ipas_set_signer_list: % isn''t a sign-off list', coalesce(p_list_key, 'null') using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}'::uuid[])
    into v_wanted
    from unnest(coalesce(p_employee_ids, '{}'::uuid[])) as x
   where x is not null;

  -- One change to a list at a time.
  perform pg_advisory_xact_lock(hashtext('ipas_signer_list:' || p_list_key));

  select coalesce(array_agg(l.employee_id), '{}'::uuid[])
    into v_have
    from public.ipas_signer_lists l
   where l.list_key = p_list_key;

  select x into v_missing
    from unnest(v_wanted) as x
   where x <> all (v_have)
     and not exists (
       select 1 from public.employees e where e.id = x and not coalesce(e.is_deleted, false)
     )
   limit 1;
  if v_missing is not null then
    raise exception 'ipas_set_signer_list: employee % isn''t an active employee', v_missing using errcode = '22023';
  end if;

  select coalesce(array_agg(x), '{}'::uuid[]) into v_added from unnest(v_wanted) as x where x <> all (v_have);
  select coalesce(array_agg(x), '{}'::uuid[]) into v_removed from unnest(v_have) as x where x <> all (v_wanted);

  if cardinality(v_removed) > 0 then
    delete from public.ipas_signer_lists
     where list_key = p_list_key and employee_id = any (v_removed);
  end if;
  if cardinality(v_added) > 0 then
    insert into public.ipas_signer_lists (list_key, employee_id)
    select p_list_key, x from unnest(v_added) as x;
  end if;

  insert into public.ipas_signer_list_log (list_key, employee_id, action, actor_id)
  select p_list_key, x, 'removed', v_actor from unnest(v_removed) as x
  union all
  select p_list_key, x, 'added', v_actor from unnest(v_added) as x;

  return jsonb_build_object(
    'list_key', p_list_key,
    'added', to_jsonb(v_added),
    'removed', to_jsonb(v_removed)
  );
end;
$function$;

-- One TYPE BRANCH: commission_release.
CREATE OR REPLACE FUNCTION public._approval_describe(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_req public.purchase_requests;
  g record;
  v_has_head boolean;
  v_state text;
  v_answers jsonb := '[]'::jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record;
      if v_req.id is null or v_req.deleted_at is not null or v_req.approval_state is null then
        return null;
      end if;
      return jsonb_build_object(
        'state', v_req.approval_state,
        'by', v_req.approval_by,
        'at', v_req.approval_at,
        'reason', v_req.approval_reason,
        'opener', v_req.created_by,
        'notify', (
          select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb) from (
            select v_req.created_by as x
            union all select v_req.buyer_id
            union all select i.requested_by from public.purchase_request_items i where i.request_id = p_record
          ) s where x is not null
        )
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      v_state := case g.status when 'PENDING' then 'waiting' when 'APPROVED' then 'approved'
                               when 'REJECTED' then 'declined' when 'CANCELLED' then 'cancelled' end;
      if v_state is null then
        return null;
      end if;
      -- A request filed without a routed head has no head step.
      v_has_head := g.head_id is not null or g.head_status <> 'APPROVED';
      if v_has_head and g.head_status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'head', 'answer', case g.head_status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.head_id, 'reason', g.head_note, 'at', g.head_decided_at));
      end if;
      if g.status in ('APPROVED', 'REJECTED') then
        v_answers := v_answers || jsonb_build_array(jsonb_build_object(
          'step', 'hr', 'answer', case g.status when 'APPROVED' then 'approved' else 'declined' end,
          'by', g.hr_processed_by, 'reason', g.hr_notes, 'at', g.hr_processed_at,
          'detail', case when g.approved_hours is not null then jsonb_build_object('approved_hours', g.approved_hours) else '{}'::jsonb end
                    || case when g.hr_override then jsonb_build_object('override', true) else '{}'::jsonb end));
      end if;
      return jsonb_build_object(
        'state', v_state,
        'by', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_by end,
        'at', case when g.status in ('APPROVED', 'REJECTED') then g.hr_processed_at end,
        'reason', case when g.status in ('APPROVED', 'REJECTED') then g.hr_notes end,
        'opener', g.employee_id,
        'notify', jsonb_build_array(g.employee_id),
        'current', case when v_has_head and g.head_status = 'PENDING' then 'head' else 'hr' end,
        'skip', case when v_has_head then '[]'::jsonb else jsonb_build_array('head') end,
        -- A withdrawn request keeps the answers it had; they are not re-read.
        'answers', case when v_state = 'cancelled' then null else v_answers end
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_describe(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_describe(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_describe(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_describe(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_describe(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_describe(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_describe(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_describe(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_describe(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_describe(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._approval_commission_release_describe(p_record);
    else
      raise exception '_approval_describe: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

-- One TYPE BRANCH: commission_release.
CREATE OR REPLACE FUNCTION public._approval_card(p_type text, p_record uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  g record;
  v_name text;
  v_label text;
  v_range text;
begin
  case p_type
    when 'request_approval' then
      return (
        select jsonb_build_object(
          'noun', 'Purchase Request',
          'ref', r.pr_number,
          'title', r.title,
          'person_id', r.created_by,
          'person_name', e.name,
          'summary', left(public._purchase_request_label(r.id), 280),
          'opened_at', r.created_at,
          'listable', r.deleted_at is null
                      and r.approval_state is not null
                      and (o.id is null or public._sor_purchasing_closed_reason(o) is distinct from 'lost')
        )
        from public.purchase_requests r
        left join public.sales_opportunities o on o.id = r.opportunity_id
        left join public.employees e on e.id = r.created_by
        where r.id = p_record
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      select * into g from public._approval_leave_group(public._approval_leave_table(p_type), p_record);
      if g.employee_id is null then
        return null;
      end if;
      select e.name into v_name from public.employees e where e.id = g.employee_id;
      select t.label into v_label from public.approval_types t where t.key = p_type;
      v_range := case when g.dates[1] = g.dates[array_length(g.dates, 1)]
                      then to_char(g.dates[1], 'FMDD Mon YYYY')
                      else to_char(g.dates[1], 'FMDD Mon') || ' to ' || to_char(g.dates[array_length(g.dates, 1)], 'FMDD Mon YYYY') end;
      return jsonb_build_object(
        'noun', v_label,
        'ref', v_range,
        'title', trim_scale(g.total_hours)::text || ' hrs ' || v_label,
        'person_id', g.employee_id,
        'person_name', v_name,
        'summary', left(coalesce(v_name, 'An employee') || ': ' || trim_scale(g.total_hours)::text || ' hrs ' || v_label || ' (' || v_range || ')', 280),
        'opened_at', g.created_at,
        'listable', g.status = 'PENDING'
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public._approval_eval_card(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_card(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_card(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_card(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_card(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public._approval_ipas_card(p_type, p_record);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public._approval_transmittal_card(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      return public._approval_bid_card(p_record);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_card(p_record);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public._approval_accreditation_card(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._approval_commission_release_card(p_record);
    else
      raise exception '_approval_card: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

-- One TYPE BRANCH: commission_release.
CREATE OR REPLACE FUNCTION public._approval_can_read(p_type text, p_record uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
declare
  v_me uuid;
begin
  case p_type
    when 'request_approval' then
      return public.can_read_purchase_request(p_record);
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      -- The person who filed it, the routed head, and the people who run Time off.
      v_me := public.get_employee_id();
      if v_me is null then
        return false;
      end if;
      return exists (
        select 1 from public._approval_leave_group(public._approval_leave_table(p_type), p_record) g
         where g.employee_id = v_me or g.head_id = v_me
            or exists (select 1 from public._approval_time_off_staff() s where s = v_me)
      );
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      return public.costing_can_read(p_record);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      return public._approval_activity_can_read(p_record);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      return public._approval_task_can_read(p_record);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      return public._approval_group_task_can_read(p_record);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      return public._approval_timeoff_row_can_read(p_type, p_record);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      return public.ipas_can_read();
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      return public.transmittal_can_read(p_record);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      -- Who may read the Bid Decision on the sheet: not a purchaser with no part in the deal (#1107).
      return coalesce(public.costing_tier(p_record) = 'closed_book' and public.costing_sees_bid(p_record), false);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      return public._approval_commission_line_can_read();
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      return public.accreditation_can_read() or public.accreditation_approver_reads(p_record);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      return public._commission_full_view(public.get_employee_id());
    else
      return false;
  end case;
end;
$function$;

-- One TYPE BRANCH: commission_release.
CREATE OR REPLACE FUNCTION public._approval_apply(p_type text, p_record uuid, p_step text, p_answer text, p_reason text, p_detail jsonb, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = the engine).
declare
  v_req public.purchase_requests;
  v_name text;
  v_table text;
  g record;
  v_status text;
  v_sig text;
  v_res jsonb;
begin
  case p_type
    when 'request_approval' then
      select * into v_req from public.purchase_requests where id = p_record for update;
      if v_req.id is null or v_req.deleted_at is not null then
        raise exception 'purchase_request_answer_approval: request not found' using errcode = 'P0002';
      end if;
      if v_req.approval_state is null then
        raise exception 'purchase_request_answer_approval: this request was opened before approval and never waits' using errcode = '22023';
      end if;
      select name into v_name from public.employees where id = p_actor;

      if p_answer = 'taken_back' then
        update public.purchase_requests
           set approval_state = 'waiting', approval_by = null, approval_at = null, approval_reason = null
         where id = p_record;
        insert into public.purchase_request_messages (request_id, author_id, content, metadata)
        values (p_record, p_actor,
                'Approval taken back by ' || coalesce(v_name, 'an approver') || ': ' || p_reason,
                jsonb_build_object('event', 'approval_taken_back', 'reason', p_reason));
        return;
      end if;

      update public.purchase_requests
         set approval_state = p_answer,
             approval_by = p_actor,
             approval_at = now(),
             approval_reason = case when p_answer = 'declined' then p_reason else null end
       where id = p_record;

      insert into public.purchase_request_messages (request_id, author_id, content, metadata)
      values (
        p_record, p_actor,
        case when p_answer = 'approved' then 'Approved by ' || coalesce(v_name, 'an approver')
             else 'Declined by ' || coalesce(v_name, 'an approver') || ': ' || p_reason end,
        jsonb_build_object('event', 'approval_answered', 'answer', p_answer, 'reason', case when p_answer = 'declined' then p_reason end)
      );
    when 'sil_leave', 'lwop_leave', 'offset_leave' then
      v_table := public._approval_leave_table(p_type);
      -- Lock the whole group first, as today's decision functions do.
      execute format('select 1 from public.%I where leave_group_id = $1 order by id for update', v_table) using p_record;
      select * into g from public._approval_leave_group(v_table, p_record);
      if g.employee_id is null then
        raise exception 'Leave application not found.' using errcode = 'P0002';
      end if;
      -- The engine's own check: today some of these rely on the caller's row access, which does not apply here.
      if g.employee_id = p_actor then
        raise exception 'You cannot answer your own request.' using errcode = '42501';
      end if;

      if p_step = 'head' then
        if p_answer = 'taken_back' then
          raise exception 'The department head''s answer stands. HR can override it.' using errcode = '22023';
        end if;
        if g.status = 'CANCELLED' then
          raise exception 'This request was withdrawn.' using errcode = '22023';
        end if;
        if g.status <> 'PENDING' or g.head_status <> 'PENDING' then
          raise exception 'The department head has already answered.' using errcode = '22023';
        end if;
        select signature_path into v_sig from public.employees where id = p_actor;
        -- As the head decision is written today: the decider becomes the routed head on the record.
        execute format('update public.%I set head_status = $1, head_note = $2, head_decided_at = now(), '
                       'head_signature_version = $3, head_id = $4 where leave_group_id = $5', v_table)
          using case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end, p_reason, v_sig, p_actor, p_record;
        return;
      end if;

      -- The HR step.
      if g.status = 'CANCELLED' then
        raise exception 'This request was withdrawn.' using errcode = '22023';
      end if;
      if p_answer = 'taken_back' or g.status in ('APPROVED', 'REJECTED') then
        -- Undo, as HR does today (a change of mind is an undo, then the new decision).
        v_res := case v_table
                   when 'sil_leaves' then public.undo_sil_leave_decision(p_record, p_actor)
                   when 'lwop_leaves' then public.undo_lwop_leave_decision(p_record, p_actor)
                   else public.undo_offset_leave_decision(p_record, p_actor)
                 end;
        if coalesce((v_res->>'refund_withheld')::boolean, false) then
          insert into public.system_audit_logs (author_id, type, entity_type, entity_id, content, metadata)
          values (p_actor, 'SYSTEM', 'SIL_LEAVE', p_record::text,
                  'SIL refund withheld: ' || (v_res->>'total_hours') || ' hrs were NOT credited back to '
                  || coalesce(v_res->>'employee_name', 'the employee') || ' because their current employment status ("'
                  || coalesce(v_res->>'employment_status', '—') || '") is not SIL-eligible. Review manually if this balance needs correcting.',
                  jsonb_build_object('event', 'SIL_REFUND_ANOMALY', 'employeeId', v_res->>'employee_id'));
        end if;
        if p_answer = 'taken_back' then
          return;
        end if;
      end if;

      v_status := case p_answer when 'approved' then 'APPROVED' else 'REJECTED' end;
      -- Approving before the head said yes, or over the head's no, is HR's override, and it needs a reason.
      -- LWOP's decision function gates a no on the head stage too, so a no there is an override as well.
      if g.head_status <> 'APPROVED' and not g.hr_override and (p_answer = 'approved' or v_table = 'lwop_leaves') then
        if p_reason is null then
          raise exception 'Approving over the department head needs a reason.' using errcode = '22023';
        end if;
        execute format('update public.%I set hr_override = true where leave_group_id = $1', v_table) using p_record;
      end if;

      if v_table = 'sil_leaves' then
        perform public.decide_sil_leave_decision(p_record, v_status, p_reason, p_actor);
      elsif v_table = 'lwop_leaves' then
        perform public.decide_lwop_leave_decision(p_record, v_status, p_reason, p_actor);
      else
        perform public.decide_offset_leave_decision(
          p_record, v_status, p_reason, p_actor,
          case when p_answer = 'approved' then nullif(p_detail->>'approved_hours', '')::numeric end);
      end if;
    -- >>> TYPE BRANCH: eval_approval (#1514). Logic lives in _approval_eval_*.
    when 'eval_approval' then
      perform public._approval_eval_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: activity (#1515). Logic lives in _approval_activity_*.
    when 'activity' then
      perform public._approval_activity_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: task (#1521). Logic lives in _approval_task_*.
    when 'task' then
      perform public._approval_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: group_task (#1522). Logic lives in _approval_group_task_*.
    when 'group_task' then
      perform public._approval_group_task_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
    when 'overtime', 'undertime' then
      perform public._approval_timeoff_row_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
    when 'ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing' then
      perform public._approval_ipas_apply(p_type, p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: transmittal (#1520). Logic lives in _approval_transmittal_*.
    when 'transmittal' then
      perform public._approval_transmittal_apply(p_record, p_step, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: bid_decision (#1516). Logic lives in _approval_bid_*.
    when 'bid_decision' then
      perform public._approval_bid_apply(p_record, p_answer, p_reason, p_detail, p_actor);
    -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
    when 'commission_line' then
      perform public._approval_commission_line_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: accreditation (#1550). Logic lives in _approval_accreditation_*.
    when 'accreditation' then
      perform public._approval_accreditation_apply(p_record, p_answer, p_reason, p_actor);
    -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
    when 'commission_release' then
      perform public._approval_commission_release_apply(p_record, p_answer, p_reason, p_actor);
    else
      raise exception '_approval_apply: unknown approval type %', p_type using errcode = '22023';
  end case;
end;
$function$;

-- Locks and checks before a yes, and a history line for the first one.
CREATE OR REPLACE FUNCTION public._approval_answer_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_answer text, p_reason text DEFAULT NULL::text, p_detail jsonb DEFAULT '{}'::jsonb, p_seen_state text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_answer
-- and the old answer function, both of which look the caller up first).
declare
  v_type public.approval_types;
  v_id uuid;
  v_a public.approvals;
  v_step jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new_state text;
  v_next integer;
  v_card jsonb;
  v_desc jsonb;
  v_needed integer;
begin
  if p_actor is null then
    raise exception 'approval_answer: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_answer: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined', 'returned') then
    raise exception 'approval_answer: answer must be approved, declined or returned' using errcode = '22023';
  end if;
  if p_answer in ('declined', 'returned') and v_reason is null then
    raise exception 'approval_answer: a % needs a reason', case when p_answer = 'declined' then 'decline' else 'return' end using errcode = '22023';
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). The co-signer's Confirm or Decline is kept beside the signature; it is not a step answer.
  if p_type = 'transmittal' and coalesce((p_detail->>'cosign')::boolean, false) then
    return public._approval_transmittal_cosign(p_actor, p_record, p_step, p_answer, v_reason, p_seen_state);
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  -- Lock the request before the Approval, the order today's decision functions (and Observe after them) take.
  if p_type in ('overtime', 'undertime') then
    perform public._approval_timeoff_row_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: sil_leave, lwop_leave, offset_leave (#1523). Lock the leave rows before the Approval, the order today's decision
  -- functions (and Observe after them) take, so the two paths cannot wait on each other.
  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') then
    perform public._approval_leave_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: eval_approval (#1514). Lock the Costing Matrix before the Approval, the order a Technical verdict change (and Observe after it) takes.
  if p_type = 'eval_approval' then
    perform public._approval_eval_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing') then
    perform public._approval_ipas_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    perform public._approval_commission_line_lock(p_record);
    -- The fingerprint of the figures the approver saw, for Apply to compare with the copy it takes.
    perform set_config('commission.seen_figures', coalesce(p_detail->>'fingerprint', ''), true);
  end if;
  -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
  if p_type = 'commission_release' then
    perform public._approval_commission_release_before_answer(p_record, p_actor, p_detail->>'fingerprint');
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_answer: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;

  -- One answer at a time per Approval.
  select * into v_a from public.approvals where id = v_id for update;

  if p_seen_state is not null and v_a.state is distinct from p_seen_state then
    raise exception 'approval_answer: someone already answered this; reload to see it' using errcode = 'AP409';
  end if;
  if v_a.state <> 'waiting' and not v_type.can_change then
    raise exception 'approval_answer: this was already answered' using errcode = 'AP409';
  end if;
  if v_a.state = 'cancelled' then
    raise exception 'approval_answer: this was cancelled' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_answer: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: task (#1521). The head may change the grade while the task waits for HR.
  -- >>> TYPE BRANCH: group_task (#1522). The Evaluator may rate again while the Group Task waits for HR.
  -- >>> TYPE BRANCH: ipas_filing (#1519). Filing is not pre-judged by its step: the module's own refusal says what is missing
  -- (the gate, Received first, the pesos, LC Odoo Done, "already checked"), as today's functions do.
  if v_a.state = 'waiting' and (v_step->>'position')::integer <> v_a.current_step
     and not (p_type = 'task' and p_step = 'grade')
     and not (p_type = 'group_task' and p_step = 'rate')
     and p_type <> 'ipas_filing' then
    raise exception 'approval_answer: that step is not the one waiting' using errcode = '22023';
  end if;
  if not (v_step->'answers') ? p_answer then
    raise exception 'approval_answer: % does not allow %', v_step->>'word', p_answer using errcode = '22023';
  end if;
  -- >>> TYPE BRANCH: group_task (#1522). Whoever may manage Group Tasks may rate, as the old function lets them.
  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Return asks only for the list; Approve also refuses the submitter.
  if not (public._approval_person_on_step(v_step, p_record, p_actor)
          or (p_type = 'group_task' and p_step = 'rate' and public._approval_group_task_can_rate(p_record, p_actor))
          or (p_answer <> 'approved' and public._approval_ipas_may_answer_no(p_type, p_actor))) then
    -- >>> TYPE BRANCH: ipas_filing (#1519). Someone who gave the Check is told, in the old words, why they cannot also file.
    raise exception '%', coalesce(
      case when p_type = 'ipas_filing' then public._approval_ipas_filing_refusal(p_record, p_step, p_actor) end,
      'approval_answer: you are not asked to answer this') using errcode = '42501';
  end if;

  v_needed := coalesce((v_step->>'people_needed')::integer, 1);
  if v_needed > 1 and p_answer = 'approved' and v_a.state in ('declined', 'returned') then
    raise exception 'approval_answer: this was closed by a no; no one adds a yes to it' using errcode = 'AP409';
  end if;
  if v_needed > 1 and v_a.state = 'waiting' and p_answer = 'approved' then
    if exists (select 1 from public.approval_answers n
                where n.approval_id = v_id and n.step_key = p_step and n.answered_by = p_actor
                  and n.answer = 'approved' and n.cleared_at is null) then
      raise exception 'approval_answer: you already answered this; a different person gives the other answer' using errcode = '42501';
    end if;
    if public._approval_step_yeses(v_id, p_step) + 1 < v_needed then
      -- The first of two: recorded, nothing else happens yet.
      insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
      values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));
      -- >>> TYPE BRANCH: commission_release (#1901). The first yes is on the release's history too (ADR 0061).
      if p_type = 'commission_release' then
        perform public._approval_commission_release_log_yes(p_record, p_actor);
      end if;
      return public._approval_read(v_id, p_actor);
    end if;
  end if;

  -- The module's work. It may refuse; then nothing below is saved.
  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb), p_actor);
  perform set_config('approval.engine', 'off', true);

  -- A one-person step keeps one standing answer; a two-person step keeps each person's own.
  update public.approval_answers
     set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'changed'
   where approval_id = v_id and step_key = p_step and cleared_at is null
     and (v_needed = 1 or answered_by = p_actor);
  insert into public.approval_answers (approval_id, step_key, answered_by, answer, reason, detail)
  values (v_id, p_step, p_actor, p_answer, v_reason, coalesce(p_detail, '{}'::jsonb));

  -- >>> TYPE BRANCH: ipas_filing (#1519). A Return sends Filing back to its first step: the Check it cleared is cleared here
  -- too (the answers are kept, marked cleared), and the Check list is asked again.
  if p_type = 'ipas_filing' and p_answer = 'returned' then
    update public.approval_answers
       set cleared_at = now(), cleared_by = p_actor, cleared_reason = 'returned'
     where approval_id = v_id and cleared_at is null;
    v_next := 1;
  -- The next step, for a yes, or for a no on a step whose no moves on.
  elsif p_answer = 'approved' or coalesce((v_step->>'decline_advances')::boolean, false) then
    select min((s->>'position')::integer) into v_next
      from jsonb_array_elements(v_a.steps) s
     where (s->>'position')::integer > (v_step->>'position')::integer;
  end if;
  if v_next is not null then
    v_new_state := 'waiting';
  elsif p_answer = 'approved' then
    v_new_state := 'approved';
  else
    v_new_state := p_answer;
  end if;
  update public.approvals
     set state = v_new_state,
         current_step = case when v_new_state = 'waiting' then v_next else current_step end,
         closed_at = case when v_new_state = 'waiting' then null else now() end
   where id = v_id;

  v_card := public._approval_card(p_type, p_record);
  if v_new_state = 'waiting' then
    -- >>> TYPE BRANCH: transmittal (#1520). A stage signature's notices are held for the quick-undo window.
    if p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection') then
      perform public._approval_transmittal_hold(v_id, p_record, p_step);
    else
      perform public._approval_notify_needed(v_id);
    end if;
  end if;
  -- The people on the record hear every answer, with its reason.
  v_desc := public._approval_describe(p_type, p_record);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, p_actor, v_type.notify_base || '_ANSWERED',
         coalesce(v_card->>'noun', v_type.label) || ' ' || p_answer,
         left(coalesce(v_card->>'summary', v_type.label) || case when v_reason is not null then ': ' || v_reason else '' end, 280),
         p_record::text
    from (select distinct (x #>> '{}')::uuid as id from jsonb_array_elements(coalesce(v_desc->'notify', '[]'::jsonb)) x) r
    join public.employees e on e.id = r.id
   where not coalesce(e.is_deleted, false) and e.id <> p_actor
     and not (p_type = 'task' and coalesce((p_detail->>'bulk')::boolean, false))
     -- >>> TYPE BRANCH: transmittal (#1520). A stage signature tells nobody until its quick-undo window has passed.
     and not (p_type = 'transmittal' and p_step in ('warehouse_checking', 'warehouse_releasing', 'technical_inspection'));

  return public._approval_read(v_id, p_actor);
end;
$function$;

-- Only whoever approved takes it back.
CREATE OR REPLACE FUNCTION public._approval_take_back_as(p_actor uuid, p_type text, p_record uuid, p_step text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = approval_take_back and approval_take_back_many,
-- which look the caller up once).
declare
  v_actor uuid := p_actor;
  v_type public.approval_types;
  v_a public.approvals;
  v_id uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_step jsonb;
  v_answerer uuid;
begin
  if v_actor is null then
    raise exception 'approval_take_back: not signed in' using errcode = '42501';
  end if;
  select * into v_type from public.approval_types where key = p_type;
  if v_type.key is null then
    raise exception 'approval_take_back: unknown approval type %', coalesce(p_type, 'null') using errcode = '22023';
  end if;
  if not v_type.can_change then
    raise exception 'approval_take_back: % answers cannot be taken back', v_type.label using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'approval_take_back: taking back an answer needs a reason' using errcode = '22023';
  end if;

  -- >>> TYPE BRANCH: overtime, undertime (#1524). Logic lives in _approval_timeoff_row_*.
  -- Lock the request before the Approval, the order today's decision functions (and Observe after them) take.
  if p_type in ('overtime', 'undertime') then
    perform public._approval_timeoff_row_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: sil_leave, lwop_leave, offset_leave (#1523). Lock the leave rows before the Approval, the order today's decision
  -- functions (and Observe after them) take, so the two paths cannot wait on each other.
  if p_type in ('sil_leave', 'lwop_leave', 'offset_leave') then
    perform public._approval_leave_lock(p_type, p_record);
  end if;

  -- >>> TYPE BRANCH: eval_approval (#1514). Lock the Costing Matrix before the Approval, the order a Technical verdict change (and Observe after it) takes.
  if p_type = 'eval_approval' then
    perform public._approval_eval_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs, ipas_delivery, ipas_filing (#1518, #1519). Logic lives in _approval_ipas_*.
  -- Lock the IPAS before the Approval, the order today's functions (and Observe after them) take.
  if p_type in ('ipas_order', 'ipas_payments', 'ipas_costs', 'ipas_delivery', 'ipas_filing') then
    perform public._approval_ipas_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: transmittal (#1520). Lock the slip before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'transmittal' then
    perform public._approval_transmittal_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: bid_decision (#1516). Lock the Costing Matrix before the Approval, the order today's functions (and Observe after them) take.
  if p_type = 'bid_decision' then
    perform public._approval_bid_lock(p_record);
  end if;

  -- >>> TYPE BRANCH: commission_line (#1616). Logic lives in _approval_commission_line_*.
  -- Lock the SOR, the releases and the line before the Approval, the order a tick and an SOR save take.
  if p_type = 'commission_line' then
    -- Whoever answered must still be on the list: leaving it ends their say over earlier approvals.
    if not public._commission_can_override(v_actor) then
      raise exception 'approval_take_back: only the Commission Management list or a Super Admin takes this approval back' using errcode = '42501';
    end if;
    perform public._approval_commission_line_lock(p_record);
  end if;
  -- >>> TYPE BRANCH: commission_release (#1901). Logic lives in _approval_commission_release_*.
  if p_type = 'commission_release' then
    perform public._approval_commission_release_before_take_back(p_record, v_actor);
  end if;

  v_id := public._approval_ensure(p_type, p_record);
  if v_id is null then
    raise exception 'approval_take_back: this record was not found, or never waits for approval' using errcode = 'P0002';
  end if;
  select * into v_a from public.approvals where id = v_id for update;
  if v_a.state = 'waiting' and not exists (select 1 from public.approval_answers n where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null) then
    raise exception 'approval_take_back: nothing has been answered' using errcode = 'AP409';
  end if;

  select s into v_step from jsonb_array_elements(v_a.steps) s where s->>'key' = p_step;
  if v_step is null then
    raise exception 'approval_take_back: % has no step %', v_type.label, coalesce(p_step, 'null') using errcode = '22023';
  end if;
  select n.answered_by into v_answerer from public.approval_answers n
   where n.approval_id = v_id and n.step_key = p_step and n.cleared_at is null
   order by n.answered_at desc, n.id desc limit 1;
  if v_answerer is distinct from v_actor and not exists (select 1 from public._access_held h
                    where h.employee_id = v_actor and h.level = 'full' and h.right_key = 'super_admin')
     -- >>> TYPE BRANCH: ipas_order, ipas_payments, ipas_costs (#1518). Undo approval asks only for the list, not "never the submitter".
     and not (v_type.anyone_takes_back and (public._approval_person_on_step(v_step, p_record, v_actor)
                                            or public._approval_ipas_may_answer_no(p_type, v_actor)
                                            -- >>> TYPE BRANCH: transmittal (#1520). Whoever may sign the step may undo it, as the old undo asks.
                                            or public._approval_transmittal_may_undo(p_type, v_step, p_record, v_actor))) then
    raise exception 'approval_take_back: only the person who answered, or a Super Admin, takes an answer back' using errcode = '42501';
  end if;

  perform set_config('approval.engine', 'on', true);
  perform public._approval_apply(p_type, p_record, p_step, 'taken_back', v_reason, '{}'::jsonb, v_actor);
  perform set_config('approval.engine', 'off', true);

  update public.approval_answers
     set cleared_at = now(), cleared_by = v_actor, cleared_reason = v_reason
   where approval_id = v_id and step_key = p_step and cleared_at is null;
  update public.approvals
     set state = 'waiting', current_step = (v_step->>'position')::integer, closed_at = null
   where id = v_id;

  return public._approval_read(v_id, v_actor);
end;
$function$;

-- The release shows who has approved it.
CREATE OR REPLACE FUNCTION public.commission_release(p_release_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := public.get_employee_id();
  v_release commission_releases;
  v_lines jsonb;
begin
  if not public._commission_full_view(v_viewer) then
    raise exception 'You cannot see this Commission Release.' using errcode = '42501';
  end if;
  select * into v_release from commission_releases where id = p_release_id;
  if not found then
    raise exception 'That Commission Release was not found.' using errcode = 'P0002';
  end if;

  with line as (
    select l as row, l.id, l.status, l.opportunity_id, l.reason, l.acted_at, l.acted_by, l.approved_at, l.approved_by,
           coalesce(o.sor_code, 'SOR-' || o.serial_no) as sor_no, o.project_title, o.client_name
      from commission_release_lines l
      join sales_opportunities o on o.id = l.opportunity_id
     where l.release_id = p_release_id and l.status <> 'removed'
  )
  select coalesce(jsonb_agg(
           case when l.status = 'in_release' then f.figures
                  || case when l.approved_at is null then jsonb_build_object('fingerprint', md5(f.figures::text))
                          else '{}'::jsonb end
                  || jsonb_build_object('approved', case when l.approved_at is not null then jsonb_build_object(
                       'at', l.approved_at,
                       'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.approved_by)) end)
                else jsonb_build_object(
                  'opportunityId', l.opportunity_id, 'sorNo', l.sor_no, 'projectTitle', l.project_title,
                  'clientName', l.client_name, 'reason', l.reason, 'actedAt', l.acted_at,
                  'actedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = l.acted_by))
           end
           || jsonb_build_object('id', l.id, 'status', l.status, 'history', coalesce(
                (select jsonb_agg(jsonb_build_object(
                          'action', v.action, 'detail', v.detail, 'reason', v.reason, 'at', v.created_at,
                          'by', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v.actor_id))
                        order by v.created_at)
                   from commission_release_events v
                  where v.release_id = p_release_id and v.opportunity_id = l.opportunity_id), '[]'::jsonb))
           order by l.client_name, l.sor_no, l.id), '[]'::jsonb)
    into v_lines
    from line l
    -- Worked out once per line (offset 0): shown, and fingerprinted.
    cross join lateral (
      select case when l.status = 'in_release' then public._commission_release_line_copy(l.row) end as figures offset 0) f;

  return public._commission_release_header(v_release) || jsonb_build_object(
    'canManage', public._commission_can_override(v_viewer),
    'canRelease', public._commission_may_release(v_viewer),
    'finalApproval', public._commission_release_final_approval(v_release, v_viewer),
    'releasedOn', v_release.released_on,
    'releasedBy', (select jsonb_build_object('id', e.id, 'name', e.name) from employees e where e.id = v_release.released_by),
    'referenceNo', v_release.reference_no,
    'proofUrl', v_release.proof_url,
    'lines', v_lines);
end;
$function$;

-- The old way to approve a release: one person, on the Commission Management list.
drop function if exists public.commission_approve_release(uuid);

-- ---------------------------------------------------------------------------
-- Grants: only other definers and triggers call these
-- ---------------------------------------------------------------------------
revoke execute on function
  public._commission_final_approver(integer),
  public._commission_is_final_approver(uuid),
  public._commission_release_waiting(uuid),
  public._commission_release_terms(public.commission_releases),
  public._commission_release_fingerprint(public.commission_releases),
  public._commission_release_clear_final(uuid, text, uuid[]),
  public._commission_release_is_ready(uuid),
  public._commission_release_tell(uuid, uuid[], uuid),
  public._commission_release_ask(),
  public._commission_release_draft_changed(),
  public._commission_release_final_yes(uuid, uuid),
  public._commission_release_finalise(uuid, uuid),
  public._commission_set_final_approvers(uuid[], uuid),
  public._commission_release_final_approval(public.commission_releases, uuid),
  public._approval_commission_release_describe(uuid),
  public._approval_commission_release_card(uuid),
  public._approval_commission_release_changed(uuid, text),
  public._approval_commission_release_before_answer(uuid, uuid, text),
  public._approval_commission_release_before_take_back(uuid, uuid),
  public._approval_commission_release_log_yes(uuid, uuid),
  public._approval_commission_release_apply(uuid, text, text, uuid),
  public._approval_observe_commission_release()
from public, anon, authenticated;

-- A Draft already there gets its Approval.
do $$
begin
  perform public._approval_commission_release_changed(r.id, null)
     from public.commission_releases r
    where r.status = 'draft'
      and not exists (select 1 from public.approvals a where a.type_key = 'commission_release' and a.record_id = r.id);
  if found then
    perform public._commission_release_ask();
  end if;
end;
$$;
