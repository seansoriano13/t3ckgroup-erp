-- ==============================================================================
-- 20270120100000_1548_accreditation_invite_apply.sql
--
-- Supplier Accreditation, first slice (#1548, spec #1547, ADR 0062): Purchasing
-- sends an Accreditation Invite, the company opens its private link with no
-- login, fills in its details, uploads its papers to a private bucket and
-- submits.
--
--   accreditation_document_types  the editable paper list (screen: #1554)
--   accreditation_group_access    which role opens / reviews each group
--   accreditation_invites         the invite; its token is in a separate table
--   accreditation_invite_tokens   no client access, definer functions only
--   accreditations                one application per invite
--   accreditation_bank_details    group 2 data, apart so RLS can hide it
--   accreditation_papers          the papers this application is asked for
--   accreditation_paper_files     every uploaded version; a re-send keeps the old
--   accreditation_events          history
--   accreditation_rate_limits     per-address limit for the supplier page
--
-- Outsiders only ever call the accreditation_supplier_* functions with the
-- token. They never raise for a wrong token, so the rate limit counts it.
-- Every status move goes through _accreditation_move.
-- ==============================================================================

-- 1. Tables --------------------------------------------------------------------

create table if not exists public.accreditation_document_types (
  id uuid primary key default gen_random_uuid(),
  key text unique,
  label text not null check (btrim(label) <> '' and char_length(label) <= 200),
  group_no smallint not null check (group_no between 1 and 3),
  -- Which applicant kinds are asked for it, and which of those must send it.
  asked_of text[] not null default array['supplier', 'construction_supplier'],
  required_for text[] not null default '{}',
  expires boolean not null default false,
  -- Staff-only papers (CRIF) are never shown to the applicant and never block it.
  staff_only boolean not null default false,
  has_result boolean not null default false,
  sort integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint accreditation_document_types_required_chk check (required_for <@ asked_of),
  constraint accreditation_document_types_staff_chk check (not staff_only or required_for = '{}')
);

create table if not exists public.accreditation_group_access (
  group_no smallint not null check (group_no between 1 and 3),
  role text not null check (role in ('purchasing', 'finance')),
  can_open boolean not null default false,
  can_review boolean not null default false,
  primary key (group_no, role),
  constraint accreditation_group_access_review_chk check (can_open or not can_review)
);

create table if not exists public.accreditation_invites (
  id uuid primary key default gen_random_uuid(),
  company_name text not null check (btrim(company_name) <> '' and char_length(company_name) <= 200),
  email text not null check (btrim(email) <> '' and char_length(email) <= 200),
  odoo_supplier_id bigint,
  created_by uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default now(),
  first_opened_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references public.employees (id) on delete set null
);
create index if not exists accreditation_invites_odoo_idx on public.accreditation_invites (odoo_supplier_id);

create table if not exists public.accreditation_invite_tokens (
  invite_id uuid primary key references public.accreditation_invites (id) on delete cascade,
  token text not null unique
);

create table if not exists public.accreditations (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null unique references public.accreditation_invites (id) on delete cascade,
  -- 'dealer' is allowed by the column so Dealer Accreditation needs no change
  -- here; nothing offers it yet.
  kind text not null check (kind in ('supplier', 'construction_supplier', 'dealer')),
  status text not null default 'draft' check (status in (
    'draft', 'submitted', 'under_review', 'returned', 'for_approval', 'approved', 'rejected', 'expired')),
  details jsonb not null default '{}'::jsonb,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists accreditations_status_idx on public.accreditations (status);

create table if not exists public.accreditation_bank_details (
  accreditation_id uuid primary key references public.accreditations (id) on delete cascade,
  details jsonb not null default '{}'::jsonb
);

create table if not exists public.accreditation_papers (
  id uuid primary key default gen_random_uuid(),
  accreditation_id uuid not null references public.accreditations (id) on delete cascade,
  doc_type_id uuid not null references public.accreditation_document_types (id),
  label text not null,
  group_no smallint not null check (group_no between 1 and 3),
  required boolean not null default false,
  expires boolean not null default false,
  staff_only boolean not null default false,
  has_result boolean not null default false,
  sort integer not null default 0,
  constraint accreditation_papers_one_per_type unique (accreditation_id, doc_type_id)
);

create table if not exists public.accreditation_paper_files (
  id uuid primary key default gen_random_uuid(),
  paper_id uuid not null references public.accreditation_papers (id) on delete cascade,
  path text not null unique,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null,
  expiry_date date,
  uploaded_at timestamptz not null default now(),
  -- Set when a newer file took its place. The old file is kept.
  replaced_at timestamptz,
  -- Set by the cleanup job once the stored object is deleted (#1556).
  removed_at timestamptz
);
create unique index if not exists accreditation_paper_files_current_key
  on public.accreditation_paper_files (paper_id) where (replaced_at is null);
create index if not exists accreditation_paper_files_paper_idx on public.accreditation_paper_files (paper_id);

create table if not exists public.accreditation_events (
  id uuid primary key default gen_random_uuid(),
  accreditation_id uuid not null references public.accreditations (id) on delete cascade,
  actor_id uuid references public.employees (id) on delete set null,
  actor_kind text not null check (actor_kind in ('supplier', 'staff', 'system')),
  action text not null,
  from_status text,
  to_status text,
  note text,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists accreditation_events_accreditation_idx on public.accreditation_events (accreditation_id, created_at);

create table if not exists public.accreditation_rate_limits (
  ip_address text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 0,
  wrong_count integer not null default 0
);

-- 2. Seeds ---------------------------------------------------------------------

insert into public.accreditation_document_types (key, label, group_no, required_for, expires, staff_only, has_result, sort)
select v.key, v.label, v.group_no,
       case when v.required then array['supplier', 'construction_supplier'] else '{}'::text[] end,
       v.expires, v.staff_only, v.has_result, v.sort
from (values
  ('business_registration', 'DTI or SEC registration', 1, true, false, false, false, 10),
  ('mayors_permit', 'Mayor''s Permit', 1, true, true, false, false, 20),
  ('representative_id', 'Valid ID of the authorized representative', 1, true, true, false, false, 30),
  ('representative_authority', 'Authority of the representative (e.g. Secretary''s Certificate or SPA)', 1, true, false, false, false, 40),
  ('bir_2303', 'BIR Certificate of Registration (Form 2303)', 2, true, false, false, false, 50),
  ('sample_invoice', 'Sample official receipt or invoice', 2, true, false, false, false, 60),
  ('income_tax_return', 'Latest Income Tax Return', 2, true, false, false, false, 70),
  ('financial_statements', 'Audited Financial Statements', 2, true, false, false, false, 80),
  ('bank_certificate', 'Bank certificate', 2, true, false, false, false, 90),
  ('application_letter', 'Application form and letter of intent', 3, true, false, false, false, 100),
  ('company_profile', 'Company profile and organizational chart', 3, true, false, false, false, 110),
  ('products_services', 'List of products and services', 3, true, false, false, false, 120),
  ('major_clients', 'List of major clients', 3, false, false, false, false, 130),
  ('location', 'Location sketch or photos of the business', 3, false, false, false, false, 140),
  ('crif_check', 'CRIF check', 3, false, false, true, true, 150)
) as v(key, label, group_no, required, expires, staff_only, has_result, sort)
on conflict (key) do nothing;

insert into public.accreditation_group_access (group_no, role, can_open, can_review) values
  (1, 'purchasing', true, true),
  (3, 'purchasing', true, true),
  (2, 'purchasing', false, false),
  (1, 'finance', true, false),
  (2, 'finance', true, true),
  (3, 'finance', true, false)
on conflict (group_no, role) do nothing;

-- 3. Who may do what -----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accreditation_can_open_group(p_group smallint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (
        coalesce(e.is_super_admin, false)
        or exists (
          select 1 from accreditation_group_access a
          where a.group_no = p_group and a.can_open
            and ((a.role = 'purchasing' and coalesce(e.has_purchasing_flow, false))
              or (a.role = 'finance' and coalesce(e.has_finance_flow, false)))
        )
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_can_review_group(p_group smallint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (
        coalesce(e.is_super_admin, false)
        or exists (
          select 1 from accreditation_group_access a
          where a.group_no = p_group and a.can_review
            and ((a.role = 'purchasing' and coalesce(e.has_purchasing_flow, false))
              or (a.role = 'finance' and coalesce(e.has_finance_flow, false)))
        )
      )
  );
$function$
;

-- Reading an application at all: opening at least one group.
CREATE OR REPLACE FUNCTION public.accreditation_can_read()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The caller opens at least one group.
  select public.accreditation_can_open_group(1::smallint)
      or public.accreditation_can_open_group(2::smallint)
      or public.accreditation_can_open_group(3::smallint);
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_can_invite()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from employees e
    where e.id = get_employee_id()
      and not coalesce(e.is_deleted, false)
      and (coalesce(e.has_purchasing_flow, false) or coalesce(e.is_super_admin, false))
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_my_access()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The caller's own rights, for the screens.
  select jsonb_build_object(
    'invite', public.accreditation_can_invite(),
    'open', coalesce((select jsonb_agg(g order by g) from generate_series(1, 3) g
                       where public.accreditation_can_open_group(g::smallint)), '[]'::jsonb),
    'review', coalesce((select jsonb_agg(g order by g) from generate_series(1, 3) g
                         where public.accreditation_can_review_group(g::smallint)), '[]'::jsonb)
  );
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_can_open_file(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The caller opens a stored file only through the paper that records it.
  select exists (
    select 1 from accreditation_paper_files f
    join accreditation_papers p on p.id = f.paper_id
    where f.path = p_path and f.removed_at is null and public.accreditation_can_open_group(p.group_no)
  );
$function$
;

-- 4. Internal helpers ----------------------------------------------------------

-- The company-detail fields, in one place. Mirrored by src/constants/accreditation.js.
CREATE OR REPLACE FUNCTION public._accreditation_detail_fields()
 RETURNS TABLE(key text, label text, bank boolean)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  values
    ('registered_name', 'Registered name', false),
    ('trade_name', 'Trade name', false),
    ('address', 'Address', false),
    ('tin', 'TIN', false),
    ('contact_person', 'Contact person', false),
    ('position', 'Position', false),
    ('phone', 'Phone', false),
    ('email', 'Email', false),
    ('website', 'Website', false),
    ('line_of_business', 'Line of business', false),
    ('bank_name', 'Bank name', true),
    ('account_name', 'Account name', true),
    ('account_number', 'Account number', true);
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_event(p_id uuid, p_action text, p_actor uuid, p_by text, p_note text DEFAULT NULL::text, p_from text DEFAULT NULL::text, p_to text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  insert into accreditation_events (accreditation_id, actor_id, actor_kind, action, note, from_status, to_status)
  values (p_id, p_actor, coalesce(p_by, case when p_actor is null then 'supplier' else 'staff' end), p_action, p_note, p_from, p_to);
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_move_allowed(p_from text, p_to text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select (p_from, p_to) in (
    values
      ('draft', 'submitted'),
      ('submitted', 'under_review'),
      ('under_review', 'returned'),
      ('returned', 'submitted'),
      ('under_review', 'for_approval'),
      ('for_approval', 'approved'),
      ('for_approval', 'rejected'),
      ('under_review', 'rejected'),
      ('returned', 'rejected'),
      ('approved', 'expired'),
      ('expired', 'under_review')
  );
$function$
;

-- The one way a status changes. p_actor null means the applicant (or, with
-- p_by 'system', a job). Callers check who may make the move.
CREATE OR REPLACE FUNCTION public._accreditation_move(p_id uuid, p_to text, p_actor uuid, p_note text DEFAULT NULL::text, p_by text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from text;
begin
  -- Internal: no client can call this; the caller function checks the actor.
  select status into v_from from accreditations where id = p_id for update;
  if not found then
    raise exception 'accreditation: no such application' using errcode = 'AC404';
  end if;
  if not public._accreditation_move_allowed(v_from, p_to) then
    raise exception 'accreditation: cannot move from % to %', v_from, p_to using errcode = 'AC409';
  end if;

  update accreditations
     set status = p_to,
         updated_at = now(),
         submitted_at = case when p_to = 'submitted' then now() else submitted_at end
   where id = p_id;

  perform public._accreditation_event(p_id, 'status', p_actor, p_by, p_note, v_from, p_to);
  -- Later slices hook here (status emails, #1551).
end;
$function$
;

-- Brings a Draft application's paper list in step with the settings list. A
-- submitted application is never touched.
CREATE OR REPLACE FUNCTION public._accreditation_sync_papers(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_kind text;
begin
  -- Internal: no client can call this; the caller function checks the actor.
  select kind into v_kind from accreditations where id = p_id and status = 'draft';
  if not found then
    return;
  end if;

  insert into accreditation_papers (accreditation_id, doc_type_id, label, group_no, required, expires, staff_only, has_result, sort)
  select p_id, t.id, t.label, t.group_no, v_kind = any (t.required_for), t.expires, t.staff_only, t.has_result, t.sort
    from accreditation_document_types t
   where t.active and v_kind = any (t.asked_of)
  on conflict (accreditation_id, doc_type_id) do update
    set label = excluded.label, group_no = excluded.group_no, required = excluded.required,
        expires = excluded.expires, staff_only = excluded.staff_only, has_result = excluded.has_result,
        sort = excluded.sort;

  -- A paper no longer asked for goes, unless a file was sent for it: then it
  -- stays, no longer required.
  delete from accreditation_papers p
   where p.accreditation_id = p_id
     and not exists (select 1 from accreditation_document_types t
                      where t.id = p.doc_type_id and t.active and v_kind = any (t.asked_of))
     and not exists (select 1 from accreditation_paper_files f where f.paper_id = p.id);
  update accreditation_papers p set required = false
   where p.accreditation_id = p_id
     and not exists (select 1 from accreditation_document_types t
                      where t.id = p.doc_type_id and t.active and v_kind = any (t.asked_of));
end;
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_client_ip()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- The LAST entry of x-forwarded-for: the one the caller cannot set.
  select coalesce(nullif(btrim((string_to_array(
           coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ','
         ))[greatest(array_length(string_to_array(
           coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ','), 1), 1)]), ''), 'unknown');
$function$
;

-- Every outsider call starts here: count it, then find the invite. It returns
-- and never raises, so the count is kept.
-- 120 calls and 10 wrong tokens a minute per address.
CREATE OR REPLACE FUNCTION public._accreditation_gate(p_token text, p_ip text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_limit accreditation_rate_limits;
  v_invite uuid;
  v_id uuid;
begin
  -- The caller is an outsider holding (maybe) a token.
  insert into accreditation_rate_limits (ip_address) values (p_ip) on conflict (ip_address) do nothing;
  select * into v_limit from accreditation_rate_limits where ip_address = p_ip for update;
  if v_limit.window_start < now() - interval '1 minute' then
    v_limit.window_start := now();
    v_limit.request_count := 0;
    v_limit.wrong_count := 0;
  end if;
  if v_limit.request_count >= 120 or v_limit.wrong_count >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  select i.id, a.id into v_invite, v_id
    from accreditation_invite_tokens t
    join accreditation_invites i on i.id = t.invite_id and i.cancelled_at is null
    join accreditations a on a.invite_id = i.id
   where t.token = p_token;

  update accreditation_rate_limits
     set window_start = v_limit.window_start,
         request_count = v_limit.request_count + 1,
         wrong_count = v_limit.wrong_count + case when v_id is null then 1 else 0 end
   where ip_address = p_ip;

  if v_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'accreditation_id', v_id, 'invite_id', v_invite);
end;
$function$
;

-- What the applicant may still change. #1549 (Returned) and #1553 (Expired)
-- widen these two.
CREATE OR REPLACE FUNCTION public._accreditation_details_editable(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from accreditations where id = p_id and status = 'draft');
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_paper_editable(p_id uuid, p_paper_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from accreditations a
    join accreditation_papers p on p.accreditation_id = a.id
    where a.id = p_id and p.id = p_paper_id and not p.staff_only and a.status = 'draft'
  );
$function$
;

-- 5. Staff: inviting -----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accreditation_invite_create(p_kind text, p_company_name text, p_email text, p_odoo_supplier_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_name text := btrim(coalesce(p_company_name, ''));
  v_email text := btrim(coalesce(p_email, ''));
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_invite uuid;
  v_id uuid;
begin
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to invite' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('supplier', 'construction_supplier') then
    raise exception 'accreditation: pick Supplier or Construction Supplier' using errcode = '22023';
  end if;
  if v_name = '' or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'accreditation: a company name and an email address are needed' using errcode = '22023';
  end if;

  insert into accreditation_invites (company_name, email, odoo_supplier_id, created_by)
  values (v_name, v_email, p_odoo_supplier_id, v_actor)
  returning id into v_invite;
  insert into accreditation_invite_tokens (invite_id, token) values (v_invite, v_token);
  insert into accreditations (invite_id, kind) values (v_invite, p_kind) returning id into v_id;
  perform public._accreditation_sync_papers(v_id);
  perform public._accreditation_event(v_id, 'invited', v_actor, 'staff', 'Invited ' || v_name || ' (' || v_email || ')', null, 'draft');
  -- The invite email is queued here (#1551).

  return jsonb_build_object('invite_id', v_invite, 'accreditation_id', v_id, 'token', v_token);
end;
$function$
;

-- Purchasing copies the link again. Nothing for a cancelled invite.
CREATE OR REPLACE FUNCTION public.accreditation_invite_token(p_invite_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Only a caller who may invite gets it.
  select t.token
    from accreditation_invite_tokens t
    join accreditation_invites i on i.id = t.invite_id
   where i.id = p_invite_id and i.cancelled_at is null and public.accreditation_can_invite();
$function$
;

-- 6. The applicant, holding a token --------------------------------------------

CREATE OR REPLACE FUNCTION public.accreditation_supplier_open(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  update accreditation_invites set first_opened_at = now()
   where id = (v_gate ->> 'invite_id')::uuid and first_opened_at is null;
  perform public._accreditation_sync_papers(v_id);

  return (
    select jsonb_build_object(
      'ok', true,
      'company_name', i.company_name,
      'kind', a.kind,
      'status', a.status,
      'submitted_at', a.submitted_at,
      'can_edit', public._accreditation_details_editable(a.id),
      'details', a.details || coalesce((select b.details from accreditation_bank_details b where b.accreditation_id = a.id), '{}'::jsonb),
      'papers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'label', p.label, 'group_no', p.group_no, 'required', p.required, 'expires', p.expires,
          'can_edit', public._accreditation_paper_editable(a.id, p.id),
          'file', (select jsonb_build_object('name', f.file_name, 'type', f.mime_type, 'size', f.size_bytes,
                                             'uploaded_at', f.uploaded_at, 'expiry_date', f.expiry_date)
                     from accreditation_paper_files f
                    where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null)
        ) order by p.group_no, p.sort, p.label)
          from accreditation_papers p
         where p.accreditation_id = a.id and not p.staff_only
      ), '[]'::jsonb)
    )
      from accreditations a
      join accreditation_invites i on i.id = a.invite_id
     where a.id = v_id
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_save(p_token text, p_details jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_plain jsonb;
  v_bank jsonb;
  v_field record;
  v_old text;
  v_new text;
  v_changes text[] := '{}';
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  select details into v_plain from accreditations where id = v_id for update;
  if not public._accreditation_details_editable(v_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  select details into v_bank from accreditation_bank_details where accreditation_id = v_id;
  v_bank := coalesce(v_bank, '{}'::jsonb);

  -- Only the known fields, as text. A field not sent is left as it was.
  for v_field in select * from public._accreditation_detail_fields() loop
    continue when p_details is null or not p_details ? v_field.key;
    v_old := coalesce(case when v_field.bank then v_bank else v_plain end ->> v_field.key, '');
    v_new := left(btrim(coalesce(p_details ->> v_field.key, '')), 500);
    continue when v_old = v_new;
    if v_field.bank then
      v_bank := v_bank || jsonb_build_object(v_field.key, v_new);
      -- Bank values stay out of the history: staff who cannot open group 2 read it.
      v_changes := v_changes || (v_field.label || ' changed');
    else
      v_plain := v_plain || jsonb_build_object(v_field.key, v_new);
      v_changes := v_changes || (v_field.label || ': "' || v_old || '" to "' || v_new || '"');
    end if;
  end loop;

  if cardinality(v_changes) > 0 then
    update accreditations set details = v_plain, updated_at = now() where id = v_id;
    insert into accreditation_bank_details (accreditation_id, details) values (v_id, v_bank)
    on conflict (accreditation_id) do update set details = excluded.details;
    perform public._accreditation_event(v_id, 'details', null, 'supplier', array_to_string(v_changes, '; '));
  end if;
  return jsonb_build_object('ok', true);
end;
$function$
;

-- Records a file the applicant has just uploaded, after checking the stored
-- object itself: its folder, size and type.
CREATE OR REPLACE FUNCTION public.accreditation_supplier_add_file(p_token text, p_paper_id uuid, p_path text, p_file_name text, p_expiry_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_size bigint;
  v_mime text;
  v_name text := left(btrim(coalesce(p_file_name, '')), 200);
  v_paper accreditation_papers;
  v_replaced text;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  perform 1 from accreditations where id = v_id for update;
  if not public._accreditation_paper_editable(v_id, p_paper_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  select * into v_paper from accreditation_papers where id = p_paper_id;

  if p_path is null or p_path !~ ('^' || v_id::text || '/[A-Za-z0-9-]+\.(pdf|jpg|png)$') then
    return jsonb_build_object('ok', false, 'reason', 'bad_file');
  end if;
  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype' into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'accreditation-papers' and o.name = p_path;
  if v_size is null or v_size < 1 or v_size > 10485760
     or v_mime is null or v_mime not in ('application/pdf', 'image/jpeg', 'image/png')
     or exists (select 1 from accreditation_paper_files where path = p_path) then
    return jsonb_build_object('ok', false, 'reason', 'bad_file');
  end if;
  if v_name = '' then
    v_name := 'file';
  end if;

  update accreditation_paper_files set replaced_at = now()
   where paper_id = p_paper_id and replaced_at is null
  returning file_name into v_replaced;
  insert into accreditation_paper_files (paper_id, path, file_name, mime_type, size_bytes, expiry_date)
  values (p_paper_id, p_path, v_name, v_mime, v_size, case when v_paper.expires then p_expiry_date end);

  -- The paper only, never the file name: staff who cannot open the group read this.
  perform public._accreditation_event(v_id, 'file', null, 'supplier',
    v_paper.label || case when v_replaced is null then ': file added' else ': file replaced' end);
  return jsonb_build_object('ok', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_set_expiry(p_token text, p_paper_id uuid, p_expiry_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_paper accreditation_papers;
  v_old date;
  v_file uuid;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  perform 1 from accreditations where id = v_id for update;
  if not public._accreditation_paper_editable(v_id, p_paper_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  select * into v_paper from accreditation_papers where id = p_paper_id;
  select id, expiry_date into v_file, v_old from accreditation_paper_files where paper_id = p_paper_id and replaced_at is null;
  if v_file is null or not v_paper.expires then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  if v_old is distinct from p_expiry_date then
    update accreditation_paper_files set expiry_date = p_expiry_date where id = v_file;
    perform public._accreditation_event(v_id, 'expiry', null, 'supplier',
      v_paper.label || ': expiry date ' || coalesce(v_old::text, 'none') || ' to ' || coalesce(p_expiry_date::text, 'none'));
  end if;
  return jsonb_build_object('ok', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_supplier_submit(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, public._accreditation_client_ip());
  v_id uuid;
  v_status text;
  v_missing jsonb;
begin
  -- The caller is the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;
  select status into v_status from accreditations where id = v_id for update;
  if v_status <> 'draft' then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  perform public._accreditation_sync_papers(v_id);

  select jsonb_agg(p.label order by p.group_no, p.sort) into v_missing
    from accreditation_papers p
   where p.accreditation_id = v_id and p.required and not p.staff_only
     and not exists (select 1 from accreditation_paper_files f
                      where f.paper_id = p.id and f.replaced_at is null and f.removed_at is null);
  if v_missing is not null then
    return jsonb_build_object('ok', false, 'reason', 'missing', 'missing', v_missing);
  end if;

  perform public._accreditation_move(v_id, 'submitted', null);
  return jsonb_build_object('ok', true);
end;
$function$
;

-- For the accreditation-files edge function only (service role), which signs the
-- storage link: says which exact path this token may upload to or open.
CREATE OR REPLACE FUNCTION public.accreditation_supplier_file_ticket(p_token text, p_action text, p_paper_id uuid, p_client_ip text, p_mime_type text DEFAULT NULL::text, p_size_bytes bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gate jsonb := public._accreditation_gate(p_token, coalesce(nullif(p_client_ip, ''), 'unknown'));
  v_id uuid;
  v_path text;
begin
  -- The caller is the edge function, acting for the holder of the token.
  if not (v_gate ->> 'ok')::boolean then
    return v_gate;
  end if;
  v_id := (v_gate ->> 'accreditation_id')::uuid;

  if p_action = 'upload' then
    if not public._accreditation_paper_editable(v_id, p_paper_id) then
      return jsonb_build_object('ok', false, 'reason', 'not_editable');
    end if;
    if p_mime_type is null or p_mime_type not in ('application/pdf', 'image/jpeg', 'image/png')
       or p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 10485760 then
      return jsonb_build_object('ok', false, 'reason', 'bad_file');
    end if;
    v_path := v_id::text || '/' || gen_random_uuid()::text
      || case p_mime_type when 'application/pdf' then '.pdf' when 'image/jpeg' then '.jpg' else '.png' end;
    return jsonb_build_object('ok', true, 'path', v_path);
  end if;

  if p_action = 'open' then
    select f.path into v_path
      from accreditation_paper_files f
      join accreditation_papers p on p.id = f.paper_id
     where p.id = p_paper_id and p.accreditation_id = v_id and not p.staff_only
       and f.replaced_at is null and f.removed_at is null;
    if v_path is not null then
      return jsonb_build_object('ok', true, 'path', v_path);
    end if;
  end if;
  return jsonb_build_object('ok', false, 'reason', 'bad_paper');
end;
$function$
;

-- 7. Access --------------------------------------------------------------------

alter table public.accreditation_document_types enable row level security;
alter table public.accreditation_group_access enable row level security;
alter table public.accreditation_invites enable row level security;
alter table public.accreditation_invite_tokens enable row level security;
alter table public.accreditations enable row level security;
alter table public.accreditation_bank_details enable row level security;
alter table public.accreditation_papers enable row level security;
alter table public.accreditation_paper_files enable row level security;
alter table public.accreditation_events enable row level security;
alter table public.accreditation_rate_limits enable row level security;

revoke all on table public.accreditation_document_types from public, anon, authenticated;
revoke all on table public.accreditation_group_access from public, anon, authenticated;
revoke all on table public.accreditation_invites from public, anon, authenticated;
revoke all on table public.accreditation_invite_tokens from public, anon, authenticated;
revoke all on table public.accreditations from public, anon, authenticated;
revoke all on table public.accreditation_bank_details from public, anon, authenticated;
revoke all on table public.accreditation_papers from public, anon, authenticated;
revoke all on table public.accreditation_paper_files from public, anon, authenticated;
revoke all on table public.accreditation_events from public, anon, authenticated;
revoke all on table public.accreditation_rate_limits from public, anon, authenticated;

grant select on table public.accreditation_document_types to authenticated;
grant select on table public.accreditation_group_access to authenticated;
grant select on table public.accreditation_invites to authenticated;
grant select on table public.accreditations to authenticated;
grant select on table public.accreditation_bank_details to authenticated;
grant select on table public.accreditation_papers to authenticated;
grant select on table public.accreditation_paper_files to authenticated;
grant select on table public.accreditation_events to authenticated;

drop policy if exists accreditation_document_types_read on public.accreditation_document_types;
create policy accreditation_document_types_read on public.accreditation_document_types
  for select to authenticated using (public.accreditation_can_read());
drop policy if exists accreditation_group_access_read on public.accreditation_group_access;
create policy accreditation_group_access_read on public.accreditation_group_access
  for select to authenticated using (public.accreditation_can_read());
drop policy if exists accreditation_invites_read on public.accreditation_invites;
create policy accreditation_invites_read on public.accreditation_invites
  for select to authenticated using (public.accreditation_can_read());
drop policy if exists accreditations_read on public.accreditations;
create policy accreditations_read on public.accreditations
  for select to authenticated using (public.accreditation_can_read());
drop policy if exists accreditation_bank_details_read on public.accreditation_bank_details;
create policy accreditation_bank_details_read on public.accreditation_bank_details
  for select to authenticated using (public.accreditation_can_open_group(2::smallint));
drop policy if exists accreditation_papers_read on public.accreditation_papers;
create policy accreditation_papers_read on public.accreditation_papers
  for select to authenticated using (public.accreditation_can_read());
drop policy if exists accreditation_paper_files_read on public.accreditation_paper_files;
create policy accreditation_paper_files_read on public.accreditation_paper_files
  for select to authenticated using (
    exists (select 1 from public.accreditation_papers p
             where p.id = paper_id and public.accreditation_can_open_group(p.group_no)));
drop policy if exists accreditation_events_read on public.accreditation_events;
create policy accreditation_events_read on public.accreditation_events
  for select to authenticated using (public.accreditation_can_read());

do $$
declare
  f text;
begin
  -- Internal helpers: no client at all.
  foreach f in array array[
    '_accreditation_detail_fields()',
    '_accreditation_event(uuid, text, uuid, text, text, text, text)',
    '_accreditation_move_allowed(text, text)',
    '_accreditation_move(uuid, text, uuid, text, text)',
    '_accreditation_sync_papers(uuid)',
    '_accreditation_client_ip()',
    '_accreditation_gate(text, text)',
    '_accreditation_details_editable(uuid)',
    '_accreditation_paper_editable(uuid, uuid)',
    'accreditation_supplier_file_ticket(text, text, uuid, text, text, bigint)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  -- Signed-in staff.
  foreach f in array array[
    'accreditation_can_open_group(smallint)',
    'accreditation_can_review_group(smallint)',
    'accreditation_can_read()',
    'accreditation_can_invite()',
    'accreditation_my_access()',
    'accreditation_can_open_file(text)',
    'accreditation_invite_create(text, text, text, bigint)',
    'accreditation_invite_token(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  -- The applicant: logged out, or a signed-in employee trying the link.
  foreach f in array array[
    'accreditation_supplier_open(text)',
    'accreditation_supplier_save(text, jsonb)',
    'accreditation_supplier_add_file(text, uuid, text, text, date)',
    'accreditation_supplier_set_expiry(text, uuid, date)',
    'accreditation_supplier_submit(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;

grant execute on function public.accreditation_supplier_file_ticket(text, text, uuid, text, text, bigint) to service_role;

-- 8. The private bucket --------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('accreditation-papers', 'accreditation-papers', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Staff read by group. No insert, update or delete for any client, and nothing
-- at all for anonymous: the applicant uses signed links from the edge function.
drop policy if exists accreditation_papers_staff_read on storage.objects;
create policy accreditation_papers_staff_read on storage.objects
  for select to authenticated
  using (bucket_id = 'accreditation-papers' and public.accreditation_can_open_file(name));
