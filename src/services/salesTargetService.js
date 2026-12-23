import { supabase } from "../lib/supabase";

// The yearly sales target and the Sales Target Deduction (#1911). The database works out the result and leaves the
// amounts out for everyone but the full view.

const call = async (name, args = {}) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
};

export const salesTargetService = {
  /** The result so far of the running target year and of the last one until its release is approved; null for someone with no Sales share. */
  getResult: () => call("commission_sales_target"),

  /** Sets the target of the year that starts on this 1 April. Super Admin only, and not once its May release is approved. */
  setTarget: (yearStart, target) => call("commission_set_sales_target", { p_year: yearStart, p_target: target }),

  /** The deduction table, highest result first: `[{ from, to, take }]`. Empty until typed. */
  async getBands() {
    const { data, error } = await supabase.from("commission_sales_target_bands").select("from_percent, to_percent, take_percent").order("from_percent", { ascending: false });
    if (error) throw error;
    return data.map((row) => ({ from: row.from_percent, to: row.to_percent, take: Number(row.take_percent) }));
  },

  /** Sets the whole table at once. Super Admin only; a gap or an overlap is refused. */
  setBands: (bands) => call("commission_set_sales_target_bands", { p_bands: bands }),
};
