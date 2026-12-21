/**
 * Pure mapping from `ipasService.get`'s result to exactly what the printed IPAS
 * says (spec #241 "Printed IPAS", issue #250). No I/O, no HTML: the composer
 * (ipasDocument.js) draws it, the printer (ipasPrinter.js) fetches and prints.
 *
 * Every value is read off the IPAS or derived from it, so the paper never says
 * more than the ERP does. The rules that live here, because they decide what is
 * safe to put on paper:
 *
 *   - A sign-off prints three ways: a stored signature prints as the signature,
 *     a signer with none (or who declined) as the name only, and a box still
 *     waiting as "Signature required".
 *   - Landed Cost carries its mark: Draft until Final: LC Odoo Done, every payment with its pesos and no open ask
 *     after, and a filed IPAS is always final.
 *   - Statuses Odoo stamped carry a mark; the Odoo read time goes in the footer.
 *   - Account numbers print as the last four, in full only on the filing copy.
 *   - Bank details print only when the person printing may read them, filing
 *     copy included: the database returns none to anyone else, and this
 *     double-checks it.
 *
 * Strings are raw text. The composer escapes them.
 */

import {
  IPAS_COMPUTATION_STATUSES,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_LANDED_COST_REASON,
  IPAS_LANDED_COST_SPLIT_LABELS,
  IPAS_LANDED_COST_STATUS,
  IPAS_DIRECT_DELIVERY_LABEL,
  IPAS_PRIORITY_LABELS,
  IPAS_REQUIRED_BEFORE,
  IPAS_PURPOSE_LABELS,
  ipasSectionName,
  ipasSectionNo,
  IPAS_SIGNOFF_ROLE,
  IPAS_SIGNOFF_ROLE_LABELS,
  IPAS_SOURCE_LABELS,
  IPAS_STATE,
  IPAS_STATUS_LABELS,
  ipasStatusesFor,
} from '../../constants/ipas';
import { filingChecklist, isBlankCharge } from '../../utils/ipasDocuments';
import { notAskedYet, notAskedYetNames } from '../../utils/ipasPaymentQueue';
import { paymentKindWithPercent } from '../../utils/ipasPaymentPercent';
import { ipasFigures, realPercent } from '../../utils/ipasFigures';
import { toCents } from '../../utils/landedCost';
import { landedTable } from '../../utils/ipasLandedTable';
import { formatDay, numberPayments } from '../../utils/ipasPayments';
import { isLandedCostFinal } from '../../utils/ipasSignoffs';
import { isPhpCurrency, landedCostMarkLabel, landedCostWhy } from '../../utils/landedCost';

/** The printed form is read in the company's own timezone, wherever it is printed. */
const PRINT_TIMEZONE = 'Asia/Manila';
const BLANK = '—';
/** Typed in place of a number that is too short to show a last four of. */
const MASK = '••••';

const text = (value) => {
  const out = typeof value === 'string' ? value.trim() : '';
  return out === '' ? null : out;
};

const numberText = (value) =>
  new Intl.NumberFormat('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

/**
 * An amount with its currency code, "USD 640.00" / "PHP 36,160.00". A code, not
 * a symbol: the paper reads the same in any font, and Odoo's "Php" is PHP.
 */
export function printAmount(value, currency = null) {
  if (value === null || value === undefined || value === '') return BLANK;
  const n = Number(value);
  if (!Number.isFinite(n)) return BLANK;
  const code = text(currency);
  return code ? `${code.toUpperCase()} ${numberText(n)}` : numberText(n);
}

const peso = (value) => printAmount(value, 'PHP');

/** A timestamp in the company's timezone: "Oct 13, 2026 14:05". */
export function printDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: PRINT_TIMEZONE,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.month} ${parts.day}, ${parts.year} ${parts.hour}:${parts.minute}`;
}

/** The date part of a timestamp in the company's timezone: "Oct 13, 2026". */
export function printDate(value) {
  const stamp = printDateTime(value);
  return stamp ? stamp.slice(0, stamp.lastIndexOf(' ')) : null;
}

/**
 * An account number as paper may show it: the last four characters behind a
 * mask. A number of four characters or fewer is masked whole: showing its last
 * four would be showing it. Blank stays blank.
 */
export function maskAccountNumber(raw) {
  const compact = String(raw ?? '').replace(/[\s-]/g, '');
  if (compact === '') return null;
  if (compact.length <= 4) return MASK;
  return `${MASK} ${compact.slice(-4)}`;
}

// ── Sign-offs ────────────────────────────────────────────────────────────────

const SIGN_LABELS = {
  [IPAS_SIGNOFF_ROLE.PREPARED]: 'Submitted by',
  [IPAS_SIGNOFF_ROLE.APPROVED]: 'Approved by',
  [IPAS_SIGNOFF_ROLE.RECEIVED]: 'Received by',
  [IPAS_SIGNOFF_ROLE.NOTED]: 'Noted by',
  [IPAS_SIGNOFF_ROLE.CHECKED]: 'Checked by',
};

/**
 * One box, in the shape `sigBlock` draws:
 *
 *   state 'awaiting'  nobody has signed it yet: "Signature required"
 *   state 'signed'    signed in the ERP. `signaturePath` is the signature as it
 *                     was when they signed (so a later upload never rewrites an
 *                     old print), or null for the name only: they had none, or
 *                     they declined to apply it (`signatureDeclined`).
 */
export function signoffBox(role, section, signoff) {
  const label = SIGN_LABELS[role] ?? IPAS_SIGNOFF_ROLE_LABELS[role] ?? role;
  const title = ipasSectionName(section);
  if (!signoff) return { role: label, who: '', callSign: null, title, state: 'awaiting', signaturePath: null, signatureDeclined: false };

  const who = text(signoff.signedBy?.name) ?? 'Unknown signer';
  const callSign = text(signoff.signedBy?.callSign);
  const declined = Boolean(signoff.signatureDeclined);
  const path = !declined ? text(signoff.signatureVersion) : null;
  const when = printDateTime(signoff.signedAt);

  let stamp;
  if (path) stamp = `e-signed${when ? ` ${when}` : ''}`;
  else if (declined) stamp = `signed${when ? ` ${when}` : ''} · signature not applied`;
  else stamp = `signed${when ? ` ${when}` : ''} · name only, no signature on file`;

  return { role: label, who, callSign, title, state: 'signed', signaturePath: path, signatureDeclined: declined, stamp };
}

const signoffPair = (section, state = {}) => [
  signoffBox(IPAS_SIGNOFF_ROLE.PREPARED, section, state.prepared),
  signoffBox(IPAS_SIGNOFF_ROLE.APPROVED, section, state.approved),
];

// ── Section 6 ────────────────────────────────────────────────────────────────

/**
 * The IPAS Status steps of the IPAS's source, each with the day it was reached (blank where it was skipped).
 * A Local IPAS has no Customs / Port Hold, Arrived at Local Hub or Out for Delivery. Done comes from filing.
 */
function statusStepsOf(ipas) {
  const reached = new Map((Array.isArray(ipas.statusSteps) ? ipas.statusSteps : []).map((item) => [item.step, item.on]));
  return ipasStatusesFor(ipas.source).map((step) => ({
    key: step,
    label: IPAS_STATUS_LABELS[step],
    date: reached.get(step) ? formatDay(reached.get(step)) : null,
    current: ipas.status === step,
  }));
}

function landedCostOf(ipas, filed, charges) {
  const lc = ipas.landedCost;
  if (!lc) return { status: IPAS_LANDED_COST_STATUS.UNAVAILABLE, label: 'Not available', note: null, lines: [], total: null, build: [], perUnit: null, units: null };

  if (lc.status === IPAS_LANDED_COST_STATUS.UNAVAILABLE) {
    const note =
      lc.reason === IPAS_LANDED_COST_REASON.NO_PAYMENTS
        ? `This Odoo PO is in ${lc.currency || 'a foreign currency'}. Nothing is paid yet and there is no Reference Rate for it, so the Draft can't be worked out.`
        : lc.reason === IPAS_LANDED_COST_REASON.NO_REFERENCE_RATE
          ? `A payment has no pesos taken from the bank yet, and there is no Reference Rate on or before its date to work out its pesos.`
          : lc.reason === IPAS_LANDED_COST_REASON.FREIGHT_CURRENCY
            ? "The freight is in a currency that is neither pesos nor the PO's currency, so it can't be converted."
            : 'The Odoo PO has no item lines to cost.';
    return { status: lc.status, label: 'Not available', note, lines: [], total: null, build: [], perUnit: null, units: null };
  }

  // A filed IPAS is final whatever the computation status says.
  const status = filed ? IPAS_LANDED_COST_STATUS.FINAL : lc.status;
  const notes = [];
  // One line under a Draft says why it is still one (#1643); a filed IPAS is frozen, so it is Final.
  const why = filed ? null : landedCostWhy(lc, notAskedYetNames(ipas));
  if (why) notes.push(why);
  // With nothing paid (ADR 0060) the rate is the Reference Rate, and the Draft line already says so.
  if (lc.isForeign && lc.rate && !(lc.estimate && !filed) && !lc.reasons?.noPaymentsYet) {
    notes.push(`Converted at ${lc.rate.rate.toFixed(4)} PHP per ${lc.currency}, the rate actually paid.`);
  }
  notes.push(`Charges, charge fees and shipping fees spread ${(IPAS_LANDED_COST_SPLIT_LABELS[lc.usedSplit] ?? '').toLowerCase()}.`);

  // How the total is made: the goods, then everything spread over them. These
  // are the same totals the calculation adds, so the rows sum to the figure.
  const totals = lc.totals ?? {};
  const build = [
    {
      label: 'Goods',
      basis: lc.isForeign && lc.rate ? `at ${lc.rate.rate.toFixed(4)} PHP per ${lc.currency}` : 'as the PO prices them',
      amount: peso(totals.goodsPhp),
    },
    { label: 'Shipping fees', basis: 'shipping payments', amount: peso(totals.shippingFeesPhp) },
    { label: 'Bank charge fees', basis: 'on payments', amount: peso(totals.chargeFeesPhp) },
    ...charges.map((charge) => ({ label: charge.kind, basis: charge.date, amount: charge.amount })),
  ];
  // One line reads per unit; several lines read as the number of lines.
  const only = lc.lines.length === 1 ? lc.lines[0] : null;

  return {
    status,
    build,
    perUnit: only ? peso(only.landedPerUnitPhp) : null,
    units: only ? `${only.quantity}${text(only.unit) ? ` ${only.unit}` : ''}` : `${lc.lines.length} lines`,
    label: landedCostMarkLabel({ ...lc, status }),
    note: notes.join(' '),
    lines: lc.lines.map((line) => ({
      name: line.name || BLANK,
      quantity: line.quantity,
      unit: line.unit ?? null,
      perUnit: peso(line.landedPerUnitPhp),
      total: peso(line.landedPhp),
    })),
    total: peso(lc.totals?.landedPhp),
  };
}

/**
 * The documents that sit under one part (#711): the kinds required before Order and Costs (the
 * kind's "Required before" setting, #959); Filing's items; Finance holds the rest.
 */
function documentsOf(part, documents, snapshot) {
  // Once filed, the rules at filing (#959) so a print never moves; open IPAS read the kind as it is now.
  const before = (doc) => (snapshot ? (snapshot.options?.[doc.kind_id] ?? null) : (doc.kind?.required_before ?? null));
  const claimed = (doc) => before(doc) === IPAS_REQUIRED_BEFORE.ORDER || before(doc) === IPAS_REQUIRED_BEFORE.COSTS;
  const pick = {
    purchasing: (doc) => before(doc) === IPAS_REQUIRED_BEFORE.ORDER,
    costing: (doc) => before(doc) === IPAS_REQUIRED_BEFORE.COSTS,
    filing: (doc) => doc.isFiling,
    finance: (doc) => !doc.isFiling && !claimed(doc),
  }[part];
  return documents.filter(pick).map((doc) => ({
    label: doc.label,
    have: Boolean(doc.purchasingHas || doc.financeHas || doc.attachmentUrl),
    // Every file of the document by its name (#1153).
    files: (doc.files ?? []).map((file) => file.fileName),
  }));
}

/** The Landed cost table's rows (ticket #710) as paper reads them. */
function landedTableOf(ipas) {
  if (!ipas.landedCost || ipas.landedCost.status === IPAS_LANDED_COST_STATUS.UNAVAILABLE) return null;
  const table = landedTable(ipas);
  if (!table) return null;
  return {
    pricing: table.pricing && table.rows.some((row) => row.retail !== null),
    rows: table.rows.map((row) => ({
      name: row.name || BLANK,
      quantity: `${row.quantity}${text(row.unit) ? ` ${row.unit}` : ''}`,
      unitPrice: peso(row.unitPrice),
      duties: peso(row.duties),
      freight: peso(row.freight),
      other: peso(row.other),
      landed: peso(row.landed),
      retail: row.retail === null ? null : peso(row.retail),
      wholesale: row.wholesale === null ? null : peso(row.wholesale),
    })),
  };
}

// ── The view model ───────────────────────────────────────────────────────────

/**
 * @param {object} ipas    `ipasService.get`'s result (or `getForPrint`'s)
 * @param {object} [options]
 * @param {boolean} [options.filingCopy]  print account numbers in full (honoured only when the IPAS is filed)
 * @param {string}  [options.printedAt]   when it was printed (ISO), for the footer
 * @param {string}  [options.printedBy]   who printed it, for the footer
 */
export function buildIpasViewModel(ipas, { filingCopy = false, printedAt = null, printedBy = null } = {}) {
  if (!ipas) throw new Error('An IPAS is needed to print.');

  const filed = ipas.state === IPAS_STATE.FILED;
  // The filing copy exists only for a filed IPAS; anything else prints masked.
  filingCopy = Boolean(filingCopy) && filed;
  const currency = ipas.currency ?? null;
  const isPhp = isPhpCurrency(currency);
  const overrides = ipas.overrides ?? {};
  const sors = Array.isArray(ipas.sors) ? ipas.sors : [];
  const lines = Array.isArray(ipas.lines) ? ipas.lines : [];
  const payments = Array.isArray(ipas.payments) ? ipas.payments : [];
  // A charge not asked yet prints blank, unless its kind is already asked for or paid.
  const reminders = new Set(notAskedYet(ipas));
  const charges = (Array.isArray(ipas.charges) ? ipas.charges : []).filter((charge) => !isBlankCharge(charge) || reminders.has(charge));
  const documents = Array.isArray(ipas.documents) ? ipas.documents : [];
  const summary = ipas.paymentSummary ?? {};
  // #1192: a payment's share is worked out from what is owed, as on the screen.
  const owed = ipasFigures(ipas).amount;
  const state7 = ipas.signoffSections?.[7] ?? {};

  const field = (key) => {
    const o = overrides[key];
    return o ? { value: text(o.value), overridden: Boolean(o.overridden), odoo: text(o.odoo) } : { value: null, overridden: false, odoo: null };
  };

  // ── Header ──
  const header = {
    entity: field('entity'),
    priority: IPAS_PRIORITY_LABELS[ipas.priority] ?? text(ipas.priority) ?? BLANK,
    source: IPAS_SOURCE_LABELS[ipas.source] ?? text(ipas.source) ?? BLANK,
    purpose: IPAS_PURPOSE_LABELS[ipas.purpose] ?? text(ipas.purpose) ?? BLANK,
    created: printDate(ipas.created_at) ?? BLANK,
    createdBy: text(ipas.creator?.name) ?? BLANK,
  };
  if (header.entity.value === null) header.entity.value = text(ipas.entity);

  // ── Section 1 ──
  const itemsTotal = lines.reduce((sum, line) => sum + (Number(line.price_subtotal) || 0), 0);
  const section1 = {
    supplier: text(ipas.supplier) ?? BLANK,
    contact: text(ipas.contact),
    currency: text(currency) ? String(currency).toUpperCase() : BLANK,
    poNumber: text(ipas.po_number) ?? BLANK,
    piNumber: text(ipas.piNumber),
    piQtAmount: ipas.piQtAmount === null || ipas.piQtAmount === undefined ? null : printAmount(ipas.piQtAmount, currency),
    items: lines.map((line) => ({
      name: text(line.name) ?? BLANK,
      brand: text(line.brand),
      quantity: `${line.quantity ?? BLANK}${text(line.unit) ? ` ${line.unit}` : ''}`,
      unitPrice: printAmount(line.price_unit, currency),
      amount: printAmount(line.price_subtotal, currency),
    })),
    itemsTotal: printAmount(itemsTotal, currency),
    payments: numberPayments(payments).map(({ payment, number }) => {
      const method = text(payment.methodLabel);
      const checkNo = text(payment.check_no);
      return {
        number,
        kind: paymentKindWithPercent(payment.kind, Number(payment.percent_of_order) > 0 ? (realPercent(toCents(payment.amount ?? 0), owed) ?? payment.percent_of_order) : payment.percent_of_order) || text(payment.kind) || BLANK,
        date: payment.paid_on ? formatDay(payment.paid_on) : BLANK,
        amount: printAmount(payment.amount, currency),
        // A PHP PO is paid in pesos: the amount is what was debited.
        phpDebited: isPhp ? peso(payment.amount) : peso(payment.php_debited),
        chargeFee: Number(payment.charge_fee_php) > 0 ? peso(payment.charge_fee_php) : BLANK,
        method: method ? `${method}${checkNo ? ` · ${checkNo}` : ''}` : BLANK,
        proofOfPayment: Boolean(payment.hasProof ?? payment.proof_url ?? payment.proofFiles?.length),
      };
    }),
    totalDebited: peso(summary.totalDebitedPhp ?? 0),
    missingPhp: Number(summary.missingPhp) || 0,
    docs: documentsOf('purchasing', documents, ipas.file_rules_snapshot ?? null),
    signoffs: signoffPair(1, ipas.signoffSections?.[1]),
  };

  // ── Section 2 ──
  const section2 = {
    sors: sors.map((sor) => ({
      reference: text(sor.salesReference) ?? BLANK,
      title: text(sor.projectTitle),
    })),
    googleSheet: ipas.googleSheet === true,
    ganttChart: ipas.ganttChart === true,
    sourceDoc: field('source_doc'),
    analytic: field('analytic'),
  };

  // ── Section 3 ──
  const chargesTotal = Number(summary.chargesPhp) || 0;
  const canReadBank = Boolean(ipas.canReadBankDetails);
  let bank = null;
  if (canReadBank) {
    const details = ipas.bankDetails ?? null;
    const raw = text(details?.accountNumber);
    bank = {
      present: Boolean(details),
      bankName: text(details?.bankName),
      accountName: text(details?.accountName),
      accountNumber: raw === null ? null : filingCopy ? raw : maskAccountNumber(raw),
      masked: raw !== null && !filingCopy,
      flagged: Boolean(details?.flagged),
    };
  }
  const freightPhp = Number(ipas.landedCost?.totals?.freightPhp) || 0;
  const section3 = {
    freight: freightPhp > 0 ? { service: text(ipas.freightService?.label), amount: peso(freightPhp) } : null,
    charges: charges.map((charge) => ({
      kind: text(charge.kindLabel) ?? BLANK,
      date: charge.charged_on ? formatDay(charge.charged_on) : BLANK,
      amount: peso(charge.amount_php),
    })),
    chargesTotal: peso(chargesTotal),
    documents: documents.map((doc) => ({
      label: doc.label,
      purchasing: Boolean(doc.purchasingHas),
      finance: Boolean(doc.financeHas),
    })),
    bank,
    docs: documentsOf('finance', documents, ipas.file_rules_snapshot ?? null),
    signoffs: signoffPair(3, ipas.signoffSections?.[3]),
  };

  // ── Section 5 ── Item Location and the Transmittals carrying the IPAS (#256)
  const section5 = {
    itemLocation: ipas.direct_delivery ? IPAS_DIRECT_DELIVERY_LABEL : text(ipas.itemLocation?.label),
    tg03: (ipas.slips ?? []).map((slip) => ({
      number: text(slip.number),
      date: printDate(slip.date) ?? text(slip.date),
      priority: text(slip.priority),
      stateLabel: text(slip.stateLabel),
      naCount: slip.naCount ?? 0,
    })),
    // Logistics' one sign-off (stored 8, #713).
    signoffs: [{ ...signoffBox(IPAS_SIGNOFF_ROLE.APPROVED, 8, ipas.signoffSections?.[8]?.approved), role: 'Signed by' }],
  };

  // ── Section 6 ──
  const status = {
    label: ipas.status ? IPAS_STATUS_LABELS[ipas.status] ?? null : null,
    onHold: ipas.on_hold === true,
    directDelivery: Boolean(ipas.direct_delivery),
    steps: statusStepsOf(ipas),
  };
  const reached = IPAS_COMPUTATION_STATUSES.indexOf(ipas.computationStatus);
  const computation = IPAS_COMPUTATION_STATUSES.map((status, index) => ({
    key: status,
    label: IPAS_COMPUTATION_STATUS_LABELS[status],
    reached: index <= reached,
    current: index === reached,
  }));
  const landedCost = landedCostOf(ipas, filed, section3.charges);
  const section6 = {
    status,
    computation,
    landedCost,
    landedTable: landedTableOf(ipas),
    docs: documentsOf('costing', documents, ipas.file_rules_snapshot ?? null),
    // Section 3's sign-offs (stored section 6): Submitted and Approved.
    signoffs: signoffPair(6, ipas.signoffSections?.[6]),
  };

  // ── Section 7 ──
  const checklist = [
    {
      label: 'LC Odoo Done',
      ticked: isLandedCostFinal(ipas.computationStatus),
      detail: `Computation status: ${IPAS_COMPUTATION_STATUS_LABELS[ipas.computationStatus] ?? BLANK}`,
    },
    ...filingChecklist(documents).map((doc) => ({
      label: doc.label,
      ticked: Boolean(doc.ticked),
      detail:
        doc.purchasingHas && doc.financeHas
          ? 'Purchasing and Finance'
          : doc.purchasingHas
            ? 'Purchasing'
            : doc.financeHas
              ? 'Finance'
              : null,
    })),
  ];
  const section7 = {
    checklist,
    docs: documentsOf('filing', documents, ipas.file_rules_snapshot ?? null),
    signoffs: [
      signoffBox(IPAS_SIGNOFF_ROLE.RECEIVED, 7, state7.received),
      signoffBox(IPAS_SIGNOFF_ROLE.NOTED, 7, state7.noted),
      signoffBox(IPAS_SIGNOFF_ROLE.CHECKED, 7, state7.checked),
      signoffBox(IPAS_SIGNOFF_ROLE.APPROVED, 7, state7.approved),
    ],
  };

  // ── Footer ──
  const refresh = ipas.refresh ?? null;
  const readAt = printDateTime(ipas.odoo_fetched_at);
  let odooNote = null;
  if (filed) odooNote = 'frozen at filing';
  else if (refresh && refresh.ok === false) odooNote = "Odoo didn't answer when this was printed; this is the last copy";

  const stateLabel =
    ipas.state === IPAS_STATE.FILED
      ? `Filed${printDate(ipas.filed_at) ? ` ${printDate(ipas.filed_at)}` : ''}`
      : ipas.state === IPAS_STATE.CANCELLED
        ? 'Cancelled'
        : 'Open · not yet filed';

  return {
    type: 'IPAS',
    number: text(ipas.number) ?? BLANK,
    poNumber: section1.poNumber,
    state: ipas.state,
    stateLabel,
    filed,
    filingCopy: Boolean(filingCopy),
    header,
    section1,
    section2,
    section3,
    section5,
    section6,
    section7,
    signoffRows: [
      [1, section1],
      [3, section3],
      [6, section6],
      [8, section5],
      [7, section7],
    ].map(([stored, section]) => ({
      no: ipasSectionNo(stored),
      name: ipasSectionName(stored),
      boxes: section.signoffs,
    })),
    footer: {
      reference: [text(ipas.number), ...sors.map((sor) => text(sor.salesReference))].filter(Boolean).join(' · '),
      landedCost: landedCost.status === IPAS_LANDED_COST_STATUS.UNAVAILABLE ? null : `Landed Cost ${landedCost.label.toLowerCase()}`,
      odooRead: readAt ? `Odoo copy read ${readAt}` : 'Odoo copy not read yet',
      odooNote,
      printed: printedAt ? `Printed ${printDateTime(printedAt)}${printedBy ? ` by ${printedBy}` : ''}` : null,
    },
  };
}
