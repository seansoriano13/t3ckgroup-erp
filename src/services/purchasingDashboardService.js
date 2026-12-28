import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";

/**
 * The Purchasing Dashboard (#322). The database works out the groups and
 * decides who may read them (Purchasing access, Finance access, Super Admins);
 * this only fetches the rows and the names behind their Buyer and Canvasser ids.
 * The tracker's rows carry no money.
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

  /** Paid but not here (#2005), longest wait first. Amounts come back null for those who may not see them. */
  async paidNotHere() {
    return fetchAllRows(() =>
      supabase
        .rpc("paid_not_here_rows")
        .order("days_waited", { ascending: false })
        .order("ipas_number", { ascending: true })
        .order("ipas_id", { ascending: true }),
    );
  },

  /** Total needed (#2006): one row per Requested Item still to buy. No prices. */
  async totalNeeded() {
    return fetchAllRows(() => supabase.rpc("total_needed_rows").order("item_id", { ascending: true }));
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
