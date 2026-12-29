// The words of the supplier page (#1996).
import { accreditationWord } from "./accreditationState";
import { formatDateOnly } from "./formatDate";

const days = (n) => `${n} day${Number(n) === 1 ? "" : "s"}`;

/** "Promised 20 days, took 30". A missing side is said, never guessed. */
export function promisedTook({ promised_days: promised, took_days: took, done }) {
  const missing = done ? "delivery days not known" : "not delivered yet";
  if (promised == null) return took == null ? missing[0].toUpperCase() + missing.slice(1) : `No promise, took ${days(took)}`;
  return `Promised ${days(promised)}, ${took == null ? missing : `took ${took}`}`;
}

export const PROBLEM_KINDS = {
  needs_attention: { label: "Need Attention", theme: "red", amount: (n) => `Quantity ${n}` },
  short: { label: "Short", theme: "amber", amount: (n) => `${n} missing` },
  late: { label: "Late", theme: "red", amount: (n) => `${days(n)} over` },
};

export function accreditationSummary(state) {
  if (!state) return null;
  if (state.state === "not_accredited") return "Not accredited";
  const word = accreditationWord(state);
  return state.valid_until ? `${word} (valid until ${formatDateOnly(state.valid_until)})` : word;
}

export const ordersSummary = (orders) => orders && `${orders.total} (${orders.open} open, ${orders.done} done)`;

/** The averages, over orders that have both days; null for someone who sees no orders. */
export function deliverySummary(orders) {
  if (!orders) return null;
  if (!orders.timed) return "Days not known yet";
  if (!orders.compared) return `Took ${days(orders.avg_took)} on average`;
  return `Promised ${days(orders.avg_promised)}, took ${orders.avg_took_compared} on average`;
}

export const offersSummary = ({ total, won }) => (total ? `${total}, ${won} won` : "None");

export function problemsSummary({ needs_attention: attention, short, late }) {
  const parts = [late && `${late} late`, attention && `${attention} need${attention === 1 ? "s" : ""} attention`, short && `${short} short`].filter(Boolean);
  return parts.length ? parts.join(", ") : "None";
}

/**
 * Whether a problem's day is one the Canvass's line counts: the last 12 months by the Manila day, as
 * canvass_supplier_history reckons them. `now` is for tests.
 */
export function inLastTwelveMonths(day, now = new Date()) {
  if (!day) return false;
  const [year, month, date] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(now).split("-");
  // A year before Feb 29 is Feb 28, as the database says it.
  return day >= `${year - 1}-${month}-${month === "02" && date === "29" ? "28" : date}`;
}

/**
 * The Canvass's one line about a supplier's past (#1997), from a `canvass_supplier_history` row:
 * "No orders yet", the problems of the last 12 months, or null when there is nothing to say.
 */
export function canvassHistoryText(row) {
  if (!row) return null;
  // A typed name nobody linked has no Odoo id: its orders can't be found.
  if (row.no_orders) return row.odoo_supplier_id === null ? "No orders yet: not linked to Odoo" : "No orders yet";
  const count = (n, one, many) => n > 0 && `${n} ${n === 1 ? one : many}`;
  const parts = [
    count(row.late, "late order", "late orders"),
    count(row.damaged, "damaged item", "damaged items"),
    count(row.short, "short item", "short items"),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** One paper's standing: on file or not, its expiry, and Technical's or Finance's result. */
export function paperLine({ required, on_file: onFile, expires_on: expiresOn, result }) {
  return [
    onFile ? "On file" : required ? "Missing" : "Not sent",
    expiresOn && `expires ${formatDateOnly(expiresOn)}`,
    result && { pass: "Pass", flag: "Flag", not_done: "Not done" }[result],
  ]
    .filter(Boolean)
    .join(" · ");
}
