// Words for the similar finished contracts on the Bid Decision (#1991). The database decides what is listed.
import { daysText } from "./stillTime";

/** Why one is listed, in order. Each piece is only there when the database sent it. */
export function similarReasons(reasons = {}) {
  const products = [...new Set(reasons.products ?? [])];
  // A word already inside a named product says nothing new.
  const named = products.join(" ").toLowerCase();
  const words = (reasons.words ?? []).filter((word) => !named.includes(word));
  return [
    reasons.client && "Same client",
    products.length > 0 && `Same product: ${products.slice(0, 2).join(", ")}${products.length > 2 ? ` and ${products.length - 2} more` : ""}`,
    words.length > 0 && `Same words: ${words.slice(0, 3).join(", ")}`,
    reasons.sale_type && `Same sale type: ${reasons.sale_type}`,
    reasons.size && "Similar size",
  ].filter(Boolean);
}

/** How long it took, against its deadline. */
export function similarTiming({ done_on: done, days_taken: taken, days_late: late }) {
  if (!done) return "No delivery day recorded.";
  const against = late === null || late === undefined ? "no deadline recorded" : late === 0 ? "on the deadline" : `${daysText(Math.abs(late))} ${late > 0 ? "after" : "before"} the deadline`;
  if (taken === null || taken === undefined) return `Delivered ${against}.`;
  return `Delivered ${daysText(taken)} after award, ${against}.`;
}

const REPAIR_STATE = { open: "still open", fixed: "fixed", replaced: "replaced", returned: "returned", written_off: "written off" };

export const similarRepair = (repair) => `${repair.product}: ${repair.fault} (${REPAIR_STATE[repair.state] ?? repair.state})`;

/** "Nothing came back" is only said when the viewer was told about both. */
export const nothingWentWrong = ({ came_back: back, missing }) => Array.isArray(back) && Array.isArray(missing) && back.length === 0 && missing.length === 0;

export const SIMILAR_CHANGE = { hidden: "Marked not similar", shown: "Shown again", added: "Added by hand", removed: "Removed" };

export const similarRef = (sor) => [sor.sor_code, sor.sales_reference].filter(Boolean).join(" · ") || "SOR";
