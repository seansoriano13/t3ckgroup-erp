-- #1993 (spec #1989): "Suggest a number" in the S0 Evaluation.
--
--   Who suggests  someone who is sent the figure (costing_column_tiers) and may NOT change it.
--   Who answers   the figure's owner: anyone who is sent it and may change it (costing_column_bands, the
--                 rule an ordinary edit is held to). "Use it" writes through costing_set_money, or the
--                 matrix's own update for a typed total, as that person, so the band trigger, the derive
--                 triggers and the history are the ordinary edit's.
--   Read          by the tiers that read the figure, its file too.
--   Changes       nothing until it is used.
--   Ends          used, kept, or closed: another one on the figure was used, the evaluation was decided
--                 (Go or No-go; Revise sends it back to be worked on), or the row was removed.
--   History       a line in costing_events on the figure's column (ADR 0061), so costing_history masks it.
--   Notices       name the figure and the person, never an amount or the reason.
--
-- Idempotent.

create table if not exists public.costing_suggestions (
  id           uuid not null default gen_random_uuid(),
  matrix_id    uuid not null references public.costing_matrices (id) on delete cascade,
  table_name   text not null,
  row_id       uuid not null,
  column_name  text not null,
  amount       numeric(18,2) not null,
  was          numeric(18,2),
  reason       text not null,
  file_path    text,
  file_name    text,
  suggested_by uuid references public.employees (id) on delete set null,
  suggested_at timestamptz not null default now(),
  state        text not null default 'open',
  answered_by  uuid references public.employees (id) on delete set null,
  answered_at  timestamptz,

  constraint costing_suggestions_pkey primary key (id),
  constraint costing_suggestions_figure_chk check (
    (table_name = 'costing_component_costs' and column_name in ('acquire_unit', 'final_acquire_unit'))
    or (table_name = 'costing_cost_rows' and column_name in ('acquire_unit', 'final_acquire_unit'))
    or (table_name = 'costing_matrix_money' and column_name = 'marketing')
    or (table_name = 'costing_tender_line_prices' and column_name in ('abc_unit', 'final_offer_unit'))
    or (table_name = 'costing_matrices' and column_name in ('abc_total', 'offer_total'))
  ),
  constraint costing_suggestions_amount_chk check (amount >= 0),
  constraint costing_suggestions_reason_chk check (length(btrim(reason)) between 1 and 500),
  constraint costing_suggestions_file_chk check ((file_path is null) = (file_name is null)),
  constraint costing_suggestions_state_chk check (state in ('open', 'used', 'kept', 'closed'))
);

create index if not exists costing_suggestions_matrix_idx on public.costing_suggestions (matrix_id);
create index if not exists costing_suggestions_row_idx on public.costing_suggestions (row_id);

comment on table public.costing_suggestions is
  '#1993: a number somebody who may not change a figure suggests for it. The figure changes only when its owner uses it.';

-- Read --------------------------------------------------------------------------------------------

alter table public.costing_suggestions enable row level security;

drop policy if exists costing_suggestions_read on public.costing_suggestions;
create policy costing_suggestions_read on public.costing_suggestions
  for select to authenticated
  using (public.costing_guess_ok_readable(matrix_id, table_name, column_name));

revoke all on public.costing_suggestions from public, anon, authenticated;
grant select on public.costing_suggestions to authenticated;

-- Helpers -----------------------------------------------------------------------------------------

-- The figure as it stands: its matrix, the amount the screen shows, and what to call it. The matrix is
-- locked first, as a Bid Decision does (ADR 0013), then the amount's own row, so neither moves under the caller.
create or replace function public._costing_suggestion_figure(
  p_table text,
  p_row uuid,
  p_column text,
  out matrix_id uuid,
  out amount numeric,
  out label text,
  out quantity numeric,
  out abc_pct numeric,
  out final_unit numeric
)
language plpgsql
security definer
set search_path = public
as $$
begin
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  quantity := 1;
  if p_table = 'costing_component_costs' and p_column in ('acquire_unit', 'final_acquire_unit') then
    select l.matrix_id,
           case p_column when 'acquire_unit' then 'Acquire' else 'Final Acquire' end
             || ' of ' || coalesce(nullif(btrim(concat_ws(' ', c.brand, c.name)), ''), 'a part')
      into matrix_id, label
      from public.costing_components c
      join public.costing_tender_lines l on l.id = c.tender_line_id
     where c.id = p_row;
    perform 1 from public.costing_matrices m where m.id = matrix_id for update;
    select case p_column when 'acquire_unit' then k.acquire_unit else k.final_acquire_unit end
      into amount
      from public.costing_component_costs k where k.component_id = p_row
       for update;
  elsif p_table = 'costing_cost_rows' and p_column in ('acquire_unit', 'final_acquire_unit') then
    -- An Other costs row is read as its amount: the unit cost times the quantity.
    perform 1 from public.costing_matrices m
      where m.id = (select r.matrix_id from public.costing_cost_rows r where r.id = p_row) for update;
    select r.matrix_id, r.quantity, r.abc_pct, r.final_acquire_unit,
           round(case p_column when 'acquire_unit' then r.acquire_unit else r.final_acquire_unit end * r.quantity, 2),
           'the amount of ' || coalesce(nullif(btrim(r.description), ''), 'an other cost')
      into matrix_id, quantity, abc_pct, final_unit, amount, label
      from public.costing_cost_rows r where r.id = p_row
       for update;
  elsif p_table = 'costing_matrix_money' and p_column = 'marketing' then
    select m.id, 'Marketing' into matrix_id, label
      from public.costing_matrices m where m.id = p_row
       for update;
    select y.marketing into amount from public.costing_matrix_money y where y.matrix_id = p_row
       for update;
  elsif p_table = 'costing_tender_line_prices' and p_column in ('abc_unit', 'final_offer_unit') then
    select l.matrix_id,
           case p_column when 'abc_unit' then 'ABC' else 'Final Offer' end
             || ' of ' || coalesce(nullif(btrim(split_part(l.tender_specification, E'\n', 1)), ''), 'a line')
      into matrix_id, label
      from public.costing_tender_lines l where l.id = p_row;
    perform 1 from public.costing_matrices m where m.id = matrix_id for update;
    select case p_column when 'abc_unit' then p.abc_unit else p.final_offer_unit end
      into amount
      from public.costing_tender_line_prices p where p.tender_line_id = p_row
       for update;
  elsif p_table = 'costing_matrices' and p_column in ('abc_total', 'offer_total') then
    select m.id,
           case p_column when 'abc_total' then m.abc_total else m.offer_total end,
           case p_column when 'abc_total' then 'the ABC total' else 'the Final Offer total' end
      into matrix_id, amount, label
      from public.costing_matrices m where m.id = p_row
       for update;
  else
    raise exception 'costing_suggest: that figure takes no suggestion' using errcode = '22023';
  end if;
  if matrix_id is null then
    raise exception 'costing_suggest: the figure was not found' using errcode = '22023';
  end if;
end;
$$;

-- May the caller change the figure? The bands an ordinary edit of it is held to. An Other costs
-- amount is typed as the row's Acquire.
create or replace function public._costing_suggestion_owner(p_opportunity_id uuid, p_table text, p_column text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (
    select 1
      from public.costing_column_bands b
     cross join lateral unnest(b.bands) as band
     where b.table_name = p_table
       and b.column_name = case when p_table = 'costing_cost_rows' then 'acquire_unit' else p_column end
       and public.costing_in_band(p_opportunity_id, band)
  )
$$;

-- Go or No-go. Revise sends the evaluation back to be worked on, so it still takes suggestions.
create or replace function public._costing_suggestion_decided(p_matrix_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  select exists (
    select 1 from public.costing_bid_decisions d
     where d.matrix_id = p_matrix_id and d.cleared_at is null and d.verdict in ('go', 'no_go')
  )
$$;

-- Who is told of a new suggestion: the people named for the figure's bands. With nobody named for
-- Purchasing's figure, everyone with Purchasing access.
create or replace function public._costing_suggestion_owners(p_matrix_id uuid, p_table text, p_row uuid, p_column text)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  with bands as (
    select distinct band
      from public.costing_column_bands b
     cross join lateral unnest(b.bands) as band
     where b.table_name = p_table
       and b.column_name = case when p_table = 'costing_cost_rows' then 'acquire_unit' else p_column end
  ),
  named as (
    select coalesce(m.sales_incharge_id, o.deal_owner_id, m.created_by) as who
      from public.costing_matrices m
      left join public.sales_opportunities o on o.id = m.opportunity_id
     where m.id = p_matrix_id and exists (select 1 from bands where band = 'sales')
    union
    select coalesce(c.purchasing_incharge_id, m.purchasing_incharge_id)
      from public.costing_matrices m
      left join public.costing_components c on p_table = 'costing_component_costs' and c.id = p_row
     where m.id = p_matrix_id and exists (select 1 from bands where band = 'purchasing')
    union
    select l.employee_id from public.costing_signer_lists l
     where l.list_key = 'final_acquire' and exists (select 1 from bands where band = 'management')
  ),
  live as (
    select e.id from named n join public.employees e on e.id = n.who where e.is_deleted is not true
  )
  select id from live
  union
  select h.employee_id from public._access_held h
   where h.right_key = 'purchasing' and h.level = 'full'
     and not exists (select 1 from live)
     and exists (select 1 from bands where band = 'purchasing')
$$;

-- An open suggestion, locked, that the caller may answer. The matrix is locked before it, the order a Bid
-- Decision takes them in when it closes the open ones.
create or replace function public._costing_suggestion_to_answer(p_id uuid)
returns public.costing_suggestions
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.costing_suggestions;
begin
  -- EXECUTE is revoked from anon and authenticated below (caller = other definers).
  if public.get_employee_id() is null then
    raise exception 'costing_suggest: sign in first' using errcode = '42501';
  end if;
  perform 1 from public.costing_matrices m
    where m.id = (select x.matrix_id from public.costing_suggestions x where x.id = p_id) for update;
  select * into s from public.costing_suggestions where id = p_id for update;
  if not found or not public.costing_guess_ok_readable(s.matrix_id, s.table_name, s.column_name)
     or not public._costing_suggestion_owner(public.costing_matrix_opp(s.matrix_id), s.table_name, s.column_name) then
    raise exception 'costing_suggest: only someone who may change this figure can answer a suggestion for it' using errcode = '42501';
  end if;
  if s.state <> 'open' then
    raise exception 'costing_suggest: this suggestion is already answered or closed' using errcode = '22023';
  end if;
  return s;
end;
$$;

-- The history line, on the figure's own column so costing_history masks it like the figure.
create or replace function public._costing_suggestion_event(
  p_suggestion public.costing_suggestions,
  p_actor uuid,
  p_said text,
  p_old numeric,
  p_new numeric
)
returns void
language sql
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  insert into public.costing_events (matrix_id, actor_id, kind, detail)
  values (p_suggestion.matrix_id, p_actor, 'changed', jsonb_build_object(
    'table', p_suggestion.table_name, 'row', p_suggestion.row_id, 'column', p_suggestion.column_name,
    'old', p_old, 'new', p_new, 'said', p_said, 'reason', p_suggestion.reason,
    'suggestion', p_suggestion.id, 'suggested_by', p_suggestion.suggested_by,
    'suggested_by_name', (select e.name from public.employees e where e.id = p_suggestion.suggested_by)
  ))
$$;

-- Closes open suggestions without an answer and tells whoever made them.
create or replace function public._costing_suggestions_close(p_ids uuid[], p_actor uuid, p_why text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.costing_suggestions;
begin
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = other definers).
  for s in
    update public.costing_suggestions
       set state = 'closed', answered_by = p_actor, answered_at = now()
     where id = any (p_ids) and state = 'open'
    returning *
  loop
    perform public._costing_suggestion_event(s, p_actor, 'A suggestion closed: ' || p_why, s.was, s.amount);
    if s.suggested_by is not null and s.suggested_by is distinct from p_actor then
      insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
      values (s.suggested_by, p_actor, 'COSTING_SUGGESTION_ANSWERED', 'Your suggested number was closed',
              p_why || '. Open the S0 Evaluation to look.', public.costing_matrix_opp(s.matrix_id)::text);
    end if;
  end loop;
end;
$$;

-- Suggest -----------------------------------------------------------------------------------------

create or replace function public.costing_suggest(
  p_table text,
  p_row uuid,
  p_column text,
  p_amount numeric,
  p_reason text,
  p_file_path text default null,
  p_file_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_who    uuid := public.get_employee_id();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_path   text := nullif(btrim(coalesce(p_file_path, '')), '');
  v_amount numeric := round(p_amount, 2);
  v_figure record;
  v_opp    uuid;
  s        public.costing_suggestions;
begin
  if v_who is null then
    raise exception 'costing_suggest: sign in first' using errcode = '42501';
  end if;
  select * into v_figure from public._costing_suggestion_figure(p_table, p_row, p_column);
  v_opp := public.costing_matrix_opp(v_figure.matrix_id);
  if not public.costing_guess_ok_readable(v_figure.matrix_id, p_table, p_column) then
    raise exception 'costing_suggest: only someone who can see this figure can suggest a number for it' using errcode = '42501';
  end if;
  if public._costing_suggestion_owner(v_opp, p_table, p_column) then
    raise exception 'costing_suggest: you can change this figure yourself' using errcode = '42501';
  end if;
  if public._costing_suggestion_decided(v_figure.matrix_id) then
    raise exception 'costing_suggest: this evaluation is decided, so it takes no suggestion' using errcode = '22023';
  end if;
  if v_amount is null or v_amount < 0 then
    raise exception 'costing_suggest: type a number, 0 or more' using errcode = '22023';
  end if;
  if v_amount = v_figure.amount then
    raise exception 'costing_suggest: that is already the figure' using errcode = '22023';
  end if;
  if length(v_reason) not between 1 and 500 then
    raise exception 'costing_suggest: write why, in up to 500 characters' using errcode = '22023';
  end if;
  if v_path is not null and (
    split_part(v_path, '/', 1) <> v_who::text
    or not exists (select 1 from storage.objects o where o.bucket_id = 'costing-suggestion-files' and o.name = v_path)
    or exists (select 1 from public.costing_suggestions x where x.file_path = v_path)
  ) then
    raise exception 'costing_suggest: that file was not uploaded for this suggestion' using errcode = '22023';
  end if;

  insert into public.costing_suggestions (matrix_id, table_name, row_id, column_name, amount, was, reason, file_path, file_name, suggested_by)
  values (v_figure.matrix_id, p_table, p_row, p_column, v_amount, v_figure.amount, v_reason, v_path,
          case when v_path is null then null else coalesce(nullif(btrim(coalesce(p_file_name, '')), ''), 'file') end, v_who)
  returning * into s;

  perform public._costing_suggestion_event(s, v_who, 'Suggested a number', v_figure.amount, v_amount);
  insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
  select o.who, v_who, 'COSTING_SUGGESTION', 'A number is suggested',
         coalesce((select e.name from public.employees e where e.id = v_who), 'Someone')
           || ' suggests a number for ' || v_figure.label || '. Open the S0 Evaluation to compare.',
         v_opp::text
    from public._costing_suggestion_owners(v_figure.matrix_id, p_table, p_row, p_column) as o(who)
   where o.who <> v_who;
  return s.id;
end;
$$;

-- Use it ------------------------------------------------------------------------------------------

create or replace function public.costing_suggestion_use(p_id uuid, p_seen numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_who    uuid := public.get_employee_id();
  v_figure record;
  v_opp    uuid;
  v_patch  jsonb;
  v_others uuid[];
  s        public.costing_suggestions;
begin
  s := public._costing_suggestion_to_answer(p_id);
  select * into v_figure from public._costing_suggestion_figure(s.table_name, s.row_id, s.column_name);
  v_opp := public.costing_matrix_opp(s.matrix_id);
  -- The person answered what they saw. A percent row's screen figure may differ by a centavo a unit.
  if (v_figure.amount is null) <> (p_seen is null)
     or abs(v_figure.amount - p_seen) > greatest(v_figure.quantity, 1) * 0.01 then
    raise exception 'costing_suggest: the figure has changed. Look at it again' using errcode = '22023';
  end if;

  update public.costing_suggestions set state = 'used', answered_by = v_who, answered_at = now() where id = s.id;

  -- The write an ordinary edit makes, as this person.
  if s.table_name = 'costing_matrices' then
    execute format('update public.costing_matrices set %I = $1 where id = $2', s.column_name) using s.amount, s.row_id;
  elsif s.table_name = 'costing_cost_rows' then
    -- Typing the amount makes the row one lot of it: the percent, the quantity and a typed-over cost give way.
    v_patch := jsonb_build_object('acquire_unit', s.amount);
    if v_figure.abc_pct is not null then
      v_patch := v_patch || jsonb_build_object('abc_pct', null);
    end if;
    if v_figure.quantity is distinct from 1 then
      v_patch := v_patch || jsonb_build_object('quantity', 1);
    end if;
    if v_figure.final_unit is not null
       and public.costing_guess_ok_readable(s.matrix_id, s.table_name, 'final_acquire_unit') then
      v_patch := v_patch || jsonb_build_object('final_acquire_unit', null);
    end if;
    perform public.costing_set_money(s.table_name, s.row_id, v_patch);
  else
    perform public.costing_set_money(s.table_name, s.row_id, jsonb_build_object(s.column_name, s.amount));
  end if;

  perform public._costing_suggestion_event(s, v_who, 'Used a suggested number', v_figure.amount, s.amount);
  if s.suggested_by is not null and s.suggested_by <> v_who then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    values (s.suggested_by, v_who, 'COSTING_SUGGESTION_ANSWERED', 'Your suggested number was used',
            coalesce((select e.name from public.employees e where e.id = v_who), 'Someone')
              || ' used your number for ' || v_figure.label || '.', v_opp::text);
  end if;

  -- An Other costs row has one amount on screen, whichever column it came from.
  select array_agg(x.id) into v_others
    from public.costing_suggestions x
   where x.state = 'open' and x.table_name = s.table_name and x.row_id = s.row_id
     and (x.column_name = s.column_name or s.table_name = 'costing_cost_rows');
  perform public._costing_suggestions_close(v_others, v_who, 'Another number was used for this figure');
end;
$$;

-- Keep mine ---------------------------------------------------------------------------------------

create or replace function public.costing_suggestion_keep(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_who    uuid := public.get_employee_id();
  v_figure record;
  s        public.costing_suggestions;
begin
  s := public._costing_suggestion_to_answer(p_id);
  select * into v_figure from public._costing_suggestion_figure(s.table_name, s.row_id, s.column_name);

  update public.costing_suggestions set state = 'kept', answered_by = v_who, answered_at = now() where id = s.id;
  perform public._costing_suggestion_event(s, v_who, 'Kept their own number over a suggested one', v_figure.amount, v_figure.amount);
  if s.suggested_by is not null and s.suggested_by <> v_who then
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    values (s.suggested_by, v_who, 'COSTING_SUGGESTION_ANSWERED', 'Your suggested number was not used',
            coalesce((select e.name from public.employees e where e.id = v_who), 'Someone')
              || ' kept their own number for ' || v_figure.label || '.',
            public.costing_matrix_opp(s.matrix_id)::text);
  end if;
end;
$$;

-- A decided evaluation, and a removed row, close what is open --------------------------------------

create or replace function public.costing_suggestions_close_decided()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.cleared_at is null and new.verdict in ('go', 'no_go') then
    perform public._costing_suggestions_close(
      (select array_agg(x.id) from public.costing_suggestions x where x.matrix_id = new.matrix_id and x.state = 'open'),
      new.decided_by, 'The S0 Evaluation was decided');
  end if;
  return null;
end;
$$;

drop trigger if exists costing_suggestions_close_decided on public.costing_bid_decisions;
create trigger costing_suggestions_close_decided after insert on public.costing_bid_decisions
  for each row execute function public.costing_suggestions_close_decided();

create or replace function public.costing_suggestions_close_removed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- When the whole evaluation goes, its suggestions go with it and there is nobody left to tell.
  perform public._costing_suggestions_close(
    (select array_agg(x.id)
       from public.costing_suggestions x
       join public.costing_matrices m on m.id = x.matrix_id
      where x.row_id = old.id and x.table_name = tg_argv[0] and x.state = 'open'),
    public.get_employee_id(), 'Its row was removed');
  return null;
end;
$$;

drop trigger if exists costing_suggestions_close_removed on public.costing_components;
create trigger costing_suggestions_close_removed after delete on public.costing_components
  for each row execute function public.costing_suggestions_close_removed('costing_component_costs');
drop trigger if exists costing_suggestions_close_removed on public.costing_cost_rows;
create trigger costing_suggestions_close_removed after delete on public.costing_cost_rows
  for each row execute function public.costing_suggestions_close_removed('costing_cost_rows');
drop trigger if exists costing_suggestions_close_removed on public.costing_tender_lines;
create trigger costing_suggestions_close_removed after delete on public.costing_tender_lines
  for each row execute function public.costing_suggestions_close_removed('costing_tender_line_prices');

-- Files -------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('costing-suggestion-files', 'costing-suggestion-files', false, 20971520,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'text/csv'])
on conflict (id) do nothing;

-- A file goes under the uploader's own id: `<employee id>/<uuid>-<name>`.
drop policy if exists costing_suggestion_files_insert on storage.objects;
create policy costing_suggestion_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'costing-suggestion-files' and split_part(name, '/', 1) = public.get_employee_id()::text);

-- Read with the suggestion it is on, so by those who are sent its figure; the uploader, only until it is on one.
drop policy if exists costing_suggestion_files_select on storage.objects;
create policy costing_suggestion_files_select on storage.objects for select to authenticated
  using (
    bucket_id = 'costing-suggestion-files'
    and (
      exists (select 1 from public.costing_suggestions s where s.file_path = name)
      or (split_part(name, '/', 1) = public.get_employee_id()::text and owner_id = (select auth.uid())::text)
    )
  );

-- Grants ------------------------------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    '_costing_suggestion_figure(text, uuid, text)', '_costing_suggestion_owner(uuid, text, text)',
    '_costing_suggestion_decided(uuid)', '_costing_suggestion_owners(uuid, text, uuid, text)',
    '_costing_suggestion_to_answer(uuid)',
    '_costing_suggestion_event(public.costing_suggestions, uuid, text, numeric, numeric)',
    '_costing_suggestions_close(uuid[], uuid, text)',
    'costing_suggestions_close_decided()', 'costing_suggestions_close_removed()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;

  foreach f in array array[
    'costing_suggest(text, uuid, text, numeric, text, text, text)',
    'costing_suggestion_use(uuid, numeric)', 'costing_suggestion_keep(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
