-- IPAS Status remark (Purchasing feedback 2026-11-29): a short note next to the IPAS Status that says
-- where the order really is ("Waiting for the forwarder's booking", "Delivered to site, missing 2 boxes"),
-- so the bosses see it on the list without opening the record. Written by the same people who set the
-- Status; every change is posted in the IPAS's Chat.

alter table public.ipas add column if not exists status_remark text;
alter table public.ipas add column if not exists status_remark_by uuid references public.employees(id);
alter table public.ipas add column if not exists status_remark_at timestamptz;

comment on column public.ipas.status_remark is
  'A short note beside the IPAS Status saying where the order really is; blank when none. Set through ipas_set_status_remark.';

create or replace function public.ipas_set_status_remark(p_ipas_id uuid, p_remark text)
returns public.ipas
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public._ipas_status_writer('ipas_set_status_remark');
  v_row public.ipas;
  v_text text := nullif(btrim(coalesce(p_remark, '')), '');
  v_from text;
begin
  if v_text is not null and char_length(v_text) > 500 then
    raise exception 'ipas_set_status_remark: keep the remark under 500 characters' using errcode = '22023';
  end if;

  v_row := public._ipas_lock_open('ipas_set_status_remark', p_ipas_id);
  v_from := v_row.status_remark;
  if v_from is not distinct from v_text then
    return v_row;
  end if;

  update public.ipas
     set status_remark = v_text,
         status_remark_by = case when v_text is null then null else v_actor end,
         status_remark_at = case when v_text is null then null else now() end
   where id = v_row.id
  returning * into v_row;

  perform public._ipas_write_event(v_row.id, v_actor, 'status_remark_changed', jsonb_build_object('from', v_from, 'to', v_text));

  return v_row;
end;
$$;

revoke all on function public.ipas_set_status_remark(uuid, text) from public, anon;
grant execute on function public.ipas_set_status_remark(uuid, text) to authenticated;
