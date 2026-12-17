import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";

/**
 * The Purchasing Dashboard (#322). The database works out the groups and
 * decides who may read them (Purchasing access, Finance access, Super Admins);
 * this only fetches the rows and the names behind their Buyer and Canvasser ids.
 * No money is ever sent.
 */
export const purchasingDashboardService = {
  async rows() {
    // Read in pages: the server stops a list at 1,000 rows without an error.
    // The order only keeps the pages from overlapping; the page sorts the rows itself.
    return fetchAllRows(() =>
      supabase
        .rpc("purchasing_dashboard_rows")
        .order("grp", { ascending: true })
        .order("target_kind", { ascending: true })
        .order("target_id", { ascending: true })
        .order("opportunity_id", { ascending: true }),
    );
  },

  /** Names for the Buyer and Canvasser filters, keyed by employee id. */
  async names(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return {};
    const { data, error } = await supabase.from("employees").select("id, name").in("id", unique);
    if (error) throw error;
    return Object.fromEntries((data ?? []).map((row) => [row.id, row.name]));
  },
};
