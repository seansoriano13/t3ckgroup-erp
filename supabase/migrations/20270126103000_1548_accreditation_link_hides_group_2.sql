-- ==============================================================================
-- 20270126103000_1548_accreditation_link_hides_group_2.sql
--
-- The supplier link never opens a Tax & Financial (group 2) file, in any status
-- (#1548): Purchasing may copy the link but may not open group 2.
--   accreditation_supplier_open         says which files can be opened; returns the
--                                       applicant's own saved bank details, the account
--                                       number as its last four only (maintainer, 2026-12-23)
--   accreditation_supplier_save         unchanged in effect
--   accreditation_supplier_file_ticket  no 'open' of a group 2 file
-- Sending and replacing group 2 papers is unchanged. Same signatures, so the
-- grants stay.
-- ==============================================================================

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
      'details', a.details,
      -- The applicant's own saved bank details, without the account number.
      'bank', coalesce((
        select jsonb_object_agg(v.key, v.value)
          from accreditation_bank_details b
         cross join lateral jsonb_each_text(b.details) v
         where b.accreditation_id = a.id and v.value <> '' and v.key <> 'account_number'
      ), '{}'::jsonb),
      -- Only its end ever leaves through the link. Same rule as maskAccountNumber() on the
      -- IPAS print: a number of four characters or fewer is masked whole.
      'account_number_masked', (
        select case when length(n.compact) > 4 then '•••• ' || right(n.compact, 4) else '••••' end
          from accreditation_bank_details b
         cross join lateral (select regexp_replace(b.details ->> 'account_number', '[[:space:]-]', '', 'g') as compact) n
         where b.accreditation_id = a.id and n.compact <> ''
      ),
      'papers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'label', p.label, 'group_no', p.group_no, 'required', p.required, 'expires', p.expires,
          'can_edit', public._accreditation_paper_editable(a.id, p.id),
          -- A Tax & Financial (group 2) file is never opened through the token.
          'can_open', p.group_no <> 2,
          'file', (select jsonb_build_object('name', f.file_name, 'size', f.size_bytes,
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
