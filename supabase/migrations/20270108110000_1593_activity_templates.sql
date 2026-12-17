-- #1593 (spec #1584): Activity templates. Anyone saves an Activity as a template and files from it later.
--
-- New table, trigger and policies only; nothing that exists changes. Safe to run twice.
--
--   activity_templates   owner, shared (yes or no), name, Activity type, purpose, Venue, meeting type, meeting
--                        link, Participants and length in minutes. A template holds no date and no Lead.
--
--   read     the owner reads their own templates; everyone signed in reads the shared ones.
--   add      anyone adds a private template of their own; only HR or a Super Admin adds a shared one.
--   change   the owner changes and removes a private template; only HR or a Super Admin changes or removes a
--            shared one (any HR or Super Admin, not only its owner). A shared template stays shared for HR:
--            HR may unshare only a template they own, so nobody's private template is made out of another's.
--   owner_id and the id never change (no update right on those columns).
-- Every filing rule still applies when the template is used: this table only remembers the fields.

create table if not exists public.activity_templates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.employees(id) on delete cascade,
  shared boolean not null default false,
  name text not null check (btrim(name) <> '' and char_length(name) <= 80),
  activity_type text not null check (activity_type in ('MEETING', 'ADMIN_TASK', 'OPERATIONS_TASK', 'EVENT')),
  purpose text not null default '',
  venue_id uuid references public.calendar_venues(id) on delete set null,
  meeting_type text check (meeting_type is null or meeting_type in ('ONSITE', 'ONLINE', 'HYBRID')),
  meeting_link text,
  participant_ids uuid[] not null default '{}',
  length_minutes integer not null check (length_minutes between 15 and 1440),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists activity_templates_owner_idx on public.activity_templates (owner_id);
create index if not exists activity_templates_shared_idx on public.activity_templates (name) where shared;

comment on table public.activity_templates is
  'Activity templates (#1593). Private to the owner, or shared with everyone by HR or a Super Admin. No date, no Lead.';

create or replace function public.activity_templates_touch()
returns trigger
language plpgsql
set search_path to public, pg_temp
as $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;

drop trigger if exists trg_activity_templates_touch on public.activity_templates;
create trigger trg_activity_templates_touch
  before update on public.activity_templates
  for each row execute function public.activity_templates_touch();

-- HR or a Super Admin: the only people who share a template or change a shared one.
create or replace function public.activity_template_is_curator()
returns boolean
language sql
stable
security definer
set search_path to public, pg_temp
as $function$
  select coalesce(public.is_hr(), false) or coalesce(public.is_super_admin(), false);
$function$;

revoke all on function public.activity_template_is_curator() from public, anon;
grant execute on function public.activity_template_is_curator() to authenticated;

alter table public.activity_templates enable row level security;

revoke all on public.activity_templates from anon, authenticated;
grant select, insert, delete on public.activity_templates to authenticated;
grant update (shared, name, activity_type, purpose, venue_id, meeting_type, meeting_link, participant_ids, length_minutes, updated_at)
  on public.activity_templates to authenticated;

drop policy if exists activity_templates_read on public.activity_templates;
create policy activity_templates_read on public.activity_templates
  for select to authenticated
  using (shared or owner_id = public.get_employee_id());

drop policy if exists activity_templates_insert on public.activity_templates;
create policy activity_templates_insert on public.activity_templates
  for insert to authenticated
  with check (
    owner_id = public.get_employee_id()
    and (not shared or public.activity_template_is_curator())
  );

drop policy if exists activity_templates_update on public.activity_templates;
create policy activity_templates_update on public.activity_templates
  for update to authenticated
  using (
    (not shared and owner_id = public.get_employee_id())
    or (shared and public.activity_template_is_curator())
  )
  with check (
    (not shared and owner_id = public.get_employee_id())
    or (shared and public.activity_template_is_curator())
  );

drop policy if exists activity_templates_delete on public.activity_templates;
create policy activity_templates_delete on public.activity_templates
  for delete to authenticated
  using (
    (not shared and owner_id = public.get_employee_id())
    or (shared and public.activity_template_is_curator())
  );
