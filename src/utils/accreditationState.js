// The words of a supplier's accreditation state, as the database works it out (#2001): the IPAS, the
// Canvass and the supplier page all say it the same way.
import { formatDateOnly } from "./formatDate";

export function accreditationWord({ state, renewing, renewing_since: since }) {
  if (state === "not_accredited") return "Not accredited";
  if (state === "accredited") return "Accredited";
  if (!renewing) return "Expired";
  return since ? `Renewing since ${formatDateOnly(since)}` : "Renewing";
}
