import { supabase } from "../lib/supabase";

/** The side menu's Beta tags a Super Admin switched on or off: menu entry key -> true or false. */
export const navBetaService = {
  async get() {
    const { data, error } = await supabase.from("app_settings").select("nav_beta").eq("id", true).maybeSingle();
    if (error) throw error;
    return data?.nav_beta ?? {};
  },

  /** Reads the saved tags first, so a change made by someone else meanwhile is kept. */
  async set(key, on) {
    const saved = await navBetaService.get();
    const { data, error } = await supabase
      .from("app_settings")
      .update({ nav_beta: { ...saved, [key]: on }, updated_at: new Date().toISOString() })
      .eq("id", true)
      .select("nav_beta");
    if (error) throw error;
    // The database filters out an update it refuses, so no row back means not allowed.
    if (!data?.length) throw new Error("Only Super Admins can change Beta tags.");
    return data[0].nav_beta;
  },
};
