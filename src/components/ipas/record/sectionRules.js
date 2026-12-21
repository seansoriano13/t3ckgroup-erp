// When "1 · Order" and "2 · Payments" are done, in one place (#923). The section rows read these through the digest.

import { notAskedYet, paymentQueue } from "@/utils/ipasPaymentQueue";

const filled = (value) => value !== null && value !== undefined && String(value).trim() !== "";

/** Order is done when Supplier's name, P.I # and P.I/QT Amount are all filled. */
export function orderProgress(ipas) {
  const missing = [
    !filled(ipas?.contact) && "Supplier's name",
    !filled(ipas?.piNumber) && "P.I #",
    !filled(ipas?.piQtAmount) && "P.I/QT Amount",
  ].filter(Boolean);
  return { done: missing.length === 0, missing, detail: missing.length === 0 ? "Filled in" : `Needs ${missing.join(", ")}` };
}

/**
 * Payments is a queue (ADR 0063): done once something is paid and nothing waits in it, asked for or not asked yet.
 * A missing proof or missing pesos is said by the paid rows in 3 · Costs and by the rail.
 */
export function paymentsProgress(ipas) {
  const toPay = paymentQueue(ipas).length;
  const notAsked = notAskedYet(ipas).length;
  const paid = (ipas?.payments ?? []).length;
  const done = paid > 0 && toPay === 0 && notAsked === 0;
  const detail = toPay > 0 ? `${toPay} to pay` : notAsked > 0 ? `${notAsked} not asked yet` : paid > 0 ? "Nothing to pay" : "No payments yet";
  return { done, toPay, notAsked, paid, detail };
}
