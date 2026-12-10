-- Compliance Officer and the Compliance Requirements column on the S0 Evaluation (#1582, spec #1579).
--
-- WHY: Admin checks, per product, whether a clearance (DENR, MARINA, OMB, NTC, FDA) is needed before the company
-- bids. Nothing recorded that per product on the S0 Evaluation, so Purchasing and Sales found out late.
--
-- WHAT THIS ADDS
--   * costing_matrices.compliance_officer_id: the one employee who answers Compliance Requirements for the S0
--     Evaluation. Sales, Purchasing or a Super Admin name it (costing_column_bands, as the Technical in-charge).
--     Only an employee whose sub-department is Admin (trimmed, any case) can be named. The person named gets one
--     COSTING_COMPLIANCE_OFFICER_NAMED notification (never the person who named them). Changing the Compliance
--     Officer keeps every answer already given.
--   * costing_tier: the Compliance Officer reads the S0 Evaluation at the participant tier (no money).
--   * costing_components.cr_answer / cr_kind_ids / cr_note / cr_files / cr_by / cr_at: the Compliance Requirements
--     answer of one product. cr_answer is null (not answered), 'none' (None needed) or 'kinds' (cr_kind_ids holds one
--     or more kinds from the IPAS "Compliance kinds" list; a retired kind stays on an old answer but cannot be added).
--     cr_files holds the certificate files, in the shape of ipas_compliance_requirement_files (id, url, file_name,
--     created_by, created_at) with the same own-file-store link check.
--     No band covers these columns: a guard trigger refuses every direct write, and the three functions below are the
--     only door. They refuse anyone but the named Compliance Officer or a Super Admin.
--       costing_set_compliance_requirements(component, answer, kind_ids, note)
--       costing_add_requirement_file(component, url, file_name) / costing_remove_requirement_file(component, file_id)
--   * costing_compliance_kinds(): the kinds for the picker, readable by any signed-in employee (ipas_options is not).
--   * History: costing_components already writes costing_events for every column change; the new columns are
--     registered in costing_column_tiers, so each change shows in the S0 Evaluation history with who and when.
--   * A change here does NOT clear "Evaluation approved" (costing_clear_evaluation_components names other columns).
--   * costing_technical_list() also serves the SORs whose Compliance Officer is the caller, with is_officer.
--
-- UNCHANGED: the Technical in-charge's Compliance verdict, its note, and the rules that clear the approval.
--
-- SAFE TO RUN AT ANY TIME: add column if not exists, create or replace, drop-then-create for triggers and checks,
-- upserts for the registry rows. Idempotent.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.costing_matrices
  add column if not exists compliance_officer_id uuid references public.employees (id) on delete set null;

comment on column public.costing_matrices.compliance_officer_id is
  '#1582: the Compliance Officer of the S0 Evaluation, who answers Compliance Requirements per product. Set by Sales, Purchasing or a Super Admin; an employee in the Admin sub-department.';

alter table public.costing_components add column if not exists cr_answer text;
alter table public.costing_components add column if not exists cr_kind_ids uuid[] not null default '{}';
alter table public.costing_components add column if not exists cr_note text;
alter table public.costing_components add column if not exists cr_files jsonb not null default '[]'::jsonb;
alter table public.costing_components add column if not exists cr_by uuid references public.employees (id) on delete set null;
alter table public.costing_components add column if not exists cr_at timestamp with time zone;

alter table public.costing_components drop constraint if exists costing_components_cr_answer_chk;
alter table public.costing_components add constraint costing_components_cr_answer_chk
  check (cr_answer is null or cr_answer in ('none', 'kinds'));

alter table public.costing_components drop constraint if exists costing_components_cr_kinds_chk;
alter table public.costing_components add constraint costing_components_cr_kinds_chk
  check (
    (cr_answer = 'kinds' and cardinality(cr_kind_ids) > 0)
    or (cr_answer is distinct from 'kinds' and cardinality(cr_kind_ids) = 0)
  );

alter table public.costing_components drop constraint if exists costing_components_cr_note_chk;
alter table public.costing_components add constraint costing_components_cr_note_chk
  check (cr_note is null or (btrim(cr_note) <> '' and char_length(cr_note) <= 500));

alter table public.costing_components drop constraint if exists costing_components_cr_files_chk;
alter table public.costing_components add constraint costing_components_cr_files_chk
  check (jsonb_typeof(cr_files) = 'array');

comment on column public.costing_components.cr_answer is
  '#1582: Compliance Requirements of this product: null (not answered yet), none (None needed) or kinds (cr_kind_ids). Written only by the Compliance Officer or a Super Admin, through costing_set_compliance_requirements.';
comment on column public.costing_components.cr_kind_ids is
  '#1582: the Compliance kinds (ipas_options, list compliance_kind) the product needs. A retired kind stays here.';
comment on column public.costing_components.cr_note is '#1582: a short note on the Compliance Requirements answer (up to 500 characters).';
comment on column public.costing_components.cr_files is
  '#1582: certificate files, [{id, url, file_name, created_by, created_at}], the shape and link check of ipas_compliance_requirement_files.';
comment on column public.costing_components.cr_by is '#1582: who last changed the Compliance Requirements answer.';
comment on column public.costing_components.cr_at is '#1582: when the Compliance Requirements answer was last changed.';

-- ---------------------------------------------------------------------------
-- Registry: everyone who reads the S0 Evaluation reads these (no money); Sales and Purchasing name the officer
-- ---------------------------------------------------------------------------

insert into public.costing_column_tiers (table_name, column_name, tiers) values
  ('costing_matrices', 'compliance_officer_id', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_answer', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_kind_ids', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_note', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_files', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_by', '{participant,price,cost,closed_book}'),
  ('costing_components', 'cr_at', '{participant,price,cost,closed_book}')
on conflict (table_name, column_name) do update set tiers = excluded.tiers;

insert into public.costing_column_bands (table_name, column_name, bands) values
  ('costing_matrices', 'compliance_officer_id', '{sales,purchasing}')
on conflict (table_name, column_name) do update set bands = excluded.bands;

-- ---------------------------------------------------------------------------
-- The Compliance Officer is an Admin employee
-- ---------------------------------------------------------------------------

create or replace function public.costing_check_compliance_officer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.compliance_officer_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.compliance_officer_id is not distinct from old.compliance_officer_id then
    return new;
  end if;
  if not exists (
    select 1 from public.employees e
    where e.id = new.compliance_officer_id
      and not coalesce(e.is_deleted, false)
      and lower(btrim(e.sub_department)) = 'admin'
  ) then
    raise exception 'costing_requirements: the Compliance Officer must be an employee in the Admin sub-department'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.costing_check_compliance_officer() from public, anon, authenticated;

drop trigger if exists costing_check_compliance_officer on public.costing_matrices;
create trigger costing_check_compliance_officer
  before insert or update of compliance_officer_id on public.costing_matrices
  for each row execute function public.costing_check_compliance_officer();

-- ---------------------------------------------------------------------------
-- The notice: the person named hears it once, and it opens the S0 Evaluation
-- ---------------------------------------------------------------------------

create or replace function public._costing_notify_compliance_officer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sor text;
  v_project text;
begin
  if new.compliance_officer_id is null or new.opportunity_id is null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.compliance_officer_id is not distinct from old.compliance_officer_id then
    return null;
  end if;
  if new.compliance_officer_id is not distinct from public.get_employee_id() then
    return null;
  end if;
  if not exists (
    select 1 from public.employees e where e.id = new.compliance_officer_id and not coalesce(e.is_deleted, false)
  ) then
    return null;
  end if;

  select o.sor_code, o.project_title into v_sor, v_project
    from public.sales_opportunities o where o.id = new.opportunity_id;

  if exists (
    select 1 from public.notifications n
     where n.recipient_id = new.compliance_officer_id
       and n.type = 'COSTING_COMPLIANCE_OFFICER_NAMED'
       and n.reference_id = new.opportunity_id::text
       and coalesce(n.is_read, false) = false
  ) then
    return null;
  end if;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (
    new.compliance_officer_id,
    public.get_employee_id(),
    'COSTING_COMPLIANCE_OFFICER_NAMED',
    'You are the Compliance Officer',
    coalesce(v_sor, 'An SOR') || ' · ' || coalesce(v_project, '') || ': products are waiting for your Compliance Requirements answer.',
    new.opportunity_id::text
  );
  return null;
end;
$$;

revoke all on function public._costing_notify_compliance_officer() from public, anon, authenticated;

drop trigger if exists costing_notify_compliance_officer on public.costing_matrices;
create trigger costing_notify_compliance_officer
  after insert or update of compliance_officer_id on public.costing_matrices
  for each row execute function public._costing_notify_compliance_officer();

-- ---------------------------------------------------------------------------
-- The Compliance Officer reads the S0 Evaluation without money
-- (the 20261203100000 body, plus the Compliance Officer beside the Technical in-charge)
-- ---------------------------------------------------------------------------

create or replace function public.costing_tier(p_opportunity_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.costing_is_standalone(p_opportunity_id) then public.costing_standalone_tier(p_opportunity_id)
    when not exists (select 1 from public.sales_opportunities o where o.id = p_opportunity_id) then null
    when public.costing_on_list('final_acquire') or public.costing_is_open(p_opportunity_id) then 'closed_book'
    when exists (
      select 1 from public.sales_opportunities o
      where o.id = p_opportunity_id
        and (
          public.sor_is_deal_team(o, public.get_employee_id())
          or public.sor_always_sees(o, public.get_employee_id())
        )
    ) then 'price'
    when exists (
      select 1 from public.sor_stage_participants p
      where p.opportunity_id = p_opportunity_id
        and p.employee_id = public.get_employee_id()
        and p.closed_at is null
    ) then 'participant'
    when exists (
      select 1 from public.costing_matrices m
      where m.opportunity_id = p_opportunity_id
        and (
          m.technical_incharge_id = public.get_employee_id()
          or m.compliance_officer_id = public.get_employee_id()
          or public.costing_on_list('evaluation')
        )
    ) then 'participant'
    else null
  end
$$;

-- ---------------------------------------------------------------------------
-- The guard: no direct write to the answer columns
-- ---------------------------------------------------------------------------

create or replace function public.costing_requirements_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.cr_answer is null
       and cardinality(new.cr_kind_ids) = 0
       and new.cr_note is null
       and new.cr_files = '[]'::jsonb
       and new.cr_by is null
       and new.cr_at is null then
      return new;
    end if;
  elsif new.cr_answer is not distinct from old.cr_answer
     and new.cr_kind_ids is not distinct from old.cr_kind_ids
     and new.cr_note is not distinct from old.cr_note
     and new.cr_files is not distinct from old.cr_files
     and new.cr_by is not distinct from old.cr_by
     and new.cr_at is not distinct from old.cr_at then
    return new;
  end if;
  if auth.uid() is null
     or coalesce(auth.role(), '') = 'service_role'
     or coalesce(current_setting('costing.bypass', true), '') = 'on'
     or coalesce(current_setting('costing.requirements', true), '') = 'on' then
    return new;
  end if;
  raise exception 'costing_requirements: Compliance Requirements are answered by the Compliance Officer'
    using errcode = '42501';
end;
$$;

revoke all on function public.costing_requirements_guard() from public, anon, authenticated;

drop trigger if exists costing_requirements_guard on public.costing_components;
create trigger costing_requirements_guard
  before insert or update of cr_answer, cr_kind_ids, cr_note, cr_files, cr_by, cr_at on public.costing_components
  for each row execute function public.costing_requirements_guard();

-- ---------------------------------------------------------------------------
-- The writers: only the named Compliance Officer or a Super Admin
-- ---------------------------------------------------------------------------

create or replace function public._costing_requirements_actor(p_fn text, p_component_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_matrix uuid;
  v_officer uuid;
begin
  if v_actor is null then
    raise exception 'costing_requirements: sign in first' using errcode = '42501';
  end if;
  select l.matrix_id, m.compliance_officer_id into v_matrix, v_officer
    from public.costing_components c
    join public.costing_tender_lines l on l.id = c.tender_line_id
    join public.costing_matrices m on m.id = l.matrix_id
   where c.id = p_component_id;
  if v_matrix is null then
    raise exception 'costing_requirements: that product was not found' using errcode = '22023';
  end if;
  if not public.costing_can_read(public.costing_matrix_opp(v_matrix)) then
    raise exception 'costing_requirements: not allowed' using errcode = '42501';
  end if;
  if not coalesce(public.is_super_admin(), false) then
    if v_officer is null then
      raise exception 'costing_requirements: name the Compliance Officer first' using errcode = '42501';
    end if;
    if v_officer is distinct from v_actor then
      raise exception 'costing_requirements: only the Compliance Officer can answer Compliance Requirements' using errcode = '42501';
    end if;
  end if;
  return v_actor;
end;
$$;

revoke all on function public._costing_requirements_actor(text, uuid) from public, anon, authenticated;

create or replace function public.costing_set_compliance_requirements(
  p_component_id uuid,
  p_answer text,
  p_kind_ids uuid[] default '{}',
  p_note text default null
) returns public.costing_components
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_requirements_actor('costing_set_compliance_requirements', p_component_id);
  v_row public.costing_components;
  v_kinds uuid[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_bad uuid;
begin
  select * into v_row from public.costing_components where id = p_component_id for update;
  if p_answer is not null and p_answer not in ('none', 'kinds') then
    raise exception 'costing_requirements: the answer is None needed, or one or more kinds' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'costing_requirements: the note is up to 500 characters' using errcode = '22023';
  end if;

  if p_answer = 'kinds' then
    select coalesce(array_agg(distinct k), '{}') into v_kinds from unnest(coalesce(p_kind_ids, '{}')) k where k is not null;
    if cardinality(v_kinds) = 0 then
      raise exception 'costing_requirements: pick at least one kind' using errcode = '22023';
    end if;
    -- A kind must exist; a retired one is kept only where the product already holds it.
    select k into v_bad from unnest(v_kinds) k
     where not exists (
       select 1 from public.ipas_options o
        where o.id = k and o.list = 'compliance_kind' and (o.active or k = any (v_row.cr_kind_ids))
     )
     limit 1;
    if v_bad is not null then
      raise exception 'costing_requirements: that kind is not on the list' using errcode = '22023';
    end if;
  else
    v_kinds := '{}';
  end if;

  if v_row.cr_answer is not distinct from p_answer
     and v_row.cr_kind_ids is not distinct from v_kinds
     and v_row.cr_note is not distinct from v_note then
    return v_row;
  end if;

  perform set_config('costing.requirements', 'on', true);
  update public.costing_components
     set cr_answer = p_answer, cr_kind_ids = v_kinds, cr_note = v_note, cr_by = v_actor, cr_at = now()
   where id = p_component_id
   returning * into v_row;
  perform set_config('costing.requirements', 'off', true);
  return v_row;
end;
$$;

comment on function public.costing_set_compliance_requirements(uuid, text, uuid[], text) is
  '#1582: sets a product''s Compliance Requirements: answer (null, none or kinds), the kinds, and a note. The named Compliance Officer or a Super Admin only. Each change is in the S0 Evaluation history; it does not clear Evaluation approved.';

revoke all on function public.costing_set_compliance_requirements(uuid, text, uuid[], text) from public, anon;
grant execute on function public.costing_set_compliance_requirements(uuid, text, uuid[], text) to authenticated;

create or replace function public.costing_add_requirement_file(
  p_component_id uuid,
  p_url text,
  p_file_name text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_requirements_actor('costing_add_requirement_file', p_component_id);
  v_url text := nullif(btrim(p_url), '');
  v_name text;
  v_file jsonb;
begin
  if v_url is null or v_url !~* '^https?://' then
    raise exception 'costing_requirements: the file must be a link to the uploaded file' using errcode = '22023';
  end if;
  if not public._ipas_is_own_file_link(v_url) then
    raise exception 'costing_requirements: attach a file you uploaded here, not a link to another site' using errcode = '22023';
  end if;
  v_name := left(coalesce(nullif(btrim(p_file_name), ''), public._ipas_file_name_from_url(v_url)), 200);
  v_file := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'url', v_url,
    'file_name', v_name,
    'created_by', v_actor,
    'created_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );

  perform set_config('costing.requirements', 'on', true);
  update public.costing_components
     set cr_files = cr_files || jsonb_build_array(v_file), cr_by = v_actor, cr_at = now()
   where id = p_component_id;
  perform set_config('costing.requirements', 'off', true);
  return v_file;
end;
$$;

revoke all on function public.costing_add_requirement_file(uuid, text, text) from public, anon;
grant execute on function public.costing_add_requirement_file(uuid, text, text) to authenticated;

create or replace function public.costing_remove_requirement_file(p_component_id uuid, p_file_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_requirements_actor('costing_remove_requirement_file', p_component_id);
  v_file jsonb;
begin
  select f into v_file
    from public.costing_components c, jsonb_array_elements(c.cr_files) f
   where c.id = p_component_id and f ->> 'id' = p_file_id;
  if v_file is null then
    raise exception 'costing_requirements: that file was not found' using errcode = '22023';
  end if;

  perform set_config('costing.requirements', 'on', true);
  update public.costing_components c
     set cr_files = coalesce((select jsonb_agg(f) from jsonb_array_elements(c.cr_files) f where f ->> 'id' <> p_file_id), '[]'::jsonb),
         cr_by = v_actor, cr_at = now()
   where c.id = p_component_id;
  perform set_config('costing.requirements', 'off', true);
  return v_file;
end;
$$;

revoke all on function public.costing_remove_requirement_file(uuid, text) from public, anon;
grant execute on function public.costing_remove_requirement_file(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- The kinds for the picker (ipas_options is read by IPAS readers only)
-- ---------------------------------------------------------------------------

create or replace function public.costing_compliance_kinds()
returns table (id uuid, label text, sort integer, active boolean)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.label, o.sort, o.active
    from public.ipas_options o
   where o.list = 'compliance_kind'
     and public.get_employee_id() is not null
   order by o.sort, o.label
$$;

revoke all on function public.costing_compliance_kinds() from public, anon;
grant execute on function public.costing_compliance_kinds() to authenticated;

-- ---------------------------------------------------------------------------
-- The Technical list also serves the Compliance Officer's SORs
-- (the 20261127200000 body, plus is_officer)
-- ---------------------------------------------------------------------------

drop function if exists public.costing_technical_list();

create function public.costing_technical_list()
returns table (
  opportunity_id uuid,
  sor_code text,
  sales_reference text,
  project_title text,
  client_name text,
  stage text,
  team text,
  rows_total integer,
  rows_judged integer,
  approved boolean,
  is_mine boolean,
  rows_deviates integer,
  compliance text,
  is_officer boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me uuid := public.get_employee_id();
  v_all boolean := coalesce(public.is_super_admin(), false) or public.costing_on_list('evaluation');
begin
  if v_me is null then
    raise exception 'costing_technical_list: not signed in' using errcode = '42501';
  end if;

  return query
  select
    o.id,
    o.sor_code,
    o.sales_reference,
    o.project_title,
    o.client_name,
    fs.name,
    'Technical'::text,
    p.total,
    p.judged,
    exists (
      select 1 from public.costing_signoffs s
      where s.matrix_id = m.id and s.role = 'evaluation_approved' and s.cleared_at is null
    ),
    m.technical_incharge_id = v_me,
    p.deviates,
    m.compliance,
    m.compliance_officer_id = v_me
  from public.costing_matrices m
  join public.sales_opportunities o on o.id = m.opportunity_id
  left join public.flow_stages fs on fs.id = o.flow_stage_id
  cross join lateral (
    select count(c.id)::integer as total,
           (count(*) filter (where c.compliance is not null))::integer as judged,
           (count(*) filter (where c.compliance = 'deviates'))::integer as deviates
    from public.costing_tender_lines l
    join public.costing_components c on c.tender_line_id = l.id
    where l.matrix_id = m.id
  ) p
  where (m.technical_incharge_id is not null or m.compliance_officer_id is not null)
    and not coalesce(o.is_deleted, false)
    and not coalesce(o.is_scratch, false)
    and (v_all or m.technical_incharge_id = v_me or m.compliance_officer_id = v_me)
  order by o.serial_no desc;
end;
$$;

revoke all on function public.costing_technical_list() from public, anon;
grant execute on function public.costing_technical_list() to authenticated;
