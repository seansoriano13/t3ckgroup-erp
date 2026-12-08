-- #1539 (spec #1534): the Warehouse-made Packing List (PKL_) is retired.
--
-- Nothing is deleted: packing_lists, packing_list_boxes, packing_list_contents and every saved row stay.
-- The one change is that no new Packing List can be made, by any door (packing_list_create,
-- sor_request_packing_list, a direct insert, the service role). A trigger holds for every role.
--
-- Safe to run twice.

create or replace function public.packing_lists_refuse_new()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'packing_lists: Packing Lists are no longer used. The supplier''s Packing List goes on the Transmittal.'
    using errcode = '42501';
end;
$$;

revoke all on function public.packing_lists_refuse_new() from public, anon, authenticated;

drop trigger if exists packing_lists_refuse_new on public.packing_lists;
create trigger packing_lists_refuse_new
  before insert on public.packing_lists
  for each row execute function public.packing_lists_refuse_new();

comment on function public.packing_lists_refuse_new() is
  '#1539: Packing Lists are retired. Saved rows stay; a new one is refused.';
