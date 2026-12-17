import { supabase } from "../lib/supabase";

/**
 * "Awarded" (#746, spec #735): an SOR with a Date of Award. The Date of Award
 * itself is set elsewhere (the Notice of Award move or the Deal Team typing it).
 * The notice about it is the Notice of Award Stage's "tell people" list, sent by
 * the database (#1401); this reads the dates for the Purchase Requests list and
 * the Purchasing Dashboard badge.
 */
export const sorAwardService = {
  /** A Map of SOR id to Date of Award for the SORs that have one. A failed read leaves the badge out. */
  async forSors(opportunityIds) {
    const ids = [...new Set((opportunityIds ?? []).filter(Boolean))];
    if (ids.length === 0) return new Map();
    // A database function, not a table read: sor_read hides SORs the Purchasing user is not on.
    const { data, error } = await supabase.rpc("sor_award_dates", { p_opportunity_ids: ids });
    if (error) return new Map();
    return new Map((data ?? []).map((row) => [row.id, row.date_of_award]));
  },
};
