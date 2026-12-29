/**
 * "Suggest a number" in the S0 Evaluation (#1993): which figure a box holds, who may change it, what it is now
 * and what its total would become. It only reads what the viewer was sent; the database decides who may see,
 * suggest and answer. The totals are the evaluation's own math (utils/costingMath).
 */
import { ABC_MODE, BID_VERDICT, COMPONENT_COST_BANDS, COMPONENT_COST_TIERS, COSTING_BAND, COST_ROW_BANDS, COST_ROW_TIERS, MATRIX_ABC_TIERS, MATRIX_MONEY_BANDS, MATRIX_MONEY_TIERS, MATRIX_OFFER_TIERS, TENDER_PRICE_TIERS, inAnyBand } from "../constants/costing";
import { costRowsTotals, costUnit, finalAcquireTotal, matrixTotals, projectExpensesTotal } from "./costingMath";

const PART = "costing_component_costs";
const ROW = "costing_cost_rows";
const MONEY = "costing_matrix_money";
const PRICE = "costing_tender_line_prices";
const MATRIX = "costing_matrices";

const has = (value) => value !== null && value !== undefined && value !== "";
const num = (value) => (has(value) ? Number(value) : null);

const parts = (matrix) => (matrix.tenderLines ?? []).flatMap((line) => line.components ?? []);

/** The figure of an Other costs row's box: its Final cost where the viewer was sent one, else its Acquire. */
export const costRowFigure = (row) => ({
  table: ROW,
  rowId: row.id,
  column: has(row.final_acquire_unit) ? "final_acquire_unit" : "acquire_unit",
});

function bandsOf({ table, column }) {
  if (table === PART) return COMPONENT_COST_BANDS[column];
  if (table === ROW) return COST_ROW_BANDS.acquire_unit;
  if (table === MONEY) return MATRIX_MONEY_BANDS.marketing;
  return [COSTING_BAND.SALES];
}

const TIERS = { [PART]: COMPONENT_COST_TIERS, [ROW]: COST_ROW_TIERS, [MONEY]: MATRIX_MONEY_TIERS, [PRICE]: TENDER_PRICE_TIERS, [MATRIX]: { ...MATRIX_ABC_TIERS, ...MATRIX_OFFER_TIERS } };

/** Is the viewer sent the figure at all? Someone who can't see it can't suggest one. */
export const isSent = (matrix, { table, column }) => (TIERS[table]?.[column] ?? []).includes(matrix.tier);

/** May the viewer change the figure? Then there is nothing to suggest, and they answer others'. A Go does not change who. */
export const mayChange = (matrix, figure) => inAnyBand(matrix.allBands ?? matrix.bands, bandsOf(figure));

/** A Go or No-go takes no suggestion. A viewer who is not sent the Bid Decision is told by the database. */
export const isDecided = (matrix) => [BID_VERDICT.GO, BID_VERDICT.NO_GO].includes(matrix.bidDecision?.verdict);

/** The figure as the viewer's screen has it now, or null while blank. */
export function figureAmount(matrix, { table, rowId, column }) {
  if (table === PART) return num(parts(matrix).find((c) => c.id === rowId)?.[column]);
  if (table === ROW) {
    const row = (matrix.costRows ?? []).find((r) => r.id === rowId);
    if (!row) return null;
    // A percent row's amount is worked from the ABC.
    if (column === "acquire_unit" && has(row.abcAmount)) return Number(row.abcAmount);
    return has(row[column]) ? Math.round(Number(row[column]) * Number(row.quantity ?? 1) * 100) / 100 : null;
  }
  if (table === MONEY) return num(matrix.money?.marketing);
  if (table === PRICE) return num((matrix.tenderLines ?? []).find((l) => l.id === rowId)?.[column]);
  return num(column === "abc_total" ? matrix.abc?.total : matrix.offer?.total);
}

/** The suggestions shown on a box, newest first. An Other costs row has one amount, whichever column was suggested. */
export function suggestionsFor(matrix, figure) {
  return (matrix.suggestions ?? [])
    .filter((s) => s.table_name === figure.table && s.row_id === figure.rowId && (figure.table === ROW || s.column_name === figure.column))
    .sort((a, b) => String(b.suggested_at).localeCompare(String(a.suggested_at)));
}

const PART_STEP = { acquire_unit: "costs", final_acquire_unit: "finalAcquire" };

/** The step whose box holds the suggestion's figure, or null while the sheet hides it (the ABC or the offer is typed the other way). */
function stepOf(matrix, { table_name: table, column_name: column }) {
  if (table === PART) return PART_STEP[column];
  if (table === ROW || table === MONEY) return "otherCosts";
  const setting = column.startsWith("abc") ? matrix.abc : matrix.offer;
  return (setting?.mode === ABC_MODE.TOTAL_ONLY) === (table === MATRIX) ? "offers" : null;
}

/** Where the open suggestions are: a Map of step -> `{ count, mine }`, `mine` those the viewer may answer. */
export function suggestionsByStep(matrix) {
  const steps = new Map();
  for (const s of matrix.suggestions ?? []) {
    const step = stepOf(matrix, s);
    if (!step) continue;
    const at = steps.get(step) ?? { count: 0, mine: 0 };
    at.count += 1;
    if (mayChange(matrix, { table: s.table_name, column: s.column_name })) at.mine += 1;
    steps.set(step, at);
  }
  return steps;
}

/** Has the figure moved since this was suggested? A percent row's screen figure may differ by a centavo a unit. */
export function movedSince(matrix, suggestion) {
  const figure = { table: suggestion.table_name, rowId: suggestion.row_id, column: suggestion.column_name };
  const now = figureAmount(matrix, figure);
  const was = num(suggestion.was);
  if (now === null || was === null) return now !== was;
  const quantity = figure.table === ROW ? Number((matrix.costRows ?? []).find((r) => r.id === figure.rowId)?.quantity ?? 1) : 1;
  return Math.abs(now - was) > Math.max(quantity, 1) * 0.01;
}

/** The matrix as it would read with the figure changed, the way "Use it" writes it. */
function withAmount(matrix, { table, rowId, column }, amount) {
  if (table === ROW) {
    const costRows = (matrix.costRows ?? []).map((row) => {
      if (row.id !== rowId) return row;
      const { abcAmount: _worked, abcMissing: _missing, ...rest } = row;
      return { ...rest, quantity: 1, abc_pct: null, acquire_unit: amount, ...("final_acquire_unit" in row ? { final_acquire_unit: null } : {}) };
    });
    return { ...matrix, costRows };
  }
  if (table === MONEY) return { ...matrix, money: { ...matrix.money, marketing: amount } };
  if (table === MATRIX) {
    const key = column === "abc_total" ? "abc" : "offer";
    return { ...matrix, [key]: { ...matrix[key], total: amount } };
  }
  const tenderLines = (matrix.tenderLines ?? []).map((line) => {
    if (table === PRICE) return line.id === rowId ? { ...line, [column]: amount } : line;
    return { ...line, components: (line.components ?? []).map((c) => (c.id === rowId ? { ...c, [column]: amount } : c)) };
  });
  return { ...matrix, tenderLines };
}

function totalOf(matrix, { table, column }) {
  if (table === PART) {
    const all = parts(matrix);
    return column === "acquire_unit" ? costRowsTotals(all).acquireTotal : finalAcquireTotal(all);
  }
  if (table === ROW || table === MONEY) {
    const expenses = projectExpensesTotal(matrix.costRows);
    return expenses === null ? null : Number(expenses) + Number(matrix.money?.marketing ?? 0);
  }
  const totals = matrixTotals(matrix.tenderLines, matrix.abc, matrix.offer);
  return column.startsWith("abc") ? totals.abcTotal : totals.finalOfferTotal;
}

function totalLabel({ table, column }) {
  if (table === PART) return column === "acquire_unit" ? "Acquire total" : "Final Acquire total";
  if (table === ROW || table === MONEY) return "Other costs total";
  return column.startsWith("abc") ? "ABC total" : "Final Offer total";
}

/**
 * What the figure's total is now and would become: `{ label, now, then }`, or null for a viewer the total
 * can't be worked for from what they were sent.
 */
export function totalPreview(matrix, figure, amount) {
  const then = totalOf(withAmount(matrix, figure, Number(amount)), figure);
  if (then === null || then === undefined) return null;
  return { label: totalLabel(figure), now: totalOf(matrix, figure) ?? null, then };
}
