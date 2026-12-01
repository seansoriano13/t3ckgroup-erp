-- #1318: the server enforces who may decide Time Off and overtime requests.
--
-- One BEFORE INSERT OR UPDATE trigger on the five request tables
-- (overtime_requests, offset_leaves, sil_leaves, lwop_leaves, undertime_requests):
--
--   * Deciders are HR, leave managers and Super Admins. Deciding your own request
--     needs Super Admin. Everyone else ("filers") gets the rules below. Calls with
--     no signed-in person (service role, cron, migrations) are not touched.
--   * A filer's new row always starts undecided: status PENDING, every HR and
--     head-decision field empty, head_status PENDING when a head is named and
--     APPROVED (no head step) when none is, the shape the app already writes.
--   * The named head must be a head, and never the requester.
--   * On update, the routed head (not the requester) may change only the head
--     decision fields. The requester may only withdraw (status to CANCELLED).
--     Nobody else gets through as a filer.
--
-- The decide / undo functions run as the caller, so they inherit these rules.
-- undertime_requests also gets the same withdraw-only policy the other four have.

create or replace function public.time_off_request_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_new jsonb;
  v_old jsonb;
  v_head_cols text[] := array['head_status', 'head_note', 'head_decided_at', 'head_signature_version', 'updated_at'];
  v_hr_reset jsonb := jsonb_build_object(
    'status', 'PENDING',
    'approved_hours', null,
    'hr_notes', null,
    'hr_processed_by', null,
    'hr_processed_at', null,
    'approval_hash', null,
    'approval_credits_snapshot', null,
    'hr_signature_version', null,
    'hr_signature_timestamp', null,
    'hr_override', false,
    'recorded_by_hr', false,
    'head_note', null,
    'head_decided_at', null,
    'head_signature_version', null,
    'printed_at', null,
    'printed_by', null
  );
begin
  -- No signed-in person: service role, cron, migrations.
  if v_me is null then
    return new;
  end if;

  if public.is_super_admin() then
    return new;
  end if;

  if (public.is_hr() or public.can_manage_leaves()) and new.employee_id <> v_me then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.head_id is not null then
      if new.head_id = new.employee_id then
        raise exception 'You cannot route your own request to yourself. Pick your department head.';
      end if;
      if not exists (select 1 from employees e where e.id = new.head_id and e.is_head) then
        raise exception 'The person picked as department head is not a head.';
      end if;
    end if;

    v_new := to_jsonb(new) || v_hr_reset
      || jsonb_build_object('head_status', case when new.head_id is null then 'APPROVED' else 'PENDING' end);
    new := jsonb_populate_record(new, v_new);
    return new;
  end if;

  -- UPDATE by a filer.
  v_new := to_jsonb(new);
  v_old := to_jsonb(old);

  if old.head_id = v_me and old.employee_id <> v_me then
    if (v_new - v_head_cols) is distinct from (v_old - v_head_cols) then
      raise exception 'A department head may only record the head decision on this request.';
    end if;
    return new;
  end if;

  if old.employee_id = v_me then
    if new.status = 'CANCELLED'
       and old.status in ('PENDING', 'APPROVED')
       and (v_new - array['status', 'updated_at']) is not distinct from (v_old - array['status', 'updated_at']) then
      return new;
    end if;
    raise exception 'You can only withdraw your own request. HR records the decision.';
  end if;

  raise exception 'Only HR, a leave manager or a Super Admin may change this request.';
end;
$function$;

do $$
declare
  t text;
begin
  foreach t in array array['overtime_requests', 'offset_leaves', 'sil_leaves', 'lwop_leaves', 'undertime_requests'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_time_off_guard', t);
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function public.time_off_request_guard()',
      t || '_time_off_guard', t);
  end loop;
end $$;

-- undertime_requests: the requester may only withdraw, like the other four tables.
drop policy if exists undertime_requests_update on public.undertime_requests;
create policy undertime_requests_update on public.undertime_requests
  for update to authenticated
  using (exists (select 1 from employees e where e.id = get_employee_id() and (e.is_hr or e.is_super_admin or e.can_manage_leaves)));

drop policy if exists undertime_requests_withdraw on public.undertime_requests;
create policy undertime_requests_withdraw on public.undertime_requests
  for update to authenticated
  using (employee_id = get_employee_id() and status = 'PENDING')
  with check (employee_id = get_employee_id() and status = 'CANCELLED');
