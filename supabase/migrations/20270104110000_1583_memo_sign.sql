-- ==============================================================================
-- 20270104110000_1583_memo_sign.sql
--
-- Issue #1583 (spec #1580): sign a Memo with your e-signature (the Memo Acknowledgement).
--
--   sign_memo(memo)                 the only way a "to sign" row is signed, copying the IPAS sign-off pattern
--                                   (ipas_sign): the caller must be on the list for the Memo's current Version and
--                                   not have signed it, and must have a saved signature. It stores the time and a
--                                   copy of employees.signature_path, so a later change to the signature never
--                                   changes this Memo. There is no name-only option.
--   memo_acknowledgements_guard     a signed row can never be changed or deleted, for the service role too. An
--                                   unsigned row may only be signed (signed_at and signature_path set together).
--
-- No new storage rule: only the signer, HR and Super Admin read Memo signatures, and the existing
-- "signatures_select_own_or_hr" rule allows exactly those people.
--
-- SAFE TO RUN AT ANY TIME, against a live frontend of any version: new functions and a trigger only.
-- Idempotent.
-- ==============================================================================

create or replace function public.memo_acknowledgements_guard()
returns trigger
language plpgsql
as $function$
begin
  if tg_op = 'DELETE' then
    if old.signed_at is not null then
      raise exception 'memo_acknowledgements: a signed acknowledgement can never be deleted' using errcode = '42501';
    end if;
    return old;
  end if;

  if old.signed_at is not null then
    raise exception 'memo_acknowledgements: a signed acknowledgement can never be changed' using errcode = '42501';
  end if;
  if new.memo_id is distinct from old.memo_id
     or new.version_id is distinct from old.version_id
     or new.employee_id is distinct from old.employee_id then
    raise exception 'memo_acknowledgements: who and what to sign cannot be changed' using errcode = '42501';
  end if;
  if new.signed_at is not null and nullif(btrim(coalesce(new.signature_path, '')), '') is null then
    raise exception 'memo_acknowledgements: a signature is needed to sign' using errcode = '22023';
  end if;
  if new.signed_at is null and new.signature_path is not null then
    raise exception 'memo_acknowledgements: a signature goes with the time it was signed' using errcode = '22023';
  end if;
  return new;
end;
$function$;

drop trigger if exists memo_acknowledgements_guard on public.memo_acknowledgements;
create trigger memo_acknowledgements_guard
  before update or delete on public.memo_acknowledgements
  for each row execute function public.memo_acknowledgements_guard();

-- Signs the caller's acknowledgement of a Memo's current Version. Returns the signed row.
create or replace function public.sign_memo(p_memo_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_version_id uuid;
  v_ack public.memo_acknowledgements;
  v_signature text;
begin
  if v_actor is null then
    raise exception 'sign_memo: not signed in' using errcode = '42501';
  end if;

  select v.id into v_version_id
    from public.memos m
    join public.memo_versions v on v.memo_id = m.id and v.version = m.current_version
   where m.id = p_memo_id;
  if v_version_id is null then
    raise exception 'sign_memo: Memo not found' using errcode = '42501';
  end if;

  select * into v_ack
    from public.memo_acknowledgements a
   where a.version_id = v_version_id and a.employee_id = v_actor
   for update;
  if not found then
    raise exception 'sign_memo: you were not asked to sign this Memo' using errcode = '42501';
  end if;
  if v_ack.signed_at is not null then
    raise exception 'sign_memo: you already signed this Memo' using errcode = '55000';
  end if;

  select nullif(btrim(coalesce(e.signature_path, '')), '') into v_signature
    from public.employees e
   where e.id = v_actor and not coalesce(e.is_deleted, false);
  if v_signature is null then
    raise exception 'sign_memo: save your signature first' using errcode = '22023';
  end if;

  update public.memo_acknowledgements a
     set signed_at = now(), signature_path = v_signature
   where a.id = v_ack.id
  returning * into v_ack;

  return to_jsonb(v_ack);
end;
$function$;

revoke all on function public.sign_memo(uuid) from public, anon;
grant execute on function public.sign_memo(uuid) to authenticated;
