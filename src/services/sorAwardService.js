import { supabase } from "../lib/supabase";
import { PAGE_SIZE } from "../lib/fetchAllRows";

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
    // At most one row per id, so asking for PAGE_SIZE ids at a time keeps each answer under the
    // server's 1,000-row cap; one call for every id lost the badges past the first 1,000.
    const chunks = [];
    for (let i = 0; i < ids.length; i += PAGE_SIZE) chunks.push(ids.slice(i, i + PAGE_SIZE));
    const answers = await Promise.all(
      chunks.map((chunk) => supabase.rpc("sor_award_dates", { p_opportunity_ids: chunk })),
    );
    if (answers.some((a) => a.error)) return new Map();
    return new Map(answers.flatMap((a) => a.data ?? []).map((row) => [row.id, row.date_of_award]));
  },
};
