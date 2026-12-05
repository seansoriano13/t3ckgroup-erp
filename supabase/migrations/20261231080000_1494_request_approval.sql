-- ============================================================================
-- #1494 (spec #1493): Request approval. Ma'am Grace approves every Purchase Request.
--   * New sign-off list 'request_approvers' (Purchase Request - Approver). Being on it reads every
--     Purchase Request (can_read_purchase_request) and grants nothing else: ipas_can_read and
--     _ipas_employee_can_read skip it.
--   * purchase_requests.approval_state/by/at/reason. A trigger sets every new request to 'waiting',
--     or 'approved' when its opener is an approver. Old rows stay null (never wait).
--   * purchase_request_answer_approval(): approvers approve or decline (reason needed), can change.
--   * purchase_request_approval(): the read the request window uses.
--   * Seed: the employee with call sign 102 (when one exists).
-- The approval never blocks buying. SAFE TO RUN more than once.
-- ============================================================================

alter table public.ipas_signer_lists drop constraint if exists ipas_signer_lists_key_chk;
alter table public.ipas_signer_lists add constraint ipas_signer_lists_key_chk check (list_key in (
  's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved',
  'logistics_signed', 'payers', 'request_approvers',
  'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by'
));

alter table public.ipas_signer_list_log drop constraint if exists ipas_signer_list_log_key_chk;
alter table public.ipas_signer_list_log add constraint ipas_signer_list_log_key_chk check (list_key in (
  's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved',
  'logistics_signed', 'payers', 'request_approvers',
  'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by'
));

-- ipas_set_signer_list (latest: 20261227120000_1223); 'request_approvers' added to the keys.
create or replace function public.ipas_set_signer_list(
  p_list_key text,
  p_employee_ids uuid[]
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  if p_list_key is null or p_list_key not in (
    's1_approved', 's3_approved', 's6_approved', 's7_received', 's7_noted', 's7_checked', 's7_approved', 'logistics_signed', 'payers', 'request_approvers',
    'transmittal_warehouse', 'transmittal_technical', 'transmittal_logistics', 'transmittal_check_by'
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
$$;

-- Payers and Request approvers read no IPAS: leave them out of the "on a sign-off list reads every IPAS" rule.
create or replace function public.ipas_can_read()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (
        coalesce(e.has_purchasing_flow, false)
        or coalesce(e.has_finance_flow, false)
        or coalesce(e.has_logistics_flow, false)
        or coalesce(e.is_super_admin, false)
        or exists (
          select 1 from ipas_signer_lists l
           where l.employee_id = e.id
             and l.list_key not in ('payers', 'request_approvers')
             and l.list_key not like 'transmittal\_%' escape '\'
        )
      )
  );
$$;

comment on function public.ipas_can_read() is
  '#242, widened in #252, #1152 and #1223: whether the caller may read every IPAS: Purchasing, Finance or Logistics access, a Super Admin, or anyone on an IPAS sign-off list (never a Transmittal staff list, the Payers list or the Request approver list alone; never a soft-deleted employee).';

create or replace function public._ipas_employee_can_read(p_employee_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from employees e
    where e.id = p_employee_id
      and not coalesce(e.is_deleted, false)
      and (
        coalesce(e.has_purchasing_flow, false)
        or coalesce(e.has_finance_flow, false)
        or coalesce(e.has_logistics_flow, false)
        or coalesce(e.is_super_admin, false)
        or exists (
          select 1 from ipas_signer_lists l
           where l.employee_id = e.id
             and l.list_key not in ('payers', 'request_approvers')
             and l.list_key not like 'transmittal\_%' escape '\'
        )
      )
  );
$$;


-- ---------------------------------------------------------------------------
-- The state
-- ---------------------------------------------------------------------------
alter table public.purchase_requests
  add column if not exists approval_state text,
  add column if not exists approval_by uuid references public.employees (id),
  add column if not exists approval_at timestamptz,
  add column if not exists approval_reason text;

alter table public.purchase_requests drop constraint if exists purchase_requests_approval_state_chk;
alter table public.purchase_requests add constraint purchase_requests_approval_state_chk
  check (approval_state is null or approval_state in ('waiting', 'approved', 'declined'));

create or replace function public._is_request_approver(p_employee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (
    select 1 from public.ipas_signer_lists l
    join public.employees e on e.id = l.employee_id
    where l.list_key = 'request_approvers'
      and l.employee_id = p_employee_id
      and not coalesce(e.is_deleted, false)
  );
$$;
revoke all on function public._is_request_approver(uuid) from public, anon, authenticated;

create or replace function public.is_request_approver()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public._is_request_approver(public.get_employee_id());
$$;
revoke all on function public.is_request_approver() from public, anon;
grant execute on function public.is_request_approver() to authenticated;

create or replace function public._purchase_request_approval_start()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.created_by is not null and public._is_request_approver(new.created_by) then
    new.approval_state := 'approved';
    new.approval_by := new.created_by;
    new.approval_at := now();
  else
    new.approval_state := 'waiting';
    new.approval_by := null;
    new.approval_at := null;
  end if;
  new.approval_reason := null;
  return new;
end;
$$;
revoke all on function public._purchase_request_approval_start() from public, anon, authenticated;

drop trigger if exists purchase_requests_approval_start on public.purchase_requests;
create trigger purchase_requests_approval_start
  before insert on public.purchase_requests
  for each row execute function public._purchase_request_approval_start();

create or replace function public._purchase_request_approval_ask()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.approval_state = 'waiting' then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select l.employee_id, new.created_by, 'PURCHASE_REQUEST_APPROVAL_NEEDED',
           'A Purchase Request needs your approval',
           left(public._purchase_request_label(new.id), 280),
           new.id::text
      from public.ipas_signer_lists l
      join public.employees e on e.id = l.employee_id
     where l.list_key = 'request_approvers'
       and not coalesce(e.is_deleted, false)
       and l.employee_id is distinct from new.created_by;
  end if;
  return null;
end;
$$;
revoke all on function public._purchase_request_approval_ask() from public, anon, authenticated;

drop trigger if exists purchase_requests_approval_ask on public.purchase_requests;
create trigger purchase_requests_approval_ask
  after insert on public.purchase_requests
  for each row execute function public._purchase_request_approval_ask();

-- ---------------------------------------------------------------------------
-- Reading: an approver reads every Purchase Request (nothing more).
-- ---------------------------------------------------------------------------
create or replace function public.can_read_purchase_request(p_request_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select not exists (
      select 1 from purchase_requests r
      where r.id = p_request_id and r.deleted_at is not null
    )
    and (
      coalesce(is_super_admin(), false)
      or is_purchase_request_member(p_request_id)
      or public._is_request_approver(get_employee_id())
      or (
        has_purchasing_access()
        and exists (
          select 1 from purchase_requests r
          where r.id = p_request_id and r.buyer_id is null
        )
      )
    );
$$;

-- ---------------------------------------------------------------------------
-- Answering
-- ---------------------------------------------------------------------------
create or replace function public.purchase_request_answer_approval(
  p_request_id uuid,
  p_answer text,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_req public.purchase_requests;
  v_name text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_recipients uuid[];
begin
  if v_actor is null or not public._is_request_approver(v_actor) then
    raise exception 'purchase_request_answer_approval: only a Request approver may answer' using errcode = '42501';
  end if;
  if p_answer is null or p_answer not in ('approved', 'declined') then
    raise exception 'purchase_request_answer_approval: answer must be approved or declined' using errcode = '22023';
  end if;
  if p_answer = 'declined' and v_reason is null then
    raise exception 'purchase_request_answer_approval: a decline needs a reason' using errcode = '22023';
  end if;

  select * into v_req from public.purchase_requests where id = p_request_id for update;
  if v_req.id is null or v_req.deleted_at is not null then
    raise exception 'purchase_request_answer_approval: request not found' using errcode = 'P0002';
  end if;
  if v_req.approval_state is null then
    raise exception 'purchase_request_answer_approval: this request was opened before approval and never waits' using errcode = '22023';
  end if;

  select name into v_name from public.employees where id = v_actor;

  update public.purchase_requests
     set approval_state = p_answer,
         approval_by = v_actor,
         approval_at = now(),
         approval_reason = case when p_answer = 'declined' then v_reason else null end
   where id = p_request_id;

  insert into public.purchase_request_messages (request_id, author_id, content, metadata)
  values (
    p_request_id, v_actor,
    case when p_answer = 'approved' then 'Approved by ' || coalesce(v_name, 'an approver')
         else 'Declined by ' || coalesce(v_name, 'an approver') || ': ' || v_reason end,
    jsonb_build_object('event', 'approval_answered', 'answer', p_answer, 'reason', case when p_answer = 'declined' then v_reason end)
  );

  select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_recipients
    from (
      select v_req.created_by as x
      union all select v_req.buyer_id
      union all select i.requested_by from public.purchase_request_items i where i.request_id = p_request_id
    ) s
   where x is not null;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select e.id, v_actor, 'PURCHASE_REQUEST_APPROVAL_ANSWERED',
         case when p_answer = 'approved' then 'Purchase Request approved' else 'Purchase Request declined' end,
         left(public._purchase_request_label(p_request_id)
              || case when p_answer = 'declined' then ': ' || v_reason else '' end, 280),
         p_request_id::text
    from unnest(v_recipients) r(id)
    join public.employees e on e.id = r.id
   where not coalesce(e.is_deleted, false) and e.id <> v_actor;
end;
$$;
revoke all on function public.purchase_request_answer_approval(uuid, text, text) from public, anon;
grant execute on function public.purchase_request_answer_approval(uuid, text, text) to authenticated;

-- What the request window shows: the state, who and when, why, and whether the caller may answer.
create or replace function public.purchase_request_approval(p_request_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'state', r.approval_state,
    'by_id', r.approval_by,
    'by_name', e.name,
    'at', r.approval_at,
    'reason', r.approval_reason,
    'can_answer', public._is_request_approver(public.get_employee_id())
  )
  from public.purchase_requests r
  left join public.employees e on e.id = r.approval_by
  where r.id = p_request_id and public.can_read_purchase_request(r.id);
$$;
revoke all on function public.purchase_request_approval(uuid) from public, anon;
grant execute on function public.purchase_request_approval(uuid) to authenticated;

-- Seed: the employee with call sign 102. Re-runnable. No change-log row: the log needs an actor.
create or replace function public._seed_request_approvers()
returns integer
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = migration only).
declare
  v_added integer;
begin
  insert into public.ipas_signer_lists (list_key, employee_id)
  select 'request_approvers', e.id
    from public.employees e
   where e.call_sign = '102'
     and not coalesce(e.is_deleted, false)
  on conflict do nothing;
  get diagnostics v_added = row_count;
  return v_added;
end;
$$;
revoke all on function public._seed_request_approvers() from public, anon, authenticated;

select public._seed_request_approvers();
