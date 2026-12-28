// The part of a contract a client keeps back until the warranty ends, and the same part of every share (#1912).
import { formatPHP } from "../../../constants/sor";
import { cutName, formatPercent, releaseName } from "./commissionView";

export const WARRANTY_HELP = "The client keeps this part of the contract until the warranty ends. The same part of every share waits, and joins a release as the client returns it, in one payment or several.";

/** When the contract value came down to the part kept back, or below it. */
export const COVERS_CONTRACT = "The part kept back is now the whole contract value or more, so the first part pays nothing. Check the contract value and the amount kept back.";

export const WARRANTY_STATE = {
  waiting: { label: "Waiting", theme: "amber" },
  partly_returned: { label: "Partly returned", theme: "amber" },
  returned: { label: "Returned", theme: "green" },
  not_returned: { label: "Not returned", theme: "mauve" },
};

/** What a button and a badge call it when the client keeps the rest for good. */
export const REST_IS_GONE = "The rest will not come back";

/** How the status badge reads. Finished, but not all of it came back: it says so. */
export const warrantyBadge = ({ state, closed }) =>
  state === "returned" && closed ? { label: REST_IS_GONE, theme: "mauve", title: "Finished: the client returned a part, and will not return the rest." } : WARRANTY_STATE[state];

/** That a part came back and the rest is still with the client, in a few words; nothing otherwise. */
export const stillWithClient = ({ state, waitsPercent }) => (state === "partly_returned" ? `${formatPercent(waitsPercent)} still waits for the client` : "");

const total = (list, of) => list.reduce((sum, x) => sum + of(x), 0);
const cents = (amount) => Math.round(amount * 100) / 100;

/** What was already paid of someone's part kept back, on every release that is approved. */
export const alreadyPaid = ({ lines = [] }) => cents(total(lines.filter((l) => l.settled || l.paidOutside), (l) => l.paid));

/** Someone's part kept back (#2028): what was `paid`, what comes `next` (on the draft, or back and waiting for a release), and what the client `still` has. */
export function warrantyPieces({ state, comesBack, lines = [], pending = 0 }) {
  const draft = lines.filter((l) => !l.settled && !l.paidOutside);
  const open = state === "waiting" || state === "partly_returned";
  return { paid: alreadyPaid({ lines }), next: cents(total(draft, (l) => l.paid) + pending), still: open ? Math.max(0, cents(comesBack - total(lines, (l) => l.amount) - pending)) : 0 };
}

/** Several pieces to tell apart: paid on more than one release, or not all of it back yet. */
const inPieces = ({ state, lines = [], pending = 0 }) => state === "partly_returned" || lines.length + (pending > 0 ? 1 : 0) > 1;

/** What waits of a person's own share on one SOR, in a few words. `waits` is the whole part, `comesBack` what is paid of it. */
export function warrantyNote(warranty) {
  const { state, waits, comesBack, paid = comesBack } = warranty;
  if (state === "waiting") return `${formatPHP(waits)} waits for the warranty`;
  if (state === "not_returned") return `${formatPHP(waits)} is not paid: the client never returned it`;
  if (!inPieces(warranty)) return `${formatPHP(paid)} from the part kept back`;
  const pieces = warrantyPieces(warranty);
  const says = [[pieces.paid, "paid"], [pieces.next, "next"], [pieces.still, "still waits"]].filter(([amount]) => amount > 0).map(([amount, words]) => `${formatPHP(amount)} ${words}`);
  return `From the part kept back: ${says.join(", ") || formatPHP(0)}`;
}

/** What a person gets on an SOR in all, from `mine` of the SOR or a row of their page: the part paid first and the part kept back, each after its own cuts. */
export const paidInAll = ({ paid, warranty }) => paid + (warranty?.paid ?? 0);

/** What the client never returned of someone's share: no cut, and never paid. */
export const neverCame = (warranty) => (warranty ? warranty.waits - warranty.comesBack : 0);

const listed = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);

/** The sentences about the waiting part under someone's amount. `hold` is the SOR's `warrantyHold`. */
export function warrantySentence(warranty, hold, mine) {
  if (!warranty || !(warranty.waits > 0)) return "";
  const { schedule, state } = hold;
  if (state === "waiting") return ` Another ${formatPHP(warranty.waits)} waits until the client returns the part kept back for the warranty.`;
  if (state === "not_returned") return ` The client never returned the part kept back for the warranty, so ${mine ? "your" : "their"} other ${formatPHP(warranty.waits)} is not paid.`;
  const cuts = warranty.cuts.map((c) => ` ${cutName(c)}: less ${formatPHP(c.amount)}. ${/[.!?]$/.test(c.reason) ? c.reason : `${c.reason}.`}`).join("");
  const never = neverCame(warranty) >= 0.005 ? ` The client will not return the rest, so ${formatPHP(neverCame(warranty))} is not paid.` : "";
  const on = (release) => (release ? ` on the ${releaseName(release)} release` : "");
  if (!inPieces({ ...warranty, state })) {
    const settled = schedule?.onRelease && schedule.release.status !== "draft";
    return ` Another ${formatPHP(warranty.paid)} ${settled ? "was paid" : "would come"}${on(schedule?.release)}, from the part kept back for the warranty.${cuts}${never}`;
  }
  const { lines = [], pending = 0 } = warranty;
  const { still } = warrantyPieces({ ...warranty, state });
  const says = lines.map((l) => `${formatPHP(l.paid)} ${l.paidOutside ? "was paid outside the app" : `${l.settled ? "was paid" : "would come"}${on(l.release)}`}`);
  if (pending > 0) says.push(`${formatPHP(pending)} joins a later release`);
  if (still > 0) says.push(`${formatPHP(still)} waits until the client returns it`);
  return ` From the part kept back for the warranty, ${listed(says)}.${cuts}${never}`;
}

/** What a line that pays some of the part kept back leaves of someone's share: paid before it, and left after it. */
export const beforeAndLeft = ({ before = 0, left = 0 }) => [before > 0 && `${formatPHP(before)} was paid before`, left > 0 && `${formatPHP(left)} is left after this`].filter(Boolean).join(", ");

/** How a release line of either part names it. Nothing for an SOR with nothing kept back. */
export const partName = (line) =>
  line.part === "warranty" ? "Part kept back for the warranty" : line.hold ? `Without the ${formatPercent(line.hold.percent)} kept back` : undefined;
