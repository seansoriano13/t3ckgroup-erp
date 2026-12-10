-- ==============================================================================
-- 20270104140000_1588_memo_remind.sql
--
-- Issue #1588 (spec #1580): HR signing list, "Remind all" and export for Memos.
--
--   memos.last_reminded_at / last_reminded_by   when "Remind all" was last used on the Memo, and by whom.
--   remind_memo(memo)                           HR and Super Admin only. Sends a MEMO_REMINDER notification to
--                                               everyone who was asked to sign the Memo's current Version, has not
--                                               signed, and is not a deleted employee; then records the time and
--                                               the person. Returns { sent, reminded_at }.
--
-- The signing list itself needs no new rule: memo_acknowledgements is already readable only by its own
-- employee and by HR and Super Admin (#1581), so nobody else can read who has signed.
--
-- SAFE TO RUN AT ANY TIME, against a live frontend of any version: two new nullable columns and a function.
-- Idempotent.
-- ==============================================================================

alter table public.memos add column if not exists last_reminded_at timestamptz;
alter table public.memos add column if not exists last_reminded_by uuid references public.employees(id) on delete set null;

create or replace function public.remind_memo(p_memo_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_actor uuid := public.get_employee_id();
  v_memo public.memos;
  v_subject text;
  v_version_id uuid;
  v_sent integer;
  v_now timestamptz := now();
begin
  if v_actor is null or not public.memo_is_poster() then
    raise exception 'Only HR and Super Admin can remind people about a Memo.' using errcode = '42501';
  end if;

  select * into v_memo from public.memos m where m.id = p_memo_id for update;
  if not found then
    raise exception 'remind_memo: Memo not found' using errcode = '42501';
  end if;

  select v.id, v.subject into v_version_id, v_subject
    from public.memo_versions v
   where v.memo_id = v_memo.id and v.version = v_memo.current_version;

  with sent as (
    insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id)
    select a.employee_id, v_actor, 'MEMO_REMINDER', 'Please sign Memo ' || v_memo.number, v_subject, v_memo.id::text
      from public.memo_acknowledgements a
      join public.employees e on e.id = a.employee_id
     where a.version_id = v_version_id
       and a.signed_at is null
       and not coalesce(e.is_deleted, false)
    returning 1
  )
  select count(*)::integer into v_sent from sent;

  update public.memos
     set last_reminded_at = v_now, last_reminded_by = v_actor
   where id = v_memo.id;

  return jsonb_build_object('sent', v_sent, 'reminded_at', v_now);
end;
$function$;

revoke all on function public.remind_memo(uuid) from public, anon;
grant execute on function public.remind_memo(uuid) to authenticated;
