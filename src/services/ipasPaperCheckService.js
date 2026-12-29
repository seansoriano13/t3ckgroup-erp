import { supabase } from "@/lib/supabase";

/** Purchasing's side of the supplier's paper check (#2007). Every write is a database function. */
const call = async (name, args) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
};

// Every column the database lets a signed-in person read; the token hash is not one of them.
const CHECK_COLUMNS = "id, ipas_id, version, facts, state, tries_used, expires_at, created_at, answered_at, cancelled_at";

export const ipasPaperCheckService = {
  /** The IPAS's checks, newest first, each with the answers of its latest try by fact. */
  async list(ipasId) {
    const [checks, answers] = await Promise.all([
      supabase.from("ipas_paper_checks").select(CHECK_COLUMNS).eq("ipas_id", ipasId).order("version", { ascending: false }),
      supabase.from("ipas_paper_check_answers").select("*").eq("ipas_id", ipasId),
    ]);
    if (checks.error) throw checks.error;
    if (answers.error) throw answers.error;
    return (checks.data ?? []).map((check) => ({
      ...check,
      answers: Object.fromEntries(
        (answers.data ?? []).filter((a) => a.check_id === check.id && a.try_no === check.tries_used).map((a) => [a.fact_key, a]),
      ),
    }));
  },
  /** `{ check_id, token, expires_at }`. The token is given this once. */
  create: (ipasId, facts) => call("ipas_paper_check_create", { p_ipas_id: ipasId, p_facts: facts }),
  cancel: (checkId) => call("ipas_paper_check_cancel", { p_check_id: checkId }),
  setCorrection: (answerId, correctBy, note) =>
    call("ipas_paper_check_set_correction", { p_answer_id: answerId, p_correct_by: correctBy || null, p_note: note || null }),
};
