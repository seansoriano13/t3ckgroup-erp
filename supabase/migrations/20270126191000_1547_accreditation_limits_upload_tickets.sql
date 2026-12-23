-- ==============================================================================
-- 20270126191000_1547_accreditation_limits_upload_tickets.sql
--
-- Supplier Accreditation, review fixes (spec #1547):
--   * a valid token has its own limit per application (120 a minute) and is never
--     blocked by wrong tokens from the same address; wrong tokens are still limited
--     per address (10 a minute);
--   * every upload link issued is recorded. An application may hold 40 unused ones,
--     and the daily cleanup deletes the object of one that is over 48 hours old and
--     was never recorded as a paper. Only paths in this table are ever touched.
-- Idempotent.
-- ==============================================================================

create table if not exists public.accreditation_upload_tickets (
  path text primary key,
  accreditation_id uuid not null references public.accreditations (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists accreditation_upload_tickets_accreditation_idx
  on public.accreditation_upload_tickets (accreditation_id);
alter table public.accreditation_upload_tickets enable row level security;
revoke all on table public.accreditation_upload_tickets from public, anon, authenticated;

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
  v_key text;
begin
  -- The caller is an outsider holding (maybe) a token.
  select i.id, a.id into v_invite, v_id
    from accreditation_invite_tokens t
    join accreditation_invites i on i.id = t.invite_id and i.cancelled_at is null
    join accreditations a on a.invite_id = i.id
   where t.token = p_token;

  -- A wrong token counts against the address it came from; a valid one against its own
  -- application, so other people's wrong tokens never block a supplier.
  v_key := case when v_id is null then p_ip else 'app:' || v_id::text end;
  insert into accreditation_rate_limits (ip_address) values (v_key) on conflict (ip_address) do nothing;
  select * into v_limit from accreditation_rate_limits where ip_address = v_key for update;
  if v_limit.window_start < now() - interval '1 minute' then
    v_limit.window_start := now();
    v_limit.request_count := 0;
    v_limit.wrong_count := 0;
  end if;
  if (v_id is null and v_limit.wrong_count >= 10) or (v_id is not null and v_limit.request_count >= 120) then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  update accreditation_rate_limits
     set window_start = v_limit.window_start,
         request_count = v_limit.request_count + 1,
         wrong_count = v_limit.wrong_count + case when v_id is null then 1 else 0 end
   where ip_address = v_key;

  if v_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'accreditation_id', v_id, 'invite_id', v_invite);
end;
$function$
;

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
    -- Uploads started and never recorded are limited; the daily cleanup frees them after 48 hours.
    -- The gate above holds this application's limit row, so two calls cannot both pass the count.
    if (select count(*) from accreditation_upload_tickets t
         where t.accreditation_id = v_id
           and not exists (select 1 from accreditation_paper_files f where f.path = t.path)) >= 40 then
      return jsonb_build_object('ok', false, 'reason', 'too_many_uploads');
    end if;
    insert into accreditation_upload_tickets (path, accreditation_id) values (v_path, v_id);
    return jsonb_build_object('ok', true, 'path', v_path);
  end if;

  if p_action = 'open' then
    select f.path into v_path
      from accreditation_paper_files f
      join accreditation_papers p on p.id = f.paper_id
     where p.id = p_paper_id and p.accreditation_id = v_id and not p.staff_only and p.group_no <> 2
       and f.replaced_at is null and f.removed_at is null;
    if v_path is not null then
      return jsonb_build_object('ok', true, 'path', v_path);
    end if;
  end if;
  return jsonb_build_object('ok', false, 'reason', 'bad_paper');
end;
$function$
;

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
     or exists (select 1 from accreditation_paper_files where path = p_path)
     -- An upload this old may be deleted by the cleanup at any moment.
     or exists (select 1 from accreditation_upload_tickets t
                 where t.path = p_path and t.created_at < now() - interval '48 hours') then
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

-- The one rule for an upload nobody recorded: ticketed, over 48 hours old, and no paper file has
-- its path. Paths without a ticket are never listed.
CREATE OR REPLACE FUNCTION public._accreditation_orphan_uploads()
 RETURNS TABLE(path text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- No client caller.
  select t.path, t.created_at from accreditation_upload_tickets t
   where t.created_at < now() - interval '48 hours'
     and not exists (select 1 from accreditation_paper_files f where f.path = t.path);
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_orphans_due(p_limit integer DEFAULT 100)
 RETURNS TABLE(path text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The only caller is the service role (the cleanup job). Oldest first.
  select o.path from public._accreditation_orphan_uploads() o
   order by o.created_at, o.path
   limit greatest(0, least(coalesce(p_limit, 100), 500));
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_orphan_is_due(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- The only caller is the service role, asking again just before it deletes the object.
  select exists (select 1 from public._accreditation_orphan_uploads() o where o.path = p_path);
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_cleanup_orphan_removed(p_path text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The only caller is the service role. The object is gone (or was never uploaded).
  delete from accreditation_upload_tickets t
   where t.path = p_path and not exists (select 1 from accreditation_paper_files f where f.path = t.path);
  return found;
end;
$function$
;

do $$
declare
  f text;
begin
  foreach f in array array[
    '_accreditation_orphan_uploads()',
    'accreditation_cleanup_orphans_due(integer)',
    'accreditation_cleanup_orphan_is_due(text)',
    'accreditation_cleanup_orphan_removed(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

grant execute on function public.accreditation_cleanup_orphans_due(integer) to service_role;
grant execute on function public.accreditation_cleanup_orphan_is_due(text) to service_role;
grant execute on function public.accreditation_cleanup_orphan_removed(text) to service_role;
