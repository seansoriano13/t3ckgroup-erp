// What sits in "2 · Payments" and what sits in "3 · Costs" (ADR 0063). The Payments section is a queue: every open
// ask, for the product and for charges alike, and under it the charges nobody asked for yet. The Costs section holds
// what is already paid. An ask leaves the queue the moment the payment or charge that pays it is recorded.

import { isBlankCharge } from "./ipasDocuments";
import { askPriorityRank, chargeAsks, openAsks } from "./ipasPaymentAsk";

/** Every open ask, most urgent first; the same urgency keeps the oldest first. */
export const paymentQueue = (ipas) => openAsks(ipas).sort((a, b) => askPriorityRank(a.priority) - askPriorityRank(b.priority));

/** The charges already paid: every one with an amount. */
export const paidCharges = (ipas) => (ipas?.charges ?? []).filter((charge) => !isBlankCharge(charge));

/**
 * "Not asked yet": the blank charges an import IPAS starts with, as reminders, so a usual charge is not forgotten.
 * A reminder hides while its kind has an open ask or a paid charge, and comes back when that ask is withdrawn or that
 * charge is removed. One that carries a file is never hidden, so the file is not lost from sight.
 */
export function notAskedYet(ipas) {
  const covered = new Set([...chargeAsks(ipas).map((ask) => ask.charge_kind_id), ...paidCharges(ipas).map((charge) => charge.kind_id)].filter(Boolean));
  return (ipas?.charges ?? []).filter((charge) => isBlankCharge(charge) && (charge.attachment_url || !covered.has(charge.kind_id)));
}

/** The names of the reminders, as the Draft Landed Cost says them. */
export const notAskedYetNames = (ipas) => notAskedYet(ipas).map((charge) => charge.kindLabel).filter(Boolean);
