-- ============================================================================
-- #1661 (parent #1660): only the person themselves can become a Canvass's Canvasser.
-- A Canvass printout carries the Canvasser's stored signature (#1598). The Canvasser is filled in when the Canvass
-- opens (the request's Purchasing Incharge, else whoever opened it) and a Purchasing person can take it over. Naming
-- anyone else is refused here, so a signature only prints on a Canvass its owner was given or took on.
-- A direct database connection or the service role (no signed-in employee) is not held to it, as with the SOR guard.
-- Re-created from its latest body (20261205100000) with only the Canvasser check added. Safe to run twice.
-- ============================================================================

create or replace function public.request_canvasses_keep_number()
returns trigger
language plpgsql
as $$
begin
  if new.number is distinct from old.number then
    raise exception 'A Canvass number is never changed.' using errcode = '42501';
  end if;
  if new.request_id is distinct from old.request_id then
    raise exception 'A Canvass stays on its Purchase Request.' using errcode = '42501';
  end if;
  -- #1661: you can make yourself the Canvasser, never someone else.
  if new.canvasser_id is distinct from old.canvasser_id
     and auth.role() is distinct from 'service_role'
     and auth.uid() is not null
     and new.canvasser_id is distinct from public.get_employee_id() then
    raise exception 'You can make yourself the Canvasser, but not someone else.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end
$$;
