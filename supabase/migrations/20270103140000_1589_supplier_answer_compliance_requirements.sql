-- Purchasing answers each product's Compliance Requirements, and the notices (#1589, spec #1579).
--
-- WHY: when the Compliance Officer marks a product as needing kinds (#1582), Purchasing asks the supplier. Sales needs
-- to see where that stands, and to hear early when the supplier does not have the certificate.
--
-- WHAT THIS ADDS
--   * costing_components.pr_answer / pr_note / pr_files / pr_by / pr_at: Purchasing's answer for one product.
--     pr_answer is null (not answered), 'checking' (Checking), 'has' (Supplier has it) or 'lacks' (Supplier doesn't
--     have it). A check keeps an answer, note or file only on a product whose Compliance Requirements are 'kinds'.
--     pr_files has the shape and the own-file-store link check of cr_files (#1582).
--   * Written only by the Purchasing side of the S0 Evaluation (the purchasing band) or a Super Admin, through
--       costing_set_supplier_answer(component, answer, note)
--       costing_add_supplier_file(component, url, file_name) / costing_remove_supplier_file(component, file_id)
--     A guard trigger refuses every direct write; the database refuses an answer on a product that needs no kinds.
--   * A reset: when the Compliance Officer changes a product's answer or kinds (cr_answer, cr_kind_ids), the guard
--     trigger puts Purchasing's answer back to not answered (note and files too). "None needed" has no kinds, so it
--     clears Purchasing's answer the same way. A change of the Compliance Officer's note alone does not reset.
--   * Two notices, each opening the S0 Evaluation, never carrying money, never to the person who made the change or
--     to a deleted employee:
--       COSTING_COMPLIANCE_REQUIRED     to the S0 Evaluation's Purchasing Incharge when a product is marked as
--                                       needing kinds or its kinds change; one per save (per transaction). With no
--                                       Purchasing Incharge named, nobody is notified.
--       COSTING_SUPPLIER_LACKS_CERT     to the Deal Owner when Purchasing answers "Supplier doesn't have it".
--   * History: costing_components already writes costing_events for every column change; the new columns are in
--     costing_column_tiers (no money, everyone who reads the S0 Evaluation reads them).
--   * A change here does NOT clear "Evaluation approved".
--
-- SAFE TO RUN AT ANY TIME: add column if not exists, create or replace, drop-then-create for triggers and checks,
-- upserts for the registry rows. Idempotent.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.costing_components add column if not exists pr_answer text;
alter table public.costing_components add column if not exists pr_note text;
alter table public.costing_components add column if not exists pr_files jsonb not null default '[]'::jsonb;
alter table public.costing_components add column if not exists pr_by uuid references public.employees (id) on delete set null;
alter table public.costing_components add column if not exists pr_at timestamp with time zone;

alter table public.costing_components drop constraint if exists costing_components_pr_answer_chk;
alter table public.costing_components add constraint costing_components_pr_answer_chk
  check (pr_answer is null or pr_answer in ('checking', 'has', 'lacks'));

alter table public.costing_components drop constraint if exists costing_components_pr_note_chk;
alter table public.costing_components add constraint costing_components_pr_note_chk
  check (pr_note is null or (btrim(pr_note) <> '' and char_length(pr_note) <= 500));

alter table public.costing_components drop constraint if exists costing_components_pr_files_chk;
alter table public.costing_components add constraint costing_components_pr_files_chk
  check (jsonb_typeof(pr_files) = 'array');

-- Purchasing answers only for a product that needs kinds.
alter table public.costing_components drop constraint if exists costing_components_pr_needs_kinds_chk;
alter table public.costing_components add constraint costing_components_pr_needs_kinds_chk
  check (
    cr_answer = 'kinds'
    or (pr_answer is null and pr_note is null and pr_files = '[]'::jsonb and pr_by is null and pr_at is null)
  );

comment on column public.costing_components.pr_answer is
  '#1589: Purchasing''s answer for a product that needs Compliance Requirements kinds: null (not answered), checking, has (Supplier has it) or lacks (Supplier doesn''t have it). Written only through costing_set_supplier_answer.';
comment on column public.costing_components.pr_note is '#1589: a short note on Purchasing''s answer (up to 500 characters).';
comment on column public.costing_components.pr_files is
  '#1589: the supplier''s certificate files, [{id, url, file_name, created_by, created_at}], the shape and link check of cr_files.';
comment on column public.costing_components.pr_by is '#1589: who last changed Purchasing''s answer.';
comment on column public.costing_components.pr_at is '#1589: when Purchasing''s answer was last changed.';

-- ---------------------------------------------------------------------------
-- Registry: everyone who reads the S0 Evaluation reads these (no money)
-- ---------------------------------------------------------------------------

insert into public.costing_column_tiers (table_name, column_name, tiers) values
  ('costing_components', 'pr_answer', '{participant,price,cost,closed_book}'),
  ('costing_components', 'pr_note', '{participant,price,cost,closed_book}'),
  ('costing_components', 'pr_files', '{participant,price,cost,closed_book}'),
  ('costing_components', 'pr_by', '{participant,price,cost,closed_book}'),
  ('costing_components', 'pr_at', '{participant,price,cost,closed_book}')
on conflict (table_name, column_name) do update set tiers = excluded.tiers;

-- ---------------------------------------------------------------------------
-- The guard: no direct write to Purchasing's answer, and the reset when the Compliance Officer changes the kinds
-- ---------------------------------------------------------------------------

create or replace function public.costing_supplier_answer_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.pr_answer is null and new.pr_note is null and new.pr_files = '[]'::jsonb and new.pr_by is null and new.pr_at is null then
      return new;
    end if;
  else
    -- The Compliance Officer changed the answer or the kinds: Purchasing's answer goes back to not answered.
    if new.cr_answer is distinct from old.cr_answer or new.cr_kind_ids is distinct from old.cr_kind_ids then
      new.pr_answer := null;
      new.pr_note := null;
      new.pr_files := '[]'::jsonb;
      new.pr_by := null;
      new.pr_at := null;
      return new;
    end if;
    if new.pr_answer is not distinct from old.pr_answer
       and new.pr_note is not distinct from old.pr_note
       and new.pr_files is not distinct from old.pr_files
       and new.pr_by is not distinct from old.pr_by
       and new.pr_at is not distinct from old.pr_at then
      return new;
    end if;
  end if;
  if auth.uid() is null
     or coalesce(auth.role(), '') = 'service_role'
     or coalesce(current_setting('costing.bypass', true), '') = 'on'
     or coalesce(current_setting('costing.supplier_answer', true), '') = 'on' then
    return new;
  end if;
  raise exception 'costing_requirements: the supplier''s answer is written by Purchasing'
    using errcode = '42501';
end;
$$;

revoke all on function public.costing_supplier_answer_guard() from public, anon, authenticated;

drop trigger if exists costing_supplier_answer_guard on public.costing_components;
create trigger costing_supplier_answer_guard
  before insert or update of cr_answer, cr_kind_ids, pr_answer, pr_note, pr_files, pr_by, pr_at on public.costing_components
  for each row execute function public.costing_supplier_answer_guard();

-- ---------------------------------------------------------------------------
-- The writers: the Purchasing side of the S0 Evaluation or a Super Admin
-- ---------------------------------------------------------------------------

create or replace function public._costing_supplier_actor(p_component_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_matrix uuid;
  v_opp uuid;
  v_cr text;
begin
  if v_actor is null then
    raise exception 'costing_requirements: sign in first' using errcode = '42501';
  end if;
  select l.matrix_id, c.cr_answer into v_matrix, v_cr
    from public.costing_components c
    join public.costing_tender_lines l on l.id = c.tender_line_id
   where c.id = p_component_id;
  if v_matrix is null then
    raise exception 'costing_requirements: that product was not found' using errcode = '22023';
  end if;
  v_opp := public.costing_matrix_opp(v_matrix);
  if not public.costing_can_read(v_opp) then
    raise exception 'costing_requirements: not allowed' using errcode = '42501';
  end if;
  if not public.costing_in_band(v_opp, 'purchasing') then
    raise exception 'costing_requirements: only Purchasing can answer for the supplier' using errcode = '42501';
  end if;
  if v_cr is distinct from 'kinds' then
    raise exception 'costing_requirements: this product needs no Compliance Requirements kinds, so there is nothing to ask the supplier' using errcode = '22023';
  end if;
  return v_actor;
end;
$$;

revoke all on function public._costing_supplier_actor(uuid) from public, anon, authenticated;

create or replace function public.costing_set_supplier_answer(
  p_component_id uuid,
  p_answer text,
  p_note text default null
) returns public.costing_components
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_supplier_actor(p_component_id);
  v_row public.costing_components;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_answer is not null and p_answer not in ('checking', 'has', 'lacks') then
    raise exception 'costing_requirements: the answer is Checking, Supplier has it or Supplier doesn''t have it' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'costing_requirements: the note is up to 500 characters' using errcode = '22023';
  end if;
  select * into v_row from public.costing_components where id = p_component_id for update;
  if v_row.pr_answer is not distinct from p_answer and v_row.pr_note is not distinct from v_note then
    return v_row;
  end if;

  perform set_config('costing.supplier_answer', 'on', true);
  update public.costing_components
     set pr_answer = p_answer, pr_note = v_note, pr_by = v_actor, pr_at = now()
   where id = p_component_id
   returning * into v_row;
  perform set_config('costing.supplier_answer', 'off', true);
  return v_row;
end;
$$;

comment on function public.costing_set_supplier_answer(uuid, text, text) is
  '#1589: Purchasing''s answer for a product that needs kinds: null, checking, has or lacks, and a note. The Purchasing side or a Super Admin only; refused on a product that needs no kinds. Each change is in the S0 Evaluation history; it does not clear Evaluation approved.';

revoke all on function public.costing_set_supplier_answer(uuid, text, text) from public, anon;
grant execute on function public.costing_set_supplier_answer(uuid, text, text) to authenticated;

create or replace function public.costing_add_supplier_file(
  p_component_id uuid,
  p_url text,
  p_file_name text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_supplier_actor(p_component_id);
  v_url text := nullif(btrim(p_url), '');
  v_name text;
  v_file jsonb;
begin
  if v_url is null or v_url !~* '^https?://' then
    raise exception 'costing_requirements: the file must be a link to the uploaded file' using errcode = '22023';
  end if;
  if not public._ipas_is_own_file_link(v_url) then
    raise exception 'ipas_file_link: attach a file you uploaded here, not a link to another site' using errcode = '22023';
  end if;
  v_name := left(coalesce(nullif(btrim(p_file_name), ''), public._ipas_file_name_from_url(v_url)), 200);
  v_file := jsonb_build_object(
    'id', gen_random_uuid()::text,
    'url', v_url,
    'file_name', v_name,
    'created_by', v_actor,
    'created_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );

  perform set_config('costing.supplier_answer', 'on', true);
  update public.costing_components
     set pr_files = pr_files || jsonb_build_array(v_file), pr_by = v_actor, pr_at = now()
   where id = p_component_id;
  perform set_config('costing.supplier_answer', 'off', true);
  return v_file;
end;
$$;

revoke all on function public.costing_add_supplier_file(uuid, text, text) from public, anon;
grant execute on function public.costing_add_supplier_file(uuid, text, text) to authenticated;

create or replace function public.costing_remove_supplier_file(p_component_id uuid, p_file_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._costing_supplier_actor(p_component_id);
  v_file jsonb;
begin
  select f into v_file
    from public.costing_components c, jsonb_array_elements(c.pr_files) f
   where c.id = p_component_id and f ->> 'id' = p_file_id;
  if v_file is null then
    raise exception 'costing_requirements: that file was not found' using errcode = '22023';
  end if;

  perform set_config('costing.supplier_answer', 'on', true);
  update public.costing_components c
     set pr_files = coalesce((select jsonb_agg(f) from jsonb_array_elements(c.pr_files) f where f ->> 'id' <> p_file_id), '[]'::jsonb),
         pr_by = v_actor, pr_at = now()
   where c.id = p_component_id;
  perform set_config('costing.supplier_answer', 'off', true);
  return v_file;
end;
$$;

revoke all on function public.costing_remove_supplier_file(uuid, text) from public, anon;
grant execute on function public.costing_remove_supplier_file(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Notice 1: the Purchasing Incharge hears when a product is marked as needing kinds, or its kinds change.
-- One per save (one per transaction); nobody when no Purchasing Incharge is named; never the author.
-- ---------------------------------------------------------------------------

create or replace function public._costing_notify_compliance_required()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opp uuid;
  v_to uuid;
  v_sor text;
  v_project text;
begin
  if new.cr_answer is distinct from 'kinds' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.cr_answer is not distinct from old.cr_answer and new.cr_kind_ids is not distinct from old.cr_kind_ids then
    return null;
  end if;

  select m.opportunity_id, m.purchasing_incharge_id into v_opp, v_to
    from public.costing_tender_lines l
    join public.costing_matrices m on m.id = l.matrix_id
   where l.id = new.tender_line_id;
  if v_opp is null or v_to is null then
    return null;
  end if;
  if v_to is not distinct from public.get_employee_id() then
    return null;
  end if;
  if not exists (select 1 from public.employees e where e.id = v_to and not coalesce(e.is_deleted, false)) then
    return null;
  end if;
  -- One notice per save: a save that marks several products in one transaction tells once.
  if exists (
    select 1 from public.notifications n
     where n.recipient_id = v_to
       and n.type = 'COSTING_COMPLIANCE_REQUIRED'
       and n.reference_id = v_opp::text
       and n.created_at = now()
  ) then
    return null;
  end if;

  select o.sor_code, o.project_title into v_sor, v_project from public.sales_opportunities o where o.id = v_opp;
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (
    v_to,
    public.get_employee_id(),
    'COSTING_COMPLIANCE_REQUIRED',
    'Compliance Requirements: ask the supplier',
    coalesce(v_sor, 'An SOR') || ' · ' || coalesce(v_project, '') || ': a product needs Compliance Requirements kinds. Ask the supplier whether it has them.',
    v_opp::text
  );
  return null;
end;
$$;

revoke all on function public._costing_notify_compliance_required() from public, anon, authenticated;

drop trigger if exists costing_notify_compliance_required on public.costing_components;
create trigger costing_notify_compliance_required
  after insert or update of cr_answer, cr_kind_ids on public.costing_components
  for each row execute function public._costing_notify_compliance_required();

-- ---------------------------------------------------------------------------
-- Notice 2: the Deal Owner hears when Purchasing answers "Supplier doesn't have it". Never the author.
-- ---------------------------------------------------------------------------

create or replace function public._costing_notify_supplier_lacks()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opp uuid;
  v_to uuid;
  v_sor text;
  v_project text;
begin
  if new.pr_answer is distinct from 'lacks' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.pr_answer is not distinct from old.pr_answer then
    return null;
  end if;

  select m.opportunity_id into v_opp
    from public.costing_tender_lines l
    join public.costing_matrices m on m.id = l.matrix_id
   where l.id = new.tender_line_id;
  if v_opp is null then
    return null;
  end if;
  select o.deal_owner_id, o.sor_code, o.project_title into v_to, v_sor, v_project
    from public.sales_opportunities o where o.id = v_opp;
  if v_to is null or v_to is not distinct from public.get_employee_id() then
    return null;
  end if;
  if not exists (select 1 from public.employees e where e.id = v_to and not coalesce(e.is_deleted, false)) then
    return null;
  end if;

  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  values (
    v_to,
    public.get_employee_id(),
    'COSTING_SUPPLIER_LACKS_CERT',
    'Supplier doesn''t have it',
    coalesce(v_sor, 'An SOR') || ' · ' || coalesce(v_project, '') || ': the supplier does not have the Compliance Requirements for ' || coalesce(nullif(btrim(new.name), ''), 'a product') || '. You can tell the client.',
    v_opp::text
  );
  return null;
end;
$$;

revoke all on function public._costing_notify_supplier_lacks() from public, anon, authenticated;

drop trigger if exists costing_notify_supplier_lacks on public.costing_components;
create trigger costing_notify_supplier_lacks
  after insert or update of pr_answer on public.costing_components
  for each row execute function public._costing_notify_supplier_lacks();
