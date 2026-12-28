// One IPAS boiled down to what a summary needs: where the money stands, where
// each sign-off stands, and what is still open. The section blocks' headers
// and the decision card all read this, so they say the same thing.

import {
  IPAS_DIRECT_DELIVERY_LABEL,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_EVENT_LABELS,
  IPAS_LANDED_COST_STATUS,
  IPAS_PART_NO,
  IPAS_PRIORITY_LABELS,
  IPAS_PURPOSE_LABELS,
  IPAS_REQUEST_SECTION,
  IPAS_SECTION_7_ROLES,
  IPAS_SOURCE_LABELS,
  IPAS_STATE,
  IPAS_STATUS_LABELS,
  ipasSectionLabel,
} from "@/constants/ipas";
import { formatAmount, statusDayOf } from "@/utils/ipas";
import { billCheckView } from "@/utils/ipasBillCheck";
import { complianceViewOfIpas, complianceWarning } from "@/utils/ipasCompliance";
import { ipasFigures } from "@/utils/ipasFigures";
import { filingChecklist, fileRulesOf, missingDocumentsByPart } from "@/utils/ipasDocuments";
import { FILING_STATUS, SIGNOFF_STATUS, isLandedCostFinal } from "@/utils/ipasSignoffs";
import { notAskedYetNames, paidCharges } from "@/utils/ipasPaymentQueue";
import { formatDay } from "@/utils/ipasPayments";
import { knownRate, likelyPaymentTypo } from "@/utils/likelyTypo";
import { forexRate, LANDED_COST_MARK_LABEL, landedCostMarkLabel, landedCostOpenAsks, landedCostWhy } from "@/utils/landedCost";
import { formatDate } from "@/utils/formatDate.js";
import { filingWaitsOn, gatesFor } from "./gates";
import { orderProgress, paymentsProgress } from "./sectionRules";
import { STATE } from "@/components/record/statePalette";

/** A section's detail beside its state word, from its sign-offs. */
const SIGNOFF_DETAIL = {
  [SIGNOFF_STATUS.NOT_PREPARED]: "Not submitted",
  [SIGNOFF_STATUS.AWAITING_APPROVAL]: "Awaiting approval",
  [SIGNOFF_STATUS.APPROVED]: "Approved",
};

/** Section 4's detail beside its state word. */
const FILING_DETAIL = {
  [FILING_STATUS.WAITING]: null,
  [FILING_STATUS.READY]: "Ready to receive",
  [FILING_STATUS.IN_PROGRESS]: "In progress",
  [FILING_STATUS.FILED]: "Filed",
};

const PLAIN_TITLE = { header: "Header", history: "History" };

const pesos = (value) => formatAmount(value, "PHP");
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const join = (parts) => parts.filter(Boolean).join(" · ");

export function digestIpas(ipas, signerLists = null) {
  const open = ipas.state === IPAS_STATE.OPEN;
  const filed = ipas.state === IPAS_STATE.FILED;
  const cancelled = ipas.state === IPAS_STATE.CANCELLED;

  // Money. Headline amounts live in the figures only; rows say what their section holds.
  const sum = ipas.paymentSummary;
  const lc = ipas.landedCost;
  // Paid charges only: one not asked yet is a reminder, not a charge.
  const charged = paidCharges(ipas).length;
  const poTotal = ipas.lines.reduce((total, line) => total + (Number(line.price_subtotal) || 0), 0);
  const money = {
    currency: ipas.currency,
    isForeign: lc.isForeign,
    lineCount: ipas.lines.length,
    poTotal,
    poTotalText: formatAmount(poTotal, ipas.currency),
    paid: sum.paid,
    paidText: sum.count > 0 ? formatAmount(sum.paid, ipas.currency) : "—",
    paymentCount: sum.count,
    debitedPhpText: sum.count > 0 ? pesos(sum.totalDebitedPhp) : "—",
    chargeCount: charged,
    chargesPhpText: charged > 0 ? pesos(sum.chargesPhp) : "—",
    missingPhp: sum.missingPhp,
    landedStatus: lc.status,
    landedPhp: lc.totals?.landedPhp ?? null,
    // The one mark and its why line (#1643): Draft or Final, said the same wherever the figure shows.
    landedMark: landedCostMarkLabel(lc),
    landedWhy: landedCostWhy(lc, notAskedYetNames(ipas)),
    landedOpenAsks: landedCostOpenAsks(lc),
    landedFigureText: lc.totals ? pesos(lc.totals.landedPhp) : "Not available yet",
    landedText: lc.totals ? `${pesos(lc.totals.landedPhp)} (${landedCostMarkLabel(lc)})` : "Not available yet",
    forex: forexRate(ipas.payments ?? [], ipas.currency),
    rateText: lc.rate ? `${lc.rate.rate.toFixed(4)} PHP per ${lc.currency}` : null,
  };

  // The money summary and section 1's approval warning read the same figures (#603).
  const figures = ipasFigures(ipas);
  const rate = knownRate(ipas);
  const bill = billCheckView(figures, { rate });
  // Said under "Overpaid by" (#2008).
  money.overpaidHint =
    figures.overpaidBy > 0
      ? likelyPaymentTypo({ amounts: (ipas.payments ?? []).map((payment) => Number(payment.amount)), order: figures.amount, currency: figures.currency, rate })
      : null;
  // Compliance Requirements (#1257): the line near the top, and Filing's warning while open.
  const complianceView = complianceViewOfIpas(ipas);
  const compliance = { view: complianceView, warning: open ? complianceWarning(complianceView) : null };

  // Sign-offs.
  const s1 = ipas.signoffSections[IPAS_REQUEST_SECTION];
  const s3 = ipas.signoffSections[3];
  const s6 = ipas.signoffSections[6];
  const s7 = ipas.signoffSections[7];
  const s8 = ipas.signoffSections[8];
  const costsComplete = isLandedCostFinal(ipas.computationStatus);
  const given7 = IPAS_SECTION_7_ROLES.filter((role) => s7[role]).length;

  // Paperwork and tracking.
  const documents = ipas.documents ?? [];
  const checklist = filingChecklist(documents);
  const docs = {
    total: documents.length,
    purchasing: documents.filter((d) => d.purchasingHas).length,
    finance: documents.filter((d) => d.financeHas).length,
    ticked: documents.filter((d) => d.ticked).length,
    attached: documents.filter((d) => d.attachmentUrl).length,
    filingTotal: checklist.length,
    filingTicked: checklist.filter((d) => d.ticked).length,
    missingRequired: (ipas.filingWarnings ?? []).length,
    // Per part, the documents whose file is missing; a part signs only once its list is empty (#711).
    missingByPart: missingDocumentsByPart(documents, ipas.payments ?? [], ipas.source, fileRulesOf(ipas)),
  };
  // The IPAS Status: the step the order is at, the day it was reached and the On-Hold flag (ADR 0054).
  const statusKey = figures.status;
  const statusNow = {
    key: statusKey ?? null,
    label: statusKey ? (IPAS_STATUS_LABELS[statusKey] ?? statusKey) : null,
    on: statusKey ? statusDayOf(ipas, statusKey) : null,
    onHold: Boolean(figures.onHold),
  };
  const statusText = statusNow.label
    ? `${statusNow.onHold ? "On-Hold · " : ""}${statusNow.label}${statusNow.on ? ` · ${formatDay(statusNow.on)}` : ""}`
    : null;

  const events = ipas.events ?? [];
  const lastEvent = events[events.length - 1] ?? null;

  // One line per section: what it holds, never the headline totals.
  const lines = {
    header: join([
      ipas.entity,
      `${IPAS_PRIORITY_LABELS[ipas.priority]} priority`,
      IPAS_SOURCE_LABELS[ipas.source],
      IPAS_PURPOSE_LABELS[ipas.purpose],
      `raised ${formatDate(ipas.created_at)}${ipas.creator?.name ? ` by ${ipas.creator.name}` : ""}`,
    ]),
    purchasing: join([
      plural(money.lineCount, "line", "lines"),
      sum.count > 0 ? plural(sum.count, "payment", "payments") : "no payments yet",
    ]),
    sales: join([
      ipas.sors.length > 0 ? ipas.sors.map((sor) => sor.salesReference).join(", ") : "No SOR",
      ipas.googleSheet ? "Googlesheet ticked" : null,
      ipas.ganttChart ? "Gantt Chart ticked" : null,
    ]),
    finance: join([
      charged > 0 ? `${plural(charged, "charge", "charges")}, ${pesos(sum.chargesPhp)}` : "no charges yet",
      `documents ${docs.ticked} of ${docs.total} in hand`,
      ipas.canReadBankDetails
        ? ipas.bankDetails
          ? ipas.bankDetails.flagged
            ? "account # changed"
            : "bank details typed"
          : "no bank details"
        : null,
    ]),
    logistics: ipas.direct_delivery ? IPAS_DIRECT_DELIVERY_LABEL : ipas.itemLocation?.label ?? "Item Location not set",
    status: statusText ?? "No status",
    costing: join([
      `Computation status: ${IPAS_COMPUTATION_STATUS_LABELS[ipas.computationStatus] ?? "not set"}`,
      s6.approved ? "approved" : s6.prepared ? "awaiting approval" : null,
    ]),
    filing: s7.opened
      ? join([`${given7} of 4 sign-offs`, `checklist ${docs.filingTicked + (costsComplete ? 1 : 0)} of ${docs.filingTotal + 1}`])
      : filingWaitsOn({ s1, s3, s6, s8, signerLists }),
    history: lastEvent
      ? join([
          plural(events.length, "change", "changes"),
          `latest: ${IPAS_EVENT_LABELS[lastEvent.kind] || lastEvent.kind}, ${formatDate(lastEvent.created_at)}`,
        ])
      : "Nothing recorded yet",
  };

  // The screen's sections (1 Order … 6 Sign-offs): one line each, what it holds.
  const queue = paymentsProgress(ipas);
  const missingFiles = Object.values(docs.missingByPart).flat();
  const prepared = [s1, s3, s6].every((state) => state?.prepared || state?.approved);
  const approvedAll = [s1, s3, s6].every((state) => state?.approved);
  // The five steps its rail shows: Logistics, Send, Approve, Check, File.
  const signedCount = (s8?.approved ? 1 : 0) + (prepared ? 1 : 0) + (approvedAll ? 1 : 0) + (s7.received && s7.noted && s7.checked ? 1 : 0) + (s7.approved ? 1 : 0);
  Object.assign(lines, {
    order: join([
      plural(money.lineCount, "line", "lines"),
      ipas.piNumber ? `P.I ${ipas.piNumber}` : "no P.I # yet",
      ipas.sors.length > 0 ? ipas.sors.map((sor) => sor.salesReference).join(", ") : null,
    ]),
    payments: join([
      queue.toPay > 0 ? `${queue.toPay} for payment` : sum.count > 0 ? "nothing to pay" : "no payments yet",
      queue.notAsked > 0 ? `${queue.notAsked} not asked yet` : null,
      ipas.canReadBankDetails ? (ipas.bankDetails ? (ipas.bankDetails.flagged ? "account # changed" : "bank details in") : "no bank details") : null,
    ]),
    costs: join([
      sum.count > 0 ? `${plural(sum.count, "payment", "payments")}, ${money.paidText} paid` : "nothing paid to the supplier",
      charged > 0 ? `${plural(charged, "charge", "charges")}, ${pesos(sum.chargesPhp)}` : "no charges",
      money.landedPhp === null ? "Landed Cost not worked out yet" : `Landed Cost ${money.landedText}`,
    ]),
    delivery: join([
      ...(ipas.direct_delivery
        ? [IPAS_DIRECT_DELIVERY_LABEL]
        : [
            ipas.itemLocation?.label ?? "Item Location not set",
            (ipas.slips ?? []).length > 0 ? plural(ipas.slips.length, "Transmittal", "Transmittals") : "no Transmittal yet",
          ]),
      statusNow.label ? `status: ${statusNow.label}` : null,
    ]),
    documents: missingFiles.length > 0
      ? `${missingFiles.length} still missing · ${docs.attached} attached`
      : `${docs.attached} attached · nothing missing`,
    signoffs: `${signedCount} of 5 signed`,
  });

  const digest = {
    missingFiles,
    signedCount,
    open,
    filed,
    cancelled,
    money,
    figures,
    bill,
    compliance,
    s1,
    s3,
    s6,
    s7,
    s8,
    given7,
    costsComplete,
    // No Landed Cost figure yet (a foreign-currency PO with no payment, say): LC Odoo Done and Filing wait for it.
    landedUnavailable: money.landedStatus === IPAS_LANDED_COST_STATUS.UNAVAILABLE,
    signerLists,
    computationStatus: ipas.computationStatus,
    docs,
    order: orderProgress(ipas),
    paymentsProgress: queue,
    status: statusNow,
    lines,
    lastEvent,
  };
  // The seven gates and which one is Now: computed once here, read by the chain, the card and the rows.
  return { ...digest, gates: gatesFor(digest) };
}

/** A section's title as a person reads it: "1 · Purchasing", or a plain name for the unnumbered ones. */
export function sectionTitle(key) {
  return IPAS_PART_NO[key] !== undefined ? ipasSectionLabel(key) : PLAIN_TITLE[key];
}

/**
 * The sections in list order: money and sign-offs first, then (`secondary`)
 * everything else. `key` is what `?open=` uses. Every one opens in place on
 * the record page, as a collapsible block.
 */
export const SECTIONS = [
  { key: "order", part: "purchasing" },
  { key: "payments", part: "finance" },
  { key: "costs", part: "costing" },
  { key: "delivery", part: "logistics" },
  { key: "documents", part: "documents" },
  { key: "signoffs", part: "filing" },
  { key: "history" },
].map((section) => ({ ...section, title: section.part ? ipasSectionLabel(section.part) : sectionTitle(section.key) }));

/**
 * A section's state for the state palette: its `state` (done, current or
 * waiting) and the `detail` beside its word. Null for a section with no state
 * of its own. The state comes from the section's gates, so a row and the chain
 * never disagree; section 4 reads its three gates together.
 */
export function sectionState(key, digest) {
  const found = gateSectionState(key, digest);
  // The rail alone says what is Now (the "Get it ready" / "Sign" road); a row says done or not yet.
  return found && found.state === STATE.CURRENT ? { ...found, state: STATE.WAITING } : found;
}

function gateSectionState(key, digest) {
  const done = (yes, doneWord, notYet) => ({ state: yes ? STATE.DONE : STATE.WAITING, detail: yes ? doneWord : notYet });
  if (key === "order") return done(digest.order.done, "Filled in", digest.order.detail);
  if (key === "payments") return done(digest.paymentsProgress.done, "Complete", digest.paymentsProgress.detail);
  if (key === "costs") return done(digest.costsComplete, LANDED_COST_MARK_LABEL[digest.money.landedStatus] ?? LANDED_COST_MARK_LABEL.unavailable, digest.landedUnavailable ? "No figure yet" : LANDED_COST_MARK_LABEL.provisional);
  if (key === "delivery") return done(Boolean(digest.s8?.approved), "Signed", "Not delivered yet");
  if (key === "documents") return done(digest.missingFiles.length === 0, "All in", `${digest.missingFiles.length} missing`);
  if (key === "signoffs") return done(digest.filed, "Filed", `${digest.signedCount} of 5 signed`);
  const gate = (gateKey) => digest.gates.find((g) => g.key === gateKey);
  if (key === "purchasing") return { state: gate("purchasing").state, detail: SIGNOFF_DETAIL[digest.s1.status] };
  if (key === "finance") return { state: gate("finance").state, detail: SIGNOFF_DETAIL[digest.s3.status] };
  // Its Landed Cost mark (Draft, Final) is said once, in the section body beside Landed Cost.
  // The section is done when both its LC Odoo Done step and its sign-off are.
  if (key === "costing") {
    const parts = [gate("costs"), gate("costing-signoff")];
    const state = parts.every((g) => g.done)
      ? STATE.DONE
      : parts.some((g) => g.now)
        ? STATE.CURRENT
        : STATE.WAITING;
    return { state, detail: digest.costsComplete ? SIGNOFF_DETAIL[digest.s6.status] : null };
  }
  // Logistics is signed by someone else before Filing opens, so its row says so up front (not only after it is signed).
  if (key === "logistics") {
    const signed = Boolean(digest.s8?.approved);
    return { state: signed ? STATE.DONE : STATE.WAITING, detail: signed ? "Signed" : "Needs a sign-off before Filing" };
  }
  if (key === "filing") {
    const filing = digest.gates.filter((g) => g.part === "filing");
    const state = filing.every((g) => g.done)
      ? STATE.DONE
      : filing.some((g) => g.now)
        ? STATE.CURRENT
        : STATE.WAITING;
    return { state, detail: FILING_DETAIL[digest.s7.status] ?? filingWaitsOn(digest) ?? undefined };
  }
  return null;
}

/**
 * What filing adds, for the Approve and file dialog: the Landed Cost it makes
 * final and the documents in hand it freezes. Read from the same digest as the rows.
 */
export function filingSummary(digest) {
  const { money, docs } = digest;
  const landed = money.landedPhp === null ? "Landed Cost is not available yet" : `Landed Cost becomes final at ${money.landedFigureText}`;
  return `${landed}. ${docs.ticked} of ${docs.total} documents in hand are frozen with it.`;
}
