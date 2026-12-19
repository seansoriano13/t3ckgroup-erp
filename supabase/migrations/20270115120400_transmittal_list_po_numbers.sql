-- 20270115120400_transmittal_list_po_numbers.sql
-- The Transmittals list searches by P0 number. It read the numbers through each line's IPAS,
-- which comes back empty for a reader who can't read that IPAS (the Warehouse, Technical, or
-- Purchasing off the deal team), so a P0 search found nothing for them. The slip page already
-- names them through transmittal_line_refs; this gives the list the same, for many slips at once.
-- Returns one jsonb object { transmittal id: [P0 numbers] } for the slips the caller may read,
-- so the 1,000-row read cap never cuts it. Idempotent.

create or replace function public.transmittal_list_po_numbers(p_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'transmittal_list_po_numbers: not signed in' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(x.transmittal_id, x.po_numbers)
      from (
        select l.transmittal_id, jsonb_agg(distinct i.po_number) as po_numbers
          from public.transmittal_lines l
          join public.ipas i on i.id = l.ipas_id
         where l.transmittal_id = any(coalesce(p_ids, '{}'))
           and i.po_number is not null
           and public.transmittal_can_read(l.transmittal_id)
         group by l.transmittal_id
      ) x
  ), '{}'::jsonb);
end;
$$;

revoke all on function public.transmittal_list_po_numbers(uuid[]) from public, anon;
grant execute on function public.transmittal_list_po_numbers(uuid[]) to authenticated;
