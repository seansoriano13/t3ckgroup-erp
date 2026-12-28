import { supabase } from "../lib/supabase";

/** Calls one database function and gives back its answer, or throws its error. */
export async function callRpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}
