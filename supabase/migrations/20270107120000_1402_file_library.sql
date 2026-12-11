-- Files (spec #1399, #1402): one list of the files people attached in modules, so they can be found, opened and
-- picked again instead of uploaded twice. Nothing is copied or moved; this reads the places that already hold
-- files. The caller sees a file only when they could read the record it sits on: the same rule as each table's
-- own read policy (sor_log_read, can_read_purchase_request, ipas_can_read, transmittal_can_read,
-- committee_task_visible). It is a definer function on purpose: under row security the jsonb filters are not
-- leakproof, so every row would run its policy. Candidates are gathered and filtered first, access is worked
-- out once per record, and only then are the rows joined.
CREATE OR REPLACE FUNCTION public.file_library(p_query text DEFAULT NULL::text, p_module text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(url text, name text, mime_type text, bytes bigint, module text, record_id uuid, record_label text, uploaded_by jsonb, uploaded_at timestamp with time zone, storage_path text, total_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_viewer uuid := public.get_employee_id();
  v_super boolean := coalesce(public.is_super_admin(), false);
  v_ipas boolean;
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_module text := nullif(upper(btrim(coalesce(p_module, ''))), '');
begin
  if v_viewer is null then
    return;
  end if;

  v_ipas := coalesce(public.ipas_can_read(), false);
  if nullif(btrim(coalesce(p_query, '')), '') is not null then
    v_pattern := '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
  with cand as materialized (
    -- Files on SOR notes (metadata.attachments).
    select 'SOR'::text as c_module, l.opportunity_id as c_record, l.stage_visit_id as c_visit,
           nullif(btrim(a.value->>'url'), '') as c_url, null::text as c_path,
           coalesce(nullif(btrim(a.value->>'name'), ''), 'File') as c_name,
           nullif(a.value->>'type', '') as c_mime,
           case when a.value->>'bytes' ~ '^[0-9]{1,15}$' then (a.value->>'bytes')::bigint end as c_bytes,
           l.author_id as c_by, l.created_at as c_at
      from public.sales_opportunity_logs l
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(l.metadata->'attachments') = 'array' then l.metadata->'attachments' else '[]'::jsonb end
      ) a(value)
     where (v_module is null or v_module = 'SOR')
       and l.metadata ? 'attachments'
       and coalesce(l.metadata->>'removed', '') <> 'true'
       and jsonb_typeof(a.value) = 'object'
       and coalesce(a.value->>'linked', '') <> 'true'
    union all
    -- Files in a Purchase Request's Chat.
    select 'PURCHASE_REQUEST', m.request_id, null::uuid,
           nullif(btrim(a.value->>'url'), ''), null::text,
           coalesce(nullif(btrim(a.value->>'name'), ''), 'File'),
           nullif(a.value->>'type', ''),
           case when a.value->>'bytes' ~ '^[0-9]{1,15}$' then (a.value->>'bytes')::bigint end,
           m.author_id, m.created_at
      from public.purchase_request_messages m
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(m.metadata->'attachments') = 'array' then m.metadata->'attachments' else '[]'::jsonb end
      ) a(value)
     where (v_module is null or v_module = 'PURCHASE_REQUEST')
       and m.metadata ? 'attachments'
       and coalesce(m.metadata->>'removed', '') <> 'true'
       and jsonb_typeof(a.value) = 'object'
       and coalesce(a.value->>'linked', '') <> 'true'
    union all
    -- Files in an IPAS Chat.
    select 'IPAS', m.ipas_id, null::uuid,
           nullif(btrim(a.value->>'url'), ''), null::text,
           coalesce(nullif(btrim(a.value->>'name'), ''), 'File'),
           nullif(a.value->>'type', ''),
           case when a.value->>'bytes' ~ '^[0-9]{1,15}$' then (a.value->>'bytes')::bigint end,
           m.author_id, m.created_at
      from public.ipas_messages m
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(m.metadata->'attachments') = 'array' then m.metadata->'attachments' else '[]'::jsonb end
      ) a(value)
     where (v_module is null or v_module = 'IPAS')
       and v_ipas
       and m.metadata ? 'attachments'
       and coalesce(m.metadata->>'removed', '') <> 'true'
       and jsonb_typeof(a.value) = 'object'
       and coalesce(a.value->>'linked', '') <> 'true'
    union all
    -- Files on an IPAS: its documents, its payments and its Compliance Requirements.
    select 'IPAS', d.ipas_id, null::uuid, nullif(btrim(f.url), ''), null::text,
           coalesce(nullif(btrim(f.file_name), ''), 'File'), null::text, null::bigint, f.created_by, f.created_at
      from public.ipas_document_files f
      join public.ipas_documents d on d.id = f.document_id
     where (v_module is null or v_module = 'IPAS') and v_ipas
    union all
    select 'IPAS', p.ipas_id, null::uuid, nullif(btrim(f.url), ''), null::text,
           coalesce(nullif(btrim(f.file_name), ''), 'File'), null::text, null::bigint, f.created_by, f.created_at
      from public.ipas_payment_files f
      join public.ipas_payments p on p.id = f.payment_id
     where (v_module is null or v_module = 'IPAS') and v_ipas
    union all
    select 'IPAS', r.ipas_id, null::uuid, nullif(btrim(f.url), ''), null::text,
           coalesce(nullif(btrim(f.file_name), ''), 'File'), null::text, null::bigint, f.created_by, f.created_at
      from public.ipas_compliance_requirement_files f
      join public.ipas_compliance_requirements r on r.id = f.requirement_id
     where (v_module is null or v_module = 'IPAS') and v_ipas
    union all
    -- Files in a Transmittal's Chat.
    select 'TRANSMITTAL', m.transmittal_id, null::uuid,
           nullif(btrim(a.value->>'url'), ''), null::text,
           coalesce(nullif(btrim(a.value->>'name'), ''), 'File'),
           nullif(a.value->>'type', ''),
           case when a.value->>'bytes' ~ '^[0-9]{1,15}$' then (a.value->>'bytes')::bigint end,
           m.author_id, m.created_at
      from public.transmittal_messages m
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(m.metadata->'attachments') = 'array' then m.metadata->'attachments' else '[]'::jsonb end
      ) a(value)
     where (v_module is null or v_module = 'TRANSMITTAL')
       and m.metadata ? 'attachments'
       and coalesce(m.metadata->>'removed', '') <> 'true'
       and jsonb_typeof(a.value) = 'object'
       and coalesce(a.value->>'linked', '') <> 'true'
    union all
    -- Packing list files kept with a Transmittal. They sit in private storage: the path, not a link.
    select 'TRANSMITTAL', f.transmittal_id, null::uuid, null::text, nullif(btrim(f.storage_path), ''),
           coalesce(nullif(btrim(f.file_name), ''), 'File'), nullif(f.mime_type, ''), f.size_bytes, f.added_by, f.created_at
      from public.transmittal_packing_files f
     where (v_module is null or v_module = 'TRANSMITTAL')
    union all
    -- Files in a Group Task's Chat. HR notes are never listed.
    select 'GROUP_TASK', m.task_id, null::uuid,
           nullif(btrim(a.value->>'url'), ''), null::text,
           coalesce(nullif(btrim(a.value->>'name'), ''), 'File'),
           nullif(a.value->>'type', ''),
           case when a.value->>'bytes' ~ '^[0-9]{1,15}$' then (a.value->>'bytes')::bigint end,
           m.author_id, m.created_at
      from public.committee_task_activity m
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(m.metadata->'attachments') = 'array' then m.metadata->'attachments' else '[]'::jsonb end
      ) a(value)
     where (v_module is null or v_module = 'GROUP_TASK')
       and m.type <> 'HR_NOTE'
       and m.metadata ? 'attachments'
       and coalesce(m.metadata->>'removed', '') <> 'true'
       and jsonb_typeof(a.value) = 'object'
       and coalesce(a.value->>'linked', '') <> 'true'
  ),
  matched as materialized (
    select c.*
      from cand c
     where (c.c_url is not null or c.c_path is not null)
       and (v_pattern is null or c.c_name ilike v_pattern escape '\')
  ),
  -- Access, worked out once per record (and once per SOR visit list), not once per file.
  sor_ok as materialized (
    select s.id as o_id, public.sor_access_level(s.id) as o_level
      from public.sales_opportunities s
     where s.id in (select u.c_record from matched u where u.c_module = 'SOR')
       and not coalesce(s.is_deleted, false)
  ),
  sor_visits as materialized (
    select o.o_id, v.id as v_id
      from sor_ok o
      cross join lateral public.sor_visible_visit_ids(o.o_id) v(id)
     where not v_super
  ),
  pr_ok as materialized (
    select r.id as p_id
      from public.purchase_requests r
     where r.id in (select u.c_record from matched u where u.c_module = 'PURCHASE_REQUEST')
       and public.can_read_purchase_request(r.id)
  ),
  tr_ok as materialized (
    select t.id as t_id
      from public.transmittals t
     where t.id in (select u.c_record from matched u where u.c_module = 'TRANSMITTAL')
       and public.transmittal_can_read(t.id)
  ),
  gt_ok as materialized (
    select g.id as g_id
      from public.committee_tasks g
     where g.id in (select u.c_record from matched u where u.c_module = 'GROUP_TASK')
       and public.committee_task_visible(g.id)
  ),
  ipas_ok as materialized (
    select i.id as i_id
      from public.ipas i
     where v_ipas
       and i.id in (select u.c_record from matched u where u.c_module = 'IPAS')
  ),
  allowed as (
    select u.*
      from matched u
     where case u.c_module
       when 'SOR' then
         exists (select 1 from sor_ok o where o.o_id = u.c_record)
         and (
           v_super
           or (u.c_visit is not null and exists (select 1 from sor_visits sv where sv.o_id = u.c_record and sv.v_id = u.c_visit))
           or (u.c_visit is null and exists (select 1 from sor_ok o where o.o_id = u.c_record and o.o_level in ('full', 'participant')))
         )
       when 'PURCHASE_REQUEST' then exists (select 1 from pr_ok p where p.p_id = u.c_record)
       when 'IPAS' then exists (select 1 from ipas_ok i where i.i_id = u.c_record)
       when 'TRANSMITTAL' then exists (select 1 from tr_ok t where t.t_id = u.c_record)
       when 'GROUP_TASK' then exists (select 1 from gt_ok g where g.g_id = u.c_record)
       else false
     end
  ),
  -- The same file in the same record is listed once: the first time it was put there that the viewer may see.
  uniq as (
    select distinct on (w.c_module, w.c_record, coalesce(w.c_url, w.c_path)) w.*
      from allowed w
     order by w.c_module, w.c_record, coalesce(w.c_url, w.c_path), w.c_at, w.c_name
  ),
  paged as (
    select a.*, count(*) over () as a_total
      from uniq a
     order by a.c_at desc, a.c_name, coalesce(a.c_url, a.c_path)
     limit v_limit offset v_offset
  )
  select pg.c_url, pg.c_name, pg.c_mime, pg.c_bytes, pg.c_module, pg.c_record,
         case pg.c_module
           when 'SOR' then (select concat_ws(' · ', nullif(btrim(s.sales_reference), ''), s.client_name)
                              from public.sales_opportunities s where s.id = pg.c_record)
           when 'PURCHASE_REQUEST' then (select coalesce(nullif(btrim(r.pr_number), ''), nullif(btrim(r.title), ''), 'Purchase Request')
                                           from public.purchase_requests r where r.id = pg.c_record)
           when 'IPAS' then (select i.number from public.ipas i where i.id = pg.c_record)
           when 'TRANSMITTAL' then (select t.number from public.transmittals t where t.id = pg.c_record)
           when 'GROUP_TASK' then (select g.title from public.committee_tasks g where g.id = pg.c_record)
         end,
         (select jsonb_build_object('id', e.id, 'name', e.name) from public.employees e where e.id = pg.c_by),
         pg.c_at, pg.c_path, pg.a_total
    from paged pg
   order by pg.c_at desc, pg.c_name, coalesce(pg.c_url, pg.c_path);
end;
$function$;

revoke all on function public.file_library(text, text, integer, integer) from public, anon;
grant execute on function public.file_library(text, text, integer, integer) to authenticated, service_role;
