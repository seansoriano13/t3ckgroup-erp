-- allow-out-of-order: a hotfix for production, which does not have staging's 20270118 migrations yet; nothing in them touches Memos.
-- ==============================================================================
-- 20270117110000_memo_picture_edits.sql
--
-- A Memo picture can be cropped, turned and flipped, and taken back to the original later. Two functions change,
-- no table does. Safe to run twice, and safe beside the old app, which sends no edit.
--
--   memo_clean_pictures()   a picture may also carry "source" (the untouched original's file) and "edit" (how it
--                           was changed: rotate, flipH, flipV and the crop, as parts of the turned picture).
--                           Both or neither. "path" stays the picture everyone sees.
--   memo_pdf_readable()     the original opens for HR and Super Admin only, so what was cropped out stays hidden
--                           from everyone else, also when an earlier Version showed the whole picture.
-- ==============================================================================

create or replace function public.memo_clean_pictures(p_pictures jsonb)
returns jsonb
language plpgsql
immutable
set search_path to public, pg_temp
as $function$
declare
  v_clean jsonb := '[]'::jsonb;
  v_picture jsonb;
  v_edit jsonb;
  v_crop jsonb;
  v_one jsonb;
begin
  if p_pictures is null then
    return v_clean;
  end if;
  if jsonb_typeof(p_pictures) <> 'array' then
    raise exception 'The pictures must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_pictures) > 20 then
    raise exception 'A Memo can have at most 20 pictures.' using errcode = '22023';
  end if;

  for v_picture in select x.picture from jsonb_array_elements(p_pictures) with ordinality as x(picture, place) order by x.place loop
    if jsonb_typeof(v_picture) <> 'object' or btrim(coalesce(v_picture ->> 'path', '')) = '' then
      raise exception 'A picture is missing its file.' using errcode = '22023';
    end if;
    v_one := jsonb_build_object(
      'path', v_picture ->> 'path',
      'name', coalesce(nullif(btrim(v_picture ->> 'name'), ''), 'Picture')
    );

    v_edit := nullif(v_picture -> 'edit', 'null'::jsonb);
    if v_edit is not null or btrim(coalesce(v_picture ->> 'source', '')) <> '' then
      v_crop := v_edit -> 'crop';
      if btrim(coalesce(v_picture ->> 'source', '')) = ''
         or jsonb_typeof(v_edit) is distinct from 'object'
         or jsonb_typeof(v_crop) is distinct from 'object'
         or coalesce(v_edit ->> 'rotate', '') not in ('0', '90', '180', '270')
         or jsonb_typeof(v_edit -> 'flipH') is distinct from 'boolean'
         or jsonb_typeof(v_edit -> 'flipV') is distinct from 'boolean'
         or jsonb_typeof(v_crop -> 'x') is distinct from 'number'
         or jsonb_typeof(v_crop -> 'y') is distinct from 'number'
         or jsonb_typeof(v_crop -> 'w') is distinct from 'number'
         or jsonb_typeof(v_crop -> 'h') is distinct from 'number'
      then
        raise exception 'A picture''s edit is not complete.' using errcode = '22023';
      end if;
      v_one := v_one || jsonb_build_object(
        'source', v_picture ->> 'source',
        'edit', jsonb_build_object(
          'rotate', (v_edit ->> 'rotate')::integer,
          'flipH', v_edit -> 'flipH',
          'flipV', v_edit -> 'flipV',
          'crop', jsonb_build_object('x', v_crop -> 'x', 'y', v_crop -> 'y', 'w', v_crop -> 'w', 'h', v_crop -> 'h')
        )
      );
    end if;

    v_clean := v_clean || jsonb_build_array(v_one);
  end loop;
  return v_clean;
end;
$function$;

revoke all on function public.memo_clean_pictures(jsonb) from public, anon, authenticated;

create or replace function public.memo_pdf_readable(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public, storage
as $$
  select public.get_employee_id() is not null
    and exists (
      select 1 from public.memo_versions v
       where v.pdf_path = p_name
          or (public.memo_is_poster() and v.pictures @> jsonb_build_array(jsonb_build_object('source', p_name)))
          or (
            v.pictures @> jsonb_build_array(jsonb_build_object('path', p_name))
            -- Shown whole in an earlier Version, cropped in the current one: the whole picture closes to readers.
            and (
              public.memo_is_poster()
              or not exists (
                select 1
                  from public.memos m
                  join public.memo_versions now_shown on now_shown.memo_id = m.id and now_shown.version = m.current_version
                 where m.id = v.memo_id
                   and now_shown.pictures @> jsonb_build_array(jsonb_build_object('source', p_name))
              )
            )
          )
    );
$$;

revoke all on function public.memo_pdf_readable(text) from public, anon;
grant execute on function public.memo_pdf_readable(text) to authenticated;
