-- ==============================================================================
-- 20270106100000_1607_group_task_references.sql
--
-- Issue #1607 (spec #1596): References on Group Tasks made by hand.
--
--   committee_task_references           one row per Reference: task, kind, record, who added it, when. Unique per
--                                       task, kind and record. Nobody writes it directly: only the two functions below.
--   add_group_task_reference()          the task's creator, or anyone who may manage Group Tasks. Refused on a task an
--                                       SOR stage created (a trigger refuses it too). Writes the task's activity.
--   remove_group_task_reference()       same people, same activity line.
--   group_task_reference_presence()     for the References of a task the caller can read: does the record still exist,
--                                       yes or no. Never the record's details, so "deleted" can be told from "cannot
--                                       read" without a Reference ever granting access.
--
-- Reading follows the Group Task's own read rule (committee_task_visible). Anon gets nothing. Safe to run twice.
-- ==============================================================================

create table if not exists public.committee_task_references (
  id uuid not null default gen_random_uuid(),
  committee_task_id uuid not null,
  kind text not null,
  record_id uuid not null,
  added_by uuid,
  added_at timestamptz not null default now()
);

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'committee_task_references_pkey') then
    alter table public.committee_task_references add constraint committee_task_references_pkey primary key (id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'committee_task_references_kind_check') then
    alter table public.committee_task_references
      add constraint committee_task_references_kind_check
      check (kind in ('PURCHASE_REQUEST', 'SOR', 'IPAS', 'CANVASS'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'committee_task_references_task_kind_record_key') then
    alter table public.committee_task_references
      add constraint committee_task_references_task_kind_record_key unique (committee_task_id, kind, record_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'committee_task_references_committee_task_id_fkey') then
    alter table public.committee_task_references
      add constraint committee_task_references_committee_task_id_fkey
      foreign key (committee_task_id) references public.committee_tasks(id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'committee_task_references_added_by_fkey') then
    alter table public.committee_task_references
      add constraint committee_task_references_added_by_fkey
      foreign key (added_by) references public.employees(id);
  end if;
end
$do$;

alter table public.committee_task_references enable row level security;
revoke all on public.committee_task_references from anon, authenticated;
grant select on public.committee_task_references to authenticated;

drop policy if exists "Group Task References follow the Group Task read rule" on public.committee_task_references;
create policy "Group Task References follow the Group Task read rule" on public.committee_task_references
  as permissive
  for select
  to authenticated
  using (public.committee_task_visible(committee_task_id));

-- Only a Group Task made by hand takes References. A task an SOR stage created has its own SOR link and chat.
create or replace function public.committee_task_references_guard()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  if exists (
    select 1 from public.committee_tasks t
     where t.id = new.committee_task_id
       and public.group_task_is_stage_action(t.stage_action_id, t.opportunity_id)
  ) then
    raise exception 'committee_task_references: a Group Task an SOR stage created takes no References' using errcode = '55000';
  end if;
  return new;
end;
$function$;

drop trigger if exists committee_task_references_guard on public.committee_task_references;
create trigger committee_task_references_guard before insert on public.committee_task_references
  for each row execute function public.committee_task_references_guard();

-- Does this record exist (a deleted Purchase Request or SOR counts as gone)? Existence only. Called by the functions
-- below, never by a person.
create or replace function public.group_task_reference_record_exists(p_kind text, p_record_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $function$
  select case p_kind
    when 'PURCHASE_REQUEST' then exists (select 1 from public.purchase_requests r where r.id = p_record_id and r.deleted_at is null)
    when 'SOR' then exists (select 1 from public.sales_opportunities o where o.id = p_record_id and not coalesce(o.is_deleted, false))
    when 'IPAS' then exists (select 1 from public.ipas i where i.id = p_record_id)
    when 'CANVASS' then exists (select 1 from public.request_canvasses c join public.purchase_requests r on r.id = c.request_id where c.id = p_record_id and r.deleted_at is null)
    else false
  end;
$function$;
revoke all on function public.group_task_reference_record_exists(text, uuid) from public, anon, authenticated;

create or replace function public.add_group_task_reference(p_task_id uuid, p_kind text, p_record_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_task public.committee_tasks;
  v_id uuid;
  v_noun text;
begin
  if v_me is null then
    raise exception 'add_group_task_reference: not signed in' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('PURCHASE_REQUEST', 'SOR', 'IPAS', 'CANVASS') or p_record_id is null then
    raise exception 'add_group_task_reference: choose a Purchase Request, an SOR, an IPAS or a Canvass' using errcode = '22023';
  end if;

  select * into v_task from public.committee_tasks where id = p_task_id;
  if not found then
    raise exception 'add_group_task_reference: Group Task not found' using errcode = '42501';
  end if;
  if not (v_task.created_by = v_me or public.can_manage_group_tasks()) then
    raise exception 'add_group_task_reference: only the creator or a Group Task manager can add a Reference' using errcode = '42501';
  end if;
  if public.group_task_is_stage_action(v_task.stage_action_id, v_task.opportunity_id) then
    raise exception 'add_group_task_reference: a Group Task an SOR stage created takes no References' using errcode = '55000';
  end if;
  if not public.group_task_reference_record_exists(p_kind, p_record_id) then
    raise exception 'add_group_task_reference: that record is no longer available' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.committee_task_references r
     where r.committee_task_id = p_task_id and r.kind = p_kind and r.record_id = p_record_id
  ) then
    raise exception 'add_group_task_reference: that record is already a Reference on this Group Task' using errcode = '23505';
  end if;

  insert into public.committee_task_references (committee_task_id, kind, record_id, added_by)
  values (p_task_id, p_kind, p_record_id, v_me)
  returning id into v_id;

  v_noun := case p_kind when 'PURCHASE_REQUEST' then 'Purchase Request' when 'SOR' then 'SOR' when 'IPAS' then 'IPAS' else 'Canvass' end;
  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (p_task_id, 'REFERENCE_ADDED', jsonb_build_object('kind', p_kind), v_me);
  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  values (p_task_id, null, 'SYSTEM', v_noun || ' added as a Reference.',
          jsonb_build_object('event', 'REFERENCE_ADDED', 'kind', p_kind));

  return v_id;
end;
$function$;
revoke all on function public.add_group_task_reference(uuid, text, uuid) from public, anon;
grant execute on function public.add_group_task_reference(uuid, text, uuid) to authenticated;

create or replace function public.remove_group_task_reference(p_reference_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_me uuid := public.get_employee_id();
  v_ref public.committee_task_references;
  v_task public.committee_tasks;
  v_noun text;
begin
  if v_me is null then
    raise exception 'remove_group_task_reference: not signed in' using errcode = '42501';
  end if;

  select * into v_ref from public.committee_task_references where id = p_reference_id;
  if not found then
    raise exception 'remove_group_task_reference: Reference not found' using errcode = '42501';
  end if;
  select * into v_task from public.committee_tasks where id = v_ref.committee_task_id;
  if not (v_task.created_by = v_me or public.can_manage_group_tasks()) then
    raise exception 'remove_group_task_reference: only the creator or a Group Task manager can remove a Reference' using errcode = '42501';
  end if;

  delete from public.committee_task_references where id = p_reference_id;

  v_noun := case v_ref.kind when 'PURCHASE_REQUEST' then 'Purchase Request' when 'SOR' then 'SOR' when 'IPAS' then 'IPAS' else 'Canvass' end;
  insert into public.committee_task_logs (committee_task_id, action, details, actor_id)
  values (v_ref.committee_task_id, 'REFERENCE_REMOVED', jsonb_build_object('kind', v_ref.kind), v_me);
  insert into public.committee_task_activity (task_id, author_id, type, content, metadata)
  values (v_ref.committee_task_id, null, 'SYSTEM', v_noun || ' Reference removed.',
          jsonb_build_object('event', 'REFERENCE_REMOVED', 'kind', v_ref.kind));
end;
$function$;
revoke all on function public.remove_group_task_reference(uuid) from public, anon;
grant execute on function public.remove_group_task_reference(uuid) to authenticated;

-- For the References of a Group Task the caller can read: does each record still exist. A task the caller cannot read
-- gives no rows. Never a number, a title or any other detail.
create or replace function public.group_task_reference_presence(p_task_id uuid)
returns table (reference_id uuid, record_exists boolean)
language plpgsql
stable
security definer
set search_path = public
as $function$
begin
  if public.get_employee_id() is null or not public.committee_task_visible(p_task_id) then
    return;
  end if;
  return query
    select r.id, public.group_task_reference_record_exists(r.kind, r.record_id)
      from public.committee_task_references r
     where r.committee_task_id = p_task_id;
end;
$function$;
revoke all on function public.group_task_reference_presence(uuid) from public, anon;
grant execute on function public.group_task_reference_presence(uuid) to authenticated;
