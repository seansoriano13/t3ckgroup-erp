-- Commission Computations (the Computation tab): a commission worked out by hand for a contract that
-- may not be in the app, saved with the rates and shares it used, so a later change to the company's
-- rates never moves it. Only the full view (ADR 0065) reads or changes them. Every write goes through
-- the functions below, which leave a history line (ADR 0061).

create table if not exists public.commission_computations (
  id uuid primary key default gen_random_uuid(),
  number integer generated always as identity unique,
  client_name text not null,
  project_title text,
  contract_value numeric(16,2) not null check (contract_value > 0),
  project_type text not null check (project_type in ('SSP', 'CP', 'STRATEGIC')),
  vat_percent numeric(6,3) not null check (vat_percent between 0 and 100),
  withholding_percent numeric(6,3) not null check (withholding_percent between 0 and 100),
  pool_percent numeric(6,3) not null check (pool_percent between 0 and 100),
  -- [{ key, name, percent, parts: [{ key, label, percent, fund, names: [] }] }]. Names are typed, not
  -- linked: many are agents who are not employees here.
  departments jsonb not null check (jsonb_typeof(departments) = 'array'),
  collected_on date,
  released_on date,
  note text,
  created_by uuid not null references public.employees (id),
  created_at timestamptz not null default now(),
  updated_by uuid references public.employees (id),
  updated_at timestamptz,
  -- Deleting hides it and keeps the row, so its history is never lost.
  deleted_by uuid references public.employees (id),
  deleted_at timestamptz
);

create table if not exists public.commission_computation_events (
  id uuid primary key default gen_random_uuid(),
  computation_id uuid not null references public.commission_computations (id) on delete cascade,
  action text not null check (action in ('created', 'changed', 'deleted')),
  -- [{ field, old, new }]
  changes jsonb not null default '[]'::jsonb,
  actor_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists commission_computation_events_idx
  on public.commission_computation_events (computation_id, created_at desc);

alter table public.commission_computations enable row level security;
alter table public.commission_computation_events enable row level security;
revoke all on public.commission_computations, public.commission_computation_events from public, anon, authenticated;
grant select on public.commission_computations, public.commission_computation_events to authenticated;

drop policy if exists commission_computations_read on public.commission_computations;
create policy commission_computations_read on public.commission_computations
  for select to authenticated using (deleted_at is null and (select public.commission_full_view()));
drop policy if exists commission_computation_events_read on public.commission_computation_events;
create policy commission_computation_events_read on public.commission_computation_events
  for select to authenticated using ((select public.commission_full_view()));

-- The shares as they are stored: known keys only, names trimmed, blanks dropped. Refuses a set that
-- could pay out more than the pool.
create or replace function public._commission_computation_shares(p_departments jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_department jsonb;
  v_total numeric;
begin
  if p_departments is null or jsonb_typeof(p_departments) <> 'array' or jsonb_array_length(p_departments) not between 1 and 30 then
    raise exception 'The computation has no department shares.' using errcode = '22023';
  end if;
  for v_department in select value from jsonb_array_elements(p_departments) loop
    if coalesce(btrim(v_department ->> 'name'), '') = '' or jsonb_typeof(v_department -> 'percent') is distinct from 'number' then
      raise exception 'Every department needs a name and a percentage.' using errcode = '22023';
    end if;
    if jsonb_typeof(coalesce(v_department -> 'parts', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(v_department -> 'parts', '[]'::jsonb)) > 50 then
      raise exception 'The positions of % are not a list.', v_department ->> 'name' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(coalesce(v_department -> 'parts', '[]'::jsonb)) p
                where coalesce(btrim(p ->> 'label'), '') = '' or jsonb_typeof(p -> 'percent') is distinct from 'number'
                   or (p ->> 'percent')::numeric not between 0 and 100
                   or jsonb_typeof(coalesce(p -> 'names', '[]'::jsonb)) <> 'array') then
      raise exception 'Every position of % needs a name and a percentage from 0 to 100.', v_department ->> 'name' using errcode = '22023';
    end if;
    select coalesce(sum((p ->> 'percent')::numeric), 0) into v_total
      from jsonb_array_elements(coalesce(v_department -> 'parts', '[]'::jsonb)) p;
    if v_total > 100.01 then
      raise exception 'The positions of % add up to more than 100%%.', v_department ->> 'name' using errcode = '22023';
    end if;
  end loop;
  select sum((d ->> 'percent')::numeric) into v_total from jsonb_array_elements(p_departments) d;
  if v_total > 100.01 or exists (select 1 from jsonb_array_elements(p_departments) d where (d ->> 'percent')::numeric < 0) then
    raise exception 'The department shares must add up to 100%% or less.' using errcode = '22023';
  end if;

  return (
    select jsonb_agg(jsonb_build_object(
             'key', d.value ->> 'key', 'name', btrim(d.value ->> 'name'), 'percent', (d.value ->> 'percent')::numeric,
             'parts', (
               select coalesce(jsonb_agg(jsonb_build_object(
                        'key', p.value ->> 'key', 'label', btrim(p.value ->> 'label'), 'percent', (p.value ->> 'percent')::numeric,
                        'fund', coalesce(p.value ->> 'fund', '') = 'true',
                        'names', (
                          select coalesce(jsonb_agg(left(btrim(n.value #>> '{}'), 200) order by n.ordinality), '[]'::jsonb)
                            from jsonb_array_elements(coalesce(p.value -> 'names', '[]'::jsonb)) with ordinality n
                           where coalesce(btrim(n.value #>> '{}'), '') <> '' and coalesce(p.value ->> 'fund', '') <> 'true')
                      ) order by p.ordinality), '[]'::jsonb)
                 from jsonb_array_elements(coalesce(d.value -> 'parts', '[]'::jsonb)) with ordinality p)
           ) order by d.ordinality)
      from jsonb_array_elements(p_departments) with ordinality d);
end;
$$;

-- What a computation says, field by field, for the old and new of its history.
create or replace function public._commission_computation_facts(p public.commission_computations)
returns table (field text, value text, place integer)
language sql
stable
set search_path = public
as $$
  select * from (values
    ('Client', p.client_name, 1),
    ('Project', p.project_title, 2),
    ('Contract value', '₱' || to_char(p.contract_value, 'FM999,999,999,999,990.00'), 3),
    ('Project Type', case p.project_type when 'SSP' then 'Single' when 'CP' then 'Collaborative' else 'Strategic' end, 4),
    ('VAT', trim_scale(p.vat_percent)::text || '%', 5),
    ('Withholding', trim_scale(p.withholding_percent)::text || '%', 6),
    ('Pool rate', trim_scale(p.pool_percent)::text || '%', 7),
    ('Date collected', to_char(p.collected_on, 'FMMon FMDD, YYYY'), 8),
    ('Date released', to_char(p.released_on, 'FMMon FMDD, YYYY'), 9),
    ('Note', p.note, 10)
  ) f (field, value, place)
  union all
  select d.value ->> 'name', trim_scale((d.value ->> 'percent')::numeric)::text || '%', 100 * d.ordinality::integer
    from jsonb_array_elements(p.departments) with ordinality d
  union all
  select (d.value ->> 'name') || ': ' || (q.value ->> 'label'),
         concat_ws(', ', trim_scale((q.value ->> 'percent')::numeric)::text || '%',
                   (select string_agg(n.value, ', ' order by n.ordinality)
                      from jsonb_array_elements_text(q.value -> 'names') with ordinality n)),
         100 * d.ordinality::integer + q.ordinality::integer
    from jsonb_array_elements(p.departments) with ordinality d
    cross join lateral jsonb_array_elements(d.value -> 'parts') with ordinality q;
$$;

-- Saves a computation: a new one when `p_id` is null, otherwise the changes to that one. Gives back its id.
create or replace function public.commission_save_computation(p_id uuid, p_values jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
  v_old commission_computations;
  v_new commission_computations;
  v_changes jsonb;
begin
  if not public._commission_full_view(v_actor) then
    raise exception 'Only a Super Admin, the Commission Management list or Finance access can save a Commission Computation.' using errcode = '42501';
  end if;

  if p_id is not null then
    select * into v_old from commission_computations where id = p_id and deleted_at is null for update;
    if not found then
      raise exception 'This Commission Computation was deleted. Save it as a new one.' using errcode = 'P0002';
    end if;
  end if;

  v_new := v_old;
  v_new.client_name := btrim(coalesce(p_values ->> 'clientName', ''));
  v_new.project_title := nullif(btrim(coalesce(p_values ->> 'projectTitle', '')), '');
  v_new.contract_value := round((p_values ->> 'contractValue')::numeric, 2);
  v_new.project_type := p_values ->> 'projectType';
  v_new.vat_percent := (p_values ->> 'vatPercent')::numeric;
  v_new.withholding_percent := (p_values ->> 'withholdingPercent')::numeric;
  v_new.pool_percent := (p_values ->> 'poolPercent')::numeric;
  v_new.departments := public._commission_computation_shares(p_values -> 'departments');
  v_new.collected_on := nullif(p_values ->> 'collectedOn', '')::date;
  v_new.released_on := nullif(p_values ->> 'releasedOn', '')::date;
  v_new.note := nullif(btrim(coalesce(p_values ->> 'note', '')), '');

  if v_new.client_name = '' then
    raise exception 'Give the client''s name.' using errcode = '22023';
  end if;
  if coalesce(v_new.contract_value, 0) <= 0 then
    raise exception 'Give the contract value.' using errcode = '22023';
  end if;
  if v_new.project_type is null or v_new.project_type not in ('SSP', 'CP', 'STRATEGIC') then
    raise exception 'Choose the Project Type.' using errcode = '22023';
  end if;
  if v_new.vat_percent is null or v_new.withholding_percent is null or v_new.pool_percent is null
     or v_new.vat_percent not between 0 and 100 or v_new.withholding_percent not between 0 and 100
     or v_new.pool_percent not between 0 and 100 then
    raise exception 'VAT, withholding and the pool rate go from 0 to 100.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into commission_computations (client_name, project_title, contract_value, project_type, vat_percent,
      withholding_percent, pool_percent, departments, collected_on, released_on, note, created_by)
    values (v_new.client_name, v_new.project_title, v_new.contract_value, v_new.project_type, v_new.vat_percent,
      v_new.withholding_percent, v_new.pool_percent, v_new.departments, v_new.collected_on, v_new.released_on, v_new.note, v_actor)
    returning * into v_new;
    insert into commission_computation_events (computation_id, action, actor_id) values (v_new.id, 'created', v_actor);
    return v_new.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('field', coalesce(o.field, n.field), 'old', o.value, 'new', n.value)
                            order by coalesce(n.place, o.place)), '[]'::jsonb)
    into v_changes
    from public._commission_computation_facts(v_old) o
    full join public._commission_computation_facts(v_new) n on n.field = o.field
   where o.value is distinct from n.value;
  if v_changes = '[]'::jsonb then
    return p_id;
  end if;

  update commission_computations
     set client_name = v_new.client_name, project_title = v_new.project_title, contract_value = v_new.contract_value,
         project_type = v_new.project_type, vat_percent = v_new.vat_percent, withholding_percent = v_new.withholding_percent,
         pool_percent = v_new.pool_percent, departments = v_new.departments, collected_on = v_new.collected_on,
         released_on = v_new.released_on, note = v_new.note, updated_by = v_actor, updated_at = now()
   where id = p_id;
  insert into commission_computation_events (computation_id, action, changes, actor_id)
  values (p_id, 'changed', v_changes, v_actor);
  return p_id;
end;
$$;

create or replace function public.commission_delete_computation(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.get_employee_id();
begin
  if not public._commission_full_view(v_actor) then
    raise exception 'Only a Super Admin, the Commission Management list or Finance access can delete a Commission Computation.' using errcode = '42501';
  end if;
  update commission_computations set deleted_by = v_actor, deleted_at = now() where id = p_id and deleted_at is null;
  if not found then
    raise exception 'This Commission Computation is already deleted.' using errcode = 'P0002';
  end if;
  insert into commission_computation_events (computation_id, action, actor_id) values (p_id, 'deleted', v_actor);
end;
$$;

revoke all on function public._commission_computation_shares(jsonb) from public, anon, authenticated;
revoke all on function public._commission_computation_facts(public.commission_computations) from public, anon, authenticated;
revoke all on function public.commission_save_computation(uuid, jsonb) from public, anon;
revoke all on function public.commission_delete_computation(uuid) from public, anon;
grant execute on function public.commission_save_computation(uuid, jsonb) to authenticated;
grant execute on function public.commission_delete_computation(uuid) to authenticated;

-- The printed Commission Computation Sheet takes its code and revision from the Forms list (#1843).
insert into public.company_forms (print_key, name, code, department)
values ('commissionComputation', 'Commission Computation Sheet', null, 'Finance & Accounting')
on conflict (print_key) do nothing;
