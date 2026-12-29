/**
 * Pure mapping from `costingMatrixService.get`'s result to exactly what the printed Costing
 * Matrix says (issue #274, spec #266, ADR 0014). No I/O, no HTML: the composer
 * (costingMatrixDocument.js) draws it, the printer (costingMatrixPrinter.js) fetches and prints.
 *
 * What prints depends on the tier the matrix was read at, because the read already withheld
 * what that tier may not see and this builder never invents it:
 *
 *   Sheet 1, the money sheet   Closed Book only (Super Admins and the Management list): one row per
 *                              Tender Line, the cost-only rows, the summary (or why it is incomplete),
 *                              the margin strip, the Bid Decision, deviations in prose, a Landed Cost
 *                              column (each Tender Line's figure with "Draft" or "Final", or
 *                              "awaiting purchase" while blank, #283), and the four signature blocks.
 *   Sheet 2, the appendix      every tier that can read the matrix: each Tender Specification in full
 *                              against its Components' Offer Specifications, Compliance and notes, then
 *                              the Inclusions with their covered count. No figures.
 *
 * For any tier below Closed Book the view model has no `money` key and no figure anywhere, even if a
 * caller hands over a matrix with money in it: the sheet is decided by `tier`, not by what arrived.
 *
 * A sign-off prints three ways: a stored signature as the signature, a signer with none (or who
 * declined to apply it) as the name only, and a box still waiting as "Signature required".
 *
 * Strings are raw text. The composer escapes them.
 */

import { ABC_MODE, COSTING_TIER, BID_VERDICT_LABEL, COMPONENT_SOURCE_LABEL, COMPONENT_STATUS_LABEL, summaryLineShown } from '../../constants/costing';
import { costIncomplete, expensesIncomplete, factorLabel, finalAcquireTotal, marketingIncomplete, offerIncomplete, opexIncomplete, revenueIncomplete } from '../../utils/costingMath';
import { printAmount, printDate, printDateTime } from './ipasViewModel';
import { LANDED_COST_MARK_LABEL } from '../../utils/landedCost';
import { guessKey, guessMarks } from '../../utils/guessMark';

const BLANK = '—';
const LANDED_COST = 'awaiting purchase';
/** Typed as one total: the lines carry no figure of their own. */
const IN_THE_TOTAL = 'in the total';

/**
 * A Landed Cost roll-up as the print shows it (#283): the figure and its mark ("Draft" or
 * "Final", ADR 0059), or "awaiting purchase" with no mark while it is blank. One layout before and after.
 */
const landedOf = (rollup, format) =>
  rollup ? { landedCost: format(rollup.total), landedCostMark: LANDED_COST_MARK_LABEL[rollup.mark] ?? LANDED_COST_MARK_LABEL.provisional } : { landedCost: LANDED_COST, landedCostMark: null };

const text = (value) => {
  const out = typeof value === 'string' ? value.trim() : '';
  return out === '' ? null : out;
};

const peso = (value) => printAmount(value, 'PHP');
/** A table figure: the column head says the sheet is in PHP, so the cell carries the number alone. */
const figure = (value) => printAmount(value);
/** #1992: "~" in front of a figure that is, or holds, a round cost nobody has answered. */
const guessed = (value, on) => (on ? `~${value}` : value);
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const percentText = (value) => (value === null || value === undefined ? BLANK : `${Number(value).toFixed(1)}%`);

/** A multi-line specification as its lines, blank lines dropped. An empty one is one dash. */
function specLines(value) {
  const lines = String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : [BLANK];
}

/** A Tender Line has no name of its own: it is called by the first line of its Tender Specification. */
function lineName(line) {
  const first = specLines(line.tender_specification)[0];
  return first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
}

const quantityText = (quantity, unit) => {
  if (quantity === null || quantity === undefined) return null;
  return [String(Number(quantity)), text(unit)].filter(Boolean).join(' ');
};

// ── Sign-offs ────────────────────────────────────────────────────────────────

const SIGN_BLOCKS = [
  { key: 'prepared', role: 'Prepared by', title: 'Sales in-charge', incharge: 'sales_incharge_id' },
  { key: 'costed', role: 'Costed by', title: 'Purchasing in-charge', incharge: 'purchasing_incharge_id' },
  { key: 'evaluation_approved', role: 'Evaluation approved', title: 'Evaluation of Specification', incharge: null },
  { key: 'final_approved', role: 'Management & offer approved', title: 'Management list', incharge: null },
];

/**
 * One box, in the shape `sigBlock` draws:
 *
 *   state 'awaiting'  nobody has signed it: "Signature required" (the incharge, where there is one, is named)
 *   state 'signed'    signed in the ERP. `signaturePath` is the signature as it was when they signed (so a
 *                     later upload never rewrites an old print), or null for the name only: they had none,
 *                     or they declined to apply it.
 */
export function signoffBox(block, signoff, matrix, people) {
  const nameOf = (id) => text(people?.[id]?.name);
  if (!signoff) {
    const expected = block.incharge ? nameOf(matrix?.matrix?.[block.incharge]) : null;
    return { role: block.role, who: expected ?? '', title: block.title, state: 'awaiting', signaturePath: null, signatureDeclined: false };
  }
  const who = nameOf(signoff.signed_by) ?? 'Unknown signer';
  const declined = Boolean(signoff.signature_declined);
  const path = !declined ? text(signoff.signature_version) : null;
  const when = printDateTime(signoff.signed_at);
  let stamp;
  if (path) stamp = `e-signed${when ? ` ${when}` : ''}`;
  else if (declined) stamp = `signed${when ? ` ${when}` : ''} · signature not applied`;
  else stamp = `signed${when ? ` ${when}` : ''} · name only, no signature on file`;
  return { role: block.role, who, title: block.title, state: 'signed', signaturePath: path, signatureDeclined: declined, stamp };
}

// ── Sheet 1: money ───────────────────────────────────────────────────────────

function summaryRows(matrix, marks) {
  const { summary, rates } = matrix;
  const offerNote = offerIncomplete(summary.incomplete);
  const costNote = costIncomplete(summary.incomplete);
  const offer = (value) => (value === null || value === undefined ? (offerNote ?? BLANK) : peso(value));
  const cost = (value) => (value === null || value === undefined ? (costNote ?? BLANK) : peso(value));
  const rate = (value) => `${Number((Number(value) * 100).toFixed(4))}%`;
  const expenses = (value) => (value === null || value === undefined ? (expensesIncomplete(summary.incomplete) ?? BLANK) : peso(value));
  const marketingFigure = (value) => (value === null || value === undefined ? (marketingIncomplete(summary.incomplete) ?? BLANK) : peso(value));
  const opexFigure = (value) => (value === null || value === undefined ? (opexIncomplete(summary.incomplete) ?? BLANK) : peso(value));
  const revenueNote = revenueIncomplete(summary.incomplete);
  const percentLine =
    summary.revenuePercent === null || summary.revenuePercent === undefined
      ? revenueNote ?? BLANK
      : `${summary.revenuePercent.toFixed(2)}%${summary.underGoLine ? ` (under the ${summary.goLinePercent}% Go line)` : ''}`;
  return [
    { label: 'Final Offer', value: offer(summary.finalOfferTotal) },
    { key: 'vatExclusive', label: 'VAT-exclusive', hint: `Final Offer ÷ ${Number(rates.vatDivisor)}`, value: offer(summary.vatExclusive) },
    { key: 'finalVat', label: `Final VAT ${rate(rates.finalVatRate ?? 0.12)}`, hint: 'on the VAT-exclusive figure', value: offer(summary.finalVat) },
    { key: 'tax', label: `Less Tax ${rate(rates.taxRate)}`, hint: 'on the VAT-exclusive figure', value: offer(summary.tax) },
    { key: 'retention', label: `Retention ${rate(rates.retentionRate)}`, value: offer(summary.retention) },
    { key: 'collected', label: 'Collected Amount', value: offer(summary.collected) },
    { key: 'landedCost', label: 'Landed Cost (planned)', hint: 'Final Acquire total', value: cost(summary.landedCost) },
    { key: 'projectExpenses', label: 'Project expenses', hint: 'Other costs', value: expenses(summary.projectExpenses) },
    { key: 'marketing', label: 'Marketing', value: guessed(marketingFigure(summary.marketing), marks.has(guessKey('costing_matrix_money', matrix.matrixId, 'marketing'))) },
    { key: 'opex', label: 'OPEX (planned)', hint: 'retention + landed cost + expenses + marketing', value: opexFigure(summary.opex) },
    { key: 'itr', label: `ITR ${rate(rates.itrRate)}`, hint: `of the offer above ${peso(Number(rates.itrAllowance))}`, value: offer(summary.itr) },
    {
      label: 'Revenue',
      strong: true,
      value: summary.revenue === null || summary.revenue === undefined ? (revenueNote ?? BLANK) : peso(summary.revenue),
    },
    { key: 'revenuePercent', label: 'Revenue ÷ Final Offer', value: percentLine },
  ].filter((line) => !line.key || summaryLineShown(rates, line.key));
}

/** The Bid Decision as it prints: what Management is signing, with the figures it was taken against. */
function bidDecisionOf(matrix, people) {
  const d = matrix.bidDecision;
  if (!d) return null;
  return {
    verdict: BID_VERDICT_LABEL[d.verdict] ?? d.verdict,
    reason: text(d.reason) ?? BLANK,
    decidedBy: text(people?.[d.decidedBy]?.name) ?? 'Unknown',
    decidedOn: printDate(d.decidedAt) ?? BLANK,
    finalOffer: d.finalOfferTotal === undefined ? BLANK : peso(d.finalOfferTotal),
    abc: d.abcTotal === undefined || d.abcTotal === null ? BLANK : peso(d.abcTotal),
  };
}

/**
 * Each deviating Component in prose. The Technical author's recommended alternative is printed as
 * they typed it: it is free text, so any cost they gave it comes with it; none is invented.
 */
function deviationsOf(matrix) {
  const out = [];
  for (const line of matrix.tenderLines) {
    for (const component of line.components) {
      if (component.compliance !== 'deviates') continue;
      const parts = [`Component ${component.number}${text(component.name) ? ` (${text(component.name)})` : ''} deviates`];
      const note = text(component.compliance_note);
      parts[0] += note ? `: ${note.replace(/[.\s]+$/, '')}.` : '.';
      const alternative = text(component.recommended_alternative);
      if (alternative) parts.push(`Recommended instead: ${alternative.replace(/[.\s]+$/, '')}.`);
      out.push({ number: component.number, text: parts.join(' ') });
    }
  }
  return out;
}

function moneySheet(matrix, people) {
  const { summary } = matrix;
  const abcInTotal = matrix.abc?.mode === ABC_MODE.TOTAL_ONLY;
  const offerInTotal = matrix.offer?.mode === ABC_MODE.TOTAL_ONLY;
  const marks = guessMarks(matrix);
  const marked = (table, id, column) => marks.has(guessKey(table, id, column));
  const lineGuess = (line, column) => line.components.some((c) => marked('costing_component_costs', c.id, column));
  const lines = matrix.tenderLines.map((line) => ({
    number: String(line.number),
    name: lineName(line),
    detail: `${plural(line.components.length, 'component', 'components')}, ${plural(
      line.components.reduce((n, c) => n + c.inclusions.length, 0),
      'inclusion',
      'inclusions',
    )}`,
    abc: abcInTotal ? IN_THE_TOTAL : figure(line.totals.abcTotal),
    acquire: guessed(figure(line.totals.acquireTotal), lineGuess(line, 'acquire_unit')),
    finalAcquire: guessed(figure(finalAcquireTotal(line.components)), lineGuess(line, 'final_acquire_unit')),
    finalOffer: offerInTotal ? IN_THE_TOTAL : figure(line.totals.finalOfferTotal),
    achieved: factorLabel(line.markup.achievedFactor),
    ...landedOf(line.totals.landedCost, figure),
  }));

  const costRows = matrix.costRows.map((row) => ({
    number: `C${row.number}`,
    description: text(row.description) ?? 'Cost only',
    acquire: guessed(figure(row.totals.acquireTotal), marked('costing_cost_rows', row.id, 'acquire_unit')),
    // A row with no typed Final Acquire counts its Acquire there, mark and all.
    finalAcquire: guessed(figure(finalAcquireTotal([row])), marked('costing_cost_rows', row.id, 'acquire_unit') || marked('costing_cost_rows', row.id, 'final_acquire_unit')),
    factor: factorLabel(row.markup.factor),
    landedCost: '',
  }));

  const offerNote = offerIncomplete(summary.incomplete);
  const costNote = costIncomplete(summary.incomplete);
  const abcBar = summary.percentOfAbc === null || summary.percentOfAbc === undefined ? null : Math.min(100, Math.max(0, summary.percentOfAbc));

  return {
    facts: {
      abc: peso(summary.abcTotal),
      targetMarkup: factorLabel(matrix.markup.targetFactor),
      defaultMarkup: factorLabel(matrix.defaultFactor),
      incharge:
        [text(people?.[matrix.matrix?.sales_incharge_id]?.name), text(people?.[matrix.matrix?.purchasing_incharge_id]?.name)]
          .map((name, i) => (name ? `${name} ${i === 0 ? 'sales' : 'purchasing'}` : null))
          .filter(Boolean)
          .join(' · ') || BLANK,
    },
    lines,
    costRows,
    // "Incomplete — N rows have no cost" and its offer-side twin: the summary still prints, saying why.
    incomplete: [offerNote, costNote, expensesIncomplete(summary.incomplete), marketingIncomplete(summary.incomplete)].filter(Boolean),
    summary: summaryRows(matrix, marks),
    hasGuesses: marks.size > 0,
    strip: {
      finalOffer: summary.finalOfferTotal === null || summary.finalOfferTotal === undefined ? (offerNote ?? BLANK) : peso(summary.finalOfferTotal),
      cost: summary.landedCost === null || summary.landedCost === undefined ? (costNote ?? BLANK) : peso(summary.landedCost),
      achieved: factorLabel(matrix.markup.achievedFactor),
      target: factorLabel(matrix.markup.targetFactor),
      abcPercent: percentText(summary.percentOfAbc),
      abcBar,
      overAbc: Boolean(summary.overAbc),
      ...landedOf(matrix.totals?.landedCost, peso),
    },
    bidDecision: bidDecisionOf(matrix, people),
    deviations: deviationsOf(matrix),
    notEvaluated: matrix.compliance?.notEvaluated ?? 0,
    ...landedOf(matrix.totals?.landedCost, peso),
    // Prepared, Costed and Final approval are no longer asked for (#722): they print only where signed.
    signoffs: SIGN_BLOCKS.filter((block) => block.key === 'evaluation_approved' || matrix.signoffs?.[block.key]?.signoff).map((block) =>
      signoffBox(block, matrix.signoffs?.[block.key]?.signoff ?? null, matrix, people),
    ),
  };
}

// ── Sheet 2: the specification appendix ──────────────────────────────────────

const COMPLIANCE_WORDS = { complies: 'Complies', deviates: 'Deviates' };

function inclusionsOf(component) {
  const rows = component.inclusions ?? [];
  if (!component.is_bundle && rows.length === 0) return null;
  const c = component.completeness;
  const item = (row) => ({
    description: text(row.description) ?? BLANK,
    quantity: Number(row.quantity) === 1 ? null : quantityText(row.quantity, row.unit),
    state: String(row.completeness ?? 'MISSING').toLowerCase(),
  });
  return {
    owner: component.number,
    covered: c.counted === 0 ? 'none checked yet' : `${c.answered} of ${c.counted} covered`,
    outstanding: c.outstanding,
    groups: (component.inclusionGroups ?? []).map((group) => ({ heading: group.heading, items: group.items.map(item) })),
  };
}

function appendixComponent(component) {
  const sourcing = [
    COMPONENT_STATUS_LABEL[component.status],
    COMPONENT_SOURCE_LABEL[component.source],
  ].filter(Boolean);
  return {
    number: component.number,
    name: text(component.name) ?? BLANK,
    brand: text(component.brand),
    sourcing: sourcing.join(' · '),
    offerLines: specLines(component.offer_specification),
    compliance: component.compliance ?? null,
    complianceLabel: COMPLIANCE_WORDS[component.compliance] ?? 'Not evaluated',
    note: text(component.compliance_note),
    alternative: text(component.recommended_alternative),
  };
}

function appendixSheet(matrix) {
  return {
    lines: matrix.tenderLines.map((line) => ({
      number: String(line.number),
      name: lineName(line),
      quantity: quantityText(line.quantity, line.unit),
      specLines: specLines(line.tender_specification),
      components: line.components.map(appendixComponent),
      inclusions: line.components.map(inclusionsOf).filter(Boolean),
    })),
  };
}

// ── The view model ───────────────────────────────────────────────────────────

/**
 * @param record  `{ matrix, opportunity, people }`
 *   matrix       `costingMatrixService.get(opportunityId)`, as the printing tier received it
 *   opportunity  `{ sales_reference, project_title, client_name }`
 *   people       `{ [employeeId]: { name } }` for the signers, the incharges and the decider
 * @param opts     `{ printedAt, printedBy }`
 */
export function buildCostingMatrixViewModel(record, { printedAt = null, printedBy = null } = {}) {
  const { matrix, opportunity = {}, people = {} } = record ?? {};
  if (!matrix) throw new Error("There is no S0 Evaluation to print, or you can't read it.");

  const showMoney = matrix.tier === COSTING_TIER.CLOSED_BOOK && Boolean(matrix.summary);
  const sheets = [];
  if (showMoney) sheets.push('money');
  sheets.push('appendix');

  const vm = {
    formType: 'costing_matrix',
    tier: matrix.tier,
    number: text(opportunity.sales_reference) ?? BLANK,
    entity: 'T3CKGROUP',
    projectTitle: text(opportunity.project_title) ?? BLANK,
    clientName: text(opportunity.client_name) ?? BLANK,
    printedAt: printDateTime(printedAt),
    printedBy: text(printedBy),
    sheets,
    appendix: appendixSheet(matrix),
  };
  if (showMoney) vm.money = moneySheet(matrix, people);
  return vm;
}
