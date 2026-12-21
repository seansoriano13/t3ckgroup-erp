// The rows of "Paid" in 3 · Costs (ADR 0063): the payments to the supplier and the charges, in one shape, so both read
// the same way and add up to one total in pesos.

import { formatAmount } from "@/utils/ipas";
import { ipasFigures, realPercent } from "@/utils/ipasFigures";
import { paymentKindWithPercent } from "@/utils/ipasPaymentPercent";
import { paidCharges } from "@/utils/ipasPaymentQueue";
import { numberPayments, paymentProofFiles } from "@/utils/ipasPayments";
import { finiteNumber, isPhpCurrency, paymentPhp, sumPesos, toCents } from "@/utils/landedCost";

const php = (value) => formatAmount(value, "PHP");

/**
 * `{ product, charges }`, each a list of
 *   { key, type: "payment" | "charge", raw, name, date, method, checkNo, amount, rate, pesos, fees, feeParts, total, files, beforeApproval, note }
 * `total` is the pesos plus the bank fees; null while a foreign payment has no pesos yet.
 */
export function paidRows(ipas) {
  const isPhp = isPhpCurrency(ipas.currency);
  const owed = ipasFigures(ipas).amount;
  const product = numberPayments(ipas.payments ?? []).map(({ payment, number }) => {
    const pesos = paymentPhp(payment, isPhp);
    const fees = payment.charge_fee_php ?? 0;
    return {
      key: payment.id,
      type: "payment",
      raw: payment,
      name: `${number} · ${paymentKindWithPercent(payment.kind, realPercent(toCents(payment.amount ?? 0), owed) ?? payment.percent_of_order)}`,
      date: payment.paid_on,
      method: payment.methodLabel ?? null,
      checkNo: payment.check_no ?? null,
      amount: formatAmount(payment.amount, ipas.currency),
      rate: !isPhp && payment.rate ? payment.rate : null,
      pesos,
      fees,
      feeParts: [["Bank charge", payment.bank_charge_php], ["Doc stamp", payment.doc_stamp_php], ["Misc fee", payment.misc_fee_php]]
        .filter(([, value]) => value)
        .map(([label, value]) => `${label} ${php(value)}`),
      total: pesos === null ? null : sumPesos([pesos, fees]),
      files: paymentProofFiles(payment).map((file) => file.url),
      beforeApproval: Boolean(payment.paid_before_approval),
      note: null,
    };
  });
  const plain = { method: null, checkNo: null, fees: 0, feeParts: [], beforeApproval: false };
  const charges = paidCharges(ipas).map((charge) => {
    const pesos = finiteNumber(charge.amount_php);
    const foreign = charge.currency && charge.amount_foreign && charge.rate;
    return {
      ...plain,
      key: charge.id,
      type: "charge",
      raw: charge,
      name: charge.kindLabel ?? "Charge",
      date: charge.charged_on ?? null,
      amount: foreign ? formatAmount(Number(charge.amount_foreign), charge.currency) : php(pesos),
      rate: foreign ? Number(charge.rate) : null,
      pesos,
      total: pesos,
      files: charge.attachment_url ? [charge.attachment_url] : [],
      note: null,
    };
  });
  // Freight typed on the order itself (1 · Order), when there is one. Billed by the supplier, it is inside the payments already.
  const freight = finiteNumber(ipas.freight_amount);
  if (freight !== null) {
    const billed = Boolean(ipas.freight_billed_by_supplier);
    const pesos = billed ? 0 : (finiteNumber(ipas.landedCost?.totals?.freightPhp) ?? null);
    charges.unshift({
      ...plain,
      key: "freight",
      type: "freight",
      raw: null,
      name: `Freight${ipas.freightService?.label ? ` · ${ipas.freightService.label}` : ""}`,
      date: null,
      amount: formatAmount(freight, ipas.freight_currency || "PHP"),
      rate: null,
      pesos,
      total: pesos,
      files: ipas.freight_attachment_url ? [ipas.freight_attachment_url] : [],
      note: billed ? "Billed by the supplier, inside the payments" : "Typed in 1 · Order",
    });
  }
  return { product, charges };
}

/** What a list of paid rows adds up to in pesos. A payment with no pesos yet adds nothing. */
export const paidTotal = (rows) => sumPesos(rows.map((row) => row.total ?? 0));
