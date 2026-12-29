import { supabase } from "@/lib/supabase";

/** The bank account check (#2003). Every write is a database function: it decides who may and writes the history. */
const call = async (name, args) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
};

export const ipasAccountCheckService = {
  /** Why payment is stopped on an IPAS and its check, or null when the caller may not read bank details. */
  async state(ipasId) {
    const { data, error } = await supabase.rpc("ipas_account_check_state", { p_ipas_id: ipasId });
    // Unknown reads as open: the database still refuses a payment, with a sentence.
    return error ? null : (data ?? null);
  },
  recordCall: (ipasId, { spokeTo, calledOn, numberSource }) =>
    call("ipas_account_record_call", { p_ipas_id: ipasId, p_spoke_to: spokeTo, p_called_on: calledOn || null, p_number_source: numberSource }),
  confirm: (checkId) => call("ipas_account_confirm", { p_check_id: checkId }),
  reject: (ipasId) => call("ipas_account_reject", { p_ipas_id: ipasId }),

  /** Every checked or waiting account, newest first. Row level security returns nothing to anyone else. */
  async list() {
    const { data, error } = await supabase
      .from("ipas_account_checks")
      .select(
        "id, ipas_id, account_last4, status, spoke_to, called_on, number_source, confirmed_at, rejected_at, grandfathered, created_at," +
          " ipas:ipas!ipas_account_checks_ipas_id_fkey(number, odoo_copy)," +
          " caller:employees!ipas_account_checks_called_by_fkey(name)," +
          " confirmer:employees!ipas_account_checks_confirmed_by_fkey(name)," +
          " rejecter:employees!ipas_account_checks_rejected_by_fkey(name)",
      )
      .is("superseded_at", null)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
};
