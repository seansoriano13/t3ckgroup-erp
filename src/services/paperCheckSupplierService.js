import { supabase } from "@/lib/supabase";

/**
 * The supplier's side of the paper check (#2007): no login, both calls carry the link's token.
 * The database answers `{ ok: false, reason }` rather than raising, so its brake on wrong tokens counts.
 */
const MESSAGES = {
  closed: "This link is closed.",
  rate_limited: "Too many tries. Please wait a minute, then try again.",
  incomplete: "Fill in every box, then send again.",
  failed: "Something went wrong. Please try again.",
};

const call = async (name, args) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(MESSAGES.failed);
  if (data?.ok) return data;
  const refusal = new Error(MESSAGES[data?.reason] ?? MESSAGES.failed);
  refusal.reason = data?.reason;
  throw refusal;
};

export const paperCheckSupplierService = {
  open: (token) => call("supplier_paper_check_open", { p_token: token }),
  submit: (token, answers) => call("supplier_paper_check_submit", { p_token: token, p_answers: answers }),
};
