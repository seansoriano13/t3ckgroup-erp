-- ==============================================================================
-- 20270126143000_1554_accreditation_group_2_super_admin.sql
--
-- Only a Super Admin moves an Accreditation Document into or out of group 2,
-- Tax & Financial (#1554): moving one out would let Purchasing, and the supplier
-- link, open bank and tax papers. Purchasing access keeps every other edit,
-- adding a paper to group 2 included.
-- SAFE TO RUN more than once.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public._accreditation_group_2_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  -- Trigger only. Signed-in callers only: a migration or the service role may move a paper.
  if old.group_no <> new.group_no and 2 in (old.group_no, new.group_no)
     and current_user in ('authenticated', 'anon') and not coalesce(public.is_super_admin(), false) then
    raise exception 'Only a Super Admin can move a paper into or out of Tax & Financial.' using errcode = '42501';
  end if;
  return new;
end;
$function$
;

drop trigger if exists accreditation_document_types_group_2_guard on public.accreditation_document_types;
create trigger accreditation_document_types_group_2_guard
  before update on public.accreditation_document_types
  for each row execute function public._accreditation_group_2_guard();

revoke all on function public._accreditation_group_2_guard() from public, anon, authenticated;
