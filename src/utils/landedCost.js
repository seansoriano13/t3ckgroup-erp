/**
 * Small shared helpers for IPAS money (#244). Pure: no network, no React.
 *
 * Landed Cost itself is worked out in one place only, the database
 * (`_ipas_landed_cost`, migration 20261019210000, #283): the IPAS page reads it
 * through `ipas_landed_cost`, the Costing Matrix and the SOR summary through
 * `ipas_line_landed_costs`. The fake database's copy of that maths lives in
 * src/test/stubs/landedCostFake.js, and the policy tier holds the two equal.
 */

import { extendedCentavos, pesosFromCentavos } from "./costingMath";

/** A finite number, or null. Numeric columns can arrive as strings. */
export function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * IPAS money is added in whole centavos so a long column never drifts. These are the only
 * conversions: figures, totals, the export and the Costing Matrix page all use them.
 */
export const toCents = (n) => Math.round(n * 100);
export const fromCents = (cents) => cents / 100;

/** Adds pesos (or any currency) exactly, to the centavo. */
export const sumPesos = (values) => fromCents(values.reduce((sum, v) => sum + toCents(v), 0));

/**
 * The rate of a payment: the forex rate it was paid at, or (an old payment) its pesos divided by its
 * amount. Null when neither is known.
 */
export function paymentRate(payment) {
  const stored = finiteNumber(payment?.forex_rate);
  if (stored !== null && stored > 0) return stored;
  const php = finiteNumber(payment?.php_debited);
  const amount = finiteNumber(payment?.amount);
  return php !== null && amount !== null && amount > 0 ? php / amount : null;
}

/**
 * The pesos of a foreign payment: amount x rate, to the centavo, rounded half away from zero as the
 * database's round(amount * rate, 2) does. Null when there is no rate. Multiplied exactly (M6):
 * Math.round(amount * rate * 100) lost a centavo on halves (0.36 x 56.125 gave 20.20, not 20.21),
 * so a prefilled peso amount was saved a centavo off the database's own figure.
 */
export function pesosFromRate(amount, rate) {
  const a = finiteNumber(amount);
  const r = finiteNumber(rate);
  return a === null || r === null ? null : pesosFromCentavos(extendedCentavos(r, a));
}

/**
 * What a payment cost in pesos: amount x the forex rate it was paid at (the database reads it the
 * same way), or the stored pesos of an old payment with no rate. Null when neither is known.
 */
export function paymentPesos(payment) {
  const rate = finiteNumber(payment?.forex_rate);
  const amount = finiteNumber(payment?.amount);
  if (rate !== null && rate > 0 && amount !== null) return pesosFromRate(amount, rate);
  return finiteNumber(payment?.php_debited);
}

/**
 * The blended rate of several payments: all their pesos over all their amounts, so a bigger
 * payment weighs more. Payments with no rate are left out. Null when none has one.
 */
export function blendedRate(payments = []) {
  let pesos = 0;
  let amount = 0;
  for (const payment of payments) {
    const rate = paymentRate(payment);
    const paid = finiteNumber(payment?.amount);
    if (rate === null || paid === null || paid <= 0) continue;
    pesos += paid * rate;
    amount += paid;
  }
  return amount > 0 ? pesos / amount : null;
}

/**
 * The one Forex rate of a foreign IPAS: the blended rate of its payments, worked out and never typed.
 * It is an estimate while any payment still has blank pesos: the pesos taken from the bank (PHP debited)
 * are empty, even when a rate is typed or prefilled for that payment. Null for a PHP IPAS or with no rate yet.
 */
export function forexRate(payments = [], currency) {
  if (isPhpCurrency(currency)) return null;
  const rate = blendedRate(payments);
  if (rate === null) return null;
  const estimate = payments.some((payment) => finiteNumber(payment?.php_debited) === null);
  return { rate, estimate, text: `${rate.toFixed(2)}${estimate ? " (estimate)" : ""}` };
}

/** Whether the PO's currency is the peso. Anything else, or none, is foreign. */
export function isPhpCurrency(currency) {
  return String(currency ?? "").trim().toUpperCase() === "PHP";
}

/**
 * A payment's PHP value: its PHP debited on a foreign PO, its amount on a PHP
 * PO (null when a foreign payment has no PHP debited).
 */
export function paymentPhp(payment, isPhp) {
  if (isPhp) return finiteNumber(payment?.amount);
  return paymentPesos(payment);
}

/**
 * The one map of Landed Cost's status code to the word a person reads (ADR 0059): Draft, Final or Not available.
 * Nothing else. The stored code for a Draft stays "provisional".
 */
export const LANDED_COST_MARK_LABEL = { provisional: "Draft", final: "Final", unavailable: "Not available" };

/** The mark Landed Cost carries wherever it is read (ADR 0059): Draft, Final or Not available. Nothing else. */
export function landedCostMarkLabel(landedCost) {
  if (!landedCost || landedCost.status === "unavailable") return LANDED_COST_MARK_LABEL.unavailable;
  return landedCost.status === "final" ? LANDED_COST_MARK_LABEL.final : LANDED_COST_MARK_LABEL.provisional;
}

/**
 * The open asks behind a Draft (#1643): `{ count, counted, leftOut, supplier, names }`. `counted` joined the pool,
 * `leftOut` could not for their currency, `supplier` (Down payment, Balance, Full payment) add nothing to the pool.
 * All of them keep the figure a Draft. Names are each ask's kind, once.
 */
export function landedCostOpenAsks(landedCost) {
  const open = landedCost?.reasons?.openAsks;
  const items = open?.items ?? [];
  const names = [...new Set(items.map((item) => item.kind).filter(Boolean))];
  const count = open?.count ?? 0;
  const counted = open?.countedCount ?? 0;
  const leftOut = open?.leftOutCount ?? 0;
  return { count, counted, leftOut, supplier: Math.max(count - counted - leftOut, 0), names };
}

/** "A", "A and B", "A, B and C". A kind named more than once reads "Freight (2)". */
export function namesList(names = []) {
  const counts = new Map();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  const words = [...counts].map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-03" reads "Dec 3, 2026"; anything else as it is. */
const rateDay = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ""));
  return match ? `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}` : String(value ?? "");
};

/** The charges nobody asked for yet, by kind (ADR 0060): `{ count, names }`. They have no amount and count as zero in a Draft. */
export function landedCostBlankCharges(landedCost) {
  const blank = landedCost?.reasons?.blankCharges;
  const items = blank?.items ?? [];
  return { count: blank?.count ?? items.length, names: items.map((item) => item.kind).filter(Boolean) };
}

/**
 * The one line under a Draft saying why it is still a Draft (#1643, ADR 0059, ADR 0060), or null when the figure is
 * Final or not available. Each reason that holds is said, in the same order everywhere, and every unpaid ask is named,
 * so the team knows what to chase: asks not paid yet, asks left out for their currency, supplier asks not paid yet,
 * charges not asked yet, nothing paid yet, payments without pesos, not marked final yet.
 *
 * `reminders` are the names of the charges not asked yet as the record lists them (`notAskedYetNames`): it leaves out
 * a kind already asked for or paid. Without it, every blank charge the figure names is said. Up to three are named;
 * more are counted, since 2 · Payments lists them (ADR 0063).
 */
export function landedCostWhy(landedCost, reminders = null) {
  if (!landedCost || landedCost.status !== "provisional") return null;
  const reasons = landedCost.reasons ?? {};
  const items = reasons.openAsks?.items ?? [];
  const counted = items.filter((item) => item.counted).map((item) => item.kind);
  const leftOut = items.filter((item) => item.inPool !== false && !item.counted).map((item) => item.kind);
  const supplier = items.filter((item) => item.inPool === false).map((item) => item.kind);
  const blank = reminders ? { count: reminders.length, names: reminders } : landedCostBlankCharges(landedCost);
  const noPesos = reasons.paymentsWithoutPesos ?? landedCost.estimates?.length ?? 0;
  const notMarked = reasons.notMarkedFinal ?? true;
  const are = (list) => (list.length === 1 ? "is" : "are");
  const parts = [];
  if (counted.length > 0) parts.push(`${namesList(counted)} ${are(counted)} not paid yet and counted at the amount asked`);
  if (leftOut.length > 0) parts.push(`${namesList(leftOut)} ${are(leftOut)} left out because there is no rate for ${leftOut.length === 1 ? "its" : "their"} currency`);
  if (supplier.length > 0) parts.push(`the ${namesList(supplier)} ${supplier.length === 1 ? "ask is" : "asks are"} not paid yet`);
  if (blank.count > 0) {
    const names = blank.count <= 3 ? namesList(blank.names) : "";
    parts.push(`${names || `${blank.count} ${blank.count === 1 ? "charge" : "charges"}`} ${blank.count === 1 ? "is" : "are"} not asked yet and counted as zero`);
  }
  if (reasons.noPaymentsYet) {
    const rate = landedCost.rate;
    const day = rate?.rateDate ? ` of ${rateDay(rate.rateDate)}` : "";
    parts.push(`nothing is paid yet, so the goods are converted at the ${landedCost.currency ? `${landedCost.currency} ` : ""}Reference Rate${day}`);
  }
  if (noPesos > 0) parts.push(`${noPesos === 1 ? "a payment has" : `${noPesos} payments have`} no pesos taken from the bank yet`);
  if (notMarked) parts.push("it is not marked final yet");
  if (parts.length === 0) return null;
  // A part can hold its own list of names, so the parts are kept apart with semicolons.
  const text = parts.length > 1 ? `${parts.slice(0, -1).join("; ")}; and ${parts[parts.length - 1]}` : parts[0];
  return `Draft because ${text}.`;
}
