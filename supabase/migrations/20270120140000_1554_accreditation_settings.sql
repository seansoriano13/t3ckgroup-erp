-- ==============================================================================
-- 20270120140000_1554_accreditation_settings.sql
--
-- Supplier Accreditation settings on screen (#1554, spec #1547):
--   accreditation_document_types  Purchasing access and Super Admins add, rename,
--                                 reorder, mark and retire papers
--   accreditation_group_access    Super Admins only: it decides who opens bank
--                                 and tax papers
-- Nothing is deleted. Staff-only and result papers (CRIF) keep those two marks:
-- no client is granted them on update, and a new paper cannot carry them.
-- Every change writes an Activity Log line.
-- SAFE TO RUN more than once.
-- ==============================================================================

create unique index if not exists accreditation_document_types_label_key
  on public.accreditation_document_types (lower(btrim(label)));

-- 1. Who may write -------------------------------------------------------------

-- Those who edit the list read it too, even with no group open to their role.
drop policy if exists accreditation_document_types_read on public.accreditation_document_types;
create policy accreditation_document_types_read on public.accreditation_document_types
  for select to authenticated
  using (public.accreditation_can_read() or public.has_purchasing_access() or coalesce(public.is_super_admin(), false));

drop policy if exists accreditation_document_types_insert on public.accreditation_document_types;
create policy accreditation_document_types_insert on public.accreditation_document_types
  for insert to authenticated
  with check (key is null and not staff_only and not has_result
              and (public.has_purchasing_access() or coalesce(public.is_super_admin(), false)));

drop policy if exists accreditation_document_types_update on public.accreditation_document_types;
create policy accreditation_document_types_update on public.accreditation_document_types
  for update to authenticated
  using (public.has_purchasing_access() or coalesce(public.is_super_admin(), false))
  with check (public.has_purchasing_access() or coalesce(public.is_super_admin(), false));

grant insert (label, group_no, asked_of, required_for, expires, staff_only, has_result, sort, active)
  on public.accreditation_document_types to authenticated;
grant update (label, group_no, asked_of, required_for, expires, sort, active)
  on public.accreditation_document_types to authenticated;

drop policy if exists accreditation_group_access_update on public.accreditation_group_access;
create policy accreditation_group_access_update on public.accreditation_group_access
  for update to authenticated
  using (coalesce(public.is_super_admin(), false))
  with check (coalesce(public.is_super_admin(), false));

grant update (can_open, can_review) on public.accreditation_group_access to authenticated;

-- 2. History -------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._accreditation_kind_mark(p_kind text, p_asked text[], p_required text[])
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select case when p_kind = any (p_required) then 'Required'
              when p_kind = any (p_asked) then 'Optional'
              else 'Not asked' end;
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_document_types_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_supplier text := public._accreditation_kind_mark('supplier', new.asked_of, new.required_for);
  v_construction text := public._accreditation_kind_mark('construction_supplier', new.asked_of, new.required_for);
  v_changes text[] := '{}';
  v_text text;
begin
  -- Trigger only. A seed or a service write has nobody to name.
  if v_actor is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_text := 'Added Accreditation Document "' || new.label || '" (group ' || new.group_no
      || ', Supplier: ' || v_supplier || ', Construction Supplier: ' || v_construction || ')';
  else
    if old.label is distinct from new.label then
      v_changes := v_changes || ('renamed from "' || old.label || '"');
    end if;
    if old.group_no <> new.group_no then
      v_changes := v_changes || ('group ' || old.group_no || ' to ' || new.group_no);
    elsif old.sort <> new.sort then
      v_changes := v_changes || (case when new.sort < old.sort then 'moved up' else 'moved down' end);
    end if;
    if public._accreditation_kind_mark('supplier', old.asked_of, old.required_for) <> v_supplier then
      v_changes := v_changes || ('Supplier: ' || public._accreditation_kind_mark('supplier', old.asked_of, old.required_for) || ' to ' || v_supplier);
    end if;
    if public._accreditation_kind_mark('construction_supplier', old.asked_of, old.required_for) <> v_construction then
      v_changes := v_changes || ('Construction Supplier: ' || public._accreditation_kind_mark('construction_supplier', old.asked_of, old.required_for) || ' to ' || v_construction);
    end if;
    if old.expires <> new.expires then
      v_changes := v_changes || (case when new.expires then 'now has an expiry date' else 'no longer has an expiry date' end);
    end if;
    if old.active <> new.active then
      v_changes := v_changes || (case when new.active then 'offered again' else 'retired' end);
    end if;
    if cardinality(v_changes) = 0 then
      return new;
    end if;
    v_text := 'Accreditation Document "' || new.label || '": ' || array_to_string(v_changes, ', ');
  end if;

  insert into system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'SETTINGS', 'accreditation_document_types', v_text, 'SYSTEM',
          jsonb_build_object('document_type_id', new.id));
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public._accreditation_group_access_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := get_employee_id();
  v_changes text[] := '{}';
begin
  -- Trigger only. A seed or a service write has nobody to name.
  if v_actor is null then
    return new;
  end if;
  if old.can_open <> new.can_open then
    v_changes := v_changes || (case when new.can_open then 'can now open it' else 'can no longer open it' end);
  end if;
  if old.can_review <> new.can_review then
    v_changes := v_changes || (case when new.can_review then 'now reviews it' else 'no longer reviews it' end);
  end if;
  if cardinality(v_changes) = 0 then
    return new;
  end if;

  insert into system_audit_logs (author_id, entity_type, entity_id, content, type, metadata)
  values (v_actor, 'SETTINGS', 'accreditation_group_access',
          'Accreditation access, '
            || case new.group_no when 1 then 'Legal & Business Registration'
                                 when 2 then 'Tax & Financial Documents'
                                 else 'Company Profile, Capabilities & Compliance' end
            || ': ' || initcap(new.role) || ' ' || array_to_string(v_changes, ' and '),
          'SYSTEM',
          jsonb_build_object('group_no', new.group_no, 'role', new.role,
                             'can_open', new.can_open, 'can_review', new.can_review));
  return new;
end;
$function$
;

drop trigger if exists accreditation_document_types_history on public.accreditation_document_types;
create trigger accreditation_document_types_history
  after insert or update on public.accreditation_document_types
  for each row execute function public._accreditation_document_types_history();

drop trigger if exists accreditation_group_access_history on public.accreditation_group_access;
create trigger accreditation_group_access_history
  after update on public.accreditation_group_access
  for each row execute function public._accreditation_group_access_history();

revoke all on function public._accreditation_kind_mark(text, text[], text[]) from public, anon, authenticated;
revoke all on function public._accreditation_document_types_history() from public, anon, authenticated;
revoke all on function public._accreditation_group_access_history() from public, anon, authenticated;

-- 3. Drafts follow the list ----------------------------------------------------

-- As in 20270120100000, except that a paper with a file keeps its group: moving
-- a paper in settings must not change who opens a file already sent for it.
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

  insert into accreditation_papers as p (accreditation_id, doc_type_id, label, group_no, required, expires, staff_only, has_result, sort)
  select p_id, t.id, t.label, t.group_no, v_kind = any (t.required_for), t.expires, t.staff_only, t.has_result, t.sort
    from accreditation_document_types t
   where t.active and v_kind = any (t.asked_of)
  on conflict (accreditation_id, doc_type_id) do update
    set label = excluded.label,
        group_no = case when exists (select 1 from accreditation_paper_files f where f.paper_id = p.id)
                        then p.group_no else excluded.group_no end,
        required = excluded.required,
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
