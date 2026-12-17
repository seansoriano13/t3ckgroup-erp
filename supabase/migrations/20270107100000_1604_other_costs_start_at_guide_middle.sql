-- #1604 (spec #1587, decision 6): a new S0 Evaluation starts its five usual Other costs rows at the cost
-- guide's middle value.
--
--   * AFTER INSERT on costing_matrices: for each usual category (Labor, Logistics & Transportation,
--     Equipment & Tools, Permits/Insurance/Compliance, Overhead) it adds one cost row named after the category,
--     with abc_pct = halfway between the guide's low and high percent, read from costing_cost_categories at
--     that moment. Covers both ways an evaluation is created (a SOR's, and a standalone S0).
--   * The peso amount is worked by the existing percent-row trigger (#963): blank until the ABC is typed, then
--     it follows the ABC. A typed amount or percent replaces the row's values as it does today.
--   * Existing evaluations are not touched: no backfill, so no approval or Bid Decision is cleared. The screen
--     shows the middle percent as a grey suggestion on an empty usual line instead.
--   * Later changes to the guide's ranges move no saved row (the percent is copied, not linked).
--
-- SAFE TO RUN AT ANY TIME. Idempotent: create or replace, drop-then-create for the trigger.

create or replace function public.costing_matrices_seed_usual_costs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was text := coalesce(current_setting('costing.bypass', true), '');
begin
  -- Trusted write, like the other seeding of a new evaluation; costing_enforce_bands judges only what people type.
  perform set_config('costing.bypass', 'on', true);

  insert into public.costing_cost_rows (matrix_id, position, description, quantity, category_key, abc_pct)
  select new.id,
         row_number() over (order by k.sort, k.key),
         k.label,
         1,
         k.key,
         round((k.low_pct + k.high_pct) / 2, 2)
    from public.costing_cost_categories k
   where k.key in ('labor', 'logistics', 'equipment', 'permits', 'overhead')
     and not exists (select 1 from public.costing_cost_rows r where r.matrix_id = new.id and r.category_key = k.key);

  perform set_config('costing.bypass', v_was, true);
  return null;
end;
$$;

revoke all on function public.costing_matrices_seed_usual_costs() from public, anon, authenticated;

drop trigger if exists costing_matrices_seed_usual_costs on public.costing_matrices;
create trigger costing_matrices_seed_usual_costs after insert on public.costing_matrices
  for each row execute function public.costing_matrices_seed_usual_costs();
