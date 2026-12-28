// The part of a contract a client keeps back until the warranty ends, and the same part of every share (#1912).
import { formatPHP } from "../../../constants/sor";
import { cutName, formatPercent, releaseName } from "./commissionView";

export const WARRANTY_HELP = "The client keeps this part of the contract until the warranty ends. The same part of every share waits, and joins the first release after the client returns it.";

/** When the contract value came down to the part kept back, or below it. */
export const COVERS_CONTRACT = "The part kept back is now the whole contract value or more, so the first part pays nothing. Check the contract value and the amount kept back.";

export const WARRANTY_STATE = {
  waiting: { label: "Waiting", theme: "amber" },
  returned: { label: "Returned", theme: "green" },
  not_returned: { label: "Not returned", theme: "mauve" },
};

/** How the status badge reads: money that came back only in part says so. */
export const warrantyBadge = ({ state, percent, returnedPercent }) =>
  state === "returned" && returnedPercent < percent ? { label: "Partly returned", theme: "amber" } : WARRANTY_STATE[state];

/** What waits of a person's own share on one SOR, in a few words. `waits` is the whole part, `comesBack` what is paid of it. */
export function warrantyNote({ state, waits, comesBack, paid = comesBack }) {
  if (state === "waiting") return `${formatPHP(waits)} waits for the warranty`;
  if (state === "not_returned") return `${formatPHP(waits)} is not paid: the client never returned it`;
  return `${formatPHP(paid)} from the part kept back`;
}

/** What a person gets on an SOR in all, from `mine` of the SOR or a row of their page: the part paid first and the part kept back, each after its own cuts. */
export const paidInAll = ({ paid, warranty }) => paid + (warranty?.paid ?? 0);

/** What the client never returned of someone's share: no cut, and never paid. */
export const neverCame = (warranty) => (warranty ? warranty.waits - warranty.comesBack : 0);

/** The sentence about the waiting part under someone's amount. `hold` is the SOR's `warrantyHold`. */
export function warrantySentence(warranty, hold, mine) {
  if (!warranty || !(warranty.waits > 0)) return "";
  const { schedule, state } = hold;
  if (state === "waiting") return ` Another ${formatPHP(warranty.waits)} waits until the client returns the part kept back for the warranty.`;
  if (state === "not_returned") return ` The client never returned the part kept back for the warranty, so ${mine ? "your" : "their"} other ${formatPHP(warranty.waits)} is not paid.`;
  const settled = schedule?.onRelease && schedule.release.status !== "draft";
  const on = schedule?.release ? ` on the ${releaseName(schedule.release)} release` : "";
  const cuts = warranty.cuts.map((c) => ` ${cutName(c)}: less ${formatPHP(c.amount)}. ${/[.!?]$/.test(c.reason) ? c.reason : `${c.reason}.`}`).join("");
  return ` Another ${formatPHP(warranty.paid)} ${settled ? "was paid" : "would come"}${on}, from the part kept back for the warranty.${cuts}`;
}

/** How a release line of either part names it. Nothing for an SOR with nothing kept back. */
export const partName = (line) =>
  line.part === "warranty" ? "Part kept back for the warranty" : line.hold ? `Without the ${formatPercent(line.hold.percent)} kept back` : undefined;
