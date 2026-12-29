-- The supplier checks the papers before anything ships (#2007, spec #2002).
-- Purchasing picks facts and types our value; the supplier gets a link, types theirs, and only ever
-- hears Matches or Different. No login: the link's token is made here and only its hash is kept.
--   ipas_paper_checks         one per link (version) of an IPAS
--   ipas_paper_check_answers  one per fact per try; every try is kept
--   ipas_paper_check_limits   per-address brake for the public functions, no client access
-- Safe to run twice.

create table if not exists public.ipas_paper_checks (
  id uuid primary key default gen_random_uuid(),
  ipas_id uuid not null references public.ipas(id) on delete cascade,
  version integer not null,
  token_hash text not null unique,
  -- [{key, expected}]: what is asked, with our value as it was when the link was made.
  facts jsonb not null,
  state text not null default 'sent' check (state in ('sent', 'answered', 'cancelled')),
  tries_used integer not null default 0,
  expires_at timestamptz not null default now() + interval '14 days',
  created_by uuid references public.employees(id),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  cancelled_by uuid references public.employees(id),
  cancelled_at timestamptz,
  unique (ipas_id, version)
);
create unique index if not exists ipas_paper_checks_one_open
  on public.ipas_paper_checks (ipas_id) where state = 'sent';

create table if not exists public.ipas_paper_check_answers (
  id uuid primary key default gen_random_uuid(),
  check_id uuid not null references public.ipas_paper_checks(id) on delete cascade,
  ipas_id uuid not null references public.ipas(id) on delete cascade,
  try_no integer not null,
  fact_key text not null,
  their_value text not null,
  result text not null check (result in ('match', 'different')),
  correct_by text check (correct_by in ('us', 'supplier')),
  note text,
  set_by uuid references public.employees(id),
  set_at timestamptz,
  created_at timestamptz not null default now(),
  unique (check_id, try_no, fact_key)
);
create index if not exists ipas_paper_check_answers_ipas on public.ipas_paper_check_answers (ipas_id);

create table if not exists public.ipas_paper_check_limits (
  ip_address text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 0,
  wrong_count integer not null default 0
);

alter table public.ipas_paper_checks enable row level security;
alter table public.ipas_paper_check_answers enable row level security;
alter table public.ipas_paper_check_limits enable row level security;

revoke all on table public.ipas_paper_checks from public, anon, authenticated;
revoke all on table public.ipas_paper_check_answers from public, anon, authenticated;
revoke all on table public.ipas_paper_check_limits from public, anon, authenticated;

-- Every column but token_hash.
grant select (id, ipas_id, version, facts, state, tries_used, expires_at, created_by, created_at,
              answered_at, cancelled_by, cancelled_at)
  on public.ipas_paper_checks to authenticated;
grant select on table public.ipas_paper_check_answers to authenticated;

drop policy if exists ipas_paper_checks_read on public.ipas_paper_checks;
create policy ipas_paper_checks_read on public.ipas_paper_checks
  for select to authenticated using (public.ipas_can_read());
drop policy if exists ipas_paper_check_answers_read on public.ipas_paper_check_answers;
create policy ipas_paper_check_answers_read on public.ipas_paper_check_answers
  for select to authenticated using (public.ipas_can_read());

-- Words and comparing -----------------------------------------------------------

-- What a fact is called, to the supplier and in the history. A product line is only its number.
create or replace function public._ipas_paper_fact_label(p_key text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_key = 'consignee_name' then 'Consignee name'
    when p_key = 'consignee_address' then 'Consignee address'
    when p_key ~ '^product:[1-9][0-9]{0,2}$' then 'Product ' || split_part(p_key, ':', 2)
    when p_key ~ '^quantity:[1-9][0-9]{0,2}$' then 'Quantity of product ' || split_part(p_key, ':', 2)
    when p_key = 'weight' then 'Total weight (kg)'
    when p_key = 'invoice_no' then 'Invoice number'
    when p_key = 'packing_list_no' then 'Packing list number'
    when p_key = 'waybill_no' then 'Bill of lading or waybill number'
  end;
$$;

-- Case, spacing, punctuation and number formatting don't count (1,000.0 = 1000). A decimal
-- point does: 1.5 is not 15.
create or replace function public._ipas_paper_norm(p_key text, p_value text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v text := regexp_replace(lower(btrim(coalesce(p_value, ''))), '([0-9]),(?=[0-9]{3}([^0-9]|$))', '\1', 'g');
  v_number text;
begin
  if p_key = 'weight' or p_key like 'quantity:%' then
    v_number := regexp_replace(v, '\s', '', 'g');
    v_number := regexp_replace(
      v_number,
      case when p_key = 'weight' then '(kgs?|kilos?|kilograms?)\.?$' else '(pcs?|pieces?|units?|sets?|ea)\.?$' end,
      '');
    if v_number ~ '^([0-9]+(\.[0-9]*)?|\.[0-9]+)$' then
      return trim_scale(v_number::numeric)::text;
    end if;
  end if;
  -- A trailing ".0" is formatting.
  v := regexp_replace(v, '([0-9])\.0+(?![0-9])', '\1', 'g');
  -- A dot stays only between two digits.
  v := regexp_replace(v, '\.(?![0-9])', '', 'g');
  v := regexp_replace(v, '(^|[^0-9])\.', '\1', 'g');
  return regexp_replace(v, '[^[:alnum:].]+', '', 'g');
end;
$$;

-- The public side ----------------------------------------------------------------

-- Every outsider call starts here: count it, then find the link. It returns and never raises, so
-- the count is kept. 60 calls and 10 unknown tokens a minute per address. The open link's row
-- comes back locked. Unknown, used, expired, cancelled and closed IPAS are all one answer.
create or replace function public._ipas_paper_gate(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
-- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = supplier_paper_check_open and _submit).
declare
  v_ip text := public._accreditation_client_ip();
  v_limit public.ipas_paper_check_limits;
  v_check public.ipas_paper_checks;
begin
  insert into ipas_paper_check_limits (ip_address) values (v_ip) on conflict (ip_address) do nothing;
  select * into v_limit from ipas_paper_check_limits where ip_address = v_ip for update;
  if v_limit.window_start < now() - interval '1 minute' then
    v_limit.window_start := now();
    v_limit.request_count := 0;
    v_limit.wrong_count := 0;
  end if;
  if v_limit.request_count >= 60 or v_limit.wrong_count >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  select * into v_check from ipas_paper_checks
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     for update;

  update ipas_paper_check_limits
     set window_start = v_limit.window_start,
         request_count = v_limit.request_count + 1,
         wrong_count = v_limit.wrong_count + case when v_check.id is null then 1 else 0 end
   where ip_address = v_ip;

  if v_check.id is null or v_check.state <> 'sent' or v_check.expires_at <= now()
     or not exists (select 1 from ipas where id = v_check.ipas_id and state = 'open') then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  return jsonb_build_object('ok', true, 'check_id', v_check.id);
end;
$$;

-- The fact names with the last try's Matches / Different. Never a value.
create or replace function public._ipas_paper_public_facts(p_check_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- No caller check by design: EXECUTE is revoked from anon and authenticated below (caller = supplier_paper_check_open and _submit).
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', f.fact ->> 'key',
           'label', public._ipas_paper_fact_label(f.fact ->> 'key'),
           'result', a.result) order by f.ord), '[]'::jsonb)
    from ipas_paper_checks c
    cross join lateral jsonb_array_elements(c.facts) with ordinality as f(fact, ord)
    left join ipas_paper_check_answers a
      on a.check_id = c.id and a.try_no = c.tries_used and a.fact_key = f.fact ->> 'key'
   where c.id = p_check_id;
$$;

create or replace function public.supplier_paper_check_open(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gate jsonb := public._ipas_paper_gate(p_token);
  v_id uuid := (v_gate ->> 'check_id')::uuid;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  return (
    select jsonb_build_object(
             'ok', true,
             'company', coalesce(nullif(btrim(i.entity_override), ''), public._ipas_odoo_value(i.odoo_copy, 'entity'), 'T3CKGROUP'),
             'po_number', i.po_number,
             'tries_left', 3 - c.tries_used,
             'facts', public._ipas_paper_public_facts(c.id))
      from ipas_paper_checks c
      join ipas i on i.id = c.ipas_id
     where c.id = v_id);
end;
$$;

create or replace function public.supplier_paper_check_submit(p_token text, p_answers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gate jsonb := public._ipas_paper_gate(p_token);
  v_check public.ipas_paper_checks;
  v_ipas public.ipas;
  v_try integer;
  v_total integer;
  v_different integer;
  v_done boolean;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  select * into v_check from ipas_paper_checks where id = (v_gate ->> 'check_id')::uuid;

  -- A blank or oversized box uses up no try.
  if jsonb_typeof(p_answers) is distinct from 'object' or exists (
    select 1 from jsonb_array_elements(v_check.facts) f
     where btrim(coalesce(p_answers ->> (f ->> 'key'), '')) = ''
        or length(p_answers ->> (f ->> 'key')) > 500
  ) then
    return jsonb_build_object('ok', false, 'reason', 'incomplete');
  end if;

  v_try := v_check.tries_used + 1;
  insert into ipas_paper_check_answers (check_id, ipas_id, try_no, fact_key, their_value, result)
  select v_check.id, v_check.ipas_id, v_try, f ->> 'key', btrim(p_answers ->> (f ->> 'key')),
         case when public._ipas_paper_norm(f ->> 'key', p_answers ->> (f ->> 'key'))
                 = public._ipas_paper_norm(f ->> 'key', f ->> 'expected')
              then 'match' else 'different' end
    from jsonb_array_elements(v_check.facts) f;

  select count(*), count(*) filter (where result = 'different') into v_total, v_different
    from ipas_paper_check_answers where check_id = v_check.id and try_no = v_try;
  v_done := v_different = 0 or v_try >= 3;

  update ipas_paper_checks
     set tries_used = v_try, answered_at = now(), state = case when v_done then 'answered' else 'sent' end
   where id = v_check.id;

  perform public._ipas_write_event(v_check.ipas_id, null, 'paper_check_answered',
    jsonb_build_object('version', v_check.version, 'try', v_try, 'total', v_total, 'different', v_different));

  select * into v_ipas from ipas where id = v_check.ipas_id;
  perform public._ipas_account_notify(
    v_ipas, array[v_check.created_by], null, 'IPAS_PAPERS_ANSWERED', 'The supplier checked the papers',
    case when v_different = 0 then 'everything matches.'
         else v_different || ' of ' || v_total || case when v_different = 1 then ' is different.' else ' are different.' end end);

  return jsonb_build_object(
    'ok', true,
    'done', v_done,
    'tries_left', case when v_done then 0 else 3 - v_try end,
    'facts', public._ipas_paper_public_facts(v_check.id));
end;
$$;

-- Purchasing ----------------------------------------------------------------------

-- A new link ends the open one. The token is returned this once.
create or replace function public.ipas_paper_check_create(p_ipas_id uuid, p_facts jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_purchasing_writer('ipas_paper_check_create');
  v_ipas public.ipas := public._ipas_lock_open('ipas_paper_check_create', p_ipas_id);
  v_facts jsonb;
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_row public.ipas_paper_checks;
  v_old public.ipas_paper_checks;
begin
  if jsonb_typeof(p_facts) is distinct from 'array' or jsonb_array_length(p_facts) = 0 then
    raise exception 'ipas_paper_check_create: pick at least one thing to ask' using errcode = '22023';
  end if;
  if jsonb_array_length(p_facts) > 100 then
    raise exception 'ipas_paper_check_create: ask 100 things at most' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_facts) f
     where public._ipas_paper_fact_label(f ->> 'key') is null
        or public._ipas_paper_norm(f ->> 'key', f ->> 'expected') = ''
        or length(f ->> 'expected') > 500
  ) then
    raise exception 'ipas_paper_check_create: type our value for every thing you ask' using errcode = '22023';
  end if;
  if (select count(distinct f ->> 'key') from jsonb_array_elements(p_facts) f) <> jsonb_array_length(p_facts) then
    raise exception 'ipas_paper_check_create: the same thing is asked twice' using errcode = '22023';
  end if;
  select jsonb_agg(jsonb_build_object('key', f.fact ->> 'key', 'expected', btrim(f.fact ->> 'expected')) order by f.ord)
    into v_facts
    from jsonb_array_elements(p_facts) with ordinality as f(fact, ord);

  update ipas_paper_checks set state = 'cancelled', cancelled_by = v_actor, cancelled_at = now()
   where ipas_id = p_ipas_id and state = 'sent'
   returning * into v_old;
  if v_old.id is not null and v_old.expires_at > now() then
    perform public._ipas_write_event(p_ipas_id, v_actor, 'paper_check_cancelled',
      jsonb_build_object('version', v_old.version, 'replaced', true));
  end if;

  insert into ipas_paper_checks (ipas_id, version, token_hash, facts, created_by)
  values (
    p_ipas_id,
    (select coalesce(max(version), 0) + 1 from ipas_paper_checks where ipas_id = p_ipas_id),
    encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
    v_facts,
    v_actor)
  returning * into v_row;

  perform public._ipas_write_event(p_ipas_id, v_actor, 'paper_check_sent', jsonb_build_object(
    'version', v_row.version,
    'facts', (select jsonb_agg(public._ipas_paper_fact_label(f ->> 'key')) from jsonb_array_elements(v_facts) f)));

  return jsonb_build_object('check_id', v_row.id, 'token', v_token, 'expires_at', v_row.expires_at);
end;
$$;

create or replace function public.ipas_paper_check_cancel(p_check_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_purchasing_writer('ipas_paper_check_cancel');
  v_row public.ipas_paper_checks;
begin
  select * into v_row from ipas_paper_checks where id = p_check_id;
  if v_row.id is null then
    raise exception 'ipas_paper_check_cancel: no such link' using errcode = '22023';
  end if;
  perform public._ipas_lock_open('ipas_paper_check_cancel', v_row.ipas_id);
  update ipas_paper_checks set state = 'cancelled', cancelled_by = v_actor, cancelled_at = now()
   where id = p_check_id and state = 'sent' and expires_at > now();
  if not found then
    raise exception 'ipas_paper_check_cancel: this link is already closed' using errcode = '22023';
  end if;
  perform public._ipas_write_event(v_row.ipas_id, v_actor, 'paper_check_cancelled',
    jsonb_build_object('version', v_row.version));
end;
$$;

-- Who has to correct a Different answer, of the latest try.
create or replace function public.ipas_paper_check_set_correction(p_answer_id uuid, p_correct_by text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_purchasing_writer('ipas_paper_check_set_correction');
  v_row public.ipas_paper_check_answers;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_row from ipas_paper_check_answers where id = p_answer_id;
  if v_row.id is null then
    raise exception 'ipas_paper_check_set_correction: no such answer' using errcode = '22023';
  end if;
  perform public._ipas_lock_open('ipas_paper_check_set_correction', v_row.ipas_id);
  if p_correct_by is not null and p_correct_by not in ('us', 'supplier') then
    raise exception 'ipas_paper_check_set_correction: pick Us or The supplier' using errcode = '22023';
  end if;
  if length(v_note) > 500 then
    raise exception 'ipas_paper_check_set_correction: keep the note under 500 characters' using errcode = '22023';
  end if;
  if v_row.result <> 'different'
     or v_row.try_no <> (select tries_used from ipas_paper_checks where id = v_row.check_id) then
    raise exception 'ipas_paper_check_set_correction: only a Different answer of the latest try needs correcting' using errcode = '22023';
  end if;
  if v_row.correct_by is not distinct from p_correct_by and v_row.note is not distinct from v_note then
    return;
  end if;
  update ipas_paper_check_answers
     set correct_by = p_correct_by, note = v_note, set_by = v_actor, set_at = now()
   where id = p_answer_id;
  perform public._ipas_write_event(v_row.ipas_id, v_actor, 'paper_check_correction_set', jsonb_build_object(
    'label', public._ipas_paper_fact_label(v_row.fact_key),
    'from', v_row.correct_by, 'to', p_correct_by,
    'note_from', v_row.note, 'note', v_note));
end;
$$;

-- Who may call what ---------------------------------------------------------------

revoke all on function public._ipas_paper_fact_label(text) from public, anon, authenticated;
revoke all on function public._ipas_paper_norm(text, text) from public, anon, authenticated;
revoke all on function public._ipas_paper_gate(text) from public, anon, authenticated;
revoke all on function public._ipas_paper_public_facts(uuid) from public, anon, authenticated;
revoke all on function public.supplier_paper_check_open(text) from public;
revoke all on function public.supplier_paper_check_submit(text, jsonb) from public;
grant execute on function public.supplier_paper_check_open(text) to anon, authenticated;
grant execute on function public.supplier_paper_check_submit(text, jsonb) to anon, authenticated;
revoke all on function public.ipas_paper_check_create(uuid, jsonb) from public, anon;
revoke all on function public.ipas_paper_check_cancel(uuid) from public, anon;
revoke all on function public.ipas_paper_check_set_correction(uuid, text, text) from public, anon;
grant execute on function public.ipas_paper_check_create(uuid, jsonb) to authenticated;
grant execute on function public.ipas_paper_check_cancel(uuid) to authenticated;
grant execute on function public.ipas_paper_check_set_correction(uuid, text, text) to authenticated;
