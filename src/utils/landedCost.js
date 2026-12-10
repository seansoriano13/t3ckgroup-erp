/**
 * Small shared helpers for IPAS money (#244). Pure: no network, no React.
 *
 * Landed Cost itself is worked out in one place only, the database
 * (`_ipas_landed_cost`, migration 20261019210000, #283): the IPAS page reads it
 * through `ipas_landed_cost`, the Costing Matrix and the SOR summary through
 * `ipas_line_landed_costs`. The fake database's copy of that maths lives in
 * src/test/stubs/landedCostFake.js, and the policy tier holds the two equal.
 */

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

/** The pesos of a foreign payment: amount x rate, to the centavo. Null when there is no rate. */
export function pesosFromRate(amount, rate) {
  const a = finiteNumber(amount);
  const r = finiteNumber(rate);
  return a === null || r === null ? null : fromCents(Math.round(a * r * 100));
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

/**
 * The one line under a Draft saying why it is still a Draft (#1643, ADR 0059), or null when the figure is Final or
 * not available. Each reason that holds is said, in the same order everywhere: an ask not paid yet, an ask left out
 * for its currency, a supplier ask not paid yet, a payment without pesos, not marked final yet.
 */
export function landedCostWhy(landedCost) {
  if (!landedCost || landedCost.status !== "provisional") return null;
  const reasons = landedCost.reasons ?? {};
  const asks = landedCostOpenAsks(landedCost);
  const noPesos = reasons.paymentsWithoutPesos ?? landedCost.estimates?.length ?? 0;
  const notMarked = reasons.notMarkedFinal ?? true;
  const parts = [];
  if (asks.counted > 0) parts.push(`${asks.counted === 1 ? "an ask is" : `${asks.counted} asks are`} not paid yet and counted at the amount asked`);
  if (asks.leftOut > 0) parts.push(`${asks.leftOut === 1 ? "an ask is left out because of its currency" : `${asks.leftOut} asks are left out because of their currency`}`);
  if (asks.supplier > 0) parts.push(`${asks.supplier === 1 ? "an ask for the supplier is" : `${asks.supplier} asks for the supplier are`} not paid yet`);
  if (noPesos > 0) parts.push(`${noPesos === 1 ? "a payment has" : `${noPesos} payments have`} no pesos taken from the bank yet`);
  if (notMarked) parts.push("it is not marked final yet");
  if (parts.length === 0) return null;
  const last = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `Draft because ${last}.`;
}
