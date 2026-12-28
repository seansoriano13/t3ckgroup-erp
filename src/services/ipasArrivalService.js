import { supabase } from "../lib/supabase";

/** The expected arrival day of an IPAS (#2004). The database decides who may write it. */
export const ipasArrivalService = {
  /** Sets the day; a reason is needed to change one that exists. Returns the IPAS row. */
  async set(id, date, reason = "") {
    const { data, error } = await supabase.rpc("ipas_set_expected_arrival", {
      p_ipas_id: id,
      p_date: date,
      p_reason: reason.trim() || null,
    });
    if (error) throw error;
    return data;
  },

  /** Skips the question until the next Manila day. */
  async skip(id) {
    const { data, error } = await supabase.rpc("ipas_skip_expected_arrival", { p_ipas_id: id });
    if (error) throw error;
    return data;
  },

  /** Every change of the day, newest first: `{ id, old_on, new_on, reason, changed_at, changer }`. */
  async history(id) {
    const { data, error } = await supabase
      .from("ipas_expected_arrivals")
      .select("id, old_on, new_on, reason, changed_at, changer:employees!ipas_expected_arrivals_changed_by_fkey(id, name)")
      .eq("ipas_id", id)
      .order("changed_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
};
