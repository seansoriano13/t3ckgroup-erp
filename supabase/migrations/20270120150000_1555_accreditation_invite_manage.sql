-- ==============================================================================
-- 20270120150000_1555_accreditation_invite_manage.sql
--
-- Supplier Accreditation (#1555, spec #1547): Purchasing manages invites.
--
--   accreditation_invite_cancel            the link stops working at once
--   accreditation_invite_resend            the invite email again, same link
--   accreditation_invite_batch_candidates  IPAS suppliers not yet invited
--   accreditation_invite_batch             invites the picked ones
--
-- All four are Purchasing or Super Admin only (accreditation_can_invite). Each
-- change writes a history line.
--
-- Also: an email that waited in the outbox more than 7 days is marked 'skipped'
-- and never sent late.
--
-- Idempotent: safe to run twice.
-- ==============================================================================

-- 1. Emails that waited too long -----------------------------------------------

alter table public.accreditation_emails drop constraint if exists accreditation_emails_status_check;
alter table public.accreditation_emails add constraint accreditation_emails_status_check
  check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled', 'skipped'));

CREATE OR REPLACE FUNCTION public.accreditation_email_claim(p_limit integer)
 RETURNS TABLE(id uuid, kind text, to_email text, company_name text, token text, detail text, attempts integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The caller is the sender function (service role).
  update accreditation_emails e set status = 'cancelled'
    from accreditations a
    join accreditation_invites i on i.id = a.invite_id
   where a.id = e.accreditation_id and i.cancelled_at is not null
     and (e.status = 'queued' or (e.status = 'sending' and e.claimed_at < now() - interval '15 minutes'));

  update accreditation_emails e set status = 'failed', last_error = coalesce(e.last_error, 'Gave up: the last try was never answered')
   where e.status = 'sending' and e.claimed_at < now() - interval '15 minutes'
     and (e.attempts >= 5 or e.claimed_at < now() - interval '23 hours');

  -- Too old to send: the news in it may no longer be true.
  update accreditation_emails e set status = 'skipped', last_error = 'Not sent: it waited more than 7 days'
   where e.created_at < now() - interval '7 days'
     and (e.status = 'queued' or (e.status = 'sending' and e.claimed_at < now() - interval '15 minutes'));

  return query
  with due as (
    select e.id
      from accreditation_emails e
      join accreditations a on a.id = e.accreditation_id
      join accreditation_invites i on i.id = a.invite_id and i.cancelled_at is null
     where (e.status = 'queued' and e.next_attempt_at <= now())
        or (e.status = 'sending' and e.claimed_at < now() - interval '15 minutes')
     order by e.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of e skip locked
  ), taken as (
    update accreditation_emails e
       set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
      from due
     where e.id = due.id
    returning e.*
  )
  select t.id, t.kind, t.to_email, i.company_name, k.token, t.detail, t.attempts
    from taken t
    join accreditations a on a.id = t.accreditation_id
    join accreditation_invites i on i.id = a.invite_id
    join accreditation_invite_tokens k on k.invite_id = i.id
   order by t.created_at;
end;
$function$
;

-- 2. Cancel and resend ---------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accreditation_invite_cancel(p_invite_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_invite accreditation_invites;
  v_id uuid;
begin
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to cancel an invite' using errcode = '42501';
  end if;
  select * into v_invite from accreditation_invites where id = p_invite_id for update;
  if not found then
    raise exception 'accreditation: no such invite' using errcode = 'AC404';
  end if;
  if v_invite.cancelled_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_cancelled');
  end if;

  -- The supplier gate and accreditation_invite_token both refuse from here on.
  update accreditation_invites set cancelled_at = now(), cancelled_by = v_actor where id = p_invite_id;
  select a.id into v_id from accreditations a where a.invite_id = p_invite_id;
  update accreditation_emails set status = 'cancelled' where accreditation_id = v_id and status = 'queued';
  perform public._accreditation_event(v_id, 'cancelled', v_actor, 'staff', 'Cancelled the invite to ' || v_invite.email);
  return jsonb_build_object('ok', true);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.accreditation_invite_resend(p_invite_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_invite accreditation_invites;
  v_id uuid;
begin
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to resend an invite' using errcode = '42501';
  end if;
  -- The lock makes two clicks take turns, so the second sees the first's email.
  select * into v_invite from accreditation_invites where id = p_invite_id for update;
  if not found then
    raise exception 'accreditation: no such invite' using errcode = 'AC404';
  end if;
  if v_invite.cancelled_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'cancelled');
  end if;
  select a.id into v_id from accreditations a where a.invite_id = p_invite_id;
  -- One still waiting (and not too old to be sent), or one queued this minute.
  if exists (
    select 1 from accreditation_emails e
     where e.accreditation_id = v_id and e.kind = 'invite'
       and ((e.status in ('queued', 'sending') and e.created_at >= now() - interval '7 days')
            or (e.dedupe_key like 'resend:%' and e.created_at > now() - interval '1 minute'))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_queued');
  end if;

  perform public._accreditation_queue_email(v_id, 'invite', 'resend:' || gen_random_uuid());
  perform public._accreditation_event(v_id, 'resent', v_actor, 'staff', 'Resent the invite email to ' || v_invite.email);
  return jsonb_build_object('ok', true);
end;
$function$
;

-- 3. Batch ---------------------------------------------------------------------

-- The suppliers on IPAS records (not cancelled ones) with no live invite. The
-- name is the one on the newest IPAS.
CREATE OR REPLACE FUNCTION public.accreditation_invite_batch_candidates()
 RETURNS TABLE(odoo_supplier_id bigint, name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  -- Only a caller who may invite gets past the first check.
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to invite' using errcode = '42501';
  end if;
  return query
  with on_ipas as (
    select distinct on (s.supplier_id) s.supplier_id, s.supplier_name
      from (
        select case when p.odoo_copy -> 'supplier' ->> 'id' ~ '^[0-9]{1,18}$'
                    then (p.odoo_copy -> 'supplier' ->> 'id')::bigint end as supplier_id,
               btrim(p.odoo_copy -> 'supplier' ->> 'name') as supplier_name,
               p.created_at
          from ipas p
         where p.state <> 'cancelled'
      ) s
     where s.supplier_id is not null and s.supplier_name <> ''
     order by s.supplier_id, s.created_at desc
  )
  select o.supplier_id, left(o.supplier_name, 200)
    from on_ipas o
   where not exists (select 1 from accreditation_invites i
                      where i.odoo_supplier_id = o.supplier_id and i.cancelled_at is null)
   order by lower(o.supplier_name), o.supplier_id;
end;
$function$
;

-- p_invites: [{odoo_supplier_id, email, kind}]. All or nothing for a bad email
-- or kind; a supplier invited meanwhile is skipped and named.
CREATE OR REPLACE FUNCTION public.accreditation_invite_batch(p_invites jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row record;
  v_name text;
  v_invited integer := 0;
  v_skipped text[] := '{}';
begin
  -- Only a caller who may invite gets past the first check.
  if not public.accreditation_can_invite() then
    raise exception 'accreditation: Purchasing access is needed to invite' using errcode = '42501';
  end if;
  -- One batch at a time, so the "already invited" check below holds.
  perform pg_advisory_xact_lock(hashtext('accreditation_invite_batch'));

  for v_row in
    select * from jsonb_to_recordset(p_invites) as r(odoo_supplier_id bigint, email text, kind text)
  loop
    select c.name into v_name from public.accreditation_invite_batch_candidates() c
     where c.odoo_supplier_id = v_row.odoo_supplier_id;
    if found then
      -- Writes the invite, its history line and its email.
      perform public.accreditation_invite_create(v_row.kind, v_name, v_row.email, v_row.odoo_supplier_id);
      v_invited := v_invited + 1;
    else
      v_skipped := v_skipped || coalesce(
        (select i.company_name from accreditation_invites i
          where i.odoo_supplier_id = v_row.odoo_supplier_id and i.cancelled_at is null
          order by i.created_at limit 1),
        'Supplier ' || coalesce(v_row.odoo_supplier_id::text, '?'));
    end if;
  end loop;
  return jsonb_build_object('invited', v_invited, 'skipped', to_jsonb(v_skipped));
end;
$function$
;

-- 4. Access --------------------------------------------------------------------

do $$
declare
  f text;
begin
  revoke all on function public.accreditation_email_claim(integer) from public, anon, authenticated;
  grant execute on function public.accreditation_email_claim(integer) to service_role;
  foreach f in array array[
    'accreditation_invite_cancel(uuid)',
    'accreditation_invite_resend(uuid)',
    'accreditation_invite_batch_candidates()',
    'accreditation_invite_batch(jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
